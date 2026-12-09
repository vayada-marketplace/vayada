import { randomUUID } from "node:crypto";
import type { PricingConfiguration } from "@vayada/domain-pms";
import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { createFixedChargePolicyStore } from "./fixedChargePolicyStore.js";
import {
  planPricingBulkChange,
  pricingBulkChangePlanSha256,
  type PricingBulkChangeRequest,
} from "./pricingBulkChange.js";
import { paymentRepublishFixture } from "./pricingPaymentRepublish.fixtures.js";
import { PricingStorageError } from "./replacementPricingStore.js";

const url = process.env["TEST_DATABASE_URL"];
const day = (from: string, days: number) =>
  new Date(Date.parse(`${from}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

// VAY-2641: the Undo of a bulk price change puts back exactly the prices the change set, only
// where they are still as it left them, and publishes once; nothing at all when none can be.
describe.skipIf(!url)("the Undo of a bulk price change", () => {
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

  /** Publishes these rooms over `expectedRevision`, keeping its charges reference. */
  async function publishRooms(
    f: Fixture,
    expectedRevision: number,
    rooms: readonly PricingConfiguration[],
    charges: string,
  ) {
    const prepared = await f.commands.prepare(f.propertyId, {
      currency: "EUR",
      rooms: rooms.map((room) => ({ ...room, revision: expectedRevision + 1 })),
    });
    const draftId = randomUUID();
    const snapshot = {
      ...prepared.snapshot,
      ownerReferences: { ...prepared.snapshot.ownerReferences, charges },
    };
    await f.commands.saveDraft(f.propertyId, {
      draftId,
      expectedDraftRevision: 0,
      baseRevision: expectedRevision,
      sources: prepared.sources,
      snapshot,
    });
    return f.commands.publish(f.propertyId, {
      requestId: randomUUID(),
      expectedRevision,
      sources: prepared.sources,
      snapshot,
      draft: { id: draftId, revision: 1 },
    });
  }

  /** The hotel's prices adopt its fixed charge policy (revision 2): no statement per save. */
  async function withFixedPolicy(f: Fixture) {
    const saved = await createFixedChargePolicyStore(pool).save(
      f.context,
      { propertyId: f.propertyId, organizationId: f.organizationId, actorUserId: f.actorUserId },
      {
        requestId: randomUUID(),
        expectedRevision: null,
        policy: { version: "booking.fixed-charges.v1", currency: "EUR", charges: [] },
      },
    );
    const policy = `booking.fixed-charge-policy.v1:${saved.revision}`;
    const current = (await f.commands.read(f.propertyId))!;
    expect(await publishRooms(f, 1, current.rooms, policy)).toMatchObject({ revision: 2 });
    return policy;
  }

  /** An AI bulk price change of `nights` nights, published: its base and its own revision. */
  async function changed(f: Fixture, nights: number, chargesStatement: boolean) {
    const basis = (await f.commands.bulkChangeBasis(f.propertyId))!;
    const request: PricingBulkChangeRequest = {
      from: day(basis.today, 10),
      through: day(basis.today, 9 + nights),
      change: { kind: "percent", basisPoints: 1000 },
      rounding: "whole",
    };
    const planned = planPricingBulkChange(basis.rooms, request, basis.today);
    if (!planned.ok) throw new Error(planned.problem);
    const done = await f.commands.bulkChange(f.propertyId, {
      requestId: randomUUID(),
      expectedRevision: basis.revision,
      request,
      planSha256: pricingBulkChangePlanSha256(planned.plan),
      priceCount: planned.plan.prices.length,
      minStayCount: planned.plan.minStay.length,
      chargesStatement,
    });
    return { baseRevision: basis.revision, changeRevision: done.revision, request };
  }

  const roomsAt = async (propertyId: string, revision: number) =>
    (
      await pool.query<{ configuration: PricingConfiguration }>(
        "SELECT configuration FROM pms.pricing_v2_rooms WHERE property_id=$1 AND revision=$2",
        [propertyId, revision],
      )
    ).rows.map((row) => row.configuration);
  const ownPrices = (rooms: readonly PricingConfiguration[]) =>
    (
      rooms[0]!.offers[0]!.price as unknown as {
        calendar: { dates: { date: string; price: unknown }[] };
      }
    ).calendar.dates;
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

  it("puts back every price the change set as one new revision, once", async () => {
    const f = await published();
    await withFixedPolicy(f);
    const { baseRevision, changeRevision } = await changed(f, 10, false);
    expect([baseRevision, changeRevision]).toEqual([2, 3]);
    expect(ownPrices(await roomsAt(f.propertyId, 3))).toHaveLength(10);
    const command = {
      requestId: randomUUID(),
      baseRevision,
      changeRevision,
      chargesStatement: false,
    };
    expect(await f.commands.bulkChangeUndo(f.propertyId, command)).toEqual({
      revision: 4,
      replayed: false,
      restored: 10,
      kept: 0,
      keptCells: [],
      currency: "EUR",
      scale: 2,
    });
    // Exactly the prices before the change: no own price left.
    expect(ownPrices(await roomsAt(f.propertyId, 4))).toEqual(
      ownPrices(await roomsAt(f.propertyId, 2)),
    );
    // The same request again (a retry) publishes nothing new, and counts the same.
    expect(await f.commands.bulkChangeUndo(f.propertyId, command)).toEqual({
      revision: 4,
      replayed: true,
      restored: 10,
      kept: 0,
      keptCells: [],
      currency: "EUR",
      scale: 2,
    });
    expect(await head(f.propertyId)).toBe(4);
  });

  it("keeps a price someone changed since, and says which", async () => {
    const f = await published();
    const policy = await withFixedPolicy(f);
    const { baseRevision, changeRevision, request } = await changed(f, 10, false);
    // A person sets their own price for the third night (revision 4).
    const edited = structuredClone(await roomsAt(f.propertyId, changeRevision));
    const third = ownPrices(edited).find((entry) => entry.date === day(request.from, 2))!;
    third.price = { mode: "flat", amountMinor: "17700" };
    expect(await publishRooms(f, changeRevision, edited, policy)).toMatchObject({ revision: 4 });

    const undone = await f.commands.bulkChangeUndo(f.propertyId, {
      requestId: randomUUID(),
      baseRevision,
      changeRevision,
      chargesStatement: false,
    });
    expect(undone).toMatchObject({ revision: 5, restored: 9, kept: 1 });
    expect(undone.keptCells).toEqual([
      {
        roomTypeId: expect.any(String),
        offerId: "flex",
        date: day(request.from, 2),
        kind: "price",
        // The person's price, as it is now.
        nowMinor: "17700",
      },
    ]);
    // Only the person's price is left.
    expect(ownPrices(await roomsAt(f.propertyId, 5))).toEqual([
      { date: day(request.from, 2), price: { mode: "flat", amountMinor: "17700" } },
    ]);
  });

  it("publishes nothing when every price changed since, or when the prices need the statement", async () => {
    // Every price published again by hand since the change.
    const f = await published();
    const policy = await withFixedPolicy(f);
    const { baseRevision, changeRevision } = await changed(f, 3, false);
    const edited = structuredClone(await roomsAt(f.propertyId, changeRevision));
    for (const entry of ownPrices(edited)) entry.price = { mode: "flat", amountMinor: "18800" };
    expect(await publishRooms(f, changeRevision, edited, policy)).toMatchObject({ revision: 4 });
    const undo = { requestId: randomUUID(), baseRevision, changeRevision, chargesStatement: false };
    expect(await refusal(f.commands.bulkChangeUndo(f.propertyId, undo))).toEqual({
      code: "stale",
      reason: "changed_since",
    });
    expect(await head(f.propertyId)).toBe(4);

    // A hotel without a fixed charge policy: its prices need the person's statement.
    const g = await published();
    const statement = await changed(g, 3, true);
    expect(
      await refusal(
        g.commands.bulkChangeUndo(g.propertyId, {
          requestId: randomUUID(),
          baseRevision: statement.baseRevision,
          changeRevision: statement.changeRevision,
          chargesStatement: false,
        }),
      ),
    ).toEqual({ code: "charges_statement_needed", reason: undefined });
    expect(await head(g.propertyId)).toBe(statement.changeRevision);
  });

  it("puts back prices that need the statement with the one the person gave by pressing Undo", async () => {
    // A hotel without a fixed charge policy: its AI change published with the person's statement.
    const f = await published();
    const { baseRevision, changeRevision } = await changed(f, 4, true);
    const command = {
      requestId: randomUUID(),
      baseRevision,
      changeRevision,
      chargesStatement: true,
    };
    expect(await f.commands.bulkChangeUndo(f.propertyId, command)).toEqual({
      revision: changeRevision + 1,
      replayed: false,
      restored: 4,
      kept: 0,
      keptCells: [],
      currency: "EUR",
      scale: 2,
    });
    expect(ownPrices(await roomsAt(f.propertyId, changeRevision + 1))).toEqual(
      ownPrices(await roomsAt(f.propertyId, baseRevision)),
    );
    // A retry publishes nothing new and records the statement once.
    expect(await f.commands.bulkChangeUndo(f.propertyId, command)).toMatchObject({
      revision: changeRevision + 1,
      replayed: true,
      restored: 4,
    });
    // The statements: the first save's, the AI change's (a person's own change in this test, so
    // unmarked), and the Undo's, marked as given there.
    const declared = await pool.query(
      `SELECT audit_metadata FROM platform.product_audit_events
        WHERE property_id=$1 AND action='pricing.v2.charges.confirmed' ORDER BY occurred_at`,
      [f.propertyId],
    );
    expect(declared.rows.map((row) => row.audit_metadata)).toEqual([
      {},
      {},
      { declaredVia: "ai_change_undo" },
    ]);
    // The published prices name the Undo's statement, the person's own.
    const charges = await pool.query(
      `SELECT d.request_id, d.actor_user_id FROM pms.pricing_v2_revisions r
         JOIN pms.pricing_v2_charge_declarations d
           ON d.property_id = r.property_id AND d.id::text = r.owner_references->>'charges'
        WHERE r.property_id=$1 AND r.revision=$2`,
      [f.propertyId, changeRevision + 1],
    );
    expect(charges.rows).toEqual([
      { request_id: `${command.requestId}:charges`, actor_user_id: f.actorUserId },
    ]);
    expect(await head(f.propertyId)).toBe(changeRevision + 1);
  });
});
