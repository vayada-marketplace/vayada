/**
 * VAY-2657 (self-serve part 3, screen 3): the owner connects Booking.com by its hotel ID, and Airbnb by
 * signing in. It also reads a connected channel's rooms again (screen 4).
 *
 * Booking.com: connect checks the hotel again, writes the channel's row (`connecting`) and then moves it one step at a
 * time, each in its own transaction with the row locked:
 * 1. create: read the hotel's channels in Channex first and take the one that's already there; only when
 *    there is none, create it. Channex creates it switched off and allows one per Booking.com hotel ID.
 * 2. rooms: read the channel's rooms and rates, store them, and the channel is ready to match (`matching`).
 * The press runs both at once; the runner finishes what a slow or lost answer left behind.
 *
 * Nothing is sent twice: a create without a clear answer stays `connecting`, and the next turn reads Channex
 * before it would create again, at least a minute later. A create Channex refused leaves no row, so the owner
 * can enter another hotel ID.
 *
 * Airbnb: sign-in writes the row (`connecting`) and an attempt, and answers Airbnb's page. Channex creates the
 * channel when the owner signs in. Complete then looks for it on the hotel's own Channex property: the
 * channel id Airbnb's return address carries came through a browser, so it's never used. A row whose attempts
 * all ran out without a sign-in is removed again.
 *
 * Nothing here sends prices or availability, or switches a channel on.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { RequestContext } from "@vayada/backend-auth";
import type {
  ChannelManagerOta,
  SelfServeAirbnbSignInNotFound,
  SelfServeAirbnbSignInRefusal,
  SelfServeAirbnbSignInResponse,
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
/** Airbnb's sign-in page works for two hours. */
const SIGN_IN_MS = 2 * 3_600_000;

type Client = pg.PoolClient;
type Scope = Readonly<{ externalPropertyId: string; hotelName: string }>;
type Refused = Readonly<{ status: 404 | 409 | 503; body: { code: string } }>;

export type ChannexSelfServeConnectDependencies = Readonly<{
  pool: Pick<pg.Pool, "connect" | "query">;
  channex: Pick<
    ChannexSelfServeChannelClient,
    | "propertyGroup"
    | "channels"
    | "testBookingCom"
    | "bookingComRooms"
    | "createBookingCom"
    | "airbnbSignInUrl"
    | "airbnbListings"
  >;
  /** pms-web's origin: Airbnb sends the owner back to its airbnb-return page. */
  pmsWebOrigin: string;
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
      if (!row || row.phase !== "connecting" || row.problem) return "idle";
      if (ota === "airbnb") {
        const open = await client.query(
          `SELECT 1 FROM pms.channex_self_serve_airbnb_sign_ins
            WHERE property_id = $1::uuid AND completed_at IS NULL AND expires_at > $2 LIMIT 1`,
          [propertyId, now],
        );
        if (open.rowCount) return "waiting";
        await removeUnconnected(client, propertyId, ota);
        await audit(client, propertyId, null, "channel_sign_in_expired", { ota });
        return "gone";
      }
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
          await startMatching(client, propertyId, ota);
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
          await removeUnconnected(client, propertyId, ota);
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

    /** Airbnb's sign-in page for the owner, and the attempt its return address names. */
    async airbnbSignIn(
      context: RequestContext,
      propertyId: string,
    ): Promise<SelfServeAnswer<SelfServeAirbnbSignInResponse>> {
      const actor = context.actor.internalUserId;
      if (!actor) throw new Error("Self-serve sign-in without a user");
      const no = (code: SelfServeAirbnbSignInRefusal) => refuse(code);
      const scope = await readScope(pool, propertyId);
      if (!scope) return no("setup_not_ready");
      const current = await readSelfServeChannel(pool, propertyId, "airbnb");
      if (!["not_connected", "connecting"].includes(current.phase)) return no("channel_exists");
      const attemptId = randomUUID();
      const token = randomBytes(32).toString("hex");
      const expiresAt = new Date(Date.now() + SIGN_IN_MS);
      let url: string;
      try {
        const there = (await channex.channels(scope.externalPropertyId)).filter(
          (channel) => channel.ota === "airbnb",
        );
        if (there.length > 1 || there[0]?.active) return no("channel_exists");
        url = await channex.airbnbSignInUrl({
          externalPropertyId: scope.externalPropertyId,
          groupId: await channex.propertyGroup(scope.externalPropertyId),
          // An earlier sign-in that never came back to us left its channel: renewed, never a second one.
          channelId: there[0]?.id ?? null,
          title: scope.hotelName,
          returnUrl: `${dependencies.pmsWebOrigin}/channel-manager/airbnb-return/${attemptId}`,
          token,
        });
      } catch (error) {
        if (!(error instanceof ChannexChannelError)) throw error;
        return unavailable();
      }
      const stored = await transaction(async (client) => {
        const row = await ensureAirbnbRow(client, propertyId, actor);
        if (row.channexChannelId || row.phase !== "connecting") return false;
        await client.query(
          `INSERT INTO pms.channex_self_serve_airbnb_sign_ins(id, property_id, started_by, token_hash, expires_at)
           VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5)`,
          [
            attemptId,
            propertyId,
            actor,
            createHash("sha256").update(token).digest("hex"),
            expiresAt,
          ],
        );
        await audit(client, propertyId, actor, "channel_sign_in_started", {
          ota: "airbnb",
          attemptId,
        });
        return true;
      });
      if (!stored) return no("channel_exists");
      return { status: 200, body: { url, expiresAt: expiresAt.toISOString(), attemptId } };
    },

    /** Airbnb's return page calls this, possibly more than once. */
    async airbnbComplete(
      context: RequestContext,
      propertyId: string,
      attemptId: string,
    ): Promise<SelfServeAnswer<SelfServeChannelResponse>> {
      const actor = context.actor.internalUserId;
      if (!actor) throw new Error("Self-serve sign-in without a user");
      const no = (code: SelfServeAirbnbSignInRefusal) => refuse(code);
      const connected = async () => ({
        status: 202 as const,
        body: { channel: await readSelfServeChannel(pool, propertyId, "airbnb") },
      });
      const attempt = (
        await pool.query<{ completed: boolean; expired: boolean }>(
          `SELECT completed_at IS NOT NULL AS completed, expires_at <= clock_timestamp() AS expired
             FROM pms.channex_self_serve_airbnb_sign_ins WHERE id = $1::uuid AND property_id = $2::uuid`,
          [attemptId, propertyId],
        )
      ).rows[0];
      if (!attempt) {
        const code: SelfServeAirbnbSignInNotFound = "sign_in_not_found";
        return { status: 404, body: { code } };
      }
      if (attempt.completed) return connected();
      const scope = await readScope(pool, propertyId);
      if (!scope) return no("setup_not_ready");
      let channelId: string;
      let listings: SelfServeStoredChannelRoom[];
      try {
        const there = (await channex.channels(scope.externalPropertyId)).filter(
          (channel) => channel.ota === "airbnb",
        );
        if (!there.length) return no(attempt.expired ? "sign_in_expired" : "sign_in_failed");
        if (there.length > 1 || there[0]!.active) return no("channel_exists");
        channelId = there[0]!.id;
        listings = await channex.airbnbListings(channelId);
      } catch (error) {
        if (!(error instanceof ChannexChannelError)) throw error;
        return unavailable();
      }
      if (!listings.length) return no("no_listings");
      const done = await transaction(async (client) => {
        const row = await ensureAirbnbRow(client, propertyId, actor);
        // Both tabs, or a reload, at once: the first one connected it.
        if (row.phase !== "connecting") return row.channexChannelId === channelId;
        await client.query(
          `UPDATE pms.channex_self_serve_channels SET channex_channel_id = $2::uuid, problem = NULL
            WHERE property_id = $1::uuid AND ota = 'airbnb'`,
          [propertyId, channelId],
        );
        await replaceSelfServeChannelRooms(client, propertyId, "airbnb", listings);
        await startMatching(client, propertyId, "airbnb");
        await client.query(
          `UPDATE pms.channex_self_serve_airbnb_sign_ins
              SET completed_at = clock_timestamp(), channex_channel_id = $2::uuid WHERE id = $1::uuid`,
          [attemptId, channelId],
        );
        await audit(client, propertyId, actor, "channel_connected", {
          ota: "airbnb",
          attemptId,
          channelId,
          rooms: listings.length,
        });
        return true;
      });
      return done ? connected() : no("channel_exists");
    },

    /**
     * Reads a connected channel's rooms and rates again and stores them. A failed or empty read changes
     * nothing. A passed check no longer holds afterwards, as after a save.
     */
    async refreshRooms(
      context: RequestContext,
      propertyId: string,
      ota: ChannelManagerOta,
    ): Promise<{ status: 200 } | Refused> {
      const blocked = (phase: string | undefined) =>
        !phase || phase === "connecting"
          ? refuse("not_connected")
          : ["checking", "going_live", "pausing"].includes(phase)
            ? refuse("channel_busy")
            : null;
      const before = await transaction((client) => lockSelfServeChannel(client, propertyId, ota));
      const refused = blocked(before?.phase);
      if (refused || !before?.channexChannelId) return refused ?? refuse("not_connected");
      let rooms: SelfServeStoredChannelRoom[];
      try {
        rooms =
          ota === "booking_com"
            ? await channex.bookingComRooms(before.otaPropertyId!)
            : await channex.airbnbListings(before.channexChannelId);
      } catch (error) {
        if (!(error instanceof ChannexChannelError)) throw error;
        return unavailable();
      }
      if (!rooms.length) return unavailable();
      return transaction(async (client) => {
        const row = await lockSelfServeChannel(client, propertyId, ota);
        const changed = blocked(row?.phase);
        if (changed) return changed;
        await replaceSelfServeChannelRooms(client, propertyId, ota, rooms);
        await client.query(
          `UPDATE pms.channex_self_serve_channels
              SET phase = CASE WHEN selling THEN 'live' WHEN live_since IS NOT NULL THEN 'paused'
                    ELSE 'matching' END,
                  phase_started_at = clock_timestamp()
            WHERE property_id = $1::uuid AND ota = $2 AND phase = 'ready_to_go_live'`,
          [propertyId, ota],
        );
        await audit(
          client,
          propertyId,
          context.actor.internalUserId ?? null,
          "channel_rooms_read",
          {
            ota,
            rooms: rooms.length,
          },
        );
        return { status: 200 as const };
      });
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
          WHERE phase = 'connecting' AND problem IS NULL AND property_id = ANY($2::uuid[])
          GROUP BY property_id ORDER BY min(phase_started_at) LIMIT $1`,
        [limit, pilot],
      );
      return rows.map((row) => row.propertyId);
    },
  };
}

/** The hotel's Airbnb row, written when there is none, locked. */
async function ensureAirbnbRow(client: Client, propertyId: string, actor: string) {
  await client.query(
    `INSERT INTO pms.channex_self_serve_channels(property_id, ota, phase, connected_by)
     VALUES ($1::uuid, 'airbnb', 'connecting', $2::uuid) ON CONFLICT DO NOTHING`,
    [propertyId, actor],
  );
  return (await lockSelfServeChannel(client, propertyId, "airbnb"))!;
}

async function startMatching(client: Client, propertyId: string, ota: ChannelManagerOta) {
  await client.query(
    `UPDATE pms.channex_self_serve_channels
        SET phase = 'matching', phase_started_at = clock_timestamp(), updated_at = clock_timestamp()
      WHERE property_id = $1::uuid AND ota = $2`,
    [propertyId, ota],
  );
}

/** Takes back a row whose channel never came to be in Channex: the screen shows "not connected" again. */
async function removeUnconnected(client: Client, propertyId: string, ota: ChannelManagerOta) {
  await client.query(
    `DELETE FROM pms.channex_self_serve_channels
      WHERE property_id = $1::uuid AND ota = $2 AND channex_channel_id IS NULL`,
    [propertyId, ota],
  );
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
