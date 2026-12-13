-- VAY-2657 (self-serve part 3, screen 3): connect talks to Channex between two short transactions, so no
-- database connection or row lock is held while Channex answers.
-- - A step takes a lease on the channel's row first. Only its holder writes the result, and a step whose
--   process died is free again when the lease runs out.
-- - `create_sent_at` is written before the create goes to Channex and stays, also through the owner's Retry:
--   a channel may exist there that we haven't seen yet, so Channex is read before any other create.
-- - One Channex channel belongs to one hotel's row. An Airbnb account shared by two hotels would otherwise
--   let one hotel's pause or go live change the other's.
--
-- Only the API runtime login uses this table (0584). No worker grant, policy or trigger, so no worker digest
-- moves.
SET LOCAL lock_timeout = '5s';

ALTER TABLE pms.channex_self_serve_channels
  ADD COLUMN lease_id UUID,
  ADD COLUMN lease_until TIMESTAMPTZ,
  ADD COLUMN create_sent_at TIMESTAMPTZ,
  ADD CONSTRAINT channex_self_serve_channels_lease CHECK ((lease_id IS NULL) = (lease_until IS NULL));

CREATE UNIQUE INDEX channex_self_serve_channels_channex_channel
  ON pms.channex_self_serve_channels (channex_channel_id);
