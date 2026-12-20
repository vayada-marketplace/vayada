// VAY-2729: which addresses name an Airbnb listing, and its number.
import { describe, expect, it } from "vitest";

import { airbnbListingIdFromUrl, airbnbListingUrl } from "./propertyListingSource.js";

describe("an Airbnb listing's number from its address (VAY-2729)", () => {
  it("reads it from Airbnb's own sites", () => {
    for (const [url, id] of [
      ["https://www.airbnb.com/rooms/12345678", "12345678"],
      ["https://www.airbnb.de/rooms/12345678?adults=2&check_in=2027-01-01", "12345678"],
      ["https://airbnb.co.uk/rooms/12345678/", "12345678"],
      ["https://de.airbnb.ch/rooms/987654321012345678", "987654321012345678"],
      ["https://www.airbnb.com.au/rooms/plus/4455", "4455"],
      ["  https://www.airbnb.com/rooms/1#photos ", "1"],
      ["https://m.airbnb.com/rooms/12345678", "12345678"],
    ] as const) {
      expect(airbnbListingIdFromUrl(url), url).toBe(id);
    }
  });

  it("refuses any other address", () => {
    for (const url of [
      "http://www.airbnb.com/rooms/12345678",
      "https://www.airbnb.com.evil.test/rooms/12345678",
      "https://airbnb.evil.com/rooms/12345678",
      "https://notairbnb.com/rooms/12345678",
      "https://user:pass@www.airbnb.com/rooms/12345678",
      "https://www.airbnb.com:8443/rooms/12345678",
      "https://www.airbnb.com/rooms/0123",
      "https://www.airbnb.com/rooms/abc",
      "https://www.airbnb.com/users/show/12345678",
      "https://www.airbnb.com/rooms/12345678/photos",
      "https://a0.muscache.com/rooms/12345678",
      "not a url",
    ]) {
      expect(airbnbListingIdFromUrl(url), url).toBeNull();
    }
  });

  it("shows a listing back by its number", () => {
    expect(airbnbListingUrl("12345678")).toBe("https://www.airbnb.com/rooms/12345678");
  });
});
