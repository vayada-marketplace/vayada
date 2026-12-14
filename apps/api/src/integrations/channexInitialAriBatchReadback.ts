import { pricingObject } from "@vayada/domain-pms";
import type { ChannexOfferAriValue } from "../domains/channexOfferDesiredAri.js";
import { readChannexStagedOptions } from "./channexStagedPriceReadback.js";

/** One read covers at most this many nights of one rate: a night with its price and six rules is
 * about 190 bytes, and a Channex answer is read up to 64 KB. */
export const CHANNEX_INITIAL_ARI_READ_NIGHTS = 200;
export const CHANNEX_INITIAL_ARI_PRICE_FIELDS = "rate,stop_sell";
export const CHANNEX_INITIAL_ARI_RULE_FIELDS =
  "rate,min_stay_arrival,min_stay_through,max_stay,closed_to_arrival,closed_to_departure,stop_sell";

/**
 * VAY-2679: reads a batch of first closed prices back, night by night: the price of every guest
 * count, the night's rules, and closed for sale. `unconfirmed` lists the nights Channex shows
 * otherwise or not at all. An unreadable answer throws: it says nothing about any night.
 */
export async function readChannexInitialAriBatch(
  room: unknown,
  offerId: string,
  primaryOccupancy: number,
  identity: { externalPropertyId: string; externalRoomTypeId: string; externalRatePlanId: string },
  nights: ReadonlyArray<Readonly<{ date: string; value: ChannexOfferAriValue }>>,
  get: (method: "GET", path: string) => Promise<unknown>,
) {
  const priced = nights.map(({ date, value }) => {
    if (!("rates" in value) || value.stop_sell !== true) throw new Error("initial_ari_batch_open");
    return { date, value };
  });
  if (!priced.length) return { unconfirmed: [] as string[], options: [] };
  const occupancies = new Set(priced[0]!.value.rates.map(({ occupancy }) => occupancy));
  const scope = { ...identity };
  const options = await readChannexStagedOptions(
    room,
    offerId,
    primaryOccupancy,
    scope,
    occupancies,
    get,
  );
  const unconfirmed = new Set<string>();
  for (const part of spans(priced))
    for (const option of options) {
      const primary = option.id === scope.externalRatePlanId;
      const query = new URLSearchParams({
        "filter[property_id]": scope.externalPropertyId,
        "filter[rate_plan_id]": option.id,
        "filter[date][gte]": part[0]!.date,
        "filter[date][lte]": part.at(-1)!.date,
        "filter[restrictions]": primary
          ? CHANNEX_INITIAL_ARI_RULE_FIELDS
          : CHANNEX_INITIAL_ARI_PRICE_FIELDS,
      });
      const response = await get("GET", `/api/v1/restrictions?${query}`);
      if (
        !pricingObject(response) ||
        Object.hasOwn(response, "errors") ||
        Object.hasOwn(response, "warnings") ||
        !pricingObject(response.data)
      )
        throw new Error("initial_ari_batch_readback_unavailable");
      const shown = pricingObject(response.data[option.id]) ? response.data[option.id] : {};
      for (const { date, value } of part) {
        const actual = (shown as Record<string, unknown>)[date];
        const expected = {
          rate: value.rates.find(({ occupancy }) => occupancy === option.occupancy)?.rate,
          stop_sell: true,
          ...(primary
            ? {
                min_stay_arrival: value.min_stay_arrival,
                min_stay_through: value.min_stay_through,
                max_stay: value.max_stay,
                closed_to_arrival: value.closed_to_arrival,
                closed_to_departure: value.closed_to_departure,
              }
            : {}),
        };
        if (
          !pricingObject(actual) ||
          Object.entries(expected).some(([field, sent]) => actual[field] !== sent)
        )
          unconfirmed.add(date);
      }
    }
  // The rate's guest counts must still be the ones the prices were read for.
  if (
    JSON.stringify(options) !==
    JSON.stringify(
      await readChannexStagedOptions(room, offerId, primaryOccupancy, scope, occupancies, get),
    )
  )
    throw new Error("initial_ari_batch_readback_unavailable");
  return { unconfirmed: [...unconfirmed].sort(), options };
}

/** Splits nights so that no read spans more than the limit in days (a batch may skip nights). */
function spans<T extends { date: string }>(nights: readonly T[]) {
  const parts: T[][] = [];
  for (const night of nights) {
    const part = parts.at(-1);
    if (
      part &&
      Date.parse(night.date) - Date.parse(part[0]!.date) <
        CHANNEX_INITIAL_ARI_READ_NIGHTS * 86_400_000
    )
      part.push(night);
    else parts.push([night]);
  }
  return parts;
}
