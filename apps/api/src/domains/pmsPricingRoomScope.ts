import type { PricingCapacity } from "@vayada/domain-pms";
import type { PoolClient } from "pg";

/** PMS-owned transaction adapter for Booking's offer terms writer. */
export async function lockPmsPricingRoomScope(
  client: PoolClient,
  propertyId: string,
  roomTypeId: string,
): Promise<boolean> {
  const room = await client.query(
    `SELECT id FROM pms.room_types
    WHERE property_id=$1 AND id=$2 AND active=true FOR SHARE`,
    [propertyId, roomTypeId],
  );
  return room.rowCount === 1;
}

/** An active room type's guest limits, after the room-source mutation lock; null when it is switched off or gone,
 * or its limits aren't whole numbers. Adults and children without a limit of their own take the total. */
export async function lockPmsPricingRoomLimits(
  client: PoolClient,
  propertyId: string,
  roomTypeId: string,
): Promise<PricingCapacity | null> {
  const row = (
    await client.query(
      "SELECT occupancy_limits FROM pms.room_types WHERE property_id=$1 AND id=$2 AND active=true FOR SHARE",
      [propertyId, roomTypeId],
    )
  ).rows[0];
  const limits = row?.occupancy_limits;
  if (!limits || typeof limits !== "object" || Array.isArray(limits)) return null;
  const total = limits.total,
    adults = limits.adults ?? total,
    children = limits.children ?? total;
  return Number.isInteger(total) &&
    total > 0 &&
    Number.isInteger(adults) &&
    adults > 0 &&
    adults <= total &&
    Number.isInteger(children) &&
    children >= 0 &&
    children <= total
    ? { total, adults, children }
    : null;
}

/** PMS capacity check for distribution, after the room-source mutation lock. */
export async function lockPmsPricingRoomCapacity(
  client: PoolClient,
  propertyId: string,
  roomTypeId: string,
  capacity: Readonly<{ total: number; adults: number; children: number }>,
): Promise<boolean> {
  const limits = await lockPmsPricingRoomLimits(client, propertyId, roomTypeId);
  return (
    limits !== null &&
    capacity.total <= limits.total &&
    capacity.adults <= limits.adults &&
    capacity.children <= limits.children
  );
}
