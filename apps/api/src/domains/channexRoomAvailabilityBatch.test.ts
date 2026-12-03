import { describe, expect, it } from "vitest";
import {
  CHANNEX_AVAILABILITY_BATCH_NIGHT_LIMIT,
  CHANNEX_AVAILABILITY_BATCH_VALUE_LIMIT,
  channexAvailabilityBatchValues,
  type ChannexAvailabilityBatchNight,
} from "./channexRoomAvailabilityBatch.js";

const property = "11111111-1111-4111-8111-111111111111";
const night = (room: string, date: string, count: number): ChannexAvailabilityBatchNight => ({
  mappingId: `mapping-${room}`,
  roomTypeId: `room-${room}`,
  externalRoomTypeId: room,
  date,
  count,
});
const day = (offset: number) => new Date(Date.UTC(2027, 0, 1 + offset)).toISOString().slice(0, 10);
const value = (room: string, from: string, to: string, availability: number) => ({
  property_id: property,
  room_type_id: room,
  date_from: from,
  date_to: to,
  availability,
});

describe("batched availability values (VAY-2565)", () => {
  it("merges each room's neighbouring nights with the same count into one range", () => {
    const nights = [
      night("a", "2026-12-30", 2),
      night("b", "2026-12-30", 1),
      night("a", "2026-12-31", 2),
      night("b", "2026-12-31", 1),
      night("a", "2027-01-01", 2),
      night("a", "2027-01-02", 1),
      // A gap (a night already current) starts a new range even with the same count.
      night("a", "2027-01-04", 1),
    ];
    const batch = channexAvailabilityBatchValues(property, nights);
    expect(batch.request.values).toEqual([
      value("a", "2026-12-30", "2027-01-01", 2),
      value("a", "2027-01-02", "2027-01-02", 1),
      value("a", "2027-01-04", "2027-01-04", 1),
      value("b", "2026-12-30", "2026-12-31", 1),
    ]);
    expect(batch.nights).toHaveLength(nights.length);
  });

  it("stops at 100 values, earliest nights first across rooms", () => {
    // Alternating counts: no two neighbours merge, so each of room a's nights is its own value.
    const later = Array.from({ length: 150 }, (_, index) => night("a", day(index + 1), index % 2));
    // Room b's tonight is selected after room a's year, yet goes out in the first batch.
    const batch = channexAvailabilityBatchValues(property, [...later, night("b", day(0), 3)]);
    expect(batch.request.values).toHaveLength(CHANNEX_AVAILABILITY_BATCH_VALUE_LIMIT);
    expect(batch.request.values).toContainEqual(value("b", day(0), day(0), 3));
    expect(batch.nights).toEqual([...later.slice(0, 99), night("b", day(0), 3)]);
  });

  it("stops at 400 nights, so a batch of year-long ranges stays bounded", () => {
    const year = (room: string) =>
      Array.from({ length: 366 }, (_, index) => night(room, day(index), 3));
    const batch = channexAvailabilityBatchValues(property, [...year("a"), ...year("b")]);
    expect(batch.nights).toHaveLength(CHANNEX_AVAILABILITY_BATCH_NIGHT_LIMIT);
    // Both rooms' first 200 nights, each one range.
    expect(batch.request.values).toEqual([
      value("a", day(0), day(199), 3),
      value("b", day(0), day(199), 3),
    ]);
  });
});
