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
import type { SelfServeChannel, SelfServeGoLiveCheck } from "@/services/channelManager/selfServe";

import en from "../../messages/en.json";
import { GoLive, type GoLiveActions } from "./SelfServeGoLive";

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

const refused = (code: string, status = 409) => new ApiErrorResponse(status, { code } as never);

function actions(overrides: Partial<GoLiveActions> = {}): GoLiveActions {
  return {
    getCheck: vi.fn(async () => passed),
    startCheck: vi.fn(async () => ({ ...passed, checkId: "check-2", status: "running" as const })),
    goLive: vi.fn(async () => undefined),
    refreshChannels: vi.fn(async () => undefined),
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
      "Deluxe Room, March 1, 2027: your price IDR 1,600,000 → Booking.com IDR 1,840,000 (+15%)",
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

  it("shows a price it can't format as the API sent it, instead of failing", async () => {
    const { renderer } = await render({
      actions: actions({
        getCheck: vi.fn(async () => ({
          ...passed,
          priceExample: { ...passed.priceExample!, currency: "??", date: "not-a-date" },
        })),
      }),
    });
    expect(text(renderer.root)).toContain("Deluxe Room, not-a-date: your price ?? 1600000");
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
