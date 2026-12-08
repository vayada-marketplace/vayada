import {
  pricingAmountStep,
  pricingCurrencyScale,
} from "@vayada/domain-booking/replacement-pricing";

import {
  CONCIERGE_BOOK_PARAM,
  type ConciergeOffer,
  type ConciergeOfferRoom,
} from "@/services/api/conciergeOffer";
import { resolveLocale } from "@/lib/utils";

/**
 * VAY-2543: what Concierge's offer page shows (approved offer page v2 board; decision 268 for its
 * gaps). The guest was sent up to 3 rooms; the page leads with one and lists the others.
 */

/** "villa" for a villa, "room" for any other category (decision 268, 4A). */
export type RoomWord = "villa" | "room";

export function roomWord(category: string | undefined): RoomWord {
  return category?.trim().toLowerCase() === "villa" ? "villa" : "room";
}

/** "villa" only when every room is one. */
export function roomsWord(categories: readonly (string | undefined)[]): RoomWord {
  return categories.length && categories.every((category) => roomWord(category) === "villa")
    ? "villa"
    : "room";
}

export type OfferNotice =
  /** The room the guest was sent first is gone; the page leads with another. */
  | { kind: "room_gone"; gone: string }
  | { kind: "price_changed"; wasMinor: string }
  /** The perk's time is up; the room and price still stand. */
  | { kind: "perk_ended"; perk: string; until: string };

export type OfferLayout = {
  lead: ConciergeOfferRoom;
  /** The other rooms still free for the dates. */
  others: ConciergeOfferRoom[];
  notices: OfferNotice[];
};

/**
 * The room the page leads with: the one the guest chose ("View"), else the first still free, else
 * (sold out, expired) the first the guest was sent.
 */
export function offerLayout(
  offer: Pick<ConciergeOffer, "state" | "rooms" | "perk">,
  chosen: string | null,
  perkActive: boolean,
): OfferLayout {
  const free = offer.rooms.filter((room) => room.status === "available");
  const lead = free.find((room) => room.roomTypeId === chosen) ?? free[0] ?? offer.rooms[0]!;
  const others = free.filter((room) => room !== lead);
  const notices: OfferNotice[] = [];
  if (offer.state === "active") {
    const first = offer.rooms[0]!;
    if (first.status === "gone" && lead !== first && chosen === null)
      notices.push({ kind: "room_gone", gone: first.name });
    if (lead.totalMinor !== null && lead.totalMinor !== lead.shownTotalMinor)
      notices.push({ kind: "price_changed", wasMinor: lead.shownTotalMinor });
    if (offer.perk && !perkActive)
      notices.push({ kind: "perk_ended", perk: offer.perk.label, until: offer.perk.until });
  }
  return { lead, others, notices };
}

/** "Only 2 villas left" shows only when 1 or 2 are left (board rule). */
export function fewLeft(room: Pick<ConciergeOfferRoom, "roomsLeft">): number | null {
  return room.roomsLeft !== null && room.roomsLeft >= 1 && room.roomsLeft <= 2
    ? room.roomsLeft
    : null;
}

/**
 * Milliseconds left on the perk by the server's clock: the page keeps the difference between the
 * server's time and the guest's from when it loaded.
 */
export function perkMsLeft(
  perk: ConciergeOffer["perk"],
  serverNow: string,
  loadedAt: number,
  now: number,
): number {
  if (!perk?.active) return 0;
  const serverTime = Date.parse(serverNow) + (now - loadedAt);
  return Math.max(0, Date.parse(perk.until) - serverTime);
}

/** "11:59:42" (hours may pass 24). */
export function formatCountdown(ms: number): string {
  const seconds = Math.ceil(ms / 1000);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(Math.floor(seconds / 3600))}:${pad(Math.floor((seconds % 3600) / 60))}:${pad(seconds % 60)}`;
}

/** "US$1,140" or "US$1,140.50" in the guest's language, from minor units. */
export function formatOfferMoney(minor: string, currency: string, locale: string): string {
  const scale = pricingCurrencyScale(currency) ?? 2;
  const step = pricingAmountStep(currency);
  const units = BigInt(minor);
  // Whole-unit currencies (IDR) round to their step, as the booking page shows them.
  const shown = step > 1 ? ((units + BigInt(step / 2)) / BigInt(step)) * BigInt(step) : units;
  const whole = shown % BigInt(10 ** scale) === BigInt(0);
  return new Intl.NumberFormat(resolveLocale(locale), {
    style: "currency",
    currency,
    minimumFractionDigits: whole ? 0 : scale,
    maximumFractionDigits: whole ? 0 : scale,
  }).format(Number(shown) / 10 ** scale);
}

const utcDay = (date: string) => new Date(`${date}T00:00:00Z`);

/** "Sat 12 Dec – Tue 15 Dec" for the stay, on the hotel's calendar. */
export function formatOfferStay(checkIn: string, checkOut: string, locale: string): string {
  return new Intl.DateTimeFormat(resolveLocale(locale), {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  }).formatRange(utcDay(checkIn), utcDay(checkOut));
}

/** "Sat 12 Dec" for a day on the hotel's calendar (YYYY-MM-DD). */
export function formatOfferDay(date: string, locale: string): string {
  return new Intl.DateTimeFormat(resolveLocale(locale), {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  }).format(utcDay(date));
}

/** A moment in the hotel's time zone; UTC when the zone isn't one the browser knows. */
function inHotelZone(
  at: string,
  locale: string,
  timeZone: string | undefined,
  options: Intl.DateTimeFormatOptions,
): string {
  const format = (zone: string | undefined) =>
    new Intl.DateTimeFormat(resolveLocale(locale), {
      ...options,
      ...(zone && { timeZone: zone }),
    }).format(new Date(at));
  try {
    return format(timeZone);
  } catch {
    return format("UTC");
  }
}

/** "Thu 3 Dec" for a moment, in the hotel's time zone (the guest's when the hotel has none). */
export function formatOfferDate(at: string, locale: string, timeZone?: string): string {
  return inHotelZone(at, locale, timeZone, { weekday: "short", day: "numeric", month: "short" });
}

/** "Thu 3 Dec, 13:13" for a moment, in the hotel's time zone. */
export function formatOfferMoment(at: string, locale: string, timeZone?: string): string {
  return inHotelZone(at, locale, timeZone, {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
}

export function offerNights(checkIn: string, checkOut: string): number {
  return Math.round((utcDay(checkOut).getTime() - utcDay(checkIn).getTime()) / 86_400_000);
}

/** The hotel page's search for the offer's stay and party ("See all rooms"). */
export function offerSearch(
  offer: Pick<ConciergeOffer, "checkIn" | "checkOut" | "adults" | "childAges">,
): URLSearchParams {
  const search = new URLSearchParams({
    checkIn: offer.checkIn,
    checkOut: offer.checkOut,
    adults: String(offer.adults),
  });
  if (offer.childAges.length) search.set("children", String(offer.childAges.length));
  return search;
}

/** Checkout's search ("?checkIn=…&offer=…", for `/book`) with the room, rate, dates and guests
 * filled in, as a room card hands it over, plus the children's ages and the offer link's secret:
 * the booking is marked as Concierge's and takes the offer (VAY-2545). */
export function offerBookSearch(
  offer: Pick<ConciergeOffer, "checkIn" | "checkOut" | "adults" | "childAges">,
  room: Pick<ConciergeOfferRoom, "publicOfferKey">,
  token: string,
): string | null {
  if (!room.publicOfferKey) return null;
  const search = offerSearch(offer);
  search.set("offer", room.publicOfferKey);
  if (offer.childAges.length) search.set("childAges", offer.childAges.join(","));
  search.set(CONCIERGE_BOOK_PARAM, token);
  return `?${search}`;
}

/** VAY-2545: checkout's stay is the offer's: its dates, and every room one of the offer's at the
 * rate it was offered (today's key). Only then does checkout show the perk and send the offer
 * link's secret; the server checks the same. */
export function offerFitsStay(
  offer: Pick<ConciergeOffer, "state" | "checkIn" | "checkOut" | "rooms">,
  stay: { checkIn: string; checkOut: string; offerKeys: readonly string[] },
): boolean {
  const offered = new Set(offer.rooms.map((room) => room.publicOfferKey).filter(Boolean));
  return (
    offer.state === "active" &&
    offer.checkIn === stay.checkIn &&
    offer.checkOut === stay.checkOut &&
    stay.offerKeys.length > 0 &&
    stay.offerKeys.every((key) => offered.has(key))
  );
}

/** The hotel's Instagram chat, for "Ask for a new offer" and questions. */
export function instagramChat(username: string | null): string | null {
  return username && /^[A-Za-z0-9._]{1,30}$/.test(username) ? `https://ig.me/m/${username}` : null;
}
