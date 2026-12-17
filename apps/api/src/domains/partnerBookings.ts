import pg from "pg";

/**
 * VAY-2440: a connected partner app catches up on its bookings (contract "What Vayada accepts and
 * sends", section 3, "Catching up"). Each answer is the booking exactly as the last event sent it,
 * version included (distribution.partner_booking_states.snapshot, written by the sweep in
 * partnerBookingUpdates.ts), so a read never disagrees with the events. Bookings sent before
 * migration 0589 have no snapshot and show up once they change again. No guest data.
 */
export type PartnerSentBooking = { bookingId: string; version: number } & Record<string, unknown>;

/** The app and the hotel its token works for. */
export type PartnerBookingsScope = { appId: string; propertyId: string };

/** Where a page ends: the last booking's updated_at (microseconds, UTC) and id. */
export type PartnerBookingsCursor = { updatedAt: string; bookingId: string };

export type PartnerBookingsRepository = {
  /** Bookings whose last event was sent at or after updatedSince, oldest change first. */
  list(
    scope: PartnerBookingsScope,
    query: { updatedSince: Date | null; after: PartnerBookingsCursor | null; limit: number },
  ): Promise<{ bookings: PartnerSentBooking[]; next: PartnerBookingsCursor | null }>;
  find(scope: PartnerBookingsScope, bookingId: string): Promise<PartnerSentBooking | null>;
  close?(): Promise<void>;
};

export const PARTNER_BOOKINGS_PAGE_SIZE = 100;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function encodeBookingsCursor(cursor: PartnerBookingsCursor): string {
  return Buffer.from(JSON.stringify([cursor.updatedAt, cursor.bookingId])).toString("base64url");
}

/** Null when the text isn't a cursor this API handed out. */
export function decodeBookingsCursor(text: string): PartnerBookingsCursor | null {
  try {
    const value: unknown = JSON.parse(Buffer.from(text, "base64url").toString("utf8"));
    if (!Array.isArray(value) || value.length !== 2) return null;
    const [updatedAt, bookingId] = value as unknown[];
    if (typeof updatedAt !== "string" || typeof bookingId !== "string") return null;
    if (!UUID.test(bookingId) || Number.isNaN(Date.parse(updatedAt))) return null;
    return { updatedAt, bookingId };
  } catch {
    return null;
  }
}

type Row = { snapshot: PartnerSentBooking; updatedAt: string; bookingId: string };

const SELECT = `SELECT snapshot,
    to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "updatedAt",
    guest_booking_id::text AS "bookingId"
  FROM distribution.partner_booking_states
  WHERE client_id = $1::uuid AND property_id = $2::uuid AND snapshot IS NOT NULL`;

export function createPgPartnerBookingsRepository(config: {
  connectionString?: string;
  pool?: pg.Pool;
  max?: number;
}): PartnerBookingsRepository {
  const ownsPool = !config.pool;
  if (!config.pool && !config.connectionString?.trim())
    throw new Error("Partner bookings repository needs a connection string");
  const pool =
    config.pool ?? new pg.Pool({ connectionString: config.connectionString, max: config.max });

  return {
    async list(scope, { updatedSince, after, limit }) {
      const result = await pool.query<Row>(
        `${SELECT}
           AND ($3::timestamptz IS NULL OR updated_at >= $3::timestamptz)
           AND ($4::timestamptz IS NULL OR (updated_at, guest_booking_id) > ($4::timestamptz, $5::uuid))
         ORDER BY updated_at, guest_booking_id
         LIMIT $6`,
        [
          scope.appId,
          scope.propertyId,
          updatedSince?.toISOString() ?? null,
          after?.updatedAt ?? null,
          after?.bookingId ?? null,
          limit + 1,
        ],
      );
      const page = result.rows.slice(0, limit);
      const last = page.at(-1);
      return {
        bookings: page.map((row) => row.snapshot),
        next:
          result.rows.length > limit && last
            ? { updatedAt: last.updatedAt, bookingId: last.bookingId }
            : null,
      };
    },
    async find(scope, bookingId) {
      if (!UUID.test(bookingId)) return null;
      const result = await pool.query<Row>(`${SELECT} AND guest_booking_id = $3::uuid`, [
        scope.appId,
        scope.propertyId,
        bookingId,
      ]);
      return result.rows[0]?.snapshot ?? null;
    },
    async close() {
      if (ownsPool) await pool.end();
    },
  };
}
