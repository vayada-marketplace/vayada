import { describe, expect, it } from "vitest";

import { conciergeConnectHotelId } from "./conciergeConnectClient";

describe("conciergeConnectHotelId (VAY-2539)", () => {
  it("reads the hotel from the state Meta hands back, and nothing from a broken one", () => {
    const data = Buffer.from(
      JSON.stringify({ hotelId: "booking_hotel_alpenrose", propertyId: "p", userId: "u" }),
    ).toString("base64url");

    expect(conciergeConnectHotelId(`${data}.signature`)).toBe("booking_hotel_alpenrose");
    expect(conciergeConnectHotelId("not-a-state")).toBeNull();
    expect(conciergeConnectHotelId("")).toBeNull();
  });
});
