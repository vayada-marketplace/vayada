import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { mockBookingApis, SEEDED_BOOKING_SLUG } from "../support/bookingMocks";
import { watchPageHealth } from "../support/pageHealth";

// VAY-2543: Concierge's personal offer page (offer page v2 board; decision 268 for its gaps).
const TOKEN = "A".repeat(43);
const OFFER_URL = `/offer/${TOKEN}`;
const FIVE = "55555555-5555-4555-8555-555555555555";
const THREE = "33333333-3333-4333-8333-333333333333";
const KEY_FIVE = `pricing-offer.v2:${"5".repeat(64)}`;
const KEY_THREE = `pricing-offer.v2:${"3".repeat(64)}`;
const NOW = Date.now();
const PHOTOS = "https://images.vayada.com/e2e-concierge-offer";
const LOGO = "apps/booking-web/public/vayada-logo.png";
const iso = (ms: number) => new Date(ms).toISOString();
const day = (days: number) => new Date(NOW + days * 86_400_000).toISOString().slice(0, 10);

const room = (id: string, key: string, name: string, total: string) => ({
  roomTypeId: id,
  publicOfferKey: key,
  name,
  status: "available",
  shownTotalMinor: total,
  totalMinor: total,
  freeCancellationUntil: day(9),
  roomsLeft: null as number | null,
});

const activeOffer = () => ({
  state: "active",
  guestFirstName: "Anna",
  instagramUsername: "aetherhilltopvillas",
  checkIn: day(12),
  checkOut: day(15),
  adults: 2,
  childAges: [] as number[],
  currency: "USD",
  rooms: [
    { ...room(FIVE, KEY_FIVE, "Villa Five", "114000"), roomsLeft: 2 },
    room(THREE, KEY_THREE, "Villa Three", "102000"),
  ],
  priceChanged: false,
  perk: { label: "Free airport pickup", until: iso(NOW + 12 * 3_600_000), active: true },
  expiresAt: iso(NOW + 6 * 86_400_000),
  serverNow: iso(NOW),
  bookingReference: null as string | null,
  bookingPending: false,
});
type Offer = ReturnType<typeof activeOffer>;

const catalogRoom = (id: string, key: string, name: string, category: string, size: number) => ({
  roomTypeId: id,
  name,
  description: `${name} has one bedroom with a king-size bed and a terrace with its own pool.`,
  occupancy: { maxGuests: 2, maxAdults: 2, maxChildren: 0 },
  images: [
    { url: `${PHOTOS}/${id}/terrace.png`, alt: `${name} · terrace and pool` },
    { url: `${PHOTOS}/${id}/bedroom.png`, alt: `${name} · bedroom` },
  ],
  size: { value: size, unit: "sqm" },
  category,
  bedrooms: 1,
  amenities: ["Private pool", "King-size bed", "Terrace"],
  offers: [{ publicOfferKey: key, currency: "USD", mealPlan: "room_only" }],
});

async function mockOffer(page: Page, offer: Offer | null, category = "Villa") {
  await mockBookingApis(page);
  // Room photos come from the platform's media address; served here from the repo's logo.
  await page.route(`${PHOTOS}/**`, (route) =>
    route.fulfill({ contentType: "image/png", body: readFileSync(LOGO) }),
  );
  await page.route("**/pricing-offers", (route) =>
    route.fulfill({
      json: {
        version: "public-pricing-offers.v1",
        rooms: [
          catalogRoom(FIVE, KEY_FIVE, "Villa Five", category, 79),
          catalogRoom(THREE, KEY_THREE, "Villa Three", category, 62),
        ],
      },
    }),
  );
  const opened: unknown[] = [];
  await page.route(
    `**/api/booking-web/hotels/${SEEDED_BOOKING_SLUG}/concierge-offers/**`,
    (route) => {
      const request = route.request();
      if (request.method() === "POST") {
        opened.push(request.postDataJSON());
        return route.fulfill({ status: 204 });
      }
      return offer
        ? route.fulfill({ json: offer, headers: { "cache-control": "no-store" } })
        : route.fulfill({ status: 404, json: { message: "Offer not found." } });
    },
  );
  return opened;
}

test("an offer: the room, today's price, the perk's countdown and one button to book it", async ({
  page,
}, testInfo) => {
  const opened = await mockOffer(page, activeOffer());
  const healthy = watchPageHealth(page, testInfo);
  await page.goto(OFFER_URL);

  const hero = page.getByRole("heading", { level: 1 });
  await expect(hero).toHaveText("Villa Five,just for you, Anna");
  await expect(page.getByText(/2 adults · US\$1,140 in total/)).toBeVisible();
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
  await expect(page.locator('meta[name="referrer"]')).toHaveAttribute("content", "no-referrer");
  // Checkout with the room, rate, dates and guests filled in, and the offer link's secret (VAY-2545).
  const book = page.getByRole("link", { name: "Book this offer" }).first();
  await expect(book).toHaveAttribute(
    "href",
    `/book?checkIn=${day(12)}&checkOut=${day(15)}&adults=2&offer=${encodeURIComponent(KEY_FIVE)}&concierge=${TOKEN}`,
  );

  // 01: the villa; 02: the perk with its countdown (decision 268, 3A); 03: the price (1A, 2A).
  await expect(page.getByText("01 / The villa")).toBeVisible();
  const included = page.getByRole("region", { name: "Book direct, and get something extra." });
  await expect(
    included.getByText(/Free airport pickup if you book within 1[12]:\d\d:\d\d/),
  ).toBeVisible();
  await expect(included.getByText("Only with this offer.")).toBeVisible();
  await expect(included.getByText("Booked straight with Hotel Alpenrose")).toBeVisible();
  const price = page.getByRole("region", { name: "3 nights, one clear price." });
  await expect(price.getByText("Check-in", { exact: true })).toBeVisible();
  await expect(price.getByText(/, from 15:00$/)).toBeVisible();
  await expect(price.getByText(/, until 11:00$/)).toBeVisible();
  await expect(price.getByText("3 nights, 2 adults")).toBeVisible();
  await expect(price.getByText("Included", { exact: true })).toBeVisible();
  await expect(price.getByText("Total for 2 adults")).toBeVisible();
  await expect(price.getByText("Only 2 villas left for your dates")).toBeVisible();
  await expect(price.getByText(/Worth/)).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Plans change. That's fine." })).toBeVisible();
  await expect(
    page.getByText(/Prepared for Anna by the automated booking assistant of Hotel Alpenrose/),
  ).toBeVisible();
  // The guest saw it: told once, with an empty JSON body.
  await expect.poll(() => opened).toEqual([{}]);
  await page.screenshot({ path: testInfo.outputPath("offer-desktop.png"), fullPage: true });

  // The room's own photos, one at a time.
  const gallery = page.getByRole("figure");
  await expect(gallery.getByText("1 / 2")).toBeVisible();
  await expect(gallery.getByText("Villa Five · terrace and pool")).toBeVisible();
  await gallery.getByRole("button", { name: "Next photo" }).click();
  await expect(gallery.getByText("2 / 2")).toBeVisible();
  await expect(gallery.getByText("Villa Five · bedroom")).toBeVisible();

  // "View" on another villa leads with it, and takes the focus there.
  await page.getByRole("button", { name: "View Villa Three" }).click();
  await expect(hero).toHaveText("Villa Three,just for you, Anna");
  await expect(hero).toBeFocused();
  await expect(gallery.getByText("Villa Three · terrace and pool")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Other villas" })).toBeVisible();
  // Told once in all.
  expect(opened).toEqual([{}]);
  await healthy();
});

test("on a phone the price and countdown stay at the bottom once the button scrolled away", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockOffer(page, activeOffer());
  await page.goto(OFFER_URL);
  await expect(page.getByText("Offer for Anna")).toBeVisible();
  const bar = page.getByTestId("offer-sticky-bar");
  await expect(bar).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("offer-phone.png"), fullPage: true });
  await page.getByText("01 / The villa").scrollIntoViewIfNeeded();
  await expect(bar).toBeVisible();
  await expect(bar.getByText("US$1,140 · 3 nights")).toBeVisible();
  // The time left always shows in full, on a narrow phone too.
  const left = bar.getByTestId("offer-countdown");
  await expect(left).toHaveText(/^\u00a0· 1[12]:\d\d:\d\d left$/);
  await page.setViewportSize({ width: 340, height: 844 });
  const box = (await left.boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(340);
  expect(await left.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await expect(bar.getByRole("link", { name: "Book this offer" })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("offer-phone-sticky.png") });
});

test("rooms, not villas: the first room was just booked, the price changed and the perk's time is up", async ({
  page,
}, testInfo) => {
  const offer = activeOffer();
  offer.rooms[0] = {
    ...offer.rooms[0]!,
    status: "gone",
    publicOfferKey: null as never,
    totalMinor: null as never,
  };
  offer.rooms[1] = { ...offer.rooms[1]!, totalMinor: "108000", roomsLeft: 1 };
  offer.perk = { ...offer.perk, until: iso(NOW - 3_600_000), active: false };
  await mockOffer(page, offer, "Suite");
  await page.goto(OFFER_URL);

  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "Villa Three,just for you, Anna",
  );
  await expect(page.getByText(/US\$1,080 in total \(was US\$1,020\)/)).toBeVisible();
  await expect(
    page.getByText(
      "Villa Five was just booked for your dates. Villa Three is free. Only 1 room is left for your dates.",
    ),
  ).toBeVisible();
  await expect(
    page.getByText(
      "The price for your dates changed since we sent this offer. This is today's price.",
    ),
  ).toBeVisible();
  await expect(
    page.getByText(
      // Next to what changed, the perk's notice doesn't say the room and price still stand.
      /^Free airport pickup was for bookings until [^.]+\.$/,
    ),
  ).toBeVisible();
  // Without the perk, the calmer headline and no countdown.
  await expect(page.getByRole("region", { name: "Book direct, straight with us." })).toBeVisible();
  await expect(page.getByText(/if you book within/)).toHaveCount(0);
  await expect(page.getByText("01 / The room")).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("offer-notices.png"), fullPage: true });
});

test("an expired offer keeps the request and asks for a new one on Instagram", async ({
  page,
}, testInfo) => {
  await mockOffer(page, {
    ...activeOffer(),
    state: "expired",
    rooms: activeOffer().rooms.map((one) => ({
      ...one,
      status: "gone",
      publicOfferKey: null as never,
      totalMinor: null as never,
    })),
    perk: { ...activeOffer().perk, active: false },
    expiresAt: iso(NOW - 86_400_000),
  });
  await page.goto(OFFER_URL);

  await expect(page.getByRole("heading", { level: 1 })).toHaveText("This offerhas expired, Anna");
  await expect(page.getByText("Expired offer")).toBeVisible();
  await expect(page.getByRole("link", { name: "Ask for a new offer" })).toHaveAttribute(
    "href",
    "https://ig.me/m/aetherhilltopvillas",
  );
  await expect(page.getByRole("link", { name: "See all rooms" })).toHaveAttribute(
    "href",
    `/?checkIn=${day(12)}&checkOut=${day(15)}&adults=2`,
  );
  await expect(page.getByText("01 / What you asked for")).toBeVisible();
  await expect(page.getByRole("link", { name: "Book this offer" })).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("offer-expired.png"), fullPage: true });
});

// VAY-2545 (board 3, "Booked"): the offer gave a booking. The booked villa leads, with the way to
// the booking; nothing to book again, whatever the offer's days.
test("a booked offer says so and leads to the booking", async ({ page }, testInfo) => {
  await mockOffer(page, {
    ...activeOffer(),
    state: "booked",
    bookingReference: "VAY-77777777",
    // The API sends the booked villa first, none of them to book.
    rooms: [
      room(THREE, KEY_THREE, "Villa Three", "102000"),
      room(FIVE, KEY_FIVE, "Villa Five", "114000"),
    ].map((one) => ({
      ...one,
      status: "gone",
      publicOfferKey: null as never,
      totalMinor: null as never,
    })),
    perk: { ...activeOffer().perk, active: false },
  });
  await page.goto(OFFER_URL);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("You're booked,see you soon.");
  await expect(page.getByText("Booking VAY-77777777")).toBeVisible();
  await expect(page.getByText("Booked", { exact: true })).toBeVisible();
  await expect(
    page.getByText(/^Villa Three · .+ · 2 adults\. Anna, your confirmation is in your email\.$/),
  ).toBeVisible();
  await expect(page.getByRole("link", { name: "View my booking" })).toHaveAttribute(
    "href",
    "/booking/VAY-77777777",
  );
  await expect(page.getByRole("link", { name: "Book this offer" })).toHaveCount(0);
  await expect(page.getByText(/if you book within/)).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("offer-booked.png"), fullPage: true });
});

// While the booking's payment or the hotel's answer is still to come, it isn't called booked.
test("a booking from the offer that isn't confirmed yet says so", async ({ page }, testInfo) => {
  await mockOffer(page, {
    ...activeOffer(),
    state: "booked",
    bookingReference: "VAY-77777777",
    bookingPending: true,
    rooms: activeOffer().rooms.map((one) => ({
      ...one,
      status: "gone",
      publicOfferKey: null as never,
      totalMinor: null as never,
    })),
    perk: { ...activeOffer().perk, active: false },
  });
  await page.goto(OFFER_URL);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "Your booking is in,almost there.",
  );
  await expect(
    page.getByText(
      /^Villa Five · .+ · 2 adults\. It isn't confirmed yet: your booking shows what's still open\.$/,
    ),
  ).toBeVisible();
  await expect(page.getByText("Booked", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "View my booking" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Book this offer" })).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("offer-booked-pending.png"), fullPage: true });
});

test("sold out: asks for other dates", async ({ page }) => {
  await mockOffer(page, {
    ...activeOffer(),
    state: "sold_out",
    rooms: activeOffer().rooms.map((one) => ({
      ...one,
      status: "gone",
      publicOfferKey: null as never,
      totalMinor: null as never,
    })),
  });
  await page.goto(OFFER_URL);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "All villas are bookedfor your dates, Anna",
  );
  await expect(page.getByRole("link", { name: "Ask for other dates" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Book this offer" })).toHaveCount(0);
});

test("a link that leads nowhere shows no hotel or guest data", async ({ page }, testInfo) => {
  const opened = await mockOffer(page, null);
  await page.goto(OFFER_URL);
  await expect(page.getByRole("heading", { name: "This link isn't valid" })).toBeVisible();
  await expect(page.getByText("Hotel Alpenrose")).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("offer-invalid.png") });
  expect(opened).toEqual([]);
});

test("the perk's time runs out while the page is open: the calmer headline, and its notice", async ({
  page,
}) => {
  await page.clock.install({ time: NOW });
  await mockOffer(page, {
    ...activeOffer(),
    perk: { label: "Late check-out", until: iso(NOW + 10_000), active: true },
  });
  await page.goto(OFFER_URL);
  await expect(page.getByText(/^Late check-out if you book within 00:00:\d\d$/)).toBeVisible();
  await page.clock.fastForward(12_000);
  await expect(page.getByRole("region", { name: "Book direct, straight with us." })).toBeVisible();
  await expect(
    page.getByText(
      /^Late check-out was for bookings until .+\. Your villa and price are still available\.$/,
    ),
  ).toBeVisible();
});

test("a failed load says so and tries again", async ({ page }) => {
  await mockOffer(page, activeOffer());
  let fail = true;
  await page.route(
    `**/api/booking-web/hotels/${SEEDED_BOOKING_SLUG}/concierge-offers/${TOKEN}`,
    (route) =>
      fail ? route.fulfill({ status: 503, json: { message: "Unavailable" } }) : route.fallback(),
  );
  await page.goto(OFFER_URL);
  // (Next.js keeps an empty route announcer with the alert role too.)
  await expect(
    page.getByRole("alert").filter({ hasText: "We couldn't load your offer" }),
  ).toBeVisible();
  fail = false;
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Villa Five,just for you, Anna");
});

test("in the guest's language", async ({ page }) => {
  await mockOffer(page, activeOffer());
  await page.goto(`/de${OFFER_URL}`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Villa Five,nur für Sie, Anna");
  await expect(page.getByRole("link", { name: "Dieses Angebot buchen" }).first()).toHaveAttribute(
    "href",
    new RegExp(`^/de/book\\?checkIn=${day(12)}&`),
  );
  await expect(page.getByText("01 / Die Villa")).toBeVisible();
});
