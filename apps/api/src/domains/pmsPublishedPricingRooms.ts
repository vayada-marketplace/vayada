import type { PoolClient } from "pg";
import { lockPmsPricingRoomScope } from "./pmsPricingRoomScope.js";
import { lockPmsReplacementPricingRoomSource } from "./pmsReplacementPricingRoomSource.js";

/**
 * Which rooms of the published prices sell now, under the caller's locks. The booking page and the Channex send
 * both ask here, so a change to the hotel's rooms means the same to guests and to the channels (VAY-2129, VAY-2686):
 * - a room added after these prices were saved isn't in them: it sells nothing yet, and they stay current;
 * - a room that was switched off keeps its saved prices and sells nothing; the others go on.
 * Null when the prices no longer fit the rooms they were saved for (another occupancy): then nothing sells until
 * they are saved again. Saving prices is stricter: it looks at every room the hotel has.
 */
export async function lockPublishedPricingRooms<Room extends Readonly<{ roomTypeId: string }>>(
  client: PoolClient,
  propertyId: string,
  published: Readonly<{
    revision: number;
    sources: Readonly<Record<string, string>>;
    rooms: readonly Room[];
  }>,
): Promise<{ source: string; rooms: Room[] } | null> {
  const source = await lockPmsReplacementPricingRoomSource(client, propertyId, {
    revision: published.revision,
    roomTypeIds: published.rooms.map((room) => room.roomTypeId),
  });
  if (!source || published.sources.room !== source) return null;
  const rooms: Room[] = [];
  for (const room of published.rooms)
    if (await lockPmsPricingRoomScope(client, propertyId, room.roomTypeId)) rooms.push(room);
  return { source, rooms };
}
