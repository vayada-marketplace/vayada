/**
 * VAY-2625: a hotel's full price sync that is still to come, the one Sync now joins and the Channel manager shows
 * as running: a `sync_ari` job of the management queue that is queued or running. Restriction-only syncs send no
 * prices; an alert recovery keeps its own job. A queued sync that nobody has picked up for 6 hours (a hotel the
 * worker doesn't serve, a released claim) doesn't count, so the page never reads "Syncing…" forever and a press
 * queues a fresh sync. Columns of `platform.jobs`, unqualified.
 */
export const CHANNEX_PRICE_SYNC_IN_FLIGHT_SQL = `queue_name = 'pms.channex.management'
  AND status IN ('pending', 'running')
  AND payload->>'operationType' = 'sync_ari'
  AND COALESCE(payload->'restrictionsOnly', 'false'::jsonb) = 'false'::jsonb
  AND NOT payload ? 'recoveryAlertId'
  AND NOT (status = 'pending' AND attempts_count = 0 AND created_at < now() - interval '6 hours')`;
