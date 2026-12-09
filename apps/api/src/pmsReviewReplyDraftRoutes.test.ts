import { staffAccessPermissionKeys, type RequestContext } from "@vayada/backend-auth";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";

import type {
  PmsReviewReplyDraft,
  PmsReviewReplyDraftError,
  PmsReviewReplyDraftPort,
} from "./domains/pmsReviewReplyDrafts.js";
import type { ReviewReplyStatus } from "./domains/pmsReviewReplies.js";
import { IdempotencyKeyConflictError } from "./domains/retrySafeWrite.js";
import { registerPmsReviewRoutes, type PmsReview } from "./routes/pmsReviews.js";

// VAY-2527 (decision 250): only an AI change saves a response draft for a review; a person or Undo
// discards it; only a person submits a response. The review reads show the draft that waits.
const propertyId = "25270000-0000-4000-8000-000000000011";
const organizationId = "25270000-0000-4000-8000-000000000013";
const actorId = "25270000-0000-4000-8000-000000000014";
const draftId = "25270000-0000-4000-8000-000000000015";
const operationId = "25270000-0000-4000-8000-000000000016";
const reviewId = "channex-review-1";
const base = `/properties/${propertyId}/reviews`;
const change = { access: "change", toolCallId: `op_${operationId}` } as const;

type Delegation = { access: "read" | "change"; toolCallId: string } | undefined;
type Calls = {
  save: unknown[];
  discard: unknown[];
  submit: unknown[];
  findMany: unknown[];
  asked: unknown[];
};

const review = (id: string): PmsReview => ({
  reviewId: id,
  channel: "booking",
  guestDisplayName: null,
  rating: "9.0",
  body: "",
  replyBody: null,
  reviewedAt: "2026-12-01T10:00:00.000Z",
  updatedAt: "2026-12-01T10:00:00.000Z",
  replySubmission: null,
});
const waiting: PmsReviewReplyDraft = {
  id: draftId,
  text: "Thank you for staying with us.",
  createdAt: "2026-12-07T10:00:00.000Z",
  madeByAi: { forUserId: actorId, forName: "Test Owner" },
};

let app: FastifyInstance | null = null;
let calls: Calls = { save: [], discard: [], submit: [], findMany: [], asked: [] };
afterEach(async () => {
  await app?.close();
  app = null;
});

async function testApp(
  delegation: Delegation,
  refusal?: PmsReviewReplyDraftError | "key",
  options: {
    drafts?: boolean;
    findManyFails?: boolean;
    withoutReply?: boolean;
    withoutRead?: boolean;
    /** VAY-2532: what the AI operations store answers for the executor's request. */
    askedFirst?: boolean;
    submitted?: ReviewReplyStatus;
  } = {},
) {
  calls = { save: [], discard: [], submit: [], findMany: [], asked: [] };
  const replyDrafts: PmsReviewReplyDraftPort = {
    async findMany(property, reviewIds) {
      calls.findMany.push({ property, reviewIds });
      if (options.findManyFails) throw new Error("relation does not exist");
      return new Map(reviewIds.includes(reviewId) ? [[reviewId, waiting]] : []);
    },
    async save(input) {
      calls.save.push(input);
      if (refusal === "key") throw new IdempotencyKeyConflictError();
      if (refusal) return { ok: false, error: refusal };
      return {
        ok: true,
        replayed: false,
        value: {
          propertyId: input.propertyId,
          reviewId: input.reviewId,
          draftId,
          createdAt: "2026-12-07T10:00:00.000Z",
        },
      };
    },
    async discard(input) {
      calls.discard.push(input);
      if (refusal && refusal !== "key") return { ok: false, error: refusal };
      return {
        ok: true,
        replayed: false,
        value: {
          propertyId: input.propertyId,
          reviewId: input.reviewId,
          draftId: input.draftId,
          discarded: true,
        },
      };
    },
  };
  const target = Fastify({ logger: false });
  target.decorateRequest("authContext", null);
  target.addHook("onRequest", async (request) => {
    request.authContext = {
      actor: { internalUserId: actorId, status: "active" },
      selectedOrganization: { organizationId, kind: "hotel_group", status: "active" },
      membership: {
        membershipId: "25270000-0000-4000-8000-000000000017",
        roleKey: options.withoutReply ? "hotel_custom" : "hotel_owner",
        status: "active",
        // A reader (the inbox read key only), as in pmsReviewsAccess.test.ts.
        permissions: options.withoutReply
          ? ["pms.inbox.read"]
          : ["pms.operations.read", "pms.operations.manage", ...staffAccessPermissionKeys].filter(
              (key) => !(options.withoutRead && key === "pms.inbox.read"),
            ),
        propertyAccess: {
          mode: "all",
          roleKey: options.withoutReply ? "hotel_custom" : "hotel_owner",
          accessOrigin: "agency",
          assignedPropertyIds: [],
        },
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
        ["pms", "pms_property"],
        ["hotel_catalog", "property"],
      ].map(([product, resourceType]) => ({
        product,
        resourceType,
        resourceId: propertyId,
        relationship: "owner",
        status: "active",
      })),
      audit: {
        requestId: "request-1",
        source: delegation ? "agent" : "api",
        receivedAt: "2026-12-07T10:00:00.000Z",
      },
      ...(delegation ? { delegation: { channel: "mcp", ...delegation } } : {}),
    } as unknown as RequestContext;
  });
  await target.register(registerPmsReviewRoutes, {
    repository: {
      async list() {
        return { items: [review(reviewId), review("channex-review-2")], total: 2 };
      },
      async get(_context, _property, id) {
        return id === reviewId ? review(reviewId) : null;
      },
      replies: {
        async check() {
          return { state: "ready" };
        },
        async submit(_context, _property, id, text, submitOptions) {
          calls.submit.push({ id, text, ...(submitOptions?.aiChange ? { aiChange: true } : {}) });
          return (
            options.submitted ?? { state: "uncertain", reason: "confirmation_pending", draft: text }
          );
        },
        async close() {},
      },
      ...(options.drafts === false ? {} : { replyDrafts }),
      ...(options.askedFirst === undefined
        ? {}
        : {
            async askedFirstAiChange(id: string, expected: unknown) {
              calls.asked.push({ id, expected });
              return options.askedFirst!;
            },
          }),
    },
    propertyAccessRepository: {
      async findMembershipPropertyScope() {
        return null;
      },
    },
  });
  app = target;
  return target;
}

describe("review response drafts (VAY-2527)", () => {
  it("saves a draft only for an AI change, for its person and its AI change", async () => {
    const target = await testApp(change);
    const response = await target.inject({
      method: "POST",
      url: `${base}/${reviewId}/reply-draft`,
      headers: { "idempotency-key": "key-1" },
      payload: { text: "  Thank you for staying with us.  " },
    });
    expect(response.statusCode, response.body).toBe(201);
    expect(response.json()).toEqual({
      propertyId,
      reviewId,
      draftId,
      createdAt: "2026-12-07T10:00:00.000Z",
      replayed: false,
    });
    expect(calls.save).toEqual([
      expect.objectContaining({
        propertyId,
        reviewId,
        text: "Thank you for staying with us.",
        madeForUserId: actorId,
        aiOperationId: operationId,
        write: expect.objectContaining({ idempotencyKey: "key-1", actorUserId: actorId }),
      }),
    ]);
  });

  it("refuses a draft from a person, an AI read, or an AI call that isn't the executor's", async () => {
    for (const delegation of [
      undefined,
      { access: "read", toolCallId: `op_${operationId}` },
      { access: "change", toolCallId: "call-1" },
    ] as const) {
      const target = await testApp(delegation);
      const response = await target.inject({
        method: "POST",
        url: `${base}/${reviewId}/reply-draft`,
        payload: { text: "Thank you." },
      });
      expect(response.statusCode).toBe(403);
      expect(response.json()).toMatchObject({ code: "ai_changes_only" });
      expect(calls.save).toEqual([]);
      await target.close();
      app = null;
    }
  });

  it("refuses an AI change for a person without the reply permission", async () => {
    const target = await testApp(change, undefined, { withoutReply: true });
    const response = await target.inject({
      method: "POST",
      url: `${base}/${reviewId}/reply-draft`,
      payload: { text: "Thank you." },
    });
    expect(response.statusCode).toBe(403);
    expect(calls.save).toEqual([]);
  });

  it("refuses the draft routes to a member who may reply but not read the Inbox", async () => {
    for (const [delegation, url, payload] of [
      [change, `${base}/${reviewId}/reply-draft`, { text: "Thank you." }],
      [undefined, `${base}/${reviewId}/reply-draft/discard`, { draftId }],
    ] as const) {
      const target = await testApp(delegation, undefined, { withoutRead: true });
      const response = await target.inject({ method: "POST", url, payload });
      expect(response.statusCode).toBe(403);
      await target.close();
      app = null;
    }
    expect(calls.save).toEqual([]);
    expect(calls.discard).toEqual([]);
  });

  it("refuses a body other than text, empty text, control characters or 10001 characters", async () => {
    for (const payload of [
      { text: "Thanks", extra: true },
      { text: "   " },
      { text: "Thanks\u0007" },
      { text: "x".repeat(10001) },
      [],
    ]) {
      const target = await testApp(change);
      const response = await target.inject({
        method: "POST",
        url: `${base}/${reviewId}/reply-draft`,
        payload: payload as object,
      });
      expect([JSON.stringify(payload).slice(0, 30), response.statusCode]).toEqual([
        JSON.stringify(payload).slice(0, 30),
        400,
      ]);
      expect(calls.save).toEqual([]);
      await target.close();
      app = null;
    }
  });

  it("answers the store's refusals with their code, and a reused key as a conflict", async () => {
    for (const [refusal, statusCode, code] of [
      [{ code: "review_not_found", message: "x" }, 404, "review_not_found"],
      [{ code: "review_replied", message: "x" }, 409, "review_replied"],
      [{ code: "reply_draft_exists", message: "x" }, 409, "reply_draft_exists"],
      ["key", 409, "idempotency_conflict"],
    ] as const) {
      const target = await testApp(change, refusal);
      const response = await target.inject({
        method: "POST",
        url: `${base}/${reviewId}/reply-draft`,
        payload: { text: "Thank you." },
      });
      expect([code, response.statusCode]).toEqual([code, statusCode]);
      expect(response.json()).toMatchObject({ code });
      await target.close();
      app = null;
    }
  });

  it("lets a person or Undo (an AI change) discard exactly the draft, never an AI read", async () => {
    for (const [delegation, statusCode] of [
      [undefined, 200],
      [change, 200],
      [{ access: "read", toolCallId: "call-1" }, 403],
    ] as const) {
      const target = await testApp(delegation);
      const response = await target.inject({
        method: "POST",
        url: `${base}/${reviewId}/reply-draft/discard`,
        payload: { draftId: draftId.toUpperCase() },
      });
      expect(response.statusCode).toBe(statusCode);
      if (statusCode === 200) {
        expect(response.json()).toEqual({
          propertyId,
          reviewId,
          draftId,
          discarded: true,
          replayed: false,
        });
        expect(calls.discard).toEqual([expect.objectContaining({ propertyId, reviewId, draftId })]);
      } else expect(calls.discard).toEqual([]);
      await target.close();
      app = null;
    }
  });

  it("answers a discard of a draft that is gone with 404, and a bad body with 400", async () => {
    let target = await testApp(undefined, { code: "reply_draft_not_found", message: "gone" });
    let response = await target.inject({
      method: "POST",
      url: `${base}/${reviewId}/reply-draft/discard`,
      payload: { draftId },
    });
    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({ code: "reply_draft_not_found" });
    await target.close();
    target = await testApp(undefined);
    response = await target.inject({
      method: "POST",
      url: `${base}/${reviewId}/reply-draft/discard`,
      payload: { draftId: "not-a-uuid" },
    });
    expect(response.statusCode).toBe(400);
    expect(calls.discard).toEqual([]);
  });

  it("lets only a person submit a response", async () => {
    for (const delegation of [change, { access: "read", toolCallId: "call-1" }] as const) {
      const target = await testApp(delegation);
      const response = await target.inject({
        method: "POST",
        url: `${base}/${reviewId}/reply`,
        payload: { text: "Thank you." },
      });
      expect(response.statusCode).toBe(403);
      expect(response.json()).toMatchObject({ code: "delegation_refused" });
      expect(calls.submit).toEqual([]);
      await target.close();
      app = null;
    }
    const target = await testApp(undefined);
    const response = await target.inject({
      method: "POST",
      url: `${base}/${reviewId}/reply`,
      payload: { text: "Thank you." },
    });
    expect(response.statusCode).toBe(200);
    expect(calls.submit).toEqual([{ id: reviewId, text: "Thank you." }]);
  });

  it("shows the waiting draft in the list and in one review's read", async () => {
    const target = await testApp(undefined);
    const list = await target.inject({ method: "GET", url: base });
    expect(list.statusCode).toBe(200);
    expect(list.json().items.map((item: PmsReview) => [item.reviewId, item.replyDraft])).toEqual([
      [reviewId, waiting],
      ["channex-review-2", null],
    ]);
    expect(calls.findMany).toEqual([
      { property: propertyId, reviewIds: [reviewId, "channex-review-2"] },
    ]);
    const one = await target.inject({ method: "GET", url: `${base}/${reviewId}` });
    expect(one.statusCode).toBe(200);
    expect(one.json()).toEqual({
      propertyId,
      item: expect.objectContaining({ reviewId, replyDraft: waiting }),
    });
    const missing = await target.inject({ method: "GET", url: `${base}/channex-review-9` });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toMatchObject({ code: "review_not_found" });
  });

  it("still lists the reviews when the drafts can't be read", async () => {
    const target = await testApp(undefined, undefined, { findManyFails: true });
    const list = await target.inject({ method: "GET", url: base });
    expect(list.statusCode).toBe(200);
    expect(list.json().items).toHaveLength(2);
    expect(list.json().items[0]).not.toHaveProperty("replyDraft");
  });

  it("keeps the reads working without the draft store, and refuses drafts", async () => {
    const target = await testApp(change, undefined, { drafts: false });
    const list = await target.inject({ method: "GET", url: base });
    expect(list.statusCode).toBe(200);
    expect(list.json().items[0]).not.toHaveProperty("replyDraft");
    const save = await target.inject({
      method: "POST",
      url: `${base}/${reviewId}/reply-draft`,
      payload: { text: "Thank you." },
    });
    expect(save.statusCode).toBe(503);
  });
});

describe("publishing a response for an AI change a person said Yes to (VAY-2532)", () => {
  const post = (target: FastifyInstance) =>
    target.inject({
      method: "POST",
      url: `${base}/${reviewId}/reply`,
      payload: { text: "  Thank you for staying with us.  " },
    });

  it("lets through only the executor's request for an operation that asked first", async () => {
    const accepted = { state: "accepted", draft: "Thank you for staying with us." } as const;
    let target = await testApp(change, undefined, { askedFirst: true, submitted: accepted });
    let response = await post(target);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ state: "accepted" });
    expect(calls.asked).toEqual([
      {
        id: operationId,
        expected: {
          action: "review_reply_publish",
          organizationId,
          propertyId,
          userId: actorId,
          reviewId,
        },
      },
    ]);
    expect(calls.submit).toEqual([
      { id: reviewId, text: "Thank you for staying with us.", aiChange: true },
    ]);
    await target.close();
    app = null;

    // An operation that ran without a Yes, of another action, elsewhere or for someone else.
    target = await testApp(change, undefined, { askedFirst: false });
    response = await post(target);
    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({ code: "delegation_refused" });
    expect(calls.asked).toHaveLength(1);
    expect(calls.submit).toEqual([]);
    await target.close();
    app = null;

    // An AI read, or a change call that is not the executor's, is never looked up.
    for (const delegation of [
      { access: "read", toolCallId: `op_${operationId}` },
      { access: "change", toolCallId: "call-1" },
    ] as const) {
      target = await testApp(delegation, undefined, { askedFirst: true });
      response = await post(target);
      expect(response.statusCode).toBe(403);
      expect(calls.asked).toEqual([]);
      expect(calls.submit).toEqual([]);
      await target.close();
      app = null;
    }
  });

  it("refuses an AI change for a member who may reply but not read the Inbox", async () => {
    const target = await testApp(change, undefined, { askedFirst: true, withoutRead: true });
    const response = await post(target);
    expect(response.statusCode).toBe(403);
    expect(response.json().code).not.toBe("delegation_refused");
    expect(calls.submit).toEqual([]);
  });

  it("answers the executor in codes that tell done from refused; nothing else is done", async () => {
    for (const [submitted, statusCode, body] of [
      [{ state: "uncertain", reason: "confirmation_pending" }, 200, { state: "uncertain" }],
      [
        { state: "failed", reason: "other_booking_details" },
        422,
        { code: "other_booking_details" },
      ],
      [{ state: "failed", reason: "public_link_or_bank" }, 422, { code: "public_link_or_bank" }],
      [{ state: "failed", reason: "public_contact" }, 422, { code: "public_contact" }],
      [{ state: "failed", reason: "review_replied" }, 409, { code: "review_replied" }],
      [
        { state: "unavailable", reason: "connection_unavailable" },
        409,
        { code: "reply_unavailable" },
      ],
      [{ state: "failed", reason: "provider_rejected" }, 409, { code: "reply_failed" }],
    ] as const) {
      const target = await testApp(change, undefined, {
        askedFirst: true,
        submitted: { ...submitted, draft: "Thank you for staying with us." } as ReviewReplyStatus,
      });
      const response = await post(target);
      expect([submitted.reason, response.statusCode]).toEqual([submitted.reason, statusCode]);
      expect(response.json()).toMatchObject(body);
      // The AI app never gets the text back from the route.
      expect(JSON.stringify(response.json())).not.toContain("Thank you");
      await target.close();
      app = null;
    }
  });

  it("keeps a person's Submit as it was: the state in a 200, without the AI's checks", async () => {
    const target = await testApp(undefined, undefined, {
      askedFirst: true,
      submitted: { state: "failed", reason: "review_replied" } as ReviewReplyStatus,
    });
    const response = await post(target);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ state: "failed", reason: "review_replied" });
    expect(calls.asked).toEqual([]);
    expect(calls.submit).toEqual([{ id: reviewId, text: "Thank you for staying with us." }]);
  });
});
