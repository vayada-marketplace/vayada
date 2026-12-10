import { projectBookingRoomSelection } from "./bookingRoomSelectionProjection.js";
import {
  hostPolicyImpact,
  hostSelectionPolicyImpact,
  retainHostRoomPolicies,
  type HostPolicyImpact,
} from "./bookingHostPolicyImpact.js";
import { AuthorizationError } from "@vayada/backend-authorization";
import { createHash, randomUUID } from "node:crypto";
import pg from "pg";
import { targetBookingHostActionPrimitives as bookingOwner } from "../routes/bookingWebPublic.js";
import {
  hostBookingActionConflict,
  type HostBookingAction,
  type HostBookingConflict,
} from "./bookingHostActionEligibility.js";
import type { BookingHostActionGuards } from "./bookingHostActionGuards.js";
import {
  inventoryReservationReceiptFromBookingMetadata,
  type DirectBookingInventoryReservationPort,
  type InventoryReservationReceipt,
} from "../platform/inventoryReservation.js";
import { captureDirectNightlyRevenueEvidence } from "./stripeBookingSettlement.js";
import { enqueueBookingTransitionNotifications } from "../jobs/bookingEmails.js";
import { appendMissingAddonRevenueEvidence } from "./bookingAddonRevenueEvidence.js";
import { loadPricingBookingCancellation } from "./pricingBookingCancellation.js";
import {
  applyPricingStayDateChange,
  checkPricingStayDateChangeHolds,
  PricingStayDateChangeRefused,
  quotePricingStayDateChange,
  repriceFromPublication,
  type PricingStayHoldReserver,
  type PricingStayRepricer,
} from "./pricingStayDateChange.js";
import type { BookedCancellationOutcome } from "@vayada/domain-booking";
import {
  executePricingCardRefundSoon,
  PricingCardRefundError,
  previewPricingCardRefund,
  retryPricingCardRefund,
  stagePricingCardRefund,
  type StagedPricingCardRefund,
} from "./pricingCardRefund.js";
import type { StripeBookingPaymentProvider } from "./stripeBookingPayments.js";
import { recordPricingRetainedRevenue } from "./pricingRetainedRevenue.js";
import { GUEST_SEND_TEXT_REFUSALS, guestSendTextRefusal } from "./guestSendText.js";
import { isAskedFirstAiChange } from "../routes/aiChangeRequest.js";

export type HostActionRequest = {
  action: HostBookingAction;
  checkIn?: string;
  checkOut?: string;
  reason: string;
  guestMessage?: string;
  /** Cancel only. "guest_request" applies the booked terms (VAY-2100); default: property cancels, no fee. */
  cancellationKind?: "property" | "guest_request";
};
export type HostActionScope = { propertyId: string; bookingId: string; actorUserId: string };
export type HostActionImpact = {
  action: HostBookingAction;
  pricingFingerprint: string;
  checkIn: string;
  checkOut: string;
  totalAmount: string;
  newTotalAmount: string;
  currency: string;
  cancellationPolicy: HostPolicyImpact | null;
  oldPolicy: Record<string, unknown>;
  newPolicy: Record<string, unknown>;
  inventory: "release" | "replace";
  payment: "no_payment_received" | "authorization_void" | "card_refund";
  /** A paid card stay's cancel (VAY-2205): what was paid and what goes back to the card, in
   * minor units. A property cancel refunds everything; a guest request follows the booked terms. */
  cardRefund?: { paidMinor: string; refundMinor: string; currency: string };
  /** Guest-requested cancel of a pricing-v2 stay: what its booked terms keep today. Unpaid, so
   * recorded only; no money moves and nothing is counted as revenue. */
  cancellationOutcome?: BookedCancellationOutcome;
};
export type HostActionPreview = {
  previewId: string;
  expiresAt: string;
  impact: HostActionImpact;
};
export type HostActionResult = { bookingId: string; lifecycleStatus: string };
/** A stored preview with what was asked (VAY-2532 D2, VAY-2560): an AI change's card shows it. */
export type StoredHostActionPreview = HostActionPreview & { request: HostActionRequest };
/** VAY-2099: staff without `pms.reservation.cancel` (who can still accept a request) may reject only
 * a "hotel confirms" request, never a bank transfer or PayPal booking waiting for its payment. */
export type HostActionPermissions = {
  requestsOnly?: boolean;
  /** VAY-2532 D2: an AI app may reject only what is surely a request waiting for the hotel's answer
   * (as above): a bank transfer or PayPal booking may be one the hotel accepted, waiting for its
   * payment. Others are not eligible, whatever the person may do. Set for every AI app's preview
   * and Apply, so VAY-2560 also moves only a pricing-v2 stay's dates for one: the older path
   * records no "Made by AI" on the booking. */
  waitingRequestsOnly?: boolean;
};
/** VAY-2532 D2: the AI change an Apply runs for (the executor's), checked in its transaction. */
export type HostActionAiChange = { operationId: string; organizationId: string };
/**
 * VAY-2560: on the status event of a change an AI asked for and a person said Yes to, so the
 * booking can say "Made by AI · <name> said yes" (as Booking Admin does for AI promo codes).
 */
export type MadeByAiMark = { operationId: string; approvedByUserId: string };
/** The AI change that may apply a preview of each action (VAY-2532 D2, VAY-2560). */
const AI_HOST_ACTIONS: Partial<Record<HostBookingAction, string>> = {
  reject: "booking_request_reject",
  cancel: "booking_cancel",
  edit_dates: "booking_dates_change",
};
/** An AI change's Apply that vayada refuses (VAY-2532 D2). */
export class HostActionAiRefusal extends Error {
  constructor(
    readonly statusCode: 403 | 422,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}
export type BookingHostActions = {
  preview(
    scope: HostActionScope,
    request: HostActionRequest,
    permissions?: HostActionPermissions,
  ): Promise<HostActionPreview>;
  findAction(scope: HostActionScope, previewId: string): Promise<HostBookingAction | null>;
  /**
   * The person's own preview of this booking until it expires; null after, for anyone else, or
   * once the booking changed since (its Apply would refuse it as stale).
   */
  findPreview(scope: HostActionScope, previewId: string): Promise<StoredHostActionPreview | null>;
  apply(
    scope: HostActionScope,
    previewId: string,
    idempotencyKey: string,
    permissions?: HostActionPermissions,
    aiChange?: HostActionAiChange,
  ): Promise<HostActionResult>;
  /** Asks Stripe again for a cancelled stay's failed card refund, same amount (VAY-2205). */
  retryCardRefund(
    scope: HostActionScope,
    idempotencyKey: string,
  ): Promise<{ status: "succeeded" | "pending" | "failed" | "busy" }>;
  close(): Promise<void>;
};
export class HostActionError extends Error {
  readonly statusCode = 409;
  constructor(
    readonly code: HostBookingConflict["code"],
    message: string,
  ) {
    super(message);
  }
}
const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const hash = (value: unknown) =>
  createHash("sha256").update(bookingOwner.stableJson(value)).digest("hex");

/** A pricing-v2 date change the host can't make here is a refused action, not a server error. */
async function refusedAsHostError<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof PricingStayDateChangeRefused)
      throw new HostActionError(error.code, error.message);
    throw error;
  }
}

export function createBookingHostActions(config: {
  pool: pg.Pool;
  inventory: DirectBookingInventoryReservationPort;
  guards: BookingHostActionGuards;
  now?: () => Date;
  /** Prices a pricing-v2 date change; the current public publication by default. */
  repriceStay?: PricingStayRepricer;
  /** Holds a pricing-v2 date change's new nights; the pricing-v2 quote reservation by default. */
  reserveStayHolds?: PricingStayHoldReserver;
  /** Refunds a cancelled paid pricing-v2 card stay after the commit; without it such stays can't
   * be cancelled here (VAY-2205). */
  cardRefunds?: StripeBookingPaymentProvider;
}): BookingHostActions {
  const now = config.now ?? (() => new Date());
  const pricingMove = (
    scope: HostActionScope,
    reservation: InventoryReservationReceipt,
    at: Date,
  ) => ({
    propertyId: scope.propertyId,
    bookingId: scope.bookingId,
    reservation,
    occurredAt: at,
    inventory: config.inventory,
    guards: config.guards,
    reserveHolds: config.reserveStayHolds,
  });
  const inspect = async (
    client: pg.PoolClient,
    scope: HostActionScope,
    request: HostActionRequest,
    at: Date,
    /** Apply moves the holds for real, so it skips the preview's trial move. */
    applying = false,
    permissions: HostActionPermissions = {},
  ) => {
    // NO KEY UPDATE: a v2 stay's PMS adoption (inventory lock, then a FOR KEY SHARE reference to
    // this row) can finish instead of deadlocking against a host action (VAY-2100).
    const booking = await bookingOwner.loadBooking(
      client,
      scope.propertyId,
      scope.bookingId,
      "no_key",
    );
    await config.guards.lockInventory(client, scope.propertyId);
    const metadata = object(booking.bookingMetadata);
    const offer = object(metadata["selectedOffer"]);
    const conflict = hostBookingActionConflict(request.action, {
      ...booking,
      paymentMethod:
        typeof metadata["paymentMethod"] === "string" ? metadata["paymentMethod"] : null,
      acceptanceMode:
        typeof metadata["acceptanceMode"] === "string" ? metadata["acceptanceMode"] : null,
      pricingQuoteBooking: metadata["targetSource"] === "pricing_quote_draft",
      cardRefunds: !!config.cardRefunds,
      operationalStayStarted: await config.guards.stayStarted(
        client,
        scope.propertyId,
        scope.bookingId,
      ),
      hasPurchasedAddons:
        Array.isArray(offer["addonPurchases"]) && offer["addonPurchases"].length > 0,
    });
    if (conflict) throw new HostActionError(conflict.code, conflict.message);
    const waitingRequest =
      metadata["acceptanceMode"] === "request" &&
      metadata["paymentMethod"] !== "bank_transfer" &&
      metadata["paymentMethod"] !== "paypal";
    if (request.action === "reject" && permissions.waitingRequestsOnly && !waitingRequest)
      throw new HostActionError(
        "invalid_lifecycle",
        "The booking is not a request waiting for the hotel's answer.",
      );
    if (request.action === "reject" && permissions.requestsOnly && !waitingRequest)
      throw new AuthorizationError("Missing required permission: pms.reservation.cancel");
    const payment = await config.guards.payment(client, {
      ...scope,
      action: request.action,
      apply: false,
      occurredAt: at,
      authorized: booking.paymentStatus === "authorized",
    });
    const property = await bookingOwner.loadProperty(client, scope.propertyId);
    const reservation = inventoryReservationReceiptFromBookingMetadata(
      booking.bookingMetadata,
      scope.propertyId,
    );
    if (!reservation)
      throw new HostActionError(
        "inventory_unavailable",
        "The booking inventory receipt is unavailable.",
      );
    // Pricing-v2 stays reprice from the current publication with their booked terms (VAY-2110).
    const pricingV2 = metadata["targetSource"] === "pricing_quote_draft";
    if (request.action === "edit_dates" && !pricingV2 && permissions.waitingRequestsOnly)
      throw new HostActionError(
        "unsupported_edit",
        "This booking's dates can't be changed by an AI app. A person can change them in vayada.",
      );
    const pricingChange =
      request.action === "edit_dates" && pricingV2
        ? await refusedAsHostError(async () => {
            const change = await quotePricingStayDateChange(client, {
              booking,
              request,
              today: bookingOwner.propertyDate(property.timezone, at),
              reprice: config.repriceStay ?? repriceFromPublication,
            });
            if (!applying)
              await checkPricingStayDateChangeHolds(client, change, {
                ...pricingMove(scope, reservation, at),
                previewId: randomUUID(),
              });
            return change;
          })
        : null;
    const dates =
      request.action === "edit_dates" && !pricingV2
        ? await bookingOwner.previewDates(client, config.inventory, property, booking, request, at)
        : null;
    if (dates?.blocked)
      throw new HostActionError(
        "inventory_unavailable",
        dates.blockReason ?? "These dates are unavailable.",
      );
    const newOffer = dates
      ? retainHostRoomPolicies(offer, {
          ...object(dates.pricingSnapshot?.["selectedOffer"]),
          publicPolicy: offer["publicPolicy"],
          policySnapshot: offer["policySnapshot"],
          rateSummary: offer["rateSummary"],
        })
      : offer;
    const frozenPolicy = offer["roomSelection"]
      ? object(offer["publicPolicy"])
      : object(metadata["policySnapshot"]);
    const cancellationPolicy = pricingChange
      ? pricingChange.cancellationPolicy
      : offer["roomSelection"]
        ? hostSelectionPolicyImpact(
            offer,
            booking.checkIn,
            dates?.requestedCheckIn ?? booking.checkIn,
            property.timezone,
          )
        : hostPolicyImpact(
            frozenPolicy,
            {
              ...object(offer["rateSummary"]),
              rateType: offer["rateType"] ?? object(offer["rateSummary"])["rateType"],
            },
            booking.checkIn,
            dates?.requestedCheckIn ?? booking.checkIn,
            property.timezone,
          );
    if (dates && !cancellationPolicy)
      throw new HostActionError(
        "unsupported_edit",
        "The booked cancellation terms cannot be previewed for a date change.",
      );
    const cancellationOutcome =
      request.action === "cancel" && request.cancellationKind === "guest_request"
        ? await loadPricingBookingCancellation(client, {
            propertyId: scope.propertyId,
            guestBookingId: scope.bookingId,
            stay: {
              checkIn: booking.checkIn,
              checkOut: booking.checkOut,
              roomCount: booking.roomCount,
              currency: booking.currency,
            },
            cancelledAt: at,
          })
        : undefined;
    if (cancellationOutcome === null)
      throw new HostActionError(
        "unsupported_edit",
        "The booked cancellation terms cannot be applied to this booking. Cancel it as the property.",
      );
    const cardRefund =
      payment === "card_refund"
        ? await previewPricingCardRefund(client, {
            propertyId: scope.propertyId,
            guestBookingId: scope.bookingId,
            retainedMinor: cancellationOutcome?.retainedMinor ?? "0",
          })
        : null;
    if (payment === "card_refund" && !cardRefund)
      throw new HostActionError(
        "payment_adjustment_required",
        "This booking's card payment can't be refunded here.",
      );
    const impact: HostActionImpact = {
      action: request.action,
      pricingFingerprint: hash(
        pricingChange
          ? pricingChange.fingerprint
          : dates
            ? {
                ...projectBookingRoomSelection(newOffer),
                nightly: newOffer["nightlyRoomAmounts"],
                promotion: newOffer["promotion"],
                roomTotal: dates.pricingSnapshot?.["roomTotal"],
                taxesAndFees: dates.pricingSnapshot?.["taxesAndFees"],
                discounts: dates.pricingSnapshot?.["discounts"],
                promotionDiscount: dates.pricingSnapshot?.["promotionDiscount"],
              }
            : null,
      ),
      checkIn: pricingChange?.requestedCheckIn ?? dates?.requestedCheckIn ?? booking.checkIn,
      checkOut: pricingChange?.requestedCheckOut ?? dates?.requestedCheckOut ?? booking.checkOut,
      totalAmount: Number(booking.totalAmount).toFixed(2),
      newTotalAmount: (
        pricingChange?.newTotal ??
        dates?.newTotal ??
        Number(booking.totalAmount)
      ).toFixed(2),
      currency: booking.currency,
      cancellationPolicy,
      oldPolicy: frozenPolicy,
      newPolicy: offer["roomSelection"] ? object(newOffer["publicPolicy"]) : frozenPolicy,
      inventory: dates || pricingChange ? "replace" : "release",
      payment,
      ...(cardRefund
        ? {
            cardRefund: {
              paidMinor: cardRefund.paidMinor.toString(),
              refundMinor: cardRefund.refundMinor.toString(),
              currency: cardRefund.currency,
            },
          }
        : {}),
      ...(cancellationOutcome ? { cancellationOutcome } : {}),
    };
    return {
      booking,
      property,
      reservation,
      dates,
      pricingChange,
      newOffer,
      impact,
      revision: hash(booking),
    };
  };
  return {
    async findAction(scope, previewId) {
      const row = await config.pool.query<{ action: HostBookingAction }>(
        `SELECT action FROM booking.host_action_previews WHERE id=$1::uuid AND property_id=$2::uuid AND guest_booking_id=$3::uuid AND actor_user_id=$4::uuid`,
        [previewId, scope.propertyId, scope.bookingId, scope.actorUserId],
      );
      return row.rows[0]?.action ?? null;
    },
    async findPreview(scope, previewId) {
      const row = await config.pool.query<{
        request: HostActionRequest;
        impact: HostActionImpact;
        revision: string;
        expiresAt: Date;
      }>(
        `SELECT request,impact,booking_revision AS revision,expires_at AS "expiresAt"
         FROM booking.host_action_previews
         WHERE id=$1::uuid AND property_id=$2::uuid AND guest_booking_id=$3::uuid
           AND actor_user_id=$4::uuid AND expires_at > $5::timestamptz`,
        [previewId, scope.propertyId, scope.bookingId, scope.actorUserId, now().toISOString()],
      );
      const preview = row.rows[0];
      if (!preview) return null;
      // VAY-2560: the booking changed since (another Yes moved it, a person edited it): the
      // preview no longer says what an Apply would do, so a card showing it closes.
      const booking = await bookingOwner
        .loadBooking(config.pool, scope.propertyId, scope.bookingId)
        .catch(() => null);
      if (!booking || hash(booking) !== preview.revision) return null;
      return {
        previewId: previewId.toLowerCase(),
        expiresAt: new Date(preview.expiresAt).toISOString(),
        impact: preview.impact,
        request: preview.request,
      };
    },
    async close() {
      await config.pool.end();
    },
    async retryCardRefund(scope, idempotencyKey) {
      const provider = config.cardRefunds;
      if (!provider)
        throw new HostActionError("payment_adjustment_required", "Card refunds are unavailable.");
      const at = now();
      const staged = await bookingOwner.transaction(config.pool, async (client) => {
        // The booking row scopes the retry to this property; then the card payment, as a cancel.
        await bookingOwner.loadBooking(client, scope.propertyId, scope.bookingId, "no_key");
        try {
          return await retryPricingCardRefund(client, {
            propertyId: scope.propertyId,
            guestBookingId: scope.bookingId,
            commandKey: idempotencyKey,
            occurredAt: at,
          });
        } catch (error) {
          if (!(error instanceof PricingCardRefundError)) throw error;
          throw new HostActionError(
            "payment_adjustment_required",
            "This booking has no failed card refund to retry.",
          );
        }
      });
      const status = await executePricingCardRefundSoon(config.pool, provider, staged.commandId);
      return { status };
    },
    async preview(scope, request, permissions) {
      const at = now();
      return bookingOwner.transaction(config.pool, async (client) => {
        const state = await inspect(client, scope, request, at, false, permissions);
        const previewId = randomUUID();
        const expiresAt = new Date(at.getTime() + 600_000).toISOString();
        await client.query(
          `INSERT INTO booking.host_action_previews
           (id,property_id,guest_booking_id,actor_user_id,booking_revision,action,request,impact,created_at,expires_at)
           VALUES ($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5,$6,$7::jsonb,$8::jsonb,$9::timestamptz,$10::timestamptz)`,
          [
            previewId,
            scope.propertyId,
            scope.bookingId,
            scope.actorUserId,
            state.revision,
            request.action,
            JSON.stringify(request),
            JSON.stringify(state.impact),
            at.toISOString(),
            expiresAt,
          ],
        );
        return { previewId, expiresAt, impact: state.impact };
      });
    },
    async apply(scope, previewId, idempotencyKey, permissions, aiChange) {
      const at = now();
      const context = {
        operation: "booking.host-action",
        actorUserId: scope.actorUserId,
        requestId: previewId,
        correlationId: previewId,
        idempotencyKey,
        fingerprint: hash({ ...scope, previewId }),
        occurredAt: at,
      };
      // Set inside the transaction below; a plain `null` initialiser would narrow it to null here.
      let refund = null as StagedPricingCardRefund | null;
      const result = await bookingOwner.transaction(config.pool, async (client) => {
        const command = await bookingOwner.reserveCommand(client, scope.propertyId, context);
        if (command.status === "replay") return command.body as HostActionResult;
        const saved = await client.query<{
          request: HostActionRequest;
          impact: HostActionImpact;
          revision: string;
          expiresAt: Date;
        }>(
          `SELECT request,impact,booking_revision AS revision,expires_at AS "expiresAt"
           FROM booking.host_action_previews WHERE id=$1::uuid AND property_id=$2::uuid
             AND guest_booking_id=$3::uuid AND actor_user_id=$4::uuid`,
          [previewId, scope.propertyId, scope.bookingId, scope.actorUserId],
        );
        const preview = saved.rows[0];
        if (!preview || new Date(preview.expiresAt).getTime() <= at.getTime())
          throw new HostActionError(
            "stale_preview",
            "Preview expired or unavailable. Preview this action again.",
          );
        // VAY-2532 D2: an AI change applies only the preview a person said Yes to on its card,
        // and its message to the guest is checked again; a refusal rolls everything back.
        if (aiChange) await checkAiApply(client, scope, previewId, preview.request, aiChange);
        // The person who said Yes is the one the AI change runs as (checkAiApply bound it).
        const madeByAi: MadeByAiMark | undefined = aiChange
          ? { operationId: aiChange.operationId, approvedByUserId: scope.actorUserId }
          : undefined;
        const state = await inspect(
          client,
          scope,
          preview.request,
          at,
          true,
          aiChange ? { ...permissions, waitingRequestsOnly: true } : permissions,
        );
        if (state.revision !== preview.revision || hash(state.impact) !== hash(preview.impact))
          throw new HostActionError(
            "stale_preview",
            "The booking or its impact changed. Preview this action again.",
          );
        await config.guards.payment(client, {
          ...scope,
          action: preview.request.action,
          apply: true,
          occurredAt: at,
          authorized: state.booking.paymentStatus === "authorized",
        });
        // A paid card stay gets back what the cancel doesn't keep; Stripe hears of it after commit.
        if (state.impact.payment === "card_refund")
          try {
            refund = await stagePricingCardRefund(client, {
              propertyId: scope.propertyId,
              guestBookingId: scope.bookingId,
              retainedMinor: state.impact.cancellationOutcome?.retainedMinor ?? "0",
              requestedBy: "host",
              commandKey: idempotencyKey,
              occurredAt: at,
            });
          } catch (error) {
            if (!(error instanceof PricingCardRefundError)) throw error;
            throw new HostActionError(
              "payment_adjustment_required",
              "This booking's card payment can't be refunded here.",
            );
          }
        const amendment = state.dates
          ? await config.guards.prepareDateEdit(client, {
              ...scope,
              previewId,
              receipt: state.reservation,
              occurredAt: at,
            })
          : null;
        // A pricing-v2 date change moves its own holds below (VAY-2110).
        if (!state.pricingChange)
          await config.inventory.release({
            transaction: client,
            propertyId: scope.propertyId,
            reservation: state.reservation,
            occurredAt: at,
          });
        let updated = state.booking;
        if (state.pricingChange) {
          const pricingChange = state.pricingChange;
          const moved = await refusedAsHostError(() =>
            applyPricingStayDateChange(client, pricingChange, {
              ...pricingMove(scope, state.reservation, at),
              previewId,
              actorUserId: scope.actorUserId,
              requestId: context.requestId,
              correlationId: context.correlationId,
              recognizedOn: bookingOwner.propertyDate(state.property.timezone, at),
              ...(madeByAi ? { madeByAi } : {}),
            }),
          );
          updated = { ...state.booking, lifecycleStatus: moved.lifecycleStatus };
        } else if (state.dates) {
          const reservation = await bookingOwner.reserveDates(config.inventory, state.newOffer, {
            transaction: client,
            propertyId: scope.propertyId,
            quoteSessionId: `host-edit:${previewId}`,
            roomTypeId: String(state.newOffer["roomTypeId"]),
            publicOfferKey: String(state.newOffer["publicOfferKey"]),
            checkIn: state.dates.requestedCheckIn,
            checkOut: state.dates.requestedCheckOut,
            roomCount: state.booking.roomCount,
            currency: state.booking.currency,
            occurredAt: at,
          });
          if (!reservation)
            throw new HostActionError(
              "inventory_unavailable",
              "The requested dates are no longer available.",
            );
          updated = await bookingOwner.applyDates(client, {
            booking: state.booking,
            changeRequest: { id: previewId, hostEdit: true },
            preview: state.dates,
            selectedOffer: state.newOffer,
            inventoryReservation: { ...reservation },
            context,
          });
          await config.guards.completeDateEdit(client, {
            ...scope,
            previewId,
            previous: amendment,
            receipt: reservation,
            checkIn: state.dates.requestedCheckIn,
            checkOut: state.dates.requestedCheckOut,
            occurredAt: at,
          });
        } else {
          const status = preview.request.action === "reject" ? "declined" : "canceled";
          await client.query(
            `WITH updated AS (
              UPDATE booking.guest_bookings SET lifecycle_status=$3,balance_amount=0,payment_status=CASE WHEN payment_status='authorized' THEN 'failed' ELSE payment_status END,cancellation_reason=$9,updated_at=$4::timestamptz
              WHERE id=$1::uuid AND property_id=$2::uuid RETURNING id,payment_status
             ), event AS (
              INSERT INTO booking.booking_status_events
                (guest_booking_id,event_type,from_status,to_status,actor_type,actor_user_id,public_visible,public_message,event_payload,occurred_at)
              SELECT id,$5,$6,$3,'property_user',$7::uuid,true,'Booking updated.',$8::jsonb,$4::timestamptz FROM updated
             ) UPDATE booking.direct_booking_summary_read_model SET lifecycle_status=$3,payment_status=(SELECT payment_status FROM updated),amount_summary=jsonb_set(amount_summary,'{balanceAmount}','0'::jsonb),projected_at=$4::timestamptz
               WHERE guest_booking_id=(SELECT id FROM updated)`,
            [
              scope.bookingId,
              scope.propertyId,
              status,
              at.toISOString(),
              `guest_booking.${status}`,
              state.booking.lifecycleStatus,
              scope.actorUserId,
              JSON.stringify({
                ...(state.impact.cancellationOutcome
                  ? { cancellationOutcome: state.impact.cancellationOutcome }
                  : {}),
                ...(madeByAi ? { madeByAi } : {}),
              }),
              state.impact.cancellationOutcome ? "guest_request" : "property_cancellation",
            ],
          );
          updated = {
            ...state.booking,
            lifecycleStatus: status,
            balanceAmount: "0.00",
            paymentStatus:
              state.booking.paymentStatus === "authorized" ? "failed" : state.booking.paymentStatus,
          };
          await bookingOwner.reversePromo(client, scope.propertyId, scope.bookingId, at);
        }
        if (!state.dates && !state.pricingChange) {
          await config.guards.cancelAssignments(client, {
            ...scope,
            previewId,
            fingerprint: context.fingerprint,
            occurredAt: at,
          });
          await appendMissingAddonRevenueEvidence(client, {
            propertyId: scope.propertyId,
            guestBookingId: scope.bookingId,
            commandKey: `host-${updated.lifecycleStatus}:${context.fingerprint}`,
          });
        }
        // The pricing-v2 date change recorded its nights from the repriced quote.
        if (!state.pricingChange)
          await captureDirectNightlyRevenueEvidence(client, updated, {
            ...(state.dates ? { selectedOffer: state.newOffer } : { clear: true }),
            fingerprint: context.fingerprint,
            recognizedOn: bookingOwner.propertyDate(state.property.timezone, at),
            required: true,
          });
        // What the hotel keeps of a paid card stay stays revenue on its nights (VAY-2205).
        const cardRefund = state.impact.cardRefund;
        if (cardRefund && !state.dates && !state.pricingChange)
          await recordPricingRetainedRevenue(client, {
            propertyId: scope.propertyId,
            guestBookingId: scope.bookingId,
            fingerprint: context.fingerprint,
            keptMinor: BigInt(cardRefund.paidMinor) - BigInt(cardRefund.refundMinor),
            paidMinor: BigInt(cardRefund.paidMinor),
          });
        // Nothing consumes pms.reservation.* handoffs for pricing-v2 stays; a cancel or reject
        // frees their inventory and assignments above (VAY-2100).
        if (object(state.booking.bookingMetadata)["targetSource"] !== "pricing_quote_draft")
          await bookingOwner.handoff(
            client,
            scope.propertyId,
            updated,
            context,
            state.dates ? "update" : "cancel",
            { revision: previewId, actorType: "property_user" },
          );
        await enqueueBookingTransitionNotifications(client, {
          propertyId: scope.propertyId,
          guestBookingId: scope.bookingId,
          occurredAt: at.toISOString(),
          correlationId: previewId,
          causationId: previewId,
          actor: { type: "user", userId: scope.actorUserId },
          source: "apps/api-booking-host-actions",
          guestMessage: preview.request.guestMessage,
          transition: {
            revision: state.dates || state.pricingChange ? previewId : undefined,
            eventType:
              state.dates || state.pricingChange
                ? "guest_booking.host_dates_updated"
                : `guest_booking.${updated.lifecycleStatus}`,
            fromStatus: state.booking.lifecycleStatus,
            toStatus: updated.lifecycleStatus,
            reason: state.impact.cancellationOutcome ? "guest_request" : "property_cancellation",
          },
        });
        const body = { bookingId: scope.bookingId, lifecycleStatus: updated.lifecycleStatus };
        await bookingOwner.recordCommand(client, {
          propertyId: scope.propertyId,
          context: {
            ...context,
            privateAuditPayload: { reason: preview.request.reason, previewId },
          },
          resourceType: "guest_booking",
          resourceId: scope.bookingId,
          body,
        });
        return body;
      });
      // Committed: ask Stripe now. If it can't answer, the refund sweep retries.
      if (refund && config.cardRefunds) {
        const { commandId } = refund;
        await executePricingCardRefundSoon(config.pool, config.cardRefunds, commandId);
      }
      return result;
    },
  };
}

/**
 * VAY-2532 D2: the Apply of an AI change runs only the change a person said Yes to: the
 * executor's request for that card's change of this action, on this preview, for this person,
 * running. A message to the guest gets the guest text check again (VAY-2532).
 */
async function checkAiApply(
  client: pg.PoolClient,
  scope: HostActionScope,
  previewId: string,
  request: HostActionRequest,
  aiChange: HostActionAiChange,
): Promise<void> {
  const action = AI_HOST_ACTIONS[request.action];
  const asked =
    action !== undefined &&
    (await isAskedFirstAiChange(client, aiChange.operationId, {
      action,
      organizationId: aiChange.organizationId,
      propertyId: scope.propertyId,
      userId: scope.actorUserId,
      argument: { name: "previewId", value: previewId },
    }));
  if (!asked)
    throw new HostActionAiRefusal(
      403,
      "delegation_refused",
      "Only a person's Yes on vayada's card applies this.",
    );
  if (!request.guestMessage) return;
  const refusal = await guestSendTextRefusal(client, {
    propertyId: scope.propertyId,
    threadId: null,
    texts: [request.guestMessage],
    public: false,
  });
  if (refusal) throw new HostActionAiRefusal(422, refusal, GUEST_SEND_TEXT_REFUSALS[refusal]);
}
