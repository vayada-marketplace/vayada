/**
 * VAY-2657/2658 (self-serve parts 3 and 4): what every step that talks to Channex shares. A step takes a lease
 * on the channel's row (0585), calls Channex without holding a database connection, and writes its result
 * only while it still has the lease. A step whose process died is free again when the lease runs out.
 */
import { createHash, randomUUID } from "node:crypto";
import type { RequestContext } from "@vayada/backend-auth";
import type { ChannelManagerOta, SelfServeConnectFailure } from "@vayada/domain-pms-channex";
import type pg from "pg";

import type { ChannexChannel } from "../integrations/channexSelfServeChannelClient.js";
import { lockSelfServeChannel, type SelfServeChannelRow } from "./channexSelfServeChannels.js";

/** Longer than every Channex call of one step together (15 s each). */
const LEASE_MS = 3 * 60_000;

type Client = pg.PoolClient;
export type SelfServeScope = Readonly<{ externalPropertyId: string; hotelName: string }>;
export type SelfServeRefused = Readonly<{ status: 404 | 409 | 503; body: { code: string } }>;
export type SelfServeActor = Readonly<{ user: string } | { system: string }>;
export type SelfServeLease = Readonly<{
  id: string;
  row: SelfServeChannelRow;
  connectedBy: string;
  createSentAt: Date | null;
  scope: SelfServeScope | null;
}>;

export function createSelfServeLeases(pool: Pick<pg.Pool, "connect">) {
  async function transaction<T>(work: (client: Client) => Promise<T>): Promise<T> {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const result = await work(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  /** Takes the row for one step. Null: another step has it, or it isn't in one of `phases`. */
  async function take(
    propertyId: string,
    ota: ChannelManagerOta,
    fits: (row: SelfServeChannelRow) => boolean,
    now: Date,
  ): Promise<SelfServeLease | null> {
    return transaction(async (client) => {
      const free = await client.query<{ connectedBy: string; createSentAt: Date | null }>(
        `SELECT connected_by::text AS "connectedBy", create_sent_at AS "createSentAt"
           FROM pms.channex_self_serve_channels
          WHERE property_id = $1::uuid AND ota = $2 AND (lease_until IS NULL OR lease_until <= $3)
            FOR UPDATE SKIP LOCKED`,
        [propertyId, ota, now],
      );
      if (!free.rows[0]) return null;
      const row = (await lockSelfServeChannel(client, propertyId, ota))!;
      if (!fits(row)) return null;
      const id = randomUUID();
      await client.query(
        `UPDATE pms.channex_self_serve_channels SET lease_id = $3::uuid, lease_until = $4
          WHERE property_id = $1::uuid AND ota = $2`,
        [propertyId, ota, id, new Date(now.getTime() + LEASE_MS)],
      );
      return { id, row, ...free.rows[0], scope: await readSelfServeScope(client, propertyId) };
    });
  }

  /** Writes a step's result, and gives the row back unless `keep`. False: the lease ran out meanwhile,
   * someone else may have moved the row, and nothing is written. */
  async function write(
    lease: SelfServeLease,
    work: (client: Client) => Promise<void>,
    options: { keep?: boolean } = {},
  ): Promise<boolean> {
    const { propertyId, ota } = lease.row;
    return transaction(async (client) => {
      const held = await client.query(
        `SELECT 1 FROM pms.channex_self_serve_channels
          WHERE property_id = $1::uuid AND ota = $2 AND lease_id = $3::uuid FOR UPDATE`,
        [propertyId, ota, lease.id],
      );
      if (!held.rowCount) return false;
      await work(client);
      if (!options.keep)
        await client.query(
          `UPDATE pms.channex_self_serve_channels SET lease_id = NULL, lease_until = NULL
            WHERE property_id = $1::uuid AND ota = $2 AND lease_id = $3::uuid`,
          [propertyId, ota, lease.id],
        );
      return true;
    });
  }

  return { transaction, take, write };
}

/** A channel's title in Channex: the hotel's name for people, and our id, which says that we made it. */
export function selfServeChannelTitle(hotelName: string, ref: string): string {
  return `${hotelName.slice(0, 120)} (vayada ${ref})`;
}

/** The id in the title of a hotel's Booking.com channel. It follows from the hotel and the hotel ID, so a channel
 * of ours is known exactly, also when our row for it is long gone. */
export function bookingComChannelRef(propertyId: string, hotelId: string): string {
  const hex = createHash("sha256")
    .update(`vayada.self-serve.booking_com:${propertyId.toLowerCase()}:${hotelId}`)
    .digest("hex");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20, 32),
  ].join("-");
}

const titleRef = (title: string) =>
  /\(vayada ([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\)$/.exec(title)?.[1] ?? null;

/** Whether self-serve made this Booking.com channel, for this hotel and this hotel ID. */
export function isOurBookingCom(propertyId: string, channel: ChannexChannel): boolean {
  const { otaPropertyId } = channel;
  return (
    otaPropertyId !== null &&
    titleRef(channel.title) === bookingComChannelRef(propertyId, otaPropertyId)
  );
}

/** Whether self-serve made this channel for this hotel. Airbnb's carries the id of one of the hotel's sign-ins. */
export async function isOurChannel(
  db: Pick<pg.Pool, "query">,
  propertyId: string,
  channel: ChannexChannel,
): Promise<boolean> {
  if (channel.ota === "booking_com") return isOurBookingCom(propertyId, channel);
  const ref = titleRef(channel.title);
  if (!ref) return false;
  const attempt = await db.query(
    "SELECT 1 FROM pms.channex_self_serve_airbnb_sign_ins WHERE id = $1::uuid AND property_id = $2::uuid",
    [ref, propertyId],
  );
  return attempt.rowCount === 1;
}

/** Notes why a channel goes back to "not connected", in the transaction that deletes its row. */
export async function endSelfServeChannel(
  client: pg.PoolClient,
  propertyId: string,
  ota: ChannelManagerOta,
  reason: SelfServeConnectFailure | "removed",
): Promise<void> {
  await client.query(
    `INSERT INTO pms.channex_self_serve_channel_ends(property_id, ota, reason)
     VALUES ($1::uuid, $2, $3)
     ON CONFLICT (property_id, ota) DO UPDATE SET
       reason = excluded.reason, ended_at = clock_timestamp()`,
    [propertyId, ota, reason],
  );
}

/** The hotel's Channex property, once its set-up is done and while its binding is its own. */
export async function readSelfServeScope(
  db: Pick<pg.Pool | Client, "query">,
  propertyId: string,
): Promise<SelfServeScope | null> {
  const { rows } = await db.query<SelfServeScope>(
    `SELECT connection.external_property_id AS "externalPropertyId", property.display_name AS "hotelName"
       FROM pms.channex_self_serve_setups setup
       JOIN hotel_catalog.properties property ON property.id = setup.property_id
       JOIN pms.channel_connections connection ON connection.property_id = setup.property_id
         AND connection.provider = 'channex' AND connection.connection_status = 'connected'
       JOIN pms.channel_binding_claims claim ON claim.property_id = connection.property_id
         AND claim.provider = connection.provider
         AND claim.external_property_id = connection.external_property_id
         AND claim.claim_state = 'active' AND claim.claim_source = 'self_serve'
      WHERE setup.property_id = $1::uuid AND setup.status = 'done'`,
    [propertyId],
  );
  return rows[0] ?? null;
}

export function selfServeUser(context: RequestContext): string {
  const user = context.actor.internalUserId;
  if (!user) throw new Error("Self-serve channels need a signed-in user");
  return user;
}

export function refuseSelfServe(code: string): SelfServeRefused {
  return { status: 409, body: { code } };
}

export function channexUnavailable(): SelfServeRefused {
  return { status: 503, body: { code: "channex_unavailable" } };
}

/** Codes, counts and ids only: never a key, a token, a sign-in page or an answer from Channex. A step the
 * runner finished names the owner who started it (`startedBy`). */
export async function auditSelfServe(
  db: Pick<pg.Pool | Client, "query">,
  propertyId: string,
  actor: SelfServeActor,
  step: string,
  payload: Record<string, unknown>,
) {
  const action = `pms.channex.self_serve.${step}`;
  const user = "user" in actor ? actor.user : null;
  await db.query(
    `INSERT INTO platform.product_audit_events(audit_key, product, action, occurred_at, tenant_scope,
       property_id, actor_type, actor_user_id, target_resource_product, target_resource_type,
       target_resource_id, redacted_payload)
     VALUES ($1, 'pms', $2, clock_timestamp(), 'property', $3::uuid, $4, $5::uuid, 'pms',
       'channex_self_serve_channel', $3::text, $6::jsonb)`,
    [
      `${action}:${propertyId}:${randomUUID()}`,
      action,
      propertyId,
      user ? "user" : "system",
      user,
      JSON.stringify("system" in actor ? { ...payload, startedBy: actor.system } : payload),
    ],
  );
}
