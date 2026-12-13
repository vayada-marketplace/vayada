import type { Pool, QueryConfig } from "pg";
import { PMS_INVENTORY_HORIZON_MAX_DAYS } from "@vayada/domain-pms";
import { isChannexSelfServeHotel } from "./channexSelfServeClaim.js";

/**
 * VAY-2684: which hotels send free rooms before anything of a new rate. `self_serve` (the default):
 * hotels that connected themselves; `all`: the listed, taken-over hotels too; `off`: none.
 */
export const CHANNEX_FREE_ROOMS_FIRST_MODES = ["self_serve", "all", "off"] as const;
export type ChannexFreeRoomsFirstMode = (typeof CHANNEX_FREE_ROOMS_FIRST_MODES)[number];

/**
 * Null when the hotel keeps the old order. Otherwise a small read of the free rooms Channex should
 * show: while it answers the same, no room was taken or freed, and the next closed night may go out.
 * It reads the count the free-room pass sends (closed and linked nights are 0 in it), over the
 * pass's window, fixed here so that midnight is no change. What it can't see (a closed room type, a
 * changed mapping) goes out with the next turn's first pass.
 */
export async function channexFreeRoomsFirst(
  pool: Pool,
  propertyId: string,
  options: Readonly<{ mode: ChannexFreeRoomsFirstMode; listedPropertyIds: readonly string[] }>,
): Promise<(() => Promise<string>) | null> {
  const listed = options.listedPropertyIds.includes(propertyId);
  if (
    options.mode === "off" ||
    (options.mode === "self_serve" &&
      (listed || !(await isChannexSelfServeHotel(pool, { propertyId }))))
  )
    return null;
  const from = (
    await pool.query<{ today: string }>(
      `SELECT (clock_timestamp() AT TIME ZONE calendar.property_time_zone)::date::text AS today
       FROM pms.inventory_materialization_coverage coverage
       JOIN pms.operating_calendar_revisions calendar ON calendar.property_id=coverage.property_id
         AND calendar.calendar_revision=coverage.calendar_revision
       WHERE coverage.property_id=$1::uuid`,
      [propertyId],
    )
  ).rows[0]?.today;
  // Without a calendar there is nothing to send first: the pass refuses the hotel and names it.
  if (!from) return null;
  return async () =>
    (
      await pool.query<{ counts: string }>({
        text: `SELECT md5(COALESCE(string_agg(room_type_id::text||stay_date::text||':'||available_count::text,
           ',' ORDER BY room_type_id,stay_date),'')) AS counts
         FROM pms.inventory_days
         WHERE property_id=$1::uuid AND stay_date BETWEEN $2::date AND $2::date+$3::int`,
        values: [propertyId, from, PMS_INVENTORY_HORIZON_MAX_DAYS - 1],
        // A read that hangs ends the turn, not the job's lease.
        query_timeout: 5_000,
      } as QueryConfig)
    ).rows[0]!.counts;
}
