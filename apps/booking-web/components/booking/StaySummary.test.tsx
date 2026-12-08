/** @vitest-environment jsdom */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PublicBookingQuote } from "@vayada/domain-booking/replacement-pricing";
import de from "@/messages/de.json";
import en from "@/messages/en.json";
import { resetServerClock } from "@/lib/serverClock";
import StaySummary from "./StaySummary";

const quote = {
  quoteId: "11111111-1111-4111-8111-111111111111",
  checkIn: "2026-10-26",
  checkOut: "2026-10-27",
  currency: "USD",
  paymentMethod: "pay_at_property",
  acceptanceMode: "instant",
  issuedAt: "2026-10-25T10:00:00.000Z",
  expiresAt: "2026-10-25T10:15:00.000Z",
  totalMinor: "17500",
  dueNowMinor: "0",
  dueLaterMinor: "17500",
  lines: [{ kind: "room", selectionId: "a", amountMinor: "17500" }],
  rooms: [],
} as unknown as PublicBookingQuote;
const rules = { checkInTime: "14:00", checkOutTime: "11:00" } as never;
let root: Root;
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-10-25T10:00:08.000Z"));
  resetServerClock();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  document.body.innerHTML = '<div id="root"></div>';
  root = createRoot(document.getElementById("root")!);
});
afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const render = (props: Record<string, unknown> = {}, locale = "en") =>
  act(() =>
    root.render(
      createElement(NextIntlClientProvider, {
        locale,
        messages: locale === "de" ? de : en,
        children: createElement(StaySummary, {
          quote,
          rooms: [{ selectionId: "a", name: "Villa Four", choice: "Flexible rate" }],
          guests: "2 adults",
          rules,
          formatMoney: (minor: string) => `US$${Number(minor) / 100}`,
          ...props,
        }),
      }),
    ),
  );
const text = () => document.querySelector("aside")!.textContent;

it("is the one summary: room, dates with the hotel's times, total and how to pay (VAY-2347)", () => {
  render({ methods: ["pay_at_property", "bank_transfer"] });
  const aside = document.querySelector("aside")!;
  expect(aside.getAttribute("aria-label")).toBe("Your stay");
  for (const part of [
    "Villa Four",
    "Flexible rate · 2 adults",
    "Mon 26 Oct",
    "from 14:00",
    "Tue 27 Oct",
    "by 11:00",
    "1 night",
    // VAY-2588 (Timo's board): taxes and fees are a row of the summary.
    "Taxes & feesIncluded",
    "Pay at the hotel or by bank transfer",
    "Price held for you for 14:52 min",
  ])
    expect(text()).toContain(part);
  // A bank transfer is confirmed once the money arrives, so "instant" isn't promised beside it.
  expect(text()).not.toContain("Instant confirmation");
  render({ methods: ["pay_at_property"] });
  expect(text()).toContain("Pay at the hotelInstant confirmation by email");
  expect(aside.querySelector('[data-testid="stay-total"]')!.textContent).toBe("US$175");
});

it("shows the chosen way's payment lines on the payment step", () => {
  render({
    box: [
      { label: "Pay now", value: "US$0" },
      { label: "At the hotel", value: "US$175" },
    ],
    methods: ["pay_at_property"],
  });
  expect(text()).toContain("Pay nowUS$0At the hotelUS$175");
  expect(text()).not.toContain("Instant confirmation");
});

it("shows the discount row only for a real discount, not the quote's zero code line (VAY-2388)", () => {
  const withDiscounts = (...amounts: string[]) => ({
    ...quote,
    lines: [
      { kind: "room", selectionId: "a", amountMinor: "20000" },
      ...amounts.map((amountMinor, index) => ({
        kind: "discount",
        selectionId: index ? null : "a",
        amountMinor,
      })),
    ],
  });
  render({ quote: withDiscounts("0") });
  expect(text()).not.toContain("Discount");
  render({ quote: withDiscounts("0", "0") });
  expect(text()).not.toContain("Discount");
  // A last-minute discount on the room plus a promo code: one row with both.
  render({ quote: withDiscounts("2000", "500") });
  expect(text()).toContain("Discount−US$25");
});

it("counts the hold down and says when the price has run out", () => {
  render();
  act(() => vi.advanceTimersByTime(60_000));
  expect(text()).toContain("Price held for you for 13:52 min");
  act(() => vi.advanceTimersByTime(14 * 60_000));
  expect(text()).toContain("Price no longer held");
  expect(document.querySelector('[data-testid="stay-total"]')!.className).toContain("line-through");
});

// VAY-2545 (decision 272, 1A + 2A): from "Book this offer", the perk is a line of the price list and
// the held price keeps it; a price quoted after the perk's deadline books without it, and says so.
it("lists the Concierge offer's perk while the held price keeps it", () => {
  const perk = {
    label: "Free airport pickup",
    until: "2026-10-25T12:00:00.000Z",
    active: true,
    untilText: "Sun 25 Oct, 19:00",
  };
  render({ perk });
  expect(document.querySelector('[data-testid="stay-perk"]')!.textContent).toBe(
    "Free airport pickupFrom your Instagram offerIncluded",
  );
  expect(text()).toContain("Price and offer held for you for 14:52 min");
  expect(document.querySelector('[data-testid="stay-perk-ended"]')).toBeNull();

  // The price was quoted after the deadline: no perk line, a note instead.
  render({ perk: { ...perk, until: "2026-10-25T09:59:59.000Z", active: false } });
  expect(document.querySelector('[data-testid="stay-perk"]')).toBeNull();
  expect(document.querySelector('[data-testid="stay-perk-ended"]')!.textContent).toBe(
    "“Free airport pickup” ended on Sun 25 Oct, 19:00. You can still book at this price.",
  );
  expect(text()).toContain("Price held for you for 14:52 min");
});

it("speaks the page's language", () => {
  render({ methods: ["pay_at_property", "card"] }, "de");
  expect(document.querySelector("aside")!.getAttribute("aria-label")).toBe("Ihr Aufenthalt");
  expect(text()).toContain("Mo., 26. Okt.");
  expect(text()).toContain("Zahlung im Hotel oder mit Karte");
});

// VAY-2416: the checkout card carries the step's button, each extra and Change.
it("lists each extra and ends with the step's button", () => {
  const onChangeRoom = vi.fn();
  render({
    quote: {
      ...quote,
      totalMinor: "20500",
      lines: [...quote.lines, { kind: "addon", selectionId: null, amountMinor: "3000" }],
    },
    extras: [{ id: "x", name: "Airport transfer", price: "US$30", needsDay: false }],
    box: [
      { label: "Pay now", value: "US$0" },
      { label: "At the hotel", value: "US$205" },
    ],
    onChangeRoom,
    action: createElement("button", { type: "button" }, "Continue to your details"),
  });
  expect(text()).toContain("1 nightUS$175Airport transferUS$30Taxes & feesIncludedTotal");
  expect(text()).not.toContain("Extras");
  expect(text()).toContain("Pay nowUS$0At the hotelUS$205Continue to your details");
  const total = document.querySelector('[data-testid="stay-total"]')!;
  expect(total.getAttribute("role")).toBe("status");
  expect(total.getAttribute("aria-label")).toBe("Your stay total");
  act(() => (document.querySelector('[aria-label="Change Room 1"]') as HTMLButtonElement).click());
  expect(onChangeRoom).toHaveBeenCalledWith(0);
  // Phones: "Details" opens the lines above the total.
  const toggle = Array.from(document.querySelectorAll("button")).find(
    (button) => button.textContent === "Details",
  )!;
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  const details = document.getElementById(toggle.getAttribute("aria-controls")!)!;
  expect(details.className).toContain("max-lg:hidden");
  act(() => toggle.click());
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(details.className).not.toContain("max-lg:hidden");
});

it("stands without a price, and keeps one Extras line when the extras' prices don't add up", () => {
  render({
    quote: undefined,
    checkIn: "2026-10-26",
    checkOut: "2026-10-28",
    extras: [
      { id: "x", name: "Airport transfer", price: null, needsDay: false },
      { id: "y", name: "Late check-out", price: null, needsDay: true },
    ],
    pending: "Choose a day to see your total",
    action: null,
  });
  expect(text()).toContain("Mon 26 Oct");
  expect(text()).toContain("Wed 28 Oct");
  expect(text()).toContain("2 nights");
  expect(text()).toContain("Late check-outChoose a day");
  expect(document.querySelector('[data-testid="stay-total"]')!.textContent).toBe(
    "Choose a day to see your total",
  );
  expect(text()).not.toContain("Price held");
  render({
    quote: {
      ...quote,
      lines: [...quote.lines, { kind: "addon", selectionId: null, amountMinor: "3000" }],
    },
    extras: [{ id: "x", name: "Airport transfer", price: null, needsDay: false }],
  });
  expect(text()).toContain("Airport transferExtrasUS$30");
});

it("offers Change and, for a group, Remove on each room", () => {
  const onRemoveRoom = vi.fn();
  render({
    rooms: [
      { selectionId: "a", name: "Villa Four", choice: "Flexible rate", guests: "2 Adults" },
      { selectionId: "b", name: "Garden Room", choice: "Flexible rate", guests: "1 Adult" },
    ],
    onChangeRoom: () => {},
    onRemoveRoom,
    action: null,
  });
  expect(document.querySelector('[data-testid="stay-room-2"]')!.textContent).toContain(
    "Room 2 · Garden RoomFlexible rate · 1 Adult",
  );
  // A pointer's press (detail 1); a keyboard's has detail 0 and moves focus to Undo.
  act(() => {
    document
      .querySelector('[aria-label="Remove Room 2 from booking"]')!
      .dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
  });
  expect(onRemoveRoom).toHaveBeenCalledWith(1, false);
  render({
    rooms: [{ selectionId: "a", name: "Villa Four", choice: "Flexible rate" }],
    locked: true,
    onChangeRoom: () => {},
  });
  expect(
    (document.querySelector('[aria-label="Change Room 1"]') as HTMLButtonElement).disabled,
  ).toBe(true);
});

// VAY-2495: Extras and Details have a slim bar on phones: one row, the rest in a sheet.
it("is one row on phones when slim, and opens the lines, payment box and policy as a sheet", () => {
  render({
    box: [
      { label: "Pay now", value: "US$0" },
      { label: "At the hotel", value: "US$175" },
    ],
    slim: true,
    payLabel: "Pay at the hotel",
    notice: createElement("p", { role: "alert" }, "Your price changed."),
    hint: createElement("p", null, "Choose a day for Late check-out."),
    policy: createElement("p", null, "Cancellation policy"),
    action: createElement("button", { type: "submit" }, "Continue to review"),
  });
  const aside = document.querySelector("aside")!;
  const button = (name: string) =>
    Array.from(aside.querySelectorAll("button")).find((b) => b.textContent === name)!;
  const toggle = button("Details");
  const details = document.getElementById(toggle.getAttribute("aria-controls")!)!;
  const total = aside.querySelector('[data-testid="stay-total"]')!;
  const boxLines = Array.from(aside.querySelectorAll("div")).find((div) =>
    div.className.includes("bg-gray-50"),
  )!;
  // The row: the total with how the guest pays and "Details", the button beside them; the
  // "Total" word stays for screen readers, the payment box waits for the sheet.
  expect(details.className).toContain("max-lg:hidden");
  expect(text()).toContain("Pay at the hotel ·Details");
  expect(total.previousElementSibling!.className).toContain("max-lg:sr-only");
  expect(boxLines.className).toContain("max-lg:hidden");
  // Timo's boards: the button fills the row; a tap anywhere on the total opens the sheet.
  expect(button("Continue to review").parentElement!.className).toContain("max-lg:flex-1");
  expect(toggle.className).toContain("after:inset-0");
  expect(total.className).toContain("max-lg:text-xl");
  // display:contents keeps no margins between the row's parts.
  expect(button("Continue to review").parentElement!.parentElement!.className).toContain(
    "max-lg:space-y-0",
  );
  // The notice and hint are full-width lines above and below the row.
  expect(text()).toMatch(/Your price changed\.Continue to reviewChoose a day/);
  expect(text()).toContain("Cancellation policy");
  expect(document.body.querySelector(".bg-gray-900\\/40")).toBeNull();
  // "Details" opens the sheet over a backdrop, with the policy and a Close button.
  act(() => toggle.click());
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(details.className).not.toContain("max-lg:hidden");
  expect(text()).not.toContain("Pay at the hotel ·");
  expect(boxLines.className).not.toContain("max-lg:hidden");
  expect(total.previousElementSibling!.className).not.toContain("sr-only");
  expect(document.body.querySelector(".bg-gray-900\\/40")).not.toBeNull();
  // A handle on top; "Details" makes way for Close; taxes are a line, the policy under the box.
  expect(aside.firstElementChild!.className).toContain("w-10");
  expect(toggle.className).toContain("max-lg:hidden");
  expect(text()).toContain("Taxes & feesIncluded");
  // VAY-2588: the row says it at every width; no second line under the total.
  expect(
    Array.from(aside.querySelectorAll("p")).some((p) => p.textContent === "Includes taxes & fees"),
  ).toBe(false);
  expect(text()).toMatch(/At the hotelUS\$175Cancellation policy.*Continue to review/);
  expect(total.className).toContain("max-lg:text-lg");
  // It takes focus.
  expect(document.activeElement).toBe(aside.querySelector("#stay-summary-title"));
  // Escape closes it, with focus back on "Details".
  act(() => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(toggle);
  expect(document.body.querySelector(".bg-gray-900\\/40")).toBeNull();
  act(() => toggle.click());
  act(() => (document.querySelector('aside [aria-label="Close"]') as HTMLButtonElement).click());
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  // So does a tap on the backdrop.
  act(() => toggle.click());
  act(() => (document.body.querySelector(".bg-gray-900\\/40") as HTMLElement).click());
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  // Pressing the button in the sheet closes it: what it marks is behind the sheet.
  act(() => toggle.click());
  act(() => button("Continue to review").click());
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  // And tabbing out of it, so the next focused thing isn't covered.
  const outside = document.body.appendChild(document.createElement("button"));
  act(() => toggle.click());
  act(() => {
    aside
      .querySelector("#stay-summary-title")!
      .dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: outside }));
  });
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
});

// VAY-2495 (Timo's boards): with the stay in its small card above, the sheet is the price only.
it("is “Price details” on phones with a brief, without the stay's room and dates", () => {
  render({
    slim: true,
    brief: true,
    payLabel: "Pay at the hotel",
    onChangeRoom: () => {},
    action: createElement("button", { type: "submit" }, "Continue to review"),
  });
  const aside = document.querySelector("aside")!;
  const details = () =>
    Array.from(aside.querySelectorAll("button")).find((b) => b.textContent === "Details")!;
  // Open: the closed sheet is hidden on phones as a whole.
  act(() => details().click());
  expect(details().getAttribute("aria-expanded")).toBe("true");
  const heading = aside.querySelector("#stay-summary-title")!;
  expect(heading.querySelector(".lg\\:hidden")!.textContent).toBe("Price details");
  expect(heading.querySelector(".max-lg\\:hidden")!.textContent).toBe("Your stay");
  // The room with Change and the check-in and check-out are wide screens only.
  const change = aside.querySelector('[aria-label="Change Room 1"]')!;
  expect(change.closest(".max-lg\\:hidden")).not.toBeNull();
  const checkIn = Array.from(aside.querySelectorAll("p")).find(
    (p) => p.textContent === "Check-in",
  )!;
  expect(checkIn.closest(".max-lg\\:hidden")).not.toBeNull();
  // Its line names the room on phones: "Villa Four · 1 night".
  expect(text()).toContain("Villa Four · 1 night");
  const name = Array.from(aside.querySelectorAll("span")).find(
    (span) => span.textContent === "Villa Four · ",
  )!;
  expect(name.className).toContain("lg:hidden");
  // Without a brief (Extras) the open sheet keeps the stay.
  render({ slim: true, onChangeRoom: () => {}, action: createElement("button", null, "Go") });
  expect(details().getAttribute("aria-expanded")).toBe("true");
  expect(
    document.querySelector('[aria-label="Change Room 1"]')!.closest(".max-lg\\:hidden"),
  ).toBeNull();
  expect(document.querySelector("#stay-summary-title")!.textContent).toBe("Your stay");
});

it("keeps “Includes taxes & fees” in the sheet when the price has fees of its own", () => {
  render({
    quote: {
      ...quote,
      totalMinor: "19500",
      lines: [
        ...quote.lines,
        { kind: "charge", amountMinor: "2000" },
      ] as unknown as PublicBookingQuote["lines"],
    },
    slim: true,
    action: createElement("button", null, "Go"),
  });
  expect(text()).toContain("FeesUS$20");
  expect(text()).not.toContain("Taxes & fees");
  const includes = Array.from(document.querySelectorAll("aside p")).find(
    (p) => p.textContent === "Includes taxes & fees",
  )!;
  // In the row it waits for the sheet; open, it shows.
  expect(includes.className).toContain("max-lg:hidden");
  act(() =>
    (
      Array.from(document.querySelectorAll("aside button")).find(
        (b) => b.textContent === "Details",
      ) as HTMLButtonElement
    ).click(),
  );
  expect(includes.className).not.toContain("max-lg:hidden");
});

it("keeps the full bar without slim (Review) and shows no Close or policy", () => {
  render({
    box: [
      { label: "Pay now", value: "US$0" },
      { label: "At the hotel", value: "US$175" },
    ],
    payLabel: "Pay at the hotel",
    policy: createElement("p", null, "Cancellation policy"),
    action: createElement("button", { type: "button" }, "Confirm booking"),
  });
  expect(text()).not.toContain("Pay at the hotel ·");
  expect(text()).not.toContain("Cancellation policy");
  expect(document.querySelector('aside [aria-label="Close"]')).toBeNull();
  expect(
    document.querySelector('[data-testid="stay-total"]')!.previousElementSibling!.className,
  ).not.toContain("sr-only");
});

it("names what the hotel charges once, at the end, shown before paying at every width (VAY-2588)", () => {
  const charged = { currency: "Indonesian Rupiah", amount: "IDR 950,000", shown: "US$52.42" };
  const line = () => document.querySelector('[data-testid="charged-currency"]');
  // Review & pay: always shown, phones included.
  render({ charged, action: createElement("button", null, "Confirm") });
  expect(line()!.textContent).toBe(
    "The hotel charges in Indonesian Rupiah: IDR 950,000. The US$52.42 shown uses today’s exchange rate.",
  );
  expect(line()!.querySelector("strong")!.textContent).toBe("IDR 950,000");
  expect(line()!.className).not.toContain("max-lg:hidden");
  // The slim steps keep it in the phone's sheet, with the rest of the price.
  render({ charged, slim: true, action: createElement("button", null, "Go") });
  expect(line()!.className).toContain("max-lg:hidden");
  // In the hotel's own currency there is nothing to name.
  render({ charged: null });
  expect(line()).toBeNull();
});
