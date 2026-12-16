/**
 * VAY-2658 (self-serve part 4): what the go-live check, go live and pause send to a Booking.com channel, and whether
 * Channex shows it. One place, so all three send the same mappings for the same matches: each placed rate per guest
 * count, the markup, and "no sales" on every mapping and on the channel while the channel mustn't sell.
 */
import type { ChannelManagerOta } from "@vayada/domain-pms-channex";
import type pg from "pg";

import {
  bookingComMappings,
  channexDerivedOption,
  holdsBookingComMappings,
  holdsChannexDerivedOption,
  keepDroppedBookingComMappings,
  type BookingComMappings,
  type BookingComRateKey,
  type ChannexDerivedOption,
  type ChannexOfferRate,
} from "../integrations/channexBookingComMappings.js";
import type {
  ChannexChannel,
  ChannexChannelDetails,
  ChannexSelfServeChannelClient,
} from "../integrations/channexSelfServeChannelClient.js";
import type { SelfServeMatchesDocument } from "./channexSelfServeChannels.js";
import { isOurBookingCom } from "./channexSelfServeLease.js";

export type SelfServeMappingsPlan = Readonly<{
  planned: BookingComMappings;
  derivedOption: ChannexDerivedOption;
  /** VAY-2712: the Booking.com rates the channel has mapped now that `matches` leave out. `planned` keeps them with
   * "no sales" (`keepDroppedBookingComMappings`), so they are closed, not left to Booking.com. */
  closed: readonly BookingComRateKey[];
}>;

/**
 * The channel's mappings for `matches` (a matches document: only sold rooms and placed rates), with the markup and,
 * with `stopSell`, "no sales" everywhere, plus every rate the channel has mapped now (`current`, its `rate_plans` as
 * read) that `matches` leave out, with "no sales". Reads Booking.com's rates and each placed offer's rate in Channex.
 */
export async function planSelfServeMappings(
  input: Readonly<{
    db: Pick<pg.Pool, "query">;
    channex: Pick<ChannexSelfServeChannelClient, "bookingComRates" | "rateOptions">;
    hotelId: string;
    matches: SelfServeMatchesDocument;
    stopSell: boolean;
    current: unknown;
  }>,
): Promise<SelfServeMappingsPlan> {
  const { matches, stopSell } = input;
  const offerIds = [
    ...new Set(
      matches.rooms.flatMap((room) =>
        room.rates.flatMap((rate) => (rate.offerId ? [rate.offerId] : [])),
      ),
    ),
  ].sort();
  const { rows } = await input.db.query<{ offerId: string; ratePlanId: string | null }>(
    `SELECT target.id::text AS "offerId", version.external_rate_plan_id AS "ratePlanId"
       FROM pms.channex_offer_targets target
       LEFT JOIN pms.channex_offer_target_versions version
         ON version.target_id = target.id AND version.version = target.active_version
      WHERE target.id = ANY($1::uuid[])
      ORDER BY 1`,
    [offerIds],
  );
  const channelRates = await input.channex.bookingComRates(input.hotelId);
  const offerRates: ChannexOfferRate[] = [];
  for (const { offerId, ratePlanId } of rows)
    if (ratePlanId) offerRates.push({ offerId, ...(await input.channex.rateOptions(ratePlanId)) });
  const planned = bookingComMappings({
    matches: matches.rooms,
    channelRates,
    offerRates,
    markupPercent: matches.markupPercent,
    stopSell,
  });
  const derivedOption = channexDerivedOption({ markupPercent: matches.markupPercent, stopSell });
  if (planned.kind !== "mappings") return { planned, derivedOption, closed: [] };
  const kept = keepDroppedBookingComMappings({
    planned: planned.ratePlans,
    current: input.current,
    channelRates,
  });
  return {
    planned: { kind: "mappings", ratePlans: kept.ratePlans },
    derivedOption,
    closed: kept.closed,
  };
}

/** Whether Channex's channel holds exactly these mappings and channel rules. */
export function holdsSelfServeMappings(
  plan: SelfServeMappingsPlan,
  channel: Pick<ChannexChannelDetails, "ratePlans" | "settings">,
): boolean {
  return (
    plan.planned.kind === "mappings" &&
    holdsBookingComMappings(plan.planned.ratePlans, channel.ratePlans) &&
    holdsChannexDerivedOption(plan.derivedOption, channel.settings)
  );
}

/** "No sales" as a rule: `[["set", true]]` ("true" as text counts too, as for the markup's numbers). */
const stopsSales = (settings: unknown) => {
  const rules =
    settings && typeof settings === "object"
      ? (settings as Record<string, unknown>).derived_option
      : undefined;
  const stop =
    rules && typeof rules === "object" ? (rules as Record<string, unknown>).stop_sell : undefined;
  return (
    Array.isArray(stop) &&
    stop.length === 1 &&
    Array.isArray(stop[0]) &&
    stop[0][0] === "set" &&
    (stop[0][1] === true || stop[0][1] === "true")
  );
};

/** Whether the channel's own rules say "no sales" (it then sells nothing, switched on or not). */
export function channelStopsSales(channel: Pick<ChannexChannelDetails, "settings">): boolean {
  return stopsSales(channel.settings);
}

/**
 * Whether Channex shows "no sales" on the channel and on every one of its mappings, and still `mappings` of them
 * (a pause keeps every mapping as it was).
 */
export function holdsStopSales(
  channel: Pick<ChannexChannelDetails, "settings" | "ratePlans">,
  mappings: number,
): boolean {
  const plans = Array.isArray(channel.ratePlans) ? channel.ratePlans : [];
  return (
    channelStopsSales(channel) &&
    plans.length === mappings &&
    plans.every(
      (plan) =>
        !!plan && typeof plan === "object" && stopsSales((plan as { settings?: unknown }).settings),
    )
  );
}

/** Why a channel isn't the one self-serve made for this hotel and hotel ID (on this hotel alone); null when it is. */
export function notOurSelfServeChannel(
  propertyId: string,
  ota: ChannelManagerOta,
  hotelId: string,
  channel: ChannexChannel,
): "channel_not_ours" | null {
  return channel.ota !== ota ||
    channel.shared ||
    channel.otaPropertyId !== hotelId ||
    !isOurBookingCom(propertyId, channel)
    ? "channel_not_ours"
    : null;
}
