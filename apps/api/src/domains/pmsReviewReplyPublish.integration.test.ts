import { randomUUID } from "node:crypto";

import type { RequestContext } from "@vayada/backend-auth";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { ReviewReplyProvider } from "../integrations/channexReviewReplies.js";
import { createPgPmsReviewRepository } from "../routes/pmsReviews.js";
import { createPgReviewReplyCommands } from "./pmsReviewReplies.js";

// VAY-2532 card A, on the migrated database: an AI change publishes a review response only after a
// person's Yes. Its text is checked again when the Yes runs it (no other booking's details, no
// link, no bank details), only its own response counts as done (a retry with the same text answers
// how it stands; any other response refuses), and the route lets through only the executor's
// request for an operation that asked first, of this action, on this property, for this person.
const URL = process.env["TEST_DATABASE_URL"];
const PROPERTY = "25320000-0000-4000-8000-000000000001";
const OTHER_PROPERTY = "25320000-0000-4000-8000-000000000002";
const ORG = "25320000-0000-4000-8000-000000000003";
const ACTOR = "25320000-0000-4000-8000-000000000004";
const OTHER_USER = "25320000-0000-4000-8000-000000000005";
const BOOKING = "25320000-0000-4000-8000-000000000006";
const REVIEW = "channex-review-publish-1";
const PROPERTIES = [PROPERTY, OTHER_PROPERTY];

describe.skipIf(!URL)("publishing a review response for an AI change (PostgreSQL)", () => {
  const connectionString = URL ?? "postgresql://integration-test-disabled";
  const admin = new pg.Client({ connectionString });
  const provider: ReviewReplyProvider = {
    check: vi.fn(async () => ({ state: "ready" as const })),
    send: vi.fn(async () => ({ state: "accepted" as const, replyBody: "Thanks" })),
  };
  const replies = createPgReviewReplyCommands({ connectionString, provider });
  const repository = createPgPmsReviewRepository({ connectionString });
  const context = {
    actor: { internalUserId: ACTOR },
    audit: { requestId: "review-publish-test" },
  } as RequestContext;
  const publish = (text: string) =>
    replies.submit(context, PROPERTY, REVIEW, text, { aiChange: true });
  const submissions = async () =>
    (
      await admin.query<{ state: string; body: string }>(
        `SELECT submission.state, submission.body FROM pms.review_reply_submissions submission
         JOIN pms.channel_reviews review ON review.id = submission.review_id
         WHERE review.property_id = $1::uuid`,
        [PROPERTY],
      )
    ).rows;

  beforeAll(async () => {
    if (!/(^|[_-])(test|verify)([_-]|$)/i.test(new globalThis.URL(URL!).pathname))
      throw new Error("Refusing to run review publish integration tests outside a test database");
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
    await repository.close?.();
    await admin.end();
  });

  it("refuses another booking's email or reference, a link or bank details, and sends nothing", async () => {
    for (const [text, reason] of [
      // A guest's address is refused without any booking read; a booking's reference by it.
      ["Please write to guest.one@example.test about it.", "public_contact"],
      ["Call 0171 2345678 for help.", "public_contact"],
      ["Your booking PMS-25320000AA01 is noted.", "other_booking_details"],
      ["Book direct at https://example.com/offer next time.", "public_link_or_bank"],
      ["Pay to IBAN DE89 3704 0044 0532 0130 00.", "public_link_or_bank"],
      [
        "Please pay the deposit to DE89 3704 0044 0532 0130 00 before arrival.",
        "public_link_or_bank",
      ],
      ["Book direct next time at ourhotel.com.", "public_link_or_bank"],
    ])
      await expect(publish(text)).resolves.toMatchObject({ state: "failed", reason });
    expect(provider.send).not.toHaveBeenCalled();
    expect(await submissions()).toEqual([]);
  });

  it("publishes its text, removes a waiting draft, and answers a retry with how it stands", async () => {
    await admin.query(
      `INSERT INTO pms.review_reply_drafts
         (property_id, review_id, body, made_for_user_id, ai_operation_id)
       SELECT $1::uuid, id, 'An AI draft.', $3::uuid, gen_random_uuid()
       FROM pms.channel_reviews WHERE property_id = $1::uuid AND provider_review_id = $2`,
      [PROPERTY, REVIEW, ACTOR],
    );
    const text = "Thank you for staying with us; breakfast now runs until 11.";
    await expect(publish(text)).resolves.toMatchObject({ state: "accepted" });
    expect(provider.send).toHaveBeenCalledTimes(1);
    expect(await submissions()).toEqual([{ state: "accepted", body: text }]);
    const drafts = await admin.query(
      "SELECT 1 FROM pms.review_reply_drafts WHERE property_id = $1::uuid",
      [PROPERTY],
    );
    expect(drafts.rowCount).toBe(0);
    // The executor's retry with the same key sends the same text: how it stands, nothing sent.
    await expect(publish(text)).resolves.toMatchObject({ state: "accepted" });
    // Any other text finds a response: nothing to publish.
    await expect(publish("A second response.")).resolves.toMatchObject({
      state: "failed",
      reason: "review_replied",
    });
    expect(provider.send).toHaveBeenCalledTimes(1);
  });

  it("answers the executor's retry after a send that broke with how it stands, sending once", async () => {
    vi.mocked(provider.send).mockRejectedValueOnce(new Error("socket hang up"));
    const text = "Thank you, we hope to see you again.";
    await expect(publish(text)).rejects.toThrow(/socket hang up/);
    await expect(publish(text)).resolves.toMatchObject({ state: "uncertain" });
    expect(provider.send).toHaveBeenCalledTimes(1);
    expect(await submissions()).toEqual([{ state: "uncertain", body: text }]);
  });

  it("leaves a person's Submit as it was: a person may publish a link", async () => {
    await expect(
      replies.submit(context, PROPERTY, REVIEW, "Our new rooms: https://example.com/rooms"),
    ).resolves.toMatchObject({ state: "accepted" });
    expect(provider.send).toHaveBeenCalledTimes(1);
  });

  it("lets through only an operation that asked first, of this action, here, for this person, running", async () => {
    const expected = {
      action: "review_reply_publish",
      organizationId: ORG,
      propertyId: PROPERTY,
      userId: ACTOR,
      reviewId: REVIEW,
    };
    const asked = await operation({});
    // The review id as the route has it, in any letter case.
    await expect(
      repository.askedFirstAiChange!(asked, { ...expected, reviewId: REVIEW.toUpperCase() }),
    ).resolves.toBe(true);
    await expect(repository.askedFirstAiChange!(asked, expected)).resolves.toBe(true);
    // VAY-2663 (decision 279a): an AI app's MCP change runs at once, with no Yes.
    await expect(
      repository.askedFirstAiChange!(await operation({ group: "do" }), expected),
    ).resolves.toBe(true);
    for (const other of [
      // An in-app change that ran without a Yes.
      { group: "do" as const, surface: "in_app" as const },
      // Still waiting for its answer.
      { status: "pending" as const },
      { action: "review_reply_draft_save" },
      { propertyId: OTHER_PROPERTY },
      { userId: OTHER_USER },
      // A Yes for another review of the same property.
      { reviewId: "channex-review-other" },
    ])
      await expect(repository.askedFirstAiChange!(await operation(other), expected)).resolves.toBe(
        false,
      );
    await expect(
      repository.askedFirstAiChange!(asked, {
        ...expected,
        organizationId: "25320000-0000-4000-8000-0000000000ff",
      }),
    ).resolves.toBe(false);
    await expect(repository.askedFirstAiChange!(randomUUID(), expected)).resolves.toBe(false);
  });

  async function operation(values: {
    group?: "ask" | "do";
    status?: "running" | "pending";
    action?: string;
    propertyId?: string;
    userId?: string;
    reviewId?: string;
    surface?: "mcp" | "in_app";
  }): Promise<string> {
    const id = randomUUID();
    const status = values.status ?? "running";
    await admin.query(
      `INSERT INTO platform.ai_operations
         (id, organization_id, property_id, user_id, surface, connection_id, conversation_id,
          client, action, action_version, action_group, business_key, arguments, status,
          expires_at, lease_owner, lease_expires_at, started_at)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $9,
               CASE WHEN $9 = 'mcp' THEN gen_random_uuid() END,
               CASE WHEN $9 = 'in_app' THEN gen_random_uuid() END, 'test-client', $5,
               1, $6, encode(sha256(convert_to($1::text, 'UTF8')), 'hex'),
               jsonb_build_object('reviewId', $8::text), $7,
               CASE WHEN $7 = 'pending' THEN now() + interval '10 minutes' END,
               CASE WHEN $7 = 'running' THEN 'test-lease' END,
               CASE WHEN $7 = 'running' THEN now() + interval '1 minute' END,
               CASE WHEN $7 = 'running' THEN now() END)`,
      [
        id,
        ORG,
        values.propertyId ?? PROPERTY,
        values.userId ?? ACTOR,
        values.action ?? "review_reply_publish",
        values.group ?? "ask",
        status,
        values.reviewId ?? REVIEW,
        values.surface ?? "mcp",
      ],
    );
    return id;
  }

  async function seed(): Promise<void> {
    await admin.query(
      `INSERT INTO identity.organizations (id, kind, name, slug, status)
       VALUES ($1::uuid, 'hotel_group', 'VAY-2532 Review Publish', 'vay-2532-review-publish', 'active')`,
      [ORG],
    );
    await admin.query(
      `INSERT INTO identity.users (id, email, name, status)
       VALUES ($1::uuid, 'owner-2532@example.test', 'Owner', 'active'),
              ($2::uuid, 'other-2532@example.test', 'Other', 'active')`,
      [ACTOR, OTHER_USER],
    );
    await admin.query(
      `INSERT INTO hotel_catalog.properties (id, public_id, display_name, lifecycle_status)
       VALUES ($1::uuid, 'review-publish-test', 'Review Publish', 'active'),
              ($2::uuid, 'review-publish-other', 'Review Publish Other', 'active')`,
      PROPERTIES,
    );
    // Submit needs a connected Channex property; its binding claim is not what these tests check.
    await admin.query("BEGIN");
    await admin.query("SET LOCAL session_replication_role = replica");
    await admin.query(
      `INSERT INTO pms.channel_connections
         (property_id, provider, connection_status, external_property_id)
       VALUES ($1::uuid, 'channex', 'connected', 'external-review-publish')`,
      [PROPERTY],
    );
    await admin.query("COMMIT");
    await admin.query(
      `INSERT INTO pms.channel_reviews (property_id, provider, provider_review_id, body)
       VALUES ($1::uuid, 'channex', $2, 'Great stay')`,
      [PROPERTY, REVIEW],
    );
    await admin.query(
      `INSERT INTO booking.guest_bookings
         (id, property_id, public_reference, lifecycle_status, check_in, check_out, currency,
          booking_channel, direct_booking_source)
       VALUES ($1::uuid, $2::uuid, 'PMS-25320000AA01', 'confirmed', '2026-09-04', '2026-09-05',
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
    // The audit table is append-only: its trigger is off only inside this transaction.
    await admin.query("BEGIN");
    try {
      await admin.query("SET LOCAL session_replication_role = replica");
      for (const sql of [
        "DELETE FROM platform.ai_operations WHERE property_id = ANY($1::uuid[])",
        "DELETE FROM pms.review_reply_drafts WHERE property_id = ANY($1::uuid[])",
        "DELETE FROM pms.review_reply_submissions WHERE review_id IN (SELECT id FROM pms.channel_reviews WHERE property_id = ANY($1::uuid[]))",
        "DELETE FROM pms.channel_reviews WHERE property_id = ANY($1::uuid[])",
        "DELETE FROM pms.channel_connections WHERE property_id = ANY($1::uuid[])",
        "DELETE FROM platform.product_audit_events WHERE property_id = ANY($1::uuid[])",
        "DELETE FROM platform.idempotency_keys WHERE property_id = ANY($1::uuid[])",
        "DELETE FROM booking.booking_guests WHERE guest_booking_id IN (SELECT id FROM booking.guest_bookings WHERE property_id = ANY($1::uuid[]))",
        "DELETE FROM booking.guest_bookings WHERE property_id = ANY($1::uuid[])",
        "DELETE FROM hotel_catalog.properties WHERE id = ANY($1::uuid[])",
      ])
        await admin.query(sql, [PROPERTIES]);
      await admin.query("DELETE FROM identity.users WHERE id = ANY($1::uuid[])", [
        [ACTOR, OTHER_USER],
      ]);
      await admin.query("DELETE FROM identity.organizations WHERE id = $1::uuid", [ORG]);
      await admin.query("COMMIT");
    } catch (error) {
      await admin.query("ROLLBACK");
      throw error;
    }
  }
});
