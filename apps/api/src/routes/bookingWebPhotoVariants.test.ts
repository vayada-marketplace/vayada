import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, expect, it, vi } from "vitest";

import { toPublicHotelProfileProjection, type PublicHotelProfileRepository } from "./aiHotels.js";
import { unusedBookingWebCheckoutAdapter } from "./bookingWebPublic.fixtures.js";
import {
  registerBookingWebPublicRoutes,
  type BookingWebCheckoutAdapter,
} from "./bookingWebPublic.js";

// VAY-2666: booking page responses with photos also name each photo's ready sizes, so the booking pages
// stop resizing them on their own server. Nothing else in the response changes.
const mediaId = "0b6f6a52-5c1f-4a4e-9a4a-4f1d2c3b4a5e";
const room = `https://images.vayada.com/media/${mediaId}/original_safe/sha256-${"a".repeat(64)}.webp`;
const sizes = {
  [room]: {
    large: { url: room.replace("/original_safe/", "/large/"), width: 1280, height: 720 },
    originalSafe: { url: room, width: 1920, height: 1080 },
  },
};
const offers = {
  version: "public-pricing-offers.v1",
  rooms: [{ name: "Suite", images: [{ url: room, alt: "Suite" }] }],
};

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

async function mount(
  adapter: Partial<BookingWebCheckoutAdapter>,
  profileRepository: PublicHotelProfileRepository = {} as never,
) {
  app = Fastify({ logger: false });
  await app.register(registerBookingWebPublicRoutes, {
    prefix: "/api/booking-web",
    checkoutAdapter: {
      ...unusedBookingWebCheckoutAdapter,
      ...adapter,
    } as BookingWebCheckoutAdapter,
    profileRepository,
  });
  return app;
}
const get = (path: string) =>
  app!.inject({ method: "GET", url: `/api/booking-web/hotels/stay/${path}` });

it("adds the photos' ready sizes next to the unchanged pricing offers", async () => {
  const readPhotoVariants = vi.fn(async () => sizes);
  await mount({ getPricingOffers: async () => offers, readPhotoVariants });
  const response = await get("pricing-offers");
  expect(response.statusCode).toBe(200);
  expect(response.json()).toEqual({ ...offers, photoVariants: sizes });
  expect(readPhotoVariants).toHaveBeenCalledWith([room]);
});

it("adds them to the checkout config's extras photos too", async () => {
  const config = { addons: [{ id: "breakfast", image: room, images: [room] }] };
  await mount({ getCheckoutConfig: async () => config, readPhotoVariants: async () => sizes });
  expect((await get("checkout-config")).json()).toEqual({ ...config, photoVariants: sizes });
});

it("answers as before when the sizes can't be read, are none, or there are no pipeline photos", async () => {
  await mount({
    getPricingOffers: async () => offers,
    readPhotoVariants: async () => {
      throw new Error("database down");
    },
  });
  expect((await get("pricing-offers")).json()).toEqual(offers);
  await app!.close();

  await mount({ getPricingOffers: async () => offers, readPhotoVariants: async () => ({}) });
  expect((await get("pricing-offers")).json()).toEqual(offers);
  await app!.close();

  const elsewhere = {
    rooms: [{ images: [{ url: "https://images.unsplash.com/photo-1", alt: null }] }],
  };
  const readPhotoVariants = vi.fn(async () => sizes);
  await mount({ getPricingOffers: async () => elsewhere, readPhotoVariants });
  expect((await get("pricing-offers")).json()).toEqual(elsewhere);
  expect(readPhotoVariants).not.toHaveBeenCalled();
  await app!.close();

  // An adapter without the sizes (older or test adapters) answers unchanged.
  await mount({ getPricingOffers: async () => offers });
  expect((await get("pricing-offers")).json()).toEqual(offers);
});

it("adds them to the hotel profile's cover and gallery, leaving the profile itself as it was", async () => {
  const cover = `https://images.vayada.com/media/${mediaId}/original_safe/publication-7c0e5a1b.webp`;
  const coverSizes = { [cover]: { originalSafe: { url: cover, width: 1920, height: 1280 } } };
  const profile = toPublicHotelProfileProjection(
    {
      id: "booking_hotel_stay",
      name: "Stay",
      slug: "stay",
      description: "A stay.",
      location: "Innsbruck",
      country: "AT",
      currency: "EUR",
      hero_image: cover,
      images: [cover],
      check_in_time: "15:00",
      check_out_time: "11:00",
      timezone: "Europe/Vienna",
      default_language: "en",
      updated_at: "2026-06-06T10:00:00.000Z",
    } as Parameters<typeof toPublicHotelProfileProjection>[0],
    "2026-06-06T11:00:00.000Z",
  );
  const repository = {
    findProfileBySlug: async (slug: string) => (slug === "stay" ? profile : null),
  } as unknown as PublicHotelProfileRepository;
  const readPhotoVariants = vi.fn(async () => coverSizes);
  await mount({ readPhotoVariants }, repository);
  const sized = (await app!.inject({ method: "GET", url: "/api/booking-web/hotels/stay" })).json();
  await app!.close();
  await mount({}, repository);
  const plain = (await app!.inject({ method: "GET", url: "/api/booking-web/hotels/stay" })).json();
  expect(plain.hotel.images.map((image: { url: string }) => image.url)).toContain(cover);
  expect(sized).toEqual({ ...plain, photoVariants: coverSizes });
  expect(readPhotoVariants).toHaveBeenCalledWith([cover]);
});

it("adds them to the agency page, its header's large address included", async () => {
  const header = room.replace("/original_safe/", "/large/");
  const page = { version: "agency-page.v1", headerImage: header, stays: [{ image: room }] };
  const both = { ...sizes, [header]: sizes[room]! };
  const readPhotoVariants = vi.fn(async () => both);
  await mount({ getAgencyPage: async () => page, readPhotoVariants } as never);
  const response = await app!.inject({ method: "GET", url: "/api/booking-web/agency-pages/stay" });
  expect(response.json()).toEqual({ ...page, photoVariants: both });
  expect(readPhotoVariants).toHaveBeenCalledWith([header, room]);
});

it("never holds a response up for the sizes, and never reshapes a list", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    // A read that never answers (a busy pool, a lock): the response goes out without sizes.
    await mount({
      getPricingOffers: async () => offers,
      readPhotoVariants: () => new Promise(() => {}),
    });
    const pending = get("pricing-offers");
    await vi.advanceTimersByTimeAsync(500);
    expect((await pending).json()).toEqual(offers);
  } finally {
    vi.useRealTimers();
  }
  await app!.close();

  const list = [{ images: [{ url: room }] }];
  const readPhotoVariants = vi.fn(async () => sizes);
  await mount({ getPricingOffers: async () => list, readPhotoVariants } as never);
  expect((await get("pricing-offers")).json()).toEqual(list);
  expect(readPhotoVariants).not.toHaveBeenCalled();
});
