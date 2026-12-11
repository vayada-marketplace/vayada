import { randomBytes, randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createBookingHostActions, type HostActionScope } from "./bookingHostActions.js";
import { targetBookingHostActionGuards } from "./bookingHostActionGuards.js";
import { captureDirectNightlyRevenueEvidence } from "./stripeBookingSettlement.js";
import { loadPricingBookingCancellation } from "./pricingBookingCancellation.js";
import { createTargetPmsOperationsReadRepository } from "./pmsOperationsReadModel.js";
import { recordAiBookingChange } from "./aiBookingChangeMark.js";

// The booked-terms read has its own PostgreSQL proof (pricingInventoryAdoption); here it is fixed.
// The rest stays real: the booking emails read the terms through it too (VAY-2392).
vi.mock("./pricingBookingCancellation.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./pricingBookingCancellation.js")>()),
  loadPricingBookingCancellation: vi.fn(),
}));

const url = process.env["TEST_DATABASE_URL"];
describe.skipIf(!url)("host actions PostgreSQL consistency", () => {
  const pool = new pg.Pool({ connectionString: url });
  let scope: HostActionScope;
  let clock = new Date("2026-09-06T10:00:00Z");
  let failRelease = false;
  let failReserve = false;
  let financeVoided = false;
  const actions = createBookingHostActions({
    pool,
    now: () => clock,
    guards: {
      ...targetBookingHostActionGuards,
      payment: async (client, input) =>
        financeVoided ? "authorization_void" : targetBookingHostActionGuards.payment(client, input),
    },
    inventory: {
      reserve: async (input) =>
        failReserve
          ? null
          : {
              contractVersion: "pms.inventory-reservation.v1",
              owner: "pms",
              source: "booking_engine",
              quoteSessionId: input.quoteSessionId,
              propertyId: input.propertyId,
              roomTypeId: input.roomTypeId,
              publicOfferKey: input.publicOfferKey,
              checkIn: input.checkIn,
              checkOut: input.checkOut,
              roomCount: input.roomCount,
            },
      async release({ transaction }) {
        await transaction.query(
          `INSERT INTO booking.booking_notes_public (guest_booking_id,author_type,body) VALUES ($1,'system','inventory-port-test')`,
          [scope.bookingId],
        );
        if (failRelease) throw new Error("inventory owner failed");
      },
    },
  });
  beforeEach(async () => {
    if (!/(^|[_-])test([_-]|$)/i.test(new URL(url!).pathname.slice(1)))
      throw new Error("Unsafe test database");
    failRelease = false;
    failReserve = false;
    financeVoided = false;
    clock = new Date("2026-09-06T10:00:00Z");
    scope = { propertyId: randomUUID(), bookingId: randomUUID(), actorUserId: randomUUID() };
    const roomTypeId = randomUUID();
    await pool.query(`INSERT INTO identity.users (id,email,status) VALUES ($1,$2,'active')`, [
      scope.actorUserId,
      `${scope.actorUserId}@example.test`,
    ]);
    await pool.query(
      `INSERT INTO hotel_catalog.properties (id,public_id,display_name) VALUES ($1,$2,'Host action test')`,
      [scope.propertyId, scope.propertyId],
    );
    const metadata = {
      policySnapshot: {
        type: "free_until_days_before_arrival",
        freeCancellationDeadlineDays: 7,
        afterDeadlinePenalty: "full_booking_amount",
        noShowPenalty: "full_booking_amount",
      },
      paymentMethod: "pay_at_property",
      acceptanceMode: "request",
      selectedOffer: {
        roomTypeId,
        publicOfferKey: "standard",
        publicPolicy: { refundable: true },
        nightlyRoomAmounts: [{ stayDate: "2026-09-12", grossRoomAmount: "100.00" }],
      },
      inventoryReservation: {
        contractVersion: "pms.inventory-reservation.v1",
        owner: "pms",
        source: "booking_engine",
        quoteSessionId: randomUUID(),
        propertyId: scope.propertyId,
        roomTypeId,
        publicOfferKey: "standard",
        checkIn: "2026-09-12",
        checkOut: "2026-09-13",
        roomCount: 1,
      },
    };
    await pool.query(
      `INSERT INTO booking.guest_bookings
      (id,property_id,public_reference,lifecycle_status,check_in,check_out,currency,total_amount,balance_amount,booking_metadata)
      VALUES ($1,$2,$3,'confirmed','2026-09-12','2026-09-13','EUR',100,100,$4::jsonb)`,
      [scope.bookingId, scope.propertyId, scope.bookingId, JSON.stringify(metadata)],
    );
    await pool.query(
      `INSERT INTO booking.booking_guests (guest_booking_id,guest_role,first_name,last_name,email) VALUES ($1,'booker','Guest','Test','guest@example.test')`,
      [scope.bookingId],
    );
    await pool.query(
      `INSERT INTO booking.booking_addon_selections
         (property_id,guest_booking_id,service_date,quantity,total_amount,currency,
          ownership_kind_snapshot,edit_revision)
       VALUES ($1::uuid,$2::uuid,'2026-09-12',1,10,'EUR','property',0)`,
      [scope.propertyId, scope.bookingId],
    );
    await captureDirectNightlyRevenueEvidence(
      pool,
      {
        guestBookingId: scope.bookingId,
        propertyId: scope.propertyId,
        bookingMetadata: metadata,
        checkIn: "2026-09-12",
        checkOut: "2026-09-13",
      },
      { fingerprint: scope.bookingId, required: true },
    );
  });
  afterAll(() => actions.close());
  const preview = () =>
    actions.preview(scope, {
      action: "cancel",
      reason: "private fraud concern",
      guestMessage: "Paragraph one.\n\nParagraph two.",
    });
  const status = async () =>
    (
      await pool.query(
        `SELECT lifecycle_status AS status FROM booking.guest_bookings WHERE id=$1`,
        [scope.bookingId],
      )
    ).rows[0].status;
  const count = async (table: string, column: string, value: string) =>
    Number(
      (await pool.query(`SELECT count(*) FROM ${table} WHERE ${column}=$1`, [value])).rows[0].count,
    );

  async function datePreview() {
    const roomTypeId = (
      await pool.query(
        `SELECT booking_metadata->'selectedOffer'->>'roomTypeId' AS id FROM booking.guest_bookings WHERE id=$1`,
        [scope.bookingId],
      )
    ).rows[0].id;
    await pool.query(
      `INSERT INTO hotel_catalog.property_public_profile_read_model (property_id,public_id,display_name,canonical_slug,default_locale,supported_locales,profile_status) VALUES ($1,$2,'Test',$2,'en',ARRAY['en'],'complete')`,
      [scope.propertyId, scope.propertyId],
    );
    await pool.query(
      `INSERT INTO distribution.public_hotel_bookability_profiles (property_id,public_id,canonical_slug,canonical_url,booking_base_url,timezone,default_currency,supported_currencies,profile_status,freshness_status,public_setup_completeness) VALUES ($1,$2,$2,'https://example.test','https://example.test','Etc/UTC','EUR',ARRAY['EUR'],'public','fresh','{"status":"ready"}')`,
      [scope.propertyId, scope.propertyId],
    );
    await pool.query(
      `INSERT INTO pms.room_types (id,property_id,name,currency,base_rate_amount) VALUES ($1,$2,'Standard','EUR',120)`,
      [roomTypeId, scope.propertyId],
    );
    await pool.query(
      `INSERT INTO pms.inventory_days (property_id,room_type_id,stay_date,total_count,available_count) VALUES ($1,$2,'2026-09-14',2,2)`,
      [scope.propertyId, roomTypeId],
    );
    await pool.query(
      `INSERT INTO distribution.public_room_offer_snapshots (property_id,room_type_id,stay_date,public_offer_key,available_rooms,base_price_amount,currency,freshness_status,payment_options) VALUES ($1,$2,'2026-09-14','standard',2,120,'EUR','fresh',ARRAY['pay_at_property'])`,
      [scope.propertyId, roomTypeId],
    );
    return actions.preview(scope, {
      action: "edit_dates",
      checkIn: "2026-09-14",
      checkOut: "2026-09-15",
      reason: "Guest called",
    });
  }
  // The checkout that priced bookings made before pricing v2 is retired (VAY-1546), so their
  // date changes are refused with a reason instead of failing with 503 (VAY-2110). Pricing-v2
  // date changes are covered in pricingInventoryAdoption.postgres.test.ts.
  it("refuses an old-format date change with a clear reason and writes nothing", async () => {
    await expect(datePreview()).rejects.toMatchObject({
      code: "inventory_unavailable",
      message: "The dates of this booking can't be changed online. Cancel and rebook it instead.",
    });
    expect(await count("booking.host_action_previews", "guest_booking_id", scope.bookingId)).toBe(
      0,
    );
    expect(
      (
        await pool.query(`SELECT check_in::text FROM booking.guest_bookings WHERE id=$1`, [
          scope.bookingId,
        ])
      ).rows[0].check_in,
    ).toBe("2026-09-12");
  });
  it("commits cancellation, evidence, private audit, and jobs once and replays after expiry", async () => {
    const p = await preview();
    const results = await Promise.all([
      actions.apply(scope, p.previewId, "cancel"),
      actions.apply(scope, p.previewId, "cancel"),
    ]);
    expect(results[0]).toEqual(results[1]);
    expect(await status()).toBe("canceled");
    expect(await count("booking.booking_status_events", "guest_booking_id", scope.bookingId)).toBe(
      1,
    );
    // A person's own cancel says nothing of AI (VAY-2560).
    expect(
      (
        await pool.query(
          `SELECT event_payload ? 'madeByAi' AS ai FROM booking.booking_status_events
            WHERE guest_booking_id=$1`,
          [scope.bookingId],
        )
      ).rows,
    ).toEqual([{ ai: false }]);
    expect(await count("booking.booking_notes_public", "guest_booking_id", scope.bookingId)).toBe(
      1,
    );
    const jobs = (
      await pool.query(`SELECT job_type,payload FROM platform.jobs WHERE resource_id=$1`, [
        scope.bookingId,
      ])
    ).rows;
    expect(jobs.map((j) => j.job_type).sort()).toEqual([
      "email.booking-canceled",
      "pms.reservation.cancel",
    ]);
    expect(JSON.stringify(jobs)).not.toContain("private fraud concern");
    expect(jobs.find((j) => j.job_type === "email.booking-canceled").payload.text).toContain(
      "Paragraph one.\n\nParagraph two.",
    );
    const audit = (
      await pool.query(
        `SELECT actor_user_id,private_payload FROM platform.product_audit_events WHERE action='checkout.booking.host-action' AND target_resource_id=$1`,
        [scope.bookingId],
      )
    ).rows[0];
    expect(audit).toMatchObject({
      actor_user_id: scope.actorUserId,
      private_payload: { reason: "private fraud concern" },
    });
    expect(
      Number(
        (
          await pool.query(
            `SELECT sum(occupied_room_nights) AS nights FROM booking.nightly_revenue_evidence WHERE guest_booking_id=$1`,
            [scope.bookingId],
          )
        ).rows[0].nights,
      ),
    ).toBe(0);
    expect(
      (
        await pool.query(
          `SELECT gross_amount::text AS gross,economic_event AS event,evidence_quality AS quality,
             command_key AS command
           FROM booking.addon_revenue_evidence WHERE guest_booking_id=$1`,
          [scope.bookingId],
        )
      ).rows,
    ).toEqual([
      {
        gross: null,
        event: "missing_fulfillment",
        quality: "missing",
        command: expect.stringMatching(/^host-canceled:[0-9a-f]{64}:addon:.*:v1$/),
      },
    ]);
    clock = new Date("2026-09-07T10:00:00Z");
    expect(await actions.apply(scope, p.previewId, "cancel")).toEqual(results[0]);
  });
  it("rolls inventory and command reservation back on failure, then permits retry", async () => {
    const p = await preview();
    failRelease = true;
    await expect(actions.apply(scope, p.previewId, "retry")).rejects.toThrow(
      "inventory owner failed",
    );
    expect(await status()).toBe("confirmed");
    expect(await count("booking.booking_notes_public", "guest_booking_id", scope.bookingId)).toBe(
      0,
    );
    expect(await count("platform.jobs", "resource_id", scope.bookingId)).toBe(0);
    failRelease = false;
    await expect(actions.apply(scope, p.previewId, "retry")).resolves.toMatchObject({
      lifecycleStatus: "canceled",
    });
  });
  it("rejects changed booking state, expired previews, and another actor without writes", async () => {
    const p = await preview();
    await expect(
      actions.apply({ ...scope, actorUserId: randomUUID() }, p.previewId, "other"),
    ).rejects.toMatchObject({ code: "stale_preview" });
    clock = new Date("2026-09-06T10:10:00Z");
    await expect(actions.apply(scope, p.previewId, "expired")).rejects.toMatchObject({
      code: "stale_preview",
    });
    clock = new Date("2026-09-06T10:00:00Z");
    await pool.query(`UPDATE booking.guest_bookings SET total_amount=120 WHERE id=$1`, [
      scope.bookingId,
    ]);
    await expect(actions.apply(scope, p.previewId, "changed")).rejects.toMatchObject({
      code: "stale_preview",
    });
    expect(await status()).toBe("confirmed");
    expect(await count("platform.jobs", "resource_id", scope.bookingId)).toBe(0);
  });
  it("does not apply a second preview or reuse a key for a different preview", async () => {
    const a = await preview(),
      b = await preview();
    await actions.apply(scope, a.previewId, "same-key");
    await expect(actions.apply(scope, b.previewId, "same-key")).rejects.toThrow(
      "different request",
    );
    await expect(actions.apply(scope, b.previewId, "another-key")).rejects.toMatchObject({
      code: "invalid_lifecycle",
    });
    expect(await count("booking.booking_status_events", "guest_booking_id", scope.bookingId)).toBe(
      1,
    );
  });
  it("projects an authorized rejection after the Finance port confirms a void", async () => {
    financeVoided = true;
    await pool.query(
      `UPDATE booking.guest_bookings SET lifecycle_status='pending_payment',payment_status='authorized',booking_metadata=jsonb_set(booking_metadata,'{paymentMethod}','"card"') WHERE id=$1`,
      [scope.bookingId],
    );
    await pool.query(
      `INSERT INTO booking.direct_booking_summary_read_model (guest_booking_id,property_id,public_reference,lifecycle_status,payment_status,check_in,check_out) SELECT id,property_id,public_reference,lifecycle_status,payment_status,check_in,check_out FROM booking.guest_bookings WHERE id=$1`,
      [scope.bookingId],
    );
    const p = await actions.preview(scope, { action: "reject", reason: "Unavailable" });
    await actions.apply(scope, p.previewId, "reject-authorized");
    expect(
      (
        await pool.query(
          `SELECT lifecycle_status,payment_status FROM booking.direct_booking_summary_read_model WHERE guest_booking_id=$1`,
          [scope.bookingId],
        )
      ).rows[0],
    ).toEqual({ lifecycle_status: "declined", payment_status: "failed" });
  });
  it("declines a pending request and persists its rejection notification", async () => {
    await pool.query(
      `UPDATE booking.guest_bookings SET lifecycle_status='pending_payment' WHERE id=$1`,
      [scope.bookingId],
    );
    const p = await actions.preview(scope, { action: "reject", reason: "internal" });
    await actions.apply(scope, p.previewId, "reject");
    expect(await status()).toBe("declined");
    expect(
      (
        await pool.query(
          `SELECT economic_event AS event,command_key AS command
           FROM booking.addon_revenue_evidence WHERE guest_booking_id=$1`,
          [scope.bookingId],
        )
      ).rows,
    ).toEqual([
      {
        event: "missing_fulfillment",
        command: expect.stringMatching(/^host-declined:[0-9a-f]{64}:addon:.*:v1$/),
      },
    ]);
    expect(
      (
        await pool.query(
          `SELECT job_type FROM platform.jobs WHERE resource_id=$1 AND queue_name='platform.email'`,
          [scope.bookingId],
        )
      ).rows,
    ).toEqual([{ job_type: "email.booking-rejected" }]);
  });
  it("applies an AI change only for its card's running change, and checks its message again (VAY-2532 D2)", async () => {
    await pool.query(
      `UPDATE booking.guest_bookings SET lifecycle_status='pending_payment' WHERE id=$1`,
      [scope.bookingId],
    );
    const org = randomUUID();
    const otherOrg = randomUUID();
    for (const id of [org, otherOrg])
      await pool.query(
        `INSERT INTO identity.organizations (id, kind, name, slug, status)
         VALUES ($1::uuid, 'hotel_group', 'AI reject', $2, 'active')
         ON CONFLICT (id) DO NOTHING`,
        [id, `ai-reject-${id}`],
      );
    /** A change someone said Yes to, running now (or, as asked, one that isn't). */
    const running = async (
      previewId: string,
      {
        action = "booking_request_reject",
        userId = scope.actorUserId,
        organizationId = org,
        group = "ask",
        waiting = false,
        surface = "mcp",
      }: {
        action?: string;
        userId?: string;
        organizationId?: string;
        group?: "ask" | "do";
        waiting?: boolean;
        surface?: "mcp" | "in_app";
      } = {},
    ) =>
      (
        await pool.query<{ id: string }>(
          waiting
            ? `INSERT INTO platform.ai_operations
                 (organization_id, property_id, user_id, surface, connection_id, conversation_id,
                  client, action, action_version, action_group, business_key, arguments, status,
                  expires_at)
               VALUES ($1, $2, $3, $9, CASE WHEN $9 = 'mcp' THEN $4::uuid END,
                       CASE WHEN $9 = 'in_app' THEN $4::uuid END, 'claude.ai', $5, 1, $6, $7,
                       $8::jsonb, 'pending', now() + interval '1 minute')
               RETURNING id`
            : `INSERT INTO platform.ai_operations
                 (organization_id, property_id, user_id, surface, connection_id, conversation_id,
                  client, action, action_version, action_group, business_key, arguments, status,
                  lease_owner, lease_expires_at, started_at)
               VALUES ($1, $2, $3, $9, CASE WHEN $9 = 'mcp' THEN $4::uuid END,
                       CASE WHEN $9 = 'in_app' THEN $4::uuid END, 'claude.ai', $5, 1, $6, $7,
                       $8::jsonb, 'running', 'test', now() + interval '1 minute', now())
               RETURNING id`,
          [
            organizationId,
            scope.propertyId,
            userId,
            randomUUID(),
            action,
            group,
            randomBytes(32).toString("hex"),
            JSON.stringify({ previewId }),
            surface,
          ],
        )
      ).rows[0]!.id;
    const ai = (operationId: string) => ({ operationId, organizationId: org });
    const unchanged = async () => {
      expect(await status()).toBe("pending_payment");
      expect(await count("platform.jobs", "resource_id", scope.bookingId)).toBe(0);
      expect(
        await count("booking.booking_status_events", "guest_booking_id", scope.bookingId),
      ).toBe(0);
    };
    const contact = await actions.preview(scope, {
      action: "reject",
      reason: "internal",
      guestMessage: "Please write to someone@elsewhere.example instead.",
    });
    const other = randomUUID();
    await pool.query(`INSERT INTO identity.users (id,email,status) VALUES ($1,$2,'active')`, [
      other,
      `${other}@example.test`,
    ]);
    // No running change of this card: none at all, another preview's, another action's, another
    // person's, another hotel account's, one nobody said Yes to yet, or one that doesn't ask
    // first. Refused, and nothing is written.
    for (const operationId of [
      randomUUID(),
      await running(randomUUID()),
      await running(contact.previewId, { action: "booking_change_decline" }),
      // VAY-2560: a cancel's Yes on this reject preview's id is not a Yes to rejecting.
      await running(contact.previewId, { action: "booking_cancel" }),
      await running(contact.previewId, { userId: other }),
      await running(contact.previewId, { organizationId: otherOrg }),
      await running(contact.previewId, { waiting: true }),
      // An in-app change that ran without a Yes.
      await running(contact.previewId, { group: "do", surface: "in_app" }),
    ]) {
      await expect(
        actions.apply(scope, contact.previewId, `ai-${operationId}`, undefined, ai(operationId)),
      ).rejects.toMatchObject({ statusCode: 403, code: "delegation_refused" });
    }
    await unchanged();
    // The card's change, but the message names another contact: refused, nothing written.
    await expect(
      actions.apply(
        scope,
        contact.previewId,
        "ai-contact",
        undefined,
        ai(await running(contact.previewId)),
      ),
    ).rejects.toMatchObject({ statusCode: 422, code: "message_contact" });
    await unchanged();
    // A message the guest may get: the request is declined and the guest's email queued.
    const p = await actions.preview(scope, {
      action: "reject",
      reason: "internal",
      guestMessage: "We are very sorry: the room is closed on these dates.",
    });
    // VAY-2663 (decision 279a): an AI app's MCP change runs at once, with no Yes.
    const op = await running(p.previewId.toUpperCase(), { group: "do" });
    await actions.apply(scope, p.previewId, "ai-reject", undefined, ai(op));
    expect(await status()).toBe("declined");
    expect(
      (
        await pool.query(
          `SELECT job_type FROM platform.jobs WHERE resource_id=$1 AND queue_name='platform.email'`,
          [scope.bookingId],
        )
      ).rows,
    ).toEqual([{ job_type: "email.booking-rejected" }]);
    // A retry of the executor's request gets the same answer.
    await expect(
      actions.apply(scope, p.previewId, "ai-reject", undefined, ai(op)),
    ).resolves.toEqual({ bookingId: scope.bookingId, lifecycleStatus: "declined" });
  });
  it("lets an AI change reject only a request waiting for the hotel's answer (VAY-2532 D2)", async () => {
    // A bank transfer booking may be one the hotel accepted, waiting for the guest's payment.
    await pool.query(
      `UPDATE booking.guest_bookings SET lifecycle_status='pending_payment',
         booking_metadata=jsonb_set(booking_metadata,'{paymentMethod}','"bank_transfer"')
       WHERE id=$1`,
      [scope.bookingId],
    );
    await expect(
      actions.preview(
        scope,
        { action: "reject", reason: "internal" },
        { waitingRequestsOnly: true },
      ),
    ).rejects.toMatchObject({ code: "invalid_lifecycle" });
    // A person's preview of it can't be applied for an AI change either.
    const p = await actions.preview(scope, { action: "reject", reason: "internal" });
    const org = randomUUID();
    await pool.query(
      `INSERT INTO identity.organizations (id, kind, name, slug, status)
       VALUES ($1::uuid, 'hotel_group', 'AI reject', $2, 'active')`,
      [org, `ai-reject-${org}`],
    );
    const op = (
      await pool.query<{ id: string }>(
        `INSERT INTO platform.ai_operations
           (organization_id, property_id, user_id, surface, connection_id, client, action,
            action_version, action_group, business_key, arguments, status, lease_owner,
            lease_expires_at, started_at)
         VALUES ($1, $2, $3, 'mcp', $4, 'claude.ai', 'booking_request_reject', 1, 'ask', $5,
                 $6::jsonb, 'running', 'test', now() + interval '1 minute', now())
         RETURNING id`,
        [
          org,
          scope.propertyId,
          scope.actorUserId,
          randomUUID(),
          randomBytes(32).toString("hex"),
          JSON.stringify({ previewId: p.previewId }),
        ],
      )
    ).rows[0]!.id;
    await expect(
      actions.apply(scope, p.previewId, "ai-bank", undefined, {
        operationId: op,
        organizationId: org,
      }),
    ).rejects.toMatchObject({ code: "invalid_lifecycle" });
    expect(await status()).toBe("pending_payment");
    expect(await count("platform.jobs", "resource_id", scope.bookingId)).toBe(0);
    // The person may still reject it themselves.
    await actions.apply(scope, p.previewId, "person-bank");
    expect(await status()).toBe("declined");
  });
  it("applies a cancel only for its own change: a reject's card can't cancel (VAY-2560)", async () => {
    const org = randomUUID();
    await pool.query(
      `INSERT INTO identity.organizations (id, kind, name, slug, status)
       VALUES ($1::uuid, 'hotel_group', 'AI cancel', $2, 'active')`,
      [org, `ai-cancel-${org}`],
    );
    const running = async (previewId: string, action: string) =>
      (
        await pool.query<{ id: string }>(
          `INSERT INTO platform.ai_operations
             (organization_id, property_id, user_id, surface, connection_id, client, action,
              action_version, action_group, business_key, arguments, status, lease_owner,
              lease_expires_at, started_at)
           VALUES ($1, $2, $3, 'mcp', $4, 'claude.ai', $5, 1, 'ask', $6, $7::jsonb, 'running',
                   'test', now() + interval '1 minute', now())
           RETURNING id`,
          [
            org,
            scope.propertyId,
            scope.actorUserId,
            randomUUID(),
            action,
            randomBytes(32).toString("hex"),
            JSON.stringify({ previewId }),
          ],
        )
      ).rows[0]!.id;
    const ai = (operationId: string) => ({ operationId, organizationId: org });
    const p = await actions.preview(
      scope,
      {
        action: "cancel",
        reason: "Water damage",
        cancellationKind: "property",
        guestMessage: "We are very sorry: a water leak means we can't host you.",
      },
      { requestsOnly: false, waitingRequestsOnly: true },
    );
    // A running reject on this preview's id is not a Yes to cancelling.
    await expect(
      actions.apply(
        scope,
        p.previewId,
        "ai-wrong",
        undefined,
        ai(await running(p.previewId, "booking_request_reject")),
      ),
    ).rejects.toMatchObject({ statusCode: 403, code: "delegation_refused" });
    expect(await status()).toBe("confirmed");
    expect(await count("platform.jobs", "resource_id", scope.bookingId)).toBe(0);
    // The cancel's own change: cancelled, and the guest's email queued.
    const op = await running(p.previewId, "booking_cancel");
    await actions.apply(scope, p.previewId, "ai-cancel", undefined, ai(op));
    expect(await status()).toBe("canceled");
    expect(
      (
        await pool.query(
          `SELECT job_type FROM platform.jobs WHERE resource_id=$1 AND queue_name='platform.email'`,
          [scope.bookingId],
        )
      ).rows,
    ).toEqual([{ job_type: "email.booking-canceled" }]);
    // The cancellation records who said Yes to the AI's change, and Booking Detail reads it as
    // "Made by AI · <name> said yes".
    expect(
      (
        await pool.query(
          `SELECT event_type, event_payload->'madeByAi' AS mark FROM booking.booking_status_events
            WHERE guest_booking_id=$1`,
          [scope.bookingId],
        )
      ).rows,
    ).toEqual([
      {
        event_type: "guest_booking.canceled",
        mark: { operationId: op, approvedByUserId: scope.actorUserId },
      },
    ]);
    const detail = createTargetPmsOperationsReadRepository({ connectionString: url! });
    const madeByAi = async () =>
      (await detail.findReservationByGuestBookingId(scope.propertyId, scope.bookingId))?.madeByAi;
    try {
      expect(await madeByAi()).toEqual([
        { change: "cancelled", approvedBy: null, at: expect.any(String) },
      ]);
      await pool.query(`UPDATE identity.users SET name='Test Owner' WHERE id=$1`, [
        scope.actorUserId,
      ]);
      expect(await madeByAi()).toEqual([
        { change: "cancelled", approvedBy: "Test Owner", at: expect.any(String) },
      ]);
    } finally {
      await detail.close?.();
    }
  });
  it("applies a date change's preview only for the date change's own Yes (VAY-2560)", async () => {
    const org = randomUUID();
    await pool.query(
      `INSERT INTO identity.organizations (id, kind, name, slug, status)
       VALUES ($1::uuid, 'hotel_group', 'AI dates', $2, 'active')`,
      [org, `ai-dates-${org}`],
    );
    // A person's stored preview of new dates (an old-format booking's dates can't really change:
    // what follows the Yes check is the domain's own date change, covered with pricing v2).
    const previewId = randomUUID();
    await pool.query(
      `INSERT INTO booking.host_action_previews
         (id,property_id,guest_booking_id,actor_user_id,booking_revision,action,request,impact,
          created_at,expires_at)
       VALUES ($1,$2,$3,$4,'r','edit_dates',$5::jsonb,'{}'::jsonb,$6,$7)`,
      [
        previewId,
        scope.propertyId,
        scope.bookingId,
        scope.actorUserId,
        JSON.stringify({
          action: "edit_dates",
          checkIn: "2026-09-14",
          checkOut: "2026-09-15",
          reason: "Guest called",
        }),
        "2026-09-06T10:00:00Z",
        "2026-09-06T10:10:00Z",
      ],
    );
    const running = async (action: string) =>
      (
        await pool.query<{ id: string }>(
          `INSERT INTO platform.ai_operations
             (organization_id, property_id, user_id, surface, connection_id, client, action,
              action_version, action_group, business_key, arguments, status, lease_owner,
              lease_expires_at, started_at)
           VALUES ($1, $2, $3, 'mcp', $4, 'claude.ai', $5, 1, 'ask', $6, $7::jsonb, 'running',
                   'test', now() + interval '1 minute', now())
           RETURNING id`,
          [
            org,
            scope.propertyId,
            scope.actorUserId,
            randomUUID(),
            action,
            randomBytes(32).toString("hex"),
            JSON.stringify({ previewId }),
          ],
        )
      ).rows[0]!.id;
    // A cancel's or a reject's Yes on this preview's id is not a Yes to new dates.
    for (const action of ["booking_cancel", "booking_request_reject"]) {
      await expect(
        actions.apply(scope, previewId, `ai-${action}`, undefined, {
          operationId: await running(action),
          organizationId: org,
        }),
        action,
      ).rejects.toMatchObject({ statusCode: 403, code: "delegation_refused" });
    }
    // The date change's own Yes passes the check. This booking isn't a pricing-v2 stay, whose
    // older date path records no "Made by AI": an AI's date change of it is refused (VAY-2560).
    const olderPath = {
      code: "unsupported_edit",
      message:
        "This booking's dates can't be changed by an AI app. A person can change them in vayada.",
    };
    await expect(
      actions.apply(scope, previewId, "ai-dates", undefined, {
        operationId: await running("booking_dates_change"),
        organizationId: org,
      }),
    ).rejects.toMatchObject(olderPath);
    // ... and so is an AI app's preview of it, before any card.
    await expect(
      actions.preview(
        scope,
        { action: "edit_dates", checkIn: "2026-09-14", checkOut: "2026-09-15", reason: "Later" },
        { requestsOnly: false, waitingRequestsOnly: true },
      ),
    ).rejects.toMatchObject(olderPath);
    expect(await status()).toBe("confirmed");
    expect(await count("platform.jobs", "resource_id", scope.bookingId)).toBe(0);
  });
  it("an AI change's mark itself leaves the booking's status, its jobs and the channel manager's queue alone (VAY-2560)", async () => {
    const state = async () => ({
      ...(
        await pool.query(
          `SELECT lifecycle_status, payment_status, updated_at::text AS "updatedAt",
             (SELECT count(*)::int FROM platform.outbox_events WHERE property_id=$2) AS outbox
           FROM booking.guest_bookings WHERE id=$1`,
          [scope.bookingId, scope.propertyId],
        )
      ).rows[0],
      jobs: await count("platform.jobs", "resource_id", scope.bookingId),
    });
    const before = await state();
    const actions = ["booking_mark_paid", "booking_change_accept", "not_a_change_we_name"];
    for (const [index, action] of actions.entries())
      await recordAiBookingChange(pool, {
        guestBookingId: scope.bookingId,
        action,
        operationId: randomUUID(),
        approvedByUserId: scope.actorUserId,
        occurredAt: new Date(clock.getTime() + index * 1000),
      });
    expect(await state()).toEqual(before);
    // Booking Detail lists the ones it names, oldest first, with who said Yes.
    await pool.query(`UPDATE identity.users SET name='Test Owner' WHERE id=$1`, [
      scope.actorUserId,
    ]);
    const detail = createTargetPmsOperationsReadRepository({ connectionString: url! });
    try {
      const read = await detail.findReservationByGuestBookingId(scope.propertyId, scope.bookingId);
      expect(read?.status).toBe(before.lifecycle_status);
      expect(read?.madeByAi?.map(({ change, approvedBy }) => [change, approvedBy])).toEqual([
        ["marked_paid", "Test Owner"],
        ["change_request_approved", "Test Owner"],
      ]);
    } finally {
      await detail.close?.();
    }
  });
  it("shows a stored preview only to its person, for its booking, until it expires", async () => {
    await pool.query(
      `UPDATE booking.guest_bookings SET lifecycle_status='pending_payment' WHERE id=$1`,
      [scope.bookingId],
    );
    const p = await actions.preview(scope, {
      action: "reject",
      reason: "internal",
      guestMessage: "Sorry!",
    });
    expect(await actions.findPreview(scope, p.previewId.toUpperCase())).toEqual({
      previewId: p.previewId,
      expiresAt: p.expiresAt,
      impact: p.impact,
      request: { action: "reject", reason: "internal", guestMessage: "Sorry!" },
    });
    expect(
      await actions.findPreview({ ...scope, actorUserId: randomUUID() }, p.previewId),
    ).toBeNull();
    expect(
      await actions.findPreview({ ...scope, bookingId: randomUUID() }, p.previewId),
    ).toBeNull();
    expect(
      await actions.findPreview({ ...scope, propertyId: randomUUID() }, p.previewId),
    ).toBeNull();
    expect(await actions.findPreview(scope, randomUUID())).toBeNull();
    // VAY-2560: once the booking changed since, the preview no longer says what its Apply would
    // do (the Apply refuses it as stale), so it isn't shown either.
    const changed = await actions.preview(scope, {
      action: "reject",
      reason: "internal",
      guestMessage: "Sorry!",
    });
    expect(await actions.findPreview(scope, changed.previewId)).not.toBeNull();
    await pool.query(
      `UPDATE booking.guest_bookings SET updated_at = updated_at + interval '1 second' WHERE id=$1`,
      [scope.bookingId],
    );
    expect(await actions.findPreview(scope, changed.previewId)).toBeNull();
    clock = new Date("2026-09-06T10:10:00Z");
    expect(await actions.findPreview(scope, p.previewId)).toBeNull();
  });
  it("applies a guest-requested cancel with the booked terms and records what they keep", async () => {
    const outcome = (retainedMinor: string) => ({
      daysBeforeCheckIn: 6,
      totalMinor: "10000",
      refundMinor: String(10000 - Number(retainedMinor)),
      retainedMinor,
      rooms: [],
    });
    const load = vi.mocked(loadPricingBookingCancellation);
    load.mockResolvedValue(outcome("7500") as never);
    const guestRequest = {
      action: "cancel" as const,
      reason: "Guest called",
      cancellationKind: "guest_request" as const,
    };
    const p = await actions.preview(scope, guestRequest);
    expect(p.impact.cancellationOutcome).toEqual(outcome("7500"));
    expect(load).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({
        propertyId: scope.propertyId,
        guestBookingId: scope.bookingId,
        stay: { checkIn: "2026-09-12", checkOut: "2026-09-13", roomCount: 1, currency: "EUR" },
        cancelledAt: new Date("2026-09-06T10:00:00Z"),
      }),
    );
    // A different outcome at apply time (e.g. a later tier) needs a new preview.
    load.mockResolvedValueOnce(outcome("10000") as never);
    await expect(actions.apply(scope, p.previewId, "guest-cancel-stale")).rejects.toMatchObject({
      code: "stale_preview",
    });
    await actions.apply(scope, p.previewId, "guest-cancel");
    expect(
      (
        await pool.query(
          `SELECT booking.cancellation_reason AS reason, event.event_payload AS payload
           FROM booking.guest_bookings booking JOIN booking.booking_status_events event
             ON event.guest_booking_id=booking.id AND event.event_type='guest_booking.canceled'
           WHERE booking.id=$1`,
          [scope.bookingId],
        )
      ).rows,
    ).toEqual([{ reason: "guest_request", payload: { cancellationOutcome: outcome("7500") } }]);
  });

  it("refuses a guest-requested cancel when the booked terms cannot be applied", async () => {
    vi.mocked(loadPricingBookingCancellation).mockResolvedValue(null);
    await expect(
      actions.preview(scope, {
        action: "cancel",
        reason: "Guest called",
        cancellationKind: "guest_request",
      }),
    ).rejects.toMatchObject({ code: "unsupported_edit" });
    expect(await count("booking.host_action_previews", "guest_booking_id", scope.bookingId)).toBe(
      0,
    );
    const p = await preview();
    expect(p.impact.cancellationOutcome).toBeUndefined();
  });
});
