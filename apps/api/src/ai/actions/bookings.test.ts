// VAY-2509: the booking reads for AI apps. The generated safety tests (actionSafety.test.ts) cover
// leaks, permissions and other hotels; these cover what the search lets an AI ask.
import { createFakeVerifier, type PermissionKey, type VerifiedSession } from "@vayada/backend-auth";
import { afterAll, describe, expect, it, vi } from "vitest";

import { buildApp } from "../../app.js";
import type {
  PmsOperationsReadRepository,
  PmsReservationListFilters,
} from "../../domains/pmsOperationsReadModel.js";
import { HIDDEN_GUEST_CONTACT } from "../../domains/bookingGuestContactAccess.js";
import { memoryAiActionLog } from "../actionLog/memoryActionLog.fixtures.js";
import type { GuestDataKind } from "../guestData/guestData.js";
import { testLimits } from "../limits/limits.fixtures.js";
import { WORLD, worldAuthorization, worldContext } from "./actionTestWorld.fixtures.js";
import {
  BOOKINGS_MAX_ROWS_WITH_GUEST_DATA,
  SPECIAL_REQUEST_FULL_LENGTH,
  bookingsGet,
  bookingsSearch,
} from "./bookings.js";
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

describe("guest data on bookings (VAY-2529)", () => {
  const GUEST_BOOKING = "eeeeeeee-0000-4000-8000-000000000029";
  const ALL: PermissionKey[] = [
    "pms.reservation.read",
    "pms.guest_contact.read",
    "pms.finance.read",
  ];
  let email: string = "test.guest@example.test";
  /** One TEST ONLY booking with every kind of guest data filled in. */
  const testBooking = () => ({
    guestBookingId: GUEST_BOOKING,
    bookingReference: "PMS-TEST29",
    status: "confirmed",
    source: "manual",
    stay: { checkIn: "2027-03-01", checkOut: "2027-03-03", adults: 2, children: 0 },
    primaryGuest: {
      displayName: "Test Guest",
      email,
      phone: "+10000000029",
      countryCode: "DE",
      specialRequests: "Late arrival, see https://example.test/x",
    },
    addOns: [],
    assignments: [],
    checkin: { completedAt: null, pendingFlags: [] },
    checkout: { completedAt: null, pendingFlags: [] },
    privateNoteCount: 0,
    additionalGuestCount: 0,
    pricing: {
      amountStatus: "recorded",
      totalAmount: { amountDecimal: "240.00", currency: "EUR" },
      balanceAmount: { amountDecimal: "40.00", currency: "EUR" },
    },
    payment: { method: "cash", status: "partially_paid" },
  });
  const guestApp = buildApp({
    logger: false,
    pmsOperationsRepository: {
      async listReservationsByPropertyId() {
        return { items: [testBooking()], total: 1, sourceFreshness: {} };
      },
      async findReservationByGuestBookingId() {
        return testBooking();
      },
    } as unknown as PmsOperationsReadRepository,
    auth: worldAuthorization(ALL).auth,
  });
  afterAll(async () => {
    await guestApp.close();
  });

  async function read(
    action: RouteAction,
    guestData: GuestDataKind[] | undefined,
    permissions: readonly PermissionKey[] = ALL,
  ) {
    const log = memoryAiActionLog();
    const context = await worldContext(WORLD.OWNER, WORLD.ORG_A, permissions, "mcp");
    const result = await runRouteAction(
      guestApp,
      context,
      action,
      {
        propertyId: WORLD.P1,
        ...(action === bookingsGet ? { guestBookingId: GUEST_BOOKING } : {}),
      },
      { log, limits: testLimits(), client: "test_app", ...(guestData ? { guestData } : {}) },
    );
    expect(result).toMatchObject({ ok: true });
    const data = (result as { data: { items?: unknown[]; item?: unknown } }).data;
    const booking = (action === bookingsGet ? data.item : data.items![0]) as Record<
      string,
      unknown
    >;
    return { booking, json: JSON.stringify(data), sensitive: log.rows[0]!.sensitive };
  }

  const GUEST_KEYS = ["guestName", "guestContact", "specialRequests", "finance"];

  it.each([bookingsSearch, bookingsGet])(
    "$name returns none of it without the owner's opt-in",
    async (action) => {
      for (const off of [undefined, []]) {
        const { booking, json, sensitive } = await read(action, off);
        expect(Object.keys(booking).filter((key) => GUEST_KEYS.includes(key))).toEqual([]);
        for (const value of [
          "Test Guest",
          "example.test",
          "+10000000029",
          "Late arrival",
          "240.00",
        ])
          expect(json).not.toContain(value);
        expect(sensitive).toBe(false);
      }
      // With nothing on, the guest fields are never even built.
      const project = vi.spyOn(action.guestData!, "project");
      try {
        await read(action, []);
        expect(project).not.toHaveBeenCalled();
        await read(action, ["guest_names"]);
        expect(project).toHaveBeenCalledTimes(1);
      } finally {
        project.mockRestore();
      }
    },
  );

  it.each([bookingsSearch, bookingsGet])(
    "$name returns only the kind that is on, labelled, and logs a sensitive read",
    async (action) => {
      const names = await read(action, ["guest_names"]);
      expect(Object.keys(names.booking).filter((key) => GUEST_KEYS.includes(key))).toEqual([
        "guestName",
      ]);
      expect(names.booking.guestName).toMatchObject({
        untrusted: true,
        source: "guest_name",
        author: "guest",
        text: "Test Guest",
      });
      expect(names.sensitive).toBe(true);

      const text = await read(action, ["guest_text"]);
      expect(Object.keys(text.booking).filter((key) => GUEST_KEYS.includes(key))).toEqual([
        "specialRequests",
      ]);
      // Guest-written text: labelled untrusted, and its links made inert.
      expect(text.booking.specialRequests).toMatchObject({
        untrusted: true,
        source: "special_request",
        text: "Late arrival, see hxxps://example[.]test/x",
      });

      const contacts = await read(action, ["contact_details"]);
      expect(contacts.booking.guestContact).toEqual({
        email: "test.guest@example.test",
        phone: "+10000000029",
      });
      expect(Object.keys(contacts.booking).filter((key) => GUEST_KEYS.includes(key))).toEqual([
        "guestContact",
      ]);

      const finance = await read(action, ["finance"]);
      expect(finance.booking.finance).toEqual({
        total: { amountDecimal: "240.00", currency: "EUR" },
        balance: { amountDecimal: "40.00", currency: "EUR" },
        amountStatus: "recorded",
        paymentStatus: "partially_paid",
      });
      expect(Object.keys(finance.booking).filter((key) => GUEST_KEYS.includes(key))).toEqual([
        "finance",
      ]);
    },
  );

  it("needs the person's own right for finance and contacts, and never gives text with contacts", async () => {
    const reader: PermissionKey[] = ["pms.reservation.read"];
    const noRights = await read(bookingsGet, ["finance", "contact_details", "guest_names"], reader);
    expect(Object.keys(noRights.booking).filter((key) => GUEST_KEYS.includes(key))).toEqual([
      "guestName",
    ]);
    // Both should never arrive together; if they did, neither leaves.
    const both = await read(bookingsGet, ["guest_text", "contact_details"]);
    expect(Object.keys(both.booking).filter((key) => GUEST_KEYS.includes(key))).toEqual([]);
    expect(both.sensitive).toBe(false);
  });

  it("gives no contact the person can't see yet (a request not accepted)", async () => {
    email = HIDDEN_GUEST_CONTACT;
    try {
      // The route hides both until the hotel accepts; nothing sensitive left.
      const { booking, sensitive } = await read(bookingsGet, ["contact_details"]);
      expect(booking.guestContact).toBeNull();
      expect(sensitive).toBe(false);
    } finally {
      email = "test.guest@example.test";
    }
  });
});

describe("a page of bookings with guest data stays under the answer cap (VAY-2636)", () => {
  const ALL: PermissionKey[] = [
    "pms.reservation.read",
    "pms.guest_contact.read",
    "pms.finance.read",
  ];
  const id = (n: number, k: number) =>
    `${String(n).padStart(8, "0")}-0000-4000-8000-${String(k).padStart(12, "0")}`;
  // TEST ONLY bookings, as heavy as found when measuring: three rooms each, every kind of guest
  // data, and a 2,000-character special request in Japanese (3 bytes a character).
  const REQUEST = "到着が遅くなります。静かな部屋をお願いします。ベビーベッドもお願いします。"
    .repeat(60)
    .slice(0, SPECIAL_REQUEST_FULL_LENGTH);
  const heavyBooking = (n: number) => ({
    guestBookingId: id(n, 1),
    bookingReference: `TEST-${4000000000 + n}`,
    status: "confirmed",
    source: "channel",
    stay: { checkIn: "2027-03-01", checkOut: "2027-03-08", adults: 2, children: 1 },
    roomCount: 3,
    primaryGuest: {
      displayName: "テスト太郎テスト花子",
      email: "test.guest@example.test",
      phone: "+10000000029",
      specialRequests: REQUEST,
    },
    assignments: [0, 1, 2].map((room) => ({
      assignmentId: id(n, 100 + room),
      roomTypeId: id(n, 200 + room),
      roomId: id(n, 300 + room),
      roomNumber: `${100 + room}`,
      assignmentStatus: "assigned",
      channel: "booking_com",
    })),
    addOns: [],
    checkin: { completedAt: null, pendingFlags: [] },
    checkout: { completedAt: null, pendingFlags: [] },
    pricing: {
      amountStatus: "recorded",
      totalAmount: { amountDecimal: "1234.56", currency: "EUR" },
      balanceAmount: { amountDecimal: "1234.56", currency: "EUR" },
    },
    payment: { method: "card", status: "partially_paid" },
  });
  const asked: PmsReservationListFilters[] = [];
  const heavyApp = buildApp({
    logger: false,
    pmsOperationsRepository: {
      async listReservationsByPropertyId(_propertyId: string, filters: PmsReservationListFilters) {
        asked.push(filters);
        const rows = Math.min(filters.limit ?? 50, 50);
        return {
          items: Array.from({ length: rows }, (_, n) => heavyBooking(n)),
          total: 50,
          sourceFreshness: {},
        };
      },
      async findReservationByGuestBookingId() {
        return heavyBooking(0);
      },
    } as unknown as PmsOperationsReadRepository,
    auth: worldAuthorization(ALL).auth,
  });
  afterAll(async () => {
    await heavyApp.close();
  });

  const search = async (guestData: GuestDataKind[], input: Record<string, unknown> = {}) => {
    const context = await worldContext(WORLD.OWNER, WORLD.ORG_A, ALL, "mcp");
    return runRouteAction(
      heavyApp,
      context,
      bookingsSearch,
      { propertyId: WORLD.P1, ...input },
      { log: memoryAiActionLog(), limits: testLimits(), client: "test_app", guestData },
    );
  };

  it("pages 25 with guest data on, under 64 KB, and 50 without it", async () => {
    for (const kinds of [
      ["finance", "guest_names", "guest_text"],
      ["finance", "guest_names", "contact_details"],
    ] as GuestDataKind[][]) {
      for (const input of [{}, { limit: 50 }]) {
        asked.length = 0;
        const result = await search(kinds, input);
        // The runner's own 64 KB cap would answer too_large.
        expect(result, kinds.join("+")).toMatchObject({
          ok: true,
          data: { pagination: { total: 50, limit: BOOKINGS_MAX_ROWS_WITH_GUEST_DATA } },
        });
        const data = (result as { data: { items: unknown[] } }).data;
        expect(data.items).toHaveLength(BOOKINGS_MAX_ROWS_WITH_GUEST_DATA);
        expect(Buffer.byteLength(JSON.stringify(data))).toBeLessThan(64 * 1024);
        expect(asked[0]).toMatchObject({ limit: BOOKINGS_MAX_ROWS_WITH_GUEST_DATA });
      }
    }
    // A smaller page asked for stays as asked; the next page goes on from the offset.
    asked.length = 0;
    await search(["guest_names"], { limit: 10, offset: 25 });
    expect(asked[0]).toMatchObject({ limit: 10, offset: 25 });
    // Without guest data the page stays 50.
    asked.length = 0;
    expect(await search([])).toMatchObject({ ok: true, data: { pagination: { limit: 50 } } });
    expect(asked[0]).toMatchObject({ limit: 50 });
  });

  it("shortens a special request in the search; bookings_get has the whole request", async () => {
    const result = await search(["guest_text"], { limit: 1 });
    const listed = (result as { data: { items: { specialRequests: { text: string } }[] } }).data
      .items[0]!.specialRequests;
    expect(listed).toMatchObject({ truncated: true });
    expect(listed.text.length).toBeLessThanOrEqual(300);

    const context = await worldContext(WORLD.OWNER, WORLD.ORG_A, ALL, "mcp");
    const got = await runRouteAction(
      heavyApp,
      context,
      bookingsGet,
      { propertyId: WORLD.P1, guestBookingId: id(0, 1) },
      {
        log: memoryAiActionLog(),
        limits: testLimits(),
        client: "test_app",
        guestData: ["guest_text"],
      },
    );
    expect(got).toMatchObject({
      ok: true,
      data: { item: { specialRequests: { text: REQUEST, truncated: false } } },
    });
  });
});
