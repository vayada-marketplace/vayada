import { describe, expect, it, vi } from "vitest";

import { lockHotelCatalogSetupScope } from "./hotelCatalogStep1Repository.js";

const PROPERTY = "aaaaaaaa-0000-4000-8000-000000000001";
const scope = {
  organizationId: "bbbbbbbb-0000-4000-8000-000000000001",
  propertyId: PROPERTY,
  actorUserId: "cccccccc-0000-4000-8000-000000000001",
};

describe("setup's Present your hotel lock takes the AI's limits (VAY-2725)", () => {
  it("refuses a write the AI's limits don't allow, before reading anything", async () => {
    for (const authorityNarrowing of [
      { access: "read" as const, propertyIds: [PROPERTY] },
      { access: "change" as const, propertyIds: ["dddddddd-0000-4000-8000-000000000001"] },
    ]) {
      const query = vi.fn();
      expect(
        await lockHotelCatalogSetupScope({ query } as never, { ...scope, authorityNarrowing }),
      ).toBe(false);
      expect(query).not.toHaveBeenCalled();
    }
  });

  it("locks as before for a person's request or an AI change on its property", async () => {
    for (const authorityNarrowing of [
      null,
      { access: "change" as const, propertyIds: [PROPERTY] },
    ]) {
      const query = vi.fn().mockResolvedValue({ rows: [{ propertyId: PROPERTY }] });
      expect(
        await lockHotelCatalogSetupScope({ query } as never, { ...scope, authorityNarrowing }),
      ).toBe(true);
      expect(query).toHaveBeenCalledTimes(1);
    }
  });
});
