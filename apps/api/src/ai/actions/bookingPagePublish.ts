// VAY-2532 card F: an AI app or Ask AI asks to publish the hotel's booking page. Publishing puts
// the current setup online for guests and replaces the version live now, and vayada can't take it
// back, so it always asks first: vayada reads the page's publication review when the AI asks, the
// card shows the setup checks and what is live now, and only a person's Yes publishes it, through
// the same Publish route a person uses (owner or operator, booking.settings.manage).
//
// The Yes is bound to the setup vayada checked when the AI asked: the route takes the live
// revision, the setup's manifest hash and the readiness hash it was checked against, and publishes
// nothing once any of them changed (409), so the card ends as "changed since".
//
// Publishing runs after the route accepts it (the publisher makes it live within a minute), so the
// card and change_status read that publication's own status (pending, live or failed) afterwards:
// neither ever says "live" before it is.
import { z } from "zod";

import {
  defineChangeAction,
  type ChangeCurrentState,
  type ChangeRefusal,
} from "./defineChangeAction.js";

const HASH = z.string().regex(/^sha256:[0-9a-f]{64}$/);

/** The publication review as the person reads it: what is live, and the setup's readiness. */
const review = z.object({
  activeContentRevisionId: z.string().nullable(),
  latestOperation: z.object({ status: z.string() }).nullable(),
  readiness: z.object({
    outcome: z.string(),
    status: z.string(),
    sourceManifestHash: HASH.optional(),
    readinessHash: HASH.optional(),
  }),
});

const NOT_READY: Readonly<Record<string, string>> = {
  blocked:
    "vayada didn't ask: the booking page isn't ready to publish. Some setup steps are missing; " +
    "a person can see which in vayada's setup.",
  pending: "vayada didn't ask: a setup check is still running. Try again in a minute.",
  error:
    "vayada didn't ask: vayada can't check the setup right now. Try again later, or publish in " +
    "vayada.",
};

/** What the publication review says the Publish would bind to: the setup and the live version. */
export const publicationToPublish: ChangeCurrentState = {
  route: "GET /api/hotel-setup/properties/:propertyId/publications/booking",
  pick(answer) {
    const parsed = review.safeParse(answer);
    if (!parsed.success) return null;
    const { readiness, activeContentRevisionId } = parsed.data;
    if (readiness.outcome !== "evaluated" || readiness.status !== "ready") return null;
    if (!readiness.sourceManifestHash || !readiness.readinessHash) return null;
    return {
      expectedActiveContentRevisionId: activeContentRevisionId?.toLowerCase() ?? null,
      expectedSourceManifestHash: readiness.sourceManifestHash,
      expectedReadinessHash: readiness.readinessHash,
    };
  },
  refusal(answer): ChangeRefusal | null {
    const parsed = review.safeParse(answer);
    if (!parsed.success) return null;
    const { readiness, latestOperation } = parsed.data;
    if (latestOperation?.status === "pending" || latestOperation?.status === "unknown")
      return {
        code: "invalid_input",
        message:
          "vayada didn't ask: the booking page is being published right now. Try again in a minute.",
      };
    if (readiness.outcome !== "evaluated")
      return { code: "invalid_input", message: NOT_READY.error! };
    const notReady = NOT_READY[readiness.status];
    return notReady ? { code: "invalid_input", message: notReady } : null;
  },
};

export const bookingPagePublish = defineChangeAction({
  name: "booking_page_publish",
  version: 1,
  description:
    "Publishes the property's booking page: its current setup goes online for guests and " +
    "replaces the version live now, as Publish in vayada does. vayada checks the setup first " +
    "and refuses when it isn't ready. Publishing then takes up to a minute: change_status " +
    "says whether it is live yet, or why it failed. Only the account's owner or operator can " +
    "publish. Before a hotel's first publish, call setup_status_get: when its `warnings` name " +
    "missing photos, tell the person which ones and ask for photos first. They can come from " +
    "the hotel's own Airbnb listing or be added in Booking Admin. When `photosChecked` is false, " +
    "say that vayada couldn't check the photos. In both cases, publish only when the person still wants to.",
  route: "POST /api/hotel-setup/properties/:propertyId/publications/booking",
  body: z.strictObject({
    expectedActiveContentRevisionId: z.uuid().nullable(),
    expectedSourceManifestHash: HASH,
    expectedReadinessHash: HASH,
  }),
  // The route reads the Idempotency-Key header.
  idempotency: { in: "header" },
  preconditions: [
    "expectedActiveContentRevisionId",
    "expectedSourceManifestHash",
    "expectedReadinessHash",
  ],
  currentState: publicationToPublish,
  authoritySites: [],
  // Guests see it at once and vayada can't take it back: always asks first, no Undo.
  group: "ask",
  groupAfterUndo: "ask",
  permission: "booking.settings.manage",
  // The publication this Yes started: the card and change_status read its status afterwards.
  output: z.object({ operationId: z.string(), status: z.string() }),
  surfaces: ["mcp", "in_app"],
  reviewedBy: "VAY-2532",
});
