/**
 * VAY-2658 (self-serve part 4, screen 5): the go-live check's runner. The owner starts a check; the runner moves it
 * one step at a time, on the API login, and writes what each step found into the check (channexSelfServeGoLiveCheck.ts):
 * 1. rooms: reads the channel's rooms and rates again and takes the check's basis from them. Matches that no longer
 *    fit end the check (`matches_incomplete`).
 * 2. matches (only while the channel doesn't sell): sends the saved matches to Channex with "no sales" on every
 *    mapping and on the channel, then reads the channel back. Only what Channex shows counts: it becomes `applied`.
 * 3. bookings (only while the channel doesn't sell): has Channex fetch the channel's upcoming bookings, then waits
 *    until a whole read of the hotel's booking feed found none of them still on its way.
 * 4. availability: compares Channex's free rooms with the PMS's for the matched rooms, for 12 months.
 * 5. prices: the price example, the lowest price, and what keeps a matched offer from going out right.
 *
 * Each step takes the channel's lease, calls Channex without a database connection, and writes only while it still
 * has the lease (channexSelfServeLease.ts). Every call is safe to repeat. A step that Channex couldn't answer, or that
 * waits for the hotel's own jobs, is tried again on the runner's next turn; after `CHECK_LIMIT_MS` the check stops with
 * the step's problem, and the owner's Retry runs it again from the start. Nothing here switches a channel on or opens
 * a sale: the channel stays off, and every mapping carries "no sales", until go live.
 */
import type { RequestContext } from "@vayada/backend-auth";
import { pricingObject } from "@vayada/domain-pms";
import type {
  ChannelManagerOta,
  SelfServeChannelProblem,
  SelfServeChannelResponse,
  SelfServeGoLiveBlocker,
  SelfServeGoLiveCheckResponse,
} from "@vayada/domain-pms-channex";
import type pg from "pg";

import {
  bookingComMappings,
  channexDerivedOption,
  holdsBookingComMappings,
  holdsChannexDerivedOption,
  type ChannexOfferRate,
} from "../integrations/channexBookingComMappings.js";
import { planChannexOfferConfiguration } from "../integrations/channexOfferConfiguration.js";
import {
  addDays,
  channexCutOffClosedDates,
  readChannexPropertyCutOff,
} from "../integrations/channexPropertyCutOff.js";
import {
  ChannexChannelError,
  type ChannexSelfServeChannelClient,
} from "../integrations/channexSelfServeChannelClient.js";
import { channexPropertyLocalDate } from "./channexInitialAriDate.js";
import { readSelfServeBookings } from "./channexSelfServeBookingsStep.js";
import {
  lockSelfServeChannel,
  markupText,
  readSelfServeChannel,
  readSelfServeMatches,
  replaceSelfServeChannelRooms,
  selfServeMatchesDocument,
  type SelfServeAnswer,
} from "./channexSelfServeChannels.js";
import { storable } from "./channexSelfServeConnect.js";
import {
  finishSelfServeCheck,
  holdSelfServeCheckRun,
  readRunningSelfServeCheck,
  readSelfServeCheck,
  rebaseSelfServeCheck,
  resumeSelfServeCheck,
  saveSelfServeCheckStep,
  stampSelfServeCheck,
  startSelfServeCheck,
  type SelfServeCheckResult,
} from "./channexSelfServeGoLiveCheck.js";
import {
  auditSelfServe,
  createSelfServeLeases,
  isOurBookingCom,
  refuseSelfServe,
  selfServeUser,
  type SelfServeLease,
} from "./channexSelfServeLease.js";
import { selfServeMatchesReady } from "./channexSelfServeMatching.js";
import { readSelfServePriceExample } from "./channexSelfServePriceExample.js";
import { selfServePriceStep } from "./channexSelfServePriceStep.js";
import { lockPublishedPricingRooms } from "./pmsPublishedPricingRooms.js";
import type { PricingPublicationFreshness } from "./pricingPublicationFreshness.js";
import { channexConfigurationMatches } from "./replacementPricingOfferOwners.js";
import { readCurrentPricingSnapshot } from "./replacementPricingSnapshot.js";

/** How long a check may take, from its start (or its Retry), before it stops for the owner's Retry. It waits for a
 * booking-feed pull (every 5 minutes) and for the hotel's sync jobs. */
const CHECK_LIMIT_MS = 30 * 60_000;
/** The most steps one turn runs for one channel; the next turn goes on. */
const STEPS_PER_TURN = 8;
/** The nights compared: today and the next 364, the year the sync keeps in Channex. */
const AVAILABILITY_NIGHTS = 365;
const MANAGEMENT_QUEUE = "pms.channex.management";
const WEBHOOK_QUEUE = "pms.channex.webhooks";

type Client = pg.PoolClient;
type Step = "rooms" | "matches" | "bookings" | "availability" | "prices";
/** What a turn did: moved the check on, waits for Channex or the hotel's jobs, ended it, or found nothing to do. */
export type SelfServeCheckTurn = "moved" | "waiting" | "done" | "idle";

/** The problem a step stops with when Channex refused it, or kept failing until the check's time ran out. */
const PROBLEM: Record<Step, SelfServeChannelProblem> = {
  rooms: "listings_read_failed",
  matches: "matches_write_failed",
  bookings: "bookings_import_failed",
  availability: "availability_check_failed",
  prices: "prices_check_failed",
};

export type ChannexSelfServeCheckDependencies = Readonly<{
  pool: pg.Pool;
  channex: Pick<
    ChannexSelfServeChannelClient,
    | "channel"
    | "bookingComRooms"
    | "bookingComRates"
    | "rateOptions"
    | "updateBookingCom"
    | "loadFutureReservations"
  >;
  /** A Channex GET (free rooms, the property's cut-off). */
  channexGet: (path: string) => Promise<unknown>;
  /** One unit of `currency` in EUR, by the booking page's rates; null without one. */
  toEur: (currency: string) => Promise<number | null>;
  /** Whether the hotel's published prices are still what it has (readPricingPublicationFreshness). */
  freshness: (propertyId: string) => Promise<PricingPublicationFreshness | null>;
  /** The pilot list: a hotel taken off it stops moving (its check stays as it is). */
  pilotIds: () => readonly string[];
  /** The Channel manager's Retry import, as the owner, for the channel's bookings that couldn't be placed
   * (`readSelfServeUnplacedBookingAlerts`): a new check tries them again (the contract's "Check again"). Absent
   * where this API can't import bookings. */
  recoverBookings?: (
    context: RequestContext,
    propertyId: string,
    ota: ChannelManagerOta,
  ) => Promise<void>;
}>;

export function createChannexSelfServeCheck(dependencies: ChannexSelfServeCheckDependencies) {
  const { pool, channex } = dependencies;
  const { transaction, take, write } = createSelfServeLeases(pool);

  /** One step of the channel's running check. */
  async function step(
    propertyId: string,
    ota: ChannelManagerOta,
    now: Date,
  ): Promise<SelfServeCheckTurn> {
    const lease = await take(
      propertyId,
      ota,
      (row) => row.phase === "checking" && !row.problem,
      now,
    );
    if (!lease) return "idle";
    const release = async <T>(turn: T) => {
      await write(lease, async () => undefined);
      return turn;
    };
    const check = await readRunningSelfServeCheck(pool, propertyId, ota);
    if (!check) return release("idle" as const);
    const run = { checkId: check.checkId, run: check.run };
    const late = now.getTime() - check.startedAt.getTime() > CHECK_LIMIT_MS;
    const system = { system: check.startedBy };
    const { row, scope } = lease;
    const found = check.result;

    /** Ends the check with a problem: the channel stays `checking` for Retry. */
    const stop = async (problem: SelfServeChannelProblem, reason: string) => {
      await write(lease, async (client) => {
        if (await finishSelfServeCheck(client, { propertyId, ota, ...run, blockers: [], problem }))
          await auditSelfServe(client, propertyId, system, "go_live_check_stopped", {
            ota,
            checkId: run.checkId,
            problem,
            reason,
          });
      });
      return "done" as const;
    };
    /** Tries again on the next turn, until the check's time is up. */
    const wait = (current: Step, reason: string) =>
      late
        ? stop(reason.startsWith("waiting_") ? "step_timed_out" : PROBLEM[current], reason)
        : release("waiting" as const);
    const save = async (result: SelfServeCheckResult) =>
      (await write(lease, async (client) => {
        await saveSelfServeCheckStep(client, run, result);
      }))
        ? ("moved" as const)
        : ("idle" as const);

    // Airbnb can't be connected yet (connect refuses it), so its check isn't built.
    if (ota !== "booking_com" || !scope || !row.channexChannelId || !row.otaPropertyId)
      return stop("listings_read_failed", "not_connected");
    const channelId = row.channexChannelId;
    const hotelId = row.otaPropertyId;
    // The first step that hasn't answered; null: they all have.
    const current: Step | null = !found.rooms
      ? "rooms"
      : !row.selling && !found.matchesHeld
        ? "matches"
        : !found.bookings
          ? "bookings"
          : !found.availability
            ? "availability"
            : found.priceExample === undefined
              ? "prices"
              : null;

    try {
      // 1. The channel's rooms, read again: the check is about them from here on.
      if (current === "rooms") {
        const rooms = await channex.bookingComRooms(hotelId);
        if (!rooms.length || !storable(rooms))
          return await stop("listings_read_failed", "rooms_unusable");
        let turn: SelfServeCheckTurn = "moved";
        const written = await write(lease, async (client) => {
          // A run that's over (a pause or a Retry since) writes nothing, not even the rooms.
          if (!(await holdSelfServeCheckRun(client, run))) {
            turn = "idle";
            return;
          }
          await replaceSelfServeChannelRooms(client, propertyId, ota, rooms);
          const ready = await selfServeMatchesReady(client, propertyId, ota);
          if (ready !== "ready") {
            turn = "done";
            if (
              await finishSelfServeCheck(client, {
                propertyId,
                ota,
                ...run,
                blockers: ["matches_incomplete"],
              })
            )
              await auditSelfServe(client, propertyId, system, "go_live_check_done", {
                ota,
                checkId: run.checkId,
                blockers: ["matches_incomplete"],
                reason: ready,
              });
            return;
          }
          const locked = (await lockSelfServeChannel(client, propertyId, ota))!;
          if (!(await rebaseSelfServeCheck(client, locked, run))) {
            turn = "idle";
            return;
          }
          const { rooms: counts } = await readSelfServeChannel(client, propertyId, ota);
          await saveSelfServeCheckStep(client, run, { rooms: counts });
        });
        return written ? turn : "idle";
      }

      // 2. The matches, sent to the channel while it's off, and read back.
      if (current === "matches") return await sendMatches(lease, run, system, found);

      // 3. The channel's upcoming bookings, in the PMS.
      if (current === "bookings") {
        if (row.selling)
          return await save({ bookings: { status: "skipped", imported: 0, notPlaced: [] } });
        if (!found.bookingsLoadedAt) {
          if (!found.bookingsAskedAt) {
            const noted = await write(lease, (client) => stamp(client, run, "bookingsAskedAt"), {
              keep: true,
            });
            if (!noted) return "idle";
          }
          // Booking.com's import answers once Channex has fetched them all. Safe to repeat.
          await channex.loadFutureReservations(channelId);
          return (await write(lease, (client) => stamp(client, run, "bookingsLoadedAt")))
            ? "moved"
            : "idle";
        }
        const today = await hotelToday(propertyId, now);
        if (!today) return await stop("bookings_import_failed", "property_timezone_unavailable");
        const bookings = await readSelfServeBookings(pool, {
          propertyId,
          ota,
          askedAt: new Date(found.bookingsAskedAt!),
          loadedAt: new Date(found.bookingsLoadedAt),
          today,
        });
        if (bookings.kind === "waiting")
          return await wait("bookings", `waiting_for_${bookings.for}`);
        return await save({
          bookings: {
            status: bookings.notPlaced.length ? "blocked" : "ok",
            imported: bookings.imported,
            notPlaced: bookings.notPlaced,
          },
        });
      }

      // 4. Channex's free rooms against the PMS's.
      if (current === "availability") {
        const compared = await compareAvailability(
          propertyId,
          ota,
          scope.externalPropertyId,
          row.selling,
          now,
        );
        if (compared.kind === "waiting") return await wait("availability", compared.reason);
        if (compared.kind === "failed")
          return await stop("availability_check_failed", compared.reason);
        return await save({ availability: compared.availability });
      }

      // 5. The prices that would go out.
      if (current === "prices") {
        const details = await channex.channel(channelId);
        if (!details) return await stop("prices_check_failed", "channel_gone");
        const prices = await readPrices(propertyId, ota, now);
        if (prices.kind === "busy") return await wait("prices", "waiting_for_prices");
        const toEur = prices.findings.lowest
          ? await dependencies.toEur(prices.findings.lowest.currency).catch(() => null)
          : null;
        const judged = selfServePriceStep({
          ota,
          freshness: await dependencies.freshness(propertyId),
          findings: prices.findings,
          roomsWithChangedOffer: prices.changed,
          channelCurrency: details.currency,
          toEur,
        });
        if (judged.kind === "busy") return await wait("prices", "waiting_for_prices");
        if (judged.kind === "failed") return await stop(judged.problem, judged.reasons.join(","));
        return await save({ ...judged.result, priceBlockers: judged.blockers });
      }
    } catch (error) {
      if (!current) {
        await release(null);
        throw error;
      }
      const channexError = error instanceof ChannexChannelError ? error : null;
      // Refused: asking again won't change it.
      if (channexError?.kind === "refused")
        return stop(PROBLEM[current], channexError.code ?? channexError.message);
      // Channex couldn't answer, or a write's answer was lost: the next turn reads or sends again (every call is
      // safe to repeat). Anything else is logged by the runner and tried again too. Either way only until the
      // check's time is up: then it stops, with a code only (an error's text may quote data).
      if (late)
        return stop(
          PROBLEM[current],
          channexError?.message ?? (error as { code?: string }).code ?? "internal_error",
        );
      if (channexError) return wait(current, channexError.message);
      await release(null);
      throw error;
    }

    // Every step has answered: the check ends, ready or with its blockers.
    const blockers: SelfServeGoLiveBlocker[] = [
      ...(found.bookings?.status === "blocked" ? (["booking_not_placed"] as const) : []),
      ...(found.availability?.status === "mismatch" ? (["availability_mismatch"] as const) : []),
      ...(found.priceBlockers ?? []),
    ];
    await write(lease, async (client) => {
      if (await finishSelfServeCheck(client, { propertyId, ota, ...run, blockers }))
        await auditSelfServe(client, propertyId, system, "go_live_check_done", {
          ota,
          checkId: run.checkId,
          blockers,
        });
    });
    return "done";
  }

  async function stamp(
    client: Client,
    run: Parameters<typeof stampSelfServeCheck>[1],
    note: "bookingsAskedAt" | "bookingsLoadedAt",
  ) {
    await stampSelfServeCheck(client, run, note);
  }

  /**
   * Sends the saved matches with "no sales" on every mapping and on the channel, then reads the channel back. The
   * whole set goes in one call (Channex replaces a channel's mappings as a whole). Only a read-back that shows
   * exactly what was sent counts: it is written as `applied`, in the same transaction as the step.
   */
  async function sendMatches(
    lease: SelfServeLease,
    run: Parameters<typeof saveSelfServeCheckStep>[1],
    system: { system: string },
    found: SelfServeCheckResult,
  ): Promise<SelfServeCheckTurn> {
    const { propertyId, ota, channexChannelId: channelId, otaPropertyId: hotelId } = lease.row;
    const stop = async (reason: string) => {
      await write(lease, async (client) => {
        if (
          await finishSelfServeCheck(client, {
            propertyId,
            ota,
            ...run,
            blockers: [],
            problem: "matches_write_failed",
          })
        )
          await auditSelfServe(client, propertyId, system, "go_live_check_stopped", {
            ota,
            checkId: run.checkId,
            problem: "matches_write_failed",
            reason,
          });
      });
      return "done" as const;
    };
    const channel = await channex.channel(channelId!);
    if (!channel) return stop("channel_gone");
    // A channel that never went live is off in Channex. A paused one stays on with "no sales" on the channel and
    // every mapping (the pause decided on 2026-12-13), and this send keeps that.
    const mayBeOn = lease.row.liveSince !== null;
    // Only the channel self-serve made for this hotel ID, on this hotel alone.
    if (
      (channel.active && !mayBeOn) ||
      channel.shared ||
      channel.otaPropertyId !== hotelId ||
      !isOurBookingCom(propertyId, channel)
    )
      return stop(channel.active && !mayBeOn ? "channel_on" : "channel_not_ours");
    const markup = markupText(lease.row.markupPercent);
    const matches = await readSelfServeMatches(pool, propertyId, ota);
    const channelRates = await channex.bookingComRates(hotelId!);
    const offerRates: ChannexOfferRate[] = [];
    for (const { offerId, ratePlanId } of await readPlacedRates(propertyId, ota)) {
      if (!ratePlanId) continue;
      offerRates.push({ offerId, ...(await channex.rateOptions(ratePlanId)) });
    }
    const planned = bookingComMappings({
      matches: matches.filter((match) => match.roomTypeId !== null),
      channelRates,
      offerRates,
      markupPercent: markup,
      stopSell: true,
    });
    // What the owner matched can't be mapped (a channel rate without guest counts, none in common with ours, or
    // a rate gone from either side): the channel goes back to matching, where the owner can change it. A
    // problem would leave it in `checking`, where nothing can be saved, and Retry would end the same way.
    if (planned.kind === "unusable") {
      await write(lease, async (client) => {
        if (
          await finishSelfServeCheck(client, {
            propertyId,
            ota,
            ...run,
            blockers: ["matches_incomplete"],
          })
        )
          await auditSelfServe(client, propertyId, system, "go_live_check_done", {
            ota,
            checkId: run.checkId,
            blockers: ["matches_incomplete"],
            reason: planned.reason,
            externalRoomId: planned.externalRoomId,
            externalRateId: planned.externalRateId,
          });
      });
      return "done";
    }
    const derivedOption = channexDerivedOption({ markupPercent: markup, stopSell: true });
    // Noted once per run, before the first send; a send again is the same set.
    if (!found.matchesSent) {
      let over = false;
      const noted = await write(
        lease,
        async (client) => {
          // A run that's over sends nothing.
          over = !(await saveSelfServeCheckStep(client, run, { matchesSent: true }));
          if (over) return;
          await auditSelfServe(client, propertyId, system, "go_live_check_matches_sent", {
            ota,
            checkId: run.checkId,
            mappings: planned.ratePlans.length,
          });
        },
        { keep: true },
      );
      if (!noted) return "idle";
      if (over) {
        await write(lease, async () => undefined);
        return "idle";
      }
    }
    let lost: ChannexChannelError | null = null;
    try {
      await channex.updateBookingCom(channel, planned.ratePlans, derivedOption);
    } catch (error) {
      if (!(error instanceof ChannexChannelError) || error.kind !== "unknown") throw error;
      lost = error;
    }
    const after = await channex.channel(channelId!);
    const held =
      after !== null &&
      (!after.active || mayBeOn) &&
      holdsBookingComMappings(planned.ratePlans, after.ratePlans) &&
      holdsChannexDerivedOption(derivedOption, after.settings);
    // Channex doesn't show it (yet), whether or not its answer was lost: the next turn sends it again, until the
    // check's time is up.
    if (!held) throw lost ?? new ChannexChannelError("unknown", "channel_update_not_held");
    const applied = selfServeMatchesDocument(markup, matches);
    return (await write(lease, async (client) => {
      if (!(await saveSelfServeCheckStep(client, run, { matchesHeld: true }))) return;
      await client.query(
        `UPDATE pms.channex_self_serve_channels
            SET applied = $3::jsonb, changes_pending = false, updated_at = clock_timestamp()
          WHERE property_id = $1::uuid AND ota = $2`,
        [propertyId, ota, JSON.stringify(applied)],
      );
      await auditSelfServe(client, propertyId, system, "go_live_check_matches_held", {
        ota,
        checkId: run.checkId,
        mappings: planned.ratePlans.length,
      });
    }))
      ? "moved"
      : "idle";
  }

  /**
   * After a check of a channel that doesn't sell started: the bookings an earlier check couldn't place are imported
   * again (Retry import, as the owner), so its bookings step waits for them and judges them anew. A failure leaves
   * them as they are, and the check names them.
   */
  async function recoverBookings(
    context: RequestContext,
    propertyId: string,
    ota: ChannelManagerOta,
  ) {
    if (!dependencies.recoverBookings) return;
    const channel = await readSelfServeChannel(pool, propertyId, ota);
    if (channel.selling || channel.phase !== "checking") return;
    await dependencies.recoverBookings(context, propertyId, ota).catch((error: unknown) => {
      console.warn("Self-serve go-live check could not retry the bookings it couldn't place.", {
        propertyId,
        error: error instanceof Error ? error.message.slice(0, 200) : "unknown",
      });
    });
  }

  /** Each placed offer's rate in Channex (null: it has none yet). */
  async function readPlacedRates(propertyId: string, ota: ChannelManagerOta) {
    const { rows } = await pool.query<{ offerId: string; ratePlanId: string | null }>(
      `SELECT DISTINCT target.id::text AS "offerId", version.external_rate_plan_id AS "ratePlanId"
         FROM pms.channex_self_serve_rate_matches placed
         JOIN pms.channex_offer_targets target ON target.id = placed.offer_target_id
         LEFT JOIN pms.channex_offer_target_versions version
           ON version.target_id = target.id AND version.version = target.active_version
        WHERE placed.property_id = $1::uuid AND placed.ota = $2
        ORDER BY 1`,
      [propertyId, ota],
    );
    return rows;
  }

  async function hotelToday(propertyId: string, now: Date): Promise<string | null> {
    const { rows } = await pool.query<{ timeZone: string | null }>(
      `SELECT timezone AS "timeZone" FROM hotel_catalog.property_locations WHERE property_id = $1::uuid`,
      [propertyId],
    );
    return channexPropertyLocalDate(rows[0]?.timeZone, now);
  }

  /**
   * Channex's free rooms against the PMS's, for every matched room and the year the sync keeps in Channex. While a
   * sync or a booking of the hotel is on its way, the two differ for a while on their own: it waits. Nights that
   * Channex's cut-off closed show 0 there and aren't compared. A matched room that has no room in Channex counts
   * every night of it as wrong. While the channel sells, only nights where Channex shows more count.
   */
  async function compareAvailability(
    propertyId: string,
    ota: ChannelManagerOta,
    externalPropertyId: string,
    selling: boolean,
    now: Date,
  ) {
    const busy = await pool.query(
      `SELECT 1 FROM platform.jobs
        WHERE status IN ('pending', 'running')
          AND (property_id = $1::uuid OR payload->>'propertyId' = $1::text)
          AND ((queue_name = $2 AND job_type = 'channex.sync_ari')
            OR (queue_name = $3 AND job_type IN ('channex.ingest-booking', 'channex.resync-bookings')))
        LIMIT 1`,
      [propertyId, MANAGEMENT_QUEUE, WEBHOOK_QUEUE],
    );
    if (busy.rowCount) return { kind: "waiting" as const, reason: "waiting_for_sync" };
    const today = await hotelToday(propertyId, now);
    if (!today) return { kind: "failed" as const, reason: "property_timezone_unavailable" };
    const through = addDays(today, AVAILABILITY_NIGHTS - 1);
    const { rows } = await pool.query<{
      externalRoomTypeId: string | null;
      date: string;
      count: number;
    }>(
      `WITH matched AS (
         SELECT DISTINCT room_type_id FROM pms.channex_self_serve_room_matches
          WHERE property_id = $1::uuid AND ota = $5 AND room_type_id IS NOT NULL)
       SELECT mapping.external_room_type_id AS "externalRoomTypeId", day.stay_date::text AS date,
              day.available_count AS count
         FROM pms.inventory_days day
         JOIN matched ON matched.room_type_id = day.room_type_id
         LEFT JOIN LATERAL (
           SELECT mapping.external_room_type_id FROM pms.channel_room_type_mappings mapping
             JOIN pms.channel_connections connection ON connection.id = mapping.connection_id
              AND connection.provider = 'channex' AND connection.external_property_id = $4
            WHERE mapping.property_id = day.property_id AND mapping.room_type_id = day.room_type_id
              AND mapping.status = 'active'
            LIMIT 1) mapping ON true
        WHERE day.property_id = $1::uuid AND day.stay_date BETWEEN $2::date AND $3::date
        ORDER BY 2, 1`,
      [propertyId, today, through, externalPropertyId, ota],
    );
    let closedThrough: string | null;
    try {
      const cutOff = await readChannexPropertyCutOff(externalPropertyId, (_method, path) =>
        dependencies.channexGet(path),
      );
      closedThrough = channexCutOffClosedDates(cutOff, now)?.through ?? null;
    } catch {
      throw new ChannexChannelError("unavailable", "cut_off_read");
    }
    const nights = rows.filter((night) => closedThrough === null || night.date > closedThrough);
    if (!nights.length) return { kind: "failed" as const, reason: "no_nights" };
    const first = nights[0]!.date;
    const last = nights[nights.length - 1]!.date;
    let shown: Record<string, unknown>;
    try {
      shown = availabilityOf(
        await dependencies.channexGet(
          `/api/v1/availability?${new URLSearchParams({
            "filter[property_id]": externalPropertyId,
            "filter[date][gte]": first,
            "filter[date][lte]": last,
          })}`,
        ),
      );
    } catch {
      throw new ChannexChannelError("unavailable", "availability_read");
    }
    const mismatchedNights = nights.filter((night) => {
      if (!night.externalRoomTypeId) return true;
      const dates = Object.hasOwn(shown, night.externalRoomTypeId)
        ? shown[night.externalRoomTypeId]
        : undefined;
      const count = exactCount(
        pricingObject(dates) && Object.hasOwn(dates, night.date) ? dates[night.date] : undefined,
      );
      // While the channel sells, a booking can be in Channex before the feed brings it here: fewer free rooms
      // there is that, for a while. More is never right: rooms could be sold twice.
      return count === null || (selling ? count > night.count : count !== night.count);
    }).length;
    return {
      kind: "found" as const,
      availability: {
        status: mismatchedNights ? ("mismatch" as const) : ("ok" as const),
        nights: { done: nights.length, total: nights.length },
        through: last,
        mismatchedNights,
      },
    };
  }

  /**
   * The price example and what keeps a matched offer from going out right, in one read-only transaction: the
   * published rooms as the send sells them (a room sold cut to a lowered guest limit gets no new rate, so it needs
   * "Save prices"), and each placed offer's rate against what the send would plan for it now (meals, guests or
   * currency changed). Busy: another change held the hotel's prices just now.
   */
  async function readPrices(propertyId: string, ota: ChannelManagerOta, now: Date) {
    const client = await pool.connect();
    try {
      // Writes nothing (it ends in a rollback), but takes the same row locks as the send's reader.
      await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
      await client.query("SET LOCAL lock_timeout = '2s'");
      const example = await readSelfServePriceExample(client, { propertyId, ota, now });
      const snapshot = await readCurrentPricingSnapshot(client, propertyId);
      const selling = snapshot && (await lockPublishedPricingRooms(client, propertyId, snapshot));
      const { rows } = await client.query<{
        roomTypeId: string;
        roomTypeName: string;
        offerId: string;
        configuration: unknown;
      }>(
        `SELECT DISTINCT target.room_type_id::text AS "roomTypeId", room.name AS "roomTypeName",
                target.offer_id AS "offerId", version.configuration
           FROM pms.channex_self_serve_rate_matches placed
           JOIN pms.channex_offer_targets target ON target.id = placed.offer_target_id
           JOIN pms.room_types room ON room.id = target.room_type_id
           JOIN pms.channex_offer_target_versions version
             ON version.target_id = target.id AND version.version = target.active_version
          WHERE placed.property_id = $1::uuid AND placed.ota = $2`,
        [propertyId, ota],
      );
      await client.query("ROLLBACK");
      const cut = new Set(selling?.cut ?? []);
      const changed: string[] = [];
      const cutRooms: string[] = [];
      for (const placed of rows) {
        if (cut.has(placed.roomTypeId)) {
          cutRooms.push(placed.roomTypeName);
          continue;
        }
        const room = selling?.rooms.find((one) => one.roomTypeId === placed.roomTypeId);
        // A room that sells nothing now has no price to send: the price example names it.
        if (!room) continue;
        // The rate's own main guest count: the one it was planned with.
        const plan = planChannexOfferConfiguration(
          room,
          placed.offerId,
          primaryOccupancy(placed.configuration),
        );
        if (!channexConfigurationMatches(plan, placed.configuration))
          changed.push(placed.roomTypeName);
      }
      return {
        kind: "read" as const,
        changed,
        findings: {
          example: example.example,
          lowest: example.lowest,
          skipped: [
            ...example.skipped,
            ...[...new Set(cutRooms)].map((roomTypeName) => ({ roomTypeName, reason: "room_cut" })),
          ],
        },
      };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      // 55P03: a lock the read waits for is held by a save just now; 40001: a save changed a row it locks since the
      // read began.
      if (["55P03", "40001"].includes((error as { code?: string }).code ?? ""))
        return { kind: "busy" as const };
      throw error;
    } finally {
      client.release();
    }
  }

  return {
    /** POST …/go-live-check: starts a check (202), which the runner moves on. Only Booking.com can be connected. */
    async start(
      context: RequestContext,
      propertyId: string,
      ota: ChannelManagerOta,
    ): Promise<SelfServeAnswer<SelfServeGoLiveCheckResponse>> {
      if (ota !== "booking_com") return { status: 404, body: { code: "self_serve_unavailable" } };
      const actor = selfServeUser(context);
      const started = await transaction(async (client) => {
        const answer = await startSelfServeCheck(client, { propertyId, ota, startedBy: actor });
        if (answer.ok)
          await auditSelfServe(client, propertyId, { user: actor }, "go_live_check_started", {
            ota,
            checkId: answer.check.checkId,
          });
        return answer;
      });
      if (!started.ok) return refuseSelfServe(started.code);
      // Only for a check that started: each alert has 3 rounds, which the Channel manager's button shares. The
      // bookings step waits for these imports (it needs a whole feed read after its own).
      await recoverBookings(context, propertyId, ota);
      return { status: 202, body: { check: started.check } };
    },

    /** GET …/go-live-check: the channel's last check; null before the first. */
    async read(
      propertyId: string,
      ota: ChannelManagerOta,
    ): Promise<SelfServeAnswer<SelfServeGoLiveCheckResponse>> {
      return { status: 200, body: { check: await readSelfServeCheck(pool, propertyId, ota) } };
    },

    /** Owner's Retry of a check that stopped with a problem: the same check runs again from its first step. When its
     * matches no longer fit, the channel goes back to where it stood instead, so the owner can match again. */
    async retry(
      context: RequestContext,
      propertyId: string,
      ota: ChannelManagerOta,
    ): Promise<SelfServeAnswer<SelfServeChannelResponse>> {
      const actor = selfServeUser(context);
      const resumed = await transaction(async (client) => {
        const answer = await resumeSelfServeCheck(client, propertyId, ota);
        if (answer.ok || answer.code !== "nothing_to_retry")
          await auditSelfServe(client, propertyId, { user: actor }, "go_live_check_retried", {
            ota,
            outcome: answer.ok ? "running" : answer.code,
          });
        return answer;
      });
      if (!resumed.ok && resumed.code === "nothing_to_retry")
        return refuseSelfServe("nothing_to_retry");
      if (resumed.ok) await recoverBookings(context, propertyId, ota);
      return { status: 202, body: { channel: await readSelfServeChannel(pool, propertyId, ota) } };
    },

    /** Moves the channel's running check on, step by step, until it waits or ends. */
    async advance(
      propertyId: string,
      ota: ChannelManagerOta,
      now = new Date(),
    ): Promise<SelfServeCheckTurn> {
      let turn: SelfServeCheckTurn = "idle";
      const began = Date.now();
      for (let steps = 0; steps < STEPS_PER_TURN; steps += 1) {
        // Each step's lease runs from its own start: a turn can take minutes (the bookings import alone up to 2).
        turn = await step(propertyId, ota, new Date(now.getTime() + Date.now() - began));
        if (turn !== "moved") return turn;
      }
      return turn;
    },

    /** The pilot hotels with a check running, longest waiting first. */
    async running(limit = 20): Promise<string[]> {
      const pilot = dependencies.pilotIds();
      if (!pilot.length) return [];
      const { rows } = await pool.query<{ propertyId: string }>(
        `SELECT property_id::text AS "propertyId" FROM pms.channex_self_serve_channels
          WHERE phase = 'checking' AND problem IS NULL AND property_id = ANY($2::uuid[])
          GROUP BY property_id ORDER BY min(phase_started_at) LIMIT $1`,
        [limit, pilot],
      );
      return rows.map((row) => row.propertyId);
    },
  };
}

/** Channex's free rooms by room and night, as its availability read answers them. */
function availabilityOf(response: unknown): Record<string, unknown> {
  if (
    !pricingObject(response) ||
    Object.hasOwn(response, "errors") ||
    !pricingObject(response.data) ||
    (response.meta !== undefined &&
      (!pricingObject(response.meta) ||
        (response.meta.warnings !== undefined &&
          (!Array.isArray(response.meta.warnings) || response.meta.warnings.length !== 0))))
  )
    throw new Error("availability_unreadable");
  return response.data;
}

function exactCount(value: unknown): number | null {
  if (typeof value === "number") return Number.isSafeInteger(value) && value >= 0 ? value : null;
  if (typeof value !== "string" || !/^(0|[1-9]\d*)$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

/** The guest count a stored rate configuration marks as its main one; NaN without exactly one. */
function primaryOccupancy(configuration: unknown): number {
  const options = pricingObject(configuration) ? configuration.options : undefined;
  const primary = (Array.isArray(options) ? options : []).filter(
    (option) => pricingObject(option) && option.is_primary === true,
  ) as { occupancy?: unknown }[];
  return primary.length === 1 && typeof primary[0]!.occupancy === "number"
    ? primary[0]!.occupancy
    : Number.NaN;
}
