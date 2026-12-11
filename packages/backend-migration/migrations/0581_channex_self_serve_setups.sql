-- VAY-2656 (self-serve part 2b): a hotel's own Channex set-up, one row per hotel. The owner's Start
-- writes it; the API's advancer moves it through its steps (create the Channex property, make its
-- claim self-serve, create the room types, wait for the rates, open sales, send and read back the
-- full year). A step that fails stops with a code until the owner retries that step; nothing is
-- undone on its own.
--
-- Only the API runtime login uses it (the migration owner's default privileges). No grant to any
-- Channex worker login, no sequence, no policy named channex_management_worker_*, and no trigger
-- on a table the worker reads, so no worker digest moves: this ships with the image.
SET LOCAL lock_timeout = '5s';

CREATE TABLE pms.channex_self_serve_setups (
  property_id UUID PRIMARY KEY REFERENCES hotel_catalog.properties(id),
  step TEXT NOT NULL CHECK (step IN (
    'create_property', 'convert_claim', 'create_room_types', 'create_rates', 'open_sales', 'send',
    'ready')),
  status TEXT NOT NULL CHECK (status IN ('running', 'stopped', 'done')),
  failure_code TEXT CHECK (failure_code ~ '^[a-z][a-z_]{0,63}$'),
  started_by UUID NOT NULL REFERENCES identity.users(id),
  -- The platform.jobs ids of the Channex commands the set-up queued (jobs are pruned, so no keys).
  enable_job_id UUID,
  provision_job_id UUID,
  claim_id UUID,
  sales_opened_at TIMESTAMPTZ,
  attempt INTEGER NOT NULL DEFAULT 1 CHECK (attempt BETWEEN 1 AND 100),
  -- The advancer's last counts (room types, rates, nights) for the status screen, so reading the
  -- status never repeats the send's checks.
  progress JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (
    jsonb_typeof(progress) = 'object' AND octet_length(progress::text) <= 2048),
  step_started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT channex_self_serve_setups_stop_code CHECK ((status = 'stopped') = (failure_code IS NOT NULL)),
  CONSTRAINT channex_self_serve_setups_done CHECK ((status = 'done') = (step = 'ready')),
  CONSTRAINT channex_self_serve_setups_enable CHECK (enable_job_id IS NOT NULL),
  CONSTRAINT channex_self_serve_setups_claim CHECK (
    claim_id IS NOT NULL OR step = 'create_property'),
  CONSTRAINT channex_self_serve_setups_room_types CHECK (
    provision_job_id IS NOT NULL OR step IN ('create_property', 'convert_claim')),
  CONSTRAINT channex_self_serve_setups_sales CHECK (
    (sales_opened_at IS NOT NULL) = (step IN ('send', 'ready')))
);

CREATE INDEX channex_self_serve_setups_running ON pms.channex_self_serve_setups (step_started_at)
  WHERE status = 'running';
