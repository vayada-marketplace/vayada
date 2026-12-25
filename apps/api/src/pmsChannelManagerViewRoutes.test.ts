import {
  createFakeVerifier,
  staffAccessPermissionKeys,
  type IdentityRepository,
  type PermissionKey,
} from "@vayada/backend-auth";
import type { PropertyAccessRepository } from "@vayada/backend-authorization";
import {
  CHANNEL_MANAGER_VIEW_CONTRACT_VERSION,
  type ChannelManagerProblem,
  type ChannelManagerView,
  type ChannelSoldOffer,
} from "@vayada/domain-pms-channex";
import { afterEach, describe, expect, it, vi } from "vitest";

import { buildApp } from "./app.js";
import type { PmsChannexManagementReadRepository } from "./domains/pmsChannexManagementReadModel.js";

const propertyId = "26060000-0000-4000-8000-000000000001";
const otherPropertyId = "26060000-0000-4000-8000-000000000002";
const alertId = "26060000-0000-4000-8000-000000000003";
const url = `/api/pms/properties/${propertyId}/channel-manager`;
const headers = { authorization: "Bearer valid-token" };
// VAY-2498: the account admin's grants hold the old broad keys and every staff key (0002, 0109).
const ACCOUNT_ADMIN: PermissionKey[] = [
  "pms.operations.read",
  "pms.operations.manage",
  ...staffAccessPermissionKeys,
];
// The Agency manager preset (0508) reads the Channel manager; front desk doesn't.
const AGENCY_MANAGER: PermissionKey[] = ["pms.channel_manager.read", "pms.reservation.read"];
const FRONT_DESK: PermissionKey[] = ["pms.reservation.read", "pms.reservation.update"];

const view: ChannelManagerView = {
  contractVersion: CHANNEL_MANAGER_VIEW_CONTRACT_VERSION,
  propertyId,
  connection: { status: "connected" },
  channels: { status: "unavailable" },
  rooms: [],
  sync: {
    prices: { status: "ok", lastSuccessAt: "2026-11-26T10:00:00.000Z", retryAt: null },
    bookings: { status: "never", lastCheckedAt: null, latest: null },
  },
  problems: [],
};

const SETTING_UP = { roomTypeId: "77777777-7777-4777-8777-777777777777", offerId: "new" };
const SOLD: ChannelSoldOffer = {
  roomTypeId: "26060000-0000-4000-8000-0000000000b1",
  offerId: "flex",
  meals: "breakfast",
  currency: "EUR",
  maxAdults: 2,
};

const PROBLEM: ChannelManagerProblem = {
  id: alertId,
  eventType: "booking_not_imported",
  channel: "BookingCom",
  roomTypeName: "Villa",
  dateFrom: "2026-12-31",
  dateTo: "2027-01-01",
  reference: "BDC-1",
  errorType: "operational_inventory_unavailable",
  firstOccurredAt: "2026-11-30T10:00:00.000Z",
  acknowledgedAt: null,
  recoveryRound: 0,
  recoveryRunning: false,
};

type Access = {
  signedIn?: boolean;
  roleKey?: string;
  permissions?: PermissionKey[];
  scope?: { mode: "all" } | { mode: "assigned"; propertyIds: string[] };
};

describe("Channel manager view route (VAY-2606)", () => {
  let app: Awaited<ReturnType<typeof testApp>>["app"] | null = null;
  afterEach(async () => {
    await app?.close();
    app = null;
  });

  it("gives an account admin the view, uncached", async () => {
    const harness = await testApp({ roleKey: "hotel_owner", permissions: ACCOUNT_ADMIN });
    app = harness.app;
    const response = await app.inject({ method: "GET", url, headers });
    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("private, no-store");
    expect(response.json()).toEqual({
      ...view,
      sync: { ...view.sync, prices: { ...view.sync.prices, run: null, syncNowAvailable: false } },
    });
    expect(harness.getChannelManagerView).toHaveBeenCalledWith(propertyId);
  });

  it("offers Sync now, and shows a sync running, only where price syncs run for the hotel (VAY-2625)", async () => {
    const run = { status: "queued", acceptedAt: "2026-12-01T14:16:00.000Z" } as const;
    const prices = async (channex: ChannexOptions) => {
      const harness = await testApp({ permissions: ACCOUNT_ADMIN }, true, channex);
      harness.getChannelManagerView.mockResolvedValue({
        ...view,
        sync: { ...view.sync, prices: { ...view.sync.prices, run } },
      });
      app = harness.app;
      const body = (await app.inject({ method: "GET", url, headers })).json();
      await app.close();
      app = null;
      return body.sync.prices;
    };
    const available = async (channex: ChannexOptions) => (await prices(channex)).syncNowAvailable;
    const commandPort = { enqueue: vi.fn() };
    const ariSync = { ...OBSERVE_ONLY, ariSync: "mutating" as const };
    expect(await available({ capabilityModes: ariSync, commandPort })).toBe(true);
    expect(
      await available({
        capabilityModes: ariSync,
        commandPort,
        claimedOwnedPropertyIds: [propertyId],
      }),
    ).toBe(true);
    expect(
      await available({
        capabilityModes: ariSync,
        commandPort,
        claimedOwnedPropertyIds: [otherPropertyId],
      }),
    ).toBe(false);
    expect(await available({ capabilityModes: OBSERVE_ONLY, commandPort })).toBe(false);
    expect(await available({ capabilityModes: ariSync })).toBe(false);
    // A sync queued for a hotel the worker doesn't serve never runs: it isn't shown as running.
    expect(
      (
        await prices({
          capabilityModes: ariSync,
          commandPort,
          claimedOwnedPropertyIds: [propertyId],
        })
      ).run,
    ).toEqual(run);
    expect(
      (
        await prices({
          capabilityModes: ariSync,
          commandPort,
          claimedOwnedPropertyIds: [otherPropertyId],
        })
      ).run,
    ).toBeNull();
    expect((await prices({ capabilityModes: OBSERVE_ONLY })).run).toBeNull();
  });

  it("gives staff with the Channel manager permission the view for a hotel they work for", async () => {
    const harness = await testApp({
      roleKey: "hotel_manager",
      permissions: AGENCY_MANAGER,
      scope: { mode: "assigned", propertyIds: [propertyId] },
    });
    app = harness.app;
    expect((await app.inject({ method: "GET", url, headers })).statusCode).toBe(200);
  });

  const refused: Array<[string, Access, number]> = [
    ["signed out", { signedIn: false }, 401],
    ["without the Channel manager permission", { permissions: FRONT_DESK }, 403],
    [
      "assigned to another hotel only",
      { permissions: AGENCY_MANAGER, scope: { mode: "assigned", propertyIds: [otherPropertyId] } },
      403,
    ],
  ];
  it.each(refused)("refuses staff %s", async (_label, access, statusCode) => {
    const harness = await testApp({ roleKey: "hotel_manager", ...access });
    app = harness.app;
    expect((await app.inject({ method: "GET", url, headers })).statusCode).toBe(statusCode);
    expect(harness.getChannelManagerView).not.toHaveBeenCalled();
  });

  it("refuses a malformed property id before reading anything", async () => {
    const harness = await testApp({ permissions: ACCOUNT_ADMIN });
    app = harness.app;
    const response = await app.inject({
      method: "GET",
      url: "/api/pms/properties/not-a-uuid/channel-manager",
      headers,
    });
    expect(response.statusCode).toBe(400);
    expect(harness.getChannelManagerView).not.toHaveBeenCalled();
  });

  it("keeps marking a problem as solved and the old Channex routes for those who may Retry import", async () => {
    const harness = await testApp({
      roleKey: "hotel_manager",
      permissions: AGENCY_MANAGER,
      scope: { mode: "assigned", propertyIds: [propertyId] },
    });
    app = harness.app;
    for (const [method, path] of [
      ["POST", `channex/alerts/${alertId}/acknowledge`],
      ["GET", "channex/alerts"],
    ] as const) {
      const response = await app.inject({
        method,
        url: `/api/pms/properties/${propertyId}/${path}`,
        headers,
        ...(method === "POST" ? { payload: { round: 0 } } : {}),
      });
      expect(response.statusCode, path).toBe(403);
    }
    expect(harness.solveAlert).not.toHaveBeenCalled();
    // VAY-2614: the calendar's channel legend reads the connected channels, and nothing else.
    const connection = await app.inject({
      method: "GET",
      url: `/api/pms/properties/${propertyId}/channex`,
      headers,
    });
    expect(connection.statusCode).toBe(200);
    expect(Object.keys(connection.json())).toEqual(["channels"]);
  });

  // VAY-2694: read right before prices are saved, so it needs what saving them needs.
  describe("sold offers", () => {
    const soldUrl = `${url}/sold-offers`;
    it("lets whoever saves prices read the rates channels sell, uncached", async () => {
      for (const access of [
        { roleKey: "hotel_owner", permissions: ACCOUNT_ADMIN },
        {
          roleKey: "hotel_manager",
          permissions: ["pms.rooms_rates.read", "pms.rooms_rates.manage"],
        },
      ] satisfies Access[]) {
        const harness = await testApp(access);
        app = harness.app;
        const response = await app.inject({ method: "GET", url: soldUrl, headers });
        expect(response.statusCode, access.roleKey).toBe(200);
        expect(response.headers["cache-control"]).toBe("private, no-store");
        // VAY-2709: and the offers still being set up there.
        expect(response.json()).toEqual({ offers: [SOLD], settingUp: [SETTING_UP] });
        expect(harness.listChannelSoldOffers).toHaveBeenCalledWith(propertyId);
        await app.close();
        app = null;
      }
    });

    it.each([
      ["signed out", { signedIn: false }, 401],
      ["who only reads prices", { permissions: ["pms.rooms_rates.read"] }, 403],
      ["who only reads the Channel manager", { permissions: AGENCY_MANAGER }, 403],
      [
        "of another hotel",
        {
          permissions: ["pms.rooms_rates.manage"],
          scope: { mode: "assigned", propertyIds: [otherPropertyId] },
        },
        403,
      ],
    ] satisfies Array<[string, Access, number]>)(
      "refuses staff %s",
      async (_label, access, code) => {
        const harness = await testApp({ roleKey: "hotel_manager", ...access });
        app = harness.app;
        expect((await app.inject({ method: "GET", url: soldUrl, headers })).statusCode).toBe(code);
        expect(harness.listChannelSoldOffers).not.toHaveBeenCalled();
      },
    );

    it("refuses a malformed property id, and answers 503 when it isn't wired", async () => {
      let harness = await testApp({ permissions: ACCOUNT_ADMIN });
      app = harness.app;
      const malformed = "/api/pms/properties/not-a-uuid/channel-manager/sold-offers";
      expect((await app.inject({ method: "GET", url: malformed, headers })).statusCode).toBe(400);
      await app.close();
      harness = await testApp({ permissions: ACCOUNT_ADMIN }, false);
      app = harness.app;
      expect((await app.inject({ method: "GET", url: soldUrl, headers })).statusCode).toBe(503);
    });
  });

  // VAY-2744: the same problems on the dashboard and in the bells; whoever may Retry import marks them as solved.
  describe("channel problems", () => {
    const problemsUrl = `${url}/problems`;
    const alertUrl = (action: string) =>
      `/api/pms/properties/${propertyId}/channex/alerts/${alertId}/${action}`;
    const ROOMS_RATES: PermissionKey[] = ["pms.rooms_rates.read", "pms.rooms_rates.manage"];

    it("gives whoever reads the Channel manager the open problems alone, uncached", async () => {
      const harness = await testApp({
        roleKey: "hotel_manager",
        permissions: AGENCY_MANAGER,
        scope: { mode: "assigned", propertyIds: [propertyId] },
      });
      app = harness.app;
      const response = await app.inject({ method: "GET", url: problemsUrl, headers });
      expect(response.statusCode).toBe(200);
      expect(response.headers["cache-control"]).toBe("private, no-store");
      expect(response.json()).toEqual({ problems: [PROBLEM] });
      expect(harness.getChannelProblems).toHaveBeenCalledWith(propertyId);
      // Not the whole page, which asks Channex for the channels.
      expect(harness.getChannelManagerView).not.toHaveBeenCalled();
    });

    it("refuses the problems to front desk staff and answers 503 when they aren't wired", async () => {
      let harness = await testApp({ roleKey: "hotel_manager", permissions: FRONT_DESK });
      app = harness.app;
      expect((await app.inject({ method: "GET", url: problemsUrl, headers })).statusCode).toBe(403);
      expect(harness.getChannelProblems).not.toHaveBeenCalled();
      await app.close();
      harness = await testApp({ permissions: ACCOUNT_ADMIN }, false);
      app = harness.app;
      expect((await app.inject({ method: "GET", url: problemsUrl, headers })).statusCode).toBe(503);
    });

    it("lets account admins and Rooms & Rates staff mark a problem as solved and undo it", async () => {
      for (const access of [
        { roleKey: "hotel_owner", permissions: ACCOUNT_ADMIN },
        { roleKey: "hotel_manager", permissions: ROOMS_RATES },
      ] satisfies Access[]) {
        const harness = await testApp(access);
        app = harness.app;
        for (const action of ["solve", "acknowledge"]) {
          const response = await app.inject({
            method: "POST",
            url: alertUrl(action),
            headers,
            payload: {},
          });
          expect(response.statusCode, `${access.roleKey} ${action}`).toBe(200);
        }
        expect(harness.solveAlert).toHaveBeenNthCalledWith(
          1,
          propertyId,
          alertId,
          "26060000-0000-4000-8000-0000000000a1",
          false,
        );
        // The Channel manager page from before "Mark as solved" ("Mark as seen") never asked: it keeps working.
        expect(harness.solveAlert).toHaveBeenNthCalledWith(
          2,
          propertyId,
          alertId,
          "26060000-0000-4000-8000-0000000000a1",
          true,
        );
        const undo = await app.inject({ method: "POST", url: alertUrl("unsolve"), headers });
        expect(undo.statusCode, access.roleKey).toBe(200);
        expect(harness.unsolveAlert).toHaveBeenCalledWith(propertyId, alertId);
        await app.close();
        app = null;
      }
    });

    it("passes the hotel's answer on, and says when a booking that couldn't be added needs it", async () => {
      const harness = await testApp({ permissions: ACCOUNT_ADMIN });
      app = harness.app;
      harness.solveAlert.mockResolvedValueOnce("confirmation_required");
      const asked = await app.inject({
        method: "POST",
        url: alertUrl("solve"),
        headers,
        payload: {},
      });
      expect(asked.statusCode).toBe(409);
      expect(asked.json()).toEqual({ code: "confirmation_required" });
      // Only a real true counts as the answer.
      await app.inject({
        method: "POST",
        url: alertUrl("solve"),
        headers,
        payload: { confirmed: "yes" },
      });
      expect(harness.solveAlert).toHaveBeenLastCalledWith(
        propertyId,
        alertId,
        expect.any(String),
        false,
      );
      await app.inject({
        method: "POST",
        url: alertUrl("solve"),
        headers,
        payload: { confirmed: true },
      });
      expect(harness.solveAlert).toHaveBeenLastCalledWith(
        propertyId,
        alertId,
        expect.any(String),
        true,
      );
      harness.solveAlert.mockResolvedValueOnce("not_found");
      expect(
        (await app.inject({ method: "POST", url: alertUrl("solve"), headers })).statusCode,
      ).toBe(404);
      harness.unsolveAlert.mockResolvedValueOnce(false);
      const late = await app.inject({ method: "POST", url: alertUrl("unsolve"), headers });
      expect(late.statusCode).toBe(409);
      expect(late.json()).toEqual({ code: "undo_unavailable" });
    });

    it("refuses solving to staff who only read the Channel manager", async () => {
      const harness = await testApp({ roleKey: "hotel_manager", permissions: AGENCY_MANAGER });
      app = harness.app;
      for (const action of ["solve", "unsolve"]) {
        const response = await app.inject({ method: "POST", url: alertUrl(action), headers });
        expect(response.statusCode, action).toBe(403);
      }
      expect(harness.solveAlert).not.toHaveBeenCalled();
      expect(harness.unsolveAlert).not.toHaveBeenCalled();
    });
  });

  it("answers 503 when the view isn't wired", async () => {
    const harness = await testApp({ permissions: ACCOUNT_ADMIN }, false);
    app = harness.app;
    expect((await app.inject({ method: "GET", url, headers })).statusCode).toBe(503);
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

type ChannexOptions = {
  capabilityModes: Record<keyof typeof OBSERVE_ONLY, "observe_only" | "mutating">;
  commandPort?: { enqueue: ReturnType<typeof vi.fn> };
  claimedOwnedPropertyIds?: readonly string[];
};

async function testApp(
  access: Access = {},
  wired = true,
  channex: ChannexOptions = { capabilityModes: OBSERVE_ONLY },
) {
  const roleKey = access.roleKey ?? "hotel_owner";
  const getChannelManagerView = vi.fn().mockResolvedValue(view);
  const listChannelSoldOffers = vi.fn().mockResolvedValue([SOLD]);
  const listChannelSettingUpOffers = vi.fn().mockResolvedValue([SETTING_UP]);
  const solveAlert = vi.fn().mockResolvedValue("solved");
  const unsolveAlert = vi.fn().mockResolvedValue(true);
  const getChannelProblems = vi.fn().mockResolvedValue([PROBLEM]);
  const repository: PmsChannexManagementReadRepository = {
    getSnapshot: vi.fn().mockResolvedValue({ propertyId, channels: [], activeOperation: null }),
    getOperation: vi.fn().mockResolvedValue(null),
    getAlerts: vi.fn().mockResolvedValue([]),
    solveAlert,
    unsolveAlert,
    ...(wired
      ? {
          getChannelManagerView,
          listChannelSoldOffers,
          listChannelSettingUpOffers,
          getChannelProblems,
        }
      : {}),
  };
  const identityRepository: IdentityRepository = {
    async findUserByProviderUserId() {
      return {
        userId: "26060000-0000-4000-8000-0000000000a1",
        email: "a@example.com",
        status: "active",
      };
    },
    async findOrganizationByWorkosOrgId() {
      return {
        organizationId: "26060000-0000-4000-8000-0000000000a2",
        workosOrgId: "workos-org-1",
        kind: "hotel_group",
        status: "active",
      };
    },
    async findActiveMembership() {
      return {
        membershipId: "26060000-0000-4000-8000-0000000000a3",
        status: "active",
        roleKey,
        workosMembershipId: "workos-membership-1",
        workosRoleSlugs: [roleKey],
      };
    },
    async findLinkedResources() {
      return [propertyId, otherPropertyId].flatMap((resourceId) => [
        {
          product: "pms",
          resourceType: "pms_property",
          resourceId,
          relationship: "operator" as const,
          status: "active",
        },
        {
          product: "hotel_catalog",
          resourceType: "property",
          resourceId,
          relationship: "operator" as const,
          status: "active",
        },
      ]);
    },
  };
  const scope = access.scope ?? { mode: "all" };
  const propertyAccessRepository: PropertyAccessRepository = {
    async findMembershipPropertyScope(context) {
      return {
        mode: scope.mode,
        roleKey: context.membership.roleKey,
        accessOrigin: "agency",
        productAccess: { pms: true, booking: true },
        assignedPropertyIds: scope.mode === "assigned" ? scope.propertyIds : [],
      };
    },
  };
  const app = await buildApp({
    logger: false,
    pmsChannexManagement: {
      repository,
      ...channex,
    } as NonNullable<Parameters<typeof buildApp>[0]>["pmsChannexManagement"],
    auth: {
      verifier: createFakeVerifier(
        access.signedIn === false
          ? new Map()
          : new Map([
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
          return access.permissions ?? ACCOUNT_ADMIN;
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
  return {
    app,
    getChannelManagerView,
    listChannelSoldOffers,
    solveAlert,
    unsolveAlert,
    getChannelProblems,
  };
}
