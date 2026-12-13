import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("./client", () => ({ bookingWebPublic: { get: mocks.get } }));

import {
  bookingPageMethodsForArrival,
  defaultQuoteMethods,
  getBookingPagePayment,
  noWayToPayReason,
} from "./bookingPagePaymentMethods";
import { forgetReadyPhotoSizes, readyPhotoSizes } from "@/lib/readyPhotoSizes";

beforeEach(() => mocks.get.mockReset());

it("reads the earliest arrival date for bank transfer and PayPal (VAY-2145)", async () => {
  mocks.get.mockResolvedValue({
    bookingPagePaymentMethods: ["pay_at_property", "bank_transfer", "paypal"],
    manualPaymentEarliestArrival: {
      bank_transfer: "2026-10-14",
      paypal: "bad",
      card: "2026-10-12",
    },
  });
  expect(await getBookingPagePayment("hotel")).toEqual({
    methods: ["pay_at_property", "bank_transfer", "paypal"],
    earliestArrival: { bank_transfer: "2026-10-14" },
    arrivalWindows: {},
    termsText: null,
    extras: {},
    groupExtras: true,
  });
  // An older API without the list keeps card and pay at property.
  mocks.get.mockResolvedValue({});
  expect(await getBookingPagePayment("hotel")).toEqual({
    methods: ["card", "pay_at_property"],
    earliestArrival: {},
    termsText: null,
    extras: {},
    groupExtras: true,
  });
});

it("reads the hotel's own terms from the same response, and none when blank or unreadable (VAY-2176)", async () => {
  mocks.get.mockResolvedValueOnce({ termsText: "  Our terms.\n\n1. Booking  " });
  expect((await getBookingPagePayment("hotel")).termsText).toBe("Our terms.\n\n1. Booking");
  for (const config of [{ termsText: "   " }, {}, { termsText: 3 }, null]) {
    mocks.get.mockResolvedValueOnce(config);
    expect((await getBookingPagePayment("hotel")).termsText).toBeNull();
  }
  mocks.get.mockRejectedValueOnce(new Error("Too many requests"));
  expect(await getBookingPagePayment("hotel")).toEqual({
    methods: ["card", "pay_at_property"],
    earliestArrival: {},
    termsText: null,
    extras: {},
    groupExtras: true,
  });
  expect(mocks.get).toHaveBeenCalledTimes(6);
});

it("offers bank transfer and PayPal only from their earliest arrival date (VAY-2145)", () => {
  const payment = {
    methods: ["pay_at_property", "bank_transfer", "paypal"] as const,
    earliestArrival: { bank_transfer: "2026-10-14", paypal: "2026-10-13" },
  };
  const offered = (checkIn: string) =>
    bookingPageMethodsForArrival({ ...payment, methods: [...payment.methods] }, checkIn);
  expect(offered("2026-10-12")).toEqual(["pay_at_property"]);
  expect(offered("2026-10-13")).toEqual(["pay_at_property", "paypal"]);
  expect(offered("2026-10-14")).toEqual(["pay_at_property", "bank_transfer", "paypal"]);
  // No dates chosen yet: everything the hotel offers.
  expect(offered("")).toEqual(["pay_at_property", "bank_transfer", "paypal"]);
  // Without a date from the API (older API) the method stays.
  expect(
    bookingPageMethodsForArrival({ methods: ["paypal"], earliestArrival: {} }, "2026-10-12"),
  ).toEqual(["paypal"]);
});

it("offers each method only within the hotel's booking window (VAY-2348)", async () => {
  mocks.get.mockResolvedValue({
    bookingPagePaymentMethods: ["card", "pay_at_property", "bank_transfer"],
    manualPaymentEarliestArrival: { bank_transfer: "2026-10-14" },
    paymentMethodArrivalWindows: {
      bank_transfer: { from: "2026-10-19" },
      pay_at_property: { through: "2026-10-14" },
      card: { from: "bad" },
      cash: { from: "2026-10-12" },
    },
  });
  const payment = await getBookingPagePayment("hotel");
  expect(payment.arrivalWindows).toEqual({
    bank_transfer: { from: "2026-10-19" },
    pay_at_property: { through: "2026-10-14" },
  });
  const offered = (checkIn: string) => bookingPageMethodsForArrival(payment, checkIn);
  expect(offered("2026-10-13")).toEqual(["card", "pay_at_property"]);
  expect(offered("2026-10-14")).toEqual(["card", "pay_at_property"]);
  expect(offered("2026-10-15")).toEqual(["card"]);
  expect(offered("2026-10-19")).toEqual(["card", "bank_transfer"]);
});

it("reads how the extras step shows each extra (VAY-2195)", async () => {
  mocks.get.mockResolvedValue({
    addons: [
      {
        id: "breakfast",
        description: " Fresh bread. ",
        price: 18,
        category: "dining",
        image: "",
        images: [
          "https://elsewhere.example/b.jpg",
          "https://images.vayada.com/media/b.webp",
          "https://images.vayada.com/media/c.webp",
          "https://images.vayada.com/media/b.webp",
        ],
        duration: " 2 hours ",
        location: "Garden terrace",
      },
      { id: "spa", price: "35.50", category: "massage", image: "javascript:alert(1)" },
      { id: 7 },
      null,
    ],
    groupAddonsByCategory: false,
  });
  expect((await getBookingPagePayment("hotel")).extras).toEqual({
    breakfast: {
      description: "Fresh bread.",
      image: "https://images.vayada.com/media/b.webp",
      // VAY-2231: the details show every allowed photo once, and the facts the hotel filled in.
      photos: ["https://images.vayada.com/media/b.webp", "https://images.vayada.com/media/c.webp"],
      duration: "2 hours",
      location: "Garden terrace",
      category: "dining",
      price: 18,
    },
    spa: {
      description: "",
      image: null,
      photos: [],
      duration: null,
      location: null,
      category: "other",
      price: 35.5,
    },
  });
  expect((await getBookingPagePayment("hotel")).groupExtras).toBe(false);
});

it("prices first with a way the chosen rates take, paying at the hotel first (VAY-2309)", () => {
  const hotel = ["card", "paypal", "pay_at_property"] as const;
  expect(defaultQuoteMethods(hotel, null)).toEqual(["pay_at_property", "card", "paypal"]);
  // A non-refundable rate paid by card: not priced at the hotel first.
  expect(defaultQuoteMethods(hotel, ["card"])).toEqual(["card"]);
  expect(defaultQuoteMethods(hotel, ["paypal", "pay_at_property"])).toEqual([
    "pay_at_property",
    "paypal",
  ]);
  // No way in common: the hotel's own order, so the refusal still tells the guest.
  expect(defaultQuoteMethods(hotel, [])).toEqual(["pay_at_property", "card", "paypal"]);
  expect(defaultQuoteMethods(["card"], ["pay_at_property"])).toEqual(["card"]);
});

it("says why no way to pay is left: the rates, these dates, or only these rooms (VAY-2348)", () => {
  const hotel = ["pay_at_property", "bank_transfer"] as const;
  // The rates take only card, which this hotel doesn't take.
  expect(noWayToPayReason(hotel, hotel, ["card"], [["card"]])).toBe("rates");
  // The rate takes only bank transfer, closed for these dates, and nothing else is on offer.
  expect(noWayToPayReason(hotel, ["pay_at_property"], ["bank_transfer"], [["bank_transfer"]])).toBe(
    "dates",
  );
  // ...but a flexible rate paid at the hotel can be booked for them: another room, not contact.
  expect(
    noWayToPayReason(
      hotel,
      ["pay_at_property"],
      ["bank_transfer"],
      [["bank_transfer"], ["pay_at_property", "bank_transfer"]],
    ),
  ).toBe("otherRooms");
  // Nothing is open for these dates, whatever the rates' ways (or when they're unknown).
  expect(noWayToPayReason(hotel, [], null, [undefined])).toBe("dates");
  expect(noWayToPayReason(hotel, [], ["bank_transfer"], [["pay_at_property"]])).toBe("dates");
});

it("remembers the extras photos' ready sizes the checkout config names (VAY-2666)", async () => {
  const photo =
    "https://images.vayada.com/media/0b6f6a52-5c1f-4a4e-9a4a-4f1d2c3b4a5e/original_safe/sha256-a.webp";
  const sizes = { originalSafe: { url: photo, width: 1920, height: 1080 } };
  mocks.get.mockResolvedValue({ photoVariants: { [photo]: sizes } });
  try {
    await getBookingPagePayment("hotel");
    expect(readyPhotoSizes(photo)).toEqual(sizes);
  } finally {
    forgetReadyPhotoSizes();
  }
});
