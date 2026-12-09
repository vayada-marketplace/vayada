import pg from "pg";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { requireAuthContext, type RequestContext } from "@vayada/backend-auth";
import { hasPermission, type PropertyAccessRepository } from "@vayada/backend-authorization";
import type { ReviewReplyCommands, ReviewReplyStatus } from "../domains/pmsReviewReplies.js";
import {
  createPgPmsReviewReplyDraftPort,
  type PmsReviewReplyDraft,
  type PmsReviewReplyDraftError,
  type PmsReviewReplyDraftPort,
} from "../domains/pmsReviewReplyDrafts.js";
import {
  IdempotencyKeyConflictError,
  InvalidIdempotencyKeyError,
  writeContextOf,
} from "../domains/retrySafeWrite.js";
import { GUEST_SEND_TEXT_REFUSALS, isGuestSendTextRefusal } from "../domains/guestSendText.js";
import { aiChangeOperationId, isAskedFirstAiChange } from "./aiChangeRequest.js";
import type { GuestReviewCommands } from "../domains/pmsGuestReviews.js";
import { parseGuestReviewDraft } from "../integrations/channexGuestReviews.js";
import { enforcePmsPropertyRoutePolicy } from "./pmsPropertyPolicy.js";

export type PmsReview = {
  reviewId: string;
  channel: string | null;
  guestDisplayName: string | null;
  rating: string | null;
  body: string;
  replyBody: string | null;
  /** Whether the review has a public response (VAY-2527: AI apps learn it without the text). */
  hasReply?: boolean;
  reviewedAt: string | null;
  updatedAt: string;
  replySubmission?: ReviewReplyStatus | null;
  /** VAY-2527: a response an AI app saved as a draft, waiting for a person; null when none. */
  replyDraft?: PmsReviewReplyDraft | null;
};

export type PmsReviewRepository = {
  list(
    context: RequestContext,
    propertyId: string,
    filters: { channel?: string; minRating?: number; limit: number; offset: number },
  ): Promise<{ items: PmsReview[]; total: number }>;
  /** One review by the channel's review id; null when the property has none by that id. */
  get?(context: RequestContext, propertyId: string, reviewId: string): Promise<PmsReview | null>;
  replies?: ReviewReplyCommands;
  replyDrafts?: PmsReviewReplyDraftPort;
  guestReviews?: GuestReviewCommands;
  /**
   * VAY-2532: whether an AI change request runs an operation that asked first (someone said Yes
   * on its card), of this action, on this property and review, for this person
   * (aiChangeRequest.ts).
   * Without it no AI request submits a response.
   */
  askedFirstAiChange?(
    operationId: string,
    expected: {
      action: string;
      organizationId: string;
      propertyId: string;
      userId: string;
      reviewId: string;
    },
  ): Promise<boolean>;
  close?(): Promise<void>;
};

/** The one AI change that submits a response: only after a person's Yes on its card. */
const REVIEW_REPLY_PUBLISH = "review_reply_publish";

const REVIEW_COLUMNS = `provider_review_id AS "reviewId", channel,
  guest_display_name AS "guestDisplayName", rating::text, body,
  reply_body AS "replyBody", (reply_body IS NOT NULL) AS "hasReply", reviewed_at AS "reviewedAt",
  updated_at AS "updatedAt",
  (SELECT jsonb_build_object('state', s.state, 'draft', s.body, 'reason', s.reason)
   FROM pms.review_reply_submissions s WHERE s.review_id = pms.channel_reviews.id) AS "replySubmission"`;

export function createPgPmsReviewRepository(config: {
  connectionString: string;
  replies?: ReviewReplyCommands;
  guestReviews?: GuestReviewCommands;
}): PmsReviewRepository {
  const pool = new pg.Pool({ connectionString: config.connectionString, max: 5 });
  return {
    replies: config.replies,
    guestReviews: config.guestReviews,
    replyDrafts: createPgPmsReviewReplyDraftPort(pool),
    askedFirstAiChange: (operationId, { reviewId, ...expected }) =>
      isAskedFirstAiChange(pool, operationId, {
        ...expected,
        argument: { name: "reviewId", value: reviewId },
      }),
    async get(_context, propertyId, reviewId) {
      const result = await pool.query<PmsReview>(
        `SELECT ${REVIEW_COLUMNS} FROM pms.channel_reviews
         WHERE property_id = $1 AND provider_review_id = $2
         ORDER BY (provider = 'channex') DESC
         LIMIT 1`,
        [propertyId, reviewId],
      );
      return result.rows[0] ?? null;
    },
    async list(_context, propertyId, filters) {
      const values: unknown[] = [propertyId];
      const where = ["property_id = $1"];
      if (filters.channel) {
        values.push(filters.channel);
        where.push(`channel = $${values.length}`);
      }
      if (filters.minRating !== undefined) {
        values.push(filters.minRating);
        where.push(`rating >= $${values.length}`);
      }
      const countValues = values.slice();
      const count = await pool.query<{ total: string }>(
        `SELECT count(*)::text AS total FROM pms.channel_reviews WHERE ${where.join(" AND ")}`,
        countValues,
      );
      values.push(filters.limit, filters.offset);
      const result = await pool.query<PmsReview>(
        `SELECT ${REVIEW_COLUMNS}
         FROM pms.channel_reviews WHERE ${where.join(" AND ")}
         ORDER BY COALESCE(reviewed_at, created_at) DESC
         LIMIT $${values.length - 1} OFFSET $${values.length}`,
        values,
      );
      return {
        items: result.rows,
        total: Number(count.rows[0]?.total ?? 0),
      };
    },
    async close() {
      try {
        await config.replies?.close();
      } finally {
        try {
          await config.guestReviews?.close();
        } finally {
          await pool.end();
        }
      }
    },
  };
}

export async function registerPmsReviewRoutes(
  app: FastifyInstance,
  options: { repository: PmsReviewRepository; propertyAccessRepository?: PropertyAccessRepository },
): Promise<void> {
  const readAccess = (request: FastifyRequest, propertyId: string) =>
    enforceReviewPolicy(request, propertyId, "pms.inbox.read", options.propertyAccessRepository);
  const replyAccess = (request: FastifyRequest, propertyId: string) =>
    enforceReviewPolicy(request, propertyId, "pms.inbox.reply", options.propertyAccessRepository);
  app.addHook("onClose", () => options.repository.close?.());
  app.get<{ Params: { propertyId: string }; Querystring: { page?: string } }>(
    "/properties/:propertyId/guest-reviews",
    async (request) => {
      const { propertyId } = request.params;
      const context = await readAccess(request, propertyId);
      const page = boundedInteger(request.query.page, 1, 1, 2000);
      return (
        options.repository.guestReviews?.list(context, propertyId, page) ?? {
          items: [],
          stored: [],
          more: false,
          unavailable: true,
        }
      );
    },
  );
  app.get<{ Params: { propertyId: string; reviewId: string } }>(
    "/properties/:propertyId/guest-reviews/:reviewId",
    async (request) => {
      const { propertyId, reviewId } = request.params;
      const context = await readAccess(request, propertyId);
      return (
        options.repository.guestReviews?.check(context, propertyId, reviewId) ?? {
          reviewId,
          guestName: "",
          reservationCode: "",
          state: "unavailable",
          reason: "connection_unavailable",
        }
      );
    },
  );
  app.post<{ Params: { propertyId: string; reviewId: string }; Body: unknown }>(
    "/properties/:propertyId/guest-reviews/:reviewId",
    async (request, reply) => {
      const { propertyId, reviewId } = request.params;
      const context = await replyAccess(request, propertyId);
      const draft = parseGuestReviewDraft(request.body);
      if (!draft) return reply.status(400).send({ code: "invalid_guest_review" });
      return (
        options.repository.guestReviews?.submit(context, propertyId, reviewId, draft) ?? {
          reviewId,
          guestName: "",
          reservationCode: "",
          state: "unavailable",
          reason: "connection_unavailable",
        }
      );
    },
  );
  app.get<{ Params: { propertyId: string; reviewId: string } }>(
    "/properties/:propertyId/reviews/:reviewId/reply",
    async (request) => {
      const { propertyId, reviewId } = request.params;
      const context = await readAccess(request, propertyId);
      return (
        options.repository.replies?.check(context, propertyId, reviewId) ?? {
          state: "unavailable",
          reason: "connection_unavailable",
        }
      );
    },
  );
  app.post<{ Params: { propertyId: string; reviewId: string }; Body: { text?: unknown } }>(
    "/properties/:propertyId/reviews/:reviewId/reply",
    async (request, reply) => {
      const { propertyId, reviewId } = request.params;
      const context = await replyAccess(request, propertyId);
      // VAY-2527 (decision 250): only a person publishes a response; an AI saves a draft at most.
      // VAY-2532: or vayada's executor, running the card a person said Yes to.
      const aiOperationId = aiChangeOperationId(context);
      if (context.delegation) {
        const asked =
          aiOperationId !== null &&
          (await options.repository.askedFirstAiChange?.(aiOperationId, {
            action: REVIEW_REPLY_PUBLISH,
            organizationId: context.selectedOrganization.organizationId,
            propertyId,
            userId: context.actor.internalUserId,
            reviewId,
          })) === true;
        if (!asked)
          return reply.status(403).send({
            code: "delegation_refused",
            message: "Only a person submits a response to a review.",
          });
        // The card showed the review: as with a draft, the AI change needs the read key too.
        if (!hasPermission(context, "pms.inbox.read")) return reply.status(403).send(READ_REQUIRED);
      }
      const text = request.body?.text;
      // Application request bound; Channex does not publish channel-specific text limits.
      if (
        typeof text !== "string" ||
        !text.trim() ||
        text.length > 10000 ||
        /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text)
      )
        return reply.status(400).send({ code: "invalid_reply" });
      const replies = options.repository.replies;
      const result: ReviewReplyStatus = replies
        ? await replies.submit(context, propertyId, reviewId, text.trim(), {
            aiChange: aiOperationId !== null,
          })
        : { state: "unavailable", reason: "connection_unavailable" };
      if (aiOperationId === null) return result;
      // VAY-2532: the executor reads any 2xx as done, so an AI change hears every other outcome
      // as a refusal (nothing was published); a person keeps the state in a 200.
      return sendAiPublishOutcome(reply, result);
    },
  );
  app.get<{
    Params: { propertyId: string };
    Querystring: { channel?: string; minRating?: string; limit?: string; offset?: string };
  }>("/properties/:propertyId/reviews", async (request, reply) => {
    const { propertyId } = request.params;
    const context = await readAccess(request, propertyId);
    const limit = boundedInteger(request.query.limit, 50, 1, 100);
    const offset = boundedInteger(request.query.offset, 0, 0, 100_000);
    const minRating = request.query.minRating
      ? Number.parseFloat(request.query.minRating)
      : undefined;
    if (minRating !== undefined && (!Number.isFinite(minRating) || minRating < 0)) {
      return reply.status(400).send({ code: "invalid_min_rating" });
    }
    const result = await options.repository.list(context, propertyId, {
      channel: request.query.channel?.trim() || undefined,
      minRating,
      limit,
      offset,
    });
    const items = await withReplyDrafts(propertyId, result.items);
    return { propertyId, items, pagination: { total: result.total, limit, offset } };
  });

  // One review, with its response state and any AI draft that waits (VAY-2527).
  app.get<{ Params: { propertyId: string; reviewId: string } }>(
    "/properties/:propertyId/reviews/:reviewId",
    async (request, reply) => {
      const { propertyId, reviewId } = request.params;
      const context = await readAccess(request, propertyId);
      const review = await options.repository.get?.(context, propertyId, reviewId);
      if (!review) return reply.status(404).send(REVIEW_NOT_FOUND);
      const [item] = await withReplyDrafts(propertyId, [review]);
      return { propertyId, item };
    },
  );

  // VAY-2527 (decision 250): an AI app saves a response as a draft. Only an AI change does; it
  // never writes over a draft that waits, and nothing is published until a person submits it.
  app.post<{ Params: { propertyId: string; reviewId: string }; Body: unknown }>(
    "/properties/:propertyId/reviews/:reviewId/reply-draft",
    async (request, reply) => {
      const { propertyId, reviewId } = request.params;
      const context = await replyAccess(request, propertyId);
      if (!hasPermission(context, "pms.inbox.read")) return reply.status(403).send(READ_REQUIRED);
      const aiOperationId = aiChangeOperationId(context);
      if (!aiOperationId)
        return reply.status(403).send({
          code: "ai_changes_only",
          message: "Only an AI change saves a response draft here.",
        });
      const text = draftText(request.body);
      if (text === null)
        return reply.status(400).send({
          code: "validation_failed",
          message: "Send only text: 1 to 10000 characters without control characters.",
        });
      const drafts = options.repository.replyDrafts;
      if (!drafts) return reply.status(503).send(DRAFTS_UNAVAILABLE);
      try {
        const result = await drafts.save({
          propertyId,
          reviewId,
          text,
          madeForUserId: context.actor.internalUserId,
          aiOperationId,
          write: writeContextOf(request, context),
        });
        if (!result.ok) return sendDraftError(reply, result.error);
        if (result.value.propertyId !== propertyId || result.value.reviewId !== reviewId)
          throw new Error("Review reply draft scope mismatch");
        return reply.status(201).send({ ...result.value, replayed: result.replayed });
      } catch (error) {
        return sendDraftFailure(request, reply, error, "save");
      }
    },
  );

  // A person discards the draft (the reply box's Discard), or Undo of the AI change does, as the
  // person who pressed it. Exactly this draft: one submitted or discarded already is not there.
  app.post<{ Params: { propertyId: string; reviewId: string }; Body: unknown }>(
    "/properties/:propertyId/reviews/:reviewId/reply-draft/discard",
    async (request, reply) => {
      const { propertyId, reviewId } = request.params;
      const context = await replyAccess(request, propertyId);
      if (!hasPermission(context, "pms.inbox.read")) return reply.status(403).send(READ_REQUIRED);
      if (context.delegation && context.delegation.access !== "change")
        return reply.status(403).send({
          code: "ai_changes_only",
          message: "An AI discards a response draft only through Undo.",
        });
      const draftId = discardDraftId(request.body);
      if (draftId === null)
        return reply.status(400).send({
          code: "validation_failed",
          message: "Send only the draftId of the draft to discard.",
        });
      const drafts = options.repository.replyDrafts;
      if (!drafts) return reply.status(503).send(DRAFTS_UNAVAILABLE);
      try {
        const result = await drafts.discard({
          propertyId,
          reviewId,
          draftId,
          write: writeContextOf(request, context),
        });
        if (!result.ok) return sendDraftError(reply, result.error);
        if (
          result.value.propertyId !== propertyId ||
          result.value.reviewId !== reviewId ||
          result.value.draftId !== draftId
        )
          throw new Error("Review reply draft scope mismatch");
        return { ...result.value, replayed: result.replayed };
      } catch (error) {
        return sendDraftFailure(request, reply, error, "discard");
      }
    },
  );

  /** Each review with the AI draft that waits for it (null when none). */
  async function withReplyDrafts(propertyId: string, items: PmsReview[]): Promise<PmsReview[]> {
    const drafts = options.repository.replyDrafts;
    if (!drafts || items.length === 0) return items;
    try {
      const found = await drafts.findMany(
        propertyId,
        items.map((item) => item.reviewId),
      );
      return items.map((item) => ({ ...item, replyDraft: found.get(item.reviewId) ?? null }));
    } catch {
      // The reviews still show; only the drafts are missing.
      app.log.error("PMS review response drafts could not be read");
      return items;
    }
  }
}

/**
 * VAY-2575: reviews use the inbox keys, so front desk sees reviews (`pms.inbox.read`) and answers
 * them (`pms.inbox.reply`), only for the member's own properties, as the inbox does.
 */
async function enforceReviewPolicy(
  request: FastifyRequest,
  propertyId: string,
  permission: "pms.inbox.read" | "pms.inbox.reply",
  repository: PropertyAccessRepository | undefined,
): Promise<RequestContext> {
  if (!repository) {
    requireAuthContext(request);
    throw new Error("PMS review property access repository is unavailable");
  }
  return enforcePmsPropertyRoutePolicy(
    request,
    { propertyId, permission, allowedRelationships: ["owner", "operator", "front_desk"] },
    repository,
  );
}

function boundedInteger(value: string | undefined, fallback: number, min: number, max: number) {
  if (!value) return fallback;
  const parsed = Number.parseInt(value, 10);
  return Number.isInteger(parsed) ? Math.min(max, Math.max(min, parsed)) : fallback;
}

const REVIEW_NOT_FOUND = { code: "review_not_found", message: "This review was not found." };
// A draft is answered with the review in view: its routes need the read key too, as the Inbox's.
const READ_REQUIRED = {
  code: "missing_permission",
  message: "Missing required PMS Inbox read permission.",
};
const DRAFTS_UNAVAILABLE = {
  code: "read_model_unavailable",
  message: "Review response drafts are unavailable.",
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The draft's text: the body holds only `text`, under the reply route's own rule. */
function draftText(body: unknown): string | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const record = body as Record<string, unknown>;
  if (Object.keys(record).some((key) => key !== "text")) return null;
  const text = record.text;
  if (
    typeof text !== "string" ||
    !text.trim() ||
    text.length > 10000 ||
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text)
  )
    return null;
  return text.trim();
}

function discardDraftId(body: unknown): string | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const record = body as Record<string, unknown>;
  if (Object.keys(record).some((key) => key !== "draftId")) return null;
  return typeof record.draftId === "string" && UUID.test(record.draftId)
    ? record.draftId.toLowerCase()
    : null;
}

function sendDraftError(reply: FastifyReply, error: PmsReviewReplyDraftError): FastifyReply {
  const status =
    error.code === "review_not_found" || error.code === "reply_draft_not_found" ? 404 : 409;
  return reply.status(status).send({ code: error.code, message: error.message });
}

function sendDraftFailure(
  request: FastifyRequest,
  reply: FastifyReply,
  error: unknown,
  what: "save" | "discard",
): FastifyReply {
  if (error instanceof InvalidIdempotencyKeyError)
    return reply.status(400).send({ code: "invalid_body", message: error.message });
  if (error instanceof IdempotencyKeyConflictError)
    return reply.status(409).send({ code: "idempotency_conflict", message: error.message });
  request.log.error(`PMS review response draft ${what} failed`);
  return reply.status(503).send(DRAFTS_UNAVAILABLE);
}

/** VAY-2532: how a review_reply_publish change ended, as the executor reads it. */
function sendAiPublishOutcome(reply: FastifyReply, result: ReviewReplyStatus) {
  if (result.state === "accepted" || result.state === "uncertain")
    return reply.status(200).send({ state: result.state });
  const reason = result.reason;
  if (isGuestSendTextRefusal(reason))
    return reply.status(422).send({ code: reason, message: GUEST_SEND_TEXT_REFUSALS[reason] });
  if (reason === "review_replied")
    return reply.status(409).send({
      code: "review_replied",
      message: "This review has a response already, or one is being sent. Nothing was published.",
    });
  if (result.state === "unavailable")
    return reply.status(409).send({
      code: "reply_unavailable",
      message: "vayada can't publish responses to this review right now. Nothing was published.",
    });
  return reply.status(409).send({
    code: "reply_failed",
    message: "The channel did not take the response. Nothing was published.",
  });
}
