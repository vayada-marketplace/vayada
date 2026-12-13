"use client";

import { Elements } from "@stripe/react-stripe-js";
import type { StripeElementLocale } from "@stripe/stripe-js";
import { useLocale } from "next-intl";
import stripeForAccount from "@/lib/stripe";

interface StripeProviderProps {
  clientSecret: string;
  stripeAccountId?: string | null;
  /** vayada Payment (VAY-2442): the key of the Stripe account that takes the payment. */
  publishableKey?: string | null;
  children: React.ReactNode;
}

export default function StripeProvider({
  clientSecret,
  stripeAccountId,
  publishableKey,
  children,
}: StripeProviderProps) {
  // Stripe's own words (a refused card, an unfinished field) in the page's language, not the
  // browser's (VAY-2164). Every booking page language is one Stripe has.
  const locale = useLocale() as StripeElementLocale;
  return (
    <Elements
      stripe={stripeForAccount(stripeAccountId, publishableKey)}
      options={{
        clientSecret,
        locale,
        appearance: {
          theme: "stripe",
          variables: {
            colorPrimary: "#1a1a2e",
            borderRadius: "8px",
          },
        },
      }}
    >
      {children}
    </Elements>
  );
}
