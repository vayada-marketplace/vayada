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
import { WORLD, worldAuthorization, worldContext } from "./actionTestWorld.fixtures.js";
import { bookingsSearch } from "./bookings.js";
import type { RouteAction } from "./defineRouteAction.js";
import { runRouteAction } from "./runRouteAction.js";

const PERMISSIONS: PermissionKey[] = ["pms.reservation.read", "pms.guest_contact.read"];
const seen: PmsReservationListFilters[] = [];
const repository = {
  async listReservationsByPropertyId(_propertyId: string, filters: PmsReservationListFilters) {
    seen.push(filters);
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
    client: "test_app",
  });
}

describe("bookings_search (VAY-2509)", () => {
  it("lets the person's own search match contacts, but never an AI's", async () => {
    seen.length = 0;
    const own = await app.inject({
      method: "GET",
      url: `/api/pms/properties/${WORLD.P1}/reservations?search=ada`,
      headers: { authorization: "Bearer owner-token" },
    });
    expect(own.statusCode).toBe(200);
    expect(seen[0]).toMatchObject({ search: "ada", canReadGuestContact: true });
    expect(seen[0]!.searchGuestContact).toBeUndefined();

    const ai = await delegatedReadFor(app, PERMISSIONS, bookingsSearch, {
      propertyId: WORLD.P1,
      search: "ada",
    });
    expect(ai).toMatchObject({ ok: true });
    expect(seen[1]).toMatchObject({ search: "ada", searchGuestContact: false, limit: 20 });
  });

  it("refuses an email, a wildcard and a stay range mixed with other filters, before anything runs", async () => {
    seen.length = 0;
    for (const input of [
      { search: "ada@example.com" },
      { search: "a%" },
      { search: "x" },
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
  });

  it("asks for at most 50 bookings, 20 when no limit is given", () => {
    expect(bookingsSearch.input.parse({ propertyId: WORLD.P1 })).toMatchObject({
      limit: 20,
      offset: 0,
    });
    expect(() => bookingsSearch.input.parse({ propertyId: WORLD.P1, limit: 51 })).toThrow();
  });
});
