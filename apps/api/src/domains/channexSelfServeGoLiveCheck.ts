/**
 * VAY-2658 (self-serve part 4, screen 5): the go-live check as stored, and how it moves the channel. The steps
 * that talk to Channex and the PMS write what they found here, one transaction each; nothing here calls
 * Channex. One check per channel runs at a time: the channel's row is locked for every change, and its phase
 * says `checking` until the check is done.
 *
 * A finished check holds only while `basis` still is what the hotel has now. Go live compares them again
 * (`check_outdated`), so nothing goes out that the owner's check didn't see.
 */
import { createHash, randomUUID } from "node:crypto";
import type {
  ChannelManagerOta,
  SelfServeChannelProblem,
  SelfServeGoLiveBlocker,
  SelfServeGoLiveCheck,
  SelfServeGoLiveCheckRefusal,
} from "@vayada/domain-pms-channex";
import type pg from "pg";

import {
  lockSelfServeChannel,
  readSelfServeMatches,
  selfServeMatchesDocument,
  type SelfServeChannelRow,
} from "./channexSelfServeChannels.js";
import { selfServeMatchesReady } from "./channexSelfServeMatching.js";

type Db = Pick<pg.Pool | pg.PoolClient, "query">;
/** What the steps fill in, each its own part, and the runner's own notes, which the screen never reads. */
export type SelfServeCheckResult = Partial<
  Pick<
    SelfServeGoLiveCheck,
    | "bookings"
    | "availability"
    | "rooms"
    | "priceExample"
    | "priceBelowMinimum"
    | "lowestPriceUnchecked"
    | "roomsWithoutPrice"
    | "roomsWithChangedOffer"
  >
> &
  SelfServeCheckNotes;
/** The runner's notes (channexSelfServeCheck.ts): what Channex confirmed, and when the bookings were asked for and
 * loaded, by the database's clock (the booking jobs it compares with are stamped by it). */
export type SelfServeCheckNotes = Readonly<{
  matchesSent?: true;
  matchesHeld?: true;
  bookingsAskedAt?: string;
  bookingsLoadedAt?: string;
  priceBlockers?: readonly SelfServeGoLiveBlocker[];
  /** The go live that used this check (channexSelfServeGoLive.ts): when its bookings were asked for and loaded, and
   * when it sent the mappings without "no sales" (from then on Booking.com may sell, whatever the answer). */
  goLive?: Readonly<{ bookingsAskedAt?: string; bookingsLoadedAt?: string; openSentAt?: string }>;
}>;
/** One run of a check: Retry runs the same check again, and a step of the run before may still be on its way. */
export type SelfServeCheckRun = Readonly<{ checkId: string; run: string }>;
type CheckRow = Readonly<{
  checkId: string;
  run: string;
  status: "running" | "done";
  basis: string;
  result: SelfServeCheckResult;
  blockers: SelfServeGoLiveBlocker[];
  startedAt: Date;
  finishedAt: Date | null;
}>;

// The run is its start, as text: a Date would lose the microseconds.
const CHECK_COLUMNS = `id::text AS "checkId", started_at::text AS run, status, basis, result, blockers,
  started_at AS "startedAt", finished_at AS "finishedAt"`;

/** The channel's check while it runs, with the runner's notes: what the next step goes on from. */
export async function readRunningSelfServeCheck(
  db: Db,
  propertyId: string,
  ota: ChannelManagerOta,
): Promise<
  | (SelfServeCheckRun &
      Readonly<{ result: SelfServeCheckResult; startedAt: Date; startedBy: string }>)
  | null
> {
  const { rows } = await db.query<
    SelfServeCheckRun & { result: SelfServeCheckResult; startedAt: Date; startedBy: string }
  >(
    `SELECT id::text AS "checkId", started_at::text AS run, result, started_at AS "startedAt",
            started_by::text AS "startedBy"
       FROM pms.channex_self_serve_go_live_checks
      WHERE property_id = $1::uuid AND ota = $2 AND status = 'running'
      ORDER BY started_at DESC, id DESC LIMIT 1`,
    [propertyId, ota],
  );
  return rows[0] ?? null;
}

/** Locks this run of the check for the caller's transaction. False: this run is over, and nothing should be written
 * for it. */
export async function holdSelfServeCheckRun(
  client: Db,
  { checkId, run }: SelfServeCheckRun,
): Promise<boolean> {
  const { rowCount } = await client.query(
    `SELECT 1 FROM pms.channex_self_serve_go_live_checks
      WHERE id = $1::uuid AND started_at = $2::timestamptz AND status = 'running' FOR UPDATE`,
    [checkId, run],
  );
  return rowCount === 1;
}

/** Notes the database's time under `note` in a running check. False: this run is over. */
export async function stampSelfServeCheck(
  client: Db,
  { checkId, run }: SelfServeCheckRun,
  note: "bookingsAskedAt" | "bookingsLoadedAt",
): Promise<boolean> {
  const { rowCount } = await client.query(
    `UPDATE pms.channex_self_serve_go_live_checks
        SET result = result || jsonb_build_object($3::text, clock_timestamp()),
            updated_at = clock_timestamp()
      WHERE id = $1::uuid AND started_at = $2::timestamptz AND status = 'running'`,
    [checkId, run, note],
  );
  return rowCount === 1;
}

/** The go live's notes on the check it went live with (the channel's last one), by the database's clock. */
export async function readSelfServeGoLiveNotes(
  db: Db,
  propertyId: string,
  ota: ChannelManagerOta,
): Promise<NonNullable<SelfServeCheckNotes["goLive"]>> {
  const row = await lastCheck(db, propertyId, ota);
  return row?.result.goLive ?? {};
}

/** Notes the database's time under `note` in the go live's notes, on the channel's last check. */
export async function stampSelfServeGoLive(
  client: Db,
  propertyId: string,
  ota: ChannelManagerOta,
  note: "bookingsAskedAt" | "bookingsLoadedAt" | "openSentAt",
): Promise<void> {
  await client.query(
    `UPDATE pms.channex_self_serve_go_live_checks
        SET result = result || jsonb_build_object('goLive',
              COALESCE(result->'goLive', '{}'::jsonb) || jsonb_build_object($3::text, clock_timestamp())),
            updated_at = clock_timestamp()
      WHERE id = (SELECT id FROM pms.channex_self_serve_go_live_checks
                   WHERE property_id = $1::uuid AND ota = $2 ORDER BY started_at DESC, id DESC LIMIT 1)`,
    [propertyId, ota, note],
  );
}

/** A pause ends the channel's running check, in the caller's transaction with the channel's row locked: it reads
 * `done` with the blocker `check_stopped`, and its steps still on their way write nothing more. */
export async function stopSelfServeCheck(
  client: Db,
  propertyId: string,
  ota: ChannelManagerOta,
): Promise<void> {
  await client.query(
    `UPDATE pms.channex_self_serve_go_live_checks
        SET status = 'done', blockers = '{check_stopped}', finished_at = clock_timestamp(),
            updated_at = clock_timestamp()
      WHERE property_id = $1::uuid AND ota = $2 AND status = 'running'`,
    [propertyId, ota],
  );
}

/** The channel's last check, as the screen reads it. Null before the first one. */
export async function readSelfServeCheck(
  db: Db,
  propertyId: string,
  ota: ChannelManagerOta,
): Promise<SelfServeGoLiveCheck | null> {
  const row = await lastCheck(db, propertyId, ota);
  return row && view(row);
}

async function lastCheck(db: Db, propertyId: string, ota: ChannelManagerOta) {
  const { rows } = await db.query<CheckRow>(
    `SELECT ${CHECK_COLUMNS} FROM pms.channex_self_serve_go_live_checks
      WHERE property_id = $1::uuid AND ota = $2 ORDER BY started_at DESC, id DESC LIMIT 1`,
    [propertyId, ota],
  );
  return rows[0] ?? null;
}

/** Whether every step has said what it found. A check can't pass on a part of them. */
function everyStepDone(result: SelfServeCheckResult): boolean {
  return (
    result.rooms !== undefined &&
    (result.bookings?.status === "ok" || result.bookings?.status === "skipped") &&
    result.availability?.status === "ok" &&
    // The price step answers these together.
    [
      result.priceExample,
      result.priceBelowMinimum,
      result.lowestPriceUnchecked,
      result.roomsWithoutPrice,
      result.roomsWithChangedOffer,
    ].every((answer) => answer !== undefined)
  );
}

function view({ checkId, status, result, blockers, startedAt, finishedAt }: CheckRow) {
  return {
    checkId,
    status,
    startedAt: startedAt.toISOString(),
    finishedAt: finishedAt?.toISOString() ?? null,
    bookings: result.bookings ?? { status: "pending", imported: 0, notPlaced: [] },
    availability: result.availability ?? {
      status: "pending",
      nights: { done: 0, total: 0 },
      through: null,
      mismatchedNights: 0,
    },
    rooms: result.rooms ?? { onChannel: 0, matched: 0, notSold: 0 },
    priceExample: result.priceExample ?? null,
    priceBelowMinimum: result.priceBelowMinimum ?? null,
    lowestPriceUnchecked: result.lowestPriceUnchecked ?? null,
    roomsWithoutPrice: result.roomsWithoutPrice ?? [],
    roomsWithChangedOffer: result.roomsWithChangedOffer ?? [],
    canGoLive: status === "done" && blockers.length === 0 && everyStepDone(result),
    blockers,
  } satisfies SelfServeGoLiveCheck;
}

/**
 * What a check is about, as one hash: the saved matches and markup, the channel's rooms as last read, the
 * published prices, and each placed offer's rate in Channex. Anything that changes what would go out changes it.
 */
export async function selfServeCheckBasis(
  db: Db,
  channel: Pick<SelfServeChannelRow, "propertyId" | "ota" | "markupPercent" | "roomsReadAt">,
): Promise<string> {
  const { propertyId, ota } = channel;
  const matches = selfServeMatchesDocument(
    channel.markupPercent,
    await readSelfServeMatches(db, propertyId, ota),
  );
  const { rows } = await db.query<{ prices: string | null; offers: unknown }>(
    `SELECT (SELECT revision::text FROM pms.pricing_v2_heads WHERE property_id = $1::uuid) AS prices,
            (SELECT jsonb_agg(jsonb_build_array(target.id, target.active_version,
                version.external_rate_plan_id) ORDER BY target.id)
               FROM pms.channex_offer_targets target
               LEFT JOIN pms.channex_offer_target_versions version
                 ON version.target_id = target.id AND version.version = target.active_version
              WHERE target.property_id = $1::uuid AND EXISTS (
                SELECT 1 FROM pms.channex_self_serve_rate_matches placed
                 WHERE placed.property_id = $1::uuid AND placed.ota = $2
                   AND placed.offer_target_id = target.id)) AS offers`,
    [propertyId, ota],
  );
  return createHash("sha256")
    .update(
      JSON.stringify([
        "go-live-check.v1",
        matches,
        channel.roomsReadAt?.toISOString() ?? null,
        rows[0]!.prices,
        rows[0]!.offers,
      ]),
    )
    .digest("hex");
}

type Started =
  | Readonly<{ ok: true; check: SelfServeGoLiveCheck; run: string }>
  | Readonly<{ ok: false; code: SelfServeGoLiveCheckRefusal }>;

/** Starts a check, in the caller's transaction: the channel is `checking` from here until it's done. */
export async function startSelfServeCheck(
  client: Db,
  input: Readonly<{ propertyId: string; ota: ChannelManagerOta; startedBy: string }>,
): Promise<Started> {
  const { propertyId, ota, startedBy } = input;
  const channel = await lockSelfServeChannel(client, propertyId, ota);
  if (!channel || channel.phase === "connecting") return { ok: false, code: "not_connected" };
  // A go live that stopped before Booking.com could sell (nothing sells, the open mappings never went out) can be
  // left for a new check: Retry may never get past what stopped it.
  const stoppedGoLive =
    channel.phase === "going_live" &&
    channel.problem !== null &&
    !channel.selling &&
    !(await readSelfServeGoLiveNotes(client, propertyId, ota)).openSentAt;
  if (["checking", "going_live", "pausing"].includes(channel.phase) && !stoppedGoLive)
    return { ok: false, code: "channel_busy" };
  const matches = await selfServeMatchesReady(client, propertyId, ota);
  if (matches !== "ready") return { ok: false, code: matches };
  const { rows } = await client.query<CheckRow>(
    `INSERT INTO pms.channex_self_serve_go_live_checks(id, property_id, ota, status, started_by, basis, started_at)
     VALUES ($1::uuid, $2::uuid, $3, 'running', $4::uuid, $5, clock_timestamp())
     RETURNING ${CHECK_COLUMNS}`,
    [randomUUID(), propertyId, ota, startedBy, await selfServeCheckBasis(client, channel)],
  );
  await movePhase(client, propertyId, ota, "checking", null);
  return { ok: true, check: view(rows[0]!), run: rows[0]!.run };
}

/**
 * Owner's Retry of a check whose step failed: the same check runs again from its first step. What it found before
 * is dropped, since prices or matches may have changed since. Its matches have to be whole still; if not, the
 * channel goes back to where it stood, so the owner can match again. In the caller's transaction.
 */
export async function resumeSelfServeCheck(
  client: Db,
  propertyId: string,
  ota: ChannelManagerOta,
): Promise<Started | Readonly<{ ok: false; code: "nothing_to_retry" }>> {
  const channel = await lockSelfServeChannel(client, propertyId, ota);
  const check = channel && (await lastCheck(client, propertyId, ota));
  if (channel?.phase !== "checking" || !channel.problem || check?.status !== "done")
    return { ok: false, code: "nothing_to_retry" };
  const matches = await selfServeMatchesReady(client, propertyId, ota);
  if (matches !== "ready") {
    // As when the check's own first step finds it: the check says why the channel went back.
    await client.query(
      `UPDATE pms.channex_self_serve_go_live_checks
          SET blockers = '{matches_incomplete}', updated_at = clock_timestamp() WHERE id = $1::uuid`,
      [check.checkId],
    );
    await movePhase(client, propertyId, ota, selfServePhaseBefore(channel), null);
    return { ok: false, code: matches };
  }
  const { rows } = await client.query<CheckRow>(
    `UPDATE pms.channex_self_serve_go_live_checks
        SET status = 'running', result = '{}', blockers = '{}', basis = $2, finished_at = NULL,
            started_at = clock_timestamp(), updated_at = clock_timestamp()
      WHERE id = $1::uuid RETURNING ${CHECK_COLUMNS}`,
    [check.checkId, await selfServeCheckBasis(client, channel)],
  );
  await movePhase(client, propertyId, ota, "checking", null);
  return { ok: true, check: view(rows[0]!), run: rows[0]!.run };
}

/** What the running check is about from here on: taken again once its first step has read the channel's rooms. In
 * the caller's transaction, with the channel's row locked. False: this run is over. */
export async function rebaseSelfServeCheck(
  client: Db,
  channel: SelfServeChannelRow,
  { checkId, run }: SelfServeCheckRun,
): Promise<boolean> {
  const { rowCount } = await client.query(
    `UPDATE pms.channex_self_serve_go_live_checks SET basis = $3, updated_at = clock_timestamp()
      WHERE id = $1::uuid AND started_at = $2::timestamptz AND status = 'running'`,
    [checkId, run, await selfServeCheckBasis(client, channel)],
  );
  return rowCount === 1;
}

/** Writes what one step found. False: this run is over (a pause ended it, or Retry started another), and nothing is
 * written. */
export async function saveSelfServeCheckStep(
  client: Db,
  { checkId, run }: SelfServeCheckRun,
  found: SelfServeCheckResult,
): Promise<boolean> {
  const { rowCount } = await client.query(
    `UPDATE pms.channex_self_serve_go_live_checks
        SET result = result || $3::jsonb, updated_at = clock_timestamp()
      WHERE id = $1::uuid AND started_at = $2::timestamptz AND status = 'running'`,
    [checkId, run, JSON.stringify(found)],
  );
  return rowCount === 1;
}

/**
 * Ends this run of the check, in the caller's transaction. Without blockers the channel is ready to go live; a step
 * that hasn't answered throws `self_serve_check_incomplete`, and the caller has to end the run with a problem then.
 * With blockers it goes back to where it stood. A step that failed (`problem`) leaves a channel that never went live
 * `checking` for Retry; one that was live goes back to where it stood.
 * False: this run is over (a pause ended it, or Retry started another).
 */
export async function finishSelfServeCheck(
  client: Db,
  input: Readonly<{
    propertyId: string;
    ota: ChannelManagerOta;
    blockers: readonly SelfServeGoLiveBlocker[];
    problem?: SelfServeChannelProblem;
  }> &
    SelfServeCheckRun,
): Promise<boolean> {
  const { propertyId, ota, checkId, run, problem } = input;
  const channel = await lockSelfServeChannel(client, propertyId, ota);
  if (channel?.phase !== "checking") return false;
  const blockers = problem ? [...new Set([...input.blockers, "check_failed"])] : input.blockers;
  const done = (
    await client.query<{ result: SelfServeCheckResult }>(
      `UPDATE pms.channex_self_serve_go_live_checks
          SET status = 'done', blockers = $5::text[], finished_at = clock_timestamp(),
              updated_at = clock_timestamp()
        WHERE id = $1::uuid AND started_at = $2::timestamptz AND property_id = $3::uuid AND ota = $4
          AND status = 'running'
        RETURNING result`,
      [checkId, run, propertyId, ota, blockers],
    )
  ).rows[0];
  if (!done) return false;
  if (!blockers.length && !everyStepDone(done.result))
    throw new Error("self_serve_check_incomplete");
  // A step that failed keeps a channel that never went live `checking` with its problem, for Retry or removal. One
  // that was live goes back to `live` or `paused` (where it can be paused, or checked again): a check that stops
  // for good there would leave it with nothing to press.
  const kept = problem && !channel.liveSince;
  await movePhase(
    client,
    propertyId,
    ota,
    kept
      ? "checking"
      : blockers.length || problem
        ? selfServePhaseBefore(channel)
        : "ready_to_go_live",
    kept ? problem : null,
  );
  return true;
}

/** Whether the channel's last check passed and still holds: nothing it checked changed since. */
export async function selfServeCheckStillHolds(
  client: Db,
  channel: SelfServeChannelRow,
): Promise<boolean> {
  const check = await lastCheck(client, channel.propertyId, channel.ota);
  return (
    !!check && view(check).canGoLive && check.basis === (await selfServeCheckBasis(client, channel))
  );
}

/** Where a channel goes back to from a go live that no longer holds, in the caller's transaction. */
export async function returnSelfServeChannel(client: Db, channel: SelfServeChannelRow) {
  await movePhase(client, channel.propertyId, channel.ota, selfServePhaseBefore(channel), null);
}

/** Whether the last check still lets the channel go live; a check from before a change takes the phase back. */
export async function confirmSelfServeCheck(
  client: Db,
  channel: SelfServeChannelRow,
  checkId: string,
): Promise<"ok" | "check_required" | "check_outdated"> {
  const check = await lastCheck(client, channel.propertyId, channel.ota);
  if (!check || check.checkId !== checkId || !view(check).canGoLive) return "check_required";
  if (
    channel.phase === "ready_to_go_live" &&
    check.basis === (await selfServeCheckBasis(client, channel))
  )
    return "ok";
  if (channel.phase === "ready_to_go_live")
    await movePhase(client, channel.propertyId, channel.ota, selfServePhaseBefore(channel), null);
  return "check_outdated";
}

/** Where a channel stands when no check holds: selling, paused after it was live, or never live. */
export function selfServePhaseBefore(
  channel: Pick<SelfServeChannelRow, "selling" | "liveSince">,
): "live" | "paused" | "matching" {
  return channel.selling ? "live" : channel.liveSince ? "paused" : "matching";
}

async function movePhase(
  client: Db,
  propertyId: string,
  ota: ChannelManagerOta,
  phase: SelfServeChannelRow["phase"],
  problem: SelfServeChannelProblem | null,
) {
  await client.query(
    `UPDATE pms.channex_self_serve_channels
        SET phase = $3, problem = $4, phase_started_at = clock_timestamp(),
            updated_at = clock_timestamp()
      WHERE property_id = $1::uuid AND ota = $2`,
    [propertyId, ota, phase, problem],
  );
}
