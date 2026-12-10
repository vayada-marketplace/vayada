import type pg from "pg";

import {
  BookingEmailProviderError,
  type BookingEmailDelivery,
} from "../jobs/bookingEmailDelivery.js";
import { hotelBookingEmailSql } from "../jobs/bookingEmails.js";
import { LOST_EMAIL_MARK } from "./connections.js";
import { askedAbout, askedAboutText } from "./askedAbout.js";
import { CONCIERGE_LIMITS } from "./core.js";

/**
 * VAY-2552 part 2: Concierge's emails to the hotel, texts from the design page
 * https://app.paradev.com/page/concierge-alerts-for-hotels-6l3zlc
 * - A chat handed to the team.
 * - Instagram's connection lost (Meta refused the token, its data access ended, or the app was
 *   removed): Concierge is paused until the hotel reconnects.
 * - Meta's data access ends within 14 days: reconnect by then.
 * Plain text, for what happened in the last day only, so an outage never sends old news. Each email
 * goes once: the provider drops a repeated idempotency key, and the row's *_emailed_at mark stops
 * the next run. Only for hotels that have gone live with Concierge.
 */
export const CONCIERGE_HOTEL_ALERT_INTERVAL_MS = 60_000;
export const RECONNECT_REMINDER_DAYS = 14;

type Queryable = Pick<pg.Pool, "query">;

export type HandoverAlert = {
  id: string;
  handedOverAt: Date;
  reason: string | null;
  guestUsername: string | null;
  guestName: string | null;
  hotelName: string;
  hotelEmail: string | null;
  /** "Email me when a chat is handed over" is on (the hotel's setting, on by default). */
  emailOn: boolean;
  /** The conversation's request: what the guest asked about, as Concierge read it. */
  request: unknown;
};

export type ConnectionAlert = {
  id: string;
  kind: "lost" | "reconnect";
  /** Why it ended (lost only). */
  reason: string | null;
  /** When it ended (lost), or when Meta's data access ends (reconnect). */
  at: Date;
  username: string | null;
  hotelName: string;
  timeZone: string | null;
  hotelEmail: string | null;
  /** The person who connected Instagram, while they still belong to the hotel's team. */
  connectorEmail: string | null;
};

// Pick 3 (A): the emails are in English. B would choose German by the booking page's language.

// The "Why" line per handover reason; an unknown reason has none.
const HANDOVER_REASONS: Readonly<Record<string, string>> = {
  templates_only: "Concierge sends one first reply for now. Your team answers from there.",
  limit_offers: `Concierge sent ${CONCIERGE_LIMITS.offersPerConversation} offers in this chat, the most per chat.`,
  limit_guest_day: `The guest got ${CONCIERGE_LIMITS.repliesPerGuestDay} replies from Concierge today, the most per day.`,
  limit_hotel_day: `Concierge sent ${CONCIERGE_LIMITS.repliesPerHotelDay} replies for your hotel today, the most per day.`,
  // VAY-2544's rules-first replies (coordinator's yes, 2026-12-09).
  not_a_request: "The guest's message wasn't a booking request.",
  unclear: "Concierge couldn't read the dates or guests after 3 questions.",
  declined_nearest: "The guest didn't want the nearest free dates.",
  after_offer: "The guest wrote again after the offer.",
  group: "The group needs more than one room.",
  nothing_free: "Nothing is free within 60 days of the guest's dates.",
  no_fit: "No room takes the guest's party.",
  not_bookable: "The booking page can't take bookings for these dates.",
  no_booking_page: "The hotel's booking page isn't live, so Concierge couldn't send an offer link.",
  search_failed: "Concierge couldn't check availability just then.",
  nothing_priced: "No room had a price for these dates.",
  full_no_questions_left:
    "Those dates are full and Concierge had no questions left to offer the nearest free ones.",
  asked_for_person: "The guest asked for a person.",
};

/**
 * One line of stored text, at most `max`: no control characters (a forged line), direction marks
 * (text turned around), or line and paragraph separators. Joiners stay, for emoji and names.
 */
const clean = (value: string | null, max = 80) =>
  value
    ?.replace(/[\p{Cc}\u2028\u2029\u200e\u200f\u061c\u202a-\u202e\u2066-\u2069]+/gu, " ")
    .trim()
    .slice(0, max) || null;

/** "24 Nov, 18:02" or "12 Feb" in the hotel's time zone (UTC when it has none or a broken one). */
function hotelDate(at: Date, timeZone: string | null, withTime: boolean): string {
  const options: Intl.DateTimeFormatOptions = {
    day: "numeric",
    month: "short",
    ...(withTime ? { hour: "2-digit", minute: "2-digit", hourCycle: "h23" } : {}),
  };
  try {
    return new Intl.DateTimeFormat("en-GB", { ...options, timeZone: timeZone ?? "UTC" }).format(at);
  } catch {
    return new Intl.DateTimeFormat("en-GB", { ...options, timeZone: "UTC" }).format(at);
  }
}

export function handoverEmail(alert: HandoverAlert): { subject: string; text: string } {
  const username = clean(alert.guestUsername, 64);
  const handle = username ? `@${username}` : null;
  const name = clean(alert.guestName);
  const guest = name && handle ? `${name} (${handle})` : (name ?? handle);
  const why = alert.reason ? HANDOVER_REASONS[alert.reason] : undefined;
  const asked = askedAbout(alert.request, alert.reason);
  const lines = [
    "Hello,",
    "",
    `Concierge handed an Instagram chat to your team at ${clean(alert.hotelName) ?? "your hotel"}.`,
    "",
    // The approved text for a guest Instagram gave neither a name nor a username.
    `Guest: ${guest ?? "a guest on Instagram"}`,
    ...(why ? [`Why: ${why}`] : []),
    ...(asked ? [`Asked about: ${askedAboutText(asked)}`] : []),
    "",
    // The guest's chat in the hotel's Instagram.
    ...(username
      ? ["Please answer the guest in Instagram:", `https://ig.me/m/${encodeURIComponent(username)}`]
      : ["Please answer the guest in Instagram."]),
    "",
    'You get this email because "Email me when a chat is handed over" is on, on the Concierge page in Booking Admin.',
    "vayada",
  ];
  return {
    subject: guest
      ? `Instagram chat for your team: ${handle ?? name}`
      : "Instagram chat for your team",
    text: lines.join("\n"),
  };
}

export function connectionEmail(
  alert: ConnectionAlert,
  bookingAdminOrigin: string,
): { subject: string; text: string } {
  const hotel = clean(alert.hotelName) ?? "your hotel";
  const username = clean(alert.username, 64);
  const account = username ? `@${username} (${hotel})` : hotel;
  const link = `${bookingAdminOrigin}/concierge`;
  if (alert.kind === "lost") {
    const cause =
      alert.reason === "data_access_expired"
        ? "because Meta asks for a new Facebook login every 90 days"
        : "for example after a password change or when access was removed";
    return {
      subject: "Concierge is paused: Instagram is not connected",
      text: [
        "Hello,",
        "",
        `Since ${hotelDate(alert.at, alert.timeZone, true)}, Instagram no longer gives Concierge access to the messages of ${account}, ${cause}.`,
        "",
        "Concierge is paused: new DMs get no automatic reply until you reconnect. Your team still sees and answers every message in Instagram.",
        "",
        "Reconnect Instagram in Booking Admin:",
        link,
        "",
        "vayada",
      ].join("\n"),
    };
  }
  const by = hotelDate(alert.at, alert.timeZone, false);
  return {
    subject: `Reconnect Instagram by ${by} to keep Concierge answering`,
    text: [
      "Hello,",
      "",
      `Meta asks for a new Facebook login every 90 days, so that Concierge keeps access to the messages of ${account}. The next one is due by ${by}.`,
      "",
      `Please reconnect Instagram by ${by}. It takes a minute: open Concierge in Booking Admin, choose Reconnect and log in with Facebook as before.`,
      link,
      "",
      `If you don't, Instagram can stop Concierge's access from ${by}. Concierge then pauses and new DMs get no automatic reply.`,
      "",
      "vayada",
    ].join("\n"),
  };
}

/**
 * Pick 2 (A): a handover goes to the hotel's booking address only; the connection emails also go
 * to the person who connected Instagram (once when it's the same address). The key names the
 * recipient in the email's idempotency key.
 */
export function recipients(
  hotelEmail: string | null,
  connectorEmail: string | null,
): { key: "hotel" | "connector"; to: string }[] {
  const hotel = hotelEmail?.trim() || null;
  const connector = connectorEmail?.trim() || null;
  return [
    ...(hotel ? [{ key: "hotel" as const, to: hotel }] : []),
    ...(connector && connector.toLowerCase() !== hotel?.toLowerCase()
      ? [{ key: "connector" as const, to: connector }]
      : []),
  ];
}

const HOTEL = (propertyId: string) => `
  p.display_name AS "hotelName", (${hotelBookingEmailSql(propertyId)}) AS "hotelEmail"`;

// A hotel that never went live hasn't used Concierge: no news for it.
const WENT_LIVE = (propertyId: string) => `
  EXISTS (SELECT 1 FROM booking.concierge_settings s
           WHERE s.property_id = ${propertyId} AND s.went_live_at IS NOT NULL)`;

// shortcut: no index for these reads. They look at the listed hotels' rows only (the pilot's few
// hotels, CONCIERGE_PROPERTY_IDS), and chats are kept for 12 months.
const HANDOVERS = `
  SELECT c.id, c.handed_over_at AS "handedOverAt", c.status_reason AS reason,
         c.guest_username AS "guestUsername", c.guest_display_name AS "guestName", c.request,
         ${HOTEL("c.property_id")},
         (SELECT s.settings -> 'handoverEmail' IS DISTINCT FROM 'false'::jsonb
            FROM booking.concierge_settings s WHERE s.property_id = c.property_id) AS "emailOn"
    FROM booking.concierge_conversations c
    JOIN hotel_catalog.properties p ON p.id = c.property_id
   WHERE c.property_id = ANY($1::uuid[]) AND c.status = 'handed_over' AND c.anonymised_at IS NULL
     AND c.handed_over_at > now() - interval '1 day' AND c.handover_emailed_at IS NULL
     -- A minute for the guest's name, read from Instagram while the first reply goes out.
     AND c.handed_over_at <= now() - interval '1 minute'
     AND ${WENT_LIVE("c.property_id")}
   ORDER BY c.handed_over_at, c.id
   LIMIT $2`;

// On the hotel's team: an active member of an active hotel group that runs this hotel, with access
// to this hotel (all of the group's hotels, or this one assigned), as Inbox access is checked.
const CONNECTOR = `
  (SELECT u.email FROM identity.users u
    WHERE u.id = k.connected_by_user_id AND u.status = 'active'
      AND EXISTS (
        SELECT 1 FROM identity.organization_resource_links r
          JOIN identity.organizations o
            ON o.id = r.organization_id AND o.kind = 'hotel_group' AND o.status = 'active'
          JOIN identity.organization_memberships m
            ON m.organization_id = o.id AND m.user_id = u.id AND m.status = 'active'
         WHERE r.product = 'hotel_catalog' AND r.resource_type = 'property'
           AND r.resource_id = k.property_id::text AND r.status = 'active'
           AND r.relationship IN ('owner', 'operator', 'front_desk')
           AND (m.property_access_mode = 'all' OR EXISTS (
             SELECT 1 FROM identity.membership_property_assignments a
              WHERE a.membership_id = m.id AND a.property_id = k.property_id)))) AS "connectorEmail"`;

const CONNECTION_COLUMNS = `
  k.id, k.username, ${HOTEL("k.property_id")}, ${CONNECTOR},
  (SELECT l.timezone FROM hotel_catalog.property_locations l
    WHERE l.property_id = k.property_id LIMIT 1) AS "timeZone"`;

// Lost: Meta ended it (the token check, error 190 on a send, the app removed in Facebook), not the
// hotel in Booking Admin, and no other account is connected since. Reconnecting the same account
// reuses the row, which then is active again.
const CONNECTIONS = `
  (SELECT 'lost' AS kind, k.status_reason AS reason, k.ended_at AS at, ${CONNECTION_COLUMNS}
     FROM booking.concierge_connections k
     JOIN hotel_catalog.properties p ON p.id = k.property_id
    WHERE k.property_id = ANY($1::uuid[]) AND k.channel = 'instagram' AND k.status = 'revoked'
      AND k.status_reason IN ('token_invalid', 'data_access_expired', 'app_removed')
      AND k.ended_at > now() - interval '1 day' AND k.lost_emailed_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM booking.concierge_connections a
                       WHERE a.property_id = k.property_id AND a.channel = k.channel
                         AND a.status = 'active')
      AND ${WENT_LIVE("k.property_id")}
    -- Oldest first: the page's note names the latest end the hotel was emailed about.
    ORDER BY k.ended_at, k.id
    LIMIT $2)
  UNION ALL
  (SELECT 'reconnect', NULL, k.data_access_expires_at, ${CONNECTION_COLUMNS}
     FROM booking.concierge_connections k
     JOIN hotel_catalog.properties p ON p.id = k.property_id
    WHERE k.property_id = ANY($1::uuid[]) AND k.channel = 'instagram' AND k.status = 'active'
      AND k.data_access_expires_at > now()
      AND k.data_access_expires_at <= now() + interval '${RECONNECT_REMINDER_DAYS} days'
      AND k.reconnect_emailed_at IS NULL
      AND ${WENT_LIVE("k.property_id")}
    LIMIT $2)`;

export type HotelAlertStore = ReturnType<typeof createPgHotelAlertStore>;

export function createPgHotelAlertStore(pool: Queryable) {
  return {
    async handovers(propertyIds: readonly string[], limit: number): Promise<HandoverAlert[]> {
      return (await pool.query<HandoverAlert>(HANDOVERS, [propertyIds, limit])).rows;
    },
    async connections(propertyIds: readonly string[], limit: number): Promise<ConnectionAlert[]> {
      return (await pool.query<ConnectionAlert>(CONNECTIONS, [propertyIds, limit])).rows;
    },
    // The times were read into a Date, which keeps milliseconds only.
    /** Only the handover it was read for: a later one is due again. */
    async markHandover(alert: HandoverAlert): Promise<void> {
      await pool.query(
        `UPDATE booking.concierge_conversations SET handover_emailed_at = now()
          WHERE id = $1 AND date_trunc('milliseconds', handed_over_at) = $2
            AND handover_emailed_at IS NULL`,
        [alert.id, alert.handedOverAt],
      );
    },
    /**
     * An email about this lost connection went out (to anyone): the Concierge page says so. Kept
     * in the hotel's settings for this connection and end; a later end doesn't match it.
     */
    async markLostEmailSent(alert: ConnectionAlert): Promise<void> {
      await pool.query(
        `UPDATE booking.concierge_settings s
            SET settings = s.settings || jsonb_build_object('lostEmail', ${LOST_EMAIL_MARK})
           FROM booking.concierge_connections k
          WHERE k.id = $1 AND date_trunc('milliseconds', k.ended_at) = $2
            AND s.property_id = k.property_id`,
        [alert.id, alert.at],
      );
    },
    /** Only the end or end date it was read for: a reconnect in between starts again. */
    async markConnection(alert: ConnectionAlert): Promise<void> {
      await pool.query(
        alert.kind === "lost"
          ? `UPDATE booking.concierge_connections SET lost_emailed_at = now()
              WHERE id = $1 AND date_trunc('milliseconds', ended_at) = $2
                AND lost_emailed_at IS NULL`
          : `UPDATE booking.concierge_connections SET reconnect_emailed_at = now()
              WHERE id = $1 AND date_trunc('milliseconds', data_access_expires_at) = $2
                AND status = 'active'
                AND reconnect_emailed_at IS NULL`,
        [alert.id, alert.at],
      );
    },
  };
}

/**
 * `unaddressed`: alerts with nobody to send to (no booking address, and no one else).
 * `failure`: the last send's error message (the provider's HTTP status), for the log.
 */
export type HotelAlertRun = {
  emailed: number;
  failed: number;
  unaddressed: number;
  failure?: string;
};

export function createHotelAlerts(deps: {
  store: HotelAlertStore;
  delivery: Pick<BookingEmailDelivery, "send">;
  /** Booking Admin's origin, for the link to the Concierge page. */
  bookingAdminOrigin: string;
  /** Only these hotels (CONCIERGE_PROPERTY_IDS). */
  propertyIds: readonly string[];
}) {
  /**
   * Sends to each recipient and marks the alert unless one may still go: the provider was down
   * (5xx, 429, no answer). A retry repeats the keys, so the provider drops what already went.
   * `sent` runs first when the email went out to someone, now or before, so a failure there
   * leaves the alert due.
   */
  async function deliver(
    run: HotelAlertRun,
    key: string,
    to: { key: string; to: string }[],
    email: { subject: string; text: string },
    mark: () => Promise<void>,
    onSent?: () => Promise<void>,
  ): Promise<void> {
    let done = true;
    let sent = false;
    if (to.length === 0) run.unaddressed += 1;
    for (const recipient of to) {
      try {
        await deps.delivery.send({
          to: recipient.to,
          ...email,
          idempotencyKey: `${key}:${recipient.key}`,
          emailProduct: "platform",
        });
        run.emailed += 1;
        sent = true;
      } catch (error) {
        const status = error instanceof BookingEmailProviderError ? error.status : 0;
        // The provider has this key already: this email went out before.
        if (status === 409) {
          sent = true;
          continue;
        }
        run.failed += 1;
        run.failure = (error as Error).message;
        // shortcut: a down provider is tried again every minute, for the alert's day (14 days for
        // the reconnect reminder; past the provider's 24 hours a repeat would send again). A
        // refusal (a bad address) is final.
        if (!(status >= 400 && status < 500 && status !== 429)) done = false;
      }
    }
    if (sent && onSent) await onSent();
    if (done) await mark();
  }

  return {
    async run(limit = 20, stopped: () => boolean = () => false): Promise<HotelAlertRun> {
      const run: HotelAlertRun = { emailed: 0, failed: 0, unaddressed: 0 };
      for (const alert of await deps.store.handovers(deps.propertyIds, limit)) {
        if (stopped()) return run;
        // The hotel turned these emails off: done without one, so turning them on again later
        // doesn't send the day's old handovers.
        if (!alert.emailOn) {
          await deps.store.markHandover(alert);
          continue;
        }
        await deliver(
          run,
          `concierge-handover:${alert.id}:${alert.handedOverAt.getTime()}`,
          recipients(alert.hotelEmail, null),
          handoverEmail(alert),
          () => deps.store.markHandover(alert),
        );
      }
      for (const alert of await deps.store.connections(deps.propertyIds, limit)) {
        if (stopped()) return run;
        await deliver(
          run,
          `concierge-${alert.kind}:${alert.id}:${alert.at.getTime()}`,
          recipients(alert.hotelEmail, alert.connectorEmail),
          connectionEmail(alert, deps.bookingAdminOrigin),
          () => deps.store.markConnection(alert),
          // The banner's "We also sent you an email." only once one did.
          alert.kind === "lost" ? () => deps.store.markLostEmailSent(alert) : undefined,
        );
      }
      return run;
    },
  };
}
