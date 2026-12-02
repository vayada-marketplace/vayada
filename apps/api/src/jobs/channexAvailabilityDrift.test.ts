import { describe, expect, it } from "vitest";
import {
  compareChannexAvailability,
  MAX_RESEND_NIGHTS,
  parseResendNights,
} from "./channexAvailabilityDrift.js";

const ROOM = "6a70386f-0000-4000-8000-000000000001";

describe("Channex availability drift (VAY-2623)", () => {
  it("compares each confirmed night with what Channex shows", () => {
    const nights = [
      { externalRoomTypeId: ROOM, date: "2026-12-02", count: 2 },
      { externalRoomTypeId: ROOM, date: "2026-12-03", count: 2 },
      { externalRoomTypeId: ROOM, date: "2026-12-04", count: 2 },
      { externalRoomTypeId: ROOM, date: "2026-12-05", count: 2 },
      { externalRoomTypeId: "other-room", date: "2026-12-02", count: 1 },
    ];
    expect(
      compareChannexAvailability(nights, {
        [ROOM]: { "2026-12-02": 2, "2026-12-03": 3, "2026-12-04": "1", "2026-12-05": -1 },
      }),
    ).toEqual({
      more: [{ externalRoomTypeId: ROOM, date: "2026-12-03" }],
      fewer: [{ externalRoomTypeId: ROOM, date: "2026-12-04" }],
      // A negative count and a room Channex doesn't list are neither more nor fewer.
      unreadable: 2,
    });
  });

  it("reads a sync job's nights to send again, and refuses a malformed list", () => {
    expect(parseResendNights(undefined)).toEqual([]);
    expect(parseResendNights(null)).toEqual([]);
    expect(parseResendNights([{ externalRoomTypeId: ROOM, date: "2026-12-03" }])).toEqual([
      { externalRoomTypeId: ROOM, date: "2026-12-03" },
    ]);
    for (const malformed of [
      {},
      [{ externalRoomTypeId: ROOM }],
      [{ externalRoomTypeId: ROOM, date: "2026-02-30" }],
      [{ externalRoomTypeId: ` ${ROOM}`, date: "2026-12-03" }],
      [{ externalRoomTypeId: ROOM, date: "2026-12-03", count: 2 }],
      Array.from({ length: MAX_RESEND_NIGHTS + 1 }, () => ({
        externalRoomTypeId: ROOM,
        date: "2026-12-03",
      })),
    ])
      expect(parseResendNights(malformed)).toBeNull();
  });
});
