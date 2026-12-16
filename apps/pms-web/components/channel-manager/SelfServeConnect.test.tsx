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

import { ApiErrorResponse } from "@/services/api/client";
import type {
  SelfServeChannel,
  SelfServeChannelProblem,
  SelfServeSetup,
} from "@/services/channelManager/selfServe";

import de from "../../messages/de.json";
import en from "../../messages/en.json";
import { channelErrorKey, type ChannelActions } from "./SelfServeConnect";
import { SelfServeScreens, type AvailableReadiness } from "./SelfServeScreens";

const K = "channelManager.selfServe";
const words = en as Record<string, string>;
const wordsDe = de as Record<string, string>;

const ready: AvailableReadiness = {
  available: true,
  owner: true,
  canStart: false,
  refusal: null,
  ready: true,
  checks: {
    rooms: { ok: true, roomTypes: 4, rooms: 11, withoutRooms: [] },
    prices: { ok: true, gaps: [], withoutPrice: [], unsupported: [], unsupportedRooms: [] },
    calendar: { ok: true, through: "2027-12-12", problem: null },
    timeZoneAndCurrency: { ok: true, timeZone: "Asia/Makassar", currency: "IDR", problem: null },
  },
};

const done: SelfServeSetup = {
  propertyId: "property-1",
  step: "ready",
  status: "done",
  failureCode: null,
  attempt: 1,
  stepStartedAt: "2026-12-12T10:00:00.000Z",
  salesOpenedAt: "2026-12-12T10:00:10.000Z",
  createdAt: "2026-12-12T09:58:00.000Z",
  updatedAt: "2026-12-12T10:01:00.000Z",
  progress: {},
};

const channel = (overrides: Partial<SelfServeChannel> = {}): SelfServeChannel => ({
  ota: "booking_com",
  phase: "not_connected",
  otaPropertyId: null,
  otaPropertyName: null,
  rooms: { onChannel: 0, matched: 0, notSold: 0 },
  markupPercent: "0",
  changesPending: false,
  problem: null,
  selling: false,
  liveSince: null,
  connectedAt: null,
  connectRefusal: null,
  connectFailed: null,
  updatedAt: "2026-12-12T10:01:00.000Z",
  ...overrides,
});
const airbnb = (overrides: Partial<SelfServeChannel> = {}) =>
  channel({ ota: "airbnb", ...overrides });

const refused = (code: string, status = 409) => new ApiErrorResponse(status, { code } as never);

function actions(overrides: Partial<ChannelActions> = {}): ChannelActions {
  return {
    checkBookingCom: vi.fn(async () => ({
      hotelId: "7742783",
      hotelName: null,
      roomNames: ["Deluxe Double Room", "Garden Villa"],
      rooms: 3,
      rates: 5,
    })),
    connectBookingCom: vi.fn(async () => undefined),
    signInAirbnb: vi.fn(async () => ({
      url: "https://www.airbnb.com/oauth2/auth?attempt=1",
      expiresAt: new Date(Date.now() + 2 * 3_600_000).toISOString(),
    })),
    retry: vi.fn(async () => undefined),
    getMatching: vi.fn(async () => {
      throw new Error("not read on screen 3");
    }),
    refreshMatching: vi.fn(async () => {
      throw new Error("not used");
    }),
    saveMatching: vi.fn(async () => {
      throw new Error("not saved on screen 3");
    }),
    getCheck: vi.fn(async () => null),
    startCheck: vi.fn(async () => {
      throw new Error("not started on screen 3");
    }),
    goLive: vi.fn(async () => undefined),
    refreshChannels: vi.fn(async () => undefined),
    pause: vi.fn(async () => undefined),
    remove: vi.fn(async () => undefined),
    ...overrides,
  };
}

// Renders like the page does (Next.js): what changes together shows together.
const LIKE_THE_PAGE = { unstable_isConcurrent: true } as never;

function render(
  channels: readonly SelfServeChannel[],
  channelActions = actions(),
  owner = true,
): ReactTestRenderer {
  let renderer!: ReactTestRenderer;
  act(() => {
    renderer = create(
      <SelfServeScreens
        readiness={{ ...ready, owner }}
        setup={done}
        channels={{ owner, channels }}
        channelActions={channelActions}
      />,
      LIKE_THE_PAGE,
    );
  });
  return renderer;
}

const text = (node: ReactTestInstance | string): string =>
  typeof node === "string" ? node : node.children.map(text).join("");
const card = (renderer: ReactTestRenderer, name: string) =>
  renderer.root.find((node) => node.type === "section" && node.props["aria-label"] === name);
const button = (root: ReactTestInstance, label: string) =>
  root.find((node) => node.type === "button" && text(node).includes(label));
const buttons = (root: ReactTestInstance) => root.findAllByType("button").map(text);
const press = async (root: ReactTestInstance, label: string) => {
  await act(async () => {
    button(root, label).props.onClick();
  });
};

let opened: { opener: unknown; location: { href: string }; close: ReturnType<typeof vi.fn> };
beforeEach(() => {
  opened = { opener: "page", location: { href: "" }, close: vi.fn() };
  vi.stubGlobal("window", { open: vi.fn(() => opened) });
});
afterEach(() => {
  i18n.lang = "en";
  vi.unstubAllGlobals();
});

describe("Self-serve screen 3: connect a channel (VAY-2659)", () => {
  it("shows the screen once the set-up is done and the channels answer", () => {
    const renderer = render([channel(), airbnb()]);
    const root = renderer.root;
    expect(text(root)).toContain("3 of 5 · Connect");
    expect(text(root)).toContain("Connect your channels");
    expect(text(card(renderer, "Booking.com"))).toContain("Not connected");
    expect(text(card(renderer, "Airbnb"))).toContain("Not connected");
    expect(text(root)).toContain("Switching to vayada ends your old channel manager's connection");
    // Not screen 2's "done".
    expect(text(root)).not.toContain("Setting up your rooms in Channex");
  });

  it("checks a Booking.com hotel ID first, then connects it", async () => {
    const channelActions = actions();
    const renderer = render([channel(), airbnb()], channelActions);
    const booking = card(renderer, "Booking.com");
    expect(button(booking, "Check connection").props.disabled).toBe(true);
    act(() => {
      booking.findByType("input").props.onChange({ target: { value: " 7742783 " } });
    });
    await act(async () => {
      booking.findByType("form").props.onSubmit({ preventDefault: () => undefined });
    });
    expect(channelActions.checkBookingCom).toHaveBeenCalledWith("7742783");
    expect(text(booking)).toContain(
      "Found “7742783” on Booking.com. It sells 3 rooms with 5 rates.",
    );
    expect(channelActions.connectBookingCom).not.toHaveBeenCalled();

    await press(booking, "Connect Booking.com");
    expect(channelActions.connectBookingCom).toHaveBeenCalledWith("7742783");
  });

  it("words a refused check plainly and forgets a found hotel once the ID changes", async () => {
    const channelActions = actions({
      checkBookingCom: vi
        .fn()
        .mockRejectedValueOnce(refused("provider_not_selected"))
        .mockResolvedValue({
          hotelId: "1",
          hotelName: null,
          roomNames: ["Single"],
          rooms: 1,
          rates: 1,
        }),
    });
    const renderer = render([channel(), airbnb()], channelActions);
    const booking = card(renderer, "Booking.com");
    act(() => booking.findByType("input").props.onChange({ target: { value: "1" } }));
    await act(async () => {
      booking.findByType("form").props.onSubmit({ preventDefault: () => undefined });
    });
    expect(text(booking)).toContain(
      "Check the hotel ID, and that Channex is chosen as your connectivity provider",
    );
    await act(async () => {
      booking.findByType("form").props.onSubmit({ preventDefault: () => undefined });
    });
    expect(text(booking)).toContain("It sells 1 room with 1 rate.");
    act(() => booking.findByType("input").props.onChange({ target: { value: "12" } }));
    expect(text(booking)).not.toContain("Found");
  });

  it("opens Airbnb's sign-in in a tab that can't reach back, and waits for it", async () => {
    const channelActions = actions();
    const renderer = render([channel(), airbnb()], channelActions);
    await press(card(renderer, "Airbnb"), "Sign in with Airbnb");
    expect(window.open).toHaveBeenCalledWith("", "_blank");
    expect(opened.opener).toBeNull();
    expect(opened.location.href).toBe("https://www.airbnb.com/oauth2/auth?attempt=1");

    // The page reads the channel again: Airbnb is connecting until the owner comes back.
    act(() => {
      renderer.update(
        <SelfServeScreens
          readiness={ready}
          setup={done}
          channels={{ owner: true, channels: [channel(), airbnb({ phase: "connecting" })] }}
          channelActions={channelActions}
        />,
      );
    });
    const waiting = card(renderer, "Airbnb");
    expect(text(waiting)).toContain("Connecting…");
    expect(text(waiting)).toContain("Waiting for Airbnb. Finish signing in in the other tab.");
    const link = waiting.find((node) => node.type === "a");
    expect(link.props.href).toBe("https://www.airbnb.com/oauth2/auth?attempt=1");
    expect(link.props.rel).toBe("noopener noreferrer");
    expect(button(waiting, "Sign in again")).toBeTruthy();
  });

  it("closes the empty tab and says why when the sign-in can't start", async () => {
    const renderer = render(
      [channel(), airbnb()],
      actions({ signInAirbnb: vi.fn().mockRejectedValue(refused("channex_unavailable", 503)) }),
    );
    await press(card(renderer, "Airbnb"), "Sign in with Airbnb");
    expect(opened.close).toHaveBeenCalled();
    expect(text(card(renderer, "Airbnb"))).toContain(
      "Channex couldn't be reached just now, so nothing changed.",
    );
  });

  it("shows what's connected, and that matching comes next", () => {
    const renderer = render([
      channel({
        phase: "matching",
        otaPropertyId: "7742783",
        otaPropertyName: "Hotel Sunbird Ubud",
        rooms: { onChannel: 3, matched: 0, notSold: 0 },
      }),
      airbnb({
        phase: "matching",
        otaPropertyName: "Sunbird Villas",
        rooms: { onChannel: 1, matched: 0, notSold: 0 },
      }),
    ]);
    const booking = card(renderer, "Booking.com");
    expect(text(booking)).toContain("Connected");
    expect(text(booking)).toContain("Hotel ID 7742783 · 3 rooms");
    expect(button(booking, "Match rooms")).toBeTruthy();
    expect(booking.findAllByType("input")).toHaveLength(0);
    expect(text(card(renderer, "Airbnb"))).toContain("Sunbird Villas · 1 listing");
  });

  it("lets the owner retry the channel step that stopped", async () => {
    const channelActions = actions({
      retry: vi.fn().mockRejectedValueOnce(refused("channel_busy")).mockResolvedValue(undefined),
    });
    const renderer = render(
      [channel({ phase: "connecting", problem: "channel_create_failed" }), airbnb()],
      channelActions,
    );
    const booking = card(renderer, "Booking.com");
    expect(text(booking)).toContain("Channex couldn't create the channel.");
    await press(booking, "Retry");
    expect(channelActions.retry).toHaveBeenCalledWith("booking_com");
    expect(text(booking)).toContain("Another step is running for this channel.");
  });

  it("shows staff where each channel stands, with nothing to press", () => {
    const renderer = render(
      [
        channel({ phase: "connecting", problem: "listings_read_failed" }),
        airbnb({ phase: "connecting" }),
      ],
      actions(),
      false,
    );
    const root = renderer.root;
    expect(text(root)).toContain("Only the account owner can connect channels.");
    expect(text(root)).toContain("The rooms couldn't be read from the channel.");
    expect(text(root)).toContain("Ask the account owner to press Retry.");
    expect(root.findAllByType("button")).toHaveLength(0);
    expect(root.findAllByType("input")).toHaveLength(0);
    expect(text(root)).not.toContain("Switching to vayada");
  });

  it("reads in German", () => {
    i18n.lang = "de";
    const renderer = render([
      channel({ problem: "step_timed_out", phase: "connecting" }),
      airbnb({ problem: "bookings_import_failed", phase: "matching" }),
    ]);
    const all = text(renderer.root);
    expect(all).toContain("Verbinden Sie Ihre Kanäle");
    expect(all).toContain("Dieser Schritt hat zu lange gedauert.");
    expect(all).toContain("Die Buchungen des Kanals konnten nicht importiert werden.");
    expect(all).not.toContain("channelManager.");
  });

  it("keeps screen 2's done while the channel routes aren't there", () => {
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(
        <SelfServeScreens
          readiness={ready}
          setup={done}
          channels={null}
          channelActions={actions()}
        />,
      );
    });
    expect(text(renderer.root)).not.toContain("Connect your channels");
    expect(text(renderer.root)).toContain("Your rooms are ready in Channex");
  });

  it("words every stopped channel step in English and German", () => {
    // Typed against the contract: a new problem code fails the type check until it's listed here.
    const problems: Record<SelfServeChannelProblem, true> = {
      channel_create_failed: true,
      listings_read_failed: true,
      matches_write_failed: true,
      bookings_import_failed: true,
      availability_check_failed: true,
      prices_check_failed: true,
      send_failed: true,
      activation_failed: true,
      pause_failed: true,
      step_timed_out: true,
    };
    for (const lang of ["en", "de"] as const) {
      i18n.lang = lang;
      for (const problem of Object.keys(problems) as SelfServeChannelProblem[]) {
        const all = text(render([channel({ phase: "connecting", problem }), airbnb()]).root);
        expect(all).not.toContain("channelManager.");
        expect(all).not.toContain(lang === "en" ? "Something went wrong" : "etwas schiefgelaufen");
        expect(all).toContain(
          lang === "en" ? "This step stopped" : "Dieser Schritt wurde angehalten",
        );
      }
    }
  });

  it("says the browser blocked the tab, and gives the link", async () => {
    vi.stubGlobal("window", { open: vi.fn(() => null) });
    const channelActions = actions();
    const renderer = render([channel(), airbnb()], channelActions);
    await press(card(renderer, "Airbnb"), "Sign in with Airbnb");
    act(() => {
      renderer.update(
        <SelfServeScreens
          readiness={ready}
          setup={done}
          channels={{ owner: true, channels: [channel(), airbnb({ phase: "connecting" })] }}
          channelActions={channelActions}
        />,
      );
    });
    const waiting = card(renderer, "Airbnb");
    expect(text(waiting)).toContain("Your browser didn't open a new tab.");
    expect(waiting.find((node) => node.type === "a").props.href).toBe(
      "https://www.airbnb.com/oauth2/auth?attempt=1",
    );
  });

  const connected = (overrides: Partial<SelfServeChannel> = {}) =>
    channel({
      phase: "matching",
      otaPropertyId: "7742783",
      rooms: { onChannel: 3, matched: 3, notSold: 0 },
      ...overrides,
    });

  it("opens the check once every room is decided, and only then", () => {
    const renderer = render([
      connected({ rooms: { onChannel: 3, matched: 2, notSold: 1 } }),
      airbnb({ phase: "matching", rooms: { onChannel: 2, matched: 1, notSold: 0 } }),
    ]);
    expect(buttons(card(renderer, "Booking.com"))).toEqual(["Check and go live", "Match rooms"]);
    expect(buttons(card(renderer, "Airbnb"))).toEqual(["Match rooms"]);
  });

  it("says where a channel stands on the way to live, with the check open", () => {
    for (const [phase, chip, chips] of [
      ["checking", "Checking…", ["Check and go live"]],
      ["ready_to_go_live", "Ready to go live", ["Check and go live", "Change matches"]],
      ["going_live", "Going live…", ["Check and go live"]],
    ] as const) {
      const renderer = render([connected({ phase })]);
      const booking = card(renderer, "Booking.com");
      expect(text(booking)).toContain(chip);
      // While a check or the send runs, a save would be refused: no Change matches for the owner.
      expect(buttons(booking)).toEqual(chips);
      // Staff may still look.
      const staff = render([connected({ phase })], actions(), false);
      expect(buttons(card(staff, "Booking.com"))).toContain("See the matches");
    }
  });

  it("shows a selling channel as live, with its markup and Pause, and no check to run", () => {
    const renderer = render([
      connected({
        phase: "live",
        selling: true,
        liveSince: "2026-12-12T11:00:00.000Z",
        connectedAt: null,
        connectRefusal: null,
        connectFailed: null,
        markupPercent: "15",
      }),
    ]);
    const booking = card(renderer, "Booking.com");
    expect(text(booking)).toContain("Live");
    expect(text(booking)).toContain("Hotel ID 7742783");
    expect(text(booking)).toContain("Your price + 15 %");
    expect(buttons(booking)).toEqual(["Change matches", "Pause selling"]);
  });

  it("keeps a live channel 'Live' while its changes are checked, and says so", () => {
    const renderer = render([
      connected({ phase: "checking", selling: true, liveSince: "2026-12-12T11:00:00.000Z" }),
    ]);
    const booking = card(renderer, "Booking.com");
    expect(text(booking)).toContain("Live");
    expect(text(booking)).not.toContain("Checking…");
    expect(text(booking)).toContain(
      "Your changes are being checked. The channel keeps selling meanwhile.",
    );
    expect(buttons(booking)).toEqual(["Check and go live", "Pause selling"]);
    // An answer from before `pausable`: no Pause while the send runs, as before.
    const sending = render([
      connected({ phase: "going_live", selling: true, liveSince: "2026-12-12T11:00:00.000Z" }),
    ]);
    expect(buttons(card(sending, "Booking.com"))).not.toContain("Pause selling");
    // Saved changes that aren't live yet open the check.
    const pending = render([
      connected({
        phase: "live",
        selling: true,
        liveSince: "2026-12-12T11:00:00.000Z",
        connectedAt: null,
        connectRefusal: null,
        connectFailed: null,
        changesPending: true,
      }),
    ]);
    expect(text(card(pending, "Booking.com"))).toContain("Saved changes aren't live yet.");
    expect(buttons(card(pending, "Booking.com"))).toContain("Check and go live");
  });

  it("pauses only after the owner says so, and can keep selling instead", async () => {
    const pause = vi.fn(async () => undefined);
    const renderer = render(
      [connected({ phase: "live", selling: true, liveSince: "2026-12-12T11:00:00.000Z" })],
      actions({ pause }),
    );
    const booking = card(renderer, "Booking.com");
    await press(booking, "Pause selling");
    expect(text(booking)).toContain(
      "Pause selling on Booking.com? It stops selling these rooms. Bookings already made keep arriving",
    );
    await press(booking, "Keep selling");
    expect(pause).not.toHaveBeenCalled();
    expect(text(booking)).not.toContain("Pause selling on Booking.com?");
    await press(booking, "Pause selling");
    await press(booking, "Pause selling now");
    expect(pause).toHaveBeenCalledWith("booking_com");
  });

  it("says that pausing also stops a running check", async () => {
    const renderer = render([
      connected({ phase: "checking", selling: true, liveSince: "2026-12-12T11:00:00.000Z" }),
    ]);
    const booking = card(renderer, "Booking.com");
    await press(booking, "Pause selling");
    expect(text(booking)).toContain("The check that's running stops too.");
  });

  it("offers Pause as the API's pausable says: also a go live whose open mappings went out (#4634)", async () => {
    const pause = vi.fn(async () => undefined);
    const LIVE = "2026-12-12T11:00:00.000Z";
    const offered = (one: SelfServeChannel) =>
      buttons(card(render([one]), "Booking.com")).includes("Pause selling");
    // A first go live past its send: Booking.com may sell before Channex shows it.
    const first = render(
      [connected({ phase: "going_live", selling: false, pausable: true })],
      actions({ pause }),
    );
    const booking = card(first, "Booking.com");
    await press(booking, "Pause selling");
    expect(text(booking)).toContain("Going live stops too.");
    await press(booking, "Pause selling now");
    expect(pause).toHaveBeenCalledWith("booking_com");
    // Before that send there's nothing to pause.
    expect(offered(connected({ phase: "going_live", selling: false, pausable: false }))).toBe(
      false,
    );
    // A channel that sells: the pause overtakes the send of its changes, and says so.
    const sending = render([
      connected({ phase: "going_live", selling: true, liveSince: LIVE, pausable: true }),
    ]);
    await press(card(sending, "Booking.com"), "Pause selling");
    expect(text(card(sending, "Booking.com"))).toContain("Sending your changes stops too.");
    expect(text(card(sending, "Booking.com"))).not.toContain("Going live stops too.");
    // The API says no.
    expect(
      offered(connected({ phase: "live", selling: true, liveSince: LIVE, pausable: false })),
    ).toBe(false);
  });

  it("leads out of a go live that stopped: screen 5 before its send, Pause after it (#4634)", async () => {
    const stopped = { phase: "going_live" as const, problem: "send_failed" as const };
    // Before the send nothing sells: the card's Retry, and screen 5 for "Check again".
    const before = render([connected({ ...stopped, pausable: false })]);
    expect(buttons(card(before, "Booking.com"))).toEqual(["Check and go live", "Retry"]);
    await press(card(before, "Booking.com"), "Check and go live");
    expect(buttons(before.root)).toContain("Check again");
    // After it: Pause, whose question doesn't call the stopped go live running.
    const after = render([connected({ ...stopped, pausable: true })]);
    expect(buttons(card(after, "Booking.com"))).toEqual(["Pause selling", "Retry"]);
    await press(card(after, "Booking.com"), "Pause selling");
    expect(text(card(after, "Booking.com"))).toContain("Pause selling on Booking.com?");
    expect(text(card(after, "Booking.com"))).not.toContain("stops too.");
    // Staff see the problem only; an answer from before `pausable` stays as it was.
    expect(
      buttons(
        card(render([connected({ ...stopped, pausable: false })], actions(), false), "Booking.com"),
      ),
    ).toEqual([]);
    expect(buttons(card(render([connected(stopped)]), "Booking.com"))).toEqual(["Retry"]);
  });

  it("says why a pause was refused", async () => {
    const renderer = render(
      [connected({ phase: "live", selling: true, liveSince: "2026-12-12T11:00:00.000Z" })],
      actions({
        pause: vi.fn(async () => {
          throw refused("channel_busy");
        }),
      }),
    );
    const booking = card(renderer, "Booking.com");
    await press(booking, "Pause selling");
    await press(booking, "Pause selling now");
    expect(text(booking)).toContain("Another step is running for this channel.");
  });

  it("keeps a refused pause's reason when the channel moved on meanwhile", async () => {
    const live = connected({ phase: "live", selling: true, liveSince: "2026-12-12T11:00:00.000Z" });
    let renderer!: ReactTestRenderer;
    const channelActions = actions({
      // As the page does: the channels are read again (now going live) before the refusal arrives.
      pause: vi.fn(async () => {
        act(() => {
          renderer.update(
            <SelfServeScreens
              readiness={ready}
              setup={done}
              channels={{ owner: true, channels: [{ ...live, phase: "going_live" }] }}
              channelActions={channelActions}
            />,
          );
        });
        throw refused("channel_busy");
      }),
    });
    renderer = render([live], channelActions);
    const booking = card(renderer, "Booking.com");
    await press(booking, "Pause selling");
    await press(booking, "Pause selling now");
    expect(text(card(renderer, "Booking.com"))).toContain(
      "Another step is running for this channel.",
    );
    expect(buttons(card(renderer, "Booking.com"))).not.toContain("Pause selling");
  });

  it("asks before pausing a channel that waits to go live, without claiming a check runs", async () => {
    const renderer = render([
      connected({
        phase: "ready_to_go_live",
        selling: true,
        liveSince: "2026-12-12T11:00:00.000Z",
        connectedAt: null,
        connectRefusal: null,
        connectFailed: null,
      }),
    ]);
    const booking = card(renderer, "Booking.com");
    await press(booking, "Pause selling");
    expect(text(booking)).toContain("Pause selling on Booking.com?");
    expect(text(booking)).not.toContain("The check that's running stops too.");
  });

  it("lets a stopped step speak for a selling channel, without the changes note", () => {
    const renderer = render([
      connected({
        phase: "checking",
        problem: "availability_check_failed",
        selling: true,
        liveSince: "2026-12-12T11:00:00.000Z",
        connectedAt: null,
        connectRefusal: null,
        connectFailed: null,
      }),
    ]);
    const booking = text(card(renderer, "Booking.com"));
    expect(booking).not.toContain("Your changes are being checked");
    expect(booking).toContain("This step stopped");
  });

  it("shows a pause on its way, a failed pause with Retry, and a paused channel", () => {
    const pausing = render([
      connected({ phase: "pausing", selling: true, liveSince: "2026-12-12T11:00:00.000Z" }),
    ]);
    const booking = card(pausing, "Booking.com");
    expect(text(booking)).toContain("Pausing…");
    expect(text(booking)).toContain("It keeps selling until Channex confirms.");
    expect(buttons(booking)).toEqual([]);
    const failed = render([
      connected({
        phase: "pausing",
        selling: true,
        problem: "pause_failed",
        liveSince: "2026-12-12T11:00:00.000Z",
      }),
    ]);
    expect(text(card(failed, "Booking.com"))).toContain("The channel couldn't be paused.");
    expect(buttons(card(failed, "Booking.com"))).toEqual(["Retry"]);
    const paused = render([connected({ phase: "paused", liveSince: "2026-12-12T11:00:00.000Z" })]);
    const card3 = card(paused, "Booking.com");
    expect(text(card3)).toContain("Paused");
    expect(text(card3)).toContain("Booking.com doesn't sell these rooms now.");
    // No Resume: it sells again through the check.
    expect(buttons(card3)).toEqual(["Check and go live", "Change matches"]);
  });

  it("shows staff a live channel without Pause", () => {
    const renderer = render(
      [
        connected({ phase: "live", selling: true, liveSince: "2026-12-12T11:00:00.000Z" }),
        airbnb({ phase: "ready_to_go_live", rooms: { onChannel: 2, matched: 2, notSold: 0 } }),
      ],
      actions(),
      false,
    );
    expect(buttons(card(renderer, "Booking.com"))).toEqual(["See the matches"]);
    expect(buttons(card(renderer, "Airbnb"))).toEqual(["See the check", "See the matches"]);
  });

  it("opens the check from a card and comes back to it", async () => {
    const getCheck = vi.fn(async () => null);
    const renderer = render([connected()], actions({ getCheck }));
    await press(card(renderer, "Booking.com"), "Check and go live");
    expect(text(renderer.root)).toContain("Booking.com: check before going live");
    expect(getCheck).toHaveBeenCalledWith("booking_com", expect.anything());
    await press(renderer.root, "Back to your channels");
    expect(text(card(renderer, "Booking.com"))).toContain("Check and go live");
  });

  it("names every new state in German", () => {
    i18n.lang = "de";
    const renderer = render([
      connected({ phase: "live", selling: true, liveSince: "2026-12-12T11:00:00.000Z" }),
      airbnb({
        phase: "paused",
        liveSince: "2026-12-12T11:00:00.000Z",
        rooms: { onChannel: 2, matched: 2, notSold: 0 },
      }),
    ]);
    expect(buttons(card(renderer, "Booking.com"))).toEqual([
      "Zuordnungen ändern",
      "Verkauf pausieren",
    ]);
    expect(text(card(renderer, "Airbnb"))).toContain("Pausiert");
    expect(buttons(card(renderer, "Airbnb"))).toEqual([
      "Prüfen und live gehen",
      "Zuordnungen ändern",
    ]);
  });
});

describe("Self-serve: removing a connection that never went live (VAY-2657)", () => {
  const connectedAt = "2026-12-12T10:00:30.000Z";
  const wrong = (overrides: Partial<SelfServeChannel> = {}) =>
    channel({
      phase: "matching",
      otaPropertyId: "7742783",
      rooms: { onChannel: 3, matched: 1, notSold: 0 },
      connectedAt,
      ...overrides,
    });
  const screen = (channels: readonly SelfServeChannel[], channelActions: ChannelActions) => (
    <SelfServeScreens
      readiness={ready}
      setup={done}
      channels={{ owner: true, channels }}
      channelActions={channelActions}
    />
  );

  it("offers it to the owner only, and only before the channel ever went live", () => {
    const offered = (one: SelfServeChannel, owner = true) =>
      buttons(card(render([one], actions(), owner), "Booking.com")).includes(
        "Remove this connection",
      );
    expect(offered(wrong())).toBe(true);
    expect(offered(wrong({ phase: "ready_to_go_live" }))).toBe(true);
    // Stuck while connecting: this is the way out.
    expect(offered(wrong({ phase: "connecting", problem: "channel_create_failed" }))).toBe(true);
    // Its go-live check stopped with a problem: Retry would stop the same way.
    expect(offered(wrong({ phase: "checking", problem: "listings_read_failed" }))).toBe(true);
    expect(offered(wrong(), false)).toBe(false);
    for (const overrides of [
      { liveSince: "2026-12-12T11:00:00.000Z", phase: "paused" },
      { selling: true, phase: "live" },
      { phase: "checking" },
      // A check of changes to a channel that sold: it's paused instead.
      {
        phase: "checking",
        problem: "listings_read_failed",
        liveSince: "2026-12-12T11:00:00.000Z",
        selling: true,
      },
      { phase: "going_live" },
      { phase: "going_live", problem: "activation_failed" },
      { phase: "not_connected", connectedAt: null },
      { connectedAt: null },
      // An API that doesn't send the field yet.
      { connectedAt: undefined as unknown as null },
    ] as const)
      expect(offered(wrong(overrides)), JSON.stringify(overrides)).toBe(false);
  });

  it("names the hotel, removes exactly that connection, and says so only once it's done", async () => {
    let finish!: () => void;
    const channelActions = actions({
      remove: vi.fn(() => new Promise<void>((resolve) => (finish = resolve))),
    });
    const renderer = render([wrong()], channelActions);
    const booking = () => card(renderer, "Booking.com");
    await press(booking(), "Remove this connection");
    expect(text(booking())).toContain(
      "Remove Booking.com hotel 7742783? Your room matches here are deleted too. You can connect again afterwards.",
    );
    expect(channelActions.remove).not.toHaveBeenCalled();
    await press(booking(), "Keep it");
    expect(text(booking())).not.toContain("Remove Booking.com hotel");

    await press(booking(), "Remove this connection");
    await press(booking(), "Remove connection");
    expect(channelActions.remove).toHaveBeenCalledWith({
      ota: "booking_com",
      otaPropertyId: "7742783",
      connectedAt,
    });
    expect(text(booking())).toContain("Removing…");
    expect(text(booking())).not.toContain("is removed");
    // The page shows the answered channel, then the press is done.
    act(() => renderer.update(screen([channel(), airbnb()], channelActions)));
    await act(async () => finish());
    expect(text(booking())).toContain("The connection is removed. You can connect again.");
    expect(buttons(booking())).toContain("Check connection");
    // The right hotel connected next: no leftover question, and the notice is gone.
    const right = wrong({ otaPropertyId: "1234567", connectedAt: "2026-12-12T10:30:00.000Z" });
    act(() => renderer.update(screen([right, airbnb()], channelActions)));
    expect(text(booking())).not.toContain("Remove Booking.com hotel");
    expect(text(booking())).not.toContain("is removed");
    expect(buttons(booking())).toContain("Remove this connection");
  });

  it("keeps asking about the connection the question was opened on", async () => {
    const channelActions = actions({
      remove: vi.fn(async () => {
        throw refused("confirmation_required");
      }),
    });
    const renderer = render([wrong()], channelActions);
    const booking = () => card(renderer, "Booking.com");
    await press(booking(), "Remove this connection");
    // Meanwhile, in another tab, the right hotel was connected.
    const right = wrong({ otaPropertyId: "1234567", connectedAt: "2026-12-12T10:30:00.000Z" });
    act(() => renderer.update(screen([right, airbnb()], channelActions)));
    expect(text(booking())).toContain("Remove Booking.com hotel 7742783?");
    await press(booking(), "Remove connection");
    expect(channelActions.remove).toHaveBeenCalledWith(
      expect.objectContaining({ otaPropertyId: "7742783", connectedAt }),
    );
    expect(text(booking())).toContain("so nothing was removed");
    // The next question is about what's connected now.
    await press(booking(), "Remove this connection");
    expect(text(booking())).toContain("Remove Booking.com hotel 1234567?");
    expect(text(booking())).not.toContain("so nothing was removed");
  });

  it("never says removed when it wasn't, and says what to do", async () => {
    for (const [failure, says, contact] of [
      [refused("channex_unavailable", 503), "It isn't removed yet", false],
      [refused("was_live"), "Pause it instead.", false],
      [refused("contact_support"), "Contact the vayada team.", true],
      [refused("channel_busy"), "Another step is running for this channel.", false],
      [new Error("offline"), words[`${K}.error.other`], false],
    ] as const) {
      const renderer = render(
        [wrong(), airbnb()],
        actions({ remove: vi.fn(async () => Promise.reject(failure)) }),
      );
      const booking = card(renderer, "Booking.com");
      await press(booking, "Remove this connection");
      await press(booking, "Remove connection");
      expect(text(booking)).toContain(says);
      expect(text(booking)).not.toContain("The connection is removed");
      const links = booking.findAll((node) => node.type === "a").map(text);
      expect(links.some((link) => link.includes("Contact the vayada team"))).toBe(contact);
    }
  });

  it("keeps a refusal on screen when the channel moved on meanwhile", async () => {
    for (const [code, moved, says] of [
      [
        "was_live",
        { phase: "live", selling: true, liveSince: "2026-12-12T11:00:00.000Z" },
        "Pause it instead.",
      ],
      ["channel_busy", { phase: "checking" }, "Another step is running for this channel."],
      [
        "not_connected",
        { phase: "not_connected", connectedAt: null, otaPropertyId: null },
        "There's nothing to remove any more",
      ],
      // Another tab removed it and connected the right hotel.
      [
        "confirmation_required",
        { otaPropertyId: "1234567", connectedAt: "2026-12-12T10:30:00.000Z" },
        "so nothing was removed",
      ],
    ] as const) {
      // As the page does: the channels are read again just before the refusal arrives.
      const channelActions = actions({
        remove: vi.fn(async () => {
          renderer.update(screen([wrong(moved), airbnb()], channelActions));
          throw refused(code);
        }),
      });
      const renderer = render([wrong(), airbnb()], channelActions);
      await press(card(renderer, "Booking.com"), "Remove this connection");
      await press(card(renderer, "Booking.com"), "Remove connection");
      expect(text(card(renderer, "Booking.com")), code).toContain(says);
      expect(text(card(renderer, "Booking.com"))).not.toContain("Remove Booking.com hotel");
      // The next move ends it.
      act(() =>
        renderer.update(
          screen(
            [
              wrong({ phase: "ready_to_go_live", connectedAt: "2026-12-12T12:00:00.000Z" }),
              airbnb(),
            ],
            channelActions,
          ),
        ),
      );
      expect(text(card(renderer, "Booking.com")), code).not.toContain(says);
    }
  });

  it("doesn't say the removal failed when only its answer was lost", async () => {
    const channelActions = actions({
      remove: vi.fn(async () => {
        renderer.update(screen([channel(), airbnb()], channelActions));
        throw new Error("offline");
      }),
    });
    const renderer = render([wrong(), airbnb()], channelActions);
    await press(card(renderer, "Booking.com"), "Remove this connection");
    await press(card(renderer, "Booking.com"), "Remove connection");
    expect(channelActions.remove).toHaveBeenCalled();
    expect(buttons(card(renderer, "Booking.com"))).toContain("Check connection");
    expect(text(card(renderer, "Booking.com"))).not.toContain(words[`${K}.error.other`]);
  });

  it("forgets the checked hotel once it's connected, so a removal starts with an empty form", async () => {
    const channelActions = actions();
    const renderer = render([channel(), airbnb()], channelActions);
    const booking = () => card(renderer, "Booking.com");
    const start = async () => {
      act(() =>
        booking()
          .findByType("input")
          .props.onChange({ target: { value: "7742783" } }),
      );
      await act(async () => {
        booking()
          .findByType("form")
          .props.onSubmit({ preventDefault: () => undefined });
      });
      await press(booking(), "Connect Booking.com");
    };
    for (const [during, after, says] of [
      // Our job ended the connect.
      [
        { phase: "connecting" },
        { connectFailed: "hotel_id_in_use" },
        words[`${K}.connect.lastTry.hotel_id_in_use`],
      ],
      // Connected, then removed as the wrong hotel.
      [{ phase: "matching", otaPropertyId: "7742783", connectedAt }, {}, "Check connection"],
    ] as const) {
      act(() => renderer.update(screen([channel(), airbnb()], channelActions)));
      await start();
      act(() => renderer.update(screen([channel(during), airbnb()], channelActions)));
      act(() => renderer.update(screen([channel(after), airbnb()], channelActions)));
      expect(text(booking())).toContain(says);
      expect(booking().findByType("input").props.value).toBe("");
      expect(buttons(booking())).not.toContain("Connect Booking.com");
    }
  });

  it("asks about an Airbnb account, which has no number to name", async () => {
    const channelActions = actions();
    const account = airbnb({
      phase: "matching",
      connectedAt,
      rooms: { onChannel: 2, matched: 0, notSold: 0 },
    });
    const renderer = render([channel(), account], channelActions);
    await press(card(renderer, "Airbnb"), "Remove this connection");
    expect(text(card(renderer, "Airbnb"))).toContain("Remove this Airbnb account?");
    // New Airbnb connections can be switched off, so it promises none.
    expect(text(card(renderer, "Airbnb"))).not.toContain("connect again");
    await press(card(renderer, "Airbnb"), "Remove connection");
    expect(channelActions.remove).toHaveBeenCalledWith({
      ota: "airbnb",
      otaPropertyId: null,
      connectedAt,
    });
  });
});

describe("Self-serve: why a channel isn't connected (VAY-2657)", () => {
  const FAILURES = ["hotel_id_in_use", "channel_not_ours", "channex_refused"] as const;

  it("says why the last try failed, with the vayada team where only they can help", () => {
    for (const failure of FAILURES) {
      const booking = card(render([channel({ connectFailed: failure }), airbnb()]), "Booking.com");
      expect(text(booking)).toContain(words[`${K}.connect.lastTry.${failure}`]);
      expect(text(booking)).toContain("The last try didn't work");
      expect(
        booking
          .findAll((node) => node.type === "a")
          .map(text)
          .join(),
      ).toContain("Contact the vayada team");
      // The owner can still try another hotel ID.
      expect(buttons(booking)).toContain("Check connection");
    }
    const expired = card(
      render([channel(), airbnb({ connectFailed: "sign_in_expired" })]),
      "Airbnb",
    );
    expect(text(expired)).toContain("Sign in again.");
    expect(expired.findAll((node) => node.type === "a")).toEqual([]);
  });

  it("tells staff that the last try failed, and leaves the reason to the owner", () => {
    const booking = card(
      render([channel({ connectFailed: "channel_not_ours" }), airbnb()], actions(), false),
      "Booking.com",
    );
    expect(text(booking)).toContain(words[`${K}.connect.lastTry.staff`]);
    expect(text(booking)).not.toContain(words[`${K}.connect.lastTry.channel_not_ours`]);
  });

  it("drops the old reason once the owner tries again", async () => {
    const renderer = render(
      [channel({ connectFailed: "channex_refused" }), airbnb()],
      actions({
        checkBookingCom: vi.fn(async () => {
          throw refused("provider_not_selected");
        }),
      }),
    );
    const booking = card(renderer, "Booking.com");
    act(() => booking.findByType("input").props.onChange({ target: { value: "1" } }));
    await act(async () => {
      booking.findByType("form").props.onSubmit({ preventDefault: () => undefined });
    });
    expect(text(booking)).toContain("Check the hotel ID, and that Channex is chosen");
    expect(text(booking)).not.toContain("The last try didn't work");
  });

  it("shows Airbnb as not available yet instead of a button that's refused", async () => {
    const off = airbnb({ connectRefusal: "airbnb_not_available_yet" });
    const card_ = card(render([channel(), { ...off, connectFailed: "sign_in_expired" }]), "Airbnb");
    expect(text(card_)).toContain("Connecting Airbnb isn't available yet.");
    expect(buttons(card_)).toEqual([]);
    // "Sign in again" would lead nowhere.
    expect(text(card_)).not.toContain("The last try didn't work");
    expect(text(card(render([channel(), off], actions(), false), "Airbnb"))).toContain(
      "isn't available yet",
    );
    // A page loaded before it was switched off: the press is refused, and the re-read shows the same line once.
    const channelActions = actions({
      signInAirbnb: vi.fn(async () => {
        act(() =>
          renderer.update(
            <SelfServeScreens
              readiness={ready}
              setup={done}
              channels={{ owner: true, channels: [channel(), off] }}
              channelActions={channelActions}
            />,
          ),
        );
        throw refused("airbnb_not_available_yet");
      }),
    });
    const renderer = render([channel(), airbnb()], channelActions);
    await press(card(renderer, "Airbnb"), "Sign in");
    expect(text(card(renderer, "Airbnb")).split("isn't available yet")).toHaveLength(2);
    expect(buttons(card(renderer, "Airbnb"))).toEqual([]);
  });

  it("words all of it in German too", () => {
    for (const key of Object.keys(words).filter((one) =>
      /\.selfServe\.(remove|connect\.lastTry)\./.test(one),
    ))
      expect(wordsDe[key], key).toBeTruthy();
  });
});

describe("channelErrorKey", () => {
  it("words each refusal, and everything else plainly", () => {
    for (const code of [
      "hotel_id_invalid",
      "provider_not_selected",
      "no_rooms",
      "hotel_id_in_use",
      "channel_exists",
      "setup_not_ready",
      "sign_in_failed",
      "sign_in_expired",
      "no_listings",
      "account_in_use",
      "nothing_to_retry",
      "channel_busy",
    ])
      expect(channelErrorKey(refused(code))).toBe(`${K}.channel.refusal.${code}`);
    expect(channelErrorKey(refused("channex_unavailable", 503))).toBe(
      `${K}.channel.refusal.channex_unavailable`,
    );
    expect(channelErrorKey(refused("self_serve_unavailable", 404))).toBe(
      `${K}.channel.refusal.unavailable`,
    );
    expect(channelErrorKey(refused("not_in_pilot"))).toBe(`${K}.error.not_in_pilot`);
    expect(channelErrorKey(refused("forbidden", 403))).toBe(`${K}.error.forbidden`);
    expect(channelErrorKey(refused("whatever"))).toBe(`${K}.error.other`);
    expect(channelErrorKey(new Error("network"))).toBe(`${K}.error.other`);
  });
});
