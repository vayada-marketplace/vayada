import Fastify from "fastify";
import type { RequestContext } from "@vayada/backend-auth";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  registerReplacementPricingRoutes,
  type ReplacementPricingRoutesOptions,
} from "./routes/replacementPricing.js";
import { PricingStorageError } from "./domains/replacementPricingStore.js";
import { buildApp, handleApiError } from "./app.js";
const id = "61000000-0000-4000-8000-000000000001",
  draftId = "61000000-0000-4000-8000-000000000002";
const resource = { product: "pms", resourceType: "pms_property", resourceId: id };
const context = {
  actor: { internalUserId: id },
  selectedOrganization: { organizationId: id, kind: "hotel_group" },
  membership: { permissions: ["pms.rooms_rates.read", "pms.rooms_rates.manage"] },
  linkedResources: [{ ...resource, relationship: "owner", status: "active" }],
  entitlements: [{ product: "pms", key: "property-management", status: "active", resource }],
} as RequestContext;
const snapshot = {
  currency: "EUR",
  ownerReferences: { finance: "evidence", charges: draftId },
  rooms: [
    {
      version: "pricing.v2",
      propertyId: id,
      roomTypeId: id,
      revision: 1,
      currency: "EUR",
      capacity: { total: 2, adults: 2, children: 0 },
      children: {
        adultFromAge: 12,
        bands: [{ fromAge: 0, throughAge: 11, nightlyMinor: "0", countsTowardCapacity: true }],
      },
      offers: [
        {
          id: "flex",
          termsRevision: draftId,
          meal: { kind: "room_only", charge: { kind: "room", amountMinor: "0" } },
          price: {
            kind: "independent",
            calendar: {
              base: { mode: "flat", amountMinor: "10000" },
              months: [],
              seasons: [],
              weekdays: [],
              dates: [],
            },
          },
          restrictions: {
            kind: "own",
            rules: {
              minArrivalNights: 1,
              maxStayNights: null,
              closedToArrival: false,
              closedToDeparture: false,
              stopSell: false,
            },
            seasons: [],
            dates: [],
          },
        },
      ],
    },
  ],
};
const sources = { room: "room", terms: "terms", finance: "finance" };
const publish = { expectedRevision: 0, sources, snapshot, draft: { id: draftId, revision: 2 } };
const bulkRequest = {
  from: "2026-12-20",
  through: "2026-12-21",
  change: { kind: "percent", basisPoints: 1500 },
  rounding: "whole",
};
// VAY-2641: the plan's fingerprint and counts, not every price.
const bulk = {
  ...bulkRequest,
  expectedRevision: 3,
  planSha256: "b".repeat(64),
  priceCount: 1,
  minStayCount: 0,
  chargesStatement: true,
};
const endpoints = [
  ["GET", "", undefined],
  ["GET", `/drafts/${draftId}`, undefined],
  ["POST", "/prepare", { currency: "EUR", rooms: snapshot.rooms }],
  ["PUT", `/drafts/${draftId}`, { expectedDraftRevision: 0, baseRevision: 0, sources, snapshot }],
  [
    "POST",
    "/charges",
    {
      draftId,
      expectedDraftRevision: 1,
      claimedFingerprint: "a".repeat(64),
      declaration: "all_mandatory_charges_included",
    },
  ],
  ["POST", "/publish", publish],
  ["GET", `/rooms/${id}/offers/flex/terms`, undefined],
  [
    "PUT",
    `/drafts/${draftId}/rooms/${id}/offers/flex/terms`,
    {
      baseRevision: 0,
      expectedRevision: null,
      cancellation: { kind: "non_refundable" },
      payment: { kind: "full" },
    },
  ],
  ["GET", `/drafts/${draftId}/charge-review`, undefined],
  ["GET", `/drafts/${draftId}/rooms/${id}/offers/flex/terms?revision=1`, undefined],
  ["GET", "/bulk-change", undefined],
  ["POST", "/bulk-change", bulk],
  // VAY-2641: the Undo of a bulk price change.
  ["POST", "/bulk-change/undo", { baseRevision: 3, changeRevision: 4, chargesStatement: false }],
] as const;
const BULK_POST = endpoints.length - 2;
const UNDO_POST = endpoints.length - 1;
const apps: ReturnType<typeof Fastify>[] = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});
async function fixture(
  auth: RequestContext | null = context,
  manualPayments?: ReplacementPricingRoutesOptions["manualPayments"],
  cardReadiness?: ReplacementPricingRoutesOptions["cardReadiness"],
  guestDisplayRate?: ReplacementPricingRoutesOptions["guestDisplayRate"],
  logs?: { text: string },
) {
  const app = Fastify(
    logs
      ? { logger: { level: "info", stream: { write: (chunk: string) => (logs.text += chunk) } } }
      : {},
  );
  apps.push(app);
  app.decorateRequest("authContext", null);
  app.addHook("onRequest", async (request) => {
    if (request.headers.authorization === "Bearer valid") request.authContext = auth;
  });
  const commands = {
    readTerms: vi.fn().mockResolvedValue({ revision: draftId }),
    readDraftTerms: vi.fn().mockResolvedValue({ revision: draftId }),
    stageTerms: vi.fn().mockResolvedValue({ revision: draftId }),
    reviewCharges: vi.fn().mockResolvedValue({ fingerprint: "a".repeat(64) }),
    read: vi.fn().mockResolvedValue(snapshot),
    readDraft: vi.fn().mockResolvedValue({ snapshot, revision: 2 }),
    prepare: vi.fn().mockResolvedValue({ snapshot, sources }),
    saveDraft: vi.fn().mockResolvedValue(1),
    confirmCharges: vi.fn().mockResolvedValue({ id: draftId }),
    publish: vi.fn().mockResolvedValue({ revision: 1, replayed: false }),
    authorizeRead: vi.fn().mockResolvedValue(true),
    bulkChangeBasis: vi.fn().mockResolvedValue({
      revision: 3,
      currency: "EUR",
      rooms: snapshot.rooms,
      today: "2026-12-06",
      charges: "statement",
    }),
    bulkChange: vi.fn().mockResolvedValue({ revision: 4, replayed: false, prices: 1, minStay: 0 }),
    bulkChangeUndo: vi.fn().mockResolvedValue({
      revision: 5,
      replayed: false,
      restored: 1,
      kept: 0,
      keptCells: [],
      currency: "EUR",
      scale: 2,
    }),
  };
  const factory = vi.fn(
    () => commands as unknown as ReturnType<ReplacementPricingRoutesOptions["commands"]>,
  );
  await app.register(registerReplacementPricingRoutes, {
    prefix: "/api/pms",
    commands: factory,
    ...(manualPayments ? { manualPayments } : {}),
    ...(cardReadiness ? { cardReadiness } : {}),
    ...(guestDisplayRate ? { guestDisplayRate } : {}),
  });
  return {
    app,
    commands,
    factory,
    inject: (
      index: number,
      body: unknown = endpoints[index][2],
      headers: Record<string, string> = {},
    ) =>
      app.inject({
        method: endpoints[index][0],
        url: `/api/pms/properties/${id}/pricing-v2${endpoints[index][1]}`,
        ...(body === undefined ? {} : { payload: body as object }),
        headers: { authorization: "Bearer valid", "idempotency-key": "request-1", ...headers },
      }),
  };
}
describe("replacement pricing HTTP boundary", () => {
  it("forwards authorized commands, preserves draft/idempotency binding and wraps draft revisions", async () => {
    const f = await fixture();
    for (let i = 0; i < endpoints.length; i++) expect((await f.inject(i)).statusCode).toBe(200);
    expect(f.factory).toHaveBeenCalledWith(context);
    expect(f.commands.publish).toHaveBeenCalledWith(id, { ...publish, requestId: "request-1" });
    expect(f.commands.confirmCharges).toHaveBeenCalledWith(id, {
      ...endpoints[4][2],
      requestId: "request-1",
    });
    expect((await f.inject(3)).json()).toEqual({ revision: 1 });
    f.commands.publish.mockResolvedValue({ revision: 1, replayed: true });
    expect((await f.inject(5)).json()).toEqual({ revision: 1, replayed: true });
  });
  it("tells the rate screens whether card and deposits can be offered (VAY-2205)", async () => {
    const get = (f: Awaited<ReturnType<typeof fixture>>) =>
      f.app.inject({
        method: "GET",
        url: `/api/pms/properties/${id}/pricing-v2/card-readiness`,
        headers: { authorization: "Bearer valid" },
      });
    const off = {
      card: { ready: false, reason: "switch_off", charge: "at_booking" },
      deposits: { ready: false },
    };
    expect((await get(await fixture())).json()).toEqual(off);
    const ready = {
      card: { ready: true, reason: null, charge: "on_accept" },
      deposits: { ready: false },
    } as const;
    const read = vi.fn().mockResolvedValue(ready);
    expect((await get(await fixture(context, undefined, { read }))).json()).toEqual(ready);
    expect(read).toHaveBeenCalledWith({ organizationId: id, propertyId: id });
    const reader = {
      ...context,
      membership: { ...context.membership, permissions: ["pms.rooms_rates.read"] },
    } as RequestContext;
    expect((await get(await fixture(reader, undefined, { read }))).statusCode).toBe(200);
    expect((await get(await fixture(null, undefined, { read }))).statusCode).toBe(401);
    const denied = await fixture(context, undefined, { read });
    denied.commands.authorizeRead.mockResolvedValue(false);
    read.mockClear();
    expect((await get(denied)).statusCode).toBe(403);
    expect(read).not.toHaveBeenCalled();
  });
  it("tells the Prices footer which currency guests see first, and says nothing without a rate (VAY-2390)", async () => {
    const get = (f: Awaited<ReturnType<typeof fixture>>) =>
      f.app.inject({
        method: "GET",
        url: `/api/pms/properties/${id}/pricing-v2/guest-display-rate`,
        headers: { authorization: "Bearer valid" },
      });
    expect((await get(await fixture())).json()).toEqual({ guestDisplay: null });
    const usd = { base: "EUR", currency: "USD", rate: 1.16 };
    const read = vi.fn().mockResolvedValue(usd);
    const reader = {
      ...context,
      membership: { ...context.membership, permissions: ["pms.rooms_rates.read"] },
    } as RequestContext;
    const shown = await get(await fixture(reader, undefined, undefined, { read }));
    expect(shown.statusCode).toBe(200);
    expect(shown.json()).toEqual({ guestDisplay: usd });
    expect(read).toHaveBeenCalledWith(id);
    // A read that fails hides the line rather than failing the Prices tab.
    read.mockRejectedValueOnce(new Error("database unavailable"));
    expect((await get(await fixture(context, undefined, undefined, { read }))).json()).toEqual({
      guestDisplay: null,
    });
    expect((await get(await fixture(null, undefined, undefined, { read }))).statusCode).toBe(401);
    const denied = await fixture(context, undefined, undefined, { read });
    denied.commands.authorizeRead.mockResolvedValue(false);
    read.mockClear();
    expect((await get(denied)).statusCode).toBe(403);
    expect(read).not.toHaveBeenCalled();
  });
  it("tells the rate pickers whether bank transfer and PayPal can be offered (VAY-2139)", async () => {
    const get = (f: Awaited<ReturnType<typeof fixture>>) =>
      f.app.inject({
        method: "GET",
        url: `/api/pms/properties/${id}/pricing-v2/payment-methods`,
        headers: { authorization: "Bearer valid" },
      });
    expect((await get(await fixture())).json()).toEqual({
      acceptanceEnabled: false,
      readyMethods: [],
    });
    const acceptedMethods = vi.fn().mockResolvedValue(["paypal"]);
    const on = await fixture(context, { acceptedMethods });
    expect((await get(on)).json()).toEqual({ acceptanceEnabled: true, readyMethods: ["paypal"] });
    expect(acceptedMethods).toHaveBeenCalledWith({ propertyId: id });
    // Reading rates is enough, like the rest of the Prices tab.
    const reader = {
      ...context,
      membership: { ...context.membership, permissions: ["pms.rooms_rates.read"] },
    } as RequestContext;
    expect((await get(await fixture(reader, { acceptedMethods }))).statusCode).toBe(200);
    expect((await get(await fixture(null, { acceptedMethods }))).statusCode).toBe(401);
    // Staff without access to this property in the database are refused before any read.
    const denied = await fixture(context, { acceptedMethods });
    denied.commands.authorizeRead.mockResolvedValue(false);
    acceptedMethods.mockClear();
    expect((await get(denied)).statusCode).toBe(403);
    expect(denied.commands.authorizeRead).toHaveBeenCalledWith(id);
    expect(acceptedMethods).not.toHaveBeenCalled();
  });
  it("rejects missing/invalid auth before malformed body parsing", async () => {
    const f = await fixture();
    for (const token of ["", "Bearer invalid"])
      for (let i = 0; i < endpoints.length; i++)
        expect((await f.inject(i, undefined, { authorization: token })).statusCode).toBe(401);
    expect(
      (
        await f.app.inject({
          method: "POST",
          url: `/api/pms/properties/${id}/pricing-v2/publish`,
          headers: { "content-type": "application/json" },
          payload: "{",
        })
      ).statusCode,
    ).toBe(401);
    expect(f.factory).not.toHaveBeenCalled();
  });
  it("denies missing permission, entitlement, inactive entitlement, missing link and wrong organization", async () => {
    for (const patch of [
      { membership: { permissions: [] } },
      { entitlements: [] },
      { entitlements: [{ ...context.entitlements[0], status: "suspended" }] },
      { linkedResources: [] },
      { selectedOrganization: { ...context.selectedOrganization, kind: "creator" } },
    ]) {
      const f = await fixture({ ...context, ...patch } as RequestContext);
      for (let i = 0; i < endpoints.length; i++) expect((await f.inject(i)).statusCode).toBe(403);
      expect(f.factory).not.toHaveBeenCalled();
    }
    const f = await fixture({
      ...context,
      membership: { ...context.membership!, permissions: ["pms.rooms_rates.read"] },
    });
    expect((await f.inject(0)).statusCode).toBe(200);
    expect((await f.inject(2)).statusCode).toBe(403);
  });
  it("rejects extra identity, malformed nested data, missing draft and missing/duplicate idempotency keys", async () => {
    const f = await fixture();
    for (const body of [
      { ...publish, actorUserId: id },
      { ...publish, requestId: "body-key" },
      { ...publish, draft: undefined },
      { ...publish, draft: { ...publish.draft, extra: true } },
      { ...publish, snapshot: null },
      { ...publish, sources: [] },
      { ...publish, sources: { ...sources, actorUserId: id } },
      { ...publish, sources: { room: "room" } },
      {
        ...publish,
        snapshot: {
          ...snapshot,
          ownerReferences: { ...snapshot.ownerReferences, actorUserId: id },
        },
      },
      { ...publish, snapshot: { ...snapshot, ownerReferences: { charges: draftId } } },
      { ...publish, expectedRevision: -1 },
      { ...publish, snapshot: { ...snapshot, rooms: [null] } },
    ])
      expect((await f.inject(5, body)).statusCode).toBe(400);
    for (const index of [4, 5, 7])
      expect(
        (await f.inject(index, endpoints[index][2], { "idempotency-key": "" })).statusCode,
      ).toBe(400);
    expect(
      (
        await f.app.inject({
          method: "POST",
          url: `/api/pms/properties/${id}/pricing-v2/publish`,
          payload: publish,
          headers: { authorization: "Bearer valid", "idempotency-key": ["a", "b"] },
        })
      ).statusCode,
    ).toBe(400);
    expect(f.commands.publish).not.toHaveBeenCalled();
  });
  it("rejects malformed offer policies and body identity before the Booking command", async () => {
    const f = await fixture(),
      valid = endpoints[7][2];
    for (const body of [
      { ...valid, actorUserId: id },
      { ...valid, roomTypeId: id },
      { ...valid, expectedRevision: 1 },
      { ...valid, payment: { kind: "deposit", basisPoints: 10001, balanceDaysBeforeArrival: 1 } },
      { ...valid, cancellation: { kind: "non_refundable", extra: true } },
    ])
      expect((await f.inject(7, body)).statusCode).toBe(400);
    expect(f.commands.stageTerms).not.toHaveBeenCalled();
    expect((await f.inject(7)).statusCode).toBe(200);
    expect(f.commands.stageTerms).toHaveBeenCalledWith(
      id,
      {
        requestId: "request-1",
        expectedRevision: null,
        terms: {
          roomTypeId: id,
          offerId: "flex",
          cancellation: valid.cancellation,
          payment: valid.payment,
        },
      },
      { draftId, baseRevision: 0 },
      false,
    );
    f.commands.reviewCharges.mockResolvedValue(null);
    expect((await f.inject(8)).statusCode).toBe(404);
    f.commands.reviewCharges.mockRejectedValue(new PricingStorageError("stale"));
    expect((await f.inject(8)).statusCode).toBe(409);
  });
  it("asks whether deposits are ready only for a deposit, and passes the answer on (VAY-2205)", async () => {
    const read = vi.fn().mockResolvedValue({
      card: { ready: true, reason: null, charge: "at_booking" },
      deposits: { ready: true },
    });
    const f = await fixture(context, undefined, { read }),
      valid = endpoints[7][2];
    expect((await f.inject(7)).statusCode).toBe(200);
    expect(read).not.toHaveBeenCalled();
    const deposit = {
      kind: "deposit",
      basisPoints: 3000,
      balanceDaysBeforeArrival: 0,
      acceptedMethods: ["card"],
    };
    expect((await f.inject(7, { ...valid, payment: deposit })).statusCode).toBe(200);
    expect(read).toHaveBeenCalledWith({ organizationId: id, propertyId: id });
    expect(f.commands.stageTerms).toHaveBeenLastCalledWith(
      id,
      expect.objectContaining({ terms: expect.objectContaining({ payment: deposit }) }),
      { draftId, baseRevision: 0 },
      true,
    );
  });

  it("no longer offers a price-source choice (VAY-2079)", async () => {
    const f = await fixture(),
      base = `/api/pms/properties/${id}/pricing-v2/authority`;
    for (const method of ["GET", "PUT"] as const)
      expect(
        (
          await f.app.inject({
            method,
            url: base,
            headers: { authorization: "Bearer valid", "idempotency-key": "request-1" },
            ...(method === "PUT"
              ? { payload: { expectedRevision: null, authority: "vayada" } }
              : {}),
          })
        ).statusCode,
      ).toBe(404);
  });
  it("retires immediate policy mutation and validates candidate binding and effective evidence", async () => {
    const f = await fixture(),
      base = `/api/pms/properties/${id}/pricing-v2`;
    expect(
      (
        await f.app.inject({
          method: "PUT",
          url: `${base}/rooms/${id}/offers/flex/terms`,
          headers: { authorization: "Bearer valid" },
          payload: endpoints[7][2],
        })
      ).statusCode,
    ).toBe(403);
    for (const baseRevision of [-1, null, 1.5, 2147483647])
      expect((await f.inject(7, { ...endpoints[7][2], baseRevision })).statusCode).toBe(400);
    for (const query of ["", "?revision=0", "?revision=1&revision=2", "?revision=1&extra=2"])
      expect(
        (
          await f.app.inject({
            url: `${base}/drafts/${draftId}/rooms/${id}/offers/flex/terms${query}`,
            headers: { authorization: "Bearer valid" },
          })
        ).statusCode,
      ).toBe(400);
    for (const effectiveSources of [null, {}, { ...sources, extra: true }])
      expect((await f.inject(5, { ...publish, effectiveSources })).statusCode).toBe(400);
    expect(f.commands.stageTerms).not.toHaveBeenCalled();
    expect(f.commands.readDraftTerms).not.toHaveBeenCalled();
    expect(f.commands.publish).not.toHaveBeenCalled();
  });
  it("records a charge declaration made by pressing Save prices, and nothing else", async () => {
    const f = await fixture();
    expect((await f.inject(4, { ...endpoints[4][2], declaredVia: "save_prices" })).statusCode).toBe(
      200,
    );
    expect(f.commands.confirmCharges).toHaveBeenLastCalledWith(id, {
      ...endpoints[4][2],
      declaredVia: "save_prices",
      requestId: "request-1",
    });
    // An AI change's declaration is made by the bulk change itself, never claimed over HTTP.
    for (const declaredVia of ["checkbox", null, "", "ai_price_change"])
      expect((await f.inject(4, { ...endpoints[4][2], declaredVia })).statusCode).toBe(400);
    expect(f.commands.confirmCharges).toHaveBeenCalledTimes(1);
  });
  it("forwards a bulk price change's Undo with its two revisions, and refuses anything else (VAY-2641)", async () => {
    const f = await fixture();
    const done = await f.inject(UNDO_POST);
    expect(done.statusCode).toBe(200);
    expect(done.json()).toEqual({
      revision: 5,
      replayed: false,
      restored: 1,
      kept: 0,
      keptCells: [],
      currency: "EUR",
      scale: 2,
    });
    expect(f.commands.bulkChangeUndo).toHaveBeenCalledWith(id, {
      requestId: "request-1",
      baseRevision: 3,
      changeRevision: 4,
      chargesStatement: false,
    });
    const undo = endpoints[UNDO_POST][2];
    for (const body of [
      { ...undo, extra: true },
      { ...undo, baseRevision: 0 },
      { ...undo, changeRevision: 3 },
      { ...undo, changeRevision: "4" },
      { ...undo, chargesStatement: undefined },
    ])
      expect((await f.inject(UNDO_POST, body)).statusCode, JSON.stringify(body)).toBe(400);
    expect(f.commands.bulkChangeUndo).toHaveBeenCalledTimes(1);
    // Reading rates is not enough to undo prices.
    const reader = await fixture({
      ...context,
      membership: { ...context.membership!, permissions: ["pms.rooms_rates.read"] },
    });
    expect((await reader.inject(UNDO_POST)).statusCode).toBe(403);
  });

  it("forwards a bulk price change with exactly the prices it shows, and refuses anything else (VAY-2526)", async () => {
    const f = await fixture();
    const basis = await f.inject(BULK_POST - 1);
    expect(basis.statusCode).toBe(200);
    expect(basis.json()).toMatchObject({ revision: 3, today: "2026-12-06", charges: "statement" });
    expect(f.commands.bulkChangeBasis).toHaveBeenCalledWith(id);
    const done = await f.inject(BULK_POST);
    expect(done.statusCode).toBe(200);
    expect(done.json()).toEqual({ revision: 4, replayed: false, prices: 1, minStay: 0 });
    expect(f.commands.bulkChange).toHaveBeenCalledWith(id, {
      requestId: "request-1",
      expectedRevision: 3,
      request: bulkRequest,
      planSha256: "b".repeat(64),
      priceCount: 1,
      minStayCount: 0,
      chargesStatement: true,
    });
    for (const body of [
      { ...bulk, actorUserId: id },
      { ...bulk, chargesStatement: undefined },
      { ...bulk, chargesStatement: "yes" },
      { ...bulk, expectedRevision: 0 },
      { ...bulk, planSha256: undefined },
      { ...bulk, planSha256: "B".repeat(64) },
      { ...bulk, planSha256: "b".repeat(63) },
      { ...bulk, priceCount: -1 },
      { ...bulk, priceCount: 5001 },
      { ...bulk, minStayCount: 1.5 },
      // The old form, every price, is no longer taken.
      { ...bulk, prices: [] },
      { ...bulk, from: "2026-12-22" },
      { ...bulk, change: { kind: "percent", basisPoints: "15" } },
      { ...bulk, weekdays: [8] },
    ])
      expect((await f.inject(BULK_POST, body)).statusCode, JSON.stringify(body)).toBe(400);
    expect((await f.inject(BULK_POST, bulk, { "idempotency-key": "" })).statusCode).toBe(400);
    expect(f.commands.bulkChange).toHaveBeenCalledTimes(1);
    // Reading rates is enough for the basis, not for the change.
    const reader = await fixture({
      ...context,
      membership: { ...context.membership!, permissions: ["pms.rooms_rates.read"] },
    });
    expect((await reader.inject(BULK_POST - 1)).statusCode).toBe(200);
    expect((await reader.inject(BULK_POST)).statusCode).toBe(403);
    // Past the AI's limits: 400 with the words the AI gets; a change since the card: 409.
    const words = "AI can move a price by 15% at most. Make bigger changes in Rooms & Rates.";
    f.commands.bulkChange.mockRejectedValueOnce(new PricingStorageError("outside_limits", words));
    const limited = await f.inject(BULK_POST);
    expect(limited.statusCode).toBe(400);
    expect(limited.json()).toEqual({ code: "outside_limits", reason: words });
    f.commands.bulkChange.mockRejectedValueOnce(new PricingStorageError("stale", "prices_changed"));
    const moved = await f.inject(BULK_POST);
    expect(moved.statusCode).toBe(409);
    expect(moved.json()).toEqual({ code: "stale", reason: "prices_changed" });
    f.commands.bulkChangeBasis.mockResolvedValueOnce(null);
    expect((await f.inject(BULK_POST - 1)).statusCode).toBe(404);
  });
  it("maps domain failures and sanitizes unexpected failures", async () => {
    const f = await fixture();
    for (const [code, status] of [
      ["invalid", 400],
      ["denied", 403],
      ["stale", 409],
      ["idempotency_conflict", 409],
      ["currency_conversion_required", 409],
      // VAY-2280: its own code, so the PMS can say why (not "prices changed").
      ["non_refundable_pay_at_property", 400],
      // VAY-2205: "Paid when booking" rules, named so the PMS can say which.
      ["payment_methods_required", 400],
      ["deposit_card_only", 400],
      ["deposit_rest_at_property", 400],
      ["deposit_below_full_stay", 400],
      ["deposits_unavailable", 400],
    ] as const) {
      f.commands.publish.mockRejectedValue(new PricingStorageError(code));
      const response = await f.inject(5);
      expect(response.statusCode).toBe(status);
      expect(response.json()).toEqual({ code });
    }
    f.commands.prepare.mockRejectedValue(new PricingStorageError("denied", "payments_disabled"));
    const denied = await f.inject(2);
    expect(denied.statusCode).toBe(403);
    expect(denied.json()).toEqual({ code: "denied", reason: "payments_disabled" });
    f.commands.publish.mockRejectedValue(new Error("secret database detail"));
    const response = await f.inject(5);
    expect(response.statusCode).toBe(503);
    expect(response.body).not.toContain("secret");
    f.commands.read.mockResolvedValue(null);
    expect((await f.inject(0)).statusCode).toBe(404);
  });
  it("logs every refused or failed pricing request with its step, code and reason (VAY-2471)", async () => {
    const logs = { text: "" },
      f = await fixture(context, undefined, undefined, undefined, logs);
    f.commands.prepare.mockRejectedValueOnce(new PricingStorageError("stale", "room_unavailable"));
    const stale = await f.inject(2);
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toEqual({ code: "stale", reason: "room_unavailable" });
    f.commands.publish.mockRejectedValueOnce(new Error("secret database detail"));
    const failed = await f.inject(5);
    expect(failed.statusCode).toBe(503);
    expect(failed.body).not.toContain("secret");
    const readOnly = await fixture(
      { ...context, membership: { ...context.membership!, permissions: ["pms.rooms_rates.read"] } },
      undefined,
      undefined,
      undefined,
      logs,
    );
    expect((await readOnly.inject(2)).statusCode).toBe(403);
    expect((await f.inject(0)).statusCode).toBe(200);
    const lines = logs.text
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter((line) => String(line["msg"]).startsWith("pricing request"))
      .map(({ level, msg, pricingStep, propertyId, code, reason, err }) => ({
        level,
        msg,
        pricingStep,
        propertyId,
        code,
        reason,
        logged: err !== undefined,
      }));
    expect(lines).toEqual([
      {
        level: 40,
        msg: "pricing request refused",
        pricingStep: "POST pricing-v2/prepare",
        propertyId: id,
        code: "stale",
        reason: "room_unavailable",
        logged: false,
      },
      {
        level: 50,
        msg: "pricing request failed",
        pricingStep: "POST pricing-v2/publish",
        propertyId: id,
        logged: true,
      },
      {
        level: 40,
        msg: "pricing request refused",
        pricingStep: "POST pricing-v2/prepare",
        propertyId: id,
        code: "forbidden",
        logged: false,
      },
    ]);
  });
  it("reads the Prices page with the lock-free commands, and answers a lock wait with busy_try_again (VAY-2732)", async () => {
    const logs = { text: "" },
      app = Fastify({
        logger: { level: "info", stream: { write: (chunk: string) => (logs.text += chunk) } },
      });
    apps.push(app);
    app.setErrorHandler(handleApiError);
    app.decorateRequest("authContext", null);
    app.addHook("onRequest", async (request) => {
      request.authContext = context;
    });
    const published = { publishedRevision: 1, rates: [], methods: [], cardChosen: false };
    const locking = {
        read: vi.fn().mockResolvedValue(snapshot),
        readDraft: vi.fn().mockResolvedValue({ snapshot, revision: 2 }),
        publishedRatePayments: vi.fn().mockResolvedValue(published),
        authorizeRead: vi.fn().mockResolvedValue(true),
      },
      lockFree = {
        read: vi.fn().mockResolvedValue(snapshot),
        readDraft: vi.fn(),
        publishedRatePayments: vi.fn().mockResolvedValue(published),
        authorizeRead: vi.fn().mockResolvedValue(true),
      };
    type Commands = ReturnType<ReplacementPricingRoutesOptions["commands"]>;
    await app.register(registerReplacementPricingRoutes, {
      prefix: "/api/pms",
      commands: () => locking as unknown as Commands,
      readCommands: () => lockFree as unknown as Commands,
    });
    const get = (path: string) =>
      app.inject({ url: `/api/pms/properties/${id}/pricing-v2${path}` });
    expect((await get("")).statusCode).toBe(200);
    expect((await get("/not-selling")).statusCode).toBe(200);
    for (const path of ["/payment-methods", "/card-readiness", "/guest-display-rate"])
      expect((await get(path)).statusCode).toBe(200);
    expect((await get(`/drafts/${draftId}`)).statusCode).toBe(200);
    expect(lockFree.read).toHaveBeenCalledWith(id);
    expect(lockFree.authorizeRead).toHaveBeenCalledTimes(3);
    expect(locking.authorizeRead).not.toHaveBeenCalled();
    expect(lockFree.publishedRatePayments).toHaveBeenCalledWith(id);
    expect(locking.read).not.toHaveBeenCalled();
    expect(locking.publishedRatePayments).not.toHaveBeenCalled();
    // Drafts and saves keep the locking commands.
    expect(locking.readDraft).toHaveBeenCalledWith(id, draftId);
    expect(lockFree.readDraft).not.toHaveBeenCalled();

    // 2026-12-20: a lock wait that gave up was a level-50 "pricing_unavailable"; now it's "busy, try again",
    // still a 503, which the PMS retries keeping the edits (it takes a 409 as "prices changed").
    const lockTimeout = Object.assign(new Error("canceling statement due to lock timeout"), {
      code: "55P03",
    });
    lockFree.read.mockRejectedValueOnce(lockTimeout);
    locking.readDraft.mockRejectedValueOnce(lockTimeout);
    for (const path of ["", `/drafts/${draftId}`]) {
      const busy = await get(path);
      expect(busy.statusCode).toBe(503);
      expect(busy.headers["retry-after"]).toBe("3");
      expect(busy.json()).toEqual({ code: "busy_try_again" });
    }
    expect(logs.text).not.toContain("pricing request failed");
    // Counted with the refused requests, with its step (VAY-2471).
    const busyLines = logs.text
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter((line) => line["code"] === "busy_try_again")
      .map(({ level, msg, pricingStep }) => ({ level, msg, pricingStep }));
    expect(busyLines).toEqual([
      { level: 40, msg: "pricing request refused", pricingStep: "GET pricing-v2" },
      { level: 40, msg: "pricing request refused", pricingStep: "GET pricing-v2/drafts/:draftId" },
    ]);
  });
  it("registers the protected API only when its runtime is supplied", async () => {
    const disabled = buildApp({ logger: false });
    apps.push(disabled);
    expect(
      (await disabled.inject({ url: `/api/pms/properties/${id}/pricing-v2` })).statusCode,
    ).toBe(404);
    const enabled = buildApp({ logger: false, replacementPricing: { commands: vi.fn() } });
    apps.push(enabled);
    expect((await enabled.inject({ url: `/api/pms/properties/${id}/pricing-v2` })).statusCode).toBe(
      401,
    );
  });
});
