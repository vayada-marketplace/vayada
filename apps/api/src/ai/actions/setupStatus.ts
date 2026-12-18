// VAY-2724 (AI onboarding from an Airbnb link, VAY-2721): what a hotel's setup still needs before
// its booking page can go live, for an AI app filling in a new hotel. It reads the booking page's
// publication review, the same checks Publish runs, and lists each missing step in the words the
// hotel sees in vayada (the review's own messages). Nothing about guests, bookings or money.
import { z } from "zod";

import { defineComposedAction } from "./defineComposedAction.js";
import { defineRouteAction } from "./defineRouteAction.js";

const blocker = z.object({
  code: z.string(),
  message: z.string(),
  kind: z.string(),
  owningStepId: z.string(),
});

/** The publication review, cut to what is live and what blocks the next Publish. */
export const bookingPublicationReviewRead = defineRouteAction({
  name: "booking_publication_review_read",
  version: 1,
  description: "Internal: whether the booking page is live, and the setup checks for Publish.",
  route: "GET /api/hotel-setup/properties/:propertyId/publications/booking",
  output: z.object({
    activeContentRevisionId: z.string().nullable(),
    /** "waiting_for_switch": guests can't open a published page here yet (not production). */
    publicSite: z.enum(["serving", "waiting_for_switch"]),
    latestOperation: z.object({ status: z.string() }).nullable(),
    readiness: z.object({
      outcome: z.string(),
      status: z.string(),
      groups: z
        .array(
          z.object({
            groupId: z.string(),
            status: z.string(),
            steps: z.array(
              z.object({
                owningStepId: z.string(),
                status: z.string(),
                entities: z.array(z.object({ blockers: z.array(blocker) })),
              }),
            ),
          }),
        )
        .optional(),
    }),
  }),
  permission: "booking.settings.manage",
  tier: "R1",
  surfaces: [],
  internal: true,
  contractVersion: "booking-publication-review.v1",
  mcpReviewedFields: {
    "readiness.groups[].steps[].entities[].blockers[].message":
      "vayada's own setup wording for the hotel (booking launch blocker messages), never guest text",
  },
  reviewedBy: "VAY-2724",
});

type Review = z.infer<typeof bookingPublicationReviewRead.output>;

/** Each missing step once, in the review's order: the same code can block several rooms. */
export function missingSteps(review: Review) {
  const seen = new Set<string>();
  const missing: { step: string; code: string; message: string; waiting: boolean }[] = [];
  for (const group of review.readiness.groups ?? [])
    for (const step of group.steps)
      for (const entity of step.entities)
        for (const item of entity.blockers) {
          // vayada's own failure, not a step: the answer says to check again (`checked` false).
          if (item.kind === "system_error") continue;
          const key = `${item.code}\u0000${item.message}`;
          if (seen.has(key)) continue;
          seen.add(key);
          missing.push({
            step: item.owningStepId,
            code: item.code,
            message: item.message,
            // Not the hotel's to fix: photos processing, a payment provider still checking.
            waiting: item.kind === "external_pending",
          });
        }
  return missing;
}

export const setupStatusGet = defineComposedAction({
  name: "setup_status_get",
  version: 1,
  description:
    "Says what one property's setup still needs before its booking page can go live, as the " +
    "checks behind Publish in vayada see it now: `ready` is true when nothing blocks publishing, " +
    "`live` is true when a version of the booking page is online. `missing` lists each open " +
    "step once with the hotel's own wording (`message`), its setup step and a code; `waiting` " +
    "is true for a step nobody needs to act on (e.g. photos still processing). `checked` is " +
    "false when vayada couldn't run the checks right now: try again in a minute. Call it after " +
    "filling in a new hotel to see what is left, and before booking_page_publish.",
  input: { propertyId: z.uuid() },
  uses: [bookingPublicationReviewRead],
  permission: "booking.settings.manage",
  output: z.object({
    propertyId: z.string(),
    checked: z.boolean(),
    ready: z.boolean(),
    live: z.boolean(),
    publishing: z.boolean(),
    missing: z.array(
      z.object({
        step: z.string(),
        code: z.string(),
        message: z.string(),
        waiting: z.boolean(),
      }),
    ),
  }),
  tier: "R1",
  surfaces: ["mcp", "in_app"],
  reviewedBy: "VAY-2724",
  mcpReviewedFields: {
    "missing[].message":
      "vayada's own setup wording for the hotel (booking launch blocker messages), never guest text",
  },
  async run(input, read) {
    const propertyId = input.propertyId as string;
    const answer = await read(bookingPublicationReviewRead, { propertyId });
    if (!answer.ok) return answer;
    const review = answer.data as Review;
    // "error": a check failed on vayada's side, so the list may be incomplete.
    const checked = review.readiness.outcome === "evaluated" && review.readiness.status !== "error";
    return {
      ok: true,
      data: {
        propertyId,
        checked,
        ready: checked && review.readiness.status === "ready",
        live: review.activeContentRevisionId !== null && review.publicSite === "serving",
        publishing: ["pending", "unknown"].includes(review.latestOperation?.status ?? ""),
        missing: checked ? missingSteps(review) : [],
      },
    };
  },
});
