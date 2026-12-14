import type {
  ChannelEvent,
  ConciergeChannelAdapter,
  OutboundMessage,
  SendResult,
} from "./channel.js";
import type {
  ActiveConnection,
  ConciergeStore,
  ConversationState,
  ConversationUpdate,
} from "./store.js";

/**
 * Concierge's channel-neutral core (VAY-2537): one channel event in, at most one reply out. It
 * decides only whether Concierge may answer at all; what to answer comes from the responder (code
 * templates first, the AI tasks behind the provider layer later: VAY-2542, VAY-2544).
 */

type GuestTurnEvent = Extract<ChannelEvent, { kind: "guest_message" | "button_tap" }>;

/**
 * What Concierge says now and the conversation state that goes with it. `prepare` runs once the
 * turn is claimed and gives the messages to send instead (VAY-2544: the offer is created only for
 * a turn that will be sent, so its link exists before the message names it); null sends nothing.
 * `messages` still decides what the turn counts against the limits.
 */
export type ConciergeTurn = {
  messages: readonly OutboundMessage[];
  update: ConversationUpdate;
  prepare?(): Promise<readonly OutboundMessage[] | null>;
};

export type ConciergeResponder = {
  /** Null: Concierge stays silent (not a booking request, or nothing it may say). */
  respond(input: {
    conversation: ConversationState;
    event: GuestTurnEvent;
  }): Promise<ConciergeTurn | null>;
};

export type SilentReason =
  | "unsupported_channel"
  | "unknown_account"
  | "duplicate"
  | "own_echo"
  | "not_live"
  | "team_active"
  | "no_text"
  | "not_answered"
  | "superseded"
  | "unsent"
  | "over_limit";

/**
 * Concierge's hard limits (VAY-2546, decision 256), set in code and never by the model. Over any
 * of them Concierge stops and the team has the chat. They count what guests receive; the cost of
 * model calls is capped by the provider layer's account budget (VAY-2504).
 */
export const CONCIERGE_LIMITS = {
  offersPerConversation: 3,
  repliesPerGuestDay: 20,
  repliesPerHotelDay: 500,
} as const;

export type ConciergeLimit = "limit_offers" | "limit_guest_day" | "limit_hotel_day";

// A chat Concierge is done with keeps its status when a limit is reached; Concierge just stays quiet.
const FINISHED: ReadonlySet<ConversationState["status"]> = new Set([
  "handed_over",
  "booked",
  "expired",
]);

type SendFailure = Extract<SendResult, { ok: false }>["reason"];

export type EventOutcome =
  | { outcome: "replied"; conversationId: string }
  | { outcome: "handed_over"; conversationId: string; reason: ConciergeLimit }
  | { outcome: "team_took_over"; conversationId: string }
  | { outcome: "silent"; reason: SilentReason }
  | { outcome: "send_failed"; conversationId: string; reason: SendFailure };

export type ConciergeCoreDeps = {
  store: ConciergeStore;
  channels: readonly ConciergeChannelAdapter[];
  /** Decrypts the connection's token for one send (tokenCodec). */
  openToken(connection: ActiveConnection): Promise<string>;
  responder: ConciergeResponder;
  /** VAY-2552: Meta refused the connection's token on a send (error 190): end it now. Must not throw. */
  connectionLost?(connection: ActiveConnection): Promise<void>;
  /** Each message Concierge sent (not typing), for the PMS Inbox. Must not throw. */
  onSent?(sent: {
    connection: ActiveConnection;
    guestExternalId: string;
    messageId: string | null;
    message: Exclude<OutboundMessage, { kind: "typing" }>;
    at: Date;
  }): Promise<void>;
  now?: () => Date;
};

export function createConciergeCore(deps: ConciergeCoreDeps) {
  const now = deps.now ?? (() => new Date());
  const silent = (reason: SilentReason): EventOutcome => ({ outcome: "silent", reason });

  async function overLimit(conversation: ConversationState): Promise<ConciergeLimit | null> {
    if (conversation.offersSent >= CONCIERGE_LIMITS.offersPerConversation) return "limit_offers";
    if (conversation.repliesToday >= CONCIERGE_LIMITS.repliesPerGuestDay) return "limit_guest_day";
    // shortcut: read before the turn and not locked, so chats answered at the same moment can pass
    // the hotel's limit by the number running at once. It caps cost; it isn't an exact count.
    // (A chat's own counts are exact: its turns are claimed one version at a time.)
    const hotelToday = await deps.store.hotelRepliesToday(conversation.propertyId);
    return hotelToday >= CONCIERGE_LIMITS.repliesPerHotelDay ? "limit_hotel_day" : null;
  }

  /** Over a limit Concierge sends nothing more and the team has the chat. */
  async function handOver(
    conversation: ConversationState,
    tokenRevision: number,
    limit: ConciergeLimit,
  ): Promise<EventOutcome> {
    if (FINISHED.has(conversation.status)) return silent("over_limit");
    const handedOver = await deps.store.updateConversation(
      conversation.id,
      conversation.version,
      tokenRevision,
      {
        status: "handed_over",
        statusReason: limit,
        questionsAsked: conversation.questionsAsked,
        request: conversation.request,
      },
      { reply: false, offers: 0 },
    );
    return handedOver
      ? { outcome: "handed_over", conversationId: conversation.id, reason: limit }
      : silent("superseded");
  }

  async function handle(event: ChannelEvent): Promise<EventOutcome> {
    const adapter = deps.channels.find((channel) => channel.channel === event.channel);
    if (!adapter) return silent("unsupported_channel");
    // The intake removes an unsent message's text from the Inbox; Concierge has nothing to do.
    if (event.kind === "message_unsent") return silent("unsent");
    const connection = await deps.store.findActiveConnection(
      event.channel,
      event.externalAccountId,
    );
    if (!connection) return silent("unknown_account");

    if (event.kind === "team_reply") {
      // Meta echoes every message the account sends, Concierge's own included. Its own are
      // recorded when sent; the caller handles team replies a little later than guest messages
      // (VAY-2540), so an echo that beat the send's answer is still recognised.
      const seen = await deps.store.claimMessage(connection.id, event.messageId, "team");
      if (!seen.isNew) return silent(seen.sentBy === "concierge" ? "own_echo" : "duplicate");
      const taken = await deps.store.recordTeamReply(
        connection,
        event.guestExternalId,
        event.occurredAt,
      );
      return { outcome: "team_took_over", conversationId: taken.id };
    }

    // At most one answer per guest message: a message Meta delivers again is not answered again.
    if (!(await deps.store.claimMessage(connection.id, event.messageId, "guest")).isNew)
      return silent("duplicate");
    const conversation = await deps.store.recordGuestMessage(
      connection,
      event.guestExternalId,
      event.occurredAt,
    );
    if (!(await deps.store.isLive(connection.propertyId))) return silent("not_live");
    // Recording a message written after the quiet period cleared it (store.ts), so one that is still
    // set counts, even if this message took until after its end to arrive.
    if (conversation.teamActiveUntil) return silent("team_active");
    // An older message that arrives late is not answered after a newer one.
    if (conversation.lastGuestMessageAt && conversation.lastGuestMessageAt > event.occurredAt)
      return silent("superseded");
    if (event.kind === "guest_message" && !event.text?.trim()) return silent("no_text");

    // Checked before the responder, so nothing is prepared (no model call) over a limit. A chat
    // Concierge answered before told the guest the team replies there; a new chat that arrives
    // over the hotel's limit gets no answer until the team writes (it shows in the PMS Inbox).
    const limit = await overLimit(conversation);
    if (limit) return handOver(conversation, connection.tokenRevision, limit);

    const turn = await deps.responder.respond({ conversation, event });
    if (!turn) return silent("not_answered");
    const count = {
      reply: turn.messages.some((message) => message.kind !== "typing"),
      offers: turn.messages.filter((message) => message.kind === "offer_cards").length,
    };
    // The responder decides how many offers a turn holds; the limit still holds.
    if (conversation.offersSent + count.offers > CONCIERGE_LIMITS.offersPerConversation)
      return handOver(conversation, connection.tokenRevision, "limit_offers");
    let accessToken: string;
    try {
      accessToken = await deps.openToken(connection);
    } catch {
      return { outcome: "send_failed", conversationId: conversation.id, reason: "failed" };
    }
    // Claim the turn before sending: if the conversation moved on, or the hotel switched
    // Concierge off or changed the connection meanwhile, nothing is sent.
    if (
      !(await deps.store.updateConversation(
        conversation.id,
        conversation.version,
        connection.tokenRevision,
        turn.update,
        count,
      ))
    )
      return silent("superseded");

    let messages: readonly OutboundMessage[] | null = turn.messages;
    if (turn.prepare) {
      try {
        messages = await turn.prepare();
      } catch {
        messages = null;
      }
    }
    if (!messages) {
      await deps.store.noteSendFailed(conversation.id);
      return { outcome: "send_failed", conversationId: conversation.id, reason: "failed" };
    }
    const failed = await deliver(
      adapter,
      connection,
      accessToken,
      event.guestExternalId,
      conversation.id,
      messages,
    );
    return failed
      ? { outcome: "send_failed", conversationId: conversation.id, reason: failed }
      : { outcome: "replied", conversationId: conversation.id };
  }

  /** Sends Concierge's messages in order, each recorded as its own; stops at the first that fails. */
  async function deliver(
    adapter: ConciergeChannelAdapter,
    connection: ActiveConnection,
    accessToken: string,
    guestExternalId: string,
    conversationId: string,
    messages: readonly OutboundMessage[],
  ): Promise<SendFailure | null> {
    const account = {
      channel: connection.channel,
      externalAccountId: connection.externalAccountId,
      externalPageId: connection.externalPageId,
      accessToken,
    };
    for (const message of messages) {
      let sent: SendResult;
      try {
        sent = await adapter.send(account, guestExternalId, message);
      } catch {
        sent = { ok: false, reason: "failed" };
      }
      if (!sent.ok) {
        await deps.store.noteSendFailed(conversationId);
        if (sent.reason === "connection_lost") await deps.connectionLost?.(connection);
        return sent.reason;
      }
      if (sent.messageId) await deps.store.claimMessage(connection.id, sent.messageId, "concierge");
      if (message.kind !== "typing")
        await deps.onSent?.({
          connection,
          guestExternalId,
          messageId: sent.messageId,
          message,
          at: now(),
        });
    }
    return null;
  }

  /**
   * Messages that answer no guest message (VAY-2549: the booking confirmation). The caller decides
   * that Concierge may write; the channel still refuses once its window is closed.
   */
  async function send(
    connection: ActiveConnection,
    guestExternalId: string,
    conversationId: string,
    messages: readonly OutboundMessage[],
  ): Promise<SendFailure | null> {
    const adapter = deps.channels.find((channel) => channel.channel === connection.channel);
    let accessToken: string | null = null;
    try {
      accessToken = adapter ? await deps.openToken(connection) : null;
    } catch {
      accessToken = null;
    }
    if (!adapter || !accessToken) {
      await deps.store.noteSendFailed(conversationId);
      return "failed";
    }
    return deliver(adapter, connection, accessToken, guestExternalId, conversationId, messages);
  }

  return { handle, send };
}
