import type { PoolClient } from "pg";
import { channexInitialAriNightsSql } from "./channexInitialAriBatch.js";

/**
 * A pending rate's sent nights. `verified`: every upload is settled with complete proof. `dates`:
 * the proven nights in order. `firstSent`: the first night ever sent, which anchors the window (a
 * batch's first night may be one Channex didn't take, so it can't be the first proven one).
 * Must run under the owning target lock; receipts fence that same target.
 */
export async function readChannexInitialAriHistory(
  client: PoolClient,
  identity: { externalPropertyId: string; externalRatePlanId: string },
  creationAttemptId: string,
  excludedAttemptId: string | null = null,
) {
  // VAY-2679: a batch (schemaVersion 2) may carry Channex's own warnings: each night was read back,
  // and the ones Channex dropped are named in the evidence, so they are no row here.
  const { rows } = await client.query<{
    date: string | null;
    sentFrom: string;
    verified: boolean | null;
  }>(
    `SELECT nights.service_date::text AS date,a.service_date::text AS "sentFrom",
                  (a.creation_attempt_id=$3 AND a.state='reconciled'
                    AND a.reconciliation_evidence->>'schemaVersion'=
                      CASE WHEN a.request_body->'values'->0 ? 'date_from' THEN '2' ELSE '1' END
                    AND a.reconciliation_evidence->>'completionBasis'='finished_task_fifo'
                    AND a.reconciliation_evidence->>'observationsSha256' ~ '^[a-f0-9]{64}$'
                    AND (SELECT count(*) FROM pms.channex_offer_ari_receipts r WHERE r.attempt_id=a.id)=1
                    AND EXISTS (SELECT 1 FROM pms.channex_offer_ari_receipts r
                      WHERE r.attempt_id=a.id AND r.id::text=a.reconciliation_evidence->>'originalReceiptId'
                        AND r.outcome='complete_json' AND r.http_status=200
                        AND (NOT r.has_warnings OR (r.warning_reason='provider_warnings'
                          AND a.reconciliation_evidence->>'schemaVersion'='2'))
                        AND cardinality(r.task_ids)>0
                        AND a.reconciliation_evidence->'taskCount'=to_jsonb(cardinality(r.task_ids)))) AS verified
                 FROM pms.channex_offer_ari_attempts a
                 LEFT JOIN ${channexInitialAriNightsSql("a")} nights ON true
                 WHERE a.external_property_id=$1 AND a.external_rate_plan_id=$2
                   AND a.state IN ('unresolved','reconciled')
                   AND ($4::uuid IS NULL OR a.id<>$4::uuid)
                 ORDER BY nights.service_date`,
    [
      identity.externalPropertyId,
      identity.externalRatePlanId,
      creationAttemptId,
      excludedAttemptId,
    ],
  );
  return {
    verified: rows.every((row) => row.verified === true),
    dates: rows.flatMap((row) => row.date ?? []),
    firstSent: rows
      .map((row) => row.sentFrom)
      .reduce<
        string | undefined
      >((first, date) => (!first || date < first ? date : first), undefined),
  };
}
