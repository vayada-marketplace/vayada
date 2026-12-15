import React from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";

const i18n = vi.hoisted(() => ({ lang: "en" as "en" | "de" }));
vi.mock("@/lib/i18n", async () => {
  const catalogs = {
    en: (await import("../../messages/en.json")).default as Record<string, string>,
    de: (await import("../../messages/de.json")).default as Record<string, string>,
  };
  // As the app's translate: the catalog's text with {params} filled in, the key when it's missing.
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

import { ApiErrorResponse } from "@/services/api/client";
import type { SelfServeSetup, SelfServeSetupFailure } from "@/services/channelManager/selfServe";

import { SelfServeScreens, selfServeErrorKey, type AvailableReadiness } from "./SelfServeScreens";

afterEach(() => {
  i18n.lang = "en";
});

const ready: AvailableReadiness = {
  available: true,
  owner: true,
  canStart: true,
  refusal: null,
  ready: true,
  checks: {
    rooms: { ok: true, roomTypes: 4, rooms: 11, withoutRooms: [] },
    prices: { ok: true, gaps: [], withoutPrice: [], unsupported: [], unsupportedRooms: [] },
    calendar: { ok: true, through: "2027-12-12", problem: null },
    timeZoneAndCurrency: { ok: true, timeZone: "Asia/Makassar", currency: "IDR", problem: null },
  },
};

const notReady: AvailableReadiness = {
  ...ready,
  canStart: false,
  ready: false,
  checks: {
    ...ready.checks,
    rooms: { ok: true, roomTypes: 1, rooms: 1, withoutRooms: ["Staff Room"] },
    prices: {
      ok: false,
      gaps: [],
      withoutPrice: ["Garden Suite"],
      unsupported: [],
      unsupportedRooms: [],
    },
    calendar: { ok: false, through: "2027-12-12", problem: "not_open" },
  },
};

const setup = (overrides: Partial<SelfServeSetup> = {}): SelfServeSetup => ({
  propertyId: "property-1",
  step: "create_rates",
  status: "running",
  failureCode: null,
  attempt: 1,
  stepStartedAt: "2026-12-12T10:00:00.000Z",
  salesOpenedAt: null,
  createdAt: "2026-12-12T09:58:00.000Z",
  updatedAt: "2026-12-12T10:00:30.000Z",
  progress: { roomTypes: { done: 4, total: 4 }, rates: { done: 2, total: 4 } },
  ...overrides,
});

function render(props: React.ComponentProps<typeof SelfServeScreens>) {
  let renderer!: ReactTestRenderer;
  act(() => {
    renderer = create(<SelfServeScreens {...props} />);
  });
  return renderer.root;
}

const text = (node: ReactTestInstance | string): string =>
  typeof node === "string" ? node : node.children.map(text).join("");
const buttons = (root: ReactTestInstance) => root.findAllByType("button");
const links = (root: ReactTestInstance) =>
  root.findAllByType("a").map((link) => [text(link), link.props.href as string]);
const rows = (root: ReactTestInstance) => root.findAllByType("li").map(text);

describe("Self-serve screen 1: the ready check (VAY-2659)", () => {
  it("lets the owner start once every check is green", () => {
    const onStart = vi.fn();
    const root = render({ readiness: ready, setup: null, onStart });
    expect(text(root)).toContain("Sell on Booking.com and Airbnb");
    expect(rows(root)).toEqual([
      "Rooms: Done4 room types, 11 rooms",
      "Prices: DonePublished for every room type",
      "Calendar: DoneOpen for the next 12 months, opens further by itself",
      "Time zone and currency: DoneAsia/Makassar · IDR",
      "Booking.com and Airbnb accounts: Good to knowYou'll need your Booking.com hotel ID and your Airbnb login.",
    ]);
    const [start] = buttons(root);
    expect(text(start)).toBe("Start connecting");
    expect(start.props.disabled).toBe(false);
    expect(text(root)).not.toContain("Every check has to be green first.");
    act(() => start.props.onClick());
    expect(onStart).toHaveBeenCalledTimes(1);
  });

  it("says what to fix, links where to fix it, and keeps Start off until it's done", () => {
    const root = render({ readiness: notReady, setup: null });
    expect(rows(root).slice(0, 3)).toEqual([
      "Rooms: Done1 room type, 1 roomStaff Room has no rooms, so it won't sell on Booking.com or Airbnb.",
      "Prices: Needs a changeGarden Suite has no published price yet.Set prices",
      "Calendar: Needs a changeOpen your calendar through December 12, 2027.Calendar settings",
    ]);
    expect(links(root)).toEqual([
      ["Set prices", "/rooms"],
      ["Calendar settings", "/settings/calendar"],
    ]);
    const [start] = buttons(root);
    expect(start.props.disabled).toBe(true);
    expect(text(root)).toContain("Every check has to be green first.");
  });

  it("words every price gap and the other checks' problems", () => {
    const root = render({
      readiness: {
        ...notReady,
        checks: {
          rooms: { ok: false, roomTypes: 0, rooms: 0, withoutRooms: [] },
          prices: {
            ok: false,
            gaps: ["placeholder", "rooms_changed", "terms_changed", "payments_changed"],
            withoutPrice: ["Garden Suite", "Villa"],
            unsupported: ["Family Room"],
            unsupportedRooms: [{ roomTypeId: "family", name: "Family Room", reasons: [] }],
          },
          calendar: { ok: false, through: null, problem: "auto_open_off" },
          timeZoneAndCurrency: {
            ok: false,
            timeZone: null,
            currency: "EUR",
            problem: "time_zone_missing",
          },
        },
      },
      setup: null,
    });
    const page = text(root);
    expect(page).toContain("Add a room type with at least one room.");
    expect(page).toContain("Your prices are still the first example prices. Set your real prices.");
    expect(page).toContain(
      "Your rooms changed after your prices were saved. Save your prices again.",
    );
    expect(page).toContain("Your booking terms changed after your prices were saved.");
    expect(page).toContain("Your payment settings changed after your prices were saved.");
    expect(page).toContain("Garden Suite and Villa have no published prices yet.");
    expect(page).toContain(
      "Family Room has a price Channex can't take, such as a price for children.",
    );
    expect(page).toContain("Turn on “Auto-open future calendar” with a rolling window");
    expect(page).toContain("Set your hotel's time zone.");
    expect(links(root)).toEqual([
      ["Rooms & Rates", "/rooms"],
      ["Set prices", "/rooms"],
      ["Calendar settings", "/settings/calendar"],
      ["Property settings", "/settings/property"],
    ]);
  });

  // VAY-2670: the pilot's Prices row said "a price for children" while the real cause was the adult age.
  const refusedPrices = (reasons: Record<string, readonly string[]>) => {
    const prices = {
      ok: false,
      gaps: [] as never[],
      withoutPrice: [] as string[],
      unsupported: Object.keys(reasons),
      unsupportedRooms: Object.entries(reasons).map(([name, list], index) => ({
        roomTypeId: `room-type-${index + 1}`,
        name,
        reasons: list,
      })),
    };
    return { ...notReady, checks: { ...notReady.checks, prices } } as AvailableReadiness;
  };

  it("names the fix for each refused price, room by room, each opening that room's prices", () => {
    const root = render({
      readiness: refusedPrices({
        // Given in the other order: the adult age comes first.
        "Test Room": ["priced_children", "adult_age_under_18"],
        Villa: ["priced_children"],
        Loft: ["priced_child_meals"],
      }),
      setup: null,
    });
    expect(links(root)).toEqual(
      expect.arrayContaining([
        [
          "Test Room: set “Children under” to 18 so Channex can sell it.",
          "/rooms/room-type-1?tab=prices",
        ],
        ["Test Room: make child prices 0 so Channex can sell it.", "/rooms/room-type-1?tab=prices"],
        ["Villa: make child prices 0 so Channex can sell it.", "/rooms/room-type-2?tab=prices"],
        [
          "Loft: make the meal price for children 0 so Channex can sell it.",
          "/rooms/room-type-3?tab=prices",
        ],
      ]),
    );
    const page = text(root);
    expect(page.indexOf("Test Room: set")).toBeLessThan(page.indexOf("Test Room: make"));
    expect(page).not.toContain("a price Channex can't take");
  });

  it("keeps today's sentence for a reason it doesn't know, and when the API sends no reasons", () => {
    const root = render({
      readiness: refusedPrices({ "Test Room": ["adult_age_under_18"], Villa: ["a_new_reason"] }),
      setup: null,
    });
    const page = text(root);
    expect(page).toContain("Test Room: set “Children under” to 18 so Channex can sell it.");
    expect(page).toContain("Villa has a price Channex can't take, such as a price for children.");
    expect(page).not.toContain("Test Room has a price");
    // An API without the field yet: names only, as before.
    const before = render({
      readiness: {
        ...notReady,
        checks: {
          ...notReady.checks,
          // Only while a release rolls out, so the type doesn't have it.
          prices: {
            ok: false,
            gaps: [],
            withoutPrice: [],
            unsupported: ["Test Room"],
          } as unknown as AvailableReadiness["checks"]["prices"],
        },
      },
      setup: null,
    });
    expect(text(before)).toContain(
      "Test Room has a price Channex can't take, such as a price for children.",
    );
  });

  it("says once what the change does to direct bookings", () => {
    const note = "This also applies to direct bookings";
    const page = (reasons: Record<string, readonly string[]>) =>
      text(render({ readiness: refusedPrices(reasons), setup: null }));
    const both = page({ Villa: ["adult_age_under_18"], Loft: ["priced_children"] });
    expect(both.split(note)).toHaveLength(2);
    expect(both).toContain(`${note}: guests up to 17 then stay free there too.`);
    // Only a child's meal becomes free.
    const meals = page({ Villa: ["priced_child_meals"] });
    expect(meals).toContain(`${note}.`);
    expect(meals).not.toContain("stay free");
    expect(page({ Villa: ["a_new_reason"] })).not.toContain(note);
  });

  it("names the fix in German", () => {
    i18n.lang = "de";
    const page = text(
      render({
        readiness: refusedPrices({ "Test Room": ["adult_age_under_18", "priced_children"] }),
        setup: null,
      }),
    );
    expect(page).toContain(
      "Test Room: Stellen Sie „Kinder unter“ auf 18, damit Channex es verkaufen kann.",
    );
    expect(page).toContain(
      "Test Room: Setzen Sie die Kinderpreise auf 0, damit Channex es verkaufen kann.",
    );
    expect(page).toContain(
      "Das gilt auch für Direktbuchungen: Gäste bis 17 Jahre übernachten dann auch dort kostenlos.",
    );
  });

  it("asks to reload, without a link, when prices or the calendar couldn't be read", () => {
    const root = render({
      readiness: {
        ...notReady,
        checks: {
          ...ready.checks,
          prices: {
            ok: false,
            gaps: ["unavailable"],
            withoutPrice: [],
            unsupported: [],
            unsupportedRooms: [],
          },
          calendar: { ok: false, through: null, problem: "unavailable" },
        },
      },
      setup: null,
    });
    expect(text(root)).toContain("Your prices couldn't be checked just now. Reload the page");
    expect(text(root)).toContain("Your calendar couldn't be checked just now. Reload the page");
    expect(links(root)).toEqual([]);
  });

  it("says only that prices aren't published, before a first publication", () => {
    const root = render({
      readiness: {
        ...notReady,
        checks: {
          ...ready.checks,
          prices: {
            ok: false,
            gaps: ["not_published"],
            withoutPrice: ["A", "B"],
            unsupported: [],
            unsupportedRooms: [],
          },
        },
      },
      setup: null,
    });
    expect(rows(root)[1]).toBe("Prices: Needs a changeYour prices aren't published yet.Set prices");
  });

  it("shows staff the same checks, read-only, and asks them to get the owner", () => {
    const root = render({ readiness: { ...ready, owner: false, canStart: false }, setup: null });
    expect(text(root)).toContain(
      "Only the account owner can connect channels. You can see each step here once they start.",
    );
    expect(text(root)).toContain("Ask the owner to connect");
    expect(rows(root)).toHaveLength(5);
    expect(buttons(root)).toEqual([]);
  });

  it("says in plain words why a hotel can't connect itself, with no checks and no Start", () => {
    for (const [refusal, words] of [
      ["channex_connected", "already connected to Channex"],
      ["channex_binding_retained", "was connected to Channex before"],
      ["imported_hotel", "came from another system"],
      ["channex_enable_pending", "Airbnb import is still preparing"],
      ["hotel_not_active", "isn't live yet"],
      ["reserved_test_property", "This is a test property"],
    ] as const) {
      const root = render({
        readiness: { ...ready, refusal, ready: false, canStart: false },
        setup: null,
      });
      expect(text(root)).toContain(words);
      expect(rows(root)).toEqual([]);
      expect(buttons(root)).toEqual([]);
      expect(links(root)).toEqual([["Contact the vayada team", "https://vayada.com/contact"]]);
    }
  });

  it("shows why Start was refused", () => {
    const root = render({
      readiness: ready,
      setup: null,
      startError: "channelManager.selfServe.error.not_ready",
    });
    expect(text(root.findByProps({ role: "alert" }))).toBe(
      "Something changed since the check. Have a look at the checks again.",
    );
  });

  it("reads in German", () => {
    i18n.lang = "de";
    const root = render({ readiness: notReady, setup: null });
    expect(text(root)).toContain("Auf Booking.com und Airbnb verkaufen");
    expect(rows(root)[1]).toBe(
      "Preise: Muss geändert werdenGarden Suite hat noch keinen veröffentlichten Preis.Preise festlegen",
    );
    expect(rows(root)[2]).toContain("Öffnen Sie Ihren Kalender bis zum 12. Dezember 2027.");
    expect(text(buttons(root)[0])).toBe("Verbindung starten");
  });
});

describe("Self-serve screen 2: set-up in Channex (VAY-2659)", () => {
  it("shows each step's progress while it runs, and that nothing sells yet", () => {
    const root = render({ readiness: ready, setup: setup() });
    expect(text(root)).toContain("Setting up your rooms in Channex");
    expect(text(root)).toContain("2 of 5 · Set up");
    expect(
      root
        .find((node) => node.props["aria-current"] === "step")
        .children.map(text)
        .join(""),
    ).toBe("2Set up");
    expect(rows(root).slice(-4)).toEqual([
      "Your hotel in Channex: Done· created",
      "Rooms: Done· 4 of 4 room types",
      "Prices: In progress· 2 of 4 rates, from your published prices",
      "Free rooms: Not started yet",
    ]);
    expect(text(root)).toContain("No channel sells anything yet.");
    expect(buttons(root)).toEqual([]);
  });

  it("counts the nights read back during the send", () => {
    const root = render({
      readiness: ready,
      setup: setup({
        step: "send",
        progress: { rates: { done: 4, total: 4 }, nights: { done: 1112, total: 1460 } },
      }),
    });
    expect(rows(root).slice(-1)).toEqual([
      "Free rooms: In progress· sending and checking, 1,112 of 1,460 checked…",
    ]);
  });

  it("ticks every step when done and says connecting opens here next, with no Continue", () => {
    const root = render({ readiness: ready, setup: setup({ step: "ready", status: "done" }) });
    expect(text(root)).toContain("Your rooms are ready in Channex");
    expect(text(root)).toContain("Connecting Booking.com and Airbnb opens here next.");
    expect(
      rows(root)
        .slice(-4)
        .every((row) => row.includes(": Done")),
    ).toBe(true);
    expect(buttons(root)).toEqual([]);
    expect(text(root)).toContain("3 of 5 · Connect");
  });

  it("keeps a finished line complete, and a stopped line without 'creating…'", () => {
    // Opening sales stores its own count of open rates under `rates`: the ticked Prices line stays 4 of 4.
    const opening = render({
      readiness: ready,
      setup: setup({
        step: "open_sales",
        status: "stopped",
        failureCode: "sales_not_opened",
        progress: { roomTypes: { done: 4, total: 4 }, rates: { done: 0, total: 4 } },
      }),
    });
    expect(rows(opening).slice(-4)).toEqual([
      "Your hotel in Channex: Done· created",
      "Rooms: Done· 4 of 4 room types",
      "Prices: Done· 4 of 4 rates, from your published prices",
      "Free rooms: Stopped",
    ]);
    const creating = render({
      readiness: ready,
      setup: setup({
        step: "create_property",
        status: "stopped",
        failureCode: "channex_property_failed",
        progress: {},
      }),
    });
    expect(rows(creating).slice(-4)[0]).toBe("Your hotel in Channex: Stopped");
    const rooms = render({
      readiness: ready,
      setup: setup({
        step: "create_room_types",
        status: "stopped",
        failureCode: "room_types_incomplete",
        progress: { roomTypes: { done: 3, total: 4 } },
      }),
    });
    expect(rows(rooms).slice(-3)[0]).toBe("Rooms: Stopped· 3 of 4 room types");
  });

  it("lets the owner retry the one step that stopped", () => {
    const onRetry = vi.fn();
    const root = render({
      readiness: ready,
      setup: setup({ step: "send", status: "stopped", failureCode: "send_failed" }),
      onRetry,
    });
    expect(rows(root).slice(-1)[0]).toContain("Free rooms: Stopped");
    const alert = text(root.findByProps({ role: "alert" }));
    expect(alert).toContain("Set-up stopped");
    expect(alert).toContain("Some nights didn't read back right from Channex.");
    expect(alert).toContain("Retry runs this step again.");
    expect(alert).toContain("If it stops again, contact the vayada team.");
    const [retry] = buttons(root);
    expect(text(retry)).toBe("Retry");
    act(() => retry.props.onClick());
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("asks staff to get the owner to retry", () => {
    const root = render({
      readiness: { ...ready, owner: false, canStart: false },
      setup: setup({
        step: "create_room_types",
        status: "stopped",
        failureCode: "room_types_failed",
      }),
    });
    expect(text(root)).toContain("Channex couldn't create your room types.");
    expect(text(root)).toContain("Ask the account owner to press Retry.");
    expect(buttons(root)).toEqual([]);
  });

  it("offers no Retry once vayada stopped the set-up", () => {
    const root = render({
      readiness: ready,
      setup: setup({ step: "ready", status: "stopped", failureCode: "revoked" }),
    });
    expect(text(root)).toContain("The vayada team stopped this set-up.");
    expect(text(root)).toContain("Contact the vayada team to connect your channels.");
    expect(buttons(root)).toEqual([]);
  });

  it("words every stop code in English and German", () => {
    const codes: SelfServeSetupFailure[] = [
      "channex_property_failed",
      "channex_property_missing",
      "channex_currency_mismatch",
      "claim_guard_missing",
      "claim_changed",
      "room_types_failed",
      "room_types_incomplete",
      "rates_failed",
      "sales_not_opened",
      "send_failed",
      "step_timed_out",
      "revoked",
    ];
    for (const lang of ["en", "de"] as const) {
      i18n.lang = lang;
      for (const failureCode of codes) {
        const root = render({
          readiness: ready,
          setup: setup({ status: "stopped", failureCode }),
        });
        expect(text(root.findByProps({ role: "alert" }))).not.toContain("channelManager.");
      }
    }
    // A code this build doesn't know yet still reads as plain words.
    i18n.lang = "en";
    const root = render({
      readiness: ready,
      setup: setup({ status: "stopped", failureCode: "brand_new" as SelfServeSetupFailure }),
    });
    expect(text(root)).toContain("Something went wrong in this step.");
  });

  it("reads in German", () => {
    i18n.lang = "de";
    const root = render({ readiness: ready, setup: setup() });
    expect(text(root)).toContain("Ihre Zimmer werden in Channex eingerichtet");
    expect(text(root)).toContain("2 von 5 · Einrichten");
    expect(rows(root).slice(-2)[0]).toBe(
      "Preise: Läuft· 2 von 4 Tarifen, aus Ihren veröffentlichten Preisen",
    );
  });
});

describe("self-serve wording (VAY-2659)", () => {
  it("has every self-serve text in both English and German", async () => {
    const en = (await import("../../messages/en.json")).default as Record<string, string>;
    const de = (await import("../../messages/de.json")).default as Record<string, string>;
    const keys = (catalog: Record<string, string>) =>
      Object.keys(catalog)
        .filter((key) => key.startsWith("channelManager.selfServe."))
        .sort();
    expect(keys(en).length).toBeGreaterThan(100);
    expect(keys(de)).toEqual(keys(en));
  });

  it("words every refusal and price gap in German", () => {
    i18n.lang = "de";
    for (const refusal of [
      "channex_connected",
      "channex_binding_retained",
      "imported_hotel",
      "channex_enable_pending",
      "hotel_not_active",
      "reserved_test_property",
    ] as const) {
      const root = render({
        readiness: { ...ready, refusal, ready: false, canStart: false },
        setup: null,
      });
      expect(text(root)).not.toContain("channelManager.");
      expect(text(root)).toContain("vayada-Team kontaktieren");
    }
    const root = render({
      readiness: {
        ...notReady,
        checks: {
          rooms: { ok: false, roomTypes: 0, rooms: 0, withoutRooms: ["A"] },
          prices: {
            ok: false,
            gaps: [
              "not_published",
              "placeholder",
              "rooms_changed",
              "terms_changed",
              "payments_changed",
              "unavailable",
            ],
            withoutPrice: [],
            unsupported: ["B"],
            unsupportedRooms: [{ roomTypeId: "b", name: "B", reasons: [] }],
          },
          calendar: { ok: false, through: null, problem: "auto_open_off" },
          timeZoneAndCurrency: {
            ok: false,
            timeZone: "Europe/Berlin",
            currency: null,
            problem: "currency_missing",
          },
        },
      },
      setup: null,
    });
    expect(text(root)).not.toContain("channelManager.");
    expect(text(root)).toContain("Wählen Sie Ihre Währung.");
  });
});

describe("selfServeErrorKey", () => {
  const refused = (status: number, code?: string) =>
    new ApiErrorResponse(status, code ? ({ code } as never) : ({} as never));
  it("words each refusal the routes answer with", () => {
    expect(selfServeErrorKey(refused(409, "not_ready"))).toBe(
      "channelManager.selfServe.error.not_ready",
    );
    expect(selfServeErrorKey(refused(409, "setup_exists"))).toBe(
      "channelManager.selfServe.error.setup_exists",
    );
    expect(selfServeErrorKey(refused(409, "not_stopped"))).toBe(
      "channelManager.selfServe.error.not_stopped",
    );
    expect(selfServeErrorKey(refused(409, "not_in_pilot"))).toBe(
      "channelManager.selfServe.error.not_in_pilot",
    );
    expect(selfServeErrorKey(refused(409, "channex_binding_exists"))).toBe(
      "channelManager.selfServe.error.channex_binding",
    );
    expect(selfServeErrorKey(refused(409, "channex_historical_binding_required"))).toBe(
      "channelManager.selfServe.error.channex_binding",
    );
    expect(selfServeErrorKey(refused(409, "revoked"))).toBe(
      "channelManager.selfServe.setup.failure.revoked",
    );
    expect(selfServeErrorKey(refused(403))).toBe("channelManager.selfServe.error.forbidden");
    expect(selfServeErrorKey(refused(409, "command_refused"))).toBe(
      "channelManager.selfServe.error.other",
    );
    expect(selfServeErrorKey(new TypeError("Failed to fetch"))).toBe(
      "channelManager.selfServe.error.other",
    );
  });
});
