import type { ChannelEvent, GuestProfile } from "./channel.js";
import type { EventOutcome } from "./core.js";
import type { ConciergeInbox } from "./inbox.js";
import type { ActiveConnection, ConciergeStore } from "./store.js";

/**
 * From Meta's webhook to Concierge (VAY-2540). Guest messages are written to the PMS Inbox before
 * Meta gets its answer, so a database failure makes Meta deliver them again. Concierge then
 * handles the events in the background, one at a time per chat: a guest's quick second message
 * waits for the first answer instead of racing it. Messages the hotel's account sent (echoes)
 * wait a few seconds first, because Concierge's own echo can arrive before Meta's answer to the
 * send has named it.
 */

type Log = { warn(fields: object, message: string): void };

export type ConciergeIntakeDeps = {
  connections: Pick<ConciergeStore, "findActiveConnection" | "needsGuestName" | "nameGuest">;
  inbox: Pick<ConciergeInbox, "record" | "nameGuest" | "forget">;
  handle(event: ChannelEvent): Promise<EventOutcome>;
  /** The guest's Instagram name and username, or null. */
  guestProfile(connection: ActiveConnection, guestExternalId: string): Promise<GuestProfile | null>;
  log: Log;
  echoDelayMs?: number;
  /** How long a chat waits before its guest's profile is read again; 10 minutes. */
  nameRetryMs?: number;
};

/** Only the error's kind is logged: database errors can quote a row, and rows hold guest text. */
const errorFields = (error: unknown) => ({
  errorName: (error as Error | null)?.name,
  errorCode: (error as { code?: unknown } | null)?.code,
});

/** PostgreSQL refused the data itself (22xxx, 23xxx): delivering it again won't help. */
const refusedForGood = (error: unknown) =>
  /^2[23]/.test(String((error as { code?: unknown } | null)?.code ?? ""));

export function createConciergeIntake(deps: ConciergeIntakeDeps) {
  const echoDelayMs = deps.echoDelayMs ?? 3000;
  const chats = new Map<string, Promise<void>>();
  /** Echoes still waiting, and guest name lookups: `idle()` finishes both. */
  const waitingEchoes = new Map<NodeJS.Timeout, () => void>();
  const lookups = new Set<Promise<void>>();
  const nameRetryMs = deps.nameRetryMs ?? 10 * 60 * 1000;
  const lastNameLookup = new Map<string, number>();
  /** Webhook deliveries still being taken; `idle()` waits for them too. */
  const accepting = new Set<Promise<void>>();
  let closing = false;

  /**
   * At most one profile read per chat at a time, and after a read that failed none for
   * `nameRetryMs`. A stored or known name clears it (VAY-2714): after a deletion request the
   * guest's next chat is new and reads the name again at once. Old entries go as it grows.
   */
  function nameLookupDue(chat: string): boolean {
    const now = Date.now();
    if (now - (lastNameLookup.get(chat) ?? -Infinity) < nameRetryMs) return false;
    if (lastNameLookup.size >= 5000)
      for (const [key, at] of lastNameLookup)
        if (now - at >= nameRetryMs) lastNameLookup.delete(key);
    lastNameLookup.set(chat, now);
    return true;
  }

  /** Runs a chat's tasks one after another. Never rejects. */
  function inChat(chat: string, task: () => Promise<void>): Promise<void> {
    const next = (chats.get(chat) ?? Promise.resolve())
      .then(task)
      .catch((error: unknown) =>
        deps.log.warn(errorFields(error), "Concierge could not handle an Instagram event"),
      );
    chats.set(chat, next);
    void next.then(() => {
      if (chats.get(chat) === next) chats.delete(chat);
    });
    return next;
  }

  const taker = {
    /** Resolves once guest messages are in the Inbox; the answers follow in the background. */
    async accept(events: readonly ChannelEvent[]): Promise<void> {
      for (const event of events) {
        const connection = await deps.connections.findActiveConnection(
          event.channel,
          event.externalAccountId,
        );
        // A Page that is no longer connected (replaced, disconnected) may still send events.
        if (!connection) continue;
        const chat = `${connection.id}:${event.guestExternalId}`;
        const message = {
          propertyId: connection.propertyId,
          accountId: connection.externalAccountId,
          guestId: event.guestExternalId,
          sentAt: event.occurredAt,
        };

        if (event.kind === "team_reply") {
          const run = () => {
            waitingEchoes.delete(timer);
            void inChat(chat, async () => {
              try {
                const outcome = await deps.handle(event);
                // Concierge's own echoes are already in the Inbox.
                if (outcome.outcome === "team_took_over")
                  await deps.inbox.record({
                    ...message,
                    messageId: event.messageId,
                    sender: "team",
                    text: event.text ?? "",
                    attachment: event.text === null,
                  });
              } catch (error) {
                // Meta already has its 200: this reply won't come again.
                deps.log.warn(errorFields(error), "Concierge lost a team reply from Instagram");
              }
            });
          };
          const timer = setTimeout(run, echoDelayMs).unref();
          waitingEchoes.set(timer, run);
          continue;
        }

        if (event.kind === "message_unsent") {
          await deps.inbox.forget({ ...message, messageId: event.messageId });
          continue;
        }

        if (event.kind === "guest_message") {
          let recorded: Awaited<ReturnType<ConciergeIntakeDeps["inbox"]["record"]>>;
          try {
            recorded = await deps.inbox.record({
              ...message,
              messageId: event.messageId,
              sender: "guest",
              text: event.text ?? "",
              attachment: event.hasAttachment,
            });
          } catch (error) {
            // Anything else makes Meta deliver the whole batch again (503).
            if (!refusedForGood(error)) throw error;
            deps.log.warn(errorFields(error), "Concierge skipped a message the Inbox refused");
            continue;
          }
          // Until the conversation knows the guest's username (staff find a chat by it for a
          // deletion request), the guest's messages try again: a failed read, a chat the hotel
          // started, a new conversation in an older thread.
          if (nameLookupDue(chat)) {
            const guestId = event.guestExternalId;
            const lookup = (async () => {
              if (!(await deps.connections.needsGuestName(connection, guestId))) {
                lastNameLookup.delete(chat);
                return;
              }
              const profile = await deps.guestProfile(connection, guestId);
              const name = profile?.name || (profile?.username ? `@${profile.username}` : null);
              if (!profile || !name) return;
              await deps.connections.nameGuest(connection, guestId, profile);
              await deps.inbox.nameGuest(connection.propertyId, recorded.threadId, name);
              // Only a username ends the wait: staff search by it.
              if (profile.username) lastNameLookup.delete(chat);
            })().catch((error: unknown) =>
              deps.log.warn(errorFields(error), "Concierge could not read a guest's name"),
            );
            lookups.add(lookup);
            void lookup.then(() => lookups.delete(lookup));
          }
        }
        void inChat(chat, async () => {
          const outcome = await deps.handle(event);
          if (outcome.outcome === "handed_over")
            deps.log.warn(
              { propertyId: connection.propertyId, reason: outcome.reason },
              "Concierge reached a limit and handed a chat to the team",
            );
        });
      }
    },
  };

  // A delivery being taken can add echoes and chat work while this waits: each round runs them.
  async function idle(): Promise<void> {
    for (;;) {
      for (const [timer, run] of waitingEchoes) {
        clearTimeout(timer);
        run();
      }
      if (accepting.size === 0 && chats.size === 0 && lookups.size === 0) return;
      await Promise.all([...accepting, ...chats.values(), ...lookups]);
    }
  }

  return {
    /**
     * Resolves once guest messages are in the Inbox; the answers follow in the background. Once
     * closing, refuses: the webhook answers 503 and Meta delivers the events again (to a task that
     * runs on).
     */
    async accept(events: readonly ChannelEvent[]): Promise<void> {
      if (closing)
        throw Object.assign(new Error("Concierge is shutting down"), { name: "Closing" });
      const taking = taker.accept(events);
      // Tracked without its error: the webhook route answers that one.
      const tracked = taking.then(
        () => {},
        () => {},
      );
      accepting.add(tracked);
      void tracked.then(() => accepting.delete(tracked));
      await taking;
    },

    /** Handles waiting echoes now and waits for all queued work (tests and shutdown). */
    idle,

    /**
     * VAY-2691, for shutdown before the database connections close: takes no new events, then
     * finishes the deliveries being taken, their answers, waiting echoes and name reads.
     */
    async close(): Promise<void> {
      closing = true;
      await idle();
    },
  };
}
