import { describe, expect, it, vi } from "vitest";

import {
  type BookingPageResult,
  type LiveBookingPage,
  checkBookingPage,
  createBookingPageAlert,
  listLiveBookingPages,
} from "./bookingPageCheck.js";
import { RESERVED_TEST_CHANNEX_IDS } from "./pricingPublicationFreshness.js";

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
    await expect(listLiveBookingPages({ query } as never, { findProfileBySlug })).resolves.toEqual([
      page,
      {
        propertyId: "p-3",
        name: "Aether",
        slug: "own-domain",
        origin: "https://book.aether.example",
      },
    ]);
    expect(findProfileBySlug).not.toHaveBeenCalledWith("old-tiga");
    expect((query.mock.calls[0] as unknown[])[1]).toEqual([[...RESERVED_TEST_CHANNEX_IDS]]);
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
      "https://villa-tiga.booking.vayada.com/api/booking-web/hotels/villa-tiga/pricing-offers/stay-prices?checkIn=2027-01-08&checkOut=2027-01-10&adults=2&children=0",
      "https://villa-tiga.booking.vayada.com/api/booking-web/hotels/villa-tiga/pricing-offers/stay-prices?checkIn=2027-01-22&checkOut=2027-01-24&adults=2&children=0",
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
    expect(fetch).toHaveBeenCalledTimes(6);
    expect(!result.ok && result.detail).toBe(
      "2027-01-08: prices answered 404; 2027-01-22: no priced room; 2027-02-05: no priced room; 2027-02-26: no priced room; 2027-03-28: no priced room",
    );
  });
});

describe("createBookingPageAlert", () => {
  const failing = (p = page): BookingPageResult => ({
    page: p,
    ok: false,
    problem: "no_bookable_room",
    detail: "2027-01-08: no priced room",
  });
  const setup = () => {
    let at = new Date("2026-12-18T10:00:00Z").getTime();
    const send = vi.fn(
      async (_input: { subject: string; text: string; idempotencyKey: string }) => {},
    );
    const alert = createBookingPageAlert({
      to: "alerts@example.com",
      delivery: { send },
      now: () => new Date(at),
    });
    const later = (minutes: number) => {
      at += minutes * 60_000;
    };
    return { alert, send, later };
  };

  it("emails once when a page has failed two runs in a row, and once when it works again", async () => {
    const { alert, send, later } = setup();
    await expect(alert([failing()])).resolves.toBe(false);
    later(15);
    await expect(alert([failing()])).resolves.toBe(true);
    expect(send.mock.calls[0][0].subject).toBe("Vayada: 1 booking page(s) not bookable");
    expect(send.mock.calls[0][0].text).toContain(
      "- Villa Tiga (https://villa-tiga.booking.vayada.com): no room shows a price. 2027-01-08: no priced room",
    );
    for (let run = 0; run < 4; run++) {
      later(15);
      await expect(alert([failing()])).resolves.toBe(false);
    }
    later(15);
    await expect(alert([{ page, ok: true }])).resolves.toBe(true);
    expect(send.mock.calls[1][0].subject).toBe("Vayada: 1 booking page(s) bookable again");
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("doesn't email a single failed run", async () => {
    const { alert, send, later } = setup();
    await alert([failing()]);
    later(15);
    await alert([{ page, ok: true }]);
    expect(send).not.toHaveBeenCalled();
  });

  it("holds a hotel's next email until an hour after its last one", async () => {
    const { alert, send, later } = setup();
    await alert([failing()]);
    later(15);
    await alert([failing()]);
    later(15);
    await expect(alert([{ page, ok: true }])).resolves.toBe(false);
    later(30);
    await expect(alert([{ page, ok: true }])).resolves.toBe(false);
    later(15);
    await expect(alert([{ page, ok: true }])).resolves.toBe(true);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("retries a failed send on the next run", async () => {
    const { alert, send, later } = setup();
    await alert([failing()]);
    later(15);
    send.mockRejectedValueOnce(new Error("Resend down"));
    await expect(alert([failing()])).rejects.toThrow("Resend down");
    later(15);
    await expect(alert([failing()])).resolves.toBe(true);
  });

  it("forgets a page that is no longer live, without a 'fixed' email", async () => {
    const { alert, send, later } = setup();
    await alert([failing()]);
    later(15);
    await alert([failing()]);
    later(90);
    await expect(alert([])).resolves.toBe(false);
    expect(send).toHaveBeenCalledTimes(1);
  });
});
