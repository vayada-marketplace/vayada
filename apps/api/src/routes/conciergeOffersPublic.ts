import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

import {
  isOfferExpired,
  offerRoomSearch,
  offerView,
  type ConciergeOffers,
} from "../concierge/offers.js";
import type { LiveStaySearch, LiveStaySearchResult } from "../domains/liveStaySearch.js";
import { createBookingLookupRateLimit } from "../platform/bookingLookupRateLimit.js";

/**
 * VAY-2543: the offer page behind a Concierge link, on the hotel's booking page
 * (`/<locale>/offer/<token>`). Guests' browsers call these straight to this API, so the limit
 * counts each guest, and app.ts keeps the guest's address out of the access log. A wrong link and
 * another hotel's link get the same 404.
 */
export const CONCIERGE_OFFER_PATH =
  /^\/api\/booking-web\/hotels\/([^/]+)\/concierge-offers\/[^/]+(?:\/opened)?\/?$/;

/** Per guest address and minute, opening and reading together. */
const OFFER_REQUESTS_PER_MINUTE = 20;

export type ConciergeOfferRoutesOptions = {
  offers: Pick<ConciergeOffers, "read" | "markOpened">;
  /** The live stay search: an offer shows its rooms as they stand now. */
  search: (search: LiveStaySearch) => Promise<LiveStaySearchResult>;
  /** The hotel a booking page address belongs to. */
  propertyIdOfSlug: (slug: string) => Promise<string | null>;
  now?: () => Date;
};

type OfferParams = { slug: string; token: string };

function notFound(): Error {
  return Object.assign(new Error("Offer not found."), { statusCode: 404 });
}

export function registerConciergeOfferRoutes(
  app: FastifyInstance,
  options: ConciergeOfferRoutesOptions,
): void {
  const now = options.now ?? (() => new Date());
  const rateLimit = createBookingLookupRateLimit({
    now: () => now().getTime(),
    limit: OFFER_REQUESTS_PER_MINUTE,
  });

  const guarded = {
    // Fastify's own lines for these routes are off: they would carry the guest's address.
    onError: async (request: FastifyRequest, _reply: FastifyReply, error: Error) => {
      if (((error as { statusCode?: number }).statusCode ?? 500) >= 500)
        request.log.error({ err: error }, "Concierge offer failed");
    },
    onRequest: async (request: FastifyRequest, reply: FastifyReply) => {
      reply.header("Cache-Control", "no-store");
      reply.header("X-Robots-Tag", "noindex");
      const limit = rateLimit(request.ip || "unknown");
      if (!limit.allowed) {
        reply.header("Retry-After", String(limit.retryAfterSeconds));
        throw Object.assign(new Error("Too many requests. Please try again in a minute."), {
          statusCode: 429,
        });
      }
    },
  };

  app.get<{ Params: OfferParams }>(
    "/hotels/:slug/concierge-offers/:token",
    guarded,
    async (request) => {
      const offer = await options.offers.read(request.params.token);
      if (!offer || offer.propertyId !== (await options.propertyIdOfSlug(request.params.slug)))
        throw notFound();
      const at = now();
      // One search per room (at most 3), so each is priced: one search of the whole hotel prices
      // only its first rates.
      const searches: LiveStaySearchResult[] = [];
      if (!isOfferExpired(offer, at))
        for (const room of offer.rooms) {
          const search = offerRoomSearch(offer, room.roomTypeId, offer.propertyId);
          if (search) searches.push(await options.search(search));
        }
      return offerView(offer, searches, at);
    },
  );

  // The page posts this once it shows the offer, so Concierge knows the guest saw it. It answers
  // the same whether or not the link is valid.
  app.post<{ Params: OfferParams }>(
    "/hotels/:slug/concierge-offers/:token/opened",
    guarded,
    async (request, reply) => {
      const propertyId = await options.propertyIdOfSlug(request.params.slug);
      if (propertyId) await options.offers.markOpened(request.params.token, propertyId);
      return reply.code(204).send();
    },
  );
}
