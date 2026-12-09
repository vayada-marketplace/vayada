// VAY-2532 card A: an AI app asks to publish a response to a guest review. A response is public
// and can't be taken back, so it always asks first: vayada's card shows the review and the exact
// response, and only a person's Yes there publishes it, through the same Submit response route a
// person uses (which takes no other AI call). The text is checked before any card is made and
// again when the Yes runs it: no email, phone number or booking reference of another booking, no
// link, no bank details.
import { z } from "zod";

import { defineChangeAction, sameRecordId, type ChangeRefusal } from "./defineChangeAction.js";

const review = z.object({
  item: z.object({
    reviewId: z.string(),
    hasReply: z.boolean().optional(),
    replySubmission: z.object({ state: z.string().nullable() }).nullable().optional(),
  }),
});

/** The review as the read found it: only the one the AI named. */
const reviewOf = (answer: unknown, input: Readonly<Record<string, unknown>>) => {
  const parsed = review.safeParse(answer);
  return parsed.success && sameRecordId(parsed.data.item.reviewId, input.reviewId)
    ? parsed.data.item
    : null;
};

export const reviewReplyPublish = defineChangeAction({
  name: "review_reply_publish",
  version: 1,
  description:
    "Asks the person to publish a response to a guest review (reviewId from reviews_list) on the " +
    "channel. vayada shows them a card with the review and your exact text; nothing is published " +
    "until they say yes there, and a published response can't be changed or taken back. Read the " +
    "review (review_get) first: a review that has a response, or one being sent, takes no other. " +
    "Write only what the person asked for and name the guest no more than the review does. " +
    "vayada refuses a text with an email, phone number or booking reference of another booking, " +
    "a link, or bank details. To leave a draft for a person to edit instead, use " +
    "review_reply_draft_save.",
  route: "POST /api/pms/properties/:propertyId/reviews/:reviewId/reply",
  // Channex's review ids are UUIDs.
  pathParams: { reviewId: z.uuid() },
  body: z.strictObject({
    text: z
      .string()
      .min(1)
      .max(10000)
      .regex(/\S/, "write the response's text")
      // The route refuses control characters: a card it could never publish is never made.
      .regex(/^[^\u0000-\u0008\u000b\u000c\u000e-\u001f]*$/, "leave out control characters"),
  }),
  // The route takes the response once: a review with one, or one being sent, refuses another; the
  // same text again (a retry with the same key) answers how the first one stands.
  idempotency: { in: "header" },
  preconditions: [],
  addsNew: true,
  // vayada reads the review as the person when the AI asks, only to check it (the response is
  // new, so there is nothing to compare at the Yes): one that isn't there, or that has a response
  // or one on its way, gets no card. The route refuses a second response at the Yes too.
  currentState: {
    route: "GET /api/pms/properties/:propertyId/reviews/:reviewId",
    pick: (answer, input) => (reviewOf(answer, input) ? {} : null),
    refusal(answer, input): ChangeRefusal | null {
      const found = reviewOf(answer, input);
      if (!found) return null;
      const answered =
        found.hasReply === true ||
        ["accepted", "uncertain"].includes(found.replySubmission?.state ?? "");
      return answered
        ? {
            code: "invalid_input",
            message: "vayada didn't ask: this review already has a response, or one is on its way.",
          }
        : null;
    },
  },
  authoritySites: [],
  // Published on the channel: no Undo, so always a Yes first.
  group: "ask",
  groupAfterUndo: "ask",
  guestText: { fields: ["text"], public: true },
  permission: "pms.inbox.reply",
  alsoNeeds: ["pms.inbox.read"],
  output: z.object({
    /** "accepted": on the channel; "uncertain": sent, the channel has not confirmed it yet. */
    state: z.enum(["accepted", "uncertain"]),
  }),
  surfaces: ["mcp"],
  reviewedBy: "VAY-2532",
});
