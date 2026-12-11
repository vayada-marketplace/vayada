import { createBookingPublicationReviewClient } from "@vayada/product-onboarding/bookingPublicationReviewApi";

import { apiClient } from "./client";

type ReviewClient = ReturnType<typeof createBookingPublicationReviewClient>;

/** How long after a load starts another plain load of the property may still share it (VAY-2660). */
export const LOAD_JOIN_WINDOW_MS = 250;

/**
 * VAY-2660: the header's Live pill and the dashboard's status card ask for a property's review
 * together. A plain load that starts within LOAD_JOIN_WINDOW_MS of another one of the property
 * gets the same answer, or the same error, instead of a second request. Later loads, loads after a
 * publish and loads with a recovery key or request options ask on their own, so no answer is
 * older than the window or from before the hotel's own publish.
 */
export function shareInFlightLoads(
  client: ReviewClient,
  now: () => number = Date.now,
): ReviewClient {
  const running = new Map<string, { startedAt: number; load: ReturnType<ReviewClient["load"]> }>();
  return {
    ...client,
    load(propertyId, idempotencyKey, options) {
      if (idempotencyKey !== undefined || options !== undefined)
        return client.load(propertyId, idempotencyKey, options);
      const shared = running.get(propertyId);
      if (shared && now() - shared.startedAt <= LOAD_JOIN_WINDOW_MS) return shared.load;
      const started = client.load(propertyId).finally(() => {
        if (running.get(propertyId)?.load === started) running.delete(propertyId);
      });
      running.set(propertyId, { startedAt: now(), load: started });
      return started;
    },
    async publish(attempt) {
      try {
        return await client.publish(attempt);
      } finally {
        // A load already running began before this publish: the next one asks again.
        running.delete(attempt.propertyId);
      }
    },
  };
}

/** The same publication review and publish API as the setup "Booking Engine" card (VAY-2187). */
export const bookingPublicationApi = shareInFlightLoads(
  createBookingPublicationReviewClient(apiClient),
);
