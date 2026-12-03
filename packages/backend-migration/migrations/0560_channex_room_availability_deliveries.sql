-- VAY-2565 (decision 210): batched Channex room availability. One POST carries up to 100 values for
-- one hotel (all its Channex rooms, equal neighbouring nights merged into date ranges), and each
-- night is checked on its own afterwards, as single-night sends are (0320-0322). Schema only: the
-- worker gets no grants or policies here (the row-security migration follows the image that lists
-- these tables, and the platform grant follows that), and the API login keeps only SELECT (the
-- platform protects pms.channex_room_availability_*).
SET LOCAL lock_timeout = '5s';

-- One provider POST for one hotel. Its identity comes from the running sync job's lease.
CREATE TABLE pms.channex_room_availability_deliveries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id UUID NOT NULL,
  connection_id UUID NOT NULL,
  binding_generation UUID NOT NULL,
  external_property_id TEXT NOT NULL,
  job_attempt_id UUID NOT NULL REFERENCES platform.job_attempts(id),
  worker_id TEXT NOT NULL CHECK (worker_id <> '' AND worker_id = btrim(worker_id)),
  request_body JSONB NOT NULL CHECK (
    jsonb_typeof(request_body) = 'object' AND request_body ? 'values'
    AND jsonb_typeof(request_body->'values') = 'array'
    AND jsonb_array_length(request_body->'values') BETWEEN 1 AND 100
    AND octet_length(request_body::text) <= 65536),
  state TEXT NOT NULL DEFAULT 'unresolved' CHECK (state IN ('unresolved', 'reconciled', 'released')),
  reconciliation_evidence JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (
    jsonb_typeof(reconciliation_evidence) = 'object'
    AND octet_length(reconciliation_evidence::text) <= 8192),
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  CHECK ((state IN ('unresolved', 'released') AND reconciliation_evidence = '{}'::jsonb) OR
         (state = 'reconciled' AND reconciliation_evidence <> '{}'::jsonb)),
  UNIQUE (id, job_attempt_id, worker_id)
);
-- One open batch per Channex property: a lost answer blocks the next batch until it is settled.
CREATE UNIQUE INDEX uq_channex_room_availability_deliveries_unresolved
  ON pms.channex_room_availability_deliveries(external_property_id) WHERE state = 'unresolved';
CREATE INDEX idx_channex_room_availability_deliveries_property
  ON pms.channex_room_availability_deliveries(property_id, created_at DESC);

-- Each night a delivery sends, with the PMS evidence it was taken from. Written with the delivery,
-- before the POST. The delivery's identity and time are copied, so "the latest send of a Channex
-- room and night" is one index probe across single-night attempts and batched nights.
CREATE TABLE pms.channex_room_availability_delivery_nights (
  delivery_id UUID NOT NULL REFERENCES pms.channex_room_availability_deliveries(id),
  mapping_id UUID NOT NULL,
  room_type_id UUID NOT NULL,
  external_room_type_id TEXT NOT NULL,
  service_date DATE NOT NULL CHECK (isfinite(service_date)),
  available_count INTEGER NOT NULL CHECK (available_count >= 0),
  inventory_evidence JSONB NOT NULL CHECK (
    jsonb_typeof(inventory_evidence) = 'object' AND inventory_evidence <> '{}'::jsonb AND
    octet_length(inventory_evidence::text) <= 32768),
  inventory_evidence_sha256 TEXT NOT NULL CHECK (inventory_evidence_sha256 ~ '^[a-f0-9]{64}$'),
  property_id UUID NOT NULL,
  connection_id UUID NOT NULL,
  binding_generation UUID NOT NULL,
  external_property_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (delivery_id, external_room_type_id, service_date)
);
CREATE INDEX idx_channex_room_availability_delivery_nights_key
  ON pms.channex_room_availability_delivery_nights
  (property_id, external_room_type_id, service_date, created_at DESC);

CREATE TABLE pms.channex_room_availability_delivery_receipts (
  id UUID PRIMARY KEY,
  delivery_id UUID NOT NULL UNIQUE,
  job_attempt_id UUID NOT NULL,
  worker_id TEXT NOT NULL,
  captured_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  outcome TEXT NOT NULL CHECK (outcome IN
    ('complete_json', 'invalid_json', 'body_limit', 'body_interrupted', 'transport_error')),
  http_status INTEGER CHECK (http_status BETWEEN 100 AND 599),
  provider_request_id TEXT CHECK (length(provider_request_id) BETWEEN 1 AND 512
    AND provider_request_id ~ '^[A-Za-z0-9._:-]+$'),
  task_ids UUID[] NOT NULL DEFAULT '{}' CHECK (cardinality(task_ids) <= 100
    AND array_position(task_ids, NULL) IS NULL),
  has_warnings BOOLEAN NOT NULL,
  warning_reason TEXT CHECK (warning_reason IS NULL OR (
    outcome = 'complete_json' AND has_warnings AND warning_reason IN (
      'invalid_tasks', 'root_errors', 'root_warnings', 'invalid_meta',
      'invalid_warnings', 'provider_warnings'))),
  CHECK (outcome = 'complete_json' OR (cardinality(task_ids) = 0 AND has_warnings)),
  CHECK ((outcome = 'transport_error' AND http_status IS NULL AND provider_request_id IS NULL) OR
         (outcome <> 'transport_error' AND http_status IS NOT NULL)),
  FOREIGN KEY (delivery_id, job_attempt_id, worker_id)
    REFERENCES pms.channex_room_availability_deliveries(id, job_attempt_id, worker_id)
);

-- The per-night check after the batch's tasks finished: what one GET over the batch's dates showed
-- for this night. "confirmed" only with the count the night was sent with; "mismatched" nights are
-- sent again. A partly accepted batch (Channex drops a bad value with a 200 and a warning) is
-- checked night by night the same way. Written before the delivery is settled, never changed.
CREATE TABLE pms.channex_room_availability_delivery_night_checks (
  delivery_id UUID NOT NULL,
  external_room_type_id TEXT NOT NULL,
  service_date DATE NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('confirmed', 'mismatched')),
  observed_count INTEGER CHECK (observed_count >= 0),
  observations_sha256 TEXT NOT NULL CHECK (observations_sha256 ~ '^[a-f0-9]{64}$'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  CHECK (outcome = 'mismatched' OR observed_count IS NOT NULL),
  PRIMARY KEY (delivery_id, external_room_type_id, service_date),
  FOREIGN KEY (delivery_id, external_room_type_id, service_date)
    REFERENCES pms.channex_room_availability_delivery_nights(delivery_id, external_room_type_id, service_date)
);

CREATE FUNCTION pms.guard_channex_room_availability_delivery() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE scope RECORD;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Room availability delivery history retained' USING ERRCODE = '23514';
  ELSIF TG_OP = 'UPDATE' THEN
    IF (to_jsonb(NEW) - 'state' - 'reconciliation_evidence') IS DISTINCT FROM
       (to_jsonb(OLD) - 'state' - 'reconciliation_evidence') OR
       OLD.state <> 'unresolved' OR NEW.state NOT IN ('reconciled', 'released') THEN
      RAISE EXCEPTION 'Room availability delivery identity and terminal state retained'
        USING ERRCODE = '23514';
    END IF;
    -- Released means provably not sent: once Channex answered, only a check may settle it.
    IF NEW.state = 'released' AND EXISTS (
      SELECT 1 FROM pms.channex_room_availability_delivery_receipts WHERE delivery_id = NEW.id) THEN
      RAISE EXCEPTION 'A delivery with a provider receipt cannot be released' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  -- The current lease of a running full ARI job on the hotel's connected binding (as 0320).
  SELECT connection.property_id, connection.id AS connection_id, connection.binding_generation,
         connection.external_property_id
    INTO scope
    FROM platform.job_attempts attempt
    JOIN platform.jobs job ON job.id = attempt.job_id
    JOIN pms.channel_connections connection ON connection.property_id = job.property_id
   WHERE attempt.id = NEW.job_attempt_id AND attempt.worker_id = NEW.worker_id
     AND connection.provider = 'channex' AND connection.connection_status = 'connected'
     AND connection.external_property_id IS NOT NULL
     AND connection.external_property_id = btrim(connection.external_property_id)
     AND connection.external_property_id <> ''
     AND job.status = 'running' AND attempt.status = 'running'
     AND job.locked_by = NEW.worker_id AND job.attempts_count = attempt.attempt_number
     AND job.finished_at IS NULL AND attempt.finished_at IS NULL
     AND job.locked_at > clock_timestamp() - interval '5 minutes'
     AND job.locked_at <= clock_timestamp()
     AND job.queue_name = 'pms.channex.management' AND job.tenant_scope = 'property'
     AND job.resource_product = 'pms' AND job.resource_type = 'channex_connection'
     AND job.resource_id = job.property_id::text AND job.job_type = 'channex.sync_ari'
     AND job.payload->>'operationType' = 'sync_ari'
     AND COALESCE(job.payload->'restrictionsOnly', 'false'::jsonb) = 'false'::jsonb
   FOR SHARE OF connection, job, attempt;
  IF NOT FOUND OR NEW.state <> 'unresolved' THEN
    RAISE EXCEPTION 'Connected binding and correlated sync job required' USING ERRCODE = '23514';
  END IF;
  -- Batches and single-night sends never overlap for a hotel: a single-night send still open
  -- (its answer unknown) must settle first, so neither can overtake the other.
  IF EXISTS (SELECT 1 FROM pms.channex_room_availability_attempts single
    WHERE single.external_property_id = scope.external_property_id AND single.state = 'unresolved') THEN
    RAISE EXCEPTION 'A single-night availability send is still unresolved' USING ERRCODE = '23514';
  END IF;
  -- Never accept caller-supplied provider identity, and send only to that property's mapped rooms.
  NEW.property_id := scope.property_id;
  NEW.connection_id := scope.connection_id;
  NEW.binding_generation := scope.binding_generation;
  NEW.external_property_id := scope.external_property_id;
  NEW.created_at := clock_timestamp();
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(NEW.request_body->'values') entry
    WHERE jsonb_typeof(entry) <> 'object'
      OR entry->>'property_id' IS DISTINCT FROM NEW.external_property_id
      OR NOT EXISTS (SELECT 1 FROM pms.channel_room_type_mappings mapping
        JOIN pms.room_types room ON room.id = mapping.room_type_id
          AND room.property_id = mapping.property_id AND room.active
        WHERE mapping.connection_id = NEW.connection_id AND mapping.property_id = NEW.property_id
          AND mapping.status = 'active'
          AND mapping.external_room_type_id = entry->>'room_type_id')) THEN
    RAISE EXCEPTION 'Delivery values must target the hotel''s mapped Channex rooms'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER channex_room_availability_delivery_guard BEFORE INSERT OR UPDATE OR DELETE
  ON pms.channex_room_availability_deliveries FOR EACH ROW
  EXECUTE FUNCTION pms.guard_channex_room_availability_delivery();

CREATE FUNCTION pms.guard_channex_room_availability_delivery_night() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE delivery pms.channex_room_availability_deliveries%ROWTYPE; scope RECORD;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'Room availability delivery nights retained' USING ERRCODE = '23514';
  END IF;
  -- Nights are written with the delivery, before the POST: never after a provider receipt.
  SELECT * INTO delivery FROM pms.channex_room_availability_deliveries
    WHERE id = NEW.delivery_id AND state = 'unresolved' FOR SHARE;
  IF NOT FOUND OR EXISTS (SELECT 1 FROM pms.channex_room_availability_delivery_receipts
    WHERE delivery_id = NEW.delivery_id) THEN
    RAISE EXCEPTION 'Nights belong to an unresolved, unsent delivery' USING ERRCODE = '23514';
  END IF;
  -- The night's room is an active mapping of the delivery's connection (as 0320).
  SELECT mapping.room_type_id, mapping.external_room_type_id INTO scope
    FROM pms.channel_room_type_mappings mapping
    JOIN pms.room_types room ON room.id = mapping.room_type_id
      AND room.property_id = mapping.property_id AND room.active
   WHERE mapping.id = NEW.mapping_id AND mapping.connection_id = delivery.connection_id
     AND mapping.property_id = delivery.property_id AND mapping.status = 'active'
     AND mapping.external_room_type_id <> ''
     AND mapping.external_room_type_id = btrim(mapping.external_room_type_id);
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Active room mapping of the delivery''s connection required'
      USING ERRCODE = '23514';
  END IF;
  NEW.room_type_id := scope.room_type_id;
  NEW.external_room_type_id := scope.external_room_type_id;
  NEW.property_id := delivery.property_id;
  NEW.connection_id := delivery.connection_id;
  NEW.binding_generation := delivery.binding_generation;
  NEW.external_property_id := delivery.external_property_id;
  NEW.created_at := delivery.created_at;
  -- The request sends exactly this count for this room and night (one value's date range covers it).
  IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(delivery.request_body->'values') entry
    WHERE entry->>'room_type_id' = NEW.external_room_type_id
      AND entry->>'date_from' ~ '^\d{4}-\d{2}-\d{2}$' AND entry->>'date_to' ~ '^\d{4}-\d{2}-\d{2}$'
      AND NEW.service_date BETWEEN (entry->>'date_from')::date AND (entry->>'date_to')::date
      AND entry->'availability' = to_jsonb(NEW.available_count)) THEN
    RAISE EXCEPTION 'The delivery request must send this night''s count' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER channex_room_availability_delivery_night_guard BEFORE INSERT OR UPDATE OR DELETE
  ON pms.channex_room_availability_delivery_nights FOR EACH ROW
  EXECUTE FUNCTION pms.guard_channex_room_availability_delivery_night();

CREATE FUNCTION pms.guard_channex_room_availability_delivery_receipt() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'Room availability delivery receipts retained' USING ERRCODE = '23514';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pms.channex_room_availability_deliveries
    WHERE id = NEW.delivery_id AND state = 'unresolved') THEN
    RAISE EXCEPTION 'Receipts belong to an unresolved delivery' USING ERRCODE = '23514';
  END IF;
  NEW.captured_at := clock_timestamp();
  RETURN NEW;
END;
$$;
CREATE TRIGGER channex_room_availability_delivery_receipt_guard BEFORE INSERT OR UPDATE OR DELETE
  ON pms.channex_room_availability_delivery_receipts FOR EACH ROW
  EXECUTE FUNCTION pms.guard_channex_room_availability_delivery_receipt();

CREATE FUNCTION pms.guard_channex_room_availability_delivery_night_check() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'Room availability night checks retained' USING ERRCODE = '23514';
  END IF;
  -- Checked only while the delivery is open, and only after Channex answered the POST with tasks
  -- (with or without warnings: each night is read back on its own).
  IF NOT EXISTS (SELECT 1 FROM pms.channex_room_availability_deliveries delivery
    JOIN pms.channex_room_availability_delivery_receipts receipt ON receipt.delivery_id = delivery.id
    WHERE delivery.id = NEW.delivery_id AND delivery.state = 'unresolved'
      AND receipt.outcome = 'complete_json' AND receipt.http_status = 200
      AND cardinality(receipt.task_ids) >= 1) THEN
    RAISE EXCEPTION 'An open delivery with an accepted receipt required' USING ERRCODE = '23514';
  END IF;
  -- "confirmed" only with the count the night was sent with.
  IF NEW.outcome = 'confirmed' AND NOT EXISTS (
    SELECT 1 FROM pms.channex_room_availability_delivery_nights night
    WHERE night.delivery_id = NEW.delivery_id
      AND night.external_room_type_id = NEW.external_room_type_id
      AND night.service_date = NEW.service_date
      AND night.available_count = NEW.observed_count) THEN
    RAISE EXCEPTION 'A confirmed night must show the count it was sent with' USING ERRCODE = '23514';
  END IF;
  NEW.created_at := clock_timestamp();
  RETURN NEW;
END;
$$;
CREATE TRIGGER channex_room_availability_delivery_night_check_guard
  BEFORE INSERT OR UPDATE OR DELETE ON pms.channex_room_availability_delivery_night_checks
  FOR EACH ROW EXECUTE FUNCTION pms.guard_channex_room_availability_delivery_night_check();

-- The VAY-2054 default privileges would let the API login write these outside the worker.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'vayada_next_api_runtime') THEN
    REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
      ON pms.channex_room_availability_deliveries,
        pms.channex_room_availability_delivery_nights,
        pms.channex_room_availability_delivery_receipts,
        pms.channex_room_availability_delivery_night_checks
      FROM vayada_next_api_runtime;
  END IF;
END $$;
