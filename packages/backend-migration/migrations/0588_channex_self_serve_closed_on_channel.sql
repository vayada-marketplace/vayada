-- VAY-2712: the Booking.com rates that a self-serve channel keeps mapped in Channex with "no sales".
-- Booking.com keeps its own values for a rate that Channex doesn't map. A send that leaves out a rate the
-- channel had mapped (the owner placed it on no offer, or put its room on "Don't sell") keeps that mapping with
-- "no sales", so the rate is closed instead of selling at the last values Channex sent. Written with `applied`,
-- once Channex shows the send: each {externalRoomId, externalRateId}. The matching screen leaves these out of
-- its note about rates the owner has to close in the Booking.com extranet.
--
-- Only the API runtime login uses this table (0584). No worker grant, policy or trigger, so no worker digest
-- moves.
SET LOCAL lock_timeout = '5s';

ALTER TABLE pms.channex_self_serve_channels
  ADD COLUMN closed_on_channel JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (
    jsonb_typeof(closed_on_channel) = 'array' AND octet_length(closed_on_channel::text) <= 65536);
