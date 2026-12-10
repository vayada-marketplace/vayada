import { describe, expect, it } from "vitest";

import { askedAbout, askedAboutText } from "./askedAbout.js";

// VAY-2552: "Asked about" in the handover email and the bell, from what Concierge read (VAY-2544).
describe("what the guest asked about", () => {
  it("reads the dates and guests Concierge kept, as the design page writes them", () => {
    const exact = askedAbout({
      stay: { checkIn: "2027-01-02", checkOut: "2027-01-06" },
      adults: 2,
      asked: "ages",
    });
    expect(exact).toEqual({
      checkIn: "2027-01-02",
      checkOut: "2027-01-06",
      month: null,
      nights: null,
      adults: 2,
      children: null,
      guests: null,
    });
    expect(askedAboutText(exact!)).toBe("2–6 Jan · 2 adults");
    // Everyone together while the children aren't known: guests, not adults.
    expect(askedAboutText(askedAbout({ stay: { month: "2027-03", nights: 5 }, total: 5 })!)).toBe(
      "5 nights in March · 5 guests",
    );
    // Everyone together less the children; over a month's end; one child.
    expect(
      askedAboutText(
        askedAbout({
          stay: { checkIn: "2026-12-28", checkOut: "2027-01-02" },
          total: 3,
          children: 1,
        })!,
      ),
    ).toBe("28 Dec–2 Jan · 2 adults, 1 child");
    // A number of nights in a month.
    expect(askedAboutText(askedAbout({ stay: { month: "2027-03", nights: 7 }, adults: 1 })!)).toBe(
      "7 nights in March · 1 adult",
    );
    // Only the guests, or only the dates.
    expect(askedAboutText(askedAbout({ adults: 4 })!)).toBe("4 adults");
    expect(
      askedAboutText(askedAbout({ stay: { checkIn: "2027-01-02", checkOut: "2027-01-03" } })!),
    ).toBe("2–3 Jan");
  });

  it("leaves out what it doesn't recognise, and is null without dates or guests", () => {
    for (const request of [
      null,
      "text",
      [],
      {},
      { stay: { checkIn: "2027-01-06", checkOut: "2027-01-02" } },
      { stay: { checkIn: "soon", checkOut: "later" }, adults: "2" },
      { total: 2, children: 2 },
      { adults: 99 },
      // Days and months that don't exist.
      { stay: { checkIn: "2027-02-30", checkOut: "2027-03-02" } },
      { stay: { checkIn: "2027-01-32", checkOut: "2027-02-02" } },
      { stay: { month: "2027-13", nights: 3 } },
    ])
      expect(askedAbout(request), JSON.stringify(request)).toBeNull();
    // A limit ends the chat on the request before the guest's last message: not shown.
    const request = { stay: { checkIn: "2027-01-02", checkOut: "2027-01-06" }, adults: 2 };
    expect(askedAbout(request, "limit_offers")).toBeNull();
    expect(askedAbout(request, "nothing_free")).not.toBeNull();
  });
});
