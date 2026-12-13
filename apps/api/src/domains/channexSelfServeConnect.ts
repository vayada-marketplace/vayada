/**
 * VAY-2657 (self-serve part 3, screen 3): the owner connects Booking.com by its hotel ID, and Airbnb by
 * signing in. It also reads a connected channel's rooms again (screen 4).
 *
 * Booking.com: connect checks the hotel again, writes the channel's row (`connecting`) and moves it in two
 * steps. The press runs both; the runner finishes what a slow or lost answer left behind.
 * 1. create: read the hotel's channels in Channex and take the one that's already there. Only when there is
 *    none, create it. Channex creates it switched off and allows one per Booking.com hotel ID.
 * 2. rooms: read the channel's rooms and rates and store them; the channel is ready to match (`matching`).
 *
 * A step takes a lease on the row, talks to Channex without holding a database connection, and writes the
 * result only while it still has the lease. Before a create goes out, `create_sent_at` is committed and
 * kept, also through Retry. So after a crash, a timeout or a lost answer, Channex is always read first, and
 * a refused create is never taken for "someone else's hotel" without looking for our own channel. When
 * Channex has no channel for the hotel ID at all, the row is taken back, so the owner is never stuck with it.
 * Every channel we create carries our own id in its title.
 *
 * Airbnb: sign-in writes the row (`connecting`) and an attempt, and answers Airbnb's page. Channex creates the
 * channel when the owner signs in. Complete needs the attempt's token, which only a finished sign-in gets,
 * and then looks for the channel on the hotel's own Channex property: the channel id in Airbnb's return
 * address came through a browser and is never used. A row whose attempts all ran out is removed again.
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
  type ChannexChannel,
  type ChannexSelfServeChannelClient,
} from "../integrations/channexSelfServeChannelClient.js";
import {
  lockSelfServeChannel,
  readSelfServeChannel,
  replaceSelfServeChannelRooms,
  type SelfServeAnswer,
  type SelfServeChannelRow,
  type SelfServeStoredChannelRoom,
} from "./channexSelfServeChannels.js";

const HOTEL_ID = /^[1-9][0-9]{0,19}$/;
/** After a create went out, how long Channex gets to show the channel before another create. */
const CREATE_AGAIN_MS = 60_000;
/** How long a step keeps trying before it stops for the owner's Retry. */
const STEP_LIMIT_MS = 15 * 60_000;
/** Longer than every Channex call of one step together (15 s each). */
const LEASE_MS = 3 * 60_000;
/** After Airbnb sent the owner back, how long Channex gets to show the new channel. */
const RETURN_MS = 2 * 60_000;
/** Airbnb's sign-in page works for two hours. */
const SIGN_IN_MS = 2 * 3_600_000;

type Client = pg.PoolClient;
type Scope = Readonly<{ externalPropertyId: string; hotelName: string }>;
type Refused = Readonly<{ status: 404 | 409 | 503; body: { code: string } }>;
type Actor = Readonly<{ user: string } | { system: string }>;
type Lease = Readonly<{
  id: string;
  row: SelfServeChannelRow;
  connectedBy: string;
  createSentAt: Date | null;
  scope: Scope | null;
}>;
/** `gone`: the row was taken back, as nothing of ours is in Channex. `taken`: the same, and the hotel ID is in
 * use there. */
type Moved = "moved" | "waiting" | "stopped" | "gone" | "taken" | "idle";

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

  /** Takes the row for one step. Null: another step has it, or it isn't in one of `phases`. */
  async function take(
    propertyId: string,
    ota: ChannelManagerOta,
    fits: (row: SelfServeChannelRow) => boolean,
    now: Date,
  ): Promise<Lease | null> {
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
      return { id, row, ...free.rows[0], scope: await readScope(client, propertyId) };
    });
  }

  /** Writes a step's result, and gives the row back unless `keep`. False: the lease ran out meanwhile,
   * someone else may have moved the row, and nothing is written. */
  async function write(
    lease: Lease,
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

  type Checked =
    | { ok: true; rooms: SelfServeStoredChannelRoom[] }
    | { ok: false; refused: Refused };

  /** Whether the hotel ID can be connected, then the hotel's rooms as Booking.com has them. Audited. */
  async function checkHotel(actor: string, propertyId: string, hotelId: string, step: string) {
    const checked = await readHotel(propertyId, hotelId);
    await audit(pool, propertyId, { user: actor }, "channel_checked", {
      ota: "booking_com",
      step,
      hotelId: HOTEL_ID.test(hotelId) ? hotelId : null,
      result: checked.ok ? "ok" : checked.refused.body.code,
    });
    return checked;
  }

  async function readHotel(propertyId: string, hotelId: string): Promise<Checked> {
    const no = (code: SelfServeConnectRefusal) => ({ ok: false as const, refused: refuse(code) });
    if (!HOTEL_ID.test(hotelId)) return no("hotel_id_invalid");
    const scope = await readScope(pool, propertyId);
    if (!scope) return no("setup_not_ready");
    const taken = await pool.query<{ own: boolean }>(
      `SELECT property_id = $1::uuid AS own FROM pms.channex_self_serve_channels
        WHERE ota = 'booking_com' AND (property_id = $1::uuid OR ota_property_id = $2)`,
      [propertyId, hotelId],
    );
    if (taken.rows.some((row) => row.own)) return no("channel_exists");
    if (taken.rows.length) return no("hotel_id_in_use");
    try {
      const there = (await channex.channels(scope.externalPropertyId)).filter(
        (channel) => channel.ota === "booking_com",
      );
      const own = adoptable(there, hotelId);
      // A channel made in Channex by hand is never taken over, and never gets a second one beside it.
      if (there.length && !own) return no("channel_exists");
      // The test also fails for our own channel, left there by an earlier try: that one is taken.
      if (!own && !(await channex.testBookingCom(hotelId))) return no("provider_not_selected");
      const rooms = await channex.bookingComRooms(hotelId);
      return rooms.length ? { ok: true, rooms } : no("no_rooms");
    } catch (error) {
      if (!(error instanceof ChannexChannelError)) throw error;
      return { ok: false, refused: unavailable() };
    }
  }

  /** One step of a `connecting` channel. */
  async function advance(
    propertyId: string,
    ota: ChannelManagerOta,
    now = new Date(),
  ): Promise<Moved> {
    if (ota === "airbnb") return expireSignIns(propertyId, now);
    const lease = await take(
      propertyId,
      ota,
      (row) => row.phase === "connecting" && !row.problem,
      now,
    );
    if (!lease) return "idle";
    const { row, scope } = lease;
    const hotelId = row.otaPropertyId!;
    const system = { system: lease.connectedBy };
    const late = now.getTime() - row.phaseStartedAt.getTime() > STEP_LIMIT_MS;
    const result = async (moved: Moved, work: (client: Client) => Promise<void>) =>
      (await write(lease, work)) ? moved : "idle";
    const wait = () => result("waiting", async () => undefined);
    const stop = (problem: SelfServeChannelProblem, reason: string) =>
      result("stopped", async (client) => {
        await client.query(
          `UPDATE pms.channex_self_serve_channels SET problem = $3, updated_at = clock_timestamp()
            WHERE property_id = $1::uuid AND ota = $2`,
          [propertyId, ota, problem],
        );
        await audit(client, propertyId, system, "channel_connect_stopped", {
          ota,
          problem,
          reason,
        });
      });
    if (!scope) return stop("channel_create_failed", "setup_not_ready");

    /** The hotel's own channel in Channex. "other": one that isn't ours to take. */
    const ownChannel = async () => {
      const there = (await channex.channels(scope.externalPropertyId)).filter(
        (channel) => channel.ota === ota,
      );
      return there.length ? (adoptable(there, hotelId)?.id ?? "other") : null;
    };
    const keepChannel = (channelId: string, step: "channel_created" | "channel_adopted") =>
      result("moved", async (client) => {
        await client.query(
          `UPDATE pms.channex_self_serve_channels
              SET channex_channel_id = $3::uuid, phase_started_at = clock_timestamp(),
                  updated_at = clock_timestamp()
            WHERE property_id = $1::uuid AND ota = $2`,
          [propertyId, ota, channelId],
        );
        await audit(client, propertyId, system, step, { ota, channelId });
      });

    try {
      if (row.channexChannelId) {
        const rooms = await channex.bookingComRooms(hotelId);
        if (!rooms.length) return await stop("listings_read_failed", "no_rooms");
        if (!storable(rooms)) return await stop("listings_read_failed", "rooms_not_storable");
        return await result("moved", async (client) => {
          await replaceSelfServeChannelRooms(client, propertyId, ota, rooms);
          await startMatching(client, propertyId, ota);
          await audit(client, propertyId, system, "channel_connected", {
            ota,
            rooms: rooms.length,
          });
        });
      }
      const own = await ownChannel();
      // Someone connected a channel in Channex by hand: never taken over, and never a second one.
      if (own === "other") return await stop("channel_create_failed", "channel_already_in_channex");
      if (own) return await keepChannel(own, "channel_adopted");
      const sent = lease.createSentAt;
      if (sent && now.getTime() - sent.getTime() < CREATE_AGAIN_MS) return await wait();
      if (sent && late) return await stop("channel_create_failed", "create_unanswered");
      const groupId = await channex.propertyGroup(scope.externalPropertyId);
      let ref = "";
      const marked = await write(
        lease,
        async (client) => {
          const noted = await client.query<{ ref: string }>(
            `UPDATE pms.channex_self_serve_channels
                SET create_sent_at = clock_timestamp(), create_ref = COALESCE(create_ref, gen_random_uuid())
              WHERE property_id = $1::uuid AND ota = $2 RETURNING create_ref::text AS ref`,
            [propertyId, ota],
          );
          ref = noted.rows[0]!.ref;
          await audit(client, propertyId, system, "channel_create_sent", { ota, hotelId });
        },
        { keep: true },
      );
      if (!marked) return "idle";
      try {
        const channelId = await channex.createBookingCom({
          externalPropertyId: scope.externalPropertyId,
          groupId,
          hotelId,
          title: ownTitle(scope.hotelName, ref),
        });
        return await keepChannel(channelId, "channel_created");
      } catch (error) {
        if (!(error instanceof ChannexChannelError) || error.kind === "unknown") throw error;
        if (error.kind === "unavailable") {
          // Turned away before Channex took it (our key, the rate limit): this one never went out.
          await write(
            lease,
            async (client) => {
              await client.query(
                `UPDATE pms.channex_self_serve_channels SET create_sent_at = $3
                  WHERE property_id = $1::uuid AND ota = $2`,
                [propertyId, ota, sent],
              );
            },
            { keep: true },
          );
          throw error;
        }
        // Channex allows one channel per hotel ID, so it also refuses when an earlier create of ours did
        // go through. Look again before telling anyone the hotel ID is taken.
        const mine = await ownChannel();
        if (mine === "other")
          return await stop("channel_create_failed", "channel_already_in_channex");
        if (mine) return await keepChannel(mine, "channel_adopted");
        // The test passes only while no channel in Channex uses the hotel ID: then no create of ours went
        // through either. In use, after an earlier create without an answer: it may be ours, not shown yet.
        const free = await channex.testBookingCom(hotelId);
        if (!free && sent) return await wait();
        return await result(free ? "gone" : "taken", async (client) => {
          await removeUnconnected(client, propertyId, ota);
          await audit(client, propertyId, system, "channel_connect_refused", {
            ota,
            hotelId,
            status: error.status,
            inUse: !free,
          });
        });
      }
    } catch (error) {
      if (!(error instanceof ChannexChannelError)) throw error;
      // Unknown: a create may have been taken. The next turn reads Channex before anything else.
      if (!late || error.kind === "unknown") return wait();
      return stop(
        row.channexChannelId ? "listings_read_failed" : "channel_create_failed",
        error.message,
      );
    }
  }

  /** Takes an Airbnb row back once none of its sign-ins can come back any more. */
  async function expireSignIns(propertyId: string, now: Date): Promise<Moved> {
    return transaction(async (client) => {
      const row = await lockSelfServeChannel(client, propertyId, "airbnb");
      if (!row || row.phase !== "connecting" || row.channexChannelId) return "idle";
      const open = await client.query(
        `SELECT 1 FROM pms.channex_self_serve_airbnb_sign_ins
          WHERE property_id = $1::uuid AND completed_at IS NULL AND expires_at > $2 LIMIT 1`,
        [propertyId, now],
      );
      if (open.rowCount) return "waiting";
      await removeUnconnected(client, propertyId, "airbnb");
      await audit(client, propertyId, { system: "expiry" }, "channel_sign_in_expired", {
        ota: "airbnb",
      });
      return "gone";
    });
  }

  return {
    /** Reads Booking.com through Channex; stores nothing but the audit entry. */
    async bookingComCheck(
      context: RequestContext,
      propertyId: string,
      hotelId: string,
    ): Promise<SelfServeAnswer<SelfServeBookingComCheckResponse>> {
      const checked = await checkHotel(userOf(context), propertyId, hotelId, "check");
      if (!checked.ok) return checked.refused;
      return {
        status: 200,
        body: {
          hotelId,
          // Booking.com's answer through Channex has no hotel name; its rooms say whose hotel it is.
          hotelName: null,
          roomNames: checked.rooms.slice(0, 5).map((room) => room.name),
          rooms: checked.rooms.length,
          rates: checked.rooms.reduce((sum, room) => sum + room.rates.length, 0),
        },
      };
    },

    async bookingComConnect(
      context: RequestContext,
      propertyId: string,
      hotelId: string,
    ): Promise<SelfServeAnswer<SelfServeChannelResponse>> {
      const actor = userOf(context);
      const checked = await checkHotel(actor, propertyId, hotelId, "connect");
      if (!checked.ok) return checked.refused;
      const refused = await transaction(async (client) => {
        const written = await client.query(
          `INSERT INTO pms.channex_self_serve_channels(property_id, ota, phase, ota_property_id, connected_by)
           VALUES ($1::uuid, 'booking_com', 'connecting', $2, $3::uuid) ON CONFLICT DO NOTHING`,
          [propertyId, hotelId, actor],
        );
        if (written.rowCount) {
          await audit(client, propertyId, { user: actor }, "channel_connect_started", {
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
        // Connected elsewhere since the check; or Channex didn't like something else, which isn't about the
        // hotel ID.
        if (moved === "taken") return refuse("hotel_id_in_use");
        if (moved === "gone") return unavailable();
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
      const actor = userOf(context);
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
        if (there.some((channel) => channel.shared)) return no("account_in_use");
        if (there.length > 1 || there[0]?.active) return no("channel_exists");
        url = await channex.airbnbSignInUrl({
          externalPropertyId: scope.externalPropertyId,
          groupId: await channex.propertyGroup(scope.externalPropertyId),
          // An earlier sign-in that never came back to us left its channel: renewed, never a second one.
          channelId: there[0]?.id ?? null,
          title: ownTitle(scope.hotelName, attemptId),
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
          [attemptId, propertyId, actor, hashOf(token), expiresAt],
        );
        await audit(client, propertyId, { user: actor }, "channel_sign_in_started", {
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
      token: string | null,
    ): Promise<SelfServeAnswer<SelfServeChannelResponse>> {
      const actor = userOf(context);
      const no = async (code: SelfServeAirbnbSignInRefusal, reason: string = code) => {
        await audit(pool, propertyId, { user: actor }, "channel_sign_in_refused", {
          ota: "airbnb",
          attemptId,
          code,
          reason,
        });
        return refuse(code);
      };
      const connected = async () => ({
        status: 202 as const,
        body: { channel: await readSelfServeChannel(pool, propertyId, "airbnb") },
      });
      const attempt = (
        await pool.query<{ completed: boolean; expired: boolean; tokenHash: string }>(
          `SELECT completed_at IS NOT NULL AS completed, expires_at <= clock_timestamp() AS expired,
                  token_hash AS "tokenHash"
             FROM pms.channex_self_serve_airbnb_sign_ins WHERE id = $1::uuid AND property_id = $2::uuid`,
          [attemptId, propertyId],
        )
      ).rows[0];
      if (!attempt) {
        const code: SelfServeAirbnbSignInNotFound = "sign_in_not_found";
        return { status: 404, body: { code } };
      }
      if (attempt.completed) return connected();
      // Airbnb's return has the token only after a finished sign-in.
      if (!token || hashOf(token) !== attempt.tokenHash)
        return no(attempt.expired ? "sign_in_expired" : "sign_in_failed", "no_token");
      const scope = await readScope(pool, propertyId);
      if (!scope) return no("setup_not_ready");
      let channelId: string;
      let listings: SelfServeStoredChannelRoom[];
      try {
        const there = (await channex.channels(scope.externalPropertyId)).filter(
          (channel) => channel.ota === "airbnb",
        );
        if (there.some((channel) => channel.shared)) return no("account_in_use");
        if (!there.length) {
          const first = await pool.query<{ justNow: boolean }>(
            `UPDATE pms.channex_self_serve_airbnb_sign_ins
                SET returned_at = COALESCE(returned_at, clock_timestamp()) WHERE id = $1::uuid
              RETURNING returned_at > $2 AS "justNow"`,
            [attemptId, new Date(Date.now() - RETURN_MS)],
          );
          // Channex may show the new channel a moment later: the return page can try again.
          if (first.rows[0]!.justNow) return unavailable();
          // Signed in, but never on this hotel: Channex kept the account with another one.
          return no("account_in_use", "no_channel");
        }
        if (there.length > 1 || there[0]!.active) return no("channel_exists");
        channelId = there[0]!.id;
        listings = await channex.airbnbListings(channelId);
      } catch (error) {
        if (!(error instanceof ChannexChannelError)) throw error;
        return unavailable();
      }
      if (!listings.length) return no("no_listings");
      if (!storable(listings)) {
        await no("sign_in_failed", "listings_not_storable");
        return unavailable();
      }
      const done = await transaction(async (client) => {
        const row = await ensureAirbnbRow(client, propertyId, actor);
        const finished = () =>
          client.query(
            `UPDATE pms.channex_self_serve_airbnb_sign_ins
                SET completed_at = clock_timestamp(), channex_channel_id = $2::uuid
              WHERE id = $1::uuid AND completed_at IS NULL`,
            [attemptId, channelId],
          );
        // Two tabs, or two sign-ins, at once: the first one connected it, and both are done.
        if (row.phase !== "connecting") {
          if (row.channexChannelId !== channelId) return "channel_exists";
          await finished();
          return "connected";
        }
        const elsewhere = await client.query(
          `SELECT 1 FROM pms.channex_self_serve_channels
            WHERE channex_channel_id = $2::uuid AND property_id <> $1::uuid`,
          [propertyId, channelId],
        );
        if (elsewhere.rowCount) return "account_in_use";
        await client.query(
          `UPDATE pms.channex_self_serve_channels SET channex_channel_id = $2::uuid, problem = NULL
            WHERE property_id = $1::uuid AND ota = 'airbnb'`,
          [propertyId, channelId],
        );
        await replaceSelfServeChannelRooms(client, propertyId, "airbnb", listings);
        await startMatching(client, propertyId, "airbnb");
        await finished();
        await audit(client, propertyId, { user: actor }, "channel_connected", {
          ota: "airbnb",
          attemptId,
          channelId,
          rooms: listings.length,
        });
        return "connected";
      });
      return done === "connected" ? connected() : no(done);
    },

    /**
     * Reads a connected channel's rooms and rates again and stores them. A failed, empty or unusable read
     * changes nothing. A passed check no longer holds afterwards, as after a save.
     */
    async refreshRooms(
      context: RequestContext,
      propertyId: string,
      ota: ChannelManagerOta,
    ): Promise<{ status: 200 } | Refused> {
      const actor = userOf(context);
      const current = await readSelfServeChannel(pool, propertyId, ota);
      if (["not_connected", "connecting"].includes(current.phase)) return refuse("not_connected");
      const open = ["matching", "ready_to_go_live", "live", "paused"];
      const lease = await take(propertyId, ota, (row) => open.includes(row.phase), new Date());
      if (!lease) return refuse("channel_busy");
      const release = async <T>(answer: T) => {
        await write(lease, async () => undefined);
        return answer;
      };
      // Revoked, or the set-up taken back: the channel isn't this hotel's to read any more.
      if (!lease.scope || !lease.row.channexChannelId) return release(refuse("not_connected"));
      let rooms: SelfServeStoredChannelRoom[];
      try {
        rooms =
          ota === "booking_com"
            ? await channex.bookingComRooms(lease.row.otaPropertyId!)
            : await channex.airbnbListings(lease.row.channexChannelId);
      } catch (error) {
        await release(null);
        if (!(error instanceof ChannexChannelError)) throw error;
        return unavailable();
      }
      if (!rooms.length || !storable(rooms)) return release(unavailable());
      let busy = false;
      const written = await write(lease, async (client) => {
        // A check may have started since: it works on the rooms as they are.
        const row = (await lockSelfServeChannel(client, propertyId, ota))!;
        busy = !open.includes(row.phase);
        if (busy) return;
        await replaceSelfServeChannelRooms(client, propertyId, ota, rooms);
        await client.query(
          `UPDATE pms.channex_self_serve_channels
              SET phase = CASE WHEN selling THEN 'live' WHEN live_since IS NOT NULL THEN 'paused'
                    ELSE 'matching' END,
                  phase_started_at = clock_timestamp()
            WHERE property_id = $1::uuid AND ota = $2 AND phase = 'ready_to_go_live'`,
          [propertyId, ota],
        );
        await audit(client, propertyId, { user: actor }, "channel_rooms_read", {
          ota,
          rooms: rooms.length,
        });
      });
      return written && !busy ? { status: 200 } : refuse("channel_busy");
    },

    /** Owner's Retry of a stopped connect: the same step again. Other phases have their own. */
    async retryConnecting(
      context: RequestContext,
      propertyId: string,
      ota: ChannelManagerOta,
    ): Promise<SelfServeAnswer<SelfServeChannelResponse>> {
      const actor = userOf(context);
      const retried = await transaction(async (client) => {
        const row = await lockSelfServeChannel(client, propertyId, ota);
        if (!row || row.phase !== "connecting" || !row.problem) return false;
        // `create_sent_at` stays: a create that went out may still show up in Channex.
        await client.query(
          `UPDATE pms.channex_self_serve_channels
              SET problem = NULL, phase_started_at = clock_timestamp(), updated_at = clock_timestamp()
            WHERE property_id = $1::uuid AND ota = $2`,
          [propertyId, ota],
        );
        await audit(client, propertyId, { user: actor }, "channel_retried", {
          ota,
          problem: row.problem,
        });
        return true;
      });
      if (!retried) return refuse("nothing_to_retry");
      return {
        status: 202,
        body: { channel: await readSelfServeChannel(pool, propertyId, ota) },
      };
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

/** The hotel's one channel for this hotel ID, when it's ours to take: switched off, and no other hotel's. */
function adoptable(there: readonly ChannexChannel[], hotelId: string): ChannexChannel | null {
  const [only] = there;
  return there.length === 1 && only!.otaPropertyId === hotelId && !only!.active && !only!.shared
    ? only!
    : null;
}

/** A channel's title in Channex: the hotel's name for people, and our id, which says that we made it. */
function ownTitle(hotelName: string, ref: string): string {
  return `${hotelName.slice(0, 120)} (vayada ${ref})`;
}

/** What 0584 can hold: 1,000 rooms, 16 KB of rates each, and every room and rate once. The rates' size is
 * taken from a looser text than PostgreSQL's, so it's never underestimated. */
function storable(rooms: readonly SelfServeStoredChannelRoom[]): boolean {
  const once = (ids: string[]) => new Set(ids).size === ids.length;
  return (
    rooms.length <= 1_000 &&
    once(rooms.map((room) => room.externalRoomId)) &&
    rooms.every(
      (room) =>
        once(room.rates.map((rate) => rate.externalRateId)) &&
        Buffer.byteLength(JSON.stringify(room.rates, null, 1)) <= 16_384,
    )
  );
}

/** The hotel's Airbnb row, written when there is none, and locked. */
async function ensureAirbnbRow(client: Client, propertyId: string, actor: string) {
  // The no-op update locks a row that's already there, so it can't be taken back in between.
  await client.query(
    `INSERT INTO pms.channex_self_serve_channels AS channel (property_id, ota, phase, connected_by)
     VALUES ($1::uuid, 'airbnb', 'connecting', $2::uuid)
     ON CONFLICT (property_id, ota) DO UPDATE SET connected_by = channel.connected_by`,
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

function userOf(context: RequestContext): string {
  const user = context.actor.internalUserId;
  if (!user) throw new Error("Self-serve channels need a signed-in user");
  return user;
}

function hashOf(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function refuse(code: string): Refused {
  return { status: 409, body: { code } };
}

function unavailable(): Refused {
  return { status: 503, body: { code: "channex_unavailable" } };
}

/** Codes, counts and ids only: never a key, a token, a sign-in page or an answer from Channex. A step the
 * runner finished names the owner who started it (`startedBy`). */
async function audit(
  db: Pick<pg.Pool | Client, "query">,
  propertyId: string,
  actor: Actor,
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
