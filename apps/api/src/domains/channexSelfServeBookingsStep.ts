/**
 * VAY-2658 (self-serve part 4): whether every upcoming booking of a channel is in the PMS. Reads only.
 *
 * Channex answers the import (`load_future_reservations`, Booking.com) once it has fetched them all, so from then
 * on they are in the hotel's booking feed. They are all here when
 * 1. a pull of the feed that was queued after that answer has read the whole feed, and
 * 2. none of the hotel's booking jobs is open any more.
 * A booking that didn't make it has an open alert, the same card the Channel manager shows. It may be older than
 * this import: its room could be sold again all the same.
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

export async function readSelfServeBookings(
  db: Db,
  input: Readonly<{
    propertyId: string;
    ota: ChannelManagerOta;
    /** When Channex answered the import. */
    loadedAt: Date;
    /** The hotel's date: a stay that's over blocks nothing. */
    today: string;
  }>,
): Promise<SelfServeBookingsFound> {
  const { propertyId, ota, loadedAt, today } = input;
  const jobs = (
    await db.query<{ pulled: boolean; open: boolean; imported: number }>(
      `SELECT
         EXISTS (SELECT 1 FROM platform.jobs
           WHERE queue_name = $2 AND job_type = 'channex.pull-booking-feed'
             AND property_id = $1::uuid AND status = 'succeeded' AND created_at > $3
             AND job_metadata->'truncated' = 'false'::jsonb) AS pulled,
         EXISTS (SELECT 1 FROM platform.jobs
           WHERE queue_name = $2 AND job_type IN ('channex.ingest-booking', 'channex.resync-bookings')
             AND (property_id = $1::uuid OR payload->>'propertyId' = $1::text)
             AND status IN ('pending', 'running')) AS open,
         (SELECT count(DISTINCT resource_id)::int FROM platform.jobs
           WHERE queue_name = $2 AND job_type = 'channex.ingest-booking'
             AND (property_id = $1::uuid OR payload->>'propertyId' = $1::text)
             AND status = 'succeeded' AND created_at > $3) AS imported`,
      [propertyId, QUEUE, loadedAt],
    )
  ).rows[0]!;
  if (!jobs.pulled) return { kind: "waiting", for: "feed_pull" };
  if (jobs.open) return { kind: "waiting", for: "booking_jobs" };
  const alerts = (
    await db.query<{
      id: string;
      channel: string | null;
      reference: string | null;
      checkIn: string | null;
      checkOut: string | null;
      error: string | null;
    }>(
      `SELECT alert.id::text AS id, alert.impact->>'channel' AS channel,
              COALESCE(alert.impact->>'reference', alert.impact->>'bookingId') AS reference,
              alert.impact->>'dateFrom' AS "checkIn", alert.impact->>'dateTo' AS "checkOut",
              alert.impact->>'errorType' AS error
         FROM pms.channel_operational_alerts alert
         JOIN pms.channel_connections connection ON connection.id = alert.connection_id
           AND connection.binding_generation = alert.binding_generation
        WHERE connection.property_id = $1::uuid AND connection.provider = 'channex'
          AND alert.event_type = 'booking_not_imported' AND alert.resolved_at IS NULL
        ORDER BY alert.impact->>'dateFrom' NULLS FIRST, alert.id`,
      [propertyId],
    )
  ).rows;
  return {
    kind: "done",
    imported: jobs.imported,
    notPlaced: alerts
      // Without a departure or a channel name it may concern this channel, so it counts.
      .filter((alert) => alert.checkOut === null || alert.checkOut > today)
      .filter((alert) => {
        const name = (alert.channel ?? "").toLowerCase().replaceAll(/[^a-z]/g, "");
        return !Object.values(OTA_NAMES).some(
          (other) => other === name && other !== OTA_NAMES[ota],
        );
      })
      .map((alert) => ({
        alertId: alert.id,
        reference: alert.reference ?? "",
        // A booking read from the feed always has its dates.
        checkIn: alert.checkIn ?? "",
        checkOut: alert.checkOut ?? "",
        reason: reasonOf(alert.error),
      })),
  };
}

/** The booking job's failure code as the screen words it. */
function reasonOf(error: string | null): SelfServeBookingNotPlaced["reason"] {
  if (error === "operational_inventory_unavailable") return error;
  // Channex names none of our rooms for a channel room that isn't matched.
  return error === "invalid_room_revision" || error === "mapping_missing"
    ? "room_not_matched"
    : "booking_not_imported";
}
