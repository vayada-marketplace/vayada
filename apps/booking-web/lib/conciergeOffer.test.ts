import { describe, expect, it } from "vitest";

import type { ConciergeOffer, ConciergeOfferRoom } from "@/services/api/conciergeOffer";
import { conciergeOfferToken, parseConciergeOffer } from "@/services/api/conciergeOffer";
import {
  fewLeft,
  formatCountdown,
  formatOfferMoment,
  formatOfferMoney,
  formatOfferStay,
  instagramChat,
  offerBookSearch,
  offerFitsStay,
  offerLayout,
  perkMsLeft,
  roomsWord,
  roomWord,
} from "./conciergeOffer";

const KEY = `pricing-offer.v2:${"a".repeat(64)}`;
const room = (over: Partial<ConciergeOfferRoom> = {}): ConciergeOfferRoom => ({
  roomTypeId: "11111111-1111-4111-8111-111111111111",
  publicOfferKey: KEY,
  name: "Villa Five",
  status: "available",
  shownTotalMinor: "114000",
  totalMinor: "114000",
  freeCancellationUntil: "2026-12-05",
  roomsLeft: null,
  ...over,
});
const THREE = room({
  roomTypeId: "33333333-3333-4333-8333-333333333333",
  name: "Villa Three",
  totalMinor: "102000",
  shownTotalMinor: "102000",
});
const offer = (over: Partial<ConciergeOffer> = {}): ConciergeOffer => ({
  state: "active",
  guestFirstName: "Anna",
  instagramUsername: "aetherhilltopvillas",
  checkIn: "2026-12-12",
  checkOut: "2026-12-15",
  adults: 2,
  childAges: [],
  currency: "USD",
  rooms: [room(), THREE],
  priceChanged: false,
  perk: { label: "Free airport pickup", until: "2026-12-03T12:00:00.000Z", active: true },
  expiresAt: "2026-12-10T00:00:00.000Z",
  serverNow: "2026-12-03T00:00:00.000Z",
  bookingReference: null,
  bookingPending: false,
  ...over,
});

describe("Concierge offer page (VAY-2543)", () => {
  it("leads with the room sent first, and lists the other free ones", () => {
    const layout = offerLayout(offer(), null, true);
    expect(layout.lead.name).toBe("Villa Five");
    expect(layout.others.map((one) => one.name)).toEqual(["Villa Three"]);
    expect(layout.notices).toEqual([]);
    // "View" on another room leads with it, without saying the first one went.
    const viewed = offerLayout(offer(), THREE.roomTypeId, true);
    expect(viewed.lead.name).toBe("Villa Three");
    expect(viewed.others.map((one) => one.name)).toEqual(["Villa Five"]);
    expect(viewed.notices).toEqual([]);
  });

  it("says when the first room was just booked, the price changed or the perk's time is up", () => {
    const gone = offer({
      rooms: [room({ status: "gone", publicOfferKey: null, totalMinor: null }), THREE],
    });
    expect(offerLayout(gone, null, true)).toMatchObject({
      lead: { name: "Villa Three" },
      others: [],
      notices: [{ kind: "room_gone", gone: "Villa Five" }],
    });
    const dearer = offer({ rooms: [room({ totalMinor: "120000" })] });
    expect(offerLayout(dearer, null, true).notices).toEqual([
      { kind: "price_changed", wasMinor: "114000" },
    ]);
    expect(offerLayout(offer(), null, false).notices).toEqual([
      { kind: "perk_ended", perk: "Free airport pickup", until: "2026-12-03T12:00:00.000Z" },
    ]);
    // No notices once the offer can't be booked.
    expect(offerLayout(offer({ state: "expired" }), null, false).notices).toEqual([]);
  });

  it("says villa only for villas (decision 268, 4A)", () => {
    expect(roomWord("Villa")).toBe("villa");
    expect(roomWord(" villa ")).toBe("villa");
    for (const other of ["Suite", "Family room", undefined, ""])
      expect(roomWord(other)).toBe("room");
    expect(roomsWord(["Villa", "Villa"])).toBe("villa");
    expect(roomsWord(["Villa", "Suite"])).toBe("room");
    expect(roomsWord([])).toBe("room");
  });

  it("shows how few are left only at 1 or 2", () => {
    expect([null, 0, 1, 2, 3].map((left) => fewLeft({ roomsLeft: left }))).toEqual([
      null,
      null,
      1,
      2,
      null,
    ]);
  });

  it("counts the perk down by the server's clock, not the guest's", () => {
    const perk = offer().perk;
    const loadedAt = 5_000_000;
    // The guest's clock is far off; only the time since loading counts.
    expect(perkMsLeft(perk, "2026-12-03T00:00:00.000Z", loadedAt, loadedAt)).toBe(12 * 3_600_000);
    expect(perkMsLeft(perk, "2026-12-03T00:00:00.000Z", loadedAt, loadedAt + 18_000)).toBe(
      12 * 3_600_000 - 18_000,
    );
    expect(perkMsLeft(perk, "2026-12-03T13:00:00.000Z", loadedAt, loadedAt)).toBe(0);
    expect(perkMsLeft({ ...perk!, active: false }, "2026-12-03T00:00:00.000Z", 0, 0)).toBe(0);
    expect(formatCountdown(12 * 3_600_000 - 18_000)).toBe("11:59:42");
    expect(formatCountdown(36 * 3_600_000)).toBe("36:00:00");
  });

  it("formats money and dates in the guest's language", () => {
    expect(formatOfferMoney("114000", "USD", "en")).toBe("US$1,140");
    expect(formatOfferMoney("114050", "USD", "en")).toBe("US$1,140.50");
    // German puts a no-break space before the sign.
    expect(formatOfferMoney("114000", "EUR", "de")).toBe("1.140\u00a0€");
    // Intl puts thin spaces around the dash.
    expect(formatOfferStay("2026-12-12", "2026-12-15", "en").replace(/\s/g, " ")).toBe(
      "Sat 12 Dec – Tue 15 Dec",
    );
  });

  it("shows deadlines in the hotel's time zone, and in UTC for one the browser doesn't know", () => {
    expect(formatOfferMoment("2026-12-03T12:13:00.000Z", "en", "Asia/Makassar")).toBe(
      "Thu 3 Dec, 20:13",
    );
    expect(formatOfferMoment("2026-12-03T12:13:00.000Z", "en", "Mars/Olympus")).toBe(
      "Thu 3 Dec, 12:13",
    );
  });

  it("opens checkout with the room, rate, dates, guests and children's ages, and the link's secret", () => {
    const token = "A".repeat(43);
    expect(offerBookSearch(offer({ childAges: [4, 9] }), room(), token)).toBe(
      `?checkIn=2026-12-12&checkOut=2026-12-15&adults=2&children=2&offer=${encodeURIComponent(KEY)}` +
        `&childAges=4%2C9&concierge=${token}`,
    );
    expect(offerBookSearch(offer(), room(), token)).toBe(
      `?checkIn=2026-12-12&checkOut=2026-12-15&adults=2&offer=${encodeURIComponent(KEY)}&concierge=${token}`,
    );
    expect(offerBookSearch(offer(), room({ publicOfferKey: null }), token)).toBeNull();
    // Checkout reads the secret back only when it is one.
    expect(conciergeOfferToken(`?offer=x&concierge=${token}`)).toBe(token);
    for (const wrong of ["", "?concierge=short", `?concierge=${token}x`, "?offer=x"])
      expect(conciergeOfferToken(wrong)).toBeNull();
  });

  // VAY-2545: only the offer's own stay gets the perk and sends the secret.
  it("fits checkout's stay only with the offer's dates and its rooms at their offered rates", () => {
    const stay = { checkIn: "2026-12-12", checkOut: "2026-12-15", offerKeys: [KEY] };
    expect(offerFitsStay(offer(), stay)).toBe(true);
    for (const other of [
      { ...stay, checkIn: "2026-12-13" },
      { ...stay, checkOut: "2026-12-16" },
      // Another rate (or room) has another key.
      { ...stay, offerKeys: [KEY, `pricing-offer.v2:${"b".repeat(64)}`] },
      { ...stay, offerKeys: [] },
    ])
      expect(offerFitsStay(offer(), other)).toBe(false);
    expect(offerFitsStay(offer({ state: "booked" }), stay)).toBe(false);
    // A room that is gone has no key to match.
    const gone = room({ status: "gone", publicOfferKey: null, totalMinor: null });
    expect(offerFitsStay(offer({ rooms: [gone] }), stay)).toBe(false);
  });

  it("opens the hotel's Instagram chat only for a real handle", () => {
    expect(instagramChat("aether.hilltop_villas")).toBe("https://ig.me/m/aether.hilltop_villas");
    for (const wrong of [null, "", "a b", "x".repeat(31), "evil.com/path"])
      expect(instagramChat(wrong)).toBeNull();
  });
});

describe("parseConciergeOffer (VAY-2543)", () => {
  it("reads next-api's offer view", () => {
    const parsed = parseConciergeOffer({ ...offer(), instagramUsername: "@aetherhilltopvillas" });
    expect(parsed?.instagramUsername).toBe("aetherhilltopvillas");
    expect(parsed?.rooms).toHaveLength(2);
    // An API from before VAY-2545 names no booking.
    const { bookingReference, bookingPending, ...older } = offer();
    void bookingReference;
    void bookingPending;
    expect(parseConciergeOffer(older)).toMatchObject({
      bookingReference: null,
      bookingPending: false,
    });
    expect(
      parseConciergeOffer({ ...offer(), state: "booked", bookingReference: "VAY-ABC123" }),
    ).toMatchObject({ state: "booked", bookingReference: "VAY-ABC123", bookingPending: false });
    expect(
      parseConciergeOffer({
        ...offer(),
        state: "booked",
        bookingReference: "VAY-ABC123",
        bookingPending: true,
      })?.bookingPending,
    ).toBe(true);
  });

  it("refuses an answer the page can't show", () => {
    const wrong: unknown[] = [
      null,
      { ...offer(), state: "booked" },
      { ...offer(), currency: "XXQ" },
      { ...offer(), rooms: [] },
      { ...offer(), checkOut: "2026-12-12" },
      { ...offer(), rooms: [{ ...room(), status: "available", publicOfferKey: null }] },
      { ...offer(), rooms: [{ ...room(), totalMinor: "-1" }] },
      { ...offer(), perk: { label: "", until: "2026-12-03T12:00:00.000Z", active: true } },
      { ...offer(), serverNow: "soon" },
      // VAY-2545: a booked offer names its booking, and only a booked one does.
      { ...offer(), state: "booked" },
      { ...offer(), state: "booked", bookingReference: "AHV-1" },
      { ...offer(), bookingReference: "VAY-ABC123" },
      { ...offer(), bookingPending: "yes" },
    ];
    for (const value of wrong) expect(parseConciergeOffer(value)).toBeNull();
  });
});
