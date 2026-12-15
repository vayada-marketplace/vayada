import { createHash } from "node:crypto";
import type { Pool } from "pg";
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
      ORDER BY status.property_id LIMIT 50`,
      [[...RESERVED_TEST_CHANNEX_IDS]],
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

const DAY_MS = 24 * 60 * 60 * 1000;

/** Emails one recipient at most once a day while `problems` > 0, and again the same day when a hotel, or a
 * hotel's reason, is found that no email that day named (VAY-2694: a closed offer can't wait a day). The idempotency key
 * covers the UTC day and the exact text, so another API task or a restart on the same day with the same
 * findings is deduplicated by the email provider. A failed send is retried on the next run. */
export function createPricingPublicationFreshnessAlert(options: {
  to: string;
  delivery: {
    send(input: {
      to: string;
      subject: string;
      text: string;
      idempotencyKey: string;
      emailProduct?: "platform";
    }): Promise<void>;
  };
  now?: () => Date;
}) {
  let lastSentAt: number | undefined;
  let lastNamed = new Set<string>();
  return async (summary: PricingPublicationFreshnessSummary): Promise<boolean> => {
    const now = options.now?.() ?? new Date();
    if (summary.problems === 0) return false;
    // A hotel and what is wrong with it: a new reason at a named hotel is news too.
    const named = [
      ...summary.staleProperties.map((row) => `${row.propertyId} stale ${row.stale.join(",")}`),
      ...summary.unreadableProperties.map((row) => `${row.propertyId} unreadable`),
      // Without the "N offer target(s)" count: another count of the same reasons isn't news.
      ...summary.channexOfferProperties.map(
        (row) =>
          `${row.propertyId} offers ${row.reasons?.replace(/^\d+ offer target\(s\) not delivered: /, "")}`,
      ),
      ...summary.channexFailedProperties.map((row) => `${row.propertyId} failed ${row.reasons}`),
    ];
    const sameDay = lastSentAt !== undefined && now.getTime() - lastSentAt < DAY_MS;
    if (sameDay && named.every((key) => lastNamed.has(key))) return false;
    const day = now.toISOString().slice(0, 10);
    const channex = summary.channexOffers + summary.channexFailed;
    const lines = [
      ...(channex === summary.problems
        ? [
            `The hourly pricing check on ${day} found ${summary.problems} hotel(s) whose offers don't reach Booking.com and Airbnb as published.`,
          ]
        : [
            `The hourly pricing check on ${day} found ${summary.problems} published price list(s) that need attention.`,
            'Guests cannot see offers or book online at these hotels until someone opens PMS > Pricing and presses "Save prices".',
            "Once a hotel is live, every save reaches its booking page by itself; no republishing is needed.",
          ]),
      "",
      ...(summary.stale > 0 ? ["Stale (property id: changed sources):"] : []),
      ...summary.staleProperties.map((row) => `- ${row.propertyId}: ${row.stale.join(", ")}`),
      ...(summary.unreadable > 0 ? ["Unreadable (property id):"] : []),
      ...summary.unreadableProperties.map((row) => `- ${row.propertyId}`),
      ...(summary.channexOffers > 0
        ? [
            "",
            "Offers not sold as published on Booking.com and Airbnb (property id: what the price sync reports):",
            ...summary.channexOfferProperties.map(
              (row) => `- ${row.propertyId}: ${row.reasons ?? "no reason recorded"}`,
            ),
            "offer_closed_...: the rate is closed on every night until the offer's meals, guests or currency match it again, or someone updates the rate (VAY-2694).",
            "offer_more_guests_not_sold: the rate sells only the guest counts it has.",
            "initial_ari_uploading: a new rate whose closed nights are still going out; it opens by itself.",
            "offer_meals_updating: a live rate whose meals are being changed on Channex; it opens again by itself (VAY-2675).",
            "offer_update_failed_...: changing the rate's meals on Channex failed; it stays closed until the next price save tries again, or someone updates the rate.",
            "Any other reason: a live rate keeps selling at its last prices and closed nights, and isn't updated.",
            "Check the hotel's Channel manager page.",
          ]
        : []),
      ...(summary.channexFailed > 0
        ? [
            "",
            "Price sync to Channex failed for good (property id: error). It isn't retried by itself:",
            ...summary.channexFailedProperties.map(
              (row) => `- ${row.propertyId}: ${row.reasons ?? "no error recorded"}`,
            ),
          ]
        : []),
      ...(summary.stale > summary.staleProperties.length ||
      summary.unreadable > summary.unreadableProperties.length ||
      summary.channexOffers > summary.channexOfferProperties.length ||
      summary.channexFailed > summary.channexFailedProperties.length
        ? ['More are listed in the next-api log line "Pricing publication freshness check".']
        : []),
      "",
      "This email is sent at most once a day while the problem lasts.",
    ];
    const text = lines.join("\n");
    await options.delivery.send({
      to: options.to,
      subject:
        summary.channexFailed > 0
          ? `Vayada: ${summary.problems} pricing problem(s), a price sync to Channex failed for good`
          : summary.channexOffers > 0
            ? `Vayada: ${summary.problems} pricing problem(s), offers not sold as published on Booking.com and Airbnb`
            : `Vayada: ${summary.problems} published price list(s) need "Save prices"`,
      text,
      idempotencyKey: `pricing-publication-freshness:${day}:${createHash("sha256").update(text).digest("hex").slice(0, 32)}`,
      // VAY-2293: the Resend webhook acknowledges platform events instead of retrying them.
      emailProduct: "platform",
    });
    // The day's emails add up: a hotel named this morning isn't news again this afternoon.
    if (!sameDay) {
      lastSentAt = now.getTime();
      lastNamed = new Set(named);
    } else for (const key of named) lastNamed.add(key);
    return true;
  };
}
