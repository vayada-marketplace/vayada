import { createBookingPublicationReviewClient } from "@vayada/product-onboarding/bookingPublicationReviewApi";

import { apiClient } from "./client";

type ReviewClient = ReturnType<typeof createBookingPublicationReviewClient>;

/**
 * VAY-2660: the header's Live pill and the dashboard's status card ask for a property's review
 * together. While one plain load of a property runs, another gets the same answer, or the same
 * error, instead of a second request; once it settles the next load asks again. A load with a
 * recovery key or request options is always its own.
 */
export function shareInFlightLoads(client: ReviewClient): ReviewClient {
  const running = new Map<string, ReturnType<ReviewClient["load"]>>();
  return {
    ...client,
    load(propertyId, idempotencyKey, options) {
      if (idempotencyKey !== undefined || options !== undefined)
        return client.load(propertyId, idempotencyKey, options);
      const shared = running.get(propertyId);
      if (shared) return shared;
      const started = client.load(propertyId).finally(() => {
        if (running.get(propertyId) === started) running.delete(propertyId);
      });
      running.set(propertyId, started);
      return started;
    },
  };
}

/** The same publication review and publish API as the setup "Booking Engine" card (VAY-2187). */
export const bookingPublicationApi = shareInFlightLoads(
  createBookingPublicationReviewClient(apiClient),
);
