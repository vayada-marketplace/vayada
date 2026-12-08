import type { RequestContext } from "@vayada/backend-auth";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { ReviewReplyProvider } from "../integrations/channexReviewReplies.js";
import { createPgReviewReplyCommands } from "./pmsReviewReplies.js";
import { createPgPmsReviewReplyDraftPort } from "./pmsReviewReplyDrafts.js";
import { createPgPmsReviewRepository } from "../routes/pmsReviews.js";
import { IdempotencyKeyConflictError } from "./retrySafeWrite.js";

// VAY-2527 (decision 250): an AI app's response draft for a review, on the migrated database. One
// per review, never over one that waits or for a review with a response; a person or Undo
// discards exactly it. While one waits, Submit refuses a public response that names any booking's
// email, phone number or reference (not the hotel's own); Submit removes the draft.
const URL = process.env["TEST_DATABASE_URL"];
const PROPERTY = "25730000-0000-4000-8000-000000000001";
const OTHER_PROPERTY = "25730000-0000-4000-8000-000000000002";
const ACTOR = "25730000-0000-4000-8000-000000000003";
const OPERATION = "25730000-0000-4000-8000-000000000004";
const BOOKING = "25730000-0000-4000-8000-000000000005";
const WALK_IN = "25730000-0000-4000-8000-000000000006";
const REVIEW = "channex-review-1";

describe.skipIf(!URL)("review response drafts (PostgreSQL)", () => {
  const admin = new pg.Client({
    connectionString: URL ?? "postgresql://integration-test-disabled",
  });
  const pool = new pg.Pool({
    connectionString: URL ?? "postgresql://integration-test-disabled",
    max: 3,
  });
  const drafts = createPgPmsReviewReplyDraftPort(pool);
  const provider: ReviewReplyProvider = {
    check: vi.fn(async () => ({ state: "ready" as const })),
    send: vi.fn(async () => ({ state: "accepted" as const, replyBody: "Thanks" })),
  };
  const replies = createPgReviewReplyCommands({
    connectionString: URL ?? "postgresql://integration-test-disabled",
    provider,
  });
  const context = {
    actor: { internalUserId: ACTOR },
    audit: { requestId: "review-drafts-test" },
  } as RequestContext;
  const write = (key: string | null) => ({
    idempotencyKey: key,
    actorUserId: ACTOR,
    requestId: `request-${key ?? "none"}`,
    correlationId: null,
    source: "agent",
  });
  const save = (text: string, key: string | null = null, reviewId = REVIEW) =>
    drafts.save({
      propertyId: PROPERTY,
      reviewId,
      text,
      madeForUserId: ACTOR,
      aiOperationId: OPERATION,
      write: write(key),
    });
  const waiting = async () =>
    (
      await admin.query<{ id: string; body: string }>(
        "SELECT id::text, body FROM pms.review_reply_drafts WHERE property_id = $1::uuid",
        [PROPERTY],
      )
    ).rows;

  beforeAll(async () => {
    if (!/(^|[_-])(test|verify)([_-]|$)/i.test(new globalThis.URL(URL!).pathname))
      throw new Error("Refusing to run review draft integration tests outside a test database");
    await admin.connect();
  });
  beforeEach(async () => {
    vi.mocked(provider.send).mockClear();
    await cleanup();
    await seed();
  });
  afterAll(async () => {
    await cleanup();
    await replies.close();
    await pool.end();
    await admin.end();
  });

  it("saves one draft for a review, shows it, and never writes over it", async () => {
    const saved = await save("Thank you for staying with us.", "key-1");
    expect(saved).toMatchObject({
      ok: true,
      replayed: false,
      value: { propertyId: PROPERTY, reviewId: REVIEW },
    });
    // The same request again answers the same draft; it saves nothing new.
    await expect(save("Thank you for staying with us.", "key-1")).resolves.toMatchObject({
      ok: true,
      replayed: true,
      value: { draftId: saved.ok ? saved.value.draftId : "" },
    });
    await expect(save("A second draft.", "key-2")).resolves.toMatchObject({
      ok: false,
      error: { code: "reply_draft_exists" },
    });
    await expect(save("Other text, same key.", "key-1")).rejects.toBeInstanceOf(
      IdempotencyKeyConflictError,
    );
    const found = await drafts.findMany(PROPERTY, [REVIEW, "channex-review-2"]);
    expect([...found.keys()]).toEqual([REVIEW]);
    expect(found.get(REVIEW)).toMatchObject({
      text: "Thank you for staying with us.",
      madeByAi: { forUserId: ACTOR, forName: "Owner" },
    });
    // The audit row names the AI change, never the text.
    const audit = await admin.query<{ payload: unknown }>(
      `SELECT redacted_payload AS payload FROM platform.product_audit_events
       WHERE property_id = $1::uuid AND action = 'pms.review.reply_draft.save'`,
      [PROPERTY],
    );
    expect(JSON.stringify(audit.rows)).not.toContain("Thank you");
    expect(JSON.stringify(audit.rows)).toContain(OPERATION);
  });

  it("refuses a review with a response, one being submitted, or one of another property", async () => {
    await admin.query(
      `UPDATE pms.channel_reviews SET reply_body = 'Thanks' WHERE property_id = $1::uuid
         AND provider_review_id = $2`,
      [PROPERTY, REVIEW],
    );
    await expect(save("Thank you.")).resolves.toMatchObject({
      ok: false,
      error: { code: "review_replied" },
    });
    await admin.query(
      `INSERT INTO pms.review_reply_submissions (review_id, attempt_id, actor_user_id, body, state)
       SELECT id, gen_random_uuid(), $3::uuid, 'Thanks', 'uncertain' FROM pms.channel_reviews
       WHERE property_id = $1::uuid AND provider_review_id = $2`,
      [PROPERTY, "channex-review-2", ACTOR],
    );
    await expect(save("Thank you.", null, "channex-review-2")).resolves.toMatchObject({
      ok: false,
      error: { code: "review_replied" },
    });
    await expect(save("Thank you.", null, "other-property-review")).resolves.toMatchObject({
      ok: false,
      error: { code: "review_not_found" },
    });
    expect(await waiting()).toEqual([]);
  });

  it("discards exactly the draft, once", async () => {
    const saved = await save("Thank you.");
    if (!saved.ok) throw new Error("not saved");
    const discard = (draftId: string, reviewId = REVIEW) =>
      drafts.discard({ propertyId: PROPERTY, reviewId, draftId, write: write(null) });
    await expect(discard(OPERATION)).resolves.toMatchObject({
      ok: false,
      error: { code: "reply_draft_not_found" },
    });
    await expect(discard(saved.value.draftId, "channex-review-2")).resolves.toMatchObject({
      ok: false,
      error: { code: "reply_draft_not_found" },
    });
    await expect(discard(saved.value.draftId)).resolves.toMatchObject({
      ok: true,
      value: { draftId: saved.value.draftId, discarded: true },
    });
    expect(await waiting()).toEqual([]);
    await expect(discard(saved.value.draftId)).resolves.toMatchObject({
      ok: false,
      error: { code: "reply_draft_not_found" },
    });
  });

  it("while a draft waits, Submit refuses any booking's email, phone or reference", async () => {
    await save("Thank you.");
    for (const text of [
      "Thanks! Write to Guest.One@example.test any time.",
      "Thanks! Call +49 171 2345678.",
      "Thanks for booking pms-25730000aa01.",
    ]) {
      await expect(replies.submit(context, PROPERTY, REVIEW, text)).resolves.toMatchObject({
        state: "failed",
        reason: "booking_details",
        draft: text,
      });
    }
    expect(provider.send).not.toHaveBeenCalled();
    expect(await waiting()).toHaveLength(1);
    const submissions = await admin.query("SELECT 1 FROM pms.review_reply_submissions");
    expect(submissions.rows).toEqual([]);
  });

  it("lets the hotel's own contact details through, sends, and removes the draft", async () => {
    await admin.query(
      `INSERT INTO hotel_catalog.property_contact_channels
         (property_id, channel_type, value, is_public, source_system)
       VALUES ($1::uuid, 'email', 'Stay@Hotel.example', TRUE, 'booking'),
              ($1::uuid, 'phone', '+49 30 7654321', TRUE, 'booking')`,
      [PROPERTY],
    );
    // A walk-in booking staff entered with the hotel's own email and phone: still the hotel's.
    await admin.query(
      `INSERT INTO booking.guest_bookings
         (id, property_id, public_reference, lifecycle_status, check_in, check_out, currency,
          booking_channel, direct_booking_source)
       VALUES ($1::uuid, $2::uuid, 'PMS-25730000AB01', 'confirmed', '2026-09-06', '2026-09-07',
               'EUR', 'direct', 'booking_engine')`,
      [WALK_IN, PROPERTY],
    );
    await admin.query(
      `INSERT INTO booking.booking_guests
         (guest_booking_id, guest_role, first_name, last_name, email, phone)
       VALUES ($1::uuid, 'booker', 'Walk', 'In', 'stay@hotel.example', '030 7654321')`,
      [WALK_IN],
    );
    await save("Thank you.");
    await expect(
      replies.submit(
        context,
        PROPERTY,
        REVIEW,
        "Thank you! Write to stay@hotel.example or call 030 7654321.",
      ),
    ).resolves.toMatchObject({ state: "accepted" });
    expect(provider.send).toHaveBeenCalledTimes(1);
    expect(await waiting()).toEqual([]);
  });

  it("hides a draft once the review has a response, e.g. one given on the channel's own site", async () => {
    await save("Thank you.");
    expect((await drafts.findMany(PROPERTY, [REVIEW])).size).toBe(1);
    await admin.query(
      `UPDATE pms.channel_reviews SET reply_body = 'Answered in the extranet'
       WHERE property_id = $1::uuid AND provider_review_id = $2`,
      [PROPERTY, REVIEW],
    );
    expect((await drafts.findMany(PROPERTY, [REVIEW])).size).toBe(0);
  });

  it("hides a draft once a response from vayada went out, even when the channel confirms it without its text", async () => {
    const shown = async () => (await drafts.findMany(PROPERTY, [REVIEW])).size;
    // A response that failed leaves the review open, so an AI app may save a draft.
    await admin.query(
      `INSERT INTO pms.review_reply_submissions (review_id, attempt_id, actor_user_id, body, state)
       SELECT id, gen_random_uuid(), $3::uuid, 'Thank you for your review.', 'failed'
       FROM pms.channel_reviews WHERE property_id = $1::uuid AND provider_review_id = $2`,
      [PROPERTY, REVIEW, ACTOR],
    );
    await expect(save("Thank you.")).resolves.toMatchObject({ ok: true });
    expect(await shown()).toBe(1);
    // The channel then says that response went out after all, and gives no text.
    vi.mocked(provider.check).mockResolvedValueOnce({ state: "accepted" });
    await expect(replies.check(context, PROPERTY, REVIEW)).resolves.toMatchObject({
      state: "accepted",
    });
    const review = await admin.query<{ replyBody: string | null; state: string }>(
      `SELECT review.reply_body AS "replyBody", submission.state
       FROM pms.channel_reviews review
       JOIN pms.review_reply_submissions submission ON submission.review_id = review.id
       WHERE review.property_id = $1::uuid AND review.provider_review_id = $2`,
      [PROPERTY, REVIEW],
    );
    expect(review.rows).toEqual([{ replyBody: null, state: "accepted" }]);
    expect(await shown()).toBe(0);
    // Nor while a response is being sent.
    await admin.query(
      `UPDATE pms.review_reply_submissions SET state = 'uncertain'
       WHERE review_id IN (SELECT id FROM pms.channel_reviews WHERE property_id = $1::uuid)`,
      [PROPERTY],
    );
    expect(await shown()).toBe(0);
  });

  it("never leaves a draft beside a response when a save and Submit run at once", async () => {
    const [saved, submitted] = await Promise.all([
      save("Thank you."),
      replies.submit(context, PROPERTY, REVIEW, "Thank you for your review."),
    ]);
    expect(submitted).toMatchObject({ state: "accepted" });
    // Either the save came first (Submit then removed its draft) or Submit did (the save refused).
    if (!saved.ok) expect(saved.error.code).toBe("review_replied");
    expect(await waiting()).toEqual([]);
    expect(provider.send).toHaveBeenCalledTimes(1);
  });

  it("refuses a save that waited for Submit's lock, once Submit has reserved the response", async () => {
    // Submit's own transaction, held open: the review locked and the response reserved, as
    // Submit does before it calls the channel. The save starts while it is open.
    const submit = new pg.Client({ connectionString: URL });
    await submit.connect();
    let saving: ReturnType<typeof save> | undefined;
    try {
      await submit.query("BEGIN");
      const review = await submit.query<{ id: string; pid: number }>(
        `SELECT id::text, pg_backend_pid() AS pid FROM pms.channel_reviews
         WHERE property_id = $1::uuid AND provider_review_id = $2 FOR UPDATE`,
        [PROPERTY, REVIEW],
      );
      const { id: reviewId, pid } = review.rows[0]!;
      saving = save("Thank you.");
      // The save waits for the lock before Submit commits.
      let blocked = 0;
      for (let poll = 0; poll < 200 && blocked === 0; poll++) {
        blocked = (
          await admin.query(
            "SELECT pid FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))",
            [pid],
          )
        ).rowCount!;
        if (blocked === 0) await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(blocked).toBe(1);
      await submit.query(
        `INSERT INTO pms.review_reply_submissions (review_id, attempt_id, actor_user_id, body, state)
         VALUES ($1::uuid, gen_random_uuid(), $2::uuid, 'Thank you for your review.', 'uncertain')`,
        [reviewId, ACTOR],
      );
      await submit.query("COMMIT");
      await expect(saving).resolves.toMatchObject({
        ok: false,
        error: { code: "review_replied" },
      });
      expect(await waiting()).toEqual([]);
    } finally {
      // If a step failed, let the save finish here, not in the next test's cleanup.
      await submit.end();
      await saving?.catch(() => undefined);
    }
  });

  it("reads the reviews and one review with whether each has a response (VAY-2527)", async () => {
    const repository = createPgPmsReviewRepository({
      connectionString: URL ?? "postgresql://integration-test-disabled",
    });
    try {
      await admin.query(
        `UPDATE pms.channel_reviews SET reply_body = 'Thanks' WHERE property_id = $1::uuid
           AND provider_review_id = 'channex-review-2'`,
        [PROPERTY],
      );
      const listed = await repository.list(context, PROPERTY, { limit: 50, offset: 0 });
      expect(
        listed.items.map((item) => [item.reviewId, item.hasReply, item.replyBody]).sort(),
      ).toEqual([
        ["channex-review-1", false, null],
        ["channex-review-2", true, "Thanks"],
      ]);
      await expect(repository.get!(context, PROPERTY, REVIEW)).resolves.toMatchObject({
        reviewId: REVIEW,
        hasReply: false,
        body: "Great stay",
      });
      await expect(repository.get!(context, PROPERTY, "other-property-review")).resolves.toBeNull();
    } finally {
      await repository.close?.();
    }
  });

  it("checks nothing when no draft waits", async () => {
    await expect(
      replies.submit(context, PROPERTY, REVIEW, "Thanks! Write to guest.one@example.test."),
    ).resolves.toMatchObject({ state: "accepted" });
    expect(provider.send).toHaveBeenCalledTimes(1);
  });

  async function seed(): Promise<void> {
    await admin.query(
      `INSERT INTO identity.users (id, email, name, status)
       VALUES ($1::uuid, 'owner@example.test', 'Owner', 'active')`,
      [ACTOR],
    );
    await admin.query(
      `INSERT INTO hotel_catalog.properties (id, public_id, display_name, lifecycle_status)
       VALUES ($1::uuid, 'review-drafts-test', 'Review Drafts', 'active'),
              ($2::uuid, 'review-drafts-other', 'Review Drafts Other', 'active')`,
      [PROPERTY, OTHER_PROPERTY],
    );
    // Submit needs a connected Channex property; its binding claim is not what these tests check.
    await admin.query("BEGIN");
    await admin.query("SET LOCAL session_replication_role = replica");
    await admin.query(
      `INSERT INTO pms.channel_connections
         (property_id, provider, connection_status, external_property_id)
       VALUES ($1::uuid, 'channex', 'connected', 'external-review-drafts')`,
      [PROPERTY],
    );
    await admin.query("COMMIT");
    await admin.query(
      `INSERT INTO pms.channel_reviews (property_id, provider, provider_review_id, body)
       VALUES ($1::uuid, 'channex', $3, 'Great stay'),
              ($1::uuid, 'channex', 'channex-review-2', 'Nice'),
              ($2::uuid, 'channex', 'other-property-review', 'Fine')`,
      [PROPERTY, OTHER_PROPERTY, REVIEW],
    );
    await admin.query(
      `INSERT INTO booking.guest_bookings
         (id, property_id, public_reference, lifecycle_status, check_in, check_out, currency,
          booking_channel, direct_booking_source)
       VALUES ($1::uuid, $2::uuid, 'PMS-25730000AA01', 'confirmed', '2026-09-04', '2026-09-05',
               'EUR', 'direct', 'booking_engine')`,
      [BOOKING, PROPERTY],
    );
    await admin.query(
      `INSERT INTO booking.booking_guests
         (guest_booking_id, guest_role, first_name, last_name, email, phone)
       VALUES ($1::uuid, 'booker', 'Guest', 'One', 'guest.one@example.test', '0171 2345678')`,
      [BOOKING],
    );
  }

  async function cleanup(): Promise<void> {
    if (!admin.database) return;
    await admin.query("BEGIN");
    try {
      await admin.query("SET LOCAL session_replication_role = replica");
      const properties = [PROPERTY, OTHER_PROPERTY];
      for (const statement of [
        "DELETE FROM pms.review_reply_drafts WHERE property_id = ANY($1::uuid[])",
        "DELETE FROM pms.review_reply_submissions WHERE review_id IN (SELECT id FROM pms.channel_reviews WHERE property_id = ANY($1::uuid[]))",
        "DELETE FROM pms.channel_reviews WHERE property_id = ANY($1::uuid[])",
        "DELETE FROM pms.channel_connections WHERE property_id = ANY($1::uuid[])",
        "DELETE FROM hotel_catalog.property_contact_channels WHERE property_id = ANY($1::uuid[])",
        "DELETE FROM platform.product_audit_events WHERE property_id = ANY($1::uuid[])",
        "DELETE FROM platform.idempotency_keys WHERE property_id = ANY($1::uuid[])",
      ])
        await admin.query(statement, [properties]);
      await admin.query(
        "DELETE FROM booking.booking_guests WHERE guest_booking_id = ANY($1::uuid[])",
        [[BOOKING, WALK_IN]],
      );
      await admin.query("DELETE FROM booking.guest_bookings WHERE id = ANY($1::uuid[])", [
        [BOOKING, WALK_IN],
      ]);
      await admin.query("DELETE FROM hotel_catalog.properties WHERE id = ANY($1::uuid[])", [
        properties,
      ]);
      await admin.query("DELETE FROM identity.users WHERE id = $1::uuid", [ACTOR]);
      await admin.query("COMMIT");
    } catch (error) {
      await admin.query("ROLLBACK");
      throw error;
    }
  }
});
