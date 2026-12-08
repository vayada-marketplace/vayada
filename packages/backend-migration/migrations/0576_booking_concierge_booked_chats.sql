-- Migration: 0576_booking_concierge_booked_chats
-- Owner: booking / VAY-2549
--
-- When a booking from a Concierge offer is confirmed, Concierge marks the guest's chat as booked
-- and, while Instagram's 24-hour window is open, thanks the guest in the chat
-- (concierge/bookingConfirmations.ts).
--
-- - concierge_offers.confirmed_booking_id: the booking whose confirmation Concierge has handled,
--   sent or not. One confirmation per booking, also when several app tasks look at once.
-- - concierge_conversations.booking_id: the booking that made the chat "booked". The Concierge
--   page reads the booking's value from the booking itself, so it stays right when the hotel
--   changes or cancels the booking.
--
-- No foreign keys, as for concierge_offers.booking_id (0574). A chat made anonymous (deletion
-- request, 12 months) loses its booking_id with the guest's other details, so nothing links an
-- anonymous chat to a named booking; its status stays.

SET LOCAL lock_timeout = '5s';

-- The chats' table first, then the offers', in the order the app locks them.
ALTER TABLE booking.concierge_conversations ADD COLUMN booking_id UUID;
ALTER TABLE booking.concierge_offers ADD COLUMN confirmed_booking_id UUID;

COMMENT ON COLUMN booking.concierge_offers.confirmed_booking_id IS
  'VAY-2549: the booking (booking.guest_bookings.id) whose chat confirmation Concierge handled, sent or not.';
COMMENT ON COLUMN booking.concierge_conversations.booking_id IS
  'VAY-2549: the confirmed booking that marked this chat booked; its value is read from the booking.';
