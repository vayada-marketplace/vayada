-- VAY-2656 (self-serve part 2b): the only change of a Channex claim's source. The set-up creates
-- the hotel's Channex property through the enable command, whose claim says `enable`; while the
-- hotel's set-up is at that step, the API makes it `self_serve` (so the hotel is owned from claims).
-- The claim must be the one the set-up's own enable job created: that job succeeded, and the claim
-- is not older than the job. Any other source change is refused, and each conversion writes an
-- audit row naming the set-up's owner and enable job.
--
-- SECURITY INVOKER: only the API login converts. The Channex worker never changes a source (it only
-- locks claims), and the function returns at once when the source stays. It is a trigger on a table
-- in the worker's privilege matrix, so the worker boundary's catalog digest moves: this ships one
-- release after the image whose CATALOG_DIGESTS accepts it (VAY-2656 part 2b-2a).
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION pms.guard_channex_claim_source() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE
  setup_owner uuid;
  setup_job uuid;
BEGIN
  IF NEW.claim_source IS NOT DISTINCT FROM OLD.claim_source THEN
    RETURN NEW;
  END IF;
  IF OLD.claim_source = 'enable' AND NEW.claim_source = 'self_serve'
    AND OLD.claim_state = 'active' AND NEW.claim_state = 'active'
    AND NEW.property_id = OLD.property_id AND NEW.provider = OLD.provider
    AND NEW.external_property_id = OLD.external_property_id
  THEN
    SELECT setup.started_by, setup.enable_job_id INTO setup_owner, setup_job
    FROM pms.channex_self_serve_setups setup
    JOIN platform.jobs job ON job.id = setup.enable_job_id AND job.property_id = setup.property_id
      AND job.queue_name = 'pms.channex.management' AND job.job_type = 'channex.enable'
      AND job.status = 'succeeded' AND OLD.created_at >= job.created_at
    WHERE setup.property_id = NEW.property_id AND setup.claim_id = NEW.id
      AND setup.step = 'convert_claim' AND setup.status = 'running';
    IF FOUND THEN
      INSERT INTO platform.product_audit_events (audit_key, product, action, occurred_at,
        tenant_scope, property_id, actor_type, target_resource_product, target_resource_type,
        target_resource_id, job_id, redacted_payload)
      VALUES ('pms.channex.claim_source.self_serve:' || NEW.id::text, 'pms',
        'pms.channex.claim_source.changed', clock_timestamp(), 'property', NEW.property_id,
        'system', 'pms', 'channel_binding_claim', NEW.id::text, setup_job,
        jsonb_build_object('from', OLD.claim_source, 'to', NEW.claim_source,
          'externalPropertyId', NEW.external_property_id, 'startedBy', setup_owner,
          'enableJobId', setup_job));
      RETURN NEW;
    END IF;
  END IF;
  RAISE EXCEPTION 'channex_claim_source_change_refused' USING ERRCODE = 'check_violation';
END;
$$;
REVOKE ALL ON FUNCTION pms.guard_channex_claim_source() FROM PUBLIC;

CREATE TRIGGER channex_claim_source_guard
  BEFORE UPDATE OF claim_source ON pms.channel_binding_claims
  FOR EACH ROW EXECUTE FUNCTION pms.guard_channex_claim_source();
