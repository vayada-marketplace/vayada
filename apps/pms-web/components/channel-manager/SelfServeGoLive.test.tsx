import React from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const i18n = vi.hoisted(() => ({ lang: "en" as "en" | "de" }));
vi.mock("@/lib/i18n", async () => {
  const catalogs = {
    en: (await import("../../messages/en.json")).default as Record<string, string>,
    de: (await import("../../messages/de.json")).default as Record<string, string>,
  };
  const t = (key: string, params: Record<string, string | number> = {}) =>
    Object.entries(params).reduce(
      (text, [name, value]) => text.split(`{${name}}`).join(String(value)),
      catalogs[i18n.lang][key] ?? key,
    );
  return { useTranslation: () => ({ t, locale: i18n.lang }) };
});
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) =>
    React.createElement("a", { href, ...rest }, children),
}));

import { ApiErrorResponse } from "@/services/api/client";
import type {
  SelfServeChannel,
  SelfServeGoLiveCheck,
  SelfServeMatching,
} from "@/services/channelManager/selfServe";

import en from "../../messages/en.json";
import { GoLive, extranetRates, type GoLiveActions } from "./SelfServeGoLive";

const K = "channelManager.selfServe";
const words = en as Record<string, string>;

// VAY-2659: screen 5 of the approved design (decision 275), check and go live.

const channel = (overrides: Partial<SelfServeChannel> = {}): SelfServeChannel => ({
  ota: "booking_com",
  phase: "ready_to_go_live",
  otaPropertyId: "7742783",
  otaPropertyName: "Hotel Sunbird Ubud",
  rooms: { onChannel: 3, matched: 2, notSold: 1 },
  markupPercent: "15",
  changesPending: false,
  problem: null,
  selling: false,
  liveSince: null,
  connectedAt: null,
  connectRefusal: null,
  connectFailed: null,
  updatedAt: "2026-12-12T10:05:00.000Z",
  ...overrides,
});

const passed: SelfServeGoLiveCheck = {
  checkId: "check-1",
  status: "done",
  startedAt: "2026-12-12T10:02:00.000Z",
  finishedAt: "2026-12-12T10:04:00.000Z",
  bookings: { status: "ok", imported: 12, notPlaced: [] },
  availability: {
    status: "ok",
    nights: { done: 1460, total: 1460 },
    through: "2027-12-11",
    mismatchedNights: 0,
  },
  rooms: { onChannel: 3, matched: 2, notSold: 1 },
  priceExample: {
    roomTypeName: "Deluxe Room",
    date: "2027-03-01",
    currency: "IDR",
    price: "1600000",
    channelPrice: "1840000",
    channelPriceExact: true,
    channelCurrency: "IDR",
    adults: 2,
    markupPercent: "15",
  },
  priceBelowMinimum: null,
  lowestPriceUnchecked: null,
  roomsWithoutPrice: [],
  roomsWithChangedOffer: [],
  canGoLive: true,
  blockers: [],
};

// VAY-2712: saved matches. Deluxe sells two of its rates, Annex is on "Don't sell this room".
const says = { meal: null, mealSure: true, cancellation: null };
const matchingWith = (deluxeBreakfast: string | null): SelfServeMatching => ({
  ota: "booking_com",
  markupPercent: "0",
  channelRooms: [
    {
      externalRoomId: "r1",
      name: "Deluxe Double",
      maxGuests: 2,
      rates: [
        { externalRateId: "flex", name: "Flexible", says },
        { externalRateId: "bb", name: "Breakfast included", says },
        { externalRateId: "nr", name: "Non-refundable", says },
      ],
    },
    {
      externalRoomId: "r2",
      name: "Annex",
      maxGuests: 2,
      rates: [{ externalRateId: "std", name: "Standard", says }],
    },
  ],
  vayadaRooms: [],
  matches: [
    {
      externalRoomId: "r1",
      decided: true,
      roomTypeId: "room-1",
      rates: [
        { externalRateId: "flex", offerId: "offer-1" },
        { externalRateId: "bb", offerId: deluxeBreakfast },
      ],
      outdated: false,
      suggested: false,
      guestWarning: false,
      guestWarningConfirmed: false,
      mealWarning: false,
      mealWarningConfirmed: false,
    },
    {
      externalRoomId: "r2",
      decided: true,
      roomTypeId: null,
      rates: [],
      outdated: false,
      suggested: false,
      guestWarning: false,
      guestWarningConfirmed: false,
      mealWarning: false,
      mealWarningConfirmed: false,
    },
  ],
  complete: true,
  roomsReadAt: "2026-12-12T09:00:00.000Z",
});
const everyRateMapped: SelfServeMatching = {
  ...matchingWith(null),
  channelRooms: [],
  matches: [],
};

const refused = (code: string, status = 409) => new ApiErrorResponse(status, { code } as never);

function actions(overrides: Partial<GoLiveActions> = {}): GoLiveActions {
  return {
    getCheck: vi.fn(async () => passed),
    startCheck: vi.fn(async () => ({ ...passed, checkId: "check-2", status: "running" as const })),
    goLive: vi.fn(async () => undefined),
    refreshChannels: vi.fn(async () => undefined),
    getMatching: vi.fn(async () => everyRateMapped),
    ...overrides,
  };
}

// Renders like the page does (Next.js): what changes together shows together.
const LIKE_THE_PAGE = { unstable_isConcurrent: true } as never;

type Props = React.ComponentProps<typeof GoLive>;
async function render(overrides: Partial<Props> = {}) {
  const props: Props = {
    channel: channel(),
    owner: true,
    actions: actions(),
    onRetry: vi.fn(async () => undefined),
    onPause: vi.fn(async () => undefined),
    onBack: vi.fn(),
    onChangeMatches: vi.fn(),
    ...overrides,
  };
  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(<GoLive {...props} />, LIKE_THE_PAGE);
  });
  return {
    renderer,
    props,
    rerender: async (next: Partial<Props>) => {
      Object.assign(props, next);
      await act(async () => renderer.update(<GoLive {...props} />));
    },
  };
}

// Currency formats put a no-break space after the code; the page shows it as a space.
const text = (node: ReactTestInstance | string): string =>
  typeof node === "string" ? node.replace(/\u00a0/g, " ") : node.children.map(text).join("");
const buttons = (root: ReactTestInstance) => root.findAllByType("button").map(text);
const button = (root: ReactTestInstance, label: string) =>
  root.find((node) => node.type === "button" && text(node).includes(label));
const checkbox = (root: ReactTestInstance) =>
  root.findAll((node) => node.type === "input" && node.props.type === "checkbox");
const press = async (root: ReactTestInstance, label: string) => {
  await act(async () => {
    button(root, label).props.onClick();
  });
};
const tick = async (root: ReactTestInstance) => {
  await act(async () => {
    checkbox(root)[0].props.onChange({ target: { checked: true } });
  });
};

let visibility: {
  visibilityState: string;
  addEventListener: ReturnType<typeof vi.fn>;
  removeEventListener: ReturnType<typeof vi.fn>;
};
beforeEach(() => {
  visibility = {
    visibilityState: "visible",
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  };
  vi.stubGlobal("document", visibility);
});
afterEach(() => {
  i18n.lang = "en";
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Self-serve screen 5: check and go live (VAY-2659)", () => {
  it("shows a passed check and goes live only after the owner's tick", async () => {
    const goLive = vi.fn(async () => undefined);
    const { renderer } = await render({ actions: actions({ goLive }) });
    const page = text(renderer.root);
    expect(page).toContain("Booking.com: check before going live");
    expect(page).toContain("12 upcoming bookings came in.");
    expect(page).toContain("Every night until December 11, 2027 reads back right from Channex.");
    expect(page).toContain("2 of 3 (1 not sold)");
    expect(page).toContain(
      "Deluxe Room, March 1, 2027, for 2 guests: your price IDR 1,600,000 → Booking.com IDR 1,840,000 (+15%)",
    );
    expect(button(renderer.root, "Go live on Booking.com").props.disabled).toBe(true);
    await tick(renderer.root);
    await press(renderer.root, "Go live on Booking.com");
    expect(goLive).toHaveBeenCalledWith("booking_com", "check-1");
  });

  it("starts the first check, follows it while it runs, and reads the channels once it's done", async () => {
    vi.useFakeTimers();
    const running = {
      ...passed,
      status: "running" as const,
      finishedAt: null,
      availability: {
        ...passed.availability,
        status: "pending" as const,
        nights: { done: 400, total: 1460 },
      },
      priceExample: null,
      canGoLive: false,
    };
    const getCheck = vi.fn<GoLiveActions["getCheck"]>(async () => null);
    const startCheck = vi.fn(async () => running);
    const refreshChannels = vi.fn(async () => undefined);
    const { renderer } = await render({
      channel: channel({ phase: "matching" }),
      actions: actions({ getCheck, startCheck, refreshChannels }),
    });
    expect(text(renderer.root)).toContain("The check sends your matches to Channex");
    expect(buttons(renderer.root)).toEqual([
      "Back to your channels",
      "Start the check",
      "Change matches",
    ]);
    await press(renderer.root, "Start the check");
    expect(startCheck).toHaveBeenCalledWith("booking_com");
    expect(text(renderer.root)).toContain("400 of 1,460 nights checked…");
    expect(text(renderer.root)).toContain("Checking… This usually takes a few minutes.");
    expect(buttons(renderer.root)).toEqual(["Back to your channels"]);

    getCheck.mockResolvedValue(running);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4_000);
    });
    expect(getCheck).toHaveBeenCalledTimes(2);
    expect(refreshChannels).not.toHaveBeenCalled();
    getCheck.mockResolvedValue({ ...passed, checkId: running.checkId });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4_000);
    });
    expect(refreshChannels).toHaveBeenCalledTimes(1);
    // Done: no more reads.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(12_000);
    });
    expect(getCheck).toHaveBeenCalledTimes(3);
  });

  it("names a booking that couldn't be placed, with where to fix it, and offers only Check again", async () => {
    const blocked: SelfServeGoLiveCheck = {
      ...passed,
      bookings: {
        status: "blocked",
        imported: 11,
        notPlaced: [
          {
            alertId: "alert-1",
            reference: "4087123456",
            checkIn: "2027-01-10",
            checkOut: "2027-01-12",
            reason: "operational_inventory_unavailable",
          },
        ],
      },
      canGoLive: false,
      blockers: ["booking_not_placed"],
    };
    const { renderer } = await render({
      channel: channel({ phase: "matching" }),
      actions: actions({ getCheck: vi.fn(async () => blocked) }),
    });
    const page = text(renderer.root);
    expect(page).toContain("11 upcoming bookings came in.");
    expect(page).toContain(
      "1 booking couldn't be added. It has to be fixed before you can go live:",
    );
    expect(page).toContain("4087123456");
    expect(page).toContain(
      "no room is free for these nights. Make room in the calendar, then check again.",
    );
    const link = renderer.root.find((node) => node.type === "a");
    expect([text(link), link.props.href]).toEqual(["Open calendar", "/calendar"]);
    expect(buttons(renderer.root)).toEqual([
      "Back to your channels",
      "Check again",
      "Change matches",
    ]);
    expect(checkbox(renderer.root)).toHaveLength(0);
  });

  it("turns Go live off for a check the API calls outdated, and asks to check again", async () => {
    const goLive = vi.fn(async () => {
      throw refused("check_outdated");
    });
    const { renderer, rerender } = await render({ actions: actions({ goLive }) });
    await tick(renderer.root);
    await press(renderer.root, "Go live on Booking.com");
    const outdated =
      "Rooms, prices or matches changed since this check. Check again before you go live.";
    expect(text(renderer.root)).toContain(outdated);
    expect(buttons(renderer.root)).toEqual([
      "Back to your channels",
      "Check again",
      "Change matches",
    ]);
    // The channel moves back with the refusal (the page reads it again): the reason stays.
    await rerender({
      channel: channel({ phase: "matching", updatedAt: "2026-12-12T10:06:00.000Z" }),
    });
    expect(text(renderer.root)).toContain(outdated);
  });

  it("says why go live was refused when the channel moved at the same moment", async () => {
    const at = (phase: "going_live" | "matching") => (
      <GoLive {...view.props} channel={channel({ phase })} />
    );
    // As the page does: the channels are read again just before the refusal arrives.
    const goLive = vi.fn(async () => {
      view.renderer.update(at("going_live"));
      throw refused("channel_busy");
    });
    const view = await render({ actions: actions({ goLive }) });
    await tick(view.renderer.root);
    await press(view.renderer.root, "Go live on Booking.com");
    expect(text(view.renderer.root)).toContain("Another step is running for this channel.");
    // The next move ends it.
    await act(async () => view.renderer.update(at("matching")));
    expect(text(view.renderer.root)).not.toContain("Another step is running for this channel.");
  });

  it("doesn't say go live failed when only its answer was lost", async () => {
    const goLive = vi.fn(async () => {
      view.renderer.update(<GoLive {...view.props} channel={channel({ phase: "going_live" })} />);
      throw new Error("offline");
    });
    const view = await render({ actions: actions({ goLive }) });
    await tick(view.renderer.root);
    await press(view.renderer.root, "Go live on Booking.com");
    expect(goLive).toHaveBeenCalled();
    expect(text(view.renderer.root)).not.toContain(words[`${K}.error.other`]);
    // Nothing moved: it's said.
    const still = await render({
      actions: actions({ goLive: vi.fn(async () => Promise.reject(new Error("offline"))) }),
    });
    await tick(still.renderer.root);
    await press(still.renderer.root, "Go live on Booking.com");
    expect(text(still.renderer.root)).toContain(words[`${K}.error.other`]);
  });

  it("shows a passed check as outdated once the matches changed (the phase went back)", async () => {
    const { renderer } = await render({ channel: channel({ phase: "matching" }) });
    expect(text(renderer.root)).toContain("Something changed since this check.");
    expect(buttons(renderer.root)).not.toContain("Go live on Booking.com");
  });

  it("shows a step that failed with Retry, and no spinner for the steps it never reached", async () => {
    const failed: SelfServeGoLiveCheck = {
      ...passed,
      bookings: { status: "ok", imported: 3, notPlaced: [] },
      availability: {
        ...passed.availability,
        status: "pending",
        nights: { done: 0, total: 0 },
        through: null,
      },
      priceExample: null,
      canGoLive: false,
      blockers: ["check_failed"],
    };
    const onRetry = vi.fn(async () => undefined);
    const { renderer } = await render({
      channel: channel({ phase: "checking", problem: "availability_check_failed" }),
      actions: actions({ getCheck: vi.fn(async () => failed) }),
      onRetry,
    });
    const page = text(renderer.root);
    expect(page).toContain("Your free rooms couldn't be checked in Channex.");
    // The step that stopped is marked; the price, never reached, has no spinner.
    expect(page).toContain("Free rooms: needs a fix");
    expect(page).toContain("Price example: not checked yet");
    expect(page).not.toContain("No price example");
    expect(page).not.toContain(": checking");
    expect(buttons(renderer.root)).toEqual(["Back to your channels", "Retry"]);
    await press(renderer.root, "Retry");
    expect(onRetry).toHaveBeenCalled();
  });

  it("follows the same check from its first step again after Retry", async () => {
    const stopped = {
      ...passed,
      priceExample: null,
      canGoLive: false,
      blockers: ["check_failed" as const],
    };
    const again = {
      ...stopped,
      status: "running" as const,
      finishedAt: null,
      blockers: [],
      bookings: { status: "pending" as const, imported: 0, notPlaced: [] },
      availability: {
        status: "pending" as const,
        nights: { done: 0, total: 0 },
        through: null,
        mismatchedNights: 0,
      },
    };
    let now: SelfServeGoLiveCheck = stopped;
    const goLiveActions = actions({ getCheck: vi.fn(async () => now) });
    const { renderer, rerender } = await render({
      channel: channel({ phase: "checking", problem: "prices_check_failed" }),
      actions: goLiveActions,
    });
    expect(text(renderer.root)).toContain("Price example: needs a fix");
    // Retry's answer: the channel without its problem, and the check running from the start.
    now = again;
    await rerender({
      channel: channel({ phase: "checking", problem: null, updatedAt: "2026-12-12T11:00:00.000Z" }),
    });
    expect(text(renderer.root)).toContain("Free rooms: checking");
    expect(text(renderer.root)).toContain("Price example: checking");
    expect(text(renderer.root)).not.toContain("needs a fix");
    // It finishes under the same id: the channels are read again.
    now = passed;
    await rerender({
      channel: channel({
        phase: "ready_to_go_live",
        problem: null,
        updatedAt: "2026-12-12T11:05:00.000Z",
      }),
    });
    expect(goLiveActions.refreshChannels).toHaveBeenCalled();
    expect(text(renderer.root)).toContain("for 2 guests: your price");
  });

  it("says what existing Booking.com bookings come in without, only when some came in", async () => {
    const missing = "without the guest's email, phone number, address and card";
    const shown = async (ota: "booking_com" | "airbnb", imported: number) =>
      text(
        (
          await render({
            channel: channel({ ota }),
            actions: actions({
              getCheck: vi.fn(async () => ({
                ...passed,
                bookings: { status: "ok" as const, imported, notPlaced: [] },
              })),
            }),
          })
        ).renderer.root,
      );
    expect(await shown("booking_com", 3)).toContain(missing);
    expect(await shown("booking_com", 0)).not.toContain(missing);
    expect(await shown("airbnb", 3)).not.toContain(missing);
  });

  it("marks the price row when the prices couldn't be checked, without advice that doesn't help", async () => {
    const { renderer } = await render({
      channel: channel({ phase: "checking", problem: "prices_check_failed" }),
      actions: actions({
        getCheck: vi.fn(async () => ({
          ...passed,
          priceExample: null,
          canGoLive: false,
          blockers: ["check_failed" as const],
        })),
      }),
    });
    const page = text(renderer.root);
    expect(page).toContain("Your prices couldn't be checked.");
    expect(page).toContain("Price example: needs a fix");
    expect(page).not.toContain("publish");
    expect(buttons(renderer.root)).toEqual(["Back to your channels", "Retry"]);
  });

  it("says when the send runs, and goes back to the cards once the channel is live", async () => {
    const { renderer, props, rerender } = await render({
      channel: channel({ phase: "going_live" }),
    });
    expect(text(renderer.root)).toContain(
      "We're sending your prices and free rooms, then switching Booking.com on.",
    );
    expect(buttons(renderer.root)).toEqual(["Back to your channels"]);
    await rerender({
      channel: channel({
        phase: "live",
        selling: true,
        liveSince: "2026-12-12T10:10:00.000Z",
        connectedAt: null,
        connectRefusal: null,
        connectFailed: null,
        updatedAt: "2026-12-12T10:10:00.000Z",
      }),
    });
    expect(props.onBack).toHaveBeenCalledTimes(1);
  });

  it("names what Booking.com keeps selling from its extranet, and asks to close it there (VAY-2712)", async () => {
    const { renderer } = await render({
      channel: channel({ phase: "ready_to_go_live" }),
      actions: actions({ getMatching: vi.fn(async () => matchingWith(null)) }),
    });
    const page = text(renderer.root);
    expect(page).toContain("Close these in the Booking.com extranet");
    expect(page).toContain(
      "Booking.com keeps selling them with the prices and open nights set in its extranet, not the ones from this PMS. Close them there, so guests can't book them at those prices:",
    );
    // A rate placed on no offer, one with no placement at all, and a room on "Don't sell this room".
    expect(page).toContain("Deluxe Double: Breakfast included and Non-refundable");
    expect(page).toContain("Annex: every rate (“Don't sell this room”)");
    // Above the tick; going live stays possible.
    expect(page.indexOf("Annex: every rate")).toBeLessThan(page.indexOf("I understand"));
    expect(buttons(renderer.root)).toContain("Go live on Booking.com");
  });

  it("shows no extranet note when every rate is mapped, or the matches couldn't be read", async () => {
    const mapped = await render({ channel: channel({ phase: "ready_to_go_live" }) });
    expect(mapped.props.actions.getMatching).toHaveBeenCalledWith("booking_com", expect.anything());
    expect(text(mapped.renderer.root)).not.toContain("Close these in the Booking.com extranet");
    const failed = await render({
      channel: channel({ phase: "ready_to_go_live" }),
      actions: actions({ getMatching: vi.fn(async () => Promise.reject(new Error("offline"))) }),
    });
    expect(failed.props.actions.getMatching).toHaveBeenCalled();
    expect(text(failed.renderer.root)).not.toContain("Close these in the Booking.com extranet");
    expect(buttons(failed.renderer.root)).toContain("Go live on Booking.com");
  });

  it("shows the extranet note only when the saved matches are what the check verified or Channex holds", async () => {
    const left = vi.fn(async () => matchingWith(null));
    // Saved changes on a live channel aren't in Channex yet: the list would name the wrong rates.
    const pending = await render({
      channel: channel({
        phase: "live",
        selling: true,
        liveSince: "2026-12-12T10:10:00.000Z",
        changesPending: true,
      }),
      actions: actions({ getMatching: left }),
    });
    expect(text(pending.renderer.root)).not.toContain("Close these in the Booking.com extranet");
    // Nor under a check that found something.
    const blocked = await render({
      channel: channel({ phase: "matching" }),
      actions: actions({
        getMatching: left,
        getCheck: vi.fn(async () => ({
          ...passed,
          canGoLive: false,
          blockers: ["availability_mismatch" as const],
        })),
      }),
    });
    expect(text(blocked.renderer.root)).not.toContain("Close these in the Booking.com extranet");
    expect(left).not.toHaveBeenCalled();
    // A live channel with nothing pending: what Channex holds.
    const upToDate = await render({
      channel: channel({ phase: "live", selling: true, liveSince: "2026-12-12T10:10:00.000Z" }),
      actions: actions({ getMatching: left }),
    });
    expect(text(upToDate.renderer.root)).toContain("Annex: every rate (“Don't sell this room”)");
  });

  it("lists rooms on Don't sell and rates placed on no offer, in the channel's order", () => {
    expect(extranetRates(matchingWith("offer-2"))).toEqual([
      { externalRoomId: "r1", room: "Deluxe Double", rates: ["Non-refundable"], dontSell: false },
      { externalRoomId: "r2", room: "Annex", rates: "all", dontSell: true },
    ]);
    // An undecided room isn't counted (the check doesn't pass then), nor a room without rates.
    const undecided = matchingWith("offer-2");
    expect(
      extranetRates({
        ...undecided,
        channelRooms: [
          ...undecided.channelRooms,
          { externalRoomId: "r3", name: "Empty", maxGuests: 2, rates: [] },
        ],
        matches: [
          { ...undecided.matches[0]!, decided: false },
          undecided.matches[1]!,
          { ...undecided.matches[1]!, externalRoomId: "r3" },
        ],
      }),
    ).toEqual([{ externalRoomId: "r2", room: "Annex", rates: "all", dontSell: true }]);
  });

  it("leaves out rates Booking.com doesn't sell, and derived rates of a room with a placed rate (VAY-2712)", () => {
    const base = matchingWith("offer-2");
    const withRates = (
      r1: Partial<{ readonly: boolean; closedOnChannel: boolean }>[],
      r2: Partial<{ readonly: boolean; closedOnChannel: boolean }>[],
    ): SelfServeMatching => ({
      ...base,
      channelRooms: [
        {
          ...base.channelRooms[0]!,
          rates: base.channelRooms[0]!.rates.map((rate, i) => ({ ...rate, ...r1[i] })),
        },
        {
          ...base.channelRooms[1]!,
          rates: [
            {
              externalRateId: "std",
              name: "Standard",
              says: base.channelRooms[1]!.rates[0]!.says,
              ...r2[0],
            },
            {
              externalRateId: "wk",
              name: "Weekly",
              says: base.channelRooms[1]!.rates[0]!.says,
              ...r2[1],
            },
          ],
        },
      ],
    });
    // Closed on the channel: left out; a derived rate of a room with a placed rate: left out.
    expect(extranetRates(withRates([{}, {}, { closedOnChannel: true }], [{}, {}]))).toEqual([
      { externalRoomId: "r2", room: "Annex", rates: "all", dontSell: true },
    ]);
    expect(extranetRates(withRates([{}, {}, { readonly: true }], [{}, {}]))).toEqual([
      { externalRoomId: "r2", room: "Annex", rates: "all", dontSell: true },
    ]);
    // "Don't sell": some closed → the rest by name; all closed → not listed; derived rates stay (nothing placed).
    expect(extranetRates(withRates([{}, {}, {}], [{ closedOnChannel: true }, {}]))).toEqual([
      { externalRoomId: "r1", room: "Deluxe Double", rates: ["Non-refundable"], dontSell: false },
      { externalRoomId: "r2", room: "Annex", rates: ["Weekly"], dontSell: true },
    ]);
    expect(
      extranetRates(
        withRates([{}, {}, {}], [{ closedOnChannel: true }, { closedOnChannel: true }]),
      ),
    ).toEqual([
      { externalRoomId: "r1", room: "Deluxe Double", rates: ["Non-refundable"], dontSell: false },
    ]);
    expect(extranetRates(withRates([{}, {}, {}], [{ readonly: true }, {}]))).toEqual([
      { externalRoomId: "r1", room: "Deluxe Double", rates: ["Non-refundable"], dontSell: false },
      { externalRoomId: "r2", room: "Annex", rates: "all", dontSell: true },
    ]);
  });

  it("keeps a derived rate when nothing of its room is placed, whatever the matches hold (VAY-2712)", () => {
    const base = matchingWith(null);
    const room = base.channelRooms[0]!;
    // A matched room with no rate placed: the derived rate follows nothing vayada sends.
    const unplaced: SelfServeMatching = {
      ...base,
      channelRooms: [
        {
          ...room,
          rates: room.rates.map((rate) =>
            rate.externalRateId === "nr" ? { ...rate, readonly: true } : rate,
          ),
        },
      ],
      matches: [
        {
          ...base.matches[0]!,
          rates: base.matches[0]!.rates.map((rate) => ({ ...rate, offerId: null })),
        },
      ],
    };
    expect(extranetRates(unplaced)).toEqual([
      {
        externalRoomId: "r1",
        room: "Deluxe Double",
        rates: ["Flexible", "Breakfast included", "Non-refundable"],
        dontSell: false,
      },
    ]);
    // A "Don't sell" room whose matches still hold a placement: nothing counts as placed.
    const annex = base.channelRooms[1]!;
    const stale: SelfServeMatching = {
      ...base,
      channelRooms: [{ ...annex, rates: annex.rates.map((rate) => ({ ...rate, readonly: true })) }],
      matches: [{ ...base.matches[1]!, rates: [{ externalRateId: "std", offerId: "offer-9" }] }],
    };
    expect(extranetRates(stale)).toEqual([
      { externalRoomId: "r2", room: "Annex", rates: "all", dontSell: true },
    ]);
  });

  it("lets the owner leave a go live that stopped: Check again before its send, Pause after it (VAY-2658)", async () => {
    const LIVE = "2026-12-12T10:10:00.000Z";
    const stopped = { phase: "going_live" as const, problem: "send_failed" as const };
    // Before the open mappings went out (nothing sells): Check again sends every match with "no sales" again, and
    // shows Starting… until the channel reads `checking`.
    const before = channel({ ...stopped, pausable: false });
    const { renderer, props } = await render({ channel: before });
    expect(buttons(renderer.root)).toEqual(["Back to your channels", "Retry", "Check again"]);
    await press(renderer.root, "Check again");
    expect(props.actions.startCheck).toHaveBeenCalledWith("booking_com");
    expect(props.actions.refreshChannels).toHaveBeenCalledTimes(1);
    // A paused channel's go live too: the API's rule is that nothing sells, not that it never did.
    const paused = await render({
      channel: channel({ ...stopped, liveSince: LIVE, pausable: false }),
    });
    expect(buttons(paused.renderer.root)).toContain("Check again");
    // After it Booking.com may sell: Pause, after the owner says so. The stopped go live isn't called running.
    const after = await render({ channel: channel({ ...stopped, pausable: true }) });
    expect(buttons(after.renderer.root)).toEqual([
      "Back to your channels",
      "Retry",
      "Pause selling",
    ]);
    await press(after.renderer.root, "Pause selling");
    expect(text(after.renderer.root)).toContain("Pause selling on Booking.com?");
    expect(text(after.renderer.root)).not.toContain("stops too.");
    await press(after.renderer.root, "Pause selling now");
    expect(after.props.onPause).toHaveBeenCalledTimes(1);
    // Staff see the problem only, either way.
    for (const pausable of [false, true]) {
      const staff = await render({ channel: channel({ ...stopped, pausable }), owner: false });
      expect(buttons(staff.renderer.root)).toEqual(["Back to your channels"]);
    }
    // A channel that sells: Pause as the API allows it, never Check again.
    expect(
      buttons(
        (
          await render({
            channel: channel({ ...stopped, selling: true, liveSince: LIVE, pausable: true }),
          })
        ).renderer.root,
      ),
    ).toEqual(["Back to your channels", "Retry", "Pause selling"]);
    // An answer from before `pausable`: as before, only Retry.
    for (const old of [channel(stopped), channel({ ...stopped, selling: true, liveSince: LIVE })])
      expect(buttons((await render({ channel: old })).renderer.root)).toEqual([
        "Back to your channels",
        "Retry",
      ]);
  });

  it("says when Check again out of a stopped go live didn't work", async () => {
    const stopped = channel({ phase: "going_live", problem: "send_failed", pausable: false });
    const failed = await render({
      channel: stopped,
      actions: actions({ startCheck: vi.fn(async () => Promise.reject(new Error("offline"))) }),
    });
    await press(failed.renderer.root, "Check again");
    expect(text(failed.renderer.root)).toContain("That didn't work.");
    expect(buttons(failed.renderer.root)).toContain("Check again");
    const busy = await render({
      channel: stopped,
      actions: actions({ startCheck: vi.fn(async () => Promise.reject(refused("channel_busy"))) }),
    });
    await press(busy.renderer.root, "Check again");
    expect(text(busy.renderer.root)).toContain("Another step is running for this channel.");
  });

  it("says a live channel is up to date with its last check", async () => {
    const { renderer } = await render({
      channel: channel({ phase: "live", selling: true, liveSince: "2026-12-12T10:10:00.000Z" }),
    });
    expect(text(renderer.root)).toContain("Booking.com is live with these matches.");
    expect(text(renderer.root)).not.toContain("Something changed since this check.");
  });

  it("doesn't call a live channel up to date when its last check found something", async () => {
    const { renderer } = await render({
      channel: channel({ phase: "live", selling: true, liveSince: "2026-12-12T10:10:00.000Z" }),
      actions: actions({
        getCheck: vi.fn(async () => ({
          ...passed,
          availability: {
            ...passed.availability,
            status: "mismatch" as const,
            mismatchedNights: 2,
          },
          canGoLive: false,
          blockers: ["availability_mismatch" as const],
        })),
      }),
    });
    expect(text(renderer.root)).not.toContain("is live with these matches");
    expect(text(renderer.root)).toContain("2 nights in Channex don't show your free rooms.");
  });

  it("names the rooms or the price that keep the channel from going live, and the way out", async () => {
    const blocked = (overrides: Partial<SelfServeGoLiveCheck>) =>
      render({
        channel: channel({ phase: "matching" }),
        actions: actions({
          getCheck: vi.fn(async () => ({ ...passed, canGoLive: false, ...overrides })),
        }),
      });
    const links = (root: ReactTestInstance) =>
      root.findAll((node) => node.type === "a").map((node) => [text(node), node.props.href]);

    const nothing = await blocked({ blockers: ["prices_not_published"] });
    expect(text(nothing.renderer.root)).toContain(
      "Your prices aren't published, or something changed since.",
    );
    expect(links(nothing.renderer.root)).toEqual([["Set prices", "/rooms"]]);

    const rooms = await blocked({
      blockers: ["prices_not_published"],
      roomsWithoutPrice: ["Deluxe Room", "Garden Villa"],
    });
    expect(text(rooms.renderer.root)).toContain(
      "At least one rate of Deluxe Room and Garden Villa has no published price to send.",
    );
    expect(text(rooms.renderer.root)).not.toContain(
      "Your prices aren't published, or something changed since.",
    );

    // Each alone marks the row and keeps Go live away, also when the check sent an example.
    for (const blocker of [
      "prices_not_published",
      "offer_changed",
      "price_below_minimum",
    ] as const) {
      const { renderer } = await blocked({ blockers: [blocker] });
      expect(text(renderer.root), blocker).toContain("Price example: needs a fix");
      expect(buttons(renderer.root), blocker).not.toContain("Go live on Booking.com");
    }

    // Two at once: each is said, and the example isn't shown as if all was well.
    const both = await blocked({
      blockers: ["price_below_minimum", "offer_changed"],
      roomsWithChangedOffer: ["Garden Villa"],
      priceBelowMinimum: {
        roomTypeName: "Deluxe Room",
        date: "2027-05-01",
        adults: 1,
        price: "57500",
        currency: "IDR",
      },
    });
    const said = text(both.renderer.root);
    expect(said).toContain("Garden Villa: the meals, guests or currency changed");
    expect(said).toContain(
      "Deluxe Room, May 1, 2027, for 1 guest: IDR 57,500 on Booking.com. Booking.com accepts no price below about 5 EUR.",
    );
    expect(said).not.toContain("your price");
    expect(links(both.renderer.root).map(([label]) => label)).toEqual([
      "Set prices",
      "Contact the vayada team",
    ]);
  });

  it("never rounds a price on screen that it calls exact", async () => {
    // Forints are priced with two decimals, which Intl drops by itself.
    const { renderer } = await render({
      actions: actions({
        getCheck: vi.fn(async () => ({
          ...passed,
          priceExample: {
            ...passed.priceExample!,
            currency: "HUF",
            channelCurrency: "HUF",
            price: "1005.00",
            channelPrice: "1155.75",
          },
        })),
      }),
    });
    expect(text(renderer.root)).toContain("your price HUF 1,005 → Booking.com HUF 1,155.75 (+15%)");
  });

  it("says when the channel uses another currency, or may", async () => {
    const shown = async (channelCurrency: string | null, overrides = {}) =>
      text(
        (
          await render({
            actions: actions({
              getCheck: vi.fn(async () => ({
                ...passed,
                priceExample: { ...passed.priceExample!, channelCurrency },
                ...overrides,
              })),
            }),
          })
        ).renderer.root,
      );
    expect(await shown("IDR")).not.toContain("convert");
    // An exact price stays exact: only its currency changes on the way.
    expect(await shown("EUR")).toContain(
      "Booking.com IDR 1,840,000 (+15%) Booking.com gets it converted to EUR.",
    );
    expect(await shown(null)).toContain(
      "If your Booking.com account uses another currency, the price is converted.",
    );
    // No exchange rate to compare with: the owner is asked, and can still go live.
    const unchecked = await shown("IDR", {
      lowestPriceUnchecked: {
        roomTypeName: "Garden Villa",
        date: "2027-05-01",
        adults: 1,
        price: "57500",
        currency: "IDR",
      },
    });
    expect(unchecked).toContain(
      "Your lowest price on Booking.com is IDR 57,500 (Garden Villa, May 1, 2027, for 1 guest). We couldn't compare it",
    );
    expect(unchecked).toContain("Go live on Booking.com");
    expect(unchecked).toContain("for 2 guests: your price");
  });

  it("says about for a price Channex may round differently, and how many guests it's for", async () => {
    const check = {
      ...passed,
      priceExample: {
        ...passed.priceExample!,
        adults: 1,
        channelPrice: "1938720",
        channelPriceExact: false,
        markupPercent: "21.17",
      },
    };
    const shown = await render({ actions: actions({ getCheck: vi.fn(async () => check) }) });
    expect(text(shown.renderer.root)).toContain(
      "Deluxe Room, March 1, 2027, for 1 guest: your price IDR 1,600,000 → Booking.com about IDR 1,938,720 (+21.17%)",
    );
    i18n.lang = "de";
    const de = await render({ actions: actions({ getCheck: vi.fn(async () => check) }) });
    expect(text(de.renderer.root)).toContain(", für 1 Gast: Ihr Preis ");
    expect(text(de.renderer.root)).toContain(" → Booking.com ca. ");
  });

  it("shows a price it can't format as the API sent it, instead of failing", async () => {
    const { renderer } = await render({
      actions: actions({
        getCheck: vi.fn(async () => ({
          ...passed,
          priceExample: { ...passed.priceExample!, currency: "??", date: "not-a-date" },
        })),
      }),
    });
    expect(text(renderer.root)).toContain(
      "Deluxe Room, not-a-date, for 2 guests: your price ?? 1600000",
    );
    const odd = await render({
      actions: actions({
        getCheck: vi.fn(async () => ({
          ...passed,
          priceExample: { ...passed.priceExample!, price: "n/a" },
        })),
      }),
    });
    expect(text(odd.renderer.root)).toContain("your price IDR n/a");
  });

  it("says a pause ended the check, and offers Check again once the channel is paused", async () => {
    const stopped: SelfServeGoLiveCheck = {
      ...passed,
      bookings: { status: "ok", imported: 3, notPlaced: [] },
      availability: { ...passed.availability, status: "pending", nights: { done: 0, total: 1460 } },
      priceExample: null,
      canGoLive: false,
      blockers: ["check_stopped"],
    };
    const { renderer, rerender } = await render({
      channel: channel({ phase: "pausing", selling: true, liveSince: "2026-12-12T10:10:00.000Z" }),
      actions: actions({ getCheck: vi.fn(async () => stopped) }),
    });
    // While Channex confirms the pause, nothing can start.
    expect(text(renderer.root)).toContain("Closing Booking.com for new bookings.");
    expect(buttons(renderer.root)).toEqual(["Back to your channels"]);
    await rerender({
      channel: channel({
        phase: "paused",
        selling: false,
        liveSince: "2026-12-12T10:10:00.000Z",
        connectedAt: null,
        connectRefusal: null,
        connectFailed: null,
        updatedAt: "2026-12-12T10:12:00.000Z",
      }),
    });
    const page = text(renderer.root);
    expect(page).toContain(
      "This check stopped when selling on Booking.com was paused. Check again before you go live.",
    );
    expect(page).toContain("Price example: not checked yet");
    expect(page).not.toContain("No price example");
    expect(buttons(renderer.root)).toEqual([
      "Back to your channels",
      "Check again",
      "Change matches",
    ]);
  });

  it("gives no verdict on a finished check until the channel has moved on", async () => {
    const { renderer, rerender } = await render({ channel: channel({ phase: "checking" }) });
    expect(text(renderer.root)).toContain("Checking… This usually takes a few minutes.");
    expect(text(renderer.root)).not.toContain("Something changed since this check");
    expect(buttons(renderer.root)).toEqual(["Back to your channels"]);
    await rerender({
      channel: channel({ phase: "ready_to_go_live", updatedAt: "2026-12-12T10:05:00.000Z" }),
    });
    expect(buttons(renderer.root)).toContain("Go live on Booking.com");
  });

  it("follows a check started on a paused channel before the channel read catches up", async () => {
    vi.useFakeTimers();
    const getCheck = vi.fn<GoLiveActions["getCheck"]>(async () => ({
      ...passed,
      status: "running" as const,
      finishedAt: null,
    }));
    const { renderer } = await render({
      channel: channel({ phase: "paused", liveSince: "2026-12-12T10:10:00.000Z" }),
      actions: actions({ getCheck }),
    });
    expect(text(renderer.root)).toContain("Checking…");
    expect(buttons(renderer.root)).toEqual(["Back to your channels"]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(8_500);
    });
    expect(getCheck.mock.calls.length).toBeGreaterThan(1);
  });

  it("stops following a check that a pause ended", async () => {
    vi.useFakeTimers();
    const getCheck = vi.fn<GoLiveActions["getCheck"]>(async () => ({
      ...passed,
      status: "running" as const,
      finishedAt: null,
    }));
    await render({
      channel: channel({ phase: "pausing", selling: true, liveSince: "2026-12-12T10:10:00.000Z" }),
      actions: actions({ getCheck }),
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });
    expect(getCheck).toHaveBeenCalledTimes(1);
  });

  it("shows staff the last check, read-only", async () => {
    const { renderer } = await render({ owner: false });
    const page = text(renderer.root);
    expect(page).toContain("Only the account owner can run the check and go live.");
    expect(page).toContain("Ask the account owner to check and go live.");
    expect(buttons(renderer.root)).toEqual(["Back to your channels"]);
    expect(checkbox(renderer.root)).toHaveLength(0);
  });

  it("says when the check can't be read, and tries again", async () => {
    const getCheck = vi.fn<GoLiveActions["getCheck"]>(async () => {
      throw new Error("offline");
    });
    const { renderer } = await render({ actions: actions({ getCheck }) });
    expect(text(renderer.root)).toContain("The check couldn't be read just now.");
    getCheck.mockResolvedValue(passed);
    await press(renderer.root, "Try again");
    expect(text(renderer.root)).toContain("12 upcoming bookings came in.");
  });

  it("reads in German", async () => {
    i18n.lang = "de";
    const { renderer } = await render();
    const page = text(renderer.root);
    expect(page).toContain("Booking.com: Prüfung vor dem Livegang");
    expect(page).toContain("12 kommende Buchungen wurden übernommen.");
    expect(page).toContain(
      "Ich verstehe, dass die aktuellen Preise und offenen Nächte dieser Zimmer bei Booking.com durch die aus diesem PMS ersetzt werden.",
    );
    expect(buttons(renderer.root)).toContain("Auf Booking.com live gehen");
  });
});
