import type { ChannelEvent } from "./channel.js";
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
  connections: Pick<ConciergeStore, "findActiveConnection">;
  inbox: Pick<ConciergeInbox, "record" | "nameGuest" | "forget">;
  handle(event: ChannelEvent): Promise<EventOutcome>;
  /** The guest's Instagram name or @username, or null. */
  guestName(connection: ActiveConnection, guestExternalId: string): Promise<string | null>;
  log: Log;
  echoDelayMs?: number;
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

  return {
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
          if (recorded.threadCreated) {
            const lookup = deps
              .guestName(connection, event.guestExternalId)
              .then(async (name) => {
                if (name)
                  await deps.inbox.nameGuest(connection.propertyId, recorded.threadId, name);
              })
              .catch((error: unknown) =>
                deps.log.warn(errorFields(error), "Concierge could not read a guest's name"),
              );
            lookups.add(lookup);
            void lookup.then(() => lookups.delete(lookup));
          }
        }
        void inChat(chat, async () => {
          await deps.handle(event);
        });
      }
    },

    /** Handles waiting echoes now and waits for all queued work (tests and shutdown). */
    async idle(): Promise<void> {
      for (const [timer, run] of waitingEchoes) {
        clearTimeout(timer);
        run();
      }
      while (chats.size > 0 || lookups.size > 0) await Promise.all([...chats.values(), ...lookups]);
    },
  };
}
