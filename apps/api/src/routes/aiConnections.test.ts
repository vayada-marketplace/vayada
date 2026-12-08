import type { PermissionKey, RequestSource } from "@vayada/backend-auth";
import Fastify from "fastify";
import { describe, expect, it, vi } from "vitest";

import type {
  AiAccountSettings,
  AiConnectionItem,
  AiConnectionStore,
} from "../ai/mcp/connections.js";
import { registerAiConnectionRoutes, type AiConnectionRoutesOptions } from "./aiConnections.js";

const ORG = "25130000-0000-4000-8000-000000000001";
const OWNER = "25130000-0000-4000-8000-000000000002";
const STAFF = "25130000-0000-4000-8000-000000000003";
const CONNECTION = "25130000-0000-4000-8000-000000000010";
const ORIGIN = "https://pms.vayada.test";
const NO_GUEST_DATA: AiAccountSettings["guestData"] = {
  finance: null,
  guest_names: null,
  guest_text: null,
  contact_details: null,
};

const item: AiConnectionItem = {
  id: CONNECTION,
  userId: STAFF,
  clientId: "https://chatgpt.com/oauth/client.json",
  appName: "ChatGPT",
  createdAt: "2026-12-14T09:00:00+00:00",
  lastUsedAt: "2026-12-14T09:05:00+00:00",
  personName: "Lukas Brandt",
  personEmail: "lukas@example.test",
  roleName: null,
  roleKey: "front_desk",
};

async function routeApp(
  options: {
    userId?: string;
    roleKey?: string;
    kind?: "hotel_group" | "platform";
    source?: RequestSource;
    revoked?: number[];
    connect?: AiConnectionRoutesOptions["connect"];
    preview?: Awaited<ReturnType<AiConnectionStore["preview"]>>;
    connectionsEnabled?: boolean;
    switchedBy?: string;
    mcpAddress?: string;
    sessionId?: string | null;
    impersonated?: boolean;
    delegated?: boolean;
    guestData?: AiAccountSettings["guestData"];
    permissions?: PermissionKey[];
    guestDataAnswer?: "saved" | "locked";
    grantRevoker?: AiConnectionRoutesOptions["grantRevoker"];
    grantsToClear?: { workosUserId: string; clientId: string }[] | "fails";
    grantStillFree?: boolean;
  } = {},
) {
  const revokeAnswers = [...(options.revoked ?? [1])];
  const store = {
    check: vi.fn(),
    approve: vi.fn(async () => ({ id: "approval" })),
    withdrawApproval: vi.fn(async () => undefined),
    preview: vi.fn(async () =>
      options.preview === undefined
        ? {
            accountName: "Hotel Alpenrose",
            roleName: null,
            roleKey: "front_desk",
            mayConnect: true,
          }
        : options.preview,
    ),
    list: vi.fn(async () => [item]),
    active: vi.fn(async () => true),
    revoke: vi.fn(async () => revokeAnswers.shift() ?? 0),
    grantsToClear: vi.fn(async () => {
      if (options.grantsToClear === "fails") throw new Error("database unavailable");
      return options.grantsToClear ?? [];
    }),
    grantStillFree: vi.fn(async () => options.grantStillFree ?? true),
    markGrantCleared: vi.fn(async () => undefined),
    connectionsEnabled: vi.fn(async () => options.connectionsEnabled ?? true),
    accountSettings: vi.fn(async () => ({
      accountName: "Hotel Alpenrose",
      connectionsEnabled: options.connectionsEnabled ?? true,
      updatedAt: options.switchedBy ? "2026-12-16T08:00:00+00:00" : null,
      updatedByUserId: options.switchedBy ?? null,
      updatedByName: options.switchedBy ? "Anna Weber" : null,
      guestData: options.guestData ?? NO_GUEST_DATA,
    })),
    setConnectionsEnabled: vi.fn(async () => undefined),
    setGuestData: vi.fn(async () => options.guestDataAnswer ?? ("saved" as const)),
  } satisfies AiConnectionStore;
  const app = Fastify({ logger: false });
  app.decorateRequest("authContext", null);
  app.addHook("onRequest", async (request) => {
    request.authContext = {
      actor: {
        internalUserId: options.userId ?? STAFF,
        providerIdentity: {
          provider: "workos",
          providerUserId: "user_1",
          ...(options.sessionId === null ? {} : { sessionId: options.sessionId ?? "session_1" }),
          ...(options.impersonated ? { impersonated: true as const } : {}),
        },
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
        permissions: options.permissions ?? [],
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
      ...(options.delegated ? { delegation: { access: "read" } } : {}),
    } as NonNullable<typeof request.authContext>;
  });
  await app.register(registerAiConnectionRoutes, {
    prefix: "/api/ai",
    store,
    allowedOrigins: [ORIGIN],
    ...(options.connect ? { connect: options.connect } : {}),
    ...(options.mcpAddress ? { mcpAddress: options.mcpAddress } : {}),
    ...(options.grantRevoker ? { grantRevoker: options.grantRevoker } : {}),
  });
  // Every request comes from a vayada app unless a test says otherwise.
  const inject = (request: {
    method: "GET" | "POST" | "PUT";
    url: string;
    payload?: object;
    headers?: Record<string, string>;
  }) => app.inject({ ...request, headers: { origin: ORIGIN, ...request.headers } });
  return { app: { inject }, store };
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
      accountName: "Hotel Alpenrose",
      switchedOff: null,
      guestData: NO_GUEST_DATA,
      guestDataForMe: [],
      // Without MCP set up nothing is open, and no address is shown.
      available: false,
      mcpAddress: null,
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

  it("says whether AI apps are open, where to connect, and who switched them off (VAY-2514)", async () => {
    const connect = {
      available: vi.fn(async () => true),
      complete: vi.fn(async () => ({ redirectUri: "https://auth.example.test/next" })),
    };
    const mcpAddress = "https://mcp.vayada.test/mcp";
    const open = await routeApp({ connect, mcpAddress });
    expect(
      (await open.app.inject({ method: "GET", url: "/api/ai/connections" })).json(),
    ).toMatchObject({ available: true, mcpAddress, switchedOff: null });
    expect((await open.app.inject({ method: "GET", url: "/api/ai/settings" })).json()).toEqual({
      connectionsEnabled: true,
      available: true,
    });

    for (const [switchedBy, byMe] of [
      [OWNER, true],
      [STAFF, false],
    ] as const) {
      const off = await routeApp({
        userId: OWNER,
        roleKey: "hotel_owner",
        connect,
        mcpAddress,
        connectionsEnabled: false,
        switchedBy,
      });
      expect(
        (await off.app.inject({ method: "GET", url: "/api/ai/connections" })).json(),
      ).toMatchObject({
        connectionsEnabled: false,
        switchedOff: { at: "2026-12-16T08:00:00+00:00", byMe, byName: "Anna Weber" },
      });
    }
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
      target: { connectionId: CONNECTION, userId: STAFF },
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
      target: { connectionId: CONNECTION },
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
      target: { userId: STAFF },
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
      target: { wholeAccount: true },
      actorUserId: OWNER,
      reason: "owner",
    });
  });

  it("clears a removed AI app's grant at WorkOS at once; the Remove stands if WorkOS fails (VAY-2633)", async () => {
    const pair = {
      workosUserId: "user_1",
      clientId: "https://claude.ai/oauth/mcp-oauth-client-metadata",
    };
    const revoker = { revoke: vi.fn(async () => undefined) };
    const cleared = await routeApp({ revoked: [1], grantRevoker: revoker, grantsToClear: [pair] });
    const removed = await cleared.app.inject({
      method: "POST",
      url: `/api/ai/connections/${CONNECTION}/revoke`,
    });
    expect([removed.statusCode, removed.json()]).toEqual([200, { revoked: 1 }]);
    expect(cleared.store.grantsToClear).toHaveBeenCalledWith({
      organizationId: ORG,
      connectionId: CONNECTION,
    });
    expect(revoker.revoke).toHaveBeenCalledWith(pair);
    expect(cleared.store.markGrantCleared).toHaveBeenCalledWith(pair);

    // WorkOS down: the Remove still answers, and nothing is marked cleared (the upkeep will).
    const down = { revoke: vi.fn(async () => Promise.reject(new Error("WorkOS unavailable"))) };
    const failing = await routeApp({ revoked: [1], grantRevoker: down, grantsToClear: [pair] });
    const stands = await failing.app.inject({
      method: "POST",
      url: `/api/ai/connections/${CONNECTION}/revoke`,
    });
    expect([stands.statusCode, stands.json()]).toEqual([200, { revoked: 1 }]);
    expect(down.revoke).toHaveBeenCalledTimes(1);
    expect(failing.store.markGrantCleared).not.toHaveBeenCalled();

    // "Remove all of mine" clears the person's grants; the owner's whole-account Off leaves them
    // to the upkeep; nothing removed, nothing cleared.
    const mine = await routeApp({ revoked: [2], grantRevoker: revoker, grantsToClear: [pair] });
    await mine.app.inject({
      method: "POST",
      url: "/api/ai/connections/revoke-all",
      payload: { scope: "mine" },
    });
    expect(mine.store.grantsToClear).toHaveBeenCalledWith({ organizationId: ORG, userId: STAFF });
    const owner = await routeApp({
      userId: OWNER,
      roleKey: "hotel_owner",
      revoked: [5],
      grantRevoker: revoker,
    });
    await owner.app.inject({
      method: "POST",
      url: "/api/ai/connections/revoke-all",
      payload: { scope: "account" },
    });
    expect(owner.store.grantsToClear).not.toHaveBeenCalled();
    const none = await routeApp({ revoked: [0, 0], grantRevoker: revoker });
    await none.app.inject({ method: "POST", url: `/api/ai/connections/${CONNECTION}/revoke` });
    expect(none.store.grantsToClear).not.toHaveBeenCalled();

    // A reconnect bound meanwhile: asked again right before the call, nothing is cleared.
    const busy = { revoke: vi.fn(async () => undefined) };
    const rebound = await routeApp({
      revoked: [1],
      grantRevoker: busy,
      grantsToClear: [pair],
      grantStillFree: false,
    });
    await rebound.app.inject({ method: "POST", url: `/api/ai/connections/${CONNECTION}/revoke` });
    expect(busy.revoke).not.toHaveBeenCalled();
    // The grants can't be read: the Remove still answers.
    const unread = await routeApp({ revoked: [1], grantRevoker: busy, grantsToClear: "fails" });
    const answered = await unread.app.inject({
      method: "POST",
      url: `/api/ai/connections/${CONNECTION}/revoke`,
    });
    expect([answered.statusCode, answered.json()]).toEqual([200, { revoked: 1 }]);
  });

  it("lets only the owner switch AI connections on or off", async () => {
    const staff = await routeApp();
    expect((await staff.app.inject({ method: "GET", url: "/api/ai/settings" })).json()).toEqual({
      connectionsEnabled: true,
      available: false,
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

  it("lets staff signed in as the owner look, never change", async () => {
    const { app, store } = await routeApp({
      userId: OWNER,
      roleKey: "hotel_owner",
      impersonated: true,
    });
    expect((await app.inject({ method: "GET", url: "/api/ai/connections" })).statusCode).toBe(200);
    for (const [method, url, payload] of [
      ["POST", `/api/ai/connections/${CONNECTION}/revoke`, {}],
      ["POST", "/api/ai/connections/revoke-all", { scope: "account" }],
      ["PUT", "/api/ai/settings", { connectionsEnabled: true }],
      ["PUT", "/api/ai/settings/guest-data", { kind: "guest_names", on: true }],
    ] as const)
      expect((await app.inject({ method, url, payload })).statusCode).toBe(403);
    expect(store.revoke).not.toHaveBeenCalled();
    expect(store.setConnectionsEnabled).not.toHaveBeenCalled();
    expect(store.setGuestData).not.toHaveBeenCalled();
  });

  describe("guest data for AI apps (VAY-2529)", () => {
    const names = { at: "2026-12-05T09:00:00.000Z", byUserId: OWNER, byName: "Test Owner" };

    it("shows everyone what AI apps also see, and who turned it on", async () => {
      const guestData = { ...NO_GUEST_DATA, guest_names: names };
      const staff = await routeApp({ guestData });
      expect(
        (await staff.app.inject({ method: "GET", url: "/api/ai/connections" })).json(),
      ).toMatchObject({
        guestData: {
          finance: null,
          guest_names: { at: names.at, byMe: false, byName: "Test Owner" },
          guest_text: null,
          contact_details: null,
        },
      });
      const owner = await routeApp({ userId: OWNER, roleKey: "hotel_owner", guestData });
      expect(
        (await owner.app.inject({ method: "GET", url: "/api/ai/connections" })).json(),
      ).toMatchObject({
        guestData: { guest_names: { byMe: true } },
      });
    });

    it("says which kinds the person's own AI apps get, by their own rights", async () => {
      const guestData = { ...NO_GUEST_DATA, guest_names: names, finance: names };
      const mine = async (permissions: PermissionKey[]) =>
        (
          await (
            await routeApp({ guestData, permissions })
          ).app.inject({
            method: "GET",
            url: "/api/ai/connections",
          })
        ).json().guestDataForMe;
      expect(await mine([])).toEqual(["guest_names"]);
      expect(await mine(["pms.finance.read"])).toEqual(["finance", "guest_names"]);
      expect(
        (await (await routeApp()).app.inject({ method: "GET", url: "/api/ai/connections" })).json()
          .guestDataForMe,
      ).toEqual([]);
    });

    it("lets only the owner turn a kind on or off", async () => {
      const staff = await routeApp();
      const refused = await staff.app.inject({
        method: "PUT",
        url: "/api/ai/settings/guest-data",
        payload: { kind: "guest_names", on: true },
      });
      expect(refused.statusCode).toBe(403);
      expect(staff.store.setGuestData).not.toHaveBeenCalled();

      const owner = await routeApp({
        userId: OWNER,
        roleKey: "hotel_owner",
        guestData: { ...NO_GUEST_DATA, guest_names: names },
      });
      const on = await owner.app.inject({
        method: "PUT",
        url: "/api/ai/settings/guest-data",
        payload: { kind: "guest_names", on: true },
      });
      expect([on.statusCode, on.json()]).toEqual([
        200,
        {
          kind: "guest_names",
          on: true,
          switch: { at: names.at, byMe: true, byName: "Test Owner" },
        },
      ]);
      expect(owner.store.setGuestData).toHaveBeenCalledWith({
        organizationId: ORG,
        kind: "guest_names",
        on: true,
        actorUserId: OWNER,
      });
      for (const payload of [{ kind: "names", on: true }, { kind: "finance", on: "yes" }, {}]) {
        const bad = await owner.app.inject({
          method: "PUT",
          url: "/api/ai/settings/guest-data",
          payload,
        });
        expect(bad.statusCode).toBe(422);
      }
    });

    it("refuses guest text while contact details are on, and the reverse", async () => {
      const owner = await routeApp({
        userId: OWNER,
        roleKey: "hotel_owner",
        guestDataAnswer: "locked",
      });
      const locked = await owner.app.inject({
        method: "PUT",
        url: "/api/ai/settings/guest-data",
        payload: { kind: "guest_text", on: true },
      });
      expect(locked.statusCode).toBe(409);
      expect(locked.json()).toMatchObject({ code: "guest_data_locked", category: "conflict" });
    });
  });

  it("answers only the vayada apps' own signed-in sessions", async () => {
    const { app } = await routeApp({ roleKey: "hotel_owner" });
    for (const origin of ["https://evil.example", ""]) {
      const response = await app.inject({
        method: "GET",
        url: "/api/ai/connections",
        headers: { origin },
      });
      expect([origin, response.statusCode]).toEqual([origin, 403]);
    }
    const noSession = await routeApp({ roleKey: "hotel_owner", sessionId: null });
    expect(
      (await noSession.app.inject({ method: "GET", url: "/api/ai/connections" })).statusCode,
    ).toBe(403);
  });

  it("refuses AI actions and accounts that are not hotels", async () => {
    for (const options of [
      { source: "agent" as const },
      { delegated: true },
      { kind: "platform" as const },
    ]) {
      const { app, store } = await routeApp({ ...options, roleKey: "hotel_owner" });
      for (const [method, url] of [
        ["GET", "/api/ai/connections"],
        ["POST", `/api/ai/connections/${CONNECTION}/revoke`],
        ["POST", "/api/ai/connections/revoke-all"],
        ["GET", "/api/ai/settings"],
        ["PUT", "/api/ai/settings"],
        ["PUT", "/api/ai/settings/guest-data"],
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
      expect(store.setGuestData).not.toHaveBeenCalled();
    }
  });

  describe("connect page (VAY-2512)", () => {
    const open = () => ({
      available: vi.fn(async () => true),
      complete: vi.fn(async () => ({ redirectUri: "https://auth.example/oauth2/continue" })),
    });

    it("shows the account and role, then records the Yes and hands over to WorkOS", async () => {
      const connect = open();
      const { app, store } = await routeApp({ connect });
      const preview = await app.inject({ method: "GET", url: "/api/ai/connect/preview" });
      expect(preview.json()).toEqual({
        accountName: "Hotel Alpenrose",
        roleName: null,
        roleKey: "front_desk",
        email: "user@example.com",
        blocked: null,
      });
      const yes = await app.inject({
        method: "POST",
        url: "/api/ai/connect",
        payload: { externalAuthId: "ext_auth_01ABC" },
      });
      expect([yes.statusCode, yes.json()]).toEqual([
        200,
        { redirectUri: "https://auth.example/oauth2/continue" },
      ]);
      expect(store.approve).toHaveBeenCalledWith(
        expect.objectContaining({ organizationId: ORG, userId: STAFF, workosUserId: "user_1" }),
      );
      expect(connect.complete).toHaveBeenCalledWith({
        externalAuthId: "ext_auth_01ABC",
        user: { id: STAFF, email: "user@example.com" },
      });
      // The Yes is recorded before WorkOS finishes, so the AI app's first call finds it.
      expect(store.approve.mock.invocationCallOrder[0]).toBeLessThan(
        connect.complete.mock.invocationCallOrder[0]!,
      );
    });

    it("says why it can't connect: not open yet, switched off, no access", async () => {
      const closed = { ...open(), available: vi.fn(async () => false) };
      for (const [options, blocked] of [
        [{}, "not_open"],
        [{ connect: closed }, "not_open"],
        [{ connect: open(), connectionsEnabled: false }, "switched_off"],
        [
          {
            connect: open(),
            preview: { accountName: "A", roleName: null, roleKey: "front_desk", mayConnect: false },
          },
          "no_access",
        ],
        // No PMS access comes before "switched off": switching on would not help this login.
        [
          {
            connect: open(),
            connectionsEnabled: false,
            preview: { accountName: "A", roleName: null, roleKey: "front_desk", mayConnect: false },
          },
          "no_access",
        ],
      ] as const) {
        const { app, store } = await routeApp(options);
        const preview = await app.inject({ method: "GET", url: "/api/ai/connect/preview" });
        expect(preview.json().blocked).toBe(blocked);
        const yes = await app.inject({
          method: "POST",
          url: "/api/ai/connect",
          payload: { externalAuthId: "ext_auth_01ABC" },
        });
        expect([yes.statusCode, yes.json().code]).toEqual([403, blocked]);
        expect(store.approve).not.toHaveBeenCalled();
      }
    });

    it("refuses a bad link, an expired WorkOS link, and says when WorkOS is down", async () => {
      const connect = open();
      const { app, store } = await routeApp({ connect });
      const bad = await app.inject({
        method: "POST",
        url: "/api/ai/connect",
        payload: { externalAuthId: "not a link/../x" },
      });
      expect([bad.statusCode, bad.json().code]).toEqual([422, "link_expired"]);
      connect.complete.mockRejectedValueOnce(Object.assign(new Error("gone"), { status: 400 }));
      const expired = await app.inject({
        method: "POST",
        url: "/api/ai/connect",
        payload: { externalAuthId: "ext_auth_01ABC" },
      });
      expect([expired.statusCode, expired.json().code]).toEqual([422, "link_expired"]);
      // Our key refused, a rate limit or WorkOS down: starting again wouldn't help, so "try later".
      for (const status of [401, 429, 503]) {
        connect.complete.mockRejectedValueOnce(Object.assign(new Error("no"), { status }));
        const down = await app.inject({
          method: "POST",
          url: "/api/ai/connect",
          payload: { externalAuthId: "ext_auth_01ABC" },
        });
        expect([down.statusCode, down.json().code]).toEqual([503, "unavailable"]);
      }
      // Every failed completion withdraws its Yes, so no other grant can use it.
      expect(store.withdrawApproval).toHaveBeenCalledTimes(4);
      expect(store.withdrawApproval).toHaveBeenCalledWith({ id: "approval", userId: STAFF });
    });

    it("never lets staff signed in as the person, or an AI, say Yes", async () => {
      for (const options of [{ impersonated: true }, { source: "agent" as const }]) {
        const connect = open();
        const { app, store } = await routeApp({ ...options, connect });
        const yes = await app.inject({
          method: "POST",
          url: "/api/ai/connect",
          payload: { externalAuthId: "ext_auth_01ABC" },
        });
        expect(yes.statusCode).toBe(403);
        expect(store.approve).not.toHaveBeenCalled();
        expect(connect.complete).not.toHaveBeenCalled();
      }
    });
  });
});
