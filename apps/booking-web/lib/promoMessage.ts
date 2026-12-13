import { useCallback } from "react";
import { useLocale, useTranslations } from "next-intl";

/** Why the API refuses a promo code, by its English words: its answer has no code of its own.
 * Each is a `promo` message, the English one word for word the same. */
const REFUSALS: Record<string, PromoRefusal> = {
  "Promo code is required": "required",
  "Promo codes aren't available at this hotel.": "notOffered",
  "Invalid promo code.": "invalid",
  "This promo code is not active.": "notActive",
  "This promo code has expired.": "expired",
  "This promo code is not valid for your selected dates.": "notForDates",
  "This promo code has reached its maximum number of uses.": "usedUp",
  "This promo code is not available for the selected room.": "notForRoom",
};
type PromoRefusal =
  | "required"
  | "notOffered"
  | "invalid"
  | "notActive"
  | "expired"
  | "notForDates"
  | "usedUp"
  | "notForRoom";
const MINIMUM = /^Your booking must be at least (.+) to use this code\.$/;

export type PromoMessage = { key: PromoRefusal } | { key: "minimum"; amount: string } | null;

/** The `promo` message for the API's refusal; null for words this page doesn't know. */
export function promoMessage(refusal: string): PromoMessage {
  const amount = MINIMUM.exec(refusal)?.[1];
  if (amount) return { key: "minimum", amount };
  return Object.hasOwn(REFUSALS, refusal) ? { key: REFUSALS[refusal]! } : null;
}

/** A refused promo code in the page's language; no argument when the check itself failed. Unknown
 * words show as they came in English, and as "Invalid promo code." elsewhere. */
export function usePromoErrorText(): (refusal?: string) => string {
  const t = useTranslations("promo");
  const locale = useLocale();
  return useCallback(
    (refusal) => {
      if (refusal === undefined) return t("failed");
      const message = promoMessage(refusal);
      if (!message) return locale === "en" ? refusal : t("invalid");
      return message.key === "minimum" ? t("minimum", { amount: message.amount }) : t(message.key);
    },
    [t, locale],
  );
}
