-- Migration: 0574_booking_concierge_offer_bookings
-- Owner: booking / VAY-2545
--
-- The booking a Concierge offer gave. "Book this offer" carries the offer link's secret into the
-- checkout; when the booking is made, in its own transaction, a current offer of that hotel for the
-- same dates and rooms takes the booking's id here, and the booking is marked as a Concierge booking
-- (booking_metadata.conciergeOffer). One offer gives one booking: while the booking it names is
-- still on, the offer gives no other. A booking that lapses, is declined or is cancelled frees it.
--
-- No foreign key: the booking is checked by id when the offer is used again, and an id left behind
-- by a removed booking simply frees the offer. Not guest data: the offer's own deletion (guest
-- request, 12-month retention) removes it with the row.

SET LOCAL lock_timeout = '5s';

ALTER TABLE booking.concierge_offers ADD COLUMN booking_id UUID;

COMMENT ON COLUMN booking.concierge_offers.booking_id IS
  'VAY-2545: the booking this offer gave (booking.guest_bookings.id). The offer gives no other while that booking is not canceled, declined or expired.';
