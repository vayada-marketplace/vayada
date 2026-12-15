import { pricingConfigurationWithinLimits, type PricingConfiguration } from "@vayada/domain-pms";
import type { PoolClient } from "pg";
import { lockPmsPricingRoomLimits } from "./pmsPricingRoomScope.js";
import { lockPmsReplacementPricingRoomSource } from "./pmsReplacementPricingRoomSource.js";

/**
 * Which rooms of the published prices sell now, and for how many guests, under the caller's locks. The booking page
 * and the Channex send both ask here, so a change to the hotel's rooms means the same to guests and to the channels
 * (VAY-2129, VAY-2686, VAY-2696). Each room is judged on its own; no change to one room stops the others:
 * - a room added after these prices were saved isn't in them: it sells nothing yet;
 * - a room that was switched off or deleted keeps its saved prices and sells nothing;
 * - a room whose guest limits are the same or were raised sells its saved prices as they are, for the guest counts
 *   it has prices for;
 * - a room whose limits were lowered sells its saved prices cut to them: the same prices for the guest counts it
 *   still takes (`pricingConfigurationWithinLimits`). If they can't be cut, it sells nothing.
 * `source` is the rooms' fingerprint now, which the booking page's publication names; `cut` the rooms sold cut to a
 * lowered limit. Null only for an invalid property. Saving prices is stricter: it looks at every room the hotel has.
 */
export async function lockPublishedPricingRooms(
  client: PoolClient,
  propertyId: string,
  published: Readonly<{ revision: number; rooms: readonly PricingConfiguration[] }>,
): Promise<{ source: string; rooms: PricingConfiguration[]; cut: string[] } | null> {
  const source = await lockPmsReplacementPricingRoomSource(client, propertyId, {
    revision: published.revision,
    roomTypeIds: published.rooms.map((room) => room.roomTypeId),
  });
  if (!source) return null;
  const rooms: PricingConfiguration[] = [],
    cut: string[] = [];
  for (const room of published.rooms) {
    const active = await lockPmsPricingRoomLimits(client, propertyId, room.roomTypeId);
    // A room without usable limits sells its saved prices as before; the Channex send refuses it (capacity check).
    const selling =
      active && (active.limits ? pricingConfigurationWithinLimits(room, active.limits) : room);
    if (selling) rooms.push(selling);
    if (selling && selling !== room) cut.push(room.roomTypeId);
  }
  return { source, rooms, cut };
}
