import {
  CHANNEL_MANAGER_VIEW_CONTRACT_VERSION,
  type ChannelManagerChannels,
  type ChannelManagerProblem,
  type ChannelManagerRoom,
  type ChannelManagerSync,
  type ChannelManagerView,
} from "@vayada/domain-pms-channex";
import type pg from "pg";

import { type ChannexAlert, listOpenChannexAlerts } from "./channexOperationalAlerts.js";
import { CHANNEX_PRICE_SYNC_IN_FLIGHT_SQL } from "./channexPriceSyncInFlight.js";
import { CHANNEX_ARI_MAPPING_MISSING_SQL } from "./pmsChannexAriMapping.js";

type Pool = Pick<pg.Pool, "query">;

/** The Channex connection a channel read needs: only a connected hotel is read from Channex. */
export type ChannelManagerConnection = Readonly<{ externalPropertyId: string }>;

/** VAY-2606: reads Booking.com and Airbnb (and their markups) from Channex, GET only. */
export type ChannelManagerChannelReader = (
  connection: ChannelManagerConnection,
) => Promise<ChannelManagerChannels>;

const CONNECTED = new Set(["connected", "degraded"]);
/** The booking pull runs every five minutes; half an hour without a good run means it isn't working. */
const PULL_STALE_MS = 30 * 60_000;
const UNAVAILABLE: ChannelManagerChannels = { status: "unavailable" };

/**
 * VAY-2606: the Channel manager page, read-only. The rooms are the published offers on the current Channex
 * connection (what Booking.com and Airbnb actually sell), not the old system's rate plan mappings; new bookings
 * come from the booking pull's own runs, which never write the sync status table.
 */
export async function readChannelManagerView(
  pool: Pool,
  propertyId: string,
  options: {
    now?: Date;
    readChannels?: ChannelManagerChannelReader;
    /** Told why Channex couldn't be read; the page still shows everything else. */
    onChannelsUnavailable?: (error: unknown) => void;
  } = {},
): Promise<ChannelManagerView> {
  const now = (options.now ?? new Date()).toISOString();
  const connection = (
    await pool.query<{
      status: ChannelManagerView["connection"]["status"];
      externalPropertyId: string | null;
      ariMappingMissing: boolean;
      today: string;
    }>(
      `SELECT connection.connection_status AS status,
              connection.external_property_id AS "externalPropertyId",
              ${hotelTodaySql("$2")} AS today,
              EXISTS (
                SELECT 1 FROM pms.inventory_days inventory
                WHERE inventory.property_id = connection.property_id
                  AND inventory.stay_date >= ($2::timestamptz AT TIME ZONE COALESCE(location.timezone, 'UTC'))::date
                  AND ${CHANNEX_ARI_MAPPING_MISSING_SQL}
              ) AS "ariMappingMissing"
       FROM pms.channel_connections connection
       LEFT JOIN hotel_catalog.property_locations location ON location.property_id = connection.property_id
       WHERE connection.property_id = $1::uuid AND connection.provider = 'channex'`,
      [propertyId, now],
    )
  ).rows[0];
  const status = connection?.status ?? "disconnected";
  const empty: ChannelManagerView = {
    contractVersion: CHANNEL_MANAGER_VIEW_CONTRACT_VERSION,
    propertyId,
    connection: { status },
    channels: UNAVAILABLE,
    rooms: [],
    sync: {
      prices: { status: "never", lastSuccessAt: null, retryAt: null },
      bookings: { status: "never", lastCheckedAt: null, latest: null },
    },
    problems: [],
  };
  if (!connection || !CONNECTED.has(status)) return empty;

  const [rooms, prices, pulls, latest, alerts, roomNames, channels, priceRun] = await Promise.all([
    readRooms(pool, propertyId, now),
    pool.query<{
      status: string;
      lastSuccessAt: Date | string | null;
      retryAfter: Date | string | null;
      errorCode: string | null;
    }>(
      `SELECT sync.status, sync.last_success_at AS "lastSuccessAt", sync.retry_after AS "retryAfter",
              sync.last_error_code AS "errorCode"
       FROM pms.channel_sync_status sync
       JOIN pms.channel_connections connection
         ON connection.id = sync.connection_id AND connection.property_id = sync.property_id
        AND connection.provider = 'channex'
       WHERE sync.property_id = $1::uuid AND sync.sync_domain = 'ari'`,
      [propertyId],
    ),
    // The pull never retries in place: the next five-minute window pulls again (channexFeedPull.ts).
    pool.query<{ lastCheckedAt: Date | string | null; lastFailedAt: Date | string | null }>(
      `SELECT max(finished_at) FILTER (WHERE status = 'succeeded') AS "lastCheckedAt",
              max(finished_at) FILTER (WHERE status IN ('failed', 'dead_lettered')) AS "lastFailedAt"
       FROM platform.jobs
       WHERE queue_name = 'pms.channex.webhooks' AND job_type = 'channex.pull-booking-feed'
         AND property_id = $1::uuid`,
      [propertyId],
    ),
    pool.query<{
      channel: string;
      roomTypeName: string | null;
      checkIn: string;
      checkOut: string;
    }>(
      `SELECT booking.booking_channel AS channel, booking.check_in::text AS "checkIn",
              booking.check_out::text AS "checkOut",
              (SELECT room.name FROM pms.operational_booking_assignments assignment
                 JOIN pms.room_types room
                   ON room.id = assignment.room_type_id AND room.property_id = assignment.property_id
                WHERE assignment.property_id = booking.property_id
                  AND assignment.guest_booking_id = booking.id
                ORDER BY assignment.position LIMIT 1) AS "roomTypeName"
       FROM booking.guest_bookings booking
       WHERE booking.property_id = $1::uuid AND booking.source_system = 'pms'
         AND booking.booking_metadata ->> 'provider' = 'channex'
       ORDER BY booking.created_at DESC, booking.id DESC LIMIT 1`,
      [propertyId],
    ),
    listOpenChannexAlerts(pool, propertyId, connection.today),
    readRoomNames(pool, propertyId),
    connection.externalPropertyId && options.readChannels
      ? options
          .readChannels({ externalPropertyId: connection.externalPropertyId })
          .catch((error: unknown) => {
            options.onChannelsUnavailable?.(error);
            return UNAVAILABLE;
          })
      : Promise.resolve(UNAVAILABLE),
    // VAY-2625: the price sync to come (the one Sync now joins): running first, else the newest queued.
    pool.query<{ status: "pending" | "running"; acceptedAt: Date | string }>(
      `SELECT status, created_at AS "acceptedAt"
       FROM platform.jobs
       WHERE property_id = $1::uuid AND ${CHANNEX_PRICE_SYNC_IN_FLIGHT_SQL}
       ORDER BY (status = 'running') DESC, created_at DESC
       LIMIT 1`,
      [propertyId],
    ),
  ]);

  const run = priceRun.rows[0];
  return {
    ...empty,
    channels,
    rooms,
    sync: {
      prices: {
        ...priceSync(prices.rows[0], connection.ariMappingMissing, now),
        run: run
          ? {
              status: run.status === "running" ? "running" : "queued",
              acceptedAt: iso(run.acceptedAt)!,
            }
          : null,
      },
      bookings: bookingSync(pulls.rows[0], latest.rows[0] ?? null, now),
    },
    problems: openChannelProblems(alerts, roomNames, connection.today),
  };
}

/** The hotel's today at `at` (a timestamptz placeholder), in its own time zone. Needs the alias `location`
 * (property_locations) in scope. */
const hotelTodaySql = (at: string) =>
  `(${at}::timestamptz AT TIME ZONE COALESCE(NULLIF(location.timezone, ''), 'UTC'))::date::text`;

/**
 * VAY-2744: the hotel's open channel problems, the same list on the Channel manager page, the PMS dashboard and
 * the bells. Empty unless Channex is connected. Problems with the closest stay come first.
 */
export async function readChannelProblems(
  pool: Pool,
  propertyId: string,
  now: Date = new Date(),
): Promise<ChannelManagerProblem[]> {
  const connection = (
    await pool.query<{ status: string; today: string }>(
      `SELECT connection.connection_status AS status, ${hotelTodaySql("$2")} AS today
       FROM pms.channel_connections connection
       LEFT JOIN hotel_catalog.property_locations location ON location.property_id = connection.property_id
       WHERE connection.property_id = $1::uuid AND connection.provider = 'channex'`,
      [propertyId, now.toISOString()],
    )
  ).rows[0];
  if (!connection || !CONNECTED.has(connection.status)) return [];
  // One after the other: the bell passes its own connection, which runs one query at a time.
  const alerts = await listOpenChannexAlerts(pool, propertyId, connection.today);
  if (alerts.length === 0) return [];
  const roomNames = await readRoomNames(pool, propertyId);
  return openChannelProblems(alerts, roomNames, connection.today);
}

/** Webhook alerts name Channex's room type; the hotel knows its own room. */
async function readRoomNames(pool: Pool, propertyId: string): Promise<Map<string, string>> {
  const result = await pool.query<{ externalRoomTypeId: string; name: string }>(
    `SELECT DISTINCT ON (mapping.external_room_type_id)
            mapping.external_room_type_id AS "externalRoomTypeId", room.name
     FROM pms.channel_room_type_mappings mapping
     JOIN pms.channel_connections connection
       ON connection.id = mapping.connection_id AND connection.property_id = mapping.property_id
      AND connection.provider = 'channex'
     JOIN pms.room_types room ON room.id = mapping.room_type_id AND room.property_id = mapping.property_id
     WHERE mapping.property_id = $1::uuid
     ORDER BY mapping.external_room_type_id, (mapping.status = 'active') DESC`,
    [propertyId],
  );
  return new Map(result.rows.map((row) => [row.externalRoomTypeId, row.name]));
}

/**
 * VAY-2744: a problem is open until it resolves, someone marks it as solved (an alert that happens again loses the
 * mark, see channexOperationalAlerts.ts), or its stay is over (the last day before the hotel's today). VAY-2749: a
 * booking that was never imported stays open after its stay. Closest stay
 * first; problems without dates last, oldest first. listOpenChannexAlerts already reads only these; this keeps the
 * rule and the order in one tested place.
 */
export function openChannelProblems(
  alerts: readonly ChannexAlert[],
  roomNames: ReadonlyMap<string, string>,
  today: string,
): ChannelManagerProblem[] {
  return alerts
    .filter(
      (alert) =>
        !alert.resolvedAt &&
        !isSolved(alert) &&
        (alert.eventType === "booking_not_imported" ||
          !(alert.impact.dateTo && alert.impact.dateTo < today)),
    )
    .map((alert): ChannelManagerProblem => {
      const impact = alert.impact;
      return {
        id: alert.id,
        eventType: alert.eventType,
        channel: impact.channel ?? null,
        roomTypeName:
          impact.roomTypeNames ??
          (impact.roomTypeId ? (roomNames.get(impact.roomTypeId) ?? null) : null),
        dateFrom: impact.dateFrom ?? null,
        dateTo: impact.dateTo ?? null,
        reference: impact.reference ?? null,
        errorType: impact.errorType ?? null,
        firstOccurredAt: iso(alert.firstOccurredAt)!,
        acknowledgedAt: iso(alert.acknowledgedAt),
        // VAY-2622: what the Retry import button needs.
        recoveryRound: alert.recoveryRound,
        recoveryRunning: alert.recovery.some(
          (job) => job.status === "pending" || job.status === "running",
        ),
      };
    })
    .sort(
      (a, b) =>
        (a.dateFrom ?? "9999").localeCompare(b.dateFrom ?? "9999") ||
        a.firstOccurredAt.localeCompare(b.firstOccurredAt) ||
        a.id.localeCompare(b.id),
    );
}

function isSolved(alert: Pick<ChannexAlert, "acknowledgedAt">): boolean {
  return alert.acknowledgedAt !== null;
}

/**
 * VAY-2705: the offer of `target` is switched off in the hotel's published prices (VAY-2285). The sync closes its
 * rate on every night (VAY-2698), whatever the rate's own sales state says. Needs the alias `target` in scope.
 */
export const OFFER_SWITCHED_OFF_SQL = `EXISTS (
  SELECT 1 FROM pms.pricing_v2_heads head
  JOIN pms.pricing_v2_rooms priced
    ON priced.property_id = head.property_id AND priced.revision = head.revision
   AND priced.room_type_id = target.room_type_id
  CROSS JOIN LATERAL jsonb_array_elements(priced.configuration -> 'offers') offer
  WHERE head.property_id = target.property_id
    AND offer ->> 'id' = target.offer_id AND offer ->> 'sale' = 'not_sold')`;

/**
 * VAY-2711: the offer of `target`, or its whole room, isn't in the hotel's current published prices: deleted, or an
 * extra like breakfast switched off. The sync closes its rate on every night (`selection_unavailable`). False before
 * the first publication, when the sync sends nothing. Needs the alias `target` in scope.
 */
export const OFFER_REMOVED_SQL = `EXISTS (
  SELECT 1 FROM pms.pricing_v2_heads head
  WHERE head.property_id = target.property_id
    AND EXISTS (SELECT 1 FROM pms.pricing_v2_rooms published
      WHERE published.property_id = head.property_id AND published.revision = head.revision)
    AND NOT EXISTS (SELECT 1 FROM pms.pricing_v2_rooms priced
      CROSS JOIN LATERAL jsonb_array_elements(priced.configuration -> 'offers') offer
      WHERE priced.property_id = head.property_id AND priced.revision = head.revision
        AND priced.room_type_id = target.room_type_id AND offer ->> 'id' = target.offer_id))`;

/**
 * VAY-2711: what the price sync last sent Channex closes the rate on every night of the next 12 months, as for a live
 * offer whose meals, guests or currency changed (VAY-2694, VAY-2696, VAY-2675). Each night goes by its newest send,
 * picked as the sync picks it (`readLastSent`: released, or settled as confirmed or unverified), and counts as closed
 * only when Channex confirmed that send and it closes the night. A night without one, an unconfirmed or released
 * newest send, or a newer first upload of the rate leaves it unknown, so the page never claims a closure that wasn't
 * sent (nights handed over from the old system, a hotel without price sync). Needs `rate` and `upload` in scope.
 */
const CLOSED_BY_SYNC_SQL = `NOT EXISTS (
  SELECT 1 FROM generate_series(0, 364) night(ahead)
  LEFT JOIN LATERAL (
    SELECT sent.value, sent.delivered_at,
           delivery.state = 'reconciled'
             AND delivery.reconciliation_evidence ->> 'completionBasis' = 'finished_task_fifo' AS confirmed
    FROM pms.channex_offer_ari_delivery_dates sent
    JOIN pms.channex_offer_ari_deliveries delivery ON delivery.id = sent.delivery_id
    WHERE sent.binding_generation = rate.binding_generation
      AND sent.external_property_id = rate.external_property_id
      AND sent.external_rate_plan_id = rate.external_rate_plan_id
      AND sent.service_date = rate.today + night.ahead
      AND (delivery.state = 'released' OR (delivery.state = 'reconciled'
        AND delivery.reconciliation_evidence ->> 'completionBasis' IN ('finished_task_fifo', 'unverified')))
    ORDER BY sent.delivered_at DESC LIMIT 1) last ON true
  WHERE last.value IS NULL OR NOT last.confirmed
     OR last.value -> 'stop_sell' IS DISTINCT FROM 'true'::jsonb
     OR last.delivered_at <= upload.newest)`;

async function readRooms(pool: Pool, propertyId: string, now: string) {
  // The same offer the ARI sync sends: an active version on the current binding, for an active, open room.
  const result = await pool.query<{
    targetId: string;
    roomTypeId: string;
    roomTypeName: string;
    mealPlan: string | null;
    maxGuests: number | null;
    salesOpen: boolean;
    switchedOff: boolean;
    removed: boolean;
    hasOpenNight: boolean;
    closedBySync: boolean;
  }>(
    `WITH rate AS (
       SELECT target.id::text AS "targetId", target.room_type_id::text AS "roomTypeId",
              room.name AS "roomTypeName", version.configuration ->> 'meal_type' AS "mealPlan",
              (SELECT max((option ->> 'occupancy')::int)
                 FROM jsonb_array_elements(
                   CASE WHEN jsonb_typeof(version.configuration -> 'options') = 'array'
                        THEN version.configuration -> 'options' ELSE '[]'::jsonb END) option
                WHERE jsonb_typeof(option -> 'occupancy') = 'number') AS "maxGuests",
              target.sales_state = 'open' AS "salesOpen",
              ${OFFER_SWITCHED_OFF_SQL} AS "switchedOff",
              ${OFFER_REMOVED_SQL} AS "removed",
              EXISTS (
                SELECT 1 FROM pms.inventory_days inventory
                WHERE inventory.property_id = target.property_id
                  AND inventory.room_type_id = target.room_type_id
                  AND inventory.status <> 'closed'
                  AND inventory.stay_date >= hotel.today
                  AND inventory.stay_date < hotel.today + 365
              ) AS "hasOpenNight",
              version.binding_generation, version.external_property_id, version.external_rate_plan_id,
              hotel.today, room.sort_order, room.name AS room_name, target.offer_id
       FROM pms.channex_offer_targets target
       JOIN pms.channel_connections connection
         ON connection.id = target.connection_id AND connection.property_id = target.property_id
        AND connection.provider = 'channex'
       JOIN pms.channex_offer_target_versions version
         ON version.target_id = target.id AND version.version = target.active_version
        AND version.binding_generation = connection.binding_generation
        AND version.external_property_id = connection.external_property_id
       JOIN pms.room_types room
         ON room.id = target.room_type_id AND room.property_id = target.property_id AND room.active
       LEFT JOIN hotel_catalog.property_locations location ON location.property_id = target.property_id
       CROSS JOIN LATERAL (
         SELECT ($2::timestamptz AT TIME ZONE COALESCE(location.timezone, 'UTC'))::date AS today) hotel
       WHERE target.property_id = $1::uuid
         AND NOT EXISTS (SELECT 1 FROM pms.room_type_closures closure
           WHERE closure.property_id = room.property_id AND closure.room_type_id = room.id)
     ),
     -- Each rate's newest first upload (VAY-2108), which a closing send must be newer than: one read for the page.
     upload AS (
       SELECT initial.binding_generation, initial.external_property_id, initial.external_rate_plan_id,
              max(initial.created_at) AS newest
       FROM pms.channex_offer_ari_attempts initial
       JOIN rate USING (binding_generation, external_property_id, external_rate_plan_id)
       GROUP BY 1, 2, 3
     )
     SELECT rate."targetId", rate."roomTypeId", rate."roomTypeName", rate."mealPlan", rate."maxGuests",
            rate."salesOpen", rate."switchedOff", rate."removed", rate."hasOpenNight",
            -- Only asked of a rate that would sell otherwise.
            CASE WHEN rate."salesOpen" AND NOT rate."switchedOff" AND NOT rate."removed" AND rate."hasOpenNight"
              THEN ${CLOSED_BY_SYNC_SQL} ELSE false END AS "closedBySync"
     FROM rate
     LEFT JOIN upload USING (binding_generation, external_property_id, external_rate_plan_id)
     ORDER BY rate.sort_order, rate.room_name, rate.offer_id`,
    [propertyId, now],
  );
  return result.rows.map(
    (row): ChannelManagerRoom => ({
      targetId: row.targetId,
      roomTypeId: row.roomTypeId,
      roomTypeName: row.roomTypeName,
      mealPlan: row.mealPlan,
      maxGuests: row.maxGuests,
      // VAY-2705, VAY-2711: switched off or removed in Rooms & Rates, or closed by the sync, the rate is closed
      // whatever its sales state says. Sales vayada hasn't opened come first: turning the rate on doesn't sell it then.
      selling:
        row.salesOpen && !row.switchedOff && !row.removed && row.hasOpenNight && !row.closedBySync,
      notSellingReason: !row.salesOpen
        ? "sales_closed"
        : row.switchedOff
          ? "switched_off"
          : row.removed
            ? "offer_removed"
            : !row.hasOpenNight
              ? "no_open_nights"
              : row.closedBySync
                ? "closed_by_sync"
                : null,
    }),
  );
}

// VAY-2432: the codes a sync ends with when Channex refused the update (a 4xx, or an answer with warnings).
const CHANNEX_REFUSED_SYNC_CODES = new Set(["provider_rejected", "invalid_payload"]);

function priceSync(
  row:
    | {
        status: string;
        lastSuccessAt: Date | string | null;
        retryAfter: Date | string | null;
        errorCode: string | null;
      }
    | undefined,
  mappingMissing: boolean,
  now: string,
): ChannelManagerSync["prices"] {
  const lastSuccessAt = iso(row?.lastSuccessAt ?? null);
  // A missing room or rate mapping stops future nights from syncing, whatever the last run said.
  if (mappingMissing) return { status: "failed", lastSuccessAt, retryAt: null };
  if (!row) return { status: "never", lastSuccessAt: null, retryAt: null };
  // A good run that left some rooms' offers behind marks the status degraded (VAY-2108 D3).
  if (row.status === "degraded" && row.errorCode === "offer_targets_skipped")
    return { status: "partial", lastSuccessAt, retryAt: null };
  if (row.status === "failed" || row.status === "degraded") {
    const retryAt = iso(row.retryAfter);
    if (retryAt && retryAt > now) return { status: "retrying", lastSuccessAt, retryAt };
    return row.errorCode && CHANNEX_REFUSED_SYNC_CODES.has(row.errorCode)
      ? { status: "failed", lastSuccessAt, retryAt: null, refused: true }
      : { status: "failed", lastSuccessAt, retryAt: null };
  }
  return { status: lastSuccessAt ? "ok" : "never", lastSuccessAt, retryAt: null };
}

function bookingSync(
  row: { lastCheckedAt: Date | string | null; lastFailedAt: Date | string | null } | undefined,
  latest: ChannelManagerSync["bookings"]["latest"],
  now: string,
): ChannelManagerSync["bookings"] {
  const lastCheckedAt = iso(row?.lastCheckedAt ?? null);
  const lastFailedAt = iso(row?.lastFailedAt ?? null);
  // Finished pull runs are kept two days (channexFeedPull.ts), so a pull that stopped longer ago reads "never".
  if (!lastCheckedAt && !lastFailedAt) return { status: "never", lastCheckedAt, latest };
  const fresh =
    lastCheckedAt !== null && Date.parse(now) - Date.parse(lastCheckedAt) < PULL_STALE_MS;
  const status = !fresh
    ? "failed"
    : lastFailedAt && lastFailedAt > lastCheckedAt!
      ? "retrying"
      : "ok";
  return { status, lastCheckedAt, latest };
}

function iso(value: Date | string | null): string | null {
  if (value === null) return null;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}
