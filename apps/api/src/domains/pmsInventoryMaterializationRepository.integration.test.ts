import {
  CHANNEX_MANAGEMENT_WORKER_ROLE,
  channexManagementWorkerPrivileges,
} from "../jobs/channexManagementWorkerPrivileges.js";
import { appendExternalNightlyRevenueEconomics } from "./financeOtaCommissionEvidence.js";
import { readChannexOfferSyncProblems } from "./pricingPublicationFreshness.js";
import { captureChannexAlterationFinance } from "./channexAlterationFinance.js";
import { hasBookingFinancialEvidence } from "./financeBookingAlterationGuard.js";
import { createTargetPmsOperationsCommandRepository } from "./pmsOperationsCommandRepository.js";
import { createTargetPmsOperationsReadRepository } from "./pmsOperationsReadModel.js";
import {
  claimChannexRoomAvailability,
  prepareChannexRoomAvailabilityEvidence,
  reconcileCurrentChannexRoomAvailability,
} from "./channexRoomAvailabilityEvidence.js";
import {
  prepareChannexRoomAvailabilityReceiptPersistence,
  prepareChannexRoomAvailabilityTransportFailurePersistence,
} from "./channexRoomAvailabilityReceiptStore.js";
import { prepareChannexRoomAvailabilityDispatch } from "./channexRoomAvailabilityDispatch.js";
import {
  lockCurrentChannexRoomAvailability,
  prepareNextChannexRoomAvailabilityDispatch,
} from "./channexRoomAvailabilityCoordinator.js";
import { reconcilePendingChannexRoomAvailability } from "./channexPendingRoomAvailabilityReconciliation.js";
import { reconcilePendingChannexRoomAvailabilityBatch } from "./channexRoomAvailabilityBatch.js";
import { channexFreeRoomsFirst, type ChannexFreeRoomsFirstMode } from "./channexFreeRoomsFirst.js";
import { channexPropertyLocalDate } from "./channexInitialAriDate.js";
import { createPgPmsChannexManagementWorkerStore } from "../jobs/pmsChannexManagementWorkerStore.js";
import { createPgChannexAriSchedule } from "../jobs/pmsChannexAriSchedule.js";
import { runPmsChannexManagementWorkerOnce } from "../jobs/pmsChannexManagementWorker.js";
import { createPmsChannexManagementTargetState } from "../jobs/pmsChannexManagementTargetState.js";
import { createChannexManagementProvider } from "../integrations/channexManagement.js";
import { createPgChannexManagementPlanPort } from "../integrations/channexManagementPlans.js";
import { advancePublishedChannexOfferCreates } from "./channexPublishedOfferCreate.js";
import { dispatchNextChannexClosedUpload } from "./channexNextClosedUpload.js";
import { reconcilePendingChannexUploads } from "./channexPendingUploadReconciliation.js";
import { activatePublishedChannexOffers } from "./replacementPricingOfferOwners.js";
import {
  prepareNextChannexOfferAriDelivery,
  reconcilePendingChannexOfferAriDeliveries,
} from "./channexOfferAriDelivery.js";
import { createChannexSelfServeSetup } from "./channexSelfServeSetup.js";
import { lockBookingPricingTermsSource } from "./bookingPricingOfferTerms.js";
import { lockFinanceReplacementPricingReadiness } from "./financeReplacementPricingReadiness.js";
import { lockFinanceReplacementPricingSource } from "./financeReplacementPricingSource.js";
import { lockPmsReplacementPricingRoomSource } from "./pmsReplacementPricingRoomSource.js";
import {
  createReplacementChargeDeclarationStore,
  replacementChargeFingerprint,
} from "./replacementChargeDeclarations.js";
import type { ReplacementOfferTerms } from "@vayada/domain-booking";
import type { RequestContext } from "@vayada/backend-auth";
import { ChannexAriTaskPendingError } from "../integrations/channexAriTaskReadback.js";
import { createHotelSetupOrdinaryLoginFixture } from "../hotelSetupOrdinaryLogin.fixture.js";
import { createTargetPmsInventoryReservationPort } from "./pmsInventoryReservation.js";
import { createHash, randomUUID } from "node:crypto";
import { runChannexBookingJobs } from "../jobs/channexBookings.js";
import { checkChannexAvailabilityDrift } from "../jobs/channexAvailabilityDrift.js";
import { persistChannexAssignments } from "./channexBookingAssignments.js";
import { applyChannexAlterationRevision } from "./channexAlterationRevision.js";

import {
  PMS_OPERATING_CALENDAR_CONTRACT_VERSION,
  createPmsOperatingCalendarSourceRevision,
  parsePmsOperatingCalendarConfigurationSnapshot,
  planPmsInventoryMaterialization,
  type PmsInventoryMaterializationCommand,
  type PmsOperatingCalendarConfigurationSnapshot,
  type PmsOperatingCalendarPropertyProfileEvidencePort,
  type PmsOperatingCalendarReadPort,
  type RoomCapacityReadPort,
} from "@vayada/domain-pms";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  createPgPmsInventoryMaterializationRepository,
  lockPmsInventoryDaysForMaterialization,
  persistPmsInventoryMaterializationDays,
  type PmsInventoryMaterializationAuthorizationPort,
  type PmsInventoryMaterializationRepository,
  type PmsInventoryMaterializationRepositoryClient,
} from "./pmsInventoryMaterializationRepository.js";

import { assertChannexAlterationAvailability } from "./channexAlterationAvailability.js";
import { reconcilePmsOccupiedInventory } from "./pmsOccupiedInventory.js";

// The sync's window, 499 nights; the self-serve walk below sends four of them, one POST each.
const horizon = vi.hoisted(() => ({ daysAhead: 498 }));
vi.mock("../jobs/pmsChannexAriHorizon.js", () => ({
  get DEFAULT_FULL_ARI_DAYS_AHEAD() {
    return horizon.daysAhead;
  },
}));

const TEST_DATABASE_URL = process.env["TEST_DATABASE_URL"];
const ACCEPTED_AT = new Date("2026-08-04T09:00:00.000Z");

type Fixture = Readonly<{
  organizationId: string;
  propertyId: string;
  roomTypeId: string;
  actorUserId: string;
  configurations: ReadonlyMap<number, PmsOperatingCalendarConfigurationSnapshot>;
  calendarState: {
    currentRevision: number;
    stale: boolean;
    readCount: number;
    staleOnRead: number | null;
    addedRoomTypeId: string | null;
  };
  capacityState: { revision: number; count: number };
  profileState: { available: boolean; revision: number; timeZone: string | null };
  authorizationState: { allowed: boolean };
  authorize: ReturnType<typeof vi.fn>;
  repository: PmsInventoryMaterializationRepository;
  workerRepository: (connectionString: string) => PmsInventoryMaterializationRepository;
}>;

describe.skipIf(!TEST_DATABASE_URL)("PostgreSQL PMS inventory materialization repository", () => {
  const adminPool = new pg.Pool({
    connectionString: TEST_DATABASE_URL ?? "postgresql://integration-test-disabled",
  });
  let admin: pg.PoolClient;
  const repositories: PmsInventoryMaterializationRepository[] = [];
  const alterationBookings: string[] = [];
  const channelPool = new pg.Pool({ connectionString: TEST_DATABASE_URL });

  beforeAll(async () => {
    assertSafeTestDatabase(TEST_DATABASE_URL!);
    admin = await adminPool.connect();
  });

  afterAll(async () => {
    await Promise.all(repositories.map((repository) => repository.close()));
    await admin.query("BEGIN; SET LOCAL session_replication_role=replica");
    for (const table of ["product_audit_events", "dead_letter_events", "job_attempts"]) {
      await admin.query(
        `DELETE FROM platform.${table} WHERE job_id IN (SELECT id FROM platform.jobs WHERE payload->>'propertyId' IN (SELECT property_id::text FROM booking.guest_bookings WHERE id=ANY($1::uuid[])))`,
        [alterationBookings],
      );
    }
    await admin.query(
      "DELETE FROM platform.jobs WHERE payload->>'propertyId' IN (SELECT property_id::text FROM booking.guest_bookings WHERE id=ANY($1::uuid[]))",
      [alterationBookings],
    );
    await admin.query(
      "DELETE FROM booking.booking_change_requests WHERE guest_booking_id = ANY($1::uuid[])",
      [alterationBookings],
    );
    await admin.query(
      "DELETE FROM finance.airbnb_provider_snapshots WHERE guest_booking_id=ANY($1::uuid[])",
      [alterationBookings],
    );
    await admin.query("COMMIT");
    admin.release();
    await adminPool.end();
    await channelPool.end();
  });

  it("checks Airbnb alterations against real materialization and canonical assignments", async () => {
    const additionalType = randomUUID(),
      additionalExternal = randomUUID();
    const fixture = await createFixture(admin, repositories, [2], [additionalType]);
    const { propertyId, roomTypeId } = fixture;
    const connectionId = randomUUID(),
      externalRoom = randomUUID(),
      bookingId = randomUUID();
    alterationBookings.push(bookingId);
    await admin.query(
      `INSERT INTO pms.rooms(property_id,room_type_id,room_number)
      VALUES($1,$2,'A'),($1,$2,'B'),($1,$3,'C'),($1,$3,'D')`,
      [propertyId, roomTypeId, additionalType],
    );
    await admin.query(
      `INSERT INTO pms.channel_connections(id,property_id,provider,connection_status)
      VALUES($1,$2,'channex','connected')`,
      [connectionId, propertyId],
    );
    await admin.query(
      `INSERT INTO pms.channel_room_type_mappings(property_id,connection_id,room_type_id,external_room_type_id)
      VALUES($1,$2,$3,$4),($1,$2,$5,$6)`,
      [propertyId, connectionId, roomTypeId, externalRoom, additionalType, additionalExternal],
    );
    expect(
      await fixture.repository.materializeInventory(
        materializationCommand(fixture, "airbnb-materialized", 1, "2026-08-04", "2026-08-06"),
      ),
    ).toMatchObject({ ok: true, outcome: "applied" });
    await admin.query(
      `UPDATE pms.inventory_days SET rate_gate_open=TRUE, inventory_revision=inventory_revision+1, generated_pricing_source_fingerprint=repeat('a',64) WHERE property_id=$1`,
      [propertyId],
    );
    async function book(id: string, from: string, to: string) {
      await admin.query(
        `INSERT INTO booking.guest_bookings(id,property_id,public_reference,booking_channel,lifecycle_status,check_in,check_out,room_count,currency)
        VALUES($1::uuid,$2,$1::text,'airbnb','confirmed',$3,$4,2,'EUR')`,
        [id, propertyId, from, to],
      );
      await admin.query(
        `INSERT INTO pms.operational_booking_assignments(property_id,guest_booking_id,room_type_id,position,source,check_in,check_out,stay_evidence_kind,adults,children,room_id)
        VALUES($1,$2,$3,1,'channel',$4,$5,'exact',1,0,(SELECT id FROM pms.rooms WHERE property_id=$1 AND room_number='A')),($1,$2,$3,2,'channel',$4,$5,'exact',1,0,(SELECT id FROM pms.rooms WHERE property_id=$1 AND room_number='B'))`,
        [propertyId, id, roomTypeId, from, to],
      );
      await admin.query("BEGIN");
      try {
        await reconcilePmsOccupiedInventory(
          admin,
          propertyId,
          [{ roomTypeId, checkIn: from, checkOut: to }],
          ACCEPTED_AT.toISOString(),
        );
        await admin.query("COMMIT");
      } catch (error) {
        await admin.query("ROLLBACK");
        throw error;
      }
    }
    await book(bookingId, "2026-08-04", "2026-08-06");
    const input = {
      propertyId,
      bookingId,
      changes: {
        requestedCheckIn: "2026-08-04",
        requestedCheckOut: "2026-08-06",
        rooms: [{ roomTypeId: externalRoom }, { roomTypeId: externalRoom }],
        channex: { connectionId },
      },
    };
    async function check() {
      await admin.query("BEGIN");
      try {
        const beforeCheck = await admin.query(
          `SELECT to_jsonb(day) AS data FROM pms.inventory_days day WHERE property_id=$1 ORDER BY room_type_id,stay_date`,
          [propertyId],
        );
        let availabilityError: unknown;
        try {
          await assertChannexAlterationAvailability(admin, input);
        } catch (error) {
          availabilityError = error;
        }
        expect(
          (
            await admin.query(
              `SELECT to_jsonb(day) AS data FROM pms.inventory_days day WHERE property_id=$1 ORDER BY room_type_id,stay_date`,
              [propertyId],
            )
          ).rows,
        ).toEqual(beforeCheck.rows);
        if (availabilityError) throw availabilityError;
      } finally {
        await admin.query("ROLLBACK");
      }
    }
    const before = await admin.query(
      `SELECT to_jsonb(day) AS data FROM pms.inventory_days day WHERE property_id=$1 ORDER BY room_type_id,stay_date`,
      [propertyId],
    );
    await expect(check()).resolves.toBeUndefined();
    expect(
      (
        await admin.query(
          `SELECT to_jsonb(day) AS data FROM pms.inventory_days day WHERE property_id=$1 ORDER BY room_type_id,stay_date`,
          [propertyId],
        )
      ).rows,
    ).toEqual(before.rows);
    input.changes.requestedCheckOut = "2026-08-07";
    await expect(check()).resolves.toBeUndefined();
    async function prepareRevision(checkout: string) {
      const externalProperty = randomUUID(),
        providerBookingId = randomUUID();
      const requestId = randomUUID(),
        revisionId = randomUUID();
      await admin.query(
        `INSERT INTO pms.channel_binding_claims(property_id,provider,external_property_id,claim_state,claim_source) VALUES($1,'channex',$2,'active','repair')`,
        [propertyId, externalProperty],
      );
      const bindingGeneration = (
        await admin.query(
          `UPDATE pms.channel_connections SET external_property_id=$2 WHERE id=$1 RETURNING binding_generation`,
          [connectionId, externalProperty],
        )
      ).rows[0].binding_generation as string;
      const original = (
        await admin.query(
          `SELECT check_in::text,check_out::text,total_amount::text,adults,children FROM booking.guest_bookings WHERE id=$1`,
          [bookingId],
        )
      ).rows[0];
      const changes = {
        ...input.changes,
        requestedCheckOut: checkout,
        providerBookingId,
        oldCheckIn: original.check_in,
        oldCheckOut: original.check_out,
        oldTotal: original.total_amount,
        oldAdults: original.adults,
        oldChildren: original.children,
        requestedAdults: 2,
        requestedChildren: 0,
        currency: "EUR",
        newTotal: "25.00",
        rooms: [
          { roomTypeId: externalRoom, adults: 1, children: 0 },
          { roomTypeId: externalRoom, adults: 1, children: 0 },
        ],
        channex: {
          eventId: randomUUID(),
          connectionId,
          bindingGeneration,
          providerPropertyId: externalProperty,
          providerState: "accepted",
        },
      };
      await admin.query(
        `INSERT INTO booking.booking_change_requests(id,guest_booking_id,request_type,requested_by,requested_changes)
        VALUES($1,$2,'date_change','guest',$3)`,
        [requestId, bookingId, changes],
      );
      const scope = {
        propertyId,
        bookingId,
        connectionId,
        bindingGeneration,
        providerPropertyId: externalProperty,
      };
      const revision = {
        id: revisionId,
        attributes: {
          booking_id: providerBookingId,
          property_id: externalProperty,
          status: "modified",
          arrival_date: "2026-08-04",
          departure_date: checkout,
          currency: "EUR",
          amount: "25.00",
          rooms: [
            { room_type_id: externalRoom, occupancy: { adults: 1, children: 0 } },
            { room_type_id: externalRoom, occupancy: { adults: 1, children: 0 } },
          ],
        },
      };
      return { scope, revision, requestId, revisionId, providerBookingId };
    }
    // Count/type changes use real materialization and preserve slot history.
    await admin.query("BEGIN");
    try {
      const change = await prepareRevision("2026-08-06");
      const ratePlan = randomUUID();
      await admin.query(
        "INSERT INTO pms.rate_plans(id,property_id,room_type_id,code,name,currency) VALUES($1,$2,$3,'AIRBNB','Airbnb','EUR')",
        [ratePlan, propertyId, roomTypeId],
      );
      await admin.query(
        "UPDATE pms.operational_booking_assignments SET rate_plan_id=$2,assignment_status='assigned',assigned_at=now() WHERE guest_booking_id=$1",
        [bookingId, ratePlan],
      );
      const originalSlots = (
        await admin.query(
          "SELECT id,room_id FROM pms.operational_booking_assignments WHERE guest_booking_id=$1 ORDER BY position",
          [bookingId],
        )
      ).rows;
      async function changeRooms(externalTypes: ReturnType<typeof randomUUID>[]) {
        const original = (
          await admin.query(
            "SELECT check_in::text,check_out::text,total_amount::text,adults,children FROM booking.guest_bookings WHERE id=$1",
            [bookingId],
          )
        ).rows[0];
        change.revision.id = randomUUID();
        change.revision.attributes.rooms = externalTypes.map((room_type_id) => ({
          room_type_id,
          occupancy: { adults: 1, children: 0 },
        }));
        await admin.query(
          `UPDATE booking.booking_change_requests SET status='pending',requested_changes=requested_changes || $2::jsonb WHERE id=$1`,
          [
            change.requestId,
            JSON.stringify({
              oldCheckIn: original.check_in,
              oldCheckOut: original.check_out,
              oldTotal: original.total_amount,
              oldAdults: original.adults,
              oldChildren: original.children,
              rooms: externalTypes.map((roomTypeId) => ({ roomTypeId, adults: 1, children: 0 })),
            }),
          ],
        );
        return applyChannexAlterationRevision(admin, change.scope, change.revision);
      }
      await expect(changeRooms([externalRoom])).resolves.toBe(true);
      let slots = (
        await admin.query(
          "SELECT id,room_id,assignment_status,assignment_payload FROM pms.operational_booking_assignments WHERE guest_booking_id=$1 ORDER BY position",
          [bookingId],
        )
      ).rows;
      expect(slots[0].room_id).toBe(originalSlots[0].room_id);
      expect(slots[1]).toMatchObject({
        id: originalSlots[1].id,
        assignment_status: "released",
        assignment_payload: { channexAlterationReleased: true },
      });
      await expect(changeRooms([externalRoom, externalRoom])).resolves.toBe(true);
      slots = (
        await admin.query(
          "SELECT id,room_id,assignment_status,assignment_payload FROM pms.operational_booking_assignments WHERE guest_booking_id=$1 ORDER BY position",
          [bookingId],
        )
      ).rows;
      expect(slots[1]).toMatchObject({
        id: originalSlots[1].id,
        room_id: null,
        assignment_status: "pending",
        assignment_payload: { version: "reservation-v2" },
      });
      expect(slots[1].assignment_payload.channexAlterationReleased).toBeUndefined();
      // A third room of the same type exceeds capacity, even with own-booking credit.
      await expect(changeRooms([externalRoom, externalRoom, externalRoom])).rejects.toThrow(
        "alteration_rooms_unavailable",
      );
      await expect(changeRooms([externalRoom, externalRoom, additionalExternal])).resolves.toBe(
        true,
      );
      expect(
        (
          await admin.query(
            "SELECT DISTINCT assignment_payload->>'version' AS version FROM pms.operational_booking_assignments WHERE guest_booking_id=$1 AND assignment_status<>'released'",
            [bookingId],
          )
        ).rows,
      ).toEqual([{ version: "reservation-v3" }]);
      expect(
        (
          await admin.query("SELECT room_count FROM booking.guest_bookings WHERE id=$1", [
            bookingId,
          ])
        ).rows[0].room_count,
      ).toBe(3);
      await expect(changeRooms([additionalExternal, externalRoom])).resolves.toBe(true);
      slots = (
        await admin.query(
          "SELECT id,room_id,room_type_id,rate_plan_id,assigned_at,assignment_status FROM pms.operational_booking_assignments WHERE guest_booking_id=$1 ORDER BY position",
          [bookingId],
        )
      ).rows;
      expect(slots[0]).toMatchObject({
        id: originalSlots[0].id,
        room_id: null,
        room_type_id: additionalType,
        rate_plan_id: null,
        assigned_at: null,
        assignment_status: "pending",
      });
      expect(slots[2].assignment_status).toBe("released");
      expect(
        (
          await admin.query(
            "SELECT room_type_id,assigned_count FROM pms.inventory_days WHERE property_id=$1 AND stay_date='2026-08-04' ORDER BY room_type_id",
            [propertyId],
          )
        ).rows,
      ).toEqual(
        [roomTypeId, additionalType]
          .sort()
          .map((room_type_id) => ({ room_type_id, assigned_count: 1 })),
      );
      expect(
        (
          await admin.query(
            "SELECT count(*)::int AS count FROM platform.outbox_events WHERE property_id=$1 AND outbox_key LIKE $2",
            [propertyId, `channex.alteration.applied:${change.requestId}:${change.revision.id}:%`],
          )
        ).rows[0].count,
      ).toBe(6);
      await expect(
        applyChannexAlterationRevision(admin, change.scope, change.revision),
      ).resolves.toBe(false);
      await expect(changeRooms([additionalExternal])).resolves.toBe(true);
      expect(
        (
          await admin.query(
            "SELECT assigned_count FROM pms.inventory_days WHERE property_id=$1 AND room_type_id=$2 AND stay_date='2026-08-04'",
            [propertyId, roomTypeId],
          )
        ).rows[0].assigned_count,
      ).toBe(0);
      // Run the actual booking-wide command in a nested transaction, then restore the fixture.
      await admin.query("SAVEPOINT before_no_show");
      const commands = createTargetPmsOperationsCommandRepository({
        connectionString: TEST_DATABASE_URL!,
        readRepository: createTargetPmsOperationsReadRepository({
          connectionString: TEST_DATABASE_URL!,
          pool: admin,
        }),
        pool: {
          end: async () => {},
          connect: async () => ({
            release() {},
            query: <T extends pg.QueryResultRow>(text: string, values?: readonly unknown[]) =>
              admin.query<T>(
                text === "BEGIN"
                  ? "SAVEPOINT operational_command"
                  : text === "COMMIT"
                    ? "RELEASE SAVEPOINT operational_command"
                    : text === "ROLLBACK"
                      ? "ROLLBACK TO SAVEPOINT operational_command"
                      : text,
                values ? [...values] : undefined,
              ),
          }),
        },
      });
      const commandId = randomUUID();
      expect(
        await commands.executeNoShowCommand({
          propertyId,
          guestBookingId: bookingId,
          commandId,
          idempotencyKey: commandId,
          expectedVersion: "reservation-v5",
          audit: {
            actor: {
              kind: "user",
              userId: fixture.actorUserId,
              organizationId: fixture.organizationId,
            },
            requestId: commandId,
            reason: "Synthetic alteration regression",
            requestedAt: ACCEPTED_AT.toISOString(),
          },
        }),
      ).toMatchObject({ ok: true });
      expect(
        (
          await admin.query(
            "SELECT position,assignment_payload->>'operationalStatus' AS status FROM pms.operational_booking_assignments WHERE guest_booking_id=$1 ORDER BY position",
            [bookingId],
          )
        ).rows,
      ).toEqual([
        { position: 1, status: "no_show" },
        { position: 2, status: null },
        { position: 3, status: null },
      ]);
      await admin.query("ROLLBACK TO SAVEPOINT before_no_show");
      // Unrelated canceled slots cannot be revived by a count increase.
      await admin.query(
        "UPDATE pms.operational_booking_assignments SET assignment_status='canceled' WHERE guest_booking_id=$1 AND position=3",
        [bookingId],
      );
      await expect(
        changeRooms([additionalExternal, externalRoom, additionalExternal]),
      ).rejects.toThrow("alteration_revision_assignment_unsupported");
    } finally {
      await admin.query("ROLLBACK");
    }
    await admin.query("BEGIN");
    try {
      const change = await prepareRevision("2026-08-07");
      await admin.query(
        `UPDATE booking.booking_change_requests SET requested_changes=requested_changes || '{"newTotal":null,"priceDifference":null}'::jsonb WHERE id=$1`,
        [change.requestId],
      );
      for (const amount of [undefined, null, "", "-1.00", "NaN", "10000000000000.00", "25.001"]) {
        await expect(
          applyChannexAlterationRevision(admin, change.scope, {
            ...change.revision,
            attributes: { ...change.revision.attributes, amount },
          }),
        ).rejects.toThrow();
      }
      await expect(
        applyChannexAlterationRevision(admin, change.scope, {
          ...change.revision,
          attributes: { ...change.revision.attributes, currency: "USD" },
        }),
      ).rejects.toThrow("alteration_revision_proposal_mismatch");
      expect(
        (
          await admin.query(
            "SELECT check_out::text,total_amount::text FROM booking.guest_bookings WHERE id=$1",
            [bookingId],
          )
        ).rows[0],
      ).toEqual({ check_out: "2026-08-06", total_amount: "0.00" });
      await admin.query(
        "UPDATE booking.booking_change_requests SET requested_changes=requested_changes - 'newTotal' WHERE id=$1",
        [change.requestId],
      );
      await expect(
        applyChannexAlterationRevision(admin, change.scope, change.revision),
      ).rejects.toThrow();
      await admin.query(
        `UPDATE booking.booking_change_requests SET requested_changes=requested_changes || '{"newTotal":null}'::jsonb WHERE id=$1`,
        [change.requestId],
      );
      // An explicit provider zero is valid; a missing amount above is not zero.
      change.revision.attributes.amount = "0.00";
      await expect(
        applyChannexAlterationRevision(admin, change.scope, change.revision),
      ).resolves.toBe(true);
      expect(
        (
          await admin.query(
            "SELECT status,requested_changes->'newTotal' AS quote,requested_changes->'priceDifference' AS difference FROM booking.booking_change_requests WHERE id=$1",
            [change.requestId],
          )
        ).rows[0],
      ).toEqual({ status: "accepted", quote: null, difference: null });
    } finally {
      await admin.query("ROLLBACK");
    }
    for (const evidence of ["revenue", "payment", "folio"]) {
      await admin.query("BEGIN");
      try {
        await admin.query(
          "UPDATE booking.guest_bookings SET total_amount=25,balance_amount=15 WHERE id=$1",
          [bookingId],
        );
        const change = await prepareRevision("2026-08-07");
        if (evidence === "revenue") {
          await admin.query(
            "INSERT INTO booking.nightly_revenue_room_scopes(property_id,room_type_id) VALUES($1,$2)",
            [propertyId, roomTypeId],
          );
          await admin.query(
            `INSERT INTO booking.nightly_revenue_evidence(property_id,guest_booking_id,room_type_id,stay_date,recognized_on,currency,gross_room_amount,occupied_room_nights,economic_event,lifecycle_state,source_kind,evidence_quality,source_revision,command_key)
            VALUES($1,$2,$3,'2026-08-04','2026-08-04','EUR',25,1,'room_night','confirmed','ota','exact',1,$4)`,
            [propertyId, bookingId, roomTypeId, randomUUID()],
          );
        } else if (evidence === "payment") {
          await admin.query(
            "INSERT INTO finance.payments(property_id,guest_booking_id,payment_kind,status,amount,currency) VALUES($1,$2,'deposit','paid',10,'EUR')",
            [propertyId, bookingId],
          );
        } else {
          await admin.query(
            "INSERT INTO finance.folios(property_id,guest_booking_id) VALUES($1,$2)",
            [propertyId, bookingId],
          );
        }
        async function financialSnapshot() {
          return (
            await admin.query(
              `SELECT
            (SELECT jsonb_agg(to_jsonb(row)) FROM booking.nightly_revenue_evidence row WHERE guest_booking_id=$1) AS revenue,
            (SELECT jsonb_agg(to_jsonb(row)) FROM finance.payments row WHERE guest_booking_id=$1) AS payments,
            (SELECT jsonb_agg(to_jsonb(row)) FROM finance.folios row WHERE guest_booking_id=$1) AS folios`,
              [bookingId],
            )
          ).rows;
        }
        const beforeFinance = await financialSnapshot();
        const beforeInventory = (
          await admin.query(
            "SELECT to_jsonb(day) FROM pms.inventory_days day WHERE property_id=$1 ORDER BY room_type_id,stay_date",
            [propertyId],
          )
        ).rows;
        await expect(
          applyChannexAlterationRevision(admin, change.scope, change.revision),
        ).rejects.toThrow("alteration_finance_reconciliation_required");
        expect(
          (
            await admin.query(
              "SELECT check_out::text,total_amount::text,balance_amount::text FROM booking.guest_bookings WHERE id=$1",
              [bookingId],
            )
          ).rows[0],
        ).toEqual({ check_out: "2026-08-06", total_amount: "25.00", balance_amount: "15.00" });
        expect(
          (
            await admin.query("SELECT status FROM booking.booking_change_requests WHERE id=$1", [
              change.requestId,
            ])
          ).rows[0].status,
        ).toBe("pending");
        expect(
          (
            await admin.query(
              "SELECT to_jsonb(day) FROM pms.inventory_days day WHERE property_id=$1 ORDER BY room_type_id,stay_date",
              [propertyId],
            )
          ).rows,
        ).toEqual(beforeInventory);
        expect(await financialSnapshot()).toEqual(beforeFinance);
        // Even an unchanged total cannot attest to unchanged nightly/tax evidence.
        change.revision.attributes.departure_date = "2026-08-06";
        await admin.query(
          `UPDATE booking.booking_change_requests SET requested_changes=requested_changes || '{"requestedCheckOut":"2026-08-06"}'::jsonb WHERE id=$1`,
          [change.requestId],
        );
        await expect(
          applyChannexAlterationRevision(admin, change.scope, change.revision),
        ).rejects.toThrow("alteration_finance_reconciliation_required");
        expect(
          (
            await admin.query(
              "SELECT adults,balance_amount::text FROM booking.guest_bookings WHERE id=$1",
              [bookingId],
            )
          ).rows[0],
        ).toEqual({ adults: 1, balance_amount: "15.00" });
        expect(await financialSnapshot()).toEqual(beforeFinance);
      } finally {
        await admin.query("ROLLBACK");
      }
    }
    await admin.query("BEGIN");
    try {
      await admin.query(
        "UPDATE booking.guest_bookings SET total_amount=25,balance_amount=15 WHERE id=$1",
        [bookingId],
      );
      const change = await prepareRevision("2026-08-06");
      await expect(
        applyChannexAlterationRevision(admin, change.scope, change.revision),
      ).resolves.toBe(true);
      expect(
        (
          await admin.query("SELECT balance_amount::text FROM booking.guest_bookings WHERE id=$1", [
            bookingId,
          ])
        ).rows[0].balance_amount,
      ).toBe("15.00");
    } finally {
      await admin.query("ROLLBACK");
    }
    // Application assertions run before rollback, against actual materialized inventory.
    await admin.query("BEGIN");
    try {
      const { scope, revision, requestId, revisionId } = await prepareRevision("2026-08-07");
      const historic = randomUUID();
      await admin.query(
        `INSERT INTO booking.guest_bookings(id,property_id,public_reference,booking_channel,lifecycle_status,check_in,check_out,currency)
        VALUES($1::uuid,$2,$1::text,'airbnb','confirmed','2026-08-01','2026-08-02','EUR')`,
        [historic, propertyId],
      );
      await admin.query(
        `INSERT INTO pms.operational_booking_assignments(property_id,guest_booking_id,room_type_id,source,room_id)
        VALUES($1,$2,$3,'channel',(SELECT id FROM pms.rooms WHERE property_id=$1 AND room_number='A'))`,
        [propertyId, historic, roomTypeId],
      );
      await expect(
        applyChannexAlterationRevision(admin, scope, {
          ...revision,
          attributes: { ...revision.attributes, amount: "26.00" },
        }),
      ).rejects.toThrow("alteration_revision_proposal_mismatch");
      expect(
        (
          await admin.query(`SELECT status FROM booking.booking_change_requests WHERE id=$1`, [
            requestId,
          ])
        ).rows[0].status,
      ).toBe("pending");
      await admin.query(
        `UPDATE booking.booking_change_requests SET requested_changes=jsonb_set(requested_changes,'{channex,providerState}','"pending"') WHERE id=$1`,
        [requestId],
      );
      await expect(applyChannexAlterationRevision(admin, scope, revision)).rejects.toThrow(
        "alteration_revision_acceptance_unconfirmed",
      );
      await admin.query(
        `UPDATE booking.booking_change_requests SET requested_changes=jsonb_set(requested_changes,'{channex,providerState}','"accepted"') WHERE id=$1`,
        [requestId],
      );
      await admin.query(
        `UPDATE pms.operational_booking_assignments SET assignment_payload='{"version":"reservation-v3"}' WHERE guest_booking_id=$1`,
        [bookingId],
      );
      expect(await applyChannexAlterationRevision(admin, scope, revision)).toBe(true);
      expect(
        (
          await admin.query(
            `SELECT assignment_payload->>'version' AS version FROM pms.operational_booking_assignments WHERE guest_booking_id=$1`,
            [bookingId],
          )
        ).rows,
      ).toEqual([{ version: "reservation-v4" }, { version: "reservation-v4" }]);
      expect(
        (
          await admin.query(
            `SELECT check_out::text,total_amount::text,adults FROM booking.guest_bookings WHERE id=$1`,
            [bookingId],
          )
        ).rows[0],
      ).toEqual({ check_out: "2026-08-07", total_amount: "25.00", adults: 2 });
      expect(
        (
          await admin.query(
            `SELECT check_out::text FROM pms.operational_booking_assignments WHERE guest_booking_id=$1`,
            [bookingId],
          )
        ).rows,
      ).toEqual([{ check_out: "2026-08-07" }, { check_out: "2026-08-07" }]);
      expect(
        (
          await admin.query(
            `SELECT assigned_count FROM pms.inventory_days WHERE property_id=$1 AND room_type_id=$2 AND stay_date='2026-08-06'`,
            [propertyId, roomTypeId],
          )
        ).rows[0].assigned_count,
      ).toBe(2);
      expect(
        (
          await admin.query(
            `SELECT status,requested_changes#>>'{channex,appliedRevisionId}' AS revision FROM booking.booking_change_requests WHERE id=$1`,
            [requestId],
          )
        ).rows[0],
      ).toEqual({ status: "accepted", revision: revisionId });
      const after = (
        await admin.query(
          `SELECT to_jsonb(day) AS data FROM pms.inventory_days day WHERE property_id=$1 ORDER BY room_type_id,stay_date`,
          [propertyId],
        )
      ).rows;
      expect(await applyChannexAlterationRevision(admin, scope, revision)).toBe(false);
      expect(
        (
          await admin.query(
            `SELECT count(*)::int AS count FROM platform.outbox_events WHERE property_id=$1 AND correlation_id=$2`,
            [propertyId, requestId],
          )
        ).rows[0].count,
      ).toBe(3);
      expect(
        (
          await admin.query(
            `SELECT to_jsonb(day) AS data FROM pms.inventory_days day WHERE property_id=$1 ORDER BY room_type_id,stay_date`,
            [propertyId],
          )
        ).rows,
      ).toEqual(after);
    } finally {
      await admin.query("ROLLBACK");
    }
    const applied = await prepareRevision("2026-08-05");
    await admin.query(
      "UPDATE booking.guest_bookings SET source_system='pms',source_booking_id=$2 WHERE id=$1",
      [bookingId, `channex:${propertyId}:${applied.providerBookingId}`],
    );
    await admin.query(
      `INSERT INTO pms.channel_booking_mappings(property_id,connection_id,guest_booking_id,external_booking_id,channel,channel_room_index,sync_status)
      VALUES($1,$2,$3,$4,'channex',0,'active'),($1,$2,$3,$4,'channex',1,'active')`,
      [propertyId, connectionId, bookingId, applied.providerBookingId],
    );
    const syntheticRatePlanId = randomUUID();
    const providerRevision = {
      ...applied.revision,
      attributes: {
        ...applied.revision.attributes,
        rooms: applied.revision.attributes.rooms.map((room) => ({
          ...room,
          rate_plan_id: syntheticRatePlanId,
          amount: "18.75",
          days: { "2026-08-04": "18.75" },
          taxes: [],
        })),
        ota_name: "Airbnb",
        channel_id: randomUUID(),
        ota_commission: "3.75",
        inserted_at: new Date().toISOString(),
      },
    };
    const queueRevision = async () =>
      (
        await admin.query(
          `INSERT INTO platform.jobs(job_key,queue_name,job_type,tenant_scope,resource_product,resource_type,resource_id,payload)
      VALUES($1,'pms.channex.webhooks','channex.ingest-booking','external','pms','channel_booking',$2,$3) RETURNING id`,
          [
            randomUUID(),
            applied.providerBookingId,
            {
              propertyId,
              providerPropertyId: applied.scope.providerPropertyId,
              channelBookingId: applied.providerBookingId,
              revision: providerRevision.id,
              revisionSource: "webhook_hint",
              pullRequired: true,
              rawPayload: { event: "booking" },
            },
          ],
        )
      ).rows[0].id as string;
    let acknowledgements = 0;
    let financeEnabled = false;
    let settingsState: "valid" | "missing" | "wrong_binding" = "valid";
    const runRevision = () =>
      runChannexBookingJobs(TEST_DATABASE_URL!, {
        apiBaseUrl: "https://staging.channex.io",
        apiKey: "synthetic-key",
        ownsMutation: () => true,
        applyAirbnbAlterations: true,
        ...(financeEnabled
          ? {
              airbnbFinanceSettings: async (
                _client: unknown,
                identity: {
                  propertyId: string;
                  connectionId: string;
                  bindingGeneration: string;
                  providerPropertyId: string;
                  providerBookingId: string;
                  providerChannelId: string;
                  providerRevisionId: string;
                  providerRevisionAt: string;
                },
              ) =>
                settingsState === "missing"
                  ? null
                  : {
                      ...identity,
                      bindingGeneration:
                        settingsState === "wrong_binding"
                          ? randomUUID()
                          : identity.bindingGeneration,
                      reference: "synthetic-verified-settings",
                      booking_amount_settings: "Payout Amount" as const,
                      cohost_payout_calculations: false,
                    },
            }
          : {}),
        limit: 1,
        fetch: async (_url, init) => {
          if (init?.method === "POST") {
            expect(
              (
                await admin.query(
                  `SELECT check_out::text FROM booking.guest_bookings WHERE id=$1`,
                  [bookingId],
                )
              ).rows[0].check_out,
            ).toBe("2026-08-05");
            acknowledgements++;
            return Response.json({});
          }
          return Response.json({ data: [providerRevision] });
        },
      });
    const jobId = await queueRevision();
    providerRevision.attributes.amount = "26.00";
    expect(await runRevision()).toMatchObject({ retryScheduled: 1 });
    expect(acknowledgements).toBe(0);
    expect(
      (
        await admin.query(
          `SELECT job_metadata->>'lastErrorCode' AS code FROM platform.jobs WHERE id=$1`,
          [jobId],
        )
      ).rows[0].code,
    ).toBe("alteration_revision_proposal_mismatch");
    providerRevision.attributes.amount = "37.50";
    await admin.query(
      `UPDATE booking.booking_change_requests SET requested_changes=requested_changes || '{"newTotal":null,"priceDifference":null}'::jsonb WHERE id=$1`,
      [applied.requestId],
    );
    await admin.query(`UPDATE platform.jobs SET run_after=now() WHERE id=$1`, [jobId]);
    const financePayment = randomUUID();
    await admin.query(
      "INSERT INTO finance.payments(id,property_id,guest_booking_id,payment_kind,status,amount,currency) VALUES($1,$2,$3,'deposit','pending',10,'EUR')",
      [financePayment, propertyId, bookingId],
    );
    try {
      expect(await runRevision()).toMatchObject({ retryScheduled: 1 });
      expect(acknowledgements).toBe(0);
      expect(
        (
          await admin.query(
            "SELECT job_metadata->>'lastErrorCode' AS code FROM platform.jobs WHERE id=$1",
            [jobId],
          )
        ).rows[0].code,
      ).toBe("alteration_finance_reconciliation_required");
    } finally {
      await admin.query("DELETE FROM finance.payments WHERE id=$1", [financePayment]);
    }
    await admin.query("UPDATE platform.jobs SET run_after=now() WHERE id=$1", [jobId]);
    financeEnabled = true;
    await admin.query(
      "INSERT INTO hotel_catalog.property_locations(property_id,timezone) VALUES($1,'Europe/Berlin')",
      [propertyId],
    );
    await admin.query("UPDATE platform.jobs SET max_attempts=10 WHERE id=$1", [jobId]);
    for (const invalid of ["missing", "wrong_binding"] as const) {
      settingsState = invalid;
      await admin.query("UPDATE platform.jobs SET run_after=now() WHERE id=$1", [jobId]);
      expect(await runRevision()).toMatchObject({ retryScheduled: 1 });
      expect(acknowledgements).toBe(0);
      expect(
        (
          await admin.query("SELECT check_out::text FROM booking.guest_bookings WHERE id=$1", [
            bookingId,
          ])
        ).rows[0].check_out,
      ).toBe("2026-08-06");
      expect(
        (
          await admin.query(
            "SELECT count(*)::int n FROM finance.airbnb_provider_snapshots WHERE guest_booking_id=$1",
            [bookingId],
          )
        ).rows[0].n,
      ).toBe(0);
      expect(
        (
          await admin.query(
            "SELECT job_metadata->>'lastErrorCode' code FROM platform.jobs WHERE id=$1",
            [jobId],
          )
        ).rows[0].code,
      ).toBe("alteration_finance_settings_unavailable");
    }
    settingsState = "valid";
    await admin.query("UPDATE platform.jobs SET run_after=now() WHERE id=$1", [jobId]);
    const trigger = `alteration_fail_${bookingId.replaceAll("-", "")}`;
    await admin.query(
      `CREATE FUNCTION pms.${trigger}() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN IF NEW.property_id='${propertyId}'::uuid THEN RAISE EXCEPTION 'synthetic mapping failure'; END IF; RETURN NEW; END$$; CREATE TRIGGER ${trigger} BEFORE INSERT ON pms.channel_booking_mappings FOR EACH ROW EXECUTE FUNCTION pms.${trigger}()`,
    );
    try {
      expect(await runRevision()).toMatchObject({ retryScheduled: 1 });
      expect(acknowledgements).toBe(0);
      expect(
        (
          await admin.query(
            "SELECT total_amount::text,balance_amount::text,booking_metadata->>'airbnbMoneyStatus' AS money_status FROM booking.guest_bookings WHERE id=$1",
            [bookingId],
          )
        ).rows[0],
      ).toEqual({ total_amount: "0.00", balance_amount: "0.00", money_status: null });
      expect(
        (
          await admin.query(
            "SELECT count(*)::int n FROM finance.airbnb_provider_snapshots WHERE guest_booking_id=$1",
            [bookingId],
          )
        ).rows[0].n,
      ).toBe(0);
      expect(
        (
          await admin.query(
            "SELECT count(*)::int n FROM finance.ota_commission_evidence WHERE guest_booking_id=$1",
            [bookingId],
          )
        ).rows[0].n,
      ).toBe(0);
      expect(
        (
          await admin.query(
            "SELECT count(*)::int n FROM booking.nightly_revenue_evidence WHERE guest_booking_id=$1",
            [bookingId],
          )
        ).rows[0].n,
      ).toBe(0);
      expect(
        (
          await admin.query(`SELECT check_out::text FROM booking.guest_bookings WHERE id=$1`, [
            bookingId,
          ])
        ).rows[0].check_out,
      ).toBe("2026-08-06");
      expect(
        (
          await admin.query(`SELECT status FROM booking.booking_change_requests WHERE id=$1`, [
            applied.requestId,
          ])
        ).rows[0].status,
      ).toBe("pending");
      expect(
        (
          await admin.query(
            `SELECT count(*)::int AS count FROM platform.outbox_events WHERE correlation_id=$1`,
            [applied.requestId],
          )
        ).rows[0].count,
      ).toBe(0);
    } finally {
      await admin.query(
        `DROP TRIGGER ${trigger} ON pms.channel_booking_mappings; DROP FUNCTION pms.${trigger}()`,
      );
    }
    await admin.query(`UPDATE platform.jobs SET run_after=now() WHERE id=$1`, [jobId]);
    expect(await runRevision()).toMatchObject({ succeeded: 1 });
    expect(
      (
        await admin.query(
          `SELECT assigned_count FROM pms.inventory_days WHERE property_id=$1 AND stay_date='2026-08-05'`,
          [propertyId],
        )
      ).rows[0].assigned_count,
    ).toBe(0);
    const appliedInventory = (
      await admin.query(
        `SELECT to_jsonb(day) AS data FROM pms.inventory_days day WHERE property_id=$1 ORDER BY room_type_id,stay_date`,
        [propertyId],
      )
    ).rows;
    await queueRevision();
    expect(await runRevision()).toMatchObject({ succeeded: 1 });
    expect(acknowledgements).toBe(2);
    expect(
      (
        await admin.query(
          "SELECT count(*)::int n FROM finance.airbnb_provider_snapshots WHERE guest_booking_id=$1",
          [bookingId],
        )
      ).rows[0].n,
    ).toBe(1);
    expect(
      (
        await admin.query(
          "SELECT provider_booking_amount::text,ota_commission::text,amount_basis FROM finance.airbnb_current_provider_amounts WHERE guest_booking_id=$1",
          [bookingId],
        )
      ).rows[0],
    ).toEqual({
      provider_booking_amount: "37.5000",
      ota_commission: "3.7500",
      amount_basis: "Payout Amount",
    });
    expect(
      (
        await admin.query(
          "SELECT count(*)::int n,sum(provider_nightly_amount)::text total FROM finance.airbnb_current_provider_nights WHERE guest_booking_id=$1",
          [bookingId],
        )
      ).rows[0],
    ).toEqual({ n: 2, total: "37.5000" });
    const appliedProviderRevision = providerRevision.id;
    {
      financeEnabled = false;
      providerRevision.id = randomUUID();
      providerRevision.attributes.inserted_at = new Date(Date.now() + 1000).toISOString();
      const unsupported = await queueRevision();
      expect(await runRevision()).toMatchObject({ deadLettered: 1 });
      expect(acknowledgements).toBe(2);
      expect(
        (
          await admin.query(
            "SELECT job_metadata->>'lastErrorCode' code FROM platform.jobs WHERE id=$1",
            [unsupported],
          )
        ).rows[0].code,
      ).toBe("alteration_finance_settings_required");
    }
    expect(
      (
        await admin.query(
          "SELECT total_amount::text,balance_amount::text,booking_metadata->>'airbnbMoneyStatus' AS money_status FROM booking.guest_bookings WHERE id=$1",
          [bookingId],
        )
      ).rows[0],
    ).toEqual({ total_amount: "0.00", balance_amount: "0.00", money_status: "unverified" });
    // Restore the untracked synthetic fixture for the existing generic lifecycle regressions.
    await admin.query("BEGIN; SET LOCAL session_replication_role=replica");
    await admin.query("DELETE FROM finance.ota_commission_evidence WHERE guest_booking_id=$1", [
      bookingId,
    ]);
    await admin.query("DELETE FROM booking.nightly_revenue_evidence WHERE guest_booking_id=$1", [
      bookingId,
    ]);
    await admin.query("DELETE FROM finance.airbnb_provider_snapshots WHERE guest_booking_id=$1", [
      bookingId,
    ]);
    await admin.query("COMMIT");
    financeEnabled = false;
    await admin.query(
      "UPDATE booking.guest_bookings SET total_amount=37.5,balance_amount=37.5,booking_metadata=booking_metadata-'airbnbMoneyStatus' WHERE id=$1",
      [bookingId],
    );
    providerRevision.id = appliedProviderRevision;
    expect(
      (
        await admin.query(
          "SELECT total_amount::text,balance_amount::text FROM booking.guest_bookings WHERE id=$1",
          [bookingId],
        )
      ).rows[0],
    ).toEqual({ total_amount: "37.50", balance_amount: "37.50" });
    expect(
      (
        await admin.query(
          "SELECT requested_changes->'newTotal' AS quote,requested_changes->'priceDifference' AS difference FROM booking.booking_change_requests WHERE id=$1",
          [applied.requestId],
        )
      ).rows[0],
    ).toEqual({ quote: null, difference: null });
    expect(
      (
        await admin.query(
          `SELECT to_jsonb(day) AS data FROM pms.inventory_days day WHERE property_id=$1 ORDER BY room_type_id,stay_date`,
          [propertyId],
        )
      ).rows,
    ).toEqual(appliedInventory);
    expect(
      (
        await admin.query(
          `SELECT count(*)::int AS count FROM platform.outbox_events WHERE correlation_id=$1`,
          [applied.requestId],
        )
      ).rows[0].count,
    ).toBe(3);
    // Exercise an actual alteration followed by ordinary assignment writes in one rollback scope.
    await admin.query("BEGIN");
    try {
      const rateId = randomUUID();
      await admin.query(
        "INSERT INTO pms.rate_plans(id,property_id,room_type_id,code,name,currency) VALUES($1,$2,$3,'compat','Compatibility','EUR')",
        [rateId, propertyId, roomTypeId],
      );
      await admin.query(
        "INSERT INTO pms.channel_rate_plan_mappings(property_id,connection_id,room_type_id,rate_plan_id,external_room_type_id,external_rate_plan_id) VALUES($1,$2,$3,$4,$5,$6)",
        [propertyId, connectionId, roomTypeId, rateId, externalRoom, syntheticRatePlanId],
      );
      await admin.query(
        'UPDATE pms.operational_booking_assignments SET room_id=NULL,assigned_at=NULL,assignment_status=\'pending\',rate_plan_id=$2,assignment_payload=assignment_payload||\'{"version":"provider-before","channexRevision":"provider-before"}\'::jsonb WHERE guest_booking_id=$1',
        [bookingId, rateId],
      );
      const reducedRequest = randomUUID();
      await admin.query(
        `INSERT INTO booking.booking_change_requests(id,guest_booking_id,request_type,requested_by,requested_changes)
        SELECT $1::uuid,guest_booking_id,request_type,requested_by,jsonb_set(requested_changes,'{channex,eventId}',to_jsonb($1::uuid::text)) || jsonb_build_object(
          'oldCheckOut','2026-08-05','oldTotal','37.50','newTotal','37.50','oldAdults',2,'oldChildren',0,
          'rooms',jsonb_build_array(requested_changes->'rooms'->0))
        FROM booking.booking_change_requests WHERE id=$2`,
        [reducedRequest, applied.requestId],
      );
      const reducedRevision = {
        ...providerRevision,
        id: randomUUID(),
        attributes: {
          ...providerRevision.attributes,
          rooms: [providerRevision.attributes.rooms[0]!],
        },
      };
      await expect(
        applyChannexAlterationRevision(admin, applied.scope, {
          ...reducedRevision,
          attributes: {
            ...reducedRevision.attributes,
            rooms: [{ ...reducedRevision.attributes.rooms[0]!, checkout_date: "2026-08-06" }],
          },
        }),
      ).rejects.toThrow("alteration_revision_proposal_mismatch");
      await admin.query("SAVEPOINT prior_staff_edit");
      await admin.query(
        'UPDATE pms.operational_booking_assignments SET assignment_payload=assignment_payload||\'{"version":"staff-edited"}\'::jsonb WHERE guest_booking_id=$1',
        [bookingId],
      );
      await expect(
        applyChannexAlterationRevision(admin, applied.scope, reducedRevision),
      ).resolves.toBe(true);
      const staffSlot = (
        await admin.query(
          "SELECT assignment_payload AS payload FROM pms.operational_booking_assignments WHERE guest_booking_id=$1 AND position=1",
          [bookingId],
        )
      ).rows[0];
      expect(staffSlot.payload.channexRevision).toBe("provider-before");
      expect(staffSlot.payload.version).not.toBe(staffSlot.payload.channexRevision);
      await admin.query("ROLLBACK TO SAVEPOINT prior_staff_edit");
      await expect(
        applyChannexAlterationRevision(admin, applied.scope, reducedRevision),
      ).resolves.toBe(true);
      const readSlots = async () =>
        (
          await admin.query(
            "SELECT id,position,assignment_status AS status,room_id,assigned_at,assignment_payload AS payload FROM pms.operational_booking_assignments WHERE guest_booking_id=$1 ORDER BY position",
            [bookingId],
          )
        ).rows;
      await admin.query(
        "UPDATE pms.operational_booking_assignments SET room_id=(SELECT id FROM pms.rooms WHERE property_id=$2 AND room_number='B'),assigned_at=now() WHERE guest_booking_id=$1 AND position=2",
        [bookingId, propertyId],
      );
      const reduced = await readSlots();
      expect(reduced[0].payload.channexRevision).toBe(reduced[0].payload.version);
      expect(reduced[0].payload.channexStay).toMatchObject({
        externalRoomTypeId: externalRoom,
        externalRatePlanId: syntheticRatePlanId,
        checkOut: "2026-08-05",
        adults: 1,
      });
      expect(reduced[1].status).toBe("released");
      const roomStay = {
        externalRoomTypeId: externalRoom,
        externalRatePlanId: syntheticRatePlanId,
        checkIn: "2026-08-04",
        checkOut: "2026-08-05",
        adults: 1,
        children: 0,
      };
      const generic = (rooms = [roomStay], canceled = false) =>
        persistChannexAssignments(admin, {
          propertyId,
          connectionId,
          bookingId,
          providerBookingId: applied.providerBookingId,
          revisionId: randomUUID(),
          channel: "airbnb",
          canceled,
          rooms,
        });
      await expect(generic()).resolves.toBe(false);
      expect(await readSlots()).toEqual(reduced);
      await admin.query("SAVEPOINT staff_edit");
      await admin.query(
        'UPDATE pms.operational_booking_assignments SET assignment_payload=assignment_payload||\'{"version":"staff-edited"}\'::jsonb WHERE id=$1',
        [reduced[0].id],
      );
      // VAY-2665: the OTA's change applies to a room the hotel chose, and the room stays the hotel's.
      await expect(generic([{ ...roomStay, adults: 2 }])).resolves.toBe(true);
      expect((await readSlots())[0]).toMatchObject({
        status: reduced[0].status,
        room_id: reduced[0].room_id,
      });
      await admin.query("ROLLBACK TO SAVEPOINT staff_edit");
      await expect(generic([{ ...roomStay, adults: 2 }])).resolves.toBe(true);
      expect((await readSlots())[1]).toEqual(reduced[1]);
      await expect(generic([{ ...roomStay, adults: 2 }])).resolves.toBe(false);
      await admin.query("SAVEPOINT reuse_slot");
      await admin.query("UPDATE booking.guest_bookings SET room_count=2 WHERE id=$1", [bookingId]);
      await expect(generic([roomStay, roomStay])).resolves.toBe(true);
      const reused = await readSlots();
      expect(reused[1]).toMatchObject({
        id: reduced[1].id,
        status: "pending",
        room_id: null,
        assigned_at: null,
      });
      expect(reused[1].payload.channexAlterationReleased).toBeUndefined();
      await admin.query("ROLLBACK TO SAVEPOINT reuse_slot");
      // A manually released slot must still block ordinary writes.
      await admin.query("SAVEPOINT untrusted_release");
      await admin.query(
        "UPDATE pms.operational_booking_assignments SET assignment_payload=assignment_payload-'channexAlterationReleased' WHERE id=$1",
        [reduced[1].id],
      );
      await expect(generic([], true)).rejects.toThrow("operational_assignment_conflict");
      await admin.query("ROLLBACK TO SAVEPOINT untrusted_release");
      await expect(generic([], true)).resolves.toBe(true);
      const canceled = await readSlots();
      expect(canceled[0].status).toBe("canceled");
      expect(canceled[1]).toEqual(reduced[1]);
      expect(
        (
          await admin.query(
            "SELECT assigned_count FROM pms.inventory_days WHERE property_id=$1 AND room_type_id=$2 AND stay_date='2026-08-04'",
            [propertyId, roomTypeId],
          )
        ).rows[0].assigned_count,
      ).toBe(0);
    } finally {
      await admin.query("ROLLBACK");
    }
    await book(randomUUID(), "2026-08-06", "2026-08-07");
    await expect(check()).rejects.toThrow("alteration_rooms_unavailable");
    input.changes.requestedCheckOut = "2026-08-06";
    // Changed units make the inventory not current; room details would not (VAY-2150).
    await admin.query(
      `UPDATE pms.room_types SET room_units_revision=room_units_revision+1 WHERE id=$1`,
      [roomTypeId],
    );
    await expect(check()).rejects.toThrow("alteration_inventory_not_current");
    // Full tracked sequence: accepted alteration, ordinary modification, cancellation and replay.
    financeEnabled = true;
    await admin.query(
      "UPDATE pms.room_types SET room_units_revision=room_units_revision-1 WHERE id=$1",
      [roomTypeId],
    );
    await admin.query(
      "UPDATE booking.guest_bookings SET source_system='pms',source_booking_id=$2 WHERE id=$1",
      [bookingId, `channex:${propertyId}:${applied.providerBookingId}`],
    );
    const workerRate = randomUUID(),
      workerRequest = randomUUID();
    await admin.query(
      "INSERT INTO pms.rate_plans(id,property_id,room_type_id,code,name,currency) VALUES($1,$2,$3,'worker-compat','Worker compatibility','EUR')",
      [workerRate, propertyId, roomTypeId],
    );
    await admin.query(
      "INSERT INTO pms.channel_rate_plan_mappings(property_id,connection_id,room_type_id,rate_plan_id,external_room_type_id,external_rate_plan_id) VALUES($1,$2,$3,$4,$5,$6)",
      [propertyId, connectionId, roomTypeId, workerRate, externalRoom, syntheticRatePlanId],
    );
    await admin.query(
      `INSERT INTO booking.booking_change_requests(id,guest_booking_id,request_type,requested_by,requested_changes)
      SELECT $1::uuid,guest_booking_id,request_type,requested_by,jsonb_set(requested_changes,'{channex,eventId}',to_jsonb($1::uuid::text)) || jsonb_build_object(
        'oldCheckOut','2026-08-05','oldTotal','37.50','newTotal','37.50','oldAdults',2,'oldChildren',0,
        'rooms',jsonb_build_array(requested_changes->'rooms'->0))
      FROM booking.booking_change_requests WHERE id=$2`,
      [workerRequest, applied.requestId],
    );
    providerRevision.attributes.rooms = [providerRevision.attributes.rooms[0]!];
    Object.assign(providerRevision.attributes.rooms[0]!, { days: { "2026-08-04": "37.50" } });
    let followup = 0;
    const nextWorkerRevision = async () => {
      providerRevision.id = randomUUID();
      providerRevision.attributes.inserted_at = new Date(
        Date.now() + ++followup * 1000,
      ).toISOString();
      const nextJob = await queueRevision();
      const result = await runRevision();
      expect(
        result,
        JSON.stringify(
          (await admin.query("SELECT job_metadata FROM platform.jobs WHERE id=$1", [nextJob])).rows,
        ),
      ).toMatchObject({ succeeded: 1 });
    };
    const rejectTrackedRevision = async (code: string) => {
      providerRevision.id = randomUUID();
      providerRevision.attributes.inserted_at = new Date(
        Date.now() + ++followup * 1000,
      ).toISOString();
      const before = (
        await admin.query(
          "SELECT lifecycle_status,total_amount::text FROM booking.guest_bookings WHERE id=$1",
          [bookingId],
        )
      ).rows[0];
      const snapshots = (
        await admin.query(
          "SELECT count(*)::int n FROM finance.airbnb_provider_snapshots WHERE guest_booking_id=$1",
          [bookingId],
        )
      ).rows[0].n;
      const ackBefore = acknowledgements;
      const failedJob = await queueRevision();
      await admin.query("UPDATE platform.jobs SET max_attempts=1 WHERE id=$1", [failedJob]);
      expect(await runRevision()).toMatchObject({ deadLettered: 1 });
      expect(
        (
          await admin.query(
            "SELECT job_metadata->>'lastErrorCode' code FROM platform.jobs WHERE id=$1",
            [failedJob],
          )
        ).rows[0].code,
      ).toBe(code);
      expect(acknowledgements).toBe(ackBefore);
      expect(
        (
          await admin.query(
            "SELECT lifecycle_status,total_amount::text FROM booking.guest_bookings WHERE id=$1",
            [bookingId],
          )
        ).rows[0],
      ).toEqual(before);
      expect(
        (
          await admin.query(
            "SELECT count(*)::int n FROM finance.airbnb_provider_snapshots WHERE guest_booking_id=$1",
            [bookingId],
          )
        ).rows[0].n,
      ).toBe(snapshots);
    };
    const originalRule = randomUUID();
    await admin.query(
      "INSERT INTO finance.commission_rules(id,property_id,rule_scope,product,commission_type,percentage_rate,starts_at,source_system,ota_channel,revision) VALUES($1,$2,'property','pms','percentage',10,'2026-01-01','finance','airbnb',1)",
      [originalRule, propertyId],
    );
    await nextWorkerRevision();
    const historicalRevision = structuredClone(providerRevision);
    expect(await hasBookingFinancialEvidence(admin, { propertyId, bookingId }, true)).toBe(false);
    expect(await hasBookingFinancialEvidence(admin, { propertyId, bookingId })).toBe(true);
    await admin.query("BEGIN; SET LOCAL session_replication_role=replica");
    try {
      await admin.query("DELETE FROM finance.ota_commission_evidence WHERE guest_booking_id=$1", [
        bookingId,
      ]);
      expect(await hasBookingFinancialEvidence(admin, { propertyId, bookingId }, true)).toBe(true);
    } finally {
      await admin.query("ROLLBACK");
    }
    // Only a new time zone conflicts with the calendar; other profile edits don't (VAY-2150).
    const zone = (
      await admin.query<{ timezone: string }>(
        "SELECT timezone FROM hotel_catalog.property_locations WHERE property_id=$1",
        [propertyId],
      )
    ).rows[0]!.timezone;
    await admin.query(
      "UPDATE hotel_catalog.property_locations SET timezone='Asia/Kolkata' WHERE property_id=$1",
      [propertyId],
    );
    await rejectTrackedRevision("nightly_revenue_evidence_conflict");
    await admin.query(
      "UPDATE hotel_catalog.property_locations SET timezone=$2 WHERE property_id=$1",
      [propertyId, zone],
    );
    // Ordinary modifications must roll back canonical changes when evidence is unavailable.
    providerRevision.attributes.amount = "40.00";
    settingsState = "missing";
    await rejectTrackedRevision("alteration_finance_settings_unavailable");
    settingsState = "valid";
    const protectedPayment = randomUUID();
    await admin.query(
      "INSERT INTO finance.payments(id,property_id,guest_booking_id,payment_kind,status,amount,currency) VALUES($1,$2,$3,'deposit','pending',10,'EUR')",
      [protectedPayment, propertyId, bookingId],
    );
    await rejectTrackedRevision("alteration_finance_reconciliation_required");
    await admin.query("DELETE FROM finance.payments WHERE id=$1", [protectedPayment]);
    providerRevision.attributes.amount = "37.50";
    const originalRevenue = (
      await admin.query(
        "SELECT id FROM booking.nightly_revenue_evidence WHERE guest_booking_id=$1 ORDER BY source_revision LIMIT 1",
        [bookingId],
      )
    ).rows[0].id;
    await admin.query("BEGIN");
    try {
      await appendExternalNightlyRevenueEconomics(
        admin,
        {
          propertyId,
          guestBookingId: bookingId,
          sourceKind: "ota",
          sourceBookingReference: `channex:${propertyId}:${applied.providerBookingId}`,
          idempotencyKey: randomUUID(),
          lines: [
            {
              roomTypeId,
              stayDate: "2026-08-04",
              recognizedOn: "2026-08-04",
              grossRoomAmount: "100.00",
              occupiedRoomNights: 0,
              economicEvent: "correction",
              lifecycleState: "corrected",
              evidenceQuality: "exact",
              linePosition: 1,
              correctsEvidenceId: originalRevenue,
            },
          ],
        },
        {
          source: {
            ownerDomain: "hotel_catalog",
            entityType: "property_profile",
            entityId: propertyId,
            revision: "profile:1",
          },
          timeZone: "Europe/Berlin",
        },
      );
      await admin.query("COMMIT");
    } catch (error) {
      await admin.query("ROLLBACK");
      throw error;
    }
    // A later rule must not replace the original correction chain's 10% rule.
    await admin.query("UPDATE finance.commission_rules SET ends_at='2026-07-01' WHERE id=$1", [
      originalRule,
    ]);
    await admin.query(
      "INSERT INTO finance.commission_rules(property_id,rule_scope,product,commission_type,percentage_rate,starts_at,source_system,ota_channel,revision) VALUES($1,'property','pms','percentage',99,'2026-07-01','finance','airbnb',2)",
      [propertyId],
    );
    const releasedHistory = (
      await admin.query(
        "SELECT to_jsonb(a) AS data FROM pms.operational_booking_assignments a WHERE guest_booking_id=$1 AND position=2",
        [bookingId],
      )
    ).rows;
    expect(releasedHistory[0].data.assignment_status).toBe("released");
    providerRevision.attributes.amount = "40.00";
    providerRevision.attributes.rooms[0]!.amount = "40.00";
    Object.assign(providerRevision.attributes.rooms[0]!, { days: { "2026-08-04": "40.00" } });
    await nextWorkerRevision();
    expect(
      (
        await admin.query(
          "SELECT provider_booking_amount::text amount FROM finance.airbnb_current_provider_amounts WHERE guest_booking_id=$1",
          [bookingId],
        )
      ).rows[0].amount,
    ).toBe("40.0000");
    expect(
      (
        await admin.query(
          "SELECT total_amount::text,balance_amount::text,booking_metadata->>'airbnbMoneyStatus' AS money_status FROM booking.guest_bookings WHERE id=$1",
          [bookingId],
        )
      ).rows[0],
    ).toEqual({ total_amount: "37.50", balance_amount: "37.50", money_status: "unverified" });
    expect(
      (
        await admin.query(
          "SELECT count(*)::int AS count FROM booking.nightly_revenue_evidence WHERE guest_booking_id=$1",
          [bookingId],
        )
      ).rows[0].count,
    ).toBe(4);
    expect(
      (
        await admin.query(
          "SELECT count(*)::int n FROM finance.ota_commission_evidence WHERE guest_booking_id=$1 AND commission_rule_id IS DISTINCT FROM $2",
          [bookingId, originalRule],
        )
      ).rows[0].n,
    ).toBe(0);
    expect(
      (
        await admin.query(
          "SELECT sum(commission_amount)::text amount FROM finance.ota_commission_evidence WHERE guest_booking_id=$1",
          [bookingId],
        )
      ).rows[0].amount,
    ).toBe("0.0000");
    Object.assign(providerRevision.attributes, { status: "cancelled", amount: "0.00" });
    Reflect.deleteProperty(providerRevision.attributes, "amount");
    const repeatedCancellationRooms = providerRevision.attributes.rooms;
    providerRevision.attributes.rooms = [];
    settingsState = "wrong_binding";
    await rejectTrackedRevision("alteration_finance_settings_unavailable");
    settingsState = "valid";
    await admin.query(
      "INSERT INTO finance.payments(id,property_id,guest_booking_id,payment_kind,status,amount,currency) VALUES($1,$2,$3,'deposit','pending',10,'EUR')",
      [protectedPayment, propertyId, bookingId],
    );
    await rejectTrackedRevision("alteration_finance_reconciliation_required");
    await admin.query("DELETE FROM finance.payments WHERE id=$1", [protectedPayment]);
    await nextWorkerRevision();
    await queueRevision();
    expect(await runRevision()).toMatchObject({ succeeded: 1 });
    expect(
      (
        await admin.query(
          "SELECT count(*)::int n FROM finance.airbnb_provider_snapshots WHERE guest_booking_id=$1",
          [bookingId],
        )
      ).rows[0].n,
    ).toBe(3);
    expect(
      (
        await admin.query(
          "SELECT count(*)::int n FROM finance.airbnb_current_provider_nights WHERE guest_booking_id=$1",
          [bookingId],
        )
      ).rows[0].n,
    ).toBe(0);
    expect(
      (
        await admin.query(
          "SELECT snapshot->>'replacement' replacement,provider_booking_amount::text amount FROM finance.airbnb_current_provider_amounts WHERE guest_booking_id=$1",
          [bookingId],
        )
      ).rows[0],
    ).toEqual({ replacement: "cancellation", amount: null });
    expect(
      (
        await admin.query("SELECT total_amount::text FROM booking.guest_bookings WHERE id=$1", [
          bookingId,
        ])
      ).rows[0].total_amount,
    ).toBe("37.50");
    expect(
      (
        await admin.query("SELECT lifecycle_status FROM booking.guest_bookings WHERE id=$1", [
          bookingId,
        ])
      ).rows[0].lifecycle_status,
    ).toBe("canceled");
    expect(
      (
        await admin.query(
          "SELECT to_jsonb(a) AS data FROM pms.operational_booking_assignments a WHERE guest_booking_id=$1 AND position=2",
          [bookingId],
        )
      ).rows,
    ).toEqual(releasedHistory);
    expect(
      (
        await admin.query(
          "SELECT sum(occupied_room_nights)::int AS nights FROM booking.nightly_revenue_evidence WHERE guest_booking_id=$1",
          [bookingId],
        )
      ).rows[0].nights,
    ).toBe(0);
    expect(
      (
        await admin.query(
          "SELECT count(*)::int n FROM finance.ota_commission_evidence WHERE guest_booking_id=$1 AND corrects_commission_evidence_id IS NOT NULL",
          [bookingId],
        )
      ).rows[0].n,
    ).toBe(4);
    expect(
      (
        await admin.query(
          "SELECT count(*)::int n FROM booking.nightly_revenue_evidence WHERE guest_booking_id=$1 AND gross_room_amount<>0",
          [bookingId],
        )
      ).rows[0].n,
    ).toBe(2);
    // Some cancellation revisions repeat the stay; absent totals still preserve both amounts.
    providerRevision.attributes.rooms = repeatedCancellationRooms;
    await nextWorkerRevision();
    expect(
      (
        await admin.query(
          "SELECT total_amount::text,balance_amount::text FROM booking.guest_bookings WHERE id=$1",
          [bookingId],
        )
      ).rows[0],
    ).toEqual({ total_amount: "37.50", balance_amount: "37.50" });
    expect(
      (
        await admin.query(
          "SELECT provider_booking_amount FROM finance.airbnb_current_provider_amounts WHERE guest_booking_id=$1",
          [bookingId],
        )
      ).rows[0].provider_booking_amount,
    ).toBeNull();
    const revenueCount = (
      await admin.query(
        "SELECT count(*)::int n FROM booking.nightly_revenue_evidence WHERE guest_booking_id=$1",
        [bookingId],
      )
    ).rows[0].n;
    await admin.query("BEGIN");
    try {
      await captureChannexAlterationFinance(
        admin,
        {
          ...applied.scope,
          bookingId,
          rawRevision: historicalRevision,
          providerRevisionAt: historicalRevision.attributes.inserted_at.replace(/Z$/, "000Z"),
          revisionScope: {
            revisionId: historicalRevision.id,
            providerPropertyId: applied.scope.providerPropertyId,
            providerBookingId: applied.providerBookingId,
            currency: "EUR",
            checkIn: "2026-08-04",
            checkOut: "2026-08-05",
            rooms: [{ providerRoomTypeId: externalRoom, roomTypeId }],
          },
        },
        async (_client, identity) => ({
          ...identity,
          reference: "synthetic-verified-settings",
          booking_amount_settings: "Payout Amount",
          cohost_payout_calculations: false,
        }),
      );
      await admin.query("COMMIT");
    } catch (error) {
      await admin.query("ROLLBACK");
      throw error;
    }
    expect(
      (
        await admin.query(
          "SELECT count(*)::int n FROM booking.nightly_revenue_evidence WHERE guest_booking_id=$1",
          [bookingId],
        )
      ).rows[0].n,
    ).toBe(revenueCount);
    expect(
      (
        await admin.query(
          "SELECT count(*)::int n FROM finance.airbnb_current_provider_nights WHERE guest_booking_id=$1",
          [bookingId],
        )
      ).rows[0].n,
    ).toBe(0);
  });

  /** `startingLimits`: the room's starting sellable limit in each calendar revision, from 1 (a test
   * that saves the calendar again needs revision 2, VAY-2384). */
  async function channelInventoryFixture(
    horizonDays = 1,
    startAtLocalToday = false,
    includeUnrelatedMappedRoom = false,
    startingLimits: readonly number[] = [2],
  ) {
    const unrelatedRoomTypeId = includeUnrelatedMappedRoom
      ? `00000000-0000-4000-8000-${randomUUID().slice(-12)}`
      : null;
    const f = await createFixture(
      admin,
      repositories,
      startingLimits,
      unrelatedRoomTypeId ? [unrelatedRoomTypeId] : [],
    );
    const date = startAtLocalToday
      ? channexPropertyLocalDate("Europe/Berlin", new Date())!
      : new Date(Date.now() + 86400000).toISOString().slice(0, 10);
    const through = new Date(`${date}T00:00:00.000Z`);
    through.setUTCDate(through.getUTCDate() + horizonDays - 1);
    await f.repository.materializeInventory(
      materializationCommand(f, "channel-inventory", 1, date, through.toISOString().slice(0, 10)),
    );
    await admin.query(
      `INSERT INTO identity.organization_resource_links(organization_id,product,resource_type,resource_id,relationship)
      VALUES($1,'hotel_catalog','property',$2,'owner'),($1,'pms','pms_property',$2,'owner')`,
      [f.organizationId, f.propertyId],
    );
    await admin.query(
      "INSERT INTO identity.product_entitlements(organization_id,product,entitlement_key) VALUES($1,'pms','property-management')",
      [f.organizationId],
    );
    await admin.query(
      `INSERT INTO pms.channel_binding_claims(property_id,provider,external_property_id,claim_state,claim_source)
      VALUES($1,'channex',$2,'active','enable')`,
      [f.propertyId, f.propertyId],
    );
    const connectionId = (
      await admin.query(
        `INSERT INTO pms.channel_connections(property_id,provider,external_property_id,connection_status)
      VALUES($1,'channex',$2,'connected') RETURNING id`,
        [f.propertyId, f.propertyId],
      )
    ).rows[0].id;
    const externalRoomTypeId = randomUUID();
    await admin.query(
      `INSERT INTO pms.channel_room_type_mappings(property_id,connection_id,room_type_id,external_room_type_id)
      VALUES($1,$2,$3,$4)`,
      [f.propertyId, connectionId, f.roomTypeId, externalRoomTypeId],
    );
    if (unrelatedRoomTypeId)
      await admin.query(
        `INSERT INTO pms.channel_room_type_mappings(property_id,connection_id,room_type_id,external_room_type_id)
         VALUES($1,$2,$3,$4)`,
        [f.propertyId, connectionId, unrelatedRoomTypeId, randomUUID()],
      );
    const jobId = randomUUID();
    await admin.query(
      `INSERT INTO platform.jobs(id,job_key,queue_name,job_type,status,attempts_count,locked_by,locked_at,
      tenant_scope,property_id,resource_product,resource_type,resource_id,payload)
      VALUES($1::uuid,$1::text,'pms.channex.management','channex.sync_ari','running',1,'inventory-worker',clock_timestamp(),
      'property',$2::uuid,'pms','channex_connection',$2::text,'{"operationType":"sync_ari"}')`,
      [jobId, f.propertyId],
    );
    await admin.query(
      "INSERT INTO platform.job_attempts(job_id,attempt_number,worker_id) VALUES($1,1,'inventory-worker')",
      [jobId],
    );
    const lease = { jobId, workerId: "inventory-worker", attemptNumber: 1 },
      selection = { roomTypeId: f.roomTypeId, date };
    return {
      ...f,
      connectionId,
      externalRoomTypeId,
      lease,
      selection,
      prepare: (
        inventory: Pick<
          PmsInventoryMaterializationRepository,
          "getCurrentInventoryDay"
        > = f.repository,
      ) => prepareChannexRoomAvailabilityEvidence(channelPool, inventory, lease, selection),
      claim: (
        inventory: Pick<
          PmsInventoryMaterializationRepository,
          "getCurrentInventoryDay"
        > = f.repository,
      ) => claimChannexRoomAvailability(channelPool, inventory, lease, selection),
      dispatch: (
        inventory: Pick<
          PmsInventoryMaterializationRepository,
          "getCurrentInventoryDay"
        > = f.repository,
      ) => prepareChannexRoomAvailabilityDispatch(channelPool, inventory, lease, selection),
      next: () =>
        prepareNextChannexRoomAvailabilityDispatch(
          channelPool,
          f.repository,
          lease,
          channexWithoutCutOff,
        ),
    };
  }
  it.each(["sync_ari", "provision"])(
    "uses the restricted Channex login for availability %s",
    async (operation) => {
      const f = await channelInventoryFixture(1, true, operation === "provision");
      if (operation === "provision") {
        const publishedOffer = {
          roomTypeId: randomUUID(),
          offerId: "offer",
          publicationRevision: 1,
          primaryOccupancy: 1,
        };
        await admin.query(
          `UPDATE platform.jobs SET job_type='channex.provision',payload=$2 WHERE id=$1`,
          [f.lease.jobId, JSON.stringify({ operationType: "provision", publishedOffer })],
        );
      }
      const role = CHANNEX_MANAGEMENT_WORKER_ROLE;
      await admin.query(
        `CREATE ROLE ${role} LOGIN PASSWORD 'fixture' NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`,
      );
      const login = new URL(TEST_DATABASE_URL!);
      login.username = role;
      login.password = "fixture";
      const worker = new pg.Pool({ connectionString: login.toString() });
      const inventory = f.workerRepository(login.toString());
      const getInventoryLaunchReadiness = vi.fn(
        inventory.getInventoryLaunchReadiness.bind(inventory),
      );
      const getCurrentInventoryDay = vi.fn(inventory.getCurrentInventoryDay.bind(inventory));
      if (operation === "provision") getInventoryLaunchReadiness.mockResolvedValue(null);
      try {
        await admin.query(
          `GRANT USAGE ON SCHEMA platform,pms,identity,hotel_catalog,booking,finance TO ${role}`,
        );
        for (const [table, grants] of Object.entries(channexManagementWorkerPrivileges))
          for (const [kind, columns] of Object.entries(grants))
            await admin.query(
              `GRANT ${kind}${columns === true ? "" : `(${columns.join(",")})`} ON ${table} TO ${role}`,
            );
        await admin.query("INSERT INTO platform.channex_management_worker_properties VALUES($1)", [
          f.propertyId,
        ]);
        if (operation === "provision") {
          // The published offer must name the exact mapped room before a provider write is admitted.
          await expect(
            prepareChannexRoomAvailabilityDispatch(worker, inventory, f.lease, f.selection),
          ).rejects.toMatchObject({
            code: "23514",
            message: "Active room mapping and correlated sync job required",
          });
          await admin.query(
            `UPDATE platform.jobs SET payload=jsonb_set(payload,'{publishedOffer,roomTypeId}',to_jsonb($2::text)) WHERE id=$1`,
            [f.lease.jobId, f.roomTypeId.toUpperCase()],
          );
        }
        const prepared =
          operation === "provision"
            ? await prepareNextChannexRoomAvailabilityDispatch(
                worker,
                { ...inventory, getCurrentInventoryDay, getInventoryLaunchReadiness },
                f.lease,
                channexWithoutCutOff,
              )
            : await prepareChannexRoomAvailabilityDispatch(worker, inventory, f.lease, f.selection);
        expect(prepared.kind).toBe("prepared");
        if (prepared.kind !== "prepared")
          throw new Error("Restricted availability dispatch required");
        if (operation === "provision") expect(prepared).toMatchObject({ roomTypeId: f.roomTypeId });
        if (operation === "provision") expect(getInventoryLaunchReadiness).not.toHaveBeenCalled();
        if (operation === "provision")
          expect(getCurrentInventoryDay).toHaveBeenCalledWith(
            expect.objectContaining({ materializationScope: "room" }),
            expect.any(Function),
          );
        const taskId = randomUUID();
        let request: unknown;
        const outcome = await prepared.dispatch(async (sent) => {
          request = sent.body;
          return new Response(
            JSON.stringify({ data: [{ type: "task", id: taskId }], meta: { warnings: [] } }),
          );
        });
        expect(["retained", "receipt_pending"]).toContain(outcome.kind);
        if (outcome.kind === "receipt_pending") await outcome.persist();
        const get = async (path: string) =>
          path.includes("/tasks/")
            ? {
                data: {
                  type: "task",
                  id: taskId,
                  attributes: {
                    id: taskId,
                    task: "Property.UpdateAvailability",
                    payload: request,
                    success: true,
                    errors: [],
                    received_at: "2026-09-16T00:00:00.000001",
                    executed_at: "2026-09-16T00:00:00.000002",
                    finished_at: "2026-09-16T00:00:00.000003",
                  },
                },
              }
            : {
                data: { [f.externalRoomTypeId]: { [f.selection.date]: 2 } },
                meta: { warnings: [] },
              };
        expect(
          await reconcileCurrentChannexRoomAvailability(
            worker,
            inventory,
            f.lease,
            f.selection,
            prepared.attemptId,
            get,
          ),
        ).toEqual({ kind: "availability_reconciled", attemptId: prepared.attemptId });
      } finally {
        await inventory.close();
        await worker.end();
        await admin.query(
          "DELETE FROM platform.channex_management_worker_properties WHERE property_id=$1",
          [f.propertyId],
        );
        await admin.query(`DROP OWNED BY ${role}; DROP ROLE ${role}`);
      }
    },
  );
  it.each(["ambiguous", "changed"] as const)(
    "supersedes a stuck %s availability send on the restricted Channex login (VAY-2352)",
    async (mode) => {
      const f = await availabilityReconciliationFixture(true);
      let get = vi.fn(async (_path: string) => structuredClone(f.task) as unknown);
      if (mode === "ambiguous") {
        // Make it a send whose response never arrived, past its settle window.
        await admin.query("BEGIN; SET LOCAL session_replication_role=replica");
        await admin.query(
          `UPDATE pms.channex_room_availability_receipts
           SET outcome='transport_error',http_status=NULL,provider_request_id=NULL,task_ids='{}',
             has_warnings=TRUE,warning_reason=NULL,captured_at=captured_at-interval '1 hour'
           WHERE attempt_id=$1`,
          [f.prepared.attemptId],
        );
        await admin.query("COMMIT");
      } else {
        // The night changed after the send, and Channex refused the task: it still ended.
        await admin.query(
          `UPDATE pms.inventory_days SET assigned_count=1,available_count=1,
             booking_source_revision=booking_source_revision+1,
             inventory_revision=inventory_revision+1
           WHERE property_id=$1 AND room_type_id=$2 AND stay_date=$3`,
          [f.propertyId, f.roomTypeId, f.selection.date],
        );
        const refused = structuredClone(f.task);
        refused.data.attributes.success = false;
        refused.data.attributes.errors = [{ code: "validation_error" }] as never;
        get = vi.fn(async (_path: string) => structuredClone(refused) as unknown);
      }
      const role = CHANNEX_MANAGEMENT_WORKER_ROLE;
      await admin.query(
        `CREATE ROLE ${role} LOGIN PASSWORD 'fixture' NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`,
      );
      const login = new URL(TEST_DATABASE_URL!);
      login.username = role;
      login.password = "fixture";
      const worker = new pg.Pool({ connectionString: login.toString() });
      const inventory = f.workerRepository(login.toString());
      try {
        await admin.query(
          `GRANT USAGE ON SCHEMA platform,pms,identity,hotel_catalog,booking,finance TO ${role}`,
        );
        for (const [table, grants] of Object.entries(channexManagementWorkerPrivileges))
          for (const [kind, columns] of Object.entries(grants))
            await admin.query(
              `GRANT ${kind}${columns === true ? "" : `(${columns.join(",")})`} ON ${table} TO ${role}`,
            );
        await admin.query("INSERT INTO platform.channex_management_worker_properties VALUES($1)", [
          f.propertyId,
        ]);
        await expect(
          reconcilePendingChannexRoomAvailability(worker, inventory, f.lease, get),
        ).resolves.toEqual({ kind: "pending_availability_reconciled", count: 1 });
        expect(get).toHaveBeenCalledTimes(mode === "changed" ? 1 : 0);
        expect(
          (
            await admin.query(
              `SELECT state,reconciliation_evidence->>'reason' AS reason,
                 reconciliation_evidence->>'tasksSucceeded' AS "tasksSucceeded"
               FROM pms.channex_room_availability_attempts WHERE id=$1`,
              [f.prepared.attemptId],
            )
          ).rows[0],
        ).toEqual(
          mode === "changed"
            ? { state: "reconciled", reason: "inventory_changed", tasksSucceeded: "false" }
            : { state: "reconciled", reason: "receipt_ambiguous", tasksSucceeded: null },
        );
      } finally {
        await inventory.close();
        await worker.end();
        await admin.query(
          "DELETE FROM platform.channex_management_worker_properties WHERE property_id=$1",
          [f.propertyId],
        );
        await admin.query(`DROP OWNED BY ${role}; DROP ROLE ${role}`);
      }
    },
  );
  it("keeps provision availability current when an unrelated room awaits materialization", async () => {
    // Saves the calendar again with the unrelated room in it, so the fixture needs revision 2.
    const f = await channelInventoryFixture(1, true, false, [2, 2]);
    const unrelatedRoomTypeId = randomUUID();
    await admin.query(
      `UPDATE platform.jobs SET job_type='channex.provision',payload=$2 WHERE id=$1`,
      [
        f.lease.jobId,
        JSON.stringify({
          operationType: "provision",
          publishedOffer: {
            roomTypeId: f.roomTypeId,
            offerId: "offer",
            publicationRevision: 1,
            primaryOccupancy: 1,
          },
        }),
      ],
    );
    await admin.query(
      "INSERT INTO pms.room_types (id,property_id,name) VALUES ($1,$2,'Unmaterialized room')",
      [unrelatedRoomTypeId, f.propertyId],
    );
    const next = f.configurations.get(2)!;
    (f.configurations as Map<number, PmsOperatingCalendarConfigurationSnapshot>).set(2, {
      ...next,
      sourceInputs: {
        ...next.sourceInputs,
        roomBindings: [
          ...next.sourceInputs.roomBindings,
          { ...next.sourceInputs.roomBindings[0]!, roomTypeId: unrelatedRoomTypeId },
        ].sort((left, right) => left.roomTypeId.localeCompare(right.roomTypeId)),
      },
    });
    await activateCalendarRevision(admin, f, 2);
    const prepared = await f.next();
    expect(prepared).toMatchObject({ kind: "prepared", roomTypeId: f.roomTypeId });
    if (prepared.kind !== "prepared") throw new Error("Scoped availability dispatch required");
    let request: unknown;
    const taskId = randomUUID();
    const sent = await prepared.dispatch(async (input) => {
      request = structuredClone(input.body);
      return new Response(
        JSON.stringify({ data: [{ type: "task", id: taskId }], meta: { warnings: [] } }),
      );
    });
    if (sent.kind === "receipt_pending") await sent.persist();
    const read = async (path: string) =>
      path.includes("/tasks/")
        ? {
            data: {
              type: "task",
              id: taskId,
              attributes: {
                id: taskId,
                task: "Property.UpdateAvailability",
                payload: request,
                success: true,
                errors: [],
                received_at: "2026-09-16T00:00:00.000001",
                executed_at: "2026-09-16T00:00:00.000002",
                finished_at: "2026-09-16T00:00:00.000003",
              },
            },
          }
        : {
            data: { [f.externalRoomTypeId]: { [f.selection.date]: 2 } },
            meta: { warnings: [] },
          };
    await expect(
      reconcileCurrentChannexRoomAvailability(
        channelPool,
        f.repository,
        f.lease,
        f.selection,
        prepared.attemptId,
        read,
      ),
    ).resolves.toEqual({ kind: "availability_reconciled", attemptId: prepared.attemptId });
    await expect(f.next()).resolves.toMatchObject({ kind: "room_availability_current" });
    const connection = (
      await admin.query(
        "SELECT binding_generation::text FROM pms.channel_connections WHERE id=$1",
        [f.connectionId],
      )
    ).rows[0];
    await admin.query("BEGIN");
    try {
      await expect(
        lockCurrentChannexRoomAvailability(admin, {
          propertyId: f.propertyId,
          connectionId: f.connectionId,
          externalPropertyId: f.propertyId,
          bindingGeneration: connection.binding_generation,
          roomTypeId: f.roomTypeId,
        }),
      ).resolves.toMatchObject({ kind: "current" });
      await admin.query("COMMIT");
    } catch (error) {
      await admin.query("ROLLBACK");
      throw error;
    }
  });
  async function availabilityReconciliationFixture(startAtLocalToday = false) {
    const f = await channelInventoryFixture(1, startAtLocalToday),
      prepared = await f.dispatch(),
      taskId = randomUUID();
    if (prepared.kind !== "prepared") throw new Error("dispatch unavailable");
    let request: unknown;
    await prepared.dispatch(async (sent) => {
      request = structuredClone(sent.body);
      return new Response(
        JSON.stringify({ data: [{ type: "task", id: taskId }], meta: { message: "Success" } }),
        { status: 200 },
      );
    });
    if (!request) throw new Error("request unavailable");
    const task = {
      data: {
        type: "task",
        id: taskId,
        attributes: {
          id: taskId,
          task: "Property.UpdateAvailability",
          payload: request,
          success: true,
          errors: [],
          received_at: "2026-09-16T00:00:00.000001",
          executed_at: "2026-09-16T00:00:00.000002",
          finished_at: "2026-09-16T00:00:00.000003",
        },
      },
    };
    const availability = {
      data: { [f.externalRoomTypeId]: { [f.selection.date]: 2 } },
      meta: { warnings: [] },
    };
    const get = vi.fn(async (path: string) =>
      path.includes("/tasks/") ? structuredClone(task) : structuredClone(availability),
    );
    const reconcile = (read: (path: string, signal: AbortSignal) => Promise<unknown> = get) =>
      reconcileCurrentChannexRoomAvailability(
        channelPool,
        f.repository,
        f.lease,
        f.selection,
        prepared.attemptId,
        read,
      );
    const state = async () =>
      (
        await admin.query(
          "SELECT state,reconciliation_evidence FROM pms.channex_room_availability_attempts WHERE id=$1",
          [prepared.attemptId],
        )
      ).rows[0];
    return { ...f, prepared, task, availability, get, reconcile, state };
  }
  async function availabilityContinuationFixture() {
    const f = await availabilityReconciliationFixture();
    const targetState = { succeed: vi.fn(), fail: vi.fn() };
    const store = createPgPmsChannexManagementWorkerStore({
      connectionString: TEST_DATABASE_URL!,
      pool: channelPool,
      targetState,
      ariSyncMutating: false,
    });
    const job = {
      jobId: f.lease.jobId,
      propertyId: f.propertyId,
      correlationId: null,
      attemptNumber: 1,
      maxAttempts: 1,
      input: {
        operationType: "sync_ari" as const,
        commandId: randomUUID(),
        idempotencyKey: randomUUID(),
      },
    };
    await admin.query("UPDATE platform.jobs SET max_attempts=1,payload=$2::jsonb WHERE id=$1", [
      job.jobId,
      JSON.stringify(job.input),
    ]);
    const progress = {
      ok: false as const,
      code: "availability_upload_retained" as const,
      attemptId: f.prepared.attemptId,
    };
    return { ...f, job, progress, store, targetState };
  }
  it("binds canonical inventory to the leased property's current Channex room", async () => {
    const f = await channelInventoryFixture();
    expect(await f.prepare()).toMatchObject({
      kind: "availability_prepared",
      authority: { connectionId: f.connectionId, externalPropertyId: f.propertyId, lease: f.lease },
      mapping: { externalRoomTypeId: f.externalRoomTypeId, bindingGeneration: expect.any(String) },
      inventory: {
        day: {
          propertyId: f.propertyId,
          roomTypeId: f.roomTypeId,
          stayDate: f.selection.date,
          availableCount: 2,
        },
      },
    });
  });
  it("claims the exact canonical count and source evidence for one provider room", async () => {
    const f = await channelInventoryFixture(),
      claimed = await f.claim();
    expect(claimed).toMatchObject({
      kind: "availability_claimed",
      workerId: f.lease.workerId,
      request: {
        method: "POST",
        path: "/api/v1/availability",
        body: {
          values: [
            {
              property_id: f.propertyId,
              room_type_id: f.externalRoomTypeId,
              date_from: f.selection.date,
              date_to: f.selection.date,
              availability: 2,
            },
          ],
        },
      },
    });
    const row = (
      await admin.query(
        `SELECT property_id::text AS "propertyId",room_type_id::text AS "roomTypeId",
          external_property_id AS "externalPropertyId",external_room_type_id AS "externalRoomTypeId",
          service_date::text AS date,available_count AS "availableCount",
          inventory_evidence AS "inventoryEvidence",request_body AS "requestBody",state
         FROM pms.channex_room_availability_attempts WHERE id=$1`,
        [claimed.kind === "availability_claimed" ? claimed.attemptId : null],
      )
    ).rows[0];
    expect(row).toMatchObject({
      propertyId: f.propertyId,
      roomTypeId: f.roomTypeId,
      externalPropertyId: f.propertyId,
      externalRoomTypeId: f.externalRoomTypeId,
      date: f.selection.date,
      availableCount: 2,
      state: "unresolved",
      inventoryEvidence: {
        day: {
          propertyId: f.propertyId,
          roomTypeId: f.roomTypeId,
          stayDate: f.selection.date,
          availableCount: 2,
        },
      },
      requestBody: claimed.kind === "availability_claimed" ? claimed.request.body : null,
    });
  });
  it("does not reuse an unresolved provider-room owner", async () => {
    const f = await channelInventoryFixture();
    expect(await f.claim()).toMatchObject({ kind: "availability_claimed" });
    expect(await f.claim()).toEqual({
      kind: "unavailable",
      reason: "availability_reconciliation_required",
    });
    expect(
      (
        await admin.query(
          "SELECT count(*)::int AS count FROM pms.channex_room_availability_attempts WHERE property_id=$1",
          [f.propertyId],
        )
      ).rows[0].count,
    ).toBe(1);
  });
  it("retains the exact sanitized response for an availability claim", async () => {
    const f = await channelInventoryFixture(),
      claimed = await f.claim();
    expect(claimed.kind).toBe("availability_claimed");
    if (claimed.kind !== "availability_claimed") return;
    const receiptId = randomUUID(),
      taskId = randomUUID(),
      persist = await prepareChannexRoomAvailabilityReceiptPersistence(
        channelPool,
        {
          receiptId,
          attemptId: claimed.attemptId,
          jobAttemptId: claimed.jobAttemptId,
          workerId: claimed.workerId,
          propertyId: f.propertyId,
          connectionId: f.connectionId,
        },
        new Response(
          JSON.stringify({ data: [{ type: "task", id: taskId }], meta: { message: "Success" } }),
          { status: 200, headers: { "x-request-id": "availability.request-1" } },
        ),
      );
    await admin.query("UPDATE platform.jobs SET locked_at=now()-interval '1 hour' WHERE id=$1", [
      f.lease.jobId,
    ]);
    await admin.query(
      "UPDATE pms.channel_connections SET connection_status='degraded' WHERE id=$1",
      [f.connectionId],
    );
    await expect(persist()).resolves.toEqual({ kind: "retained", receiptId });
    await expect(persist()).resolves.toEqual({ kind: "retained", receiptId });
    const conflict = await prepareChannexRoomAvailabilityReceiptPersistence(
      channelPool,
      {
        receiptId: randomUUID(),
        attemptId: claimed.attemptId,
        jobAttemptId: claimed.jobAttemptId,
        workerId: claimed.workerId,
        propertyId: f.propertyId,
        connectionId: f.connectionId,
      },
      new Response("not-json", { status: 502 }),
    );
    await expect(conflict()).rejects.toThrow("Channex availability receipt conflict");
    expect(
      (
        await admin.query(
          `SELECT outcome,http_status AS "httpStatus",provider_request_id AS "providerRequestId",
             task_ids AS "taskIds",has_warnings AS "hasWarnings",warning_reason AS "warningReason"
           FROM pms.channex_room_availability_receipts WHERE attempt_id=$1`,
          [claimed.attemptId],
        )
      ).rows[0],
    ).toEqual({
      outcome: "complete_json",
      httpStatus: 200,
      providerRequestId: "availability.request-1",
      taskIds: [taskId],
      hasWarnings: false,
      warningReason: null,
    });
  });
  it("retains ambiguous transport failure without exception text", async () => {
    const f = await channelInventoryFixture(),
      claimed = await f.claim();
    if (claimed.kind !== "availability_claimed") throw new Error("claim unavailable");
    const persist = await prepareChannexRoomAvailabilityTransportFailurePersistence(channelPool, {
      receiptId: randomUUID(),
      attemptId: claimed.attemptId,
      jobAttemptId: claimed.jobAttemptId,
      workerId: claimed.workerId,
      propertyId: f.propertyId,
      connectionId: f.connectionId,
    });
    await persist();
    expect(
      (
        await admin.query(
          "SELECT outcome,http_status,provider_request_id,task_ids,has_warnings,warning_reason FROM pms.channex_room_availability_receipts WHERE attempt_id=$1",
          [claimed.attemptId],
        )
      ).rows[0],
    ).toEqual({
      outcome: "transport_error",
      http_status: null,
      provider_request_id: null,
      task_ids: [],
      has_warnings: true,
      warning_reason: null,
    });
  });
  it("rejects caller-selected availability receipt scope", async () => {
    const f = await channelInventoryFixture(),
      claimed = await f.claim();
    if (claimed.kind !== "availability_claimed") throw new Error("claim unavailable");
    const persist = await prepareChannexRoomAvailabilityTransportFailurePersistence(channelPool, {
      receiptId: randomUUID(),
      attemptId: claimed.attemptId,
      jobAttemptId: claimed.jobAttemptId,
      workerId: claimed.workerId,
      propertyId: randomUUID(),
      connectionId: f.connectionId,
    });
    await expect(persist()).rejects.toThrow("Channex availability receipt correlation unavailable");
    expect(
      (
        await admin.query(
          "SELECT count(*)::int AS count FROM pms.channex_room_availability_receipts WHERE attempt_id=$1",
          [claimed.attemptId],
        )
      ).rows[0].count,
    ).toBe(0);
  });
  it("sends one exact current availability request and retains its receipt", async () => {
    const f = await channelInventoryFixture(),
      prepared = await f.dispatch();
    expect(prepared.kind).toBe("prepared");
    if (prepared.kind !== "prepared") return;
    const taskId = randomUUID(),
      post = vi.fn(
        async (_request: unknown, _signal: AbortSignal) =>
          new Response(
            JSON.stringify({ data: [{ type: "task", id: taskId }], meta: { message: "Success" } }),
            { status: 200 },
          ),
      );
    await expect(prepared.dispatch(post)).resolves.toEqual({
      kind: "retained",
      attemptId: prepared.attemptId,
    });
    expect(post).toHaveBeenCalledOnce();
    expect(post.mock.calls[0][0]).toMatchObject({
      method: "POST",
      path: "/api/v1/availability",
      body: {
        values: [{ availability: 2, date_from: f.selection.date, date_to: f.selection.date }],
      },
    });
    await expect(prepared.dispatch(post)).resolves.toEqual({
      kind: "unavailable",
      reason: "dispatch_already_used",
    });
    expect(post).toHaveBeenCalledOnce();
    expect(
      (
        await admin.query(
          "SELECT outcome,task_ids FROM pms.channex_room_availability_receipts WHERE attempt_id=$1",
          [prepared.attemptId],
        )
      ).rows[0],
    ).toEqual({ outcome: "complete_json", task_ids: [taskId] });
  });
  it("does not send after fresh authority becomes unavailable", async () => {
    const f = await channelInventoryFixture(),
      prepared = await f.dispatch(),
      post = vi.fn();
    if (prepared.kind !== "prepared") throw new Error("dispatch unavailable");
    await admin.query("UPDATE platform.jobs SET locked_at=now()-interval '1 hour' WHERE id=$1", [
      f.lease.jobId,
    ]);
    await expect(prepared.dispatch(post)).resolves.toEqual({
      kind: "unavailable",
      reason: "availability_dispatch_stale",
    });
    expect(post).not.toHaveBeenCalled();
    expect(
      (
        await admin.query(
          "SELECT state,reconciliation_evidence FROM pms.channex_room_availability_attempts WHERE id=$1",
          [prepared.attemptId],
        )
      ).rows[0],
    ).toEqual({
      state: "not_sent",
      reconciliation_evidence: {
        schemaVersion: 1,
        reason: "pre_dispatch_verification_unavailable",
      },
    });
    const released = (
      await admin.query(
        `SELECT job_attempt_id::text AS "jobAttemptId",worker_id AS "workerId"
         FROM pms.channex_room_availability_attempts WHERE id=$1`,
        [prepared.attemptId],
      )
    ).rows[0];
    const lateReceipt = await prepareChannexRoomAvailabilityTransportFailurePersistence(
      channelPool,
      {
        receiptId: randomUUID(),
        attemptId: prepared.attemptId,
        jobAttemptId: released.jobAttemptId,
        workerId: released.workerId,
        propertyId: f.propertyId,
        connectionId: f.connectionId,
      },
    );
    await expect(lateReceipt()).rejects.toThrow(
      "Channex availability receipt correlation unavailable",
    );
    await admin.query("UPDATE platform.jobs SET locked_at=clock_timestamp() WHERE id=$1", [
      f.lease.jobId,
    ]);
    await expect(f.dispatch()).resolves.toMatchObject({
      kind: "prepared",
      attemptId: expect.not.stringMatching(prepared.attemptId),
    });
  });
  it("releases a claim when final verification fails before POST", async () => {
    const f = await channelInventoryFixture();
    let reads = 0;
    const inventory: Pick<PmsInventoryMaterializationRepository, "getCurrentInventoryDay"> = {
      getCurrentInventoryDay(input, consume) {
        reads++;
        if (reads === 2) throw new Error("verification unavailable");
        return f.repository.getCurrentInventoryDay(input, consume);
      },
    };
    const prepared = await f.dispatch(inventory),
      post = vi.fn();
    if (prepared.kind !== "prepared") throw new Error("dispatch unavailable");
    await expect(prepared.dispatch(post)).resolves.toEqual({
      kind: "unavailable",
      reason: "availability_dispatch_stale",
    });
    expect(post).not.toHaveBeenCalled();
    expect(reads).toBe(2);
    expect(
      (
        await admin.query("SELECT state FROM pms.channex_room_availability_attempts WHERE id=$1", [
          prepared.attemptId,
        ])
      ).rows[0],
    ).toEqual({ state: "not_sent" });
    await expect(f.dispatch()).resolves.toMatchObject({
      kind: "prepared",
      attemptId: expect.not.stringMatching(prepared.attemptId),
    });
  });
  it("does not reopen an attempt that already has a receipt", async () => {
    const f = await channelInventoryFixture(),
      prepared = await f.dispatch(),
      post = vi.fn();
    if (prepared.kind !== "prepared") throw new Error("dispatch unavailable");
    const attempt = (
      await admin.query(
        `SELECT job_attempt_id::text AS "jobAttemptId",worker_id AS "workerId"
         FROM pms.channex_room_availability_attempts WHERE id=$1`,
        [prepared.attemptId],
      )
    ).rows[0];
    const persist = await prepareChannexRoomAvailabilityTransportFailurePersistence(channelPool, {
      receiptId: randomUUID(),
      attemptId: prepared.attemptId,
      jobAttemptId: attempt.jobAttemptId,
      workerId: attempt.workerId,
      propertyId: f.propertyId,
      connectionId: f.connectionId,
    });
    await persist();
    await expect(prepared.dispatch(post)).resolves.toEqual({
      kind: "unavailable",
      reason: "availability_dispatch_stale",
    });
    expect(post).not.toHaveBeenCalled();
    expect(
      (
        await admin.query("SELECT state FROM pms.channex_room_availability_attempts WHERE id=$1", [
          prepared.attemptId,
        ])
      ).rows[0],
    ).toEqual({ state: "unresolved" });
    await expect(f.claim()).resolves.toEqual({
      kind: "unavailable",
      reason: "availability_reconciliation_required",
    });
  });
  it("retains ambiguous transport failure after invoking the sender", async () => {
    const f = await channelInventoryFixture(),
      prepared = await f.dispatch();
    if (prepared.kind !== "prepared") throw new Error("dispatch unavailable");
    await expect(
      prepared.dispatch(async () => {
        throw new Error("secret transport detail");
      }),
    ).resolves.toMatchObject({ kind: "retained", attemptId: prepared.attemptId });
    expect(
      (
        await admin.query(
          "SELECT outcome,http_status,provider_request_id FROM pms.channex_room_availability_receipts WHERE attempt_id=$1",
          [prepared.attemptId],
        )
      ).rows[0],
    ).toEqual({ outcome: "transport_error", http_status: null, provider_request_id: null });
    await expect(f.claim()).resolves.toEqual({
      kind: "unavailable",
      reason: "availability_reconciliation_required",
    });
  });
  it("reconciles exact task, readback and unchanged PMS evidence", async () => {
    const f = await availabilityReconciliationFixture();
    await expect(f.reconcile()).resolves.toEqual({
      kind: "availability_reconciled",
      attemptId: f.prepared.attemptId,
    });
    expect(f.get.mock.calls.map(([path]) => path)).toEqual([
      expect.stringContaining(`/tasks/${f.task.data.id}`),
      expect.stringContaining("/api/v1/availability?"),
    ]);
    expect(await f.state()).toMatchObject({
      state: "reconciled",
      reconciliation_evidence: {
        schemaVersion: 1,
        originalReceiptId: expect.any(String),
        taskCount: 1,
        observationsSha256: expect.stringMatching(/^[0-9a-f]{64}$/),
        inventoryEvidenceSha256: expect.stringMatching(/^[0-9a-f]{64}$/),
        availability: {
          externalPropertyId: f.propertyId,
          externalRoomTypeId: f.externalRoomTypeId,
          date: f.selection.date,
          availableCount: 2,
        },
      },
    });
    expect(
      (
        await admin.query(
          `SELECT count(*)::int AS count
           FROM pms.channex_room_availability_reconciliation_attestations
           WHERE attempt_id=$1`,
          [f.prepared.attemptId],
        )
      ).rows[0],
    ).toEqual({ count: 1 });
    expect(await f.claim()).toMatchObject({ kind: "availability_claimed" });
  });
  it("discovers and reconciles a retained availability write from current lease authority", async () => {
    const f = await availabilityReconciliationFixture();
    await expect(
      reconcilePendingChannexRoomAvailability(channelPool, f.repository, f.lease, f.get),
    ).resolves.toEqual({ kind: "pending_availability_reconciled", count: 1 });
    expect(await f.state()).toMatchObject({ state: "reconciled" });
    expect(f.get).toHaveBeenCalledTimes(2);
    await expect(
      reconcilePendingChannexRoomAvailability(channelPool, f.repository, f.lease, f.get),
    ).resolves.toEqual({ kind: "pending_availability_reconciled", count: 0 });
    expect(f.get).toHaveBeenCalledTimes(2);
  });
  it("isolates pending availability writes by current job lease property", async () => {
    const owned = await availabilityReconciliationFixture(),
      foreign = await availabilityReconciliationFixture();
    await expect(
      reconcilePendingChannexRoomAvailability(
        channelPool,
        owned.repository,
        { ...owned.lease, workerId: "stale-worker" },
        owned.get,
      ),
    ).resolves.toMatchObject({ kind: "unavailable" });
    expect(owned.get).not.toHaveBeenCalled();
    await expect(
      reconcilePendingChannexRoomAvailability(
        channelPool,
        owned.repository,
        owned.lease,
        owned.get,
      ),
    ).resolves.toEqual({ kind: "pending_availability_reconciled", count: 1 });
    expect(await owned.state()).toMatchObject({ state: "reconciled" });
    expect(await foreign.state()).toMatchObject({ state: "unresolved" });
  });
  it("keeps a discovered availability write unresolved when provider readback fails", async () => {
    const f = await availabilityReconciliationFixture(),
      get = vi.fn(async () => {
        throw new Error("readback unavailable");
      });
    await expect(
      reconcilePendingChannexRoomAvailability(channelPool, f.repository, f.lease, get),
    ).rejects.toThrow("readback unavailable");
    expect(await f.state()).toEqual({ state: "unresolved", reconciliation_evidence: {} });
    expect(get).toHaveBeenCalledOnce();
  });
  it("keeps a send unresolved while Channex has not finished its task, then reconciles it (VAY-2352, VAY-2622)", async () => {
    const f = await availabilityReconciliationFixture(),
      running = structuredClone(f.task);
    Object.assign(running.data.attributes, { success: null, executed_at: null, finished_at: null });
    const get = vi.fn(async (path: string) =>
      path.includes("/tasks/") ? structuredClone(running) : structuredClone(f.availability),
    );
    // The job's catch-all reads this as "in progress" and retries in a minute (channexManagement.ts).
    const pending = reconcilePendingChannexRoomAvailability(
      channelPool,
      f.repository,
      f.lease,
      get,
    );
    await expect(pending).rejects.toBeInstanceOf(ChannexAriTaskPendingError);
    await expect(pending).rejects.toMatchObject({ receivedAt: "2026-09-16T00:00:00.000001" });
    expect(await f.state()).toEqual({ state: "unresolved", reconciliation_evidence: {} });
    await expect(
      reconcilePendingChannexRoomAvailability(channelPool, f.repository, f.lease, f.get),
    ).resolves.toEqual({ kind: "pending_availability_reconciled", count: 1 });
    expect(await f.state()).toMatchObject({ state: "reconciled" });
  });
  it("supersedes a discovered non-clean availability receipt once it settles, without provider IO", async () => {
    const f = await channelInventoryFixture(),
      claimed = await f.claim(),
      get = vi.fn();
    if (claimed.kind !== "availability_claimed") throw new Error("claim unavailable");
    await (
      await prepareChannexRoomAvailabilityTransportFailurePersistence(channelPool, {
        receiptId: randomUUID(),
        attemptId: claimed.attemptId,
        jobAttemptId: claimed.jobAttemptId,
        workerId: claimed.workerId,
        propertyId: f.propertyId,
        connectionId: f.connectionId,
      })
    )();
    const state = async () =>
      (
        await admin.query(
          `SELECT state,reconciliation_evidence->>'reason' AS reason
           FROM pms.channex_room_availability_attempts WHERE id=$1`,
          [claimed.attemptId],
        )
      ).rows[0];
    // VAY-2352: a lost response first waits out its settle window, then stops blocking the room.
    await expect(
      reconcilePendingChannexRoomAvailability(channelPool, f.repository, f.lease, get),
    ).resolves.toEqual({ kind: "unavailable", reason: "availability_send_settling" });
    expect(await state()).toEqual({ state: "unresolved", reason: null });
    await admin.query("BEGIN; SET LOCAL session_replication_role=replica");
    await admin.query(
      "UPDATE pms.channex_room_availability_receipts SET captured_at=captured_at-interval '1 hour' WHERE attempt_id=$1",
      [claimed.attemptId],
    );
    await admin.query("COMMIT");
    await expect(
      reconcilePendingChannexRoomAvailability(channelPool, f.repository, f.lease, get),
    ).resolves.toEqual({ kind: "pending_availability_reconciled", count: 1 });
    expect(get).not.toHaveBeenCalled();
    expect(await state()).toEqual({ state: "reconciled", reason: "receipt_ambiguous" });
    expect(await f.claim()).toMatchObject({ kind: "availability_claimed" });
  });
  it("selects the earliest current covered day and creates only a fresh local claim", async () => {
    const f = await channelInventoryFixture(2, true);
    const prepared = await f.next();
    expect(prepared).toMatchObject({
      kind: "prepared",
      roomTypeId: f.roomTypeId,
      date: f.selection.date,
      attemptId: expect.any(String),
    });
    expect(
      (
        await admin.query(
          `SELECT service_date::text AS date,state,
             (SELECT count(*)::int FROM pms.channex_room_availability_receipts receipt
               WHERE receipt.attempt_id=attempt.id) AS receipts
           FROM pms.channex_room_availability_attempts attempt WHERE id=$1`,
          [prepared.kind === "prepared" ? prepared.attemptId : null],
        )
      ).rows[0],
    ).toEqual({ date: f.selection.date, state: "unresolved", receipts: 0 });
  });
  it("skips only exact current reconciled availability evidence", async () => {
    const f = await availabilityReconciliationFixture(true);
    await f.reconcile();
    await expect(
      admin.query(
        `UPDATE pms.channex_room_availability_reconciliation_attestations
         SET observations_sha256=$2 WHERE attempt_id=$1`,
        [f.prepared.attemptId, "f".repeat(64)],
      ),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(f.next()).resolves.toMatchObject({
      kind: "room_availability_current",
      from: f.selection.date,
      through: f.selection.date,
      roomCount: 1,
      dayCount: 1,
    });
    await admin.query(
      `UPDATE pms.inventory_days SET assigned_count=1,available_count=1,
         booking_source_revision=booking_source_revision+1,
         inventory_revision=inventory_revision+1
       WHERE property_id=$1 AND room_type_id=$2 AND stay_date=$3`,
      [f.propertyId, f.roomTypeId, f.selection.date],
    );
    await expect(f.next()).resolves.toMatchObject({
      kind: "prepared",
      roomTypeId: f.roomTypeId,
      date: f.selection.date,
    });
  });
  it("sends availability for today and the next 365 nights when auto-open covers more (VAY-2108)", async () => {
    // Tiga's auto-opened calendar ran 379 nights ahead, and every full sync stopped here.
    const f = await availabilityReconciliationFixture(true);
    await f.reconcile();
    const day = (offset: number) =>
      new Date(Date.parse(`${f.selection.date}T00:00:00.000Z`) + offset * 86_400_000)
        .toISOString()
        .slice(0, 10);
    await writeStoredTail(admin, f, day(1), day(366), true);
    await writeStoredTail(admin, f, day(367), day(378), true);
    // Nights 1..365 read back like night 0; nights 366..378 are never sent.
    await admin.query("BEGIN");
    try {
      await admin.query("SET LOCAL session_replication_role=replica");
      await admin.query(
        `CREATE TEMP TABLE availability_seed ON COMMIT DROP AS
         SELECT day::date::text AS date,gen_random_uuid() AS attempt_id,
           gen_random_uuid() AS receipt_id,gen_random_uuid() AS task_id
         FROM generate_series($1::date,$2::date,interval '1 day') day`,
        [day(1), day(365)],
      );
      await admin.query(
        `INSERT INTO pms.channex_room_availability_attempts
           (id,property_id,connection_id,mapping_id,room_type_id,binding_generation,
            external_property_id,external_room_type_id,job_attempt_id,worker_id,service_date,
            available_count,inventory_evidence,request_body,state,reconciliation_evidence,
            inventory_evidence_sha256)
         SELECT seed.attempt_id,a.property_id,a.connection_id,a.mapping_id,a.room_type_id,
           a.binding_generation,a.external_property_id,a.external_room_type_id,a.job_attempt_id,
           a.worker_id,seed.date::date,a.available_count,
           jsonb_set(a.inventory_evidence,'{day,stayDate}',to_jsonb(seed.date)),
           jsonb_set(jsonb_set(a.request_body,'{values,0,date_from}',to_jsonb(seed.date)),
             '{values,0,date_to}',to_jsonb(seed.date)),
           'reconciled',
           jsonb_set(jsonb_set(a.reconciliation_evidence,'{originalReceiptId}',
             to_jsonb(seed.receipt_id::text)),'{availability,date}',to_jsonb(seed.date)),
           a.inventory_evidence_sha256
         FROM availability_seed seed
         CROSS JOIN pms.channex_room_availability_attempts a WHERE a.id=$1`,
        [f.prepared.attemptId],
      );
      await admin.query(
        `INSERT INTO pms.channex_room_availability_receipts
           (id,attempt_id,job_attempt_id,worker_id,outcome,http_status,task_ids,has_warnings)
         SELECT seed.receipt_id,seed.attempt_id,r.job_attempt_id,r.worker_id,r.outcome,
           r.http_status,ARRAY[seed.task_id],r.has_warnings
         FROM availability_seed seed
         CROSS JOIN pms.channex_room_availability_receipts r WHERE r.attempt_id=$1`,
        [f.prepared.attemptId],
      );
      await admin.query(
        `INSERT INTO pms.channex_room_availability_reconciliation_attestations
           (attempt_id,receipt_id,inventory_evidence_sha256,observations_sha256,
            reconciliation_evidence)
         SELECT seed.attempt_id,seed.receipt_id,t.inventory_evidence_sha256,
           t.observations_sha256,a.reconciliation_evidence
         FROM availability_seed seed
         JOIN pms.channex_room_availability_attempts a ON a.id=seed.attempt_id
         CROSS JOIN pms.channex_room_availability_reconciliation_attestations t
         WHERE t.attempt_id=$1`,
        [f.prepared.attemptId],
      );
      await admin.query("COMMIT");
    } catch (error) {
      await admin.query("ROLLBACK");
      throw error;
    }
    const current = {
      from: f.selection.date,
      through: day(365),
      roomCount: 1,
      dayCount: 366,
    };
    await expect(f.next()).resolves.toEqual({ kind: "room_availability_current", ...current });
    const connection = (
      await admin.query(
        "SELECT binding_generation::text FROM pms.channel_connections WHERE id=$1",
        [f.connectionId],
      )
    ).rows[0];
    await admin.query("BEGIN");
    try {
      await expect(
        lockCurrentChannexRoomAvailability(admin, {
          propertyId: f.propertyId,
          connectionId: f.connectionId,
          externalPropertyId: f.propertyId,
          bindingGeneration: connection.binding_generation,
          roomTypeId: f.roomTypeId,
        }),
      ).resolves.toEqual({ kind: "current", ...current });
    } finally {
      await admin.query("ROLLBACK");
    }
    // The last night of the window is still checked.
    await admin.query(
      `UPDATE pms.inventory_days SET assigned_count=1,available_count=1,
         booking_source_revision=booking_source_revision+1,
         inventory_revision=inventory_revision+1
       WHERE property_id=$1 AND room_type_id=$2 AND stay_date=$3`,
      [f.propertyId, f.roomTypeId, day(365)],
    );
    await expect(f.next()).resolves.toMatchObject({
      kind: "prepared",
      roomTypeId: f.roomTypeId,
      date: day(365),
    });
  });
  it("does not treat an arbitrary storage-level reconciliation as current coverage", async () => {
    const f = await availabilityReconciliationFixture(true);
    const stored = (
      await admin.query(
        `SELECT receipt.id::text AS "receiptId",attempt.inventory_evidence_sha256 AS digest
         FROM pms.channex_room_availability_attempts attempt
         JOIN pms.channex_room_availability_receipts receipt ON receipt.attempt_id=attempt.id
         WHERE attempt.id=$1`,
        [f.prepared.attemptId],
      )
    ).rows[0];
    await admin.query(
      `UPDATE pms.channex_room_availability_attempts
       SET state='reconciled',reconciliation_evidence=$2::jsonb WHERE id=$1`,
      [
        f.prepared.attemptId,
        JSON.stringify({
          schemaVersion: 1,
          completionBasis: "finished_task_fifo",
          originalReceiptId: stored.receiptId,
          taskCount: 1,
          observationsSha256: "0".repeat(64),
          inventoryEvidenceSha256: stored.digest,
          availability: {
            kind: "availability_observed",
            externalPropertyId: f.propertyId,
            externalRoomTypeId: f.externalRoomTypeId,
            date: f.selection.date,
            availableCount: 2,
          },
        }),
      ],
    );
    await expect(f.next()).resolves.toMatchObject({
      kind: "prepared",
      roomTypeId: f.roomTypeId,
      date: f.selection.date,
    });
  });
  it("keeps ownership unresolved when exact provider availability does not match", async () => {
    const f = await availabilityReconciliationFixture();
    f.availability.data[f.externalRoomTypeId]![f.selection.date] = 1;
    await expect(f.reconcile()).rejects.toThrow("availability_readback_mismatch");
    expect(await f.state()).toEqual({ state: "unresolved", reconciliation_evidence: {} });
  });
  it.each(["binding", "inventory"])(
    "rolls back reconciliation when current %s changes during provider reads",
    async (mode) => {
      const f = await availabilityReconciliationFixture();
      const result = await f.reconcile(async (path) => {
        if (path.includes("/tasks/")) {
          if (mode === "binding")
            await admin.query(
              "UPDATE pms.channel_connections SET binding_generation=gen_random_uuid() WHERE id=$1",
              [f.connectionId],
            );
          else
            await admin.query(
              `UPDATE pms.inventory_days SET assigned_count=1,available_count=1,
               booking_source_revision=1,inventory_revision=inventory_revision+1
             WHERE property_id=$1 AND room_type_id=$2 AND stay_date=$3`,
              [f.propertyId, f.roomTypeId, f.selection.date],
            );
          return structuredClone(f.task);
        }
        return structuredClone(f.availability);
      });
      expect(result).toMatchObject({ kind: "unavailable" });
      expect(await f.state()).toEqual({ state: "unresolved", reconciliation_evidence: {} });
    },
  );
  it("does no provider IO for an ambiguous original receipt", async () => {
    const f = await channelInventoryFixture(),
      claimed = await f.claim(),
      get = vi.fn();
    if (claimed.kind !== "availability_claimed") throw new Error("claim unavailable");
    await (
      await prepareChannexRoomAvailabilityTransportFailurePersistence(channelPool, {
        receiptId: randomUUID(),
        attemptId: claimed.attemptId,
        jobAttemptId: claimed.jobAttemptId,
        workerId: claimed.workerId,
        propertyId: f.propertyId,
        connectionId: f.connectionId,
      })
    )();
    expect(
      await reconcileCurrentChannexRoomAvailability(
        channelPool,
        f.repository,
        f.lease,
        f.selection,
        claimed.attemptId,
        get,
      ),
    ).toMatchObject({ kind: "unavailable" });
    expect(get).not.toHaveBeenCalled();
  });
  it("credits an exactly correlated retained availability upload once", async () => {
    const f = await availabilityContinuationFixture();
    await f.store.continueUpload(f.job, f.progress, {
      workerId: f.lease.workerId,
      now: new Date(),
    });
    expect(
      (
        await admin.query(
          "SELECT status,attempts_count,max_attempts,locked_by,finished_at FROM platform.jobs WHERE id=$1",
          [f.job.jobId],
        )
      ).rows[0],
    ).toEqual({
      status: "pending",
      attempts_count: 1,
      max_attempts: 2,
      locked_by: null,
      finished_at: null,
    });
    await expect(
      f.store.continueUpload(f.job, f.progress, {
        workerId: f.lease.workerId,
        now: new Date(),
      }),
    ).rejects.toThrow("Current retained Channex upload required");
    expect(f.targetState.succeed).not.toHaveBeenCalled();
    expect(f.targetState.fail).not.toHaveBeenCalled();
  });
  it("gives the try back only for a Channex task still running (VAY-2352, VAY-2622)", async () => {
    const failure = {
      ok: false as const,
      code: "provider_unavailable" as const,
      message:
        "Channex availability reconciliation or upload unavailable (channex_task_not_finished).",
      retryAfterMs: 60_000,
      inProgress: true,
    };
    const row = async (jobId: string) =>
      (
        await admin.query(
          "SELECT status,attempts_count,max_attempts FROM platform.jobs WHERE id=$1",
          [jobId],
        )
      ).rows[0];
    for (const creditAttempt of [true, false]) {
      const f = await availabilityContinuationFixture();
      await expect(
        f.store.fail(f.job, failure, {
          workerId: f.lease.workerId,
          now: new Date(),
          retryable: true,
          retryAt: new Date(Date.now() + 60_000),
          creditAttempt,
        }),
      ).resolves.toBe("retry_scheduled");
      expect(await row(f.job.jobId)).toEqual({
        status: "pending",
        attempts_count: 1,
        max_attempts: creditAttempt ? 2 : 1,
      });
    }
  });
  it("does not credit an availability receipt through the pricing progress lane", async () => {
    const f = await availabilityContinuationFixture();
    await expect(
      f.store.continueUpload(
        f.job,
        { ...f.progress, code: "initial_upload_retained" },
        { workerId: f.lease.workerId, now: new Date() },
      ),
    ).rejects.toThrow("Current retained Channex upload required");
    expect(
      (
        await admin.query("SELECT max_attempts,status FROM platform.jobs WHERE id=$1", [
          f.job.jobId,
        ])
      ).rows[0],
    ).toEqual({ max_attempts: 1, status: "running" });
  });
  it("recovers a retained availability receipt after a final-attempt crash exactly once", async () => {
    const f = await availabilityContinuationFixture();
    const scopedPool = {
      connect: async () => {
        const client = await channelPool.connect();
        return {
          release: client.release.bind(client),
          query: (text: string, values?: unknown[]) =>
            client.query(
              text.includes('max_attempts AS "maxAttempts"')
                ? text.replace(
                    "WHERE queue_name = $1",
                    `WHERE id='${f.job.jobId}'::uuid AND queue_name = $1`,
                  )
                : text,
              values,
            ),
        };
      },
      end: async () => {},
    };
    const recoveringStore = createPgPmsChannexManagementWorkerStore({
      connectionString: TEST_DATABASE_URL!,
      pool: scopedPool,
      targetState: f.targetState,
      ariSyncMutating: true,
    });
    await admin.query("UPDATE platform.jobs SET locked_at=now()-interval '1 hour' WHERE id=$1", [
      f.job.jobId,
    ]);
    await expect(
      recoveringStore.claim({ workerId: "replacement", now: new Date() }),
    ).resolves.toMatchObject({ jobId: f.job.jobId, attemptNumber: 2, maxAttempts: 2 });
    await admin.query("UPDATE platform.jobs SET locked_at=now()-interval '1 hour' WHERE id=$1", [
      f.job.jobId,
    ]);
    await expect(recoveringStore.claim({ workerId: "third", now: new Date() })).resolves.toBeNull();
    expect(
      (
        await admin.query("SELECT status,max_attempts FROM platform.jobs WHERE id=$1", [
          f.job.jobId,
        ])
      ).rows[0],
    ).toEqual({ status: "dead_lettered", max_attempts: 2 });
  });
  it("writes no owner when current inventory is unavailable", async () => {
    const f = await channelInventoryFixture();
    f.selection.date = "2026-01-01";
    expect(await f.claim()).toMatchObject({ kind: "unavailable" });
    expect(
      (
        await admin.query(
          "SELECT count(*)::int AS count FROM pms.channex_room_availability_attempts WHERE property_id=$1",
          [f.propertyId],
        )
      ).rows[0].count,
    ).toBe(0);
  });
  it.each(["mapping", "binding", "lease", "entitlement"])(
    "holds availability when %s changes before the final guard",
    async (mode) => {
      const f = await channelInventoryFixture();
      expect(
        await f.prepare({
          getCurrentInventoryDay: async (request, guard) => {
            if (mode === "mapping")
              await admin.query(
                "UPDATE pms.channel_room_type_mappings SET external_room_type_id=$2 WHERE property_id=$1",
                [f.propertyId, randomUUID()],
              );
            if (mode === "binding")
              await admin.query(
                "UPDATE pms.channel_connections SET binding_generation=gen_random_uuid() WHERE id=$1",
                [f.connectionId],
              );
            if (mode === "lease")
              await admin.query(
                "UPDATE platform.jobs SET locked_at=now()-interval '1 hour' WHERE id=$1",
                [f.lease.jobId],
              );
            if (mode === "entitlement")
              await admin.query(
                "UPDATE identity.product_entitlements SET expires_at=now()-interval '1 second' WHERE organization_id=$1",
                [f.organizationId],
              );
            return f.repository.getCurrentInventoryDay(request, guard);
          },
        }),
      ).toMatchObject({ kind: "unavailable", reason: "consumer_authority_unavailable" });
    },
  );
  it.each([
    "foreign-room",
    "restrictions-only",
    "disabled-mapping",
    "expired-lease",
    "past-date",
    "degraded-connection",
    "setup-incomplete-connection",
    "uncanonical-property",
  ])("rejects %s availability preparation", async (mode) => {
    const f = await channelInventoryFixture();
    if (mode === "foreign-room") f.selection.roomTypeId = randomUUID();
    if (mode === "restrictions-only")
      await admin.query(
        `UPDATE platform.jobs SET payload=payload || '{"restrictionsOnly":true}'::jsonb WHERE id=$1`,
        [f.lease.jobId],
      );
    if (mode === "disabled-mapping")
      await admin.query(
        "UPDATE pms.channel_room_type_mappings SET status='disabled' WHERE property_id=$1",
        [f.propertyId],
      );
    if (mode === "expired-lease")
      await admin.query("UPDATE platform.jobs SET locked_at=now()-interval '1 hour' WHERE id=$1", [
        f.lease.jobId,
      ]);
    if (mode === "past-date") f.selection.date = "2026-01-01";
    if (mode === "degraded-connection" || mode === "setup-incomplete-connection")
      await admin.query("UPDATE pms.channel_connections SET connection_status=$2 WHERE id=$1", [
        f.connectionId,
        mode === "degraded-connection" ? "degraded" : "setup_incomplete",
      ]);
    if (mode === "uncanonical-property") {
      await admin.query("BEGIN");
      try {
        await admin.query(
          "UPDATE pms.channel_binding_claims SET external_property_id=$2 WHERE property_id=$1 AND claim_state='active'",
          [f.propertyId, ` ${f.propertyId} `],
        );
        await admin.query(
          "UPDATE pms.channel_connections SET external_property_id=$2 WHERE id=$1",
          [f.connectionId, ` ${f.propertyId} `],
        );
        await admin.query("COMMIT");
      } catch (error) {
        await admin.query("ROLLBACK");
        throw error;
      }
    }
    expect(await f.prepare()).toMatchObject({ kind: "unavailable" });
    expect(await f.claim()).toMatchObject({ kind: "unavailable" });
    expect(
      (
        await admin.query(
          "SELECT count(*)::int AS count FROM pms.channex_room_availability_attempts WHERE property_id=$1",
          [f.propertyId],
        )
      ).rows[0].count,
    ).toBe(0);
  });
  it("does not retain an old calendar snapshot across an inventory writer", async () => {
    const f = await dailyFixture(),
      blocker = new pg.Client({ connectionString: TEST_DATABASE_URL });
    await blocker.connect();
    try {
      await blocker.query(
        "SELECT pg_advisory_lock(hashtextextended(concat('pms-inventory:', $1::uuid::text),0))",
        [f.propertyId],
      );
      await expect(f.read()).rejects.toMatchObject({ code: "55P03" });
      // Model the protected append-only calendar publication while the writer owns inventory.
      await activateCalendarRevision(blocker, f, 2);
      f.calendarState.currentRevision = 1; // The initial unlocked probe is now stale.
      await blocker.query(
        "SELECT pg_advisory_unlock(hashtextextended(concat('pms-inventory:', $1::uuid::text),0))",
        [f.propertyId],
      );
      expect(await f.read()).toMatchObject({
        kind: "unavailable",
        reason: "configuration_not_current",
      });
    } finally {
      await blocker.end();
    }
  });
  it("cannot snapshot the old room set while its writer owns the scope", async () => {
    const f = await dailyFixture(),
      blocker = new pg.Client({ connectionString: TEST_DATABASE_URL });
    await blocker.connect();
    try {
      await blocker.query(
        "SELECT pg_advisory_lock(hashtext('pms.room_facts'),hashtext($1::uuid::text))",
        [f.propertyId],
      );
      await expect(f.read()).rejects.toMatchObject({ code: "55P03" });
      // A room-set change, which the calendar uses (room details alone no longer stale it).
      await blocker.query("UPDATE pms.room_types SET active=false WHERE id=$1", [f.roomTypeId]);
      await blocker.query(
        "SELECT pg_advisory_unlock(hashtext('pms.room_facts'),hashtext($1::uuid::text))",
        [f.propertyId],
      );
      expect(await f.read()).toMatchObject({
        kind: "unavailable",
        reason: "configuration_not_current",
      });
    } finally {
      await blocker.end();
    }
  });
  it("does not accept a reader that omits the transaction guard", async () => {
    const f = await channelInventoryFixture();
    const unguarded = {
      getCurrentInventoryDay: (
        request: Parameters<typeof f.repository.getCurrentInventoryDay>[0],
      ) => f.repository.getCurrentInventoryDay(request),
    };
    expect(await f.prepare(unguarded)).toMatchObject({
      kind: "unavailable",
      reason: "consumer_authority_unavailable",
    });
    expect(await f.claim(unguarded)).toMatchObject({
      kind: "unavailable",
      reason: "consumer_authority_unavailable",
    });
    expect(
      (
        await admin.query(
          "SELECT count(*)::int AS count FROM pms.channex_room_availability_attempts WHERE property_id=$1",
          [f.propertyId],
        )
      ).rows[0].count,
    ).toBe(0);
  });
  it("fails promptly on a concurrent mapping lock inside the inventory guard", async () => {
    const f = await channelInventoryFixture(),
      blocker = new pg.Client({ connectionString: TEST_DATABASE_URL });
    await blocker.connect();
    try {
      await expect(
        f.prepare({
          getCurrentInventoryDay: async (request, guard) => {
            await blocker.query("BEGIN");
            await blocker.query(
              "SELECT id FROM pms.channel_room_type_mappings WHERE property_id=$1 FOR UPDATE",
              [f.propertyId],
            );
            return f.repository.getCurrentInventoryDay(request, guard);
          },
        }),
      ).rejects.toMatchObject({ code: "55P03" });
      await blocker.query("ROLLBACK");
      expect(await f.prepare()).toMatchObject({ kind: "availability_prepared" });
    } finally {
      await blocker.end();
    }
  });
  it("returns no inventory evidence after a guard throws and releases its locks", async () => {
    const f = await channelInventoryFixture(),
      request = { propertyId: f.propertyId, roomTypeId: f.roomTypeId, stayDate: f.selection.date };
    await expect(
      f.repository.getCurrentInventoryDay(request, async () => {
        throw new Error("guard failed");
      }),
    ).rejects.toThrow("guard failed");
    expect(await f.prepare()).toMatchObject({ kind: "availability_prepared" });
  });
  async function dailyFixture(materialize = true) {
    const f = await createFixture(admin, repositories, [2, 1]);
    if (materialize)
      await f.repository.materializeInventory(
        materializationCommand(f, "daily-reader", 1, "2026-08-04", "2026-08-06"),
      );
    const request = { propertyId: f.propertyId, roomTypeId: f.roomTypeId, stayDate: "2026-08-04" };
    return { ...f, request, read: () => f.repository.getCurrentInventoryDay(request) };
  }
  it("reads canonical daily counts and owner revisions without modifying inventory", async () => {
    const f = await dailyFixture();
    expect(await f.read()).toMatchObject({
      kind: "available",
      materializedRevision: 1,
      propertyTimeZone: "Europe/Berlin",
      sourceRoomFactsRevision: 1,
      sourceRoomUnitsRevision: 1,
      day: { ...f.request, availableCount: 2, inventoryRevision: 1 },
    });
    await consumeAndOverrideFirstDay(admin, f);
    const before = await readFirstDay(admin, f);
    expect(await f.read()).toMatchObject({
      kind: "available",
      day: {
        availableCount: 0,
        assignedCount: 2,
        manualSellableLimitCount: 1,
        inventoryRevision: 3,
        sourceRevisions: { booking: 1, manual: 1 },
      },
    });
    expect(await readFirstDay(admin, f)).toEqual(before);
  });
  it("returns a verified zero for a linked stop-sell day", async () => {
    const f = await dailyFixture();
    await admin.query(
      `UPDATE pms.inventory_days SET available_count=0,inventory_revision=inventory_revision+1,
      linked_stop_sell=true,linked_source_revision=1 WHERE property_id=$1 AND room_type_id=$2`,
      [f.propertyId, f.roomTypeId],
    );
    expect(await f.read()).toMatchObject({
      kind: "available",
      day: { availableCount: 0, linkedStopSell: true, linkedSourceRevision: 1 },
    });
  });
  it.each([
    "calendar",
    "profile",
    "capacity",
    "room-set",
    "missing-day",
    "coverage",
    "foreign-room",
    "foreign-property",
    "invalid-date",
  ])("does not manufacture availability for %s", async (mode) => {
    const f = await dailyFixture(mode !== "missing-day");
    if (mode === "calendar") await activateCalendarRevision(admin, f, 2);
    if (mode === "profile") f.profileState.timeZone = "Asia/Kolkata";
    if (mode === "capacity") f.capacityState.revision = 2;
    if (mode === "room-set")
      await admin.query("UPDATE pms.room_types SET active=false WHERE id=$1", [f.roomTypeId]);
    if (mode === "coverage") f.request.stayDate = "2026-08-07";
    if (mode === "foreign-room") f.request.roomTypeId = randomUUID();
    if (mode === "foreign-property") f.request.propertyId = randomUUID();
    if (mode === "invalid-date") f.request.stayDate = "2026-02-30";
    expect(await f.read()).toMatchObject({ kind: "unavailable" });
  });
  it("keeps reading a day after hotel profile and room detail edits (VAY-2150)", async () => {
    const f = await dailyFixture();
    f.profileState.revision = 2;
    await admin.query("UPDATE pms.room_types SET room_facts_revision=2 WHERE id=$1", [
      f.roomTypeId,
    ]);
    expect(await f.read()).toMatchObject({ kind: "available" });
  });
  it("does not read across a concurrent inventory mutation", async () => {
    const f = await dailyFixture(),
      blocker = new pg.Client({ connectionString: TEST_DATABASE_URL });
    await blocker.connect();
    try {
      await blocker.query("BEGIN");
      await blocker.query(
        "SELECT pg_advisory_xact_lock(hashtextextended(concat('pms-inventory:', $1::uuid::text), 0))",
        [f.propertyId],
      );
      await expect(f.read()).rejects.toMatchObject({ code: "55P03" });
      await blocker.query("ROLLBACK");
      expect(await f.read()).toMatchObject({ kind: "available" });
    } finally {
      await blocker.end();
    }
  });
  it("rejects captured active-room evidence after closure without writing inventory", async () => {
    const fixture = await createFixture(admin, repositories, [2]);
    await admin.query(
      `INSERT INTO pms.room_type_closures
      (property_id,room_type_id,command_id,request_fingerprint,expected_room_facts_revision,
       expected_room_units_revision,previous_calendar_revision,closed_calendar_revision,
       cutoff_date,accepted_at,actor_user_id)
      VALUES ($1,$2,$3,$4,1,1,1,2,'2026-08-04',now(),$5)`,
      [fixture.propertyId, fixture.roomTypeId, randomUUID(), "a".repeat(64), fixture.actorUserId],
    );
    expect(
      await fixture.repository.materializeInventory(
        materializationCommand(fixture, "closed", 1, "2026-08-04", "2026-08-06"),
      ),
    ).toMatchObject({ ok: false, error: { code: "configuration_not_current" } });
    expect(
      (
        await admin.query(
          "SELECT count(*)::int AS count FROM pms.inventory_days WHERE property_id=$1",
          [fixture.propertyId],
        )
      ).rows,
    ).toEqual([{ count: 0 }]);
  });

  it("adds a new room to stored coverage and still rejects missing old-room rows", async () => {
    const newRoom = randomUUID();
    const additionalRoomTypes: string[] = [];
    const fixture = await createFixture(admin, repositories, [2, 2], additionalRoomTypes);
    await fixture.repository.materializeInventory(
      materializationCommand(fixture, "before-add", 1, "2026-08-04", "2026-08-06"),
    );
    await admin.query(
      "UPDATE pms.inventory_days SET assigned_count=1, available_count=1, booking_source_revision=1, inventory_revision=2 WHERE property_id=$1 AND stay_date='2026-08-05'",
      [fixture.propertyId],
    );
    await admin.query(
      "INSERT INTO pms.room_types (id,property_id,name) VALUES ($1,$2,'New room')",
      [newRoom, fixture.propertyId],
    );
    additionalRoomTypes.push(newRoom);
    const next = fixture.configurations.get(2)!;
    (fixture.configurations as Map<number, PmsOperatingCalendarConfigurationSnapshot>).set(2, {
      ...next,
      sourceInputs: {
        ...next.sourceInputs,
        roomBindings: [
          ...next.sourceInputs.roomBindings,
          { ...next.sourceInputs.roomBindings[0]!, roomTypeId: newRoom },
        ].sort((a, b) => a.roomTypeId.localeCompare(b.roomTypeId)),
      },
    });
    await activateCalendarRevision(admin, fixture, 2);
    // A horizon that ends before the stored one also fills the stored end for the new room
    // (VAY-2138); the result and coverage still describe the requested days only.
    await expect(
      fixture.repository.materializeInventory(
        materializationCommand(fixture, "partial-add-end", 2, "2026-08-04", "2026-08-05"),
      ),
    ).resolves.toMatchObject({ ok: true, outcome: "rematerialized", changedDayCount: 4 });
    expect(
      (
        await admin.query(
          "SELECT calendar_revision, coverage_through::text FROM pms.inventory_materialization_coverage WHERE property_id=$1",
          [fixture.propertyId],
        )
      ).rows,
    ).toEqual([{ calendar_revision: 2, coverage_through: "2026-08-05" }]);
    await expect(inventoryDayCount(admin, fixture.propertyId, newRoom)).resolves.toBe(3);
    const command = materializationCommand(fixture, "add-room", 2, "2026-08-04", "2026-08-06");
    const result = await fixture.repository.materializeInventory(command);
    expect(result).toMatchObject({ ok: true, outcome: "rematerialized" });
    await expect(fixture.repository.materializeInventory(command)).resolves.toEqual(result);
    const rows = await admin.query(
      "SELECT room_type_id,stay_date::text,assigned_count,available_count FROM pms.inventory_days WHERE property_id=$1",
      [fixture.propertyId],
    );
    expect(rows.rows).toHaveLength(6);
    expect(
      rows.rows.find((r) => r.room_type_id === fixture.roomTypeId && r.stay_date === "2026-08-05"),
    ).toMatchObject({ assigned_count: 1, available_count: 1 });
    await expect(
      admin.query(
        "DELETE FROM pms.inventory_days WHERE property_id=$1 AND room_type_id=$2 AND stay_date='2026-08-05'",
        [fixture.propertyId, fixture.roomTypeId],
      ),
    ).rejects.toThrow("inventory materialization coverage is not exact and gap-free");
  });

  it("adds a new room after the horizon start moved forward (VAY-2134)", async () => {
    const newRoom = randomUUID();
    const additionalRoomTypes: string[] = [];
    const fixture = await createFixture(admin, repositories, [2, 2], additionalRoomTypes);
    // The first save was the day before the property's today (2026-08-04 in Berlin).
    await fixture.repository.materializeInventory(
      materializationCommand(fixture, "moved-before-add", 1, "2026-08-03", "2026-08-05"),
    );
    await admin.query(
      "UPDATE pms.inventory_days SET assigned_count=1, available_count=1, booking_source_revision=1, inventory_revision=2 WHERE property_id=$1 AND stay_date='2026-08-04'",
      [fixture.propertyId],
    );
    await admin.query(
      "INSERT INTO pms.room_types (id,property_id,name) VALUES ($1,$2,'New room')",
      [newRoom, fixture.propertyId],
    );
    additionalRoomTypes.push(newRoom);
    const next = fixture.configurations.get(2)!;
    (fixture.configurations as Map<number, PmsOperatingCalendarConfigurationSnapshot>).set(2, {
      ...next,
      sourceInputs: {
        ...next.sourceInputs,
        roomBindings: [
          ...next.sourceInputs.roomBindings,
          { ...next.sourceInputs.roomBindings[0]!, roomTypeId: newRoom },
        ].sort((a, b) => a.roomTypeId.localeCompare(b.roomTypeId)),
      },
    });
    await activateCalendarRevision(admin, fixture, 2);

    // A start after the property's today would leave today without the new room.
    await expect(
      fixture.repository.materializeInventory(
        materializationCommand(fixture, "moved-add-future", 2, "2026-08-05", "2026-08-07"),
      ),
    ).resolves.toMatchObject({ ok: false, error: { code: "inventory_invariant_violation" } });
    // The setup client starts at the property's today, a day after the first save.
    await expect(
      fixture.repository.materializeInventory(
        materializationCommand(fixture, "moved-add", 2, "2026-08-04", "2026-08-06"),
      ),
    ).resolves.toMatchObject({ ok: true, outcome: "rematerialized" });
    expect(
      (
        await admin.query(
          "SELECT calendar_revision,coverage_from::text,coverage_through::text FROM pms.inventory_materialization_coverage WHERE property_id=$1",
          [fixture.propertyId],
        )
      ).rows,
    ).toEqual([
      { calendar_revision: 2, coverage_from: "2026-08-04", coverage_through: "2026-08-06" },
    ]);
    const rows = (
      await admin.query(
        "SELECT room_type_id,stay_date::text,calendar_revision,assigned_count FROM pms.inventory_days WHERE property_id=$1 ORDER BY room_type_id,stay_date",
        [fixture.propertyId],
      )
    ).rows;
    expect(rows.filter((r) => r.room_type_id === newRoom).map((r) => r.stay_date)).toEqual([
      "2026-08-04",
      "2026-08-05",
      "2026-08-06",
    ]);
    // The old room keeps its history before the new start and its booking inside it.
    expect(rows.filter((r) => r.room_type_id === fixture.roomTypeId)).toEqual([
      expect.objectContaining({ stay_date: "2026-08-03", calendar_revision: 1 }),
      expect.objectContaining({ stay_date: "2026-08-04", calendar_revision: 2, assigned_count: 1 }),
      expect.objectContaining({ stay_date: "2026-08-05", calendar_revision: 2 }),
      expect.objectContaining({ stay_date: "2026-08-06", calendar_revision: 2 }),
    ]);
    await expect(
      fixture.repository.materializeInventory(
        materializationCommand(fixture, "moved-extend", 2, "2026-08-04", "2026-08-07"),
      ),
    ).resolves.toMatchObject({ ok: true, outcome: "extended" });
    await expect(
      admin.query(
        "DELETE FROM pms.inventory_days WHERE property_id=$1 AND room_type_id=$2 AND stay_date='2026-08-07'",
        [fixture.propertyId, newRoom],
      ),
    ).rejects.toThrow("inventory materialization coverage is not exact and gap-free");
  });

  it("adds a new room across an auto-open tail past the requested horizon (VAY-2138)", async () => {
    const additionalRoomTypes: string[] = [];
    const fixture = await createFixture(admin, repositories, [2, 2], additionalRoomTypes);
    await expect(
      fixture.repository.materializeInventory(
        materializationCommand(fixture, "tail-initial", 1, "2026-08-03", "2027-08-03"),
      ),
    ).resolves.toMatchObject({ ok: true, outcome: "applied" });
    // Auto-open opened eight weeks past the 366-day horizon; a guest booked one tail night.
    await writeStoredTail(admin, fixture, "2027-08-04", "2027-09-30", true);
    await admin.query(
      "UPDATE pms.inventory_days SET assigned_count=1, available_count=1, booking_source_revision=1, inventory_revision=2 WHERE property_id=$1 AND stay_date='2027-09-01'",
      [fixture.propertyId],
    );
    const oldTail = () =>
      admin.query(
        "SELECT to_jsonb(day) AS day FROM pms.inventory_days day WHERE property_id=$1 AND room_type_id=$2 AND stay_date>'2027-08-04' ORDER BY stay_date",
        [fixture.propertyId, fixture.roomTypeId],
      );
    const before = (await oldTail()).rows;
    const newRoom = await addRoomAtRevision(admin, fixture, additionalRoomTypes, 2);

    // The setup client asks for 366 days from the property's today (2026-08-04), a day later.
    const command = materializationCommand(fixture, "tail-add", 2, "2026-08-04", "2027-08-04");
    const result = await fixture.repository.materializeInventory(command);
    expect(result).toMatchObject({
      ok: true,
      outcome: "rematerialized",
      changedDayCount: 732,
      coverage: { coverageFrom: "2026-08-04", coverageThrough: "2027-08-04" },
    });
    await expect(fixture.repository.materializeInventory(command)).resolves.toEqual(result);
    const rooms = await admin.query(
      `SELECT room_type_id, count(*)::int AS days, min(stay_date)::text AS first,
              max(stay_date)::text AS last, max(calendar_revision) AS revision
       FROM pms.inventory_days WHERE property_id=$1 AND stay_date>='2026-08-04'
       GROUP BY room_type_id ORDER BY room_type_id = $2`,
      [fixture.propertyId, fixture.roomTypeId],
    );
    expect(rooms.rows).toEqual([
      { room_type_id: newRoom, days: 423, first: "2026-08-04", last: "2027-09-30", revision: 2 },
      {
        room_type_id: fixture.roomTypeId,
        days: 423,
        first: "2026-08-04",
        last: "2027-09-30",
        revision: 2,
      },
    ]);
    // Old-room tail rows, including the booking, are untouched and stay outside coverage.
    expect((await oldTail()).rows).toEqual(before);
    await expect(
      fixture.repository.getInventoryLaunchReadiness({
        propertyId: fixture.propertyId,
        requiredCoverage: { from: "2026-08-04", through: "2027-08-04" },
      }),
    ).resolves.toMatchObject({ ready: true, blockers: [] });

    // Auto-open's next pass plans the tail for every room without the previous calendar.
    const configuration = fixture.configurations.get(2)!;
    const horizon = { from: "2027-08-05", through: "2027-09-30" };
    const tailRows = await lockPmsInventoryDaysForMaterialization(
      admin as unknown as PmsInventoryMaterializationRepositoryClient,
      { propertyId: fixture.propertyId, horizon },
      configuration,
    );
    expect(tailRows).toHaveLength(114);
    expect(
      planPmsInventoryMaterialization({
        propertyId: fixture.propertyId,
        configurationSource: configuration.source,
        configuration,
        horizon,
        currentDays: tailRows,
      }),
    ).toMatchObject({ ok: true, outcome: "rematerialized" });
  });

  it("adds a new room only over a complete stored tail (VAY-2138)", async () => {
    const additionalRoomTypes: string[] = [];
    const fixture = await createFixture(admin, repositories, [2, 2], additionalRoomTypes);
    await fixture.repository.materializeInventory(
      materializationCommand(fixture, "stale-initial", 1, "2026-08-04", "2026-08-06"),
    );
    // A later save shrank coverage back to the requested days, leaving a stale tail.
    await writeStoredTail(admin, fixture, "2026-08-07", "2026-08-10", false);
    const newRoom = await addRoomAtRevision(admin, fixture, additionalRoomTypes, 2);
    const add = (key: string) =>
      fixture.repository.materializeInventory(
        materializationCommand(fixture, key, 2, "2026-08-04", "2026-08-06"),
      );
    const rejected = { ok: false, error: { code: "inventory_invariant_violation" } };
    const unchanged = async () => {
      await expect(inventoryDayCount(admin, fixture.propertyId, newRoom)).resolves.toBe(0);
      expect(
        (
          await admin.query(
            "SELECT calendar_revision FROM pms.inventory_materialization_coverage WHERE property_id=$1",
            [fixture.propertyId],
          )
        ).rows,
      ).toEqual([{ calendar_revision: 1 }]);
    };

    // An old room missing a tail day is corruption, not a room addition.
    const removed = await admin.query(
      "DELETE FROM pms.inventory_days day WHERE property_id=$1 AND stay_date='2026-08-08' RETURNING to_jsonb(day) AS day",
      [fixture.propertyId],
    );
    await expect(add("stale-gap")).resolves.toEqual(rejected);
    await unchanged();
    await admin.query(
      "INSERT INTO pms.inventory_days SELECT * FROM jsonb_populate_record(NULL::pms.inventory_days, $1::jsonb)",
      [removed.rows[0].day],
    );

    // A new room that already holds some tail rows is partial, not new.
    const configuration = fixture.configurations.get(2)!;
    const partial = planPmsInventoryMaterialization({
      propertyId: fixture.propertyId,
      configurationSource: configuration.source,
      configuration,
      horizon: { from: "2026-08-09", through: "2026-08-09" },
      currentDays: [],
    });
    if (!partial.ok) throw new Error(partial.error.code);
    await persistPmsInventoryMaterializationDays(
      admin as unknown as PmsInventoryMaterializationRepositoryClient,
      partial.days.filter((day) => day.roomTypeId === newRoom),
      ACCEPTED_AT,
    );
    await expect(add("stale-partial")).resolves.toEqual(rejected);
    await admin.query("DELETE FROM pms.inventory_days WHERE property_id=$1 AND room_type_id=$2", [
      fixture.propertyId,
      newRoom,
    ]);
    await unchanged();

    // Coverage that claims days no longer stored also fails closed.
    const setCoverageThrough = (through: string, days: number) =>
      admin.query(
        "UPDATE pms.inventory_materialization_coverage SET coverage_through=$2::date, expected_day_count=$3, materialized_day_count=$3 WHERE property_id=$1",
        [fixture.propertyId, through, days],
      );
    await admin.query("BEGIN; SET LOCAL session_replication_role=replica");
    await setCoverageThrough("2026-08-10", 7);
    await admin.query(
      "DELETE FROM pms.inventory_days WHERE property_id=$1 AND stay_date>'2026-08-08'",
      [fixture.propertyId],
    );
    await admin.query("COMMIT");
    await expect(add("stale-claimed")).resolves.toEqual(rejected);
    await unchanged();
    await writeStoredTail(admin, fixture, "2026-08-09", "2026-08-10", false);
    await admin.query("BEGIN; SET LOCAL session_replication_role=replica");
    await setCoverageThrough("2026-08-06", 3);
    await admin.query("COMMIT");

    // The complete stale tail fills, past the stored coverage end.
    await expect(add("stale-add")).resolves.toMatchObject({ ok: true, outcome: "rematerialized" });
    await expect(inventoryDayCount(admin, fixture.propertyId, newRoom)).resolves.toBe(7);
  });

  it("keeps a selected room current when only an unrelated room awaits materialization", async () => {
    const newRoom = randomUUID();
    const additionalRoomTypes: string[] = [];
    const fixture = await createFixture(admin, repositories, [2, 2], additionalRoomTypes);
    await fixture.repository.materializeInventory(
      materializationCommand(fixture, "selected-before-add", 1, "2026-08-04", "2026-08-04"),
    );
    await admin.query(
      "INSERT INTO pms.room_types (id,property_id,name) VALUES ($1,$2,'Unmaterialized room')",
      [newRoom, fixture.propertyId],
    );
    additionalRoomTypes.push(newRoom);
    const next = fixture.configurations.get(2)!;
    (fixture.configurations as Map<number, PmsOperatingCalendarConfigurationSnapshot>).set(2, {
      ...next,
      sourceInputs: {
        ...next.sourceInputs,
        roomBindings: [
          ...next.sourceInputs.roomBindings,
          { ...next.sourceInputs.roomBindings[0]!, roomTypeId: newRoom },
        ].sort((a, b) => a.roomTypeId.localeCompare(b.roomTypeId)),
      },
    });
    await activateCalendarRevision(admin, fixture, 2);
    const request = {
      propertyId: fixture.propertyId,
      roomTypeId: fixture.roomTypeId,
      stayDate: "2026-08-04",
    };
    expect(
      Number(
        (
          await admin.query(
            "SELECT calendar_revision FROM pms.inventory_days WHERE property_id=$1 AND room_type_id=$2 AND stay_date=$3",
            [fixture.propertyId, fixture.roomTypeId, request.stayDate],
          )
        ).rows[0]?.calendar_revision,
      ),
    ).toBe(1);
    await expect(fixture.repository.getCurrentInventoryDay(request)).resolves.toMatchObject({
      kind: "unavailable",
      reason: "coverage_unavailable",
    });
    await expect(
      fixture.repository.getCurrentInventoryDay({ ...request, materializationScope: "room" }),
    ).resolves.toMatchObject({
      kind: "available",
      materializedRevision: 1,
      configurationSource: { revision: "calendar:1" },
      day: request,
    });
    const changed = configurationSnapshot({
      propertyId: fixture.propertyId,
      roomTypeId: fixture.roomTypeId,
      revision: 3,
      startingLimit: 1,
      additionalRoomTypes: [newRoom],
    });
    (fixture.configurations as Map<number, PmsOperatingCalendarConfigurationSnapshot>).set(
      3,
      changed,
    );
    await seedCalendarRevision(admin, {
      organizationId: fixture.organizationId,
      propertyId: fixture.propertyId,
      roomTypeId: fixture.roomTypeId,
      actorUserId: fixture.actorUserId,
      revision: 3,
      startingLimit: 1,
      additionalRoomTypes: [newRoom],
    });
    fixture.calendarState.currentRevision = 3;
    await expect(
      fixture.repository.getCurrentInventoryDay({ ...request, materializationScope: "room" }),
    ).resolves.toMatchObject({ kind: "unavailable", reason: "coverage_unavailable" });
  });

  it("applies, replays, extends, and rematerializes without erasing retained owners", async () => {
    const fixture = await createFixture(admin, repositories, [2, 1]);
    const first = materializationCommand(fixture, "first", 1, "2026-08-04", "2026-08-06");

    const applied = await fixture.repository.materializeInventory(first);
    expect(applied).toMatchObject({
      ok: true,
      outcome: "applied",
      changedDayCount: 3,
      projectionRefreshIntent: {
        eventType: "pms.inventory.projection_refresh_requested",
        reason: "full_horizon_apply",
        roomTypeIds: [fixture.roomTypeId],
      },
    });
    await expect(fixture.repository.materializeInventory(first)).resolves.toEqual(applied);
    await expect(
      fixture.repository.materializeInventory({
        ...first,
        horizon: { from: "2026-08-04", through: "2026-08-07" },
      }),
    ).resolves.toEqual({ ok: false, error: { code: "idempotency_key_conflict" } });
    await expect(sideEffectCounts(admin, fixture.propertyId)).resolves.toEqual({
      audits: 1,
      idempotency: 1,
      events: 1,
      outbox: 1,
    });
    expect(
      (
        await admin.query(
          `SELECT payload FROM platform.outbox_events
           WHERE property_id=$1 AND destination='pms.channel-manager'
             AND event_type='pms.inventory.ari_changed'`,
          [fixture.propertyId],
        )
      ).rows,
    ).toEqual([{ payload: expect.objectContaining({ reason: "full_horizon_apply" }) }]);

    const unchanged = await fixture.repository.materializeInventory(
      materializationCommand(fixture, "unchanged", 1, "2026-08-04", "2026-08-06"),
    );
    expect(unchanged).toMatchObject({
      ok: true,
      outcome: "unchanged",
      changedDayCount: 0,
      projectionRefreshIntent: null,
    });
    await expect(sideEffectCounts(admin, fixture.propertyId)).resolves.toEqual({
      audits: 2,
      idempotency: 2,
      events: 1,
      outbox: 1,
    });

    await expect(
      fixture.repository.getInventoryLaunchReadiness({
        propertyId: fixture.propertyId,
        requiredCoverage: { from: "2026-08-04", through: "2026-08-06" },
      }),
    ).resolves.toMatchObject({ ready: true, blockers: [] });

    await consumeAndOverrideFirstDay(admin, fixture);
    await expect(
      fixture.repository.getInventoryLaunchReadiness({
        propertyId: fixture.propertyId,
        requiredCoverage: { from: "2026-08-04", through: "2026-08-06" },
      }),
    ).resolves.toMatchObject({ ready: true, blockers: [] });

    const extended = await fixture.repository.materializeInventory(
      materializationCommand(fixture, "extend", 1, "2026-08-04", "2026-08-07"),
    );
    expect(extended).toMatchObject({
      ok: true,
      outcome: "extended",
      changedDayCount: 1,
      projectionRefreshIntent: { reason: "horizon_extension" },
    });
    await expect(readFirstDay(admin, fixture)).resolves.toMatchObject({
      assignedCount: 2,
      bookingRevision: 1,
      manualLimit: 1,
      manualRevision: 1,
      inventoryRevision: 3,
      linkedStopSell: false,
      linkedSourceRevision: 0,
      availableCount: 0,
    });

    await activateCalendarRevision(admin, fixture, 2);
    const rematerialized = await fixture.repository.materializeInventory(
      materializationCommand(fixture, "revision-two", 2, "2026-08-04", "2026-08-07"),
    );
    expect(rematerialized).toMatchObject({
      ok: true,
      outcome: "rematerialized",
      changedDayCount: 4,
      projectionRefreshIntent: { reason: "rematerialization", materializedRevision: 2 },
    });
    await expect(readFirstDay(admin, fixture)).resolves.toEqual({
      calendarRevision: 2,
      inventoryRevision: 4,
      generatedLimit: 1,
      generatedRevision: 2,
      assignedCount: 2,
      bookingRevision: 1,
      manualLimit: 1,
      manualRevision: 1,
      linkedStopSell: false,
      linkedSourceRevision: 0,
      availableCount: 0,
    });
    await expect(
      fixture.repository.getInventoryLaunchReadiness({
        propertyId: fixture.propertyId,
        requiredCoverage: { from: "2026-08-04", through: "2026-08-07" },
      }),
    ).resolves.toMatchObject({ ready: true, blockers: [] });
    fixture.calendarState.readCount = 0;
    fixture.calendarState.staleOnRead = 2;
    await expect(
      fixture.repository.getInventoryLaunchReadiness({
        propertyId: fixture.propertyId,
        requiredCoverage: { from: "2026-08-04", through: "2026-08-07" },
      }),
    ).resolves.toBeNull();
    await expect(sideEffectCounts(admin, fixture.propertyId)).resolves.toEqual({
      audits: 4,
      idempotency: 4,
      events: 3,
      outbox: 3,
    });
  });

  it("finishes an earlier partial rematerialization at the current calendar revision", async () => {
    const fixture = await createFixture(admin, repositories, [2, 1]);
    await fixture.repository.materializeInventory(
      materializationCommand(fixture, "initial-full", 1, "2026-08-04", "2026-08-07"),
    );
    await activateCalendarRevision(admin, fixture, 2);
    await expect(
      fixture.repository.materializeInventory(
        materializationCommand(fixture, "partial-new", 2, "2026-08-04", "2026-08-05"),
      ),
    ).resolves.toMatchObject({ ok: true, outcome: "rematerialized" });
    const retained = await readFirstDay(admin, fixture);
    const command = materializationCommand(fixture, "finish-new", 2, "2026-08-04", "2026-08-07");
    const completed = await fixture.repository.materializeInventory(command);
    expect(completed).toMatchObject({ ok: true, outcome: "rematerialized", changedDayCount: 2 });
    await expect(fixture.repository.materializeInventory(command)).resolves.toEqual(completed);
    await expect(readFirstDay(admin, fixture)).resolves.toEqual(retained);
    await expect(
      fixture.repository.getInventoryLaunchReadiness({
        propertyId: fixture.propertyId,
        requiredCoverage: { from: "2026-08-04", through: "2026-08-07" },
      }),
    ).resolves.toMatchObject({ ready: true, blockers: [] });
  });

  it("stop-sells newly extended dates for an existing linked cause", async () => {
    const fixture = await createFixture(admin, repositories, [2]);
    const groupId = randomUUID();
    const sourceRoomTypeId = randomUUID();
    await admin.query(
      `INSERT INTO pms.linked_inventory_groups (id, property_id, name)
       VALUES ($1::uuid, $2::uuid, 'Convertible rooms')`,
      [groupId, fixture.propertyId],
    );
    await admin.query(
      "UPDATE pms.room_types SET linked_inventory_group_id=$1::uuid WHERE id=$2::uuid",
      [groupId, fixture.roomTypeId],
    );
    await admin.query(
      `INSERT INTO pms.room_types (id, property_id, name, active, linked_inventory_group_id)
       VALUES ($1::uuid, $2::uuid, 'Linked source', false, $3::uuid)`,
      [sourceRoomTypeId, fixture.propertyId, groupId],
    );
    await admin.query(
      `INSERT INTO pms.room_blocks
         (property_id, room_type_id, starts_on, ends_on, reason)
       VALUES ($1::uuid, $2::uuid, DATE '2026-08-04', DATE '2026-08-07', 'Maintenance')`,
      [fixture.propertyId, sourceRoomTypeId],
    );

    const initial = await fixture.repository.materializeInventory(
      materializationCommand(fixture, "linked-initial", 1, "2026-08-04", "2026-08-05"),
    );
    if (!initial.ok) throw new Error(initial.error.code);
    expect(initial).toMatchObject({ ok: true, outcome: "applied", changedDayCount: 2 });
    const extension = await fixture.repository.materializeInventory(
      materializationCommand(fixture, "linked-extend", 1, "2026-08-04", "2026-08-07"),
    );
    if (!extension.ok) throw new Error(extension.error.code);
    expect(extension).toMatchObject({ ok: true, outcome: "extended", changedDayCount: 2 });

    await expect(
      admin.query(
        `SELECT linked_stop_sell AS stopped, linked_source_revision AS revision,
                available_count AS available
         FROM pms.inventory_days
         WHERE property_id=$1::uuid AND room_type_id=$2::uuid
         ORDER BY stay_date`,
        [fixture.propertyId, fixture.roomTypeId],
      ),
    ).resolves.toMatchObject({
      rows: Array.from({ length: 4 }, () => ({ stopped: true, revision: 1, available: 0 })),
    });
    await expect(
      admin.query<{ count: number }>(
        `SELECT count(*)::int AS count FROM platform.outbox_events
         WHERE property_id=$1::uuid AND resource_type='linked_inventory'`,
        [fixture.propertyId],
      ),
    ).resolves.toMatchObject({ rows: [{ count: 6 }] });
  });

  it("persists the complete 366-day launch horizon", async () => {
    const fixture = await createFixture(admin, repositories, [2]);
    const result = await fixture.repository.materializeInventory(
      materializationCommand(fixture, "full-horizon", 1, "2026-08-04", "2027-08-04"),
    );
    expect(result).toMatchObject({
      ok: true,
      outcome: "applied",
      changedDayCount: 366,
      coverage: { expectedDayCount: 366, materializedDayCount: 366, gaps: [] },
    });
    expect(fixture.calendarState.readCount).toBe(0);
    const count = await admin.query<{ count: string }>(
      `SELECT count(*)::text AS count
       FROM pms.inventory_days
       WHERE property_id = $1::uuid`,
      [fixture.propertyId],
    );
    expect(count.rows[0]?.count).toBe("366");
  });

  it("serializes concurrent exact commands to one durable mutation and one receipt-free replay", async () => {
    const fixture = await createFixture(admin, repositories, [2]);
    const command = materializationCommand(fixture, "concurrent", 1, "2026-08-04", "2026-08-06");

    const [left, right] = await Promise.all([
      fixture.repository.materializeInventory(command),
      fixture.repository.materializeInventory(command),
    ]);

    expect(left).toEqual(right);
    expect(left).toMatchObject({ ok: true, outcome: "applied", changedDayCount: 3 });
    expect(fixture.authorize).toHaveBeenCalledTimes(2);
    await expect(sideEffectCounts(admin, fixture.propertyId)).resolves.toEqual({
      audits: 1,
      idempotency: 1,
      events: 1,
      outbox: 1,
    });
  });

  it("shares the established property inventory lock identity with legacy inventory writers", async () => {
    const fixture = await createFixture(admin, repositories, [2]);
    const blocker = new pg.Client({ connectionString: TEST_DATABASE_URL! });
    await blocker.connect();
    try {
      const blockerProcessId = await backendProcessId(blocker);
      await blocker.query("BEGIN");
      await blocker.query(
        `SELECT pg_advisory_xact_lock(
           hashtextextended(concat('pms-inventory:', $1::text), 0)
         )`,
        [fixture.propertyId],
      );
      const pending = fixture.repository.materializeInventory(
        materializationCommand(fixture, "legacy-lock", 1, "2026-08-04", "2026-08-04"),
      );
      void pending.catch(() => {});
      await waitForLockWaiter(admin, blockerProcessId);
      await blocker.query("COMMIT");
      await expect(pending).resolves.toMatchObject({ ok: true, outcome: "applied" });
    } finally {
      await blocker.query("ROLLBACK").catch(() => undefined);
      await blocker.end();
    }
  });

  it("reauthorizes before replay and fails closed without exposing the stored result", async () => {
    const fixture = await createFixture(admin, repositories, [2]);
    const command = materializationCommand(fixture, "reauthorize", 1, "2026-08-04", "2026-08-04");
    await expect(fixture.repository.materializeInventory(command)).resolves.toMatchObject({
      ok: true,
    });

    fixture.authorizationState.allowed = false;
    await expect(fixture.repository.materializeInventory(command)).resolves.toEqual({
      ok: false,
      error: { code: "configuration_not_found" },
    });
    await expect(sideEffectCounts(admin, fixture.propertyId)).resolves.toEqual({
      audits: 1,
      idempotency: 1,
      events: 1,
      outbox: 1,
    });
  });

  it("rejects a self-consistent stored replay that escapes the authorized organization", async () => {
    const fixture = await createFixture(admin, repositories, [2]);
    const command = materializationCommand(fixture, "bound-replay", 1, "2026-08-04", "2026-08-04");
    const applied = await fixture.repository.materializeInventory(command);
    if (!applied.ok || !applied.projectionRefreshIntent) {
      throw new Error("Expected changed materialization result");
    }
    const stored = JSON.parse(JSON.stringify(applied)) as Record<string, unknown>;
    const intent = stored["projectionRefreshIntent"] as Record<string, unknown>;
    intent["organizationId"] = randomUUID();
    await admin.query(
      `UPDATE platform.idempotency_keys
       SET idempotency_metadata = idempotency_metadata || jsonb_build_object('result', $2::jsonb),
           response_body_hash = $3
       WHERE property_id = $1::uuid AND operation = 'pms.inventory.materialize'`,
      [fixture.propertyId, JSON.stringify(stored), sha256(stableJson(stored))],
    );

    await expect(fixture.repository.materializeInventory(command)).resolves.toEqual({
      ok: false,
      error: { code: "idempotency_key_conflict" },
    });
    await expect(sideEffectCounts(admin, fixture.propertyId)).resolves.toEqual({
      audits: 1,
      idempotency: 1,
      events: 1,
      outbox: 1,
    });
  });

  it("rejects stale evidence and adopts only pristine onboarding inventory", async () => {
    const newerCalendar = await createFixture(admin, repositories, [2, 1]);
    await activateCalendarRevision(admin, newerCalendar, 2);
    await expect(
      newerCalendar.repository.materializeInventory(
        materializationCommand(newerCalendar, "newer-calendar", 1, "2026-08-04", "2026-08-04"),
      ),
    ).resolves.toEqual({ ok: false, error: { code: "configuration_not_current" } });
    await expect(inventoryDayCount(admin, newerCalendar.propertyId)).resolves.toBe(0);
    await expect(sideEffectCounts(admin, newerCalendar.propertyId)).resolves.toEqual({
      audits: 1,
      idempotency: 1,
      events: 0,
      outbox: 0,
    });

    // Only a new time zone makes the hotel profile stale for the calendar (VAY-2150).
    const staleProfile = await createFixture(admin, repositories, [2]);
    staleProfile.profileState.timeZone = "Asia/Kolkata";
    await expect(
      staleProfile.repository.materializeInventory(
        materializationCommand(staleProfile, "stale-profile", 1, "2026-08-04", "2026-08-04"),
      ),
    ).resolves.toEqual({ ok: false, error: { code: "configuration_not_current" } });
    await expect(inventoryDayCount(admin, staleProfile.propertyId)).resolves.toBe(0);
    await expect(sideEffectCounts(admin, staleProfile.propertyId)).resolves.toEqual({
      audits: 1,
      idempotency: 1,
      events: 0,
      outbox: 0,
    });

    const staleCapacity = await createFixture(admin, repositories, [2]);
    staleCapacity.capacityState.count = 3;
    await expect(
      staleCapacity.repository.materializeInventory(
        materializationCommand(staleCapacity, "stale-capacity", 1, "2026-08-04", "2026-08-04"),
      ),
    ).resolves.toEqual({ ok: false, error: { code: "configuration_not_current" } });
    await expect(inventoryDayCount(admin, staleCapacity.propertyId)).resolves.toBe(0);
    await expect(sideEffectCounts(admin, staleCapacity.propertyId)).resolves.toEqual({
      audits: 1,
      idempotency: 1,
      events: 0,
      outbox: 0,
    });

    const legacy = await createFixture(admin, repositories, [2]);
    await admin.query(
      `INSERT INTO pms.inventory_days (
         property_id, room_type_id, stay_date, total_count,
         assigned_count, blocked_count, available_count, status, source_freshness
       ) VALUES (
         $1::uuid, $2::uuid, DATE '2026-08-04', 2, 0, 0, 2, 'open',
         jsonb_build_object('pms', jsonb_build_object(
           'status', 'fresh', 'generatedAt', $3::timestamptz, 'horizonDays', 366
         ))
       )`,
      [legacy.propertyId, legacy.roomTypeId, ACCEPTED_AT.toISOString()],
    );
    await expect(
      legacy.repository.materializeInventory(
        materializationCommand(legacy, "legacy", 1, "2026-08-04", "2026-08-04"),
      ),
    ).resolves.toMatchObject({ ok: true, outcome: "applied", changedDayCount: 1 });
    const stored = await admin.query<{ calendarRevision: number | null; sourceFreshness: unknown }>(
      `SELECT calendar_revision AS "calendarRevision", source_freshness AS "sourceFreshness"
       FROM pms.inventory_days WHERE property_id = $1::uuid`,
      [legacy.propertyId],
    );
    expect(stored.rows).toEqual([
      {
        calendarRevision: 1,
        sourceFreshness: {
          pms: { status: "fresh", generatedAt: expect.any(String), horizonDays: 366 },
        },
      },
    ]);
    await expect(sideEffectCounts(admin, legacy.propertyId)).resolves.toEqual({
      audits: 1,
      idempotency: 1,
      events: 1,
      outbox: 1,
    });

    const occupiedLegacy = await createFixture(admin, repositories, [2]);
    await admin.query(
      `INSERT INTO pms.inventory_days (
         property_id, room_type_id, stay_date, total_count,
         assigned_count, blocked_count, available_count, status, source_freshness
       ) VALUES (
         $1::uuid, $2::uuid, DATE '2026-08-04', 2, 1, 0, 1, 'open',
         jsonb_build_object('pms', jsonb_build_object(
           'status', 'fresh', 'generatedAt', $3::timestamptz, 'horizonDays', 366
         ))
       )`,
      [occupiedLegacy.propertyId, occupiedLegacy.roomTypeId, ACCEPTED_AT.toISOString()],
    );
    await expect(
      occupiedLegacy.repository.materializeInventory(
        materializationCommand(occupiedLegacy, "occupied-legacy", 1, "2026-08-04", "2026-08-04"),
      ),
    ).resolves.toEqual({ ok: false, error: { code: "inventory_invariant_violation" } });
    await expect(sideEffectCounts(admin, occupiedLegacy.propertyId)).resolves.toEqual({
      audits: 1,
      idempotency: 1,
      events: 0,
      outbox: 0,
    });

    for (const [suffix, freshness] of [
      [
        "extra-source-key",
        {
          pms: { status: "fresh", generatedAt: ACCEPTED_AT.toISOString(), horizonDays: 366 },
          other: {},
        },
      ],
      [
        "extra-pms-key",
        {
          pms: {
            status: "fresh",
            generatedAt: ACCEPTED_AT.toISOString(),
            horizonDays: 366,
            other: true,
          },
        },
      ],
      [
        "noncanonical-timestamp",
        { pms: { status: "fresh", generatedAt: "Aug 4 2026 10:00 UTC", horizonDays: 366 } },
      ],
      [
        "overflow-timestamp",
        { pms: { status: "fresh", generatedAt: "2026-02-31T24:00:00Z", horizonDays: 366 } },
      ],
    ] as const) {
      const malformed = await createFixture(admin, repositories, [2]);
      await admin.query(
        `INSERT INTO pms.inventory_days (
           property_id, room_type_id, stay_date, total_count,
           assigned_count, blocked_count, available_count, status, source_freshness
         ) VALUES ($1::uuid, $2::uuid, DATE '2026-08-04', 2, 0, 0, 2, 'open', $3::jsonb)`,
        [malformed.propertyId, malformed.roomTypeId, JSON.stringify(freshness)],
      );
      await expect(
        malformed.repository.materializeInventory(
          materializationCommand(malformed, suffix, 1, "2026-08-04", "2026-08-04"),
        ),
      ).resolves.toEqual({ ok: false, error: { code: "inventory_invariant_violation" } });
    }
  });

  // VAY-2352: a booking-page hold and its release reach Channex through the path production runs
  // for a claimed hotel with ARI on: the fingerprint schedule, the 0323 inventory trigger and the
  // management worker. Not proven here:
  // - the published-offer steps that run before availability in a full sync; the hotel has no
  //   offer targets, and VAY-2108's suites own that path;
  // - the worker login's grants; the worker side runs on the test database owner, and
  //   channexManagementWorkerBoundary covers the grants.
  // The hold runs on a login shaped like the production API role.
  describe("booking-page holds and Channex availability (VAY-2352)", () => {
    const reservations = createTargetPmsInventoryReservationPort();
    type HeldHotel = Awaited<ReturnType<typeof heldHotelFixture>>;
    type WorkerScope = Pick<
      Parameters<typeof createPgPmsChannexManagementWorkerStore>[0],
      "ariSyncMutating" | "connectionOnly" | "claimedOwnedPropertyIds"
    >;

    // VAY-2623: [2, 2] adds a second calendar revision with the same counts (a room unit renamed).
    // VAY-2565: `shape` adds rooms and nights (a full pass) and can name the Channex ids.
    async function heldHotelFixture(
      startingLimits: readonly number[] = [2],
      shape: Readonly<{
        extraRooms?: number;
        nights?: number;
        channex?: Readonly<{ propertyId: string; roomTypeIds: readonly string[] }>;
      }> = {},
    ) {
      const extraRoomTypeIds = Array.from({ length: shape.extraRooms ?? 0 }, () => randomUUID());
      const f = await createFixture(admin, repositories, startingLimits, extraRoomTypeIds);
      // The hotel's today from the database clock, as the availability coordinator reads it.
      const window = (
        await admin.query<{ day: string }>(
          `SELECT ((clock_timestamp() AT TIME ZONE 'Europe/Berlin')::date + n)::text AS day
           FROM generate_series(0,$1::int-1) n ORDER BY n`,
          [Math.max(4, shape.nights ?? 4)],
        )
      ).rows.map(({ day }) => day);
      const days = window.slice(0, 4) as [string, string, string, string];
      await f.repository.materializeInventory(
        materializationCommand(f, "vay-2352", 1, window[0]!, window.at(-1)!),
      );
      await admin.query(
        `INSERT INTO identity.organization_resource_links(organization_id,product,resource_type,resource_id,relationship)
        VALUES($1,'hotel_catalog','property',$2,'owner'),($1,'pms','pms_property',$2,'owner')`,
        [f.organizationId, f.propertyId],
      );
      await admin.query(
        "INSERT INTO identity.product_entitlements(organization_id,product,entitlement_key) VALUES($1,'pms','property-management')",
        [f.organizationId],
      );
      const externalPropertyId = shape.channex?.propertyId ?? f.propertyId;
      await admin.query(
        `INSERT INTO pms.channel_binding_claims(property_id,provider,external_property_id,claim_state,claim_source)
        VALUES($1,'channex',$2,'active','enable')`,
        [f.propertyId, externalPropertyId],
      );
      const connectionId = (
        await admin.query(
          `INSERT INTO pms.channel_connections(property_id,provider,external_property_id,connection_status)
          VALUES($1,'channex',$2,'connected') RETURNING id`,
          [f.propertyId, externalPropertyId],
        )
      ).rows[0].id;
      // One Channex room per PMS room; the first is the hotel's own room.
      const roomTypeIds = [f.roomTypeId, ...extraRoomTypeIds];
      const externalRoomTypeIds = roomTypeIds.map(
        (_, index) => shape.channex?.roomTypeIds[index] ?? randomUUID(),
      );
      const externalRoomTypeId = externalRoomTypeIds[0]!;
      for (const [index, roomTypeId] of roomTypeIds.entries())
        await admin.query(
          `INSERT INTO pms.channel_room_type_mappings(property_id,connection_id,room_type_id,external_room_type_id)
          VALUES($1,$2,$3,$4)`,
          [f.propertyId, connectionId, roomTypeId, externalRoomTypeIds[index]],
        );
      await publishBookingPage(admin, f.propertyId);
      return {
        ...f,
        days,
        window,
        externalPropertyId,
        externalRoomTypeId,
        externalRoomTypeIds,
      };
    }

    /** Channex's availability API: each POST is one task; readback returns the last value sent. */
    function fakeChannex(f: HeldHotel) {
      // VAY-2565: the extra rooms' nights, by Channex room. `nights` is the hotel's own room, whose
      // Channex id a test may change (it is read from the fixture each time).
      const extraRooms = new Map(
        f.externalRoomTypeIds.slice(1).map((id) => [id, new Map<string, number>()]),
      );
      const nights = new Map<string, number>(),
        // VAY-2108: the property's cut-off settings, and the nights it has closed. Channex shows a
        // closed night as 0 and ignores updates for it, while the task still reports success.
        cutOff: { time: string | null; days: number | null } = { time: null, days: null },
        closed = new Set<string>(),
        failingPropertyReads = { on: false },
        tasks = new Map<string, unknown>(),
        posts: { date: string; availability: number }[] = [],
        readbacks: string[] = [],
        windowReads: [string, string][] = [],
        taskReads: string[] = [],
        foreign: unknown[] = [],
        // VAY-2565: values and nights per POST; nights Channex keeps its old value for once (a
        // dropped value).
        postValues: number[] = [],
        postNights: number[] = [],
        ignoredOnce = new Set<string>(),
        ignoredAlways = new Set<string>(),
        refuseNext = { on: false },
        rangesAllowed = { on: false },
        // VAY-2565: nights the next POST drops with a warning in its 200 answer (partly accepted).
        warnedNext = new Set<string>(),
        // VAY-2565: the next POST is answered 429 with this Retry-After (seconds); nothing applied.
        rateLimitNext: { retryAfter: string | null } = { retryAfter: null },
        rateLimited: string[] = [];
      const nextNight = (date: string) =>
        new Date(Date.parse(`${date}T00:00:00.000Z`) + 86_400_000).toISOString().slice(0, 10);
      // Channex applies the next POST but its response never arrives (timeout or dropped link).
      let loseNextResponse = false;
      // Channex has not run its queued tasks yet.
      let tasksPending = false;
      const respond = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
      const send = vi.fn<typeof fetch>(async (input, init) => {
        const url = new URL(String(input));
        if (init?.method === "POST" && url.pathname === "/api/v1/availability") {
          const body = JSON.parse(String(init.body)) as {
            values: {
              property_id: string;
              room_type_id: string;
              date_from: string;
              date_to: string;
              availability: number;
            }[];
          };
          // VAY-2565: a definite refusal (Channex applies nothing).
          if (refuseNext.on) {
            refuseNext.on = false;
            return new Response(JSON.stringify({ errors: { code: "validation_error" } }), {
              status: 422,
            });
          }
          // VAY-2565: Channex's rate limit (10 availability POSTs a minute per property).
          if (rateLimitNext.retryAfter !== null) {
            const retryAfter = rateLimitNext.retryAfter;
            rateLimitNext.retryAfter = null;
            rateLimited.push(retryAfter);
            return new Response(JSON.stringify({ errors: { code: "too_many_requests" } }), {
              status: 429,
              headers: { "retry-after": retryAfter },
            });
          }
          const warnings: unknown[] = [];
          let nightCount = 0;
          for (const value of body.values) {
            // A room the fixture didn't map counts as the hotel's own room (and is foreign).
            const known =
              value.room_type_id === f.externalRoomTypeId
                ? nights
                : extraRooms.get(value.room_type_id);
            const room = known ?? nights;
            if (
              value.property_id !== f.externalPropertyId ||
              !known ||
              (value.date_to !== value.date_from && !rangesAllowed.on)
            )
              foreign.push(value);
            // VAY-2565: a batched value covers a date range; Channex sets each night of it.
            for (let date = value.date_from; date <= value.date_to; date = nextNight(date)) {
              nightCount += 1;
              if (room === nights) posts.push({ date, availability: value.availability });
              if (warnedNext.delete(date)) {
                // Channex drops this night's value and names it in the answer's warnings.
                warnings.push({ ...value, date_from: date, date_to: date, warning: "dropped" });
                continue;
              }
              if (!ignoredOnce.delete(date) && !ignoredAlways.has(date) && !closed.has(date))
                room.set(date, value.availability);
            }
          }
          postValues.push(body.values.length);
          postNights.push(nightCount);
          const id = randomUUID();
          tasks.set(id, body);
          if (loseNextResponse) {
            loseNextResponse = false;
            throw new Error("Channex response lost");
          }
          return respond({
            data: [{ type: "task", id }],
            meta: warnings.length ? { message: "Success", warnings } : { message: "Success" },
          });
        }
        if (init?.method === "GET" && url.pathname.startsWith("/api/v1/tasks/")) {
          const id = url.pathname.slice("/api/v1/tasks/".length);
          taskReads.push(id);
          return respond({
            data: {
              type: "task",
              id,
              attributes: {
                id,
                task: "Property.UpdateAvailability",
                payload: tasks.get(id),
                success: true,
                errors: [],
                received_at: "2026-09-16T00:00:00.000001",
                executed_at: tasksPending ? null : "2026-09-16T00:00:00.000002",
                finished_at: tasksPending ? null : "2026-09-16T00:00:00.000003",
              },
            },
          });
        }
        if (init?.method === "GET" && url.pathname === "/api/v1/availability") {
          const date = url.searchParams.get("filter[date][gte]")!;
          const through = url.searchParams.get("filter[date][lte]") ?? date;
          if (through !== date) {
            // VAY-2623: the drift check reads the whole window in one request (every room).
            windowReads.push([date, through]);
            const data: Record<string, Record<string, number>> = {};
            for (const [roomId, roomNights] of [
              [f.externalRoomTypeId, nights] as const,
              ...extraRooms,
            ]) {
              const dates: Record<string, number> = {};
              for (const [night, count] of roomNights)
                if (night >= date && night <= through) dates[night] = count;
              for (const night of closed) if (night >= date && night <= through) dates[night] = 0;
              data[roomId] = dates;
            }
            return respond({ data, meta: { warnings: [] } });
          }
          readbacks.push(date);
          return respond({
            data: { [f.externalRoomTypeId]: { [date]: closed.has(date) ? 0 : nights.get(date) } },
            meta: { warnings: [] },
          });
        }
        if (
          init?.method === "GET" &&
          url.pathname === `/api/v1/properties/${f.externalPropertyId}`
        ) {
          propertyReads.push(url.pathname);
          if (failingPropertyReads.on) return new Response("unavailable", { status: 503 });
          return respond({
            data: {
              type: "property",
              id: f.externalPropertyId,
              attributes: {
                id: f.externalPropertyId,
                timezone: "Europe/Berlin",
                settings: {
                  min_stay_type: "both",
                  cut_off_time: cutOff.time,
                  cut_off_days: cutOff.days,
                },
              },
            },
          });
        }
        throw new Error(`Unexpected Channex request ${init?.method} ${url.pathname}`);
      });
      const propertyReads: string[] = [];
      return {
        send,
        propertyReads,
        /** The property's cut-off settings, as the old system set them (Tiga: 16:30, same day). */
        setCutOff: (time: string, days: number) => {
          cutOff.time = time;
          cutOff.days = days;
        },
        /** Channex's cut-off ran: the night shows 0 and ignores updates until it passes. */
        closeNight: (date: string) => closed.add(date),
        failPropertyReads: () => {
          failingPropertyReads.on = true;
        },
        /** Another writer (the old system's push) changed the night in Channex. */
        overwriteNight: (date: string, availability: number) => nights.set(date, availability),
        foreign,
        readbacks,
        windowReads,
        taskReads,
        postValues,
        postNights,
        /** VAY-2565: the Retry-After of each POST answered 429. */
        rateLimited,
        /** VAY-2565: the hotel sends batches, whose values cover date ranges. */
        allowRanges: () => {
          rangesAllowed.on = true;
        },
        /** VAY-2565: Channex answers the next POST but keeps this night as it was (a dropped value). */
        ignoreNightOnce: (date: string) => ignoredOnce.add(date),
        /** VAY-2565: Channex keeps this night as it was, whatever is sent. */
        ignoreNight: (date: string) => ignoredAlways.add(date),
        /** VAY-2565: Channex refuses the next POST outright (422), applying nothing. */
        refuseNextPost: () => {
          refuseNext.on = true;
        },
        /** VAY-2565: the next POST is accepted except these nights, dropped with a warning. */
        warnNextPost: (...dates: string[]) => {
          for (const date of dates) warnedNext.add(date);
        },
        /** VAY-2565: the next POST is answered 429 with this Retry-After, applying nothing. */
        rateLimitNextPost: (retryAfterSeconds: string) => {
          rateLimitNext.retryAfter = retryAfterSeconds;
        },
        loseNextResponse: () => {
          loseNextResponse = true;
        },
        setTasksPending: (pending: boolean) => {
          tasksPending = pending;
        },
        nights: () => Object.fromEntries([...nights].sort(([a], [b]) => a.localeCompare(b))),
        /** VAY-2565: each Channex room's nights, by room. */
        roomNights: () =>
          Object.fromEntries(
            [[f.externalRoomTypeId, nights] as const, ...extraRooms].map(([room, roomNights]) => [
              room,
              Object.fromEntries([...roomNights].sort(([a], [b]) => a.localeCompare(b))),
            ]),
          ),
        /** POSTs since the last call, by night (in send order within a night). */
        sent: () => posts.splice(0).sort((a, b) => a.date.localeCompare(b.date)),
      };
    }

    function managementWorker(
      f: HeldHotel,
      channex: ReturnType<typeof fakeChannex>,
      scope: WorkerScope,
      availabilityPacing?: Parameters<
        typeof createChannexManagementProvider
      >[0]["availabilityPacing"],
      availabilityPool: pg.Pool = channelPool,
      /** VAY-2565: the hotel is listed for batched availability. VAY-2679: self-serve hotels batch. */
      batchSends: Parameters<typeof prepareNextChannexRoomAvailabilityDispatch>[5] = {},
      /** VAY-2684: PMS_CHANNEX_FREE_ROOMS_FIRST. */
      freeRoomsMode: ChannexFreeRoomsFirstMode = "off",
    ) {
      // The clock the availability steps check Channex's cut-off against (VAY-2108).
      let clock: Date | null = null;
      const now = () => clock ?? new Date();
      const activations: unknown[] = [];
      // The production claim query, limited to this hotel so other suites' jobs stay where they are.
      const limitToHotel = (text: string) => {
        if (!text.includes('max_attempts AS "maxAttempts"')) return text;
        const limited = text.replace(
          "WHERE queue_name = $1",
          `WHERE property_id='${f.propertyId}'::uuid AND queue_name = $1`,
        );
        if (limited === text) throw new Error("The worker claim query changed shape");
        return limited;
      };
      const pool = {
        connect: async () => {
          const client = await channelPool.connect();
          return {
            release: client.release.bind(client),
            query: (text: string, values?: unknown[]) => client.query(limitToHotel(text), values),
          };
        },
        end: async () => {},
      };
      const store = createPgPmsChannexManagementWorkerStore({
        connectionString: TEST_DATABASE_URL!,
        pool,
        targetState: createPmsChannexManagementTargetState(),
        claimedEnableJobs: false,
        ...scope,
      });
      const provider = createChannexManagementProvider({
        apiBaseUrl: "https://staging.channex.io",
        apiKey: "synthetic",
        canSyncAri: scope.ariSyncMutating === true,
        fetch: channex.send,
        availabilityPacing,
        plans: {
          plan: vi.fn(async () => {
            throw new Error("The legacy ARI plan must not run");
          }),
        },
        reconcileClosedUploads: async () => ({
          kind: "pending_uploads_reconciled" as const,
          count: 0,
        }),
        dispatchClosedUpload: async () => ({ kind: "no_closed_upload" as const }),
        freeRoomsFirst: (propertyId) =>
          channexFreeRoomsFirst(availabilityPool, propertyId, {
            mode: freeRoomsMode,
            listedPropertyIds: batchSends?.batchPropertyIds ?? [],
          }),
        activatePublishedOffers: async (_lease, options) => {
          activations.push(options);
          return { kind: "no_targets" as const };
        },
        // VAY-2565: as in production, the hotel's open batch is settled first.
        reconcileRoomAvailability: async (lease, get) => {
          const batch = await reconcilePendingChannexRoomAvailabilityBatch(
            availabilityPool,
            lease,
            get,
          );
          return batch.kind === "pending_availability_reconciled"
            ? reconcilePendingChannexRoomAvailability(channelPool, f.repository, lease, get, now)
            : batch;
        },
        prepareRoomAvailability: (lease, get) =>
          prepareNextChannexRoomAvailabilityDispatch(
            availabilityPool,
            f.repository,
            lease,
            get,
            now,
            batchSends,
          ),
      });
      const step = async () => {
        // A continued upload waits one second before its next attempt; skip the wait.
        await admin.query(
          `UPDATE platform.jobs SET run_after=now()
           WHERE property_id=$1 AND queue_name='pms.channex.management' AND status='pending'`,
          [f.propertyId],
        );
        return runPmsChannexManagementWorkerOnce({ store, provider, workerId: "vay-2352-worker" });
      };
      return {
        store,
        step,
        /** VAY-2565: one run that keeps every job's wait (a job not due yet stays queued). */
        stepAsScheduled: () =>
          runPmsChannexManagementWorkerOnce({ store, provider, workerId: "vay-2352-worker" }),
        activations,
        setClock: (at: Date) => {
          clock = at;
        },
        /** Runs the hotel's queue until it is empty; returns each run's outcome. */
        async drain() {
          const outcomes: string[] = [];
          for (let run = 0; run < 30; run += 1) {
            const result = await step();
            if (result.outcome === "idle") return outcomes;
            outcomes.push(result.outcome);
          }
          throw new Error("The Channex worker did not drain the hotel's queue");
        },
      };
    }

    async function onApiLogin<T>(pool: pg.Pool, run: (client: pg.PoolClient) => Promise<T>) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const result = await run(client);
        await client.query("COMMIT");
        return result;
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    }

    const hold = (pool: pg.Pool, f: HeldHotel, checkIn: string, checkOut: string) =>
      onApiLogin(pool, async (transaction) => {
        const reservation = await reservations.reserve({
          transaction,
          propertyId: f.propertyId,
          quoteSessionId: randomUUID(),
          roomTypeId: f.roomTypeId,
          publicOfferKey: f.roomTypeId,
          checkIn,
          checkOut,
          roomCount: 1,
          currency: "EUR",
          occurredAt: new Date(),
        });
        if (!reservation) throw new Error("The booking page hold was refused");
        return reservation;
      });

    const reservationChanges = async (propertyId: string) =>
      (
        await admin.query(
          `SELECT payload->>'reason' AS reason,payload->>'coverageFrom' AS "from",
             payload->>'coverageThroughExclusive' AS "throughExclusive"
           FROM platform.outbox_events
           WHERE property_id=$1 AND destination='pms.channel-manager'
             AND event_type='pms.inventory.ari_changed' AND resource_type='inventory_reservation'
           ORDER BY created_at,id`,
          [propertyId],
        )
      ).rows;

    const managementJobs = async (propertyId: string) =>
      (
        await admin.query(
          `SELECT job_metadata->>'source' AS source,status FROM platform.jobs
           WHERE property_id=$1 AND queue_name='pms.channex.management' ORDER BY created_at,id`,
          [propertyId],
        )
      ).rows;

    it("sends and reconciles several nights in one paced turn, each once (VAY-2108)", async () => {
      const f = await heldHotelFixture();
      const [d0, d1, d2, d3] = f.days;
      const channex = fakeChannex(f);
      const sleeps: number[] = [];
      const worker = managementWorker(
        f,
        channex,
        { ariSyncMutating: true, claimedOwnedPropertyIds: [f.propertyId] },
        // Real reconciliation in the same turn; only the waits are skipped.
        { maxSends: 25, sleep: async (ms) => void sleeps.push(ms) },
      );
      const schedule = createPgChannexAriSchedule(TEST_DATABASE_URL!, {
        propertyIds: [f.propertyId],
      });
      expect(await schedule.enqueue()).toBe(1);
      // One turn: four sends, each reconciled before the next, then the hotel is current.
      expect(await worker.drain()).toEqual(["succeeded"]);
      expect(channex.sent()).toEqual([d0, d1, d2, d3].map((date) => ({ date, availability: 2 })));
      expect(channex.nights()).toEqual({ [d0]: 2, [d1]: 2, [d2]: 2, [d3]: 2 });
      // A settle wait after each of the four sends, and a spacing wait after each reconcile
      // before the next claim (the last one before the prepare that finds the hotel current).
      expect(sleeps.filter((ms) => ms === 3_000)).toHaveLength(4);
      expect(sleeps).toHaveLength(8);
      expect(await schedule.enqueue()).toBe(0);
    });
    it("continues a paced pass across turns with each turn's last send reconciled (VAY-2108)", async () => {
      const f = await heldHotelFixture();
      const [d0, d1, d2, d3] = f.days;
      const channex = fakeChannex(f);
      const worker = managementWorker(
        f,
        channex,
        { ariSyncMutating: true, claimedOwnedPropertyIds: [f.propertyId] },
        { maxSends: 2, sleep: async () => {} },
      );
      const schedule = createPgChannexAriSchedule(TEST_DATABASE_URL!, {
        propertyIds: [f.propertyId],
      });
      expect(await schedule.enqueue()).toBe(1);
      // Two nights per turn, each turn ending with its last send reconciled, then current.
      expect(await worker.drain()).toEqual(["continued", "continued", "succeeded"]);
      expect(channex.sent()).toEqual([d0, d1, d2, d3].map((date) => ({ date, availability: 2 })));
      expect(channex.nights()).toEqual({ [d0]: 2, [d1]: 2, [d2]: 2, [d3]: 2 });
      expect(await schedule.enqueue()).toBe(0);
    });
    it("selects the next night when the scan takes longer than 5 s (VAY-2108)", async () => {
      const f = await heldHotelFixture();
      const [d0, d1, d2, d3] = f.days;
      const channex = fakeChannex(f);
      // The first next-night scan takes 6 s, as Tiga's did at about 1,040 reconciled writes.
      let slowScans = 0;
      const limits: unknown[] = [];
      const slowFirstScan = (text: unknown, values?: unknown) => {
        if (typeof text === "string" && text.includes("set_config('statement_timeout'"))
          limits.push((values as unknown[])[0]);
        if (typeof text !== "string" || !text.includes("FROM uncovered ORDER BY") || slowScans)
          return text;
        slowScans += 1;
        return text.replace(
          "FROM uncovered ORDER BY",
          "FROM uncovered CROSS JOIN pg_sleep(6) ORDER BY",
        );
      };
      const bound = <T extends object>(target: T, key: string | symbol) => {
        const value = Reflect.get(target, key, target) as unknown;
        return typeof value === "function" ? value.bind(target) : value;
      };
      const pool = new Proxy(channelPool, {
        get: (target, key) =>
          key !== "connect"
            ? bound(target, key)
            : async () => {
                const client = await target.connect();
                return new Proxy(client, {
                  get: (inner, name) =>
                    name !== "query"
                      ? bound(inner, name)
                      : (text: unknown, values?: unknown) =>
                          inner.query(slowFirstScan(text, values) as string, values as unknown[]),
                });
              },
      });
      const worker = managementWorker(
        f,
        channex,
        { ariSyncMutating: true, claimedOwnedPropertyIds: [f.propertyId] },
        { maxSends: 25, sleep: async () => {} },
        pool,
      );
      const schedule = createPgChannexAriSchedule(TEST_DATABASE_URL!, {
        propertyIds: [f.propertyId],
      });
      expect(await schedule.enqueue()).toBe(1);
      // Before: the slow scan hit the transaction's 5 s limit and the turn failed.
      expect(await worker.drain()).toEqual(["succeeded"]);
      expect(slowScans).toBe(1);
      expect(channex.sent()).toEqual([d0, d1, d2, d3].map((date) => ({ date, availability: 2 })));
      // Each scan runs under 30 s and puts the transaction's 5 s back right after.
      expect(limits.length).toBeGreaterThanOrEqual(2);
      expect(limits).toEqual(limits.map((_, index) => (index % 2 ? "5s" : "30s")));
      expect(await schedule.enqueue()).toBe(0);
    }, 30_000);
    it("lowers each held night once and raises it once on release, with the hold on the API login", async () => {
      const f = await heldHotelFixture();
      const [d0, d1, d2, d3] = f.days;
      const channex = fakeChannex(f);
      const worker = managementWorker(f, channex, {
        ariSyncMutating: true,
        claimedOwnedPropertyIds: [f.propertyId],
      });
      const schedule = createPgChannexAriSchedule(TEST_DATABASE_URL!, {
        propertyIds: [f.propertyId],
      });
      const login = await createHotelSetupOrdinaryLoginFixture(admin, TEST_DATABASE_URL!);
      const api = new pg.Pool({ connectionString: login.connectionString });
      try {
        // ARI switched on for the owned hotel: one scheduled full sync sends every night once.
        expect(await schedule.enqueue()).toBe(1);
        expect(await worker.drain()).toEqual([
          "continued",
          "continued",
          "continued",
          "continued",
          "succeeded",
        ]);
        expect(channex.sent()).toEqual([d0, d1, d2, d3].map((date) => ({ date, availability: 2 })));
        // A successful sync does not schedule itself again.
        expect(await schedule.enqueue()).toBe(0);

        // The hold, taken on a login shaped like production's API role.
        const reservation = await hold(api, f, d1, d3);
        expect(await reservationChanges(f.propertyId)).toEqual([
          { reason: "reservation_held", from: d1, throughExclusive: d3 },
        ]);
        expect(await schedule.enqueue()).toBe(1);
        // The 0323 trigger queued a full sync from the held row, and the schedule saw the change.
        expect(await managementJobs(f.propertyId)).toEqual([
          { source: "channex-ari-schedule", status: "succeeded" },
          { source: "canonical_inventory", status: "pending" },
          { source: "channex-ari-schedule", status: "pending" },
        ]);
        // The first job sends both nights; the second finds them current. No retries.
        expect(await worker.drain()).toEqual(["continued", "continued", "succeeded", "succeeded"]);
        expect(channex.sent()).toEqual([
          { date: d1, availability: 1 },
          { date: d2, availability: 1 },
        ]);
        expect(channex.nights()).toEqual({ [d0]: 2, [d1]: 1, [d2]: 1, [d3]: 2 });

        // Running again changes nothing: the schedule has no new change, and another full sync
        // finds every night already current.
        expect(await schedule.enqueue()).toBe(0);
        await admin.query("SELECT pms.enqueue_inventory_ari($1::uuid,'vay-2352-held-rerun')", [
          f.propertyId,
        ]);
        expect(await worker.drain()).toEqual(["succeeded"]);
        expect(channex.sent()).toEqual([]);

        // The release (expired, rejected or withdrawn booking), also on the API login.
        await onApiLogin(api, (transaction) =>
          reservations.release({
            transaction,
            propertyId: f.propertyId,
            reservation,
            occurredAt: new Date(),
          }),
        );
        expect(await reservationChanges(f.propertyId)).toEqual([
          { reason: "reservation_held", from: d1, throughExclusive: d3 },
          { reason: "reservation_released", from: d1, throughExclusive: d3 },
        ]);
        expect(await schedule.enqueue()).toBe(1);
        expect(await worker.drain()).toEqual(["continued", "continued", "succeeded", "succeeded"]);
        expect(channex.sent()).toEqual([
          { date: d1, availability: 2 },
          { date: d2, availability: 2 },
        ]);
        expect(channex.nights()).toEqual({ [d0]: 2, [d1]: 2, [d2]: 2, [d3]: 2 });

        expect(await schedule.enqueue()).toBe(0);
        await admin.query("SELECT pms.enqueue_inventory_ari($1::uuid,'vay-2352-released-rerun')", [
          f.propertyId,
        ]);
        expect(await worker.drain()).toEqual(["succeeded"]);
        expect(channex.sent()).toEqual([]);

        expect(new Set((await managementJobs(f.propertyId)).map((job) => job.status))).toEqual(
          new Set(["succeeded"]),
        );
        expect(channex.foreign).toEqual([]);
      } finally {
        await api.end();
        await login.drop();
        await schedule.close();
      }
    });

    it("sends nothing while ARI sync is observe_only or the hotel is not owned", async () => {
      const f = await heldHotelFixture();
      const [, d1, , d3] = f.days;
      const channex = fakeChannex(f);
      const schedule = createPgChannexAriSchedule(TEST_DATABASE_URL!, {
        propertyIds: [f.propertyId],
      });
      try {
        await hold(channelPool, f, d1, d3);
        // The 0323 trigger still queues the job; nothing may pick it up or send it.
        expect(await managementJobs(f.propertyId)).toEqual([
          { source: "canonical_inventory", status: "pending" },
        ]);
        // Production today, and a claimed hotel before ARI is switched on: connection scope only.
        expect(
          await managementWorker(f, channex, {
            ariSyncMutating: false,
            connectionOnly: true,
          }).drain(),
        ).toEqual([]);
        // ARI on, but this hotel is not on the owned list: no job is claimed and none is scheduled,
        // although the schedule does see its change once the hotel is owned.
        const otherHotel = randomUUID();
        expect(
          await managementWorker(f, channex, {
            ariSyncMutating: true,
            claimedOwnedPropertyIds: [otherHotel],
          }).drain(),
        ).toEqual([]);
        const unowned = createPgChannexAriSchedule(TEST_DATABASE_URL!, {
          propertyIds: [otherHotel],
        });
        try {
          expect(await unowned.enqueue()).toBe(0);
        } finally {
          await unowned.close();
        }
        expect(await schedule.enqueue()).toBe(1);
        expect(
          await managementWorker(f, channex, {
            ariSyncMutating: true,
            claimedOwnedPropertyIds: [otherHotel],
          }).drain(),
        ).toEqual([]);
        // Even a job handed straight to the provider sends nothing while ARI is not mutating.
        const job = (
          await admin.query(
            `SELECT id::text AS "jobId",payload FROM platform.jobs
             WHERE property_id=$1 AND queue_name='pms.channex.management'
               AND job_metadata->>'source'='canonical_inventory'`,
            [f.propertyId],
          )
        ).rows[0];
        const observeOnly = createChannexManagementProvider({
          apiBaseUrl: "https://staging.channex.io",
          apiKey: "synthetic",
          canSyncAri: false,
          fetch: channex.send,
          plans: { plan: vi.fn() },
        });
        expect(
          await observeOnly.execute(
            {
              jobId: job.jobId,
              propertyId: f.propertyId,
              correlationId: null,
              attemptNumber: 1,
              maxAttempts: 5,
              input: job.payload,
            },
            { workerId: "vay-2352-worker" },
          ),
        ).toMatchObject({ ok: false, code: "invalid_state" });
        expect(channex.send).not.toHaveBeenCalled();
        expect(await managementJobs(f.propertyId)).toEqual([
          { source: "canonical_inventory", status: "pending" },
          { source: "channex-ari-schedule", status: "pending" },
        ]);
      } finally {
        // Leave no claimable sync job behind for later suites on this database.
        await admin.query(
          `UPDATE platform.jobs SET status='canceled',finished_at=now()
           WHERE property_id=$1 AND queue_name='pms.channex.management' AND status='pending'`,
          [f.propertyId],
        );
        await schedule.close();
      }
    });

    // A send that can never be checked against current inventory must not stall the room or the
    // hotel: these used to dead-letter every later sync with "Saved Channex availability still
    // requires reconciliation" and leave Channex selling the old count.
    async function ownedHotel(
      startingLimits?: readonly number[],
      options: Readonly<{ batch?: boolean; extraRooms?: number; nights?: number }> = {},
    ) {
      const f = await heldHotelFixture(startingLimits, {
        extraRooms: options.extraRooms,
        nights: options.nights,
      });
      const channex = fakeChannex(f);
      if (options.batch) channex.allowRanges();
      const worker = managementWorker(
        f,
        channex,
        { ariSyncMutating: true, claimedOwnedPropertyIds: [f.propertyId] },
        undefined,
        channelPool,
        { batchPropertyIds: options.batch ? [f.propertyId] : [] },
      );
      const schedule = createPgChannexAriSchedule(TEST_DATABASE_URL!, {
        propertyIds: [f.propertyId],
      });
      const close = async () => {
        await admin.query(
          `UPDATE platform.jobs SET status='canceled',finished_at=now()
           WHERE property_id=$1 AND queue_name='pms.channex.management' AND status='pending'`,
          [f.propertyId],
        );
        await schedule.close();
      };
      return { f, channex, worker, schedule, close };
    }

    async function switchOn(hotel: Awaited<ReturnType<typeof ownedHotel>>) {
      expect(await hotel.schedule.enqueue()).toBe(1);
      expect(await hotel.worker.drain()).toEqual([
        "continued",
        "continued",
        "continued",
        "continued",
        "succeeded",
      ]);
      expect(hotel.channex.sent()).toHaveLength(4);
    }

    /** VAY-2565: a listed hotel's first sync: its four nights in one POST, checked the next turn. */
    async function switchOnBatch(hotel: Awaited<ReturnType<typeof ownedHotel>>) {
      expect(await hotel.schedule.enqueue()).toBe(1);
      expect(await hotel.worker.drain()).toEqual(["continued", "succeeded"]);
      expect(hotel.channex.sent()).toHaveLength(4);
      expect(hotel.channex.postValues.splice(0)).toEqual([1]);
    }

    /** VAY-2679: how the hotel came to Channex (0582 allows this change only in a set-up). */
    async function setClaimSource(propertyId: string, source: string) {
      await admin.query("BEGIN");
      try {
        await admin.query("SET LOCAL session_replication_role=replica");
        await admin.query(
          "UPDATE pms.channel_binding_claims SET claim_source=$2 WHERE property_id=$1",
          [propertyId, source],
        );
        await admin.query("COMMIT");
      } catch (error) {
        await admin.query("ROLLBACK");
        throw error;
      }
    }

    const batchDeliveries = async (propertyId: string) =>
      (
        await admin.query(
          `SELECT state,reconciliation_evidence->>'completionBasis' AS basis,
             reconciliation_evidence->>'resolution' AS resolution,
             (reconciliation_evidence->>'confirmedCount')::int AS confirmed,
             jsonb_array_length(request_body->'values') AS "values",
             (SELECT count(*)::int FROM pms.channex_room_availability_delivery_nights night
               WHERE night.delivery_id=delivery.id) AS nights
           FROM pms.channex_room_availability_deliveries delivery
           WHERE property_id=$1 ORDER BY created_at,id`,
          [propertyId],
        )
      ).rows;

    const nightChecks = async (propertyId: string) =>
      (
        await admin.query(
          `SELECT night_check.service_date::text AS date,night_check.outcome,
             night_check.observed_count AS observed
           FROM pms.channex_room_availability_delivery_night_checks night_check
           JOIN pms.channex_room_availability_deliveries delivery
             ON delivery.id=night_check.delivery_id
           WHERE delivery.property_id=$1
           ORDER BY delivery.created_at,night_check.service_date`,
          [propertyId],
        )
      ).rows;

    /** VAY-2565: moves an open batch's receipt back, past its settle window. */
    async function ageOpenBatch(propertyId: string) {
      await admin.query("BEGIN");
      try {
        await admin.query("SET LOCAL session_replication_role=replica");
        await admin.query(
          `UPDATE pms.channex_room_availability_delivery_receipts
           SET captured_at=captured_at-interval '1 hour'
           WHERE delivery_id IN (SELECT id FROM pms.channex_room_availability_deliveries
             WHERE property_id=$1 AND state='unresolved')`,
          [propertyId],
        );
        await admin.query("COMMIT");
      } catch (error) {
        await admin.query("ROLLBACK");
        throw error;
      }
    }

    const supersededSends = async (propertyId: string) =>
      (
        await admin.query(
          `SELECT service_date::text AS date,available_count AS "availableCount",
             reconciliation_evidence->>'reason' AS reason,
             reconciliation_evidence->>'receiptOutcome' AS "receiptOutcome"
           FROM pms.channex_room_availability_attempts
           WHERE property_id=$1 AND reconciliation_evidence->>'resolution'='superseded'
           ORDER BY created_at,id`,
          [propertyId],
        )
      ).rows;

    const unresolvedSends = async (propertyId: string) =>
      (
        await admin.query(
          `SELECT count(*)::int AS count FROM pms.channex_room_availability_attempts
           WHERE property_id=$1 AND state='unresolved'`,
          [propertyId],
        )
      ).rows[0].count;

    /** Moves a send's clock back, past its settle window; a test can't wait out a real one. */
    async function ageUnresolvedSend(propertyId: string) {
      await admin.query("BEGIN");
      try {
        await admin.query("SET LOCAL session_replication_role=replica");
        await admin.query(
          `UPDATE pms.channex_room_availability_attempts SET created_at=created_at-interval '1 hour'
           WHERE property_id=$1 AND state='unresolved'`,
          [propertyId],
        );
        await admin.query(
          `UPDATE pms.channex_room_availability_receipts SET captured_at=captured_at-interval '1 hour'
           WHERE attempt_id IN (SELECT id FROM pms.channex_room_availability_attempts
             WHERE property_id=$1 AND state='unresolved')`,
          [propertyId],
        );
        await admin.query("COMMIT");
      } catch (error) {
        await admin.query("ROLLBACK");
        throw error;
      }
    }

    /** The production worker role with exactly its granted privileges, for this hotel. */
    async function restrictedChannexLogin(propertyId: string) {
      const role = CHANNEX_MANAGEMENT_WORKER_ROLE;
      await admin.query(
        `CREATE ROLE ${role} LOGIN PASSWORD 'fixture' NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`,
      );
      const login = new URL(TEST_DATABASE_URL!);
      login.username = role;
      login.password = "fixture";
      const pool = new pg.Pool({ connectionString: login.toString() });
      const close = async () => {
        await pool.end();
        await admin.query(
          "DELETE FROM platform.channex_management_worker_properties WHERE property_id=$1",
          [propertyId],
        );
        await admin.query(`DROP OWNED BY ${role}; DROP ROLE ${role}`);
      };
      try {
        await admin.query(
          `GRANT USAGE ON SCHEMA platform,pms,identity,hotel_catalog,booking,finance TO ${role}`,
        );
        for (const [table, grants] of Object.entries(channexManagementWorkerPrivileges))
          for (const [kind, columns] of Object.entries(grants))
            await admin.query(
              `GRANT ${kind}${columns === true ? "" : `(${columns.join(",")})`} ON ${table} TO ${role}`,
            );
        await admin.query("INSERT INTO platform.channex_management_worker_properties VALUES($1)", [
          propertyId,
        ]);
      } catch (error) {
        await close();
        throw error;
      }
      return { pool, close };
    }

    // VAY-2623: a night is current when its latest send was confirmed with the count the PMS has
    // now, for the same mapping, Channex room and binding. On 30 Nov two room units renamed at Tiga
    // made a new calendar revision, and every night of the year was sent again (631 sends in two
    // hours) while a real change waited behind them.
    describe("changed nights only (VAY-2623)", () => {
      const syncScope = (f: HeldHotel): WorkerScope => ({
        ariSyncMutating: true,
        claimedOwnedPropertyIds: [f.propertyId],
      });

      const release = (f: HeldHotel, reservation: Awaited<ReturnType<typeof hold>>) =>
        onApiLogin(channelPool, (transaction) =>
          reservations.release({
            transaction,
            propertyId: f.propertyId,
            reservation,
            occurredAt: new Date(),
          }),
        );

      it.each(["test", "restricted Channex"] as const)(
        "sends nothing for a new calendar revision with the same counts, then only a changed night, on the %s login",
        async (loginKind) => {
          const hotel = await ownedHotel([2, 2]);
          const { f, channex, schedule } = hotel;
          const [d0, d1, d2, d3] = f.days;
          const restricted =
            loginKind === "restricted Channex" ? await restrictedChannexLogin(f.propertyId) : null;
          // On the restricted login, the scope read, the next-night scan and each send's receipt run
          // as the production worker (claims and checks use the fixture's inventory connection).
          const worker = restricted
            ? managementWorker(f, channex, syncScope(f), undefined, restricted.pool)
            : hotel.worker;
          try {
            await switchOn({ ...hotel, worker });
            // Two room units renamed: a new calendar revision, and every count stays 2.
            await activateCalendarRevision(admin, f, 2);
            expect(
              await f.repository.materializeInventory(
                materializationCommand(f, "vay-2623-rename", 2, d0, d3),
              ),
            ).toMatchObject({ ok: true, outcome: "rematerialized" });
            expect(
              (
                await admin.query(
                  `SELECT calendar_revision AS revision,available_count AS count
                   FROM pms.inventory_days WHERE property_id=$1 AND room_type_id=$2
                   ORDER BY stay_date`,
                  [f.propertyId, f.roomTypeId],
                )
              ).rows,
            ).toEqual([d0, d1, d2, d3].map(() => ({ revision: 2, count: 2 })));
            expect(await schedule.enqueue()).toBe(1);
            expect(new Set(await worker.drain())).toEqual(new Set(["succeeded"]));
            expect(channex.sent()).toEqual([]);
            // A real change still goes out, and only for its own night.
            await hold(channelPool, f, d1, d2);
            expect(await schedule.enqueue()).toBe(1);
            await worker.drain();
            expect(channex.sent()).toEqual([{ date: d1, availability: 1 }]);
            expect(channex.nights()).toEqual({ [d0]: 2, [d1]: 1, [d2]: 2, [d3]: 2 });
            expect(await unresolvedSends(f.propertyId)).toBe(0);
          } finally {
            await hotel.close();
            await restricted?.close();
          }
        },
        30_000,
      );

      it("resends a night whose last confirmed count differs, though an older send had today's count", async () => {
        const hotel = await ownedHotel();
        const { f, channex, worker, schedule } = hotel;
        const [d0, d1, d2, d3] = f.days;
        try {
          await switchOn(hotel);
          const reservation = await hold(channelPool, f, d1, d2);
          expect(await schedule.enqueue()).toBe(1);
          await worker.drain();
          expect(channex.sent()).toEqual([{ date: d1, availability: 1 }]);
          // The hold ends and the night is back to 2: its first send (2) matches, its last (1) not.
          await release(f, reservation);
          expect(await schedule.enqueue()).toBe(1);
          await worker.drain();
          expect(channex.sent()).toEqual([{ date: d1, availability: 2 }]);
          expect(channex.nights()).toEqual({ [d0]: 2, [d1]: 2, [d2]: 2, [d3]: 2 });
        } finally {
          await hotel.close();
        }
      });

      it("resends a night whose last send was lost, though an older confirmed send had today's count", async () => {
        const hotel = await ownedHotel();
        const { f, channex, worker, schedule } = hotel;
        const [d0, d1, d2, d3] = f.days;
        try {
          await switchOn(hotel);
          const reservation = await hold(channelPool, f, d1, d2);
          channex.loseNextResponse();
          expect(await worker.step()).toMatchObject({ outcome: "continued" });
          // Channex took the 1 but its answer never came, and the hold ended before anyone knew:
          // the PMS is back at the count of the older confirmed send, Channex still shows 1.
          await release(f, reservation);
          expect(channex.nights()).toEqual({ [d0]: 2, [d1]: 1, [d2]: 2, [d3]: 2 });
          // Past the settle window. Only the receipt's clock moves: the send must stay the newest
          // of its night, as the insert trigger's clock keeps it in production.
          await admin.query("BEGIN; SET LOCAL session_replication_role=replica");
          await admin.query(
            `UPDATE pms.channex_room_availability_receipts SET captured_at=captured_at-interval '1 hour'
             WHERE attempt_id IN (SELECT id FROM pms.channex_room_availability_attempts
               WHERE property_id=$1 AND state='unresolved')`,
            [f.propertyId],
          );
          await admin.query("COMMIT");
          expect(await schedule.enqueue()).toBe(1);
          await worker.drain();
          expect(channex.sent()).toEqual([
            { date: d1, availability: 1 },
            { date: d1, availability: 2 },
          ]);
          expect(channex.nights()).toEqual({ [d0]: 2, [d1]: 2, [d2]: 2, [d3]: 2 });
          expect(await supersededSends(f.propertyId)).toEqual([
            {
              date: d1,
              availableCount: 1,
              reason: "receipt_ambiguous",
              receiptOutcome: "transport_error",
            },
          ]);
          expect(await unresolvedSends(f.propertyId)).toBe(0);
        } finally {
          await hotel.close();
        }
      });

      it.each(["a rebind", "a new Channex room"] as const)(
        "resends every night after %s, with the same counts",
        async (change) => {
          const hotel = await ownedHotel();
          const { f, channex, worker, schedule } = hotel;
          const [d0, d1, d2, d3] = f.days;
          try {
            await switchOn(hotel);
            if (change === "a rebind")
              await admin.query(
                `UPDATE pms.channel_connections SET binding_generation=gen_random_uuid()
                 WHERE property_id=$1 AND provider='channex'`,
                [f.propertyId],
              );
            else {
              // The fake Channex reads the room id from the fixture, so it follows the remap.
              f.externalRoomTypeId = randomUUID();
              await admin.query(
                `UPDATE pms.channel_room_type_mappings SET external_room_type_id=$2
                 WHERE property_id=$1 AND room_type_id=$3`,
                [f.propertyId, f.externalRoomTypeId, f.roomTypeId],
              );
            }
            expect(await schedule.enqueue()).toBe(1);
            await worker.drain();
            expect(channex.sent()).toEqual(
              [d0, d1, d2, d3].map((date) => ({ date, availability: 2 })),
            );
            expect(channex.foreign).toEqual([]);
            expect(await unresolvedSends(f.propertyId)).toBe(0);
          } finally {
            await hotel.close();
          }
        },
      );
    });

    // VAY-2623 (decision of 2026-12-01): something other than our sync can change Channex. Every
    // 15 minutes after the booking-feed pull, nights whose latest send was confirmed with today's
    // count are compared with Channex. More free rooms there is sent again at once; fewer never
    // is (a booking may be on its way in), and either one still wrong at the next check alerts.
    describe("availability drift check (VAY-2623)", () => {
      /** One check as the feed-pull runner runs it, on the test login; the result ends the job. */
      async function driftCheck(
        f: HeldHotel,
        channex: ReturnType<typeof fakeChannex>,
        now = new Date(),
      ) {
        const binding = (
          await admin.query<{ generation: string }>(
            `SELECT binding_generation::text AS generation FROM pms.channel_connections
             WHERE property_id=$1 AND provider='channex'`,
            [f.propertyId],
          )
        ).rows[0]!.generation;
        const id = (
          await admin.query<{ id: string }>(
            `INSERT INTO platform.jobs(job_key,queue_name,job_type,tenant_scope,property_id,
               resource_product,resource_type,resource_id,max_attempts,payload,status,attempts_count,
               locked_at,locked_by)
             VALUES('vay-2623-drift:'||gen_random_uuid(),'pms.channex.webhooks',
               'channex.check-availability-drift','property',$1::uuid,'pms','channex_connection',
               $1::text,1,jsonb_build_object('propertyId',$1::text,'providerPropertyId',$1::text,
                 'bindingGeneration',$2::text),'running',1,now(),'vay-2623-test')
             RETURNING id::text`,
            [f.propertyId, binding],
          )
        ).rows[0]!.id;
        const result = await checkChannexAvailabilityDrift(
          channelPool,
          {
            id,
            propertyId: f.propertyId,
            providerPropertyId: f.propertyId,
            bindingGeneration: binding,
          },
          {
            get: async (path) =>
              (
                await channex.send(new URL(path, "https://staging.channex.io/"), { method: "GET" })
              ).json(),
            now,
          },
        );
        await admin.query(
          `UPDATE platform.jobs SET status='succeeded',finished_at=now(),locked_at=NULL,
             locked_by=NULL,job_metadata=job_metadata||$2::jsonb
           WHERE id=$1::uuid`,
          [id, JSON.stringify(result)],
        );
        return result;
      }

      const resendJobs = async (propertyId: string) =>
        (
          await admin.query(
            `SELECT payload->'resendNights' AS nights,status FROM platform.jobs
             WHERE property_id=$1 AND queue_name='pms.channex.management'
               AND job_metadata->>'source'='channex-availability-drift'
             ORDER BY created_at,id`,
            [propertyId],
          )
        ).rows;

      /** A booking the PMS refused (VAY-2108 W1d): an open "not imported" alert with this impact. */
      async function notImportedAlert(f: HeldHotel, impact: Record<string, unknown>) {
        const connection = (
          await admin.query<{ id: string; generation: string }>(
            `SELECT id::text,binding_generation::text AS generation FROM pms.channel_connections
             WHERE property_id=$1 AND provider='channex'`,
            [f.propertyId],
          )
        ).rows[0]!;
        return (
          await admin.query<{ id: string }>(
            `INSERT INTO pms.channel_operational_alerts(property_id,connection_id,binding_generation,
               problem_key,event_type,impact,first_occurred_at,last_occurred_at)
             VALUES($1,$2,$3,gen_random_uuid()::text,'booking_not_imported',$4::jsonb,now(),now())
             RETURNING id::text`,
            [f.propertyId, connection.id, connection.generation, JSON.stringify(impact)],
          )
        ).rows[0]!.id;
      }

      const driftAlerts = async (propertyId: string) =>
        (
          await admin.query(
            `SELECT impact,resolved_at IS NOT NULL AS resolved FROM pms.channel_operational_alerts
             WHERE property_id=$1 AND event_type='availability_drift' ORDER BY first_occurred_at,id`,
            [propertyId],
          )
        ).rows;

      it.each(["test", "restricted Channex"] as const)(
        "sends again only a night Channex shows with more free rooms, on the %s login",
        async (loginKind) => {
          const hotel = await ownedHotel();
          const { f, channex, schedule } = hotel;
          const [d0, d1, d2, d3] = f.days;
          const restricted =
            loginKind === "restricted Channex" ? await restrictedChannexLogin(f.propertyId) : null;
          // On the restricted login the worker reads the job's nights as the production role.
          const worker = restricted
            ? managementWorker(
                f,
                channex,
                { ariSyncMutating: true, claimedOwnedPropertyIds: [f.propertyId] },
                undefined,
                restricted.pool,
              )
            : hotel.worker;
          try {
            await switchOn({ ...hotel, worker });
            // Channex changed a night by itself: it sells 3 rooms where the PMS has 2.
            channex.overwriteNight(d1, 3);
            expect(await driftCheck(f, channex)).toMatchObject({
              compared: 4,
              more: 1,
              fewer: 0,
              resendJobId: expect.any(String),
            });
            expect(channex.windowReads).toEqual([[d0, d3]]);
            // Audited on the hotel, not on the drift-check job (pruned after two days).
            expect(
              (
                await admin.query(
                  `SELECT tenant_scope AS scope,job_id AS "jobId",redacted_payload->>'nights' AS nights
                   FROM platform.product_audit_events
                   WHERE property_id=$1 AND action='channex.availability_drift.resend_queued'`,
                  [f.propertyId],
                )
              ).rows,
            ).toEqual([{ scope: "property", jobId: null, nights: "1" }]);
            expect(await resendJobs(f.propertyId)).toEqual([
              {
                nights: [{ externalRoomTypeId: f.externalRoomTypeId, date: d1 }],
                status: "pending",
              },
            ]);
            await worker.drain();
            expect(channex.sent()).toEqual([{ date: d1, availability: 2 }]);
            expect(channex.nights()).toEqual({ [d0]: 2, [d1]: 2, [d2]: 2, [d3]: 2 });
            // The next check finds Channex matching: nothing queued, nothing raised.
            expect(await driftCheck(f, channex)).toMatchObject({ compared: 4, more: 0, fewer: 0 });
            expect((await resendJobs(f.propertyId)).map((job) => job.status)).toEqual([
              "succeeded",
            ]);
            expect(await driftAlerts(f.propertyId)).toEqual([]);
            // The job's nights were sent after it was queued: a new sync sends nothing again.
            await hold(channelPool, f, d2, d3);
            expect(await schedule.enqueue()).toBe(1);
            await worker.drain();
            expect(channex.sent()).toEqual([{ date: d2, availability: 1 }]);
          } finally {
            await hotel.close();
            await restricted?.close();
          }
        },
        30_000,
      );

      it("never sends a night Channex shows with fewer free rooms, and alerts when the next check still finds it", async () => {
        const hotel = await ownedHotel();
        const { f, channex, worker } = hotel;
        const [, , d2] = f.days;
        try {
          await switchOn(hotel);
          // A booking Channex holds that never reached the PMS.
          channex.overwriteNight(d2, 1);
          expect(await driftCheck(f, channex)).toMatchObject({ more: 0, fewer: 1 });
          expect(await driftAlerts(f.propertyId)).toEqual([]);
          expect(await driftCheck(f, channex)).toMatchObject({ fewer: 1, alerts: ["fewer"] });
          expect(await driftAlerts(f.propertyId)).toEqual([
            {
              impact: {
                roomTypeId: f.externalRoomTypeId,
                dateFrom: d2,
                dateTo: d2,
                errorType: "channex_shows_fewer",
                nights: 1,
              },
              resolved: false,
            },
          ]);
          expect(await resendJobs(f.propertyId)).toEqual([]);
          expect(await worker.drain()).toEqual([]);
          expect(channex.sent()).toEqual([]);
          // A check that leaves the night out (a refused booking now covers it) closes nothing.
          const refused = await notImportedAlert(f, {
            roomTypeId: f.externalRoomTypeId,
            dateFrom: d2,
            dateTo: f.days[3],
          });
          expect(await driftCheck(f, channex)).toMatchObject({
            excluded: 1,
            fewer: 0,
            resolved: 0,
          });
          expect((await driftAlerts(f.propertyId)).map((alert) => alert.resolved)).toEqual([false]);
          await admin.query(
            "UPDATE pms.channel_operational_alerts SET resolved_at=now() WHERE id=$1",
            [refused],
          );
          // Channex matches again (the booking was cancelled there): the next check closes it.
          channex.overwriteNight(d2, 2);
          expect(await driftCheck(f, channex)).toMatchObject({ fewer: 0, resolved: 1 });
          expect((await driftAlerts(f.propertyId)).map((alert) => alert.resolved)).toEqual([true]);
        } finally {
          await hotel.close();
        }
      });

      it("alerts when a night is still more after it was sent again", async () => {
        const hotel = await ownedHotel();
        const { f, channex, worker } = hotel;
        const [, d1] = f.days;
        try {
          await switchOn(hotel);
          channex.overwriteNight(d1, 3);
          expect(await driftCheck(f, channex)).toMatchObject({ more: 1 });
          await worker.drain();
          expect(channex.sent()).toEqual([{ date: d1, availability: 2 }]);
          // Another writer keeps putting the 3 back.
          channex.overwriteNight(d1, 3);
          expect(await driftCheck(f, channex)).toMatchObject({
            more: 1,
            alerts: ["more"],
            resendJobId: expect.any(String),
          });
          expect(await driftAlerts(f.propertyId)).toEqual([
            {
              impact: expect.objectContaining({ dateFrom: d1, errorType: "channex_shows_more" }),
              resolved: false,
            },
          ]);
          await worker.drain();
          expect(channex.sent()).toEqual([{ date: d1, availability: 2 }]);
          expect(await driftCheck(f, channex)).toMatchObject({ more: 0, resolved: 1 });
        } finally {
          await hotel.close();
        }
      });

      it("alerts at once instead of queueing another resend when the last one failed", async () => {
        const hotel = await ownedHotel();
        const { f, channex } = hotel;
        const [, d1] = f.days;
        try {
          await switchOn(hotel);
          channex.overwriteNight(d1, 3);
          expect(await driftCheck(f, channex)).toMatchObject({ more: 1 });
          // The hotel's sync can't finish (for any reason): the resend job dead-letters.
          await admin.query(
            `UPDATE platform.jobs SET status='dead_lettered',finished_at=now()
             WHERE property_id=$1 AND job_metadata->>'source'='channex-availability-drift'`,
            [f.propertyId],
          );
          expect(await driftCheck(f, channex)).toMatchObject({
            more: 1,
            resendPaused: true,
            alerts: ["more"],
          });
          expect((await resendJobs(f.propertyId)).map((job) => job.status)).toEqual([
            "dead_lettered",
          ]);
          expect(channex.sent()).toEqual([]);
        } finally {
          await hotel.close();
        }
      });

      it("skips a not-imported booking's nights, and the hotel while a booking or sync is on its way", async () => {
        const hotel = await ownedHotel();
        const { f, channex, schedule } = hotel;
        const [, d1, d2] = f.days;
        try {
          await switchOn(hotel);
          channex.overwriteNight(d1, 3);
          // A refused OTA booking for d1: the PMS may still have to take it, so d1 is not compared.
          const refused = await notImportedAlert(f, {
            roomTypeId: f.externalRoomTypeId,
            dateFrom: d1,
            dateTo: d2,
          });
          expect(await driftCheck(f, channex)).toMatchObject({
            compared: 3,
            excluded: 1,
            more: 0,
          });
          // Without a room or dates it could be any night: the hotel waits.
          await notImportedAlert(f, { roomTypeId: null, dateFrom: d1, dateTo: d2 });
          expect(await driftCheck(f, channex)).toMatchObject({
            compared: 0,
            skipped: "booking_alert_without_nights",
          });
          await admin.query(
            `UPDATE pms.channel_operational_alerts SET resolved_at=now()
             WHERE property_id=$1 AND id<>$2`,
            [f.propertyId, refused],
          );
          // A booking on its way in (the feed pull queues it without a property column).
          const ingest = await admin.query(
            `INSERT INTO platform.jobs(job_key,queue_name,job_type,tenant_scope,resource_product,
               resource_type,resource_id,max_attempts,payload)
             VALUES('vay-2623-ingest:'||gen_random_uuid(),'pms.channex.webhooks','channex.ingest-booking',
               'external','pms','channel_booking','booking-1',5,jsonb_build_object('propertyId',$1::text))
             RETURNING id`,
            [f.propertyId],
          );
          expect(await driftCheck(f, channex)).toMatchObject({ skipped: "booking_pending" });
          await admin.query(
            "UPDATE platform.jobs SET status='canceled',finished_at=now() WHERE id=$1",
            [ingest.rows[0].id],
          );
          // A sync on its way to Channex.
          await hold(channelPool, f, d2, f.days[3]);
          expect(await schedule.enqueue()).toBe(1);
          expect(await driftCheck(f, channex)).toMatchObject({ skipped: "sync_pending" });
          expect(await resendJobs(f.propertyId)).toEqual([]);
        } finally {
          await hotel.close();
        }
      });

      it("leaves out nights Channex's cut-off has closed", async () => {
        const hotel = await ownedHotel();
        const { f, channex } = hotel;
        const [d0, d1] = f.days;
        try {
          await switchOn(hotel);
          // A 02:00 cut-off closes Channex's current date (and one more) all day: both show 0.
          channex.setCutOff("02:00", 1);
          channex.closeNight(d0);
          channex.closeNight(d1);
          // Midday at the hotel, on its today.
          const midday = new Date(`${d0}T10:00:00.000Z`);
          expect(await driftCheck(f, channex, midday)).toMatchObject({
            compared: 2,
            excluded: 2,
            more: 0,
            fewer: 0,
          });
        } finally {
          await hotel.close();
        }
      });

      it("compares batched nights as it compares single-night sends (VAY-2565)", async () => {
        const hotel = await ownedHotel(undefined, { batch: true });
        const { f, channex } = hotel;
        const [d0, d1, d2, d3] = f.days;
        try {
          await switchOnBatch(hotel);
          // Channex changed a night by itself after the batch confirmed it.
          channex.overwriteNight(d1, 3);
          expect(await driftCheck(f, channex)).toMatchObject({ compared: 4, more: 1, fewer: 0 });
          expect(channex.nights()).toEqual({ [d0]: 2, [d1]: 3, [d2]: 2, [d3]: 2 });
        } finally {
          await hotel.close();
        }
      });
    });

    // VAY-2565 (decision 210): a listed hotel sends up to 100 values per POST, its rooms' equal
    // neighbouring nights merged into date ranges. Each night is checked on its own afterwards,
    // from one read over the batch's dates, and a batch whose answer was lost blocks the next one
    // until it has settled.
    describe("batched availability (VAY-2565)", () => {
      const syncScope = (f: HeldHotel): WorkerScope => ({
        ariSyncMutating: true,
        claimedOwnedPropertyIds: [f.propertyId],
      });

      // VAY-2679: the exact text of each POST. "Taken over and listed" is Tiga and Aether: it pins what
      // those hotels send, whatever the self-serve switch says.
      it.each([
        ["connected itself", { claim: "self_serve", listed: false, selfServe: true }, "batch"],
        [
          "connected itself, with the switch off",
          { claim: "self_serve", listed: false, selfServe: false },
          "night by night",
        ],
        [
          "was taken over and is listed",
          { claim: "handover", listed: true, selfServe: true },
          "batch",
        ],
        [
          "was taken over and is listed, with the switch off",
          { claim: "handover", listed: true, selfServe: false },
          "batch",
        ],
        [
          "was taken over and isn't listed",
          { claim: "handover", listed: false, selfServe: true },
          "night by night",
        ],
        [
          "has an enable claim",
          { claim: "enable", listed: false, selfServe: true },
          "night by night",
        ],
      ] as const)(
        "a hotel that %s sends its free rooms as expected",
        async (_hotel, { claim, listed, selfServe }, sends) => {
          // VAY-2684: the request text is the same whether free rooms go first or not.
          for (const freeRoomsMode of ["off", "all"] as const)
            await sendsExactly({ claim, listed, selfServe, freeRoomsMode }, sends);
        },
      );
      async function sendsExactly(
        {
          claim,
          listed,
          selfServe,
          freeRoomsMode,
        }: {
          claim: string;
          listed: boolean;
          selfServe: boolean;
          freeRoomsMode: ChannexFreeRoomsFirstMode;
        },
        sends: "batch" | "night by night",
      ) {
        const hotel = await ownedHotel(undefined, { batch: true });
        const { f, channex, schedule } = hotel;
        await setClaimSource(f.propertyId, claim);
        const worker = managementWorker(
          f,
          channex,
          syncScope(f),
          undefined,
          channelPool,
          {
            batchPropertyIds: listed ? [f.propertyId] : [],
            batchSelfServe: selfServe,
          },
          freeRoomsMode,
        );
        const body = (from: string, through: string) =>
          `{"values":[{"property_id":"${f.externalPropertyId}","room_type_id":"${f.externalRoomTypeId}","date_from":"${from}","date_to":"${through}","availability":2}]}`;
        try {
          expect(await schedule.enqueue()).toBe(1);
          await worker.drain();
          expect(
            channex.send.mock.calls
              .filter(([, init]) => init?.method === "POST")
              .map(([, init]) => init?.body),
          ).toEqual(
            sends === "batch"
              ? [body(f.days[0], f.days[3])]
              : f.days.map((night) => body(night, night)),
          );
          expect(channex.nights()).toEqual(Object.fromEntries(f.days.map((day) => [day, 2])));
          expect(await unresolvedSends(f.propertyId)).toBe(0);
        } finally {
          await hotel.close();
        }
      }

      it("the small read before a closed night stays quick on the worker login (VAY-2684)", async () => {
        const hotel = await ownedHotel(undefined, { extraRooms: 4, nights: 366 });
        const restricted = await restrictedChannexLogin(hotel.f.propertyId);
        try {
          const { rooms: counts } = (await channexFreeRoomsFirst(
            restricted.pool,
            hotel.f.propertyId,
            {
              mode: "all",
              listedPropertyIds: [hotel.f.propertyId],
            },
          ))!;
          const took: number[] = [];
          for (let read = 0; read < 7; read += 1) {
            const started = performance.now();
            await counts();
            took.push(Math.round(performance.now() - started));
          }
          const rows = await admin.query(
            "SELECT count(*)::int AS n FROM pms.inventory_days WHERE property_id=$1",
            [hotel.f.propertyId],
          );
          console.info(`VAY-2684 small read: ${rows.rows[0].n} nights, ${took.join(", ")} ms`);
          expect(rows.rows[0].n).toBe(5 * 366);
          expect(took.sort((a, b) => a - b)[3]).toBeLessThan(1_000);
        } finally {
          await hotel.close();
          await restricted.close();
        }
      }, 60_000);

      it.each(["test", "restricted Channex"] as const)(
        "sends a listed hotel's nights in one POST and checks each night, on the %s login",
        async (loginKind) => {
          const hotel = await ownedHotel(undefined, { batch: true });
          const { f, channex, schedule } = hotel;
          const [d0, d1, d2, d3] = f.days;
          const restricted =
            loginKind === "restricted Channex" ? await restrictedChannexLogin(f.propertyId) : null;
          // On the restricted login the scan, the batch, its receipt and its checks run as the
          // production worker.
          const worker = restricted
            ? managementWorker(f, channex, syncScope(f), undefined, restricted.pool, {
                batchPropertyIds: [f.propertyId],
              })
            : hotel.worker;
          try {
            await switchOnBatch({ ...hotel, worker });
            expect(channex.foreign).toEqual([]);
            expect(channex.nights()).toEqual({ [d0]: 2, [d1]: 2, [d2]: 2, [d3]: 2 });
            // One read over the batch's dates checks all four nights; none is read on its own.
            expect(channex.windowReads).toEqual([[d0, d3]]);
            expect(channex.readbacks).toEqual([]);
            expect(await batchDeliveries(f.propertyId)).toEqual([
              {
                state: "reconciled",
                basis: "finished_task_fifo",
                resolution: null,
                confirmed: 4,
                values: 1,
                nights: 4,
              },
            ]);
            expect(await nightChecks(f.propertyId)).toEqual(
              [d0, d1, d2, d3].map((date) => ({ date, outcome: "confirmed", observed: 2 })),
            );
            expect(await unresolvedSends(f.propertyId)).toBe(0);
            // The confirmed nights stay current: a hold sends only its own night next time.
            await hold(channelPool, f, d1, d2);
            expect(await schedule.enqueue()).toBe(1);
            // The hold's own sync job and the scheduled one: neither fails.
            expect(new Set(await worker.drain())).toEqual(new Set(["continued", "succeeded"]));
            expect(channex.sent()).toEqual([{ date: d1, availability: 1 }]);
            expect(channex.postValues.splice(0)).toEqual([1]);
          } finally {
            await hotel.close();
            await restricted?.close();
          }
        },
        30_000,
      );

      it.each([
        ["in batches", true],
        ["night by night", false],
      ])(
        "keeps sending free rooms %s after a room type was added that the calendar doesn't hold yet (VAY-2686)",
        async (_mode, batch) => {
          const hotel = await ownedHotel(undefined, { batch });
          const { f, channex, worker, schedule } = hotel;
          const [d0, d1, d2, d3] = f.days;
          try {
            await (batch ? switchOnBatch(hotel) : switchOn(hotel));
            await hold(channelPool, f, d1, d2);
            // No rooms, no prices and no nights yet: the calendar stays behind until it has rooms.
            const added = randomUUID();
            await admin.query(
              "INSERT INTO pms.room_types(id,property_id,name) VALUES($1,$2,'Added later')",
              [added, f.propertyId],
            );
            f.calendarState.addedRoomTypeId = added;
            expect(await schedule.enqueue()).toBe(1);
            expect(new Set(await worker.drain())).toEqual(new Set(["continued", "succeeded"]));
            expect(channex.foreign).toEqual([]);
            expect(channex.sent()).toEqual([{ date: d1, availability: 1 }]);
            expect(channex.nights()).toEqual({ [d0]: 2, [d1]: 1, [d2]: 2, [d3]: 2 });
            expect(await unresolvedSends(f.propertyId)).toBe(0);
            // A change of the connected room type's own rooms still stops the sync, as before.
            await hold(channelPool, f, d2, d3);
            f.calendarState.stale = true;
            expect(await schedule.enqueue()).toBe(1);
            expect(new Set(await worker.drain())).toEqual(new Set(["dead_lettered"]));
            expect(channex.sent()).toEqual([]);
          } finally {
            await hotel.close();
          }
        },
      );

      it("sends a changed night in the next batch, and again when Channex kept the old value", async () => {
        const hotel = await ownedHotel(undefined, { batch: true });
        const { f, channex, worker, schedule } = hotel;
        const [d0, d1, d2, d3] = f.days;
        try {
          await switchOnBatch(hotel);
          await hold(channelPool, f, d1, d2);
          // Channex answers the batch with its task but keeps the night at 2 (a dropped value).
          channex.ignoreNightOnce(d1);
          expect(await schedule.enqueue()).toBe(1);
          expect(new Set(await worker.drain())).toEqual(new Set(["continued", "succeeded"]));
          expect(channex.sent()).toEqual([
            { date: d1, availability: 1 },
            { date: d1, availability: 1 },
          ]);
          expect(channex.nights()).toEqual({ [d0]: 2, [d1]: 1, [d2]: 2, [d3]: 2 });
          expect((await nightChecks(f.propertyId)).slice(4)).toEqual([
            { date: d1, outcome: "mismatched", observed: 2 },
            { date: d1, outcome: "confirmed", observed: 1 },
          ]);
          expect(await unresolvedSends(f.propertyId)).toBe(0);
        } finally {
          await hotel.close();
        }
      });

      it("keeps a batch whose answer was lost open until it settles, then sends its nights again", async () => {
        const hotel = await ownedHotel(undefined, { batch: true });
        const { f, channex, worker, schedule } = hotel;
        const [d0, d1, d2, d3] = f.days;
        try {
          await switchOnBatch(hotel);
          await hold(channelPool, f, d1, d2);
          // Channex takes the batch but its answer never arrives.
          channex.loseNextResponse();
          expect(await schedule.enqueue()).toBe(1);
          expect(await worker.step()).toMatchObject({ outcome: "continued" });
          // Inside the settle window the batch stays open and nothing else goes out.
          expect(await worker.step()).toMatchObject({ outcome: "retry_scheduled" });
          expect(channex.sent()).toEqual([{ date: d1, availability: 1 }]);
          expect((await batchDeliveries(f.propertyId)).at(-1)).toMatchObject({
            state: "unresolved",
          });
          await ageOpenBatch(f.propertyId);
          await worker.drain();
          // Settled without a check, so its night goes out again in a new batch and is confirmed.
          expect(channex.sent()).toEqual([{ date: d1, availability: 1 }]);
          expect((await batchDeliveries(f.propertyId)).slice(1)).toEqual([
            {
              state: "reconciled",
              basis: null,
              resolution: "answer_lost",
              confirmed: null,
              values: 1,
              nights: 1,
            },
            {
              state: "reconciled",
              basis: "finished_task_fifo",
              resolution: null,
              confirmed: 1,
              values: 1,
              nights: 1,
            },
          ]);
          expect(channex.nights()).toEqual({ [d0]: 2, [d1]: 1, [d2]: 2, [d3]: 2 });
        } finally {
          await hotel.close();
        }
      });

      it("settles a batch left open before the hotel goes back to one night per POST", async () => {
        const hotel = await ownedHotel(undefined, { batch: true });
        const { f, channex, worker, schedule } = hotel;
        const [d0, d1, d2, d3] = f.days;
        // The same hotel, off the batch list.
        const single = managementWorker(f, channex, syncScope(f));
        try {
          await switchOnBatch(hotel);
          await hold(channelPool, f, d1, d2);
          channex.loseNextResponse();
          expect(await schedule.enqueue()).toBe(1);
          expect(await worker.step()).toMatchObject({ outcome: "continued" });
          expect(channex.sent()).toEqual([{ date: d1, availability: 1 }]);
          await ageOpenBatch(f.propertyId);
          // The open batch is settled first; then only its night goes out, on its own. The nights
          // the first batch confirmed stay current.
          await single.drain();
          expect(channex.sent()).toEqual([{ date: d1, availability: 1 }]);
          expect(channex.readbacks).toEqual([d1]);
          expect(await batchDeliveries(f.propertyId)).toMatchObject([
            { state: "reconciled", basis: "finished_task_fifo" },
            { state: "reconciled", resolution: "answer_lost" },
          ]);
          expect(await unresolvedSends(f.propertyId)).toBe(0);
          expect(channex.nights()).toEqual({ [d0]: 2, [d1]: 1, [d2]: 2, [d3]: 2 });
        } finally {
          await hotel.close();
        }
      });

      it("stops when Channex keeps showing a night otherwise, instead of sending it forever", async () => {
        const hotel = await ownedHotel(undefined, { batch: true });
        const { f, channex, schedule } = hotel;
        const [, d1, d2] = f.days;
        // Production pacing: several sends per turn, each checked in the same turn.
        const worker = managementWorker(
          f,
          channex,
          syncScope(f),
          { maxSends: 15, sleep: async () => {} },
          channelPool,
          { batchPropertyIds: [f.propertyId] },
        );
        try {
          await switchOnBatch(hotel);
          await hold(channelPool, f, d1, d2);
          // A value Channex drops every time (or a night its cut-off keeps closed).
          channex.ignoreNight(d1);
          expect(await schedule.enqueue()).toBe(1);
          const outcomes = await worker.drain();
          // Each try sends the night once more and stops on the repeated mismatch: the jobs end.
          expect(outcomes).toContain("dead_lettered");
          expect(outcomes).not.toContain("succeeded");
          expect(channex.postValues.length).toBeLessThanOrEqual(outcomes.length + 2);
          expect(
            (await batchDeliveries(f.propertyId)).filter(({ state }) => state === "unresolved"),
          ).toEqual([]);
          expect(await nightChecks(f.propertyId)).toContainEqual({
            date: d1,
            outcome: "mismatched",
            observed: 2,
          });
        } finally {
          await hotel.close();
        }
      });

      it("settles a refused batch and stops the job, so the next sync can send", async () => {
        const hotel = await ownedHotel(undefined, { batch: true });
        const { f, channex, worker, schedule } = hotel;
        const [d0, d1, d2, d3] = f.days;
        try {
          await switchOnBatch(hotel);
          await hold(channelPool, f, d1, d2);
          channex.refuseNextPost();
          expect(await schedule.enqueue()).toBe(1);
          const outcomes = await worker.drain();
          // The refused batch's job dead-letters at once (someone looks at it); the hotel's other
          // sync job then sends the night again, as nothing stays open.
          expect(outcomes).toContain("dead_lettered");
          expect(outcomes.at(-1)).toBe("succeeded");
          // VAY-2432: it ends with Channex's refusal code, which the Channel manager card reads.
          expect(
            (
              await admin.query(
                `SELECT job_metadata->>'lastErrorCode' AS code FROM platform.jobs
                 WHERE property_id=$1 AND job_type='channex.sync_ari' AND status='dead_lettered'`,
                [f.propertyId],
              )
            ).rows,
          ).toEqual([{ code: "provider_rejected" }]);
          expect((await batchDeliveries(f.propertyId)).slice(1)).toMatchObject([
            { state: "reconciled", resolution: "refused" },
            { state: "reconciled", basis: "finished_task_fifo", confirmed: 1 },
          ]);
          expect(channex.nights()).toEqual({ [d0]: 2, [d1]: 1, [d2]: 2, [d3]: 2 });
        } finally {
          await hotel.close();
        }
      });

      it("sends a 4-room hotel's first full pass of 366 nights in four POSTs, each night checked", async () => {
        const hotel = await ownedHotel(undefined, { batch: true, extraRooms: 3, nights: 366 });
        const { f, channex, worker, schedule } = hotel;
        try {
          expect(f.window).toHaveLength(366);
          expect(await schedule.enqueue()).toBe(1);
          expect(await worker.drain()).toEqual([
            "continued",
            "continued",
            "continued",
            "continued",
            "succeeded",
          ]);
          expect(channex.foreign).toEqual([]);
          // The earliest nights first, 400 a batch (100 days of all four rooms), each room's equal
          // nights merged into one range: four values a POST.
          expect(channex.postValues.splice(0)).toEqual([4, 4, 4, 4]);
          expect(channex.postNights.splice(0)).toEqual([400, 400, 400, 264]);
          // One read over each batch's dates checks its nights; none is read on its own.
          const w = f.window;
          expect(channex.windowReads).toEqual([
            [w[0], w[99]],
            [w[100], w[199]],
            [w[200], w[299]],
            [w[300], w[365]],
          ]);
          expect(channex.readbacks).toEqual([]);
          expect(await batchDeliveries(f.propertyId)).toEqual(
            [400, 400, 400, 264].map((nights) => ({
              state: "reconciled",
              basis: "finished_task_fifo",
              resolution: null,
              confirmed: nights,
              values: 4,
              nights,
            })),
          );
          const checks = await nightChecks(f.propertyId);
          expect(checks).toHaveLength(4 * 366);
          expect(
            checks.filter(({ outcome, observed }) => outcome !== "confirmed" || observed !== 2),
          ).toEqual([]);
          const year = Object.fromEntries(w.map((date) => [date, 2]));
          expect(channex.roomNights()).toEqual(
            Object.fromEntries(f.externalRoomTypeIds.map((room) => [room, year])),
          );
          expect(await unresolvedSends(f.propertyId)).toBe(0);
        } finally {
          await hotel.close();
        }
      }, 60_000);

      it("checks a partly accepted batch (a 200 with warnings) and sends the dropped night again", async () => {
        const hotel = await ownedHotel(undefined, { batch: true });
        const { f, channex, worker, schedule } = hotel;
        const [d0, d1, d2, d3] = f.days;
        try {
          await switchOnBatch(hotel);
          await hold(channelPool, f, d1, d3);
          // Channex sets the first night and drops the second, naming it in its warnings.
          channex.warnNextPost(d2);
          expect(await schedule.enqueue()).toBe(1);
          expect(new Set(await worker.drain())).toEqual(new Set(["continued", "succeeded"]));
          expect(channex.sent()).toEqual([
            { date: d1, availability: 1 },
            { date: d2, availability: 1 },
            { date: d2, availability: 1 },
          ]);
          expect(channex.postValues.splice(0)).toEqual([1, 1]);
          const receipts = (
            await admin.query(
              `SELECT r.outcome,r.http_status AS "httpStatus",r.has_warnings AS "hasWarnings",
                 r.warning_reason AS "warningReason"
               FROM pms.channex_room_availability_delivery_receipts r
               JOIN pms.channex_room_availability_deliveries d ON d.id=r.delivery_id
               WHERE d.property_id=$1 ORDER BY d.created_at`,
              [f.propertyId],
            )
          ).rows;
          expect(receipts.slice(1)).toEqual([
            {
              outcome: "complete_json",
              httpStatus: 200,
              hasWarnings: true,
              warningReason: "provider_warnings",
            },
            { outcome: "complete_json", httpStatus: 200, hasWarnings: false, warningReason: null },
          ]);
          // The accepted night is confirmed; the dropped one is checked, found unchanged and sent
          // again in the next batch.
          expect((await batchDeliveries(f.propertyId)).slice(1)).toEqual([
            {
              state: "reconciled",
              basis: "finished_task_fifo",
              resolution: null,
              confirmed: 1,
              values: 1,
              nights: 2,
            },
            {
              state: "reconciled",
              basis: "finished_task_fifo",
              resolution: null,
              confirmed: 1,
              values: 1,
              nights: 1,
            },
          ]);
          expect((await nightChecks(f.propertyId)).slice(4)).toEqual([
            { date: d1, outcome: "confirmed", observed: 1 },
            { date: d2, outcome: "mismatched", observed: 2 },
            { date: d2, outcome: "confirmed", observed: 1 },
          ]);
          expect(channex.nights()).toEqual({ [d0]: 2, [d1]: 1, [d2]: 1, [d3]: 2 });
          expect(await unresolvedSends(f.propertyId)).toBe(0);
        } finally {
          await hotel.close();
        }
      });

      it("waits out Channex's Retry-After when it answers a batch 429, then sends the nights again", async () => {
        const hotel = await ownedHotel(undefined, { batch: true });
        const { f, channex, worker, schedule } = hotel;
        const [d0, d1, d2, d3] = f.days;
        const pendingJobs = async () =>
          (
            await admin.query<{ waitSeconds: number; partialUpload: string | null }>(
              `SELECT extract(epoch FROM run_after-now())::float8 AS "waitSeconds",
                 job_metadata->>'partialUpload' AS "partialUpload"
               FROM platform.jobs
               WHERE property_id=$1 AND queue_name='pms.channex.management' AND status='pending'
               ORDER BY run_after`,
              [f.propertyId],
            )
          ).rows;
        try {
          await switchOnBatch(hotel);
          await hold(channelPool, f, d1, d2);
          // Channex's rate limit answers the next POST 429 and asks for two minutes.
          channex.rateLimitNextPost("120");
          expect(await schedule.enqueue()).toBe(1);
          expect(await worker.step()).toMatchObject({ outcome: "continued" });
          expect(channex.rateLimited).toEqual(["120"]);
          expect(channex.sent()).toEqual([]);
          const [open] = (await batchDeliveries(f.propertyId)).slice(1);
          expect(open).toMatchObject({ state: "unresolved", nights: 1 });
          // The job that sent it waits Channex's two minutes, not the usual second.
          const sender = (await pendingJobs()).find(({ partialUpload }) => partialUpload);
          expect(sender?.waitSeconds).toBeGreaterThan(110);
          expect(sender?.waitSeconds).toBeLessThanOrEqual(121);
          // Past the usual settle window, the hotel's other job still sends nothing: it waits too,
          // and gets its try back (the wait is the sending job's).
          await ageOpenBatch(f.propertyId);
          expect(await worker.stepAsScheduled()).toMatchObject({
            outcome: "retry_scheduled",
            errorMessage:
              "Channex availability waits for Channex's rate limit (availability_rate_limited).",
          });
          expect(
            (
              await admin.query(
                `SELECT count(*)::int AS n FROM platform.jobs WHERE property_id=$1
                 AND queue_name='pms.channex.management' AND status='pending'
                 AND attempts_count>=max_attempts`,
                [f.propertyId],
              )
            ).rows[0].n,
          ).toBe(0);
          expect(channex.sent()).toEqual([]);
          expect(channex.postValues).toEqual([]);
          for (const job of await pendingJobs()) expect(job.waitSeconds).toBeGreaterThan(110);
          // Once the wait is over, the batch is settled (Channex applied nothing) and its night
          // goes out again in a new batch, which is confirmed.
          expect(new Set(await worker.drain())).toEqual(new Set(["continued", "succeeded"]));
          expect(channex.sent()).toEqual([{ date: d1, availability: 1 }]);
          expect(channex.postValues.splice(0)).toEqual([1]);
          expect((await batchDeliveries(f.propertyId)).slice(1)).toEqual([
            {
              state: "reconciled",
              basis: null,
              resolution: "answer_lost",
              confirmed: null,
              values: 1,
              nights: 1,
            },
            {
              state: "reconciled",
              basis: "finished_task_fifo",
              resolution: null,
              confirmed: 1,
              values: 1,
              nights: 1,
            },
          ]);
          expect(channex.nights()).toEqual({ [d0]: 2, [d1]: 1, [d2]: 2, [d3]: 2 });
          expect(await unresolvedSends(f.propertyId)).toBe(0);
        } finally {
          await hotel.close();
        }
      });

      it("sends a night again when a hold lands between its batch's send and its check", async () => {
        const hotel = await ownedHotel(undefined, { batch: true });
        const { f, channex, worker } = hotel;
        const [d0, d1, d2, d3] = f.days;
        try {
          expect(await hotel.schedule.enqueue()).toBe(1);
          // The first pass's batch goes out; before the next run checks it, a hold takes a room.
          expect(await worker.step()).toMatchObject({ outcome: "continued" });
          expect(channex.postValues.splice(0)).toEqual([1]);
          await hold(channelPool, f, d1, d2);
          expect(new Set(await worker.drain())).toEqual(new Set(["continued", "succeeded"]));
          // The batch is confirmed as sent; the held night then goes out again with its new count.
          expect(channex.sent()).toEqual([
            { date: d0, availability: 2 },
            { date: d1, availability: 2 },
            { date: d1, availability: 1 },
            { date: d2, availability: 2 },
            { date: d3, availability: 2 },
          ]);
          expect(channex.postValues.splice(0)).toEqual([1]);
          expect(await batchDeliveries(f.propertyId)).toEqual([
            {
              state: "reconciled",
              basis: "finished_task_fifo",
              resolution: null,
              confirmed: 4,
              values: 1,
              nights: 4,
            },
            {
              state: "reconciled",
              basis: "finished_task_fifo",
              resolution: null,
              confirmed: 1,
              values: 1,
              nights: 1,
            },
          ]);
          expect(channex.nights()).toEqual({ [d0]: 2, [d1]: 1, [d2]: 2, [d3]: 2 });
          expect(await unresolvedSends(f.propertyId)).toBe(0);
        } finally {
          await hotel.close();
        }
      });

      it("leaves tonight out of the batch after Channex's same-day cut-off (VAY-2108)", async () => {
        const hotel = await ownedHotel(undefined, { batch: true });
        const { f, channex, worker, schedule } = hotel;
        const [d0, d1, d2, d3] = f.days;
        try {
          channex.setCutOff("16:30:00", 0);
          channex.closeNight(d0);
          worker.setClock(await hotelTime(d0, "20:52"));
          expect(await schedule.enqueue()).toBe(1);
          expect(await worker.drain()).toEqual(["continued", "succeeded"]);
          // One batch with the later nights: tonight, which Channex keeps closed, is never sent.
          expect(channex.sent()).toEqual([d1, d2, d3].map((date) => ({ date, availability: 2 })));
          expect(channex.postValues.splice(0)).toEqual([1]);
          expect(channex.windowReads).toEqual([[d1, d3]]);
          expect(await nightChecks(f.propertyId)).toEqual(
            [d1, d2, d3].map((date) => ({ date, outcome: "confirmed", observed: 2 })),
          );
          // Offer activation rechecks the same nights.
          expect(worker.activations).toEqual([{ availabilityFrom: d1 }]);
          // Another full sync that evening finds nothing to send, and does not loop on tonight.
          await admin.query("SELECT pms.enqueue_inventory_ari($1::uuid,'vay-2565-cut-off-rerun')", [
            f.propertyId,
          ]);
          expect(await worker.drain()).toEqual(["succeeded"]);
          expect(channex.postValues).toEqual([]);
          expect(channex.foreign).toEqual([]);
        } finally {
          await hotel.close();
        }
      });
    });

    it("resends a night once when a hold lands between its send and its check", async () => {
      const hotel = await ownedHotel();
      const { f, channex, worker, schedule } = hotel;
      const [d0, d1, d2, d3] = f.days;
      try {
        expect(await schedule.enqueue()).toBe(1);
        // The first night is sent; before the next run checks it, a hold takes a room that night.
        expect(await worker.step()).toMatchObject({ outcome: "continued" });
        expect(channex.sent()).toEqual([{ date: d0, availability: 2 }]);
        await hold(channelPool, f, d0, d1);
        // While Channex has not run that send, the newer value must wait for it.
        channex.setTasksPending(true);
        expect(await worker.step()).toMatchObject({ outcome: "retry_scheduled" });
        expect(channex.sent()).toEqual([]);
        expect(await unresolvedSends(f.propertyId)).toBe(1);
        channex.setTasksPending(false);
        expect(await worker.drain()).toEqual([
          "continued",
          "continued",
          "continued",
          "continued",
          "succeeded",
          "succeeded",
        ]);
        expect(channex.sent()).toEqual([
          { date: d0, availability: 1 },
          { date: d1, availability: 2 },
          { date: d2, availability: 2 },
          { date: d3, availability: 2 },
        ]);
        expect(channex.nights()).toEqual({ [d0]: 1, [d1]: 2, [d2]: 2, [d3]: 2 });
        expect(await supersededSends(f.propertyId)).toEqual([
          {
            date: d0,
            availableCount: 2,
            reason: "inventory_changed",
            receiptOutcome: "complete_json",
          },
        ]);
        expect(await unresolvedSends(f.propertyId)).toBe(0);
        // Nothing is sent twice: the next scheduled sync finds every night current.
        expect(await schedule.enqueue()).toBe(1);
        expect(await worker.drain()).toEqual(["succeeded"]);
        expect(channex.sent()).toEqual([]);
      } finally {
        await hotel.close();
      }
    });

    it("resends a night once when Channex's response to its send is lost", async () => {
      const hotel = await ownedHotel();
      const { f, channex, worker, schedule } = hotel;
      const [d0, d1, d2, d3] = f.days;
      try {
        await switchOn(hotel);
        await hold(channelPool, f, d1, d3);
        channex.loseNextResponse();
        expect(await worker.step()).toMatchObject({ outcome: "continued" });
        // Channex may still be taking the first request in: wait, without resending.
        expect(await worker.step()).toMatchObject({ outcome: "retry_scheduled" });
        expect(channex.sent()).toEqual([{ date: d1, availability: 1 }]);
        expect(await unresolvedSends(f.propertyId)).toBe(1);
        await ageUnresolvedSend(f.propertyId);
        expect(await worker.drain()).toEqual(["continued", "continued", "succeeded"]);
        expect(channex.sent()).toEqual([
          { date: d1, availability: 1 },
          { date: d2, availability: 1 },
        ]);
        expect(channex.nights()).toEqual({ [d0]: 2, [d1]: 1, [d2]: 1, [d3]: 2 });
        expect(await supersededSends(f.propertyId)).toEqual([
          {
            date: d1,
            availableCount: 1,
            reason: "receipt_ambiguous",
            receiptOutcome: "transport_error",
          },
        ]);
        expect(await unresolvedSends(f.propertyId)).toBe(0);
        expect(await schedule.enqueue()).toBe(1);
        expect(await worker.drain()).toEqual(["succeeded"]);
        expect(channex.sent()).toEqual([]);
      } finally {
        await hotel.close();
      }
    });

    it.each([
      ["died before saving it, and its job's lease ran out", "lease"],
      ["failed to save it, and its job attempt ended", "failed"],
    ] as const)(
      "resends a night once when the worker sent it to Channex and %s",
      async (_label, way) => {
        const hotel = await ownedHotel();
        const { f, channex, worker, schedule } = hotel;
        const [d0, d1, d2, d3] = f.days;
        try {
          await switchOn(hotel);
          await hold(channelPool, f, d1, d2);
          // A worker takes the hold's job, records the night as being sent and reaches Channex,
          // but no receipt of the answer is saved.
          const job = await worker.store.claim({ workerId: "vay-2352-sender", now: new Date() });
          if (!job) throw new Error("The hold's sync job was not claimed");
          const lease = {
            jobId: job.jobId,
            workerId: "vay-2352-sender",
            attemptNumber: job.attemptNumber,
          };
          const claimed = await claimChannexRoomAvailability(channelPool, f.repository, lease, {
            roomTypeId: f.roomTypeId,
            date: d1,
          });
          if (claimed.kind !== "availability_claimed") throw new Error("The night was not claimed");
          await channex.send(new URL("/api/v1/availability", "https://staging.channex.io"), {
            method: "POST",
            body: JSON.stringify(claimed.request.body),
          });
          if (way === "lease") {
            // The worker died: another takes the job over once its lease has run out.
            await admin.query(
              "UPDATE platform.jobs SET locked_at=now()-interval '1 hour' WHERE id=$1",
              [job.jobId],
            );
            await ageUnresolvedSend(f.propertyId);
          } else {
            // The worker failed the job attempt a minute ago; the job retries.
            await worker.store.fail(
              job,
              { ok: false, code: "provider_unavailable", message: "Receipt not saved" },
              {
                workerId: "vay-2352-sender",
                now: new Date(),
                retryable: true,
                retryAt: new Date(),
              },
            );
            await admin.query("BEGIN; SET LOCAL session_replication_role=replica");
            await admin.query(
              `UPDATE platform.job_attempts SET started_at=started_at-interval '1 minute',
                 finished_at=finished_at-interval '1 minute'
               WHERE job_id=$1 AND attempt_number=$2`,
              [job.jobId, job.attemptNumber],
            );
            await admin.query("COMMIT");
          }
          expect(await worker.drain()).toEqual(["continued", "succeeded"]);
          expect(channex.sent()).toEqual([
            { date: d1, availability: 1 },
            { date: d1, availability: 1 },
          ]);
          expect(channex.nights()).toEqual({ [d0]: 2, [d1]: 1, [d2]: 2, [d3]: 2 });
          expect(await supersededSends(f.propertyId)).toEqual([
            { date: d1, availableCount: 1, reason: "receipt_ambiguous", receiptOutcome: null },
          ]);
          expect(await unresolvedSends(f.propertyId)).toBe(0);
          expect(await schedule.enqueue()).toBe(1);
          expect(await worker.drain()).toEqual(["succeeded"]);
          expect(channex.sent()).toEqual([]);
        } finally {
          await hotel.close();
        }
      },
    );

    it("settles a night sent before local midnight and checked after it", async () => {
      const hotel = await ownedHotel();
      const { f, channex, worker, schedule } = hotel;
      const [d0, d1, d2, d3] = f.days;
      try {
        expect(await schedule.enqueue()).toBe(1);
        expect(await worker.step()).toMatchObject({ outcome: "continued" });
        // Midnight passes before the next run checks the send: its night is now yesterday.
        const yesterday = (
          await admin.query<{ day: string }>("SELECT ($1::date-1)::text AS day", [d0])
        ).rows[0]!.day;
        const sent = (
          await admin.query<{ attemptId: string; request: { values: object[] }; taskId: string }>(
            `SELECT a.id::text AS "attemptId",a.request_body AS request,r.task_ids[1]::text AS "taskId"
             FROM pms.channex_room_availability_attempts a
             JOIN pms.channex_room_availability_receipts r ON r.attempt_id=a.id
             WHERE a.property_id=$1 AND a.state='unresolved'`,
            [f.propertyId],
          )
        ).rows[0]!;
        await admin.query("BEGIN");
        try {
          await admin.query("SET LOCAL session_replication_role=replica");
          await admin.query(
            `UPDATE pms.channex_room_availability_attempts
             SET service_date=$2::date,request_body=$3::jsonb,
               inventory_evidence=jsonb_set(inventory_evidence,'{day,stayDate}',to_jsonb($2::text))
             WHERE id=$1`,
            [
              sent.attemptId,
              yesterday,
              JSON.stringify({
                values: [{ ...sent.request.values[0], date_from: yesterday, date_to: yesterday }],
              }),
            ],
          );
          await admin.query("COMMIT");
        } catch (error) {
          await admin.query("ROLLBACK");
          throw error;
        }
        const readbacks = channex.readbacks.length;
        expect(await worker.drain()).toEqual([
          "continued",
          "continued",
          "continued",
          "continued",
          "succeeded",
        ]);
        // Nothing is sent for a passed night again, so it is settled without asking Channex.
        expect(channex.taskReads).not.toContain(sent.taskId);
        expect(channex.readbacks.slice(readbacks)).not.toContain(yesterday);
        expect(await supersededSends(f.propertyId)).toEqual([
          {
            date: yesterday,
            availableCount: 2,
            reason: "service_date_passed",
            receiptOutcome: "complete_json",
          },
        ]);
        expect(await unresolvedSends(f.propertyId)).toBe(0);
        expect(channex.nights()).toMatchObject({ [d0]: 2, [d1]: 2, [d2]: 2, [d3]: 2 });
        expect(await schedule.enqueue()).toBe(0);
      } finally {
        await hotel.close();
      }
    });

    // VAY-2108: Tiga's Channex property cuts off same-day sales at 16:30 hotel time (set by the old
    // system). After that Channex shows tonight as 0 and ignores updates for it, while the task
    // still reports success. On 2026-11-18 a send at 20:52 could never read back, and every Tiga
    // sync dead-lettered until midnight.
    const hotelTime = async (date: string, time: string) =>
      (
        await admin.query<{ at: Date }>(
          "SELECT ($1::date+$2::time) AT TIME ZONE 'Europe/Berlin' AS at",
          [date, time],
        )
      ).rows[0]!.at;

    const lastError = async (propertyId: string) =>
      (
        await admin.query(
          `SELECT status,job_metadata->>'lastErrorCode' AS code FROM platform.jobs
           WHERE property_id=$1 AND queue_name='pms.channex.management'
           ORDER BY created_at DESC,id DESC LIMIT 1`,
          [propertyId],
        )
      ).rows[0];

    it("skips tonight after Channex's same-day cut-off instead of stopping every sync (VAY-2108)", async () => {
      const hotel = await ownedHotel();
      const { f, channex, worker, schedule } = hotel;
      const [d0, d1, d2, d3] = f.days;
      try {
        channex.setCutOff("16:30:00", 0);
        channex.closeNight(d0);
        worker.setClock(await hotelTime(d0, "20:52"));
        expect(await schedule.enqueue()).toBe(1);
        expect(await worker.drain()).toEqual(["continued", "continued", "continued", "succeeded"]);
        // Tonight is never sent: Channex keeps it closed whatever we send.
        expect(channex.sent()).toEqual([d1, d2, d3].map((date) => ({ date, availability: 2 })));
        expect(channex.nights()).toEqual({ [d1]: 2, [d2]: 2, [d3]: 2 });
        expect(await unresolvedSends(f.propertyId)).toBe(0);
        expect(await lastError(f.propertyId)).toMatchObject({ status: "succeeded" });
        // Offer activation rechecks the same nights.
        expect(worker.activations).toEqual([{ availabilityFrom: d1 }]);
        const connection = (
          await admin.query(
            `SELECT id::text,binding_generation::text AS "bindingGeneration"
             FROM pms.channel_connections WHERE property_id=$1`,
            [f.propertyId],
          )
        ).rows[0];
        const recheck = async (from?: string) => {
          await admin.query("BEGIN");
          try {
            return await lockCurrentChannexRoomAvailability(admin, {
              propertyId: f.propertyId,
              connectionId: connection.id,
              externalPropertyId: f.propertyId,
              bindingGeneration: connection.bindingGeneration,
              roomTypeId: f.roomTypeId,
              ...(from === undefined ? {} : { from }),
            });
          } finally {
            await admin.query("ROLLBACK");
          }
        };
        expect(await recheck(d1)).toEqual({
          kind: "current",
          from: d1,
          through: d3,
          roomCount: 1,
          dayCount: 3,
        });
        // From today the recheck still finds tonight unsent, and it never skips further than a
        // cut-off can reach.
        const unavailable = {
          kind: "unavailable",
          reason: "room_availability_coverage_unavailable",
        };
        expect(await recheck()).toEqual(unavailable);
        const farAway = (
          await admin.query<{ day: string }>("SELECT ($1::date+40)::text AS day", [d0])
        ).rows[0]!.day;
        expect(await recheck(farAway)).toEqual(unavailable);
        // Another full sync that evening finds nothing to send, and does not loop on tonight.
        await admin.query("SELECT pms.enqueue_inventory_ari($1::uuid,'vay-2108-cut-off-rerun')", [
          f.propertyId,
        ]);
        expect(await worker.drain()).toEqual(["succeeded"]);
        expect(channex.sent()).toEqual([]);
        expect(channex.foreign).toEqual([]);
      } finally {
        await hotel.close();
      }
    });

    it("settles tonight's send when Channex's cut-off passes before its check (VAY-2108)", async () => {
      const hotel = await ownedHotel();
      const { f, channex, worker, schedule } = hotel;
      const [d0, d1, d2, d3] = f.days;
      try {
        channex.setCutOff("16:30:00", 0);
        worker.setClock(await hotelTime(d0, "16:29"));
        expect(await schedule.enqueue()).toBe(1);
        expect(await worker.step()).toMatchObject({ outcome: "continued" });
        expect(channex.sent()).toEqual([{ date: d0, availability: 2 }]);
        // 16:30: Channex closes tonight before the next run checks the send.
        channex.closeNight(d0);
        worker.setClock(await hotelTime(d0, "16:31"));
        expect(await worker.drain()).toEqual(["continued", "continued", "continued", "succeeded"]);
        expect(channex.sent()).toEqual([d1, d2, d3].map((date) => ({ date, availability: 2 })));
        expect(await supersededSends(f.propertyId)).toEqual([
          {
            date: d0,
            availableCount: 2,
            reason: "channex_cut_off",
            receiptOutcome: "complete_json",
          },
        ]);
        expect(await unresolvedSends(f.propertyId)).toBe(0);
        expect(worker.activations).toEqual([{ availabilityFrom: d1 }]);
      } finally {
        await hotel.close();
      }
    });

    it.each([
      ["Channex still shows tonight sellable after the cut-off time", "sellable"],
      ["the property's cut-off can't be read", "unreadable"],
    ] as const)("sends tonight as usual when %s (VAY-2108)", async (_label, way) => {
      const hotel = await ownedHotel();
      const { f, channex, worker, schedule } = hotel;
      const [d0, d1, d2, d3] = f.days;
      try {
        channex.setCutOff("16:30:00", 0);
        if (way === "unreadable") channex.failPropertyReads();
        worker.setClock(await hotelTime(d0, "20:52"));
        expect(await schedule.enqueue()).toBe(1);
        expect(await worker.drain()).toEqual([
          "continued",
          "continued",
          "continued",
          "continued",
          "succeeded",
        ]);
        expect(channex.sent()).toEqual([d0, d1, d2, d3].map((date) => ({ date, availability: 2 })));
        expect(channex.propertyReads.length).toBeGreaterThan(0);
        expect(worker.activations).toEqual([{ availabilityFrom: d0 }]);
      } finally {
        await hotel.close();
      }
    });

    it("still stops on a wrong count read back before the cut-off (VAY-2108)", async () => {
      const hotel = await ownedHotel();
      const { f, channex, worker, schedule } = hotel;
      const [d0] = f.days;
      try {
        channex.setCutOff("16:30:00", 0);
        worker.setClock(await hotelTime(d0, "10:00"));
        expect(await schedule.enqueue()).toBe(1);
        expect(await worker.step()).toMatchObject({ outcome: "continued" });
        expect(channex.sent()).toEqual([{ date: d0, availability: 2 }]);
        // Another writer (the old system's push) changes tonight before the check.
        channex.overwriteNight(d0, 1);
        expect(await worker.step()).toMatchObject({ outcome: "retry_scheduled" });
        expect(await lastError(f.propertyId)).toEqual({
          status: "pending",
          code: "provider_unavailable",
        });
        expect(channex.sent()).toEqual([]);
        expect(await supersededSends(f.propertyId)).toEqual([]);
        expect(await unresolvedSends(f.propertyId)).toBe(1);
      } finally {
        await hotel.close();
      }
    });
  });
});

// VAY-2656: the pilot's set-up stopped twice on a step that refused what the step before it had
// made. Here nothing is written for the worker: the real set-up and the real worker, on its
// restricted login, run against one stand-in Channex that answers with what our own requests
// created, in the shapes staging answered with on 2026-12-13.
describe.skipIf(!TEST_DATABASE_URL)("self-serve Channex set-up, from Start to ready", () => {
  const pool = new pg.Pool({ connectionString: TEST_DATABASE_URL });
  const repositories: PmsInventoryMaterializationRepository[] = [];
  const fullWindow = horizon.daysAhead;
  beforeAll(() => {
    horizon.daysAhead = Number(process.env.SELF_SERVE_WALK_DAYS_AHEAD ?? 3);
  });
  afterAll(async () => {
    horizon.daysAhead = fullWindow;
    await Promise.all(repositories.map((repository) => repository.close()));
    await pool.end();
  });

  function standInChannex() {
    type Row = Record<string, unknown>;
    const id = () => randomUUID();
    const properties = new Map<string, Row>(),
      rooms = new Map<string, Row>(),
      rates = new Map<string, Row>(),
      tasks = new Map<string, unknown>(),
      availability = new Map<string, Map<string, number>>(),
      nights = new Map<string, Map<string, Row>>(),
      posts: { path: string; body: Row }[] = [],
      restrictionReads: string[] = [];
    const nextNight = (date: string) =>
      new Date(Date.parse(`${date}T00:00:00.000Z`) + 86_400_000).toISOString().slice(0, 10);
    const eachNight = (value: Row, set: (night: string) => void) => {
      const from = (value.date ?? value.date_from) as string,
        through = (value.date ?? value.date_to) as string;
      for (let night = from; night <= through; night = nextNight(night)) set(night);
    };
    const of = <T>(map: Map<string, Map<string, T>>, key: string) =>
      map.get(key) ?? map.set(key, new Map()).get(key)!;
    const room = (row: Row) => {
      const { property_id, ...attributes } = row;
      return {
        type: "room_type",
        id: row.id,
        attributes: { capacity: null, ...attributes },
        relationships: { property: { data: { id: property_id, type: "property" } } },
      };
    };
    // A child rate per other guest count, each with its own id; the primary one has the rate's id.
    const rate = (row: Row) => {
      const { property_id, room_type_id, parent_rate_plan_id: _parent, ...attributes } = row;
      return {
        type: "rate_plan",
        id: row.id,
        attributes: { ...attributes, children_fee: "0.00", infant_fee: "0.00" },
        relationships: {
          property: { data: { id: property_id, type: "property" } },
          room_type: { data: { id: room_type_id, type: "room_type" } },
        },
      };
    };
    const task = (kind: string, body: unknown, warnings: unknown[] = []) => {
      const taskId = id();
      tasks.set(taskId, { kind, body });
      return Response.json({
        data: [{ type: "task", id: taskId }],
        meta: warnings.length ? { message: "Success", warnings } : { message: "Success" },
      });
    };
    /** VAY-2679: what goes wrong with a new rate's batch of closed prices. */
    const trouble = {
      /** Nights Channex drops with a warning: once, or every time. */
      dropOnce: new Set<string>(),
      drop: new Set<string>(),
      /** Batches Channex takes but whose answer never arrives. */
      lose: 0,
      /** Batches Channex answers 429, taking nothing. */
      limit: 0,
      /** Batches Channex answers 200 with warnings but no task, taking nothing. */
      noTask: 0,
      /** VAY-2675: a rate's meals change Channex refuses (422, nothing changed). */
      refuseMeals: false,
      /** Meals changes Channex makes but whose answer never arrives; the next read of that rate then fails. */
      loseMeals: 0,
      unreadRates: 0,
    };
    const list = (rows: Row[], url: URL, view: (row: Row) => unknown) =>
      Response.json({
        data: rows
          .filter((row) => {
            const title = url.searchParams.get("filter[title]"),
              property = url.searchParams.get("filter[property_id]");
            return (!title || row.title === title) && (!property || row.property_id === property);
          })
          .map(view),
        meta: { total: rows.length, page: 1, limit: 100 },
      });
    const send = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const url = new URL(String(input)),
        [, kind, one] = /^\/api\/v1\/([a-z_]+)(?:\/([^/]+))?$/.exec(url.pathname) ?? [];
      const missing = () =>
        Response.json({ errors: { code: "resource_not_found" } }, { status: 404 });
      if (init?.method === "POST") {
        const body = JSON.parse(String(init.body)) as Record<string, Row>;
        posts.push({ path: url.pathname, body });
        if (kind === "properties") {
          const row = { ...body.property!, id: id() };
          properties.set(row.id, row);
          return Response.json(
            { data: { type: "property", id: row.id, attributes: row } },
            { status: 201 },
          );
        }
        if (kind === "room_types") {
          const row = { ...body.room_type!, id: id() };
          rooms.set(row.id, row);
          return Response.json({ data: room(row) }, { status: 201 });
        }
        if (kind === "rate_plans") {
          const sent = body.rate_plan!,
            rateId = id(),
            parent = rooms.get(sent.room_type_id as string);
          const options = sent.options as { occupancy: number; is_primary: boolean }[];
          // Channex refuses a rate for more adults than its room type takes.
          if (!parent || options.some((o) => o.occupancy > (parent.occ_adults as number)))
            return Response.json({ errors: { code: "validation_error" } }, { status: 422 });
          const row = {
            ...sent,
            id: rateId,
            options: options.map((option) => ({
              id: option.is_primary ? rateId : id(),
              occupancy: option.occupancy,
              is_primary: option.is_primary,
              rate: "0.00",
              inherit_rate: false,
              derived_option: option.is_primary ? null : { rate: [] },
            })),
          };
          rates.set(rateId, row);
          return Response.json({ data: rate(row) }, { status: 201 });
        }
        if (kind === "availability") {
          for (const value of body.values as unknown as Row[]) {
            if (!rooms.has(value.room_type_id as string)) return missing();
            eachNight(value, (night) =>
              of(availability, value.room_type_id as string).set(
                night,
                value.availability as number,
              ),
            );
          }
          return task("Property.UpdateAvailability", body);
        }
        if (kind === "restrictions") {
          const values = body.values as unknown as Row[];
          const closedBatch = values[0]?.date_from !== undefined && values[0]?.stop_sell === true;
          if (closedBatch && trouble.limit > 0) {
            trouble.limit -= 1;
            return Response.json(
              { errors: { code: "too_many_requests" } },
              { status: 429, headers: { "retry-after": "1" } },
            );
          }
          if (closedBatch && trouble.noTask > 0) {
            trouble.noTask -= 1;
            return Response.json({
              data: [],
              meta: { message: "Success", warnings: [{ warning: { rate: ["x"] } }] },
            });
          }
          const warnings: unknown[] = [];
          for (const value of values) {
            const {
              property_id: _p,
              rate_plan_id,
              date,
              date_from,
              date_to,
              rates: prices,
            } = value;
            const row = rates.get(rate_plan_id as string);
            if (!row) return missing();
            const limits = Object.fromEntries(
              Object.entries(value).filter(
                ([key]) =>
                  ![
                    "property_id",
                    "rate_plan_id",
                    "date",
                    "date_from",
                    "date_to",
                    "rates",
                  ].includes(key),
              ),
            );
            eachNight({ date, date_from, date_to }, (night) => {
              if (closedBatch && (trouble.drop.has(night) || trouble.dropOnce.delete(night))) {
                warnings.push({
                  ...value,
                  date_from: night,
                  date_to: night,
                  warning: { rate: ["x"] },
                });
                return;
              }
              for (const option of row.options as { id: string; occupancy: number }[]) {
                const price = (prices as { occupancy: number; rate: string }[] | undefined)?.find(
                  (entry) => entry.occupancy === option.occupancy,
                );
                const shown = of(nights, option.id);
                shown.set(night, {
                  ...shown.get(night),
                  ...limits,
                  ...(price ? { rate: price.rate } : {}),
                });
              }
            });
          }
          const answer = task("Property.UpdateRestrictions", body, warnings);
          if (closedBatch && trouble.lose > 0) {
            trouble.lose -= 1;
            throw new Error("Channex answer lost");
          }
          return answer;
        }
        throw new Error(`Unexpected Channex POST ${url.pathname}`);
      }
      // VAY-2675: a rate's meals, changed in place on the same rate.
      if (init?.method === "PUT" && kind === "rate_plans" && one) {
        const body = JSON.parse(String(init.body)) as Record<string, Row>;
        posts.push({ path: url.pathname, body });
        const row = rates.get(one);
        if (!row) return missing();
        if (trouble.refuseMeals)
          return Response.json({ errors: { code: "validation_error" } }, { status: 422 });
        Object.assign(row, body.rate_plan);
        if (trouble.loseMeals > 0) {
          trouble.loseMeals -= 1;
          trouble.unreadRates += 1;
          throw new Error("Channex answer lost");
        }
        return Response.json({ data: rate(row) });
      }
      if (init?.method && init.method !== "GET")
        throw new Error(`Unexpected Channex ${init.method} ${url.pathname}`);
      if (kind === "tasks") {
        const found = tasks.get(one!) as { kind: string; body: unknown } | undefined;
        return found
          ? Response.json({
              data: {
                type: "task",
                id: one,
                attributes: {
                  id: one,
                  task: found.kind,
                  payload: found.body,
                  success: true,
                  errors: [],
                  received_at: "2026-09-16T00:00:00.000001",
                  executed_at: "2026-09-16T00:00:00.000002",
                  finished_at: "2026-09-16T00:00:00.000003",
                },
              },
            })
          : missing();
      }
      if (kind === "properties") {
        const view = (row: Row) => ({
          type: "property",
          id: row.id,
          attributes: {
            ...row,
            settings: { ...(row.settings as Row), cut_off_time: null, cut_off_days: null },
          },
        });
        if (!one) return list([...properties.values()], url, view);
        const row = properties.get(one);
        return row ? Response.json({ data: view(row) }) : missing();
      }
      if (kind === "room_types") {
        if (!one) return list([...rooms.values()], url, room);
        const row = rooms.get(one);
        return row ? Response.json({ data: room(row) }) : missing();
      }
      if (kind === "rate_plans") {
        if (one === "options")
          return list([...rates.values()], url, (row) => ({
            type: "rate_plan",
            id: row.id,
            attributes: {
              id: row.id,
              property_id: row.property_id,
              room_type_id: row.room_type_id,
              parent_rate_plan_id: null,
              currency: row.currency,
              sell_mode: row.sell_mode,
              meal_type: row.meal_type,
            },
          }));
        const row = one ? rates.get(one) : undefined;
        if (row && trouble.unreadRates > 0) {
          trouble.unreadRates -= 1;
          return Response.json({ errors: { code: "internal_error" } }, { status: 500 });
        }
        return row ? Response.json({ data: rate(row) }) : missing();
      }
      if (kind === "availability") {
        const from = url.searchParams.get("filter[date][gte]")!,
          through = url.searchParams.get("filter[date][lte]")!;
        return Response.json({
          data: Object.fromEntries(
            [...rooms.keys()].map((roomId) => [
              roomId,
              Object.fromEntries(
                [...of(availability, roomId)].filter(
                  ([night]) => night >= from && night <= through,
                ),
              ),
            ]),
          ),
        });
      }
      if (kind === "restrictions") {
        const one = url.searchParams.get("filter[date]"),
          from = one ?? url.searchParams.get("filter[date][gte]")!,
          through = one ?? url.searchParams.get("filter[date][lte]")!,
          fields = url.searchParams.get("filter[restrictions]")!.split(","),
          only = url.searchParams.get("filter[rate_plan_id]");
        restrictionReads.push(one ? "night" : "range");
        const shown = (dates: Map<string, Row>) => {
          const out: Record<string, unknown> = {};
          // VAY-2679: a range read lists every night Channex has (here: every night set).
          for (let night = from; night <= through; night = nextNight(night))
            if (one || dates.has(night))
              out[night] = Object.fromEntries(
                Object.entries(dates.get(night) ?? {}).filter(([field]) => fields.includes(field)),
              );
          return out;
        };
        return Response.json({
          data: Object.fromEntries(
            [...nights]
              .filter(([key]) => !only || key === only)
              .map(([key, dates]) => [key, shown(dates)]),
          ),
        });
      }
      throw new Error(`Unexpected Channex GET ${url.pathname}`);
    };
    return { send, posts, rooms, rates, nights, availability, restrictionReads, trouble };
  }

  /** Published prices, as the PMS publishes them: one flexible offer, taxes included, paid at the
   * hotel or by bank transfer (the pilot's set-up), in IDR. */
  async function publishPrices(
    f: Fixture,
    capacity: { total: number; adults: number; children: number },
  ) {
    const { propertyId, organizationId, roomTypeId, actorUserId } = f,
      membershipId = randomUUID(),
      roleKey = `walk_${randomUUID()}`,
      scope = { actorUserId, organizationId, propertyId };
    await pool.query("UPDATE pms.room_types SET occupancy_limits=$2 WHERE id=$1", [
      roomTypeId,
      capacity,
    ]);
    await pool.query(
      `INSERT INTO pms.rooms(property_id,room_type_id,room_number,status)
       VALUES($1,$2,'1','available'),($1,$2,'2','available')`,
      [propertyId, roomTypeId],
    );
    await pool.query(
      "INSERT INTO pms.property_pricing_settings(property_id,currency) VALUES($1,'IDR')",
      [propertyId],
    );
    await pool.query(
      `INSERT INTO hotel_catalog.property_locations(property_id,timezone,country_code,city,street_address)
       VALUES($1,'Europe/Berlin','DE','Berlin','Teststrasse 1')`,
      [propertyId],
    );
    await pool.query(
      `INSERT INTO identity.organization_memberships(id,organization_id,user_id,role_key,property_access_mode,access_origin)
       VALUES($1,$2,$3,$4,'all','agency')`,
      [membershipId, organizationId, actorUserId, roleKey],
    );
    const permissions = ["pms.rooms_rates.read", "pms.rooms_rates.manage"];
    for (const permission of permissions)
      await pool.query(
        `INSERT INTO identity.role_permission_grants(organization_kind,role_key,permission_key)
         VALUES('hotel_group',$1,$2)`,
        [roleKey, permission],
      );
    await pool.query(
      `INSERT INTO identity.organization_resource_links(organization_id,product,resource_type,resource_id,relationship)
       VALUES($1,'hotel_catalog','property',$2,'owner'),($1,'pms','pms_property',$2,'owner')`,
      [organizationId, propertyId],
    );
    await pool.query(
      "INSERT INTO identity.product_entitlements(organization_id,product,entitlement_key) VALUES($1,'pms','property-management')",
      [organizationId],
    );
    const context = {
      actor: {
        internalUserId: actorUserId,
        email: "walk@example.test",
        status: "active",
        providerIdentity: { provider: "workos", providerUserId: "walk" },
      },
      selectedOrganization: { organizationId, kind: "hotel_group", status: "active" },
      membership: { membershipId, roleKey, status: "active", permissions, workosRoleSlugs: [] },
      linkedResources: [
        {
          product: "pms",
          resourceType: "pms_property",
          resourceId: propertyId,
          relationship: "owner",
          status: "active",
        },
      ],
      entitlements: [{ product: "pms", key: "property-management", status: "active" }],
      locale: "en",
      currency: "IDR",
      audit: { requestId: randomUUID(), source: "web", receivedAt: new Date().toISOString() },
    } as unknown as RequestContext;
    await pool.query(
      `INSERT INTO finance.payment_settings(property_id,payments_enabled,accepted_methods,default_currency)
       VALUES($1,true,'{pay_at_property,bank_transfer}','IDR')`,
      [propertyId],
    );
    await pool.query(
      `INSERT INTO finance.bank_transfer_destinations(property_id,revision,ciphertext,key_arn,account_last4)
       VALUES($1,1,$2,'key','3000')`,
      [propertyId, Buffer.alloc(40)],
    );
    const flex = await saveTerms(f, "flex");
    await publishRevision(f, context, capacity, 1, [{ terms: flex, nightlyMinor: "50000000" }]);
    return { context, flex };
  }

  type Offer = {
    terms: ReplacementOfferTerms;
    nightlyMinor: string;
    stopSell?: boolean;
    breakfast?: boolean;
    /** VAY-2698: switched off in the PMS. */
    sale?: "not_sold";
    /** VAY-2698: priced `percent` below another offer's price, as the PMS's Non-refundable rate. */
    linkedTo?: { parent: ReplacementOfferTerms; percent: number };
  };

  /** An offer's saved terms; its price comes with the next published revision. */
  async function saveTerms(f: Fixture, offerId: string) {
    const terms = {
      roomTypeId: f.roomTypeId,
      offerId,
      revision: randomUUID(),
      cancellation: { kind: "non_refundable" },
      payment: { kind: "full", acceptedMethods: ["pay_at_property", "bank_transfer"] },
    } as ReplacementOfferTerms;
    await pool.query(
      `INSERT INTO booking.pricing_v2_offer_terms(property_id,room_type_id,offer_id,revision,terms,request_id,request_hash,actor_user_id)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
      [
        f.propertyId,
        f.roomTypeId,
        offerId,
        terms.revision,
        terms,
        randomUUID(),
        "0".repeat(64),
        f.actorUserId,
      ],
    );
    await pool.query(
      "INSERT INTO booking.pricing_v2_offer_term_heads(property_id,room_type_id,offer_id,revision) VALUES($1,$2,$3,$4)",
      [f.propertyId, f.roomTypeId, offerId, terms.revision],
    );
    return terms;
  }

  /** Publishes the room's offers as one new revision, as the PMS does on save. */
  async function publishRevision(
    f: Fixture,
    context: RequestContext,
    capacity: { total: number; adults: number; children: number },
    revision: number,
    offers: readonly Offer[],
  ) {
    const { propertyId, organizationId, roomTypeId, actorUserId } = f,
      scope = { actorUserId, organizationId, propertyId };
    const client = await pool.connect();
    let sources, finance;
    try {
      await client.query("BEGIN");
      sources = {
        room: (await lockPmsReplacementPricingRoomSource(client, propertyId))!,
        terms: (await lockBookingPricingTermsSource(client, propertyId))!,
        finance: (await lockFinanceReplacementPricingSource(client, propertyId))!,
      };
      finance = await lockFinanceReplacementPricingReadiness(client, {
        propertyId,
        currency: "IDR",
        pricingRevision: revision,
        terms: offers.map(({ terms }) => terms),
      });
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
    if (finance.kind !== "ready")
      throw new Error(`Finance is not ready: ${JSON.stringify(finance)}`);
    const rules = {
      minArrivalNights: 1,
      maxStayNights: null,
      closedToArrival: false,
      closedToDeparture: false,
      stopSell: false,
    };
    const configuration = {
      version: "pricing.v2",
      propertyId,
      roomTypeId,
      revision,
      currency: "IDR",
      capacity,
      children: {
        adultFromAge: 18,
        bands: [{ fromAge: 0, throughAge: 17, nightlyMinor: "0", countsTowardCapacity: true }],
      },
      offers: offers.map(({ terms, nightlyMinor, stopSell, breakfast, sale, linkedTo }) => ({
        id: terms.offerId,
        termsRevision: terms.revision,
        ...(sale ? { sale } : {}),
        meal: {
          kind: breakfast ? "breakfast" : "room_only",
          charge: { kind: "room", amountMinor: "0" },
        },
        price: linkedTo
          ? {
              kind: "linked",
              parentId: linkedTo.parent.offerId,
              adjustment: { kind: "percentage", basisPoints: -linkedTo.percent * 100 },
              dateOverrides: [],
            }
          : {
              kind: "independent",
              calendar: {
                base: { mode: "flat", amountMinor: nightlyMinor },
                months: [],
                seasons: [],
                weekdays: [],
                dates: [],
              },
            },
        restrictions: linkedTo
          ? { kind: "inherit" }
          : {
              kind: "own",
              rules: { ...rules, stopSell: stopSell ?? false },
              seasons: [],
              dates: [],
            },
      })),
    };
    const snapshot = {
        currency: "IDR",
        ownerReferences: { finance: finance.evidenceId },
        rooms: [configuration],
      } as unknown as Parameters<typeof replacementChargeFingerprint>[1],
      draftId = randomUUID();
    if (revision === 1)
      await pool.query("INSERT INTO pms.pricing_v2_heads(property_id) VALUES($1)", [propertyId]);
    await pool.query(
      `INSERT INTO pms.pricing_v2_drafts(property_id,draft_id,draft_revision,base_revision,source_revisions,snapshot,actor_user_id)
       VALUES($1,$2,1,$6,$3,$4,$5)`,
      [propertyId, draftId, sources, snapshot, actorUserId, revision - 1],
    );
    const charges = await createReplacementChargeDeclarationStore(pool).confirm(context, scope, {
      draftId,
      expectedDraftRevision: 1,
      claimedFingerprint: replacementChargeFingerprint(propertyId, snapshot, sources)!,
      declaration: "all_mandatory_charges_included",
      requestId: randomUUID(),
    });
    const publish = await pool.connect();
    try {
      await publish.query("BEGIN");
      await publish.query(
        `INSERT INTO pms.pricing_v2_revisions(property_id,revision,currency,source_revisions,owner_references,request_id,request_hash,actor_user_id,room_count)
         VALUES($1,$7,'IDR',$2,$3,$4,$5,$6,1)`,
        [
          propertyId,
          sources,
          { ...snapshot.ownerReferences, charges: charges.id },
          randomUUID(),
          "a".repeat(64),
          actorUserId,
          revision,
        ],
      );
      await publish.query(
        "INSERT INTO pms.pricing_v2_rooms(property_id,revision,room_type_id,currency,configuration) VALUES($1,$4,$2,'IDR',$3)",
        [propertyId, roomTypeId, configuration, revision],
      );
      await publish.query("UPDATE pms.pricing_v2_heads SET revision=$2 WHERE property_id=$1", [
        propertyId,
        revision,
      ]);
      await publish.query("COMMIT");
    } finally {
      await publish.query("ROLLBACK");
      publish.release();
    }
  }

  it.each([
    // The pilot's room: a child takes an adult's place, so Channex has no bed for a child only.
    ["2 guests, one of them maybe a child", { total: 2, adults: 2, children: 1 }, 0, true, null],
    ["a bed only a child can take", { total: 3, adults: 2, children: 1 }, 1, true, null],
    // VAY-2679: PMS_CHANNEX_SELF_SERVE_BATCH=false, one night per POST.
    ["adults only, not in batches", { total: 2, adults: 2, children: 0 }, 0, false, null],
    // VAY-2684: a guest books while the new rate's closed nights are going out, or right before it opens.
    ["a booking during the upload", { total: 2, adults: 2, children: 0 }, 0, true, "upload"],
    ["a booking before the rate opens", { total: 2, adults: 2, children: 0 }, 0, true, "opening"],
    ["a booking in the last second", { total: 2, adults: 2, children: 0 }, 0, true, "activation"],
    // VAY-2685: the hotel stops selling its live rate while a second rate's closed nights go out.
    [
      "a stop-sell next to a second rate",
      { total: 2, adults: 2, children: 0 },
      0,
      true,
      "a stop-sell",
    ],
    // VAY-2694: the hotel changes the meals of its live rate, and later changes them back.
    ["changed meals", { total: 2, adults: 2, children: 0 }, 0, true, "changed meals"],
    // VAY-2698: the hotel switches rates off in the PMS, and its live rate on again.
    ["a rate switched off and on", { total: 2, adults: 2, children: 0 }, 0, true, "switched off"],
    // VAY-2675: with PMS_CHANNEX_OFFER_AUTO_UPDATE on, the live rate gets the new meals in place.
    ["meals changed in place", { total: 2, adults: 2, children: 0 }, 0, true, "meals in place"],
    [
      "a meals change Channex refuses",
      { total: 2, adults: 2, children: 0 },
      0,
      true,
      "meals refused",
    ],
    [
      "a lost answer to a meals change",
      { total: 2, adults: 2, children: 0 },
      0,
      true,
      "meals lost",
    ],
    [
      "meals changed on a rate switched off",
      { total: 2, adults: 2, children: 0 },
      0,
      true,
      "meals off",
    ],
    [
      "meals changed back after a change's answer was lost",
      { total: 2, adults: 2, children: 0 },
      0,
      true,
      "meals reverted",
    ],
    [
      "meals changed back before the change was sent",
      { total: 2, adults: 2, children: 0 },
      0,
      true,
      "meals withdrawn",
    ],
    [
      "the meals switch turned off while a change waits",
      { total: 2, adults: 2, children: 0 },
      0,
      true,
      "meals switched off",
    ],
    // VAY-2679: what can go wrong with a batch of closed prices.
    ["a closed night Channex drops once", { total: 2, adults: 2, children: 0 }, 0, true, "dropped"],
    ["a closed night Channex refuses", { total: 2, adults: 2, children: 0 }, 0, true, "refused"],
    ["a lost answer to a batch", { total: 2, adults: 2, children: 0 }, 0, true, "lost"],
    ["a batch answered 429", { total: 2, adults: 2, children: 0 }, 0, true, "429"],
    ["a rate half sent night by night", { total: 2, adults: 2, children: 0 }, 0, true, "half"],
    [
      "midnight passing while a batch is open",
      { total: 2, adults: 2, children: 0 },
      0,
      true,
      "midnight",
    ],
    [
      "a batch Channex never answers usably",
      { total: 2, adults: 2, children: 0 },
      0,
      true,
      "unanswered",
    ],
  ] as const)(
    "creates, opens and sends a room with %s, each step using the last one's result",
    async (_room, capacity, childPlaces, batchSelfServe, booking) => {
      // The walk lists its nights from the hotel's (Berlin) today once, and the worker reads today
      // again at each step. A walk that crosses Berlin midnight loses its first night halfway, so
      // one that would start within 90 s of midnight waits until just after it.
      const toMidnight = Number(
        (
          await pool.query<{ ms: string }>(
            `SELECT (extract(epoch FROM date_trunc('day',clock_timestamp() AT TIME ZONE 'Europe/Berlin')
               + interval '1 day' - (clock_timestamp() AT TIME ZONE 'Europe/Berlin')) * 1000)::bigint::text AS ms`,
          )
        ).rows[0]!.ms,
      );
      if (toMidnight < 90_000)
        await new Promise((resolve) => setTimeout(resolve, toMidnight + 1_000));
      const admin = await pool.connect();
      let f: Fixture;
      try {
        f = await createFixture(admin, repositories, [2]);
      } finally {
        admin.release();
      }
      const { propertyId, roomTypeId } = f;
      const { context, flex } = await publishPrices(f, capacity);
      const days = (
        await pool.query<{ day: string }>(
          `SELECT ((clock_timestamp() AT TIME ZONE 'Europe/Berlin')::date + n)::text AS day
         FROM generate_series(0,$1::int) n ORDER BY n`,
          [Math.min(horizon.daysAhead, 365)],
        )
      ).rows.map(({ day }) => day);
      await f.repository.materializeInventory(
        materializationCommand(f, "vay-2656-walk", 1, days[0]!, days.at(-1)!),
      );
      const channex = standInChannex();
      const sends = () =>
        channex.posts
          .filter(({ path }) => /availability|restrictions/.test(path))
          .map(({ path, body }) => {
            const [value] = body.values as unknown as Record<string, unknown>[];
            return path.endsWith("availability")
              ? `rooms ${value!.date_from}..${value!.date_to}: ${value!.availability}`
              : `prices ${value!.date ?? `${value!.date_from}..${value!.date_to}`}`;
          });
      const secondRate = booking === "a stop-sell";
      const trouble =
        booking === "dropped" ||
        booking === "refused" ||
        booking === "lost" ||
        booking === "429" ||
        booking === "half" ||
        booking === "midnight" ||
        booking === "unanswered"
          ? booking
          : null;
      const guest = booking === "upload" || booking === "opening" || booking === "activation";
      // VAY-2679: "half" sends the first two closed nights one by one, then switches batches on. The
      // cases about what goes between two closed nights keep one night per request: a batch takes all
      // of this walk's nights at once, so there would be no "between".
      let batchClosed = batchSelfServe && trouble !== "half" && !guest && !secondRate;
      let stopSelling: (() => Promise<void>) | null = null;
      // The guest takes a room for the third night at the named moment, once.
      const changedMeals = booking === "changed meals";
      const switchedOff = booking === "switched off";
      const mealsInPlace =
        booking === "meals in place" ||
        booking === "meals refused" ||
        booking === "meals lost" ||
        booking === "meals off" ||
        booking === "meals reverted" ||
        booking === "meals withdrawn" ||
        booking === "meals switched off";
      // PMS_CHANNEX_OFFER_AUTO_UPDATE for this hotel; "meals switched off" turns it off midway.
      let mealsSwitch = mealsInPlace;
      let booked = !guest;
      await publishBookingPage(pool, propertyId);
      const bookAfter = async (
        moment: "upload" | "opening" | "activation",
        closedNights: number,
      ) => {
        if (booked || booking !== moment) return;
        if (sends().filter((sent) => sent.startsWith("prices")).length !== closedNights) return;
        booked = true;
        await holdRoom(pool, f, days[2]!, days[3]!);
      };
      const read = async (path: string) => {
        const response = await channex.send(new URL(path, "https://staging.channex.io"));
        if (!response.ok) throw new Error(`channex_read_${response.status}`);
        return response.json();
      };
      const setup = createChannexSelfServeSetup({
        pool,
        readiness: { read: async () => ({ ready: true }) as never },
        pilotIds: () => [propertyId],
        channexGet: read,
        ownershipChanged: async () => undefined,
      });

      const role = CHANNEX_MANAGEMENT_WORKER_ROLE;
      const admitted = [
        ["platform.channex_management_worker_operations", ["enable"]],
        ["platform.channex_management_worker_claimed_operations", ["provision", "sync_ari"]],
      ] as const;
      const added: [string, string][] = [];
      const login = new URL(TEST_DATABASE_URL!);
      login.username = role;
      login.password = "fixture";
      const worker = new pg.Pool({ connectionString: login.toString(), max: 4 });
      // VAY-2679: the price steps' clock; after midnight it runs a day ahead of the hotel's.
      let pastMidnight = false;
      const prices = new Proxy(worker, {
        get: (target, key) => {
          if (key !== "connect") {
            const value = Reflect.get(target, key, target) as unknown;
            return typeof value === "function" ? value.bind(target) : value;
          }
          return async () => {
            const client = await target.connect();
            return new Proxy(client, {
              get: (inner, field) => {
                const value = Reflect.get(inner, field, inner) as unknown;
                if (field !== "query")
                  return typeof value === "function" ? value.bind(inner) : value;
                return async (text: string, values?: unknown[]) => {
                  const result = await inner.query(text, values);
                  if (pastMidnight && text === "SELECT clock_timestamp() AS now")
                    for (const row of result.rows as { now: Date }[])
                      row.now = new Date(row.now.getTime() + 86_400_000);
                  return result;
                };
              },
            });
          };
        },
      });
      const inventory = f.workerRepository(login.toString());
      const plans = createPgChannexManagementPlanPort({
        connectionString: login.toString(),
        roomTypeProvisioning: true,
        bookingRevisionHandoff: async () => undefined,
      });
      const cleanUpFailures: unknown[] = [];
      try {
        await pool.query(
          `CREATE ROLE ${role} LOGIN PASSWORD 'fixture' NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`,
        );
        await pool.query(
          `GRANT USAGE ON SCHEMA platform,pms,identity,hotel_catalog,booking,finance TO ${role}`,
        );
        for (const [table, grants] of Object.entries(channexManagementWorkerPrivileges))
          for (const [kind, columns] of Object.entries(grants))
            await pool.query(
              `GRANT ${kind}${columns === true ? "" : `(${columns.join(",")})`} ON ${table} TO ${role}`,
            );
        await pool.query(
          `GRANT SELECT ON platform.channex_management_worker_claimed_operations TO ${role}`,
        );
        // Production's admitted operations: enable for a hotel not connected yet, the rest for the
        // hotels with an active claim. Only rows this test added are removed again.
        for (const [table, operations] of admitted)
          for (const operation of operations) {
            const row = await pool.query(
              `INSERT INTO ${table}(operation_type) VALUES($1) ON CONFLICT DO NOTHING`,
              [operation],
            );
            if (row.rowCount) added.push([table, operation]);
          }
        const store = createPgPmsChannexManagementWorkerStore({
          connectionString: login.toString(),
          // The production claim query, limited to this hotel: other suites' jobs stay where they are.
          pool: {
            connect: async () => {
              const client = await worker.connect();
              return {
                release: client.release.bind(client),
                query: (text: string, values?: unknown[]) =>
                  client.query(
                    text.includes('max_attempts AS "maxAttempts"')
                      ? text.replace(
                          "WHERE queue_name = $1",
                          `WHERE property_id='${propertyId}'::uuid AND queue_name = $1`,
                        )
                      : text,
                    values,
                  ),
              };
            },
            end: async () => {},
          },
          targetState: createPmsChannexManagementTargetState(),
          ariSyncMutating: true,
          claimedOwnedPropertyIds: [propertyId],
          claimedEnableJobs: true,
          selfServeProvisioning: true,
        });
        let walkNow = Date.now();
        const walkClock = {
          now: () => walkNow,
          sleep: async (ms: number) => void (walkNow += ms),
        };
        // As server.ts wires it under the claimed scope.
        const provider = createChannexManagementProvider({
          apiBaseUrl: "https://staging.channex.io",
          apiKey: "synthetic",
          canSyncAri: true,
          fetch: (async (url, init) => {
            const answer = await channex.send(url, init);
            await bookAfter("upload", 2);
            await stopSelling?.();
            if (
              trouble === "midnight" &&
              sends().filter((sent) => sent.startsWith("prices")).length === 1
            )
              pastMidnight = true;
            if (
              trouble === "half" &&
              sends().filter((sent) => sent.startsWith("prices")).length === 2
            )
              batchClosed = true;
            return answer;
          }) as typeof fetch,
          // As many nights per turn as production sends, without its waits; waiting for Channex's
          // limit of price requests (VAY-2685) passes on this clock only.
          uploadPacing: { maxSends: 15, settleMs: 0, spacingMs: 0, ...walkClock },
          availabilityPacing: { maxSends: 15, settleMs: 0, spacingMs: 0, ...walkClock },
          plans,
          dispatchClosedUpload: (lease, ports) =>
            dispatchNextChannexClosedUpload(prices, lease, ports, {
              batchSelfServe: batchClosed,
            }),
          // Free rooms went out before this step; every closed night is done when the rate opens.
          advancePublishedOffers: async (lease, ports) => {
            await bookAfter("opening", days.length);
            return advancePublishedChannexOfferCreates(prices, lease, ports, {
              mealsUpdate: async () => mealsSwitch,
            });
          },
          freeRoomsFirst: (id) =>
            channexFreeRoomsFirst(worker, id, { mode: "self_serve", listedPropertyIds: [] }),
          reconcileClosedUploads: (lease, get) =>
            reconcilePendingChannexUploads(prices, lease, get),
          reconcileRoomAvailability: async (lease, get) => {
            const batch = await reconcilePendingChannexRoomAvailabilityBatch(worker, lease, get);
            return batch.kind === "pending_availability_reconciled"
              ? reconcilePendingChannexRoomAvailability(worker, inventory, lease, get)
              : batch;
          },
          prepareRoomAvailability: (lease, get) =>
            prepareNextChannexRoomAvailabilityDispatch(worker, inventory, lease, get, undefined, {
              batchSelfServe,
            }),
          // The fresh free-room pass is done: a room taken now is one Channex doesn't have yet.
          activatePublishedOffers: async (lease, options) => {
            await bookAfter("activation", days.length);
            return activatePublishedChannexOffers(prices, lease, options);
          },
          reconcileOfferDeliveries: (lease, get) =>
            reconcilePendingChannexOfferAriDeliveries(worker, lease, get),
          prepareOfferDelivery: (lease, options) =>
            prepareNextChannexOfferAriDelivery(worker, lease, {
              ...options,
              changedOffers: "close",
              mealsUpdate: async () => mealsSwitch,
            }),
        });
        const schedule = createPgChannexAriSchedule(TEST_DATABASE_URL!, {
          propertyIds: [propertyId],
        });
        const state = async () =>
          (
            await pool.query(
              `SELECT step,status,failure_code AS "failureCode",progress FROM pms.channex_self_serve_setups WHERE property_id=$1`,
              [propertyId],
            )
          ).rows[0];
        const failures = async () =>
          (
            await pool.query(
              `SELECT job.job_type AS job,attempt.attempt_number AS attempt,attempt.error_message AS error
             FROM platform.job_attempts attempt JOIN platform.jobs job ON job.id=attempt.job_id
             WHERE job.property_id=$1 AND attempt.error_message IS NOT NULL ORDER BY attempt.started_at`,
              [propertyId],
            )
          ).rows;
        if (trouble === "dropped") channex.trouble.dropOnce.add(days[1]!);
        if (trouble === "refused") channex.trouble.drop.add(days[1]!);
        if (trouble === "lost") channex.trouble.lose = 1;
        if (trouble === "429") channex.trouble.limit = 1;
        if (trouble === "unanswered") channex.trouble.noTask = 4;
        const workerTurn = async () => {
          // A send's answer settles after 10 s; the walk doesn't wait for it.
          if (trouble) await ageClosedReceipts(pool, propertyId);
          await schedule.enqueue();
          await pool.query(
            `UPDATE platform.jobs SET run_after=now()
             WHERE property_id=$1 AND queue_name='pms.channex.management' AND status='pending'`,
            [propertyId],
          );
          return runPmsChannexManagementWorkerOnce({ store, provider, workerId: "walk" });
        };
        const steps: string[] = [];
        try {
          expect(await setup.start(context, propertyId)).toMatchObject({ ok: true });
          const walk = async () => {
            for (let turn = 0; turn < 120; turn += 1) {
              await setup.advance(propertyId);
              const now = await state();
              if (steps.at(-1) !== now.step) steps.push(now.step);
              if (now.status !== "running") break;
              await workerTurn();
            }
          };
          if (trouble === "midnight") {
            // The batch goes out before midnight and is read back after it. Its first night has passed:
            // it proves nothing, is never sent again, and doesn't hold the rate back.
            const target = async () =>
              (
                await pool.query(
                  `SELECT t.active_version IS NOT NULL AS active,
                     v.readback_evidence->'initialAri' AS ari,a.state,
                     a.reconciliation_evidence->'passed' AS passed,
                     a.reconciliation_evidence->'unconfirmed' AS unconfirmed
                   FROM pms.channex_offer_targets t
                   JOIN pms.channex_offer_ari_attempts a ON a.target_id=t.id
                   LEFT JOIN pms.channex_offer_target_versions v
                     ON v.target_id=t.id AND v.version=t.active_version
                   WHERE t.property_id=$1`,
                  [propertyId],
                )
              ).rows;
            for (let turn = 0; turn < 60 && !(await target())[0]?.active; turn += 1) {
              await setup.advance(propertyId);
              await workerTurn();
            }
            expect(await target()).toEqual([
              {
                active: true,
                state: "reconciled",
                passed: [days[0]],
                unconfirmed: [],
                ari: {
                  from: days[1],
                  through: days.at(-1),
                  dayCount: days.length - 1,
                  completionBasis: "verified_closed_readback",
                },
              },
            ]);
            expect(await failures()).toEqual([]);
            return;
          }
          await walk();
          if (trouble === "unanswered") {
            // Released three times in this job, the fourth stays: the job stops. Retry is a new job,
            // which tries again (before, such a night stayed stuck until it had passed).
            expect(await state()).toMatchObject({ status: "stopped" });
            expect((await failures()).at(-1)?.error).toBe(
              "Saved Channex uploads still require reconciliation.",
            );
            expect(await setup.retry(context, propertyId)).toMatchObject({ ok: true });
            await walk();
          }
          if (trouble === "refused") {
            // Three batches of this job sent the night and Channex never took it: the job stops and
            // names it, and the set-up stops. Once the cause is repaired, Retry sends it again.
            expect(await state()).toMatchObject({ status: "stopped" });
            expect((await failures()).at(-1)?.error).toBe(
              `Initial Channex preparation does not complete full sync (initial_night_refused ${days[1]}).`,
            );
            channex.trouble.drop.clear();
            expect(await setup.retry(context, propertyId)).toMatchObject({ ok: true });
            await walk();
          }
          if (changedMeals) {
            // VAY-2694: Channex keeps the live rate, closed for every night, and the hotel's page says
            // why; a rate the hotel adds at the same time is still created and activated (it stays closed
            // until someone opens its sales). With the old meals back the live rate opens again by itself.
            expect(await state()).toMatchObject({ status: "done" });
            const early = await saveTerms(f, "early"),
              [liveRate] = channex.rates.keys(),
              before = channex.posts.length;
            const syncAll = async () => {
              for (let turn = 0, idle = 0; turn < 120 && idle < 2; turn += 1)
                idle = (await workerTurn()).outcome === "idle" ? idle + 1 : 0;
            };
            const syncStatus = async () =>
              (
                await pool.query(
                  `SELECT status,last_error_code AS code,last_error_message AS reasons
                   FROM pms.channel_sync_status WHERE property_id=$1 AND sync_domain='ari'`,
                  [propertyId],
                )
              ).rows;
            await publishRevision(f, context, capacity, 2, [
              { terms: flex, nightlyMinor: "60000000", breakfast: true },
              { terms: early, nightlyMinor: "40000000" },
            ]);
            await syncAll();
            const rates = [...channex.rates.keys()];
            expect(rates).toHaveLength(2);
            expect(rates[0]).toBe(liveRate);
            const newRate = rates[1]!;
            for (const day of days) {
              expect(channex.nights.get(liveRate!)?.get(day)).toMatchObject({
                rate: "500000.00",
                stop_sell: true,
              });
              expect(channex.nights.get(newRate)?.get(day)).toMatchObject({
                rate: "400000.00",
                stop_sell: true,
              });
            }
            // The changed live rate doesn't hold the new one's activation.
            expect(
              (
                await pool.query(
                  `SELECT offer_id AS "offerId",active_version IS NOT NULL AS active,sales_state AS sales
                   FROM pms.channex_offer_targets WHERE property_id=$1 ORDER BY offer_id`,
                  [propertyId],
                )
              ).rows,
            ).toEqual([
              { offerId: "early", active: true, sales: "closed" },
              { offerId: flex.offerId, active: true, sales: "open" },
            ]);
            expect(await syncStatus()).toEqual([
              {
                status: "degraded",
                code: "offer_targets_skipped",
                reasons: expect.stringContaining("offer_closed_meals_changed"),
              },
            ]);
            // The hourly pricing check's email names it.
            const named = async () =>
              (await readChannexOfferSyncProblems(pool)).filter(
                (row) => row.propertyId === propertyId,
              );
            expect(await named()).toEqual([
              {
                propertyId,
                reasons: expect.stringContaining("offer_closed_meals_changed"),
                failed: false,
              },
            ]);
            await publishRevision(f, context, capacity, 3, [
              { terms: flex, nightlyMinor: "60000000" },
              { terms: early, nightlyMinor: "40000000" },
            ]);
            await syncAll();
            for (const day of days)
              expect(channex.nights.get(liveRate!)?.get(day)).toMatchObject({
                rate: "600000.00",
                stop_sell: false,
              });
            expect(await syncStatus()).toMatchObject([{ status: "ok" }]);
            expect(await named()).toEqual([]);
            // Besides prices and closed nights, only the added rate was created: the live rate was
            // never replaced or changed (with the switch off, no PUT; the stand-in takes no DELETE).
            const sent = channex.posts.slice(before).map(({ path }) => path);
            expect([...new Set(sent)].sort()).toEqual([
              "/api/v1/rate_plans",
              "/api/v1/restrictions",
            ]);
            expect(sent.filter((path) => path === "/api/v1/rate_plans")).toHaveLength(1);
            expect(channex.rates.size).toBe(2);
            expect(await failures()).toEqual([]);
            return;
          }
          if (switchedOff) {
            // VAY-2698: the hotel is live. A rate it adds switched off never reaches Channex. Then it
            // switches its live rate off: Channex closes it on every night, and the rate priced from it
            // keeps that price. On again, the live rate opens by itself. Nothing is reported: the hotel
            // chose it.
            expect(await state()).toMatchObject({ status: "done" });
            const early = await saveTerms(f, "early"),
              [liveRate] = channex.rates.keys(),
              before = channex.posts.length,
              linkedTo = { parent: flex, percent: 10 };
            const syncAll = async () => {
              for (let turn = 0, idle = 0; turn < 120 && idle < 2; turn += 1)
                idle = (await workerTurn()).outcome === "idle" ? idle + 1 : 0;
            };
            const syncStatus = async () =>
              (
                await pool.query(
                  `SELECT status FROM pms.channel_sync_status WHERE property_id=$1 AND sync_domain='ari'`,
                  [propertyId],
                )
              ).rows;
            const reported = async () =>
              (await readChannexOfferSyncProblems(pool)).filter(
                (row) => row.propertyId === propertyId,
              );
            const nights = (rate: string) => days.map((day) => channex.nights.get(rate)?.get(day));
            await publishRevision(f, context, capacity, 2, [
              { terms: flex, nightlyMinor: "60000000" },
              { terms: early, nightlyMinor: "0", linkedTo, sale: "not_sold" },
            ]);
            await syncAll();
            expect(channex.rates.size).toBe(1);
            for (const night of nights(liveRate!))
              expect(night).toMatchObject({ rate: "600000.00", stop_sell: false });
            await publishRevision(f, context, capacity, 3, [
              { terms: flex, nightlyMinor: "60000000", sale: "not_sold" },
              { terms: early, nightlyMinor: "0", linkedTo },
            ]);
            await syncAll();
            const rates = [...channex.rates.keys()];
            expect(rates).toHaveLength(2);
            expect(rates[0]).toBe(liveRate);
            for (const night of nights(liveRate!)) expect(night).toMatchObject({ stop_sell: true });
            // The added rate opens only when someone opens its sales; its price comes from the off one.
            for (const night of nights(rates[1]!))
              expect(night).toMatchObject({ rate: "540000.00", stop_sell: true });
            expect(
              (
                await pool.query(
                  `SELECT offer_id AS "offerId",active_version IS NOT NULL AS active,sales_state AS sales
                   FROM pms.channex_offer_targets WHERE property_id=$1 ORDER BY offer_id`,
                  [propertyId],
                )
              ).rows,
            ).toEqual([
              { offerId: "early", active: true, sales: "closed" },
              { offerId: flex.offerId, active: true, sales: "open" },
            ]);
            expect(await syncStatus()).toMatchObject([{ status: "ok" }]);
            expect(await reported()).toEqual([]);
            await publishRevision(f, context, capacity, 4, [
              { terms: flex, nightlyMinor: "60000000" },
              { terms: early, nightlyMinor: "0", linkedTo },
            ]);
            await syncAll();
            for (const night of nights(liveRate!))
              expect(night).toMatchObject({ rate: "600000.00", stop_sell: false });
            expect(await syncStatus()).toMatchObject([{ status: "ok" }]);
            expect(await reported()).toEqual([]);
            // Only the rate switched on was created; the live one was never replaced.
            const sent = channex.posts.slice(before).map(({ path }) => path);
            expect(sent.filter((path) => path === "/api/v1/rate_plans")).toHaveLength(1);
            expect(channex.rates.size).toBe(2);
            expect(await failures()).toEqual([]);
            return;
          }
          if (mealsInPlace) {
            // VAY-2675: the live rate is first closed on every night; once Channex has that, its meals change on
            // the same rate, it is read back, and each night opens with its new price. Its sales stay as they were.
            expect(await state()).toMatchObject({ status: "done" });
            const [liveRate] = channex.rates.keys(),
              before = channex.posts.length;
            const live = async () =>
              (
                await pool.query<{ sales: string; version: string }>(
                  `SELECT sales_state AS sales,active_version::text AS version
                   FROM pms.channex_offer_targets WHERE property_id=$1`,
                  [propertyId],
                )
              ).rows;
            const [first] = await live();
            expect(first).toMatchObject({ sales: "open" });
            const syncAll = async () => {
              for (let turn = 0, idle = 0; turn < 120 && idle < 2; turn += 1)
                idle = (await workerTurn()).outcome === "idle" ? idle + 1 : 0;
            };
            const syncStatus = async () =>
              (
                await pool.query(
                  `SELECT status,last_error_code AS code,last_error_message AS reasons
                   FROM pms.channel_sync_status WHERE property_id=$1 AND sync_domain='ari'`,
                  [propertyId],
                )
              ).rows;
            const named = async () =>
              (await readChannexOfferSyncProblems(pool)).filter(
                (row) => row.propertyId === propertyId,
              );
            const sent = () =>
              channex.posts
                .slice(before)
                .map(({ path, body }) =>
                  path === "/api/v1/restrictions"
                    ? (body.values as unknown as Record<string, unknown>[]).every(
                        (value) => value.stop_sell === true,
                      )
                      ? "closed"
                      : "open"
                    : `${path === `/api/v1/rate_plans/${liveRate}` ? "PUT" : path} ${JSON.stringify(body)}`,
                );
            const put = 'PUT {"rate_plan":{"meal_type":"breakfast"}}';
            if (booking === "meals off") {
              // The hotel switches the live rate's offer off in the PMS and changes its meals; another offer sells.
              // A rate that sells nowhere gets no meals update: it stays closed with the meals it has.
              const early = await saveTerms(f, "early");
              await publishRevision(f, context, capacity, 2, [
                { terms: flex, nightlyMinor: "60000000", breakfast: true, sale: "not_sold" },
                { terms: early, nightlyMinor: "40000000" },
              ]);
              await syncAll();
              expect(sent().filter((entry) => entry.startsWith("PUT"))).toEqual([]);
              expect(channex.rates.get(liveRate!)?.meal_type).toBe("room_only");
              for (const day of days)
                expect(channex.nights.get(liveRate!)?.get(day)).toMatchObject({ stop_sell: true });
              expect(
                await pool.query(
                  `SELECT 1 FROM pms.channex_offer_target_intents i JOIN pms.channex_offer_targets t
                     ON t.id=i.target_id WHERE t.property_id=$1 AND i.proposal->>'kind'='meals_update'`,
                  [propertyId],
                ),
              ).toMatchObject({ rowCount: 0 });
              const flexTarget = await pool.query<{ version: string }>(
                `SELECT active_version::text AS version FROM pms.channex_offer_targets
                 WHERE property_id=$1 AND offer_id=$2`,
                [propertyId, flex.offerId],
              );
              expect(flexTarget.rows).toEqual([{ version: first!.version }]);
              // Plainly closed, never "being updated": nothing will update it.
              expect(JSON.stringify(await syncStatus())).not.toContain("offer_meals_updating");
              return;
            }
            if (booking === "meals switched off") {
              // The switch goes off (the rollback lever) while a change waits for Channex to answer a read. The
              // change ends without touching Channex, and the rate stays plainly closed, named in the email.
              channex.trouble.unreadRates = 1000;
              await publishRevision(f, context, capacity, 2, [
                { terms: flex, nightlyMinor: "60000000", breakfast: true },
              ]);
              const waiting = async () =>
                (
                  await pool.query(
                    `SELECT 1 FROM pms.channex_offer_target_intents i
                     JOIN pms.channex_offer_targets t ON t.id=i.target_id
                     WHERE t.property_id=$1 AND i.status='pending' AND i.proposal->>'kind'='meals_update'`,
                    [propertyId],
                  )
                ).rowCount;
              for (let turn = 0; turn < 60 && !(await waiting()); turn += 1) await workerTurn();
              expect(await waiting()).toBe(1);
              mealsSwitch = false;
              channex.trouble.unreadRates = 0;
              await syncAll();
              expect(await waiting()).toBe(0);
              expect(sent().filter((entry) => entry.startsWith("PUT"))).toEqual([]);
              expect(
                (
                  await pool.query(
                    `SELECT i.result_evidence->>'failure' AS failure
                     FROM pms.channex_offer_target_intents i
                     JOIN pms.channex_offer_targets t ON t.id=i.target_id
                     WHERE t.property_id=$1 AND i.proposal->>'kind'='meals_update'`,
                    [propertyId],
                  )
                ).rows,
              ).toEqual([{ failure: "switched_off" }]);
              expect(channex.rates.get(liveRate!)?.meal_type).toBe("room_only");
              for (const day of days)
                expect(channex.nights.get(liveRate!)?.get(day)).toMatchObject({ stop_sell: true });
              expect(await named()).toEqual([
                {
                  propertyId,
                  reasons: expect.stringContaining("offer_update_failed_switched_off"),
                  failed: false,
                },
              ]);
              return;
            }
            if (booking === "meals reverted" || booking === "meals withdrawn") {
              // Staff change the meals back while the change is open: after it was sent and its answer was lost
              // (reverted), or before it was sent, while Channex couldn't be read (withdrawn). The rate never
              // opens on meals the prices don't ask for.
              if (booking === "meals reverted") channex.trouble.loseMeals = 1;
              else channex.trouble.unreadRates = 1000;
              await publishRevision(f, context, capacity, 2, [
                { terms: flex, nightlyMinor: "60000000", breakfast: true },
              ]);
              const open = async () =>
                (
                  await pool.query<{ sent: boolean | null }>(
                    `SELECT (i.result_evidence->'sent')='true'::jsonb AS sent
                     FROM pms.channex_offer_target_intents i
                     JOIN pms.channex_offer_targets t ON t.id=i.target_id
                     WHERE t.property_id=$1 AND i.status='pending' AND i.proposal->>'kind'='meals_update'`,
                    [propertyId],
                  )
                ).rows[0];
              for (let turn = 0; turn < 60 && !(await open()); turn += 1) await workerTurn();
              expect(await open()).toEqual({ sent: booking === "meals reverted" ? true : null });
              await publishRevision(f, context, capacity, 3, [
                { terms: flex, nightlyMinor: "70000000" },
              ]);
              channex.trouble.unreadRates = 0;
              await syncAll();
              const order = sent(),
                puts = order.filter((entry) => entry.startsWith("PUT"));
              expect(order[0]).toBe("closed");
              if (booking === "meals reverted") {
                // Channex took the first change: the version follows it, then the meals go back the same way,
                // and nothing opens in between.
                expect(puts).toEqual([put, 'PUT {"rate_plan":{"meal_type":"room_only"}}']);
                const between = order.slice(order.indexOf(puts[0]!), order.indexOf(puts[1]!));
                expect(between).not.toContain("open");
                expect(new Set(order.slice(order.indexOf(puts[1]!) + 1))).toEqual(
                  new Set(["open"]),
                );
              } else {
                // Nothing was sent: the change ends as superseded and the rate opens on its own meals.
                expect(puts).toEqual([]);
                expect(new Set(order.slice(1))).toEqual(new Set(["open"]));
                expect(
                  (
                    await pool.query(
                      `SELECT i.result_evidence->>'failure' AS failure
                       FROM pms.channex_offer_target_intents i
                       JOIN pms.channex_offer_targets t ON t.id=i.target_id
                       WHERE t.property_id=$1 AND i.proposal->>'kind'='meals_update'`,
                      [propertyId],
                    )
                  ).rows,
                ).toEqual([{ failure: "superseded" }]);
              }
              expect(channex.rates.size).toBe(1);
              expect(channex.rates.get(liveRate!)?.meal_type).toBe("room_only");
              for (const day of days)
                expect(channex.nights.get(liveRate!)?.get(day)).toMatchObject({
                  rate: "700000.00",
                  stop_sell: false,
                });
              expect(await live()).toMatchObject([{ sales: "open" }]);
              expect(await syncStatus()).toMatchObject([{ status: "ok" }]);
              expect(await named()).toEqual([]);
              // An open meals change brings the job back in a minute (an attempt, not a failure).
              expect(
                (await failures()).filter(
                  ({ error }) => !String(error).includes("meals_update_pending"),
                ),
              ).toEqual([]);
              return;
            }
            if (booking === "meals refused") channex.trouble.refuseMeals = true;
            if (booking === "meals lost") channex.trouble.loseMeals = 1;
            await publishRevision(f, context, capacity, 2, [
              { terms: flex, nightlyMinor: "60000000", breakfast: true },
            ]);
            await syncAll();
            let price = "600000.00";
            if (booking === "meals refused") {
              // Channex refused: the rate stays closed at its old price, the page and the email say why, and it
              // isn't tried again until prices are saved again.
              expect(channex.rates.get(liveRate!)?.meal_type).toBe("room_only");
              for (const day of days)
                expect(channex.nights.get(liveRate!)?.get(day)).toMatchObject({
                  rate: "500000.00",
                  stop_sell: true,
                });
              expect(await syncStatus()).toEqual([
                {
                  status: "degraded",
                  code: "offer_targets_skipped",
                  reasons: expect.stringContaining("offer_update_failed_refused"),
                },
              ]);
              expect(await named()).toEqual([
                {
                  propertyId,
                  reasons: expect.stringContaining("offer_update_failed_refused"),
                  failed: false,
                },
              ]);
              await syncAll();
              expect(sent()).toEqual(["closed", put]);
              channex.trouble.refuseMeals = false;
              await publishRevision(f, context, capacity, 3, [
                { terms: flex, nightlyMinor: "70000000", breakfast: true },
              ]);
              await syncAll();
              price = "700000.00";
            }
            const order = sent();
            expect(order.slice(0, booking === "meals refused" ? 3 : 2)).toEqual(
              booking === "meals refused" ? ["closed", put, put] : ["closed", put],
            );
            const after = order.slice(booking === "meals refused" ? 3 : 2);
            expect(after.length).toBeGreaterThan(0);
            expect(new Set(after)).toEqual(new Set(["open"]));
            // One rate: the same one, with the new meals, open on every night at the new price.
            expect(channex.rates.size).toBe(1);
            expect(channex.rates.get(liveRate!)?.meal_type).toBe("breakfast");
            for (const day of days)
              expect(channex.nights.get(liveRate!)?.get(day)).toMatchObject({
                rate: price,
                stop_sell: false,
              });
            const [now] = await live();
            expect(now).toMatchObject({ sales: "open" });
            expect(now!.version).not.toBe(first!.version);
            expect(await syncStatus()).toMatchObject([{ status: "ok" }]);
            expect(await named()).toEqual([]);
            // An open meals change brings the job back in a minute (an attempt, not a failure).
            expect(
              (await failures()).filter(
                ({ error }) => !String(error).includes("meals_update_pending"),
              ),
            ).toEqual([]);
            return;
          }
          if (secondRate) {
            // VAY-2685: the hotel is live. It changes the live price and adds a rate; while that one's
            // closed nights go out, it stops selling the live rate.
            expect(await state()).toMatchObject({ status: "done" });
            const early = await saveTerms(f, "early"),
              before = channex.posts.length;
            await publishRevision(f, context, capacity, 2, [
              { terms: flex, nightlyMinor: "60000000" },
              { terms: early, nightlyMinor: "40000000" },
            ]);
            const [liveRate] = channex.rates.keys();
            const since = () =>
              channex.posts
                .slice(before)
                .filter(({ path }) => path === "/api/v1/restrictions")
                .map(({ body }) => {
                  const values = body.values as unknown as Record<string, unknown>[];
                  const live = values[0]!.rate_plan_id === liveRate;
                  return `${live ? "live" : "new"} ${values[0]!.stop_sell ? "closed" : "open"}`;
                });
            stopSelling = async () => {
              if (since().filter((sent) => sent === "new closed").length !== 2) return;
              stopSelling = null;
              await publishRevision(f, context, capacity, 3, [
                { terms: flex, nightlyMinor: "60000000", stopSell: true },
                { terms: early, nightlyMinor: "40000000" },
              ]);
            };
            for (let turn = 0, idle = 0; turn < 120 && idle < 2; turn += 1)
              idle = (await workerTurn()).outcome === "idle" ? idle + 1 : 0;
            expect(channex.rates.size).toBe(2);
            expect(since()).toEqual([
              "live open",
              "new closed",
              "new closed",
              "live closed",
              ...days.slice(2).map(() => "new closed"),
            ]);
            for (const day of days)
              expect(channex.nights.get(liveRate!)?.get(day)).toMatchObject({
                rate: "600000.00",
                stop_sell: true,
              });
            expect(await failures()).toEqual([]);
            return;
          }
        } finally {
          await schedule.close();
        }
        expect({ ...(await state()), failures: await failures() }).toMatchObject({
          step: "ready",
          status: "done",
          failureCode: null,
          // The room taken in the last second costs one try; the next one sends it and opens the rate.
          failures:
            booking === "activation"
              ? [{ error: "Verified Channex offer activation is unavailable." }]
              : trouble
                ? expect.any(Array)
                : [],
        });
        // The set-up takes two steps of its own in the same call: convert_claim and open_sales.
        expect(steps).toEqual([
          "create_property",
          "create_room_types",
          "create_rates",
          "send",
          "ready",
        ]);
        // What Channex holds now: one room with the PMS's places, one rate, open and at the price.
        expect([...channex.rooms.values()]).toMatchObject([
          { occ_adults: 2, occ_children: childPlaces },
        ]);
        expect(channex.rates.size).toBe(1);
        const [rateId] = channex.rates.keys();
        for (const day of days) {
          expect(channex.nights.get(rateId!)?.get(day)).toMatchObject({
            rate: "500000.00",
            stop_sell: false,
          });
          expect([...channex.availability.values()][0]?.get(day)).toBe(
            guest && day === days[2] ? 1 : 2,
          );
        }
        expect(booked).toBe(true);
        // VAY-2679: the free rooms went out together (equal nights are one date range), or one by one.
        expect(
          channex.posts
            .filter(({ path }) => path === "/api/v1/availability")
            .map(({ body }) => (body.values as unknown as Record<string, unknown>[]).length),
        ).toEqual(batchSelfServe ? (guest ? [1, 1] : [1]) : days.map(() => 1));
        // VAY-2679: the new rate's closed prices too: one request with one date range, read back
        // in ranges; with the switch off, one request per night as before.
        const closedPrices = channex.posts.filter(
          ({ path, body }) =>
            path === "/api/v1/restrictions" &&
            (body.values as unknown as Record<string, unknown>[])[0]!.stop_sell === true,
        );
        const all = `${days[0]}..${days.at(-1)}`,
          second = `${days[1]}..${days[1]}`;
        if (!guest)
          expect(
            closedPrices.map(({ body }) =>
              (body.values as unknown as Record<string, unknown>[]).map(
                (value) => value.date ?? `${value.date_from}..${value.date_to}`,
              ),
            ),
          ).toEqual(
            !batchSelfServe
              ? days.map((day) => [day])
              : trouble === "dropped"
                ? [[all], [second]]
                : trouble === "refused"
                  ? [[all], [second], [second], [second]]
                  : trouble === "lost" || trouble === "429"
                    ? [[all], [all]]
                    : trouble === "unanswered"
                      ? [[all], [all], [all], [all], [all]]
                      : trouble === "half"
                        ? [[days[0]], [days[1]], [`${days[2]}..${days.at(-1)}`]]
                        : [[all]],
          );
        // VAY-2679: a batch is read back in ranges, never night by night.
        if (batchClosed && trouble !== "half")
          expect(channex.restrictionReads).not.toContain("night");
        // Activation's evidence counts every night, whatever path proved it.
        expect(
          (
            await pool.query(
              `SELECT v.readback_evidence->'initialAri' AS ari FROM pms.channex_offer_target_versions v
               JOIN pms.channex_offer_targets t ON t.id=v.target_id WHERE t.property_id=$1`,
              [propertyId],
            )
          ).rows,
        ).toEqual([
          {
            ari: {
              from: days[0],
              through: days.at(-1),
              dayCount: days.length,
              completionBasis: "verified_closed_readback",
            },
          },
        ]);
        // VAY-2684: free rooms go first, also in the middle of the new rate's closed nights.
        const [d0, d1, d2, d3] = days as [string, string, string, string];
        if (guest && days.length === 4)
          expect(sends().slice(0, 6)).toEqual(
            booking === "upload"
              ? [
                  `rooms ${d0}..${d3}: 2`,
                  `prices ${d0}`,
                  `prices ${d1}`,
                  `rooms ${d2}..${d2}: 1`,
                  `prices ${d2}`,
                  `prices ${d3}`,
                ]
              : [
                  `rooms ${d0}..${d3}: 2`,
                  `prices ${d0}`,
                  `prices ${d1}`,
                  `prices ${d2}`,
                  `prices ${d3}`,
                  `rooms ${d2}..${d2}: 1`,
                ],
          );
        expect(
          (
            await pool.query(
              "SELECT sales_state FROM pms.channex_offer_targets WHERE property_id=$1 AND room_type_id=$2",
              [propertyId, roomTypeId],
            )
          ).rows,
        ).toEqual([{ sales_state: "open" }]);
        // VAY-2685: the small read of live prices, on the worker login: the published revision and
        // the open rate. A stop-sell is a new revision, so it shows.
        const reads = await channexFreeRoomsFirst(worker, propertyId, {
          mode: "self_serve",
          listedPropertyIds: [],
        });
        expect(await reads!.prices()).toMatch(/^1 [0-9a-f-]{36} 1 open$/);
      } finally {
        // Each step runs, also after one that failed: the next case and the other suites need the role gone.
        for (const step of [
          () => plans.close(),
          () => inventory.close(),
          () => worker.end(),
          async () => {
            for (const [table, operation] of added)
              await pool.query(`DELETE FROM ${table} WHERE operation_type=$1`, [operation]);
          },
          () => pool.query(`DROP OWNED BY ${role}; DROP ROLE ${role}`),
          () =>
            pool.query(
              `UPDATE platform.jobs SET status='canceled',finished_at=now(),locked_at=NULL,locked_by=NULL
               WHERE property_id=$1 AND status IN ('pending','running')`,
              [propertyId],
            ),
        ])
          await step().catch((error: unknown) => cleanUpFailures.push(error));
      }
      expect(cleanUpFailures).toEqual([]);
    },
    // 120 s for the walk itself, plus up to 91 s waiting out Berlin midnight.
    211_000,
  );
});

/** The public booking page a hold is taken from. */
async function publishBookingPage(admin: Pick<pg.PoolClient, "query">, propertyId: string) {
  await admin.query(
    `INSERT INTO hotel_catalog.property_slugs(property_id,slug,purpose,status)
    VALUES($1::uuid,$1::text,'canonical','active')`,
    [propertyId],
  );
  await admin.query(
    `INSERT INTO hotel_catalog.property_public_profile_read_model
      (property_id,public_id,display_name,canonical_slug,default_locale,supported_locales,profile_status)
    VALUES($1::uuid,$2,'VAY-2352 hold',$1::text,'en',ARRAY['en'],'complete')`,
    [propertyId, `vay-1063-${propertyId}`],
  );
  await admin.query(
    `INSERT INTO distribution.public_hotel_bookability_profiles
      (property_id,public_id,canonical_slug,canonical_url,booking_base_url,timezone,default_currency,
       supported_currencies,profile_status,freshness_status,public_setup_completeness)
    VALUES($1::uuid,$2,$1::text,'https://example.test','https://example.test','Europe/Berlin','EUR',
      ARRAY['EUR'],'public','fresh','{"status":"ready"}')`,
    [propertyId, `vay-1063-${propertyId}`],
  );
  await admin.query(
    `INSERT INTO distribution.public_room_offer_snapshots
      (property_id,room_type_id,stay_date,public_offer_key,available_rooms,base_price_amount,currency,
       payment_options,freshness_status,occupancy,rate_summary)
    SELECT property_id,room_type_id,stay_date,room_type_id::text,available_count,100,'EUR',
      ARRAY['pay_at_property'],'fresh','{"maxAdults":2,"maxChildren":0,"maxOccupancy":2}',
      '{"minStayNights":1}'
    FROM pms.inventory_days WHERE property_id=$1`,
    [propertyId],
  );
}

/** VAY-2679: moves the answers to a hotel's open closed-price uploads back, past their settling. */
async function ageClosedReceipts(pool: pg.Pool, propertyId: string) {
  const client = await pool.connect();
  try {
    await client.query("SET session_replication_role='replica'");
    await client.query(
      `UPDATE pms.channex_offer_ari_receipts SET captured_at=captured_at-interval '1 hour'
       WHERE attempt_id IN (SELECT a.id FROM pms.channex_offer_ari_attempts a
         JOIN pms.channex_offer_targets t ON t.id=a.target_id
         WHERE t.property_id=$1 AND a.state='unresolved')`,
      [propertyId],
    );
  } finally {
    await client.query("SET session_replication_role='origin'");
    client.release();
  }
}

/** A guest holds one room on the booking page, as the API does it. */
async function holdRoom(
  pool: pg.Pool,
  hotel: Readonly<{ propertyId: string; roomTypeId: string }>,
  checkIn: string,
  checkOut: string,
) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const reservation = await createTargetPmsInventoryReservationPort().reserve({
      transaction: client,
      propertyId: hotel.propertyId,
      quoteSessionId: randomUUID(),
      roomTypeId: hotel.roomTypeId,
      publicOfferKey: hotel.roomTypeId,
      checkIn,
      checkOut,
      roomCount: 1,
      currency: "EUR",
      occurredAt: new Date(),
    });
    if (!reservation) throw new Error("The booking page hold was refused");
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function createFixture(
  admin: Pick<pg.PoolClient, "query">,
  repositories: PmsInventoryMaterializationRepository[],
  startingLimits: readonly number[],
  additionalRoomTypes: readonly string[] = [],
): Promise<Fixture> {
  const organizationId = randomUUID();
  const propertyId = randomUUID();
  const roomTypeId = randomUUID();
  const actorUserId = randomUUID();
  await admin.query(
    `INSERT INTO identity.organizations (id, kind, name, slug)
     VALUES ($1::uuid, 'hotel_group', 'VAY-1063 Test', $2)`,
    [organizationId, `vay-1063-${organizationId}`],
  );
  await admin.query(
    `INSERT INTO identity.users (id, email, name)
     VALUES ($1::uuid, $2, 'VAY-1063 Test')`,
    [actorUserId, `${actorUserId}@example.test`],
  );
  await admin.query(
    `INSERT INTO hotel_catalog.properties (id, public_id, display_name)
     VALUES ($1::uuid, $2, 'VAY-1063 Test')`,
    [propertyId, `vay-1063-${propertyId}`],
  );
  await admin.query(
    `INSERT INTO pms.room_types (id, property_id, name)
     VALUES ($1::uuid, $2::uuid, 'Room')`,
    [roomTypeId, propertyId],
  );

  // Room names are unique per hotel: the first extra room keeps its name, later ones are numbered.
  for (const [index, id] of additionalRoomTypes.entries()) {
    await admin.query("INSERT INTO pms.room_types(id,property_id,name) VALUES($1,$2,$3)", [
      id,
      propertyId,
      index === 0 ? "Additional room" : `Additional room ${index + 1}`,
    ]);
  }
  const configurations = new Map<number, PmsOperatingCalendarConfigurationSnapshot>();
  for (let index = 0; index < startingLimits.length; index += 1) {
    const revision = index + 1;
    const configuration = configurationSnapshot({
      propertyId,
      roomTypeId,
      revision,
      startingLimit: startingLimits[index]!,
      additionalRoomTypes,
    });
    configurations.set(revision, configuration);
    if (revision === 1) {
      await seedCalendarRevision(admin, {
        organizationId,
        propertyId,
        roomTypeId,
        actorUserId,
        revision,
        startingLimit: startingLimits[index]!,
        additionalRoomTypes,
      });
    }
  }

  const calendarState = {
    currentRevision: 1,
    stale: false,
    readCount: 0,
    staleOnRead: null as number | null,
    /** VAY-2686: a room type added since, without rooms, as the real read reports it. */
    addedRoomTypeId: null as string | null,
  };
  const capacityState = { revision: 1, count: 2 };
  const profileState = { available: true, revision: 1, timeZone: null as string | null };
  const authorizationState = { allowed: true };
  const authorize = vi.fn(async () => authorizationState.allowed);
  const authorization: PmsInventoryMaterializationAuthorizationPort = {
    authorizeInventoryMaterialization: authorize,
  };
  const operatingCalendar: PmsOperatingCalendarReadPort = {
    async getCurrentOperatingCalendarConfiguration(requestedPropertyId) {
      if (requestedPropertyId !== propertyId) return null;
      calendarState.readCount += 1;
      if (calendarState.readCount === calendarState.staleOnRead) calendarState.stale = true;
      const configuration = configurations.get(calendarState.currentRevision);
      if (!configuration) return null;
      const { addedRoomTypeId } = calendarState;
      if (addedRoomTypeId && !calendarState.stale)
        return {
          configuration,
          sourceStatus: "stale",
          sourceConflicts: [
            { code: "room_capacity_unavailable", roomTypeId: addedRoomTypeId },
            {
              code: "room_type_set_conflict",
              currentRoomTypeIds: [roomTypeId, ...additionalRoomTypes, addedRoomTypeId].sort(),
            },
          ],
        };
      return calendarState.stale
        ? {
            configuration,
            sourceStatus: "stale",
            sourceConflicts: [
              { code: "room_units_revision_conflict", roomTypeId, currentRevision: 2 },
            ],
          }
        : { configuration, sourceStatus: "current", sourceConflicts: [] };
    },
    async getOperatingCalendarConfigurationBySource(source) {
      if (source.entityId !== propertyId) return null;
      const revision = Number(source.revision.slice("calendar:".length));
      return configurations.get(revision) ?? null;
    },
  };
  const roomCapacity: RoomCapacityReadPort = {
    async getRoomTypeCapacity(requestedPropertyId, requestedRoomTypeId) {
      return requestedPropertyId === propertyId &&
        [roomTypeId, ...additionalRoomTypes].includes(requestedRoomTypeId)
        ? {
            contractVersion: "pms-room-facts.v1",
            propertyId,
            roomTypeId: requestedRoomTypeId,
            roomUnitsRevision: capacityState.revision,
            activeUnitCount: capacityState.count,
            capturedAt: ACCEPTED_AT.toISOString(),
          }
        : null;
    },
  };
  const propertyProfileEvidence: PmsOperatingCalendarPropertyProfileEvidencePort = {
    ownerDomain: "hotel_catalog",
    registryVersion: "test.v1",
    isCanonicalIanaTimeZone: (value) => value === "Europe/Berlin" || value === "Asia/Kolkata",
    async runWithPropertyProfileEvidence(_input, guarded) {
      const configuration = configurations.get(calendarState.currentRevision);
      if (!configuration) throw new Error("Missing current test configuration");
      const source = {
        ownerDomain: "hotel_catalog" as const,
        entityType: "property_profile" as const,
        entityId: propertyId,
        revision: `profile:${profileState.revision}`,
      };
      return guarded(
        profileState.available
          ? {
              status: "available",
              evidence: {
                source,
                timeZone: (profileState.timeZone ??
                  configuration.sourceInputs.propertyTimeZone) as never,
              },
            }
          : { status: "timezone_missing", source },
      );
    },
  };
  const repository = createPgPmsInventoryMaterializationRepository({
    connectionString: TEST_DATABASE_URL!,
    max: 4,
    now: () => ACCEPTED_AT,
    authorization,
    operatingCalendar,
    propertyProfileEvidence,
    roomCapacity,
  });
  repositories.push(repository);
  return {
    organizationId,
    propertyId,
    roomTypeId,
    actorUserId,
    configurations,
    calendarState,
    capacityState,
    profileState,
    authorizationState,
    authorize,
    repository,
    workerRepository: (connectionString) =>
      createPgPmsInventoryMaterializationRepository({
        connectionString,
        authorization,
        operatingCalendar,
        propertyProfileEvidence,
        roomCapacity,
      }),
  };
}

async function activateCalendarRevision(
  admin: Pick<pg.PoolClient, "query">,
  fixture: Fixture,
  revision: number,
): Promise<void> {
  const configuration = fixture.configurations.get(revision);
  const binding = configuration?.sourceInputs.roomBindings[0];
  if (!configuration || !binding) throw new Error("Missing calendar revision fixture");
  await seedCalendarRevision(admin, {
    organizationId: fixture.organizationId,
    propertyId: fixture.propertyId,
    roomTypeId: fixture.roomTypeId,
    actorUserId: fixture.actorUserId,
    revision,
    startingLimit: binding.startingSellableLimitCount,
    roomTypeIds: configuration.sourceInputs.roomBindings.map((b) => b.roomTypeId),
  });
  fixture.calendarState.currentRevision = revision;
}

function configurationSnapshot(input: {
  propertyId: string;
  roomTypeId: string;
  revision: number;
  startingLimit: number;
  additionalRoomTypes?: readonly string[];
}): PmsOperatingCalendarConfigurationSnapshot {
  const parsed = parsePmsOperatingCalendarConfigurationSnapshot(
    {
      contractVersion: PMS_OPERATING_CALENDAR_CONTRACT_VERSION,
      propertyId: input.propertyId,
      calendarRevision: input.revision,
      source: createPmsOperatingCalendarSourceRevision(input.propertyId, input.revision),
      sourceInputs: {
        propertyProfile: {
          ownerDomain: "hotel_catalog",
          entityType: "property_profile",
          entityId: input.propertyId,
          revision: "profile:1",
        },
        propertyTimeZone: "Europe/Berlin",
        roomBindings: [input.roomTypeId, ...(input.additionalRoomTypes ?? [])]
          .sort()
          .map((roomTypeId) => ({
            roomTypeId,
            sourceRoomFactsRevision: 1,
            sourceRoomUnitsRevision: 1,
            physicalCapacityCount: 2,
            startingSellableLimitCount: input.startingLimit,
          })),
      },
      schedule: { mode: "year_round", periods: [] },
      defaultMinimumStayNights: 1,
      createdAt: ACCEPTED_AT.toISOString(),
      updatedAt: ACCEPTED_AT.toISOString(),
    },
    {
      ownerDomain: "hotel_catalog",
      registryVersion: "test.v1",
      isCanonicalIanaTimeZone: (value) => value === "Europe/Berlin",
    },
  );
  if (!parsed) throw new Error("Test operating calendar configuration is invalid");
  return parsed;
}

async function seedCalendarRevision(
  admin: Pick<pg.PoolClient, "query">,
  input: {
    organizationId: string;
    propertyId: string;
    roomTypeId: string;
    actorUserId: string;
    revision: number;
    startingLimit: number;
    additionalRoomTypes?: readonly string[];
    roomTypeIds?: readonly string[];
  },
): Promise<void> {
  const idempotencyId = randomUUID();
  const eventId = randomUUID();
  const outboxId = randomUUID();
  await admin.query(
    `INSERT INTO platform.idempotency_keys (
       id, operation_scope, operation, key_hash, request_fingerprint_hash,
       status, tenant_scope, property_id, first_seen_at, last_seen_at, expires_at
     ) VALUES (
       $1::uuid, 'pms', 'pms.operating_calendar.upsert', $2, $3,
       'in_progress', 'property', $4::uuid, $5::timestamptz,
       $5::timestamptz, $5::timestamptz + interval '24 hours'
     )`,
    [
      idempotencyId,
      `calendar-seed-${randomUUID()}`,
      `fingerprint-${randomUUID()}`,
      input.propertyId,
      ACCEPTED_AT.toISOString(),
    ],
  );
  await admin.query(
    `INSERT INTO platform.domain_events (
       id, source_system, event_key, event_type, occurred_at, tenant_scope,
       property_id, resource_product, resource_type, resource_id
     ) VALUES (
       $1::uuid, 'pms', $2, 'pms.operating_calendar.changed', $3::timestamptz,
       'property', $4::uuid, 'pms', 'operating_calendar', $4::uuid::text
     )`,
    [eventId, `calendar-seed-${randomUUID()}`, ACCEPTED_AT.toISOString(), input.propertyId],
  );
  await admin.query(
    `INSERT INTO platform.outbox_events (
       id, domain_event_id, outbox_key, destination, event_type, tenant_scope,
       property_id, resource_product, resource_type, resource_id
     ) VALUES (
       $1::uuid, $2::uuid, $3, 'pms.inventory-source',
       'pms.operating_calendar.changed', 'property', $4::uuid,
       'pms', 'operating_calendar', $4::uuid::text
     )`,
    [outboxId, eventId, `calendar-seed-${randomUUID()}`, input.propertyId],
  );
  await admin.query("BEGIN");
  try {
    await admin.query(
      `INSERT INTO pms.operating_calendar_revisions (
         organization_id, property_id, calendar_revision, contract_version,
         property_profile_revision, property_time_zone, schedule_mode,
         recurring_period_count, room_binding_count, default_minimum_stay_nights,
         idempotency_key_id, domain_event_id, outbox_event_id,
         created_by_user_id, created_at, updated_at
       ) VALUES (
         $1::uuid, $2::uuid, $3, 'pms-operating-calendar.v1', 1,
         'Europe/Berlin', 'year_round', 0, $9, 1, $4::uuid, $5::uuid,
         $6::uuid, $7::uuid, $8::timestamptz, $8::timestamptz
       )`,
      [
        input.organizationId,
        input.propertyId,
        input.revision,
        idempotencyId,
        eventId,
        outboxId,
        input.actorUserId,
        ACCEPTED_AT.toISOString(),
        input.roomTypeIds?.length ?? 1 + (input.additionalRoomTypes?.length ?? 0),
      ],
    );
    for (const roomTypeId of input.roomTypeIds ?? [
      input.roomTypeId,
      ...(input.additionalRoomTypes ?? []),
    ]) {
      await admin.query(
        `INSERT INTO pms.operating_calendar_room_bindings (
         property_id, calendar_revision, room_type_id,
         source_room_facts_revision, source_room_units_revision,
         physical_capacity_count, starting_sellable_limit_count
       ) VALUES ($1::uuid, $2, $3::uuid, 1, 1, 2, $4)`,
        [input.propertyId, input.revision, roomTypeId, input.startingLimit],
      );
    }
    await admin.query("COMMIT");
  } catch (error) {
    await admin.query("ROLLBACK");
    throw error;
  }
}

function materializationCommand(
  fixture: Fixture,
  key: string,
  revision: number,
  from: string,
  through: string,
): PmsInventoryMaterializationCommand {
  const configuration = fixture.configurations.get(revision);
  if (!configuration) throw new Error("Missing test configuration");
  return {
    organizationId: fixture.organizationId,
    propertyId: fixture.propertyId,
    configurationSource: configuration.source,
    expectedMaterializedRevision: revision,
    horizon: { from, through },
    idempotencyKey: key,
    audit: {
      actor: { kind: "user", userId: fixture.actorUserId },
      requestId: `request-${key}`,
      correlationId: `correlation-${key}`,
      requestedAt: ACCEPTED_AT.toISOString(),
    },
  };
}

async function consumeAndOverrideFirstDay(
  admin: Pick<pg.PoolClient, "query">,
  fixture: Fixture,
): Promise<void> {
  await admin.query(
    `UPDATE pms.inventory_days
     SET assigned_count = 2, available_count = 0,
         booking_source_revision = 1, inventory_revision = 2
     WHERE property_id = $1::uuid AND room_type_id = $2::uuid
       AND stay_date = DATE '2026-08-04'`,
    [fixture.propertyId, fixture.roomTypeId],
  );
  await admin.query(
    `UPDATE pms.inventory_days
     SET manual_sellable_limit_count = 1, effective_sellable_limit_count = 1,
         available_count = 0, manual_source_revision = 1, inventory_revision = 3
     WHERE property_id = $1::uuid AND room_type_id = $2::uuid
       AND stay_date = DATE '2026-08-04'`,
    [fixture.propertyId, fixture.roomTypeId],
  );
}

async function readFirstDay(admin: Pick<pg.PoolClient, "query">, fixture: Fixture) {
  const result = await admin.query<{
    calendarRevision: number;
    inventoryRevision: number;
    generatedLimit: number;
    generatedRevision: number;
    assignedCount: number;
    bookingRevision: number;
    manualLimit: number | null;
    manualRevision: number;
    linkedStopSell: boolean;
    linkedSourceRevision: number;
    availableCount: number;
  }>(
    `SELECT calendar_revision AS "calendarRevision",
            inventory_revision AS "inventoryRevision",
            generated_sellable_limit_count AS "generatedLimit",
            generated_source_revision AS "generatedRevision",
            assigned_count AS "assignedCount",
            booking_source_revision AS "bookingRevision",
            manual_sellable_limit_count AS "manualLimit",
            manual_source_revision AS "manualRevision",
            linked_stop_sell AS "linkedStopSell",
            linked_source_revision AS "linkedSourceRevision",
            available_count AS "availableCount"
     FROM pms.inventory_days
     WHERE property_id = $1::uuid AND room_type_id = $2::uuid
       AND stay_date = DATE '2026-08-04'`,
    [fixture.propertyId, fixture.roomTypeId],
  );
  if (!result.rows[0]) throw new Error("Missing test inventory day");
  return result.rows[0];
}

async function sideEffectCounts(admin: Pick<pg.PoolClient, "query">, propertyId: string) {
  const result = await admin.query<{
    audits: number;
    idempotency: number;
    events: number;
    outbox: number;
  }>(
    `SELECT
       (SELECT count(*)::integer FROM platform.product_audit_events
        WHERE property_id = $1::uuid
          AND action = 'pms.inventory.materialize') AS audits,
       (SELECT count(*)::integer FROM platform.idempotency_keys
        WHERE property_id = $1::uuid
          AND operation = 'pms.inventory.materialize') AS idempotency,
       (SELECT count(*)::integer FROM platform.domain_events
        WHERE property_id = $1::uuid
          AND resource_type = 'inventory_materialization') AS events,
       (SELECT count(*)::integer FROM platform.outbox_events
        WHERE property_id = $1::uuid
          AND destination = 'distribution.inventory-projection') AS outbox`,
    [propertyId],
  );
  if (!result.rows[0]) throw new Error("Missing materialization side-effect counts");
  return result.rows[0];
}

async function inventoryDayCount(
  admin: Pick<pg.PoolClient, "query">,
  propertyId: string,
  roomTypeId: string | null = null,
): Promise<number> {
  const result = await admin.query<{ count: number }>(
    `SELECT count(*)::integer AS count
     FROM pms.inventory_days
     WHERE property_id = $1::uuid AND ($2::uuid IS NULL OR room_type_id = $2::uuid)`,
    [propertyId, roomTypeId],
  );
  return result.rows[0]?.count ?? -1;
}

async function addRoomAtRevision(
  admin: Pick<pg.PoolClient, "query">,
  fixture: Fixture,
  additionalRoomTypes: string[],
  revision: number,
): Promise<string> {
  const roomTypeId = randomUUID();
  await admin.query("INSERT INTO pms.room_types (id,property_id,name) VALUES ($1,$2,'New room')", [
    roomTypeId,
    fixture.propertyId,
  ]);
  additionalRoomTypes.push(roomTypeId);
  const next = fixture.configurations.get(revision)!;
  (fixture.configurations as Map<number, PmsOperatingCalendarConfigurationSnapshot>).set(revision, {
    ...next,
    sourceInputs: {
      ...next.sourceInputs,
      roomBindings: [
        ...next.sourceInputs.roomBindings,
        { ...next.sourceInputs.roomBindings[0]!, roomTypeId },
      ].sort((a, b) => a.roomTypeId.localeCompare(b.roomTypeId)),
    },
  });
  await activateCalendarRevision(admin, fixture, revision);
  return roomTypeId;
}

/** Stores calendar-revision-1 days past the horizon the way auto-open opens them. */
async function writeStoredTail(
  admin: pg.PoolClient,
  fixture: Fixture,
  from: string,
  through: string,
  extendCoverage: boolean,
): Promise<void> {
  const configuration = fixture.configurations.get(1)!;
  const plan = planPmsInventoryMaterialization({
    propertyId: fixture.propertyId,
    configurationSource: configuration.source,
    configuration,
    horizon: { from, through },
    currentDays: [],
  });
  if (!plan.ok) throw new Error(plan.error.code);
  await admin.query("BEGIN");
  try {
    await persistPmsInventoryMaterializationDays(
      admin as unknown as PmsInventoryMaterializationRepositoryClient,
      plan.days,
      ACCEPTED_AT,
    );
    if (extendCoverage) {
      // Auto-open records its own materialization evidence with the coverage; the fixture
      // skips that bookkeeping. The deferred check on the stored days still runs at commit.
      await admin.query("SET LOCAL session_replication_role=replica");
      await admin.query(
        `UPDATE pms.inventory_materialization_coverage
         SET coverage_through=$2::date,
             expected_day_count=room_type_count*($2::date-coverage_from+1),
             materialized_day_count=room_type_count*($2::date-coverage_from+1)
         WHERE property_id=$1::uuid`,
        [fixture.propertyId, through],
      );
    }
    await admin.query("COMMIT");
  } catch (error) {
    await admin.query("ROLLBACK");
    throw error;
  }
}

async function backendProcessId(client: Pick<pg.PoolClient, "query">): Promise<number> {
  const result = await client.query<{ processId: number }>(
    `SELECT pg_backend_pid()::integer AS "processId"`,
  );
  const processId = result.rows[0]?.processId;
  if (!processId) throw new Error("Missing PostgreSQL backend process ID");
  return processId;
}

async function waitForLockWaiter(
  admin: Pick<pg.PoolClient, "query">,
  blockingProcessId: number,
): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const result = await admin.query<{ waitingCount: number }>(
      `SELECT count(*)::integer AS "waitingCount"
       FROM pg_stat_activity activity
       WHERE $1::integer = ANY(pg_blocking_pids(activity.pid))`,
      [blockingProcessId],
    );
    if ((result.rows[0]?.waitingCount ?? 0) > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("Timed out waiting for the shared PMS inventory advisory lock");
}

function assertSafeTestDatabase(connectionString: string): void {
  const url = new URL(connectionString);
  const databaseName = url.pathname.slice(1);
  if (!/(^|[_-])test([_-]|$)/i.test(databaseName)) {
    throw new Error(`Refusing to use non-test database "${databaseName}"`);
  }
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  return `{${Object.entries(value as Record<string, unknown>)
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([key, entry]) => `${JSON.stringify(key)}:${stableJson(entry)}`)
    .join(",")}}`;
}

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

/** A Channex property read for a hotel without a cut-off (VAY-2108); any other read fails. */
async function channexWithoutCutOff(path: string) {
  const id = /^\/api\/v1\/properties\/([0-9a-f-]{36})$/.exec(path)?.[1];
  if (!id) throw new Error(`Unexpected Channex read ${path}`);
  return {
    data: {
      type: "property",
      id,
      attributes: {
        id,
        timezone: "Europe/Berlin",
        settings: { cut_off_time: null, cut_off_days: null },
      },
    },
  };
}
