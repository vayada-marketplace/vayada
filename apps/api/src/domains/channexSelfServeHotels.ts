import type { Pool, PoolClient } from "pg";

/**
 * Which hotels may use the self-serve channel manager (PMS_CHANNEX_SELF_SERVE).
 * - `only`: the pilot list (PMS_CHANNEX_SELF_SERVE_PROPERTY_IDS); null opens it to every hotel owner
 *   (PMS_CHANNEX_SELF_SERVE_ALL_OWNERS=true).
 * - `never`: hotels that never take part either way: the listed owned hotels (Tiga, Aether) and the
 *   reserved staging/test identities outside staging.
 * With every owner, a hotel with a Channex claim the set-up didn't make (a handover, a staff enable),
 * a Channex connection or an import from the old system is refused too, so a hotel we run never
 * moves even off the owned list.
 */
export type ChannexSelfServeHotels = Readonly<{
  only: readonly string[] | null;
  never: readonly string[];
}>;

/** The runner's SQL condition for `property_id`: `$a` the pilot list (null: every hotel), `$b` the never list. */
export function selfServeRunnerCondition(a: number, b: number): string {
  return `($${a}::uuid[] IS NULL OR property_id = ANY($${a}::uuid[])) AND NOT (property_id = ANY($${b}::uuid[]))`;
}

/** Whether the hotel's owner may press anything in the self-serve set-up and channels now. */
export async function selfServeAllows(
  db: Pick<Pool | PoolClient, "query">,
  hotels: ChannexSelfServeHotels,
  propertyId: string,
): Promise<boolean> {
  const id = propertyId.toLowerCase();
  if (hotels.never.includes(id)) return false;
  if (hotels.only) return hotels.only.includes(id);
  // Every owner: a fresh hotel (no Channex claim or connection, not imported from the old system),
  // or one whose claim is the set-up's own (`self_serve`, or the `enable` claim of the hotel's own
  // set-up, before or after the set-up recorded it). Any other claim (a handover, a staff enable), connection or import keeps the hotel out, and
  // keeps the locking ready check off its Channel manager page.
  const { rows } = await db.query<{ allowed: boolean }>(
    `SELECT CASE
       WHEN claim.id IS NOT NULL THEN claim.claim_state = 'active' AND (
         claim.claim_source = 'self_serve'
         OR (claim.claim_source = 'enable' AND EXISTS (
           SELECT 1 FROM pms.channex_self_serve_setups setup
            WHERE setup.property_id = $1::uuid
              AND (setup.claim_id IS NULL OR setup.claim_id = claim.id))))
       ELSE NOT EXISTS (SELECT 1 FROM pms.channel_connections connection
              WHERE connection.property_id = $1::uuid AND connection.provider = 'channex'
                AND connection.external_property_id IS NOT NULL)
         AND NOT EXISTS (SELECT 1 FROM hotel_catalog.property_source_links link
              WHERE link.property_id = $1::uuid AND link.source_system <> 'platform')
       END AS allowed
     FROM (SELECT 1) one
     LEFT JOIN pms.channel_binding_claims claim
       ON claim.property_id = $1::uuid AND claim.provider = 'channex'`,
    [id],
  );
  return rows[0]?.allowed === true;
}
