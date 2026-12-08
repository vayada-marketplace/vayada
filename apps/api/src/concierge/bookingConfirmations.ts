import type pg from "pg";

import type { OutboundMessage, SendResult } from "./channel.js";
import { REPLY_WINDOW } from "./inbox.js";
import { guestFirstName } from "./offers.js";
import type { ActiveConnection, ConciergeStore } from "./store.js";

/**
 * VAY-2549: when a booking from a Concierge offer is confirmed (a paid card booking, a request the
 * hotel accepted, a bank transfer that arrived), Concierge marks the guest's chat as booked, and
 * thanks the guest in the chat while Instagram's 24-hour window is open. Outside the window, with
 * Concierge switched off or Instagram disconnected, the chat is still marked booked and nothing is
 * sent. The booking is the record (concierge_offers.booking_id, VAY-2545); a sweep finds the
 * confirmed ones, so a booking's own transaction never waits for Concierge.
 */

export type ConfirmationLanguage = "en" | "de";

export type ConfirmationFacts = {
  firstName: string | null;
  /** The room's name, for a booking of one room; null says "your stay". */
  roomName: string | null;
  checkIn: string;
  checkOut: string;
  reference: string;
  /** The offer's perk as the hotel wrote it, when the booking has it. */
  perk: string | null;
};

const COPY = {
  en: {
    thanks: (name: string | null) => (name ? `Thank you, ${name}!` : "Thank you!"),
    booked: (what: string | null, dates: string) =>
      `${what ?? "Your stay"} is booked for ${dates}.`,
    reference: (reference: string) => `Booking number ${reference}.`,
    email: "Your confirmation is in your email.",
    perk: (perk: string) => `Included with your offer: ${perk}`,
    locale: "en-GB",
    to: "to",
  },
  de: {
    thanks: (name: string | null) => (name ? `Vielen Dank, ${name}!` : "Vielen Dank!"),
    booked: (what: string | null, dates: string) =>
      `${what ?? "Ihr Aufenthalt"} ist vom ${dates} gebucht.`,
    reference: (reference: string) => `Buchungsnummer ${reference}.`,
    email: "Ihre Bestätigung finden Sie in Ihrer E-Mail.",
    perk: (perk: string) => `Im Angebot enthalten: ${perk}`,
    locale: "de-DE",
    to: "bis",
  },
} as const;

/** "Sat 12 to Tue 15 Dec", "Thu 31 Dec to Sat 2 Jan"; German "Sa., 12. bis Di., 15. Dez.". */
export function stayDates(checkIn: string, checkOut: string, language: ConfirmationLanguage) {
  const copy = COPY[language];
  const format = new Intl.DateTimeFormat(copy.locale, {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });
  const parts = (date: string) => {
    const found = Object.fromEntries(
      format.formatToParts(new Date(`${date}T00:00:00Z`)).map((part) => [part.type, part.value]),
    );
    const day =
      language === "de" ? `${found.weekday}, ${found.day}.` : `${found.weekday} ${found.day}`;
    return { day, month: found.month as string };
  };
  const from = parts(checkIn);
  const to = parts(checkOut);
  const start = from.month === to.month ? from.day : `${from.day} ${from.month}`;
  return `${start} ${copy.to} ${to.day} ${to.month}`;
}

export function confirmationText(language: ConfirmationLanguage, facts: ConfirmationFacts) {
  const copy = COPY[language];
  return [
    `${copy.thanks(facts.firstName)} ${copy.booked(facts.roomName, stayDates(facts.checkIn, facts.checkOut, language))}`,
    copy.reference(facts.reference),
    copy.email,
    ...(facts.perk ? [copy.perk(facts.perk)] : []),
  ].join("\n");
}

/** A chat just marked booked, with what the confirmation needs. */
export type BookedChat = {
  conversationId: string;
  propertyId: string;
  connectionId: string;
  channel: ActiveConnection["channel"];
  externalAccountId: string;
  guestExternalId: string;
  /** False once the guest's details were removed (deletion request, 12 months). */
  guestKnown: boolean;
  /** The guest wrote within the last 24 hours (Instagram's window). */
  windowOpen: boolean;
  /** False for a stay that is over (checked out, or past its check-out) when Concierge sees it. */
  stayAhead: boolean;
  facts: ConfirmationFacts;
};

export type BookingConfirmationStore = {
  /** Confirmed bookings from offers whose confirmation isn't handled yet, oldest offer first. */
  due(limit: number): Promise<{ offerId: string; bookingId: string }[]>;
  /**
   * Marks the offer's chat booked with this booking, once per booking. Null when the booking was
   * handled already (another task) or is no longer confirmed.
   */
  markBooked(offerId: string, bookingId: string): Promise<BookedChat | null>;
};

// A booking confirmed and already checked out while the sweep didn't run (Concierge switched off,
// a long deploy) still marks its chat booked; no thank-you after the stay.
const BOOKED = "'confirmed', 'completed'";

// shortcut: no index. The offers table holds the offers of the last 12 months only, and the booking
// is read by its primary key.
const DUE = `
  SELECT o.id AS "offerId", o.booking_id AS "bookingId"
    FROM booking.concierge_offers o
    JOIN booking.guest_bookings b ON b.id = o.booking_id
   WHERE b.lifecycle_status IN (${BOOKED})
     AND o.confirmed_booking_id IS DISTINCT FROM o.booking_id
   ORDER BY o.created_at, o.id
   LIMIT $1`;

// The chat's row is locked before the offer's, as when an offer is made (offers.ts), so the two
// never wait on each other in turn. The offer's update is the claim: a second task that waited on
// the chat finds the offer handled and rolls back.
const MARK_CHAT = `
  UPDATE booking.concierge_conversations c
     SET status = 'booked', status_reason = NULL,
         -- An anonymous chat is never linked to a named booking (deletion request, 12 months).
         booking_id = CASE WHEN c.anonymised_at IS NULL THEN b.id END,
         version = c.version + 1, updated_at = now()
    FROM booking.concierge_offers o, booking.guest_bookings b, booking.concierge_connections k
   WHERE o.id = $1 AND c.id = o.conversation_id AND k.id = c.connection_id
     AND o.booking_id = $2 AND o.confirmed_booking_id IS DISTINCT FROM o.booking_id
     AND b.id = o.booking_id AND b.property_id = c.property_id AND b.lifecycle_status IN (${BOOKED})
  RETURNING c.id AS "conversationId", c.property_id AS "propertyId",
            c.connection_id AS "connectionId", c.guest_external_id AS "guestExternalId",
            c.anonymised_at IS NULL AS "guestKnown",
            b.lifecycle_status = 'confirmed' AND b.check_out > current_date AS "stayAhead",
            COALESCE(c.last_guest_message_at > now() - interval '${REPLY_WINDOW}', false)
              AS "windowOpen",
            c.guest_display_name AS "guestName", k.channel,
            k.external_account_id AS "externalAccountId",
            b.public_reference AS reference, b.check_in::text AS "checkIn",
            b.check_out::text AS "checkOut", b.room_count AS "roomCount",
            b.booking_metadata #>> '{conciergeOffer,perk}' AS perk,
            (SELECT room->>'name' FROM jsonb_array_elements(o.rooms) room
              WHERE room->>'roomTypeId' = b.booking_metadata #>> '{pricingSelections,0,roomTypeId}'
              LIMIT 1) AS "roomName"`;

const CLAIM_OFFER = `
  UPDATE booking.concierge_offers SET confirmed_booking_id = booking_id
   WHERE id = $1 AND booking_id = $2 AND confirmed_booking_id IS DISTINCT FROM booking_id`;

type MarkedRow = Omit<BookedChat, "facts"> & {
  guestName: string | null;
  reference: string;
  checkIn: string;
  checkOut: string;
  roomCount: number;
  perk: string | null;
  roomName: string | null;
};

export function createPgBookingConfirmationStore(pool: pg.Pool): BookingConfirmationStore {
  return {
    async due(limit) {
      const { rows } = await pool.query<{ offerId: string; bookingId: string }>(DUE, [limit]);
      return rows;
    },
    async markBooked(offerId, bookingId) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const { rows } = await client.query<MarkedRow>(MARK_CHAT, [offerId, bookingId]);
        const row = rows[0];
        if (!row || (await client.query(CLAIM_OFFER, [offerId, bookingId])).rowCount !== 1) {
          await client.query("ROLLBACK");
          return null;
        }
        await client.query("COMMIT");
        const { guestName, reference, checkIn, checkOut, roomCount, perk, roomName, ...chat } = row;
        return {
          ...chat,
          facts: {
            firstName: guestFirstName(guestName),
            roomName: roomCount === 1 ? roomName : null,
            checkIn,
            checkOut,
            reference,
            perk: perk?.trim() || null,
          },
        };
      } catch (error) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
    },
  };
}

export type ConfirmationOutcome =
  | "sent"
  | "window_closed"
  | "not_live"
  | "not_connected"
  | "guest_removed"
  | "stay_over"
  | Extract<SendResult, { ok: false }>["reason"];

export type ConfirmationRun = { booked: number } & Partial<Record<ConfirmationOutcome, number>>;

export function createBookingConfirmations(deps: {
  confirmations: BookingConfirmationStore;
  store: Pick<ConciergeStore, "findActiveConnection" | "isLive">;
  /** The core's send: records what went out as Concierge's (PMS Inbox, own echoes). */
  send(
    connection: ActiveConnection,
    guestExternalId: string,
    conversationId: string,
    messages: readonly OutboundMessage[],
  ): Promise<Extract<SendResult, { ok: false }>["reason"] | null>;
  /** English until Concierge knows the guest's language (VAY-2542). */
  language?: ConfirmationLanguage;
}) {
  const language = deps.language ?? "en";

  async function confirm(chat: BookedChat): Promise<ConfirmationOutcome> {
    if (!chat.guestKnown) return "guest_removed";
    if (!chat.stayAhead) return "stay_over";
    if (!chat.windowOpen) return "window_closed";
    if (!(await deps.store.isLive(chat.propertyId))) return "not_live";
    const connection = await deps.store.findActiveConnection(chat.channel, chat.externalAccountId);
    // A chat of an earlier connection of the same account isn't this connection's to write in.
    if (connection?.id !== chat.connectionId) return "not_connected";
    const text = confirmationText(language, chat.facts);
    return (
      (await deps.send(connection, chat.guestExternalId, chat.conversationId, [
        { kind: "text", text },
      ])) ?? "sent"
    );
  }

  return {
    /**
     * Handles up to `limit` confirmed bookings. At most once: a task that stops between marking
     * the chat and sending sends nothing for that booking later.
     */
    async run(limit = 50, stopped: () => boolean = () => false): Promise<ConfirmationRun> {
      const run: ConfirmationRun = { booked: 0 };
      for (const due of await deps.confirmations.due(limit)) {
        // Shutting down: the rest waits for the next run instead of a chat marked and not sent.
        if (stopped()) break;
        const chat = await deps.confirmations.markBooked(due.offerId, due.bookingId);
        if (!chat) continue;
        run.booked += 1;
        const outcome = await confirm(chat);
        run[outcome] = (run[outcome] ?? 0) + 1;
      }
      return run;
    },
  };
}

export const CONCIERGE_CONFIRMATION_INTERVAL_MS = 60_000;

/** Runs the sweep every minute; one run at a time. */
export function startBookingConfirmationWorker(options: {
  /** `stopped` turns true when the worker closes; the run stops between bookings. */
  run(stopped: () => boolean): Promise<ConfirmationRun>;
  intervalMs?: number;
  logger: {
    info(context: ConfirmationRun, message: string): void;
    error(context: { err: unknown }, message: string): void;
  };
}): { runNow(): Promise<void>; close(): Promise<void> } {
  let activeRun: Promise<void> | undefined;
  let closing = false;
  const runNow = (): Promise<void> => {
    if (closing) return Promise.resolve();
    activeRun ??= options
      .run(() => closing)
      .then((run) => {
        if (run.booked > 0) options.logger.info(run, "Concierge marked booked chats");
      })
      .catch((error: unknown) => {
        options.logger.error({ err: error }, "Concierge booking confirmations failed");
      })
      .finally(() => {
        activeRun = undefined;
      });
    return activeRun;
  };
  const timer = setInterval(() => {
    void runNow();
  }, options.intervalMs ?? CONCIERGE_CONFIRMATION_INTERVAL_MS);
  timer.unref();
  return {
    runNow,
    async close() {
      closing = true;
      clearInterval(timer);
      await activeRun;
    },
  };
}
