import { randomUUID } from "node:crypto";
import type { RequestContext } from "@vayada/backend-auth";
import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { createFixedChargePolicyStore } from "./fixedChargePolicyStore.js";
import {
  planPricingBulkChange,
  pricingBulkChangePlanSha256,
  type PricingBulkChangeRequest,
} from "./pricingBulkChange.js";
import { paymentRepublishFixture } from "./pricingPaymentRepublish.fixtures.js";
import { createReplacementPricingCommands } from "./replacementPricingCommands.js";
import { PricingStorageError } from "./replacementPricingStore.js";

const url = process.env["TEST_DATABASE_URL"];
const day = (from: string, days: number) =>
  new Date(Date.parse(`${from}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

// VAY-2526: a bulk price change publishes as a "Save prices" press would, only with exactly the
// prices the person saw, once, and an AI request stays on its property and inside its limits.
describe.skipIf(!url)("bulk price changes", () => {
  const pool = new pg.Pool({ connectionString: url, max: 6 });
  afterAll(() => pool.end());

  async function published() {
    if (!url || !/(^|[_-])test([_-]|$)/i.test(new URL(url).pathname.slice(1)))
      throw new Error("test database required");
    const f = await paymentRepublishFixture(pool, ["pay_at_property"]);
    expect(await (await f.save(0))()).toEqual({ revision: 1, replayed: false });
    return f;
  }
  type Fixture = Awaited<ReturnType<typeof published>>;

  /** The command a card would carry: planned from the basis read, as the person saw it. */
  async function asked(
    f: Fixture,
    nights = 2,
    commands: ReturnType<typeof createReplacementPricingCommands> = f.commands,
    chargesStatement = true,
    basisPoints = 1500,
  ) {
    const basis = (await commands.bulkChangeBasis(f.propertyId))!;
    const request: PricingBulkChangeRequest = {
      from: day(basis.today, 10),
      through: day(basis.today, 9 + nights),
      change: { kind: "percent", basisPoints },
      rounding: "whole",
    };
    const plan = planPricingBulkChange(basis.rooms, request, basis.today);
    if (!plan.ok) throw new Error(plan.problem);
    return {
      basis,
      request,
      plan: plan.plan,
      // VAY-2641: the card keeps the plan's fingerprint and counts, not every price.
      command: {
        requestId: randomUUID(),
        expectedRevision: basis.revision,
        request,
        planSha256: pricingBulkChangePlanSha256(plan.plan),
        priceCount: plan.plan.prices.length,
        minStayCount: plan.plan.minStay.length,
        chargesStatement,
      },
    };
  }
  const head = async (propertyId: string) =>
    (
      await pool.query("SELECT revision FROM pms.pricing_v2_heads WHERE property_id=$1", [
        propertyId,
      ])
    ).rows[0].revision as number;
  const refusal = (promise: Promise<unknown>) =>
    promise.then(
      () => null,
      (error: unknown) =>
        error instanceof PricingStorageError ? { code: error.code, reason: error.reason } : error,
    );

  it("publishes the change with the person's charges statement, once", async () => {
    const f = await published();
    const { basis, request, plan, command } = await asked(f);
    expect(basis).toMatchObject({ revision: 1, currency: "EUR", charges: "statement" });
    expect(plan.prices).toEqual([
      {
        roomTypeId: expect.any(String),
        offerId: "flex",
        date: request.from,
        fromMinor: "10000",
        toMinor: "11500",
      },
      {
        roomTypeId: expect.any(String),
        offerId: "flex",
        date: request.through,
        fromMinor: "10000",
        toMinor: "11500",
      },
    ]);
    expect(await f.commands.bulkChange(f.propertyId, command)).toEqual({
      revision: 2,
      replayed: false,
      prices: 2,
      minStay: 0,
    });
    // The same request again (a retry) publishes nothing new.
    expect(await f.commands.bulkChange(f.propertyId, command)).toMatchObject({
      revision: 2,
      replayed: true,
    });
    expect(await head(f.propertyId)).toBe(2);
    const configuration = (
      await pool.query(
        "SELECT configuration FROM pms.pricing_v2_rooms WHERE property_id=$1 AND revision=2",
        [f.propertyId],
      )
    ).rows[0].configuration;
    expect(configuration.offers[0].price.calendar.dates).toEqual([
      { date: request.from, price: { mode: "flat", amountMinor: "11500" } },
      { date: request.through, price: { mode: "flat", amountMinor: "11500" } },
    ]);
    const declared = (
      await pool.query(
        `SELECT actor_user_id, audit_metadata FROM platform.product_audit_events
        WHERE property_id=$1 AND action='pricing.v2.charges.confirmed' ORDER BY occurred_at`,
        [f.propertyId],
      )
    ).rows;
    // A person's own change is their Save prices press: no AI mark.
    expect(declared.map((row) => row.audit_metadata)).toEqual([{}, {}]);
    expect(declared[1].actor_user_id).toBe(f.actorUserId);
    expect(await f.served()).toMatchObject({ publication: { revision: 2 } });
  });

  it("publishes 90 nights in one go, from the plan's fingerprint (VAY-2641)", async () => {
    const f = await published();
    const { plan, command } = await asked(f, 90);
    expect(plan.prices).toHaveLength(90);
    expect(command).toMatchObject({ priceCount: 90, minStayCount: 0 });
    expect(await f.commands.bulkChange(f.propertyId, command)).toEqual({
      revision: 2,
      replayed: false,
      prices: 90,
      minStay: 0,
    });
    expect(await head(f.propertyId)).toBe(2);
    const configuration = (
      await pool.query(
        "SELECT configuration FROM pms.pricing_v2_rooms WHERE property_id=$1 AND revision=2",
        [f.propertyId],
      )
    ).rows[0].configuration;
    expect(configuration.offers[0].price.calendar.dates).toHaveLength(90);
  });

  it("refuses a change planned from other prices, or without the statement, and publishes nothing", async () => {
    const f = await published();
    const { plan, command } = await asked(f);
    // A card that showed other prices: their fingerprint differs.
    const moved = {
      ...command,
      planSha256: pricingBulkChangePlanSha256({
        ...plan,
        prices: [{ ...plan.prices[0]!, toMinor: "11600" }, plan.prices[1]!],
      }),
    };
    expect(await refusal(f.commands.bulkChange(f.propertyId, moved))).toEqual({
      code: "stale",
      reason: "prices_changed",
    });
    expect(
      await refusal(f.commands.bulkChange(f.propertyId, { ...command, chargesStatement: false })),
    ).toEqual({ code: "stale", reason: "charges_statement_needed" });
    // A retry key too long for its steps' keys is refused before anything is saved.
    expect(
      await refusal(
        f.commands.bulkChange(f.propertyId, { ...command, requestId: "k".repeat(191) }),
      ),
    ).toEqual({ code: "invalid", reason: undefined });
    expect(await head(f.propertyId)).toBe(1);
    // Someone saved prices after the card was written.
    await (
      await f.save(1, "12000")
    )();
    expect(await refusal(f.commands.bulkChange(f.propertyId, command))).toEqual({
      code: "stale",
      reason: "prices_changed",
    });
    expect(await head(f.propertyId)).toBe(2);
  });

  it("keeps the hotel's current fixed charge policy without asking for the statement", async () => {
    const f = await published();
    const scope = {
      propertyId: f.propertyId,
      organizationId: f.organizationId,
      actorUserId: f.actorUserId,
    };
    const saved = await createFixedChargePolicyStore(pool).save(f.context, scope, {
      requestId: randomUUID(),
      expectedRevision: null,
      policy: { version: "booking.fixed-charges.v1", currency: "EUR", charges: [] },
    });
    const policy = `booking.fixed-charge-policy.v1:${saved.revision}`;
    // The hotel's prices adopt the policy (revision 2).
    const current = (await f.commands.read(f.propertyId))!;
    const prepared = await f.commands.prepare(f.propertyId, {
      currency: "EUR",
      rooms: current.rooms.map((room) => ({ ...room, revision: 2 })),
    });
    const draftId = randomUUID();
    const snapshot = {
      ...prepared.snapshot,
      ownerReferences: { ...prepared.snapshot.ownerReferences, charges: policy },
    };
    await f.commands.saveDraft(f.propertyId, {
      draftId,
      expectedDraftRevision: 0,
      baseRevision: 1,
      sources: prepared.sources,
      snapshot,
    });
    await f.commands.publish(f.propertyId, {
      requestId: randomUUID(),
      expectedRevision: 1,
      sources: prepared.sources,
      snapshot,
      draft: { id: draftId, revision: 1 },
    });
    const { basis, command } = await asked(f, 2, f.commands, false);
    expect(basis).toMatchObject({ revision: 2, charges: "fixed_policy" });
    expect(await f.commands.bulkChange(f.propertyId, command)).toMatchObject({ revision: 3 });
    const references = (
      await pool.query(
        "SELECT owner_references->>'charges' AS charges FROM pms.pricing_v2_revisions WHERE property_id=$1 AND revision=3",
        [f.propertyId],
      )
    ).rows[0];
    expect(references.charges).toBe(policy);
  });

  it("holds an AI request to its property, its access and the AI's limits", async () => {
    const f = await published();
    const delegated = (access: "read" | "change", catalogPropertyId = f.propertyId) =>
      createReplacementPricingCommands(pool, {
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
            resourceId: catalogPropertyId,
            relationship: "owner",
            status: "active",
          },
        ],
        delegation: {
          channel: "mcp",
          connectionId: randomUUID(),
          toolCallId: randomUUID(),
          access,
        },
      } as RequestContext);

    // Another property in the delegation's list: this one can't even be read.
    expect(await refusal(delegated("change", randomUUID()).bulkChangeBasis(f.propertyId))).toEqual({
      code: "denied",
      reason: undefined,
    });
    // Read access: the basis reads, the change is refused before anything is saved.
    const reader = delegated("read");
    const { command } = await asked(f, 2, reader);
    expect(await refusal(reader.bulkChange(f.propertyId, command))).toEqual({
      code: "denied",
      reason: undefined,
    });
    // Change access: a move of 16% goes past an AI app's 15% (VAY-2641: 1,000 prices at once).
    const changer = delegated("change");
    const steep = await asked(f, 2, changer, true, 1600);
    expect(await refusal(changer.bulkChange(f.propertyId, steep.command))).toEqual({
      code: "outside_limits",
      reason: "AI can move a price by 15% at most. Make bigger changes in Rooms & Rates.",
    });
    expect(await head(f.propertyId)).toBe(1);
    // Inside the limits it publishes.
    expect(await changer.bulkChange(f.propertyId, command)).toMatchObject({
      revision: 2,
      replayed: false,
    });
    // The statement the person gave on the AI's card is marked as given there.
    const declared = await pool.query(
      `SELECT audit_metadata FROM platform.product_audit_events
      WHERE property_id=$1 AND action='pricing.v2.charges.confirmed' ORDER BY occurred_at`,
      [f.propertyId],
    );
    expect(declared.rows.map((row) => row.audit_metadata)).toEqual([
      {},
      { declaredVia: "ai_price_change" },
    ]);
  });
});
