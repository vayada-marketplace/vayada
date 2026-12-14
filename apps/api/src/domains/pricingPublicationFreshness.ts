import { createHash } from "node:crypto";
import type { Pool } from "pg";
import { lockBookingPricingTermsSource } from "./bookingPricingOfferTerms.js";
import { lockFinanceReplacementPricingSource } from "./financeReplacementPricingSource.js";
import { lockPmsInventoryMutationScope } from "./pmsInventoryMutationLock.js";
import { lockPmsReplacementPricingRoomSource } from "./pmsReplacementPricingRoomSource.js";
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
      const current = {
        room: await lockPmsReplacementPricingRoomSource(client, id, {
          revision: stored.revision,
          roomTypeIds: stored.rooms.map((room) => room.roomTypeId),
        }),
        terms: await lockBookingPricingTermsSource(client, id),
        finance: await lockFinanceReplacementPricingSource(client, id),
      };
      report.push({
        propertyId: id,
        revision: stored.revision,
        stale: SOURCES.filter((key) => stored.sources[key] !== current[key]),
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
 * reasons (a changed offer whose rate is closed, a rate selling fewer guest counts, a moved connection …). */
export type ChannexOfferSyncProblem = Readonly<{ propertyId: string; reasons: string | null }>;

/** The hotels whose price sync reports offers it couldn't send as published (`offer_targets_skipped`). */
export async function readChannexOfferSyncProblems(
  pool: Pick<Pool, "query">,
): Promise<ChannexOfferSyncProblem[]> {
  const { rows } = await pool.query<ChannexOfferSyncProblem>(
    `SELECT status.property_id::text AS "propertyId", status.last_error_message AS reasons
       FROM pms.channel_sync_status status
       JOIN pms.channel_connections connection
         ON connection.id = status.connection_id AND connection.property_id = status.property_id
      WHERE status.sync_domain = 'ari' AND status.status = 'degraded'
        AND status.last_error_code = 'offer_targets_skipped'
        AND connection.provider = 'channex' AND connection.connection_status IN ('connected', 'degraded')
      ORDER BY status.property_id LIMIT 50`,
  );
  return rows;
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
    channexOffers: channexOffers.length,
    channexOfferProperties: channexOffers.slice(0, 20),
  };
}

export type PricingPublicationFreshnessSummary = ReturnType<
  typeof summarizePricingPublicationFreshness
>;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Emails one recipient at most once a day while `problems` > 0, and again the same day when a hotel is
 * found that the last email didn't name (VAY-2694: a closed offer can't wait a day). The idempotency key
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
    const named = [
      ...summary.staleProperties,
      ...summary.unreadableProperties,
      ...summary.channexOfferProperties,
    ].map((row) => row.propertyId);
    if (
      lastSentAt !== undefined &&
      now.getTime() - lastSentAt < DAY_MS &&
      named.every((propertyId) => lastNamed.has(propertyId))
    )
      return false;
    const day = now.toISOString().slice(0, 10);
    const lines = [
      ...(summary.channexOffers === summary.problems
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
            "A changed offer's rate stays closed until its meals, guests or currency match it again, or someone updates it (VAY-2694). Check the hotel's Channel manager page.",
          ]
        : []),
      ...(summary.stale > summary.staleProperties.length ||
      summary.unreadable > summary.unreadableProperties.length ||
      summary.channexOffers > summary.channexOfferProperties.length
        ? ['More are listed in the next-api log line "Pricing publication freshness check".']
        : []),
      "",
      "This email is sent at most once a day while the problem lasts.",
    ];
    const text = lines.join("\n");
    await options.delivery.send({
      to: options.to,
      subject:
        summary.channexOffers > 0
          ? `Vayada: ${summary.problems} pricing problem(s), offers not sold as published on Booking.com and Airbnb`
          : `Vayada: ${summary.problems} published price list(s) need "Save prices"`,
      text,
      idempotencyKey: `pricing-publication-freshness:${day}:${createHash("sha256").update(text).digest("hex").slice(0, 32)}`,
      // VAY-2293: the Resend webhook acknowledges platform events instead of retrying them.
      emailProduct: "platform",
    });
    lastSentAt = now.getTime();
    lastNamed = new Set(named);
    return true;
  };
}
