import { describe, expect, it, vi } from "vitest";

import {
  ALL_BOOKING_PAGES,
  type BookingPageResult,
  type LiveBookingPage,
  checkBookingPage,
  createBookingPageAlert,
  listLiveBookingPages,
  listResult,
} from "./bookingPageCheck.js";
import type { MonitoringAlertStore } from "./monitoringAlert.js";
import { TEST_HOTEL_IDS } from "./pricingPublicationFreshness.js";

const page: LiveBookingPage = {
  propertyId: "p-1",
  name: "Villa Tiga",
  slug: "villa-tiga",
  origin: "https://villa-tiga.booking.vayada.com",
};
const now = () => new Date("2026-12-18T10:00:00Z");
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const room = (availability: string, ...statuses: string[]) => ({
  availability,
  offers: statuses.map((status) => ({ publicOfferKey: "o", status })),
});

describe("listLiveBookingPages", () => {
  it("lists each hotel once, at its own domain first, and only what the public site serves", async () => {
    const query = vi.fn(async () => ({
      rows: [
        { property_id: "p-1", slug: "villa-tiga" },
        { property_id: "p-1", slug: "old-tiga" },
        { property_id: "p-2", slug: "hidden" },
        { property_id: "p-3", slug: "own-domain" },
      ],
    }));
    const profiles: Record<string, unknown> = {
      "villa-tiga": {
        hotel: {
          propertyId: "p-1",
          name: "Villa Tiga",
          bookingBaseUrl: "https://villa-tiga.booking.vayada.com/",
          customDomainUrl: null,
        },
      },
      "own-domain": {
        hotel: {
          propertyId: "p-3",
          name: "Aether",
          bookingBaseUrl: "https://own-domain.booking.vayada.com",
          customDomainUrl: "https://book.aether.example/",
        },
      },
    };
    const findProfileBySlug = vi.fn(async (slug: string) => (profiles[slug] ?? null) as never);
    await expect(listLiveBookingPages({ query } as never, { findProfileBySlug })).resolves.toEqual({
      pages: [
        page,
        {
          propertyId: "p-3",
          name: "Aether",
          slug: "own-domain",
          origin: "https://book.aether.example",
        },
      ],
      published: 3,
    });
    expect(findProfileBySlug).not.toHaveBeenCalledWith("old-tiga");
    expect((query.mock.calls[0] as unknown[])[1]).toEqual([[...TEST_HOTEL_IDS]]);
    // VAY-2718: only pages published from the new setup; an older public profile alone isn't one.
    const sql = String((query.mock.calls[0] as unknown[])[0]);
    expect(sql).toContain("distribution.active_public_booking_revision");
    expect(sql).not.toContain("public_hotel_bookability_profiles");
  });
});

describe("checkBookingPage", () => {
  it("opens the page and asks the page's own prices, and stops at the first priced room", async () => {
    const fetch = vi.fn(async (url: string) =>
      url.endsWith("/")
        ? new Response("<html>", { status: 200 })
        : url.includes("checkIn=2027-01-08")
          ? json({ rooms: [room("sold_out")] })
          : json({ rooms: [room("available", "unavailable", "priced")] }),
    );
    await expect(checkBookingPage(page, { fetch: fetch as never, now })).resolves.toEqual({
      page,
      ok: true,
    });
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      "https://villa-tiga.booking.vayada.com/",
      "https://villa-tiga.booking.vayada.com/api/booking-web/hotels/villa-tiga/pricing-offers/stay-prices?checkIn=2027-01-08&checkOut=2027-01-10&adults=2&children=0&roomAdults=2&roomChildren=0",
      "https://villa-tiga.booking.vayada.com/api/booking-web/hotels/villa-tiga/pricing-offers/stay-prices?checkIn=2027-01-22&checkOut=2027-01-24&adults=2&children=0&roomAdults=2&roomChildren=0",
    ]);
  });

  it("reports a page that answers with an error, or doesn't answer", async () => {
    await expect(
      checkBookingPage(page, { fetch: (async () => new Response("", { status: 502 })) as never }),
    ).resolves.toMatchObject({ ok: false, problem: "page_error", detail: "page answered 502" });
    const refused = Object.assign(new TypeError("fetch failed"), {
      cause: { code: "ECONNREFUSED" },
    });
    await expect(
      checkBookingPage(page, {
        fetch: (async () => {
          throw refused;
        }) as never,
      }),
    ).resolves.toMatchObject({
      ok: false,
      problem: "page_unreachable",
      detail: "failed (ECONNREFUSED)",
    });
  });

  it("counts a room priced for part of the party, and tells failed price reads apart", async () => {
    const partOnly = {
      availability: "available",
      offers: [],
      part: { adults: 1, offers: [{ status: "priced" }] },
    };
    await expect(
      checkBookingPage(page, {
        fetch: (async (url: string) =>
          url.endsWith("/") ? new Response("<html>") : json({ rooms: [partOnly] })) as never,
        now,
      }),
    ).resolves.toEqual({ page, ok: true });
    await expect(
      checkBookingPage(page, {
        fetch: (async (url: string) =>
          url.endsWith("/") ? new Response("<html>") : json({}, 503)) as never,
        now,
      }),
    ).resolves.toMatchObject({ ok: false, problem: "prices_error" });
  });

  it("stops when the check is aborted instead of reporting the page", async () => {
    const stop = new AbortController();
    stop.abort();
    await expect(
      checkBookingPage(page, {
        signal: stop.signal,
        fetch: (async (_url: string, init: RequestInit) => {
          init.signal?.throwIfAborted();
          return new Response("<html>");
        }) as never,
      }),
    ).rejects.toThrow();
  });

  it("reports no bookable room only after every arrival, with what each one answered", async () => {
    const fetch = vi.fn(async (url: string) =>
      url.endsWith("/")
        ? new Response("<html>")
        : url.includes("2027-01-08")
          ? json({ message: "Stay prices unavailable." }, 404)
          : json({ rooms: [room("available", "unavailable", "unpriced")] }),
    );
    const result = await checkBookingPage(page, { fetch: fetch as never, now });
    expect(result).toMatchObject({ ok: false, problem: "no_bookable_room" });
    // Five stays, then the page's room list for its own reason (none given here).
    expect(fetch).toHaveBeenCalledTimes(7);
    expect(!result.ok && result.detail).toBe(
      "2027-01-08: prices answered 404; 2027-01-22: no priced room; 2027-02-05: no priced room; 2027-02-26: no priced room; 2027-03-28: no priced room",
    );
  });

  it("names the page's own reason when its room list sells nothing (VAY-2718)", async () => {
    const fetch = vi.fn(async (url: string) =>
      url.endsWith("/")
        ? new Response("<html>")
        : url.endsWith("/pricing-offers")
          ? json({
              version: "public-pricing-offers.v1",
              rooms: [],
              unavailable: "no_payment_method",
            })
          : json({ message: "Stay prices unavailable." }, 404),
    );
    const result = await checkBookingPage(page, { fetch: fetch as never, now });
    expect(result).toMatchObject({ ok: false, problem: "no_bookable_room" });
    expect(!result.ok && result.detail).toMatch(
      /^the page shows no room: no payment method guests can use\. 2027-01-08: prices answered 404; /,
    );
  });
});

describe("listResult", () => {
  it("fails when the list fails, or when no page is served while hotels are published", () => {
    expect(listResult({ error: new Error("db") })).toMatchObject({
      page: ALL_BOOKING_PAGES,
      ok: false,
      problem: "pages_not_listed",
    });
    expect(listResult({ pages: [], published: 3 })).toMatchObject({
      ok: false,
      detail: "none of the 3 published hotels has a page the public site serves",
    });
    expect(listResult({ pages: [], published: 0 })).toEqual({ page: ALL_BOOKING_PAGES, ok: true });
    expect(listResult({ pages: [page], published: 1 })).toMatchObject({ ok: true });
  });
});

describe("createBookingPageAlert", () => {
  const failing = (p = page): BookingPageResult => ({
    page: p,
    ok: false,
    problem: "no_bookable_room",
    detail: "2027-01-08: no priced room",
  });
  const ok = (p = page): BookingPageResult => ({ page: p, ok: true });
  const setup = (stored = new Map<string, { broken: boolean; at: number }>()) => {
    let at = new Date("2026-12-18T10:00:00Z").getTime();
    const send = vi.fn(
      async (_input: { subject: string; text: string; idempotencyKey: string }) => {},
    );
    const store = {
      load: vi.fn(async () => new Map(stored)),
      save: vi.fn<MonitoringAlertStore["save"]>(async () => {}),
    };
    const alert = createBookingPageAlert({
      to: "alerts@example.com",
      delivery: { send },
      store,
      now: () => new Date(at),
    });
    const later = (minutes: number) => {
      at += minutes * 60_000;
    };
    return { alert, send, store, later, at: () => at };
  };

  it("emails once when 2 runs fail, once after 2 good runs, and records each email", async () => {
    const { alert, send, store, later, at } = setup();
    await expect(alert([failing()])).resolves.toBe(false);
    later(15);
    await expect(alert([failing()])).resolves.toBe(true);
    expect(send.mock.calls[0][0].subject).toBe("Vayada: 1 booking page(s) not bookable");
    expect(send.mock.calls[0][0].text).toContain(
      "- Villa Tiga (https://villa-tiga.booking.vayada.com): no room shows a price. 2027-01-08: no priced room",
    );
    expect(store.save).toHaveBeenLastCalledWith([
      { key: "p-1", name: "Villa Tiga", broken: true, at: at() },
    ]);
    for (let run = 0; run < 4; run++) {
      later(15);
      await expect(alert([failing()])).resolves.toBe(false);
    }
    later(15);
    await expect(alert([ok()])).resolves.toBe(false);
    later(15);
    await expect(alert([ok()])).resolves.toBe(true);
    expect(send.mock.calls[1][0].subject).toBe("Vayada: 1 booking page(s) bookable again");
    expect(send).toHaveBeenCalledTimes(2);
    expect(store.load).toHaveBeenCalledTimes(1);
  });

  it("doesn't email a single failed run, but does a page failing every other run", async () => {
    const { alert, send, later } = setup();
    await alert([failing()]);
    later(15);
    await expect(alert([ok()])).resolves.toBe(false);
    later(15);
    await expect(alert([failing()])).resolves.toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("holds a page's next email until an hour after its last one", async () => {
    const { alert, send, later } = setup();
    await alert([failing()]);
    later(15);
    await alert([failing()]);
    for (const minutes of [15, 15, 15]) {
      later(minutes);
      await expect(alert([ok()])).resolves.toBe(false);
    }
    later(15);
    await expect(alert([ok()])).resolves.toBe(true);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("after a restart, neither repeats a broken email nor loses the fixed one", async () => {
    const before = new Date("2026-12-18T08:00:00Z").getTime();
    const { alert, send, later } = setup(new Map([["p-1", { broken: true, at: before }]]));
    await expect(alert([failing()])).resolves.toBe(false);
    later(15);
    await expect(alert([failing()])).resolves.toBe(false);
    later(15);
    await alert([ok()]);
    later(15);
    await expect(alert([ok()])).resolves.toBe(true);
    expect(send.mock.calls[0][0].subject).toBe("Vayada: 1 booking page(s) bookable again");
  });

  it("retries a failed send on the next run, and a failed load too", async () => {
    const { alert, send, store, later } = setup();
    store.load.mockRejectedValueOnce(new Error("db down"));
    await expect(alert([failing()])).rejects.toThrow("db down");
    later(15);
    await expect(alert([failing()])).resolves.toBe(false);
    later(15);
    send.mockRejectedValueOnce(new Error("Resend down"));
    await expect(alert([failing()])).rejects.toThrow("Resend down");
    expect(store.save).not.toHaveBeenCalled();
    later(15);
    await expect(alert([failing()])).resolves.toBe(true);
  });

  it("names the whole check when no page can be listed", async () => {
    const { alert, send, later } = setup();
    const none = listResult({ pages: [], published: 2 });
    await alert([none]);
    later(15);
    await expect(alert([none])).resolves.toBe(true);
    expect(send.mock.calls[0][0].text).toContain(
      "- All booking pages (https://booking.vayada.com): no booking page is checked.",
    );
  });

  it("sends no 'fixed' email for a page that is no longer live", async () => {
    const { alert, send, later } = setup();
    await alert([failing()]);
    later(15);
    await alert([failing()]);
    later(90);
    await expect(alert([])).resolves.toBe(false);
    expect(send).toHaveBeenCalledTimes(1);
  });
});
