import type pg from "pg";

import { ENDED_BOOKING_STATES, OFFER_LINK_IS, offerTokenHash } from "./offers.js";

/** VAY-2545: what a booking from a Concierge offer records (booking_metadata.conciergeOffer): the
 * offer, its chat's channel and, when it counts, the offer's perk (free, the hotel gives it). */
export type ConciergeBookingMark = { offerId: string; channel: "instagram"; perk?: string };

/**
 * VAY-2545: the Concierge offer a new booking came from. "Book this offer" carries the offer link's
 * secret into the checkout, which sends it with the booking. Inside the booking's own transaction,
 * before the booking is written, the offer takes the booking when it is this hotel's, still current
 * (not replaced, not expired), for the same dates and only its rooms at their rates, and not held by another
 * booking that is still on (one offer gives one booking; a booking that lapses, is declined or is
 * cancelled frees it). The booking is then marked with the result. The perk comes with it when the
 * booking's price was quoted before the perk's deadline: the held price keeps the perk (decision
 * 272, 2A), and the acceptance itself refuses a quote that is no longer held.
 *
 * Either of the offer's links counts (VAY-2550: reminder 2 sends a second one).
 *
 * Anything else (no secret, a forged, expired, replaced or used one, other dates or rooms) gives
 * null and the booking goes on as usual. So does an offer another transaction holds right now: the
 * lock doesn't wait, so a booking never stands behind Concierge. Any other database error fails the
 * booking's transaction like its other writes.
 */
export async function claimConciergeOffer(
  client: Pick<pg.PoolClient, "query">,
  token: unknown,
  booking: {
    id: string;
    propertyId: string;
    checkIn: string;
    checkOut: string;
    /** Each booked room with its rate (the quote's pricing offer id, as the offer's `rateId`). */
    rooms: readonly { roomTypeId: string; rateId: string }[];
    /** When the booking's price was quoted. */
    quotedAt: string;
  },
): Promise<ConciergeBookingMark | null> {
  const hash = offerTokenHash(token);
  if (!hash || !booking.rooms.length) return null;
  await client.query("SAVEPOINT concierge_offer");
  let offer:
    | {
        id: string;
        checkIn: string;
        checkOut: string;
        rooms: { roomTypeId?: unknown; rateId?: unknown }[];
        bookingId: string | null;
        channel: string;
        perk: string | null;
        perkUntil: Date | null;
      }
    | undefined;
  try {
    offer = (
      await client.query(
        `SELECT o.id, o.check_in::text AS "checkIn", o.check_out::text AS "checkOut", o.rooms,
                o.booking_id AS "bookingId", k.channel, o.perk, o.perk_until AS "perkUntil"
           FROM booking.concierge_offers o
           JOIN booking.concierge_conversations c ON c.id = o.conversation_id
           JOIN booking.concierge_connections k ON k.id = c.connection_id
          WHERE ${OFFER_LINK_IS("$1")} AND c.property_id = $2
            AND o.replaced_at IS NULL AND o.expires_at > now()
            FOR NO KEY UPDATE OF o NOWAIT`,
        [hash, booking.propertyId],
      )
    ).rows[0];
  } catch (error) {
    // 55P03: another transaction holds the offer (another booking with it, or Concierge itself).
    if ((error as { code?: unknown }).code !== "55P03") throw error;
    await client.query("ROLLBACK TO SAVEPOINT concierge_offer");
    await client.query("RELEASE SAVEPOINT concierge_offer");
    return null;
  }
  const offered = new Set(
    offer?.rooms.map((room) => JSON.stringify([room.roomTypeId, room.rateId])),
  );
  if (
    !offer ||
    offer.channel !== "instagram" ||
    offer.checkIn !== booking.checkIn ||
    offer.checkOut !== booking.checkOut ||
    !booking.rooms.every((room) => offered.has(JSON.stringify([room.roomTypeId, room.rateId]))) ||
    !(
      offer.bookingId === null ||
      offer.bookingId === booking.id ||
      (await bookingEnded(client, offer.bookingId))
    )
  ) {
    // Nothing taken: the offer's row lock goes with the savepoint, so the rest of this booking's
    // transaction (a card payment's call too) doesn't hold it.
    await client.query("ROLLBACK TO SAVEPOINT concierge_offer");
    await client.query("RELEASE SAVEPOINT concierge_offer");
    return null;
  }
  await client.query("UPDATE booking.concierge_offers SET booking_id = $2 WHERE id = $1", [
    offer.id,
    booking.id,
  ]);
  await client.query("RELEASE SAVEPOINT concierge_offer");
  const quotedAt = Date.parse(booking.quotedAt);
  return {
    offerId: offer.id,
    channel: "instagram",
    ...(offer.perk && offer.perkUntil && quotedAt < offer.perkUntil.getTime()
      ? { perk: offer.perk }
      : {}),
  };
}

async function bookingEnded(client: Pick<pg.PoolClient, "query">, bookingId: string) {
  const { rowCount } = await client.query(
    `SELECT 1 FROM booking.guest_bookings
      WHERE id = $1 AND lifecycle_status NOT IN (${ENDED_BOOKING_STATES})`,
    [bookingId],
  );
  return !rowCount;
}
