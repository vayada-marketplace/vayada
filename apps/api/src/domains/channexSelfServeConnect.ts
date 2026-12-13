/**
 * VAY-2657 (self-serve part 3, screen 3): the owner connects Booking.com by its hotel ID.
 *
 * Connect checks the hotel again, writes the channel's row (`connecting`) and then moves it one step at a
 * time, each in its own transaction with the row locked:
 * 1. create: read the hotel's channels in Channex first and take the one that's already there; only when
 *    there is none, create it. Channex creates it switched off and allows one per Booking.com hotel ID.
 * 2. rooms: read the channel's rooms and rates, store them, and the channel is ready to match (`matching`).
 * The press runs both at once; the runner finishes what a slow or lost answer left behind.
 *
 * Nothing is sent twice: a create without a clear answer stays `connecting`, and the next turn reads Channex
 * before it would create again, at least a minute later. A create Channex refused leaves no row, so the owner
 * can enter another hotel ID. Nothing here sends prices or availability, or switches a channel on.
 */
import { randomUUID } from "node:crypto";
import type { RequestContext } from "@vayada/backend-auth";
import type {
  ChannelManagerOta,
  SelfServeBookingComCheckResponse,
  SelfServeChannelProblem,
  SelfServeChannelResponse,
  SelfServeConnectRefusal,
} from "@vayada/domain-pms-channex";
import type pg from "pg";

import {
  ChannexChannelError,
  type ChannexSelfServeChannelClient,
} from "../integrations/channexSelfServeChannelClient.js";
import {
  lockSelfServeChannel,
  readSelfServeChannel,
  replaceSelfServeChannelRooms,
  type SelfServeAnswer,
  type SelfServeStoredChannelRoom,
} from "./channexSelfServeChannels.js";

const HOTEL_ID = /^[1-9][0-9]{0,19}$/;
/** After a create without a clear answer, how long Channex gets to show the channel before another create. */
const CREATE_AGAIN_MS = 60_000;
/** How long a step keeps trying while Channex can't be reached, before it stops for the owner's Retry. */
const STEP_LIMIT_MS = 15 * 60_000;

type Client = pg.PoolClient;
type Scope = Readonly<{ externalPropertyId: string; hotelName: string }>;
type Refused = Readonly<{ status: 409 | 503; body: { code: string } }>;

export type ChannexSelfServeConnectDependencies = Readonly<{
  pool: Pick<pg.Pool, "connect" | "query">;
  channex: Pick<
    ChannexSelfServeChannelClient,
    "propertyGroup" | "channels" | "testBookingCom" | "bookingComRooms" | "createBookingCom"
  >;
  /** The pilot list: a hotel taken off it stops moving (its row stays as it is). */
  pilotIds: () => readonly string[];
}>;

export function createChannexSelfServeConnect(dependencies: ChannexSelfServeConnectDependencies) {
  const { pool, channex } = dependencies;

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

  /** What both the check and connect refuse, then the hotel's rooms as Booking.com has them. */
  async function checkHotel(
    propertyId: string,
    hotelId: string,
  ): Promise<{ ok: true; rooms: SelfServeStoredChannelRoom[] } | { ok: false; refused: Refused }> {
    const no = (code: SelfServeConnectRefusal) => ({ ok: false as const, refused: refuse(code) });
    if (!HOTEL_ID.test(hotelId)) return no("hotel_id_invalid");
    if (!(await readScope(pool, propertyId))) return no("setup_not_ready");
    const taken = await pool.query<{ own: boolean }>(
      `SELECT property_id = $1::uuid AS own FROM pms.channex_self_serve_channels
        WHERE ota = 'booking_com' AND (property_id = $1::uuid OR ota_property_id = $2)`,
      [propertyId, hotelId],
    );
    if (taken.rows.some((row) => row.own)) return no("channel_exists");
    if (taken.rows.length) return no("hotel_id_in_use");
    try {
      if (!(await channex.testBookingCom(hotelId))) return no("provider_not_selected");
      return { ok: true, rooms: await channex.bookingComRooms(hotelId) };
    } catch (error) {
      if (!(error instanceof ChannexChannelError)) throw error;
      return { ok: false, refused: unavailable() };
    }
  }

  /** One step of a `connecting` channel. `gone`: Channex refused the create, so the row was removed. */
  async function advance(
    propertyId: string,
    ota: ChannelManagerOta,
    now = new Date(),
  ): Promise<"moved" | "waiting" | "stopped" | "gone" | "idle"> {
    return transaction(async (client) => {
      const row = await lockSelfServeChannel(client, propertyId, ota);
      if (!row || row.phase !== "connecting" || row.problem || ota !== "booking_com") return "idle";
      const scope = await readScope(client, propertyId);
      const hotelId = row.otaPropertyId!;
      const stop = async (problem: SelfServeChannelProblem, reason: string) => {
        await client.query(
          `UPDATE pms.channex_self_serve_channels SET problem = $3, updated_at = clock_timestamp()
            WHERE property_id = $1::uuid AND ota = $2`,
          [propertyId, ota, problem],
        );
        await audit(client, propertyId, null, "channel_connect_stopped", { ota, problem, reason });
        return "stopped" as const;
      };
      if (!scope) return stop("channel_create_failed", "setup_not_ready");
      const late = now.getTime() - row.phaseStartedAt.getTime() > STEP_LIMIT_MS;
      const create = row.channexChannelId === null;
      try {
        if (!create) {
          const rooms = await channex.bookingComRooms(hotelId);
          // No rooms to match: the hotel has none on sale there, or Booking.com didn't send them.
          if (!rooms.length) return stop("listings_read_failed", "no_rooms");
          await replaceSelfServeChannelRooms(client, propertyId, ota, rooms);
          await client.query(
            `UPDATE pms.channex_self_serve_channels
                SET phase = 'matching', phase_started_at = clock_timestamp(), updated_at = clock_timestamp()
              WHERE property_id = $1::uuid AND ota = $2`,
            [propertyId, ota],
          );
          await audit(client, propertyId, null, "channel_connected", { ota, rooms: rooms.length });
          return "moved";
        }
        const there = (await channex.channels(scope.externalPropertyId)).filter(
          (channel) => channel.ota === ota,
        );
        const own = there.find((channel) => channel.otaPropertyId === hotelId);
        // Someone connected this hotel in Channex by hand: never taken over, and never a second channel.
        if (there.length > 1 || (there.length && (!own || own.active)))
          return stop("channel_create_failed", "channel_already_in_channex");
        // `updated_at` moved since the step began: a create went out without a clear answer. Channex gets
        // time to show that channel before another create.
        if (
          !own &&
          row.updatedAt > row.phaseStartedAt &&
          now.getTime() - row.updatedAt.getTime() < CREATE_AGAIN_MS
        )
          return "waiting";
        const channelId =
          own?.id ??
          (await channex.createBookingCom({
            externalPropertyId: scope.externalPropertyId,
            groupId: await channex.propertyGroup(scope.externalPropertyId),
            hotelId,
            title: scope.hotelName,
          }));
        await client.query(
          `UPDATE pms.channex_self_serve_channels
              SET channex_channel_id = $3::uuid, phase_started_at = clock_timestamp(),
                  updated_at = clock_timestamp()
            WHERE property_id = $1::uuid AND ota = $2`,
          [propertyId, ota, channelId],
        );
        await audit(client, propertyId, null, own ? "channel_adopted" : "channel_created", {
          ota,
          channelId,
        });
        return "moved";
      } catch (error) {
        if (!(error instanceof ChannexChannelError)) throw error;
        if (error.kind === "refused") {
          await client.query(
            `DELETE FROM pms.channex_self_serve_channels
              WHERE property_id = $1::uuid AND ota = $2 AND channex_channel_id IS NULL`,
            [propertyId, ota],
          );
          await audit(client, propertyId, null, "channel_connect_refused", {
            ota,
            status: error.status,
          });
          return "gone";
        }
        if (late)
          return stop(create ? "channel_create_failed" : "listings_read_failed", error.message);
        if (error.kind === "unknown")
          await client.query(
            `UPDATE pms.channex_self_serve_channels SET updated_at = clock_timestamp()
              WHERE property_id = $1::uuid AND ota = $2`,
            [propertyId, ota],
          );
        return "waiting";
      }
    });
  }

  return {
    /** Reads Booking.com through Channex; changes nothing. */
    async bookingComCheck(
      _context: RequestContext,
      propertyId: string,
      hotelId: string,
    ): Promise<SelfServeAnswer<SelfServeBookingComCheckResponse>> {
      const checked = await checkHotel(propertyId, hotelId);
      if (!checked.ok) return checked.refused;
      const rates = checked.rooms.reduce((sum, room) => sum + room.rates.length, 0);
      // Booking.com's answer through Channex has no hotel name.
      return {
        status: 200,
        body: { hotelId, hotelName: null, rooms: checked.rooms.length, rates },
      };
    },

    async bookingComConnect(
      context: RequestContext,
      propertyId: string,
      hotelId: string,
    ): Promise<SelfServeAnswer<SelfServeChannelResponse>> {
      const checked = await checkHotel(propertyId, hotelId);
      if (!checked.ok) return checked.refused;
      const actor = context.actor.internalUserId;
      if (!actor) throw new Error("Self-serve connect without a user");
      const refused = await transaction(async (client) => {
        const written = await client.query(
          `INSERT INTO pms.channex_self_serve_channels(property_id, ota, phase, ota_property_id, connected_by)
           VALUES ($1::uuid, 'booking_com', 'connecting', $2, $3::uuid) ON CONFLICT DO NOTHING`,
          [propertyId, hotelId, actor],
        );
        if (written.rowCount) {
          await audit(client, propertyId, actor, "channel_connect_started", {
            ota: "booking_com",
            hotelId,
          });
          return null;
        }
        const own = await lockSelfServeChannel(client, propertyId, "booking_com");
        return refuse(own ? "channel_exists" : "hotel_id_in_use");
      });
      if (refused) return refused;
      // Create, then rooms. Whatever is left waiting, the runner finishes.
      for (let step = 0; step < 2; step++) {
        const moved = await advance(propertyId, "booking_com");
        if (moved === "gone") return refuse("hotel_id_in_use");
        if (moved !== "moved") break;
      }
      return {
        status: 202,
        body: { channel: await readSelfServeChannel(pool, propertyId, "booking_com") },
      };
    },

    /** Owner's Retry of a stopped connect: the same step again. Other phases have their own. */
    async retryConnecting(
      context: RequestContext,
      propertyId: string,
      ota: ChannelManagerOta,
    ): Promise<SelfServeAnswer<SelfServeChannelResponse>> {
      const retried = await transaction(async (client) => {
        const row = await lockSelfServeChannel(client, propertyId, ota);
        if (!row || row.phase !== "connecting" || !row.problem) return false;
        await client.query(
          `UPDATE pms.channex_self_serve_channels
              SET problem = NULL, phase_started_at = now(), updated_at = now()
            WHERE property_id = $1::uuid AND ota = $2`,
          [propertyId, ota],
        );
        await audit(client, propertyId, context.actor.internalUserId ?? null, "channel_retried", {
          ota,
          problem: row.problem,
        });
        return true;
      });
      if (!retried) return refuse("nothing_to_retry");
      return { status: 202, body: { channel: await readSelfServeChannel(pool, propertyId, ota) } };
    },

    advance,

    /** The pilot hotels with a channel still connecting, longest waiting first. */
    async running(limit = 20): Promise<string[]> {
      const pilot = dependencies.pilotIds();
      if (!pilot.length) return [];
      const { rows } = await pool.query<{ propertyId: string }>(
        `SELECT property_id::text AS "propertyId" FROM pms.channex_self_serve_channels
          WHERE phase = 'connecting' AND problem IS NULL AND ota = 'booking_com'
            AND property_id = ANY($2::uuid[])
          ORDER BY phase_started_at LIMIT $1`,
        [limit, pilot],
      );
      return rows.map((row) => row.propertyId);
    },
  };
}

/** The hotel's Channex property, once its set-up is done and while its binding is its own. */
async function readScope(
  db: Pick<pg.Pool | Client, "query">,
  propertyId: string,
): Promise<Scope | null> {
  const { rows } = await db.query<Scope>(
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

function refuse(code: string): Refused {
  return { status: 409, body: { code } };
}

function unavailable(): Refused {
  return { status: 503, body: { code: "channex_unavailable" } };
}

/** Codes, counts and ids only: never a key, a token or an answer from Channex. */
async function audit(
  client: Client,
  propertyId: string,
  user: string | null,
  step: string,
  payload: Record<string, unknown>,
) {
  const action = `pms.channex.self_serve.${step}`;
  await client.query(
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
      JSON.stringify(payload),
    ],
  );
}
