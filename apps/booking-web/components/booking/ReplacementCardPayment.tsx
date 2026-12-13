"use client";

import { useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { PaymentElement, useElements, useStripe } from "@stripe/react-stripe-js";
import StripeProvider from "@/components/StripeProvider";
import BookingNotice from "./BookingNotice";
import { ApiError } from "@/services/api/client";
import { deviceTimeOf } from "@/lib/serverClock";
import { resolveLocale } from "@/lib/utils";
import { trackEvent } from "@/services/api/tracking";
import {
  completePricingCardPayment,
  type PricingCardPaymentRequired,
  type PricingCardPaymentResult,
} from "@/services/api/pricingAcceptance";

const button =
  "rounded-full bg-primary-600 px-6 py-3 font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50";
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Card step of a replacement-pricing booking: the booking is accepted and holds its rooms
 * until `payment.expiresAt`; the guest pays the PaymentIntent, then the server confirms. For a
 * request the card is only authorised; the hotel's acceptance charges it. */
export default function ReplacementCardPayment(props: {
  slug: string;
  quoteId: string;
  required: PricingCardPaymentRequired;
  request?: boolean;
  onPaid: (result: PricingCardPaymentResult) => void;
}) {
  return (
    <StripeProvider
      clientSecret={props.required.payment.clientSecret}
      stripeAccountId={props.required.payment.stripeAccountId}
      publishableKey={props.required.payment.publishableKey}
    >
      <CardForm {...props} />
    </StripeProvider>
  );
}

function CardForm({
  slug,
  quoteId,
  required,
  request = false,
  onPaid,
}: {
  slug: string;
  quoteId: string;
  required: PricingCardPaymentRequired;
  request?: boolean;
  onPaid: (result: PricingCardPaymentResult) => void;
}) {
  const stripe = useStripe();
  const elements = useElements();
  const [busy, setBusy] = useState(false);
  // VAY-2164: what went wrong, in the steps' box and the page's language. Stripe's own words name
  // a refused card (in the page's language too, see StripeProvider).
  const [error, setError] = useState<{
    tone: "red" | "amber";
    title: string;
    body?: string;
  } | null>(null);
  const t = useTranslations("bookingErrors");
  const tc = useTranslations("checkout");
  const locale = useLocale();
  const unconfirmed = () =>
    request
      ? {
          tone: "amber" as const,
          title: t("authorisationUnconfirmedTitle"),
          body: t("authorisationUnconfirmedBody"),
        }
      : {
          tone: "amber" as const,
          title: t("paymentUnconfirmedTitle"),
          body: t("paymentUnconfirmedBody"),
        };
  const started = useRef(false);

  async function confirmWithServer() {
    // Stripe can report the payment a moment after the browser sees it succeed.
    for (let attempt = 0; attempt < 6; attempt++) {
      try {
        return await completePricingCardPayment(slug, quoteId, required.requestId);
      } catch (failure) {
        const pending =
          failure instanceof ApiError &&
          failure.status === 409 &&
          (failure.detail as { code?: unknown } | null)?.code === "PAYMENT_PENDING";
        if (!pending || attempt === 5) throw failure;
        await wait(1500);
      }
    }
    throw new Error("unreachable");
  }

  async function pay() {
    if (!stripe || !elements || started.current) return;
    started.current = true;
    setBusy(true);
    setError(null);
    try {
      const { error: stripeError } = await stripe.confirmPayment({
        elements,
        confirmParams: { return_url: window.location.href },
        redirect: "if_required",
      });
      if (stripeError) {
        // A card form that isn't filled in yet isn't a failed payment. Never Stripe's decline
        // code: it says something about the guest's card.
        if (stripeError.type !== "validation_error")
          trackEvent(slug, "booking_error", { step: "payment", reason: "payment_failed" });
        setError(
          // A refused card: Stripe's words, and nothing was charged. An unfinished card form is
          // not a refused payment: only Stripe's words. Anything else (a dropped connection, a
          // payment already made or cancelled) may have gone through, so not "nothing charged".
          stripeError.type === "card_error"
            ? {
                tone: "red",
                title: stripeError.message || t("cardFailed"),
                body: t("cardDeclinedBody"),
              }
            : stripeError.type === "validation_error"
              ? { tone: "red", title: stripeError.message || t("cardFailed") }
              : unconfirmed(),
        );
        started.current = false;
        return;
      }
      trackEvent(slug, "payment_authorized", { paymentMethod: "card" });
      onPaid(await confirmWithServer());
    } catch {
      trackEvent(slug, "booking_error", { step: "payment", reason: "booking_uncertain" });
      setError(unconfirmed());
      started.current = false;
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label={tc("cardPayment")} className="space-y-4 rounded-xl border p-5">
      <h3 className="text-lg font-semibold">{tc(request ? "authoriseCard" : "payByCard")}</h3>
      {request && <p className="text-sm">{tc("authoriseExplain")}</p>}
      <p className="text-sm text-gray-600">
        {tc("heldUntil", {
          time: new Date(deviceTimeOf(required.payment.expiresAt)).toLocaleTimeString(
            resolveLocale(locale),
            { hour: "2-digit", minute: "2-digit" },
          ),
          reference: required.bookingReference,
        })}
      </p>
      <PaymentElement />
      {error && (
        <BookingNotice tone={error.tone} title={error.title}>
          {error.body}
        </BookingNotice>
      )}
      <button className={button} type="button" onClick={pay} disabled={!stripe || busy}>
        {tc(
          busy ? (request ? "authorising" : "paying") : request ? "authoriseButton" : "payButton",
        )}
      </button>
    </section>
  );
}
