import type { Pool } from "pg";
import { BOOKING_EMAIL_QUEUE, BOOKING_LIFECYCLE_EMAIL_JOB_TYPES } from "../jobs/bookingEmails.js";
import {
  createMonitoringAlert,
  createMonitoringAlertStore,
  type MonitoredResult,
  type MonitoringAlertStore,
} from "./monitoringAlert.js";
import { OFFER_REMOVED_SQL, OFFER_SWITCHED_OFF_SQL } from "./pmsChannelManagerView.js";
import { TEST_HOTEL_IDS } from "./pricingPublicationFreshness.js";

/**
 * VAY-2720: what reaches Channex and guests. Every 15 minutes, read-only, for the hotels the Channex worker serves
 * (an active claim and a connected connection, as the worker claims jobs), without our test hotels:
 * - sync_stuck: a full price sync has waited over an hour (queued and not picked up, or running and not finished).
 *   A sync that failed for good is the pricing check's `channex_failed`.
 * - send_stuck: a price send (ongoing or first upload) has had no answer for over an hour. It blocks every later
 *   send of that rate.
 * - nights_unconfirmed: nights of the next 12 months whose newest price send Channex hasn't confirmed for over an
 *   hour although a price sync finished after it: that sync should have sent them again (VAY-2702). A hotel with a
 *   send under way is left out of this kind for the run, and so is one whose sync skips offers (the pricing
 *   check's `channex_offers` reports that).
 * - emails_late: booking emails waiting over 30 minutes to be sent.
 * - emails_failed: each booking email that failed for good in the last 24 hours, once.
 * - drift_more / drift_fewer: the availability drift check (VAY-2623, every 15 minutes after the booking-feed pull)
 *   has an open alert: Channex shows more free rooms than the PMS (a room can sell twice) or fewer (sales lost)
 *   on nights still wrong at its next check. Read from its alerts only: this check makes no Channex call.
 * - offers_closed (VAY-2731): a hotel that has gone live has an active offer on its current connection that has been
 *   closed for sale for over an hour: moved to a new version (a rebind closes them all) or created and never opened.
 *   A hotel before go-live is left out, and so are offers the hotel removed or switched off.
 * - offer_create_stuck (VAY-2731): an offer's create in Channex is pending and its first create attempt is over an
 *   hour old. A create the sync never started is `sync_stuck` or the pricing check's `channex_offers`.
 * The laptop checks moved here (2026-12-29): the Inbox daily check (VAY-2605) and the after-release check:
 * - feed_stale: a served hotel whose booking-feed pulls run (every 5 minutes) has had no successful pull for over
 *   an hour. OTA bookings, changes and cancellations don't come in.
 * - jobs_failed: each Channex job (webhooks and management queues) that failed for good in the last 24 hours, once.
 *   Full price syncs are left out (the pricing check's `channex_failed`), and so are feed pulls (`feed_stale`).
 * - replies_late: staff messages to guests (OTA or email) waiting over an hour to be sent.
 * - replies_failed: each staff message to a guest held or failed in the last 7 days, once.
 * - self_serve_stuck: a self-serve channel going live, pausing, or running its go-live check for over an hour.
 */
export type DeliveryCheckKind =
  | "sync_stuck"
  | "send_stuck"
  | "nights_unconfirmed"
  | "emails_late"
  | "emails_failed"
  | "drift_more"
  | "drift_fewer"
  | "offers_closed"
  | "offer_create_stuck"
  | "feed_stale"
  | "jobs_failed"
  | "replies_late"
  | "replies_failed"
  | "self_serve_stuck";

export type DeliveryCheckResult = MonitoredResult &
  Readonly<{ kind: DeliveryCheckKind; count: number; since?: Date; first?: string }>;

export type DeliveryProblems = Readonly<{
  channexHotels: readonly string[];
  stuckSyncs: ReadonlyMap<string, { count: number; since: Date }>;
  sends: ReadonlyMap<string, { busy: boolean; stuck: number; since: Date | null }>;
  /** Hotels whose sync reports offers it skips: their unconfirmed nights are the pricing check's. */
  skipping: ReadonlySet<string>;
  unconfirmedNights: ReadonlyMap<string, number>;
  /** Open drift alerts per hotel and direction: nights, the first wrong night, and since when. */
  drift: ReadonlyMap<string, { nights: number; first: string | null; since: Date }>;
  /** Per hotel: offers closed for sale over an hour while the hotel sells, and creates stuck over an hour. */
  offers: ReadonlyMap<
    string,
    { closed: number; closedSince: Date | null; stuck: number; stuckSince: Date | null }
  >;
  lateEmails: { count: number; since?: Date };
  failedEmails: readonly { id: string; type: string; at: Date }[];
  /** Served hotels whose booking-feed pulls run, and whether one succeeded in the last hour. */
  feed: ReadonlyMap<string, { stale: boolean; lastPulled: Date | null }>;
  failedJobs: readonly { id: string; type: string; at: Date; hotel: string | null }[];
  lateReplies: { count: number; since?: Date };
  failedReplies: readonly {
    id: string;
    state: string;
    reason: string | null;
    at: Date;
    hotel: string;
  }[];
  /** Every self-serve channel; `stuck` when it has moved for over an hour without finishing. */
  selfServe: readonly {
    propertyId: string;
    hotel: string;
    ota: string;
    phase: string;
    stuck: boolean;
    since: Date;
  }[];
  names: ReadonlyMap<string, string>;
  /** Parts that couldn't be read this run: unknown, so left out rather than reported as fixed. */
  unread: Readonly<{
    sync: boolean;
    sends: boolean;
    nights: boolean;
    late: boolean;
    drift: boolean;
    offers: boolean;
    feed: boolean;
    jobs: boolean;
    replies: boolean;
    selfServe: boolean;
  }>;
}>;

const TEST_IDS = [...TEST_HOTEL_IDS];

/** The hotels the Channex worker serves: an active claim on a connected connection (its own claim condition). */
const SERVED_SQL = (property: string) => `EXISTS (SELECT 1 FROM pms.channel_binding_claims claim
    JOIN pms.channel_connections connection ON connection.property_id = claim.property_id
     AND connection.provider = claim.provider AND connection.external_property_id = claim.external_property_id
   WHERE claim.property_id = ${property} AND claim.provider = 'channex' AND claim.claim_state = 'active'
     AND connection.connection_status IN ('connected', 'degraded')
     AND NOT (connection.property_id::text = ANY($1::text[]))
     AND NOT (coalesce(connection.external_property_id, '') = ANY($1::text[])))`;

/** Columns of `platform.jobs`: a full price sync, as in VAY-2625's in-flight read. */
const PRICE_SYNC_SQL = (job: string) => `${job}.queue_name = 'pms.channex.management'
  AND ${job}.payload->>'operationType' = 'sync_ari'
  AND COALESCE(${job}.payload->'restrictionsOnly', 'false'::jsonb) = 'false'::jsonb
  AND NOT ${job}.payload ? 'recoveryAlertId'`;

const HOTELS_SQL = `SELECT DISTINCT property.id::text AS id, property.display_name AS name
    FROM hotel_catalog.properties property
   WHERE ${SERVED_SQL("property.id")}`;

const STUCK_SYNCS_SQL = `SELECT property_id::text AS "propertyId", count(*)::int AS count,
         min(CASE WHEN status = 'running' THEN locked_at ELSE run_after END) AS since
    FROM platform.jobs
   WHERE ${PRICE_SYNC_SQL("platform.jobs")}
     AND ((status = 'pending' AND run_after < now() - interval '1 hour')
       OR (status = 'running' AND locked_at < now() - interval '1 hour'))
     AND ${SERVED_SQL("platform.jobs.property_id")}
   GROUP BY property_id`;

/** Unanswered sends (both tables keep at most one per target). */
const SENDS_SQL = `SELECT target.property_id::text AS "propertyId",
         count(*) FILTER (WHERE send.created_at < now() - interval '1 hour')::int AS stuck,
         min(send.created_at) FILTER (WHERE send.created_at < now() - interval '1 hour') AS since
    FROM (SELECT target_id, created_at FROM pms.channex_offer_ari_deliveries WHERE state = 'unresolved'
          UNION ALL
          SELECT target_id, created_at FROM pms.channex_offer_ari_attempts WHERE state = 'unresolved') send
    JOIN pms.channex_offer_targets target ON target.id = send.target_id
   WHERE ${SERVED_SQL("target.property_id")}
   GROUP BY target.property_id`;

const SKIPPING_SQL = `SELECT DISTINCT status.property_id::text AS "propertyId"
    FROM pms.channel_sync_status status
   WHERE status.sync_domain = 'ari' AND status.status = 'degraded'
     AND status.last_error_code = 'offer_targets_skipped'
     AND ${SERVED_SQL("status.property_id")}`;

/** The rates the ongoing sync sends (as the Channel manager page reads them) and each night's newest settled send
 * (as `readLastSent` picks it among ongoing sends). Counted when that send isn't confirmed, is over an hour old,
 * a full price sync of the hotel finished after it, and no newer settled first upload of the rate covers it. A
 * hotel's local date needs a valid timezone (as the sync's scheduler checks); otherwise UTC. */
const UNCONFIRMED_NIGHTS_SQL = `WITH rate AS (
    SELECT target.property_id, version.binding_generation,
           version.external_property_id, version.external_rate_plan_id,
           (now() AT TIME ZONE CASE WHEN location.timezone IN (SELECT name FROM pg_timezone_names)
              THEN location.timezone ELSE 'UTC' END)::date AS today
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
     WHERE target.sales_state = 'open'
       AND ${SERVED_SQL("target.property_id")}
       AND NOT EXISTS (SELECT 1 FROM pms.room_type_closures closure
         WHERE closure.property_id = room.property_id AND closure.room_type_id = room.id)
  )
  SELECT rate.property_id::text AS "propertyId", count(*)::int AS nights
    FROM rate
   CROSS JOIN generate_series(0, 364) night(ahead)
    JOIN LATERAL (
      SELECT sent.delivered_at,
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
   WHERE NOT last.confirmed AND last.delivered_at < now() - interval '1 hour'
     AND EXISTS (SELECT 1 FROM platform.jobs sync
       WHERE sync.property_id = rate.property_id AND sync.status = 'succeeded'
         AND sync.finished_at > last.delivered_at
         AND ${PRICE_SYNC_SQL("sync")})
     AND NOT EXISTS (SELECT 1 FROM pms.channex_offer_ari_attempts initial
       WHERE initial.binding_generation = rate.binding_generation
         AND initial.external_property_id = rate.external_property_id
         AND initial.external_rate_plan_id = rate.external_rate_plan_id
         AND initial.created_at > last.delivered_at
         AND (initial.state = 'released' OR (initial.state = 'reconciled'
           AND initial.reconciliation_evidence ->> 'completionBasis' IN ('finished_task_fifo', 'unverified'))))
   GROUP BY 1`;

/** VAY-2731: per served hotel that has gone live (an offer on its connection was ever opened for sale), its active
 * offers on the current connection that are closed for sale over an hour, and offers whose create waits over an
 * hour. Offers the hotel removed or switched off are left out: the sync closes those on purpose. A closed offer's age
 * is when it closed or, never opened, when its rate was first created (no record of that: counted). A hotel paused
 * with close-sales emails once, too: it sells nothing on the OTAs. */
const OFFERS_SQL = `WITH current_offers AS (
    SELECT target.id, target.property_id, target.sales_state,
           coalesce(target.sales_state_changed_at,
             (SELECT min(attempt.created_at) FROM pms.channex_offer_create_attempts attempt
               WHERE attempt.target_id = target.id)) AS state_since
      FROM pms.channex_offer_targets target
      JOIN pms.channex_offer_target_versions version
        ON version.target_id = target.id AND version.version = target.active_version
      JOIN pms.channel_connections connection
        ON connection.id = target.connection_id AND connection.binding_generation = version.binding_generation
       AND connection.connection_status IN ('connected', 'degraded')
      JOIN pms.room_types room ON room.id = target.room_type_id AND room.active
     WHERE ${SERVED_SQL("target.property_id")}
       AND NOT ${OFFER_REMOVED_SQL} AND NOT ${OFFER_SWITCHED_OFF_SQL}),
  closed AS (
    SELECT offer.property_id, count(*)::int AS closed, min(offer.state_since) AS closed_since
      FROM current_offers offer
     WHERE offer.sales_state = 'closed'
       AND (offer.state_since IS NULL OR offer.state_since < now() - interval '1 hour')
       AND EXISTS (SELECT 1 FROM pms.channex_offer_targets opened
         WHERE opened.property_id = offer.property_id AND opened.sales_state_changed_at IS NOT NULL)
     GROUP BY 1),
  stuck AS (
    SELECT target.property_id, count(*)::int AS stuck, min(attempt.created_at) AS stuck_since
      FROM pms.channex_offer_target_intents intent
      JOIN pms.channex_offer_targets target ON target.id = intent.target_id
      JOIN LATERAL (SELECT min(a.created_at) AS created_at FROM pms.channex_offer_create_attempts a
                     WHERE a.intent_id = intent.id) attempt ON attempt.created_at < now() - interval '1 hour'
     WHERE intent.status = 'pending' AND ${SERVED_SQL("target.property_id")}
     GROUP BY 1)
SELECT coalesce(closed.property_id, stuck.property_id)::text AS "propertyId",
       coalesce(closed.closed, 0) AS closed, closed.closed_since AS "closedSince",
       coalesce(stuck.stuck, 0) AS stuck, stuck.stuck_since AS "stuckSince"
  FROM closed FULL JOIN stuck ON stuck.property_id = closed.property_id`;

/** The drift check's open alerts (channexOperationalAlerts.ts), per served hotel and direction. */
const DRIFT_SQL = `SELECT alert.property_id::text AS "propertyId",
         CASE alert.impact->>'errorType' WHEN 'channex_shows_more' THEN 'more' ELSE 'fewer' END AS direction,
         sum(CASE WHEN jsonb_typeof(alert.impact->'nights') = 'number'
               THEN (alert.impact->>'nights')::int ELSE 0 END)::int AS nights,
         min(alert.impact->>'dateFrom') AS first, min(alert.first_occurred_at) AS since
    FROM pms.channel_operational_alerts alert
   WHERE alert.event_type = 'availability_drift' AND alert.resolved_at IS NULL
     AND alert.impact->>'errorType' IN ('channex_shows_more', 'channex_shows_fewer')
     AND ${SERVED_SQL("alert.property_id")}
   GROUP BY 1, 2`;

const LATE_EMAILS_SQL = `SELECT count(*)::int AS count,
         min(CASE WHEN status = 'running' THEN locked_at ELSE run_after END) AS since
    FROM platform.jobs
   WHERE queue_name = $1 AND job_type = ANY($2::text[])
     AND ((status = 'pending' AND run_after < now() - interval '30 minutes')
       OR (status = 'running' AND locked_at < now() - interval '30 minutes'))`;

const FAILED_EMAILS_SQL = `SELECT id::text AS id, job_type AS type, finished_at AS at
    FROM platform.jobs
   WHERE queue_name = $1 AND job_type = ANY($2::text[])
     AND status = 'dead_lettered' AND finished_at > now() - interval '24 hours'
   ORDER BY finished_at`;

/** Served hotels with booking-feed pull jobs on a connected connection (as the pull loop picks them; it prunes its
 * own rows after 2 days, so a stopped loop still shows). Stale: no pull succeeded in the last hour, the first pull
 * job is over an hour old (a hotel just handed over isn't stale yet), and the loop still queues pulls for the hotel
 * (one created in the last 15 minutes) or queues none for any hotel (the loop itself stopped). A hotel the target
 * stopped pulling on purpose (off its owned list) has neither and isn't stale. */
const FEED_SQL = `WITH loop AS (
    SELECT EXISTS (SELECT 1 FROM platform.jobs recent
      WHERE recent.queue_name = 'pms.channex.webhooks' AND recent.job_type = 'channex.pull-booking-feed'
        AND recent.created_at > now() - interval '15 minutes') AS queues)
  SELECT pull.property_id::text AS "propertyId",
         NOT coalesce(bool_or(pull.status = 'succeeded' AND pull.finished_at > now() - interval '1 hour'), false)
           AND min(pull.created_at) < now() - interval '1 hour'
           AND (bool_or(pull.created_at > now() - interval '15 minutes') OR NOT (SELECT queues FROM loop)) AS stale,
         max(pull.finished_at) FILTER (WHERE pull.status = 'succeeded') AS "lastPulled"
    FROM platform.jobs pull
   WHERE pull.queue_name = 'pms.channex.webhooks' AND pull.job_type = 'channex.pull-booking-feed'
     AND ${SERVED_SQL("pull.property_id")}
     AND EXISTS (SELECT 1 FROM pms.channel_connections pulled
       WHERE pulled.property_id = pull.property_id AND pulled.provider = 'channex'
         AND pulled.connection_status = 'connected')
   GROUP BY pull.property_id`;

/** Channex jobs failed for good in the last 24 hours, without full price syncs and feed pulls (reported by their own
 * kinds) and without test hotels. A job with no hotel (some webhook ingests) counts too. */
const FAILED_JOBS_SQL = `SELECT job.id::text AS id, job.job_type AS type, job.finished_at AS at,
         (SELECT hotel.display_name FROM hotel_catalog.properties hotel
           WHERE hotel.id::text = coalesce(job.property_id::text, job.payload->>'propertyId')) AS name,
         coalesce(job.property_id::text, job.payload->>'propertyId') AS "propertyId"
    FROM platform.jobs job
   WHERE job.queue_name IN ('pms.channex.webhooks', 'pms.channex.management')
     AND job.status = 'dead_lettered' AND job.finished_at > now() - interval '24 hours'
     AND job.job_type <> 'channex.pull-booking-feed'
     AND NOT coalesce((${PRICE_SYNC_SQL("job")}), false)
     AND NOT (coalesce(job.property_id::text, job.payload->>'propertyId', '') = ANY($1::text[]))
     AND NOT (lower(coalesce(job.payload->>'providerPropertyId', '')) = ANY($1::text[]))
   ORDER BY job.finished_at`;

/** Staff messages to guests (OTA or email) still waiting to be sent an hour after they were written. The delivery
 * worker tries 5 times within minutes, so this is a stopped worker or a stuck job. */
const LATE_REPLIES_SQL = `SELECT count(*)::int AS count, min(message.received_at) AS since
    FROM pms.messages message
   WHERE message.direction = 'outbound' AND message.delivery_state IN ('queued', 'retrying')
     AND message.received_at < now() - interval '1 hour'
     AND NOT (message.property_id::text = ANY($1::text[]))`;

/** Staff messages to guests held or failed (pmsInboxDelivery.ts), written in the last 7 days. */
const FAILED_REPLIES_SQL = `SELECT message.id::text AS id, message.delivery_state AS state,
         message.delivery_reason_code AS reason, message.received_at AS at,
         message.property_id::text AS "propertyId", hotel.display_name AS name
    FROM pms.messages message
    LEFT JOIN hotel_catalog.properties hotel ON hotel.id = message.property_id
   WHERE message.direction = 'outbound' AND message.delivery_state IN ('held', 'failed')
     AND message.received_at > now() - interval '7 days'
     AND NOT (message.property_id::text = ANY($1::text[]))
   ORDER BY message.received_at`;

/** Every self-serve channel without a problem (selfServe.ts phases). Going live, pausing and the go-live check run by
 * themselves. A channel with a problem waits for the hotel's Retry and has its own email (a stopped pause): left out,
 * so it neither alarms nor reads as fixed. Connecting waits for Airbnb's sign-in: never stuck. */
const SELF_SERVE_SQL = `SELECT channel.property_id::text AS "propertyId", channel.ota, channel.phase,
         channel.phase IN ('going_live', 'pausing', 'checking')
           AND channel.phase_started_at < now() - interval '1 hour' AS stuck,
         channel.phase_started_at AS since, hotel.display_name AS name
    FROM pms.channex_self_serve_channels channel
    LEFT JOIN hotel_catalog.properties hotel ON hotel.id = channel.property_id
   WHERE channel.problem IS NULL AND NOT (channel.property_id::text = ANY($1::text[]))
   ORDER BY channel.property_id, channel.ota`;

/** Each read in its own bounded read-only transaction, the booking-email ones first, so a failing Channex read
 * can't hide them; a failed Channex read leaves that part out of the run (logged by the caller). */
export async function readDeliveryProblems(
  pool: Pool,
  onReadError?: (part: string, error: unknown) => void,
): Promise<DeliveryProblems> {
  const read = async <T extends Record<string, unknown>>(
    part: string,
    sql: string,
    params: unknown[],
  ): Promise<T[] | undefined> => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN READ ONLY");
      await client.query("SET LOCAL statement_timeout = '20s'");
      const { rows } = await client.query<T>(sql, params);
      await client.query("COMMIT");
      return rows;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      onReadError?.(part, error);
      return undefined;
    } finally {
      client.release();
    }
  };
  const emailParams = [BOOKING_EMAIL_QUEUE, BOOKING_LIFECYCLE_EMAIL_JOB_TYPES];
  const late = await read<{ count: number; since: Date | null }>(
    "emails_late",
    LATE_EMAILS_SQL,
    emailParams,
  );
  const failed = await read<{ id: string; type: string; at: Date }>(
    "emails_failed",
    FAILED_EMAILS_SQL,
    emailParams,
  );
  const lateReplies = await read<{ count: number; since: Date | null }>(
    "replies_late",
    LATE_REPLIES_SQL,
    [TEST_IDS],
  );
  const failedReplies = await read<{
    id: string;
    state: string;
    reason: string | null;
    at: Date;
    propertyId: string;
    name: string | null;
  }>("replies_failed", FAILED_REPLIES_SQL, [TEST_IDS]);
  const failedJobs = await read<{
    id: string;
    type: string;
    at: Date;
    propertyId: string | null;
    name: string | null;
  }>("jobs_failed", FAILED_JOBS_SQL, [TEST_IDS]);
  const selfServe = await read<{
    propertyId: string;
    ota: string;
    phase: string;
    stuck: boolean;
    since: Date;
    name: string | null;
  }>("self_serve_stuck", SELF_SERVE_SQL, [TEST_IDS]);
  const hotels = await read<{ id: string; name: string | null }>("hotels", HOTELS_SQL, [TEST_IDS]);
  const stuck = hotels
    ? await read<{ propertyId: string; count: number; since: Date }>(
        "sync_stuck",
        STUCK_SYNCS_SQL,
        [TEST_IDS],
      )
    : undefined;
  const sends = hotels
    ? await read<{ propertyId: string; stuck: number; since: Date | null }>(
        "send_stuck",
        SENDS_SQL,
        [TEST_IDS],
      )
    : undefined;
  const skipping = hotels
    ? await read<{ propertyId: string }>("skipping", SKIPPING_SQL, [TEST_IDS])
    : undefined;
  const nights =
    hotels && sends && skipping
      ? await read<{ propertyId: string; nights: number }>(
          "nights_unconfirmed",
          UNCONFIRMED_NIGHTS_SQL,
          [TEST_IDS],
        )
      : undefined;
  const drift = hotels
    ? await read<{
        propertyId: string;
        direction: "more" | "fewer";
        nights: number;
        first: string | null;
        since: Date;
      }>("drift", DRIFT_SQL, [TEST_IDS])
    : undefined;
  const offers = hotels
    ? await read<{
        propertyId: string;
        closed: number;
        closedSince: Date | null;
        stuck: number;
        stuckSince: Date | null;
      }>("offers", OFFERS_SQL, [TEST_IDS])
    : undefined;
  const feed = hotels
    ? await read<{ propertyId: string; stale: boolean; lastPulled: Date | null }>(
        "feed_stale",
        FEED_SQL,
        [TEST_IDS],
      )
    : undefined;
  const label = (name: string | null, id: string | null) =>
    id ? `${name ?? "Hotel"} (${id})` : "No hotel";
  return {
    channexHotels: hotels?.map((row) => row.id) ?? [],
    names: new Map(hotels?.flatMap((row) => (row.name ? [[row.id, row.name] as const] : [])) ?? []),
    stuckSyncs: new Map(
      stuck?.map((row) => [row.propertyId, { count: row.count, since: row.since }]),
    ),
    sends: new Map(
      sends?.map((row) => [row.propertyId, { busy: true, stuck: row.stuck, since: row.since }]),
    ),
    skipping: new Set(skipping?.map((row) => row.propertyId)),
    unconfirmedNights: new Map(nights?.map((row) => [row.propertyId, row.nights])),
    drift: new Map(
      drift?.map((row) => [
        `${row.propertyId}:${row.direction}`,
        { nights: row.nights, first: row.first, since: row.since },
      ]),
    ),
    lateEmails: { count: late?.[0]?.count ?? 0, since: late?.[0]?.since ?? undefined },
    failedEmails: failed ?? [],
    feed: new Map(
      feed?.map((row) => [row.propertyId, { stale: row.stale, lastPulled: row.lastPulled }]),
    ),
    failedJobs:
      failedJobs?.map((row) => ({
        id: row.id,
        type: row.type,
        at: row.at,
        hotel: row.propertyId ? label(row.name, row.propertyId) : null,
      })) ?? [],
    lateReplies: {
      count: lateReplies?.[0]?.count ?? 0,
      since: lateReplies?.[0]?.since ?? undefined,
    },
    failedReplies:
      failedReplies?.map((row) => ({
        id: row.id,
        state: row.state,
        reason: row.reason,
        at: row.at,
        hotel: label(row.name, row.propertyId),
      })) ?? [],
    selfServe:
      selfServe?.map((row) => ({
        propertyId: row.propertyId,
        hotel: label(row.name, row.propertyId),
        ota: row.ota,
        phase: row.phase,
        stuck: row.stuck,
        since: row.since,
      })) ?? [],
    offers: new Map(
      offers?.map((row) => [
        row.propertyId,
        {
          closed: row.closed,
          closedSince: row.closedSince,
          stuck: row.stuck,
          stuckSince: row.stuckSince,
        },
      ]),
    ),
    unread: {
      sync: !stuck,
      sends: !sends,
      nights: !nights,
      late: !late,
      drift: !drift,
      offers: !offers,
      feed: !feed,
      jobs: !failedJobs,
      replies: !lateReplies,
      selfServe: !selfServe,
    },
  };
}

/** One entry per served hotel and kind, plus the booking-email entries; fine ones included, so a fix is seen.
 * A kind that couldn't be read this run, or can't be judged (a send under way), is left out: no email either way. */
export function deliveryCheckResults(problems: DeliveryProblems): DeliveryCheckResult[] {
  const unread = problems.unread;
  const results: DeliveryCheckResult[] = [];
  for (const id of [...problems.channexHotels].sort()) {
    const name = `${problems.names.get(id) ?? "Hotel"} (${id})`;
    if (!unread.sync) {
      const stuck = problems.stuckSyncs.get(id);
      results.push({
        key: `${id}:sync_stuck`,
        name,
        kind: "sync_stuck",
        ok: !stuck,
        count: stuck?.count ?? 0,
        since: stuck?.since,
      });
    }
    const send = problems.sends.get(id);
    if (!unread.sends) {
      results.push({
        key: `${id}:send_stuck`,
        name,
        kind: "send_stuck",
        ok: !send?.stuck,
        count: send?.stuck ?? 0,
        since: send?.since ?? undefined,
      });
    }
    if (!unread.nights && !send?.busy && !problems.skipping.has(id)) {
      const nights = problems.unconfirmedNights.get(id) ?? 0;
      results.push({
        key: `${id}:nights_unconfirmed`,
        name,
        kind: "nights_unconfirmed",
        ok: nights === 0,
        count: nights,
      });
    }
    if (!unread.offers) {
      const offer = problems.offers.get(id);
      results.push(
        {
          key: `${id}:offers_closed`,
          name,
          kind: "offers_closed",
          ok: !offer?.closed,
          count: offer?.closed ?? 0,
          since: offer?.closedSince ?? undefined,
        },
        {
          key: `${id}:offer_create_stuck`,
          name,
          kind: "offer_create_stuck",
          ok: !offer?.stuck,
          count: offer?.stuck ?? 0,
          since: offer?.stuckSince ?? undefined,
        },
      );
    }
    const pulls = problems.feed.get(id);
    if (!unread.feed && pulls) {
      results.push({
        key: `${id}:feed_stale`,
        name,
        kind: "feed_stale",
        ok: !pulls.stale,
        count: pulls.stale ? 1 : 0,
        since: pulls.lastPulled ?? undefined,
      });
    }
    if (!unread.drift) {
      for (const direction of ["more", "fewer"] as const) {
        const open = problems.drift.get(`${id}:${direction}`);
        results.push({
          key: `${id}:drift_${direction}`,
          name,
          kind: `drift_${direction}`,
          ok: !open,
          count: open?.nights ?? 0,
          since: open?.since,
          first: open?.first ?? undefined,
        });
      }
    }
  }
  if (!unread.late) {
    results.push({
      key: "booking_emails:late",
      name: "Booking emails",
      kind: "emails_late",
      ok: problems.lateEmails.count === 0,
      count: problems.lateEmails.count,
      since: problems.lateEmails.since,
    });
  }
  // One entry per failed email while it is in the 24-hour window: each one emails once, and none sends "fixed".
  for (const email of problems.failedEmails) {
    results.push({
      key: `booking_email:${email.id}:failed`,
      name: `Booking email ${email.type} (job ${email.id})`,
      kind: "emails_failed",
      ok: false,
      count: 1,
      since: email.at,
    });
  }
  for (const job of problems.failedJobs) {
    results.push({
      key: `channex_job:${job.id}:failed`,
      name: `${job.hotel ?? "No hotel"}: Channex job ${job.type} (job ${job.id})`,
      kind: "jobs_failed",
      ok: false,
      count: 1,
      since: job.at,
    });
  }
  if (!unread.replies) {
    results.push({
      key: "inbox_replies:late",
      name: "Inbox replies",
      kind: "replies_late",
      ok: problems.lateReplies.count === 0,
      count: problems.lateReplies.count,
      since: problems.lateReplies.since,
    });
  }
  for (const reply of problems.failedReplies) {
    results.push({
      key: `inbox_reply:${reply.id}`,
      name: `${reply.hotel}: Inbox reply (message ${reply.id})`,
      kind: "replies_failed",
      ok: false,
      count: 1,
      since: reply.at,
      first: `${reply.state}${reply.reason ? `, ${reply.reason}` : ""}`,
    });
  }
  if (!unread.selfServe) {
    for (const channel of problems.selfServe) {
      results.push({
        key: `self_serve:${channel.propertyId}:${channel.ota}`,
        name: `${channel.hotel} ${channel.ota === "airbnb" ? "Airbnb" : "Booking.com"}`,
        kind: "self_serve_stuck",
        ok: !channel.stuck,
        count: channel.stuck ? 1 : 0,
        since: channel.since,
        first: channel.phase,
      });
    }
  }
  return results;
}

export const createDeliveryCheckAlertStore = (pool: Pick<Pool, "query">) =>
  createMonitoringAlertStore(pool, { check: "delivery_check", resourceType: "delivery_check" });

const utc = (at: Date | undefined) =>
  at ? ` (oldest since ${at.toISOString().slice(0, 16)}Z)` : "";

function problemText(result: DeliveryCheckResult): string {
  switch (result.kind) {
    case "sync_stuck":
      return `${result.name}: ${result.count} price sync(s) waiting over an hour for the Channex worker${utc(result.since)}. Check that the Channex management worker is running and its log.`;
    case "send_stuck":
      return `${result.name}: ${result.count} price send(s) to Channex without an answer for over an hour${utc(result.since)}. No later price of that rate goes out until it is settled.`;
    case "nights_unconfirmed":
      return `${result.name}: ${result.count} night(s) whose newest price send Channex hasn't confirmed for over an hour, although a price sync ran after it. Check the Channel manager page and the worker log.`;
    case "emails_late":
      return `${result.name}: ${result.count} waiting over 30 minutes to be sent${utc(result.since)}. Check next-api's email delivery and Resend.`;
    case "offers_closed":
      return `${result.name}: ${result.count} offer(s) closed for sale in Channex for over an hour${utc(result.since)}, although the hotel has gone live. Guests can't book them on the OTAs connected in Channex. The Channel manager page shows each offer's state; see the delivery check runbook to open it.`;
    case "offer_create_stuck":
      return `${result.name}: ${result.count} offer(s) whose rate creation in Channex has waited over an hour${utc(result.since)}. The offer isn't sold until it's created. Check the Channex worker log for that offer's create.`;
    case "drift_more":
      return `${result.name}: Channex shows MORE free rooms than the PMS on ${result.count} night(s) from ${result.first}, still wrong at the drift check's next look${utc(result.since)}. A room can sell twice. The Channel manager page shows the alert.`;
    case "drift_fewer":
      return `${result.name}: Channex shows fewer free rooms than the PMS on ${result.count} night(s) from ${result.first}, still wrong at the drift check's next look${utc(result.since)}. Sales are lost, or an OTA booking hasn't come in yet.`;
    case "emails_failed":
      return `${result.name}: failed for good at ${result.since?.toISOString().slice(0, 16)}Z (platform.jobs, status dead_lettered). The guest or hotel didn't get it.`;
    case "feed_stale":
      return `${result.name}: no booking-feed pull from Channex has succeeded for over an hour (last ${result.since ? `${result.since.toISOString().slice(0, 16)}Z` : "never"}). OTA bookings, changes and cancellations don't come in. Check the Channex worker log.`;
    case "jobs_failed":
      return `${result.name}: failed for good at ${result.since?.toISOString().slice(0, 16)}Z (platform.jobs, status dead_lettered). platform.job_attempts of that job has the error.`;
    case "replies_late":
      return `${result.name}: ${result.count} staff message(s) to guests waiting over an hour to be sent${utc(result.since)}. Check next-api's Inbox delivery worker.`;
    case "replies_failed":
      return `${result.name}: ${result.first} (written ${result.since?.toISOString().slice(0, 16)}Z). The guest didn't get it: the Inbox shows it to staff; tell the hotel if they haven't seen it.`;
    case "self_serve_stuck":
      return `${result.name}: the self-serve channel has been ${result.first} for over an hour${utc(result.since)}. Check the Channex worker log for the channel's step job.`;
  }
}

const FIXED_TEXT: Record<DeliveryCheckKind, string> = {
  sync_stuck: "no price sync waits over an hour any more",
  send_stuck: "every price send has its answer",
  nights_unconfirmed: "Channex confirmed the newest send of every night",
  emails_late: "no booking email waits over 30 minutes any more",
  emails_failed: "",
  drift_more: "Channex no longer shows more free rooms than the PMS",
  drift_fewer: "Channex no longer shows fewer free rooms than the PMS",
  offers_closed: "every offer is open for sale again",
  offer_create_stuck: "no offer waits to be created any more",
  feed_stale: "booking-feed pulls succeed again",
  jobs_failed: "",
  replies_late: "no staff message to a guest waits over an hour any more",
  replies_failed: "",
  self_serve_stuck: "the self-serve channel finished its step",
};

/** Emails the database alarms' address once when a problem starts and once when it's fixed, per hotel and kind. */
export function createDeliveryCheckAlert(options: {
  to: string;
  delivery: Parameters<typeof createMonitoringAlert>[0]["delivery"];
  store: MonitoringAlertStore;
  now?: () => Date;
}) {
  return createMonitoringAlert<DeliveryCheckResult>({
    check: "delivery_check",
    to: options.to,
    delivery: options.delivery,
    store: options.store,
    breakAfter: 1,
    outOf: 1,
    fixAfter: 1,
    now: options.now,
    render: ({ broken, fixed }) => {
      const subject =
        broken.length > 0
          ? `Vayada: ${broken.length} delivery problem(s)${fixed.length > 0 ? `, ${fixed.length} fixed` : ""}`
          : `Vayada: ${fixed.length} delivery problem(s) fixed`;
      const lines: string[] = [];
      if (broken.length > 0) {
        lines.push("Started:", ...broken.map((result) => `- ${problemText(result)}`), "");
      }
      if (fixed.length > 0) {
        lines.push(
          "Fixed:",
          ...fixed.map((result) => `- ${result.name}: ${FIXED_TEXT[result.kind]}.`),
          "",
        );
      }
      lines.push(
        "Checked every 15 minutes by next-api (VAY-2720). Runbook: engineering/delivery-check-runbook.md",
      );
      return { subject, text: lines.join("\n") };
    },
  });
}
