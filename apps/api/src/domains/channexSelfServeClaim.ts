import type { Pool, PoolClient } from "pg";

/**
 * VAY-2679: whether the hotel connected itself, from its active Channex claim. Self-serve hotels
 * send in batches without a list someone maintains; a hotel taken over from the old system (Tiga,
 * Aether) has the claim source `handover`, so nothing here changes what it sends.
 */
export async function isChannexSelfServeHotel(
  db: Pick<Pool | PoolClient, "query">,
  hotel: Readonly<{ propertyId: string; externalPropertyId?: string }>,
): Promise<boolean> {
  const { rowCount } = await db.query(
    `SELECT 1 FROM pms.channel_binding_claims
     WHERE property_id=$1::uuid AND provider='channex'
       AND ($2::text IS NULL OR external_property_id=$2)
       AND claim_state='active' AND claim_source='self_serve'`,
    [hotel.propertyId, hotel.externalPropertyId ?? null],
  );
  return rowCount === 1;
}
