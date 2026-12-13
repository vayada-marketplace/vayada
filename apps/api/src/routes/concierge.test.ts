import { createHmac } from "node:crypto";

import type { LinkedResource, ProductEntitlement, RequestContext } from "@vayada/backend-auth";
import Fastify from "fastify";
import { describe, expect, it, vi } from "vitest";

import type { ConciergeConnections, ConnectOutcome } from "../concierge/connections.js";
import { createConnectStateSigner } from "../concierge/connectState.js";
import { MetaGraphError, type MetaPage } from "../concierge/metaGraph.js";
import { agencyPropertyAccessRepository } from "../testAuthorization.js";
import { createInstagramChannel } from "../concierge/instagram.js";
import {
  metaWebhookVerifyToken,
  registerConciergeConnectRoutes,
  registerMetaDeauthorizeRoute,
  registerMetaMessageWebhookRoutes,
  type ConciergeConnectRoutesOptions,
} from "./concierge.js";

// VAY-2539: connecting a hotel's Instagram account through Facebook Login.
const hotelId = "20000000-0000-4000-8000-00000000000a";
const propertyId = "40000000-0000-4000-8000-00000000000a";
// The same hotel under another booking id (an old one): it resolves to the same property.
const aliasHotelId = "20000000-0000-4000-8000-0000000000aa";
const unlistedHotelId = "20000000-0000-4000-8000-00000000000b";
const unlistedPropertyId = "40000000-0000-4000-8000-00000000000b";
// A booking hotel the member has, whose property they can't reach in the PMS.
const strayHotelId = "20000000-0000-4000-8000-00000000000c";
const strayPropertyId = "40000000-0000-4000-8000-00000000000c";
const PROPERTY_OF: Record<string, string> = {
  [hotelId]: propertyId,
  [aliasHotelId]: propertyId,
  [unlistedHotelId]: unlistedPropertyId,
  [strayHotelId]: strayPropertyId,
};
const actorUserId = "50000000-0000-4000-8000-000000000005";
const ORIGIN = "https://next-booking-admin.vayada.com";
const SECRET = "0123456789abcdef0123456789abcdef";
const url = `/api/booking/hotels/${hotelId}/concierge/instagram`;
const headers = { authorization: "Bearer valid-token", origin: ORIGIN };
const PAGE_TOKEN = "EAAG-page-token-for-tests-only";
// The preview's reply to its sample message (board chat 1, VAY-2544).
const REPLY =
  "Hi! I'm the automated booking assistant of Test Villas.\nHow many guests will be staying?";

const page = (overrides: Partial<MetaPage> = {}): MetaPage => ({
  id: "100000000000001",
  name: "Test Villas",
  accessToken: PAGE_TOKEN,
  tasks: ["MANAGE", "MESSAGING"],
  instagram: {
    id: "17841400000000001",
    username: "vayada.testvillas",
    name: "Test Villas",
    pictureUrl: null,
  },
  ...overrides,
});

function fakes(pages: MetaPage[] = [page()]) {
  const graph = {
    loginUrl: vi.fn(
      (state: string) => `https://www.facebook.com/v27.0/dialog/oauth?state=${state}`,
    ),
    exchangeCode: vi.fn(async () => "EAAG-long-lived-user-token"),
    userId: vi.fn(async () => "900000000000001"),
    listPages: vi.fn(async () => pages),
    subscribePage: vi.fn(async () => undefined),
    unsubscribePage: vi.fn(async () => undefined),
  };
  const connections = {
    summary: vi.fn(async () => null),
    isLive: vi.fn(async () => false),
    setLive: vi.fn(async () => true),
    handoverEmail: vi.fn(async () => true),
    setHandoverEmail: vi.fn(async () => undefined),
    connect: vi.fn(
      async (): Promise<ConnectOutcome> => ({
        status: "connected",
        connection: { id: "30000000-0000-4000-8000-000000000001", tokenRevision: 1 },
      }),
    ),
    connectedElsewhere: vi.fn(async (): Promise<Set<string>> => new Set()),
    activeForProperty: vi.fn(async () => null),
    end: vi.fn(async () => true),
    abandon: vi.fn(async () => undefined),
    revokeForUser: vi.fn(async () => 1),
    resumeAfterReconnect: vi.fn(async () => false),
  };
  const tokens = { open: vi.fn(async () => PAGE_TOKEN) };
  const hotelName = vi.fn(async (): Promise<string | null> => "Test Villas");
  return { graph, connections, tokens, hotelName };
}

type Auth = {
  signedIn?: boolean;
  permissions?: string[];
  entitlements?: ProductEntitlement[];
  userId?: string;
};

async function routeApp(
  f: ReturnType<typeof fakes>,
  auth: Auth = {},
  now = Date.now,
  logLines?: string[],
) {
  const app = Fastify({
    logger: logLines
      ? { level: "warn", stream: { write: (line: string) => void logLines.push(line) } }
      : false,
  });
  app.decorateRequest("authContext", null);
  app.addHook("onRequest", async (request) => {
    if (auth.signedIn === false || request.headers.authorization !== "Bearer valid-token") return;
    request.authContext = {
      actor: {
        internalUserId: auth.userId ?? actorUserId,
        providerIdentity: { provider: "workos", providerUserId: "user_1" },
        email: "manager@example.com",
        status: "active",
      },
      selectedOrganization: {
        organizationId: "10000000-0000-4000-8000-000000000001",
        kind: "hotel_group",
        status: "active",
      },
      membership: {
        membershipId: "723e4567-e89b-42d3-a456-426614174000",
        status: "active",
        roleKey: "hotel_manager",
        workosRoleSlugs: ["hotel_manager"],
        permissions: (auth.permissions ?? [
          "booking.settings.manage",
          "pms.inbox.reply",
        ]) as RequestContext["membership"]["permissions"],
      },
      linkedResources: links(),
      entitlements: auth.entitlements ?? [...entitlements("booking"), ...entitlements("pms")],
      locale: "en",
      currency: "EUR",
      audit: {
        requestId: "request-1",
        correlationId: "correlation-1",
        source: "api",
        receivedAt: "2026-12-04T08:00:00.000Z",
      },
    } as RequestContext;
  });
  const options: ConciergeConnectRoutesOptions = {
    graph: f.graph,
    state: createConnectStateSigner(SECRET, now),
    connections: f.connections as unknown as ConciergeConnections,
    tokens: f.tokens,
    resolvePropertyId: async (id) => PROPERTY_OF[id] ?? null,
    hotelName: f.hotelName,
    propertyIds: new Set([propertyId]),
    propertyAccessRepository: agencyPropertyAccessRepository,
    allowedOrigins: [ORIGIN],
  };
  await app.register(registerConciergeConnectRoutes, { prefix: "/api/booking", ...options });
  await app.register(registerMetaDeauthorizeRoute, {
    appSecret: SECRET,
    connections: f.connections as unknown as ConciergeConnections,
  });
  return app;
}

// Only the first hotel is on Concierge's list; the stray hotel's property isn't in the member's PMS.
const BOOKING_HOTELS = [hotelId, aliasHotelId, unlistedHotelId, strayHotelId];
const PMS_PROPERTIES = [propertyId, unlistedPropertyId];

function entitlements(product: "booking" | "pms"): ProductEntitlement[] {
  const [key, resourceType] =
    product === "booking"
      ? ["booking-engine", "booking_hotel"]
      : ["property-management", "pms_property"];
  return (product === "booking" ? BOOKING_HOTELS : PMS_PROPERTIES).map(
    (resourceId) =>
      ({
        product,
        key,
        status: "active",
        resource: { product, resourceType, resourceId },
      }) as ProductEntitlement,
  );
}

function links(): LinkedResource[] {
  return (
    [
      ["hotel_catalog", "property", [...PMS_PROPERTIES, strayPropertyId]],
      // The policy checks the booking hotel under its own id and under its property's.
      ["booking", "booking_hotel", [...BOOKING_HOTELS, ...PMS_PROPERTIES, strayPropertyId]],
      ["pms", "pms_property", PMS_PROPERTIES],
    ] as const
  ).flatMap(([product, resourceType, ids]) =>
    ids.map((resourceId) => ({
      product,
      resourceType,
      resourceId,
      relationship: "owner",
      status: "active",
    })),
  ) as LinkedResource[];
}

async function startState(app: Awaited<ReturnType<typeof routeApp>>) {
  const start = await app.inject({
    method: "POST",
    url: `${url}/connect/start`,
    headers,
    payload: {},
  });
  expect(start.statusCode).toBe(200);
  return new URL(start.json<{ url: string }>().url).searchParams.get("state")!;
}

describe("Concierge Instagram connect routes (VAY-2539)", () => {
  it("connects the hotel's one Instagram account and subscribes its Page", async () => {
    const f = fakes();
    const app = await routeApp(f);
    const state = await startState(app);

    const done = await app.inject({
      method: "POST",
      url: `${url}/connect`,
      headers,
      payload: { code: "meta-code", state },
    });

    expect(done.statusCode).toBe(200);
    expect(done.headers["cache-control"]).toBe("private, no-store");
    expect(f.graph.exchangeCode).toHaveBeenCalledWith("meta-code");
    expect(f.graph.subscribePage).toHaveBeenCalledWith("100000000000001", PAGE_TOKEN);
    // Subscribed only once stored.
    expect(f.graph.subscribePage.mock.invocationCallOrder[0]).toBeGreaterThan(
      f.connections.connect.mock.invocationCallOrder[0]!,
    );
    expect(f.connections.connect).toHaveBeenCalledWith({
      propertyId,
      account: page().instagram,
      pageId: "100000000000001",
      externalUserId: "900000000000001",
      actorUserId,
      pageToken: PAGE_TOKEN,
    });
    expect(done.body).not.toContain(PAGE_TOKEN);
    // VAY-2552 pick 1A: turned back on (if Meta had ended it while live) only once subscribed.
    expect(f.connections.resumeAfterReconnect).toHaveBeenCalledWith({
      id: "30000000-0000-4000-8000-000000000001",
      tokenRevision: 1,
    });
    expect(f.connections.resumeAfterReconnect.mock.invocationCallOrder[0]).toBeGreaterThan(
      f.graph.subscribePage.mock.invocationCallOrder[0]!,
    );
    await app.close();
  });

  it("refuses people who can't change booking settings or reply in the Inbox, and foreign origins", async () => {
    const f = fakes();
    for (const auth of [
      { signedIn: false },
      { permissions: ["booking.settings.manage"] },
      { permissions: ["pms.inbox.reply"] },
      { entitlements: entitlements("booking") },
    ]) {
      const app = await routeApp(f, auth);
      const read = await app.inject({ method: "GET", url, headers });
      expect([401, 403]).toContain(read.statusCode);
      await app.close();
    }
    const app = await routeApp(f);
    const foreign = await app.inject({
      method: "POST",
      url: `${url}/connect/start`,
      headers: { ...headers, origin: "https://evil.example" },
      payload: {},
    });
    expect(foreign.statusCode).toBe(403);
    for (const other of [strayHotelId, "20000000-0000-4000-8000-0000000000ff"]) {
      const otherHotel = await app.inject({
        method: "GET",
        url: `/api/booking/hotels/${other}/concierge/instagram`,
        headers,
      });
      expect(otherHotel.statusCode).toBe(403);
    }
    const unlisted = await app.inject({
      method: "POST",
      url: `/api/booking/hotels/${unlistedHotelId}/concierge/instagram/connect/start`,
      headers,
      payload: {},
    });
    expect(unlisted.json()).toEqual({ code: "concierge_not_available" });
    expect(f.graph.loginUrl).not.toHaveBeenCalled();
    await app.close();
  });

  it("finishes only a connect the same person started for the same hotel in the last 10 minutes", async () => {
    const f = fakes();
    let now = Date.now();
    const app = await routeApp(f, {}, () => now);
    const state = await startState(app);
    const other = await routeApp(f, { userId: "50000000-0000-4000-8000-000000000006" });

    const tampered = `${state.split(".")[0]}.${"A".repeat(43)}`;
    const aliasUrl = `/api/booking/hotels/${aliasHotelId}/concierge/instagram/connect`;
    for (const [target, given, at] of [
      [other, state, `${url}/connect`],
      [app, state, aliasUrl],
      [app, tampered, `${url}/connect`],
      [app, "not-a-state", `${url}/connect`],
    ] as const) {
      const response = await target.inject({
        method: "POST",
        url: at,
        headers,
        payload: { code: "meta-code", state: given },
      });
      expect(response.json()).toEqual({ code: "connect_expired" });
    }
    now += 10 * 60 * 1000 + 1;
    const late = await app.inject({
      method: "POST",
      url: `${url}/connect`,
      headers,
      payload: { code: "meta-code", state },
    });
    expect(late.statusCode).toBe(409);
    expect(f.graph.exchangeCode).not.toHaveBeenCalled();
    await app.close();
    await other.close();
  });

  const otherPage = page({
    id: "100000000000002",
    instagram: { id: "17841400000000002", username: null, name: null, pictureUrl: null },
  });
  it.each([
    ["no_instagram_account", [page({ instagram: null })], []],
    ["several_instagram_accounts", [page(), otherPage], []],
    ["instagram_connected_elsewhere", [page()], ["17841400000000001"]],
    ["page_messaging_not_allowed", [page({ tasks: ["ANALYZE"] })], []],
  ])("answers %s and stores nothing", async (code, pages, elsewhere) => {
    const f = fakes(pages);
    f.connections.connectedElsewhere.mockResolvedValue(new Set(elsewhere));
    const app = await routeApp(f);
    const response = await app.inject({
      method: "POST",
      url: `${url}/connect`,
      headers,
      payload: { code: "meta-code", state: await startState(app) },
    });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({ code });
    expect(f.graph.subscribePage).not.toHaveBeenCalled();
    expect(f.connections.connect).not.toHaveBeenCalled();
    await app.close();
  });

  it("leaves out Pages whose account another hotel uses", async () => {
    const f = fakes([otherPage, page()]);
    f.connections.connectedElsewhere.mockResolvedValue(new Set(["17841400000000002"]));
    const app = await routeApp(f);
    const response = await app.inject({
      method: "POST",
      url: `${url}/connect`,
      headers,
      payload: { code: "meta-code", state: await startState(app) },
    });
    expect(response.statusCode).toBe(200);
    expect(f.connections.connectedElsewhere).toHaveBeenCalledWith(propertyId, [
      "17841400000000002",
      "17841400000000001",
    ]);
    expect(f.connections.connect).toHaveBeenCalledWith(
      expect.objectContaining({ pageId: "100000000000001" }),
    );
    await app.close();
  });

  it("tells a used code apart from Meta being down, and an account another hotel uses", async () => {
    const f = fakes();
    const app = await routeApp(f);
    const attempt = async () =>
      app.inject({
        method: "POST",
        url: `${url}/connect`,
        headers,
        payload: { code: "meta-code", state: await startState(app) },
      });

    f.graph.exchangeCode.mockRejectedValueOnce(new MetaGraphError(400, 100, null));
    expect((await attempt()).json()).toEqual({ code: "connect_expired" });
    f.graph.exchangeCode.mockRejectedValueOnce(new MetaGraphError(500, 2, null));
    const down = await attempt();
    expect(down.statusCode).toBe(502);
    expect(down.json()).toEqual({ code: "meta_unavailable" });
    // A 400 after the code worked is not "expired".
    f.graph.listPages.mockRejectedValueOnce(new MetaGraphError(400, 1, null));
    expect((await attempt()).json()).toEqual({ code: "meta_unavailable" });
    // A missing permission: trying again can't help.
    f.graph.listPages.mockRejectedValueOnce(new MetaGraphError(400, 200, null));
    const refused = await attempt();
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toEqual({ code: "meta_permission_refused" });
    f.connections.connect.mockResolvedValueOnce({ status: "connected_elsewhere" });
    expect((await attempt()).json()).toEqual({ code: "instagram_connected_elsewhere" });
    f.connections.connect.mockResolvedValueOnce({ status: "busy" });
    expect((await attempt()).json()).toEqual({ code: "connect_busy" });
    expect(f.graph.subscribePage).not.toHaveBeenCalled();
    await app.close();
  });

  it.each([
    ["Meta doesn't answer", new MetaGraphError(0, null, null), 502, "meta_unavailable"],
    ["a permission is missing", new MetaGraphError(403, 200, null), 409, "meta_permission_refused"],
  ])(
    "ends the new connection when the Page can't be subscribed: %s",
    async (_why, error, status, code) => {
      const f = fakes();
      f.graph.subscribePage.mockRejectedValueOnce(error);
      const app = await routeApp(f);
      const response = await app.inject({
        method: "POST",
        url: `${url}/connect`,
        headers,
        payload: { code: "meta-code", state: await startState(app) },
      });
      expect(response.statusCode).toBe(status);
      expect(response.json()).toEqual({ code });
      // Ended as a connect that didn't finish (a reconnect's when Concierge was live, VAY-2552).
      expect(f.connections.abandon).toHaveBeenCalledWith({
        id: "30000000-0000-4000-8000-000000000001",
        tokenRevision: 1,
      });
      expect(f.connections.end).not.toHaveBeenCalled();
      // The note to turn Concierge back on stays for the next try (VAY-2552).
      expect(f.connections.resumeAfterReconnect).not.toHaveBeenCalled();
      await app.close();
    },
  );

  it("logs why Meta refused a connect", async () => {
    const f = fakes();
    f.graph.subscribePage.mockRejectedValueOnce(
      new MetaGraphError(403, 200, null, {
        call: "POST /100000000000001/subscribed_apps",
        type: "OAuthException",
        message: "(#200) a permission is missing",
        fbtraceId: "AbCdEf123",
      }),
    );
    const lines: string[] = [];
    const app = await routeApp(f, {}, Date.now, lines);
    await app.inject({
      method: "POST",
      url: `${url}/connect`,
      headers,
      payload: { code: "meta-code", state: await startState(app) },
    });
    await app.close();
    const logged = lines.map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(logged).toContainEqual(
      expect.objectContaining({
        msg: "Concierge Instagram connect refused by Meta",
        metaCall: "POST /100000000000001/subscribed_apps",
        metaCode: 200,
        metaMessage: "(#200) a permission is missing",
        metaTraceId: "AbCdEf123",
      }),
    );
    expect(lines.join("")).not.toContain(PAGE_TOKEN);
  });

  it("disconnects: unsubscribes the Page with the stored token and ends the connection, even if Meta fails", async () => {
    const f = fakes();
    const active = {
      id: "30000000-0000-4000-8000-000000000001",
      propertyId,
      pageId: "100000000000001",
      tokenRevision: 2,
      token: {
        ciphertext: Buffer.alloc(64),
        keyArn: "arn:aws:kms:eu-west-1:269416271598:key/test",
      },
    };
    f.connections.activeForProperty.mockResolvedValue(active as never);
    f.graph.unsubscribePage.mockRejectedValueOnce(new MetaGraphError(500, 2, null));
    const app = await routeApp(f);

    const response = await app.inject({ method: "DELETE", url, headers });

    expect(response.statusCode).toBe(200);
    expect(f.tokens.open).toHaveBeenCalledWith(
      { propertyId, connectionId: active.id, revision: 2 },
      active.token,
    );
    expect(f.graph.unsubscribePage).toHaveBeenCalledWith("100000000000001", PAGE_TOKEN);
    expect(f.connections.end).toHaveBeenCalledWith(active, "disconnected", "hotel_disconnected");

    // A reconnect got there first: that connection keeps its Page subscribed.
    f.connections.end.mockResolvedValueOnce(false);
    f.graph.unsubscribePage.mockClear();
    expect((await app.inject({ method: "DELETE", url, headers })).statusCode).toBe(200);
    expect(f.graph.unsubscribePage).not.toHaveBeenCalled();
    await app.close();
  });

  it("shows the reply a new chat gets, with the hotel's name, and none without a name (decision 257)", async () => {
    const f = fakes();
    const app = await routeApp(f);
    const read = await app.inject({ method: "GET", url, headers });
    expect(read.json()).toEqual({
      connection: null,
      live: false,
      handoverEmail: true,
      firstReply: REPLY,
    });
    expect(f.hotelName).toHaveBeenCalledWith(propertyId);
    f.hotelName.mockResolvedValue(" ");
    expect((await app.inject({ method: "GET", url, headers })).json()).toMatchObject({
      firstReply: null,
    });
    // The name only feeds the preview: if it can't be read, the page still works.
    f.hotelName.mockRejectedValue(new Error("catalog unavailable"));
    const down = await app.inject({ method: "GET", url, headers });
    expect([down.statusCode, down.json()]).toEqual([
      200,
      { connection: null, live: false, handoverEmail: true, firstReply: null },
    ]);
    await app.close();
  });

  it("turns Concierge on and off, only while Instagram is connected and only from Booking Admin (VAY-2551)", async () => {
    const f = fakes();
    const app = await routeApp(f);
    const live = `/api/booking/hotels/${hotelId}/concierge/live`;
    const put = (payload: Record<string, unknown>, extra = {}) =>
      app.inject({ method: "PUT", url: live, headers: { ...headers, ...extra }, payload });

    f.connections.isLive.mockResolvedValue(true);
    const on = await put({ live: true });
    expect(on.statusCode).toBe(200);
    expect(on.json()).toEqual({
      connection: null,
      live: true,
      handoverEmail: true,
      firstReply: REPLY,
    });
    expect(f.connections.setLive).toHaveBeenCalledWith(propertyId, true, actorUserId);

    f.connections.setLive.mockResolvedValueOnce(false);
    const unconnected = await put({ live: true });
    expect(unconnected.statusCode).toBe(409);
    expect(unconnected.json()).toEqual({ code: "instagram_not_connected" });

    for (const payload of [{}, { live: "yes" }, { live: true, extra: 1 }])
      expect((await put(payload)).json()).toEqual({ code: "invalid_live_request" });
    expect((await put({ live: false }, { origin: "https://evil.example" })).statusCode).toBe(403);
    const unlisted = await app.inject({
      method: "PUT",
      url: `/api/booking/hotels/${unlistedHotelId}/concierge/live`,
      headers,
      payload: { live: true },
    });
    expect(unlisted.json()).toEqual({ code: "concierge_not_available" });
    expect(f.connections.setLive).toHaveBeenCalledTimes(2);
    await app.close();
  });

  it('keeps "Email me when a chat is handed over", only from Booking Admin (VAY-2552)', async () => {
    const f = fakes();
    const app = await routeApp(f);
    const settings = `/api/booking/hotels/${hotelId}/concierge/settings`;
    const put = (payload: Record<string, unknown>, extra = {}) =>
      app.inject({ method: "PUT", url: settings, headers: { ...headers, ...extra }, payload });

    f.connections.handoverEmail.mockResolvedValue(false);
    const off = await put({ handoverEmail: false });
    expect(off.statusCode).toBe(200);
    expect(off.json()).toEqual({
      connection: null,
      live: false,
      handoverEmail: false,
      firstReply: REPLY,
    });
    expect(f.connections.setHandoverEmail).toHaveBeenCalledWith(propertyId, false, actorUserId);

    for (const payload of [{}, { handoverEmail: "no" }, { handoverEmail: true, live: true }])
      expect((await put(payload)).json()).toEqual({ code: "invalid_settings_request" });
    expect(
      (await put({ handoverEmail: true }, { origin: "https://evil.example" })).statusCode,
    ).toBe(403);
    const unlisted = await app.inject({
      method: "PUT",
      url: `/api/booking/hotels/${unlistedHotelId}/concierge/settings`,
      headers,
      payload: { handoverEmail: true },
    });
    expect(unlisted.json()).toEqual({ code: "concierge_not_available" });
    expect(f.connections.setHandoverEmail).toHaveBeenCalledTimes(1);
    await app.close();
  });

  it("ends a person's connections when Meta says they removed the app, and only on Meta's signature", async () => {
    const f = fakes();
    const app = await routeApp(f);
    const payload = Buffer.from(
      JSON.stringify({
        algorithm: "HMAC-SHA256",
        issued_at: Math.floor(Date.now() / 1000),
        user_id: "900000000000001",
      }),
    ).toString("base64url");
    const sign = (secret: string) =>
      `${createHmac("sha256", secret).update(payload).digest("base64url")}.${payload}`;
    const post = (signed: string) =>
      app.inject({
        method: "POST",
        url: "/webhooks/meta/deauthorize",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        payload: new URLSearchParams({ signed_request: signed }).toString(),
      });

    expect((await post(sign("f".repeat(32)))).statusCode).toBe(400);
    expect(f.connections.revokeForUser).not.toHaveBeenCalled();
    expect((await post(sign(SECRET))).statusCode).toBe(200);
    expect(f.connections.revokeForUser).toHaveBeenCalledWith("900000000000001");
    await app.close();
  });
});

describe("Meta messages webhook (VAY-2540)", () => {
  async function webhookApp(accept = vi.fn(async () => undefined)) {
    const app = Fastify({ logger: false });
    await app.register(registerMetaMessageWebhookRoutes, {
      appSecret: SECRET,
      adapter: createInstagramChannel({ appSecret: SECRET, graph: { call: vi.fn() } }),
      intake: { accept },
    });
    return { app, accept };
  }

  it("answers Meta's subscription check only with the verify token", async () => {
    const { app } = await webhookApp();
    const check = (token: string, challenge = "1158201444") =>
      app.inject({
        method: "GET",
        url: `/webhooks/meta?hub.mode=subscribe&hub.verify_token=${token}&hub.challenge=${challenge}`,
      });

    const ok = await check(metaWebhookVerifyToken(SECRET));
    expect(ok.statusCode).toBe(200);
    expect(ok.body).toBe("1158201444");
    expect(metaWebhookVerifyToken(SECRET)).toMatch(/^[a-f0-9]{32}$/);
    expect((await check("wrong")).statusCode).toBe(403);
    expect((await check(metaWebhookVerifyToken(SECRET), "<script>")).statusCode).toBe(403);
    await app.close();
  });

  it("takes signed events, refuses unsigned ones, and asks Meta to retry when the Inbox write fails", async () => {
    const { app, accept } = await webhookApp();
    const body = JSON.stringify({
      object: "instagram",
      entry: [
        {
          id: "17841400000000001",
          time: 1,
          messaging: [
            {
              sender: { id: "9000000000000001" },
              recipient: { id: "17841400000000001" },
              timestamp: 1_796_000_000_000,
              message: { mid: "m1", text: "Free in May?" },
            },
          ],
        },
      ],
    });
    const post = (signature: string) =>
      app.inject({
        method: "POST",
        url: "/webhooks/meta",
        headers: { "content-type": "application/json", "x-hub-signature-256": signature },
        payload: body,
      });
    const signed = `sha256=${createHmac("sha256", SECRET).update(body).digest("hex")}`;

    expect((await post("sha256=00")).statusCode).toBe(401);
    expect(accept).not.toHaveBeenCalled();
    expect((await post(signed)).statusCode).toBe(200);
    expect(accept).toHaveBeenCalledWith([
      expect.objectContaining({ kind: "guest_message", messageId: "m1", text: "Free in May?" }),
    ]);
    accept.mockRejectedValueOnce(new Error("database down"));
    const retry = await post(signed);
    expect(retry.statusCode).toBe(503);
    expect(retry.json()).toEqual({ code: "try_again" });
    await app.close();
  });
});
