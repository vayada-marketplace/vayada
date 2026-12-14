import type { RequestContext } from "@vayada/backend-auth";

import { createBookingGuestChoiceStore } from "./bookingGuestChoiceStore.js";
import { createPgBookingGuestPolicyScopeAuthorizationPort } from "./bookingGuestPolicyScopeAuthorization.js";
import {
  createBookingStatusOperatingCalendar,
  type BookingStatusReads,
} from "./bookingStatusReads.js";
import type { HotelFirstRunFactsPorts } from "./hotelFirstRunFacts.js";
import { createReplacementPricingCommands } from "./replacementPricingCommands.js";

/** The reads of the first-run state that lock. */
export type HotelFirstRunStateReads = Pick<
  HotelFirstRunFactsPorts,
  "pricing" | "calendarRead" | "guestRules" | "readiness"
>;

/**
 * VAY-2687: those reads without their locks, for showing the state only (GET /first-run). Each is a
 * check of its own on the booking page status's connections, and the state reads them one after the
 * other, so it never holds one of those while it waits for the next. The first run itself (POST)
 * writes from what it reads and keeps the locking reads.
 */
export function createHotelFirstRunStateReads(
  { check }: Pick<BookingStatusReads, "check">,
  /** The booking page status's own lock-free check (`statusReadinessProvider`). */
  readiness: HotelFirstRunFactsPorts["readiness"],
): (context: RequestContext) => HotelFirstRunStateReads {
  return (context) => ({
    pricing: {
      read: (propertyId) =>
        check((reads) => createReplacementPricingCommands(reads, context).read(propertyId)),
    },
    calendarRead: {
      getCurrentOperatingCalendarConfiguration: (propertyId) =>
        check((reads) =>
          createBookingStatusOperatingCalendar(reads).getCurrentOperatingCalendarConfiguration(
            propertyId,
          ),
        ),
    },
    guestRules: {
      read: (scope) =>
        check((reads) =>
          createBookingGuestChoiceStore(reads, (client) =>
            createPgBookingGuestPolicyScopeAuthorizationPort({ pool: client }),
          ).read(scope),
        ),
    },
    readiness,
  });
}
