import { pricingDate, pricingObject } from "@vayada/domain-pms";
import {
  channexOfferAriValueSha256,
  collapseChannexOfferAriValues,
  type ChannexOfferAriValue,
} from "./channexOfferDesiredAri.js";

/**
 * VAY-2679: a new rate's first closed prices in batches. One `pms.channex_offer_ari_attempts` row
 * holds one POST: `service_date` is its first night, `request_body.values` its date ranges
 * (`date_from`/`date_to`), so the one open upload per rate stays. A one-night upload keeps its own
 * shape (`date`). Every night is read back on its own; the evidence (schemaVersion 2) names the
 * nights a settled batch does not prove: `unconfirmed` (Channex shows them otherwise; they are sent
 * again) and `passed` (gone before the read; never sent again).
 */
/** Channex takes up to 100 `values[]` entries per restrictions POST. */
export const CHANNEX_INITIAL_ARI_ENTRY_LIMIT = 100;
/** The table takes 64 KB of JSONB text, which is longer than this compact JSON. */
const REQUEST_BYTES = 48_000;
/** A night one sync job sent this often with the same value, and Channex never showed so, stops it. */
export const CHANNEX_INITIAL_ARI_REFUSALS = 3;

export type ChannexInitialAriNight = Readonly<{ date: string; value: ChannexOfferAriValue }>;

/** The first batch of these nights (in date order): the request, and the nights it covers. */
export function channexInitialAriBatch(nights: readonly ChannexInitialAriNight[]) {
  const values: ReturnType<typeof collapseChannexOfferAriValues> = [];
  let bytes = 0;
  for (const entry of collapseChannexOfferAriValues(
    nights.map((night) => ({ ...night, priced: true })),
  )) {
    bytes += Buffer.byteLength(JSON.stringify(entry), "utf8") + 1;
    if (
      values.length >= CHANNEX_INITIAL_ARI_ENTRY_LIMIT ||
      (values.length && bytes > REQUEST_BYTES)
    )
      break;
    values.push(entry);
  }
  const through = values.at(-1)?.date_to ?? "";
  return {
    request: { values },
    dates: nights.filter(({ date }) => date <= through).map(({ date }) => date),
  };
}

/** A stored batch's nights in date order, each with the value it sent; null for a one-night upload. */
export function channexInitialAriBatchNights(request: unknown): ChannexInitialAriNight[] | null {
  if (!pricingObject(request) || !Array.isArray(request.values)) return null;
  if (!pricingObject(request.values[0]) || request.values[0].date_from === undefined) return null;
  const nights: ChannexInitialAriNight[] = [];
  for (const entry of request.values) {
    if (!pricingObject(entry)) throw new Error("initial_ari_batch_unreadable");
    const { date_from, date_to, ...rest } = entry;
    if (!pricingDate(date_from) || !pricingDate(date_to) || date_from > date_to)
      throw new Error("initial_ari_batch_unreadable");
    for (let date: string = date_from; date <= date_to; date = nextDay(date))
      nights.push({ date, value: { ...rest, date } as unknown as ChannexOfferAriValue });
  }
  return nights;
}

/**
 * The first night that Channex never showed as sent, over the sync job's settled batches of this
 * rate with the same value for it; null when there is none. A changed price counts from zero.
 */
export function refusedChannexInitialAriNight(
  nights: readonly ChannexInitialAriNight[],
  settled: ReadonlyArray<Readonly<{ request: unknown; unconfirmed: unknown }>>,
): { date: string; count: number } | null {
  const tries = new Map<string, number>();
  const key = (night: ChannexInitialAriNight) =>
    `${night.date} ${channexOfferAriValueSha256(night.value)}`;
  for (const batch of settled) {
    if (!Array.isArray(batch.unconfirmed)) continue;
    const dates = new Set<unknown>(batch.unconfirmed);
    for (const night of channexInitialAriBatchNights(batch.request) ?? [])
      if (dates.has(night.date)) tries.set(key(night), (tries.get(key(night)) ?? 0) + 1);
  }
  const refused = nights.filter(
    (night) => (tries.get(key(night)) ?? 0) >= CHANNEX_INITIAL_ARI_REFUSALS,
  );
  return refused.length ? { date: refused[0]!.date, count: refused.length } : null;
}

/**
 * The nights a reconciled initial upload proves, one row each with the value it sent, as a LATERAL
 * subquery over the attempt row `alias`. Every reader of proven nights uses this one: what counts
 * as sent must be the same for the next upload, the price delivery and the set-up's progress.
 */
export function channexInitialAriNightsSql(alias: string) {
  const first = `${alias}.request_body->'values'->0`,
    isBatch = `COALESCE(${first} ? 'date_from',false)`,
    skipped = (list: string) =>
      `COALESCE(${alias}.reconciliation_evidence->'${list}','[]'::jsonb) ? to_char(night,'YYYY-MM-DD')`;
  return `LATERAL (
    SELECT ${alias}.service_date AS service_date,${first} AS value WHERE NOT ${isBatch}
    UNION ALL
    SELECT night::date,
      (entry-'date_from'-'date_to')||jsonb_build_object('date',to_char(night,'YYYY-MM-DD'))
    FROM jsonb_array_elements(
        CASE WHEN ${isBatch} THEN ${alias}.request_body->'values' ELSE '[]'::jsonb END) entry
      CROSS JOIN LATERAL generate_series((entry->>'date_from')::timestamp,
        (entry->>'date_to')::timestamp,interval '1 day') night
    WHERE NOT ${skipped("unconfirmed")} AND NOT ${skipped("passed")})`;
}

function nextDay(date: string) {
  const next = new Date(`${date}T00:00:00.000Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  return next.toISOString().slice(0, 10);
}
