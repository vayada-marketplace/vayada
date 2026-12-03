-- VAY-2565 (decision 210): the Channex management worker's row security on the 0560 batch tables,
-- and the reverse of 0560's coexistence check. Follows 0521: a delivery and its nights follow the
-- hotel's connection (as single-night sends do, 0408); receipts and night checks follow their
-- delivery. The worker's grants on these tables come from the platform's grant, never from here.
-- Ships one release after the image that lists these tables (it accepts the database before and
-- after this migration), so that image stays a safe rollback target.
SET LOCAL lock_timeout = '5s';

-- Like 0521's delivery_source (worker_source is pinned and never rewritten): it returns true for
-- every other current_user before reading worker tables, so it keeps PUBLIC execution and no
-- policy consumer needs a grant.
CREATE FUNCTION platform.channex_management_worker_availability_source(kind text, resource text)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
BEGIN
  IF current_user <> 'vayada_next_channex_management_worker' THEN RETURN true; END IF;
  IF resource IS NULL OR resource !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RETURN false;
  END IF;
  CASE kind
    WHEN 'delivery' THEN RETURN EXISTS (
      SELECT 1 FROM pms.channex_room_availability_deliveries WHERE id = resource::uuid);
    ELSE RETURN false;
  END CASE;
END;
$$;

DO $$
DECLARE item record;
BEGIN
  FOR item IN SELECT * FROM (VALUES
    ('pms.channex_room_availability_deliveries','platform.channex_management_worker_source(''connection'',connection_id::text,property_id)'),
    ('pms.channex_room_availability_delivery_nights','platform.channex_management_worker_source(''connection'',connection_id::text,property_id)'),
    ('pms.channex_room_availability_delivery_receipts','platform.channex_management_worker_availability_source(''delivery'',delivery_id::text)'),
    ('pms.channex_room_availability_delivery_night_checks','platform.channex_management_worker_availability_source(''delivery'',delivery_id::text)')
  ) AS scope(relation,predicate) LOOP
    IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid=item.relation::regclass) THEN
      EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY',item.relation);
      EXECUTE format('CREATE POLICY channex_management_worker_compat ON %s TO PUBLIC USING(true)',item.relation);
    END IF;
    EXECUTE format('CREATE POLICY channex_management_worker_scope ON %s AS RESTRICTIVE TO PUBLIC USING
      (current_user <> ''vayada_next_channex_management_worker'' OR (%s))',item.relation,item.predicate);
  END LOOP;
END $$;

-- 0560 refuses a batch while a single-night send of the hotel is open; this refuses a single-night
-- send while a batch of the hotel is open, so neither can overtake the other. Named to fire after
-- channex_room_availability_attempt_guard, which sets the send's Channex property from its lease.
-- Until the platform grants the worker these tables it cannot read them, and cannot have written a
-- batch either; the read is planned only once the login may read them (nested IF: PL/pgSQL plans a
-- statement when it first runs), so single-night sends keep working before the grant.
CREATE FUNCTION pms.wait_for_channex_room_availability_delivery() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF has_table_privilege('pms.channex_room_availability_deliveries', 'SELECT') THEN
    IF EXISTS (SELECT 1 FROM pms.channex_room_availability_deliveries delivery
      WHERE delivery.external_property_id = NEW.external_property_id
        AND delivery.state = 'unresolved') THEN
      RAISE EXCEPTION 'A batched availability send is still unresolved' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER channex_room_availability_attempt_waits_for_delivery
  BEFORE INSERT ON pms.channex_room_availability_attempts
  FOR EACH ROW EXECUTE FUNCTION pms.wait_for_channex_room_availability_delivery();
