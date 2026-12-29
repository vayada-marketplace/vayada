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
 * Channex has no channel of ours, the row is taken back with the reason (0586), so the owner is never stuck
 * with it. Every channel we create carries an id in its title that follows from the hotel and the hotel ID.
 * Only such a channel is taken over. One of ours for another hotel ID, left by a create whose answer came too
 * late, never had a match or a sale: connect deletes it, as it would hold that hotel ID for good.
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
  SelfServeConnectFailure,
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
  SELF_SERVE_CONNECT_CLOSED,
  type SelfServeAnswer,
  type SelfServeStoredChannelRoom,
} from "./channexSelfServeChannels.js";
import {
  auditSelfServe,
  bookingComChannelRef,
  channexUnavailable,
  createSelfServeLeases,
  endSelfServeChannel,
  isOurBookingCom,
  isOurChannel,
  readSelfServeScope,
  refuseSelfServe,
  selfServeChannelTitle,
  selfServeUser,
  type SelfServeRefused,
} from "./channexSelfServeLease.js";
import { selfServeRunnerCondition } from "./channexSelfServeHotels.js";

const HOTEL_ID = /^[1-9][0-9]{0,19}$/;
/** After a create went out, how long Channex gets to show the channel before another create. */
const CREATE_AGAIN_MS = 60_000;
/** How long a step keeps trying before it stops for the owner's Retry. */
const STEP_LIMIT_MS = 15 * 60_000;
/** After Airbnb sent the owner back, how long Channex gets to show the new channel. */
const RETURN_MS = 2 * 60_000;
/** Airbnb's sign-in page works for two hours. */
const SIGN_IN_MS = 2 * 3_600_000;

type Client = pg.PoolClient;
/** A failure: the row was taken back, as nothing of ours is in Channex. */
type Moved = "moved" | "waiting" | "stopped" | "idle" | SelfServeConnectFailure;
/** The failures that answer a press of connect right away. */
const REFUSED = ["hotel_id_in_use", "channel_not_ours", "channex_refused"] as const;

export type ChannexSelfServeConnectDependencies = Readonly<{
  pool: Pick<pg.Pool, "connect" | "query">;
  channex: Pick<
    ChannexSelfServeChannelClient,
    | "propertyGroup"
    | "channels"
    | "testBookingCom"
    | "bookingComRooms"
    | "createBookingCom"
    | "deleteChannel"
    | "airbnbSignInUrl"
    | "airbnbListings"
  >;
  /** pms-web's origin: Airbnb sends the owner back to its airbnb-return page. */
  pmsWebOrigin: string;
  /** The pilot list: a hotel taken off it stops moving (its row stays as it is). */
  pilotIds: () => readonly string[] | null;
  /** Hotels the runner never moves, also with every hotel open (channexSelfServeHotels.ts). */
  neverIds?: () => readonly string[];
  /** Only tests open what's closed. */
  closed?: typeof SELF_SERVE_CONNECT_CLOSED;
}>;

export function createChannexSelfServeConnect(dependencies: ChannexSelfServeConnectDependencies) {
  const { pool, channex, closed = SELF_SERVE_CONNECT_CLOSED } = dependencies;
  const { transaction, take, write } = createSelfServeLeases(pool);

  type Checked =
    | { ok: true; rooms: SelfServeStoredChannelRoom[] }
    | { ok: false; refused: SelfServeRefused };

  /** Whether the hotel ID can be connected, then the hotel's rooms as Booking.com has them. Audited. */
  async function checkHotel(actor: string, propertyId: string, hotelId: string, step: string) {
    const checked = await readHotel(propertyId, hotelId);
    await auditSelfServe(pool, propertyId, { user: actor }, "channel_checked", {
      ota: "booking_com",
      step,
      hotelId: HOTEL_ID.test(hotelId) ? hotelId : null,
      result: checked.ok ? "ok" : checked.refused.body.code,
    });
    return checked;
  }

  async function readHotel(propertyId: string, hotelId: string): Promise<Checked> {
    const no = (code: SelfServeConnectRefusal) => ({
      ok: false as const,
      refused: refuseSelfServe(code),
    });
    if (!HOTEL_ID.test(hotelId)) return no("hotel_id_invalid");
    const scope = await readSelfServeScope(pool, propertyId);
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
      const { own, foreign } = sort(there, propertyId, hotelId);
      // A channel made in Channex by hand is never taken over, and never gets a second one beside it.
      if (foreign) return no("channel_not_ours");
      // The test also fails for our own channel, left there by an earlier try: that one is taken.
      if (!own && !(await channex.testBookingCom(hotelId))) return no("provider_not_selected");
      const rooms = await channex.bookingComRooms(hotelId);
      return rooms.length ? { ok: true, rooms } : no("no_rooms");
    } catch (error) {
      if (!(error instanceof ChannexChannelError)) throw error;
      return { ok: false, refused: channexUnavailable() };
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
        await auditSelfServe(client, propertyId, system, "channel_connect_stopped", {
          ota,
          problem,
          reason,
        });
      });
    if (!scope) return stop("channel_create_failed", "setup_not_ready");

    const ownChannels = async () =>
      sort(
        (await channex.channels(scope.externalPropertyId)).filter((channel) => channel.ota === ota),
        propertyId,
        hotelId,
      );
    /** Nothing of ours is in Channex: the row goes, and the owner reads why and can try again. */
    const takeBack = (reason: SelfServeConnectFailure, error?: ChannexChannelError) =>
      result(reason, async (client) => {
        await removeUnconnected(client, propertyId, ota, reason);
        await auditSelfServe(client, propertyId, system, "channel_connect_refused", {
          ota,
          hotelId,
          reason,
          status: error?.status ?? null,
          channexCode: error?.code ?? null,
        });
      });
    const keepChannel = (channelId: string, step: "channel_created" | "channel_adopted") =>
      result("moved", async (client) => {
        await client.query(
          `UPDATE pms.channex_self_serve_channels
              SET channex_channel_id = $3::uuid, phase_started_at = clock_timestamp(),
                  updated_at = clock_timestamp()
            WHERE property_id = $1::uuid AND ota = $2`,
          [propertyId, ota, channelId],
        );
        await auditSelfServe(client, propertyId, system, step, { ota, channelId });
      });

    try {
      if (row.channexChannelId) {
        const rooms = await channex.bookingComRooms(hotelId);
        if (!rooms.length) return await stop("listings_read_failed", "no_rooms");
        if (!storable(rooms)) return await stop("listings_read_failed", "rooms_not_storable");
        return await result("moved", async (client) => {
          await replaceSelfServeChannelRooms(client, propertyId, ota, rooms);
          await startMatching(client, propertyId, ota);
          await auditSelfServe(client, propertyId, system, "channel_connected", {
            ota,
            rooms: rooms.length,
          });
        });
      }
      const { own, leftovers, foreign } = await ownChannels();
      // Someone connected a channel in Channex by hand: never taken over, and never a second one.
      if (foreign) return await takeBack("channel_not_ours");
      for (const left of leftovers) {
        const noted = await write(
          lease,
          (client) =>
            auditSelfServe(client, propertyId, system, "channel_leftover_remove_sent", {
              ota,
              channelId: left.id,
              otaPropertyId: left.otaPropertyId,
            }),
          { keep: true },
        );
        if (!noted) return "idle";
        await channex.deleteChannel(left.id);
      }
      if (own) return await keepChannel(own, "channel_adopted");
      const sent = lease.createSentAt;
      if (sent && now.getTime() - sent.getTime() < CREATE_AGAIN_MS) return await wait();
      const groupId = await channex.propertyGroup(scope.externalPropertyId);
      const ref = bookingComChannelRef(propertyId, hotelId);
      const marked = await write(
        lease,
        async (client) => {
          await client.query(
            `UPDATE pms.channex_self_serve_channels
                SET create_sent_at = clock_timestamp(), create_ref = $3::uuid
              WHERE property_id = $1::uuid AND ota = $2`,
            [propertyId, ota, ref],
          );
          await auditSelfServe(client, propertyId, system, "channel_create_sent", { ota, hotelId });
        },
        { keep: true },
      );
      if (!marked) return "idle";
      try {
        const channelId = await channex.createBookingCom({
          externalPropertyId: scope.externalPropertyId,
          groupId,
          hotelId,
          title: selfServeChannelTitle(scope.hotelName, ref),
        });
        return await keepChannel(channelId, "channel_created");
      } catch (error) {
        if (!(error instanceof ChannexChannelError)) throw error;
        if (error.kind === "unknown") {
          // It may have been taken: the next turn reads Channex first. Lost again after the limit: it stops.
          if (sent && late) return await stop("channel_create_failed", "create_unanswered");
          throw error;
        }
        // Turned away (our key, the rate limit) or refused: Channex didn't take this one, so without an earlier
        // one nothing can show up any more. Written before anything else can fail.
        if (!sent)
          await write(
            lease,
            async (client) => {
              await client.query(
                `UPDATE pms.channex_self_serve_channels SET create_sent_at = NULL
                  WHERE property_id = $1::uuid AND ota = $2`,
                [propertyId, ota],
              );
            },
            { keep: true },
          );
        if (error.kind === "unavailable") throw error;
        // Channex allows one channel per hotel ID, so it also refuses when an earlier create of ours did
        // go through. Look again before telling anyone the hotel ID is taken.
        const mine = await ownChannels();
        if (mine.foreign) return await takeBack("channel_not_ours", error);
        if (mine.own) return await keepChannel(mine.own, "channel_adopted");
        // Only Channex's own words say the hotel ID is in use: the test passes for an ID another Channex account
        // holds. In use after an earlier create without an answer: it may be ours, not shown yet, so it gets
        // the step's whole time. If ours does show later, connecting that hotel ID again finds it.
        if (error.inUse && sent && !late) return await wait();
        if (!error.inUse)
          console.warn("Channex refused to create a self-serve channel.", {
            propertyId,
            ota,
            status: error.status,
            code: error.code,
          });
        return await takeBack(error.inUse ? "hotel_id_in_use" : "channex_refused", error);
      }
    } catch (error) {
      if (!(error instanceof ChannexChannelError)) throw error;
      // A create without an answer may have been taken. The next turn reads Channex before anything else.
      if (!late || (error.kind === "unknown" && error.call === "channel_create")) return wait();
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
          WHERE property_id = $1::uuid AND completed_at IS NULL AND failure_code IS NULL
            AND expires_at > $2 LIMIT 1`,
        [propertyId, now],
      );
      if (open.rowCount) return "waiting";
      await removeUnconnected(client, propertyId, "airbnb", "sign_in_expired");
      await auditSelfServe(client, propertyId, { system: "expiry" }, "channel_sign_in_expired", {
        ota: "airbnb",
      });
      return "sign_in_expired";
    });
  }

  return {
    /** Reads Booking.com through Channex; stores nothing but the audit entry. */
    async bookingComCheck(
      context: RequestContext,
      propertyId: string,
      hotelId: string,
    ): Promise<SelfServeAnswer<SelfServeBookingComCheckResponse>> {
      const checked = await checkHotel(selfServeUser(context), propertyId, hotelId, "check");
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
      const actor = selfServeUser(context);
      const checked = await checkHotel(actor, propertyId, hotelId, "connect");
      if (!checked.ok) return checked.refused;
      const refused = await transaction(async (client) => {
        const written = await client.query(
          `INSERT INTO pms.channex_self_serve_channels(property_id, ota, phase, ota_property_id, connected_by)
           VALUES ($1::uuid, 'booking_com', 'connecting', $2, $3::uuid) ON CONFLICT DO NOTHING`,
          [propertyId, hotelId, actor],
        );
        if (written.rowCount) {
          await auditSelfServe(client, propertyId, { user: actor }, "channel_connect_started", {
            ota: "booking_com",
            hotelId,
          });
          return null;
        }
        const own = await lockSelfServeChannel(client, propertyId, "booking_com");
        return refuseSelfServe(own ? "channel_exists" : "hotel_id_in_use");
      });
      if (refused) return refused;
      // Create, then rooms. Whatever is left waiting, the runner finishes.
      for (let step = 0; step < 2; step++) {
        const moved = await advance(propertyId, "booking_com");
        const refusal = REFUSED.find((code) => code === moved);
        if (refusal) return refuseSelfServe(refusal);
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
      const actor = selfServeUser(context);
      const no = (code: SelfServeAirbnbSignInRefusal) => refuseSelfServe(code);
      if (closed.airbnb) return no(closed.airbnb);
      const scope = await readSelfServeScope(pool, propertyId);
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
        if (there[0] && !(await isOurChannel(pool, propertyId, there[0])))
          return no("channel_not_ours");
        url = await channex.airbnbSignInUrl({
          externalPropertyId: scope.externalPropertyId,
          groupId: await channex.propertyGroup(scope.externalPropertyId),
          // An earlier sign-in that never came back to us left its channel: renewed, never a second one.
          channelId: there[0]?.id ?? null,
          title: selfServeChannelTitle(scope.hotelName, attemptId),
          returnUrl: `${dependencies.pmsWebOrigin}/channel-manager/airbnb-return/${attemptId}`,
          token,
        });
      } catch (error) {
        if (!(error instanceof ChannexChannelError)) throw error;
        return channexUnavailable();
      }
      const stored = await transaction(async (client) => {
        const row = await ensureAirbnbRow(client, propertyId, actor);
        if (row.channexChannelId || row.phase !== "connecting") return false;
        await client.query(
          `INSERT INTO pms.channex_self_serve_airbnb_sign_ins(id, property_id, started_by, token_hash, expires_at)
           VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5)`,
          [attemptId, propertyId, actor, hashOf(token), expiresAt],
        );
        await auditSelfServe(client, propertyId, { user: actor }, "channel_sign_in_started", {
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
      const actor = selfServeUser(context);
      const no = async (code: SelfServeAirbnbSignInRefusal, reason: string = code) => {
        await auditSelfServe(pool, propertyId, { user: actor }, "channel_sign_in_refused", {
          ota: "airbnb",
          attemptId,
          code,
          reason,
        });
        return refuseSelfServe(code);
      };
      const connected = async () => ({
        status: 202 as const,
        body: { channel: await readSelfServeChannel(pool, propertyId, "airbnb") },
      });
      if (closed.airbnb) return no(closed.airbnb);
      const attempt = (
        await pool.query<{
          completed: boolean;
          expired: boolean;
          removed: boolean;
          tokenHash: string;
        }>(
          `SELECT completed_at IS NOT NULL AS completed, expires_at <= clock_timestamp() AS expired,
                  failure_code IS NOT NULL AS removed, token_hash AS "tokenHash"
             FROM pms.channex_self_serve_airbnb_sign_ins WHERE id = $1::uuid AND property_id = $2::uuid`,
          [attemptId, propertyId],
        )
      ).rows[0];
      if (!attempt) {
        const code: SelfServeAirbnbSignInNotFound = "sign_in_not_found";
        return { status: 404, body: { code } };
      }
      if (attempt.completed) return connected();
      // The owner removed the connection since: its old link doesn't bring the account back.
      if (attempt.removed) return no("sign_in_expired", "removed");
      // Airbnb's return has the token only after a finished sign-in.
      if (!token || hashOf(token) !== attempt.tokenHash)
        return no(attempt.expired ? "sign_in_expired" : "sign_in_failed", "no_token");
      const scope = await readSelfServeScope(pool, propertyId);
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
          if (first.rows[0]!.justNow) return channexUnavailable();
          // Signed in, but never on this hotel: Channex kept the account with another one.
          return no("account_in_use", "no_channel");
        }
        if (there.length > 1 || there[0]!.active) return no("channel_exists");
        if (!(await isOurChannel(pool, propertyId, there[0]!))) return no("channel_not_ours");
        channelId = there[0]!.id;
        listings = await channex.airbnbListings(channelId);
      } catch (error) {
        if (!(error instanceof ChannexChannelError)) throw error;
        return channexUnavailable();
      }
      if (!listings.length) return no("no_listings");
      if (!storable(listings)) {
        await no("sign_in_failed", "listings_not_storable");
        return channexUnavailable();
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
        await auditSelfServe(client, propertyId, { user: actor }, "channel_connected", {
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
    ): Promise<{ status: 200 } | SelfServeRefused> {
      const actor = selfServeUser(context);
      const current = await readSelfServeChannel(pool, propertyId, ota);
      if (["not_connected", "connecting"].includes(current.phase))
        return refuseSelfServe("not_connected");
      const open = ["matching", "ready_to_go_live", "live", "paused"];
      const lease = await take(propertyId, ota, (row) => open.includes(row.phase), new Date());
      if (!lease) return refuseSelfServe("channel_busy");
      const release = async <T>(answer: T) => {
        await write(lease, async () => undefined);
        return answer;
      };
      // Revoked, or the set-up taken back: the channel isn't this hotel's to read any more.
      if (!lease.scope || !lease.row.channexChannelId)
        return release(refuseSelfServe("not_connected"));
      let rooms: SelfServeStoredChannelRoom[];
      try {
        rooms =
          ota === "booking_com"
            ? await channex.bookingComRooms(lease.row.otaPropertyId!)
            : await channex.airbnbListings(lease.row.channexChannelId);
      } catch (error) {
        await release(null);
        if (!(error instanceof ChannexChannelError)) throw error;
        return channexUnavailable();
      }
      if (!rooms.length || !storable(rooms)) return release(channexUnavailable());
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
        await auditSelfServe(client, propertyId, { user: actor }, "channel_rooms_read", {
          ota,
          rooms: rooms.length,
        });
      });
      return written && !busy ? { status: 200 } : refuseSelfServe("channel_busy");
    },

    /** Owner's Retry of a stopped connect: the same step again. Other phases have their own. */
    async retryConnecting(
      context: RequestContext,
      propertyId: string,
      ota: ChannelManagerOta,
    ): Promise<SelfServeAnswer<SelfServeChannelResponse>> {
      const actor = selfServeUser(context);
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
        await auditSelfServe(client, propertyId, { user: actor }, "channel_retried", {
          ota,
          problem: row.problem,
        });
        return true;
      });
      if (!retried) return refuseSelfServe("nothing_to_retry");
      return {
        status: 202,
        body: { channel: await readSelfServeChannel(pool, propertyId, ota) },
      };
    },

    advance,

    /** The pilot hotels with a channel still connecting, longest waiting first. */
    async running(limit = 20): Promise<string[]> {
      const pilot = dependencies.pilotIds();
      if (pilot && !pilot.length) return [];
      const never = dependencies.neverIds?.() ?? [];
      const { rows } = await pool.query<{ propertyId: string }>(
        `SELECT property_id::text AS "propertyId" FROM pms.channex_self_serve_channels
          WHERE phase = 'connecting' AND problem IS NULL AND ${selfServeRunnerCondition(2, 3)}
          GROUP BY property_id ORDER BY min(phase_started_at) LIMIT $1`,
        [limit, pilot, never],
      );
      return rows.map((row) => row.propertyId);
    },
  };
}

/**
 * The hotel's Booking.com channels in Channex, for one hotel ID: `own`, ours to take; `leftovers`, ours for another
 * hotel ID; `foreign`, when any of them is neither. Ours means self-serve made it for exactly this hotel, and
 * it's switched off and on no other hotel.
 */
function sort(there: readonly ChannexChannel[], propertyId: string, hotelId: string) {
  const ours = there.filter(
    (channel) => !channel.active && !channel.shared && isOurBookingCom(propertyId, channel),
  );
  return {
    own: ours.find((channel) => channel.otaPropertyId === hotelId)?.id ?? null,
    leftovers: ours.filter((channel) => channel.otaPropertyId !== hotelId),
    foreign: ours.length < there.length,
  };
}

/** What 0584 can hold: 1,000 rooms, 16 KB of rates each, and every room and rate once. The rates' size is
 * taken from a looser text than PostgreSQL's, so it's never underestimated. The go-live check reads with it too. */
export function storable(rooms: readonly SelfServeStoredChannelRoom[]): boolean {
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
async function removeUnconnected(
  client: Client,
  propertyId: string,
  ota: ChannelManagerOta,
  reason: SelfServeConnectFailure,
) {
  const gone = await client.query(
    `DELETE FROM pms.channex_self_serve_channels
      WHERE property_id = $1::uuid AND ota = $2 AND channex_channel_id IS NULL`,
    [propertyId, ota],
  );
  if (gone.rowCount) await endSelfServeChannel(client, propertyId, ota, reason);
}

function hashOf(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}
