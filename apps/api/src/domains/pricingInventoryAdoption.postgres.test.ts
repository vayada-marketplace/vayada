import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { RequestContext } from "@vayada/backend-auth";
import Fastify from "fastify";
import pg from "pg";
import { describe, expect, it, vi } from "vitest";
import { replacementStayKey, type StoredPricingQuote } from "@vayada/domain-booking";
import { pricingDraftFixture } from "./pricingBookingDraft.fixtures.js";
import {
  createPgPmsAcceptedPricingReservationPort,
  PmsAcceptedPricingReservationConflict,
} from "./pmsAcceptedPricingReservationRepository.js";
import { processNextPmsAcceptedPricingReservationJob } from "./pmsAcceptedPricingReservationWorker.js";
import { createTargetPmsInventoryReservationPort } from "./pmsInventoryReservation.js";
import { externalBookingChanges } from "../integrations/externalBookingChanges.js";
import { loadBookingNotificationSnapshot } from "../jobs/bookingEmails.js";
import { createTargetBookingReservationsReadRepository } from "../platform/bookingReservations.js";
import { createTargetBookingWebCheckoutAdapter } from "../routes/bookingWebPublic.js";
import {
  registerPmsOperationsRoutes,
  type PmsOperationsReadRepository,
} from "../routes/pmsOperations.js";
import { agencyPropertyAccessRepository } from "../testAuthorization.js";
import { createBookingHostActions } from "./bookingHostActions.js";
import { targetBookingHostActionGuards } from "./bookingHostActionGuards.js";
import { createFinanceHostBookingPayments } from "./financeHostBookingPayments.js";
import {
  cancelAcceptedPricingStay,
  loadPricingBookingCancellation,
} from "./pricingBookingCancellation.js";
import { createTargetPmsOperationsReadRepository } from "./pmsOperationsReadModel.js";
import { loadCurrentPricingAcceptance } from "./pricingAcceptanceAmendments.js";
import {
  PMS_ACCEPTED_PRICING_JOB_TYPE,
  PMS_ACCEPTED_PRICING_JOB_VERSION,
  PMS_ACCEPTED_PRICING_QUEUE,
} from "./pricingPmsAcceptedReservationJob.js";

const url = process.env.TEST_DATABASE_URL;
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
/** VAY-2476: a booking's cancellation emails, guest's first. */
const cancelEmails = async (db: pg.PoolClient, bookingId: string) =>
  (
    await db.query<{ type: string; to: string | null; text: string }>(
      `SELECT job_type AS type, payload->>'to' AS "to", payload->>'text' AS text FROM platform.jobs
       WHERE resource_id=$1 AND queue_name='platform.email'
         AND job_type IN ('email.booking-canceled','email.booking-host-booking-canceled')
       ORDER BY job_type`,
      [bookingId],
    )
  ).rows;
const hostContact = (db: pg.PoolClient, propertyId: string) =>
  db.query(
    `INSERT INTO hotel_catalog.property_contact_channels
       (property_id,channel_type,value,source_system,purpose)
     VALUES($1,'email','host@example.test','platform','operations')`,
    [propertyId],
  );

/** cal500: the PMS calendar route over this transaction: each night's occupied rooms by room type. */
/** VAY-2739: takes the hotel's page offline, as an administrator's Suspend does. */
async function suspend(db: pg.PoolClient, propertyId: string) {
  const { rowCount } = await db.query(
    "UPDATE hotel_catalog.properties SET lifecycle_status='suspended' WHERE id=$1",
    [propertyId],
  );
  expect(rowCount).toBe(1);
}

async function calendarOccupancy(db: pg.PoolClient, organizationId: string, propertyId: string) {
  const app = Fastify({ logger: false });
  app.decorateRequest("authContext", null);
  app.addHook("onRequest", async (request) => {
    request.authContext = {
      actor: { internalUserId: randomUUID(), status: "active" },
      selectedOrganization: { organizationId, kind: "hotel_group", status: "active" },
      membership: {
        status: "active",
        roleKey: "hotel_owner",
        permissions: ["pms.calendar.read"],
      },
      entitlements: [
        {
          product: "pms",
          key: "property-management",
          status: "active",
          resource: { product: "pms", resourceType: "pms_property", resourceId: propertyId },
        },
      ],
      linkedResources: [
        {
          product: "hotel_catalog",
          resourceType: "property",
          resourceId: propertyId,
          relationship: "operator",
          status: "active",
        },
        {
          product: "pms",
          resourceType: "pms_property",
          resourceId: propertyId,
          relationship: "operator",
          status: "active",
        },
      ],
      audit: { requestId: "calendar-read", source: "api" },
    } as RequestContext;
  });
  const read = createTargetPmsOperationsReadRepository({ connectionString: url!, pool: db });
  // Calendar reads only, so closing the app never ends this test's connection.
  await app.register(registerPmsOperationsRoutes, {
    repository: {
      listCalendarDaysByPropertyId: (id, range) => read.listCalendarDaysByPropertyId(id, range),
    } as PmsOperationsReadRepository,
    propertyAccessRepository: agencyPropertyAccessRepository,
  });
  try {
    const response = await app.inject({
      method: "GET",
      url: `/properties/${propertyId}/calendar?from=2026-10-01&to=2026-10-02`,
    });
    const days =
      response.statusCode === 200
        ? (
            response.json() as {
              days: { roomTypeId: string; stayDate: string; occupiedCount: number }[];
            }
          ).days
        : [];
    return {
      status: response.statusCode,
      ...(response.statusCode !== 200 && { code: (response.json() as { code?: string }).code }),
      occupied: days.map((day) => `${day.roomTypeId} ${day.stayDate} ${day.occupiedCount}`).sort(),
    };
  } finally {
    await app.close();
  }
}

/** The same rooms at the same nightly prices on new dates: a stored quote that decodes like
 * a real repricing (one priced night per date, matching request key, lines and totals). */
function repricedQuote(
  quote: StoredPricingQuote,
  stay: { checkIn: string; checkOut: string },
  quoteId: string = randomUUID(),
): StoredPricingQuote {
  const dates: string[] = [];
  for (
    let day = Date.parse(`${stay.checkIn}T00:00:00Z`);
    day < Date.parse(`${stay.checkOut}T00:00:00Z`);
    day += 86_400_000
  )
    dates.push(new Date(day).toISOString().slice(0, 10));
  const moved = { ...quote.stay, ...stay };
  const rooms = quote.rooms.map((room) => ({
    ...room,
    nights: dates.map((date) => ({ ...room.nights[0]!, date })),
  }));
  const sum = (values: string[]) =>
    values.reduce((total, value) => total + BigInt(value), 0n).toString();
  const lines = rooms.flatMap((room) => [
    {
      id: `r-${room.selectionId}`,
      selectionId: room.selectionId,
      kind: "room" as const,
      amountMinor: sum(room.nights.map((night) => night.roomMinor)),
    },
    {
      id: `m-${room.selectionId}`,
      selectionId: room.selectionId,
      kind: "meal" as const,
      amountMinor: sum(room.nights.map((night) => night.mealMinor)),
    },
  ]);
  const totalMinor = sum(lines.map((line) => line.amountMinor));
  return {
    ...quote,
    quoteId,
    stay: moved,
    rooms,
    evidence: {
      ...quote.evidence,
      requestKey: replacementStayKey(moved),
      lines,
      totalMinor,
      dueNowMinor: "0",
      dueLaterMinor: totalMinor,
    },
  };
}
// Real holds/adoption/constraints, with a synthetic calendar/public-offer source.
// This does not exercise the future accepted-history port or queue consumer.
describe.skipIf(!url)("replacement PMS inventory adoption PostgreSQL", () => {
  it.each([
    "complete",
    "legacy-initial",
    "legacy-amendment",
    "legacy-invalid-amendment",
    "released",
    "missing-token",
    "manual-without-room",
    "channel-without-room",
    "partial",
    "wrong-receipt",
    "wrong-organization",
    "wrong-quote",
    "missing-acceptance",
    "changed-date",
    "changed-count",
    "edited",
    "canceled",
    "missing-bundle",
    "extra-token",
    "duplicate-token",
    "wrong-selection",
    "wrong-ages",
    "repository-complete",
    // VAY-2320: the same room type at two rates in one booking.
    "repository-complete-two-rates",
    // VAY-2361: booked rooms take the first free unit of their room type.
    "repository-complete-auto-assign",
    "repository-released",
    "repository-wrong-organization",
    "repository-missing-acceptance",
    "repository-suspended-entitlement",
    "worker-complete",
    "repository-stay-cancel-before-adoption",
    "repository-stay-cancel-after-adoption",
    "repository-stay-cancel-guest-route",
    // VAY-2320: rooms with different cancellation terms in one booking.
    "repository-stay-cancel-guest-route-mixed-terms",
    // VAY-2320: a non-refundable room beside partial-refund rooms; each keeps by its own terms.
    "repository-stay-cancel-guest-route-non-refundable-room",
    // VAY-2739: the hotel's page is offline; its guests keep their booking.
    "repository-stay-cancel-guest-route-suspended",
    "repository-stay-cancel-guest-paid-card-suspended",
    "repository-stay-cancel-guest-paid-card-non-refundable-room",
    "repository-stay-cancel-guest-paid-bank-transfer-non-refundable-room",
    "repository-stay-cancel-guest-paid-card",
    "repository-stay-cancel-host-guest-request",
    "repository-stay-cancel-host-paid-card",
    "repository-stay-cancel-host-reject",
    "repository-date-change",
    // VAY-2320: a room type booked at two rates keeps a line per rate in the policy impact.
    "repository-date-change-two-rates",
    "repository-stay-cancel-amended",
    "repository-stay-cancel-undecodable",
    // VAY-2110: a date-change amendment rebinds the stay to its repriced quote.
    "amended-complete",
    "amended-earlier-revision",
    "amended-stale-booking",
  ])("validates complete historical binding: %s", async (scenario) => {
    if (!url || !/(^|[_-])test([_-]|$)/i.test(new URL(url).pathname.slice(1)))
      throw new Error("test database required");
    const pool = new pg.Pool({ connectionString: url, max: 1 });
    const db = await pool.connect();
    const propertyId = randomUUID(),
      organizationId = randomUUID(),
      bookingId = randomUUID();
    const acceptanceId = randomUUID(),
      commandReceiptId = randomUUID();
    const legacy = scenario.startsWith("legacy-"),
      worker = scenario.startsWith("worker-"),
      repository = scenario.startsWith("repository-") || worker,
      changeId = randomUUID();
    const amended = scenario.startsWith("amended-"),
      amendedQuoteId = randomUUID();
    // Amendments move the stay to days the accepted holds don't use.
    const amendedStay = { checkIn: "2026-10-03", checkOut: "2026-10-04" };
    const types = [randomUUID(), randomUUID()].sort();
    const f = pricingDraftFixture((q) => {
      Object.assign(q, { quoteId: randomUUID() });
      Object.assign(q.stay, { propertyId });
      const selected = structuredClone(q.stay.rooms[0]!);
      const priced = structuredClone(q.rooms[0]!);
      const term = structuredClone(q.evidence.terms[0]!);
      if (scenario.startsWith("repository-stay-cancel"))
        Object.assign(term, {
          cancellation: {
            kind: "flexible",
            terms: {
              type: "free_until_days_before_arrival",
              freeCancellationDeadlineDays: 365,
              afterDeadlinePenalty: "full_booking_amount",
              noShowPenalty: "full_booking_amount",
              flexibleCancellationType: "partial_refund",
              partialRefundTiers: [
                { minDaysBeforeCheckIn: 30, refundPercent: 100 },
                { minDaysBeforeCheckIn: 14, refundPercent: 50 },
                { minDaysBeforeCheckIn: 7, refundPercent: 25 },
              ],
            },
          },
        });
      const twoRates = scenario.endsWith("-two-rates");
      const selections = [types[0]!, types[1]!, types[0]!].map((roomTypeId, i) => ({
        ...selected,
        selectionId: `selection-${i}`,
        roomTypeId,
        ...(twoRates && i === 2 && { offerId: "second-rate" }),
        guests: { adults: 2, childAgesAtCheckIn: [6 + i] },
      }));
      Object.assign(q.stay, { rooms: selections });
      Object.assign(q, {
        rooms: selections.map((s) => ({
          ...priced,
          selectionId: s.selectionId,
          // A room at another rate is priced from that rate's own terms and nights.
          ...(s.offerId !== selected.offerId && {
            termsRevisions: { [s.offerId]: term.revision },
            nights: priced.nights.map((night) => ({
              ...night,
              sources: night.sources.map((source) => ({ ...source, offerId: s.offerId })),
            })),
          }),
        })),
      });
      // Free cancellation for the second room type, partial refunds for the first.
      const freeUntilWeek = {
        kind: "flexible",
        terms: {
          type: "free_until_days_before_arrival",
          freeCancellationDeadlineDays: 7,
          afterDeadlinePenalty: "full_booking_amount",
          noShowPenalty: "full_booking_amount",
        },
      };
      Object.assign(q.evidence, {
        terms: [
          ...types.map((roomTypeId, i) => ({
            ...term,
            roomTypeId,
            ...(scenario.endsWith("-mixed-terms") && i === 1 && { cancellation: freeUntilWeek }),
            ...(scenario.endsWith("-non-refundable-room") &&
              i === 1 && { cancellation: { kind: "non_refundable" } }),
          })),
          ...(twoRates
            ? [
                {
                  ...term,
                  roomTypeId: types[0]!,
                  offerId: "second-rate",
                  cancellation: freeUntilWeek,
                },
              ]
            : []),
        ],
        lines: selections.flatMap((s) => [
          {
            id: `r-${s.selectionId}`,
            selectionId: s.selectionId,
            kind: "room" as const,
            amountMinor: "30000",
          },
          {
            id: `m-${s.selectionId}`,
            selectionId: s.selectionId,
            kind: "meal" as const,
            amountMinor: "6000",
          },
        ]),
        totalMinor: "108000",
        dueLaterMinor: "108000",
        requestKey: replacementStayKey(q.stay),
      });
    });
    const quote = f.current.quote;
    const { fingerprint, ...acceptedCommand } = f.command;
    try {
      await db.query("BEGIN");
      await db.query(
        "INSERT INTO identity.organizations(id,kind,name,slug) VALUES($1::uuid,'hotel_group','Synthetic adoption',($1::uuid)::text)",
        [organizationId],
      );
      await db.query(
        "INSERT INTO hotel_catalog.properties(id,public_id,display_name) VALUES($1::uuid,($1::uuid)::text,'Synthetic adoption')",
        [propertyId],
      );
      if (repository) {
        await db.query(
          `INSERT INTO identity.organization_resource_links
          (organization_id,product,resource_type,resource_id,relationship)
          VALUES($1,'pms','pms_property',$2,'owner')`,
          [organizationId, propertyId],
        );
        await db.query(
          `INSERT INTO identity.product_entitlements(organization_id,product,entitlement_key)
          VALUES($1,'pms','property-management')`,
          [organizationId],
        );
      }
      await db.query(
        `INSERT INTO pms.room_types(id,property_id,name,occupancy_limits,base_rate_amount,currency)
        SELECT id,$1,id::text,'{"adults":2,"children":1,"total":3}',100,'EUR' FROM unnest($2::uuid[]) id`,
        [propertyId, types],
      );
      if (scenario === "repository-complete-auto-assign")
        // Calendar order is sort_order first; a unit out of service or without a verified label
        // is never assigned automatically.
        await db.query(
          `INSERT INTO pms.rooms
          (property_id,room_type_id,room_number,status,operational_label_status,sort_order)
          VALUES($1,$2,'Repair','maintenance','verified',0),($1,$2,'Unlabelled','available','unverified',1),
            ($1,$2,'First','available','verified',2),
            ($1,$3,'Alpha','available','verified',5),($1,$3,'Zed','available','verified',1)`,
          [propertyId, types[0], types[1]],
        );
      // Only calendar upstream audit fixtures bypass FKs; holds and adoption use live constraints.
      await db.query("SET LOCAL session_replication_role=replica");
      await db.query(
        `INSERT INTO pms.operating_calendar_revisions
        (organization_id,property_id,calendar_revision,contract_version,property_profile_revision,
         property_time_zone,schedule_mode,recurring_period_count,room_binding_count,default_minimum_stay_nights,
         idempotency_key_id,domain_event_id,outbox_event_id,created_by_user_id,created_at,updated_at)
        VALUES($1,$2,1,'pms-operating-calendar.v1',1,'Europe/Berlin','year_round',0,2,1,
          gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),now(),now())`,
        [organizationId, propertyId],
      );
      await db.query(
        `INSERT INTO pms.operating_calendar_room_bindings
        (property_id,calendar_revision,room_type_id,source_room_facts_revision,source_room_units_revision,
         physical_capacity_count,starting_sellable_limit_count)
        SELECT $1,1,id,1,1,3,3 FROM unnest($2::uuid[]) id`,
        [propertyId, types],
      );
      await db.query("SET LOCAL session_replication_role=origin");
      await db.query(
        `INSERT INTO pms.inventory_days
        (property_id,room_type_id,stay_date,total_count,available_count,calendar_revision,inventory_revision,
         generated_sellable_limit_count,effective_sellable_limit_count,generated_source_revision,
         channel_source_revision,manual_source_revision,block_source_revision,booking_source_revision)
        SELECT $1,id,day,3,3,1,1,3,3,1,0,0,0,0 FROM unnest($2::uuid[]) id,
          unnest($3::date[]) day`,
        [
          propertyId,
          types,
          amended || scenario.startsWith("repository-date-change")
            ? ["2026-10-01", "2026-10-02", "2026-10-03", "2026-10-04"]
            : ["2026-10-01", "2026-10-02"],
        ],
      );
      await db.query(
        `INSERT INTO hotel_catalog.property_public_profile_read_model
        (property_id,public_id,display_name,canonical_slug,default_locale,supported_locales,profile_status)
        VALUES($1::uuid,($1::uuid)::text,'Synthetic adoption',($1::uuid)::text,'en',ARRAY['en'],'complete')`,
        [propertyId],
      );
      await db.query(
        `INSERT INTO distribution.public_hotel_bookability_profiles
        (property_id,public_id,canonical_slug,canonical_url,booking_base_url,timezone,
         default_currency,supported_currencies,profile_status,freshness_status,public_setup_completeness)
        VALUES($1::uuid,($1::uuid)::text,($1::uuid)::text,'https://example.test','https://example.test','Europe/Berlin','EUR',ARRAY['EUR'],
          'public','fresh','{"status":"ready"}')`,
        [propertyId],
      );
      await db.query(
        `INSERT INTO distribution.public_room_offer_snapshots
        (property_id,room_type_id,stay_date,public_offer_key,available_rooms,base_price_amount,currency,
         payment_options,freshness_status,occupancy,rate_summary)
        SELECT property_id,room_type_id,stay_date,room_type_id::text,3,100,'EUR',ARRAY['pay_at_property'],
          'fresh','{"maxAdults":2,"maxChildren":1,"maxOccupancy":3}','{"minStayNights":1}'
        FROM pms.inventory_days WHERE property_id=$1`,
        [propertyId],
      );
      const reserve = (stay: { checkIn: string; checkOut: string }, quoteSessionId: string) =>
        createTargetPmsInventoryReservationPort().reserveBundle!({
          propertyId,
          checkIn: stay.checkIn,
          checkOut: stay.checkOut,
          currency: "EUR",
          quoteSessionId,
          occurredAt: new Date("2026-09-01T00:02:00Z"),
          transaction: db,
          lines: types.map((roomTypeId, i) => ({
            roomTypeId,
            publicOfferKey: roomTypeId,
            roomCount: i === 0 ? 2 : 1,
          })),
        });
      // A moved stay holds only its amendment's rooms; its accepted holds were released.
      const movedStay = amended && scenario !== "amended-stale-booking";
      const bundle = await reserve(
        movedStay ? amendedStay : quote.stay,
        scenario.includes("amendment")
          ? `change-request:${changeId}`
          : scenario === "wrong-quote"
            ? randomUUID()
            : movedStay
              ? amendedQuoteId
              : quote.quoteId,
      );
      const receiptRows = (
        await db.query(
          `SELECT receipt_id,room_type_id FROM pms.inventory_reservation_receipts WHERE property_id=$1`,
          [propertyId],
        )
      ).rows;
      const acceptedReceipts = bundle.receipts.map((receipt) =>
        movedStay ? { ...receipt, receiptId: randomUUID() } : { ...receipt },
      );
      const acceptedBundle = { ...bundle, receipts: acceptedReceipts };
      if (scenario === "missing-token") acceptedReceipts.pop();
      if (scenario === "extra-token")
        acceptedReceipts.push({ ...bundle.receipts[0]!, receiptId: randomUUID() });
      if (scenario === "duplicate-token") acceptedReceipts.push(bundle.receipts[0]!);
      let acceptedOrg = organizationId;
      if (scenario === "wrong-organization" || scenario === "repository-wrong-organization") {
        acceptedOrg = randomUUID();
        await db.query(
          "INSERT INTO identity.organizations(id,kind,name,slug) VALUES($1::uuid,'hotel_group','Other synthetic',($1::uuid)::text)",
          [acceptedOrg],
        );
      }
      await db.query(
        `INSERT INTO booking.pricing_quotes(id,property_id,organization_id,request_id,request_hash,payload)
        VALUES($1,$2,$3,$4,$5,$6)`,
        [
          quote.quoteId,
          propertyId,
          acceptedOrg,
          f.command.requestId,
          hash(f.command.requestId),
          { quote },
        ],
      );
      await db.query(
        `INSERT INTO booking.guest_bookings
        (id,property_id,public_reference,lifecycle_status,payment_status,check_in,check_out,adults,children,room_count,currency,booking_metadata)
        VALUES($1::uuid,$2,($1::uuid)::text,'confirmed','unpaid',$3,$4,6,3,3,'EUR',$5)`,
        [
          bookingId,
          propertyId,
          quote.stay.checkIn,
          quote.stay.checkOut,
          {
            targetSource: "pricing_quote_draft",
            pricingQuoteId: quote.quoteId,
            pricingSelections: quote.stay.rooms,
            inventoryReservation: acceptedBundle,
          },
        ],
      );
      await db.query(
        `INSERT INTO platform.idempotency_keys
        (id,operation_scope,operation,key_hash,request_fingerprint_hash,status,tenant_scope,property_id,
         response_status_code,response_body_hash,completed_at,expires_at)
        VALUES($1,'booking','booking.pricing_quote.accept',$2,$3,'completed','property',$4,200,$3,now(),'infinity')`,
        [commandReceiptId, hash(f.command.requestId), fingerprint.slice(7), propertyId],
      );
      if (!["missing-acceptance", "repository-missing-acceptance"].includes(scenario) && !legacy)
        await db.query(
          `INSERT INTO booking.pricing_quote_acceptances
        (id,property_id,organization_id,pricing_quote_id,guest_booking_id,command_receipt_id,request_id,key_hash,
         request_fingerprint_hash,quote_snapshot,disclosure_json,disclosure_hash,guest_policy_source_revision,
         acceptance_command,inventory_reservation_bundle,billing_plan_snapshot,commission_terms_snapshot,finance_terms_captured_at,accepted_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'guest-policy:1',$13,$14,'fixed',$15,$16,$17)`,
          [
            acceptanceId,
            propertyId,
            acceptedOrg,
            quote.quoteId,
            bookingId,
            commandReceiptId,
            f.command.requestId,
            hash(f.command.requestId),
            fingerprint.slice(7),
            quote,
            f.disclosure.disclosureJson,
            `sha256:${hash(f.disclosure.disclosureJson)}`,
            acceptedCommand,
            acceptedBundle,
            f.finance.commissionTermsSnapshot,
            f.finance.financeTermsCapturedAt,
            // After the quote expired: the stored row no longer decodes (VAY-2110 fallback).
            scenario === "repository-stay-cancel-undecodable"
              ? "2026-09-01T00:20:00Z"
              : "2026-09-01T00:02:00Z",
          ],
        );
      // VAY-2110: date changes append amendments; adoption follows the latest one.
      let assignedStay: { checkIn: string; checkOut: string } = quote.stay;
      if (amended) {
        const amend = async (
          revision: number,
          stay: { checkIn: string; checkOut: string },
          quoteId: string,
          holds: typeof bundle,
        ) => {
          // The repriced quote keeps every room and changes only the dates.
          const amendedQuote = repricedQuote(quote, stay, quoteId);
          const requestId = randomUUID();
          await db.query(
            `INSERT INTO booking.pricing_quotes(id,property_id,organization_id,request_id,request_hash,payload)
            VALUES($1,$2,$3,$4,$5,$6)`,
            [quoteId, propertyId, acceptedOrg, requestId, hash(requestId), { quote: amendedQuote }],
          );
          await db.query(
            `INSERT INTO booking.pricing_acceptance_amendments
            (acceptance_id,property_id,organization_id,guest_booking_id,revision,edit_revision,
             pricing_quote_id,quote_snapshot,inventory_reservation_bundle,source,source_id)
            VALUES($1,$2,$3,$4,$5,$5,$6,$7,$8,'host_edit',$9)`,
            [
              acceptanceId,
              propertyId,
              acceptedOrg,
              bookingId,
              revision,
              quoteId,
              amendedQuote,
              holds,
              randomUUID(),
            ],
          );
        };
        const moveBooking = (
          stay: { checkIn: string; checkOut: string },
          quoteId: string,
          holds: typeof bundle,
          editRevision: number,
        ) => {
          assignedStay = stay;
          return db.query(
            `UPDATE booking.guest_bookings SET check_in=$2,check_out=$3,edit_revision=$4,
            booking_metadata=booking_metadata||jsonb_build_object('pricingQuoteId',$5::text,'inventoryReservation',$6::jsonb)
            WHERE id=$1`,
            [bookingId, stay.checkIn, stay.checkOut, editRevision, quoteId, holds],
          );
        };
        if (scenario === "amended-stale-booking") {
          // The booking still matches its acceptance exactly, which 0312 alone would accept.
          await amend(1, amendedStay, amendedQuoteId, await reserve(amendedStay, amendedQuoteId));
        } else if (scenario === "amended-earlier-revision") {
          // The booking matches revision 1, but revision 2 is the stay's current price.
          const earlierStay = { checkIn: "2026-10-01", checkOut: "2026-10-02" },
            earlierQuoteId = randomUUID(),
            earlierHolds = await reserve(earlierStay, earlierQuoteId);
          await amend(1, earlierStay, earlierQuoteId, earlierHolds);
          await amend(2, amendedStay, amendedQuoteId, bundle);
          await moveBooking(earlierStay, earlierQuoteId, earlierHolds, 1);
          // Readers see the stay as the latest amendment prices it, too.
          expect(
            await loadCurrentPricingAcceptance(db, { propertyId, guestBookingId: bookingId }),
          ).toMatchObject({
            revision: 2,
            editRevision: 2,
            pricingQuoteId: amendedQuoteId,
            quote: { stay: amendedStay },
          });
        } else {
          await amend(1, amendedStay, amendedQuoteId, bundle);
          await moveBooking(amendedStay, amendedQuoteId, bundle, 1);
        }
      }
      if (legacy) {
        await db.query(
          `INSERT INTO booking.quote_sessions
          (id,property_id,request_hash,public_quote_reference,requested_check_in,requested_check_out,currency,expires_at)
          VALUES($1::uuid,$2,'legacy',($1::uuid)::text,$3,$4,'EUR',now())`,
          [quote.quoteId, propertyId, quote.stay.checkIn, quote.stay.checkOut],
        );
        const metadata = {
          inventoryReservation: bundle,
          selectedOffer: { roomSelection: quote.stay.rooms },
          ...(scenario.includes("amendment")
            ? {
                inventoryQuoteSessionId: `change-request:${changeId}`,
                lastAcceptedChangeRequestId: changeId,
              }
            : {}),
        };
        await db.query(
          "UPDATE booking.guest_bookings SET quote_session_id=$2,booking_metadata=$3 WHERE id=$1",
          [bookingId, quote.quoteId, metadata],
        );
        if (scenario === "legacy-amendment")
          await db.query(
            `INSERT INTO booking.booking_change_requests
          (id,guest_booking_id,request_type,requested_by,status,decided_at,requested_changes)
          VALUES($1,$2,'date_change','guest','accepted',now(),$3)`,
            [
              changeId,
              bookingId,
              {
                requestedCheckIn: quote.stay.checkIn,
                requestedCheckOut: quote.stay.checkOut,
                pricingSnapshot: { selectedOffer: { roomSelection: quote.stay.rooms } },
              },
            ],
          );
      }
      if (scenario === "released" || scenario === "repository-released")
        await createTargetPmsInventoryReservationPort().release({
          propertyId,
          transaction: db,
          reservation: bundle,
          occurredAt: new Date("2026-09-01T00:03:00Z"),
        });
      if (scenario === "repository-suspended-entitlement")
        await db.query(
          "UPDATE identity.product_entitlements SET status='suspended' WHERE organization_id=$1",
          [organizationId],
        );
      await db.query("SAVEPOINT before_adoption");
      const snapshot = async () => ({
        receipts: (
          await db.query(
            "SELECT receipt_id,lifecycle_state,lifecycle_revision FROM pms.inventory_reservation_statuses WHERE property_id=$1 ORDER BY receipt_id",
            [propertyId],
          )
        ).rows,
        inventory: (
          await db.query(
            "SELECT room_type_id,stay_date,available_count,assigned_count,blocked_count FROM pms.inventory_days WHERE property_id=$1 ORDER BY room_type_id,stay_date",
            [propertyId],
          )
        ).rows,
        blocks: (
          await db.query(
            "SELECT id,status,source_assignment_id,source_inventory_reservation_receipt_id FROM pms.room_blocks WHERE property_id=$1 ORDER BY id",
            [propertyId],
          )
        ).rows,
        effects: (
          await db.query(
            `SELECT
              (SELECT count(*)::int FROM platform.domain_events WHERE property_id=$1) AS events,
              (SELECT count(*)::int FROM platform.outbox_events WHERE property_id=$1) AS outbox`,
            [propertyId],
          )
        ).rows[0],
      });
      const before = await snapshot();
      const acceptedPricingCommand = {
        contractVersion: "pms-accepted-pricing-reservation.v1" as const,
        acceptanceId,
        pricingQuoteId: quote.quoteId,
        guestBookingId: bookingId,
        propertyId,
        organizationId: acceptedOrg,
        acceptedAt: "2026-09-01T00:02:00.000Z",
        stay: { checkIn: quote.stay.checkIn, checkOut: quote.stay.checkOut },
        inventoryReservation: acceptedBundle,
        rooms: quote.stay.rooms.map((room, index) => ({
          position: index + 1,
          selectionId: room.selectionId,
          roomTypeId: room.roomTypeId,
          offerId: room.offerId,
          adults: room.guests.adults,
          childAgesAtCheckIn: room.guests.childAgesAtCheckIn,
        })),
      };
      const adopt = async () => {
        if (worker) {
          await db.query(
            `INSERT INTO platform.jobs
             (job_key,queue_name,job_type,tenant_scope,property_id,resource_product,
              resource_type,resource_id,correlation_id,payload)
             VALUES($1,$2,$3,'property',$4,'booking','guest_booking',$5,$6,$7)
             ON CONFLICT(queue_name,job_key) DO NOTHING`,
            [
              `pms:pricing-acceptance:${acceptanceId}:create:v1`,
              PMS_ACCEPTED_PRICING_QUEUE,
              PMS_ACCEPTED_PRICING_JOB_TYPE,
              propertyId,
              bookingId,
              acceptanceId,
              {
                version: PMS_ACCEPTED_PRICING_JOB_VERSION,
                propertyId,
                guestBookingId: bookingId,
                acceptanceId,
              },
            ],
          );
          return processNextPmsAcceptedPricingReservationJob(db, "worker:test");
        }
        if (repository)
          return createPgPmsAcceptedPricingReservationPort(db).adoptAcceptedPricingReservation(
            acceptedPricingCommand,
          );
        if (scenario === "changed-date")
          await db.query("UPDATE booking.guest_bookings SET check_out=check_out+1 WHERE id=$1", [
            bookingId,
          ]);
        if (scenario === "changed-count")
          await db.query("UPDATE booking.guest_bookings SET room_count=4 WHERE id=$1", [bookingId]);
        if (scenario === "edited")
          await db.query("UPDATE booking.guest_bookings SET edit_revision=1 WHERE id=$1", [
            bookingId,
          ]);
        if (scenario === "canceled")
          await db.query(
            "UPDATE booking.guest_bookings SET lifecycle_status='canceled' WHERE id=$1",
            [bookingId],
          );
        if (scenario === "missing-bundle")
          await db.query("UPDATE booking.guest_bookings SET booking_metadata='{}' WHERE id=$1", [
            bookingId,
          ]);
        for (const [i, selection] of quote.stay.rooms.entries()) {
          if (scenario === "partial" && i === 2) continue;
          const receiptId = receiptRows.find(
            (r) =>
              r.room_type_id === (scenario === "wrong-receipt" ? types[0] : selection.roomTypeId),
          )!.receipt_id;
          const physicalRoom = legacy ? randomUUID() : null;
          if (physicalRoom)
            await db.query(
              "INSERT INTO pms.rooms(id,property_id,room_type_id,room_number) VALUES($1::uuid,$2,$3,($1::uuid)::text)",
              [physicalRoom, propertyId, selection.roomTypeId],
            );
          await db.query(
            `INSERT INTO pms.operational_booking_assignments
            (property_id,guest_booking_id,room_type_id,position,assignment_status,source,stay_evidence_kind,
             check_in,check_out,adults,children,assignment_payload,room_id)
            VALUES($1,$2,$3,$4,'pending',$9,'exact',$5,$6,2,1,$7,$8)`,
            [
              propertyId,
              bookingId,
              selection.roomTypeId,
              i + 1,
              assignedStay.checkIn,
              assignedStay.checkOut,
              {
                ...(scenario === "channel-without-room"
                  ? { contractVersion: "channex-operational-assignment.v1" }
                  : {}),
                inventoryReservation: {
                  contractVersion: "pms-inventory-reservation-lifecycle.v1",
                  owner: "pms",
                  receiptId,
                },
                pricingAcceptance: {
                  acceptanceId,
                  selectionId: scenario === "wrong-selection" ? "wrong" : selection.selectionId,
                  offerId: selection.offerId,
                  childAgesAtCheckIn:
                    scenario === "wrong-ages" ? [1] : selection.guests.childAgesAtCheckIn,
                },
              },
              physicalRoom,
              scenario === "manual-without-room"
                ? "manual"
                : scenario === "channel-without-room"
                  ? "channel"
                  : "direct_booking",
            ],
          );
        }
        await db.query("SET CONSTRAINTS ALL IMMEDIATE");
      };
      // VAY-2205: room-night revenue as a paid card stay records it, three lines a night at uneven
      // prices (330.01), so the kept share needs rounding. Returns the stay dates.
      const roomLines = [types[0]!, types[1]!, types[0]!];
      const seedRoomNights = async () => {
        const stayDates: string[] = [];
        for (
          let day = Date.parse(`${quote.stay.checkIn}T00:00:00Z`);
          day < Date.parse(`${quote.stay.checkOut}T00:00:00Z`);
          day += 86_400_000
        )
          stayDates.push(new Date(day).toISOString().slice(0, 10));
        for (const roomTypeId of new Set(roomLines))
          await db.query(
            "INSERT INTO booking.nightly_revenue_room_scopes(property_id,room_type_id) VALUES($1,$2) ON CONFLICT DO NOTHING",
            [propertyId, roomTypeId],
          );
        for (const [night, stayDate] of stayDates.entries())
          for (const [index, roomTypeId] of roomLines.entries())
            await db.query(
              `INSERT INTO booking.nightly_revenue_evidence
                 (property_id,guest_booking_id,room_type_id,stay_date,recognized_on,currency,gross_room_amount,
                  occupied_room_nights,economic_event,lifecycle_state,source_kind,evidence_quality,source_revision,
                  line_position,corrects_evidence_id,command_key)
               VALUES($1,$2,$3,$4::date,$4::date,'EUR',$5::numeric,1,'room_night','confirmed','direct','exact',1,$6,NULL,$7)`,
              [
                propertyId,
                bookingId,
                roomTypeId,
                stayDate,
                ["100.01", "133.33", "96.67"][index],
                index + 1,
                `test-night:${night}:${index}`,
              ],
            );
        return stayDates;
      };
      // The hotel keeps 75% of what was paid, so the nights keep 75% of their room value as
      // retained revenue, split by room price and adding up exactly, on each stay date.
      const expectRetainedRevenue = async (stayDates: string[], keptMinor = 81000n) => {
        const roomValue = 330_01n * BigInt(stayDates.length);
        const retained = (
          await db.query(
            `SELECT stay_date::text AS "stayDate",recognized_on::text AS "recognizedOn",
               (gross_room_amount*100)::bigint::text AS cents,occupied_room_nights AS occupied,lifecycle_state AS state
             FROM booking.nightly_revenue_evidence WHERE guest_booking_id=$1 AND economic_event='retained_charge'`,
            [bookingId],
          )
        ).rows;
        expect(retained).toHaveLength(stayDates.length * roomLines.length);
        expect(retained.reduce((sum, row) => sum + BigInt(row.cents), 0n)).toBe(
          (roomValue * keptMinor * 2n + 108000n) / (108000n * 2n),
        );
        expect(
          retained.every((row) => row.recognizedOn === row.stayDate && row.occupied === 0),
        ).toBe(true);
        expect(new Set(retained.map((row) => row.state))).toEqual(new Set(["canceled"]));
      };
      if (
        [
          "complete",
          "legacy-initial",
          "legacy-amendment",
          "repository-complete",
          "repository-complete-two-rates",
          "repository-complete-auto-assign",
          "worker-complete",
          "amended-complete",
        ].includes(scenario)
      ) {
        expect(await adopt()).toEqual(
          worker
            ? "adopted"
            : repository
              ? { outcome: "adopted", guestBookingId: bookingId, acceptanceId }
              : undefined,
        );
        if (amended) {
          // The amended acceptance decodes: the accepted consent with the repriced quote and holds.
          const current = await loadCurrentPricingAcceptance(db, {
            propertyId,
            guestBookingId: bookingId,
          });
          expect(current).toMatchObject({
            revision: 1,
            editRevision: 1,
            pricingQuoteId: amendedQuoteId,
            quote: { quoteId: amendedQuoteId, stay: amendedStay },
            reservation: bundle,
          });
          expect(current!.acceptance.quote.quoteId).toBe(quote.quoteId);
        }
        const after = await snapshot();
        expect(
          after.receipts.every(
            (r) => r.lifecycle_state === "handed_off" && r.lifecycle_revision === 2,
          ),
        ).toBe(true);
        if (repository) {
          expect(after.inventory.map(({ available_count }) => available_count)).toEqual(
            before.inventory.map(({ available_count }) => available_count),
          );
          expect(after.inventory.map(({ assigned_count }) => assigned_count)).toEqual([2, 2, 1, 1]);
          expect(after.effects).toEqual({
            events: before.effects.events + 2,
            outbox: before.effects.outbox + 6,
          });
        } else expect(after.inventory).toEqual(before.inventory);
        if (worker) {
          expect(await adopt()).toBe("empty");
          expect(
            (
              await db.query(
                `SELECT status,attempts_count,job_metadata->>'outcome' AS outcome
                 FROM platform.jobs WHERE job_key=$1`,
                [`pms:pricing-acceptance:${acceptanceId}:create:v1`],
              )
            ).rows,
          ).toEqual([{ status: "succeeded", attempts_count: 1, outcome: "adopted" }]);
        }
        expect(
          after.blocks.every(
            (b) => b.source_assignment_id && b.source_inventory_reservation_receipt_id === null,
          ),
        ).toBe(true);
        if (repository) {
          // VAY-2361: the first type's second room finds its only eligible unit taken by the
          // first room on the same nights, so it stays unassigned.
          const auto = scenario === "repository-complete-auto-assign";
          expect(
            (
              await db.query(
                `SELECT position,assignment_status AS status,adults,children,room.room_number AS room
                 FROM pms.operational_booking_assignments assignment
                 LEFT JOIN pms.rooms room ON room.id=assignment.room_id
                 WHERE assignment.property_id=$1 AND assignment.guest_booking_id=$2
                 ORDER BY position`,
                [propertyId, bookingId],
              )
            ).rows,
          ).toEqual([
            {
              position: 1,
              status: auto ? "assigned" : "pending",
              adults: 2,
              children: 1,
              room: auto ? "First" : null,
            },
            {
              position: 2,
              status: auto ? "assigned" : "pending",
              adults: 2,
              children: 1,
              room: auto ? "Zed" : null,
            },
            { position: 3, status: "pending", adults: 2, children: 1, room: null },
          ]);
        }
        if (scenario === "repository-complete") {
          // VAY-2320: emails and Booking Admin name every booked room type, not the first one,
          // in room order (the names sort the other way round).
          await db.query(
            "UPDATE pms.room_types SET name=CASE WHEN id=$1 THEN 'Zeta Deluxe' ELSE 'Alpha Garden' END WHERE id=ANY($2::uuid[])",
            [types[0], types],
          );
          const snapshot = await loadBookingNotificationSnapshot(db, {
            propertyId,
            guestBookingId: bookingId,
          });
          expect(snapshot?.accommodation).toBe("2 × Zeta Deluxe + Alpha Garden");
          const listed = await createTargetBookingReservationsReadRepository({
            connectionString: url!,
            pool: db as never,
          }).listReservationsByPropertyId(propertyId, {
            limit: 10,
            offset: 0,
            canReadGuestContact: false,
          });
          expect(
            listed.reservations.find((reservation) => reservation.id === bookingId)?.roomLines,
          ).toEqual([
            { roomTypeId: types[0], roomName: "Zeta Deluxe", roomCount: 2 },
            { roomTypeId: types[1], roomName: "Alpha Garden", roomCount: 1 },
          ]);
        }
        if (scenario.endsWith("-two-rates"))
          // Each room keeps its own rate: the third room is the first type at the second rate.
          expect(
            (
              await db.query(
                `SELECT position,room_type_id::text AS "roomTypeId",
                   assignment_payload->'pricingAcceptance'->>'offerId' AS "offerId"
                 FROM pms.operational_booking_assignments
                 WHERE property_id=$1 AND guest_booking_id=$2 ORDER BY position`,
                [propertyId, bookingId],
              )
            ).rows,
          ).toEqual([
            { position: 1, roomTypeId: types[0], offerId: quote.stay.rooms[0]!.offerId },
            { position: 2, roomTypeId: types[1], offerId: quote.stay.rooms[1]!.offerId },
            { position: 3, roomTypeId: types[0], offerId: "second-rate" },
          ]);
        if (repository && !worker) {
          expect(await adopt()).toEqual({
            outcome: "replayed",
            guestBookingId: bookingId,
            acceptanceId,
          });
          expect(await snapshot()).toEqual(after);
          await db.query("SAVEPOINT invalid_replay");
          await db.query("SET LOCAL session_replication_role=replica");
          await db.query("DELETE FROM booking.pricing_quote_acceptances WHERE id=$1", [
            acceptanceId,
          ]);
          await db.query("SET LOCAL session_replication_role=origin");
          await expect(adopt()).rejects.toBeInstanceOf(PmsAcceptedPricingReservationConflict);
          expect(await snapshot()).toEqual(after);
          await db.query("ROLLBACK TO SAVEPOINT invalid_replay");
          await db.query("UPDATE booking.guest_bookings SET edit_revision=1 WHERE id=$1", [
            bookingId,
          ]);
          await expect(adopt()).rejects.toBeInstanceOf(PmsAcceptedPricingReservationConflict);
          expect(await snapshot()).toEqual(after);
          await db.query("ROLLBACK TO SAVEPOINT invalid_replay");
          await db.query("SAVEPOINT position_21");
          await db.query("SET LOCAL session_replication_role=replica");
          await db.query(
            `INSERT INTO pms.operational_booking_assignments
             (property_id,guest_booking_id,room_type_id,position,assignment_status,source,
              stay_evidence_kind,check_in,check_out,adults,children)
             VALUES($1,$2,$3,21,'pending','manual','exact',$4,$5,1,0)`,
            [propertyId, bookingId, types[0], quote.stay.checkIn, quote.stay.checkOut],
          );
          await db.query("ROLLBACK TO SAVEPOINT position_21");
        } else
          await db.query(
            "UPDATE pms.operational_booking_assignments SET updated_at=updated_at WHERE guest_booking_id=$1",
            [bookingId],
          );
        expect(await snapshot()).toEqual(after);
      } else if (
        [
          "repository-released",
          "repository-wrong-organization",
          "repository-missing-acceptance",
          "repository-suspended-entitlement",
        ].includes(scenario)
      ) {
        await expect(adopt()).rejects.toBeInstanceOf(PmsAcceptedPricingReservationConflict);
        expect(await snapshot()).toEqual(before);
      } else if (scenario.startsWith("repository-stay-cancel-guest-route")) {
        // The two partial-refund rooms keep 75% of 36000 each; the free one gives everything back,
        // the non-refundable one keeps all its 36000 (VAY-2320).
        const nonRefundableRoom = scenario.endsWith("-non-refundable-room");
        const fee = scenario.endsWith("-mixed-terms")
          ? "54000"
          : nonRefundableRoom
            ? "90000"
            : "81000";
        // VAY-2100: the guest cancels an adopted v2 stay online, end to end on real PostgreSQL.
        expect(await adopt()).toMatchObject({ outcome: "adopted" });
        await db.query(
          "INSERT INTO hotel_catalog.property_slugs(property_id,slug,purpose) VALUES($1,$2,'canonical')",
          [propertyId, propertyId],
        );
        if (scenario.endsWith("-suspended")) await suspend(db, propertyId);
        await db.query(
          `INSERT INTO booking.booking_guests(guest_booking_id,guest_role,first_name,last_name,email)
           VALUES($1,'booker','Jane','Guest','jane@example.test')`,
          [bookingId],
        );
        // The adapter's own transaction becomes a savepoint inside this test's transaction.
        const nested = {
          query: (text: string, values?: unknown[]) =>
            db.query(
              (
                {
                  BEGIN: "SAVEPOINT guest_cancel",
                  COMMIT: "RELEASE SAVEPOINT guest_cancel",
                  ROLLBACK: "ROLLBACK TO SAVEPOINT guest_cancel",
                } as Record<string, string>
              )[text] ?? text,
              values,
            ),
        };
        const adapter = createTargetBookingWebCheckoutAdapter({
          pool: nested as unknown as pg.Pool,
          connectionString: url!,
          externalChanges: externalBookingChanges,
          inventoryReservationPort: createTargetPmsInventoryReservationPort(),
        });
        const context = (key: string) => ({
          operation: "booking-cancel",
          requestId: `request-${key}`,
          correlationId: `correlation-${key}`,
          idempotencyKey: key,
          fingerprint: hash(key),
          occurredAt: new Date("2026-09-21T08:00:00Z"),
        });
        const guest = { guest_email: "jane@example.test" };
        await db.query("SAVEPOINT booked_hotel");
        await db.query(
          `INSERT INTO hotel_catalog.property_contact_channels
             (property_id,channel_type,value,source_system,purpose,is_public)
           VALUES($1,'email','stay@example.test','platform','guest',true),
                 ($1,'phone','+49 30 000000','platform','operations',false)`,
          [propertyId],
        );
        await db.query(
          `INSERT INTO hotel_catalog.property_policy_summaries
             (property_id,check_in_time,check_in_until,check_out_time)
           VALUES($1,'15:00','22:00','11:00')
           ON CONFLICT (property_id) DO UPDATE SET check_in_time=EXCLUDED.check_in_time,
             check_in_until=EXCLUDED.check_in_until, check_out_time=EXCLUDED.check_out_time`,
          [propertyId],
        );
        await db.query(
          `INSERT INTO hotel_catalog.property_locations(property_id,country_code,timezone)
           VALUES($1,'DE','Europe/Berlin')
           ON CONFLICT (property_id) DO UPDATE SET country_code='DE', timezone='Europe/Berlin'`,
          [propertyId],
        );
        // VAY-2320: the guest's booking lists each room with its own type, guests, meal and terms.
        const looked = (await adapter.lookup(
          propertyId,
          { bookingReference: bookingId, guestEmail: "jane@example.test" },
          context("l"),
        )) as { bookedRooms?: unknown; hotel?: unknown };
        // VAY-2739: the hotel's public contacts and arrival times come with a found booking only.
        expect(looked.hotel).toEqual({
          contact: { email: "stay@example.test", phone: "", whatsapp: "" },
          checkInTime: "15:00",
          checkInUntil: "22:00",
          checkOutFrom: null,
          checkOutTime: "11:00",
          timezone: "Europe/Berlin",
          country: "DE",
        });
        // A wrong email or reference looks the same as ever, and says nothing of the hotel.
        for (const [bookingReference, guestEmail] of [
          [bookingId, "other@example.test"],
          ["VAY-000000000000", "jane@example.test"],
        ])
          await expect(
            adapter.lookup(
              propertyId,
              { bookingReference, guestEmail },
              context(`l-${guestEmail}-${bookingReference}`),
            ),
          ).rejects.toMatchObject({ statusCode: 404, message: "Booking not found." });
        // With mixed terms the second room type is free until a week before arrival, or
        // non-refundable. A partial refund names its last refunding step, 7 days before (VAY-2428).
        expect(looked.bookedRooms).toEqual(
          [types[0], types[1], types[0]].map((roomTypeId) => ({
            roomTypeId,
            roomName: roomTypeId,
            mealPlan: quote.rooms[0]!.mealPlan,
            adults: 2,
            children: 1,
            cancellation:
              scenario.endsWith("-mixed-terms") && roomTypeId === types[1]
                ? { kind: "free_until_days_before_arrival", days: 7 }
                : nonRefundableRoom && roomTypeId === types[1]
                  ? { kind: "non_refundable" }
                  : { kind: "partial_refund", days: 7 },
          })),
        );
        await db.query("ROLLBACK TO SAVEPOINT booked_hotel");
        // VAY-2360: the confirmation page gets the booked terms the cancel route works from, and the
        // exact place, by the booking's id and the guest's email only.
        await db.query(
          `INSERT INTO hotel_catalog.property_locations
             (property_id,country_code,city,street_address,postal_code,latitude,longitude)
           VALUES($1,'LK','Ahangama','12 Matara Road','80650',5.973251,80.362548)
           ON CONFLICT (property_id) DO UPDATE SET country_code=EXCLUDED.country_code,
             city=EXCLUDED.city, street_address=EXCLUDED.street_address,
             postal_code=EXCLUDED.postal_code, latitude=EXCLUDED.latitude,
             longitude=EXCLUDED.longitude`,
          [propertyId],
        );
        const stay = (await adapter.getStay(propertyId, bookingId, guest, context("s"))) as {
          cancellation: { totalMinor: string; rooms: Array<Record<string, unknown>> } | null;
          places: unknown;
        };
        const accepted = (
          await db.query<{
            terms: Array<{ roomTypeId: string; offerId: string; cancellation: unknown }>;
          }>(
            `SELECT quote_snapshot->'evidence'->'terms' AS terms
             FROM booking.pricing_quote_acceptances WHERE guest_booking_id=$1`,
            [bookingId],
          )
        ).rows[0]!.terms;
        expect(stay).toMatchObject({
          version: "booking-stay.v1",
          cancellation: {
            checkIn: quote.stay.checkIn,
            // VAY-2392: the hotel's date it was booked on, from the acceptance.
            bookedOn: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
            currency: quote.stay.currency,
            timeZone: expect.any(String),
            totalMinor: "108000",
          },
          places: [
            {
              kind: "property",
              rooms: [types[0], types[1]],
              streetAddress: "12 Matara Road",
              city: "Ahangama",
              postalCode: "80650",
              countryCode: "LK",
              pin: { latitude: 5.973251, longitude: 80.362548 },
            },
          ],
        });
        expect(stay.cancellation!.rooms).toEqual(
          quote.stay.rooms.map((room) => ({
            selectionId: room.selectionId,
            roomTypeId: room.roomTypeId,
            roomName: room.roomTypeId,
            cancellation: accepted.find(
              (t) => t.roomTypeId === room.roomTypeId && t.offerId === room.offerId,
            )!.cancellation,
            subtotalMinor: "36000",
          })),
        );
        await expect(
          adapter.getStay(
            propertyId,
            bookingId,
            { guest_email: "other@example.test" },
            context("s2"),
          ),
        ).rejects.toMatchObject({ statusCode: 404 });
        // The exact place only once confirmed, as the email; no terms once a room has started or the
        // stay has ended.
        await db.query("SAVEPOINT stay_statuses");
        await db.query("SET LOCAL session_replication_role=replica");
        await db.query(
          "UPDATE booking.guest_bookings SET lifecycle_status='pending_payment' WHERE id=$1",
          [bookingId],
        );
        expect(await adapter.getStay(propertyId, bookingId, guest, context("s4"))).toMatchObject({
          cancellation: { totalMinor: "108000" },
          places: [],
        });
        await db.query(
          "UPDATE booking.guest_bookings SET lifecycle_status='confirmed' WHERE id=$1",
          [bookingId],
        );
        await db.query(
          `UPDATE pms.operational_booking_assignments SET assignment_status='checked_in'
           WHERE guest_booking_id=$1 AND position=2`,
          [bookingId],
        );
        expect(await adapter.getStay(propertyId, bookingId, guest, context("s5"))).toMatchObject({
          cancellation: null,
          places: [{ kind: "property" }],
        });
        await db.query(
          "UPDATE booking.guest_bookings SET lifecycle_status='canceled' WHERE id=$1",
          [bookingId],
        );
        expect(await adapter.getStay(propertyId, bookingId, guest, context("s6"))).toEqual({
          version: "booking-stay.v1",
          cancellation: null,
          places: [],
          extras: null,
        });
        await db.query("ROLLBACK TO SAVEPOINT stay_statuses");
        // VAY-2360 part 3: extras after booking, asked by the guest and answered by the hotel. The stay
        // moves a month ahead so the extras' notice can still be given.
        await db.query("SAVEPOINT extras");
        await db.query("SET LOCAL session_replication_role=replica");
        await db.query(
          `UPDATE booking.guest_bookings SET check_in=current_date+30, check_out=current_date+31
           WHERE id=$1`,
          [bookingId],
        );
        await db.query(
          "UPDATE hotel_catalog.property_locations SET timezone='Europe/Berlin' WHERE property_id=$1",
          [propertyId],
        );
        await db.query(
          `INSERT INTO hotel_catalog.property_contact_channels
             (property_id,channel_type,value,source_system,purpose)
           VALUES($1,'email','host@example.test','platform','operations')`,
          [propertyId],
        );
        const [transfer, breakfast, late] = [randomUUID(), randomUUID(), randomUUID()];
        // The group transfer takes up to 4 guests: checkout refuses it for this party, and so does this.
        await db.query(
          `INSERT INTO booking.addon_definitions
             (id,property_id,name,pricing_model,price_amount,currency,metadata,public_visible)
           VALUES($1,$5,'Airport transfer','per_stay',25,'EUR','{}',true),
                 ($2,$5,'Breakfast','per_guest_night',12,'EUR','{}',true),
                 ($3,$5,'Late check-out','per_stay',10,'EUR','{"leadTimeHours":168}',true),
                 ($4,$5,'Staff only','per_stay',1,'EUR','{}',false),
                 ($6,$5,'Group transfer','per_stay',40,'EUR','{"maxGuests":4}',true)`,
          [transfer, breakfast, late, randomUUID(), propertyId, randomUUID()],
        );
        type StayExtras = {
          offered: Array<{ addonId: string; name: string; amountMinor: string }>;
          request: { id: string; status: string } | null;
          accepted: Array<{ addonId: string }>;
        };
        const stayExtras = async (key: string) =>
          (
            (await adapter.getStay(propertyId, bookingId, guest, context(key))) as {
              extras: StayExtras;
            }
          ).extras;
        // 9 guests (6 adults, 3 children) for one night; nothing else in the request yet.
        expect(await stayExtras("e1")).toEqual({
          offered: [
            expect.objectContaining({
              addonId: transfer,
              name: "Airport transfer",
              amountMinor: "2500",
            }),
            expect.objectContaining({
              addonId: breakfast,
              name: "Breakfast",
              amountMinor: "10800",
            }),
            expect.objectContaining({ addonId: late, name: "Late check-out", amountMinor: "1000" }),
          ],
          request: null,
          accepted: [],
        });
        // VAY-2434: a date change that held the booking's row while the request waited for it. Here it
        // lands just as the request takes that lock (one connection, so nothing waits): the order a race
        // leaves. The extras are priced for the two nights the stay has now, not the one it had.
        await db.query("SAVEPOINT extras_race");
        let moved = false;
        const racing = createTargetBookingWebCheckoutAdapter({
          pool: {
            query: async (text: string, values?: unknown[]) => {
              if (
                !moved &&
                /FROM booking\.guest_bookings\s+WHERE id = \$1::uuid\s+FOR UPDATE/.test(text)
              ) {
                moved = true;
                await db.query(
                  "UPDATE booking.guest_bookings SET check_out = check_out + 1 WHERE id=$1",
                  [bookingId],
                );
              }
              return nested.query(text, values);
            },
          } as unknown as pg.Pool,
          connectionString: url!,
          externalChanges: externalBookingChanges,
          inventoryReservationPort: createTargetPmsInventoryReservationPort(),
        });
        const raced = (await racing.requestExtras(
          propertyId,
          bookingId,
          { guest_email: "jane@example.test", addonIds: [breakfast] },
          context("e-race"),
        )) as { request: { totalMinor: string } };
        expect(moved).toBe(true);
        // Breakfast for 9 guests: 2 nights × €108, not the 1 night read before the lock.
        expect(raced.request.totalMinor).toBe("21600");
        await db.query("ROLLBACK TO SAVEPOINT extras_race");
        const asked = (await adapter.requestExtras(
          propertyId,
          bookingId,
          { guest_email: "jane@example.test", addonIds: [transfer, breakfast] },
          context("e2"),
        )) as { request: { id: string; status: string; totalMinor: string } };
        expect(asked.request).toMatchObject({ status: "pending", totalMinor: "13300" });
        await expect(
          adapter.requestExtras(
            propertyId,
            bookingId,
            { guest_email: "jane@example.test", addonIds: [late] },
            context("e3"),
          ),
        ).rejects.toMatchObject({ statusCode: 409, code: "EXTRAS_REQUEST_PENDING" });
        const sentTo = async (jobType: string) =>
          (
            await db.query<{ to: string; text: string }>(
              `SELECT payload->>'to' AS "to", payload->>'text' AS text FROM platform.jobs
               WHERE job_type=$1 AND resource_id=$2`,
              [jobType, bookingId],
            )
          ).rows;
        expect(await sentTo("email.booking-host-extras-requested")).toEqual([
          expect.objectContaining({ to: "host@example.test" }),
        ]);
        expect(await adapter.findExtrasRequests!(propertyId, bookingId)).toEqual([
          expect.objectContaining({ id: asked.request.id, status: "pending" }),
        ]);
        // What's asked for isn't offered again.
        expect((await stayExtras("e4")).offered.map((offer) => offer.addonId)).toEqual([late]);
        const decision = (key: string) => ({
          actorUserId: null as unknown as string,
          requestId: key,
          correlationId: key,
          idempotencyKey: key,
          fingerprint: hash(key),
          occurredAt: new Date(),
        });
        // VAY-2560: the answer is an AI's that a person said Yes to: the booking says who.
        const approver = randomUUID();
        await db.query("INSERT INTO identity.users(id,email,status) VALUES($1,$2,'active')", [
          approver,
          `${approver}@example.test`,
        ]);
        const operationId = (
          await db.query<{ id: string }>(
            `INSERT INTO platform.ai_operations
               (organization_id, property_id, user_id, surface, connection_id, client, action,
                action_version, action_group, business_key, arguments, status, lease_owner,
                lease_expires_at, started_at)
             VALUES ($1, $2, $3, 'mcp', $4, 'claude.ai', 'booking_extras_accept', 1, 'ask', $5,
                     $6::jsonb, 'running', 'test', now() + interval '1 minute', now())
             RETURNING id::text`,
            [
              organizationId,
              propertyId,
              approver,
              randomUUID(),
              randomBytes(32).toString("hex"),
              JSON.stringify({ requestId: asked.request.id }),
            ],
          )
        ).rows[0]!.id;
        const accept = () =>
          adapter.decideExtrasRequest!(propertyId, bookingId, asked.request.id, "accept", null, {
            ...decision("d1"),
            actorUserId: approver,
            aiChange: { operationId, organizationId },
          });
        expect(await accept()).toMatchObject({ status: "accepted", totalMinor: "13300" });
        // The same answer again changes nothing; another answer is refused.
        expect(await accept()).toMatchObject({ status: "accepted" });
        // One guest-hidden mark, with no status, however often the answer is sent.
        expect(
          (
            await db.query(
              `SELECT to_status, public_visible, event_payload FROM booking.booking_status_events
                WHERE guest_booking_id=$1 AND event_type='guest_booking.ai_change'`,
              [bookingId],
            )
          ).rows,
        ).toEqual([
          {
            to_status: null,
            public_visible: false,
            event_payload: {
              action: "booking_extras_accept",
              madeByAi: { operationId, approvedByUserId: approver },
            },
          },
        ]);
        await expect(
          adapter.decideExtrasRequest!(
            propertyId,
            bookingId,
            asked.request.id,
            "decline",
            "Full",
            decision("d2"),
          ),
        ).rejects.toMatchObject({ statusCode: 409 });
        expect(await sentTo("email.booking-extras-accepted")).toEqual([
          expect.objectContaining({
            to: "jane@example.test",
            text: expect.stringContaining("You pay 133 EUR at the hotel"),
          }),
        ]);
        // Accepted extras stay listed, to charge at check-in, and can't be asked for twice.
        expect(await stayExtras("e5")).toMatchObject({
          offered: [{ addonId: late }],
          request: { id: asked.request.id, status: "accepted" },
          accepted: [{ addonId: transfer }, { addonId: breakfast }],
        });
        await expect(
          adapter.requestExtras(
            propertyId,
            bookingId,
            { guest_email: "jane@example.test", addonIds: [transfer] },
            context("e6"),
          ),
        ).rejects.toMatchObject({ statusCode: 409, code: "EXTRAS_NOT_OFFERED" });
        // A host address that isn't an email gets no email; the request still reaches the PMS page.
        await db.query(
          "UPDATE hotel_catalog.property_contact_channels SET value='front desk' WHERE property_id=$1",
          [propertyId],
        );
        const again = (await adapter.requestExtras(
          propertyId,
          bookingId,
          { guest_email: "jane@example.test", addonIds: [late] },
          context("e7"),
        )) as { request: { id: string } };
        expect(await sentTo("email.booking-host-extras-requested")).toHaveLength(1);
        expect(await stayExtras("e8")).toMatchObject({
          request: { id: again.request.id, status: "pending" },
          accepted: [{ addonId: transfer }, { addonId: breakfast }],
        });
        expect(
          (await adapter.findExtrasRequests!(propertyId, bookingId)).map(
            (item) => (item as { status: string }).status,
          ),
        ).toEqual(["pending", "accepted"]);
        // Once the stay is cancelled its waiting request can't be answered.
        await db.query(
          "UPDATE booking.guest_bookings SET lifecycle_status='canceled' WHERE id=$1",
          [bookingId],
        );
        await expect(
          adapter.decideExtrasRequest!(
            propertyId,
            bookingId,
            again.request.id,
            "accept",
            null,
            decision("d3"),
          ),
        ).rejects.toMatchObject({ statusCode: 409 });
        await db.query("ROLLBACK TO SAVEPOINT extras");
        // Never by a booking reference: those are what the lookup's limit guards.
        await expect(
          adapter.getStay(propertyId, "VAY-7C2F4A9E1B3D", guest, context("s3")),
        ).rejects.toMatchObject({ statusCode: 404 });
        const stayDates = nonRefundableRoom ? await seedRoomNights() : [];
        const preview = (await adapter.cancelPreview(
          propertyId,
          bookingId,
          guest,
          context("p"),
        )) as Record<string, unknown>;
        expect(preview).toMatchObject({
          amountPaid: 0,
          refundAmount: 0,
          refundPercentage: 0,
          cancellationFeeAmount: Number(fee) / 100,
          bookedTermsOutcome: { retainedMinor: fee, refundMinor: String(108000 - Number(fee)) },
        });
        // VAY-2320: each room, named, with what its own terms give back and keep (36000 each).
        if (nonRefundableRoom)
          expect(preview["rooms"]).toEqual([
            {
              roomName: types[0],
              rule: "partial_refund",
              refundPercent: 25,
              refundAmount: 90,
              keptAmount: 270,
            },
            {
              roomName: types[1],
              rule: "non_refundable",
              refundPercent: 0,
              refundAmount: 0,
              keptAmount: 360,
            },
            {
              roomName: types[0],
              rule: "partial_refund",
              refundPercent: 25,
              refundAmount: 90,
              keptAmount: 270,
            },
          ]);
        await hostContact(db, propertyId);
        await expect(
          adapter.cancel(
            propertyId,
            bookingId,
            { ...guest, expected_cancellation_fee_minor: "0" },
            context("stale"),
          ),
        ).rejects.toMatchObject({ statusCode: 409 });
        // VAY-2476: the refused cancel queued no email.
        expect(await cancelEmails(db, bookingId)).toEqual([]);
        for (const key of ["c", "c"])
          await adapter.cancel(
            propertyId,
            bookingId,
            { ...guest, expected_cancellation_fee_minor: fee },
            context(key),
          );
        await expect(
          adapter.cancel(
            propertyId,
            bookingId,
            { ...guest, expected_cancellation_fee_minor: fee },
            context("c2"),
          ),
        ).rejects.toMatchObject({ statusCode: 409, code: "BOOKING_NOT_CHANGEABLE" });
        // VAY-2476: one email each to the guest and the hotel, however often the cancel is sent.
        // Nothing was paid online: what the terms keep is a fee the hotel may charge.
        const feeText = `${(Number(fee) / 100).toFixed(2)} EUR`;
        // The guest's email writes amounts grouped and without empty cents (VAY-2707).
        const guestFee = `${new Intl.NumberFormat("en-GB", { maximumFractionDigits: 2, minimumFractionDigits: Number(fee) % 100 ? 2 : 0 }).format(Number(fee) / 100)} EUR`;
        expect(await cancelEmails(db, bookingId)).toEqual([
          {
            type: "email.booking-canceled",
            to: "jane@example.test",
            text: expect.stringContaining(
              `You canceled your booking at Synthetic adoption.\n\nNo payment was collected, so there is nothing to refund. Under your booking terms, the property may charge a cancellation fee of ${guestFee}.`,
            ),
          },
          {
            type: "email.booking-host-booking-canceled",
            to: "host@example.test",
            text: expect.stringContaining(
              `Nothing was paid online. Under the booking's terms you may charge a cancellation fee of ${feeText}.`,
            ),
          },
        ]);
        // The adapter commit became a savepoint release: run the deferred checks a commit would.
        await db.query("SET CONSTRAINTS ALL IMMEDIATE");
        const event = await db.query(
          `SELECT booking.lifecycle_status AS status, event.event_payload->'cancellationOutcome'->>'retainedMinor' AS fee
           FROM booking.guest_bookings booking JOIN booking.booking_status_events event
             ON event.guest_booking_id=booking.id AND event.event_type='guest_booking.canceled'
           WHERE booking.id=$1`,
          [bookingId],
        );
        expect(event.rows).toEqual([{ status: "canceled", fee }]);
        if (nonRefundableRoom) {
          // The cancel event keeps each room's type and what it kept.
          const rooms = await db.query(
            `SELECT room->>'roomTypeId' AS "roomTypeId", room->>'retainedMinor' AS kept
             FROM booking.booking_status_events event,
               jsonb_array_elements(event.event_payload->'cancellationOutcome'->'rooms') room
             WHERE event.guest_booking_id=$1 AND event.event_type='guest_booking.canceled'`,
            [bookingId],
          );
          expect(rooms.rows).toEqual([
            { roomTypeId: types[0], kept: "27000" },
            { roomTypeId: types[1], kept: "36000" },
            { roomTypeId: types[0], kept: "27000" },
          ]);
          // Nothing was paid, so nothing is kept as revenue: every night is cleared to zero.
          const nights = await db.query(
            `SELECT count(*) FILTER (WHERE economic_event='retained_charge')::int AS retained,
               SUM(gross_room_amount) = 0 AS "netZero", SUM(occupied_room_nights)::int AS occupied,
               count(*) FILTER (WHERE economic_event='room_night')::int AS nights,
               count(*) FILTER (WHERE economic_event='occupancy_adjustment')::int AS cleared
             FROM booking.nightly_revenue_evidence WHERE guest_booking_id=$1`,
            [bookingId],
          );
          expect(nights.rows).toEqual([
            {
              retained: 0,
              netZero: true,
              occupied: 0,
              nights: stayDates.length * 3,
              cleared: stayDates.length * 3,
            },
          ]);
        }
        const assignments = await db.query(
          "SELECT DISTINCT assignment_status AS status FROM pms.operational_booking_assignments WHERE guest_booking_id=$1",
          [bookingId],
        );
        expect(assignments.rows).toEqual([{ status: "canceled" }]);
        const freed = await snapshot();
        expect(freed.inventory.map(({ assigned_count }) => assigned_count)).toEqual([0, 0, 0, 0]);
        expect(freed.inventory.map(({ available_count }) => available_count)).toEqual([3, 3, 3, 3]);
        // Nothing consumes pms.reservation.cancel; no PMS handoff is staged for a v2 stay.
        const jobs = await db.query(
          "SELECT job_type FROM platform.jobs WHERE resource_id=$1 AND job_type LIKE 'pms.%'",
          [bookingId],
        );
        expect(jobs.rows).toEqual([]);
      } else if (scenario.startsWith("repository-stay-cancel-guest-paid-card")) {
        // VAY-2205: the guest cancels a paid card stay online; the cancel records the refund its
        // terms owe, and money moves only once Stripe answers (after the commit).
        // VAY-2320: with a non-refundable room, only the partial-refund rooms give back 25%.
        const kept = scenario.endsWith("-non-refundable-room") ? 90000 : 81000;
        const back = 108000 - kept;
        expect(await adopt()).toMatchObject({ outcome: "adopted" });
        await db.query(
          "INSERT INTO hotel_catalog.property_slugs(property_id,slug,purpose) VALUES($1,$2,'canonical')",
          [propertyId, propertyId],
        );
        if (scenario.endsWith("-suspended")) await suspend(db, propertyId);
        await db.query(
          `INSERT INTO booking.booking_guests(guest_booking_id,guest_role,first_name,last_name,email)
           VALUES($1,'booker','Jane','Guest','jane@example.test')`,
          [bookingId],
        );
        const accountId = randomUUID(),
          paymentId = randomUUID();
        await db.query(
          `INSERT INTO finance.payment_provider_accounts(id,property_id,account_scope,provider,provider_account_id,status)
           VALUES($1,$2,'property','stripe',$3,'active')`,
          [accountId, propertyId, `acct_${bookingId.slice(0, 8)}`],
        );
        await db.query(
          `INSERT INTO finance.payments(id,property_id,guest_booking_id,provider_account_id,payment_kind,payment_method,
             status,amount,net_amount,currency,provider_payment_intent_id,visibility_class,paid_at,payment_metadata)
           VALUES($1,$2,$3,$4,'full','card','paid',1080,1080,'EUR',$5,'pms_finance',now(),'{"chargeType":"direct"}')`,
          [paymentId, propertyId, bookingId, accountId, `pi_${bookingId.slice(0, 8)}`],
        );
        await db.query(
          `UPDATE booking.guest_bookings SET payment_status='paid',active_card_payment_id=$2,
             booking_metadata=booking_metadata || '{"paymentMethod":"card"}' WHERE id=$1`,
          [bookingId, paymentId],
        );
        const stayDates = await seedRoomNights();
        // Each transaction (the cancel's, then the refund's after it) becomes a savepoint here.
        const savepointed = (name: string) => (text: string, values?: unknown[]) =>
          db.query(
            (
              {
                BEGIN: `SAVEPOINT ${name}`,
                COMMIT: `RELEASE SAVEPOINT ${name}`,
                ROLLBACK: `ROLLBACK TO SAVEPOINT ${name}`,
              } as Record<string, string>
            )[text] ?? text,
            values,
          );
        const nested = {
          query: savepointed("guest_cancel"),
          connect: async () => ({ query: savepointed("card_refund"), release: () => undefined }),
        };
        const createRefund = vi.fn(
          async (input: { amountMinor: number; commandId: string; paymentIntentId: string }) => ({
            refundId: "re_guest_cancel",
            status: "succeeded",
            amountMinor: input.amountMinor,
            currency: "EUR",
            paymentIntentId: input.paymentIntentId,
            commandId: input.commandId,
            failureReason: null,
          }),
        );
        const adapter = (stripe: boolean) =>
          createTargetBookingWebCheckoutAdapter({
            pool: nested as unknown as pg.Pool,
            connectionString: url!,
            externalChanges: externalBookingChanges,
            inventoryReservationPort: createTargetPmsInventoryReservationPort(),
            ...(stripe
              ? {
                  stripePaymentProvider: {
                    createRefund,
                    listRefunds: vi.fn(async () => []),
                    retrieveRefund: vi.fn(),
                  } as never,
                }
              : {}),
          });
        const context = (key: string) => ({
          operation: "booking-cancel",
          requestId: `request-${key}`,
          correlationId: `correlation-${key}`,
          idempotencyKey: key,
          fingerprint: hash(key),
          occurredAt: new Date("2026-09-21T08:00:00Z"),
        });
        const guest = { guest_email: "jane@example.test" };
        // Without Stripe, card refunds can't run: a paid stay stays refused online.
        await expect(
          adapter(false).cancelPreview(propertyId, bookingId, guest, context("p0")),
        ).rejects.toMatchObject({ statusCode: 409 });
        expect(
          await adapter(true).cancelPreview(propertyId, bookingId, guest, context("p")),
        ).toMatchObject({
          amountPaid: 1080,
          refundAmount: back / 100,
          refundPercentage: Math.round((back / 108000) * 100),
          cancellationFeeAmount: kept / 100,
          bookedTermsOutcome: { retainedMinor: String(kept), refundMinor: String(back) },
        });
        await hostContact(db, propertyId);
        const cancel = adapter(true);
        for (const key of ["c", "c"])
          await cancel.cancel(
            propertyId,
            bookingId,
            { ...guest, expected_cancellation_fee_minor: String(kept) },
            context(key),
          );
        await expect(
          cancel.cancel(
            propertyId,
            bookingId,
            { ...guest, expected_cancellation_fee_minor: String(kept) },
            context("c2"),
          ),
        ).rejects.toMatchObject({ statusCode: 409, code: "BOOKING_NOT_CHANGEABLE" });
        await db.query("SET CONSTRAINTS ALL IMMEDIATE");
        // VAY-2476: the guest reads the refund the cancel staged, the hotel what it keeps; once.
        const eur = (minor: number) => `${(minor / 100).toFixed(2)} EUR`;
        const guestEur = (minor: number) =>
          `${new Intl.NumberFormat("en-GB", { maximumFractionDigits: 2, minimumFractionDigits: minor % 100 ? 2 : 0 }).format(minor / 100)} EUR`;
        expect(await cancelEmails(db, bookingId)).toEqual([
          {
            type: "email.booking-canceled",
            to: "jane@example.test",
            text: expect.stringContaining(
              `You will receive a partial refund of ${guestEur(back)} (${Math.round((back / 108000) * 100)}%).`,
            ),
          },
          {
            type: "email.booking-host-booking-canceled",
            to: "host@example.test",
            text: expect.stringContaining(
              `Paid by card: ${eur(108000)}\n\nRefund to the guest's card: ${eur(back)}\n\nYou keep: ${eur(kept)}`,
            ),
          },
        ]);
        expect(
          (
            await db.query(
              `SELECT booking.lifecycle_status AS status,booking.payment_status AS paid,
                 payment.status AS payment,payment.refunded_amount::text AS refunded
               FROM booking.guest_bookings booking JOIN finance.payments payment ON payment.id=booking.active_card_payment_id
               WHERE booking.id=$1`,
              [bookingId],
            )
          ).rows,
        ).toEqual([
          {
            status: "canceled",
            paid: "paid",
            payment: "partially_refunded",
            refunded: (back / 100).toFixed(2),
          },
        ]);
        await expectRetainedRevenue(stayDates, BigInt(kept));
        // One refund for the replayed cancel, asked of Stripe once after the commit and settled.
        expect(createRefund).toHaveBeenCalledOnce();
        expect(createRefund.mock.calls[0]![0]).toMatchObject({ amountMinor: back });
        expect(
          (
            await db.query(
              `SELECT status,requested_by,amount::text AS amount,amount_minor::text AS minor
               FROM finance.card_refund_commands WHERE guest_booking_id=$1`,
              [bookingId],
            )
          ).rows,
        ).toEqual([
          {
            status: "succeeded",
            requested_by: "guest",
            amount: (back / 100).toFixed(2),
            minor: String(back),
          },
        ]);
      } else if (
        scenario === "repository-stay-cancel-guest-paid-bank-transfer-non-refundable-room"
      ) {
        // VAY-2320: a bank transfer can't be paid back online, so a paid mixed stay still asks the
        // guest to contact the hotel, and nothing changes.
        expect(await adopt()).toMatchObject({ outcome: "adopted" });
        await db.query(
          "INSERT INTO hotel_catalog.property_slugs(property_id,slug,purpose) VALUES($1,$2,'canonical')",
          [propertyId, propertyId],
        );
        await db.query(
          `INSERT INTO booking.booking_guests(guest_booking_id,guest_role,first_name,last_name,email)
           VALUES($1,'booker','Jane','Guest','jane@example.test')`,
          [bookingId],
        );
        await db.query(
          `INSERT INTO finance.payments(property_id,guest_booking_id,source_system,payment_kind,payment_method,status,
             amount,fee_amount,net_amount,refunded_amount,currency,visibility_class,paid_at)
           VALUES($1,$2,'finance','manual','bank_transfer','paid',1080,0,1080,0,'EUR','pms_finance',now())`,
          [propertyId, bookingId],
        );
        await db.query(
          `UPDATE booking.guest_bookings SET payment_status='paid',
             booking_metadata=booking_metadata || '{"paymentMethod":"bank_transfer"}' WHERE id=$1`,
          [bookingId],
        );
        const nested = {
          query: (text: string, values?: unknown[]) =>
            db.query(
              (
                {
                  BEGIN: "SAVEPOINT guest_cancel",
                  COMMIT: "RELEASE SAVEPOINT guest_cancel",
                  ROLLBACK: "ROLLBACK TO SAVEPOINT guest_cancel",
                } as Record<string, string>
              )[text] ?? text,
              values,
            ),
        };
        const adapter = createTargetBookingWebCheckoutAdapter({
          pool: nested as unknown as pg.Pool,
          connectionString: url!,
          externalChanges: externalBookingChanges,
          inventoryReservationPort: createTargetPmsInventoryReservationPort(),
        });
        const context = (key: string) => ({
          operation: "booking-cancel",
          requestId: `request-${key}`,
          correlationId: `correlation-${key}`,
          idempotencyKey: key,
          fingerprint: hash(key),
          occurredAt: new Date("2026-09-21T08:00:00Z"),
        });
        const guest = { guest_email: "jane@example.test" };
        const refused = { statusCode: 409, code: "BOOKING_CANCEL_NOT_ONLINE" };
        await expect(
          adapter.cancelPreview(propertyId, bookingId, guest, context("p")),
        ).rejects.toMatchObject(refused);
        await expect(
          adapter.cancel(
            propertyId,
            bookingId,
            { ...guest, expected_cancellation_fee_minor: "90000" },
            context("c"),
          ),
        ).rejects.toMatchObject(refused);
        const kept = await db.query(
          `SELECT booking.lifecycle_status AS status,
             (SELECT array_agg(DISTINCT assignment_status) FROM pms.operational_booking_assignments
              WHERE guest_booking_id=booking.id)::text AS assignments
           FROM booking.guest_bookings booking WHERE booking.id=$1`,
          [bookingId],
        );
        expect(kept.rows).toEqual([{ status: "confirmed", assignments: "{pending}" }]);
        // VAY-2476: a refused cancel tells nobody.
        expect(await cancelEmails(db, bookingId)).toEqual([]);
      } else if (scenario === "repository-stay-cancel-host-guest-request") {
        // VAY-2100: PMS staff cancel an adopted v2 stay because the guest asked.
        expect(await adopt()).toMatchObject({ outcome: "adopted" });
        await db.query(
          `UPDATE booking.guest_bookings
           SET booking_metadata=booking_metadata || '{"paymentMethod":"pay_at_property"}' WHERE id=$1`,
          [bookingId],
        );
        // The guest who booked: a guest without an email gets no email at all (VAY-2525).
        await db.query(
          `INSERT INTO booking.booking_guests(guest_booking_id,guest_role,first_name,last_name,email)
           VALUES($1,'booker','Jane','Guest','jane@example.test')`,
          [bookingId],
        );
        const actorUserId = randomUUID();
        await db.query("INSERT INTO identity.users(id,email,status) VALUES($1,$2,'active')", [
          actorUserId,
          `${actorUserId}@example.test`,
        ]);
        const nested = {
          query: (text: string, values?: unknown[]) =>
            db.query(
              (
                {
                  BEGIN: "SAVEPOINT host_cancel",
                  COMMIT: "RELEASE SAVEPOINT host_cancel",
                  ROLLBACK: "ROLLBACK TO SAVEPOINT host_cancel",
                } as Record<string, string>
              )[text] ?? text,
              values,
            ),
        };
        const actions = createBookingHostActions({
          pool: nested as unknown as pg.Pool,
          inventory: createTargetPmsInventoryReservationPort(),
          guards: targetBookingHostActionGuards,
          now: () => new Date("2026-09-21T08:00:00Z"),
        });
        const hostScope = { propertyId, bookingId, actorUserId };
        const hostPreview = await actions.preview(hostScope, {
          action: "cancel",
          reason: "Guest emailed",
          cancellationKind: "guest_request",
        });
        expect(hostPreview.impact.cancellationOutcome).toMatchObject({
          daysBeforeCheckIn: 10,
          retainedMinor: "81000",
        });
        await actions.apply(hostScope, hostPreview.previewId, "host-guest-request");
        await db.query("SET CONSTRAINTS ALL IMMEDIATE");
        const cancelled = await db.query(
          `SELECT booking.cancellation_reason AS reason,
             event.event_payload->'cancellationOutcome'->>'retainedMinor' AS fee
           FROM booking.guest_bookings booking JOIN booking.booking_status_events event
             ON event.guest_booking_id=booking.id AND event.event_type='guest_booking.canceled'
           WHERE booking.id=$1`,
          [bookingId],
        );
        expect(cancelled.rows).toEqual([{ reason: "guest_request", fee: "81000" }]);
        // VAY-2476: a hotel cancel still emails only the guest, as before.
        expect(await cancelEmails(db, bookingId)).toEqual([
          expect.objectContaining({
            type: "email.booking-canceled",
            text: expect.stringContaining("We've canceled your booking at Synthetic adoption."),
          }),
        ]);
        const assignments = await db.query(
          "SELECT DISTINCT assignment_status AS status FROM pms.operational_booking_assignments WHERE guest_booking_id=$1",
          [bookingId],
        );
        expect(assignments.rows).toEqual([{ status: "canceled" }]);
        const read = await createTargetPmsOperationsReadRepository({
          connectionString: url!,
          pool: db,
        }).findReservationByGuestBookingId(propertyId, bookingId);
        expect(read?.cancellationOutcome).toMatchObject({ retainedMinor: "81000" });
        // Nothing consumes pms.reservation.*; no PMS handoff is staged for a v2 stay.
        const jobs = await db.query(
          "SELECT job_type FROM platform.jobs WHERE resource_id=$1 AND job_type LIKE 'pms.%'",
          [bookingId],
        );
        expect(jobs.rows).toEqual([]);
      } else if (scenario === "repository-stay-cancel-host-paid-card") {
        // VAY-2205: PMS staff cancel a paid card stay; a property cancel would refund everything, a
        // guest request what the booked terms don't keep. Money moves only once Stripe answers.
        expect(await adopt()).toMatchObject({ outcome: "adopted" });
        const accountId = randomUUID(),
          paymentId = randomUUID(),
          actorUserId = randomUUID();
        await db.query(
          `INSERT INTO finance.payment_provider_accounts(id,property_id,account_scope,provider,provider_account_id,status)
           VALUES($1,$2,'property','stripe',$3,'active')`,
          [accountId, propertyId, `acct_${bookingId.slice(0, 8)}`],
        );
        await db.query(
          `INSERT INTO finance.payments(id,property_id,guest_booking_id,provider_account_id,payment_kind,payment_method,
             status,amount,net_amount,currency,provider_payment_intent_id,visibility_class,paid_at,payment_metadata)
           VALUES($1,$2,$3,$4,'full','card','paid',1080,1080,'EUR',$5,'pms_finance',now(),'{"chargeType":"direct"}')`,
          [paymentId, propertyId, bookingId, accountId, `pi_${bookingId.slice(0, 8)}`],
        );
        await db.query(
          `UPDATE booking.guest_bookings SET payment_status='paid',active_card_payment_id=$2,
             booking_metadata=booking_metadata || '{"paymentMethod":"card"}' WHERE id=$1`,
          [bookingId, paymentId],
        );
        const stayDates = await seedRoomNights();
        await db.query("INSERT INTO identity.users(id,email,status) VALUES($1,$2,'active')", [
          actorUserId,
          `${actorUserId}@example.test`,
        ]);
        // Each transaction (the cancel's, then the refund's after it) becomes a savepoint here.
        const savepointed = (name: string) => (text: string, values?: unknown[]) =>
          db.query(
            (
              {
                BEGIN: `SAVEPOINT ${name}`,
                COMMIT: `RELEASE SAVEPOINT ${name}`,
                ROLLBACK: `ROLLBACK TO SAVEPOINT ${name}`,
              } as Record<string, string>
            )[text] ?? text,
            values,
          );
        const nested = {
          query: savepointed("host_cancel"),
          connect: async () => ({ query: savepointed("card_refund"), release: () => undefined }),
        };
        const createRefund = vi.fn(
          async (input: { amountMinor: number; commandId: string; paymentIntentId: string }) => ({
            refundId: "re_host_cancel",
            status: "succeeded",
            amountMinor: input.amountMinor,
            currency: "EUR",
            paymentIntentId: input.paymentIntentId,
            commandId: input.commandId,
            failureReason: null,
          }),
        );
        const stripe = {
          createRefund,
          listRefunds: vi.fn(async () => []),
          retrieveRefund: vi.fn(),
        } as never;
        const actions = (refunds: boolean) =>
          createBookingHostActions({
            pool: nested as unknown as pg.Pool,
            inventory: createTargetPmsInventoryReservationPort(),
            guards: {
              ...targetBookingHostActionGuards,
              payment: createFinanceHostBookingPayments(refunds ? stripe : undefined),
            },
            now: () => new Date("2026-09-21T08:00:00Z"),
            ...(refunds ? { cardRefunds: stripe } : {}),
          });
        const hostScope = { propertyId, bookingId, actorUserId };
        // Without Stripe a paid card stay still needs a payment adjustment first.
        await expect(
          actions(false).preview(hostScope, { action: "cancel", reason: "Overbooked" }),
        ).rejects.toMatchObject({ code: "payment_adjustment_required" });
        const host = actions(true);
        expect(
          (await host.preview(hostScope, { action: "cancel", reason: "Overbooked" })).impact,
        ).toMatchObject({
          payment: "card_refund",
          cardRefund: { paidMinor: "108000", refundMinor: "108000", currency: "EUR" },
        });
        const asked = await host.preview(hostScope, {
          action: "cancel",
          reason: "Guest emailed",
          cancellationKind: "guest_request",
        });
        expect(asked.impact).toMatchObject({
          payment: "card_refund",
          cardRefund: { paidMinor: "108000", refundMinor: "27000" },
          cancellationOutcome: { retainedMinor: "81000" },
        });
        await host.apply(hostScope, asked.previewId, "host-paid-card");
        await db.query("SET CONSTRAINTS ALL IMMEDIATE");
        expect(
          (
            await db.query(
              `SELECT booking.lifecycle_status AS status,booking.payment_status AS paid,payment.status AS payment,
                 command.status AS refund,command.requested_by AS "by",command.amount::text AS amount
               FROM booking.guest_bookings booking
               JOIN finance.payments payment ON payment.id=booking.active_card_payment_id
               JOIN finance.card_refund_commands command ON command.payment_id=payment.id
               WHERE booking.id=$1`,
              [bookingId],
            )
          ).rows,
        ).toEqual([
          {
            status: "canceled",
            paid: "paid",
            payment: "partially_refunded",
            refund: "succeeded",
            by: "host",
            amount: "270.00",
          },
        ]);
        expect(createRefund).toHaveBeenCalledOnce();
        await expectRetainedRevenue(stayDates);
        // The reservation page reads the refund (VAY-2205).
        const read = await createTargetPmsOperationsReadRepository({
          connectionString: url!,
          pool: db,
        }).findReservationByGuestBookingId(propertyId, bookingId);
        expect(read?.cardRefund).toMatchObject({
          status: "succeeded",
          amount: "270.00",
          currency: "EUR",
          requestedBy: "host",
          failureReason: null,
        });
      } else if (scenario.startsWith("repository-date-change")) {
        // VAY-2110: PMS staff move an adopted v2 stay to new dates at its booked terms.
        expect(await adopt()).toMatchObject({ outcome: "adopted" });
        await db.query(
          `UPDATE booking.guest_bookings
           SET booking_metadata=booking_metadata || '{"paymentMethod":"pay_at_property"}' WHERE id=$1`,
          [bookingId],
        );
        const actorUserId = randomUUID();
        await db.query("INSERT INTO identity.users(id,email,status) VALUES($1,$2,'active')", [
          actorUserId,
          `${actorUserId}@example.test`,
        ]);
        const nested = {
          query: (text: string, values?: unknown[]) =>
            db.query(
              (
                {
                  BEGIN: "SAVEPOINT host_dates",
                  COMMIT: "RELEASE SAVEPOINT host_dates",
                  ROLLBACK: "ROLLBACK TO SAVEPOINT host_dates",
                } as Record<string, string>
              )[text] ?? text,
              values,
            ),
        };
        // The same rooms and nightly prices on the new dates; the live publication is not under
        // test here (its repricing has its own suites).
        let ratesChanged = false;
        const repriceStay = async (
          _client: unknown,
          input: { booked: StoredPricingQuote; checkIn: string; checkOut: string },
        ) => {
          const repriced = repricedQuote(input.booked, {
            checkIn: input.checkIn,
            checkOut: input.checkOut,
          });
          // The hotel's rates were republished: same amounts, a new rate source revision.
          const quote = ratesChanged
            ? {
                ...repriced,
                evidence: {
                  ...repriced.evidence,
                  revisions: {
                    ...repriced.evidence.revisions,
                    pms: `${repriced.evidence.revisions.pms}-republished`,
                  },
                },
              }
            : repriced;
          return {
            quote,
            calculation: {
              charges: {
                version: "booking.fixed-charge-amounts.v1",
                currency: quote.stay.currency,
                requestKey: quote.evidence.requestKey,
                sourceRevision: quote.evidence.revisions.charges,
                basisEvidenceId: quote.evidence.mandatoryChargeEvidenceId,
                includedChargeMinor: "0",
                additionalChargeMinor: "0",
                charges: [],
              },
            },
          };
        };
        let failAfterMove = true;
        let soldOut = false;
        const actions = createBookingHostActions({
          pool: nested as unknown as pg.Pool,
          inventory: createTargetPmsInventoryReservationPort(),
          guards: {
            ...targetBookingHostActionGuards,
            async completeDateEdit(client, input) {
              await targetBookingHostActionGuards.completeDateEdit(client, input);
              if (failAfterMove) throw new Error("Simulated failure after the move");
            },
          },
          now: () => new Date("2026-09-21T08:00:00Z"),
          repriceStay: repriceStay as never,
          // Real holds through the inventory port: this fixture's synthetic calendar isn't the
          // current-calendar evidence the pricing-v2 quote reservation requires.
          reserveStayHolds: (client, input) => {
            if (soldOut) throw new Error("Quote inventory is unavailable");
            const counts = new Map<string, number>();
            for (const room of input.rooms)
              counts.set(room.roomTypeId, (counts.get(room.roomTypeId) ?? 0) + 1);
            return createTargetPmsInventoryReservationPort().reserveBundle!({
              propertyId: input.propertyId,
              checkIn: input.checkIn,
              checkOut: input.checkOut,
              currency: "EUR",
              quoteSessionId: input.quoteId,
              occurredAt: new Date("2026-09-21T08:00:00Z"),
              transaction: client,
              lines: [...counts].map(([roomTypeId, roomCount]) => ({
                roomTypeId,
                publicOfferKey: roomTypeId,
                roomCount,
              })),
            });
          },
        });
        const hostScope = { propertyId, bookingId, actorUserId };
        const holds = async () =>
          (
            await db.query(
              `SELECT receipt.receipt_id::text AS id,receipt.check_in::text AS "checkIn",
                 status.lifecycle_state AS state
               FROM pms.inventory_reservation_receipts receipt
               JOIN pms.inventory_reservation_statuses status USING(receipt_id)
               WHERE receipt.property_id=$1 ORDER BY receipt.check_in,receipt.receipt_id`,
              [propertyId],
            )
          ).rows;
        const occupied = async () =>
          (
            await db.query(
              `SELECT room_type_id::text AS room,stay_date::text AS date,assigned_count AS assigned
               FROM pms.inventory_days WHERE property_id=$1 AND assigned_count>0
               ORDER BY stay_date,room_type_id`,
              [propertyId],
            )
          ).rows;
        const heldBefore = await holds();
        const occupiedBefore = await occupied();
        // The adopted stay occupies both accepted nights: two rooms of one type, one of the other.
        expect(occupiedBefore.map(({ date, assigned }) => [date, assigned])).toEqual([
          ["2026-10-01", 2],
          ["2026-10-01", 1],
          ["2026-10-02", 2],
          ["2026-10-02", 1],
        ]);
        if (scenario === "repository-date-change")
          // VAY-2428: extras the guest asked for after booking are priced for the booked nights, so a
          // waiting or accepted request keeps the dates; a declined one doesn't.
          for (const status of ["pending", "accepted"]) {
            const request = (
              await db.query<{ id: string }>(
                `INSERT INTO booking.booking_change_requests
                   (guest_booking_id,request_type,requested_by,status,decided_at)
                 VALUES($1,'addon_change','guest',$2,CASE WHEN $2='accepted' THEN now() END)
                 RETURNING id::text`,
                [bookingId, status],
              )
            ).rows[0]!.id;
            await expect(
              actions.preview(hostScope, {
                action: "edit_dates",
                checkIn: amendedStay.checkIn,
                checkOut: amendedStay.checkOut,
                reason: "Guest asked",
              }),
            ).rejects.toMatchObject({
              code: "unsupported_edit",
              message: "Bookings with requested extras can't change dates here yet.",
            });
            await db.query(
              `UPDATE booking.booking_change_requests SET status='declined',decided_at=now() WHERE id=$1`,
              [request],
            );
          }
        const hostPreview = await actions.preview(hostScope, {
          action: "edit_dates",
          checkIn: amendedStay.checkIn,
          checkOut: amendedStay.checkOut,
          reason: "Guest asked",
        });
        // Three rooms at 300.00 + 60.00 a night, for one night instead of two.
        expect(hostPreview.impact).toMatchObject({
          checkIn: amendedStay.checkIn,
          checkOut: amendedStay.checkOut,
          newTotalAmount: "540.00",
          inventory: "replace",
        });
        if (scenario.endsWith("-two-rates")) {
          // The first type's two rooms are on two rates with different terms: one line each.
          const policy = hostPreview.impact.cancellationPolicy as unknown as {
            type: string;
            lines: { roomTypeId: string; roomCount: number }[];
          };
          expect(policy.type).toBe("mixed_room");
          expect(policy.lines.map((line) => [line.roomTypeId, line.roomCount]).sort()).toEqual(
            [
              [types[0], 1],
              [types[0], 1],
              [types[1], 1],
            ].sort(),
          );
        }
        // A preview proves the new nights can be held and keeps nothing.
        expect(await holds()).toEqual(heldBefore);
        expect(await occupied()).toEqual(occupiedBefore);
        const effects = async () =>
          (
            await db.query(
              `SELECT destination,resource_id AS room,payload->'dateRange' AS range
               FROM platform.outbox_events WHERE property_id=$1 AND payload->>'triggerRefId'=$2`,
              [propertyId, hostPreview.previewId],
            )
          ).rows;
        const unmoved = async () =>
          (
            await db.query(
              `SELECT check_in::text AS "checkIn",edit_revision AS revision,
                 (SELECT count(*)::int FROM booking.pricing_acceptance_amendments
                   WHERE guest_booking_id=$1) AS amendments
               FROM booking.guest_bookings WHERE id=$1`,
              [bookingId],
            )
          ).rows[0];
        // Rates republished after the preview need a new preview; new dates that sold out are
        // refused. Neither writes anything (checked below).
        ratesChanged = true;
        await expect(
          actions.apply(hostScope, hostPreview.previewId, "host-date-change"),
        ).rejects.toMatchObject({ code: "stale_preview" });
        ratesChanged = false;
        soldOut = true;
        await expect(
          actions.apply(hostScope, hostPreview.previewId, "host-date-change"),
        ).rejects.toMatchObject({
          code: "inventory_unavailable",
          message: "The new dates are not available for every booked room.",
        });
        soldOut = false;
        // A failure after the stays moved undoes the whole change.
        await expect(
          actions.apply(hostScope, hostPreview.previewId, "host-date-change"),
        ).rejects.toThrow("Simulated failure after the move");
        expect(await holds()).toEqual(heldBefore);
        expect(await occupied()).toEqual(occupiedBefore);
        expect(await effects()).toEqual([]);
        expect(await unmoved()).toEqual({ checkIn: "2026-10-01", revision: 0, amendments: 0 });
        failAfterMove = false;
        // VAY-2560: the two-rate variant is an AI's date change that the person said Yes to.
        const aiChange = scenario.endsWith("-two-rates")
          ? {
              organizationId,
              operationId: (
                await db.query<{ id: string }>(
                  `INSERT INTO platform.ai_operations
                     (organization_id, property_id, user_id, surface, connection_id, client, action,
                      action_version, action_group, business_key, arguments, status, lease_owner,
                      lease_expires_at, started_at)
                   VALUES ($1, $2, $3, 'mcp', $4, 'claude.ai', 'booking_dates_change', 1, 'ask', $5,
                           $6::jsonb, 'running', 'test', now() + interval '1 minute', now())
                   RETURNING id::text`,
                  [
                    organizationId,
                    propertyId,
                    actorUserId,
                    randomUUID(),
                    randomBytes(32).toString("hex"),
                    JSON.stringify({ previewId: hostPreview.previewId }),
                  ],
                )
              ).rows[0]!.id,
            }
          : undefined;
        await expect(
          actions.apply(hostScope, hostPreview.previewId, "host-date-change", undefined, aiChange),
        ).resolves.toEqual({ bookingId, lifecycleStatus: "confirmed" });
        await db.query("SET CONSTRAINTS ALL IMMEDIATE");
        // Only the new night is occupied: the accepted nights are free again, and the new holds
        // were handed to the moved assignments. Adopted holds stay handed off (a final state).
        expect(await occupied()).toEqual(
          occupiedBefore
            .filter(({ date }) => date === "2026-10-01")
            .map((night) => ({ ...night, date: amendedStay.checkIn })),
        );
        const heldAfter = await holds();
        const oldIds = new Set(heldBefore.map((hold) => hold.id));
        expect(heldAfter.filter((hold) => oldIds.has(hold.id))).toEqual(heldBefore);
        const fresh = heldAfter.filter((hold) => !oldIds.has(hold.id));
        expect(fresh).toHaveLength(types.length);
        expect(
          fresh.every(
            (hold) => hold.checkIn === amendedStay.checkIn && hold.state === "handed_off",
          ),
        ).toBe(true);
        const moved = (
          await db.query(
            `SELECT check_in::text AS "checkIn",check_out::text AS "checkOut",edit_revision AS revision,
               total_amount::text AS total,booking_metadata->>'pricingQuoteId' AS quote
             FROM booking.guest_bookings WHERE id=$1`,
            [bookingId],
          )
        ).rows[0];
        const amendment = (
          await db.query(
            `SELECT revision,edit_revision AS "editRevision",pricing_quote_id::text AS quote,
               quote_snapshot#>>'{stay,checkIn}' AS "checkIn"
             FROM booking.pricing_acceptance_amendments WHERE guest_booking_id=$1`,
            [bookingId],
          )
        ).rows;
        expect(amendment).toEqual([
          { revision: 1, editRevision: 1, quote: moved.quote, checkIn: amendedStay.checkIn },
        ]);
        expect(moved).toMatchObject({ ...amendedStay, revision: 1, total: "540.00" });
        const assignments = await db.query(
          `SELECT DISTINCT check_in::text AS "checkIn",check_out::text AS "checkOut",
             assignment_status AS status
           FROM pms.operational_booking_assignments WHERE guest_booking_id=$1`,
          [bookingId],
        );
        expect(assignments.rows).toEqual([{ ...amendedStay, status: "pending" }]);
        const revenue = await db.query(
          `SELECT stay_date::text AS date,sum(occupied_room_nights)::int AS occupied
           FROM booking.nightly_revenue_evidence WHERE guest_booking_id=$1
           GROUP BY stay_date ORDER BY stay_date`,
          [bookingId],
        );
        expect(revenue.rows.filter((row) => row.occupied > 0)).toEqual([
          { date: amendedStay.checkIn, occupied: 3 },
        ]);
        const events = await db.query(
          "SELECT event_payload->'madeByAi' AS mark FROM booking.booking_status_events WHERE guest_booking_id=$1 AND event_type='guest_booking.host_dates_updated'",
          [bookingId],
        );
        // An AI's change records who said Yes to it (VAY-2560); a person's own records nothing.
        expect(events.rows).toEqual([
          {
            mark: aiChange
              ? { operationId: aiChange.operationId, approvedByUserId: actorUserId }
              : null,
          },
        ]);
        // The channel manager, public bookability and calendar hear about the freed and the new
        // nights of each room type.
        const changed = await effects();
        expect(changed).toHaveLength(3 * types.length * 2);
        for (const destination of [
          "pms.channel-manager",
          "distribution.public-bookability",
          "pms.calendar-projection",
        ])
          for (const room of types)
            for (const range of [
              { from: "2026-10-01", to: "2026-10-02" },
              { from: amendedStay.checkIn, to: amendedStay.checkIn },
            ])
              expect(changed).toContainEqual({ destination, room, range });
      } else if (scenario === "repository-stay-cancel-amended") {
        // VAY-2110: the host moved check-in from 1 to 2 October; the stay was repriced at one night.
        const port = createTargetPmsInventoryReservationPort(),
          at = new Date("2026-09-10T00:00:00Z"),
          movedId = randomUUID();
        await port.release({
          propertyId,
          transaction: db,
          reservation: acceptedBundle,
          occurredAt: at,
        });
        // The same rooms, nightly prices and booked terms (0477 pins them) on the new date.
        const moved = repricedQuote(
          quote,
          { checkIn: "2026-10-02", checkOut: "2026-10-03" },
          movedId,
        );
        const movedHolds = await port.reserveBundle!({
          propertyId,
          checkIn: "2026-10-02",
          checkOut: "2026-10-03",
          currency: "EUR",
          quoteSessionId: movedId,
          occurredAt: at,
          transaction: db,
          lines: types.map((roomTypeId, i) => ({
            roomTypeId,
            publicOfferKey: roomTypeId,
            roomCount: i === 0 ? 2 : 1,
          })),
        });
        const requestId = randomUUID();
        await db.query(
          `INSERT INTO booking.pricing_quotes(id,property_id,organization_id,request_id,request_hash,payload)
          VALUES($1,$2,$3,$4,$5,$6)`,
          [movedId, propertyId, acceptedOrg, requestId, hash(requestId), { quote: moved }],
        );
        await db.query(
          `INSERT INTO booking.pricing_acceptance_amendments
          (acceptance_id,property_id,organization_id,guest_booking_id,revision,edit_revision,
           pricing_quote_id,quote_snapshot,inventory_reservation_bundle,source,source_id)
          VALUES($1,$2,$3,$4,1,1,$5,$6,$7,'host_edit',$8)`,
          [
            acceptanceId,
            propertyId,
            acceptedOrg,
            bookingId,
            movedId,
            moved,
            movedHolds,
            randomUUID(),
          ],
        );
        await db.query(
          `UPDATE booking.guest_bookings SET check_in='2026-10-02',edit_revision=1,
          booking_metadata=booking_metadata||jsonb_build_object('pricingQuoteId',$2::text,'inventoryReservation',$3::jsonb)
          WHERE id=$1`,
          [bookingId, movedId, movedHolds],
        );
        const movedStay = {
          checkIn: "2026-10-02",
          checkOut: "2026-10-03",
          roomCount: 3,
          currency: "EUR",
        };
        const cancellation = (stay: typeof movedStay) =>
          loadPricingBookingCancellation(db, {
            propertyId,
            guestBookingId: bookingId,
            stay,
            cancelledAt: new Date("2026-09-18T08:00:00Z"),
          });
        // 18 September is 14 days before the new check-in (50%), 13 before the accepted one (25%);
        // the base is the repriced one-night total.
        expect(await cancellation(movedStay)).toMatchObject({
          daysBeforeCheckIn: 14,
          totalMinor: "54000",
          refundMinor: "27000",
          retainedMinor: "27000",
        });
        expect(await cancellation({ ...movedStay, checkIn: "2026-10-01" })).toBeNull();
        // Freeing the stay releases the amendment's holds, not the accepted (already released) ones.
        const free = () =>
          cancelAcceptedPricingStay(db, port, {
            propertyId,
            guestBookingId: bookingId,
            commandId: randomUUID(),
            fingerprint: hash(scenario),
            occurredAt: new Date("2026-09-18T08:00:00Z"),
          });
        expect(await free()).toEqual({ released: 2, canceledAssignments: 0 });
        await db.query("SET CONSTRAINTS ALL IMMEDIATE");
        expect(await free()).toEqual({ released: 0, canceledAssignments: 0 });
        expect((await snapshot()).receipts.map(({ lifecycle_state }) => lifecycle_state)).toEqual([
          "released",
          "released",
          "released",
          "released",
        ]);
      } else if (scenario === "repository-stay-cancel-undecodable") {
        // A stored acceptance that no longer decodes: no online fee, but freeing never gets stuck.
        const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        try {
          expect(
            await loadPricingBookingCancellation(db, {
              propertyId,
              guestBookingId: bookingId,
              stay: {
                checkIn: "2026-10-01",
                checkOut: "2026-10-03",
                roomCount: 3,
                currency: "EUR",
              },
              cancelledAt: new Date("2026-09-21T08:00:00Z"),
            }),
          ).toBeNull();
          const free = () =>
            cancelAcceptedPricingStay(db, createTargetPmsInventoryReservationPort(), {
              propertyId,
              guestBookingId: bookingId,
              commandId: randomUUID(),
              fingerprint: hash(scenario),
              occurredAt: new Date("2026-09-21T08:00:00Z"),
            });
          expect(await free()).toEqual({ released: 2, canceledAssignments: 0 });
          await db.query("SET CONSTRAINTS ALL IMMEDIATE");
          expect(await free()).toEqual({ released: 0, canceledAssignments: 0 });
          expect(warn).toHaveBeenCalledWith(
            "Pricing acceptance no longer decodes; releasing its stored holds.",
            { propertyId, guestBookingId: bookingId },
          );
        } finally {
          warn.mockRestore();
        }
      } else if (scenario === "repository-stay-cancel-host-reject") {
        // A v2 request the PMS never adopted: rejecting it releases the hold, with no handoff.
        await db.query(
          `UPDATE booking.guest_bookings SET lifecycle_status='pending_payment',
           booking_metadata=booking_metadata || '{"paymentMethod":"pay_at_property","acceptanceMode":"request"}'
           WHERE id=$1`,
          [bookingId],
        );
        const actorUserId = randomUUID();
        await db.query("INSERT INTO identity.users(id,email,status) VALUES($1,$2,'active')", [
          actorUserId,
          `${actorUserId}@example.test`,
        ]);
        const nested = {
          query: (text: string, values?: unknown[]) =>
            db.query(
              (
                {
                  BEGIN: "SAVEPOINT host_reject",
                  COMMIT: "RELEASE SAVEPOINT host_reject",
                  ROLLBACK: "ROLLBACK TO SAVEPOINT host_reject",
                } as Record<string, string>
              )[text] ?? text,
              values,
            ),
        };
        const actions = createBookingHostActions({
          pool: nested as unknown as pg.Pool,
          inventory: createTargetPmsInventoryReservationPort(),
          guards: targetBookingHostActionGuards,
          now: () => new Date("2026-09-21T08:00:00Z"),
        });
        const hostScope = { propertyId, bookingId, actorUserId };
        const hostPreview = await actions.preview(hostScope, {
          action: "reject",
          reason: "No rooms that night",
        });
        await actions.apply(hostScope, hostPreview.previewId, "host-reject");
        await db.query("SET CONSTRAINTS ALL IMMEDIATE");
        const rejected = await db.query(
          "SELECT lifecycle_status AS status FROM booking.guest_bookings WHERE id=$1",
          [bookingId],
        );
        expect(rejected.rows).toEqual([{ status: "declined" }]);
        expect((await snapshot()).receipts.map(({ lifecycle_state }) => lifecycle_state)).toEqual([
          "released",
          "released",
        ]);
        const jobs = await db.query(
          "SELECT job_type FROM platform.jobs WHERE resource_id=$1 AND job_type LIKE 'pms.%'",
          [bookingId],
        );
        expect(jobs.rows).toEqual([]);
      } else if (scenario.startsWith("repository-stay-cancel")) {
        // VAY-2100: booked tiers come from the acceptance; 10 days out meets the 7-day 25% tier.
        // Days count in the frozen Europe/Berlin timezone.
        const stay = {
          checkIn: "2026-10-01",
          checkOut: "2026-10-03",
          roomCount: 3,
          currency: "EUR",
        };
        const cancellation = (cancelledAt: string, changed: Partial<typeof stay> = {}) =>
          loadPricingBookingCancellation(db, {
            propertyId,
            guestBookingId: bookingId,
            stay: { ...stay, ...changed },
            cancelledAt: new Date(cancelledAt),
          });
        expect(await cancellation("2026-09-21T08:00:00Z")).toMatchObject({
          daysBeforeCheckIn: 10,
          totalMinor: "108000",
          refundMinor: "27000",
          retainedMinor: "81000",
          rooms: quote.stay.rooms.map(({ selectionId }) => ({
            selectionId,
            rule: "partial_refund",
            refundPercent: 25,
            matchedTierMinDays: 7,
            baseMinor: "36000",
          })),
        });
        expect((await cancellation("2026-08-31T08:00:00Z"))?.refundMinor).toBe("108000");
        // 22:30 UTC is already the next day in Berlin: 13 days (25%), not 14 (50%).
        expect(await cancellation("2026-09-17T22:30:00Z")).toMatchObject({
          daysBeforeCheckIn: 13,
          refundMinor: "27000",
        });
        for (const changed of [
          { checkIn: "2026-10-02" },
          { checkOut: "2026-10-04" },
          { roomCount: 2 },
          { currency: "USD" },
        ])
          expect(await cancellation("2026-09-21T08:00:00Z", changed)).toBeNull();
        const free = () =>
          cancelAcceptedPricingStay(db, createTargetPmsInventoryReservationPort(), {
            propertyId,
            guestBookingId: bookingId,
            commandId: randomUUID(),
            fingerprint: hash(scenario),
            occurredAt: new Date("2026-09-21T08:00:00Z"),
          });
        // cal500: the calendar shows each night's booked rooms as occupied (2 of the first room
        // type, 1 of the second), and still answers once the booking is cancelled.
        const occupancy = (rooms: [number, number]) =>
          ["2026-10-01", "2026-10-02"]
            .flatMap((date) => types.map((type, i) => `${type} ${date} ${rooms[i]}`))
            .sort();
        // VAY-2627: the holds the active-holds view (0157, 0562) still counts for this hotel.
        const activeHolds = async () =>
          (
            await db.query<{ count: number }>(
              "SELECT count(*)::int AS count FROM pms.active_inventory_reservation_receipts WHERE property_id=$1",
              [propertyId],
            )
          ).rows[0]!.count;
        if (scenario.endsWith("after-adoption")) {
          expect(await adopt()).toMatchObject({ outcome: "adopted" });
          expect(await calendarOccupancy(db, organizationId, propertyId)).toEqual({
            status: 200,
            occupied: occupancy([2, 1]),
          });
          expect(await activeHolds()).toBe(2);
          // In a status outside both lists (as a no-show would be), the adopted rooms still count
          // against the handed-off holds.
          await db.query(
            "UPDATE booking.guest_bookings SET lifecycle_status='pending_payment' WHERE id=$1",
            [bookingId],
          );
          expect(await calendarOccupancy(db, organizationId, propertyId)).toEqual({
            status: 200,
            occupied: occupancy([2, 1]),
          });
          expect(await activeHolds()).toBe(2);
          await db.query(
            "UPDATE booking.guest_bookings SET lifecycle_status='confirmed' WHERE id=$1",
            [bookingId],
          );
          // Booking Detail reads the booked terms from the acceptance, and the recorded outcome.
          const readReservation = () =>
            createTargetPmsOperationsReadRepository({
              connectionString: url!,
              pool: db,
            }).findReservationByGuestBookingId(propertyId, bookingId);
          const booked = await readReservation();
          expect(booked?.assignments.map((a) => a.bookedCancellation)).toEqual(
            [1, 2, 3].map(() => quote.evidence.terms[0]!.cancellation),
          );
          expect(booked?.cancellationOutcome).toBeUndefined();
          const recorded = await cancellation("2026-09-21T08:00:00Z");
          await db.query(
            `INSERT INTO booking.booking_status_events
             (guest_booking_id,event_type,from_status,to_status,actor_type,public_visible,public_message,event_payload)
             VALUES($1,'guest_booking.canceled','confirmed','canceled','guest',true,'Booking updated.',$2)`,
            [bookingId, { requestId: "r", cancellationOutcome: recorded }],
          );
          expect((await readReservation())?.cancellationOutcome).toEqual(recorded);
          expect(await free()).toEqual({ released: 0, canceledAssignments: 3 });
          await db.query("SET CONSTRAINTS ALL IMMEDIATE");
          const assignments = await db.query(
            "SELECT assignment_status AS status FROM pms.operational_booking_assignments WHERE guest_booking_id=$1",
            [bookingId],
          );
          expect(assignments.rows).toEqual([1, 2, 3].map(() => ({ status: "canceled" })));
          // Its holds stay handed off; the calendar must not count them once the booking is cancelled.
          await db.query(
            "UPDATE booking.guest_bookings SET lifecycle_status='canceled' WHERE id=$1",
            [bookingId],
          );
          expect(await calendarOccupancy(db, organizationId, propertyId)).toEqual({
            status: 200,
            occupied: occupancy([0, 0]),
          });
          // The view finds the cancelled booking through its hold list, so the handed-off holds
          // no longer block the room types (delete, close, remove a room).
          expect(await activeHolds()).toBe(0);
          // Declined and expired bookings free their holds the same way; a confirmed one keeps them.
          for (const [status, held] of [
            ["declined", 0],
            ["expired", 0],
            ["confirmed", 2],
            ["canceled", 0],
          ] as const) {
            await db.query("UPDATE booking.guest_bookings SET lifecycle_status=$2 WHERE id=$1", [
              bookingId,
              status,
            ]);
            expect([status, await activeHolds()]).toEqual([status, held]);
          }
        } else {
          expect(await free()).toEqual({ released: 2, canceledAssignments: 0 });
          await db.query("SET CONSTRAINTS ALL IMMEDIATE");
          await db.query("SAVEPOINT late_adoption");
          await expect(adopt()).rejects.toBeInstanceOf(PmsAcceptedPricingReservationConflict);
          await db.query("ROLLBACK TO SAVEPOINT late_adoption");
        }
        expect(await free()).toEqual({ released: 0, canceledAssignments: 0 });
        const freed = await snapshot();
        expect(freed.inventory.map(({ assigned_count }) => assigned_count)).toEqual([0, 0, 0, 0]);
        expect(freed.inventory.map(({ available_count }) => available_count)).toEqual([3, 3, 3, 3]);
        expect(freed.receipts.map(({ lifecycle_state }) => lifecycle_state)).toEqual(
          scenario.endsWith("after-adoption")
            ? ["handed_off", "handed_off"]
            : ["released", "released"],
        );
      } else if (scenario === "channel-without-room") {
        await adopt();
        expect(await snapshot()).toEqual(before);
      } else if (scenario === "amended-stale-booking" || scenario === "amended-earlier-revision") {
        // The common ending below rolls back and checks that nothing changed.
        await expect(adopt()).rejects.toMatchObject({
          constraint: "chk_pms_direct_booking_receipt_handoff_scope",
          message: "replacement inventory has no matching unchanged acceptance",
        });
      } else
        await expect(adopt()).rejects.toMatchObject({
          constraint:
            scenario === "manual-without-room"
              ? "chk_pms_exact_assignments_room"
              : "chk_pms_direct_booking_receipt_handoff_scope",
        });
      await db.query("ROLLBACK TO SAVEPOINT before_adoption");
      expect(await snapshot()).toEqual(before);
      expect(
        (
          await db.query(
            "SELECT count(*)::int AS n FROM pms.operational_booking_assignments WHERE guest_booking_id=$1",
            [bookingId],
          )
        ).rows,
      ).toEqual([{ n: 0 }]);
    } finally {
      await db.query("ROLLBACK");
      db.release();
      await pool.end();
    }
  });
});
