// Taking a check-in back on PostgreSQL (VAY-2559: Undo of a check-in). Only while every stay is
// still checked in as the check-in left it: a stay a person moved on since (in house, any other
// change), or one checked in without a check-in record, stays as it is.
import { randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { PmsCheckInReverseCommand } from "../routes/pmsOperations.js";
import { createTargetPmsOperationsCommandRepository } from "./pmsOperationsCommandRepository.js";
import { createTargetPmsOperationsReadRepository } from "./pmsOperationsReadModel.js";

const DATABASE_URL = process.env["TEST_DATABASE_URL"];
const acceptedAt = "2026-12-04T10:00:00.000Z";

describe.skipIf(!DATABASE_URL)("PostgreSQL check-in reversal (VAY-2559)", () => {
  const connectionString = DATABASE_URL ?? "postgresql://disabled";
  const pool = new pg.Pool({ connectionString, max: 3 });
  const readRepository = createTargetPmsOperationsReadRepository({ connectionString });
  const repository = createTargetPmsOperationsCommandRepository({
    connectionString,
    pool,
    now: () => new Date(acceptedAt),
    readRepository,
  });
  let propertyId = "";
  let user = "";
  let roomType = "";
  let booking = "";
  /** The booking's stays, by position. */
  let stays: string[] = [];

  const audit = () => ({
    actor: { kind: "user" as const, userId: user, organizationId: user },
    requestId: randomUUID(),
    requestedAt: acceptedAt,
    reason: "Test",
  });
  const checkIn = async (assignmentId?: string) => {
    const key = randomUUID();
    const result = await repository.executeCheckInCommand({
      propertyId,
      guestBookingId: booking,
      commandId: key,
      idempotencyKey: key,
      ...(assignmentId ? { assignmentId } : {}),
      stepResults: [{ step: "id", done: true }],
      pendingFlags: [],
      audit: audit(),
    });
    if (!result.ok) throw new Error(`check-in refused: ${result.code}`);
    return result;
  };
  const reverse = (
    expectedVersion: string,
    extra: Partial<PmsCheckInReverseCommand> = {},
    key = randomUUID(),
  ) =>
    repository.reverseCheckIn!({
      propertyId,
      guestBookingId: booking,
      commandId: key,
      idempotencyKey: key,
      expectedVersion,
      reverse: "check_in",
      audit: audit(),
      ...extra,
    });
  const state = async () =>
    (
      await pool.query<{ status: string; version: string | null; records: number }>(
        `SELECT assignment.assignment_status AS status,
                assignment.assignment_payload ->> 'version' AS version,
                (SELECT count(*)::int FROM pms.booking_checkin_records record
                 WHERE record.assignment_id = assignment.id) AS records
         FROM pms.operational_booking_assignments assignment
         WHERE assignment.guest_booking_id = $1
         ORDER BY assignment.position`,
        [booking],
      )
    ).rows.map((row) => `${row.status}@${row.version ?? "-"}/${row.records}`);
  const audits = async () =>
    (
      await pool.query<{ action: string }>(
        `SELECT action FROM platform.product_audit_events
         WHERE property_id = $1 AND action = 'pms.checkin_reverse'`,
        [propertyId],
      )
    ).rowCount;

  beforeAll(() => {
    if (!/(^|[_-])test([_-]|$)/i.test(new URL(connectionString).pathname)) {
      throw new Error("Test database required");
    }
  });
  beforeEach(async () => {
    [propertyId, user, roomType, booking] = [
      randomUUID(),
      randomUUID(),
      randomUUID(),
      randomUUID(),
    ];
    await pool.query(
      `INSERT INTO hotel_catalog.properties (id, public_id, display_name)
       VALUES ($1::uuid, $1::text, 'TEST ONLY VAY-2559')`,
      [propertyId],
    );
    await pool.query(`INSERT INTO identity.users (id, email) VALUES ($1, $2)`, [
      user,
      `${user}@example.test`,
    ]);
    await pool.query(
      `INSERT INTO pms.room_types (
         id, property_id, name, description, occupancy_limits, room_attributes, active
       ) VALUES ($1, $2, 'Deluxe', '', '{"total":2,"adults":2,"children":0}'::jsonb,
         '{"beds":[{"type":"queen","quantity":1}],"bedrooms":1,"bathrooms":1,
           "bathroomType":"private","size":{"value":20,"unit":"sqm"}}'::jsonb, TRUE)`,
      [roomType, propertyId],
    );
    await pool.query(
      `INSERT INTO booking.guest_bookings
         (id, property_id, public_reference, source_system, source_booking_id, lifecycle_status,
          check_in, check_out, adults, currency, total_amount, balance_amount, booking_metadata,
          booking_channel, direct_booking_source)
       VALUES ($1, $2, $3, 'pms', $3, 'confirmed', '2026-12-04', '2026-12-06', 2, 'EUR', 300,
               300, '{}'::jsonb, 'direct', 'walk_in')`,
      [booking, propertyId, `VAY2559-${booking.slice(0, 8)}`],
    );
    stays = [];
    for (const position of [1, 2]) {
      const room = randomUUID();
      await pool.query(
        `INSERT INTO pms.rooms
           (id, property_id, room_type_id, room_number, status, operational_label_status)
         VALUES ($1, $2, $3, $4, 'available', 'verified')`,
        [room, propertyId, roomType, `${100 + position}`],
      );
      const stay = randomUUID();
      await pool.query(
        `INSERT INTO pms.operational_booking_assignments
           (id, property_id, guest_booking_id, room_type_id, room_id, position,
            assignment_status, channel, source, assignment_payload, assigned_at)
         VALUES ($1, $2, $3, $4, $5, $6, 'assigned', 'booking_com', 'channel',
                 '{"version":"reservation-v1"}'::jsonb, now())`,
        [stay, propertyId, booking, roomType, room, position],
      );
      stays.push(stay);
    }
  });
  afterAll(async () => {
    await readRepository.close?.();
    await pool.end();
  });

  it("takes a check-in back at the version it left, once for a repeated key", async () => {
    await checkIn();
    expect(await state()).toEqual(["checked_in@reservation-v2/1", "checked_in@reservation-v2/1"]);
    const key = randomUUID();
    const reversed = await reverse("reservation-v2", {}, key);
    expect(reversed).toMatchObject({
      ok: true,
      reservation: { checkin: { completedAt: null } },
      commandMeta: { sideEffects: ["audit_event"] },
    });
    expect(await state()).toEqual(["assigned@reservation-v3/0", "assigned@reservation-v3/0"]);
    expect(await audits()).toBe(1);
    // The same key again: the same answer, nothing done twice.
    expect(await reverse("reservation-v2", {}, key)).toMatchObject({ ok: true, replayed: true });
    expect(await audits()).toBe(1);
    // The stay can be checked in again.
    await checkIn();
    expect(await state()).toEqual(["checked_in@reservation-v4/1", "checked_in@reservation-v4/1"]);
  });

  it("takes back one stay's check-in, and leaves the other", async () => {
    await checkIn(stays[0]);
    expect(await reverse("reservation-v2", { assignmentId: stays[0] })).toMatchObject({ ok: true });
    expect(await state()).toEqual(["assigned@reservation-v3/0", "assigned@reservation-v1/0"]);
  });

  it("changes nothing when the stay changed since the check-in", async () => {
    await checkIn();
    // A person's later change moved the version on.
    await pool.query(
      `UPDATE pms.operational_booking_assignments
       SET assignment_payload = jsonb_set(assignment_payload, '{version}', '"reservation-v3"')
       WHERE guest_booking_id = $1`,
      [booking],
    );
    expect(await reverse("reservation-v2")).toMatchObject({
      ok: false,
      statusCode: 409,
      code: "version_conflict",
    });
    expect(await state()).toEqual(["checked_in@reservation-v3/1", "checked_in@reservation-v3/1"]);
    expect(await audits()).toBe(0);
  });

  it("changes nothing for a stay in house, or checked in without a check-in record", async () => {
    await checkIn();
    await pool.query(
      `UPDATE pms.operational_booking_assignments SET assignment_status = 'in_house'
       WHERE id = $1`,
      [stays[1]],
    );
    expect(await reverse("reservation-v2")).toMatchObject({
      ok: false,
      code: "invalid_status_transition",
    });
    expect(await state()).toEqual(["checked_in@reservation-v2/1", "in_house@reservation-v2/1"]);
    // Checked in without vayada's check-in (an imported stay): nothing to take back.
    await pool.query(
      `UPDATE pms.operational_booking_assignments SET assignment_status = 'checked_in'
       WHERE id = $1`,
      [stays[1]],
    );
    await pool.query(`DELETE FROM pms.booking_checkin_records WHERE assignment_id = $1`, [
      stays[1],
    ]);
    expect(await reverse("reservation-v2")).toMatchObject({
      ok: false,
      code: "invalid_status_transition",
    });
    // The other stay's record is still there: the refusal deleted nothing.
    expect(await state()).toEqual(["checked_in@reservation-v2/1", "checked_in@reservation-v2/0"]);
    expect(await audits()).toBe(0);
  });

  it("keeps the check-in of a stay that is over, by the hotel's own calendar", async () => {
    await checkIn();
    await pool.query(
      `INSERT INTO hotel_catalog.property_locations (property_id, timezone)
       VALUES ($1, 'America/New_York')`,
      [propertyId],
    );
    const at = (instant: string) =>
      createTargetPmsOperationsCommandRepository({
        connectionString,
        pool,
        now: () => new Date(instant),
        readRepository,
      }).reverseCheckIn!({
        propertyId,
        guestBookingId: booking,
        commandId: randomUUID(),
        idempotencyKey: randomUUID(),
        expectedVersion: "reservation-v2",
        reverse: "check_in",
        audit: audit(),
      });
    // 12:00 UTC on 7 Dec: the departure day (6 Dec) has passed in New York too.
    expect(await at("2026-12-07T12:00:00.000Z")).toMatchObject({
      ok: false,
      statusCode: 409,
      code: "stay_ended",
    });
    expect(await state()).toEqual(["checked_in@reservation-v2/1", "checked_in@reservation-v2/1"]);
    expect(await audits()).toBe(0);
    // 03:00 UTC on 7 Dec is still 6 Dec, 22:00, in New York: the departure day, so not yet over.
    expect(await at("2026-12-07T03:00:00.000Z")).toMatchObject({ ok: true });
    expect(await state()).toEqual(["assigned@reservation-v3/0", "assigned@reservation-v3/0"]);
  });

  it("answers not found for another property's booking", async () => {
    await checkIn();
    const mine = propertyId;
    propertyId = randomUUID();
    await pool.query(
      `INSERT INTO hotel_catalog.properties (id, public_id, display_name)
       VALUES ($1::uuid, $1::text, 'TEST ONLY VAY-2559 other')`,
      [propertyId],
    );
    expect(await reverse("reservation-v2")).toMatchObject({ code: "reservation_not_found" });
    propertyId = mine;
    expect(await state()).toEqual(["checked_in@reservation-v2/1", "checked_in@reservation-v2/1"]);
  });
});
