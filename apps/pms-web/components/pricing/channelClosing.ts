import type { ChannelSoldOffer } from "@/services/channelManager";
import type { PricingSnapshot } from "@/services/api/replacementPricingClient";

/**
 * VAY-2694: a published offer that no longer fits its rate in Channex is closed on Booking.com and Airbnb until
 * vayada updates the rate. The PMS asks before a save does that.
 */
type Room = PricingSnapshot["rooms"][number];
type Offer = Room["offers"][number];
export type ClosingReason = "meals" | "guests" | "currency" | "removed";
export type ClosingOffer = Readonly<{
  roomTypeId: string;
  offerId: string;
  reasons: readonly ClosingReason[];
}>;

/** What of an offer no longer fits `rate`. More guests than the rate has a price for is fine: it keeps its own. */
const misfits = (
  room: Room,
  offer: Offer,
  rate: Readonly<{ meals: string; currency: string; maxAdults: number }>,
): ClosingReason[] => [
  ...(offer.meal.kind === rate.meals ? [] : (["meals"] as const)),
  ...(room.capacity.adults >= rate.maxAdults ? [] : (["guests"] as const)),
  ...(room.currency === rate.currency ? [] : (["currency"] as const)),
];

/**
 * The offers a save closes on the channels: on sale, fitting their rate as published now, and no longer as edited.
 * So changing one back, which opens it again, isn't asked about. `removed`: the save leaves it out, as deleting it
 * does, or switching an extra like breakfast off (on again makes a new offer); nothing opens that one again.
 * `sold` null: it couldn't be read, so every offer that changes this way may be one of them. What a rate doesn't say
 * about itself is taken as published.
 */
export function closingOffers(
  before: readonly Room[],
  after: readonly Room[],
  sold: readonly ChannelSoldOffer[] | null,
): ClosingOffer[] {
  return before.flatMap((published) => {
    const room = after.find((one) => one.roomTypeId === published.roomTypeId);
    return published.offers.flatMap((was): ClosingOffer[] => {
      const id = { roomTypeId: published.roomTypeId, offerId: was.id };
      const rate = sold?.find(
        (one) => one.roomTypeId === id.roomTypeId && one.offerId === id.offerId,
      );
      if (sold && !rate) return [];
      const offer = room?.offers.find((one) => one.id === was.id);
      if (!room || !offer) return [{ ...id, reasons: ["removed"] }];
      const made = {
        meals: rate?.meals ?? was.meal.kind,
        currency: rate?.currency ?? published.currency,
        maxAdults: rate?.maxAdults ?? published.capacity.adults,
      };
      if (misfits(published, was, made).length) return [];
      const reasons = misfits(room, offer, made);
      return reasons.length ? [{ ...id, reasons }] : [];
    });
  });
}

/** VAY-2709: an offer still being set up on the channels that a save throws the set-up away for. */
export type SettingUpOffer = Readonly<{
  roomTypeId: string;
  offerId: string;
  /** `removed`: its set-up stops for good; otherwise it starts again for these changes. */
  reasons: readonly ClosingReason[];
}>;

/**
 * VAY-2709: the offers still being set up on Booking.com and Airbnb whose set-up a save throws away (VAY-2699):
 * left out, or their meals, number of guests or currency changed. A price change doesn't, and isn't asked about.
 */
export function settingUpOffers(
  before: readonly Room[],
  after: readonly Room[],
  settingUp: readonly Readonly<{ roomTypeId: string; offerId: string }>[],
): SettingUpOffer[] {
  return settingUp.flatMap(({ roomTypeId, offerId }): SettingUpOffer[] => {
    const published = before.find((one) => one.roomTypeId === roomTypeId);
    const was = published?.offers.find((one) => one.id === offerId);
    if (!published || !was) return [];
    const room = after.find((one) => one.roomTypeId === roomTypeId);
    const offer = room?.offers.find((one) => one.id === offerId);
    if (!room || !offer) return [{ roomTypeId, offerId, reasons: ["removed"] }];
    const reasons = misfits(room, offer, {
      meals: was.meal.kind,
      currency: published.currency,
      maxAdults: published.capacity.adults,
    });
    // Fewer guests and more both make another rate.
    if (!reasons.includes("guests") && room.capacity.adults !== published.capacity.adults)
      reasons.push("guests");
    return reasons.length ? [{ roomTypeId, offerId, reasons }] : [];
  });
}

/** How long a save waits for the answer at most; then it asks with "if". */
const READ_TIMEOUT_MS = 5_000;

/** The offers on sale, or null when they can't be read in time. Never rejects: it must not cost a save. */
export function soldOffersOrNull(
  read: (propertyId: string) => Promise<readonly ChannelSoldOffer[]>,
  propertyId: string,
): Promise<readonly ChannelSoldOffer[] | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), READ_TIMEOUT_MS);
    // Started inside a promise, so that even a read that throws at once ends here.
    void Promise.resolve()
      .then(() => read(propertyId))
      .then((offers) => (Array.isArray(offers) ? offers : null))
      .catch(() => null)
      .then((offers) => {
        clearTimeout(timer);
        resolve(offers);
      });
  });
}
