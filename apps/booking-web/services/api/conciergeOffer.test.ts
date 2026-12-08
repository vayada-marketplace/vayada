/** @vitest-environment jsdom */
import { afterEach, expect, it } from "vitest";

import { takeConciergeOfferToken } from "./conciergeOffer";

const TOKEN = "A".repeat(43);
afterEach(() => {
  sessionStorage.clear();
  window.history.replaceState(null, "", "/");
});

// VAY-2545: checkout takes the offer link's secret out of its address and keeps it in the tab.
it("takes the offer's secret out of checkout's address and keeps it for this hotel's checkout", () => {
  window.history.replaceState(null, "", `/book?checkIn=2026-12-12&offer=key&concierge=${TOKEN}`);
  expect(takeConciergeOfferToken("hotel")).toBe(TOKEN);
  expect(window.location.search).toBe("?checkIn=2026-12-12&offer=key");
  // Back on checkout after "Change" or a card check: from the tab, not the address.
  window.history.replaceState(null, "", "/book?checkIn=2026-12-12&offer=other");
  expect(takeConciergeOfferToken("hotel")).toBe(TOKEN);
  expect(takeConciergeOfferToken("other-hotel")).toBeNull();
  // Not a secret: taken out of the address all the same, and nothing kept.
  window.history.replaceState(null, "", "/book?concierge=short");
  expect(takeConciergeOfferToken("new-hotel")).toBeNull();
  expect(window.location.search).toBe("");
});
