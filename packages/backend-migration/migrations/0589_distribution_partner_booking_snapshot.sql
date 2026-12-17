-- Migration: 0589_distribution_partner_booking_snapshot
-- Owner: distribution / VAY-2440
--
-- Catch-up reads for connected partner apps (contract "What Vayada accepts and sends", section 3,
-- "Catching up"): GET /partner/v1/bookings and /partner/v1/bookings/{bookingId} answer with the
-- booking exactly as the last event sent it, version included. The every-minute sweep (VAY-2438)
-- now keeps that booking body here next to its version and hash. No guest data: it is the event's
-- booking object. Rows written before this migration stay NULL (no backfill; coordinator's yes of
-- 2026-12-17) and are not listed until the booking changes again.
--
-- Existing table: the API login's table-level DML covers the new column.

SET LOCAL lock_timeout = '5s';

ALTER TABLE distribution.partner_booking_states
  ADD COLUMN snapshot JSONB,
  ADD CONSTRAINT chk_distribution_partner_booking_states_snapshot
    CHECK (snapshot IS NULL OR jsonb_typeof(snapshot) = 'object');
