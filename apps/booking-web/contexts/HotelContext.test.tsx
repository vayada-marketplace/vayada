/** @vitest-environment jsdom */
import { act, createElement, useEffect, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { NextIntlClientProvider } from "next-intl";
import { beforeEach, expect, it, vi } from "vitest";
import enMessages from "../messages/en.json";
import { ApiError } from "@/services/api/client";
import { generateColorPalette } from "@/lib/utils/colors";
import type { AgencyPage } from "@/services/api/agencyPage";
import {
  HotelProvider,
  StayHotelProvider,
  useAddons,
  useAgencyPage,
  useHotel,
  useHotelIfOnline,
  useSlug,
  useStayPath,
} from "./HotelContext";

const { getHotel, getAddons, getAgencyPage, path } = vi.hoisted(() => ({
  getHotel: vi.fn(),
  getAddons: vi.fn(),
  getAgencyPage: vi.fn(),
  path: { current: "/" },
}));

vi.mock("next/navigation", () => ({ usePathname: () => path.current }));
vi.mock("@/services/api/hotel", () => ({ hotelService: { getHotel, getAddons } }));
vi.mock("@/services/api/agencyPage", () => ({ getAgencyPage }));

const notFound = (message: string) =>
  new ApiError("Something went wrong. Please try again.", 404, {
    statusCode: 404,
    error: "Not Found",
    message,
  });

// No agency page has a hotel's address.
beforeEach(() => {
  getAgencyPage.mockRejectedValue(notFound("Agency page not found."));
});
// next/font only runs inside Next's compiler; the pairing map has its own test.
vi.mock("@vayada/fonts/brand", () => ({
  brandFontPairing: (id?: string) =>
    id === "high-end-serif"
      ? { heading: "'Heading', serif", body: "'Body', sans-serif" }
      : undefined,
}));

async function renderProvider(children: ReactNode, slug?: string) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  // The guest's language, which a test may switch before rendering again.
  const props = { locale: "en" };
  const render = () =>
    act(async () => {
      root.render(
        <NextIntlClientProvider locale="en" messages={enMessages}>
          <HotelProvider slug={slug} locale={props.locale}>
            {children}
          </HotelProvider>
        </NextIntlClientProvider>,
      );
    });
  await render();
  return {
    container,
    render,
    props,
    cleanup() {
      act(() => root.unmount());
      vi.unstubAllGlobals();
      vi.clearAllMocks();
      path.current = "/";
    },
  };
}

it("loads the hotel profile and its add-on catalogue", async () => {
  getHotel.mockResolvedValue({ slug: "pricing-test", name: "Pricing Test Hotel" });
  getAddons.mockResolvedValue([{ id: "breakfast", name: "Breakfast" }]);
  let result: { hotelName?: string; addonIds?: string[] } = {};

  function Probe() {
    const { hotel } = useHotel();
    const { addons } = useAddons();
    result = { hotelName: hotel.name, addonIds: addons.map((addon) => addon.id) };
    return createElement("p", null, hotel.name);
  }

  const { container, cleanup } = await renderProvider(<Probe />, "pricing-test");
  try {
    expect(result).toEqual({ hotelName: "Pricing Test Hotel", addonIds: ["breakfast"] });
    expect(container.textContent).toBe("Pricing Test Hotel");
  } finally {
    cleanup();
  }
});

// VAY-2393: the hotel page reads the room to change and a room's Undo once, on arrival from /book.
it("keeps the page mounted while a loaded hotel is fetched again for another page", async () => {
  getHotel.mockResolvedValue({ slug: "pricing-test", name: "Pricing Test Hotel" });
  getAddons.mockResolvedValue([]);
  let mounts = 0;
  function Page() {
    useEffect(() => {
      mounts++;
    }, []);
    return createElement("p", null, "Hotel content");
  }

  const { container, render, cleanup } = await renderProvider(<Page />, "pricing-test");
  try {
    expect(mounts).toBe(1);
    // /book fetches the hotel again (without the add-ons); the page stays while it loads.
    getHotel.mockReturnValue(new Promise(() => {}));
    path.current = "/book";
    await render();
    expect(getHotel).toHaveBeenCalledTimes(2);
    expect(container.textContent).toBe("Hotel content");
    expect(mounts).toBe(1);
  } finally {
    cleanup();
  }
});

// VAY-2486: text on the brand colour stays white, however light the colour (Timo's call);
// the page sets only the brand shades, with no dark-text switch.
it("applies a light brand colour's shades and sets no text colour for them", async () => {
  getHotel.mockResolvedValue({
    slug: "aether",
    name: "Aether Hilltop Villas",
    branding: { primaryColor: "#c19a76" },
  });
  getAddons.mockResolvedValue([]);

  const { cleanup } = await renderProvider(<p>Hotel content</p>, "aether");
  const root = document.documentElement.style;
  try {
    expect(root.getPropertyValue("--color-primary-600")).toBe("#aa8868");
    expect(root.getPropertyValue("--color-primary-on-600")).toBe("");
    expect(root.getPropertyValue("--color-primary-on-700")).toBe("");
  } finally {
    cleanup();
  }
});

it("applies the hotel's font pairing without loading anything from Google", async () => {
  getHotel.mockResolvedValue({
    slug: "pricing-test",
    name: "Pricing Test Hotel",
    branding: { fontPairing: "high-end-serif" },
  });
  getAddons.mockResolvedValue([]);

  const { cleanup } = await renderProvider(<p>Hotel content</p>, "pricing-test");
  try {
    const root = document.documentElement.style;
    expect(root.getPropertyValue("--font-heading")).toBe("'Heading', serif");
    expect(root.getPropertyValue("--font-body")).toBe("'Body', sans-serif");
    expect(document.head.querySelector("link")).toBeNull();
  } finally {
    cleanup();
  }
});

it("tells guests the booking page isn't online when the hotel request answers 404", async () => {
  getHotel.mockRejectedValue(
    new ApiError("Something went wrong. Please try again.", 404, {
      statusCode: 404,
      error: "Not Found",
      message: "Booking Web hotel profile not found.",
    }),
  );
  getAddons.mockResolvedValue([]);

  const { container, cleanup } = await renderProvider(<p>Hotel content</p>, "pricing-test");
  try {
    expect(container.querySelector("h2")?.textContent).toBe(
      "This booking page isn't online right now",
    );
    expect(container.textContent).toContain("Please check back later.");
    expect(container.querySelector("button")).toBeNull();
    expect(container.textContent).not.toContain("Something went wrong");
    expect(container.textContent).not.toContain("not found");
    expect(container.textContent).not.toContain("Hotel content");
  } finally {
    cleanup();
  }
});

it("shows the not-online message without Retry when no hotel slug resolves", async () => {
  const { container, cleanup } = await renderProvider(<p>Hotel content</p>);
  try {
    expect(getHotel).not.toHaveBeenCalled();
    expect(container.querySelector("h2")?.textContent).toBe(
      "This booking page isn't online right now",
    );
    expect(container.querySelector("button")).toBeNull();
    expect(container.textContent).not.toContain("No property is configured");
  } finally {
    cleanup();
  }
});

it("keeps a friendly retry message for server errors", async () => {
  getHotel.mockRejectedValue(
    new ApiError("Something went wrong. Please try again.", 503, {
      statusCode: 503,
      error: "Service Unavailable",
      message: "Service Unavailable",
    }),
  );
  getAddons.mockResolvedValue([]);

  const { container, cleanup } = await renderProvider(<p>Hotel content</p>, "pricing-test");
  try {
    expect(container.querySelector("h2")?.textContent).toBe("Unable to Load Hotel");
    expect(container.textContent).toContain("Please try again later.");
    expect(container.querySelector("button")?.textContent).toBe("Retry");
    expect(container.textContent).not.toContain("isn't online");
    expect(container.textContent).not.toContain("Hotel content");
  } finally {
    cleanup();
  }
});

const agency = {
  slug: "the-travel-ubud",
  name: "The Travel Ubud",
  design: { primaryColor: "#2b3033", fontPairing: "high-end-serif" },
  stays: [{ propertyId: "escape" }],
} as AgencyPage;

// VAY-2459: hotels and agency pages share one address space.
it("shows an agency's page, in its design stay's look, at an address no hotel has", async () => {
  getHotel.mockRejectedValue(notFound("Booking Web hotel profile not found."));
  getAddons.mockResolvedValue([]);
  getAgencyPage.mockResolvedValue(agency);
  function Probe() {
    const { agency } = useAgencyPage();
    return createElement("p", null, agency?.name ?? "no agency");
  }

  const { container, render, props, cleanup } = await renderProvider(<Probe />, "the-travel-ubud");
  try {
    expect(getAgencyPage).toHaveBeenCalledWith("the-travel-ubud");
    expect(container.textContent).toBe("The Travel Ubud");
    const root = document.documentElement.style;
    expect(root.getPropertyValue("--font-heading")).toBe("'Heading', serif");
    expect(root.getPropertyValue("--color-primary-600")).not.toBe("");
    // Its page doesn't change with the language: neither read runs again.
    props.locale = "de";
    await render();
    expect(getHotel).toHaveBeenCalledTimes(1);
    expect(getAgencyPage).toHaveBeenCalledTimes(1);
    expect(container.textContent).toBe("The Travel Ubud");
  } finally {
    cleanup();
  }
});

it("shows an agency's address as not online past its overview and its stays' pages", async () => {
  getHotel.mockRejectedValue(notFound("Booking Web hotel profile not found."));
  getAddons.mockResolvedValue([]);
  getAgencyPage.mockResolvedValue(agency);
  path.current = "/book";

  const { container, cleanup } = await renderProvider(<p>Hotel content</p>, "the-travel-ubud");
  try {
    expect(container.querySelector("h2")?.textContent).toBe(
      "This booking page isn't online right now",
    );
    expect(container.textContent).not.toContain("Hotel content");
  } finally {
    cleanup();
  }
});

it("offers Retry when the agency page can't be read", async () => {
  getHotel.mockRejectedValue(notFound("Booking Web hotel profile not found."));
  getAddons.mockResolvedValue([]);
  getAgencyPage.mockRejectedValue(new ApiError("Something went wrong.", 503, null));

  const { container, cleanup } = await renderProvider(<p>Hotel content</p>, "the-travel-ubud");
  try {
    expect(container.querySelector("h2")?.textContent).toBe("Unable to Load Hotel");
    expect(container.querySelector("button")?.textContent).toBe("Retry");
  } finally {
    cleanup();
  }
});

it("shows an agency page without a ready stay as not online", async () => {
  getHotel.mockRejectedValue(notFound("Booking Web hotel profile not found."));
  getAddons.mockResolvedValue([]);
  getAgencyPage.mockResolvedValue({ ...agency, stays: [] });

  const { container, cleanup } = await renderProvider(<p>Overview</p>, "the-travel-ubud");
  try {
    expect(container.querySelector("h2")?.textContent).toBe(
      "This booking page isn't online right now",
    );
    expect(container.querySelector("button")).toBeNull();
  } finally {
    cleanup();
  }
});

// VAY-2461: an agency's address has a page for each stay it shows, `/stays/<slug>`.
const withStay = {
  ...agency,
  stays: [{ propertyId: "escape", slug: "escape-ubud" }],
} as AgencyPage;

it("shows the page of a stay the agency shows, in any language, and not another", async () => {
  getHotel.mockRejectedValue(notFound("Booking Web hotel profile not found."));
  getAddons.mockResolvedValue([]);
  getAgencyPage.mockResolvedValue(withStay);
  for (const [pathname, shown] of [
    ["/stays/escape-ubud", true],
    ["/de/stays/escape-ubud/", true],
    ["/stays/other-hotel", false],
    // VAY-2462: its checkout and bookings, under the stay.
    ["/stays/escape-ubud/book", true],
    ["/de/stays/escape-ubud/booking/VAY-1/around", true],
    ["/stays/other-hotel/book", false],
    ["/book", false],
  ] as const) {
    path.current = pathname;
    const { container, cleanup } = await renderProvider(<p>Stay page</p>, "the-travel-ubud");
    try {
      expect([pathname, container.textContent === "Stay page"]).toEqual([pathname, shown]);
    } finally {
      cleanup();
    }
  }
});

it("has no stay pages on a hotel's address", async () => {
  getHotel.mockResolvedValue({ id: "hotel-1", slug: "hotel-alpenrose", name: "Alpenrose" });
  getAddons.mockResolvedValue([]);
  path.current = "/stays/escape-ubud";

  const { container, cleanup } = await renderProvider(<p>Stay page</p>, "hotel-alpenrose");
  try {
    expect(container.querySelector("h2")?.textContent).toBe(
      "This booking page isn't online right now",
    );
  } finally {
    cleanup();
  }
});

it("loads a stay inside its agency's page, which keeps the agency's look and context", async () => {
  getHotel.mockImplementation(async (slug: string) => {
    if (slug === "the-travel-ubud") throw notFound("Booking Web hotel profile not found.");
    return {
      id: "escape",
      slug,
      name: "The Escape Villa Ubud",
      branding: { primaryColor: "#ff0000", fontPairing: "other-pairing" },
    };
  });
  getAddons.mockImplementation(async (slug: string) =>
    slug === "escape-ubud" ? [{ id: "breakfast" }] : [],
  );
  getAgencyPage.mockResolvedValue(withStay);
  path.current = "/stays/escape-ubud";
  function Probe() {
    const { hotel } = useHotel();
    const { agency } = useAgencyPage();
    const { slug } = useSlug();
    const { addons } = useAddons();
    const stayPath = useStayPath();
    return createElement(
      "p",
      null,
      `${hotel.name} / ${agency?.name} / ${slug} / ${addons.length} / ${stayPath("/book?x=1")}`,
    );
  }

  const { container, cleanup } = await renderProvider(
    <StayHotelProvider slug="escape-ubud">
      <Probe />
    </StayHotelProvider>,
    "the-travel-ubud",
  );
  try {
    // VAY-2462: its pages are under it on the agency's address.
    expect(container.textContent).toBe(
      "The Escape Villa Ubud / The Travel Ubud / escape-ubud / 1 / /stays/escape-ubud/book?x=1",
    );
    expect(getHotel).toHaveBeenCalledWith("escape-ubud", "en");
    // The agency's design stays: the stay's own colours don't apply.
    expect(document.documentElement.style.getPropertyValue("--color-primary-600")).toBe(
      generateColorPalette("#2b3033")["600"],
    );
  } finally {
    cleanup();
  }
});

it("offers Retry when a stay can't be loaded", async () => {
  getHotel.mockImplementation(async (slug: string) => {
    if (slug === "the-travel-ubud") throw notFound("Booking Web hotel profile not found.");
    throw new ApiError("Something went wrong.", 503, null);
  });
  getAddons.mockResolvedValue([]);
  getAgencyPage.mockResolvedValue(withStay);
  path.current = "/stays/escape-ubud";

  const { container, cleanup } = await renderProvider(
    <StayHotelProvider slug="escape-ubud">
      <p>Rooms</p>
    </StayHotelProvider>,
    "the-travel-ubud",
  );
  try {
    expect(container.querySelector("[role=alert] h2")?.textContent).toBe("Unable to Load Hotel");
    expect(container.textContent).not.toContain("Rooms");
    getHotel.mockImplementation(async (slug: string) => {
      if (slug === "the-travel-ubud") throw notFound("Booking Web hotel profile not found.");
      return { id: "escape", slug, name: "The Escape Villa Ubud" };
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>("[role=alert] button")!.click();
    });
    expect(container.textContent).toBe("Rooms");
  } finally {
    cleanup();
  }
});

it("says a stay gone since the agency's read is not online, without Retry", async () => {
  getHotel.mockRejectedValue(notFound("Booking Web hotel profile not found."));
  getAddons.mockResolvedValue([]);
  getAgencyPage.mockResolvedValue(withStay);
  path.current = "/stays/escape-ubud";

  const { container, cleanup } = await renderProvider(
    <StayHotelProvider slug="escape-ubud">
      <p>Rooms</p>
    </StayHotelProvider>,
    "the-travel-ubud",
  );
  try {
    expect(container.querySelector("[role=alert] h2")?.textContent).toBe(
      "This booking page isn't online right now",
    );
    expect(container.querySelector("[role=alert] button")).toBeNull();
    expect(container.textContent).not.toContain("Rooms");
  } finally {
    cleanup();
  }
});

it("opens only My Booking while the hotel's page is offline (VAY-2739)", async () => {
  getHotel.mockRejectedValue(notFound("Booking Web hotel profile not found."));
  getAddons.mockResolvedValue([]);
  function Probe() {
    const hotel = useHotelIfOnline();
    const { slug } = useSlug();
    return createElement("p", null, `${slug}: ${hotel ? "hotel" : "no hotel"}`);
  }
  for (const [address, opens] of [
    ["/my-booking", true],
    ["/de/my-booking", true],
    ["/", false],
    ["/book", false],
    ["/booking/VAY-1", false],
    ["/stays/other/my-booking", false],
  ] as const) {
    path.current = address;
    const view = await renderProvider(createElement(Probe), "offline-hotel");
    expect(view.container.textContent).toContain(
      opens ? "offline-hotel: no hotel" : "This booking page isn't online right now",
    );
    view.cleanup();
    getHotel.mockRejectedValue(notFound("Booking Web hotel profile not found."));
    getAgencyPage.mockRejectedValue(notFound("Agency page not found."));
    getAddons.mockResolvedValue([]);
  }
  // An API that fails isn't a hotel that's offline: Retry, as before.
  getHotel.mockRejectedValue(new ApiError("Down", 503, null));
  path.current = "/my-booking";
  const down = await renderProvider(createElement(Probe), "offline-hotel");
  expect(down.container.textContent).toContain("Unable to Load Hotel");
  down.cleanup();
});
