import { randomUUID } from "node:crypto";
import type { RequestContext } from "@vayada/backend-auth";
import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { runFirstRunPricing } from "./hotelFirstRunPricing.js";
import type { HotelFirstRunActor } from "./hotelFirstRunSteps.js";
import { paymentRepublishFixture } from "./pricingPaymentRepublish.fixtures.js";
import { createReplacementPricingCommands } from "./replacementPricingCommands.js";
import { PricingStorageError } from "./replacementPricingStore.js";

const url = process.env["TEST_DATABASE_URL"];

// VAY-2728: a new hotel's first price for one room type, published as the first run publishes its
// placeholder; set again while it is the one set here; never over prices set up in Rooms & Rates;
// the placeholder never carried into a real publish; an AI request under the AI's ceiling.
describe.skipIf(!url)("first prices", () => {
  const pool = new pg.Pool({ connectionString: url, max: 6 });
  afterAll(() => pool.end());

  /** A hotel with its currency and one room type for two, nothing published. */
  async function hotel() {
    if (!url || !/(^|[_-])test([_-]|$)/i.test(new URL(url).pathname.slice(1)))
      throw new Error("test database required");
    const f = await paymentRepublishFixture(pool, ["pay_at_property"]);
    await pool.query(
      "INSERT INTO pms.property_pricing_settings(property_id,currency) VALUES($1,'EUR')",
      [f.propertyId],
    );
    await pool.query(
      `UPDATE pms.room_types SET occupancy_limits='{"total":2,"adults":2,"children":0}' WHERE property_id=$1`,
      [f.propertyId],
    );
    const roomTypeId = (
      await pool.query("SELECT id::text AS id FROM pms.room_types WHERE property_id=$1", [
        f.propertyId,
      ])
    ).rows[0].id as string;
    return { ...f, roomTypeId };
  }
  type Hotel = Awaited<ReturnType<typeof hotel>>;

  const set = (
    f: Hotel,
    expectedRevision: number,
    pricePerNight: string,
    freeCancellationDays: 1 | 3 | 7 | 14 = 7,
    roomTypeId = f.roomTypeId,
    commands = f.commands,
    requestId = randomUUID(),
  ) =>
    commands.firstPrices(f.propertyId, {
      requestId,
      expectedRevision,
      roomTypeId,
      pricePerNight,
      freeCancellationDays,
    });
  const refusal = (promise: Promise<unknown>) =>
    promise.then(
      () => null,
      (error: unknown) =>
        error instanceof PricingStorageError ? { code: error.code, reason: error.reason } : error,
    );

  it("sets a room type's first price, and sets it again while it is the one set here", async () => {
    const f = await hotel();
    expect(await f.commands.firstPricesBasis(f.propertyId)).toEqual({
      revision: 0,
      currency: "EUR",
      rooms: [{ roomTypeId: f.roomTypeId, state: "none" }],
    });
    const requestId = randomUUID();
    expect(await set(f, 0, "120.50", 7, f.roomTypeId, f.commands, requestId)).toEqual({
      revision: 1,
      replayed: false,
      roomTypeId: f.roomTypeId,
      currency: "EUR",
      pricePerNightMinor: "12050",
      freeCancellationDays: 7,
    });
    // The same request again: answered, not published twice.
    expect(await set(f, 0, "120.50", 7, f.roomTypeId, f.commands, requestId)).toMatchObject({
      revision: 1,
      replayed: true,
    });
    expect(await f.commands.firstPricesBasis(f.propertyId)).toEqual({
      revision: 1,
      currency: "EUR",
      rooms: [
        {
          roomTypeId: f.roomTypeId,
          state: "first_price",
          pricePerNightMinor: "12050",
          freeCancellationDays: 7,
        },
      ],
    });
    // Set again: the price and the cancellation choice replace the first ones.
    expect(await set(f, 1, "99", 3)).toMatchObject({ revision: 2, replayed: false });
    expect((await f.commands.firstPricesBasis(f.propertyId)).rooms).toEqual([
      {
        roomTypeId: f.roomTypeId,
        state: "first_price",
        pricePerNightMinor: "9900",
        freeCancellationDays: 3,
      },
    ]);
    // From a revision that is no longer published: refused.
    expect(await refusal(set(f, 1, "100"))).toEqual({ code: "stale", reason: "prices_changed" });
  });

  it("treats a person's own change of a first price as set up in Rooms & Rates", async () => {
    const f = await hotel();
    await set(f, 0, "120");
    // "Save prices" with only the price changed: the same shape, the same offer and terms.
    const current = (await f.commands.read(f.propertyId))!;
    const room = current.rooms[0]!;
    const offer = room.offers[0]!;
    const prepared = await f.commands.prepare(f.propertyId, {
      currency: "EUR",
      rooms: [
        {
          ...room,
          revision: 2,
          offers: [
            {
              ...offer,
              price: {
                kind: "independent",
                calendar: {
                  ...(offer.price as { calendar: object }).calendar,
                  base: { mode: "flat", amountMinor: "15000" },
                },
              },
            },
          ],
        },
      ],
    } as never);
    const draftId = randomUUID();
    await f.commands.saveDraft(f.propertyId, {
      draftId,
      expectedDraftRevision: 0,
      baseRevision: 1,
      ...prepared,
    });
    const review = (await f.commands.reviewCharges(f.propertyId, draftId))!;
    const declared = await f.commands.confirmCharges(f.propertyId, {
      draftId,
      expectedDraftRevision: review.revision,
      claimedFingerprint: review.fingerprint,
      declaration: review.declaration,
      requestId: randomUUID(),
    });
    const snapshot = {
      ...review.snapshot,
      ownerReferences: { ...review.snapshot.ownerReferences, charges: declared.id },
    };
    const revision = await f.commands.saveDraft(f.propertyId, {
      draftId,
      expectedDraftRevision: review.revision,
      baseRevision: 1,
      sources: review.sources,
      ...(review.effectiveSources ? { effectiveSources: review.effectiveSources } : {}),
      snapshot,
    });
    await f.commands.publish(f.propertyId, {
      requestId: randomUUID(),
      expectedRevision: 1,
      sources: review.sources,
      ...(review.effectiveSources ? { effectiveSources: review.effectiveSources } : {}),
      snapshot,
      draft: { id: draftId, revision },
    });
    expect((await f.commands.firstPricesBasis(f.propertyId)).rooms).toEqual([
      { roomTypeId: f.roomTypeId, state: "set_in_vayada" },
    ]);
    expect(await refusal(set(f, 2, "130"))).toEqual({ code: "invalid", reason: "set_in_vayada" });
  });

  it("never sets a price over prices set up in Rooms & Rates", async () => {
    const f = await hotel();
    await (
      await f.save(0)
    )();
    expect((await f.commands.firstPricesBasis(f.propertyId)).rooms).toEqual([
      { roomTypeId: f.roomTypeId, state: "set_in_vayada" },
    ]);
    expect(await refusal(set(f, 1, "120"))).toEqual({ code: "invalid", reason: "set_in_vayada" });
  });

  it("drops the first run's placeholder from the first real publish", async () => {
    const f = await hotel();
    const actor = { propertyId: f.propertyId } as HotelFirstRunActor;
    expect(
      await runFirstRunPricing({ pricing: f.commands }, actor, {
        roomTypeId: f.roomTypeId,
        capacity: { total: 2, adults: 2, children: 0 },
        currency: "EUR",
      }),
    ).toEqual({ ok: true, wrote: true });
    const added = randomUUID();
    await pool.query(
      `INSERT INTO pms.room_types(id,property_id,name,occupancy_limits)
      VALUES($1,$2,'Sea suite','{"total":3,"adults":3,"children":1}')`,
      [added, f.propertyId],
    );
    const basis = await f.commands.firstPricesBasis(f.propertyId);
    expect(basis.rooms).toEqual(
      [
        { roomTypeId: f.roomTypeId, state: "placeholder" },
        { roomTypeId: added, state: "none" },
      ].sort((a, b) => a.roomTypeId.localeCompare(b.roomTypeId)),
    );
    // A price for the added room: the placeholder room is left without one, so the booking page
    // still waits for its real price.
    expect(await set(f, basis.revision, "200", 14, added)).toMatchObject({ revision: 2 });
    const after = await f.commands.firstPricesBasis(f.propertyId);
    expect(after.rooms).toEqual(
      [
        { roomTypeId: f.roomTypeId, state: "none" },
        {
          roomTypeId: added,
          state: "first_price",
          pricePerNightMinor: "20000",
          freeCancellationDays: 14,
        },
      ].sort((a, b) => a.roomTypeId.localeCompare(b.roomTypeId)),
    );
    expect(await set(f, 2, "150")).toMatchObject({ revision: 3 });
    expect(
      (await f.commands.firstPricesBasis(f.propertyId)).rooms.map((room) => room.state),
    ).toEqual(["first_price", "first_price"]);
  });

  it("holds an AI request to the AI's ceiling and marks its charges declaration", async () => {
    const f = await hotel();
    const ai = createReplacementPricingCommands(pool, {
      ...f.context,
      membership: {
        ...f.context.membership,
        propertyAccess: {
          mode: "all",
          roleKey: f.context.membership.roleKey,
          accessOrigin: "agency",
          assignedPropertyIds: [],
        },
      },
      linkedResources: [
        ...f.context.linkedResources,
        {
          product: "hotel_catalog",
          resourceType: "property",
          resourceId: f.propertyId,
          relationship: "owner",
          status: "active",
        },
      ],
      delegation: {
        channel: "mcp",
        connectionId: randomUUID(),
        toolCallId: randomUUID(),
        access: "change",
      },
    } as RequestContext);
    expect(await refusal(set(f, 0, "1000.01", 7, f.roomTypeId, ai))).toEqual({
      code: "outside_limits",
      reason:
        "AI can set a price of at most 1000 EUR a night. The person sets higher prices in Rooms & Rates.",
    });
    expect(await set(f, 0, "1000", 7, f.roomTypeId, ai)).toMatchObject({ revision: 1 });
    const declared = await pool.query(
      `SELECT audit_metadata FROM platform.product_audit_events
      WHERE property_id=$1 AND action='pricing.v2.charges.confirmed'`,
      [f.propertyId],
    );
    expect(declared.rows.map((row) => row.audit_metadata)).toEqual([
      { declaredVia: "ai_price_change" },
    ]);
  });
});
