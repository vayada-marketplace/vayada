-- VAY-2654: a hotel that connects its channel manager itself (self-serve, VAY-2652) binds its Channex
-- property with its own claim source. Like handover, it counts for PMS_CHANNEX_OWNERSHIP=claims;
-- enable claims (Booking Admin's Airbnb import) never do. No policy, trigger or function changes.
SET LOCAL lock_timeout = '5s';
ALTER TABLE pms.channel_binding_claims
  DROP CONSTRAINT channel_binding_claims_claim_source_check,
  ADD CONSTRAINT channel_binding_claims_claim_source_check
    CHECK (claim_source IN ('migration', 'enable', 'adoption', 'repair', 'handover', 'self_serve'));
