/**
 * VAY-2658 (self-serve part 4): whether every upcoming booking of a channel is in the PMS. Reads only.
 *
 * Channex answers the import (`load_future_reservations`, Booking.com) once it has fetched them all, so from then
 * on they are in the hotel's booking feed until we acknowledge them. A pull reads the feed page by page, and a
 * booking acknowledged meanwhile moves the later ones up a place, so a pull can miss one even when it read every page.
 * So they are all here when a pull that was queued after that answer read the whole feed while nothing of the hotel
 * was on its way: every booking job was finished before it, and none came after it.
 *
 * A booking that didn't make it has an open alert, the same card the Channel manager shows; one whose alert couldn't
 * be written is named from its job. It may be older than this import: its room could be sold again all the same.
 */
import type { ChannelManagerOta, SelfServeBookingNotPlaced } from "@vayada/domain-pms-channex";
import type pg from "pg";

type Db = Pick<pg.Pool | pg.PoolClient, "query">;

const QUEUE = "pms.channex.webhooks";
/** The OTA's name as Channex writes it on a booking, without its punctuation. */
const OTA_NAMES: Record<ChannelManagerOta, string> = {
  booking_com: "bookingcom",
  airbnb: "airbnb",
};

export type SelfServeBookingsFound =
  | Readonly<{ kind: "waiting"; for: "feed_pull" | "booking_jobs" }>
  | Readonly<{ kind: "done"; imported: number; notPlaced: readonly SelfServeBookingNotPlaced[] }>;

type NotImported = Readonly<{
  alertId: string | null;
  channel: string | null;
  reference: string | null;
  checkIn: string | null;
  checkOut: string | null;
  error: string | null;
}>;

export async function readSelfServeBookings(
  db: Db,
  input: Readonly<{
    propertyId: string;
    ota: ChannelManagerOta;
    /** When we asked Channex for the import, and when it answered. */
    askedAt: Date;
    loadedAt: Date;
    /** The hotel's date: a stay that's over blocks nothing. */
    today: string;
  }>,
): Promise<SelfServeBookingsFound> {
  const { propertyId, ota, askedAt, loadedAt, today } = input;
  const jobs = (
    await db.query<{ open: boolean; pulled: boolean; imported: number }>(
      `WITH booking AS (
         SELECT status, resource_id, created_at, finished_at FROM platform.jobs
          WHERE queue_name = $2 AND job_type IN ('channex.ingest-booking', 'channex.resync-bookings')
            AND (property_id = $1::uuid OR payload->>'propertyId' = $1::text))
       SELECT
         EXISTS (SELECT 1 FROM booking WHERE status IN ('pending', 'running')) AS open,
         EXISTS (SELECT 1 FROM platform.jobs pull
           WHERE pull.queue_name = $2 AND pull.job_type = 'channex.pull-booking-feed'
             AND pull.property_id = $1::uuid AND pull.status = 'succeeded' AND pull.created_at > $4
             AND pull.job_metadata->'truncated' = 'false'::jsonb
             AND NOT EXISTS (SELECT 1 FROM booking
               WHERE booking.created_at >= pull.created_at
                  -- A job's end comes from the app's clock, the rest from the database's: half a minute in between.
                  OR COALESCE(booking.finished_at, 'infinity')
                       >= pull.created_at - interval '30 seconds')) AS pulled,
         (SELECT count(DISTINCT resource_id)::int FROM booking
           WHERE status = 'succeeded' AND created_at > $3) AS imported`,
      [propertyId, QUEUE, askedAt, loadedAt],
    )
  ).rows[0]!;
  if (jobs.open) return { kind: "waiting", for: "booking_jobs" };
  if (!jobs.pulled) return { kind: "waiting", for: "feed_pull" };
  const missing = (
    await db.query<NotImported>(
      `WITH hotel AS (
         SELECT id, binding_generation, external_property_id FROM pms.channel_connections
          WHERE property_id = $1::uuid AND provider = 'channex'),
       alert AS (
         SELECT alert.id, alert.impact FROM pms.channel_operational_alerts alert
           JOIN hotel ON hotel.id = alert.connection_id
             AND hotel.binding_generation = alert.binding_generation
          WHERE alert.event_type = 'booking_not_imported' AND alert.resolved_at IS NULL),
       failed AS (
         SELECT DISTINCT ON (job.resource_id) job.resource_id,
                job.job_metadata->>'lastErrorCode' AS error, revision.booking
           FROM platform.jobs job
           CROSS JOIN LATERAL (SELECT
             COALESCE(NULLIF(job.payload#>'{rawPayload,payload,attributes}', 'null'::jsonb),
               job.payload#>'{rawPayload,payload}') AS booking,
             COALESCE(job.payload#>>'{rawPayload,payload,id}', job.payload->>'revision') AS id) revision
          WHERE job.queue_name = $2 AND job.job_type = 'channex.ingest-booking'
            AND (job.property_id = $1::uuid OR job.payload->>'propertyId' = $1::text)
            AND job.payload->>'providerPropertyId' = (SELECT external_property_id FROM hotel)
            AND job.status IN ('failed', 'dead_lettered')
            AND NOT EXISTS (SELECT 1 FROM platform.jobs later
              WHERE later.queue_name = job.queue_name AND later.job_type = job.job_type
                AND later.resource_id = job.resource_id AND later.status = 'succeeded'
                AND later.created_at > job.created_at)
            AND NOT EXISTS (SELECT 1 FROM alert WHERE alert.impact->>'bookingId' = job.resource_id)
            -- Only a booking we hold at this revision or a later one is in: an older one is a change that's missing
            -- (raiseChannexBookingAlert's rule).
            AND NOT EXISTS (SELECT 1 FROM hotel JOIN pms.channel_booking_mappings held
              ON held.connection_id = hotel.id
             WHERE held.external_booking_id = job.resource_id
               AND (held.external_revision_id = revision.id
                 OR held.mapping_metadata->>'providerInsertedAt' >= revision.booking->>'inserted_at'))
            AND NOT EXISTS (SELECT 1 FROM hotel JOIN pms.channel_booking_revision_tombstones gone
              ON gone.connection_id = hotel.id AND gone.binding_generation = hotel.binding_generation
             WHERE gone.external_booking_id = job.resource_id
               AND (gone.authoritative_revision_id = revision.id
                 -- As text: a revision can fail on a date that isn't one.
                 OR to_char(gone.inserted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US')
                      >= revision.booking->>'inserted_at'))
          ORDER BY job.resource_id, job.created_at DESC)
       SELECT id::text AS "alertId", impact->>'channel' AS channel,
              COALESCE(impact->>'reference', impact->>'bookingId') AS reference,
              impact->>'dateFrom' AS "checkIn", impact->>'dateTo' AS "checkOut",
              impact->>'errorType' AS error
         FROM alert
       UNION ALL
       SELECT NULL, booking->>'ota_name', COALESCE(booking->>'ota_reservation_code', resource_id),
              booking->>'arrival_date', booking->>'departure_date', error
         FROM failed
        ORDER BY 4 NULLS FIRST, 3`,
      [propertyId, QUEUE],
    )
  ).rows;
  return {
    kind: "done",
    imported: jobs.imported,
    notPlaced: missing
      // Without a departure or a channel name it may concern this channel, so it counts.
      .filter((booking) => booking.checkOut === null || booking.checkOut > today)
      .filter((booking) => {
        const name = (booking.channel ?? "").toLowerCase().replaceAll(/[^a-z]/g, "");
        return !Object.values(OTA_NAMES).some(
          (other) => other === name && other !== OTA_NAMES[ota],
        );
      })
      .map((booking) => ({
        alertId: booking.alertId,
        reference: booking.reference ?? "",
        checkIn: booking.checkIn ?? "",
        checkOut: booking.checkOut ?? "",
        reason: reasonOf(booking.error),
      })),
  };
}

/**
 * The open "not imported" alerts that a new go-live check imports again (the Channel manager's Retry import): on the
 * hotel's current connection, for this channel (or one whose channel isn't named), for a stay that isn't over by the
 * hotel's date, with a round left (each alert has 3). As the bookings step counts them.
 */
export async function readSelfServeUnplacedBookingAlerts(
  db: Db,
  propertyId: string,
  ota: ChannelManagerOta,
): Promise<{ id: string; round: number }[]> {
  const { rows } = await db.query<{ id: string; round: number; channel: string | null }>(
    `SELECT alert.id::text AS id, alert.recovery_round AS round, alert.impact->>'channel' AS channel
       FROM pms.channel_operational_alerts alert
       JOIN pms.channel_connections connection ON connection.id = alert.connection_id
        AND connection.binding_generation = alert.binding_generation AND connection.provider = 'channex'
       LEFT JOIN hotel_catalog.property_locations location ON location.property_id = alert.property_id
      WHERE alert.property_id = $1::uuid AND alert.event_type = 'booking_not_imported'
        AND alert.resolved_at IS NULL AND alert.recovery_round < 3
        AND (alert.impact->>'dateTo' IS NULL OR alert.impact->>'dateTo' >
          to_char((now() AT TIME ZONE COALESCE(location.timezone, 'UTC'))::date, 'YYYY-MM-DD'))
      ORDER BY alert.first_occurred_at, alert.id`,
    [propertyId],
  );
  return rows
    .filter(({ channel }) => {
      const name = (channel ?? "").toLowerCase().replaceAll(/[^a-z]/g, "");
      return !Object.values(OTA_NAMES).some((other) => other === name && other !== OTA_NAMES[ota]);
    })
    .map(({ id, round }) => ({ id, round }));
}

/** The booking job's failure code as the screen words it. */
function reasonOf(error: string | null): SelfServeBookingNotPlaced["reason"] {
  if (error === "operational_inventory_unavailable") return error;
  // Channex names none of our rooms for a channel room that isn't matched.
  return error === "invalid_room_revision" || error === "mapping_missing"
    ? "room_not_matched"
    : "booking_not_imported";
}
