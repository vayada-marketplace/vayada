import { describe, expect, it } from "vitest";

import type { PendingActionView } from "./assistantApi.js";
import { CHANGE_POLL_MS, nextReadIn } from "./ChangeCard.js";

const card = {
  question: "Publish the booking page of TEST ONLY Agent?",
  doneTitle: "Publishing the booking page of TEST ONLY Agent",
  yesLabel: "Yes, publish it",
  details: [],
  effects: [],
};
const view = (patch: Partial<PendingActionView>): PendingActionView =>
  ({
    id: "f1f1f1f1-0000-4000-8000-000000000001",
    state: "done",
    surface: "in_app",
    client: "vayada:pms",
    propertyId: "f2f2f2f2-0000-4000-8000-000000000001",
    action: "booking_page_publish",
    answerBy: null,
    answeredAt: null,
    finishedAt: null,
    card,
    cardSha256: null,
    ...patch,
  }) as PendingActionView;

describe("when a change card reads its change again", () => {
  it("reads a running change soon, a done one no more, unless it is still finishing (VAY-2532 F)", () => {
    expect(nextReadIn(view({ state: "running" }), 0)).toBe(CHANGE_POLL_MS);
    expect(nextReadIn(view({ state: "done" }), 0)).toBeUndefined();
    // A publish the person said yes to, not live yet: read again until the card says how it ended.
    const settling = view({ state: "done", card: { ...card, settling: true } });
    expect(nextReadIn(settling, 0)).toBeGreaterThan(CHANGE_POLL_MS);
    expect(
      nextReadIn(view({ state: "failed", card: { ...card, settling: true } }), 0),
    ).toBeUndefined();
  });
});
