import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";

const policy = vi.hoisted(() => ({ context: null as unknown }));
vi.mock("./policy.js", () => ({ enforceRoutePolicy: vi.fn(() => policy.context) }));

import type { PropertyListingSourceRepository } from "../domains/propertyListingSource.js";
import { registerPropertyListingSourceRoutes } from "./propertyListingSource.js";

const propertyId = "3f2c4d5e-6a7b-4c8d-9e0f-112233445566";
const organizationId = "9a8b7c6d-5e4f-4a3b-9c2d-1e0f2a3b4c5d";
const userId = "b1c2d3e4-f5a6-4b7c-8d9e-0f1a2b3c4d5e";
const confirmation = { confirmedByUserId: userId, confirmedAt: "2026-12-20T22:30:00.000Z" };

function context(overrides: { sessionId?: string | null; delegated?: boolean } = {}) {
  return {
    selectedOrganization: { organizationId, kind: "hotel_group" },
    actor: {
      internalUserId: userId,
      providerIdentity: {
        sessionId: overrides.sessionId === undefined ? "session-1" : overrides.sessionId,
      },
    },
    linkedResources: [],
    membership: { roleKey: "hotel_owner" },
    ...(overrides.delegated ? { delegation: { access: "change" } } : {}),
  };
}

async function confirm(repository: Partial<PropertyListingSourceRepository>, payload?: unknown) {
  const app = Fastify();
  await registerPropertyListingSourceRoutes(app, {
    repository: repository as PropertyListingSourceRepository,
  });
  const response = await app.inject({
    method: "PUT",
    url: `/properties/${propertyId}/own-listing-confirmation`,
    ...(payload === undefined
      ? {}
      : { payload: JSON.stringify(payload), headers: { "content-type": "application/json" } }),
  });
  await app.close();
  return response;
}

beforeEach(() => {
  policy.context = context();
});

// VAY-2723: the AI connect page's "this is my own listing" tick.
describe("PUT .../own-listing-confirmation (VAY-2723)", () => {
  it("saves the person's tick for the property and answers who and when", async () => {
    const confirmOwnListing = vi.fn(async () => confirmation);
    const response = await confirm({ confirmOwnListing }, {});
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual(confirmation);
    expect(confirmOwnListing).toHaveBeenCalledWith({
      organizationId,
      propertyId,
      actorUserId: userId,
      authorityNarrowing: null,
    });
  });

  it("takes the tick only from the person's own session, never an AI app", async () => {
    const confirmOwnListing = vi.fn(async () => confirmation);
    policy.context = context({ sessionId: null });
    expect((await confirm({ confirmOwnListing })).json()).toEqual({
      code: "person_session_required",
    });
    // An AI app's request carries the person's session too: its delegation refuses it.
    policy.context = context({ delegated: true });
    expect((await confirm({ confirmOwnListing })).json()).toEqual({
      code: "person_session_required",
    });
    expect(confirmOwnListing).not.toHaveBeenCalled();
  });

  it("refuses a body with fields, and a property it can't set up", async () => {
    const confirmOwnListing = vi.fn(async () => null);
    expect((await confirm({ confirmOwnListing }, { own: true })).statusCode).toBe(400);
    const missing = await confirm({ confirmOwnListing });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toMatchObject({ code: "property_not_found" });
  });
});
