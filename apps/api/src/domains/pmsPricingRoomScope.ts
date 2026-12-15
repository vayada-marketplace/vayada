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

/** A room type's guest limits as whole numbers; adults and children without a limit of their own take the total.
 * Null when they aren't set or don't add up. */
function pricingRoomLimits(value: unknown): PricingCapacity | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const limits = value as Record<string, unknown>;
  const total = limits.total,
    adults = limits.adults ?? total,
    children = limits.children ?? total;
  return Number.isInteger(total) &&
    (total as number) > 0 &&
    Number.isInteger(adults) &&
    (adults as number) > 0 &&
    (adults as number) <= (total as number) &&
    Number.isInteger(children) &&
    (children as number) >= 0 &&
    (children as number) <= (total as number)
    ? { total: total as number, adults: adults as number, children: children as number }
    : null;
}

/** VAY-2696: an active room type's guest limits, after the room-source mutation lock, locking the same row as
 * `lockPmsPricingRoomScope`. Null when the room is switched off or gone; `limits` null when it has none usable. */
export async function lockPmsPricingRoomLimits(
  client: PoolClient,
  propertyId: string,
  roomTypeId: string,
): Promise<{ limits: PricingCapacity | null } | null> {
  const row = (
    await client.query<{ limits: unknown }>(
      `SELECT occupancy_limits AS limits FROM pms.room_types
      WHERE property_id=$1 AND id=$2 AND active=true FOR SHARE`,
      [propertyId, roomTypeId],
    )
  ).rows[0];
  return row ? { limits: pricingRoomLimits(row.limits) } : null;
}

/** PMS capacity check for distribution, after the room-source mutation lock. */
export async function lockPmsPricingRoomCapacity(
  client: PoolClient,
  propertyId: string,
  roomTypeId: string,
  capacity: Readonly<{ total: number; adults: number; children: number }>,
): Promise<boolean> {
  const row = (
    await client.query(
      "SELECT occupancy_limits FROM pms.room_types WHERE property_id=$1 AND id=$2 AND active=true FOR SHARE",
      [propertyId, roomTypeId],
    )
  ).rows[0];
  const limits = pricingRoomLimits(row?.occupancy_limits);
  return (
    limits !== null &&
    capacity.total <= limits.total &&
    capacity.adults <= limits.adults &&
    capacity.children <= limits.children
  );
}
