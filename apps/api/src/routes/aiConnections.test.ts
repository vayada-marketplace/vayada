import type { RequestSource } from "@vayada/backend-auth";
import Fastify from "fastify";
import { describe, expect, it, vi } from "vitest";

import type { AiConnectionItem, AiConnectionStore } from "../ai/mcp/connections.js";
import { registerAiConnectionRoutes } from "./aiConnections.js";

const ORG = "25130000-0000-4000-8000-000000000001";
const OWNER = "25130000-0000-4000-8000-000000000002";
const STAFF = "25130000-0000-4000-8000-000000000003";
const CONNECTION = "25130000-0000-4000-8000-000000000010";

const item: AiConnectionItem = {
  id: CONNECTION,
  userId: STAFF,
  clientId: "https://chatgpt.com/oauth/client.json",
  appName: "ChatGPT",
  createdAt: "2026-12-14T09:00:00+00:00",
  lastUsedAt: "2026-12-14T09:05:00+00:00",
};

async function routeApp(
  options: {
    userId?: string;
    roleKey?: string;
    kind?: "hotel_group" | "platform";
    source?: RequestSource;
    revoked?: number[];
  } = {},
) {
  const revokeAnswers = [...(options.revoked ?? [1])];
  const store = {
    check: vi.fn(),
    approve: vi.fn(),
    list: vi.fn(async () => [item]),
    revoke: vi.fn(async () => revokeAnswers.shift() ?? 0),
    connectionsEnabled: vi.fn(async () => true),
    setConnectionsEnabled: vi.fn(async () => undefined),
  } satisfies AiConnectionStore;
  const app = Fastify({ logger: false });
  app.decorateRequest("authContext", null);
  app.addHook("onRequest", async (request) => {
    request.authContext = {
      actor: {
        internalUserId: options.userId ?? STAFF,
        providerIdentity: { provider: "workos", providerUserId: "user_1" },
        email: "user@example.com",
        status: "active",
      },
      selectedOrganization: {
        organizationId: ORG,
        kind: options.kind ?? "hotel_group",
        status: "active",
      },
      membership: {
        membershipId: "25130000-0000-4000-8000-0000000000ff",
        status: "active",
        roleKey: options.roleKey ?? "front_desk",
        workosRoleSlugs: [],
        permissions: [],
      },
      linkedResources: [],
      entitlements: [],
      locale: "en",
      currency: "EUR",
      audit: {
        requestId: "r",
        source: options.source ?? "api",
        receivedAt: "2026-12-14T10:00:00.000Z",
      },
    };
  });
  await app.register(registerAiConnectionRoutes, { prefix: "/api/ai", store });
  return { app, store };
}

describe("Connected AI apps (VAY-2513)", () => {
  it("lists a staff member's own AI apps and the owner's whole account", async () => {
    const staff = await routeApp();
    const mine = await staff.app.inject({ method: "GET", url: "/api/ai/connections" });
    expect(mine.statusCode).toBe(200);
    expect(mine.headers["cache-control"]).toBe("private, no-store");
    expect(mine.json()).toEqual({
      connections: [{ ...item, mine: true }],
      owner: false,
      connectionsEnabled: true,
    });
    expect(staff.store.list).toHaveBeenCalledWith({ organizationId: ORG, userId: STAFF });

    const owner = await routeApp({ userId: OWNER, roleKey: "hotel_owner" });
    const all = await owner.app.inject({ method: "GET", url: "/api/ai/connections" });
    expect(all.json()).toMatchObject({
      connections: [{ id: CONNECTION, mine: false }],
      owner: true,
    });
    expect(owner.store.list).toHaveBeenCalledWith({ organizationId: ORG });
  });

  it("revokes your own connection; the owner may revoke anyone's in the account", async () => {
    const staff = await routeApp({ revoked: [0] });
    const refused = await staff.app.inject({
      method: "POST",
      url: `/api/ai/connections/${CONNECTION}/revoke`,
    });
    expect(refused.statusCode).toBe(404);
    expect(staff.store.revoke).toHaveBeenCalledTimes(1);
    expect(staff.store.revoke).toHaveBeenCalledWith({
      organizationId: ORG,
      connectionId: CONNECTION,
      userId: STAFF,
      actorUserId: STAFF,
      reason: "self",
    });

    const owner = await routeApp({ userId: OWNER, roleKey: "hotel_owner", revoked: [0, 1] });
    const revoked = await owner.app.inject({
      method: "POST",
      url: `/api/ai/connections/${CONNECTION}/revoke`,
    });
    expect([revoked.statusCode, revoked.json()]).toEqual([200, { revoked: 1 }]);
    expect(owner.store.revoke).toHaveBeenLastCalledWith({
      organizationId: ORG,
      connectionId: CONNECTION,
      actorUserId: OWNER,
      reason: "owner",
    });

    const badId = await owner.app.inject({
      method: "POST",
      url: "/api/ai/connections/not-an-id/revoke",
    });
    expect(badId.statusCode).toBe(404);
  });

  it("revokes all of yours, or the whole account's only as the owner", async () => {
    const staff = await routeApp({ revoked: [3] });
    const mine = await staff.app.inject({
      method: "POST",
      url: "/api/ai/connections/revoke-all",
      payload: {},
    });
    expect([mine.statusCode, mine.json()]).toEqual([200, { revoked: 3 }]);
    expect(staff.store.revoke).toHaveBeenCalledWith({
      organizationId: ORG,
      userId: STAFF,
      actorUserId: STAFF,
      reason: "self",
    });
    const account = await staff.app.inject({
      method: "POST",
      url: "/api/ai/connections/revoke-all",
      payload: { scope: "account" },
    });
    expect(account.statusCode).toBe(403);
    const odd = await staff.app.inject({
      method: "POST",
      url: "/api/ai/connections/revoke-all",
      payload: { scope: "everyone" },
    });
    expect(odd.statusCode).toBe(422);

    const owner = await routeApp({ userId: OWNER, roleKey: "hotel_owner", revoked: [7] });
    const everyone = await owner.app.inject({
      method: "POST",
      url: "/api/ai/connections/revoke-all",
      payload: { scope: "account" },
    });
    expect(everyone.json()).toEqual({ revoked: 7 });
    expect(owner.store.revoke).toHaveBeenCalledWith({
      organizationId: ORG,
      actorUserId: OWNER,
      reason: "owner",
    });
  });

  it("lets only the owner switch AI connections on or off", async () => {
    const staff = await routeApp();
    expect((await staff.app.inject({ method: "GET", url: "/api/ai/settings" })).json()).toEqual({
      connectionsEnabled: true,
    });
    const refused = await staff.app.inject({
      method: "PUT",
      url: "/api/ai/settings",
      payload: { connectionsEnabled: false },
    });
    expect(refused.statusCode).toBe(403);
    expect(staff.store.setConnectionsEnabled).not.toHaveBeenCalled();

    const owner = await routeApp({ userId: OWNER, roleKey: "hotel_owner" });
    const off = await owner.app.inject({
      method: "PUT",
      url: "/api/ai/settings",
      payload: { connectionsEnabled: false },
    });
    expect([off.statusCode, off.json()]).toEqual([200, { connectionsEnabled: false }]);
    expect(owner.store.setConnectionsEnabled).toHaveBeenCalledWith({
      organizationId: ORG,
      enabled: false,
      actorUserId: OWNER,
    });
    const bad = await owner.app.inject({
      method: "PUT",
      url: "/api/ai/settings",
      payload: { connectionsEnabled: "no" },
    });
    expect(bad.statusCode).toBe(422);
  });

  it("refuses AI actions and accounts that are not hotels", async () => {
    for (const options of [{ source: "agent" as const }, { kind: "platform" as const }]) {
      const { app, store } = await routeApp({ ...options, roleKey: "hotel_owner" });
      for (const [method, url] of [
        ["GET", "/api/ai/connections"],
        ["POST", `/api/ai/connections/${CONNECTION}/revoke`],
        ["POST", "/api/ai/connections/revoke-all"],
        ["GET", "/api/ai/settings"],
        ["PUT", "/api/ai/settings"],
      ] as const) {
        const response = await app.inject({
          method,
          url,
          ...(method === "GET" ? {} : { payload: {} }),
        });
        expect([method, url, response.statusCode]).toEqual([method, url, 403]);
      }
      expect(store.revoke).not.toHaveBeenCalled();
      expect(store.setConnectionsEnabled).not.toHaveBeenCalled();
    }
  });
});
