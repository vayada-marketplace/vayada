import { randomUUID } from "node:crypto";
import pg from "pg";
import { describe, expect, it } from "vitest";
import { createTargetPmsOperationsCommandRepository } from "../domains/pmsOperationsCommandRepository.js";
import { createTargetPmsOperationsReadRepository } from "../domains/pmsOperationsReadModel.js";
import {
  createPgBookingLifecycleStore,
  runBookingLifecycleSchedulerJobs,
} from "./bookingLifecycle.js";

const url = process.env.TEST_DATABASE_URL;

/**
 * VAY-2630: an accepted bank-transfer request whose guest doesn't pay by the deadline is cancelled
 * by the lifecycle job. Its PMS room assignment is cancelled in the same transaction, as a guest's
 * cancel does: the room is free again, its nights count it no more, and the change is queued for
 * Channex. Where the nights aren't prepared, the booking is still cancelled, as before.
 */
describe.skipIf(!url)("lifecycle cancellation frees the PMS room (PostgreSQL)", () => {
  it("cancels an expired bank transfer's room assignment with the booking, once", async () => {
    const hotel = await expiredBankTransfer({ preparedNights: true });
    try {
      expect(await hotel.state()).toEqual({
        status: "confirmed",
        reason: null,
        assignment: "assigned",
        roomAssigned: true,
        nights: [
          { available: 2, assigned: 1 },
          { available: 2, assigned: 1 },
        ],
        channexChanges: 0,
      });
      // The stay holds the room type: Delete waits for it.
      expect(await hotel.deleteBlockers()).toContain("active_reservations");
      expect(await hotel.sweep()).toHaveLength(1);
      // Cancelled with its room: free again, the nights count it no more, Channex is told, and
      // the room type's Delete no longer waits for the stay.
      expect(await hotel.deleteBlockers()).not.toContain("active_reservations");
      const freed = {
        status: "canceled",
        reason: "accepted_payment_expired",
        assignment: "canceled",
        roomAssigned: false,
        nights: [
          { available: 3, assigned: 0 },
          { available: 3, assigned: 0 },
        ],
        channexChanges: 1,
      };
      expect(await hotel.state()).toEqual(freed);
      // A later sweep changes nothing.
      expect(await hotel.sweep()).toEqual([]);
      expect(await hotel.state()).toEqual(freed);
    } finally {
      await hotel.close();
    }
  });

  it("still cancels the booking where its nights aren't prepared, leaving the room as before", async () => {
    const hotel = await expiredBankTransfer({ preparedNights: false });
    try {
      expect(await hotel.sweep()).toHaveLength(1);
      expect(await hotel.state()).toEqual({
        status: "canceled",
        reason: "accepted_payment_expired",
        assignment: "assigned",
        roomAssigned: true,
        nights: [],
        channexChanges: 0,
      });
    } finally {
      await hotel.close();
    }
  });
});

/**
 * A hotel with one room type of 3 rooms and an accepted, unpaid bank-transfer booking whose 24 hours
 * to pay have passed. The PMS gave the stay a room, as for a booking imported from the old system
 * (its dates are the booking's own). With `preparedNights`, the stay's nights are in the inventory,
 * counting that room.
 */
async function expiredBankTransfer(options: { preparedNights: boolean }) {
  if (!/(^|[_-])test([_-]|$)/i.test(new URL(url!).pathname.slice(1)))
    throw new Error("test database required");
  const pool = new pg.Pool({ connectionString: url, max: 2 });
  const store = createPgBookingLifecycleStore({ connectionString: url!, max: 2 });
  const rooms = createTargetPmsOperationsCommandRepository({
    connectionString: url!,
    readRepository: createTargetPmsOperationsReadRepository({ connectionString: url! }),
  });
  const propertyId = randomUUID(),
    organizationId = randomUUID(),
    roomTypeId = randomUUID(),
    roomId = randomUUID(),
    bookingId = randomUUID();
  const day = (offset: number) => {
    const date = new Date();
    date.setUTCDate(date.getUTCDate() + offset);
    return date.toISOString().slice(0, 10);
  };
  const nights = [day(30), day(31)];
  const [checkIn, checkOut] = [nights[0]!, day(32)];
  const deadline = new Date(Date.now() - 60_000).toISOString();
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    await db.query(
      "INSERT INTO identity.organizations(id,kind,name,slug) VALUES($1::uuid,'hotel_group','Expiry rooms',($1::uuid)::text)",
      [organizationId],
    );
    await db.query(
      "INSERT INTO hotel_catalog.properties(id,public_id,display_name) VALUES($1::uuid,($1::uuid)::text,'Expiry rooms')",
      [propertyId],
    );
    await db.query(
      "INSERT INTO hotel_catalog.property_locations(property_id,timezone) VALUES($1,'Europe/Berlin')",
      [propertyId],
    );
    await db.query(
      `INSERT INTO hotel_catalog.property_contact_channels(property_id,channel_type,value,source_system,purpose)
       VALUES($1,'email','ops@expiry.example.test','platform','operations')`,
      [propertyId],
    );
    await db.query(
      `INSERT INTO pms.room_types(id,property_id,name,occupancy_limits,base_rate_amount,currency)
       VALUES($1,$2,'Expiry room','{"adults":2,"children":1,"total":3}',100,'EUR')`,
      [roomTypeId, propertyId],
    );
    await db.query(
      `INSERT INTO pms.rooms (id, property_id, room_type_id, room_number, status, operational_label_status)
       VALUES ($1::uuid, $2::uuid, $3::uuid, 'E-1', 'available', 'verified')`,
      [roomId, propertyId, roomTypeId],
    );
    if (options.preparedNights) {
      // As the inventory adoption suite: only the calendar's upstream audit rows bypass FKs.
      await db.query("SET LOCAL session_replication_role=replica");
      await db.query(
        `INSERT INTO pms.operating_calendar_revisions
          (organization_id,property_id,calendar_revision,contract_version,property_profile_revision,
           property_time_zone,schedule_mode,recurring_period_count,room_binding_count,default_minimum_stay_nights,
           idempotency_key_id,domain_event_id,outbox_event_id,created_by_user_id,created_at,updated_at)
         VALUES($1,$2,1,'pms-operating-calendar.v1',1,'Europe/Berlin','year_round',0,1,1,
           gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),now(),now())`,
        [organizationId, propertyId],
      );
      await db.query(
        `INSERT INTO pms.operating_calendar_room_bindings
          (property_id,calendar_revision,room_type_id,source_room_facts_revision,source_room_units_revision,
           physical_capacity_count,starting_sellable_limit_count)
         VALUES($1,1,$2,1,1,3,3)`,
        [propertyId, roomTypeId],
      );
      await db.query("SET LOCAL session_replication_role=origin");
      await db.query(
        `INSERT INTO pms.inventory_days
          (property_id,room_type_id,stay_date,total_count,available_count,assigned_count,calendar_revision,
           inventory_revision,generated_sellable_limit_count,effective_sellable_limit_count,
           generated_source_revision,channel_source_revision,manual_source_revision,block_source_revision,
           booking_source_revision)
         SELECT $1,$2,day,3,2,1,1,1,3,3,1,0,0,0,0 FROM unnest($3::date[]) day`,
        [propertyId, roomTypeId, nights],
      );
    }
    // Accepted in the PMS: the hotel confirmed the request, and the 24 hours to pay have passed.
    await db.query(
      `INSERT INTO booking.guest_bookings
        (id,property_id,public_reference,source_system,source_booking_id,lifecycle_status,payment_status,
         check_in,check_out,adults,children,room_count,currency,total_amount,balance_amount,
         expected_payment_method,booking_metadata)
       VALUES($1::uuid,$2,$1::text,'booking',$1::text,'confirmed','unpaid',$3,$4,2,0,1,'EUR',200,200,
         'bank_transfer',$5)`,
      [
        bookingId,
        propertyId,
        checkIn,
        checkOut,
        {
          paymentMethod: "bank_transfer",
          acceptanceMode: "request",
          acceptedPaymentDeadlineAt: deadline,
        },
      ],
    );
    await db.query(
      `INSERT INTO booking.booking_guests(guest_booking_id,guest_role,first_name,last_name,email)
       VALUES($1,'booker','Bank','Guest','guest@expiry.example.test')`,
      [bookingId],
    );
    await db.query(
      `INSERT INTO pms.operational_booking_assignments (
         property_id, guest_booking_id, room_type_id, rate_plan_id, room_id, position,
         assignment_status, channel, source, assignment_payload, assigned_at,
         stay_evidence_kind, check_in, check_out, adults, children
       ) VALUES ($1::uuid,$2::uuid,$3::uuid,NULL,$4::uuid,1,'assigned','direct','migration',
         '{"version":"v1"}'::jsonb,now(),'summary_only',NULL,NULL,NULL,NULL)`,
      [propertyId, bookingId, roomTypeId, roomId],
    );
    await db.query("COMMIT");
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  } finally {
    db.release();
  }

  return {
    async sweep() {
      const result = await runBookingLifecycleSchedulerJobs(store, {
        now: new Date(),
        run: ["pendingBookingExpiry"],
      });
      expect(
        result.runs.flatMap((run) => run.failures).filter((f) => f.guestBookingId === bookingId),
      ).toEqual([]);
      return result.runs
        .flatMap((run) => run.mutations)
        .filter((mutation) => mutation.guestBookingId === bookingId && mutation.applied);
    },
    async state() {
      return (
        await pool.query(
          `SELECT b.lifecycle_status AS status, b.cancellation_reason AS reason,
             a.assignment_status AS assignment, a.room_id IS NOT NULL AS "roomAssigned",
             COALESCE((SELECT json_agg(json_build_object('available',d.available_count,
                 'assigned',d.assigned_count) ORDER BY d.stay_date)
               FROM pms.inventory_days d WHERE d.property_id=b.property_id),'[]'::json) AS nights,
             (SELECT count(*)::int FROM platform.domain_events e
              WHERE e.event_type='pms.inventory.changed'
                AND e.event_key LIKE 'pms.host-action:booking.lifecycle-sweep:booking:' || b.id || ':%')
               AS "channexChanges"
           FROM booking.guest_bookings b
           JOIN pms.operational_booking_assignments a ON a.guest_booking_id=b.id
           WHERE b.id=$1`,
          [bookingId],
        )
      ).rows[0];
    },
    /** What Delete on the room type waits for (its retirement check), by code. */
    async deleteBlockers() {
      const impact = await rooms.inspectRoomTypeRetirement(propertyId, roomTypeId);
      return impact?.blockers.map((blocker) => blocker.code) ?? [];
    },
    async close() {
      await store.close?.();
      await rooms.close?.();
      await pool.end();
    },
  };
}
