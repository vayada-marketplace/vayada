import type { Pool } from "pg";
import {
  createMonitoringAlert,
  createMonitoringAlertStore,
  type MonitoredResult,
  type MonitoringAlertStore,
} from "./monitoringAlert.js";
import { lockBookingPricingTermsSource } from "./bookingPricingOfferTerms.js";
import { lockFinanceReplacementPricingSource } from "./financeReplacementPricingSource.js";
import { lockPmsInventoryMutationScope } from "./pmsInventoryMutationLock.js";
import { lockPublishedPricingRooms } from "./pmsPublishedPricingRooms.js";
import { readCurrentPricingSnapshot } from "./replacementPricingSnapshot.js";

const SOURCES = ["room", "terms", "finance"] as const;
export type PricingPublicationFreshness =
  | { propertyId: string; revision: number; stale: (typeof SOURCES)[number][] }
  | { propertyId: string; error: "unreadable" | "lock_timeout" };

/** Monitoring report (VAY-2088): for each property with a published pricing-v2 head, the
 * recorded source tokens that no longer match. Public offers and quotes are unavailable
 * for a stale publication until it is published again. Each property is read in its own
 * transaction that is always rolled back; the owner reads take the publication reader's
 * row locks in its order (inventory, rooms, terms, Finance), bounded by lock_timeout. */
export async function readPricingPublicationFreshness(
  pool: Pool,
  propertyId?: string,
): Promise<PricingPublicationFreshness[]> {
  const heads = (
    await pool.query(
      `SELECT property_id::text AS id FROM pms.pricing_v2_heads
      WHERE revision>0 AND ($1::uuid IS NULL OR property_id=$1::uuid) ORDER BY property_id`,
      [propertyId ?? null],
    )
  ).rows as { id: string }[];
  const report: PricingPublicationFreshness[] = [];
  for (const { id } of heads) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL lock_timeout = '2s'");
      await lockPmsInventoryMutationScope(client, id);
      const stored = await readCurrentPricingSnapshot(client, id);
      if (!stored) {
        report.push({ propertyId: id, error: "unreadable" });
        continue;
      }
      // VAY-2696: the rooms by the booking page's rule. A changed guest limit, or a room switched off, leaves the
      // others selling and isn't fixed by saving prices, so it isn't "stale": the email asks for "Save prices".
      const selling = await lockPublishedPricingRooms(client, id, stored);
      const current = {
        terms: await lockBookingPricingTermsSource(client, id),
        finance: await lockFinanceReplacementPricingSource(client, id),
      };
      report.push({
        propertyId: id,
        revision: stored.revision,
        stale: SOURCES.filter((key) =>
          key === "room" ? !selling : stored.sources[key] !== current[key],
        ),
      });
    } catch (error) {
      if ((error as { code?: unknown }).code !== "55P03") throw error;
      report.push({ propertyId: id, error: "lock_timeout" });
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  }
  return report;
}

/** VAY-2694: a hotel whose last price sync to Channex left offers as they were published, with the sync's own
 * reasons (a changed offer whose rate is closed, a rate selling fewer guest counts, a moved connection …), or
 * whose last price sync failed for good (`failed`: it isn't retried by itself). */
export type ChannexOfferSyncProblem = Readonly<{
  propertyId: string;
  reasons: string | null;
  failed: boolean;
}>;

/** Our own test hotels and their Channex properties, reserved by migration 0432 (the same list as
 * packages/backend-migration/src/channexHandover.ts). They sell nothing to guests, and one of them has had
 * a failed price sync since November on purpose, so the email leaves them out. */
export const RESERVED_TEST_CHANNEX_IDS = [
  "17621565-40b5-4ebc-8727-3a301ac947a2",
  "46906724-72cb-4acf-a2eb-b740a3bdbcf7",
  "65f6b2fc-c783-4963-9d6b-a85f82319769",
  "8f4c1e47-3de1-4150-8bde-ad031a013842",
] as const;

/** VAY-2718: every hotel of ours that is only for testing: the reserved Channex test hotels above, plus the
 * "TEST ONLY" hotels in production (Live, Agent, the Channex path test hotel, and boel 2730 from the AI
 * setup test). The monitoring checks leave them out: they sell nothing to guests, and some are closed or broken on purpose. */
export const TEST_HOTEL_IDS = [
  ...RESERVED_TEST_CHANNEX_IDS,
  "7f96df25-fd2a-40fd-86ff-090b4c4e4039",
  "103a5fe7-05a4-4bf2-8a75-67a9ceaf9f21",
  "8eb76077-fb8a-44fb-b043-77da0b145787",
  "ad6ebc7f-9b2d-446b-a7d8-a87adb7e56d4",
  "04f247c2-807f-4b04-8194-865600b2c4de",
  "22568b1a-d2bc-4760-9825-3d488358165b",
] as const;

/** The hotels whose price sync reports offers it couldn't send as published (`offer_targets_skipped`), and
 * those whose price sync failed for good. Bounded by statement_timeout, so it can't hold the hourly check. */
export async function readChannexOfferSyncProblems(
  pool: Pick<Pool, "connect">,
): Promise<ChannexOfferSyncProblem[]> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN READ ONLY");
    await client.query("SET LOCAL statement_timeout = '5s'");
    const { rows } = await client.query<ChannexOfferSyncProblem>(
      `SELECT status.property_id::text AS "propertyId",
            CASE WHEN status.status = 'failed'
              THEN concat_ws(': ', status.last_error_code, status.last_error_message)
              ELSE status.last_error_message END AS reasons,
            status.status = 'failed' AS failed
       FROM pms.channel_sync_status status
       JOIN pms.channel_connections connection
         ON connection.id = status.connection_id AND connection.property_id = status.property_id
      WHERE status.sync_domain = 'ari'
        AND (status.status = 'failed'
          OR (status.status = 'degraded' AND status.last_error_code = 'offer_targets_skipped'
            -- A new rate whose closed nights are still going out opens by itself, and so does a live rate
            -- whose meals are being changed in place (VAY-2675): not a problem when that's all.
            AND status.last_error_message !~
              ': (initial_ari_uploading|offer_meals_updating)(, (initial_ari_uploading|offer_meals_updating))*$'))
        AND connection.provider = 'channex' AND connection.connection_status IN ('connected', 'degraded')
        AND NOT (status.property_id::text = ANY($1::text[]))
        AND NOT (coalesce(connection.external_property_id, '') = ANY($1::text[]))
      ORDER BY status.property_id`,
      [[...TEST_HOTEL_IDS]],
    );
    await client.query("COMMIT");
    return rows;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/** One log line per run. `problems` (stale plus unreadable publications, and hotels whose offers don't reach
 * Booking.com and Airbnb as published) is what the alert acts on; a lock timeout usually clears on the next
 * run, so it is only counted. */
export function summarizePricingPublicationFreshness(
  report: PricingPublicationFreshness[],
  channexOffers: readonly ChannexOfferSyncProblem[] = [],
) {
  const stale = report.filter(
    (row): row is Extract<PricingPublicationFreshness, { stale: unknown }> =>
      "stale" in row && row.stale.length > 0,
  );
  const unreadable = report.filter((row) => "error" in row && row.error === "unreadable");
  return {
    checked: report.length,
    stale: stale.length,
    unreadable: unreadable.length,
    lockTimeouts: report.filter((row) => "error" in row && row.error === "lock_timeout").length,
    problems: stale.length + unreadable.length + channexOffers.length,
    staleProperties: stale.slice(0, 20),
    unreadableProperties: unreadable.slice(0, 20),
    channexOffers: channexOffers.filter((row) => !row.failed).length,
    channexOfferProperties: channexOffers.filter((row) => !row.failed).slice(0, 20),
    channexFailed: channexOffers.filter((row) => row.failed).length,
    channexFailedProperties: channexOffers.filter((row) => row.failed).slice(0, 20),
  };
}

export type PricingPublicationFreshnessSummary = ReturnType<
  typeof summarizePricingPublicationFreshness
>;

/** VAY-2720: the run's findings, one entry per hotel and kind of problem, so a new kind at a hotel
 * already reported (offers closed, then the sync failing for good) is news too. Every hotel checked
 * is in it, also when fine, so a fix sends its email: the price list for each hotel the report read
 * (one whose read timed out on a lock is left out; it usually clears on the next run), and the
 * Channex sync for every hotel connected to Channex. */
export type PricingFreshnessKind = "price_list" | "channex_offers" | "channex_failed";
export type PricingFreshnessHotel = MonitoredResult & {
  propertyId: string;
  kind: PricingFreshnessKind;
  problem?: string;
  stale: boolean;
};

export function pricingFreshnessResults(
  report: readonly PricingPublicationFreshness[],
  channexOffers: readonly ChannexOfferSyncProblem[],
  channexHotels: readonly string[],
  names: ReadonlyMap<string, string>,
): PricingFreshnessHotel[] {
  const entry = (
    propertyId: string,
    kind: PricingFreshnessKind,
    problem?: string,
    stale = false,
  ): PricingFreshnessHotel => ({
    key: `${propertyId}:${kind}`,
    name: names.get(propertyId) ?? propertyId,
    ok: problem === undefined,
    propertyId,
    kind,
    ...(problem !== undefined && { problem }),
    stale,
  });
  const results: PricingFreshnessHotel[] = [];
  for (const row of report) {
    if ("error" in row)
      results.push(
        ...(row.error === "unreadable"
          ? [entry(row.propertyId, "price_list", "the published price list can't be read")]
          : []),
      );
    else
      results.push(
        row.stale.length > 0
          ? entry(
              row.propertyId,
              "price_list",
              `published prices need "Save prices" (changed: ${row.stale.join(", ")})`,
              true,
            )
          : entry(row.propertyId, "price_list"),
      );
  }
  const problems = new Map(channexOffers.map((row) => [row.propertyId, row]));
  for (const propertyId of new Set([...channexHotels, ...problems.keys()])) {
    const row = problems.get(propertyId);
    results.push(
      entry(
        propertyId,
        "channex_offers",
        row && !row.failed
          ? `offers not sold as published on Booking.com and Airbnb: ${row.reasons ?? "no reason recorded"}`
          : undefined,
      ),
      entry(
        propertyId,
        "channex_failed",
        row?.failed
          ? `price sync to Channex failed for good, not retried by itself: ${row.reasons ?? "no error recorded"}`
          : undefined,
      ),
    );
  }
  return results;
}

/** The hotels the Channex read covers: connected to Channex, without our reserved test hotels. */
export async function readChannexConnectedHotels(pool: Pick<Pool, "query">): Promise<string[]> {
  const { rows } = await pool.query<{ id: string }>(
    `SELECT DISTINCT connection.property_id::text AS id
       FROM pms.channel_connections connection
      WHERE connection.provider = 'channex' AND connection.connection_status IN ('connected', 'degraded')
        AND NOT (connection.property_id::text = ANY($1::text[]))
        AND NOT (coalesce(connection.external_property_id, '') = ANY($1::text[]))`,
    [[...TEST_HOTEL_IDS]],
  );
  return rows.map((row) => row.id);
}

/** Hotel names for the email, by property id. */
export async function readPropertyNames(
  pool: Pick<Pool, "query">,
  ids: readonly string[],
): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const { rows } = await pool.query<{ id: string; name: string }>(
    `SELECT id::text AS id, display_name AS name FROM hotel_catalog.properties WHERE id = ANY($1::uuid[])`,
    [ids],
  );
  return new Map(rows.map((row) => [row.id, row.name]));
}

export const createPricingFreshnessAlertStore = (pool: Pick<Pool, "query">) =>
  createMonitoringAlertStore(pool, { check: "pricing_freshness", resourceType: "property" });

const FIXED_TEXT: Record<PricingFreshnessKind, string> = {
  price_list: "the published price list is current again",
  channex_offers: "offers are sold as published again",
  channex_failed: "the price sync to Channex works again",
};

const OFFER_REASONS = [
  "offer_closed_...: the rate is closed on every night until the offer's meals, guests or currency match it again, or someone updates the rate (VAY-2694).",
  "offer_more_guests_not_sold: the rate sells only the guest counts it has.",
  "initial_ari_uploading: a new rate whose closed nights are still going out; it opens by itself.",
  "offer_meals_updating: a live rate whose meals are being changed on Channex; it opens again by itself (VAY-2675).",
  "offer_update_failed_...: changing the rate's meals on Channex failed; it stays closed until the next price save tries again, or someone updates the rate.",
  "Any other reason: a live rate keeps selling at its last prices and closed nights, and isn't updated.",
  "Check the hotel's Channel manager page.",
];

/** VAY-2720 (decision 5 on VAY-2716): one email when a hotel's pricing problem starts and one when
 * it's fixed, at most one per hotel an hour, instead of a daily reminder. Pricing problems don't
 * flicker, so one run decides. Each email is recorded (createPricingFreshnessAlertStore). */
export function createPricingPublicationFreshnessAlert(options: {
  to: string;
  delivery: Parameters<typeof createMonitoringAlert>[0]["delivery"];
  store: MonitoringAlertStore;
  now?: () => Date;
}) {
  return createMonitoringAlert<PricingFreshnessHotel>({
    ...options,
    check: "pricing_freshness",
    breakAfter: 1,
    outOf: 1,
    fixAfter: 1,
    render({ broken, fixed }) {
      const lines = [
        ...(broken.length > 0
          ? [
              "The hourly pricing check found a problem at these hotels:",
              ...broken.map((h) => `- ${h.name} (${h.propertyId}): ${h.problem}`),
              "",
            ]
          : []),
        ...(broken.some((h) => h.stale)
          ? [
              'Guests cannot see offers or book online at a hotel with stale prices until someone opens PMS > Pricing and presses "Save prices".',
              "Once a hotel is live, every save reaches its booking page by itself; no republishing is needed.",
              "",
            ]
          : []),
        ...(broken.some((h) => h.kind === "channex_offers") ? [...OFFER_REASONS, ""] : []),
        ...(fixed.length > 0
          ? [
              "Fixed:",
              ...fixed.map((h) => `- ${h.name} (${h.propertyId}): ${FIXED_TEXT[h.kind]}`),
              "",
            ]
          : []),
        "This check emails once when a problem starts and once when it's fixed, at most once an hour per hotel.",
        'Every run is logged in next-api as "Pricing publication freshness check".',
      ];
      return {
        subject:
          broken.length > 0
            ? `Vayada: ${broken.length} pricing problem(s)${fixed.length > 0 ? `, ${fixed.length} fixed` : ""}`
            : `Vayada: ${fixed.length} pricing problem(s) fixed`,
        text: lines.join("\n"),
      };
    },
  });
}
