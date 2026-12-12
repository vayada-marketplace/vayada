import { describe, expect, it } from "vitest";

import { selfServeGuestWarning } from "./index.js";

describe("selfServeGuestWarning", () => {
  it("warns only when the channel sells the room for more guests than the vayada room takes", () => {
    expect(selfServeGuestWarning({ maxGuests: 4 }, { maxGuests: 2 })).toBe(true);
    expect(selfServeGuestWarning({ maxGuests: 2 }, { maxGuests: 2 })).toBe(false);
    expect(selfServeGuestWarning({ maxGuests: 1 }, { maxGuests: 2 })).toBe(false);
  });

  it("never warns on a count either side doesn't give, or on Don't sell", () => {
    expect(selfServeGuestWarning({ maxGuests: null }, { maxGuests: 2 })).toBe(false);
    expect(selfServeGuestWarning({ maxGuests: 4 }, { maxGuests: null })).toBe(false);
    expect(selfServeGuestWarning({ maxGuests: 4 }, null)).toBe(false);
  });
});
