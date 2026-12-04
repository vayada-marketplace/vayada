import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { lockPmsInventoryMutationScope } from "./pmsInventoryMutationLock.js";
import { reconcilePmsLinkedInventory } from "./pmsLinkedInventoryReconciler.js";
import { reconcilePmsOccupiedInventory } from "./pmsOccupiedInventory.js";
import { createTargetPmsOperationsCommandRepository } from "./pmsOperationsCommandRepository.js";
import {
  createTargetPmsOperationsReadRepository,
  type PmsOperationsReadRepository,
} from "./pmsOperationsReadModel.js";
import { assignFirstFreeRoomUnits } from "./pmsRoomUnitAssignment.js";

const DATABASE_URL = process.env["TEST_DATABASE_URL"];
const id = (suffix: number) => `13390000-0000-4000-8000-${String(suffix).padStart(12, "0")}`;
const I = {
  property: id(1),
  organization: id(2),
  user: id(3),
  group: id(4),
  sourceType: id(10),
  targetType: id(11),
  sourceRoom: id(12),
  targetRoom: id(13),
  ratePlan: id(14),
  spareTargetRoom: id(15),
  thirdType: id(16),
  spareSourceRoom: id(17),
  booking: id(20),
  assignment: id(21),
  otherBooking: id(22),
  otherAssignment: id(23),
  receipt: id(24),
  manualBlock: id(25),
  termsRevision: id(26),
};
const acceptedAt = "2026-08-31T12:30:00.000Z";

describe.skipIf(!DATABASE_URL)("PostgreSQL cross-room-type assignment moves", () => {
  const pool = new pg.Pool({ connectionString: DATABASE_URL ?? "postgresql://disabled" });
  const readRepository = createTargetPmsOperationsReadRepository({
    connectionString: DATABASE_URL ?? "postgresql://disabled",
    pool,
  });
  const repository = createTargetPmsOperationsCommandRepository({
    connectionString: DATABASE_URL ?? "postgresql://disabled",
    pool,
    now: () => new Date(acceptedAt),
    readRepository: {
      async findReservationByGuestBookingId(_propertyId: string, guestBookingId: string) {
        return { guestBookingId } as never;
      },
    } as unknown as PmsOperationsReadRepository,
  });

  // prettier-ignore
  beforeAll(async () => { const database = new URL(DATABASE_URL!).pathname.replace(/^\//, ""); if (!/(^|[_-])(test|verify)([_-]|$)/i.test(database)) throw new Error("Unsafe test database"); });
  beforeEach(async () => {
    await cleanup();
    await seed(false);
  });
  // prettier-ignore
  afterAll(async () => { await cleanup(); await repository.close?.(); await pool.end(); });

  it("moves one checked-in assignment, clears its source rate plan, and reconciles linked counts", async () => {
    await expect(move("linked-success")).resolves.toMatchObject({ ok: true });

    await expect(
      pool.query(
        `SELECT room_type_id::text AS type,room_id::text AS room,rate_plan_id AS rate,
                assignment_status AS status,check_in::text AS "checkIn",check_out::text AS "checkOut"
         FROM pms.operational_booking_assignments WHERE id=$1`,
        [I.assignment],
      ),
    ).resolves.toMatchObject({
      rows: [
        {
          type: I.targetType,
          room: I.targetRoom,
          rate: null,
          status: "checked_in",
          checkIn: "2026-09-02",
          checkOut: "2026-09-04",
        },
      ],
    });
    expect(await inventory()).toEqual([
      { type: I.sourceType, date: "2026-09-02", assigned: 0, blocked: 1, stopped: true },
      { type: I.sourceType, date: "2026-09-03", assigned: 0, blocked: 1, stopped: true },
      { type: I.targetType, date: "2026-09-02", assigned: 1, blocked: 0, stopped: true },
      { type: I.targetType, date: "2026-09-03", assigned: 1, blocked: 0, stopped: true },
    ]);
    await expect(
      pool.query(
        `SELECT source_room_type_id::text AS source,blocked_count AS blocked FROM pms.room_blocks
         WHERE source_assignment_id=$1 AND room_type_id=$2 AND status='active'`,
        [I.assignment, I.thirdType],
      ),
    ).resolves.toMatchObject({ rows: [{ source: I.targetType, blocked: 1 }] });
    const ari = await pool.query<{ roomTypeId: string; from: string; to: string }>(
      `SELECT DISTINCT resource_id::text AS "roomTypeId",payload#>>'{dateRange,from}' AS "from",
              payload#>>'{dateRange,to}' AS "to" FROM platform.outbox_events
       WHERE property_id=$1 AND destination='pms.channel-manager'
         AND event_type='pms.inventory.ari_changed' ORDER BY 1`,
      [I.property],
    );
    expect(ari.rows).toEqual(
      [I.sourceType, I.targetType, I.thirdType]
        .sort()
        .map((roomTypeId) => ({ roomTypeId, from: "2026-09-02", to: "2026-09-03" })),
    );
    const moved = await state();
    await expect(move("linked-success")).resolves.toMatchObject({ ok: true, replayed: true });
    await expect(state()).resolves.toEqual(moved);
  });

  it.each(["closed", "sell_limit", "receipt_only"] as const)(
    "rejects a %s target night atomically",
    async (kind) => {
      if (kind === "receipt_only") {
        await fixture(`UPDATE pms.room_types SET linked_inventory_group_id=NULL
          WHERE property_id='${I.property}'; DELETE FROM pms.room_blocks
          WHERE property_id='${I.property}'; UPDATE pms.inventory_days SET linked_stop_sell=false,
          blocked_count=0,available_count=effective_sellable_limit_count-assigned_count
          WHERE property_id='${I.property}';
          ${receiptSql("reserved", I.targetType)}`);
        await transaction(async (client) => {
          await reconcilePmsOccupiedInventory(
            client,
            I.property,
            [{ roomTypeId: I.targetType, checkIn: "2026-09-02", checkOut: "2026-09-04" }],
            acceptedAt,
          );
        });
      } else {
        await fixture(
          kind === "closed"
            ? `UPDATE pms.inventory_days SET status='closed',available_count=0
             WHERE property_id='${I.property}' AND room_type_id='${I.targetType}'
               AND stay_date='2026-09-03'`
            : `UPDATE pms.inventory_days SET manual_sellable_limit_count=0,
               effective_sellable_limit_count=0,available_count=0
             WHERE property_id='${I.property}' AND room_type_id='${I.targetType}'
               AND stay_date='2026-09-03'`,
        );
      }
      const before = await state();
      await expect(move(`unavailable-${kind}`)).resolves.toMatchObject({
        ok: false,
        code: "room_unavailable",
      });
      await expect(state()).resolves.toEqual(before);
    },
  );

  it.each([
    ["preserve", undefined, "100.0000"],
    ["target base", "target_base", "120.0000"],
  ] as const)("applies the %s rate policy atomically", async (_label, ratePolicy, amount) => {
    await addManualPriceEvidence();
    await publishTarget();
    await fixture(`UPDATE pms.operational_booking_assignments
      SET assignment_payload='{"pricingOffer":{"offerId":"double-flex","pricingRevision":1}}'
      WHERE id='${I.assignment}'`);
    await expect(move(`rate-${ratePolicy ?? "preserve"}`, ratePolicy)).resolves.toMatchObject({
      ok: true,
    });
    await expect(nightlyAmounts()).resolves.toEqual([{ amount }, { amount }]);
    // The source room type's offer never follows the stay; target base records the target's.
    const payload = await pool.query(
      "SELECT assignment_payload->'pricingOffer' AS offer FROM pms.operational_booking_assignments WHERE id=$1",
      [I.assignment],
    );
    expect(payload.rows[0].offer).toEqual(
      ratePolicy ? { offerId: "twin-flex", pricingRevision: 1 } : null,
    );
    const reservation = await readRepository.findReservationByGuestBookingId(I.property, I.booking);
    expect(
      reservation?.assignments[0]?.nightly?.map((night) => night.applied?.amountDecimal),
    ).toEqual([Number(amount).toFixed(2), Number(amount).toFixed(2)]);
    const corrections = await pool.query<{ recognizedOn: string }>(
      `SELECT recognized_on::text AS "recognizedOn" FROM booking.nightly_revenue_evidence
       WHERE guest_booking_id=$1 AND economic_event='correction' ORDER BY stay_date`,
      [I.booking],
    );
    expect(corrections.rows).toEqual(
      ratePolicy ? [{ recognizedOn: "2026-09-03" }, { recognizedOn: "2026-09-03" }] : [],
    );
  });

  it("moves without a correction when the selected target rate is unchanged", async () => {
    await addManualPriceEvidence();
    await publishTarget("10000");
    await expect(move("same-rate", "target_base")).resolves.toMatchObject({ ok: true });
    await expect(correctionCount()).resolves.toBe(0);
  });

  it("corrects each night when the aggregate already matches the target total", async () => {
    await addManualPriceEvidence();
    await publishTarget("10000");
    await fixture(`UPDATE booking.nightly_revenue_evidence SET gross_room_amount=
        CASE stay_date WHEN '2026-09-02' THEN 80 ELSE 120 END
      WHERE guest_booking_id='${I.booking}' AND line_position=1`);
    await expect(move("uneven-rate", "target_base")).resolves.toMatchObject({ ok: true });
    await expect(nightlyAmounts()).resolves.toEqual([
      { amount: "100.0000" },
      { amount: "100.0000" },
    ]);
    await expect(correctionCount()).resolves.toBe(2);
  });

  it("rejects a target rate when exact nightly price coverage is incomplete", async () => {
    await addManualPriceEvidence();
    await fixture(`DELETE FROM booking.nightly_revenue_evidence
      WHERE guest_booking_id='${I.booking}' AND line_position=1 AND stay_date='2026-09-03'`);
    await expectRateConflict("incomplete-rate");
  });

  it("rejects a target rate when a nightly price is explicitly missing", async () => {
    await addManualPriceEvidence();
    await publishTarget();
    await fixture(`UPDATE booking.nightly_revenue_evidence
      SET gross_room_amount=NULL,evidence_quality='missing'
      WHERE guest_booking_id='${I.booking}' AND line_position=1 AND stay_date='2026-09-03'`);
    await expectRateConflict("missing-nightly-price");
  });

  it("rejects a target rate when the target room type has no published Flexible price", async () => {
    await addManualPriceEvidence();
    // The legacy room-type rate is no longer a price source.
    await expectRateConflict("missing-rate", "target_base_unavailable");
  });

  it("charges exactly the quoted Flexible offer and refuses one the publication lacks", async () => {
    await addManualPriceEvidence();
    await publishTarget();
    const before = await state();
    await expect(
      move("unknown-offer", "target_base", I.targetRoom, "not-published"),
    ).resolves.toMatchObject({ ok: false, code: "target_base_unavailable" });
    await expect(state()).resolves.toEqual(before);
    await expect(
      move("quoted-offer", "target_base", I.targetRoom, "twin-flex"),
    ).resolves.toMatchObject({ ok: true });
    await expect(nightlyAmounts()).resolves.toEqual([
      { amount: "120.0000" },
      { amount: "120.0000" },
    ]);
  });

  it("keeps child ages through a keep-rate move so a later target-rate move can price them", async () => {
    await addManualPriceEvidence();
    await publishTarget();
    await fixture(`UPDATE pms.operational_booking_assignments SET children=1,
      assignment_payload='{"pricingOffer":{"offerId":"double-flex","pricingRevision":1,"childAgesAtCheckIn":[7]}}'
      WHERE id='${I.assignment}'`);
    await expect(move("keep-rate-child")).resolves.toMatchObject({ ok: true });
    const kept = await pool.query(
      "SELECT assignment_payload AS payload FROM pms.operational_booking_assignments WHERE id=$1",
      [I.assignment],
    );
    expect(kept.rows[0].payload.pricingOffer).toBeUndefined();
    expect(kept.rows[0].payload.childAgesAtCheckIn).toEqual([7]);
  });

  it("prices a target-rate move from child ages stored as a stay fact", async () => {
    await addManualPriceEvidence();
    await publishTarget();
    await fixture(`UPDATE pms.operational_booking_assignments SET children=1,
      assignment_payload='{"childAgesAtCheckIn":[7]}' WHERE id='${I.assignment}'`);
    await expect(move("child-target-rate", "target_base")).resolves.toMatchObject({ ok: true });
    const offer = await pool.query(
      "SELECT assignment_payload AS payload FROM pms.operational_booking_assignments WHERE id=$1",
      [I.assignment],
    );
    expect(offer.rows[0].payload).toMatchObject({
      childAgesAtCheckIn: [7],
      pricingOffer: { offerId: "twin-flex", childAgesAtCheckIn: [7] },
    });
  });

  it("rejects a target rate that the published restrictions forbid for the stay", async () => {
    await addManualPriceEvidence();
    await publishTarget("12000", "EUR", 3);
    await expectRateConflict("restricted-rate", "target_base_unavailable");
  });

  it("rejects an unchanged numeric target rate in a different currency", async () => {
    await addManualPriceEvidence();
    await publishTarget("10000", "USD");
    await expectRateConflict("currency-mismatch");
  });

  it("rejects a target rate when the property timezone is unknown", async () => {
    await addManualPriceEvidence();
    await publishTarget();
    await fixture(
      `UPDATE hotel_catalog.property_locations SET timezone='Foo/Bar' WHERE property_id='${I.property}'`,
    );
    await expectRateConflict("unknown-timezone");
  });

  it.each([
    ["assignment", I.sourceType],
    ["assignment", I.targetType],
    ["receipt", I.sourceType],
    ["receipt", I.targetType],
    ["manual", I.sourceType],
    ["manual", I.targetType],
  ] as const)("rejects an independent %s cause from member %s", async (kind, roomTypeId) => {
    await addIndependentCause(kind, roomTypeId);
    const before = await state();
    await expect(move(`cause-${kind}-${roomTypeId}`)).resolves.toMatchObject({
      ok: false,
      code: "room_unavailable",
    });
    await expect(state()).resolves.toEqual(before);
  });

  it("checks out a room line the PMS checked in, as the old system did, and moves it no more", async () => {
    // The real booking read, which the check-out answer is built from.
    const pms = createTargetPmsOperationsCommandRepository({
      connectionString: DATABASE_URL!,
      pool,
      now: () => new Date(acceptedAt),
      readRepository,
    });
    const audit = {
      actor: { kind: "system" as const, service: "apps/api" as const },
      requestId: "check-in-out",
      reason: "Check in, then out",
      requestedAt: acceptedAt,
    };
    await fixture(`UPDATE pms.operational_booking_assignments SET assignment_status='assigned'
      WHERE id='${I.assignment}';
      INSERT INTO pms.rooms (id,property_id,room_type_id,room_number,operational_label_status)
      VALUES ('${I.spareSourceRoom}','${I.property}','${I.sourceType}','102','verified')`);
    const status = async () =>
      (
        await pool.query<{ status: string }>(
          `SELECT assignment_status AS status FROM pms.operational_booking_assignments
           WHERE id='${I.assignment}'`,
        )
      ).rows[0]?.status;
    // As the PMS app sends them: the whole booking, no room line named.
    await expect(
      pms.executeCheckInCommand({
        propertyId: I.property,
        guestBookingId: I.booking,
        commandId: "check-in",
        idempotencyKey: "check-in",
        stepResults: [],
        pendingFlags: [],
        audit,
      }),
    ).resolves.toMatchObject({ ok: true });
    expect(await status()).toBe("checked_in");
    const checkOut = await pms.executeCheckOutCommand({
      propertyId: I.property,
      guestBookingId: I.booking,
      commandId: "check-out",
      idempotencyKey: "check-out",
      inspectionResults: [],
      fulfilledAddonSelectionIds: [],
      chargesSettled: [],
      pendingFlags: [],
      audit,
    });
    expect(checkOut).toMatchObject({
      ok: true,
      reservation: {
        assignments: [{ assignmentId: I.assignment, assignmentStatus: "checked_out" }],
      },
    });
    expect(await status()).toBe("checked_out");
    // A room move would bring the ended line back as assigned: refused.
    await expect(
      pms.executeAssignmentCommand({
        propertyId: I.property,
        guestBookingId: I.booking,
        commandId: "move-after-check-out",
        idempotencyKey: "move-after-check-out",
        action: "assign",
        assignmentId: I.assignment,
        roomId: I.spareSourceRoom,
      }),
    ).resolves.toMatchObject({ ok: false, code: "assignment_conflict" });
    expect(await status()).toBe("checked_out");
  });

  it("uses another assignment's exact stay instead of its overlapping booking summary", async () => {
    await fixture(`INSERT INTO booking.guest_bookings
      (id,property_id,public_reference,source_system,source_booking_id,lifecycle_status,
       check_in,check_out,room_count,currency,booking_metadata)
      VALUES ('${I.otherBooking}','${I.property}','OTHER','pms','other','confirmed',
       '2026-09-02','2026-09-04',1,'EUR','{}');
      INSERT INTO pms.operational_booking_assignments
      (id,property_id,guest_booking_id,room_type_id,room_id,position,assignment_status,source,
       stay_evidence_kind,check_in,check_out,adults,children)
      VALUES ('${I.otherAssignment}','${I.property}','${I.otherBooking}','${I.targetType}',
       '${I.targetRoom}',2,'assigned','manual','exact','2026-09-10','2026-09-12',1,0);`);
    await expect(move("exact-non-overlap")).resolves.toMatchObject({ ok: true });
  });

  it("allows a same-type move at its effective sell limit", async () => {
    await fixture(`INSERT INTO pms.rooms
      (id,property_id,room_type_id,room_number,operational_label_status)
      VALUES ('${I.spareSourceRoom}','${I.property}','${I.sourceType}','102','verified')`);
    await expect(move("same-type-sell-limit", undefined, I.spareSourceRoom)).resolves.toMatchObject(
      {
        ok: true,
      },
    );
    await expect(
      pool.query(`SELECT room_id::text AS room FROM pms.operational_booking_assignments
      WHERE id='${I.assignment}'`),
    ).resolves.toMatchObject({ rows: [{ room: I.spareSourceRoom }] });
  });

  it("reads each room line's version as the move compares it, so a stale one is refused (VAY-2525)", async () => {
    await fixture(`INSERT INTO pms.rooms
      (id,property_id,room_type_id,room_number,operational_label_status)
      VALUES ('${I.spareSourceRoom}','${I.property}','${I.sourceType}','102','verified');
      UPDATE pms.operational_booking_assignments SET updated_at='2026-08-01T10:00:00.123456Z'
      WHERE id='${I.assignment}'`);
    const version = async () =>
      (
        await readRepository.findReservationByGuestBookingId(I.property, I.booking)
      )?.assignments.find((line) => line.assignmentId === I.assignment)?.version;
    const assign = (suffix: string, roomId: string, expectedVersion: string | undefined) =>
      repository.executeAssignmentCommand({
        propertyId: I.property,
        guestBookingId: I.booking,
        commandId: `assign-${suffix}`,
        idempotencyKey: `assign-${suffix}`,
        action: "assign",
        assignmentId: I.assignment,
        roomId,
        expectedVersion,
      });

    // The microseconds are cut as the command cuts them.
    const before = await version();
    expect(before).toBe("2026-08-01T10:00:00.123Z");
    await expect(assign("first", I.spareSourceRoom, before)).resolves.toMatchObject({ ok: true });
    const after = await version();
    expect(after).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(after).not.toBe(before);
    // A move asked before the first one ran is refused, not run on the new room.
    await expect(assign("stale", I.sourceRoom, before)).resolves.toMatchObject({
      ok: false,
      code: "version_conflict",
    });
    await expect(assign("fresh", I.sourceRoom, after)).resolves.toMatchObject({ ok: true });
    await expect(
      pool.query(`SELECT room_id::text AS room FROM pms.operational_booking_assignments
      WHERE id='${I.assignment}'`),
    ).resolves.toMatchObject({ rows: [{ room: I.sourceRoom }] });
  });

  it("keeps a handed-off receipt adopted after the assignment changes room type", async () => {
    await cleanup();
    await seed(true);
    await expect(move("durable-receipt")).resolves.toMatchObject({ ok: true });
    const moved = (await inventory()).map(({ type, assigned }) => ({ type, assigned }));
    expect(moved).toEqual([
      { type: I.sourceType, assigned: 0 },
      { type: I.sourceType, assigned: 0 },
      { type: I.targetType, assigned: 1 },
      { type: I.targetType, assigned: 1 },
    ]);
    await reconcileOccupied();
    expect((await inventory()).map(({ type, assigned }) => ({ type, assigned }))).toEqual(moved);
  });

  it("duplicates a room type without seeding legacy rate plans and replays exactly", async () => {
    const lifecycle = createTargetPmsOperationsCommandRepository({
      connectionString: DATABASE_URL ?? "postgresql://disabled",
      pool,
      now: () => new Date(acceptedAt),
      readRepository,
    });
    const command = {
      propertyId: I.property,
      roomTypeId: I.sourceType,
      commandId: "duplicate-double",
      idempotencyKey: "duplicate-double",
      expectedVersion: "room-type-facts-v1",
      audit: {
        actor: { kind: "system" as const, service: "apps/api" as const },
        requestId: "duplicate-request",
        reason: "Duplicate room type",
        requestedAt: acceptedAt,
      },
    };
    // VAY-2561: the copy keeps the room size, and a room type saved without one (the quick first-run
    // setup saves none) gives a copy without one.
    const size = { value: 32, unit: "sqm" };
    for (const [roomTypeId, attributes] of [
      [I.sourceType, { size }],
      [I.thirdType, { size: null }],
    ] as const)
      await pool.query(
        `UPDATE pms.room_types SET room_attributes=room_attributes||$2::jsonb WHERE id=$1`,
        [roomTypeId, JSON.stringify(attributes)],
      );
    const duplicated = await lifecycle.duplicateRoomType(command);
    expect(duplicated).toMatchObject({
      ok: true,
      roomType: { name: "Double Copy", ratePlans: [], roomCount: 0 },
    });
    const sizeless = await lifecycle.duplicateRoomType({
      ...command,
      roomTypeId: I.thirdType,
      commandId: "duplicate-family",
      idempotencyKey: "duplicate-family",
    });
    if (!duplicated.ok || !sizeless.ok) throw new Error("duplicate failed");
    // What the PMS room form reads for each copy.
    const copied = await Promise.all(
      [duplicated, sizeless].map(({ roomType }) =>
        readRepository.findRoomTypeById(I.property, roomType.roomTypeId),
      ),
    );
    expect(copied.map((room) => [room?.name, room?.attributes])).toEqual([
      ["Double Copy", { size }],
      ["Family Copy", { size: null }],
    ]);
    await expect(lifecycle.duplicateRoomType(command)).resolves.toEqual({
      ...duplicated,
      replayed: true,
    });
    const copy = await pool.query(
      `SELECT base_rate_amount::text AS amount,currency,
         (SELECT count(*)::int FROM pms.rate_plans plan WHERE plan.room_type_id=room_type.id) AS plans
       FROM pms.room_types room_type WHERE id=$1`,
      [duplicated.roomType.roomTypeId],
    );
    expect(copy.rows).toEqual([{ amount: "100.00", currency: "EUR", plans: 0 }]);
    const audit = await pool.query(
      `SELECT redacted_payload FROM platform.product_audit_events
       WHERE property_id=$1 AND action='pms.room_type.duplicated'`,
      [I.property],
    );
    expect(audit.rows[0].redacted_payload.resetFacts).toContain("legacy_rate_plan_configuration");
    await lifecycle.close?.();
  });

  async function move(
    suffix: string,
    ratePolicy?: "target_base",
    roomId = I.targetRoom,
    targetRatePlanId?: string,
  ) {
    return repository.executeAssignmentCommand({
      propertyId: I.property,
      guestBookingId: I.booking,
      commandId: `move-${suffix}`,
      idempotencyKey: `move-${suffix}`,
      action: "move",
      assignmentId: I.assignment,
      roomId,
      ...(ratePolicy ? { ratePolicy } : {}),
      ...(targetRatePlanId ? { targetRatePlanId } : {}),
    });
  }

  async function addManualPriceEvidence() {
    await fixture(`INSERT INTO hotel_catalog.property_locations (property_id,timezone)
      VALUES ('${I.property}','Pacific/Kiritimati');
      UPDATE booking.guest_bookings SET room_count=2,
        booking_metadata='{"contractVersion":"pms-manual-booking.v1"}'
      WHERE id='${I.booking}';
      INSERT INTO booking.nightly_revenue_room_scopes VALUES ('${I.property}','${I.sourceType}');
      INSERT INTO booking.nightly_revenue_evidence
        (property_id,guest_booking_id,room_type_id,stay_date,recognized_on,currency,
         gross_room_amount,occupied_room_nights,economic_event,lifecycle_state,source_kind,
         evidence_quality,source_revision,line_position,command_key)
      SELECT '${I.property}','${I.booking}','${I.sourceType}',day,day,'EUR',
        CASE position WHEN 1 THEN 100 ELSE 999 END,1,'room_night','confirmed','manual','exact',
        1,position,CASE position WHEN 1 THEN 'rate-' ELSE 'decoy-' END||day::text
      FROM generate_series('2026-09-02'::date,'2026-09-03','1 day') day
      CROSS JOIN generate_series(1,2) position;`);
  }

  async function nightlyAmounts() {
    return (
      await pool.query<{ amount: string }>(
        `SELECT SUM(gross_room_amount)::text AS amount FROM booking.nightly_revenue_evidence
         WHERE guest_booking_id=$1 AND line_position=1 GROUP BY stay_date ORDER BY stay_date`,
        [I.booking],
      )
    ).rows;
  }

  async function correctionCount() {
    const result = await pool.query<{ count: number }>(
      `SELECT count(*)::int count FROM booking.nightly_revenue_evidence
       WHERE guest_booking_id=$1 AND economic_event='correction'`,
      [I.booking],
    );
    return result.rows[0]!.count;
  }

  async function expectRateConflict(suffix: string, code = "assignment_conflict") {
    const before = await state();
    await expect(move(suffix, "target_base")).resolves.toMatchObject({ ok: false, code });
    await expect(state()).resolves.toEqual(before);
    await expect(correctionCount()).resolves.toBe(0);
  }

  /** The target room type's published Flexible offer, priced flat per night (minor units). */
  async function publishTarget(amountMinor = "12000", currency = "EUR", minArrivalNights = 1) {
    const offerId = "twin-flex";
    const terms = {
      roomTypeId: I.targetType,
      offerId,
      revision: I.termsRevision,
      cancellation: {
        kind: "flexible",
        terms: {
          type: "free_until_days_before_arrival",
          freeCancellationDeadlineDays: 7,
          afterDeadlinePenalty: "full_booking_amount",
          noShowPenalty: "full_booking_amount",
        },
      },
      payment: { kind: "full" },
    };
    const rules = {
      minArrivalNights,
      maxStayNights: null,
      closedToArrival: false,
      closedToDeparture: false,
      stopSell: false,
    };
    const configuration = {
      version: "pricing.v2",
      propertyId: I.property,
      roomTypeId: I.targetType,
      revision: 1,
      currency,
      capacity: { total: 2, adults: 2, children: 1 },
      children: {
        adultFromAge: 12,
        bands: [{ fromAge: 0, throughAge: 11, nightlyMinor: "0", countsTowardCapacity: true }],
      },
      offers: [
        {
          id: offerId,
          termsRevision: I.termsRevision,
          meal: { kind: "room_only", charge: { kind: "room", amountMinor: "0" } },
          price: {
            kind: "independent",
            calendar: {
              base: { mode: "flat", amountMinor },
              months: [],
              seasons: [],
              weekdays: [],
              dates: [],
            },
          },
          restrictions: { kind: "own", rules, seasons: [], dates: [] },
        },
      ],
    };
    const hash = "0".repeat(64);
    await fixture(`
      INSERT INTO pms.pricing_v2_heads (property_id,revision) VALUES ('${I.property}',1);
      INSERT INTO pms.pricing_v2_revisions (property_id,revision,room_count,currency,
        source_revisions,owner_references,request_id,request_hash,actor_user_id)
        VALUES ('${I.property}',1,1,'${currency}','{"room":"r","terms":"t","finance":"f"}',
          '{"finance":"f","charges":"c"}','move-publish','${hash}','${I.user}');
      INSERT INTO pms.pricing_v2_rooms (property_id,revision,room_type_id,currency,configuration)
        VALUES ('${I.property}',1,'${I.targetType}','${currency}','${JSON.stringify(configuration)}');
      INSERT INTO booking.pricing_v2_offer_terms
        (property_id,room_type_id,offer_id,revision,terms,request_id,request_hash,actor_user_id)
        VALUES ('${I.property}','${I.targetType}','${offerId}','${I.termsRevision}',
          '${JSON.stringify(terms)}','move-terms','${hash}','${I.user}');`);
  }

  async function seed(durableReceipt: boolean) {
    await fixture(`
      INSERT INTO hotel_catalog.properties (id,public_id,display_name)
        VALUES ('${I.property}','vay-1339-move','VAY-1339 move');
      INSERT INTO pms.linked_inventory_groups (id,property_id,name)
        VALUES ('${I.group}','${I.property}','Convertible');
      INSERT INTO pms.room_types
        (id,property_id,name,occupancy_limits,base_rate_amount,currency,linked_inventory_group_id)
        VALUES ('${I.sourceType}','${I.property}','Double','{"total":2}',100,'EUR','${I.group}'),
               ('${I.targetType}','${I.property}','Twin','{"total":2}',120,'EUR','${I.group}'),
               ('${I.thirdType}','${I.property}','Family','{"total":4}',160,'EUR','${I.group}');
      INSERT INTO pms.rate_plans
        (id,property_id,room_type_id,code,name,rate_type,cancellation_policy_snapshot,
         meal_plan,payment_policy,deposit_policy,base_rate_amount,currency,active,
         pricing_contract_version,flexible_rate_plan_revision,source_room_facts_revision,
         source_pricing_currency_revision)
        VALUES ('${I.ratePlan}','${I.property}','${I.sourceType}','FLEX','Flexible','flexible',
          '{"type":"free_until_days_before_arrival","freeCancellationDeadlineDays":7,
            "afterDeadlinePenalty":"full_booking_amount","noShowPenalty":"full_booking_amount"}',
          NULL,'{}','{}',100,'EUR',true,'pms-pricing.v1',1,1,1);
      INSERT INTO pms.rooms (id,property_id,room_type_id,room_number,operational_label_status)
        VALUES ('${I.sourceRoom}','${I.property}','${I.sourceType}','101','verified'),
               ('${I.targetRoom}','${I.property}','${I.targetType}','201','verified');
      INSERT INTO pms.operating_calendar_revisions
        (organization_id,property_id,calendar_revision,contract_version,property_profile_revision,
         property_time_zone,schedule_mode,recurring_period_count,room_binding_count,
         default_minimum_stay_nights,idempotency_key_id,domain_event_id,outbox_event_id,
         created_by_user_id,created_at,updated_at)
        VALUES ('${I.organization}','${I.property}',1,'pms-operating-calendar.v1',1,'Europe/Berlin',
          'year_round',0,3,1,gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),
          '${I.user}','${acceptedAt}','${acceptedAt}');
      INSERT INTO pms.operating_calendar_room_bindings
        (property_id,calendar_revision,room_type_id,source_room_facts_revision,
         source_room_units_revision,physical_capacity_count,starting_sellable_limit_count)
        VALUES ('${I.property}',1,'${I.sourceType}',1,1,1,1),
               ('${I.property}',1,'${I.targetType}',1,1,1,1),
               ('${I.property}',1,'${I.thirdType}',1,1,1,1);
      INSERT INTO pms.inventory_days
        (property_id,room_type_id,stay_date,total_count,assigned_count,blocked_count,
         available_count,status,calendar_revision,inventory_revision,
         generated_sellable_limit_count,effective_sellable_limit_count,
         generated_source_revision,channel_source_revision,manual_source_revision,
         block_source_revision,booking_source_revision,linked_source_revision,linked_stop_sell)
      SELECT '${I.property}',type,day,1,
        CASE WHEN type='${I.sourceType}' AND day BETWEEN '2026-09-02' AND '2026-09-03' THEN 1 ELSE 0 END,
        0,CASE WHEN type='${I.sourceType}' AND day BETWEEN '2026-09-02' AND '2026-09-03' THEN 0 ELSE 1 END,
        'open',1,1,1,1,1,0,0,0,1,0,false
      FROM unnest(ARRAY['${I.sourceType}','${I.targetType}','${I.thirdType}']::uuid[]) type
      CROSS JOIN generate_series('2026-09-01'::date,'2026-09-04','1 day') day;
      INSERT INTO booking.guest_bookings
        (id,property_id,public_reference,source_system,source_booking_id,lifecycle_status,
         check_in,check_out,room_count,currency,booking_metadata)
        VALUES ('${I.booking}','${I.property}','MOVE-1',
          '${durableReceipt ? "booking" : "pms"}','move-source','confirmed',
          '2026-09-01','2026-09-05',1,'EUR',
          '${JSON.stringify(durableReceipt ? marker() : {})}'::jsonb);
      INSERT INTO pms.operational_booking_assignments
        (id,property_id,guest_booking_id,room_type_id,room_id,rate_plan_id,position,
         assignment_status,source,stay_evidence_kind,check_in,check_out,adults,children,
         assignment_payload)
        VALUES ('${I.assignment}','${I.property}','${I.booking}','${I.sourceType}',
          '${I.sourceRoom}','${I.ratePlan}',1,'checked_in',
          '${durableReceipt ? "direct_booking" : "manual"}','exact','2026-09-02','2026-09-04',1,0,
          '${JSON.stringify(durableReceipt ? marker() : {})}'::jsonb);
      ${durableReceipt ? receiptSql("handed_off") : ""}
    `);
    await reconcileLinked();
  }

  async function addIndependentCause(kind: string, roomTypeId: string) {
    await fixture(`INSERT INTO pms.rooms
      (id,property_id,room_type_id,room_number,operational_label_status)
      VALUES ('${I.spareTargetRoom}','${I.property}','${I.targetType}','202','verified');
      UPDATE pms.inventory_days SET total_count=2,generated_sellable_limit_count=2,
        effective_sellable_limit_count=2,available_count=CASE WHEN linked_stop_sell THEN 0
          ELSE 2-assigned_count-blocked_count END WHERE property_id='${I.property}'
        AND room_type_id='${I.targetType}';`);
    await fixture(
      kind === "assignment"
        ? `INSERT INTO booking.guest_bookings
             (id,property_id,public_reference,source_system,source_booking_id,lifecycle_status,
              check_in,check_out,room_count,currency,booking_metadata)
           VALUES ('${I.otherBooking}','${I.property}','OTHER','pms','other','confirmed',
             '2026-09-10','2026-09-12',1,'EUR','{}');
           INSERT INTO pms.operational_booking_assignments
             (id,property_id,guest_booking_id,room_type_id,position,assignment_status,source,
              stay_evidence_kind,check_in,check_out,adults,children)
           VALUES ('${I.otherAssignment}','${I.property}','${I.otherBooking}','${roomTypeId}',2,
             'assigned','manual','exact','2026-09-02','2026-09-04',1,0);`
        : kind === "receipt"
          ? receiptSql("reserved", roomTypeId)
          : `INSERT INTO pms.room_blocks
               (id,property_id,room_type_id,starts_on,ends_on,reason)
             VALUES ('${I.manualBlock}','${I.property}','${roomTypeId}',
               '2026-09-02','2026-09-03','Independent maintenance');`,
    );
    await reconcileLinked();
  }

  function receiptSql(state: "reserved" | "handed_off", roomTypeId = I.sourceType) {
    return `INSERT INTO pms.inventory_reservation_receipts
      (receipt_id,contract_version,receipt_owner,organization_id,property_id,room_type_id,
       check_in,check_out,room_count,quote_session_id,public_offer_key,calendar_revision,
       materialized_revision,reserve_fingerprint_hash,reserve_idempotency_key_id,
       reserve_domain_event_id,reserve_outbox_event_id,reserved_at)
      VALUES ('${I.receipt}','pms-inventory-reservation-lifecycle.v1','pms','${I.organization}',
       '${I.property}','${roomTypeId}','2026-09-02','2026-09-04',1,'move-quote','offer',1,1,
       'sha256:${"a".repeat(64)}',gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),'${acceptedAt}');
      INSERT INTO pms.inventory_reservation_statuses
        (receipt_id,organization_id,property_id,lifecycle_state,lifecycle_revision,handed_off_at)
      VALUES ('${I.receipt}','${I.organization}','${I.property}','${state}',
        ${state === "handed_off" ? 2 : 1},${state === "handed_off" ? `'${acceptedAt}'` : "NULL"});`;
  }

  // prettier-ignore
  function marker() { return { inventoryReservation: { contractVersion: "pms-inventory-reservation-lifecycle.v1", owner: "pms", source: "booking_engine", propertyId: I.property, roomTypeId: I.sourceType, quoteSessionId: "move-quote", receiptId: I.receipt } }; }

  // prettier-ignore
  async function reconcileLinked() { await transaction(async (client) => { await reconcilePmsLinkedInventory(client, I.property, acceptedAt); }); }

  // prettier-ignore
  async function reconcileOccupied() { await transaction(async (client) => { await reconcilePmsOccupiedInventory(client, I.property, [{ roomTypeId: I.sourceType, checkIn: "2026-09-02", checkOut: "2026-09-04" }, { roomTypeId: I.targetType, checkIn: "2026-09-02", checkOut: "2026-09-04" }], acceptedAt); }); }

  async function inventory() {
    const result = await pool.query(
      `SELECT room_type_id::text AS type,stay_date::text AS date,assigned_count AS assigned,
              blocked_count AS blocked,linked_stop_sell AS stopped
       FROM pms.inventory_days WHERE property_id=$1 AND stay_date BETWEEN '2026-09-02' AND '2026-09-03'
         AND room_type_id=ANY($2::uuid[])
       ORDER BY room_type_id,stay_date`,
      [I.property, [I.sourceType, I.targetType]],
    );
    return result.rows;
  }

  async function state() {
    const result = await pool.query(
      `SELECT jsonb_build_object(
        'assignment',(SELECT to_jsonb(a) FROM (SELECT room_type_id,room_id,rate_plan_id,
          assignment_status FROM pms.operational_booking_assignments WHERE id=$1) a),
        'inventory',(SELECT jsonb_agg(to_jsonb(i) ORDER BY room_type_id,stay_date) FROM
          (SELECT room_type_id,stay_date,assigned_count,blocked_count,available_count,status,
            inventory_revision,booking_source_revision,linked_source_revision,linked_stop_sell
           FROM pms.inventory_days WHERE property_id=$2) i),
        'blocks',(SELECT jsonb_agg(to_jsonb(b) ORDER BY id) FROM (SELECT id,room_type_id,status,
          starts_on,ends_on FROM pms.room_blocks WHERE property_id=$2) b),
        'keys',(SELECT count(*) FROM platform.idempotency_keys WHERE property_id=$2),
        'events',(SELECT count(*) FROM platform.domain_events WHERE property_id=$2),
        'outbox',(SELECT count(*) FROM platform.outbox_events WHERE property_id=$2)) AS state`,
      [I.assignment, I.property],
    );
    return result.rows[0]!.state;
  }

  // prettier-ignore
  async function fixture(sql: string) { await transaction(async (client) => { await client.query("SET LOCAL session_replication_role=replica"); await client.query(sql); }); }

  async function transaction(work: (client: pg.PoolClient) => Promise<void>) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await work(client);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async function cleanup() {
    await fixture(`
      DELETE FROM platform.outbox_events WHERE property_id='${I.property}';
      DELETE FROM platform.domain_events WHERE property_id='${I.property}';
      DELETE FROM platform.idempotency_keys WHERE property_id='${I.property}';
      DELETE FROM pms.room_blocks WHERE property_id='${I.property}';
      DELETE FROM pms.operational_booking_assignments WHERE property_id='${I.property}';
      DELETE FROM booking.nightly_revenue_evidence WHERE property_id='${I.property}';
      DELETE FROM booking.nightly_revenue_room_scopes WHERE property_id='${I.property}';
      DELETE FROM booking.guest_bookings WHERE property_id='${I.property}';
      DELETE FROM pms.inventory_reservation_statuses WHERE property_id='${I.property}';
      DELETE FROM pms.inventory_reservation_receipts WHERE property_id='${I.property}';
      DELETE FROM pms.inventory_days WHERE property_id='${I.property}';
      DELETE FROM pms.operating_calendar_room_bindings WHERE property_id='${I.property}';
      DELETE FROM pms.operating_calendar_revisions WHERE property_id='${I.property}';
      DELETE FROM pms.rooms WHERE property_id='${I.property}';
      DELETE FROM booking.pricing_v2_offer_terms WHERE property_id='${I.property}';
      DELETE FROM pms.pricing_v2_rooms WHERE property_id='${I.property}';
      DELETE FROM pms.pricing_v2_revisions WHERE property_id='${I.property}';
      DELETE FROM pms.pricing_v2_heads WHERE property_id='${I.property}';
      DELETE FROM pms.room_type_media WHERE property_id='${I.property}';
      DELETE FROM platform.product_audit_events WHERE property_id='${I.property}';
      DELETE FROM pms.rate_plans WHERE property_id='${I.property}';
      DELETE FROM pms.room_types WHERE property_id='${I.property}';
      DELETE FROM pms.linked_inventory_groups WHERE property_id='${I.property}';
      DELETE FROM hotel_catalog.property_locations WHERE property_id='${I.property}';
      DELETE FROM hotel_catalog.properties WHERE id='${I.property}';
    `);
  }
});

// VAY-2361: a booking-page room takes the first free unit of its type by the Assign button's rule,
// so these cases share that rule's suite.
const unitId = (suffix: number) => `23610000-0000-4000-8000-${String(suffix).padStart(12, "0")}`;
const U = {
  property: unitId(1),
  organization: unitId(2),
  user: unitId(3),
  type: unitId(10),
  first: unitId(11),
  second: unitId(12),
  third: unitId(13),
  booking: unitId(20),
};

describe.skipIf(!DATABASE_URL)("PostgreSQL first free unit for booked rooms", () => {
  const pool = new pg.Pool({ connectionString: DATABASE_URL ?? "postgresql://disabled" });
  let others = 0;

  // prettier-ignore
  beforeAll(async () => { const database = new URL(DATABASE_URL!).pathname.replace(/^\//, ""); if (!/(^|[_-])(test|verify)([_-]|$)/i.test(database)) throw new Error("Unsafe test database"); });
  beforeEach(async () => {
    await cleanup();
    await seed();
  });
  // prettier-ignore
  afterAll(async () => { await cleanup(); await pool.end(); });

  it("takes the first unit in calendar order, and a second room the next one", async () => {
    await addRoom(2);
    await expect(assign()).resolves.toEqual([
      { position: 1, status: "assigned", room: "101" },
      { position: 2, status: "assigned", room: "102" },
    ]);
  });

  it("skips a unit another booking holds on an overlapping night", async () => {
    await other(U.first, "2026-09-03", "2026-09-05");
    await expect(assign()).resolves.toEqual([{ position: 1, status: "assigned", room: "102" }]);
  });

  it("takes a unit whose guest leaves on the arrival day", async () => {
    await other(U.first, "2026-09-01", "2026-09-02");
    await expect(assign()).resolves.toEqual([{ position: 1, status: "assigned", room: "101" }]);
  });

  it("skips a unit blocked on one of the nights", async () => {
    await fixture(`INSERT INTO pms.room_blocks (property_id,room_type_id,room_id,starts_on,ends_on,reason)
      VALUES ('${U.property}','${U.type}','${U.first}','2026-09-03','2026-09-03','Repairs');`);
    await expect(assign()).resolves.toEqual([{ position: 1, status: "assigned", room: "102" }]);
  });

  it("leaves the room unassigned when no unit is free", async () => {
    // Two units hold other stays and the third is blocked; occupancy stays within the 3 units.
    await other(U.first, "2026-09-03", "2026-09-04");
    await other(U.second, "2026-09-02", "2026-09-03");
    await fixture(`INSERT INTO pms.room_blocks (property_id,room_type_id,room_id,starts_on,ends_on,reason)
      VALUES ('${U.property}','${U.type}','${U.third}','2026-09-02','2026-09-02','Repairs');`);
    await expect(assign()).resolves.toEqual([{ position: 1, status: "pending", room: null }]);
  });

  it("leaves the room unassigned on a closed night", async () => {
    await fixture(`UPDATE pms.inventory_days SET status='closed',available_count=0
      WHERE property_id='${U.property}' AND stay_date='2026-09-03';`);
    await expect(assign()).resolves.toEqual([{ position: 1, status: "pending", room: null }]);
  });

  async function seed() {
    others = 0;
    await fixture(`
      INSERT INTO hotel_catalog.properties (id,public_id,display_name)
        VALUES ('${U.property}','vay-2361-units','VAY-2361 units');
      INSERT INTO pms.room_types (id,property_id,name,occupancy_limits,base_rate_amount,currency)
        VALUES ('${U.type}','${U.property}','Double','{"total":2}',100,'EUR');
      INSERT INTO pms.rooms (id,property_id,room_type_id,room_number,operational_label_status,sort_order)
        VALUES ('${U.third}','${U.property}','${U.type}','103','verified',2),
               ('${U.first}','${U.property}','${U.type}','101','verified',0),
               ('${U.second}','${U.property}','${U.type}','102','verified',1);
      INSERT INTO pms.operating_calendar_revisions
        (organization_id,property_id,calendar_revision,contract_version,property_profile_revision,
         property_time_zone,schedule_mode,recurring_period_count,room_binding_count,
         default_minimum_stay_nights,idempotency_key_id,domain_event_id,outbox_event_id,
         created_by_user_id,created_at,updated_at)
        VALUES ('${U.organization}','${U.property}',1,'pms-operating-calendar.v1',1,'Europe/Berlin',
          'year_round',0,1,1,gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),
          '${U.user}','${acceptedAt}','${acceptedAt}');
      INSERT INTO pms.operating_calendar_room_bindings
        (property_id,calendar_revision,room_type_id,source_room_facts_revision,
         source_room_units_revision,physical_capacity_count,starting_sellable_limit_count)
        VALUES ('${U.property}',1,'${U.type}',1,1,3,3);
      INSERT INTO pms.inventory_days
        (property_id,room_type_id,stay_date,total_count,assigned_count,blocked_count,
         available_count,status,calendar_revision,inventory_revision,
         generated_sellable_limit_count,effective_sellable_limit_count,
         generated_source_revision,channel_source_revision,manual_source_revision,
         block_source_revision,booking_source_revision,linked_source_revision,linked_stop_sell)
      SELECT '${U.property}','${U.type}',day,3,0,0,3,'open',1,1,3,3,1,0,0,0,1,0,false
      FROM generate_series('2026-09-01'::date,'2026-09-06','1 day') day;
      INSERT INTO booking.guest_bookings
        (id,property_id,public_reference,source_system,source_booking_id,lifecycle_status,
         check_in,check_out,room_count,currency,booking_metadata)
        VALUES ('${U.booking}','${U.property}','UNIT-1','pms','unit-source','confirmed',
          '2026-09-02','2026-09-04',1,'EUR','{}');
    `);
    await addRoom(1);
  }

  async function addRoom(position: number) {
    await fixture(`INSERT INTO pms.operational_booking_assignments
      (property_id,guest_booking_id,room_type_id,position,assignment_status,source,
       stay_evidence_kind,check_in,check_out,adults,children)
      VALUES ('${U.property}','${U.booking}','${U.type}',${position},'pending','manual','exact',
        '2026-09-02','2026-09-04',2,0);
      UPDATE booking.guest_bookings SET room_count=${position} WHERE id='${U.booking}';`);
  }

  async function other(roomId: string, checkIn: string, checkOut: string) {
    const booking = unitId(100 + ++others);
    await fixture(`INSERT INTO booking.guest_bookings
        (id,property_id,public_reference,source_system,source_booking_id,lifecycle_status,
         check_in,check_out,room_count,currency,booking_metadata)
      VALUES ('${booking}','${U.property}','UNIT-OTHER-${others}','pms','other-${others}',
        'confirmed','${checkIn}','${checkOut}',1,'EUR','{}');
      INSERT INTO pms.operational_booking_assignments
        (property_id,guest_booking_id,room_type_id,room_id,position,assignment_status,source,
         stay_evidence_kind,check_in,check_out,adults,children)
      VALUES ('${U.property}','${booking}','${U.type}','${roomId}',1,'assigned','manual','exact',
        '${checkIn}','${checkOut}',1,0);`);
  }

  async function assign() {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await reconcilePmsOccupiedInventory(
        client,
        U.property,
        [{ roomTypeId: U.type, checkIn: "2026-09-01", checkOut: "2026-09-07" }],
        acceptedAt,
      );
      await lockPmsInventoryMutationScope(client, U.property);
      await assignFirstFreeRoomUnits(client, { propertyId: U.property, guestBookingId: U.booking });
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
    const result = await pool.query(
      `SELECT assignment.position,assignment.assignment_status AS status,room.room_number AS room
       FROM pms.operational_booking_assignments assignment
       LEFT JOIN pms.rooms room ON room.id=assignment.room_id
       WHERE assignment.guest_booking_id=$1 ORDER BY assignment.position`,
      [U.booking],
    );
    return result.rows;
  }

  // prettier-ignore
  async function fixture(sql: string) { const client = await pool.connect(); try { await client.query("BEGIN"); await client.query("SET LOCAL session_replication_role=replica"); await client.query(sql); await client.query("COMMIT"); } catch (error) { await client.query("ROLLBACK"); throw error; } finally { client.release(); } }

  async function cleanup() {
    await fixture(`
      DELETE FROM platform.outbox_events WHERE property_id='${U.property}';
      DELETE FROM platform.domain_events WHERE property_id='${U.property}';
      DELETE FROM pms.room_blocks WHERE property_id='${U.property}';
      DELETE FROM pms.operational_booking_assignments WHERE property_id='${U.property}';
      DELETE FROM booking.guest_bookings WHERE property_id='${U.property}';
      DELETE FROM pms.inventory_days WHERE property_id='${U.property}';
      DELETE FROM pms.operating_calendar_room_bindings WHERE property_id='${U.property}';
      DELETE FROM pms.operating_calendar_revisions WHERE property_id='${U.property}';
      DELETE FROM pms.rooms WHERE property_id='${U.property}';
      DELETE FROM pms.room_types WHERE property_id='${U.property}';
      DELETE FROM hotel_catalog.properties WHERE id='${U.property}';
    `);
  }
});
