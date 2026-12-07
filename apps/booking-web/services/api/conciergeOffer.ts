import { pricingCurrencyScale } from "@vayada/domain-booking/replacement-pricing";

import { ApiError, bookingWebDirect } from "./client";

/**
 * VAY-2543: Concierge's personal offer, as next-api shows it now. The rooms the guest was sent,
 * each checked again with the live stay search when the page opens: "gone" when no longer
 * bookable. `shownTotalMinor` is what the guest was told; `totalMinor` today's total.
 */
export type ConciergeOfferRoom = {
  roomTypeId: string;
  /** Today's rate key, for the checkout; null when gone. */
  publicOfferKey: string | null;
  name: string;
  status: "available" | "gone";
  shownTotalMinor: string;
  totalMinor: string | null;
  /** The last day (on the hotel's calendar) the stay can be cancelled for free. */
  freeCancellationUntil: string | null;
  /** Free rooms of this type, only when 3 or fewer. */
  roomsLeft: number | null;
};

export type ConciergeOffer = {
  /** "expired": over 7 days, replaced by a newer offer, or the stay has begun. */
  state: "active" | "sold_out" | "expired";
  guestFirstName: string | null;
  /** The hotel's Instagram account the guest wrote to. */
  instagramUsername: string | null;
  checkIn: string;
  checkOut: string;
  adults: number;
  childAges: number[];
  currency: string;
  rooms: ConciergeOfferRoom[];
  priceChanged: boolean;
  perk: { label: string; until: string; active: boolean } | null;
  expiresAt: string;
  /** The server's clock when it answered, so countdowns don't depend on the guest's clock. */
  serverNow: string;
};

const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MINOR = /^(0|[1-9]\d{0,17})$/;

const path = (slug: string, token: string) =>
  `/api/booking-web/hotels/${encodeURIComponent(slug)}/concierge-offers/${token}`;

const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown): value is string => typeof value === "string" && !!value.trim();
const instant = (value: unknown): value is string =>
  typeof value === "string" && !Number.isNaN(Date.parse(value));
const textOrNull = (value: unknown): value is string | null => value === null || text(value);

function parseRoom(value: unknown): ConciergeOfferRoom | null {
  if (!object(value)) return null;
  const { roomTypeId, publicOfferKey, name, status, shownTotalMinor, totalMinor } = value;
  const { freeCancellationUntil, roomsLeft } = value;
  if (
    !text(roomTypeId) ||
    !text(name) ||
    (status !== "available" && status !== "gone") ||
    typeof shownTotalMinor !== "string" ||
    !MINOR.test(shownTotalMinor) ||
    !(totalMinor === null || (typeof totalMinor === "string" && MINOR.test(totalMinor))) ||
    !(publicOfferKey === null || text(publicOfferKey)) ||
    !(
      freeCancellationUntil === null ||
      (typeof freeCancellationUntil === "string" && DAY.test(freeCancellationUntil))
    ) ||
    !(roomsLeft === null || (Number.isSafeInteger(roomsLeft) && (roomsLeft as number) >= 0))
  )
    return null;
  // A room to book always has today's key.
  if (status === "available" && publicOfferKey === null) return null;
  return {
    roomTypeId,
    publicOfferKey,
    name,
    status,
    shownTotalMinor,
    totalMinor,
    freeCancellationUntil,
    roomsLeft: roomsLeft as number | null,
  };
}

/** The offer as the page needs it; null when the answer isn't one. */
export function parseConciergeOffer(value: unknown): ConciergeOffer | null {
  if (!object(value)) return null;
  const { state, guestFirstName, instagramUsername, checkIn, checkOut, adults, childAges } = value;
  const { currency, rooms, priceChanged, perk, expiresAt, serverNow } = value;
  if (
    (state !== "active" && state !== "sold_out" && state !== "expired") ||
    !textOrNull(guestFirstName) ||
    !textOrNull(instagramUsername) ||
    typeof checkIn !== "string" ||
    !DAY.test(checkIn) ||
    typeof checkOut !== "string" ||
    !DAY.test(checkOut) ||
    checkOut <= checkIn ||
    !Number.isSafeInteger(adults) ||
    (adults as number) < 1 ||
    !Array.isArray(childAges) ||
    !childAges.every((age) => Number.isSafeInteger(age) && age >= 0 && age <= 17) ||
    typeof currency !== "string" ||
    pricingCurrencyScale(currency) === null ||
    !Array.isArray(rooms) ||
    !rooms.length ||
    typeof priceChanged !== "boolean" ||
    !instant(expiresAt) ||
    !instant(serverNow)
  )
    return null;
  const parsedRooms = rooms.map(parseRoom);
  if (parsedRooms.some((room) => room === null)) return null;
  let parsedPerk: ConciergeOffer["perk"] = null;
  if (perk !== null) {
    if (
      !object(perk) ||
      !text(perk.label) ||
      !instant(perk.until) ||
      typeof perk.active !== "boolean"
    )
      return null;
    parsedPerk = { label: perk.label, until: perk.until, active: perk.active };
  }
  return {
    state,
    guestFirstName,
    // The handle as Instagram shows it, without a leading "@".
    instagramUsername: instagramUsername?.replace(/^@/, "") ?? null,
    checkIn,
    checkOut,
    adults: adults as number,
    childAges: childAges as number[],
    currency,
    rooms: parsedRooms as ConciergeOfferRoom[],
    priceChanged,
    perk: parsedPerk,
    expiresAt,
    serverNow,
  };
}

/**
 * The offer behind a link; null when there is none at this hotel (a mistyped, replaced-and-gone or
 * other hotel's link). Read straight from the API, so its per-address limit counts the guest.
 */
export async function getConciergeOffer(
  slug: string,
  token: string,
  signal?: AbortSignal,
): Promise<ConciergeOffer | null> {
  if (!TOKEN.test(token)) return null;
  let raw: unknown;
  try {
    raw = await bookingWebDirect().get<unknown>(path(slug, token), { signal, cache: "no-store" });
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  }
  const offer = parseConciergeOffer(raw);
  if (!offer) throw new Error("The offer could not be read.");
  return offer;
}

/** Tells Concierge the guest saw the offer. It answers 204 whatever happened; never fails the page. */
export async function markConciergeOfferOpened(slug: string, token: string): Promise<void> {
  if (!TOKEN.test(token)) return;
  try {
    // An empty JSON object: Fastify refuses a JSON request without a body.
    await bookingWebDirect().post<unknown>(`${path(slug, token)}/opened`, {});
  } catch {
    // 204 has no JSON to read, and a failure only means it isn't counted.
  }
}
