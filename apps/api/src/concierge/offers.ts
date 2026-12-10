import { createHash, randomBytes } from "node:crypto";

import type pg from "pg";

import { parseLiveStaySearch, type LiveStaySearchResult } from "../domains/liveStaySearch.js";

/**
 * VAY-2543: Concierge's personal offers. Concierge sends a guest a link to an offer page: up to 3
 * rooms for their dates, the total it showed for each, and an optional perk until a deadline. The
 * link's secret is shown once; only its hash is stored. One offer per conversation is current, and
 * an offer lasts 7 days (approved board note).
 *
 * The offer holds no guest details: the page's first name comes from the conversation, so a
 * deletion request and the 12-month anonymising remove it there. No price quote is stored
 * (VAY-2538): when the page opens it checks the rooms again with the live stay search, and the
 * checkout makes its own quote.
 *
 * Whoever sends offers (the responder, VAY-2544) creates one only once its turn is claimed, so an
 * offer that is never sent can't replace the one the guest has.
 *
 * VAY-2550: reminder 2 sends the offer again with a second link (`reminder_token_hash`), as the
 * first can't be sent again. Either link opens and books the same offer.
 */
export const OFFER_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;
export const OFFER_ROOMS_MAX = 3;

export type OfferRoom = {
  roomTypeId: string;
  /** The rate's own id as the live stay search gives it (`LiveStayRate.rateId`): its key changes
   * each time the hotel saves prices, this doesn't. */
  rateId: string;
  name: string;
  /** The stay's total shown to the guest, in minor units of `currency`. */
  totalMinor: string;
};

export type NewOffer = {
  conversationId: string;
  checkIn: string;
  checkOut: string;
  adults: number;
  childAges: readonly number[];
  currency: string;
  rooms: readonly OfferRoom[];
  perk: { label: string; until: Date } | null;
};

export type StoredOffer = {
  id: string;
  propertyId: string;
  /** The conversation's guest name; null once it is anonymous or never known. */
  guestName: string | null;
  /** The hotel's Instagram account the guest wrote to, for "Ask for a new offer". */
  instagramUsername: string | null;
  checkIn: string;
  checkOut: string;
  adults: number;
  childAges: number[];
  currency: string;
  rooms: OfferRoom[];
  perk: string | null;
  perkUntil: Date | null;
  expiresAt: Date;
  replacedAt: Date | null;
  /** VAY-2545: the booking the offer gave, while it is on; null otherwise. */
  bookingReference: string | null;
  /** That booking's (first) room. */
  bookedRoomTypeId: string | null;
  /** That booking isn't confirmed yet: its payment or the hotel's answer (a request waits in
   * pending_payment too) is still to come. */
  bookingPending: boolean;
};

/** 32 random bytes as base64url: 43 characters. */
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

export function newOfferToken(): string {
  return randomBytes(32).toString("base64url");
}

/** The offer page on the hotel's booking page (https origin). */
export function offerLink(bookingPage: string, token: string): string {
  return `${bookingPage}/en/offer/${encodeURIComponent(token)}`;
}

/** The stored hash of a link's secret; null when it isn't one. */
export function offerTokenHash(token: unknown): string | null {
  return typeof token === "string" && TOKEN.test(token)
    ? createHash("sha256").update(token).digest("hex")
    : null;
}

const MINOR = /^(0|[1-9]\d{0,17})$/;
/** A booking in one of these no longer holds its offer (VAY-2545). */
export const ENDED_BOOKING_STATES = "'canceled', 'declined', 'expired'";
/** Any property id: the offer's own comes from its conversation. */
const ANY_PROPERTY = "00000000-0000-4000-8000-000000000000";

/** The live stay search the page runs for one of the offer's rooms. */
export function offerRoomSearch(
  offer: Pick<NewOffer, "checkIn" | "checkOut" | "adults" | "childAges">,
  roomTypeId: string,
  propertyId = ANY_PROPERTY,
) {
  return parseLiveStaySearch({
    propertyId,
    stay: { checkIn: offer.checkIn, checkOut: offer.checkOut },
    adults: offer.adults,
    childAges: offer.childAges,
    roomTypeId,
  });
}

/** Throws on an offer the table would refuse, or the page could not search (more than 30 nights,
 * say), so a caller's mistake is plain. */
function checkNewOffer(offer: NewOffer): void {
  const valid =
    offer.adults <= 30 &&
    offer.childAges.length <= 10 &&
    /^[A-Z]{3}$/.test(offer.currency) &&
    offer.rooms.length >= 1 &&
    offer.rooms.length <= OFFER_ROOMS_MAX &&
    new Set(offer.rooms.map((room) => room.roomTypeId)).size === offer.rooms.length &&
    offer.rooms.every(
      (room) =>
        offerRoomSearch(offer, room.roomTypeId) !== null &&
        room.rateId.length > 0 &&
        room.name.trim().length > 0 &&
        MINOR.test(room.totalMinor),
    ) &&
    (!offer.perk || (offer.perk.label.trim().length >= 1 && offer.perk.label.length <= 120));
  if (!valid) throw new Error("Invalid Concierge offer");
}

/** Either of the offer's links (VAY-2550). */
export const OFFER_LINK_IS = (hash: string) =>
  `(o.token_hash = ${hash} OR o.reminder_token_hash = ${hash})`;

const READ = (where: string) => `
  SELECT o.id, c.property_id AS "propertyId", c.guest_display_name AS "guestName",
         k.username AS "instagramUsername",
         o.check_in::text AS "checkIn", o.check_out::text AS "checkOut", o.adults,
         o.child_ages AS "childAges", o.currency, o.rooms, o.perk, o.perk_until AS "perkUntil",
         o.expires_at AS "expiresAt", o.replaced_at AS "replacedAt",
         b.public_reference AS "bookingReference",
         b.booking_metadata->'pricingSelections'->0->>'roomTypeId' AS "bookedRoomTypeId",
         COALESCE(b.lifecycle_status IN ('draft', 'pending_payment'), false)
           AS "bookingPending"
    FROM booking.concierge_offers o
    JOIN booking.concierge_conversations c ON c.id = o.conversation_id
    LEFT JOIN booking.concierge_connections k ON k.id = c.connection_id
    -- VAY-2545: the booking it gave, while that is on (offerBooking.ts).
    LEFT JOIN booking.guest_bookings b
      ON b.id = o.booking_id AND b.property_id = c.property_id
     AND b.lifecycle_status NOT IN (${ENDED_BOOKING_STATES})
   WHERE ${where}`;

// Only a current, unexpired offer counts as opened, and only the first time.
const MARK_OPENED = `
  UPDATE booking.concierge_offers o SET opened_at = now()
    FROM booking.concierge_conversations c
   WHERE ${OFFER_LINK_IS("$1")} AND c.id = o.conversation_id AND c.property_id = $2
     AND o.opened_at IS NULL AND o.replaced_at IS NULL AND o.expires_at > now()
  RETURNING o.id`;

export type ConciergeOffers = {
  /** The new offer and its link's secret; null when the conversation is gone or anonymous. */
  create(offer: NewOffer, now: Date): Promise<{ offerId: string; token: string } | null>;
  read(token: string): Promise<StoredOffer | null>;
  /** VAY-2550: the offer a reminder is for. */
  readById(offerId: string): Promise<StoredOffer | null>;
  /** True the first time a current offer of this hotel is opened. */
  markOpened(token: string, propertyId: string): Promise<boolean>;
};

export function createPgConciergeOffers(pool: pg.Pool): ConciergeOffers {
  return {
    async create(offer, now) {
      checkNewOffer(offer);
      const token = newOfferToken();
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        // Offers for one conversation one at a time. The lock leaves the conversation's version
        // alone, so Concierge's own claim on it (core.ts) still holds.
        const { rowCount } = await client.query(
          `SELECT 1 FROM booking.concierge_conversations
            WHERE id = $1 AND anonymised_at IS NULL FOR NO KEY UPDATE`,
          [offer.conversationId],
        );
        if (!rowCount) {
          await client.query("ROLLBACK");
          return null;
        }
        await client.query(
          `UPDATE booking.concierge_offers SET replaced_at = $2
            WHERE conversation_id = $1 AND replaced_at IS NULL`,
          [offer.conversationId, now],
        );
        const { rows } = await client.query<{ id: string }>(
          `INSERT INTO booking.concierge_offers
             (conversation_id, token_hash, check_in, check_out, adults, child_ages, rooms, currency,
              perk, perk_until, expires_at, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING id`,
          [
            offer.conversationId,
            offerTokenHash(token),
            offer.checkIn,
            offer.checkOut,
            offer.adults,
            offer.childAges,
            JSON.stringify(
              offer.rooms.map(({ roomTypeId, rateId, name, totalMinor }) => ({
                roomTypeId,
                rateId,
                name: name.trim(),
                totalMinor,
              })),
            ),
            offer.currency,
            offer.perk?.label.trim() ?? null,
            offer.perk?.until ?? null,
            new Date(now.getTime() + OFFER_LIFETIME_MS),
            now,
          ],
        );
        await client.query("COMMIT");
        return { offerId: rows[0]!.id, token };
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    },
    async read(token) {
      const hash = offerTokenHash(token);
      if (!hash) return null;
      const { rows } = await pool.query<StoredOffer>(READ(OFFER_LINK_IS("$1")), [hash]);
      return rows[0] ?? null;
    },
    async readById(offerId) {
      const { rows } = await pool.query<StoredOffer>(READ("o.id = $1"), [offerId]);
      return rows[0] ?? null;
    },
    async markOpened(token, propertyId) {
      const hash = offerTokenHash(token);
      if (!hash) return false;
      return ((await pool.query(MARK_OPENED, [hash, propertyId])).rowCount ?? 0) > 0;
    },
  };
}

export type OfferRoomView = {
  roomTypeId: string;
  /** The rate's key now, for the checkout; null when gone. */
  publicOfferKey: string | null;
  name: string;
  /** "gone": no longer bookable for these dates (booked by someone else, closed, or removed). */
  status: "available" | "gone";
  shownTotalMinor: string;
  /** The total now; null when gone, or when the search couldn't price it. */
  totalMinor: string | null;
  freeCancellationUntil: string | null;
  /** Free rooms of this type, only when 3 or fewer. */
  roomsLeft: number | null;
};

/** What the offer page shows. "expired": over 7 days, or a newer offer replaced it. "booked": the
 * offer gave a booking that is still on (VAY-2545), whatever else holds; its room leads. */
export type OfferView = {
  state: "active" | "sold_out" | "expired" | "booked";
  guestFirstName: string | null;
  instagramUsername: string | null;
  checkIn: string;
  checkOut: string;
  adults: number;
  childAges: number[];
  currency: string;
  rooms: OfferRoomView[];
  /** A bookable room's total differs from the one shown. */
  priceChanged: boolean;
  perk: { label: string; until: string; active: boolean } | null;
  expiresAt: string;
  /** For the perk's countdown: the page counts from the server's clock, not the phone's. */
  serverNow: string;
  /** "booked": the booking's reference, for "View my booking". */
  bookingReference: string | null;
  /** "booked", but not confirmed yet (its payment or the hotel's answer is still to come): the page
   * doesn't say "booked" or "confirmation in your email" then. */
  bookingPending: boolean;
};

/** "Anna" from "Anna Müller"; null for a name that isn't one (an emoji, a handle, a business). */
export function guestFirstName(name: string | null): string | null {
  const first = name?.trim().split(/\s+/)[0] ?? "";
  return /^\p{Lu}[\p{L}'’-]{1,29}$/u.test(first) ? first : null;
}

/** Over 7 days old, or a newer offer for the conversation replaced it. */
export function isOfferExpired(offer: Pick<StoredOffer, "expiresAt" | "replacedAt">, now: Date) {
  return offer.replacedAt !== null || offer.expiresAt <= now;
}

/** The live stay search is needed: the offer is neither expired nor booked. */
export function isOfferOpen(
  offer: Pick<StoredOffer, "expiresAt" | "replacedAt" | "bookingReference">,
  now: Date,
) {
  return !offer.bookingReference && !isOfferExpired(offer, now);
}

/**
 * The offer as it stands now. `searches`: the live stay search for each of its rooms
 * (`offerRoomSearch`); none when the offer isn't open. A stay that has begun counts as expired.
 */
export function offerView(
  offer: StoredOffer,
  searches: readonly LiveStaySearchResult[],
  now: Date,
): OfferView {
  const booked = offer.bookingReference !== null;
  const expired =
    booked || isOfferExpired(offer, now) || searches.some((search) => search.status === "past");
  // Booked: the booked room first.
  const shownRooms = booked
    ? [...offer.rooms].sort(
        (a, b) =>
          Number(b.roomTypeId === offer.bookedRoomTypeId) -
          Number(a.roomTypeId === offer.bookedRoomTypeId),
      )
    : offer.rooms;
  const rooms: OfferRoomView[] = shownRooms.map((shown) => {
    const room = searches
      .flatMap((search) => search.rooms)
      .find((candidate) => candidate.roomTypeId === shown.roomTypeId);
    const rate =
      room?.status === "available"
        ? room.rates.find(
            (candidate) =>
              candidate.rateId === shown.rateId && candidate.currency === offer.currency,
          )
        : undefined;
    return {
      roomTypeId: shown.roomTypeId,
      publicOfferKey: !expired && rate ? rate.publicOfferKey : null,
      name: room?.name ?? shown.name,
      status: !expired && rate ? "available" : "gone",
      shownTotalMinor: shown.totalMinor,
      totalMinor: !expired && rate ? rate.totalMinor : null,
      freeCancellationUntil: !expired && rate ? rate.freeCancellationUntil : null,
      roomsLeft: !expired && rate ? (room?.roomsLeft ?? null) : null,
    };
  });
  const available = rooms.filter((room) => room.status === "available");
  return {
    state: booked ? "booked" : expired ? "expired" : available.length ? "active" : "sold_out",
    guestFirstName: guestFirstName(offer.guestName),
    instagramUsername: offer.instagramUsername,
    checkIn: offer.checkIn,
    checkOut: offer.checkOut,
    adults: offer.adults,
    childAges: offer.childAges,
    currency: offer.currency,
    rooms,
    priceChanged: available.some(
      (room) => room.totalMinor !== null && room.totalMinor !== room.shownTotalMinor,
    ),
    perk:
      offer.perk && offer.perkUntil
        ? {
            label: offer.perk,
            until: offer.perkUntil.toISOString(),
            active: !expired && offer.perkUntil > now,
          }
        : null,
    expiresAt: offer.expiresAt.toISOString(),
    serverNow: now.toISOString(),
    bookingReference: offer.bookingReference,
    bookingPending: booked && offer.bookingPending,
  };
}
