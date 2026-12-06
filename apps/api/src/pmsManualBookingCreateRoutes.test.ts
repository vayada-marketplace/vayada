import {
  staffAccessPermissionKeys,
  staffRoleDefaultPermissions,
  type PermissionKey,
  type RequestContext,
} from "@vayada/backend-auth";
import {
  PMS_MANUAL_BOOKING_DIRECT_SOURCES,
  PmsManualBookingCreateError,
  type PmsManualBookingCreateCommand,
  type PmsManualBookingCreatePort,
  type PmsManualBookingCreateResult,
} from "@vayada/domain-pms";
import Fastify from "fastify";
import { afterEach, describe, expect, it } from "vitest";

import { agencyPropertyAccessRepository } from "./testAuthorization.js";
import { buildApp } from "./app.js";
import {
  registerPmsManualBookingCapabilityRoutes,
  registerPmsManualBookingCreateRoutes,
} from "./routes/pmsManualBookingCreate.js";

const propertyId = "81000000-0000-4000-8000-000000000001";
const organizationId = "81000000-0000-4000-8000-000000000002";
const actorId = "81000000-0000-4000-8000-000000000003";
const roomId = "81000000-0000-4000-8000-000000000004";
const now = "2026-08-12T20:00:00.000Z";

type State = {
  calls: PmsManualBookingCreateCommand[];
  outcome?: "created" | "replayed";
  error?: PmsManualBookingCreateError;
};
type Auth = Partial<{
  token: boolean;
  reservationPermission: boolean;
  assignedElsewhere: boolean;
  permissions: readonly PermissionKey[];
  financePermission: boolean;
  pmsEntitlement: boolean;
  financeEntitlement: boolean;
  relationship: string;
  organizationKind: "hotel_group" | "platform";
  /** An AI's request on the person's behalf: "change" only from the executor of AI changes. */
  delegation: "read" | "change";
}>;

// VAY-2498: the account admin's grants hold the old broad keys and every staff key (0002, 0109).
const ownerKeys: readonly PermissionKey[] = [
  "pms.operations.manage",
  "pms.finance.manage",
  ...staffAccessPermissionKeys,
];
const frontDeskWithoutModify = staffRoleDefaultPermissions.front_desk.filter(
  (key) => key !== "pms.reservation.update",
);
const staffRoles: [string, readonly PermissionKey[], boolean][] = [
  ["the account admin", ownerKeys, true],
  ["front desk", staffRoleDefaultPermissions.front_desk, true],
  ["an agency manager", staffRoleDefaultPermissions.hotel_manager, true],
  ["a reservation manager", ["pms.reservation.read", "pms.reservation.update"], true],
  ["housekeeping", staffRoleDefaultPermissions.housekeeping, false],
  ["front desk without modify", frontDeskWithoutModify, false],
];

describe("target manual-booking create route", () => {
  let app: Awaited<ReturnType<typeof testApp>> | undefined;
  afterEach(async () => app?.close());

  it("mounts the capability route without activating the create command runtime", async () => {
    app = buildApp({ logger: false });
    const capability = await app.inject({
      method: "GET",
      url: `/api/pms/properties/${propertyId}/manual-bookings/capabilities`,
    });
    expect(capability.statusCode).toBe(401);
    const create = await app.inject({
      method: "POST",
      url: `/api/pms/properties/${propertyId}/manual-bookings`,
    });
    expect(create.statusCode).toBe(404);
  });

  it("mounts the protected create route when the production command runtime is enabled", async () => {
    app = buildApp({
      logger: false,
      pmsManualBookingCreate: {
        command: {
          async createManualBooking() {
            throw new Error("unauthorized request reached command port");
          },
        },
      },
    });
    const response = await app.inject({
      method: "POST",
      url: `/api/pms/properties/${propertyId}/manual-bookings`,
    });
    expect(response.statusCode).toBe(401);
  });

  it("projects only the Paid capability for an authorized owner", async () => {
    app = await testApp({ calls: [] }, { relationship: "owner" });
    const response = await capabilities(app);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      contractVersion: "pms-manual-booking.v1",
      canRecordPaidPayment: true,
    });
  });

  it.each([
    { financePermission: false, relationship: "owner" },
    { financeEntitlement: false, relationship: "owner" },
    { relationship: "operator" },
  ] as const)("fails the Paid capability closed without the full Finance policy", async (auth) => {
    app = await testApp({ calls: [] }, auth);
    const response = await capabilities(app);
    expect(response.json()).toEqual({
      contractVersion: "pms-manual-booking.v1",
      canRecordPaidPayment: false,
    });
  });

  it("enforces base authorization and property scope before capability evaluation", async () => {
    app = await testApp({ calls: [] });
    const unauthenticated = await capabilities(app, "not-a-property", {});
    expect(unauthenticated.json()).toMatchObject({ code: "unauthenticated" });
    const wrongProperty = await capabilities(app, "81000000-0000-4000-8000-000000000099");
    expect(wrongProperty.statusCode).toBe(403);
    const queryAlias = await capabilities(app, propertyId, headers(), "?permission=true");
    expect(queryAlias.json()).toMatchObject({ code: "unknown_field" });
  });

  it("creates an unpaid booking for an operator without Finance access", async () => {
    const state: State = { calls: [] };
    app = await testApp(state, { financePermission: false, financeEntitlement: false });
    const response = await request(app, command("unpaid", "cash"));
    expect(response.statusCode).toBe(201);
    expect(state.calls).toHaveLength(1);
    expect(state.calls[0]).toMatchObject({
      propertyId,
      organizationId,
      directSource: "email",
      audit: {
        actor: { userId: actorId, organizationId },
        requestId: "request-1",
        requestedAt: now,
      },
    });
  });

  it.each(staffRoles)(
    "lets %s create an unpaid booking: %s",
    async (_name, permissions, allowed) => {
      const state: State = { calls: [] };
      app = await testApp(state, { permissions, relationship: "owner" });
      const response = await request(app, command("unpaid", "cash"));
      expect(response.statusCode).toBe(allowed ? 201 : 403);
      if (!allowed) expect(response.json()).toMatchObject({ code: "forbidden" });
      expect(state.calls).toHaveLength(allowed ? 1 : 0);
    },
  );

  it("refuses staff assigned only to another property (VAY-2498)", async () => {
    const state: State = { calls: [] };
    app = await testApp(state, {
      permissions: staffRoleDefaultPermissions.front_desk,
      assignedElsewhere: true,
    });
    const response = await request(app, command("unpaid", "cash"));
    expect([response.statusCode, response.json().code]).toEqual([403, "forbidden"]);
    expect((await capabilities(app)).statusCode).toBe(403);
    expect(state.calls).toEqual([]);
  });

  it("keeps a paid booking with the finance permission, which no staff role holds", async () => {
    const staff: State = { calls: [] };
    app = await testApp(staff, {
      permissions: staffRoleDefaultPermissions.hotel_manager,
      relationship: "owner",
    });
    const refused = await request(app, command("paid", "cash"));
    expect([refused.statusCode, refused.json().code]).toEqual([403, "paid_forbidden"]);
    expect(staff.calls).toEqual([]);
    await app.close();

    const owner: State = { calls: [] };
    app = await testApp(owner, { permissions: ownerKeys, relationship: "owner" });
    expect((await request(app, command("paid", "cash"))).statusCode).toBe(201);
    expect(owner.calls).toHaveLength(1);
  });

  it.each(["pay_at_property", "bank_transfer", "manual_card", "cash", "other"] as const)(
    "accepts %s as paid and unpaid expected intent",
    async (method) => {
      for (const status of ["unpaid", "paid"] as const) {
        const state: State = { calls: [] };
        app = await testApp(state, { relationship: "owner" });
        const response = await request(app, command(status, method));
        expect(response.statusCode).toBe(201);
        expect(state.calls[0]?.payment).toMatchObject({
          expectedMethod: method,
          settlement: { status },
        });
        await app.close();
        app = undefined;
      }
    },
  );

  it.each(PMS_MANUAL_BOOKING_DIRECT_SOURCES)(
    "accepts canonical source %s",
    async (directSource) => {
      const state: State = { calls: [] };
      app = await testApp(state);
      const payload = command("unpaid", "cash");
      payload.directSource = directSource;
      const response = await request(app, payload);
      expect(response.statusCode).toBe(201);
      expect(state.calls[0]?.directSource).toBe(directSource);
    },
  );

  it("passes a published offer id unchanged and the stay's child ages", async () => {
    const state: State = { calls: [] };
    app = await testApp(state);
    const payload = command("unpaid", "cash") as any;
    payload.stays[0] = {
      ...payload.stays[0],
      children: 1,
      childAgesAtCheckIn: [7],
      ratePlanId: "Flex-Offer_1",
      pricing: { kind: "rate_plan", manualOverride: null },
    };
    expect((await request(app, payload)).statusCode).toBe(201);
    expect(state.calls[0]?.stays[0]).toMatchObject({
      ratePlanId: "Flex-Offer_1",
      childAgesAtCheckIn: [7],
    });
    payload.stays[0].childAgesAtCheckIn = [];
    const mismatch = await request(app, payload);
    expect([mismatch.statusCode, mismatch.json().code]).toEqual([422, "child_ages_required"]);
    payload.stays[0] = { ...payload.stays[0], childAgesAtCheckIn: [7], ratePlanId: " padded" };
    expect((await request(app, payload)).json().code).toBe("invalid_body");
    expect(state.calls).toHaveLength(1);
  });

  it("passes a custom rate without a currency through to the command (VAY-2065)", async () => {
    const state: State = { calls: [] };
    app = await testApp(state);
    const payload = command("unpaid", "cash") as any;
    payload.stays[0].pricing = { kind: "custom", nightlyAmount: { amountDecimal: "100.00" } };
    expect((await request(app, payload)).statusCode).toBe(201);
    expect(state.calls[0]?.stays[0]?.pricing).toEqual({
      kind: "custom",
      nightlyAmount: { amountDecimal: "100.00" },
    });
    payload.stays[0].pricing = {
      kind: "custom",
      nightlyAmount: { amountDecimal: "100.00", currency: "eur" },
    };
    expect((await request(app, payload)).json().code).toBe("invalid_body");
  });

  it("passes the preview's publication revision and rejects a malformed one", async () => {
    const state: State = { calls: [] };
    app = await testApp(state);
    const payload = { ...(command("unpaid", "cash") as any), expectedPricingRevision: 3 };
    expect((await request(app, payload)).statusCode).toBe(201);
    expect(state.calls[0]?.expectedPricingRevision).toBe(3);
    for (const expectedPricingRevision of [0, 1.5, "3"])
      expect((await request(app, { ...payload, expectedPricingRevision })).json().code).toBe(
        "invalid_body",
      );
    expect(state.calls).toHaveLength(1);
  });

  it("passes trimmed additional guests in order and defaults an omitted list to none", async () => {
    const state: State = { calls: [] };
    app = await testApp(state);
    const payload = {
      ...command("unpaid", "cash"),
      additionalGuests: [
        {
          firstName: " Grace ",
          lastName: "Hopper",
          email: null,
          phoneE164: null,
          countryCode: "US",
        },
        {
          firstName: "Alan",
          lastName: "Turing",
          email: "alan@example.com",
          phoneE164: "+447700900123",
          countryCode: null,
        },
      ],
    };
    expect((await request(app, payload)).statusCode).toBe(201);
    expect(state.calls[0]?.additionalGuests).toEqual([
      { firstName: "Grace", lastName: "Hopper", email: null, phoneE164: null, countryCode: "US" },
      payload.additionalGuests[1],
    ]);
    expect((await request(app, command("unpaid", "cash"))).statusCode).toBe(201);
    expect(state.calls[1]?.additionalGuests).toEqual([]);
  });

  it.each([
    [
      "missing last name",
      { firstName: "Grace", email: null, phoneE164: null, countryCode: null },
      "invalid_body",
    ],
    [
      "blank first name",
      { firstName: " ", lastName: "Hopper", email: null, phoneE164: null, countryCode: null },
      "invalid_body",
    ],
    [
      "non-E.164 phone",
      {
        firstName: "Grace",
        lastName: "Hopper",
        email: null,
        phoneE164: "0891234",
        countryCode: null,
      },
      "invalid_body",
    ],
    [
      "lowercase country",
      { firstName: "Grace", lastName: "Hopper", email: null, phoneE164: null, countryCode: "us" },
      "invalid_body",
    ],
    [
      "unsupported country",
      { firstName: "Grace", lastName: "Hopper", email: null, phoneE164: null, countryCode: "UK" },
      "invalid_body",
    ],
    [
      "unknown key",
      {
        firstName: "Grace",
        lastName: "Hopper",
        email: null,
        phoneE164: null,
        countryCode: null,
        role: "booker",
      },
      "unknown_field",
    ],
  ] as const)(
    "rejects an additional guest with %s before the command port",
    async (_label, guest, code) => {
      const state: State = { calls: [] };
      app = await testApp(state);
      const response = await request(app, {
        ...command("unpaid", "cash"),
        additionalGuests: [guest],
      });
      expect([response.statusCode, response.json().code, state.calls]).toEqual([400, code, []]);
    },
  );

  it("requires the guest's email from staff; only an AI change may book without one (VAY-2525)", async () => {
    const withEmail = (email: unknown) => {
      const payload = command("unpaid", "pay_at_property");
      return { ...payload, guest: { ...payload.guest, email } };
    };
    // Staff, and an AI only reading: an email is required, exactly as before.
    for (const delegation of [undefined, "read"] as const) {
      const state: State = { calls: [] };
      app = await testApp(state, delegation ? { delegation } : {});
      for (const email of [null, "", "   ", "not-an-email"]) {
        const response = await request(app, withEmail(email));
        expect([response.statusCode, response.json().code], `${delegation} ${email}`).toEqual([
          400,
          "invalid_body",
        ]);
      }
      const { guest, ...rest } = command("unpaid", "pay_at_property");
      const { email: _email, ...noEmail } = guest;
      expect((await request(app, { ...rest, guest: noEmail })).statusCode).toBe(400);
      expect(state.calls).toEqual([]);
      await app.close();
    }
    // The executor of AI changes: null means no email, and so no confirmation. Its price version
    // came from pricing-v2, so it needs rates read too.
    const state: State = { calls: [] };
    const aiPermissions = ["pms.reservation.update", "pms.rooms_rates.read"] as const;
    app = await testApp(state, { delegation: "change", permissions: aiPermissions });
    expect((await request(app, withEmail(null))).statusCode).toBe(201);
    expect(state.calls[0]?.guest.email).toBeNull();
    // Anything else is still an email, and leaving it out is still invalid.
    expect((await request(app, withEmail(""))).statusCode).toBe(400);
    expect((await request(app, withEmail("not-an-email"))).statusCode).toBe(400);
    const { guest, ...rest } = command("unpaid", "pay_at_property");
    const { email: _email, ...noEmail } = guest;
    expect((await request(app, { ...rest, guest: noEmail })).statusCode).toBe(400);
    expect((await request(app, withEmail("guest@example.com"))).statusCode).toBe(201);
    expect(state.calls.map((call) => call.guest.email)).toEqual([null, "guest@example.com"]);
    await app.close();
    // Without rates read an AI change is refused before anything is booked; staff are not asked.
    const refused: State = { calls: [] };
    app = await testApp(refused, { delegation: "change", permissions: ["pms.reservation.update"] });
    const response = await request(app, withEmail("guest@example.com"));
    expect([response.statusCode, response.json().code, refused.calls]).toEqual([
      403,
      "forbidden",
      [],
    ]);
    await app.close();
    const staff: State = { calls: [] };
    app = await testApp(staff, { permissions: ["pms.reservation.update"] });
    expect((await request(app, withEmail("guest@example.com"))).statusCode).toBe(201);
  });

  it("rejects an unsupported booker nationality as a validation error", async () => {
    const state: State = { calls: [] };
    app = await testApp(state);
    const payload = command("unpaid", "cash");
    payload.guest.countryCode = "UK";
    const response = await request(app, payload);
    expect([response.statusCode, response.json().code, state.calls]).toEqual([
      400,
      "invalid_body",
      [],
    ]);
  });

  it("rejects more than 100 additional guests", async () => {
    const state: State = { calls: [] };
    app = await testApp(state);
    const guest = {
      firstName: "Guest",
      lastName: "Party",
      email: null,
      phoneE164: null,
      countryCode: null,
    };
    const response = await request(app, {
      ...command("unpaid", "cash"),
      additionalGuests: Array.from({ length: 101 }, () => guest),
    });
    expect([response.statusCode, response.json().code, state.calls]).toEqual([
      400,
      "invalid_body",
      [],
    ]);
  });

  it.each([
    ["unauthenticated", { token: false }],
    ["forbidden", { reservationPermission: false }],
    ["entitlement_required", { pmsEntitlement: false }],
    ["forbidden", { relationship: "viewer" }],
    ["forbidden", { organizationKind: "platform" }],
  ] as const)("denies %s before the command port", async (code, auth) => {
    const state: State = { calls: [] };
    app = await testApp(state, auth);
    const response = await request(
      app,
      command("unpaid", "cash"),
      "token" in auth && auth.token === false ? { "content-type": "application/json" } : headers(),
    );
    expect(response.json()).toMatchObject({ code });
    expect(state.calls).toEqual([]);
  });

  it.each([
    { financePermission: false },
    { financeEntitlement: false },
    { relationship: "operator" },
  ] as const)("denies paid without the full Finance policy", async (auth) => {
    const state: State = { calls: [] };
    app = await testApp(state, auth);
    const response = await request(app, command("paid", "cash"));
    expect([response.statusCode, response.json().code]).toEqual([403, "paid_forbidden"]);
    expect(state.calls).toEqual([]);
  });

  it.each([
    ["channel", "booking_com", "invalid_source"],
    ["bookingChannel", "direct", "invalid_source"],
    ["directSource", "booking_engine", "invalid_source"],
    ["unexpected", true, "unknown_field"],
  ] as const)("rejects injected %s before the command port", async (field, value, code) => {
    const state: State = { calls: [] };
    app = await testApp(state);
    const payload = command("unpaid", "cash") as any;
    payload[field] = value;
    const response = await request(app, payload);
    expect(response.json()).toMatchObject({ code });
    expect(state.calls).toEqual([]);
  });

  it("rejects query-string aliases after authorization", async () => {
    const state: State = { calls: [] };
    app = await testApp(state);
    const response = await request(app, command("unpaid", "cash"), headers(), "?channel=direct");
    expect([response.statusCode, response.json().code, state.calls]).toEqual([
      400,
      "unknown_field",
      [],
    ]);
  });

  it("returns an exact replay as 200", async () => {
    const state: State = { calls: [], outcome: "replayed" };
    app = await testApp(state);
    const response = await request(app, command("unpaid", "cash"));
    expect([response.statusCode, response.json().outcome]).toEqual([200, "replayed"]);
  });

  it("maps command conflicts without leaking internal errors", async () => {
    const state: State = {
      calls: [],
      error: new PmsManualBookingCreateError("room_unavailable", "roomId", 1),
    };
    app = await testApp(state);
    const response = await request(app, command("unpaid", "cash"));
    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({
      code: "room_unavailable",
      message: "room unavailable.",
      field: "roomId",
      stayPosition: 1,
    });
  });
});

async function testApp(state: State, auth: Auth = {}) {
  const app = Fastify({ logger: false });
  app.decorateRequest("authContext", null);
  app.addHook("onRequest", async (request) => {
    if (request.headers.authorization !== "Bearer valid" || auth.token === false) return;
    request.authContext = {
      actor: { internalUserId: actorId, status: "active" },
      selectedOrganization: {
        organizationId,
        kind: auth.organizationKind ?? "hotel_group",
        status: "active",
      },
      membership: {
        roleKey: "hotel_manager",
        status: "active",
        propertyAccess: {
          mode: auth.assignedElsewhere ? "assigned" : "all",
          roleKey: "hotel_manager",
          accessOrigin: "agency",
          assignedPropertyIds: auth.assignedElsewhere
            ? ["81000000-0000-4000-8000-000000000098"]
            : [],
        },
        permissions: auth.permissions
          ? [...auth.permissions]
          : [
              ...(auth.reservationPermission === false ? [] : ["pms.reservation.update"]),
              ...(auth.financePermission === false ? [] : ["pms.finance.manage"]),
            ],
      },
      entitlements: [
        ...(auth.pmsEntitlement === false
          ? []
          : [
              {
                product: "pms",
                key: "property-management",
                status: "active",
                resource: { product: "pms", resourceType: "pms_property", resourceId: propertyId },
              },
            ]),
        ...(auth.financeEntitlement === false
          ? []
          : [
              {
                product: "booking",
                key: "direct-booking-finance",
                status: "active",
                resource: { product: "pms", resourceType: "pms_property", resourceId: propertyId },
              },
            ]),
      ],
      linkedResources: (["pms_property", "property"] as const).map((resourceType) => ({
        product: resourceType === "property" ? "hotel_catalog" : "pms",
        resourceType,
        resourceId: propertyId,
        relationship: auth.relationship ?? "operator",
        status: "active",
      })),
      audit: { requestId: "request-1", source: "api", receivedAt: now },
      ...(auth.delegation
        ? { delegation: { channel: "in_app", toolCallId: "call-1", access: auth.delegation } }
        : {}),
    } as unknown as RequestContext;
  });
  const propertyAccessRepository = agencyPropertyAccessRepository;
  await app.register(registerPmsManualBookingCapabilityRoutes, { propertyAccessRepository });
  await app.register(registerPmsManualBookingCreateRoutes, {
    command: port(state),
    propertyAccessRepository,
  });
  return app;
}

function port(state: State): PmsManualBookingCreatePort {
  return {
    async createManualBooking(input) {
      state.calls.push(input);
      if (state.error) throw state.error;
      return result(input, state.outcome ?? "created");
    },
  };
}

function result(
  input: PmsManualBookingCreateCommand,
  outcome: "created" | "replayed",
): PmsManualBookingCreateResult {
  const paid = input.payment.settlement.status === "paid";
  return {
    contractVersion: input.contractVersion,
    outcome,
    commandId: input.commandId,
    idempotencyKey: input.idempotencyKey,
    guestBookingId: "81000000-0000-4000-8000-000000000005",
    bookingReference: "PMS-TEST",
    bookingChannel: "direct",
    directSource: input.directSource,
    stayCount: 1,
    checkIn: "2027-01-01",
    checkOut: "2027-01-03",
    total: { amountDecimal: "200.00", currency: "EUR" },
    balance: { amountDecimal: paid ? "0.00" : "200.00", currency: "EUR" },
    paymentStatus: paid ? "paid" : "unpaid",
    paymentEvidenceId: paid ? "81000000-0000-4000-8000-000000000006" : null,
    rearrangedBookingCount: 0,
    sideEffects: ["calendar_refresh", "ari_changed", "guest_confirmation", "audit_event"],
  };
}

function command(status: "paid" | "unpaid", expectedMethod: string) {
  return {
    contractVersion: "pms-manual-booking.v1",
    commandId: "command-1",
    idempotencyKey: "idempotency-1",
    guest: {
      firstName: "Ada",
      lastName: "Lovelace",
      email: "ada@example.com",
      phoneE164: "+306900000000",
      countryCode: "GR",
      specialRequests: "Quiet room",
    },
    privateNote: "VIP",
    directSource: "email",
    stays: [
      {
        position: 1,
        roomId,
        checkIn: "2027-01-01",
        checkOut: "2027-01-03",
        adults: 2,
        children: 0,
        ratePlanId: null,
        pricing: {
          kind: "custom",
          nightlyAmount: { amountDecimal: "100.00", currency: "EUR" },
        },
      },
    ],
    addOns: [],
    payment: {
      expectedMethod,
      settlement: status === "paid" ? { status, reference: "desk-1" } : { status },
    },
  };
}

function headers(): Record<string, string> {
  return { authorization: "Bearer valid", "content-type": "application/json" };
}

async function request(
  app: Awaited<ReturnType<typeof testApp>>,
  payload: unknown,
  requestHeaders: Record<string, string> = headers(),
  query = "",
) {
  return app.inject({
    method: "POST",
    url: `/properties/${propertyId}/manual-bookings${query}`,
    headers: requestHeaders,
    payload: payload as object,
  });
}

async function capabilities(
  app: Awaited<ReturnType<typeof testApp>>,
  requestedPropertyId = propertyId,
  requestHeaders: Record<string, string> = headers(),
  query = "",
) {
  return app.inject({
    method: "GET",
    url: `/properties/${requestedPropertyId}/manual-bookings/capabilities${query}`,
    headers: requestHeaders,
  });
}
