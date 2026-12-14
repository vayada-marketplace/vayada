import React from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";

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

import type { SelfServeMatchingRefusal } from "@vayada/domain-pms-channex";

import en from "../../messages/en.json";
import de from "../../messages/de.json";
import { ApiErrorResponse } from "@/services/api/client";
import type {
  SelfServeChannel,
  SelfServeMatching,
  SelfServeRoomMatch,
  SelfServeSetup,
} from "@/services/channelManager/selfServe";

import type { ChannelActions } from "./SelfServeConnect";
import {
  MatchRooms,
  editsFor,
  markupValue,
  matchingErrorKey,
  refusedRooms,
  savedChoice,
  type MatchActions,
} from "./SelfServeMatch";
import { SelfServeScreens, type AvailableReadiness } from "./SelfServeScreens";

const K = "channelManager.selfServe";
const words = en as Record<string, string>;
const wordsDe = de as Record<string, string>;

const room = (overrides: Partial<SelfServeRoomMatch> = {}): SelfServeRoomMatch => ({
  externalRoomId: "r1",
  decided: false,
  roomTypeId: null,
  rates: [],
  outdated: false,
  suggested: false,
  guestWarning: false,
  guestWarningConfirmed: false,
  mealWarning: false,
  mealWarningConfirmed: false,
  ...overrides,
});

// How the PMS words an offer: the API sends the key, screen 4 words it.
const key = (cancellation: "free" | "non_refundable") => ({
  meal: "room_only" as const,
  cancellation,
  days: null,
  number: null,
});

/** A channel rate as the API read it; by default its name says nothing about meals or cancellation. */
const rate = (
  externalRateId: string,
  name: string,
  says: Partial<SelfServeMatching["channelRooms"][number]["rates"][number]["says"]> = {},
) => ({ externalRateId, name, says: { meal: null, mealSure: true, cancellation: null, ...says } });

// Three Booking.com rooms: one suggested by name (two rates placed), one suggested into a smaller room
// (guest note), one without a suggestion.
const matching = (overrides: Partial<SelfServeMatching> = {}): SelfServeMatching => ({
  ota: "booking_com",
  markupPercent: "0",
  channelRooms: [
    {
      externalRoomId: "r1",
      name: "Deluxe Double Room",
      maxGuests: 2,
      rates: [
        rate("a", "Standard Rate"),
        rate("b", "Non-refundable Rate", { cancellation: "non_refundable" }),
      ],
    },
    {
      externalRoomId: "r2",
      name: "Family Suite",
      maxGuests: 4,
      rates: [rate("c", "Standard Rate")],
    },
    {
      externalRoomId: "r3",
      name: "Budget Single",
      maxGuests: 1,
      rates: [rate("d", "Standard Rate")],
    },
  ],
  vayadaRooms: [
    {
      roomTypeId: "deluxe",
      name: "Deluxe Room",
      maxGuests: 2,
      offers: [
        { offerId: "o1", name: "Flexible", nameKey: key("free"), mealPlan: null, maxGuests: 2 },
        {
          offerId: "o2",
          name: "Non-refundable",
          nameKey: key("non_refundable"),
          mealPlan: null,
          maxGuests: 2,
        },
      ],
    },
    {
      roomTypeId: "villa",
      name: "Garden Villa",
      maxGuests: 3,
      offers: [
        { offerId: "o3", name: "Flexible", nameKey: key("free"), mealPlan: null, maxGuests: 3 },
      ],
    },
  ],
  matches: [
    room({
      roomTypeId: "deluxe",
      suggested: true,
      rates: [
        { externalRateId: "a", offerId: "o1" },
        { externalRateId: "b", offerId: "o2" },
      ],
    }),
    room({
      externalRoomId: "r2",
      roomTypeId: "villa",
      suggested: true,
      rates: [{ externalRateId: "c", offerId: "o3" }],
      guestWarning: true,
    }),
    room({ externalRoomId: "r3" }),
  ],
  complete: false,
  roomsReadAt: "2026-12-12T10:00:00.000Z",
  ...overrides,
});

// What the API answers after the save below: every room decided, the note confirmed, 12.5 % on top.
const savedSet = matching({
  markupPercent: "12.5",
  complete: true,
  matches: [
    room({
      decided: true,
      roomTypeId: "deluxe",
      rates: [
        { externalRateId: "a", offerId: "o1" },
        { externalRateId: "b", offerId: "o2" },
      ],
    }),
    room({
      externalRoomId: "r2",
      decided: true,
      roomTypeId: "villa",
      rates: [{ externalRateId: "c", offerId: "o3" }],
      guestWarning: true,
      guestWarningConfirmed: true,
    }),
    room({ externalRoomId: "r3", decided: true }),
  ],
});

const refused = (code: string, status = 409, externalRoomIds?: string[]) =>
  new ApiErrorResponse(status, { code, externalRoomIds } as never);

function matchActions(overrides: Partial<MatchActions> = {}): MatchActions {
  return {
    getMatching: vi.fn(async () => matching()),
    saveMatching: vi.fn(async () => savedSet),
    refreshMatching: vi.fn(async () => matching()),
    ...overrides,
  };
}

async function render(
  actions = matchActions(),
  owner = true,
  onBack = vi.fn(),
  ota: SelfServeMatching["ota"] = "booking_com",
) {
  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(<MatchRooms ota={ota} owner={owner} actions={actions} onBack={onBack} />);
  });
  return renderer;
}

const text = (node: ReactTestInstance | string): string =>
  typeof node === "string" ? node : node.children.map(text).join("");
const buttons = (root: ReactTestInstance) => root.findAllByType("button");
const button = (root: ReactTestInstance, label: string) =>
  root.find((node) => node.type === "button" && text(node).includes(label));
const select = (root: ReactTestInstance, name: string) =>
  root.find(
    (node) => node.type === "select" && String(node.props["aria-label"]).endsWith(`: ${name}`),
  );
const choose = async (root: ReactTestInstance, name: string, value: string) => {
  await act(async () => {
    select(root, name).props.onChange({ target: { value } });
  });
};
const markupInput = (root: ReactTestInstance) =>
  root.find((node) => node.type === "input" && node.props.inputMode === "decimal");
const typeMarkup = async (root: ReactTestInstance, value: string) => {
  await act(async () => {
    markupInput(root).props.onChange({ target: { value } });
  });
};
const confirmNote = async (root: ReactTestInstance) => {
  await act(async () => {
    root
      .find((node) => node.type === "label" && text(node).includes("I understand"))
      .find((node) => node.type === "input")
      .props.onChange({ target: { checked: true } });
  });
};
const save = async (root: ReactTestInstance) => {
  await act(async () => {
    button(root, "Save matches").props.onClick();
  });
};
const DONT_SELL = "__dont_sell__";

// The refresh button takes the focus back; nothing is focusable here.
vi.stubGlobal("document", { activeElement: null, body: null });
afterEach(() => {
  i18n.lang = "en";
});

describe("Self-serve screen 4: match rooms and rates (VAY-2659)", () => {
  it("shows each channel room with its suggestion, rates, guests and price", async () => {
    const actions = matchActions();
    const root = (await render(actions)).root;
    expect(actions.getMatching).toHaveBeenCalledWith("booking_com", expect.any(AbortSignal));
    const all = text(root);
    expect(all).toContain("4 of 5");
    expect(all).toContain("Booking.com: match your rooms");
    expect(select(root, "Deluxe Double Room").props.value).toBe("deluxe");
    expect(select(root, "Family Suite").props.value).toBe("villa");
    expect(select(root, "Budget Single").props.value).toBe("");
    expect(all).toContain("Suggested by name");
    // The API's placements, read-only: the owner picks rooms, not rates.
    // Offers in the PMS's own words (Rooms & Rates), not the API's English name ("Flexible").
    expect(all).toContain("Standard Rate: sells at “Flexible rate”");
    expect(all).toContain("Non-refundable Rate: sells at “Non-refundable”");
    expect(all).toContain("Booking.com sells this room for 4 guests, but Garden Villa takes 3.");
    // 0 % by default: the channel sells at the hotel's own price.
    expect(markupInput(root).props.value).toBe("0");
    expect(all).toContain("Your price");
    expect(all).not.toContain("Your price + 0 %");
  });

  it("keeps Save off until every room has a choice and the guest note is confirmed", async () => {
    const root = (await render()).root;
    expect(button(root, "Save matches").props.disabled).toBe(true);
    expect(text(root)).toContain(
      "“Budget Single” isn't matched yet. Match it, or choose “Don't sell this room”, before you save.",
    );
    await choose(root, "Budget Single", DONT_SELL);
    expect(button(root, "Save matches").props.disabled).toBe(true);
    expect(text(root)).toContain("Confirm the guest note on each marked room before you save.");
    await confirmNote(root);
    expect(button(root, "Save matches").props.disabled).toBe(false);
    expect(text(root)).toContain("You have changes that aren't saved yet.");
    // Two open rooms are named together.
    await choose(root, "Budget Single", "");
    await choose(root, "Deluxe Double Room", "");
    expect(text(root)).toContain(
      "“Deluxe Double Room” and “Budget Single” aren't matched yet. Match each one",
    );
  });

  it("saves the whole set once, and shows the API's placements after", async () => {
    const actions = matchActions();
    const root = (await render(actions)).root;
    await choose(root, "Budget Single", DONT_SELL);
    await confirmNote(root);
    await typeMarkup(root, "12,5");
    expect(text(root)).toContain("Your price + 12.5 %");
    await save(root);
    expect(actions.saveMatching).toHaveBeenCalledTimes(1);
    expect(actions.saveMatching).toHaveBeenCalledWith("booking_com", {
      markupPercent: "12.5",
      roomsReadAt: "2026-12-12T10:00:00.000Z",
      rooms: [
        { externalRoomId: "r1", roomTypeId: "deluxe" },
        { externalRoomId: "r2", roomTypeId: "villa", confirmGuests: { channel: 4, room: 3 } },
        { externalRoomId: "r3", roomTypeId: null },
      ],
    });
    const all = text(root);
    expect(all).toContain("Your matches are saved. Next, check everything and go live.");
    expect(all).toContain("Non-refundable Rate: sells at “Non-refundable”");
    expect(all).not.toContain("Suggested by name");
    // A saved "Don't sell" reads as such, not as "Choose a room".
    expect(select(root, "Budget Single").props.value).toBe(DONT_SELL);
    // No Continue: screen 5 opens here in the next change.
    expect(buttons(root).map(text)).not.toContain("Continue");
  });

  it("shows where a changed room's rates sell before the save", async () => {
    const root = (await render()).root;
    await choose(root, "Deluxe Double Room", "villa");
    const all = text(root);
    // The villa has one offer: every rate sells at it.
    expect(all).toContain("Non-refundable Rate: sells at “Flexible rate”");
    expect(all).not.toContain("Non-refundable Rate: sells at “Non-refundable”");
    // A room moved into a smaller one gets the guest note, unticked.
    await choose(root, "Family Suite", "deluxe");
    expect(text(root)).toContain(
      "Booking.com sells this room for 4 guests, but Deluxe Room takes 2.",
    );
  });

  it("takes a markup from 0 to 100 with at most two decimals", async () => {
    expect(markupValue("0")).toBe("0");
    expect(markupValue("15")).toBe("15");
    expect(markupValue("12,5")).toBe("12.5");
    expect(markupValue(" 7.25 ")).toBe("7.25");
    expect(markupValue("100")).toBe("100");
    expect(markupValue("007")).toBe("7");
    for (const bad of ["", "abc", "-1", "100.01", "1.234", "1e2", "250"])
      expect(markupValue(bad)).toBeNull();

    const root = (await render(matchActions({ getMatching: vi.fn(async () => savedSet) }))).root;
    await typeMarkup(root, "120");
    expect(text(root)).toContain("Enter a number from 0 to 100, with at most two decimals.");
    expect(markupInput(root).props["aria-invalid"]).toBe(true);
    expect(button(root, "Save matches").props.disabled).toBe(true);
  });

  it("reads the rooms again when the channel's rooms changed, keeping the owner's edits", async () => {
    // The channel dropped the Budget Single meanwhile.
    const fewer = matching();
    const getMatching = vi
      .fn()
      .mockResolvedValueOnce(fewer)
      .mockResolvedValue({
        ...fewer,
        channelRooms: fewer.channelRooms.slice(0, 2),
        matches: fewer.matches.slice(0, 2),
      });
    const actions = matchActions({
      getMatching,
      saveMatching: vi.fn().mockRejectedValue(refused("channel_rooms_changed")),
    });
    const root = (await render(actions)).root;
    await choose(root, "Budget Single", DONT_SELL);
    await choose(root, "Deluxe Double Room", "villa");
    await confirmNote(root);
    await typeMarkup(root, "15");
    await save(root);
    expect(getMatching).toHaveBeenCalledTimes(2);
    const alert = root.find((node) => node.props.role === "alert");
    expect(text(alert)).toContain(
      "The rooms on Booking.com changed since you opened this page. They're shown again as they are now",
    );
    // The room that's gone is gone; the owner's choice and markup stay, and so does the answer to the guest
    // note: both guest counts are still the ones it was given on.
    expect(root.findAll((node) => node.type === "select")).toHaveLength(2);
    expect(select(root, "Deluxe Double Room").props.value).toBe("villa");
    expect(markupInput(root).props.value).toBe("15");
    expect(
      root.find((node) => node.type === "input" && node.props.type === "checkbox").props.checked,
    ).toBe(true);
  });

  it("asks the guest note again when a count changed, and keeps the owner's untick", () => {
    const from = matching();
    const edits = {
      choices: { r1: "deluxe", r2: "villa", r3: undefined },
      confirms: { r1: false, r2: true, r3: false },
      markup: "0",
    };
    expect(editsFor(matching(), { edits, from }).confirms.r2).toBe(true);
    // Booking.com now sells it for 6, or the villa takes only 2.
    const [r1, r2, r3] = from.channelRooms;
    const six = matching({ channelRooms: [r1, { ...r2, maxGuests: 6 }, r3] });
    expect(editsFor(six, { edits, from }).confirms.r2).toBe(false);
    const [deluxe, villa] = from.vayadaRooms;
    const two = matching({ vayadaRooms: [deluxe, { ...villa, maxGuests: 2 }] });
    expect(editsFor(two, { edits, from }).confirms.r2).toBe(false);
    // Saved as confirmed, unticked by the owner: a re-read doesn't tick it again.
    const unticked = {
      ...edits,
      choices: { r1: "deluxe", r2: "villa", r3: null },
      confirms: { r2: false },
    };
    expect(editsFor(savedSet, { edits: unticked, from: savedSet }).confirms.r2).toBe(false);
  });

  it("keeps the rooms on screen and offers Try again when the re-read fails", async () => {
    const getMatching = vi
      .fn()
      .mockResolvedValueOnce(matching())
      .mockRejectedValueOnce(refused("channex_unavailable", 503))
      .mockResolvedValue(matching());
    const root = (
      await render(
        matchActions({
          getMatching,
          saveMatching: vi.fn().mockRejectedValue(refused("channel_rooms_changed")),
        }),
      )
    ).root;
    await choose(root, "Budget Single", DONT_SELL);
    await confirmNote(root);
    await save(root);
    expect(text(root)).toContain("The rooms couldn't be read just now.");
    expect(select(root, "Budget Single").props.value).toBe(DONT_SELL);
    await act(async () => {
      button(root, "Try again").props.onClick();
    });
    expect(getMatching).toHaveBeenCalledTimes(3);
    expect(text(root)).not.toContain("The rooms couldn't be read just now.");
    expect(select(root, "Budget Single").props.value).toBe(DONT_SELL);
  });

  it("reads the rooms again on a room refusal, keeping the edits and marking the room", async () => {
    const getMatching = vi.fn(async () => matching());
    const root = (
      await render(
        matchActions({
          getMatching,
          saveMatching: vi.fn().mockRejectedValue(refused("no_rate_placed", 409, ["r3"])),
        }),
      )
    ).root;
    await choose(root, "Budget Single", "villa");
    await confirmNote(root);
    await save(root);
    expect(getMatching).toHaveBeenCalledTimes(2);
    expect(select(root, "Budget Single").props.value).toBe("villa");
    expect(text(root.find((node) => node.props.role === "alert"))).toContain(
      words[`${K}.match.refusal.no_rate_placed`],
    );
    // The room the refusal names is marked until the owner changes it.
    expect(select(root, "Budget Single").props["aria-invalid"]).toBe(true);
    expect(select(root, "Budget Single").props["aria-describedby"]).toBe(
      root.find((node) => node.props.role === "alert").props.id,
    );
    expect(select(root, "Deluxe Double Room").props["aria-invalid"]).toBeUndefined();
    await choose(root, "Budget Single", DONT_SELL);
    expect(select(root, "Budget Single").props["aria-invalid"]).toBeUndefined();
  });

  it("keeps the edits on a refusal that isn't about the rooms", async () => {
    const getMatching = vi.fn(async () => matching());
    const root = (
      await render(
        matchActions({
          getMatching,
          saveMatching: vi.fn().mockRejectedValue(refused("channel_busy")),
        }),
      )
    ).root;
    await choose(root, "Budget Single", "villa");
    await confirmNote(root);
    await save(root);
    expect(getMatching).toHaveBeenCalledTimes(1);
    expect(select(root, "Budget Single").props.value).toBe("villa");
    expect(text(root.find((node) => node.props.role === "alert"))).toContain(
      words[`${K}.channel.refusal.channel_busy`],
    );
  });

  it("marks a guest note the API wants confirmed, until the owner ticks it", async () => {
    // The API now warns on the Deluxe Double Room (its numbers changed elsewhere).
    const fresh = matching();
    const getMatching = vi
      .fn()
      .mockResolvedValueOnce(fresh)
      .mockResolvedValue({
        ...fresh,
        matches: [{ ...fresh.matches[0], guestWarning: true }, ...fresh.matches.slice(1)],
      });
    const root = (
      await render(
        matchActions({
          getMatching,
          saveMatching: vi
            .fn()
            .mockRejectedValue(refused("guest_warning_unconfirmed", 409, ["r1"])),
        }),
      )
    ).root;
    await choose(root, "Budget Single", DONT_SELL);
    await confirmNote(root);
    await save(root);
    expect(getMatching).toHaveBeenCalledTimes(2);
    expect(select(root, "Budget Single").props.value).toBe(DONT_SELL);
    expect(select(root, "Deluxe Double Room").props["aria-invalid"]).toBe(true);
    const boxes = root.findAll((node) => node.type === "input" && node.props.type === "checkbox");
    expect(boxes).toHaveLength(2);
    await act(async () => {
      boxes[0].props.onChange({ target: { checked: true } });
    });
    expect(select(root, "Deluxe Double Room").props["aria-invalid"]).toBeUndefined();
  });

  it("lets the owner save a set of suggestions as it is", async () => {
    const allSuggested = matching({
      matches: [
        matching().matches[0],
        room({ externalRoomId: "r2", roomTypeId: "villa", suggested: true }),
        room({ externalRoomId: "r3", roomTypeId: "deluxe", suggested: true }),
      ],
      channelRooms: matching().channelRooms.map((item) =>
        item.externalRoomId === "r2" ? { ...item, maxGuests: 3 } : item,
      ),
    });
    const root = (await render(matchActions({ getMatching: vi.fn(async () => allSuggested) })))
      .root;
    expect(text(root)).toContain("You have changes that aren't saved yet.");
    expect(button(root, "Save matches").props.disabled).toBe(false);
  });

  it("doesn't call untouched open rooms a change", async () => {
    const open = matching({
      matches: ["r1", "r2", "r3"].map((externalRoomId) => room({ externalRoomId })),
    });
    const root = (await render(matchActions({ getMatching: vi.fn(async () => open) }))).root;
    expect(text(root)).not.toContain("You have changes that aren't saved yet.");
    expect(text(root)).toContain("Saving sends nothing to Booking.com yet.");
  });

  it("says when the saved set still needs a look, before any save", async () => {
    const incomplete = { ...savedSet, complete: false };
    const root = (await render(matchActions({ getMatching: vi.fn(async () => incomplete) }))).root;
    expect(text(root)).toContain(
      "Your matches are saved, but some rooms still need a look before you can go live.",
    );
  });

  it("holds every field while a re-read is on its way", async () => {
    let answer!: (value: SelfServeMatching) => void;
    const getMatching = vi
      .fn()
      .mockResolvedValueOnce(matching())
      .mockRejectedValueOnce(refused("channex_unavailable", 503))
      .mockImplementation(() => new Promise<SelfServeMatching>((resolve) => (answer = resolve)));
    const root = (
      await render(
        matchActions({
          getMatching,
          saveMatching: vi.fn().mockRejectedValue(refused("channel_rooms_changed")),
        }),
      )
    ).root;
    await choose(root, "Budget Single", DONT_SELL);
    await confirmNote(root);
    await save(root);
    await act(async () => {
      button(root, "Try again").props.onClick();
    });
    expect(root.findByType("fieldset").props.disabled).toBe(true);
    expect(button(root, "Save matches").props.disabled).toBe(true);
    await act(async () => answer(matching()));
    expect(root.findByType("fieldset").props.disabled).toBe(false);
    expect(select(root, "Budget Single").props.value).toBe(DONT_SELL);
  });

  it("holds every field while a save is on its way", async () => {
    let answer!: (value: typeof savedSet) => void;
    const saveMatching = vi.fn(() => new Promise<typeof savedSet>((resolve) => (answer = resolve)));
    const root = (await render(matchActions({ saveMatching }))).root;
    await choose(root, "Budget Single", DONT_SELL);
    await confirmNote(root);
    await act(async () => {
      button(root, "Save matches").props.onClick();
    });
    expect(root.findByType("fieldset").props.disabled).toBe(true);
    expect(button(root, "Saving").props.disabled).toBe(true);
    await act(async () => answer(savedSet));
    expect(root.findByType("fieldset").props.disabled).toBe(false);
    expect(saveMatching).toHaveBeenCalledTimes(1);
  });

  it("asks again for a saved room the API no longer offers", async () => {
    const gone = matching({
      ...savedSet,
      matches: [
        room({
          decided: true,
          roomTypeId: "archived",
          rates: [{ externalRateId: "a", offerId: "o9" }],
        }),
        ...savedSet.matches.slice(1),
      ],
    });
    const root = (await render(matchActions({ getMatching: vi.fn(async () => gone) }))).root;
    const picker = select(root, "Deluxe Double Room");
    expect(picker.props.value).toBe("archived");
    expect(text(picker)).toContain("A room that can't be sold any more");
    expect(text(root)).toContain("“Deluxe Double Room” isn't matched yet.");
    expect(text(root)).not.toContain("Standard Rate: not sold");
    expect(button(root, "Save matches").props.disabled).toBe(true);
    await choose(root, "Deluxe Double Room", "deluxe");
    expect(button(root, "Save matches").props.disabled).toBe(false);
  });

  it("counts unsaved suggestions as changes, and has nothing to save once all is saved", async () => {
    const suggestedOnly = matching({
      matches: matching().matches.map((match) =>
        match.externalRoomId === "r3"
          ? room({ externalRoomId: "r3", roomTypeId: "deluxe", suggested: true })
          : match,
      ),
    });
    let root = (await render(matchActions({ getMatching: vi.fn(async () => suggestedOnly) }))).root;
    expect(text(root)).toContain("You have changes that aren't saved yet.");
    root = (await render(matchActions({ getMatching: vi.fn(async () => savedSet) }))).root;
    expect(button(root, "Save matches").props.disabled).toBe(true);
    expect(text(root)).toContain("Saving sends nothing to Booking.com yet.");
  });

  describe("rates whose names don't say what meals they include", () => {
    // The Deluxe Room has a breakfast offer too.
    const withBreakfast = (overrides: Partial<SelfServeMatching> = {}) => {
      const base = matching();
      const [deluxe, villa] = base.vayadaRooms;
      const breakfast = {
        offerId: "o4",
        name: "Breakfast",
        nameKey: { ...key("free"), meal: "breakfast" as const },
        mealPlan: "breakfast",
        maxGuests: 2,
      };
      return matching({
        ...overrides,
        vayadaRooms: [{ ...deluxe, offers: [...deluxe.offers, breakfast] }, villa],
      });
    };
    const tick = (root: ReactTestInstance) =>
      root
        .findAll(
          (node) => node.type === "label" && text(node).includes("These rates don't include"),
        )
        .flatMap((label) => label.findAll((node) => node.type === "input"))[0];
    const answer = async (root: ReactTestInstance, checked: boolean) => {
      await act(async () => {
        tick(root).props.onChange({ target: { checked } });
      });
    };

    it("lists them with their price and keeps Save off until the owner confirms", async () => {
      const actions = matchActions({
        getMatching: vi.fn(async () => withBreakfast()),
        saveMatching: vi.fn(async () => withBreakfast(savedSet)),
      });
      const root = (await render(actions)).root;
      expect(text(root)).toContain(
        "Deluxe Double Room, Standard Rate: sells at “Flexible rate”, without breakfast",
      );
      expect(text(root)).toContain(
        "Deluxe Double Room, Non-refundable Rate: sells at “Non-refundable”, without breakfast",
      );
      // The villa has one offer: nothing to ask there.
      expect(text(root)).not.toContain("Family Suite, Standard Rate");
      await choose(root, "Budget Single", DONT_SELL);
      await confirmNote(root);
      expect(button(root, "Save matches").props.disabled).toBe(true);
      expect(text(root)).toContain(words[`${K}.match.meals.needed`]);
      await answer(root, true);
      expect(text(root)).not.toContain(words[`${K}.match.meals.needed`]);
      await save(root);
      expect(actions.saveMatching).toHaveBeenCalledWith(
        "booking_com",
        expect.objectContaining({
          rooms: [
            {
              externalRoomId: "r1",
              roomTypeId: "deluxe",
              // What was on the list: each rate, its offer and that offer's meals.
              confirmMeals: [
                { externalRateId: "a", offerId: "o1", meal: "room_only" },
                { externalRateId: "b", offerId: "o2", meal: "room_only" },
              ],
            },
            { externalRoomId: "r2", roomTypeId: "villa", confirmGuests: { channel: 4, room: 3 } },
            { externalRoomId: "r3", roomTypeId: null },
          ],
        }),
      );
    });

    it("asks about a meal in a name with unknown words, for what the rate shows", async () => {
      const base = withBreakfast();
      const [first, ...others] = base.channelRooms;
      const seaside = rate("a", "Breakfast Seaside Package", {
        meal: "breakfast",
        mealSure: false,
      });
      const getMatching = async () => ({
        ...base,
        channelRooms: [{ ...first, rates: [seaside] }, ...others],
      });
      const root = (await render(matchActions({ getMatching }))).root;
      expect(text(root)).toContain(
        "Deluxe Double Room, Breakfast Seaside Package: sells at “Breakfast included”, with breakfast only",
      );
      expect(text(root)).toContain("These rates include no more meals than shown here.");
      expect(text(root)).not.toContain("These rates don't include breakfast");
    });

    it("asks again when the list changes, and keeps an answer for the same list", async () => {
      const root = (await render(matchActions({ getMatching: async () => withBreakfast() }))).root;
      await answer(root, true);
      await choose(root, "Budget Single", "deluxe");
      expect(text(root)).toContain("Budget Single, Standard Rate: sells at “Flexible rate”");
      expect(tick(root).props.checked).toBe(false);
      await choose(root, "Budget Single", DONT_SELL);
      expect(tick(root).props.checked).toBe(true);
    });

    it("takes the saved answer, and asks when the hotel added breakfast after the save", async () => {
      const saved = (confirmed: boolean) =>
        withBreakfast({
          ...savedSet,
          complete: confirmed,
          matches: savedSet.matches.map((match) =>
            match.externalRoomId === "r1"
              ? { ...match, mealWarning: true, mealWarningConfirmed: confirmed }
              : match,
          ),
        });
      const done = (await render(matchActions({ getMatching: async () => saved(true) }))).root;
      expect(tick(done).props.checked).toBe(true);
      expect(button(done, "Save matches").props.disabled).toBe(true);
      expect(text(done)).not.toContain(words[`${K}.match.unsaved`]);

      const added = (await render(matchActions({ getMatching: async () => saved(false) }))).root;
      expect(text(added)).toContain(words[`${K}.match.savedIncomplete`]);
      expect(text(added)).toContain(words[`${K}.match.meals.needed`]);
      await answer(added, true);
      expect(button(added, "Save matches").props.disabled).toBe(false);

      const staff = (await render(matchActions({ getMatching: async () => saved(true) }), false))
        .root;
      expect(tick(staff)).toBeUndefined();
      expect(text(staff)).toContain("without breakfast");
      expect(text(staff)).toContain(words[`${K}.match.guestConfirmed`]);
    });
  });

  it("keeps Save off, with the reason, while a chosen room can't sell any of the channel's rates", async () => {
    const base = matching();
    const [first, second, third] = base.channelRooms;
    const getMatching = async () =>
      matching({
        channelRooms: [
          first,
          second,
          { ...third, rates: [rate("d", "Breakfast Rate", { meal: "breakfast" })] },
        ],
      });
    const root = (await render(matchActions({ getMatching }))).root;
    await confirmNote(root);
    // The Deluxe Room has no breakfast price, and neither has the villa, its only offer included.
    for (const choice of ["deluxe", "villa"]) {
      await choose(root, "Budget Single", choice);
      expect(text(root)).toContain("Breakfast Rate: not sold, no published price fits");
      expect(text(root)).toContain("None of the rates of “Budget Single” can sell");
      expect(button(root, "Save matches").props.disabled).toBe(true);
    }
    await choose(root, "Budget Single", DONT_SELL);
    expect(text(root)).not.toContain("None of the rates of");
    expect(button(root, "Save matches").props.disabled).toBe(false);
  });

  it("reads the rooms again on request, keeps the owner's choices, and says what changed", async () => {
    const base = matching();
    const [first, second, third] = base.channelRooms;
    // Renamed on Booking.com: the rate now says what it includes.
    const renamed = matching({
      roomsReadAt: "2026-12-12T11:00:00.000Z",
      channelRooms: [
        {
          ...first,
          rates: [
            rate("a", "Standard Rate without breakfast", { meal: "room_only" }),
            first.rates[1],
          ],
        },
        second,
        third,
      ],
    });
    let done!: (answer: SelfServeMatching) => void;
    const actions = matchActions({
      refreshMatching: vi.fn(() => new Promise<SelfServeMatching>((resolve) => (done = resolve))),
    });
    const root = (await render(actions)).root;
    await choose(root, "Budget Single", DONT_SELL);
    await typeMarkup(root, "5");
    await act(async () => {
      button(root, "Read the rooms again").props.onClick();
    });
    // Nothing changes while the read is on its way.
    expect(text(root)).toContain("Reading the rooms…");
    expect(root.findAllByType("fieldset")[0].props.disabled).toBe(true);
    await act(async () => done(renamed));
    expect(text(root)).toContain("These are the rooms and rates on Booking.com now.");
    expect(text(root)).toContain("Standard Rate without breakfast: sells at “Flexible rate”");
    expect(select(root, "Budget Single").props.value).toBe(DONT_SELL);
    expect(markupInput(root).props.value).toBe("5");
    // A save goes out with the new read, not the old one, and ends what the refresh said.
    await confirmNote(root);
    await save(root);
    expect(text(root)).not.toContain("These are the rooms and rates on Booking.com now.");
    expect(actions.saveMatching).toHaveBeenCalledWith(
      "booking_com",
      expect.objectContaining({ roomsReadAt: "2026-12-12T11:00:00.000Z" }),
    );
  });

  it("says when the rooms couldn't be read again, and keeps everything as it was", async () => {
    for (const [error, words_] of [
      [refused("channex_unavailable", 503), words[`${K}.channel.refusal.channex_unavailable`]],
      [refused("channel_busy"), words[`${K}.channel.refusal.channel_busy`]],
    ] as const) {
      const root = (
        await render(matchActions({ refreshMatching: vi.fn(async () => Promise.reject(error)) }))
      ).root;
      await choose(root, "Budget Single", "villa");
      await act(async () => {
        button(root, "Read the rooms again").props.onClick();
      });
      expect(words_).toBeTruthy();
      expect(text(root)).toContain(words_);
      expect(select(root, "Budget Single").props.value).toBe("villa");
      expect(root.findAllByType("fieldset")[0].props.disabled).toBe(false);
    }
  });

  it("words Airbnb's listings apart: no rate names, and listings of other hotels", async () => {
    const base = matching();
    const [deluxe, villa] = base.vayadaRooms;
    const breakfast = {
      ...deluxe.offers[0],
      offerId: "o4",
      nameKey: { ...key("free"), meal: "breakfast" as const },
    };
    const answer = matching({
      ota: "airbnb",
      channelRooms: [
        { ...base.channelRooms[0], rates: [rate("r1", "Airbnb price")] },
        ...base.channelRooms.slice(1),
      ],
      vayadaRooms: [{ ...deluxe, offers: [...deluxe.offers, breakfast] }, villa],
    });
    const airbnb = matchActions({ getMatching: async () => answer });
    const { root } = await render(airbnb, true, vi.fn(), "airbnb");
    const all = text(root);
    expect(all).toContain(words[`${K}.match.otherHotels`]);
    expect(all).toContain(words[`${K}.match.meals.body.airbnb`]);
    expect(all).toContain(words[`${K}.match.meals.hint.airbnb`]);
    expect(all).not.toContain("Booking.com");
    expect(all).toContain("Airbnb price: sells at");
    // The API names a listing's one price in English; the screen says it in the owner's language.
    i18n.lang = "de";
    const german = text((await render(airbnb, true, vi.fn(), "airbnb")).root);
    expect(german).toContain("Airbnb-Preis: verkauft zu");
    expect(german).not.toContain("Airbnb price");
    i18n.lang = "en";
    // Staff can't choose, so they don't get the hint about other hotels, nor the refresh.
    const staff = text((await render(airbnb, false, vi.fn(), "airbnb")).root);
    expect(staff).toContain("Deluxe Double Room");
    expect(staff).not.toContain(words[`${K}.match.otherHotels`]);
    expect(staff).not.toContain("Read the rooms again");
  });

  it("says why a rate isn't sold: its price isn't in Channex yet, or its name isn't clear", async () => {
    const base = matching();
    const [deluxe, villa] = base.vayadaRooms;
    const [first, ...others] = base.channelRooms;
    const getMatching = async () =>
      matching({
        vayadaRooms: [
          { ...deluxe, offers: [deluxe.offers[0], { ...deluxe.offers[1], offerId: null }] },
          villa,
        ],
        channelRooms: [
          { ...first, rates: [...first.rates, rate("e", "Dinner Special", { meal: "unclear" })] },
          ...others,
        ],
      });
    const all = text((await render(matchActions({ getMatching }))).root);
    expect(all).toContain("Standard Rate: sells at “Flexible rate”");
    expect(all).toContain(
      "Non-refundable Rate: not sold yet. “Non-refundable” isn't in Channex yet; the rate sells once it is.",
    );
    expect(all).toContain("Dinner Special: not sold, its meals or cancellation terms aren't clear");
  });

  it("lets the owner save again when prices or rates moved since the save", async () => {
    const moved: SelfServeMatching = {
      ...savedSet,
      complete: false,
      matches: savedSet.matches.map((match) =>
        match.externalRoomId === "r1" ? { ...match, outdated: true } : match,
      ),
    };
    const actions = matchActions({ getMatching: vi.fn(async () => moved) });
    const root = (await render(actions)).root;
    const before = text(root);
    expect(before).toContain(words[`${K}.match.rate.outdated`]);
    expect(before).toContain(words[`${K}.match.outdated`]);
    // It isn't the owner's edit, and no price is missing.
    expect(before).not.toContain(words[`${K}.match.unsaved`]);
    expect(before).not.toContain("no published price fits");
    expect(button(root, "Save matches").props.disabled).toBe(false);
    await save(root);
    expect(actions.saveMatching).toHaveBeenCalledTimes(1);
    expect(text(root)).not.toContain(words[`${K}.match.rate.outdated`]);
    expect(button(root, "Save matches").props.disabled).toBe(true);

    const staff = text(
      (await render(matchActions({ getMatching: async () => moved }), false)).root,
    );
    expect(staff).toContain(words[`${K}.match.rate.outdated`]);
    expect(staff).toContain(words[`${K}.match.savedIncomplete`]);
    expect(staff).not.toContain(words[`${K}.match.outdated`]);
  });

  it("brings back the saved guest confirmation when the owner returns to the saved room", async () => {
    const root = (await render(matchActions({ getMatching: vi.fn(async () => savedSet) }))).root;
    const tick = () =>
      root.find((node) => node.type === "input" && node.props.type === "checkbox").props.checked;
    expect(tick()).toBe(true);
    await choose(root, "Family Suite", "deluxe");
    expect(tick()).toBe(false);
    await choose(root, "Family Suite", "villa");
    expect(tick()).toBe(true);
    expect(button(root, "Save matches").props.disabled).toBe(true);
  });

  it("keeps the owner's own edits on a re-read, where the rooms still allow them", () => {
    const from = matching();
    // Meanwhile: Garden Villa is no longer offered, and Family Suite was saved as Deluxe Room elsewhere.
    const next = matching({
      vayadaRooms: from.vayadaRooms.slice(0, 1),
      matches: [
        from.matches[0],
        room({ externalRoomId: "r2", decided: true, roomTypeId: "deluxe", guestWarning: true }),
        from.matches[2],
      ],
    });
    const edits = {
      // r1 changed to a room that's gone; r2 untouched (still the old suggestion); r3 set to Don't sell;
      // r9 is a room the channel no longer has.
      choices: { r1: "villa", r2: "villa", r3: null, r9: "deluxe" },
      confirms: { r2: true },
      markup: "15",
    };
    const kept = editsFor(next, { edits, from });
    expect(kept.choices).toEqual({ r1: undefined, r2: "deluxe", r3: null });
    expect(kept.confirms).toEqual({ r1: false, r2: false, r3: false });
    expect(kept.markup).toBe("15");
    // A markup the owner didn't type takes the API's.
    expect(editsFor(next, { edits: { ...edits, markup: "0" }, from }).markup).toBe("0");
    expect(
      editsFor({ ...next, markupPercent: "10" }, { edits: { ...edits, markup: "0" }, from }).markup,
    ).toBe("10");
  });

  it("reads the rooms a refusal names", () => {
    expect(refusedRooms(refused("no_rate_placed", 409, ["r1", "r3"]))).toEqual(["r1", "r3"]);
    expect(refusedRooms(refused("markup_invalid"))).toEqual([]);
    expect(refusedRooms(refused("forbidden", 403, ["r1"]))).toEqual([]);
    expect(refusedRooms(new Error("network"))).toEqual([]);
  });

  it("words every refusal of the save (typed against the contract)", () => {
    const codes: Record<SelfServeMatchingRefusal, true> = {
      not_connected: true,
      matches_incomplete: true,
      no_rate_placed: true,
      room_not_sellable: true,
      guest_warning_unconfirmed: true,
      meals_unconfirmed: true,
      markup_invalid: true,
      channel_rooms_changed: true,
      channel_busy: true,
    };
    for (const code of Object.keys(codes)) {
      const key = matchingErrorKey(refused(code));
      expect(words[key], code).toBeTruthy();
      expect(wordsDe[key], code).toBeTruthy();
    }
    expect(matchingErrorKey(refused("channel_busy"))).toBe(`${K}.channel.refusal.channel_busy`);
    expect(matchingErrorKey(refused("whatever"))).toBe(`${K}.error.other`);
    expect(matchingErrorKey(refused("channel_rooms_changed", 403))).toBe(`${K}.error.forbidden`);
    expect(matchingErrorKey(new Error("network"))).toBe(`${K}.error.other`);
  });

  it("reads a saved choice, a suggestion and an open room apart", () => {
    expect(savedChoice(room({ roomTypeId: "villa", suggested: true }))).toBe("villa");
    expect(savedChoice(room({ roomTypeId: "villa", decided: true }))).toBe("villa");
    expect(savedChoice(room({ decided: true }))).toBeNull();
    expect(savedChoice(room())).toBeUndefined();
    expect(savedChoice(undefined)).toBeUndefined();
  });

  it("shows staff the matches with nothing to change", async () => {
    const actions = matchActions({ getMatching: vi.fn(async () => savedSet) });
    const root = (await render(actions, false)).root;
    const all = text(root);
    expect(all).toContain("Only the account owner can change matches.");
    expect(all).toContain("Deluxe Room");
    expect(all).toContain("Not sold");
    expect(all).toContain("Your price + 12.5 %");
    expect(all).toContain("Confirmed by the account owner.");
    expect(root.findAllByType("select")).toHaveLength(0);
    expect(root.findAllByType("input")).toHaveLength(0);
    expect(buttons(root).map(text)).toEqual(["Back to your channels"]);
  });

  it("offers Try again when the rooms can't be read", async () => {
    const getMatching = vi
      .fn()
      .mockRejectedValueOnce(refused("channex_unavailable", 503))
      .mockResolvedValue(matching());
    const root = (await render(matchActions({ getMatching }))).root;
    expect(text(root)).toContain("The rooms couldn't be read just now.");
    await act(async () => {
      button(root, "Try again").props.onClick();
    });
    expect(getMatching).toHaveBeenCalledTimes(2);
    expect(select(root, "Deluxe Double Room").props.value).toBe("deluxe");
  });

  it("reads in German", async () => {
    i18n.lang = "de";
    const root = (await render()).root;
    const all = text(root);
    expect(all).toContain(wordsDe[`${K}.match.title.booking_com`]);
    expect(all).toContain(wordsDe[`${K}.match.choose`]);
    expect(all).toContain(wordsDe[`${K}.match.save`]);
    expect(all).toContain("Standard Rate: verkauft zu „Flexibler Tarif“");
    expect(all).toContain("Non-refundable Rate: verkauft zu „Nicht erstattbar“");
    await typeMarkup(root, "12,5");
    await choose(root, "Deluxe Double Room", "");
    const after = text(root);
    expect(all).not.toContain(`${K}.`);
    expect(after).not.toContain(`${K}.`);
    expect(after).toContain("Ihr Preis + 12,5 %");
    // German quote marks around each name.
    expect(after).toContain("„Deluxe Double Room“ und „Budget Single“ sind noch nicht zugeordnet.");
  });
});

describe("Screen 3 opens screen 4 (VAY-2659)", () => {
  const readiness: AvailableReadiness = {
    available: true,
    owner: true,
    canStart: false,
    refusal: null,
    ready: true,
    checks: {
      rooms: { ok: true, roomTypes: 2, rooms: 5, withoutRooms: [] },
      prices: { ok: true, gaps: [], withoutPrice: [], unsupported: [], unsupportedRooms: [] },
      calendar: { ok: true, through: "2027-12-12", problem: null },
      timeZoneAndCurrency: { ok: true, timeZone: "Asia/Makassar", currency: "IDR", problem: null },
    },
  };
  const setup: SelfServeSetup = {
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
  const bookingCom: SelfServeChannel = {
    ota: "booking_com",
    phase: "matching",
    otaPropertyId: "7742783",
    otaPropertyName: "Hotel Sunbird Ubud",
    rooms: { onChannel: 3, matched: 0, notSold: 0 },
    markupPercent: "0",
    changesPending: false,
    problem: null,
    selling: false,
    liveSince: null,
    connectedAt: null,
    connectRefusal: null,
    connectFailed: null,
    updatedAt: "2026-12-12T10:01:00.000Z",
  };
  const actions = (): ChannelActions => ({
    checkBookingCom: vi.fn(),
    connectBookingCom: vi.fn(),
    signInAirbnb: vi.fn(),
    retry: vi.fn(),
    getCheck: vi.fn(),
    startCheck: vi.fn(),
    goLive: vi.fn(),
    refreshChannels: vi.fn(),
    pause: vi.fn(),
    remove: vi.fn(async () => undefined),
    ...matchActions(),
  });
  const renderScreens = async (owner: boolean, channelActions: ChannelActions) => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(
        <SelfServeScreens
          readiness={{ ...readiness, owner }}
          setup={setup}
          channels={{ owner, channels: [bookingCom] }}
          channelActions={channelActions}
        />,
      );
    });
    return renderer.root;
  };

  it("opens from the channel's card and goes back to the channels", async () => {
    const channelActions = actions();
    const root = await renderScreens(true, channelActions);
    await act(async () => {
      button(root, "Match rooms").props.onClick();
    });
    expect(channelActions.getMatching).toHaveBeenCalledWith("booking_com", expect.any(AbortSignal));
    expect(text(root)).toContain("Booking.com: match your rooms");
    await act(async () => {
      button(root, "Back to your channels").props.onClick();
    });
    expect(text(root)).toContain("Connect your channels");
  });

  it("closes when the channel is no longer connected, and doesn't reopen by itself", async () => {
    let renderer!: ReactTestRenderer;
    const at = (channel: SelfServeChannel) => (
      <SelfServeScreens
        readiness={readiness}
        setup={setup}
        channels={{ owner: true, channels: [channel] }}
        channelActions={actions()}
      />
    );
    await act(async () => {
      renderer = create(at(bookingCom));
    });
    await act(async () => {
      button(renderer.root, "Match rooms").props.onClick();
    });
    expect(text(renderer.root)).toContain("Booking.com: match your rooms");
    await act(async () => {
      renderer.update(at({ ...bookingCom, phase: "not_connected" }));
    });
    expect(text(renderer.root)).toContain("Connect your channels");
    await act(async () => {
      renderer.update(at(bookingCom));
    });
    expect(text(renderer.root)).toContain("Connect your channels");
    expect(text(renderer.root)).not.toContain("Booking.com: match your rooms");
  });

  it("lets staff see the matches", async () => {
    const root = await renderScreens(false, actions());
    await act(async () => {
      button(root, "See the matches").props.onClick();
    });
    expect(text(root)).toContain("Only the account owner can change matches.");
  });
});
