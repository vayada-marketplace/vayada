// VAY-2527 (decision 250): an AI app saves a response to a guest review as a draft, without a Yes,
// because nothing is published: a person reads the draft in vayada's Reviews and presses Submit
// response. One draft per review; vayada never writes over one that waits, nor drafts for a
// review that has a response. Undo discards the draft (review_reply_draft_discard, which no AI
// is offered). A response is public: Submit refuses one that names any booking's email, phone
// number or reference while the draft waits (#4409).
import { z } from "zod";

import { defineChangeAction } from "./defineChangeAction.js";

const review = z.object({
  item: z.object({
    reviewId: z.string(),
    replyDraft: z.object({ id: z.string() }).nullable().optional(),
  }),
});

const shared = {
  version: 1,
  // Channex's review ids are UUIDs.
  pathParams: { reviewId: z.uuid() },
  idempotency: { in: "header" },
  authoritySites: [],
  permission: "pms.inbox.reply",
  alsoNeeds: ["pms.inbox.read"],
  reviewedBy: "VAY-2527",
  mcpReviewedFields: { reviewId: "the channel's id for the review, not guest data" },
} as const;

export const reviewReplyDraftSave = defineChangeAction({
  name: "review_reply_draft_save",
  ...shared,
  description:
    "Saves a response to a guest review (reviewId from reviews_list) as a draft in vayada's " +
    "Reviews reply box, marked AI draft. It is saved at once, without a Yes, because nothing is " +
    "published: a person reads the draft in vayada and presses Submit response. One draft per " +
    "review: vayada never writes over one that waits, nor drafts for a review that has a " +
    "response. Read the review (review_get) right before saving. A response is public: write " +
    "only what the person asked for, name the guest no more than the review does, and never put " +
    "an email, phone number or booking reference in it (vayada refuses to submit those). " +
    "undo_change discards the draft.",
  route: "POST /api/pms/properties/:propertyId/reviews/:reviewId/reply-draft",
  body: z.strictObject({
    text: z.string().min(1).max(10000).regex(/\S/, "write the response's text"),
  }),
  // A draft is new: the route refuses one that waits and a review with a response.
  preconditions: [],
  addsNew: true,
  group: "do",
  draft: true,
  groupAfterUndo: "do",
  output: z.object({
    propertyId: z.string(),
    reviewId: z.string(),
    draftId: z.string(),
    createdAt: z.string(),
  }),
  surfaces: ["mcp"],
});

/** Undo of a saved draft: no AI asks for it (no surface). */
export const reviewReplyDraftDiscard = defineChangeAction({
  name: "review_reply_draft_discard",
  ...shared,
  description:
    "Discards the response draft waiting for a guest review. Only Undo discards a draft this way.",
  route: "POST /api/pms/properties/:propertyId/reviews/:reviewId/reply-draft/discard",
  body: z.strictObject({ draftId: z.uuid() }),
  preconditions: ["draftId"],
  currentState: {
    route: "GET /api/pms/properties/:propertyId/reviews/:reviewId",
    pick(answer, input) {
      const parsed = review.safeParse(answer);
      // The channel's review ids are compared exactly, as the route does.
      if (!parsed.success || parsed.data.item.reviewId !== input.reviewId) return null;
      const draft = parsed.data.item.replyDraft;
      return draft ? { draftId: draft.id.toLowerCase() } : null;
    },
  },
  group: "ask",
  groupAfterUndo: "do",
  output: z.object({
    propertyId: z.string(),
    reviewId: z.string(),
    draftId: z.string(),
    discarded: z.boolean(),
  }),
  surfaces: [],
});
