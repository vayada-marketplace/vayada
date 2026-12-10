import {
  staffAccessPermissionKeys,
  staffRoleDefaultPermissions,
  type PermissionKey,
  type RequestContext,
} from "@vayada/backend-auth";
import type { BookingGuestPiiPort } from "@vayada/domain-booking";
import Fastify from "fastify";
import { afterEach, describe, expect, it } from "vitest";

import type { PmsLinkedInventoryGroupCommandRepository } from "./domains/pmsLinkedInventoryGroupRepository.js";
import {
  registerPmsOperationsRoutes,
  type PmsOperationsCommandRepository,
  type PmsOperationsReadRepository,
} from "./routes/pmsOperations.js";

// VAY-2498: daily PMS work checks the staff keys; money and setup keep the owner-only keys.
const propertyId = "84980000-0000-4000-8000-000000000001";
const bookingId = "84980000-0000-4000-8000-000000000002";
const organizationId = "84980000-0000-4000-8000-000000000003";
const actorId = "84980000-0000-4000-8000-000000000004";
const itemId = "84980000-0000-4000-8000-000000000005";
const otherPropertyId = "84980000-0000-4000-8000-000000000007";
const reservation = `/properties/${propertyId}/reservations/${bookingId}`;
const roomType = `/properties/${propertyId}/room-types/84980000-0000-4000-8000-000000000008`;
const linkedGroup = `/properties/${propertyId}/linked-inventory-groups/84980000-0000-4000-8000-000000000009`;

type Actor = { roleKey: string; permissions: readonly PermissionKey[] };
// The account admin holds the old broad keys and every staff key (0002 and 0109 grants).
const owner: Actor = {
  roleKey: "hotel_owner",
  permissions: [
    "pms.operations.read",
    "pms.operations.manage",
    "pms.finance.manage",
    ...staffAccessPermissionKeys,
  ],
};
const agencyManager: Actor = {
  roleKey: "hotel_manager",
  permissions: staffRoleDefaultPermissions.hotel_manager,
};
const frontDesk: Actor = {
  roleKey: "front_desk",
  permissions: staffRoleDefaultPermissions.front_desk,
};
const housekeeping: Actor = {
  roleKey: "housekeeping",
  permissions: staffRoleDefaultPermissions.housekeeping,
};
const without = (actor: Actor, key: PermissionKey): Actor => ({
  ...actor,
  permissions: actor.permissions.filter((permission) => permission !== key),
});

type Route = {
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  url: string;
  /** The request body; `{ retainedCharges: [] }` when left out. */
  body?: Record<string, unknown>;
};
const dailyWork: (Route & { key: PermissionKey })[] = [
  { method: "POST", url: `${reservation}/check-in`, key: "pms.reservation.update" },
  { method: "POST", url: `${reservation}/check-out`, key: "pms.reservation.update" },
  { method: "PATCH", url: `${reservation}/status`, key: "pms.reservation.update" },
  { method: "PATCH", url: `${reservation}/assignments`, key: "pms.reservation.update" },
  { method: "POST", url: `${reservation}/accept`, key: "pms.reservation.update" },
  { method: "POST", url: `${reservation}/correct-stays`, key: "pms.reservation.update" },
  {
    method: "PATCH",
    url: `${reservation}/primary-guest/nationality`,
    key: "pms.reservation.update",
  },
  { method: "GET", url: `${reservation}/additional-guests`, key: "pms.reservation.read" },
  { method: "POST", url: `${reservation}/additional-guests`, key: "pms.reservation.update" },
  {
    method: "PATCH",
    url: `${reservation}/additional-guests/${itemId}`,
    key: "pms.reservation.update",
  },
  {
    method: "DELETE",
    url: `${reservation}/additional-guests/${itemId}`,
    key: "pms.reservation.update",
  },
  { method: "GET", url: `${reservation}/notes`, key: "pms.reservation.read" },
  { method: "POST", url: `${reservation}/notes`, key: "pms.reservation.update" },
  { method: "PATCH", url: `${reservation}/notes/${itemId}`, key: "pms.reservation.update" },
  { method: "DELETE", url: `${reservation}/notes/${itemId}`, key: "pms.reservation.update" },
  { method: "GET", url: `${reservation}/checkout-charges`, key: "pms.reservation.read" },
  { method: "POST", url: `${reservation}/checkout-charges`, key: "pms.reservation.update" },
  // VAY-2575: recording a payment at the desk uses the desk key.
  { method: "POST", url: `${reservation}/mark-paid`, key: "pms.reservation.update" },
  {
    method: "POST",
    url: `${reservation}/checkout-charges/${itemId}/paid`,
    key: "pms.reservation.update",
  },
  {
    method: "POST",
    url: `${reservation}/checkout-charges/${itemId}/mark-paid`,
    key: "pms.reservation.update",
  },
  {
    method: "POST",
    url: `${reservation}/checkout-charges/${itemId}/waive`,
    key: "pms.reservation.update",
  },
  {
    method: "GET",
    url: `/properties/${propertyId}/check-in-checklist`,
    key: "pms.reservation.read",
  },
  {
    method: "GET",
    url: `/properties/${propertyId}/check-out-inspection`,
    key: "pms.reservation.read",
  },
  { method: "POST", url: `${reservation}/no-show`, key: "pms.reservation.cancel" },
  { method: "POST", url: `${reservation}/cancel`, key: "pms.reservation.cancel" },
  { method: "POST", url: `/properties/${propertyId}/room-blocks`, key: "pms.calendar.manage" },
  {
    method: "PATCH",
    url: `/properties/${propertyId}/room-blocks/${itemId}`,
    key: "pms.calendar.manage",
  },
  {
    method: "DELETE",
    url: `/properties/${propertyId}/room-blocks/${itemId}`,
    key: "pms.calendar.manage",
  },
  { method: "GET", url: `/properties/${propertyId}/calendar-shuffles`, key: "pms.calendar.read" },
  { method: "GET", url: `/properties/${propertyId}/calendar-settings`, key: "pms.settings.read" },
  {
    method: "PATCH",
    url: `/properties/${propertyId}/calendar-settings`,
    key: "pms.settings.manage",
  },
  // VAY-2612: the Rooms page's linked inventory and room order are Rooms & Rates work.
  {
    method: "GET",
    url: `/properties/${propertyId}/linked-inventory-groups`,
    key: "pms.rooms_rates.read",
  },
  {
    method: "PATCH",
    url: `/properties/${propertyId}/rooms/reorder`,
    key: "pms.rooms_rates.manage",
  },
  // VAY-2617: room types (their location, duplicate, delete) and linked inventory too.
  { method: "PATCH", url: roomType, key: "pms.rooms_rates.manage" },
  { method: "POST", url: `${roomType}/duplicate`, key: "pms.rooms_rates.manage" },
  { method: "GET", url: `${roomType}/retirement-impact`, key: "pms.rooms_rates.manage" },
  { method: "DELETE", url: roomType, key: "pms.rooms_rates.manage" },
  {
    method: "POST",
    url: `/properties/${propertyId}/linked-inventory-groups`,
    key: "pms.rooms_rates.manage",
  },
  { method: "PUT", url: linkedGroup, key: "pms.rooms_rates.manage" },
  { method: "DELETE", url: linkedGroup, key: "pms.rooms_rates.manage" },
  // The room-type form's photo limit.
  { method: "GET", url: `/properties/${propertyId}/plan-limits`, key: "pms.rooms_rates.read" },
];
// Refunds, price corrections and setup stay with the account admin: no staff key opens them.
const ownerOnly: Route[] = [
  { method: "POST", url: `${reservation}/refund` },
  { method: "POST", url: `${reservation}/correct-prices` },
  { method: "PUT", url: `/properties/${propertyId}/check-in-checklist` },
  { method: "PUT", url: `/properties/${propertyId}/check-out-inspection` },
  // VAY-2617: a room type's cancellation terms are money: Rooms & Rates edit doesn't open them.
  { method: "PATCH", url: roomType, body: { cancellationPolicy: "flexible" } },
];

describe("Calendar rows without Rooms & Rates (VAY-2618)", () => {
  let app: Awaited<ReturnType<typeof testApp>> | undefined;
  afterEach(async () => {
    await app?.close();
    app = undefined;
  });
  const get = (url: string) =>
    app!.inject({ method: "GET", url, headers: { authorization: "Bearer valid" } });

  it("gives a Calendar-only member the room types and rooms, and never a money field", async () => {
    app = await testApp(calendarOnly, { calls: [] }, {}, {}, calendarReads);
    const roomTypes = await get(`/properties/${propertyId}/room-types`);
    expect(roomTypes.statusCode).toBe(200);
    const { items } = roomTypes.json();
    expect(items).toEqual([
      {
        roomTypeId: suite.roomTypeId,
        version: "room-type-v3",
        name: "Garden Suite",
        description: "Two rooms facing the garden",
        category: "suite",
        occupancyLimits: { total: 3, adults: 2, children: 1 },
        attributes: { size: 42 },
        amenities: ["wifi"],
        media: [],
        active: true,
        sortOrder: 0,
        roomCount: 2,
      },
    ]);
    // No price, currency or rate terms anywhere in the answer, however deep.
    expect(
      keysOf(roomTypes.json()).filter((key) => /amount|currency|price|rate/i.test(key)),
    ).toEqual([]);
    expect(roomTypes.body).not.toMatch(/184\.50|199\.00|EUR|Flexible|FLEX/);
    const rooms = await get(`/properties/${propertyId}/rooms`);
    expect([rooms.statusCode, rooms.json().items]).toEqual([200, [suiteRoom]]);
  });

  it("keeps the prices for a member who may read Rooms & Rates, and for the owner", async () => {
    for (const actor of [frontDesk, owner]) {
      app = await testApp(actor, { calls: [] }, {}, {}, calendarReads);
      const roomTypes = await get(`/properties/${propertyId}/room-types`);
      expect([roomTypes.statusCode, roomTypes.json().items]).toEqual([200, [suite]]);
      await app.close();
      app = undefined;
    }
  });

  it("still opens rooms with Room status read alone", async () => {
    app = await testApp(
      { roleKey: "hotel_custom", permissions: ["pms.room_status.read"] },
      { calls: [] },
      {},
      {},
      calendarReads,
    );
    expect((await get(`/properties/${propertyId}/rooms`)).statusCode).toBe(200);
    expect((await get(`/properties/${propertyId}/room-types`)).statusCode).toBe(403);
  });

  it("refuses both to a member with neither Calendar nor Rooms & Rates, before any read", async () => {
    const state = { calls: [] as string[] };
    app = await testApp(
      { roleKey: "hotel_custom", permissions: ["pms.dashboard.read", "pms.reservation.read"] },
      state,
    );
    for (const url of [`/properties/${propertyId}/room-types`, `/properties/${propertyId}/rooms`]) {
      const response = await get(url);
      expect([response.statusCode, response.json().code]).toEqual([403, "missing_permission"]);
    }
    expect(state.calls).toEqual([]);
  });
});

describe("PMS daily work for staff roles (VAY-2498)", () => {
  let app: Awaited<ReturnType<typeof testApp>> | undefined;
  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  it.each(dailyWork)("$method $url: the owner may", async (route) => {
    app = await testApp(owner, { calls: [] });
    expectAllowed(await send(app, route));
  });

  it.each(dailyWork)("$method $url: staff holding $key may", async (route) => {
    expect(agencyManager.permissions).toContain(route.key);
    app = await testApp(agencyManager, { calls: [] });
    expectAllowed(await send(app, route));
  });

  it.each(dailyWork)("$method $url: staff without $key are refused", async (route) => {
    const state = { calls: [] as string[] };
    app = await testApp(without(agencyManager, route.key), state);
    const response = await send(app, route);
    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({
      code: "missing_permission",
      message: "Missing required PMS operations permission.",
    });
    expect(state.calls).toEqual([]);
  });

  it.each(dailyWork)(
    "$method $url: staff assigned only to another property are refused",
    async (route) => {
      const state = { calls: [] as string[] };
      app = await testApp(agencyManager, state, { assignedPropertyIds: [otherPropertyId] });
      const response = await send(app, route);
      expect(response.statusCode).toBe(403);
      expect(response.json()).toMatchObject({ code: "missing_resource_access" });
      expect(state.calls).toEqual([]);
    },
  );

  it("lets front desk check guests in and out, block rooms and add charges, but not cancel", async () => {
    expect(frontDesk.permissions).toContain("pms.reservation.update");
    expect(frontDesk.permissions).toContain("pms.calendar.manage");
    expect(frontDesk.permissions).not.toContain("pms.reservation.cancel");
    for (const route of dailyWork) {
      app = await testApp(frontDesk, { calls: [] });
      const { statusCode } = await send(app, route);
      expect([route.method, route.url, statusCode === 403]).toEqual([
        route.method,
        route.url,
        !frontDesk.permissions.includes(route.key),
      ]);
      await app.close();
      app = undefined;
    }
  });

  // VAY-2525: an AI change's card for these shows room type names, so the change also needs rates
  // read. Staff and an AI only reading are not asked for it.
  it.each(
    dailyWork.filter((route) =>
      ["/check-in", "/check-out", "/assignments"].some((end) => route.url.endsWith(end)),
    ),
  )("$method $url: an AI change also needs rates read", async (route) => {
    const deskWithoutRates = without(frontDesk, "pms.rooms_rates.read");
    for (const delegation of [undefined, "read"] as const) {
      app = await testApp(deskWithoutRates, { calls: [] }, delegation ? { delegation } : {});
      expectAllowed(await send(app, route));
      await app.close();
    }
    const refused = { calls: [] as string[] };
    app = await testApp(deskWithoutRates, refused, { delegation: "change" });
    const response = await send(app, route);
    expect([response.statusCode, response.json().code, refused.calls]).toEqual([
      403,
      "missing_permission",
      [],
    ]);
    await app.close();
    app = await testApp(frontDesk, { calls: [] }, { delegation: "change" });
    expectAllowed(await send(app, route));
  });

  it.each(dailyWork.filter((route) => route.method !== "GET"))(
    "$method $url: housekeeping is refused",
    async (route) => {
      const state = { calls: [] as string[] };
      app = await testApp(housekeeping, state);
      expect((await send(app, route)).statusCode).toBe(403);
      expect(state.calls).toEqual([]);
    },
  );

  it("lets only the owner key waive a charge that is already paid (VAY-2575)", async () => {
    const allowed: unknown[] = [];
    for (const actor of [frontDesk, agencyManager, owner]) {
      app = await testApp(
        actor,
        { calls: [] },
        {},
        {
          async waiveCheckoutCharge(command: { allowWaivePaid?: boolean }) {
            allowed.push(command.allowWaivePaid);
            return { ok: false, statusCode: 400, code: "invalid_status_transition", message: "" };
          },
        },
      );
      await app.inject({
        method: "POST",
        url: `${reservation}/checkout-charges/${itemId}/waive`,
        headers: { authorization: "Bearer valid", "content-type": "application/json" },
        payload: JSON.stringify({ commandId: "cmd-waive", idempotencyKey: "cmd-waive" }),
      });
      await app.close();
      app = undefined;
    }
    expect(allowed).toEqual([false, false, true]);
  });

  it("lets only the owner key confirm a bank transfer or PayPal payment (VAY-2575)", async () => {
    const allowed: unknown[] = [];
    const statuses: unknown[] = [];
    for (const actor of [frontDesk, agencyManager, owner]) {
      app = await testApp(
        actor,
        { calls: [] },
        {},
        {
          async markBookingPaid(command: { allowRemoteConfirmation?: boolean }) {
            allowed.push(command.allowRemoteConfirmation);
            return {
              ok: false,
              statusCode: 403,
              code: "missing_permission",
              message: "Only the account owner can confirm a bank transfer.",
            };
          },
        },
      );
      const response = await app.inject({
        method: "POST",
        url: `${reservation}/mark-paid`,
        headers: { authorization: "Bearer valid", "content-type": "application/json" },
        payload: JSON.stringify({ commandId: "cmd-paid", idempotencyKey: "cmd-paid" }),
      });
      statuses.push([response.statusCode, response.json().category]);
      await app.close();
      app = undefined;
    }
    expect(allowed).toEqual([false, false, true]);
    // The command's refusal reaches the client as a permission error.
    expect(statuses).toEqual(Array(3).fill([403, "authorization"]));
  });

  it.each([
    ["a person, with neither", undefined, frontDesk, {}, 409],
    [
      "a person, with both",
      undefined,
      frontDesk,
      { expectedBalanceAmount: "1545000.00", expectedCurrency: "IDR" },
      409,
    ],
    ["a person, with the amount only", undefined, frontDesk, { expectedBalanceAmount: "10" }, 400],
    [
      "a person, with an amount that isn't a decimal",
      undefined,
      frontDesk,
      { expectedBalanceAmount: "1,545,000", expectedCurrency: "IDR" },
      400,
    ],
    [
      "an AI change, with both",
      "change",
      frontDesk,
      { expectedBalanceAmount: "1545000.00", expectedCurrency: "IDR" },
      409,
    ],
    ["an AI change, with neither", "change", frontDesk, {}, 400],
    [
      "an AI change, without the booking read key",
      "change",
      without(frontDesk, "pms.reservation.read"),
      { expectedBalanceAmount: "1545000.00", expectedCurrency: "IDR" },
      403,
    ],
  ] as const)(
    "VAY-2532 B2: mark paid with the balance it was read with: %s",
    async (_label, delegation, actor, expected, statusCode) => {
      const commands: Record<string, unknown>[] = [];
      app = await testApp(actor, { calls: [] }, delegation ? { delegation } : {}, {
        async markBookingPaid(command: Record<string, unknown>) {
          commands.push(command);
          return {
            ok: false,
            statusCode: 409,
            code: "version_conflict",
            message: "The booking's balance changed since it was read.",
          };
        },
      });
      const response = await app.inject({
        method: "POST",
        url: `${reservation}/mark-paid`,
        headers: { authorization: "Bearer valid", "content-type": "application/json" },
        payload: JSON.stringify({ commandId: "cmd-paid", idempotencyKey: "cmd-paid", ...expected }),
      });
      expect(response.statusCode).toBe(statusCode);
      // Only a request the route takes reaches the command, with the balance as sent.
      expect(commands).toHaveLength(statusCode === 409 ? 1 : 0);
      if (commands[0]) {
        expect({
          expectedBalanceAmount: commands[0].expectedBalanceAmount,
          expectedCurrency: commands[0].expectedCurrency,
        }).toEqual({
          expectedBalanceAmount: undefined,
          expectedCurrency: undefined,
          ...expected,
        });
      }
    },
  );

  it.each([
    // A person's Accept is unchanged: no amount, no check.
    ["a person, with neither", undefined, frontDesk, {}, 200],
    [
      "a person, with both",
      undefined,
      frontDesk,
      { expectedAmount: "1545000.00", expectedCurrency: "IDR" },
      200,
    ],
    ["a person, with the amount only", undefined, frontDesk, { expectedAmount: "10" }, 400],
    [
      "an AI change, with both",
      "change",
      frontDesk,
      { expectedAmount: "1545000.00", expectedCurrency: "IDR" },
      200,
    ],
    ["an AI change, with neither", "change", frontDesk, {}, 400],
    [
      "an AI change, with an amount that isn't a decimal",
      "change",
      frontDesk,
      { expectedAmount: "1,545,000", expectedCurrency: "IDR" },
      400,
    ],
    [
      "an AI change, without the booking read key",
      "change",
      without(frontDesk, "pms.reservation.read"),
      { expectedAmount: "1545000.00", expectedCurrency: "IDR" },
      403,
    ],
  ] as const)(
    "VAY-2532 D1: accept with the amount it charges as read: %s",
    async (_label, delegation, actor, expected, statusCode) => {
      const commands: Record<string, unknown>[] = [];
      app = await testApp(actor, { calls: [] }, delegation ? { delegation } : {}, {
        async acceptBooking(command: Record<string, unknown>) {
          commands.push(command);
          return {
            ok: true,
            reservation: { guestBookingId: command.guestBookingId },
            commandMeta: { commandId: command.commandId },
          };
        },
      });
      const response = await app.inject({
        method: "POST",
        url: `${reservation}/accept`,
        headers: { authorization: "Bearer valid", "content-type": "application/json" },
        payload: JSON.stringify({ commandId: "cmd-accept", idempotencyKey: "cmd-accept", ...expected }),
      });
      expect(response.statusCode).toBe(statusCode);
      // Only a request the route takes reaches the command, with the amount as sent.
      expect(commands).toHaveLength(statusCode === 200 ? 1 : 0);
      if (commands[0]) {
        expect({
          expectedAmount: commands[0].expectedAmount,
          expectedCurrency: commands[0].expectedCurrency,
        }).toEqual({ expectedAmount: undefined, expectedCurrency: undefined, ...expected });
      }
    },
  );

  it.each(ownerOnly)("$method $url stays with the account admin", async (route) => {
    const allStaffKeys: Actor = {
      roleKey: "hotel_manager",
      permissions: staffAccessPermissionKeys,
    };
    let state = { calls: [] as string[] };
    app = await testApp(allStaffKeys, state);
    const refused = await send(app, route);
    expect(refused.statusCode).toBe(403);
    expect(refused.json()).toMatchObject({ code: "missing_permission" });
    expect(state.calls).toEqual([]);
    await app.close();

    state = { calls: [] };
    app = await testApp(owner, state);
    expectAllowed(await send(app, route));
  });

  it("keeps the finance check when a staff cancel keeps charges", async () => {
    const state = { calls: [] as string[] };
    app = await testApp(agencyManager, state);
    const keepsCharges = await app.inject({
      method: "POST",
      url: `${reservation}/cancel`,
      headers: { authorization: "Bearer valid", "content-type": "application/json" },
      payload: JSON.stringify({ retainedCharges: [{ chargeId: itemId }] }),
    });
    expect(keepsCharges.statusCode).toBe(403);
    expect(state.calls).toEqual([]);
  });

  it("hides guest email and phone from staff without guest contact access", async () => {
    const withoutContact = without(frontDesk, "pms.guest_contact.read");
    for (const [actor, visible] of [
      [frontDesk, true],
      [withoutContact, false],
    ] as const) {
      const state = { calls: [] as string[], contactReads: [] as boolean[] };
      app = await testApp(actor, state);
      const command = await app.inject({
        method: "PATCH",
        url: `${reservation}/status`,
        headers: { authorization: "Bearer valid", "content-type": "application/json" },
        payload: JSON.stringify({ commandId: "c-1", idempotencyKey: "k-1", status: "checked_in" }),
      });
      expect(command.statusCode).toBe(200);
      expect(command.json().reservation.primaryGuest).toMatchObject(
        visible
          ? { email: "ada@example.test", phone: "+43 1 234" }
          : { email: expect.not.stringContaining("@"), phone: expect.not.stringContaining("234") },
      );
      const list = await send(app, { method: "GET", url: `${reservation}/additional-guests` });
      expect(list.statusCode).toBe(200);
      expect(state.contactReads).toEqual([visible]);
      await app.close();
      app = undefined;
    }
  });
});

/** Past every access check: whatever the stubbed repositories answer, it isn't 401 or 403. */
function expectAllowed(response: { statusCode: number; body: string }) {
  expect([401, 403], response.body).not.toContain(response.statusCode);
}

async function send(app: Awaited<ReturnType<typeof testApp>>, route: Route) {
  return app.inject({
    method: route.method,
    url: route.url,
    headers: {
      authorization: "Bearer valid",
      ...(route.method === "GET" ? {} : { "content-type": "application/json" }),
    },
    ...(route.method === "GET"
      ? {}
      : { payload: JSON.stringify(route.body ?? { retainedCharges: [] }) }),
  });
}

/** Any other repository call is recorded and fails, so an allowed request ends after the check. */
// VAY-2618: the Calendar's rows for a member who may read the Calendar but not Rooms & Rates.
const calendarOnly: Actor = {
  roleKey: "hotel_custom",
  permissions: ["pms.dashboard.read", "pms.calendar.read", "pms.reservation.read"],
};
const suite = {
  roomTypeId: "84980000-0000-4000-8000-000000000011",
  version: "room-type-v3",
  name: "Garden Suite",
  description: "Two rooms facing the garden",
  category: "suite",
  occupancyLimits: { total: 3, adults: 2, children: 1 },
  attributes: { size: 42 },
  amenities: ["wifi"],
  media: [],
  baseRate: { amountDecimal: "184.50", currency: "EUR" },
  active: true,
  sortOrder: 0,
  ratePlans: [
    {
      ratePlanId: "84980000-0000-4000-8000-000000000012",
      pricingContractVersion: "pricing.v2",
      code: "FLEX",
      name: "Flexible",
      rateType: "flexible",
      mealPlan: "breakfast",
      baseRate: { amountDecimal: "199.00", currency: "EUR" },
      cancellationPolicySnapshot: { kind: "flexible", terms: { freeCancellationDeadlineDays: 7 } },
      active: true,
    },
  ],
  rateRulesSummary: {
    minStayNights: 2,
    maxStayNights: null,
    closedToArrival: false,
    closedToDeparture: false,
    activeRuleCount: 1,
  },
  roomCount: 2,
};
const suiteRoom = {
  roomId: "84980000-0000-4000-8000-000000000013",
  roomTypeId: suite.roomTypeId,
  roomNumber: "G1",
  floor: "0",
  status: "available",
  sortOrder: 0,
  metadata: {},
};
const calendarReads = {
  async listRoomTypesByPropertyId() {
    return { items: [suite], sourceFreshness: {} };
  },
  async listRoomsByPropertyId() {
    return { items: [suiteRoom], sourceFreshness: {} };
  },
};
/** Every key in a JSON value, however deep. */
function keysOf(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(keysOf);
  if (value === null || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, inner]) => [key, ...keysOf(inner)]);
}

function recordingStub<T>(calls: string[], overrides: Record<string, unknown> = {}): T {
  return new Proxy(overrides, {
    get(target, name) {
      if (name === "then") return undefined;
      if (name === "close") return async () => {};
      if (typeof name === "string" && name in target) return target[name];
      return async () => {
        calls.push(String(name));
        throw new Error(`stub ${String(name)}`);
      };
    },
  }) as T;
}

async function testApp(
  actor: Actor,
  state: { calls: string[]; contactReads?: boolean[] },
  scope: { assignedPropertyIds?: string[]; delegation?: "read" | "change" } = {},
  commandOverrides: Record<string, unknown> = {},
  readOverrides: Record<string, unknown> = {},
) {
  const app = Fastify({ logger: false });
  app.decorateRequest("authContext", null);
  app.addHook("onRequest", async (request) => {
    request.authContext = {
      actor: { internalUserId: actorId, status: "active" },
      selectedOrganization: { organizationId, kind: "hotel_group", status: "active" },
      membership: {
        membershipId: "84980000-0000-4000-8000-000000000006",
        roleKey: actor.roleKey,
        status: "active",
        permissions: [...actor.permissions],
        propertyAccess: {
          mode: scope.assignedPropertyIds ? "assigned" : "all",
          roleKey: actor.roleKey,
          accessOrigin: "agency",
          assignedPropertyIds: scope.assignedPropertyIds ?? [],
        },
      },
      entitlements: [
        {
          product: "pms",
          key: "property-management",
          status: "active",
          resource: { product: "pms", resourceType: "pms_property", resourceId: propertyId },
        },
        {
          product: "booking",
          key: "direct-booking-finance",
          status: "active",
          resource: { product: "pms", resourceType: "pms_property", resourceId: propertyId },
        },
      ],
      linkedResources: [propertyId, otherPropertyId].flatMap((resourceId) =>
        [
          ["pms", "pms_property"],
          ["hotel_catalog", "property"],
        ].map(([product, resourceType]) => ({
          product,
          resourceType,
          resourceId,
          relationship: "owner",
          status: "active",
        })),
      ),
      audit: { requestId: "request-1", source: "api", receivedAt: "2026-11-15T10:00:00.000Z" },
      ...(scope.delegation
        ? { delegation: { channel: "mcp", toolCallId: "call-1", access: scope.delegation } }
        : {}),
    } as unknown as RequestContext;
  });
  const guest = { displayName: "Ada", email: "ada@example.test", phone: "+43 1 234" };
  await app.register(registerPmsOperationsRoutes, {
    repository: recordingStub<PmsOperationsReadRepository>(state.calls, readOverrides),
    commandRepository: recordingStub<PmsOperationsCommandRepository>(state.calls, {
      ...commandOverrides,
      async executeOperationalStatusCommand(command: { commandId: string }) {
        return {
          ok: true,
          reservation: {
            guestBookingId: bookingId,
            primaryGuest: { ...guest, countryCode: "AT", specialRequests: null },
            payment: null,
          },
          commandMeta: { commandId: command.commandId },
        };
      },
    }),
    // VAY-2617: linked inventory writes are Rooms & Rates work.
    linkedInventoryGroupCommandRepository: recordingStub<PmsLinkedInventoryGroupCommandRepository>(
      state.calls,
    ),
    bookingGuestPiiPort: recordingStub<BookingGuestPiiPort>(state.calls, {
      async listGuestPiiForPmsOperations(input: { canReadGuestContact: boolean }) {
        state.contactReads?.push(input.canReadGuestContact);
        return { primaryGuest: null, additionalGuests: [] };
      },
    }),
    propertyAccessRepository: {
      async findMembershipPropertyScope() {
        return null;
      },
    },
  });
  return app;
}
