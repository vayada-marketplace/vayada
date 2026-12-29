/**
 * VAY-2658 (self-serve part 4, screens 5 and 6): go live and pause, moved on by the API's runner one step at a time.
 *
 * Go live (the owner's press, with the last check's id; the check must still hold), in this one order (decided
 * 2026-12-16): Booking.com sells nothing until the last step.
 * 1. A channel that doesn't sell (never live, or paused): the checked matches with "no sales" on every mapping and
 *    on the channel, then the channel switched on once Channex has nothing against it (`readiness`).
 * 2. Its upcoming bookings imported again, and every one placed.
 * 3. Every mapped rate open on the hotel's current binding, no price sync on its way, and no future night whose
 *    newest price send Channex didn't confirm.
 * 4. Last: the mappings and the channel without "no sales" (the markup kept), read back. Only then `selling`, `live`.
 * A channel that already sells (going live with changes) skips 1 and 2: its new mappings go out in 4. A rate the
 * channel had mapped and the matches leave out stays mapped with "no sales" in 1 and 4 (VAY-2712): Booking.com would
 * otherwise go on selling it at the last values Channex sent. Once 4's open send went out, Retry sends it again
 * without closing first (Booking.com may be selling already), unless the channel was switched off since.
 *
 * Pause (decided 2026-12-13): "no sales" on the channel and on every mapping Channex has now, everything else kept
 * as it is, read back; the channel stays switched on, so bookings already made keep arriving. `paused` only once
 * Channex shows it. It needs nothing but the channel, so nothing about Booking.com's rates or ours can stop it. It
 * may overtake a go live from the moment its open mappings went out (they may sell, whatever Channex answered). A
 * pause that stops with a problem emails the ops recipient (`pauseStopped`, VAY-2712): the owner can't stop sales.
 *
 * Each step takes the channel's lease, calls Channex without a database connection, and writes only while it
 * still has the lease (channexSelfServeLease.ts). Every call is safe to repeat. A refusal stops the step with its
 * problem; anything else is tried again on the next turn, until `STEP_LIMIT_MS` after the press (or Retry). Retry
 * runs the stopped step again.
 */
import type { RequestContext } from "@vayada/backend-auth";
import type {
  ChannelManagerOta,
  SelfServeChannelProblem,
  SelfServeChannelResponse,
} from "@vayada/domain-pms-channex";
import type pg from "pg";

import {
  ChannexChannelError,
  type ChannexSelfServeChannelClient,
} from "../integrations/channexSelfServeChannelClient.js";
import { channexPropertyLocalDate } from "./channexInitialAriDate.js";
import { readSelfServeBookings } from "./channexSelfServeBookingsStep.js";
import type { SelfServePauseStopped } from "./channexSelfServePauseAlert.js";
import {
  lockSelfServeChannel,
  markupText,
  readSelfServeChannel,
  readSelfServeMatches,
  selfServeMatchesDocument,
  type SelfServeAnswer,
  type SelfServeChannelRow,
  type SelfServeMatchesDocument,
} from "./channexSelfServeChannels.js";
import {
  confirmSelfServeCheck,
  readSelfServeGoLiveNotes,
  returnSelfServeChannel,
  selfServeCheckStillHolds,
  stampSelfServeGoLive,
  stopSelfServeCheck,
} from "./channexSelfServeGoLiveCheck.js";
import {
  auditSelfServe,
  createSelfServeLeases,
  refuseSelfServe,
  selfServeUser,
} from "./channexSelfServeLease.js";
import {
  holdsSelfServeMappings,
  holdsStopSales,
  notOurSelfServeChannel,
  planSelfServeMappings,
  type SelfServeMappingsPlan,
} from "./channexSelfServeMappingsSend.js";
import { selfServeRunnerCondition } from "./channexSelfServeHotels.js";

/** How long a go live or a pause keeps trying, from the press or Retry, before it stops for the owner's Retry. It
 * waits for a booking-feed pull (every 5 minutes) and for the hotel's price syncs. */
const STEP_LIMIT_MS = 30 * 60_000;
const STEPS_PER_TURN = 8;
/** After a go live's open send, how long it may still land in Channex (a 15 s call, then Channex's own work). */
const LATE_SEND_MS = 2 * 60_000;
const MANAGEMENT_QUEUE = "pms.channex.management";

type Turn = "moved" | "waiting" | "done" | "idle";

export type ChannexSelfServeGoLiveDependencies = Readonly<{
  pool: pg.Pool;
  channex: Pick<
    ChannexSelfServeChannelClient,
    | "channel"
    | "bookingComRates"
    | "rateOptions"
    | "updateBookingCom"
    | "readiness"
    | "activate"
    | "loadFutureReservations"
    | "stopSalesBookingCom"
  >;
  /** The pilot list: a hotel taken off it stops moving. */
  pilotIds: () => readonly string[] | null;
  /** Hotels the runner never moves, also with every hotel open (channexSelfServeHotels.ts). */
  neverIds?: () => readonly string[];
  /** VAY-2712: tells vayada staff that a pause stopped (`createSelfServePauseStoppedAlert`). */
  pauseStopped?: (stopped: SelfServePauseStopped) => Promise<void>;
}>;

export function createChannexSelfServeGoLive(dependencies: ChannexSelfServeGoLiveDependencies) {
  const { pool, channex } = dependencies;
  const { transaction, take, write } = createSelfServeLeases(pool);

  async function step(propertyId: string, ota: ChannelManagerOta, now: Date): Promise<Turn> {
    const lease = await take(
      propertyId,
      ota,
      (row) => (row.phase === "going_live" || row.phase === "pausing") && !row.problem,
      now,
    );
    if (!lease) return "idle";
    const { row, scope } = lease;
    const system = { system: lease.connectedBy };
    const pausing = row.phase === "pausing";
    const late = now.getTime() - row.phaseStartedAt.getTime() > STEP_LIMIT_MS;
    const release = async <T>(turn: T) => {
      await write(lease, async () => undefined);
      return turn;
    };
    /** Stops the step with its problem, for the owner's Retry. */
    const stop = async (problem: SelfServeChannelProblem, reason: string) => {
      // The owner can't stop sales then: say so where we look, and tell staff (below).
      if (pausing)
        console.error("Self-serve pause stopped: Booking.com may keep selling.", {
          propertyId,
          ota,
          problem,
          reason,
        });
      const stopped = await write(lease, async (client) => {
        await client.query(
          `UPDATE pms.channex_self_serve_channels SET problem = $3, updated_at = clock_timestamp()
            WHERE property_id = $1::uuid AND ota = $2`,
          [propertyId, ota, problem],
        );
        await auditSelfServe(
          client,
          propertyId,
          system,
          pausing ? "pause_stopped" : "go_live_stopped",
          { ota, problem, reason },
        );
      });
      // Only the step that wrote the problem tells staff; the email needs no database connection.
      if (stopped && pausing && dependencies.pauseStopped)
        await dependencies
          .pauseStopped({
            propertyId,
            ota,
            hotelId: row.otaPropertyId,
            problem,
            reason,
            startedAt: row.phaseStartedAt,
          })
          .catch((error: unknown) =>
            console.error("Self-serve pause stopped: the staff email failed.", {
              propertyId,
              ota,
              error: error instanceof Error ? error.message : String(error),
            }),
          );
      return "done" as const;
    };
    // The problem the step stops with; each step of the go live names its own.
    let problem: SelfServeChannelProblem = pausing ? "pause_failed" : "activation_failed";
    const wait = (reason: string) =>
      late
        ? stop(reason.startsWith("waiting_") ? "step_timed_out" : problem, reason)
        : release("waiting" as const);

    // A pause needs nothing but the channel: never the hotel's set-up, Booking.com's rates or ours.
    if (
      ota !== "booking_com" ||
      !row.channexChannelId ||
      !row.otaPropertyId ||
      (!pausing && !scope)
    )
      return stop(problem, "not_connected");
    const channelId = row.channexChannelId;
    const hotelId = row.otaPropertyId;

    try {
      const channel = await channex.channel(channelId);
      if (!channel) return await stop(problem, "channel_gone");
      const foreign = notOurSelfServeChannel(propertyId, ota, hotelId, channel);
      if (foreign) return await stop(problem, foreign);

      /** Sends `plan` unless Channex holds it already, and reads it back. Not shown: the next turn sends it again.
       * `on`: the channel must be switched on too (selling needs both). */
      const send = async (plan: SelfServeMappingsPlan, base = channel, on = false) => {
        if (plan.planned.kind !== "mappings") throw new Error("unusable mappings sent");
        if (holdsSelfServeMappings(plan, base) && (!on || base.active)) return;
        let lost: ChannexChannelError | null = null;
        try {
          await channex.updateBookingCom(base, plan.planned.ratePlans, plan.derivedOption);
        } catch (error) {
          if (!(error instanceof ChannexChannelError) || error.kind !== "unknown") throw error;
          lost = error;
        }
        const after = await channex.channel(channelId);
        if (!after || !holdsSelfServeMappings(plan, after) || (on && !after.active))
          throw lost ?? new ChannexChannelError("unknown", "channel_update_not_held");
      };

      if (pausing) {
        // "No sales" on the channel and every mapping Channex has, whatever Booking.com or our rates look like now.
        const mappings = Array.isArray(channel.ratePlans) ? channel.ratePlans.length : 0;
        if (!holdsStopSales(channel, mappings)) {
          let lost: ChannexChannelError | null = null;
          try {
            await channex.stopSalesBookingCom(channel);
          } catch (error) {
            if (!(error instanceof ChannexChannelError) || error.kind !== "unknown") throw error;
            lost = error;
          }
          const after = await channex.channel(channelId);
          if (!after || !holdsStopSales(after, mappings))
            throw lost ?? new ChannexChannelError("unknown", "channel_pause_not_held");
        }
        // A go live's open send without an answer may still land in Channex: "paused" only once Channex shows no
        // sales after it can't any more (each turn reads and sends again until then).
        const opened = (await readSelfServeGoLiveNotes(pool, propertyId, ota)).openSentAt;
        if (opened && now.getTime() - Date.parse(opened) < LATE_SEND_MS)
          return release("waiting" as const);
        await write(lease, async (client) => {
          // A go live whose open mappings went out may have sold: it counts as having been live.
          const { rowCount } = await client.query(
            `UPDATE pms.channex_self_serve_channels
                SET selling = false, live_since = COALESCE(live_since, clock_timestamp()), phase = 'paused',
                    problem = NULL, phase_started_at = clock_timestamp(), updated_at = clock_timestamp()
              WHERE property_id = $1::uuid AND ota = $2 AND phase = 'pausing'`,
            [propertyId, ota],
          );
          if (rowCount)
            await auditSelfServe(client, propertyId, system, "channel_paused", { ota, mappings });
        });
        return "done";
      }

      // The set the owner's check saw: go live confirmed it hasn't changed since.
      const matches = await savedMatches(row);
      const notes = await readSelfServeGoLiveNotes(pool, propertyId, ota);
      // 4's open send went out, and the channel is still on: Booking.com may sell already. A Retry sends it again
      // rather than closing first; the bookings were placed before it went out, the prices are checked again.
      const reopen = !!notes.openSentAt && channel.active;
      if (!row.selling && !reopen) {
        // 1. Switched on, with "no sales" everywhere.
        const closed = await planSelfServeMappings({
          db: pool,
          channex,
          hotelId,
          matches,
          stopSell: true,
          current: channel.ratePlans,
        });
        if (closed.planned.kind === "unusable") return await stop(problem, closed.planned.reason);
        // While the bookings and prices are waited for, every turn makes sure Channex still shows "no sales".
        await send(closed);
        if (!channel.active) {
          // Booking.com hasn't accepted Channex for this hotel yet, for example: that can take days.
          const against = await channex.readiness(channelId);
          if (against.length) return await stop(problem, [...new Set(against)].join(","));
          await channex.activate(channelId);
          const on = await channex.channel(channelId);
          if (!on?.active) throw new ChannexChannelError("unknown", "channel_activate_not_shown");
          await write(
            lease,
            (client) =>
              auditSelfServe(client, propertyId, system, "channel_switched_on", { ota, channelId }),
            { keep: true },
          );
        }

        // 2. The bookings Channex has for it, every one placed.
        problem = "bookings_import_failed";
        if (!notes.bookingsLoadedAt) {
          if (!notes.bookingsAskedAt) {
            const noted = await write(
              lease,
              (client) => stampSelfServeGoLive(client, propertyId, ota, "bookingsAskedAt"),
              { keep: true },
            );
            if (!noted) return "idle";
          }
          await channex.loadFutureReservations(channelId);
          return (await write(lease, (client) =>
            stampSelfServeGoLive(client, propertyId, ota, "bookingsLoadedAt"),
          ))
            ? "moved"
            : "idle";
        }
        const today = await hotelToday(propertyId, now);
        if (!today) return await stop(problem, "property_timezone_unavailable");
        const bookings = await readSelfServeBookings(pool, {
          propertyId,
          ota,
          askedAt: new Date(notes.bookingsAskedAt!),
          loadedAt: new Date(notes.bookingsLoadedAt),
          today,
        });
        if (bookings.kind === "waiting") return await wait(`waiting_for_${bookings.for}`);
        // The owner places them (the Channel manager's cards), then Retry reads them again.
        if (bookings.notPlaced.length) return await stop(problem, "booking_not_placed");
      }

      // 3. The mapped rates' prices are in Channex.
      problem = "send_failed";
      const offers = await offersReady(propertyId, matches);
      if (offers !== "ready") return await wait(`waiting_for_${offers}`);

      // 4. Last: no "no sales" any more.
      const open = await planSelfServeMappings({
        db: pool,
        channex,
        hotelId,
        matches,
        stopSell: false,
        current: channel.ratePlans,
      });
      if (open.planned.kind === "unusable") return await stop(problem, open.planned.reason);
      // From here on Booking.com may sell, whatever Channex answers: noted first, so the owner can pause.
      // A pause pressed meanwhile overtakes it: nothing more goes out.
      let overtaken = false;
      const noted = await write(
        lease,
        async (client) => {
          overtaken = (await lockSelfServeChannel(client, propertyId, ota))?.phase !== "going_live";
          if (!overtaken) await stampSelfServeGoLive(client, propertyId, ota, "openSentAt");
        },
        { keep: true },
      );
      if (!noted) return "idle";
      if (overtaken) return release("idle" as const);
      await send(open, (await channex.channel(channelId)) ?? channel, true);
      await write(lease, async (client) => {
        const { rowCount } = await client.query(
          `UPDATE pms.channex_self_serve_channels
              SET live_since = CASE WHEN selling THEN live_since ELSE clock_timestamp() END,
                  selling = true, phase = 'live', problem = NULL, applied = $3::jsonb,
                  closed_on_channel = $4::jsonb, changes_pending = false,
                  phase_started_at = clock_timestamp(), updated_at = clock_timestamp()
            WHERE property_id = $1::uuid AND ota = $2 AND phase = 'going_live'`,
          [propertyId, ota, JSON.stringify(matches), JSON.stringify(open.closed)],
        );
        if (rowCount)
          await auditSelfServe(client, propertyId, system, "channel_live", {
            ota,
            mappings: open.planned.kind === "mappings" ? open.planned.ratePlans.length : 0,
            closed: open.closed.length,
            markupPercent: matches.markupPercent,
          });
      });
      return "done";
    } catch (error) {
      const channexError = error instanceof ChannexChannelError ? error : null;
      if (channexError?.kind === "refused")
        return stop(problem, channexError.code ?? channexError.message);
      if (late)
        return stop(
          problem,
          channexError?.message ?? (error as { code?: string }).code ?? "internal_error",
        );
      if (channexError) return wait(channexError.message);
      await release(null);
      throw error;
    }
  }

  async function savedMatches(row: SelfServeChannelRow): Promise<SelfServeMatchesDocument> {
    return selfServeMatchesDocument(
      markupText(row.markupPercent),
      await readSelfServeMatches(pool, row.propertyId, row.ota),
    );
  }

  async function hotelToday(propertyId: string, now: Date): Promise<string | null> {
    const { rows } = await pool.query<{ timeZone: string | null }>(
      `SELECT timezone AS "timeZone" FROM hotel_catalog.property_locations WHERE property_id = $1::uuid`,
      [propertyId],
    );
    return channexPropertyLocalDate(rows[0]?.timeZone, now);
  }

  /**
   * Whether the mapped rates' prices are in Channex: every one open on the hotel's current binding (a new version
   * closes it until it passed its check), no price sync and no send of theirs on its way, and no night from the
   * hotel's today whose newest price send Channex didn't confirm (VAY-2702 sends those again).
   */
  async function offersReady(
    propertyId: string,
    matches: SelfServeMatchesDocument,
  ): Promise<"ready" | "rates" | "sync" | "prices"> {
    const targets = [
      ...new Set(matches.rooms.flatMap((room) => room.rates.map((rate) => rate.offerId!))),
    ];
    const { rows } = await pool.query<{ closed: boolean; syncing: boolean; unconfirmed: boolean }>(
      `WITH mapped AS (
         SELECT target.id, target.sales_state, version.binding_generation, version.external_property_id,
                version.external_rate_plan_id, connection.binding_generation AS current_generation
           FROM unnest($2::uuid[]) AS wanted(id)
           LEFT JOIN pms.channex_offer_targets target ON target.id = wanted.id
           LEFT JOIN pms.channex_offer_target_versions version
             ON version.target_id = target.id AND version.version = target.active_version
           LEFT JOIN pms.channel_connections connection ON connection.id = target.connection_id
            AND connection.connection_status = 'connected')
       SELECT
         EXISTS (SELECT 1 FROM mapped WHERE sales_state IS DISTINCT FROM 'open'
           OR binding_generation IS NULL OR binding_generation IS DISTINCT FROM current_generation) AS closed,
         EXISTS (SELECT 1 FROM platform.jobs WHERE status IN ('pending', 'running')
           AND (property_id = $1::uuid OR payload->>'propertyId' = $1::text)
           AND queue_name = $3 AND job_type = 'channex.sync_ari') AS syncing,
         EXISTS (SELECT 1 FROM pms.channex_offer_ari_deliveries send JOIN mapped ON mapped.id = send.target_id
            WHERE send.state = 'unresolved')
         OR EXISTS (SELECT 1 FROM pms.channex_offer_ari_attempts attempt
            JOIN mapped ON mapped.binding_generation = attempt.binding_generation
             AND mapped.external_property_id = attempt.external_property_id
             AND mapped.external_rate_plan_id = attempt.external_rate_plan_id
            WHERE attempt.state = 'unresolved')
         OR EXISTS (SELECT 1 FROM (
           SELECT DISTINCT ON (night.external_rate_plan_id, night.service_date)
                  COALESCE(send.reconciliation_evidence->>'completionBasis' = 'finished_task_fifo', false)
                    AS confirmed
             FROM pms.channex_offer_ari_delivery_dates night
             JOIN pms.channex_offer_ari_deliveries send ON send.id = night.delivery_id
             JOIN mapped ON mapped.binding_generation = night.binding_generation
              AND mapped.external_property_id = night.external_property_id
              AND mapped.external_rate_plan_id = night.external_rate_plan_id
            WHERE (send.state = 'released' OR (send.state = 'reconciled'
                AND send.reconciliation_evidence->>'completionBasis' IN ('finished_task_fifo', 'unverified')))
              AND night.service_date >= (SELECT (now() AT TIME ZONE COALESCE(location.timezone, 'UTC'))::date
                FROM (SELECT 1) one LEFT JOIN hotel_catalog.property_locations location
                  ON location.property_id = $1::uuid)
            ORDER BY night.external_rate_plan_id, night.service_date, send.created_at DESC, send.id DESC) newest
           WHERE NOT newest.confirmed) AS unconfirmed`,
      [propertyId, targets, MANAGEMENT_QUEUE],
    );
    const found = rows[0]!;
    return found.closed ? "rates" : found.syncing ? "sync" : found.unconfirmed ? "prices" : "ready";
  }

  /** The channel's answer after a press. */
  const channelAnswer = async (
    propertyId: string,
    ota: ChannelManagerOta,
  ): Promise<SelfServeAnswer<SelfServeChannelResponse>> => ({
    status: 202,
    body: { channel: await readSelfServeChannel(pool, propertyId, ota) },
  });

  return {
    /** POST …/go-live (202): the last check's id, which still has to hold. */
    async goLive(
      context: RequestContext,
      propertyId: string,
      ota: ChannelManagerOta,
      checkId: string,
    ): Promise<SelfServeAnswer<SelfServeChannelResponse>> {
      if (ota !== "booking_com") return { status: 404, body: { code: "self_serve_unavailable" } };
      const actor = selfServeUser(context);
      const answer = await transaction(async (client) => {
        const channel = await lockSelfServeChannel(client, propertyId, ota);
        if (!channel) return "check_required" as const;
        if (["checking", "going_live", "pausing"].includes(channel.phase))
          return "channel_busy" as const;
        // An outdated check also takes the phase back: this transaction commits either way.
        const confirmed = await confirmSelfServeCheck(client, channel, checkId);
        if (confirmed !== "ok") return confirmed;
        await client.query(
          `UPDATE pms.channex_self_serve_channels
              SET phase = 'going_live', problem = NULL, phase_started_at = clock_timestamp(),
                  updated_at = clock_timestamp()
            WHERE property_id = $1::uuid AND ota = $2`,
          [propertyId, ota],
        );
        await auditSelfServe(client, propertyId, { user: actor }, "go_live_started", {
          ota,
          checkId,
          selling: channel.selling,
        });
        return "ok" as const;
      });
      return answer === "ok" ? channelAnswer(propertyId, ota) : refuseSelfServe(answer);
    },

    /** POST …/pause (202 `pausing`): whenever the channel sells; it ends a running check. */
    async pause(
      context: RequestContext,
      propertyId: string,
      ota: ChannelManagerOta,
    ): Promise<SelfServeAnswer<SelfServeChannelResponse>> {
      const actor = selfServeUser(context);
      const answer = await transaction(async (client) => {
        const channel = await lockSelfServeChannel(client, propertyId, ota);
        if (!channel) return "not_live" as const;
        // A go live whose open mappings went out may sell already, whatever Channex answered.
        const openSent =
          channel.phase === "going_live" &&
          !!(await readSelfServeGoLiveNotes(client, propertyId, ota)).openSentAt;
        if (!channel.selling && !openSent) return "not_live" as const;
        // Only a pause that runs; a stopped one can be pressed again. A go live of a channel that sells (or whose
        // open mappings went out) is overtaken: its last step writes only while it's still `going_live`.
        if (!channel.problem && channel.phase === "pausing") return "channel_busy" as const;
        if (channel.phase === "checking") await stopSelfServeCheck(client, propertyId, ota);
        await client.query(
          `UPDATE pms.channex_self_serve_channels
              SET phase = 'pausing', problem = NULL, phase_started_at = clock_timestamp(),
                  updated_at = clock_timestamp()
            WHERE property_id = $1::uuid AND ota = $2`,
          [propertyId, ota],
        );
        await auditSelfServe(client, propertyId, { user: actor }, "pause_started", {
          ota,
          from: channel.phase,
        });
        return "ok" as const;
      });
      return answer === "ok" ? channelAnswer(propertyId, ota) : refuseSelfServe(answer);
    },

    /** Owner's Retry of a go live or a pause that stopped with a problem: the same step again. */
    async retry(
      context: RequestContext,
      propertyId: string,
      ota: ChannelManagerOta,
    ): Promise<SelfServeAnswer<SelfServeChannelResponse>> {
      const actor = selfServeUser(context);
      const retried = await transaction(async (client) => {
        const channel = await lockSelfServeChannel(client, propertyId, ota);
        if (!channel?.problem || (channel.phase !== "going_live" && channel.phase !== "pausing"))
          return false;
        // A go live goes on only with what the owner's check saw. Changed since (prices, matches, rates): back to
        // where the channel stood, to check again. Not once its open mappings went out: then it may sell already.
        if (
          channel.phase === "going_live" &&
          !(await readSelfServeGoLiveNotes(client, propertyId, ota)).openSentAt &&
          !(await selfServeCheckStillHolds(client, channel))
        ) {
          await returnSelfServeChannel(client, channel);
          await auditSelfServe(client, propertyId, { user: actor }, "go_live_outdated", {
            ota,
            problem: channel.problem,
          });
          return true;
        }
        await client.query(
          `UPDATE pms.channex_self_serve_channels
              SET problem = NULL, phase_started_at = clock_timestamp(), updated_at = clock_timestamp()
            WHERE property_id = $1::uuid AND ota = $2`,
          [propertyId, ota],
        );
        await auditSelfServe(client, propertyId, { user: actor }, "channel_retried", {
          ota,
          phase: channel.phase,
          problem: channel.problem,
        });
        return true;
      });
      return retried ? channelAnswer(propertyId, ota) : refuseSelfServe("nothing_to_retry");
    },

    /** Moves the channel's go live or pause on, step by step, until it waits or ends. */
    async advance(propertyId: string, ota: ChannelManagerOta, now = new Date()): Promise<Turn> {
      let turn: Turn = "idle";
      const began = Date.now();
      for (let steps = 0; steps < STEPS_PER_TURN; steps += 1) {
        turn = await step(propertyId, ota, new Date(now.getTime() + Date.now() - began));
        if (turn !== "moved") return turn;
      }
      return turn;
    },

    /** The pilot hotels with a go live or a pause running, longest waiting first. */
    async running(limit = 20): Promise<string[]> {
      const pilot = dependencies.pilotIds();
      if (pilot && !pilot.length) return [];
      const never = dependencies.neverIds?.() ?? [];
      const { rows } = await pool.query<{ propertyId: string }>(
        `SELECT property_id::text AS "propertyId" FROM pms.channex_self_serve_channels
          WHERE phase IN ('going_live', 'pausing') AND problem IS NULL AND ${selfServeRunnerCondition(2, 3)}
          -- A pause first: it stops sales.
          GROUP BY property_id ORDER BY bool_or(phase = 'pausing') DESC, min(phase_started_at) LIMIT $1`,
        [limit, pilot, never],
      );
      return rows.map((row) => row.propertyId);
    },
  };
}
