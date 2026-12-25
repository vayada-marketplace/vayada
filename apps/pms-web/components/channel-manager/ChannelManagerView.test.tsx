import React from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { describe, expect, it, vi } from "vitest";

const i18n = vi.hoisted(() => ({ lang: "en" as "en" | "de" }));
vi.mock("@/lib/i18n", async () => {
  const catalogs = {
    en: (await import("../../messages/en.json")).default as Record<string, string>,
    de: (await import("../../messages/de.json")).default as Record<string, string>,
  };
  // As the app's translate: the catalog's text with {params} filled in.
  const t = (key: string, params: Record<string, string | number> = {}) =>
    Object.entries(params).reduce(
      (text, [name, value]) => text.split(`{${name}}`).join(String(value)),
      catalogs[i18n.lang][key] ?? key,
    );
  return { useTranslation: () => ({ t, locale: i18n.lang }) };
});
vi.mock("next/link", () => ({
  default: ({ href, children, ...props }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

import type { ChannelManagerView as View } from "@/services/channelManager";

import { ChannelManagerView, type SyncNowState } from "./ChannelManagerView";
import type { ProblemSolver } from "./ProblemSolving";
import { markupText } from "./channelManagerText";

// Local times, so the page's "today, 14:02" holds in any time zone the tests run in.
const now = new Date(2026, 10, 26, 15, 0);
const at = (hours: number, minutes: number, daysAgo = 0) =>
  new Date(2026, 10, 26 - daysAgo, hours, minutes).toISOString();

const connected: View = {
  contractVersion: "pms-channel-manager-view.v1",
  propertyId: "property-1",
  connection: { status: "connected" },
  channels: {
    status: "ok",
    items: [
      {
        ota: "booking_com",
        active: true,
        otaPropertyId: "4417201",
        mappedCount: 3,
        markup: {
          kind: "rules",
          rules: [{ operation: "increase_by_percent", value: "12" }],
          currency: "EUR",
        },
      },
      {
        ota: "airbnb",
        active: true,
        otaPropertyId: null,
        mappedCount: 3,
        markup: {
          kind: "rules",
          rules: [{ operation: "increase_by_percent", value: "10" }],
          currency: "EUR",
        },
      },
    ],
  },
  rooms: [
    {
      targetId: "t1",
      roomTypeId: "r1",
      roomTypeName: "Alpine Suite",
      mealPlan: "room_only",
      maxGuests: 2,
      selling: true,
      notSellingReason: null,
    },
    {
      targetId: "t2",
      roomTypeId: "r2",
      roomTypeName: "Garden Room",
      mealPlan: "room_only",
      maxGuests: 2,
      selling: true,
      notSellingReason: null,
    },
    {
      targetId: "t3",
      roomTypeId: "r3",
      roomTypeName: "Lake Loft",
      mealPlan: "room_only",
      maxGuests: 4,
      selling: false,
      notSellingReason: "no_open_nights",
    },
  ],
  sync: {
    prices: { status: "ok", lastSuccessAt: at(14, 2), retryAt: null },
    bookings: {
      status: "ok",
      lastCheckedAt: at(14, 10),
      latest: {
        channel: "booking_com",
        roomTypeName: "Garden Room",
        checkIn: "2026-12-12",
        checkOut: "2026-12-14",
      },
    },
  },
  problems: [],
};

const withProblems: View = {
  ...connected,
  sync: {
    ...connected.sync,
    prices: { status: "retrying", lastSuccessAt: at(13, 40), retryAt: at(14, 30) },
  },
  problems: [
    {
      id: "alert-1",
      eventType: "booking_not_imported",
      channel: "Airbnb",
      roomTypeName: "Garden Room",
      dateFrom: "2027-03-05",
      dateTo: "2027-03-07",
      reference: "HMABC123",
      errorType: "operational_inventory_unavailable",
      firstOccurredAt: at(9, 14),
      acknowledgedAt: null,
    },
  ],
};

/** VAY-2744: "Mark as solved", its question and Undo, as the page's hook hands them over. */
const solverOf = (state: Partial<ProblemSolver> = {}): ProblemSolver => ({
  asking: null,
  returned: null,
  solving: null,
  solved: null,
  error: null,
  press: vi.fn(),
  answer: vi.fn(),
  undo: vi.fn(),
  ...state,
});

function render(view: View, canSolve = true, solver = solverOf()) {
  let renderer!: ReactTestRenderer;
  act(() => {
    renderer = create(
      <ChannelManagerView view={view} canSolve={canSolve} solver={solver} now={now} />,
    );
  });
  return renderer.root;
}

// Intl puts thin spaces around a date range's dash; compare with plain ones.
const text = (node: ReactTestInstance | string): string =>
  typeof node === "string"
    ? node.replace(/[\u2009\u202f]/g, " ")
    : node.children.map(text).join("");
const buttons = (root: ReactTestInstance) => root.findAllByType("button").map(text);
const section = (root: ReactTestInstance, label: string) =>
  root.find((node) => node.type === "section" && node.props["aria-label"] === label);

describe("Channel manager page (VAY-2606, view only)", () => {
  it("shows a connected hotel with nothing to do, and no button that changes anything", () => {
    const root = render(connected);
    const page = text(root);
    expect(page).toContain("Connected");
    const channels = text(section(root, "Where your rooms sell"));
    expect(channels).toContain("Booking.comProperty 4417201 · 3 roomsSelling+12%");
    expect(channels).toContain("Airbnb3 listingsSelling+10%");
    expect(page).toContain("To change a markup or add a channel, contact the vayada team.");
    const rooms = text(section(root, "Rooms on Booking.com and Airbnb"));
    expect(rooms).toContain("Garden RoomRoom onlyUp to 2Selling");
    expect(rooms).toContain("Lake LoftRoom onlyUp to 4Not selling");
    expect(rooms).toContain(
      "Lake Loft has no open nights in the next 12 months. Open nights in the calendar to sell it.",
    );
    const sync = text(section(root, "Sync"));
    expect(sync).toContain("Up to date · last sent today, 14:02");
    expect(sync).toContain("Up to date · last checked today, 14:10");
    expect(sync).toContain("Latest: Booking.com, Garden Room, Dec 12");
    expect(text(section(root, "Problems"))).toContain("Nothing needs your attention.");
    expect(buttons(root)).toEqual([]);
    expect(page).not.toMatch(/Sync now|Enable connection|Open channel settings/);
  });

  it("says which rates are turned off in Rooms & Rates (VAY-2705)", () => {
    const off = (targetId: string, roomTypeName: string) => ({
      ...connected.rooms[0]!,
      targetId,
      roomTypeName,
      selling: false,
      notSellingReason: "switched_off" as const,
    });
    const one = text(
      section(
        render({ ...connected, rooms: [...connected.rooms, off("t4", "Garden Room")] }),
        "Rooms on Booking.com and Airbnb",
      ),
    );
    expect(one).toContain(
      "A rate of Garden Room is turned off in Rooms & Rates, so Booking.com and Airbnb don't sell it. Turn it on to sell it there again.",
    );
    // Counted by rate: two of the same room.
    const two = text(
      section(
        render({
          ...connected,
          rooms: [...connected.rooms, off("t4", "Garden Room"), off("t5", "Garden Room")],
        }),
        "Rooms on Booking.com and Airbnb",
      ),
    );
    expect(two).toContain(
      "2 rates of Garden Room are turned off in Rooms & Rates, so Booking.com and Airbnb don't sell them. Turn them on to sell them there again.",
    );
    // Not one of the other notes.
    expect(two).not.toContain("isn't on sale there yet");
    expect(text(section(render(connected), "Rooms on Booking.com and Airbnb"))).not.toContain(
      "turned off",
    );
  });

  it("says which rates are no longer in Rooms & Rates, and which the price sync closed (VAY-2711)", () => {
    const closed = (
      targetId: string,
      roomTypeName: string,
      notSellingReason: "offer_removed" | "closed_by_sync",
    ) => ({ ...connected.rooms[0]!, targetId, roomTypeName, selling: false, notSellingReason });
    const notes = text(
      section(
        render({
          ...connected,
          rooms: [
            ...connected.rooms,
            closed("t4", "Garden Room", "offer_removed"),
            closed("t5", "Lake Loft", "closed_by_sync"),
            closed("t6", "Lake Loft", "closed_by_sync"),
          ],
        }),
        "Rooms on Booking.com and Airbnb",
      ),
    );
    expect(notes).toContain(
      "A rate of Garden Room is no longer in Rooms & Rates, so Booking.com and Airbnb don't sell it.",
    );
    expect(notes).toContain(
      "2 rates of Lake Loft are closed on Booking.com and Airbnb for the next 12 months, usually because their meals, guests or currency changed in Rooms & Rates. Contact the vayada team to sell them there again.",
    );
    expect(notes).not.toContain("turned off");
    const one = text(
      section(
        render({
          ...connected,
          rooms: [
            ...connected.rooms,
            closed("t4", "Garden Room", "offer_removed"),
            closed("t5", "Garden Room", "offer_removed"),
            closed("t6", "Lake Loft", "closed_by_sync"),
          ],
        }),
        "Rooms on Booking.com and Airbnb",
      ),
    );
    expect(one).toContain(
      "2 rates of Garden Room are no longer in Rooms & Rates, so Booking.com and Airbnb don't sell them.",
    );
    expect(one).toContain(
      "A rate of Lake Loft is closed on Booking.com and Airbnb for the next 12 months, usually because its meals, guests or currency changed in Rooms & Rates. Contact the vayada team to sell it there again.",
    );
    const plain = text(section(render(connected), "Rooms on Booking.com and Airbnb"));
    expect(plain).not.toContain("no longer in Rooms & Rates");
    expect(plain).not.toContain("closed on Booking.com and Airbnb");
  });

  it("words problems plainly and lets an account admin mark one as solved", () => {
    const solver = solverOf();
    const root = render(withProblems, true, solver);
    expect(text(root)).toContain("Needs attention");
    const problems = text(section(root, "Problems"));
    expect(problems).toContain("2 open");
    expect(problems).not.toContain("only account admins");
    expect(problems).toContain("A booking from Airbnb couldn't be added");
    expect(problems).toContain(
      "Garden Room is already booked for Mar 5 – 7, 2027, so this stay is sold twice. Move one guest to another room, or ask Airbnb to cancel.",
    );
    expect(problems).toContain("Airbnb · Garden Room · Mar 5 – 7, 2027 · first seen today, 09:14");
    expect(problems).toContain("New prices haven't reached Booking.com and Airbnb yet");
    expect(problems).toContain("We try again by ourselves, next at 14:30. Nothing to do for now.");
    expect(text(section(root, "Sync"))).toContain(
      "Trying again by itself · last sent today, 13:40",
    );
    // Only the booking problem can be solved; the prices clear by themselves.
    expect(buttons(root)).toEqual(["Mark as solved"]);
    expect(
      root.findAll((node) => node.type === "a" && node.props.href === "/calendar").map(text),
    ).toEqual(["Open calendar"]);
    act(() => root.findByType("button").props.onClick());
    expect(solver.press).toHaveBeenCalledWith(
      expect.objectContaining({ alertId: "alert-1", ask: "doubleBooking" }),
    );
  });

  // VAY-2744: the guest of a booking that couldn't be added isn't in the PMS: the hotel answers first.
  it("asks inside the card before a double booking is solved, then offers Undo", () => {
    const solver = solverOf({ asking: "alert-1" });
    const root = render(withProblems, true, solver);
    const problems = text(section(root, "Problems"));
    expect(problems).toContain("Has one of the two guests been moved or cancelled?");
    // The question takes the place of the card's buttons.
    expect(buttons(root)).toEqual(["Yes, it's solved", "Not yet"]);
    act(() => root.findAllByType("button")[0]!.props.onClick());
    expect(solver.answer).toHaveBeenCalledWith(
      expect.objectContaining({ alertId: "alert-1" }),
      true,
    );
    act(() => root.findAllByType("button")[1]!.props.onClick());
    expect(solver.answer).toHaveBeenCalledWith(
      expect.objectContaining({ alertId: "alert-1" }),
      false,
    );

    const solved = solverOf({ solved: "alert-1" });
    const after = render({ ...withProblems, problems: [] }, true, solved);
    const status = after.find((node) => node.props.role === "status" && node.type === "div");
    expect(text(status)).toBe("Marked as solvedUndo");
    act(() => after.findByType("button").props.onClick());
    expect(solved.undo).toHaveBeenCalled();
  });

  it("asks a plainer question when a booking couldn't be added for another reason", () => {
    const other: View = {
      ...withProblems,
      problems: [{ ...withProblems.problems[0]!, errorType: "operational_mapping_unavailable" }],
    };
    const root = render(other, true, solverOf({ asking: "alert-1" }));
    expect(text(section(root, "Problems"))).toContain(
      "Is the guest in your PMS now, or was the booking cancelled?",
    );
  });

  it("shows staff the same problems without Mark as solved", () => {
    const root = render(withProblems, false);
    expect(text(section(root, "Problems"))).toContain(
      "2 open · only account admins and Rooms & Rates staff can mark them as solved",
    );
    expect(buttons(root)).toEqual([]);
    expect(
      root.findAll((node) => node.type === "a" && node.props.href === "/calendar"),
    ).toHaveLength(1);
  });

  // VAY-2622: a refused OTA booking can be imported again, at most 3 times.
  describe("Retry import", () => {
    const refused = (recoveryRound: number, recoveryRunning: boolean): View => ({
      ...connected,
      problems: [{ ...withProblems.problems[0]!, recoveryRound, recoveryRunning }],
    });
    const renderRetry = (
      view: View,
      options: { canRetryImport?: boolean; canSolve?: boolean; error?: string } = {},
    ) => {
      const onRetryImport = vi.fn();
      let renderer!: ReactTestRenderer;
      act(() => {
        renderer = create(
          <ChannelManagerView
            view={view}
            canSolve={options.canSolve ?? false}
            solver={solverOf()}
            canRetryImport={options.canRetryImport ?? true}
            retryingImport={null}
            retryImportError={options.error ?? null}
            onRetryImport={onRetryImport}
            now={now}
          />,
        );
      });
      return { root: renderer.root, onRetryImport };
    };

    it("offers Retry import to Rooms & Rates staff and sends the problem's round", () => {
      const { root, onRetryImport } = renderRetry(refused(1, false));
      expect(buttons(root)).toEqual(["Retry import"]);
      act(() => root.findByType("button").props.onClick());
      expect(onRetryImport).toHaveBeenCalledWith("alert-1", 1);
    });

    it("shows a running import instead of the button, and stops after 3 rounds", () => {
      const running = renderRetry(refused(1, true)).root;
      expect(buttons(running)).toEqual([]);
      expect(text(section(running, "Problems"))).toContain("Importing again…");
      const usedUp = renderRetry(refused(3, false)).root;
      expect(buttons(usedUp)).toEqual([]);
      expect(text(section(usedUp, "Problems"))).toContain(
        "Tried 3 times · contact the vayada team",
      );
    });

    it("offers nothing for a stay already checked in or out here", () => {
      const finished: View = {
        ...connected,
        problems: [
          {
            ...withProblems.problems[0]!,
            errorType: "operational_booking_terminal",
            recoveryRound: 0,
            recoveryRunning: false,
          },
        ],
      };
      expect(buttons(renderRetry(finished).root)).toEqual([]);
    });

    it("hides it from staff without the right, and says when a retry couldn't start", () => {
      expect(buttons(renderRetry(refused(0, false), { canRetryImport: false }).root)).toEqual([]);
      const failed = renderRetry(refused(0, false), {
        error: "channelManager.problems.retryImportError",
      }).root;
      expect(text(section(failed, "Problems"))).toContain(
        "The import couldn't be started. Try again.",
      );
    });
  });

  // VAY-2625: Sync now, prices and availability (Paper "VAY-2625 Sync now", approved 2026-12-01).
  describe("Sync now", () => {
    const renderSync = (
      view: View,
      options: { canSyncNow?: boolean; syncNow?: SyncNowState } = {},
    ) => {
      const onSyncNow = vi.fn();
      let renderer!: ReactTestRenderer;
      act(() => {
        renderer = create(
          <ChannelManagerView
            view={view}
            canSolve={false}
            solver={solverOf()}
            canSyncNow={options.canSyncNow ?? true}
            syncNow={options.syncNow ?? "idle"}
            onSyncNow={onSyncNow}
            now={now}
          />,
        );
      });
      return { root: renderer.root, onSyncNow };
    };
    const running = (status: "queued" | "running" = "running"): View => ({
      ...connected,
      sync: {
        ...connected.sync,
        prices: { ...connected.sync.prices, run: { status, acceptedAt: at(14, 16) } },
      },
    });
    const pricesFailed: View = {
      ...connected,
      sync: {
        ...connected.sync,
        prices: { status: "failed", lastSuccessAt: at(23, 10, 1), retryAt: null },
      },
    };

    it("offers Sync now in the Sync card to those who may press it", () => {
      const { root, onSyncNow } = renderSync(connected);
      expect(buttons(root)).toEqual(["Sync now"]);
      expect(text(section(root, "Sync"))).toContain(
        "Changes go out by themselves. Sync now sends anything that hasn't gone out yet.",
      );
      act(() => root.findByType("button").props.onClick());
      expect(onSyncNow).toHaveBeenCalledTimes(1);

      const viewOnly = renderSync(connected, { canSyncNow: false }).root;
      expect(buttons(viewOnly)).toEqual([]);
      expect(text(section(viewOnly, "Sync"))).toContain("You don't need to press anything.");
    });

    it("shows a sync that is queued or running instead of the button, to everyone", () => {
      for (const canSyncNow of [true, false]) {
        const root = renderSync(running(), { canSyncNow }).root;
        expect(buttons(root)).toEqual([]);
        const sync = text(section(root, "Sync"));
        expect(sync).toContain("Sending changes now · started today, 14:16");
        expect(sync).toContain("Syncing…");
      }
      expect(buttons(renderSync(running("queued")).root)).toEqual([]);
      // The press itself is on its way.
      expect(buttons(renderSync(connected, { syncNow: "sending" }).root)).toEqual([]);
    });

    it("says when a press joined the running sync, and how the sync ended", () => {
      const joined = text(section(renderSync(running(), { syncNow: "joined" }).root, "Sync"));
      expect(joined).toContain(
        "A sync was already running, so yours joined it. No need to press again.",
      );
      expect(joined).not.toContain("Sync finished");

      const done = renderSync(connected, { syncNow: "done" }).root;
      expect(text(section(done, "Sync"))).toContain(
        "Up to date · last sent today, 14:02Sync nowSync finished. Only what had changed was sent.",
      );
      expect(text(section(renderSync(pricesFailed, { syncNow: "failed" }).root, "Sync"))).toContain(
        "The sync didn't go through. Try again, or contact the vayada team if it keeps failing.",
      );
      expect(
        text(section(renderSync(connected, { syncNow: "notStarted" }).root, "Sync")),
      ).toContain("Sync now couldn't start. Try again in a moment.");
    });

    it("puts Sync now on the problem card when prices don't go out", () => {
      const root = renderSync(pricesFailed).root;
      const problems = text(section(root, "Problems"));
      expect(problems).toContain("New prices aren't reaching Booking.com and Airbnb");
      expect(problems).toContain(
        "Press Sync now to send them again. If it keeps failing, contact the vayada team.",
      );
      expect(buttons(root)).toEqual(["Sync now", "Sync now"]);

      const viewOnly = renderSync(pricesFailed, { canSyncNow: false }).root;
      expect(text(section(viewOnly, "Problems"))).toContain(
        "Booking.com and Airbnb keep showing your previous prices and open nights. Contact the vayada team.",
      );
      expect(buttons(viewOnly)).toEqual([]);
    });

    it("says Channex refused the update, with no Sync now on the card (VAY-2432)", () => {
      const refused: View = {
        ...pricesFailed,
        sync: { ...pricesFailed.sync, prices: { ...pricesFailed.sync.prices, refused: true } },
      };
      const root = renderSync(refused).root;
      const problems = text(section(root, "Problems"));
      expect(problems).toContain("New prices aren't reaching Booking.com and Airbnb");
      expect(problems).toContain("Channex refused the last update. Contact the vayada team.");
      expect(problems).not.toContain("Press Sync now");
      // The Sync card keeps its own button; the problem card offers none.
      expect(buttons(root)).toEqual(["Sync now"]);
    });

    it("reads in German", () => {
      i18n.lang = "de";
      try {
        expect(buttons(renderSync(connected).root)).toEqual(["Jetzt abgleichen"]);
      } finally {
        i18n.lang = "en";
      }
    });
  });

  it("asks the hotel to cancel a hand-entered copy when the OTA cancels an unlinked booking (VAY-2622)", () => {
    const cancelled: View = {
      ...connected,
      problems: [
        {
          ...withProblems.problems[0]!,
          channel: "BookingCom",
          eventType: "booking_cancel_unlinked",
          errorType: "cancel_without_pms_booking",
        },
      ],
    };
    const root = render(cancelled);
    const problems = text(section(root, "Problems"));
    expect(problems).toContain("Booking.com cancelled a booking that isn't linked to your PMS");
    expect(problems).toContain(
      "Booking.com cancelled this booking (reference HMABC123). It was never added to your PMS automatically. If you added it by hand, cancel it in your PMS too, so the room can be sold again. Then mark it as solved.",
    );
    expect(buttons(root)).toEqual(["Mark as solved"]);
    expect(
      root.findAll((node) => node.type === "a" && node.props.href === "/calendar").map(text),
    ).toEqual(["Open calendar"]);
  });

  it("tells the hotel when an OTA change moved a booking off the room it chose (VAY-2665)", () => {
    const moved: View = {
      ...connected,
      problems: [
        {
          ...withProblems.problems[0]!,
          channel: "BookingCom",
          eventType: "booking_room_changed",
          errorType: "chosen_room_not_free",
        },
      ],
    };
    const root = render(moved);
    const problems = text(section(root, "Problems"));
    expect(problems).toContain("Booking.com changed a booking, and it moved to another room");
    expect(problems).toContain(
      "Booking.com changed this booking (reference HMABC123). The room you had chosen isn't free for the new nights, so the booking now has another free room. Check the room in the calendar, then mark it as solved.",
    );
    expect(buttons(root)).toEqual(["Mark as solved"]);
    expect(
      root.findAll((node) => node.type === "a" && node.props.href === "/calendar").map(text),
    ).toEqual(["Open calendar"]);
  });

  it.each([
    [
      "channex_shows_more",
      "Channex shows more free rooms than your PMS",
      "Channex shows more free rooms than your PMS for these nights, even after we tried to send your PMS's numbers again.",
    ],
    [
      "channex_shows_fewer",
      "Channex shows fewer free rooms than your PMS",
      "A booking may be missing here: check your channels' extranets for these nights.",
    ],
  ])(
    "says when Channex keeps showing another number of free rooms (%s, VAY-2623)",
    (errorType, title, body) => {
      const drift: View = {
        ...connected,
        problems: [
          {
            ...withProblems.problems[0]!,
            channel: null,
            reference: null,
            eventType: "availability_drift",
            errorType,
          },
        ],
      };
      const root = render(drift);
      const problems = text(section(root, "Problems"));
      expect(problems).toContain(title);
      expect(problems).toContain(body);
      expect(problems).toContain("This closes by itself once Channex matches your PMS.");
      expect(buttons(root)).toEqual(["Mark as solved"]);
    },
  );

  it("says when only some rooms went out or new bookings aren't checked, without claiming retries", () => {
    const root = render({
      ...connected,
      sync: {
        prices: { status: "partial", lastSuccessAt: at(14, 2), retryAt: null },
        bookings: { status: "failed", lastCheckedAt: at(9, 14), latest: null },
      },
      problems: [
        {
          ...withProblems.problems[0]!,
          id: "alert-2",
          eventType: "non_acked_booking",
          channel: "BookingCom",
          errorType: null,
        },
      ],
    });
    expect(text(root)).toContain("Needs attention");
    const problems = text(section(root, "Problems"));
    expect(problems).toContain("3 open");
    expect(problems).toContain("Some rooms' prices didn't reach Booking.com and Airbnb");
    expect(problems).toContain("New bookings aren't coming in");
    expect(problems).toContain(
      "We haven't been able to check Booking.com and Airbnb for new bookings since today, 09:14.",
    );
    expect(problems).toContain("A booking from Booking.com is still being confirmed");
    expect(problems).toContain(
      "If it isn't in your PMS, find it in your Booking.com extranet (reference HMABC123)",
    );
    expect(problems).not.toContain("Nothing to do for now");
    const sync = text(section(root, "Sync"));
    expect(sync).toContain("Some rooms left out · last sent today, 14:02");
    expect(sync).toContain("Not working · last checked today, 09:14");
  });

  it("asks a hotel without a connection to contact the vayada team", () => {
    const root = render({
      ...connected,
      connection: { status: "disconnected" },
      channels: { status: "unavailable" },
      rooms: [],
    });
    expect(text(root)).toContain("Not connected");
    expect(text(root)).toContain("Booking.com and Airbnb aren't connected yet");
    const link = root.find((node) => node.type === "a" && text(node) === "Contact the vayada team");
    expect(link.props.href).toBe("https://vayada.com/contact");
    expect(link.props.target).toBe("_blank");
    expect(root.findAll((node) => node.props["aria-label"] === "Where your rooms sell")).toEqual(
      [],
    );
  });

  // VAY-2659: screen 6 puts the self-serve channel cards above the sections.
  it("shows self-serve cards above the sections, in place of the channel list, and alone when asked", () => {
    const renderOf = (props: Partial<React.ComponentProps<typeof ChannelManagerView>>) => {
      let renderer!: ReactTestRenderer;
      act(() => {
        renderer = create(
          <ChannelManagerView view={connected} canSolve solver={solverOf()} now={now} {...props} />,
        );
      });
      return renderer.root;
    };
    const cards = <section aria-label="Self-serve cards">cards</section>;
    const page = renderOf({ top: cards, hideChannels: true });
    expect(text(section(page, "Self-serve cards"))).toBe("cards");
    expect(page.findAll((node) => node.props["aria-label"] === "Where your rooms sell")).toEqual(
      [],
    );
    expect(text(section(page, "Sync"))).toContain("Up to date");
    // A note above the page keeps the channel list.
    expect(text(section(renderOf({ top: cards }), "Where your rooms sell"))).toContain(
      "Booking.com",
    );
    // A screen opened from the cards takes the sections' place.
    const alone = renderOf({ top: cards, topOnly: true, hideChannels: true });
    expect(alone.findAll((node) => node.props["aria-label"] === "Sync")).toEqual([]);
    // Not connected (yet): the cards, without "contact the vayada team".
    const notYet = renderOf({
      view: {
        ...connected,
        connection: { status: "disconnected" },
        channels: { status: "unavailable" },
        rooms: [],
      },
      top: cards,
      hideChannels: true,
    });
    expect(text(notYet)).not.toContain("Booking.com and Airbnb aren't connected yet");
    expect(text(section(notYet, "Self-serve cards"))).toBe("cards");
  });

  it("still shows the rest of the page when Channex can't be read", () => {
    const root = render({ ...connected, channels: { status: "unavailable" } });
    expect(text(section(root, "Where your rooms sell"))).toContain(
      "Booking.com and Airbnb couldn't be read just now.",
    );
    expect(text(root)).toContain("Garden Room");
  });

  it("reads in German", () => {
    i18n.lang = "de";
    try {
      const root = render(withProblems, false);
      expect(text(root)).toContain("Braucht Aufmerksamkeit");
      expect(text(root)).toContain(
        "nur Konto-Admins und Mitarbeitende mit Zimmer & Preise können sie als gelöst markieren",
      );
      expect(text(root)).toContain("Eine Buchung von Airbnb konnte nicht angelegt werden");
    } finally {
      i18n.lang = "en";
    }
  });
});

describe("markup as the page shows it", () => {
  const t = (key: string) =>
    ({
      "channelManager.channels.markupNone": "None",
      "channelManager.channels.markupVaries": "Varies by room",
      "channelManager.channels.markupThen": "then",
    })[key] ?? key;

  it.each([
    [{ kind: "rules", rules: [], currency: "EUR" }, "None"],
    [
      { kind: "rules", rules: [{ operation: "increase_by_percent", value: "12" }], currency: null },
      "+12%",
    ],
    [
      {
        kind: "rules",
        rules: [{ operation: "decrease_by_percent", value: "2.5" }],
        currency: null,
      },
      "−2.5%",
    ],
    [
      {
        kind: "rules",
        rules: [{ operation: "increase_by_percent", value: "21.17" }],
        currency: "EUR",
      },
      "+21.17%",
    ],
    [
      {
        kind: "rules",
        rules: [
          { operation: "increase_by_percent", value: "5.00" },
          { operation: "increase_by_amount", value: "12.00" },
        ],
        currency: "EUR",
      },
      "+5% then +€12.00",
    ],
    [{ kind: "varies" }, "Varies by room"],
    [{ kind: "unknown" }, "—"],
  ] as const)("%j reads %s", (markup, expected) => {
    expect(markupText(markup, "en", t)).toBe(expected);
  });
});
