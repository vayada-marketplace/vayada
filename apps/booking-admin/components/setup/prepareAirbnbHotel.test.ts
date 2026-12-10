import { describe, expect, it, vi } from "vitest";
import { describeAirbnbStartError, prepareAirbnbHotel } from "./prepareAirbnbHotel";

const propertyId = "10090000-0000-4000-8000-000000000001";
const commandId = "10090000-0000-4000-8000-000000000009";
const operationId = "10090000-0000-4000-8000-000000000002";

describe("prepareAirbnbHotel (VAY-2653)", () => {
  it("prepares the hotel through the import's own route, sending only the command id", async () => {
    const client = {
      get: vi.fn(async () => ({
        propertyId,
        connection: { status: "disconnected", externalPropertyId: null },
      })),
      post: vi.fn(async () => ({
        operationId,
        propertyId,
        commandId,
        operationType: "enable",
        status: "succeeded",
      })),
    };
    await prepareAirbnbHotel(client as never, propertyId, commandId, new AbortController().signal);
    expect(client.post).toHaveBeenCalledTimes(1);
    expect(client.post).toHaveBeenCalledWith(
      `/api/hotel-setup/properties/${propertyId}/airbnb-import/prepare`,
      { commandId },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    // The generic Channex command route is never used for enable any more.
    expect(JSON.stringify(client.post.mock.calls)).not.toContain("/channex/commands");
  });

  it("reads the closed generic route as temporarily disabled", () => {
    expect(describeAirbnbStartError({ status: 409, data: { code: "channex_enable_closed" } })).toBe(
      "airbnb.error.temporarilyDisabled",
    );
    expect(
      describeAirbnbStartError({ status: 503, data: { code: "channex_commands_unavailable" } }),
    ).toBe("airbnb.error.temporarilyDisabled");
    expect(
      describeAirbnbStartError({ status: 409, data: { code: "channex_binding_exists" } }),
    ).toBe("airbnb.error.notReady");
  });
});
