import type { Pool } from "pg";
import { isChannexSelfServeHotel } from "./channexSelfServeClaim.js";

/**
 * VAY-2675: which hotels' live rates get changed meals in place on Channex (channexOfferMealsUpdate.ts).
 * `PMS_CHANNEX_OFFER_AUTO_UPDATE`: `off` (the default), `self_serve` (hotels that connected themselves) or `all`.
 */
export const CHANNEX_OFFER_AUTO_UPDATE_MODES = ["off", "self_serve", "all"] as const;
export type ChannexOfferAutoUpdateMode = (typeof CHANNEX_OFFER_AUTO_UPDATE_MODES)[number];

/** Whether the switch covers the hotel. `self_serve` leaves out the listed, taken-over hotels. */
export async function channexOfferAutoUpdateCovers(
  pool: Pick<Pool, "query">,
  propertyId: string,
  options: Readonly<{ mode: ChannexOfferAutoUpdateMode; listedPropertyIds: readonly string[] }>,
): Promise<boolean> {
  if (options.mode === "off") return false;
  if (options.mode === "all") return true;
  return (
    !options.listedPropertyIds.includes(propertyId) && isChannexSelfServeHotel(pool, { propertyId })
  );
}
