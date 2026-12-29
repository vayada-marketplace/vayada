import {
  createFakeVerifier,
  staffAccessPermissionKeys,
  type IdentityRepository,
  type PermissionKey,
} from "@vayada/backend-auth";
import type { PropertyAccessRepository } from "@vayada/backend-authorization";
import { afterEach, describe, expect, it, vi } from "vitest";

import { buildApp } from "./app.js";
import type { ChannexSelfServeReadiness } from "./domains/channexSelfServeReadiness.js";
import type { PmsChannexManagementReadRepository } from "./domains/pmsChannexManagementReadModel.js";
import type { ChannexSelfServeChannelsPort } from "./domains/channexSelfServeChannels.js";

const propertyId = "26560000-0000-4000-8000-000000000001";
const otherPropertyId = "26560000-0000-4000-8000-000000000002";
const url = (id = propertyId) => `/api/pms/properties/${id}/channel-manager/self-serve`;
const headers = { authorization: "Bearer valid-token" };
// The account owner holds finance.billing.manage (0002); no team role can (VAY-2401).
const OWNER: PermissionKey[] = [
  "pms.operations.read",
  "pms.operations.manage",
  "finance.billing.manage",
  ...staffAccessPermissionKeys,
];
// A Hotel Admin's team role carries every staff key except the owner's (teamRolePolicy.ts).
const HOTEL_ADMIN: PermissionKey[] = [
  "pms.operations.read",
  "pms.operations.manage",
  ...staffAccessPermissionKeys.filter((key) => key !== "finance.billing.manage"),
];
const FRONT_DESK: PermissionKey[] = ["pms.reservation.read", "pms.reservation.update"];

const ready: ChannexSelfServeReadiness = {
  refusal: null,
  checks: {
    rooms: { ok: true, roomTypes: 2, rooms: 5, withoutRooms: [] },
    prices: { ok: true, gaps: [], withoutPrice: [], unsupported: [], unsupportedRooms: [] },
    calendar: { ok: true, through: "2027-12-11", problem: null },
    timeZoneAndCurrency: { ok: true, timeZone: "Asia/Makassar", currency: "IDR", problem: null },
  },
  ready: true,
};

describe("Self-serve ready check route (VAY-2656)", () => {
  let app: Awaited<ReturnType<typeof testApp>>["app"] | null = null;
  afterEach(async () => {
    await app?.close();
    app = null;
  });

  it("lets the account owner start a ready pilot hotel, uncached", async () => {
    const harness = await testApp({ permissions: OWNER, relationship: "owner" });
    app = harness.app;
    const response = await app.inject({ method: "GET", url: url(), headers });
    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("private, no-store");
    expect(response.json()).toEqual({ available: true, owner: true, canStart: true, ...ready });
    expect(harness.read).toHaveBeenCalledWith(propertyId);
  });

  it("shows a Hotel Admin every check but never lets them start", async () => {
    // Owner permissions on an operator link, and an owner link without the owner key: neither.
    for (const access of [
      { permissions: OWNER, relationship: "operator" as const },
      { permissions: HOTEL_ADMIN, relationship: "owner" as const },
    ]) {
      const harness = await testApp(access);
      app = harness.app;
      const response = await app.inject({ method: "GET", url: url(), headers });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ available: true, owner: false, canStart: false, ...ready });
      await app.close();
      app = null;
    }
  });

  it("starts nothing outside the pilot list, or with a refusal or a red check", async () => {
    let harness = await testApp({ permissions: OWNER, relationship: "owner" }, [otherPropertyId]);
    app = harness.app;
    // Hotels off the pilot list aren't checked at all.
    expect((await app.inject({ method: "GET", url: url(), headers })).json()).toEqual({
      available: false,
      owner: true,
      canStart: false,
    });
    expect(harness.read).not.toHaveBeenCalled();
    await app.close();
    const refused = { ...ready, refusal: "channex_connected" as const, ready: false };
    harness = await testApp({ permissions: OWNER, relationship: "owner" }, [propertyId], refused);
    app = harness.app;
    expect((await app.inject({ method: "GET", url: url(), headers })).json()).toEqual({
      available: true,
      owner: true,
      canStart: false,
      ...refused,
    });
  });

  it("is unknown while self-serve set-up is off, and for a missing hotel", async () => {
    let harness = await testApp({ permissions: OWNER, relationship: "owner" }, null);
    app = harness.app;
    let response = await app.inject({ method: "GET", url: url(), headers });
    expect(response.statusCode).toBe(404);
    expect(response.json()).toEqual({ code: "self_serve_unavailable" });
    await app.close();
    harness = await testApp({ permissions: OWNER, relationship: "owner" }, [propertyId], null);
    app = harness.app;
    response = await app.inject({ method: "GET", url: url(), headers });
    expect(response.statusCode).toBe(404);
    expect(response.json()).toEqual({ code: "property_not_found" });
  });

  it("needs the Channel manager read permission, and a property id", async () => {
    let harness = await testApp({ permissions: FRONT_DESK, relationship: "operator" });
    app = harness.app;
    expect((await app.inject({ method: "GET", url: url(), headers })).statusCode).toBe(403);
    expect(harness.read).not.toHaveBeenCalled();
    await app.close();
    harness = await testApp({ permissions: OWNER, relationship: "owner" });
    app = harness.app;
    expect((await app.inject({ method: "GET", url: url("not-a-uuid"), headers })).statusCode).toBe(
      400,
    );
    expect(harness.read).not.toHaveBeenCalled();
  });
});

const setupView = {
  propertyId,
  step: "create_property",
  status: "running",
  failureCode: null,
  attempt: 1,
  stepStartedAt: "2026-12-11T12:00:00.000Z",
  salesOpenedAt: null,
  createdAt: "2026-12-11T12:00:00.000Z",
  updatedAt: "2026-12-11T12:00:00.000Z",
  progress: {},
};

describe("Self-serve set-up routes (VAY-2656)", () => {
  let app: Awaited<ReturnType<typeof testApp>>["app"] | null = null;
  afterEach(async () => {
    await app?.close();
    app = null;
  });
  const start = url().replace(/self-serve$/, "self-serve/start");
  const status = url().replace(/self-serve$/, "self-serve/setup");
  const retry = `${status}/retry`;

  it("lets the account owner start and retry, and everyone who reads the page see the steps", async () => {
    const harness = await testApp({ permissions: OWNER, relationship: "owner" });
    app = harness.app;
    let response = await app.inject({ method: "POST", url: start, headers });
    expect(response.statusCode).toBe(202);
    expect(response.json()).toEqual({ setup: setupView });
    expect(harness.setup.start).toHaveBeenCalledWith(
      expect.objectContaining({ actor: expect.anything() }),
      propertyId,
    );
    response = await app.inject({ method: "POST", url: retry, headers });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({ code: "not_stopped" });
    await app.close();
    const reader = await testApp({ permissions: HOTEL_ADMIN, relationship: "operator" });
    app = reader.app;
    response = await app.inject({ method: "GET", url: status, headers });
    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("private, no-store");
    expect(response.json()).toEqual({ setup: setupView });
  });

  it("never lets anyone but the owner start or retry", async () => {
    for (const access of [
      { permissions: OWNER, relationship: "operator" as const },
      { permissions: HOTEL_ADMIN, relationship: "owner" as const },
    ]) {
      const harness = await testApp(access);
      app = harness.app;
      for (const path of [start, retry])
        expect((await app.inject({ method: "POST", url: path, headers })).statusCode).toBe(403);
      expect(harness.setup.start).not.toHaveBeenCalled();
      expect(harness.setup.retry).not.toHaveBeenCalled();
      await app.close();
      app = null;
    }
  });

  it("asks the hotels check, not the list, when every owner may take part (VAY-2652)", async () => {
    const allows = vi.fn(async (id: string) => id === propertyId);
    let harness = await testApp(
      { permissions: OWNER, relationship: "owner" },
      [],
      ready,
      true,
      undefined,
      allows,
    );
    app = harness.app;
    let response = await app.inject({ method: "POST", url: start, headers });
    expect(response.statusCode).toBe(202);
    expect(harness.setup.start).toHaveBeenCalledTimes(1);
    expect(allows).toHaveBeenCalledWith(propertyId);
    await app.close();
    // A hotel the check refuses (owned, claimed or a reserved test hotel) starts nothing.
    harness = await testApp(
      { permissions: OWNER, relationship: "owner" },
      [propertyId],
      ready,
      true,
      undefined,
      async () => false,
    );
    app = harness.app;
    response = await app.inject({ method: "POST", url: start, headers });
    expect([response.statusCode, response.json()]).toEqual([409, { code: "not_in_pilot" }]);
    expect(harness.setup.start).not.toHaveBeenCalled();
  });

  it("starts nothing off the pilot list, and is unknown while the set-up is off", async () => {
    let harness = await testApp({ permissions: OWNER, relationship: "owner" }, [otherPropertyId]);
    app = harness.app;
    let response = await app.inject({ method: "POST", url: start, headers });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({ code: "not_in_pilot" });
    expect(harness.setup.start).not.toHaveBeenCalled();
    await app.close();
    harness = await testApp(
      { permissions: OWNER, relationship: "owner" },
      [propertyId],
      ready,
      false,
    );
    app = harness.app;
    for (const [method, path] of [
      ["POST", start],
      ["POST", retry],
      ["GET", status],
    ] as const) {
      response = await app.inject({ method, url: path, headers });
      expect(response.statusCode).toBe(404);
      expect(response.json()).toEqual({ code: "self_serve_unavailable" });
    }
  });

  it("passes a refused start's code on", async () => {
    const harness = await testApp({ permissions: OWNER, relationship: "owner" });
    harness.setup.start.mockResolvedValue({ ok: false, code: "not_ready" });
    app = harness.app;
    const response = await app.inject({ method: "POST", url: start, headers });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({ code: "not_ready" });
  });
});

const OBSERVE_ONLY = {
  connection: "observe_only",
  provisioning: "observe_only",
  ariSync: "observe_only",
  bookingSync: "observe_only",
  markups: "observe_only",
  messaging: "observe_only",
  iframe: "observe_only",
} as const;

describe("Self-serve channel routes (VAY-2657/2658)", () => {
  let app: Awaited<ReturnType<typeof testApp>>["app"] | null = null;
  afterEach(async () => {
    await app?.close();
    app = null;
  });
  const channelsUrl = (rest = "", id = propertyId) =>
    `/api/pms/properties/${id}/channel-manager/self-serve/channels${rest}`;
  const bookingCom = {
    ota: "booking_com" as const,
    phase: "matching" as const,
    otaPropertyId: "7742783",
    otaPropertyName: "Hotel Sunbird",
    rooms: { onChannel: 3, matched: 0, notSold: 0 },
    markupPercent: "0",
    changesPending: false,
    problem: null,
    selling: false,
    liveSince: null,
    connectedAt: "2026-12-13T09:00:00.000Z",
    updatedAt: "2026-12-13T10:00:00.000Z",
  };
  const port = () => ({
    list: vi.fn().mockResolvedValue([bookingCom]),
    matching: {
      read: vi.fn().mockResolvedValue({ status: 409, body: { code: "not_connected" } }),
      save: vi.fn().mockResolvedValue({
        status: 409,
        body: { code: "no_rate_placed", externalRoomIds: ["r2"] },
      }),
    },
  });

  it("reads both channels for everyone who reads the page, uncached", async () => {
    for (const [access, owner] of [
      [{ permissions: OWNER, relationship: "owner" as const }, true],
      [{ permissions: HOTEL_ADMIN, relationship: "operator" as const }, false],
    ] as const) {
      const channels = port();
      const harness = await testApp(access, [propertyId], ready, true, channels);
      app = harness.app;
      const response = await app.inject({ method: "GET", url: channelsUrl(), headers });
      expect(response.statusCode).toBe(200);
      expect(response.headers["cache-control"]).toBe("private, no-store");
      expect(response.json()).toEqual({ owner, channels: [bookingCom] });
      expect(channels.list).toHaveBeenCalledWith(propertyId);
      await app.close();
      app = null;
    }
  });

  it("is unknown while self-serve is off, and for a step that isn't built yet", async () => {
    let harness = await testApp({ permissions: OWNER, relationship: "owner" }, null);
    app = harness.app;
    for (const [method, rest] of [
      ["GET", ""],
      ["GET", "/booking_com/matching"],
      ["POST", "/airbnb/pause"],
    ] as const) {
      const response = await app.inject({ method, url: channelsUrl(rest), headers });
      expect(response.statusCode).toBe(404);
      expect(response.json()).toEqual({ code: "self_serve_unavailable" });
    }
    await app.close();
    // On, but only the list and matching exist: the other steps are unknown.
    harness = await testApp(
      { permissions: OWNER, relationship: "owner" },
      [propertyId],
      ready,
      true,
      port(),
    );
    app = harness.app;
    for (const [method, rest, payload] of [
      ["POST", "/booking_com/check", { hotelId: "7742783" }],
      ["POST", "/booking_com/connect", { hotelId: "7742783" }],
      ["POST", "/airbnb/sign-in", undefined],
      ["POST", `/airbnb/sign-in/${otherPropertyId}/complete`, undefined],
      ["POST", "/booking_com/matching/refresh", undefined],
      ["POST", "/booking_com/go-live-check", undefined],
      ["GET", "/booking_com/go-live-check", undefined],
      ["POST", "/booking_com/go-live", { checkId: otherPropertyId, confirmReplace: true }],
      [
        "POST",
        "/booking_com/remove",
        { ota: "booking_com", otaPropertyId: "7742783", connectedAt: "2026-12-13T10:00:00.000Z" },
      ],
      ["POST", "/booking_com/pause", undefined],
      ["POST", "/booking_com/retry", undefined],
    ] as const) {
      const response = await app.inject({ method, url: channelsUrl(rest), headers, payload });
      expect([rest, response.statusCode, response.json()]).toEqual([
        rest,
        404,
        { code: "self_serve_unavailable" },
      ]);
    }
  });

  it("passes the step's own answer through, refusals with the rooms they name", async () => {
    const channels = port();
    const harness = await testApp(
      { permissions: OWNER, relationship: "owner" },
      [propertyId],
      ready,
      true,
      channels,
    );
    app = harness.app;
    let response = await app.inject({
      method: "GET",
      url: channelsUrl("/airbnb/matching"),
      headers,
    });
    expect([response.statusCode, response.json()]).toEqual([409, { code: "not_connected" }]);
    expect(channels.matching.read).toHaveBeenCalledWith(propertyId, "airbnb");
    const update = {
      markupPercent: "12.5",
      roomsReadAt: "2026-12-13T10:00:00.000Z",
      rooms: [
        { externalRoomId: "r1", roomTypeId: otherPropertyId },
        {
          externalRoomId: "r2",
          roomTypeId: otherPropertyId,
          confirmGuests: { channel: 4, room: 3 },
          confirmMeals: [{ externalRateId: "c", offerId: otherPropertyId, meal: "room_only" }],
        },
      ],
    };
    response = await app.inject({
      method: "PUT",
      url: channelsUrl("/booking_com/matching"),
      headers,
      payload: update,
    });
    expect([response.statusCode, response.json()]).toEqual([
      409,
      { code: "no_rate_placed", externalRoomIds: ["r2"] },
    ]);
    expect(channels.matching.save).toHaveBeenCalledWith(
      expect.objectContaining({ actor: expect.anything() }),
      propertyId,
      "booking_com",
      update,
    );
  });

  it("removes a connection only with the body that says which one", async () => {
    const remove = vi.fn().mockResolvedValue({ status: 200, body: { channel: bookingCom } });
    const harness = await testApp(
      { permissions: OWNER, relationship: "owner" },
      [propertyId],
      ready,
      true,
      { ...port(), remove },
    );
    app = harness.app;
    const confirmed = {
      ota: "booking_com",
      otaPropertyId: "7742783",
      connectedAt: "2026-12-13T10:00:00.000Z",
    };
    for (const [payload, status] of [
      [undefined, 400],
      [{}, 400],
      [{ ota: "booking_com" }, 400],
      [{ ...confirmed, force: true }, 400],
      [{ ...confirmed, connectedAt: "today" }, 400],
      [confirmed, 200],
    ] as const) {
      const response = await app.inject({
        method: "POST",
        url: channelsUrl("/booking_com/remove"),
        headers,
        payload,
      });
      expect(response.statusCode).toBe(status);
    }
    expect(remove.mock.calls.map((call) => call.slice(1))).toEqual([
      [propertyId, "booking_com", confirmed],
    ]);
  });

  it("answers the new matching after reading the rooms again, or why it couldn't", async () => {
    const channels = port();
    const refreshRooms = vi.fn().mockResolvedValue({ status: 200 });
    channels.matching.read.mockResolvedValue({ status: 200, body: { ota: "booking_com" } });
    const harness = await testApp(
      { permissions: OWNER, relationship: "owner" },
      [propertyId],
      ready,
      true,
      { ...channels, refreshRooms },
    );
    app = harness.app;
    const refresh = () =>
      app!.inject({ method: "POST", url: channelsUrl("/booking_com/matching/refresh"), headers });
    let response = await refresh();
    expect([response.statusCode, response.json()]).toEqual([200, { ota: "booking_com" }]);
    expect(refreshRooms).toHaveBeenCalledWith(expect.anything(), propertyId, "booking_com");
    channels.matching.read.mockClear();
    refreshRooms.mockResolvedValue({ status: 503, body: { code: "channex_unavailable" } });
    response = await refresh();
    expect([response.statusCode, response.json()]).toEqual([503, { code: "channex_unavailable" }]);
    expect(channels.matching.read).not.toHaveBeenCalled();
  });

  it("lets only the account owner of a pilot hotel act, and checks the body's shape", async () => {
    let channels = port();
    let harness = await testApp(
      { permissions: HOTEL_ADMIN, relationship: "owner" },
      [propertyId],
      ready,
      true,
      channels,
    );
    app = harness.app;
    const put = async (payload: object, rest = "/booking_com/matching", id = propertyId) =>
      await app!.inject({ method: "PUT", url: channelsUrl(rest, id), headers, payload });
    const valid = { markupPercent: "0", roomsReadAt: "2026-12-13T10:00:00.000Z", rooms: [] };
    expect((await put(valid)).statusCode).toBe(403);
    await app.close();
    channels = port();
    harness = await testApp(
      { permissions: OWNER, relationship: "owner" },
      [otherPropertyId],
      ready,
      true,
      channels,
    );
    app = harness.app;
    let response = await put(valid);
    expect([response.statusCode, response.json()]).toEqual([409, { code: "not_in_pilot" }]);
    await app.close();
    channels = port();
    harness = await testApp(
      { permissions: OWNER, relationship: "owner" },
      [propertyId],
      ready,
      true,
      { ...channels, goLive: vi.fn(), airbnbComplete: vi.fn() },
    );
    app = harness.app;
    for (const [payload, rest, code] of [
      [valid, "/expedia/matching", "invalid_body"],
      [
        { ...valid, rooms: [{ externalRoomId: "r1", roomTypeId: "suite" }] },
        undefined,
        "invalid_body",
      ],
      [{ markupPercent: "0", rooms: [] }, undefined, "invalid_body"],
      [{ ...valid, extra: true }, undefined, "invalid_body"],
      [
        { ...valid, rooms: [{ externalRoomId: "r1", roomTypeId: null, confirmMeals: true }] },
        undefined,
        "invalid_body",
      ],
      [
        {
          ...valid,
          rooms: [
            {
              externalRoomId: "r1",
              roomTypeId: null,
              confirmMeals: [{ externalRateId: "c", offerId: otherPropertyId, meal: "brunch" }],
            },
          ],
        },
        undefined,
        "invalid_body",
      ],
    ] as const) {
      response = await put(payload, rest);
      expect([response.statusCode, response.json()]).toEqual([400, { code }]);
    }
    response = await put(valid, undefined, "not-a-uuid");
    expect([response.statusCode, response.json()]).toEqual([400, { code: "invalid_property" }]);
    expect(channels.matching.save).not.toHaveBeenCalled();
    // Go live needs the owner's confirmation every time.
    response = await app.inject({
      method: "POST",
      url: channelsUrl("/booking_com/go-live"),
      headers,
      payload: { checkId: otherPropertyId },
    });
    expect([response.statusCode, response.json()]).toEqual([
      409,
      { code: "confirmation_required" },
    ]);
    // Airbnb's return hands over the token from its address, or says there was none.
    const airbnbComplete = vi
      .fn()
      .mockResolvedValue({ status: 409, body: { code: "sign_in_failed" } });
    await app.close();
    harness = await testApp(
      { permissions: OWNER, relationship: "owner" },
      [propertyId],
      ready,
      true,
      { ...channels, airbnbComplete },
    );
    app = harness.app;
    for (const [payload, status] of [
      [{ token: "state" }, 409],
      [{ token: null }, 409],
      [{}, 400],
      [{ token: "state", channel_id: "x" }, 400],
    ] as const) {
      response = await app.inject({
        method: "POST",
        url: channelsUrl(`/airbnb/sign-in/${otherPropertyId}/complete`),
        headers,
        payload,
      });
      expect(response.statusCode).toBe(status);
    }
    expect(airbnbComplete.mock.calls.map((call) => call.slice(1))).toEqual([
      [propertyId, otherPropertyId, "state"],
      [propertyId, otherPropertyId, null],
    ]);
    // An Airbnb attempt id is a UUID; anything else is no attempt of this hotel.
    response = await app.inject({
      method: "POST",
      url: channelsUrl("/airbnb/sign-in/abc/complete"),
      headers,
    });
    expect([response.statusCode, response.json()]).toEqual([404, { code: "sign_in_not_found" }]);
  });
});

async function testApp(
  access: { permissions: PermissionKey[]; relationship: "owner" | "operator" },
  pilot: readonly string[] | null = [propertyId],
  readiness: ChannexSelfServeReadiness | null = ready,
  withSetup = true,
  channels?: ChannexSelfServeChannelsPort,
  allows?: (propertyId: string) => Promise<boolean>,
) {
  const read = vi.fn().mockResolvedValue(readiness);
  const setup = {
    get: vi.fn().mockResolvedValue(setupView),
    start: vi.fn().mockResolvedValue({ ok: true, setup: setupView }),
    retry: vi.fn().mockResolvedValue({ ok: false, code: "not_stopped" }),
  };
  const repository: PmsChannexManagementReadRepository = {
    getSnapshot: vi.fn().mockResolvedValue({ propertyId, channels: [], activeOperation: null }),
    getOperation: vi.fn().mockResolvedValue(null),
    getAlerts: vi.fn().mockResolvedValue([]),
    solveAlert: vi.fn().mockResolvedValue("solved"),
  };
  const identityRepository: IdentityRepository = {
    async findUserByProviderUserId() {
      return {
        userId: "26560000-0000-4000-8000-0000000000a1",
        email: "a@example.com",
        status: "active",
      };
    },
    async findOrganizationByWorkosOrgId() {
      return {
        organizationId: "26560000-0000-4000-8000-0000000000a2",
        workosOrgId: "workos-org-1",
        kind: "hotel_group",
        status: "active",
      };
    },
    async findActiveMembership() {
      return {
        membershipId: "26560000-0000-4000-8000-0000000000a3",
        status: "active",
        roleKey: "hotel_owner",
        workosMembershipId: "workos-membership-1",
        workosRoleSlugs: ["hotel_owner"],
      };
    },
    async findLinkedResources() {
      return [propertyId, otherPropertyId].flatMap((resourceId) => [
        {
          product: "pms",
          resourceType: "pms_property",
          resourceId,
          relationship: access.relationship,
          status: "active",
        },
        {
          product: "hotel_catalog",
          resourceType: "property",
          resourceId,
          relationship: access.relationship,
          status: "active",
        },
      ]);
    },
  };
  const propertyAccessRepository: PropertyAccessRepository = {
    async findMembershipPropertyScope(context) {
      return {
        mode: "all",
        roleKey: context.membership.roleKey,
        accessOrigin: "agency",
        productAccess: { pms: true, booking: true },
        assignedPropertyIds: [],
      };
    },
  };
  const app = await buildApp({
    logger: false,
    pmsChannexManagement: {
      repository,
      capabilityModes: OBSERVE_ONLY,
      ...(pilot
        ? {
            selfServe: {
              readiness: { read },
              propertyIds: pilot,
              ...(allows ? { allows } : {}),
              ...(withSetup ? { setup } : {}),
              ...(channels ? { channels } : {}),
            },
          }
        : {}),
    },
    auth: {
      verifier: createFakeVerifier(
        new Map([
          [
            "valid-token",
            {
              workosUserId: "workos-user-1",
              workosOrgId: "workos-org-1",
              sessionId: "session-1",
              expiresAt: Math.floor(Date.now() / 1000) + 3600,
            },
          ],
        ]),
      ),
      repository: identityRepository,
      propertyAccessRepository,
      rolePermissionRepository: {
        async findPermissionsForRole() {
          return access.permissions;
        },
      },
      entitlementRepository: {
        async findEntitlementsForContext() {
          return [propertyId, otherPropertyId].map((resourceId) => ({
            product: "pms",
            key: "property-management",
            status: "active",
            resource: { product: "pms", resourceType: "pms_property", resourceId },
          }));
        },
      },
    },
  });
  return { app, read, setup };
}
