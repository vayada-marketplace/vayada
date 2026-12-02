// VAY-2509: the booking reads for AI apps. The generated safety tests (actionSafety.test.ts) cover
// leaks, permissions and other hotels; these cover what the search lets an AI ask.
import { createFakeVerifier, type PermissionKey, type VerifiedSession } from "@vayada/backend-auth";
import { afterAll, describe, expect, it } from "vitest";

import { buildApp } from "../../app.js";
import type {
  PmsOperationsReadRepository,
  PmsReservationListFilters,
} from "../../domains/pmsOperationsReadModel.js";
import { memoryAiActionLog } from "../actionLog/memoryActionLog.fixtures.js";
import { testLimits } from "../limits/limits.fixtures.js";
import { WORLD, worldAuthorization, worldContext } from "./actionTestWorld.fixtures.js";
import { bookingsSearch } from "./bookings.js";
import type { RouteAction } from "./defineRouteAction.js";
import { runRouteAction } from "./runRouteAction.js";

const PERMISSIONS: PermissionKey[] = ["pms.reservation.read", "pms.guest_contact.read"];
const seen: PmsReservationListFilters[] = [];
const stayRanges: { from: string; to: string; canReadGuestContact: boolean }[] = [];
const repository = {
  async listReservationsByPropertyId(_propertyId: string, filters: PmsReservationListFilters) {
    seen.push(filters);
    return { items: [], total: 0, sourceFreshness: {} };
  },
  async listReservationsOverlappingStayRangeByPropertyId(
    _propertyId: string,
    range: { from: string; to: string; canReadGuestContact: boolean },
  ) {
    stayRanges.push(range);
    return { items: [], total: 0, sourceFreshness: {} };
  },
} as unknown as PmsOperationsReadRepository;
const session: VerifiedSession = {
  workosUserId: `wos_${WORLD.OWNER}`,
  workosOrgId: "org_wos_a",
  sessionId: "owner-session",
  expiresAt: Math.floor(Date.now() / 1_000) + 600,
};
const world = worldAuthorization(PERMISSIONS);
const app = buildApp({
  logger: false,
  pmsOperationsRepository: repository,
  auth: { ...world.auth, verifier: createFakeVerifier(new Map([["owner-token", session]])) },
});
afterAll(async () => {
  await app.close();
});

/** One AI call as the owner, through the runner both surfaces use. */
async function delegatedReadFor(
  target: typeof app,
  permissions: readonly PermissionKey[],
  action: RouteAction,
  input: Record<string, unknown>,
) {
  const context = await worldContext(WORLD.OWNER, WORLD.ORG_A, permissions, "mcp");
  return runRouteAction(target, context, action, input, {
    log: memoryAiActionLog(),
    limits: testLimits(),
    client: "test_app",
  });
}

describe("bookings_search (VAY-2509)", () => {
  it("lets the person's own search match parts and contacts, an AI's only a whole reference or name", async () => {
    seen.length = 0;
    const own = await app.inject({
      method: "GET",
      url: `/api/pms/properties/${WORLD.P1}/reservations?search=ada`,
      headers: { authorization: "Bearer owner-token" },
    });
    expect(own.statusCode).toBe(200);
    expect(seen[0]).toMatchObject({ search: "ada", canReadGuestContact: true });
    expect(seen[0]!.searchGuestContact).toBeUndefined();
    expect(seen[0]!.exactSearch).toBeUndefined();

    const ai = await delegatedReadFor(app, PERMISSIONS, bookingsSearch, {
      propertyId: WORLD.P1,
      search: "ada",
    });
    expect(ai).toMatchObject({ ok: true });
    // Without a limit the route's own page of 50 applies.
    expect(seen[1]).toMatchObject({
      search: "ada",
      searchGuestContact: false,
      exactSearch: true,
      limit: 50,
      offset: 0,
    });
  });

  it("reads a stay range through the route's overlap read", async () => {
    stayRanges.length = 0;
    const result = await delegatedReadFor(app, PERMISSIONS, bookingsSearch, {
      propertyId: WORLD.P1,
      stayFrom: "2026-12-14",
      stayTo: "2026-12-18",
      limit: 10,
    });
    expect(result).toMatchObject({
      ok: true,
      data: { items: [], pagination: { total: 0, limit: 10, offset: 0 } },
    });
    expect(stayRanges).toEqual([expect.objectContaining({ from: "2026-12-14", to: "2026-12-18" })]);
  });

  it("refuses an email, a wildcard, an unknown status and mixed filters, before anything runs", async () => {
    seen.length = 0;
    stayRanges.length = 0;
    for (const input of [
      { search: "ada@example.com" },
      { search: "a%" },
      { search: "x" },
      { status: "cancelled" },
      { stayFrom: "2026-12-01" },
      { stayFrom: "2026-12-01", stayTo: "2026-12-05", status: "confirmed" },
      { stayFrom: "2026-12-01", stayTo: "2027-03-01" },
      { arrivalFrom: "2026-12-05", arrivalTo: "2026-12-01" },
      { limit: 51 },
    ]) {
      const result = await delegatedReadFor(app, PERMISSIONS, bookingsSearch, {
        propertyId: WORLD.P1,
        ...input,
      });
      expect(result, JSON.stringify(input)).toMatchObject({
        ok: false,
        error: { code: "invalid_input" },
      });
    }
    expect(seen).toEqual([]);
    expect(stayRanges).toEqual([]);
  });

  it("asks for at most 50 bookings", () => {
    expect(bookingsSearch.input.parse({ propertyId: WORLD.P1, limit: 50 })).toMatchObject({
      limit: 50,
    });
    expect(() => bookingsSearch.input.parse({ propertyId: WORLD.P1, limit: 51 })).toThrow();
  });
});
