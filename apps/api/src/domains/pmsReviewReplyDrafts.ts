// VAY-2527 (decision 250): a response to a guest's review that an AI app saved as a draft. It waits
// in the review's reply box, marked "AI draft", until a person submits it to the channel, discards
// it, or Undo removes it; nothing is published until a person presses Submit response. One draft
// per review, and vayada never writes over one that waits, nor drafts for a review that has a
// response already. Only an AI change saves one; the person, or Undo as the person, discards it.
//
// A response is public. While a draft waits, Submit is checked first: one that holds the email,
// phone number or booking reference of any booking at the property is not sent (the hotel's own
// contact details are fine). Submitting removes the draft (pmsReviewReplies.ts).
import { holdsOtherBookingDetails } from "./pmsInboxReplyDrafts.js";
import {
  runRetrySafeWrite,
  type RetrySafePool,
  type RetrySafeQueryable,
  type WriteContext,
} from "./retrySafeWrite.js";

export type PmsReviewReplyDraft = {
  id: string;
  text: string;
  createdAt: string;
  /** An AI app saved it, for this person. */
  madeByAi: { forUserId: string; forName: string | null };
};

export type PmsReviewReplyDraftError = {
  code:
    | "review_not_found"
    /** The review has a response, or one is being submitted: nothing to draft. */
    | "review_replied"
    /** A draft already waits for this review: vayada never writes over it. */
    | "reply_draft_exists"
    /** Submitted, discarded or undone already. */
    | "reply_draft_not_found";
  message: string;
};

export type PmsReviewReplyDraftResult<T> =
  | { ok: true; value: T; replayed: boolean }
  | { ok: false; error: PmsReviewReplyDraftError };

export type SavedReviewReplyDraft = {
  propertyId: string;
  reviewId: string;
  draftId: string;
  createdAt: string;
};

export type DiscardedReviewReplyDraft = {
  propertyId: string;
  reviewId: string;
  draftId: string;
  discarded: true;
};

/** Reviews are named by the channel's review id (provider_review_id), as the review routes do. */
export type PmsReviewReplyDraftPort = {
  /** The drafts waiting for these reviews, by review id; none where the review is answered. */
  findMany(
    propertyId: string,
    reviewIds: readonly string[],
  ): Promise<Map<string, PmsReviewReplyDraft>>;
  /** An AI change saves a draft. */
  save(input: {
    propertyId: string;
    reviewId: string;
    text: string;
    madeForUserId: string;
    aiOperationId: string;
    write: WriteContext;
  }): Promise<PmsReviewReplyDraftResult<SavedReviewReplyDraft>>;
  /** A person (or Undo, as the person) discards exactly this draft. */
  discard(input: {
    propertyId: string;
    reviewId: string;
    draftId: string;
    write: WriteContext;
  }): Promise<PmsReviewReplyDraftResult<DiscardedReviewReplyDraft>>;
};

const REVIEW_NOT_FOUND: PmsReviewReplyDraftError = {
  code: "review_not_found",
  message: "This review was not found for this property.",
};

type DraftRow = {
  reviewId: string;
  id: string;
  text: string;
  createdAt: Date | string;
  forUserId: string;
  forName: string | null;
};

const iso = (value: Date | string) => new Date(value).toISOString();

/**
 * Whether the review has a response, or one is being sent from vayada. The one rule for both
 * sides: no draft is saved for such a review, and a draft that still waits is not shown (one
 * saved before a response that the channel confirmed without its text, or before VAY-2527's
 * race fix). `review` names the pms.channel_reviews row.
 */
const REVIEW_ANSWERED = `(review.reply_body IS NOT NULL OR EXISTS (
  SELECT 1 FROM pms.review_reply_submissions submission
  WHERE submission.review_id = review.id AND submission.state IN ('uncertain', 'accepted')))`;

/** The review's own id, by the channel's id; only Channex reviews take a response. */
const REVIEW_BY_CHANNEL_ID = `SELECT id::text FROM pms.channel_reviews
  WHERE property_id = $1::uuid AND provider = 'channex' AND provider_review_id = $2`;

export function createPgPmsReviewReplyDraftPort(pool: RetrySafePool): PmsReviewReplyDraftPort {
  const reviewOf = (propertyId: string, reviewId: string) => async (client: RetrySafeQueryable) => {
    const found = await client.query<{ id: string }>(REVIEW_BY_CHANNEL_ID, [propertyId, reviewId]);
    return found.rows[0] ? propertyId : null;
  };

  return {
    async findMany(propertyId, reviewIds) {
      const drafts = new Map<string, PmsReviewReplyDraft>();
      if (reviewIds.length === 0) return drafts;
      const result = await pool.query<DraftRow>(
        `SELECT review.provider_review_id AS "reviewId", draft.id::text, draft.body AS text,
                draft.created_at AS "createdAt", draft.made_for_user_id::text AS "forUserId",
                NULLIF(BTRIM(person.name), '') AS "forName"
         FROM pms.review_reply_drafts draft
         JOIN pms.channel_reviews review
           ON review.id = draft.review_id AND review.property_id = draft.property_id
         LEFT JOIN identity.users person ON person.id = draft.made_for_user_id
         WHERE draft.property_id = $1::uuid AND review.provider = 'channex'
           AND review.provider_review_id = ANY($2::text[])
           -- Answered since (in vayada or on the channel's own site): the draft has no use.
           AND NOT ${REVIEW_ANSWERED}`,
        [propertyId, [...reviewIds]],
      );
      for (const row of result.rows)
        drafts.set(row.reviewId, {
          id: row.id,
          text: row.text,
          createdAt: iso(row.createdAt),
          madeByAi: { forUserId: row.forUserId, forName: row.forName },
        });
      return drafts;
    },

    async save(input) {
      let refusal: PmsReviewReplyDraftError = REVIEW_NOT_FOUND;
      const outcome = await runRetrySafeWrite<SavedReviewReplyDraft>(pool, {
        product: "pms",
        operation: "pms.review.reply_draft.save",
        write: input.write,
        request: { reviewId: input.reviewId, text: input.text },
        resolvePropertyId: reviewOf(input.propertyId, input.reviewId),
        async run(client, propertyId) {
          // The same lock Submit takes (pmsReviewReplies.ts), so a draft and a response never cross.
          const review = await client.query<{ id: string }>(
            `SELECT id::text FROM pms.channel_reviews
             WHERE property_id = $1::uuid AND provider = 'channex' AND provider_review_id = $2
             FOR UPDATE`,
            [propertyId, input.reviewId],
          );
          const row = review.rows[0];
          if (!row) return null;
          // Checked in its own statement, once the lock is held. A statement that waited for the
          // lock still reads other tables as they were when it started, so it would miss the
          // submission that Submit committed meanwhile, and leave a draft beside the response.
          // This relies on READ COMMITTED (runRetrySafeWrite's plain BEGIN): each statement
          // reads anew.
          const replied = await client.query<{ replied: boolean }>(
            `SELECT ${REVIEW_ANSWERED} AS replied
             FROM pms.channel_reviews review WHERE review.id = $1::uuid`,
            [row.id],
          );
          if (replied.rows[0]?.replied) {
            refusal = {
              code: "review_replied",
              message:
                "This review has a response already, or one is being submitted: there is nothing to draft.",
            };
            return null;
          }
          const waiting = await client.query<{ id: string }>(
            `SELECT id::text FROM pms.review_reply_drafts WHERE review_id = $1::uuid`,
            [row.id],
          );
          if (waiting.rows[0]) {
            refusal = {
              code: "reply_draft_exists",
              message:
                "A draft already waits for this review. vayada never writes over it: a person submits or discards it first.",
            };
            return null;
          }
          const inserted = await client.query<{ id: string; createdAt: Date | string }>(
            `INSERT INTO pms.review_reply_drafts (
               property_id, review_id, body, made_for_user_id, ai_operation_id
             ) VALUES ($1::uuid, $2::uuid, $3, $4::uuid, $5::uuid)
             RETURNING id::text, created_at AS "createdAt"`,
            [propertyId, row.id, input.text, input.madeForUserId, input.aiOperationId],
          );
          const draft = inserted.rows[0]!;
          return {
            value: {
              propertyId,
              reviewId: input.reviewId,
              draftId: draft.id,
              createdAt: iso(draft.createdAt),
            },
            status: 201,
            resource: { type: "pms.review_reply_draft", id: draft.id },
            // Ids only: the draft's text stays out of the audit row.
            auditPayload: { reviewId: input.reviewId, aiOperationId: input.aiOperationId },
          };
        },
      });
      return outcome.kind === "changed"
        ? { ok: true, value: outcome.value, replayed: outcome.replayed }
        : { ok: false, error: refusal };
    },

    async discard(input) {
      let refusal: PmsReviewReplyDraftError = REVIEW_NOT_FOUND;
      const outcome = await runRetrySafeWrite<DiscardedReviewReplyDraft>(pool, {
        product: "pms",
        operation: "pms.review.reply_draft.discard",
        write: input.write,
        request: { reviewId: input.reviewId, draftId: input.draftId },
        resolvePropertyId: reviewOf(input.propertyId, input.reviewId),
        async run(client, propertyId) {
          const deleted = await client.query<{ id: string }>(
            `DELETE FROM pms.review_reply_drafts draft
             USING pms.channel_reviews review
             WHERE draft.id = $1::uuid AND draft.property_id = $2::uuid
               AND review.id = draft.review_id AND review.provider = 'channex'
               AND review.provider_review_id = $3
             RETURNING draft.id::text`,
            [input.draftId, propertyId, input.reviewId],
          );
          if (!deleted.rows[0]) {
            refusal = {
              code: "reply_draft_not_found",
              message: "This draft was submitted or discarded already.",
            };
            return null;
          }
          return {
            value: {
              propertyId,
              reviewId: input.reviewId,
              draftId: input.draftId,
              discarded: true,
            },
            status: 200,
            resource: { type: "pms.review_reply_draft", id: input.draftId },
            auditPayload: { reviewId: input.reviewId },
          };
        },
      });
      return outcome.kind === "changed"
        ? { ok: true, value: outcome.value, replayed: outcome.replayed }
        : { ok: false, error: refusal };
    },
  };
}

/** The draft waiting for a review (its own id), locked for the response being submitted. */
export async function lockWaitingReviewReplyDraft(
  client: RetrySafeQueryable,
  reviewUuid: string,
): Promise<string | null> {
  const result = await client.query<{ id: string }>(
    `SELECT id::text FROM pms.review_reply_drafts WHERE review_id = $1::uuid FOR UPDATE`,
    [reviewUuid],
  );
  return result.rows[0]?.id ?? null;
}

/** A submitted response removes the draft that waited. */
export async function removeReviewReplyDraft(
  client: RetrySafeQueryable,
  draftId: string,
): Promise<void> {
  await client.query(`DELETE FROM pms.review_reply_drafts WHERE id = $1::uuid`, [draftId]);
}

/**
 * Whether a public response holds the email, phone number or booking reference of any booking at
 * the property. A review names no booking, so every booking counts; the hotel's own contact
 * details and sender address never do. The inbox check with no conversation (VAY-2527).
 */
export function holdsBookingDetails(
  client: RetrySafeQueryable,
  input: { propertyId: string; text: string },
): Promise<boolean> {
  return holdsOtherBookingDetails(client, { ...input, threadId: null });
}
