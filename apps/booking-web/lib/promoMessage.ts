import { useCallback } from "react";
import { useLocale, useTranslations } from "next-intl";

/** Why the API refuses a promo code, by its `reason`. Each is a `promo` message. */
const REASONS: Record<string, PromoRefusal> = {
  required: "required",
  not_offered: "notOffered",
  invalid: "invalid",
  not_active: "notActive",
  expired: "expired",
  not_for_dates: "notForDates",
  used_up: "usedUp",
  not_for_room: "notForRoom",
};
/** The same by its English words, for an API from before it sent a reason (VAY-2682). Can go once
 * every API does. */
const WORDS: Record<string, PromoRefusal> = {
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

/** What the API answers for a refused code. */
type Refused = { message: string; reason?: string; minimumAmount?: number; currency?: string };

/** The `promo` message for the API's refusal; null for one this page doesn't know. */
export function promoMessage({ message, reason, minimumAmount, currency }: Refused): PromoMessage {
  if (reason === "below_minimum" && minimumAmount && currency)
    return { key: "minimum", amount: `${currency} ${minimumAmount}` };
  if (reason !== undefined)
    return Object.hasOwn(REASONS, reason) ? { key: REASONS[reason]! } : null;
  const amount = MINIMUM.exec(message)?.[1];
  if (amount) return { key: "minimum", amount };
  return Object.hasOwn(WORDS, message) ? { key: WORDS[message]! } : null;
}

/** A refused promo code in the page's language; no argument when the check itself failed. A refusal
 * this page doesn't know shows as "Invalid promo code.", or in English as the API's own words when
 * it sent no reason. */
export function usePromoErrorText(): (refused?: Refused) => string {
  const t = useTranslations("promo");
  const locale = useLocale();
  return useCallback(
    (refused) => {
      if (refused === undefined) return t("failed");
      const message = promoMessage(refused);
      if (!message)
        return locale === "en" && refused.reason === undefined ? refused.message : t("invalid");
      return message.key === "minimum" ? t("minimum", { amount: message.amount }) : t(message.key);
    },
    [t, locale],
  );
}
