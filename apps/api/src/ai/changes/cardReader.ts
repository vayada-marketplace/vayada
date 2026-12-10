// Reads the records a Yes/No card names (VAY-2524) through the app's own read routes, as the
// person who answers: their access token, their rights, their property scope. Nothing here acts as
// anyone else, and nothing reaches the model.
import type { FastifyInstance } from "fastify";
import { z } from "zod";

import { HIDDEN_GUEST_CONTACT } from "../../domains/bookingGuestContactAccess.js";
import { normalizeEmail } from "../../jobs/bookingEmails.js";
import { parsePricesChangeBasis } from "../actions/pricesChange.js";
import {
  CardReadError,
  type CardBookedTerms,
  type CardHostActionPreview,
  type CardReader,
} from "./changeCard.js";

const money = z.object({ amountDecimal: z.string(), currency: z.string() });
const rooms = z.object({
  items: z.array(
    z.object({
      roomId: z.string(),
      roomTypeId: z.string(),
      roomNumber: z.string(),
      status: z.string(),
      // The room type's rooms revision, as the PMS sends it back with a room change.
      metadata: z.object({ roomUnitsRevision: z.number().optional() }).nullish(),
    }),
  ),
});
const roomTypes = z.object({
  items: z.array(
    z.object({
      roomTypeId: z.string(),
      name: z.string(),
      ratePlans: z
        .array(
          z.object({
            ratePlanId: z.string(),
            name: z.string(),
            active: z.boolean(),
            pricingContractVersion: z.string().nullish(),
          }),
        )
        .optional(),
    }),
  ),
});
const calendarSettings = z.object({ autoRearrangeEnabled: z.boolean() });
const bookingPreview = z.object({
  grandTotal: money,
  pricingRevision: z.number().nullable(),
});
const roomBlocks = z.object({
  items: z.array(
    z.object({
      blockId: z.string(),
      version: z.string(),
      roomTypeId: z.string(),
      roomId: z.string().nullable(),
      startsOn: z.string(),
      endsOn: z.string(),
      blockedCount: z.number(),
      status: z.string(),
    }),
  ),
});
const linkedGroups = z.object({
  items: z.array(z.object({ memberRoomTypeIds: z.array(z.string()) })),
});
const thread = z.object({
  thread: z.object({
    version: z.number(),
    channel: z.enum(["ota", "email", "instagram"]),
    providerChannel: z.string().nullable(),
    guest: z.object({ displayName: z.string().nullable() }),
    lastMessage: z.object({ at: z.string().nullable() }),
    // Read leniently: a card about anything else in the conversation never needs it.
    replyRoute: z.object({ state: z.string().optional() }).optional(),
  }),
  replyDraft: z.object({ id: z.string() }).nullable().optional(),
});
const review = z.object({
  item: z.object({
    guestDisplayName: z.string().nullable(),
    channel: z.string().nullable(),
    rating: z.string().nullable(),
    reviewedAt: z.string().nullable(),
    body: z.string().nullable().optional(),
    hasReply: z.boolean().optional(),
    replySubmission: z.object({ state: z.string().nullable() }).nullable().optional(),
  }),
});
/** An email address as the booking's emails use it, or null for none or a hidden one. */
const emailAddress = (value: string | null | undefined): string | null => {
  const address = value?.trim();
  return address && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address) ? address : null;
};

const booking = z.object({
  item: z.object({
    bookingReference: z.string(),
    status: z.string(),
    stay: z.object({ checkIn: z.string(), checkOut: z.string() }),
    // The email only when the person may read guest contacts (VAY-2532 B1's card shows it).
    primaryGuest: z.object({ displayName: z.string(), email: z.string().nullable().optional() }),
    assignments: z.array(
      z.object({
        assignmentId: z.string(),
        roomTypeId: z.string(),
        roomId: z.string().nullable(),
        roomNumber: z.string().nullable(),
        assignmentStatus: z.string(),
        version: z.string().optional(),
        stay: z.object({ checkIn: z.string(), checkOut: z.string() }).optional(),
        // Read on its own: terms vayada can't word leave the card without them, not unreadable.
        bookedCancellation: z.unknown().optional(),
      }),
    ),
    addOns: z.array(z.object({ selectionId: z.string(), addonId: z.string(), name: z.string() })),
    pricing: z
      .object({ totalAmount: money, balanceAmount: money, amountStatus: z.string().optional() })
      .optional(),
    payment: z.object({ method: z.string().nullable(), status: z.string() }).optional(),
    awaitingHotelPaymentConfirmation: z.literal(true).optional(),
    // VAY-2532 D1: a booking request's deadline, its room and the card amount held for it.
    hostResponseDeadlineAt: z.string().nullable().optional(),
    bookedOffer: z.object({ roomName: z.string() }).optional(),
    cardHold: money.optional(),
  }),
});

// The booking page's publication review (VAY-2532 F): what is live, the latest publication and the
// setup's readiness.
const publicationOperation = z.object({
  operationId: z.string(),
  status: z.enum(["pending", "succeeded", "failed", "unknown"]),
  resultContentRevisionId: z.string().nullable(),
  failureCode: z.string().nullable(),
  completedAt: z.string().nullable(),
});
const publicationReview = z.object({
  activeContentRevisionId: z.string().nullable(),
  latestOperation: publicationOperation.nullable(),
  readiness: z.object({
    outcome: z.string(),
    status: z.string(),
    evaluatedAt: z.string(),
    sourceManifestHash: z.string().optional(),
    readinessHash: z.string().optional(),
  }),
});
const setupStatus = z.object({
  propertySelection: z.object({
    availableProperties: z.array(
      z.object({ propertyId: z.string(), displayName: z.string().nullable() }),
    ),
  }),
});

// A stay's booked cancellation terms (VAY-2560), as the reservation read gives them.
const days = z.number().int().min(0);
const bookedCancellation = z.union([
  z.object({ kind: z.literal("non_refundable") }),
  z.object({
    kind: z.literal("flexible"),
    terms: z.object({
      freeCancellationDeadlineDays: days,
      flexibleCancellationType: z.string().optional(),
      partialRefundTiers: z
        .array(z.object({ minDaysBeforeCheckIn: days, refundPercent: z.number().min(0).max(100) }))
        .optional(),
    }),
  }),
]);

/** The terms as a cancel follows them (bookedCancellationOutcome.ts); null when unreadable. */
function bookedTermsOf(value: unknown): CardBookedTerms | null {
  const parsed = bookedCancellation.safeParse(value);
  if (!parsed.success) return null;
  const terms = parsed.data;
  if (terms.kind === "non_refundable") return { kind: "non_refundable" };
  if (terms.terms.flexibleCancellationType !== "partial_refund")
    return { kind: "free", days: terms.terms.freeCancellationDeadlineDays };
  return {
    kind: "partial",
    tiers: (terms.terms.partialRefundTiers ?? []).map((tier) => ({
      days: tier.minDaysBeforeCheckIn,
      percent: tier.refundPercent,
    })),
  };
}

// A booking's latest date change request (VAY-2532 E); null when it has none.
const changeRequest = z
  .object({
    id: z.string(),
    status: z.string(),
    providerRequest: z.unknown().optional(),
    requestedCheckIn: z.string(),
    requestedCheckOut: z.string(),
    oldAddonIds: z.array(z.string()),
    requestedAddonIds: z.array(z.string()),
    requestedAddonNames: z.array(z.string()),
    priceDifference: z.number(),
    currency: z.string(),
  })
  .nullable();

// A booking's extras requests (VAY-2532 E3/E4), answered or not.
const extrasRequests = z.object({
  items: z.array(
    z.object({
      id: z.string(),
      status: z.string(),
      items: z.array(
        z.object({
          name: z.string(),
          pricingModel: z.string(),
          unitMinor: z.string(),
          currency: z.string(),
          guests: z.number(),
          nights: z.number(),
        }),
      ),
      totalMinor: z.string(),
      currency: z.string(),
    }),
  ),
});

// The published prices a bulk price change is planned from (VAY-2526), as prices_change@1 reads them.
const pricesChangeBasis = z.unknown().transform((value, context) => {
  const basis = parsePricesChangeBasis(value);
  if (!basis) {
    context.addIssue({ code: "custom", message: "not a bulk price change's read" });
    return z.NEVER;
  }
  return basis;
});

/** A booking action's stored preview (VAY-2532 D2): what was asked and what applying it does. */
const hostActionPreview = z.object({
  expiresAt: z.string(),
  request: z.object({
    action: z.string(),
    reason: z.string(),
    guestMessage: z.string().nullish(),
    cancellationKind: z.string().nullish(),
  }),
  impact: z.object({
    payment: z.string(),
    inventory: z.string(),
    currency: z.string(),
    // The stay after the action, and its total before and after (VAY-2560 date changes).
    checkIn: z.string(),
    checkOut: z.string(),
    totalAmount: z.string(),
    newTotalAmount: z.string(),
    cancellationPolicy: z
      .object({
        type: z.string(),
        previousDeadline: z.string().nullish(),
        newDeadline: z.string().nullish(),
        timezone: z.string().nullish(),
        lines: z
          .array(
            z.object({
              roomName: z.string(),
              roomCount: z.number().int().positive().nullish(),
              type: z.string(),
              previousDeadline: z.string().nullish(),
              newDeadline: z.string().nullish(),
            }),
          )
          .nullish(),
      })
      .nullish(),
    cardRefund: z
      .object({ paidMinor: z.string(), refundMinor: z.string(), currency: z.string() })
      .nullish(),
    cancellationOutcome: z
      .object({
        daysBeforeCheckIn: z.number(),
        totalMinor: z.string(),
        retainedMinor: z.string(),
      })
      .nullish(),
  }),
});

/** A booking's cancellation deadlines before and after a date change, per room when they differ. */
function termsOf(
  policy: z.infer<typeof hostActionPreview>["impact"]["cancellationPolicy"],
): CardHostActionPreview["terms"] {
  if (!policy) return null;
  const line = (each: {
    type: string;
    previousDeadline?: string | null;
    newDeadline?: string | null;
  }) => ({
    type: each.type,
    before: each.previousDeadline ?? null,
    after: each.newDeadline ?? null,
  });
  return policy.lines
    ? policy.lines.map((each) => ({
        roomName: each.roomName,
        roomCount: each.roomCount ?? null,
        ...line(each),
      }))
    : [{ roomName: null, roomCount: null, ...line(policy) }];
}

const property = (propertyId: string) => `/api/pms/properties/${encodeURIComponent(propertyId)}`;

/** A reader for one card, as the person whose bearer token this is. */
export function createCardReader(app: FastifyInstance, authorization: string): CardReader {
  const reads = new Map<string, Promise<unknown>>();
  const get = <T>(url: string, schema: z.ZodType<T>): Promise<T | null> => {
    let read = reads.get(url);
    if (!read) {
      read = (async () => {
        const response = await app.inject({ method: "GET", url, headers: { authorization } });
        if (response.statusCode === 404) return null;
        if (response.statusCode === 401 || response.statusCode === 403) {
          throw new CardReadError("not_allowed");
        }
        if (response.statusCode !== 200) throw new CardReadError("unavailable");
        const parsed = schema.safeParse(response.json());
        if (!parsed.success) throw new CardReadError("unavailable");
        return parsed.data;
      })();
      reads.set(url, read);
    }
    return read as Promise<T | null>;
  };
  // A property's lists are never "gone" while the person may read the property.
  const list = async <T>(url: string, schema: z.ZodType<T>): Promise<T> => {
    const value = await get(url, schema);
    if (value === null) throw new CardReadError("not_allowed");
    return value;
  };

  return {
    async rooms(propertyId) {
      return (await list(`${property(propertyId)}/rooms`, rooms)).items.map(
        ({ metadata, ...room }) => ({
          ...room,
          roomUnitsRevision: metadata?.roomUnitsRevision ?? null,
        }),
      );
    },
    async roomTypeNames(propertyId) {
      const { items } = await list(`${property(propertyId)}/room-types`, roomTypes);
      return new Map(items.map((item) => [item.roomTypeId, item.name]));
    },
    async roomBlock(propertyId, blockId) {
      const { items } = await list(`${property(propertyId)}/room-blocks`, roomBlocks);
      return items.find((item) => item.blockId.toLowerCase() === blockId.toLowerCase()) ?? null;
    },
    async linkedRoomTypeIds(propertyId, roomTypeId) {
      const { items } = await list(`${property(propertyId)}/linked-inventory-groups`, linkedGroups);
      const id = roomTypeId.toLowerCase();
      const linked = new Set<string>();
      for (const group of items) {
        const members = group.memberRoomTypeIds.map((member) => member.toLowerCase());
        if (members.includes(id))
          for (const member of members) if (member !== id) linked.add(member);
      }
      return [...linked];
    },
    async thread(propertyId, threadId) {
      const value = await get(
        // The guest's name only: one message is the least the route reads.
        `${property(propertyId)}/messaging/threads/${encodeURIComponent(threadId)}?messageLimit=1`,
        thread,
      );
      return (
        value && {
          version: value.thread.version,
          guestName: value.thread.guest.displayName,
          channel: value.thread.channel,
          providerChannel: value.thread.providerChannel,
          lastMessageAt: value.thread.lastMessage.at,
          // VAY-2532: a message from an AI app never goes past a draft that waits, and goes out
          // only while the Inbox can answer the conversation.
          draftWaiting: Boolean(value.replyDraft),
          ...(value.thread.replyRoute?.state === undefined
            ? {}
            : { replyReady: value.thread.replyRoute.state === "ready" }),
        }
      );
    },
    async review(propertyId, reviewId) {
      const value = await get(
        `${property(propertyId)}/reviews/${encodeURIComponent(reviewId)}`,
        review,
      );
      return (
        value && {
          guestName: value.item.guestDisplayName,
          channel: value.item.channel,
          rating: value.item.rating,
          reviewedAt: value.item.reviewedAt,
          body: value.item.body ?? null,
          // VAY-2532: a response, or one from vayada being sent or sent.
          answered:
            value.item.hasReply === true ||
            ["uncertain", "accepted"].includes(value.item.replySubmission?.state ?? ""),
        }
      );
    },
    async ratePlanName(propertyId, roomTypeId, ratePlanId) {
      const { items } = await list(`${property(propertyId)}/room-types`, roomTypes);
      const type = items.find((item) => item.roomTypeId.toLowerCase() === roomTypeId.toLowerCase());
      // Manual bookings price only the active published pricing-v2 plans; their ids are exact.
      const plan = type?.ratePlans?.find(
        (item) =>
          item.ratePlanId === ratePlanId &&
          item.active &&
          item.pricingContractVersion === "pricing.v2",
      );
      return plan?.name.trim() || null;
    },
    async bookingTotal(propertyId, stay) {
      // The booking form's own price preview, as the person: the price the booking will have.
      const response = await app.inject({
        method: "POST",
        url: `${property(propertyId)}/manual-bookings/preview`,
        headers: { authorization },
        payload: {
          contractVersion: "pms-manual-booking.v1",
          stays: [
            {
              position: 1,
              roomId: stay.roomId,
              checkIn: stay.checkIn,
              checkOut: stay.checkOut,
              adults: stay.adults,
              children: 0,
              ratePlanId: stay.ratePlanId,
              pricing: { kind: "rate_plan", manualOverride: null },
            },
          ],
          addOns: [],
        },
      });
      if (response.statusCode === 401 || response.statusCode === 403) {
        throw new CardReadError("not_allowed");
      }
      // Not bookable as asked: no such room or plan, no price, too many guests, wrong dates.
      if ([400, 404, 409, 422].includes(response.statusCode)) return null;
      if (response.statusCode !== 200) throw new CardReadError("unavailable");
      const parsed = bookingPreview.safeParse(response.json());
      if (!parsed.success) throw new CardReadError("unavailable");
      return { ...parsed.data.grandTotal, pricingRevision: parsed.data.pricingRevision };
    },
    async pricesChangeBasis(propertyId) {
      // Nothing published: null (404), as the read answers it.
      return get(`${property(propertyId)}/pricing-v2/bulk-change`, pricesChangeBasis);
    },
    async autoRearrange(propertyId) {
      return (await list(`${property(propertyId)}/calendar-settings`, calendarSettings))
        .autoRearrangeEnabled;
    },
    async changeRequest(propertyId, bookingId) {
      const value = await get(
        `${property(propertyId)}/reservations/${encodeURIComponent(bookingId)}/change-request`,
        changeRequest,
      );
      return (
        value && {
          id: value.id,
          status: value.status,
          fromChannel: value.providerRequest !== undefined && value.providerRequest !== null,
          requestedCheckIn: value.requestedCheckIn,
          requestedCheckOut: value.requestedCheckOut,
          oldAddonIds: value.oldAddonIds,
          requestedAddonIds: value.requestedAddonIds,
          requestedAddonNames: value.requestedAddonNames,
          priceDifference: value.priceDifference,
          currency: value.currency,
        }
      );
    },
    async extrasRequests(propertyId, bookingId) {
      const value = await get(
        `${property(propertyId)}/reservations/${encodeURIComponent(bookingId)}/extras-request`,
        extrasRequests,
      );
      return (value?.items ?? []).map((request) => ({
        id: request.id,
        status: request.status,
        extras: request.items.map(
          ({ name, pricingModel, unitMinor, currency, guests, nights }) => ({
            name,
            pricingModel,
            unitMinor,
            currency,
            guests,
            nights,
          }),
        ),
        totalMinor: request.totalMinor,
        currency: request.currency,
      }));
    },
    async hostActionPreview(propertyId, guestBookingId, previewId) {
      const value = await get(
        `${property(propertyId)}/reservations/${encodeURIComponent(guestBookingId)}` +
          `/host-actions/preview/${encodeURIComponent(previewId)}`,
        hostActionPreview,
      );
      return (
        value && {
          action: value.request.action,
          reason: value.request.reason,
          guestMessage: value.request.guestMessage ?? null,
          cancellationKind: value.request.cancellationKind ?? null,
          payment: value.impact.payment,
          inventory: value.impact.inventory,
          currency: value.impact.currency,
          stay: { checkIn: value.impact.checkIn, checkOut: value.impact.checkOut },
          total: { before: value.impact.totalAmount, after: value.impact.newTotalAmount },
          terms: termsOf(value.impact.cancellationPolicy),
          timezone: value.impact.cancellationPolicy?.timezone ?? null,
          cardRefund: value.impact.cardRefund ?? null,
          cancellationOutcome: value.impact.cancellationOutcome ?? null,
          expiresAt: value.expiresAt,
        }
      );
    },
    async bookingPublication(propertyId) {
      const value = await list(
        `/api/hotel-setup/properties/${encodeURIComponent(propertyId)}/publications/booking`,
        publicationReview,
      );
      // The setup can't be checked now: the card can't be shown, it isn't "changed" (a 404 here
      // is no hotel name: the card says "this hotel", the same on every read).
      if (value.readiness.outcome !== "evaluated") throw new CardReadError("unavailable");
      const setup = await get("/api/hotel-setup/status", setupStatus);
      const latest = value.latestOperation;
      const name = setup?.propertySelection.availableProperties.find(
        (item) => item.propertyId.toLowerCase() === propertyId.toLowerCase(),
      )?.displayName;
      const ready = value.readiness.outcome === "evaluated" && value.readiness.status === "ready";
      return {
        propertyName: name ?? null,
        activeContentRevisionId: value.activeContentRevisionId,
        // The live version's time only when its latest publication is what made it live.
        liveSince:
          latest?.status === "succeeded" &&
          value.activeContentRevisionId !== null &&
          latest.resultContentRevisionId === value.activeContentRevisionId
            ? latest.completedAt
            : null,
        // "unknown" is a publication the publisher can't confirm: still open, as the repository
        // treats it.
        inProgress: latest?.status === "pending" || latest?.status === "unknown",
        readiness: {
          ready,
          evaluatedAt: value.readiness.evaluatedAt,
          sourceManifestHash: value.readiness.sourceManifestHash ?? null,
          readinessHash: value.readiness.readinessHash ?? null,
        },
      };
    },
    async publicationOperation(propertyId, operationId) {
      const value = await get(
        `/api/hotel-setup/properties/${encodeURIComponent(propertyId)}/publications/booking/operations/${encodeURIComponent(operationId)}`,
        publicationOperation,
      );
      return (
        value && {
          status: value.status,
          completedAt: value.completedAt,
          failureCode: value.failureCode,
        }
      );
    },
    async booking(propertyId, guestBookingId) {
      const value = await get(
        `${property(propertyId)}/reservations/${encodeURIComponent(guestBookingId)}`,
        booking,
      );
      return (
        value && {
          guestName: value.item.primaryGuest.displayName,
          // Only an address: a person who may not read contacts gets "Hidden until you accept".
          guestEmail: emailAddress(value.item.primaryGuest.email),
          guestEmailHidden: value.item.primaryGuest.email === HIDDEN_GUEST_CONTACT,
          reference: value.item.bookingReference,
          status: value.item.status,
          checkIn: value.item.stay.checkIn,
          checkOut: value.item.stay.checkOut,
          rooms: value.item.assignments.map((room) => ({
            assignmentId: room.assignmentId,
            roomTypeId: room.roomTypeId,
            roomId: room.roomId,
            roomNumber: room.roomNumber,
            status: room.assignmentStatus,
            version: room.version ?? null,
            stay: room.stay ? { checkIn: room.stay.checkIn, checkOut: room.stay.checkOut } : null,
            terms: bookedTermsOf(room.bookedCancellation),
          })),
          addOns: value.item.addOns.map(({ selectionId, addonId, name }) => ({
            selectionId,
            addonId,
            name,
          })),
          ...(value.item.pricing && value.item.payment
            ? {
                payment: {
                  total: value.item.pricing.totalAmount,
                  balance: value.item.pricing.balanceAmount,
                  method: value.item.payment.method,
                  status: value.item.payment.status,
                  amountUnverified: value.item.pricing.amountStatus === "unverified",
                  awaitingConfirmation: value.item.awaitingHotelPaymentConfirmation === true,
                  deadline: value.item.hostResponseDeadlineAt ?? null,
                  cardHold: value.item.cardHold ?? null,
                },
              }
            : {}),
          ...(value.item.bookedOffer ? { roomName: value.item.bookedOffer.roomName } : {}),
          // An address vayada's emails go to (VAY-2532 E3/E4); hidden from a person who can't read
          // guest contacts, it is still there.
          guestHasEmail:
            value.item.primaryGuest.email === HIDDEN_GUEST_CONTACT ||
            normalizeEmail(value.item.primaryGuest.email) !== null,
        }
      );
    },
  };
}
