-- VAY-2657 (self-serve part 3, screen 3): connect talks to Channex between two short transactions, so no
-- database connection or row lock is held while Channex answers.
-- - A step takes a lease on the channel's row first. Only its holder writes the result, and a step whose
--   process died is free again when the lease runs out.
-- - `create_sent_at` is written before the create goes to Channex and stays, also through the owner's Retry:
--   a channel may exist there that we haven't seen yet, so Channex is read before any other create.
-- - `create_ref` is our own id for the hotel's channel, and part of its title in Channex. Only a channel
--   that carries it was made by us. (Airbnb's channels carry the id of their sign-in.)
-- - `returned_at`: when Airbnb first sent the owner back signed in. Channex may show the new channel a
--   moment later.
-- - One Channex channel belongs to one hotel's row. An Airbnb account shared by two hotels would otherwise
--   let one hotel's pause or go live change the other's.
--
-- Only the API runtime login uses these tables (0584). No worker grant, policy or trigger, so no worker digest
-- moves.
SET LOCAL lock_timeout = '5s';

ALTER TABLE pms.channex_self_serve_channels
  ADD COLUMN lease_id UUID,
  ADD COLUMN lease_until TIMESTAMPTZ,
  ADD COLUMN create_sent_at TIMESTAMPTZ,
  ADD COLUMN create_ref UUID,
  ADD CONSTRAINT channex_self_serve_channels_lease CHECK ((lease_id IS NULL) = (lease_until IS NULL)),
  ADD CONSTRAINT channex_self_serve_channels_create_ref CHECK (
    create_sent_at IS NULL OR create_ref IS NOT NULL);

ALTER TABLE pms.channex_self_serve_airbnb_sign_ins ADD COLUMN returned_at TIMESTAMPTZ;

CREATE UNIQUE INDEX channex_self_serve_channels_channex_channel
  ON pms.channex_self_serve_channels (channex_channel_id);
