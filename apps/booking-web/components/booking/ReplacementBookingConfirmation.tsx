"use client";

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useTranslations } from "next-intl";
import {
  isManualPricingPaymentMethod,
  type PublicBookingQuote,
  type PublicQuoteGuestDisclosure,
} from "@vayada/domain-booking/replacement-pricing";
import { ApiError } from "@/services/api/client";
import { useAgencyPage, useStayPath } from "@/contexts/HotelContext";
import type { FunnelPaymentMethod } from "@vayada/domain-booking/conversion-funnel";
import { funnelErrorCode, trackEvent } from "@/services/api/tracking";
import {
  acceptPricingQuote,
  pricingQuoteBookableOnline,
  type PricingAcceptanceGuest,
  type PricingAcceptanceResult,
  type PricingCardPaymentRequired,
  type PricingCardPaymentResult,
  type PricingManualPaymentPending,
} from "@/services/api/pricingAcceptance";
import { displayQuoteMoney } from "@/services/api/replacementOffers";
import BookingNotice from "./BookingNotice";
import ReplacementCardPayment from "./ReplacementCardPayment";

const button = "rounded-full bg-primary-600 px-5 py-3 font-semibold text-white disabled:opacity-40";

/** A booking attempt whose outcome isn't known yet: the quote, details and rules it sent. */
export type BookingAttempt = {
  quoteId: string;
  guest: PricingAcceptanceGuest;
  disclosure: PublicQuoteGuestDisclosure;
};

/** Why Confirm didn't book (VAY-2164): the `bookingErrors` messages' `<key>Title` and `<key>Body`.
 * A price that is gone or an answer that didn't arrive (amber), or a way to book that is off (red). */
type BookingFailure =
  | "priceGone"
  | "requestUnconfirmed"
  | "bookingUnconfirmed"
  | "bookingOff"
  | "requestsOff"
  | "cardOff"
  | "manualOff";

export default function ReplacementBookingConfirmation({
  slug,
  quote,
  disclosure,
  guest,
  termsAccepted,
  attempt: heldAttempt,
  onAttemptChange,
  onBooked,
  conciergeOffer,
  onConsentMissing,
  soldOutNotice,
  onNewPrice,
  label,
  busyLabel,
  hints = { details: "Fill in your details to book.", agree: "Agree to the terms to book." },
  actionSlot,
  buttonClassName = button,
}: {
  slug: string;
  quote: PublicBookingQuote;
  disclosure: PublicQuoteGuestDisclosure | null;
  /** The guest's details from the details step (VAY-2195); null until they are complete. */
  guest: PricingAcceptanceGuest | null;
  termsAccepted: boolean;
  /** The page keeps the open attempt (VAY-2195), so leaving and coming back to this step can't
   * lose it: a retry then sends the same details as an uncertain retry. */
  attempt?: BookingAttempt | null;
  onAttemptChange?: (attempt: BookingAttempt | null) => void;
  /** The booking (or request, or bank-transfer/PayPal reservation) is made: the page moves on to
   * its confirmation (VAY-2195). */
  onBooked?: (booking: {
    bookingReference: string;
    requested: boolean;
    confirmationUrl?: string;
  }) => void;
  /** VAY-2545: the Concierge offer link's secret, for the offer's own stay; sent with the booking. */
  conciergeOffer?: string | null;
  /** The page can point at the boxes still to tick (VAY-2306): Confirm then stays pressable and
   * a press before both are ticked calls this instead of booking. */
  onConsentMissing?: () => void;
  /** VAY-2320: a chosen room has no free room left for the dates; the page says which and how to
   * choose again. Nothing was stored. */
  soldOutNotice?: (roomTypeIds: string[]) => ReactNode;
  /** Asks for a new price when this one is gone (VAY-2164); without it the box has no button. */
  onNewPrice?: () => void;
  /** The button's words for the chosen way to pay (VAY-2347); the defaults below otherwise. */
  label?: string;
  /** What is still missing before booking, in the page's language (VAY-2347). */
  hints?: { details: string; agree: string };
  /** Its words while the booking is being made. */
  busyLabel?: string;
  /** VAY-2416: where the button, with what it says before booking, is shown ("Your stay"); null
   * until that place exists. The card payment and the outcome stay where this component is. */
  actionSlot?: HTMLElement | null;
  buttonClassName?: string;
}) {
  // VAY-2462: this stay's pages, under the stay on an agency's address.
  const stayPath = useStayPath();
  // VAY-2462: booked on the agency's page, which the booking then records.
  const { agency } = useAgencyPage();
  const [loading, setLoading] = useState(false);
  // VAY-2164: what went wrong, said in the page's language in the steps' box.
  const [failure, setFailure] = useState<BookingFailure | null>(null);
  const tErrors = useTranslations("bookingErrors");
  const tReview = useTranslations("reviewPay");
  const [soldOut, setSoldOut] = useState<string[] | null>(null);
  const [refreshRequired, setRefreshRequired] = useState(false);
  const [result, setResult] = useState<PricingAcceptanceResult | PricingCardPaymentResult | null>(
    null,
  );
  const [cardPayment, setCardPayment] = useState<PricingCardPaymentRequired | null>(null);
  const [manualPayment, setManualPayment] = useState<PricingManualPaymentPending | null>(null);
  const [ownAttempt, setOwnAttempt] = useState<BookingAttempt | null>(null);
  const held = onAttemptChange !== undefined;
  const open = held ? heldAttempt : ownAttempt;
  const pending = open?.quoteId === quote.quoteId ? open : null;
  const setPending = (value: BookingAttempt | null) =>
    held ? onAttemptChange(value) : setOwnAttempt(value);
  const supported = pricingQuoteBookableOnline(quote);
  // The funnel's name for it; the event allowlist drops any other value (VAY-2197).
  const funnelMethod = quote.paymentMethod as FunnelPaymentMethod;
  // A request-mode hotel confirms each booking itself; nothing is charged when the guest asks.
  // Bank transfer and PayPal wait for the payment instead, in either mode.
  const request =
    quote.acceptanceMode === "request" && !isManualPricingPaymentMethod(quote.paymentMethod);
  const consented = termsAccepted && disclosure?.quoteId === quote.quoteId;
  const ready = supported && !refreshRequired && (!!pending || (!!guest && consented));
  const consentMissing =
    !!onConsentMissing && supported && !refreshRequired && !pending && !!guest && !consented;
  useEffect(() => {
    if (!result) return;
    const requested = result.kind === "requested" || (result.kind === "replayed" && request);
    trackEvent(slug, "booking_completed", {
      paymentMethod: funnelMethod,
      outcome: requested ? "requested" : "confirmed",
    });
    onBooked?.({ bookingReference: result.bookingReference, requested });
    // Once per booking.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [result]);
  useEffect(() => {
    if (!manualPayment) return;
    trackEvent(slug, "booking_completed", {
      paymentMethod: funnelMethod,
      outcome: "awaiting_payment",
    });
    onBooked?.({
      bookingReference: manualPayment.bookingReference,
      requested: false,
      confirmationUrl: stayPath(
        `/confirmation?${new URLSearchParams({
          booking: manualPayment.bookingReference,
          token: manualPayment.confirmationToken,
        })}`,
      ),
    });
    // Once per reservation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [manualPayment]);
  // VAY-2416: Confirm was pressed in "Your stay"; the card form opens where this component is, so
  // it is brought into view.
  const card = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (cardPayment && actionSlot !== undefined)
      card.current?.scrollIntoView({ block: "start", behavior: "smooth" });
    // Once, when the card form opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cardPayment]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (consentMissing) return onConsentMissing?.();
    const acceptedDisclosure = pending?.disclosure ?? disclosure;
    const attempted = pending?.guest ?? guest;
    if (!ready || !acceptedDisclosure || !attempted || loading || result) return;
    // A retry of an attempt whose outcome isn't known is the same click.
    if (!pending)
      trackEvent(slug, "complete_booking_clicked", {
        paymentMethod: funnelMethod,
        mode: request ? "request" : "instant",
      });
    setPending({ quoteId: quote.quoteId, guest: attempted, disclosure: acceptedDisclosure });
    setLoading(true);
    setFailure(null);
    setSoldOut(null);
    try {
      const accepted = await acceptPricingQuote(
        slug,
        quote,
        acceptedDisclosure,
        attempted,
        undefined,
        pending ? "uncertain-retry" : "fresh",
        agency?.slug,
        // VAY-2545: the offer's own stay from "Book this offer": the booking is marked as Concierge's.
        conciergeOffer ?? null,
      );
      if (accepted.kind === "payment_required") setCardPayment(accepted);
      else if (accepted.kind === "payment_pending") setManualPayment(accepted);
      else setResult(accepted);
    } catch (failure) {
      const conflict = failure instanceof ApiError && failure.status === 409;
      // 404 on a first attempt: online booking is off or this hotel is not bookable, so nothing
      // was stored. A retry after an uncertain attempt keeps the uncertain message.
      const unavailable = failure instanceof ApiError && failure.status === 404 && !pending;
      const code =
        failure instanceof ApiError && (failure.detail as { code?: unknown } | null)?.code;
      const soldOutIds =
        failure instanceof ApiError && failure.status === 409 && code === "ROOMS_SOLD_OUT"
          ? (failure.detail as { roomTypeIds?: unknown } | null)?.roomTypeIds
          : undefined;
      if (Array.isArray(soldOutIds))
        setSoldOut(soldOutIds.filter((id): id is string => typeof id === "string"));
      const cardUnavailable = unavailable && code === "CARD_PAYMENT_UNAVAILABLE";
      // The hotel confirms each booking, but online requests are not switched on yet.
      const requestUnavailable = unavailable && code === "REQUEST_ACCEPTANCE_UNAVAILABLE";
      // Bank transfer and PayPal on the booking page are not switched on (VAY-2139).
      const manualUnavailable = unavailable && code === "MANUAL_PAYMENT_UNAVAILABLE";
      // Nothing was stored and a retry can't succeed, so only a new price can continue.
      setRefreshRequired(conflict || unavailable);
      // Nothing was stored: the attempt is over and only a new price can continue.
      if (conflict || unavailable) setPending(null);
      trackEvent(slug, "booking_error", {
        step: "payment",
        reason: conflict
          ? "price_expired"
          : unavailable
            ? "booking_unavailable"
            : "booking_uncertain",
        code: funnelErrorCode(code),
      });
      setFailure(
        conflict
          ? "priceGone"
          : requestUnavailable
            ? "requestsOff"
            : cardUnavailable
              ? "cardOff"
              : manualUnavailable
                ? "manualOff"
                : unavailable
                  ? "bookingOff"
                  : request
                    ? "requestUnconfirmed"
                    : "bookingUnconfirmed",
      );
    } finally {
      setLoading(false);
    }
  }

  if (manualPayment) {
    const { method, amountMinor, currency, deadlineAt } = manualPayment.payment;
    const details = new URLSearchParams({
      booking: manualPayment.bookingReference,
      token: manualPayment.confirmationToken,
    });
    return (
      <section role="status" className="space-y-2 rounded-xl border border-green-300 p-5">
        <h2 className="text-xl font-semibold">Your room is reserved</h2>
        <p>Your booking reference is {manualPayment.bookingReference}.</p>
        <p>
          Please pay {displayQuoteMoney(amountMinor, currency)} by{" "}
          {method === "paypal" ? "PayPal" : "bank transfer"} by{" "}
          {new Date(deadlineAt).toLocaleString("en-GB", {
            weekday: "short",
            day: "numeric",
            month: "short",
            hour: "2-digit",
            minute: "2-digit",
            timeZoneName: "short",
          })}
          . We’ll confirm your booking when your payment arrives. If it doesn’t arrive by then, the
          booking expires and the room is released.
        </p>
        <p>We sent the payment details to the email address you provided.</p>
        <a className={`${button} inline-block`} href={stayPath(`/confirmation?${details}`)}>
          See payment details
        </a>
      </section>
    );
  }

  if (result && (result.kind === "requested" || (result.kind === "replayed" && request)))
    return (
      <section role="status" className="space-y-2 rounded-xl border border-green-300 p-5">
        <h2 className="text-xl font-semibold">Booking request sent</h2>
        <p>Your request reference is {result.bookingReference}.</p>
        <p>
          {quote.paymentMethod === "card"
            ? "We’ll accept or decline your request within 24 hours. Your card is authorised but not charged; it is charged only if we accept."
            : "We’ll accept or decline your request within 24 hours. Nothing has been charged, and your stay is not confirmed until we accept."}
        </p>
        <p>We sent the request details to the email address you provided.</p>
      </section>
    );

  if (result)
    return (
      <section role="status" className="space-y-2 rounded-xl border border-green-300 p-5">
        <h2 className="text-xl font-semibold">Booking confirmed</h2>
        <p>Your booking reference is {result.bookingReference}.</p>
        <p>We sent the confirmation details to the email address you provided.</p>
      </section>
    );

  if (cardPayment)
    return (
      <div ref={card}>
        <ReplacementCardPayment
          slug={slug}
          quoteId={quote.quoteId}
          required={cardPayment}
          request={request}
          onPaid={setResult}
        />
      </div>
    );

  const form = (
    <form className="space-y-4" onSubmit={submit}>
      {!supported ? (
        <p role="status">Online confirmation is not available for this payment option.</p>
      ) : !ready && !refreshRequired && !consentMissing ? (
        <p role="status">{guest ? hints.agree : hints.details}</p>
      ) : null}
      {soldOut && soldOutNotice ? (
        soldOutNotice(soldOut)
      ) : failure ? (
        <BookingNotice
          tone={failure.endsWith("Off") ? "red" : "amber"}
          title={tErrors(`${failure}Title`)}
          action={
            failure === "priceGone" && onNewPrice
              ? { label: tErrors("getNewPrice"), onClick: onNewPrice }
              : undefined
          }
        >
          {failure === "cardOff"
            ? tErrors("cardOffBody", { method: tReview("method.pay_at_property.title") })
            : tErrors(`${failure}Body`)}
        </BookingNotice>
      ) : null}
      <button
        className={buttonClassName}
        type="submit"
        disabled={!(ready || consentMissing) || loading}
      >
        {loading
          ? busyLabel
            ? busyLabel
            : request
              ? "Sending request…"
              : "Confirming booking…"
          : label
            ? label
            : quote.paymentMethod === "card"
              ? request
                ? "Continue to card authorisation"
                : "Continue to card payment"
              : request
                ? "Send booking request"
                : "Confirm booking"}
      </button>
    </form>
  );
  if (actionSlot === undefined) return form;
  return actionSlot && createPortal(form, actionSlot);
}
