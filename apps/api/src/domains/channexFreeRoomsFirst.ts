import type { Pool, QueryConfig } from "pg";
import { PMS_INVENTORY_HORIZON_MAX_DAYS } from "@vayada/domain-pms";
import { isChannexSelfServeHotel } from "./channexSelfServeClaim.js";

/**
 * VAY-2684: which hotels send free rooms before anything of a new rate. `self_serve` (the default):
 * hotels that connected themselves; `all`: the listed, taken-over hotels too; `off`: none.
 */
export const CHANNEX_FREE_ROOMS_FIRST_MODES = ["self_serve", "all", "off"] as const;
export type ChannexFreeRoomsFirstMode = (typeof CHANNEX_FREE_ROOMS_FIRST_MODES)[number];

/** Small reads of what Channex should show of a hotel that is live: while one answers the same,
 * nothing changed there, and the next closed night of a new rate may go out. */
export type ChannexLiveFirstReads = Readonly<{
  rooms: () => Promise<string>;
  /** VAY-2685: the published prices and rules, and which live rates are open. Nothing else changes
   * what a live rate sends, except the date, which the next turn covers. VAY-2675: and each live
   * rate's meals changes, so one that ends without a new version (superseded, or not applied after
   * the meals went back) lifts its hold in the same turn. */
  prices: () => Promise<string>;
}>;

/**
 * Null when the hotel keeps the old order. `rooms` reads the free rooms Channex should show.
 * It reads the count the free-room pass sends (closed and linked nights are 0 in it), over the
 * pass's window, fixed here so that midnight is no change. What it can't see (a closed room type, a
 * changed mapping) goes out with the next turn's first pass.
 */
export async function channexFreeRoomsFirst(
  pool: Pool,
  propertyId: string,
  options: Readonly<{ mode: ChannexFreeRoomsFirstMode; listedPropertyIds: readonly string[] }>,
): Promise<ChannexLiveFirstReads | null> {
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
  // A read that hangs ends the turn, not the job's lease.
  const read = async (text: string, values: unknown[]) =>
    (await pool.query<{ shows: string }>({ text, values, query_timeout: 5_000 } as QueryConfig))
      .rows[0]!.shows;
  return {
    rooms: () =>
      read(
        `SELECT md5(COALESCE(string_agg(room_type_id::text||stay_date::text||':'||available_count::text,
           ',' ORDER BY room_type_id,stay_date),'')) AS shows
         FROM pms.inventory_days
         WHERE property_id=$1::uuid AND stay_date BETWEEN $2::date AND $2::date+$3::int`,
        [propertyId, from, PMS_INVENTORY_HORIZON_MAX_DAYS - 1],
      ),
    prices: () =>
      read(
        `SELECT COALESCE((SELECT revision::text FROM pms.pricing_v2_heads WHERE property_id=$1::uuid),'')
           ||' '||COALESCE((SELECT string_agg(t.id::text||' '||t.active_version::text||' '||t.sales_state
             ||COALESCE(' '||(SELECT string_agg(i.id::text||':'||i.status,',' ORDER BY i.id)
               FROM pms.channex_offer_target_intents i
               WHERE i.target_id=t.id AND i.proposal->>'kind'='meals_update'),''),
             ',' ORDER BY t.id) FROM pms.channex_offer_targets t
             WHERE t.property_id=$1::uuid AND t.active_version IS NOT NULL),'') AS shows`,
        [propertyId],
      ),
  };
}
