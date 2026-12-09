import type pg from "pg";

import type { LiveStaySearch, LiveStaySearchResult } from "../domains/liveStaySearch.js";
import type { OutboundMessage, SendResult } from "./channel.js";
import { CONCIERGE_LIMITS } from "./core.js";
import {
  isOfferOpen,
  newOfferToken,
  offerLink,
  offerRoomSearch,
  offerTokenHash,
  offerView,
  type ConciergeOffers,
  type OfferView,
} from "./offers.js";
import { firstName, offerCards, shortRange } from "./rulesResponder.js";
import { TODAY, type ActiveConnection, type ConciergeStore } from "./store.js";

/**
 * VAY-2550: when a guest got an offer and goes quiet, Concierge reminds them twice in the chat
 * (Timo's board "Chat 6 · Reminders 1 and 2", VAY-2531). The picks are on
 * https://app.paradev.com/page/concierge-reminders-f0xqjh; each is one piece below.
 *
 * A reminder is not sent when the guest wrote again, booked, or the chat went to the team (handover,
 * "Take over", a team reply); when Concierge is paused, Instagram is disconnected or the booking
 * page isn't live; 23 hours or more after the guest's last message; when the offer expired or a newer
 * one replaced it, or never fully reached the guest; when none of its rooms is free now (the live
 * stay search, when the reminder is due); or over the daily limits, quietly, without a handover.
 * Pick 5A: no switch of its own. A pause, or an outage of the connection, ends the reminders of the
 * offers made before it, as guest messages that came meanwhile weren't read.
 *
 * Each reminder goes out at most once: it is marked handled first, then checked and sent. English,
 * like every Concierge reply until it knows the guest's language (VAY-2542).
 */

/**
 * Pick 1A: timed from the guest's last message (approved board note, decision 4), both inside
 * Instagram's 24 hours. Nothing goes out 23 hours or more after it. A reminder 1 not sent by 19 hours
 * (Concierge was down) is left out, so the two never come minutes apart.
 */
export const REMINDER_AFTER = {
  first: "3 hours",
  firstUntil: "19 hours",
  second: "20 hours",
  last: "23 hours",
} as const;

export const REMINDER_TEXTS = {
  // Pick 2A: the board's line without its perk sentence ("Book by {time} and your airport pickup
  // is on us."), as offers have no perk yet.
  first: (name: string | null, room: string, dates: string) =>
    name
      ? `Hi ${name}, ${room} is still free for ${dates}.`
      : `Hi! ${room} is still free for ${dates}.`,
  // Pick 3A: the board's line (chat 6); the offer's card follows with a second link.
  second: (name: string | null, room: string, dates: string) =>
    name
      ? `Hi ${name}, your offer for ${room} on ${dates} is still open. Here it is again:`
      : `Hi! Your offer for ${room} on ${dates} is still open. Here it is again:`,
} as const;

export type ReminderStage = 1 | 2;

/**
 * What a reminder says, about the offer's rooms that are free now (the first one by name; pick 4A:
 * no "Only 1 left"). `name` as the offer's own message named the guest. Reminder 2 sends the offer's
 * card again for those rooms. The offer stores no quote (VAY-2538): its page shows today's total and
 * the checkout books at it, so the card shows that total too, with "(was …)" when it changed, as the
 * page says it.
 */
export function reminderMessages(
  stage: ReminderStage,
  view: OfferView,
  name: string | null,
  url: string | null,
): OutboundMessage[] {
  const free = view.rooms.filter((room) => room.status === "available");
  const dates = shortRange(view.checkIn, view.checkOut);
  if (stage === 1)
    return [{ kind: "text", text: REMINDER_TEXTS.first(name, free[0]!.name, dates) }];
  return [
    { kind: "text", text: REMINDER_TEXTS.second(name, free[0]!.name, dates) },
    {
      kind: "offer_cards",
      cards: offerCards(
        { ...view, children: view.childAges.length },
        free.map((room) => ({
          name: room.name,
          totalMinor: room.totalMinor ?? room.shownTotalMinor,
          wasMinor: room.totalMinor === null ? null : room.shownTotalMinor,
        })),
        url!,
      ),
    },
  ];
}

export type DueReminder = { offerId: string; stage: ReminderStage };

/** A reminder marked handled, with where it goes. */
export type ClaimedReminder = {
  conversationId: string;
  propertyId: string;
  connectionId: string;
  channel: ActiveConnection["channel"];
  externalAccountId: string;
  guestExternalId: string;
  /** Replies Concierge sent in this chat today (its limit, VAY-2546). */
  repliesToday: number;
};

export type ReminderStore = {
  /** Offers whose reminder is due now, the guest who wrote first first. */
  due(limit: number): Promise<DueReminder[]>;
  /**
   * Marks the reminder handled, sent or not; null when it is no longer due or another task has it.
   * Reminder 2 stores its link's hash with it.
   */
  claim(due: DueReminder, linkHash: string | null): Promise<ClaimedReminder | null>;
  /**
   * Counts the reminder as a reply in its chat, when the offer is still open and the chat still
   * Concierge's (the guest may have written meanwhile). The chat's version stays, so a guest
   * message being answered right now is still answered.
   */
  countReply(offerId: string): Promise<boolean>;
};

// The offer is its chat's current one, open and never booked (a booking the hotel declined or that
// lapsed doesn't bring reminders back); the chat is Concierge's (no handover, no team) and every
// message of its last turn went out (no 'send_failed': the guest may never have seen the offer, and
// a reminder that failed ends the reminders); its guest hasn't written since the offer was made and
// wrote less than 23 hours ago; Concierge is on there, and has been since the offer was made.
// The Inbox holds every message, also one Concierge's own record missed (its handling failed, or a
// team reply in the Instagram app not recorded yet): none from the guest or the team since either.
const OPEN = `
  o.replaced_at IS NULL AND o.expires_at > now() AND o.booking_id IS NULL
  AND c.id = o.conversation_id AND c.status IN ('offer_sent', 'offer_opened')
  AND c.status_reason IS DISTINCT FROM 'send_failed'
  AND c.anonymised_at IS NULL
  AND (c.team_active_until IS NULL OR c.team_active_until <= now())
  AND c.last_guest_message_at <= o.created_at
  AND now() < c.last_guest_message_at + interval '${REMINDER_AFTER.last}'
  AND k.id = c.connection_id AND k.status = 'active'
  AND s.property_id = c.property_id AND s.live
  AND (s.live_since IS NULL OR s.live_since <= o.created_at)
  AND NOT EXISTS (
    SELECT 1 FROM pms.message_threads t
      JOIN pms.messages m ON m.thread_id = t.id
     WHERE t.property_id = c.property_id AND t.source = 'meta'
       AND t.source_thread_id = k.external_account_id || ':' || c.guest_external_id
       AND m.sender_type IN ('guest', 'property_user') AND m.sent_at > o.created_at)`;

// Reminder 1 from 3 to 19 hours, reminder 2 from 20.
const STAGE = `
  CASE WHEN now() >= c.last_guest_message_at + interval '${REMINDER_AFTER.second}' THEN 2
       WHEN now() >= c.last_guest_message_at + interval '${REMINDER_AFTER.first}'
        AND now() < c.last_guest_message_at + interval '${REMINDER_AFTER.firstUntil}' THEN 1 END`;
const NOT_HANDLED = `
  CASE ${STAGE} WHEN 1 THEN o.reminder_1_at IS NULL WHEN 2 THEN o.reminder_2_at IS NULL
    ELSE false END`;
const TABLES = `
  booking.concierge_conversations c, booking.concierge_connections k,
  booking.concierge_settings s`;

// An offer made 23 hours ago or more has no reminder left (its guest wrote before it), so the
// sweep reads only the offers of the last 23 hours.
const DUE = `
  SELECT o.id AS "offerId", ${STAGE} AS stage
    FROM booking.concierge_offers o, ${TABLES}
   WHERE o.created_at > now() - interval '${REMINDER_AFTER.last}' AND ${OPEN} AND ${NOT_HANDLED}
   ORDER BY c.last_guest_message_at, o.id
   LIMIT $1`;

const CLAIM = `
  UPDATE booking.concierge_offers o
     SET reminder_1_at = CASE WHEN $2::int = 1 THEN now() ELSE o.reminder_1_at END,
         reminder_2_at = CASE WHEN $2::int = 2 THEN now() ELSE o.reminder_2_at END,
         reminder_token_hash = COALESCE($3::text, o.reminder_token_hash)
    FROM ${TABLES}
   WHERE o.id = $1 AND ${OPEN} AND ${STAGE} = $2::int AND ${NOT_HANDLED}
  RETURNING c.id AS "conversationId", c.property_id AS "propertyId",
            c.connection_id AS "connectionId", k.channel,
            k.external_account_id AS "externalAccountId", c.guest_external_id AS "guestExternalId",
            CASE WHEN c.replies_day = ${TODAY} THEN c.replies_on_day ELSE 0 END AS "repliesToday"`;

// As a claimed turn counts its reply (store.ts UPDATE_CONVERSATION), without the version.
const COUNT_REPLY = `
  UPDATE booking.concierge_conversations c
     SET replies_on_day = CASE WHEN c.replies_day = ${TODAY} THEN c.replies_on_day + 1 ELSE 1 END,
         replies_day = ${TODAY}, updated_at = now()
    FROM booking.concierge_offers o, booking.concierge_connections k,
         booking.concierge_settings s
   WHERE o.id = $1 AND ${OPEN}`;

export function createPgReminderStore(pool: pg.Pool): ReminderStore {
  return {
    async due(limit) {
      const { rows } = await pool.query<DueReminder>(DUE, [limit]);
      return rows;
    },
    async claim(due, linkHash) {
      const { rows } = await pool.query<ClaimedReminder>(CLAIM, [due.offerId, due.stage, linkHash]);
      return rows[0] ?? null;
    },
    async countReply(offerId) {
      return ((await pool.query(COUNT_REPLY, [offerId])).rowCount ?? 0) === 1;
    },
  };
}

type SendFailure = Extract<SendResult, { ok: false }>["reason"];

export type ReminderOutcome =
  | "sent"
  | "over_limit"
  | "not_connected"
  | "no_booking_page"
  | "not_free"
  | "superseded"
  | SendFailure;

export type ReminderRun = { handled: number } & Partial<Record<ReminderOutcome, number>>;

export function createReminders(deps: {
  reminders: ReminderStore;
  offers: Pick<ConciergeOffers, "readById">;
  store: Pick<ConciergeStore, "findActiveConnection" | "hotelRepliesToday">;
  /** The live stay search, as the offer page runs it. */
  search(input: LiveStaySearch): Promise<LiveStaySearchResult>;
  /** The hotel's live booking page (https origin); null without one. */
  bookingPage(propertyId: string): Promise<string | null>;
  /** The core's send: records what went out as Concierge's (PMS Inbox, own echoes). */
  send(
    connection: ActiveConnection,
    guestExternalId: string,
    conversationId: string,
    messages: readonly OutboundMessage[],
  ): Promise<SendFailure | null>;
  now?: () => Date;
}) {
  const now = deps.now ?? (() => new Date());

  async function remind(due: DueReminder): Promise<ReminderOutcome | null> {
    // Pick 3A: reminder 2 carries a second link to the offer, as the first can't be sent again.
    const token = due.stage === 2 ? newOfferToken() : null;
    const claimed = await deps.reminders.claim(due, token && offerTokenHash(token));
    if (!claimed) return null;
    // shortcut: the hotel's count is read, not locked, as for a guest's turn (core.ts).
    if (
      claimed.repliesToday >= CONCIERGE_LIMITS.repliesPerGuestDay ||
      (await deps.store.hotelRepliesToday(claimed.propertyId)) >=
        CONCIERGE_LIMITS.repliesPerHotelDay
    )
      return "over_limit";
    const connection = await deps.store.findActiveConnection(
      claimed.channel,
      claimed.externalAccountId,
    );
    // Also a hotel taken off the allowed list (runtime.ts), or a newer connection of the account.
    if (connection?.id !== claimed.connectionId) return "not_connected";
    const bookingPage = await deps.bookingPage(claimed.propertyId);
    if (!bookingPage) return "no_booking_page";
    const offer = await deps.offers.readById(due.offerId);
    if (!offer) return "superseded";
    // As the offer page checks it: one search per room, so "still free" is true when it is sent.
    const at = now();
    const searches: LiveStaySearchResult[] = [];
    if (isOfferOpen(offer, at))
      for (const room of offer.rooms) {
        const search = offerRoomSearch(offer, room.roomTypeId, offer.propertyId);
        if (search) searches.push(await deps.search(search));
      }
    const view = offerView(offer, searches, at);
    if (view.state !== "active") return "not_free";
    const messages = reminderMessages(
      due.stage,
      view,
      firstName(offer.guestName),
      token && offerLink(bookingPage, token),
    );
    if (!(await deps.reminders.countReply(due.offerId))) return "superseded";
    return (
      (await deps.send(connection, claimed.guestExternalId, claimed.conversationId, messages)) ??
      "sent"
    );
  }

  return {
    /** Handles up to `limit` due reminders. Once marked handled, a reminder that fails isn't sent
     * again. */
    async run(limit = 20, stopped: () => boolean = () => false): Promise<ReminderRun> {
      const run: ReminderRun = { handled: 0 };
      for (const due of await deps.reminders.due(limit)) {
        // Shutting down: the rest waits for the next run.
        if (stopped()) break;
        let outcome: ReminderOutcome | null;
        try {
          outcome = await remind(due);
        } catch {
          outcome = "failed";
        }
        if (!outcome) continue;
        run.handled += 1;
        run[outcome] = (run[outcome] ?? 0) + 1;
      }
      return run;
    },
  };
}

export const CONCIERGE_REMINDER_INTERVAL_MS = 60_000;
