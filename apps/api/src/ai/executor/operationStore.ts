// The record of every AI change (VAY-2524; design note §4.6): one platform.ai_operations row,
// written before anything runs. Only the executor of AI changes moves a row on: an Ask-first change
// waits as "pending" for the person's Yes, the Yes starts it for exactly one caller under a lease,
// the run records each step and finishes it, and a run whose lease ran out is taken over and run
// again with the same keys. A retried or regenerated tool call with the same arguments, in the same
// request scope, gets the same operation back, never a second change: also once the change has run
// and moved its record on, since the versions vayada read for it are kept but are not the ask.
//
// "failed" means the change certainly did not happen (refused, or nothing was sent). An outcome the
// executor can't be sure of stays "running", so the recovery job runs it again with the same keys;
// after MAX_ATTEMPTS it gives up ("failed", gave_up).
import { createHash, randomBytes } from "node:crypto";

import pg from "pg";

import type { ChangeAction } from "../actions/defineChangeAction.js";
import { mcpAccountCapsOf } from "../mcp/mcpChangePolicy.js";

/** How long an Ask-first change waits for the person's answer at most (plan 3.4.2). */
export const PENDING_ANSWER_MS = 15 * 60_000;
/**
 * How long after it ended a retry (a resent call, a regenerated step, a resume) joins a change that
 * ended done, declined, revoked, with AI switched off, or failed after it sent a request or gave up:
 * within its request scope (the in-app turn), and only if nothing new was asked in the same
 * conversation or connection after it ended. A pending or running change is always joined (until a
 * pending one expires).
 */
export const RETRY_JOIN_MS = 10 * 60_000;
/** The same, for a request without a scope (MCP): only quick resends join. */
export const UNSCOPED_RETRY_JOIN_MS = 2 * 60_000;
/** Runs taken over this often give up. */
export const MAX_ATTEMPTS = 5;
export const MAX_STEPS = 20;
/** The table keeps at most 32 KB of `jsonb::text`; JSON text grows by at most half in it. */
const MAX_ARGUMENT_BYTES = 16_384;
const MAX_JSON_BYTES = 32_768;
/** The table keeps undo state up to 8 KB of `jsonb::text`; kept JSON stays well below. */
const MAX_UNDO_STATE_BYTES = 4_096;
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

export type AiOperationStatus = "pending" | "running" | "done" | "failed" | "closed";
export type AiOperationCloseReason =
  | "declined"
  | "expired"
  | "revoked"
  | "ai_switched_off"
  | "changed";

/** One request a run made: never its answer text. */
export type AiOperationStep = {
  step: number;
  requestId: string;
  idempotencyKeySha256: string;
  statusCode: number;
  at: string;
};

export type AiOperation = {
  id: string;
  organizationId: string;
  propertyId: string;
  userId: string;
  surface: "mcp" | "in_app";
  connectionId: string | null;
  conversationId: string | null;
  requestScope: string | null;
  client: string;
  action: string;
  actionVersion: number;
  group: "ask" | "do";
  businessKey: string;
  arguments: Record<string, unknown>;
  status: AiOperationStatus;
  closeReason: AiOperationCloseReason | null;
  expiresAt: string | null;
  previewSha256: string | null;
  /**
   * The current lease's token (new at every start and take-over), only for the caller that won the
   * start or took the run over; null for everyone else.
   */
  leaseOwner: string | null;
  leaseExpiresAt: string | null;
  attempts: number;
  stepCursor: number;
  steps: AiOperationStep[];
  result: unknown;
  errorCode: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  /** An undo (VAY-2559): the change it undoes. */
  undoesOperationId: string | null;
  /** What the record was before the change, where its answer can't tell (ai/undo/inverses.ts). */
  undoState: Record<string, unknown> | null;
};

/** A change an AI asked for, its arguments already checked against the action's input. */
export type ProposedChange = {
  organizationId: string;
  propertyId: string;
  userId: string;
  surface: "mcp" | "in_app";
  /** The MCP connection (mcp) or the in-app conversation (in_app). */
  connectionId?: string;
  conversationId?: string;
  /**
   * What tells a retry from a new request once a change has ended: the in-app turn (a regenerated
   * step stays in its turn; a new question is a new turn). A pending or running change is joined
   * from any scope, so one change never has two live cards.
   */
  requestScope?: string;
  client: string;
  action: Pick<ChangeAction, "name" | "version" | "group">;
  /** The AI's arguments: with who, where and the action, the business key. */
  arguments: Record<string, unknown>;
  /**
   * The record's versions vayada read when the AI asked (the action's preconditions, VAY-2524):
   * kept with the arguments for the run, never in the business key, so a retry finds the change
   * also after it ran. A pending change that kept other versions is closed as changed and asked
   * anew.
   */
  versions?: Readonly<Record<string, unknown>>;
  /** The route's own preview the Yes binds to, and its expiry if sooner than 15 minutes. */
  previewSha256?: string;
  expiresInMs?: number;
  /**
   * What the record was before (VAY-2559), read with the versions: kept for the change's Undo,
   * never in the business key. One that can't be kept is dropped (the change has no Undo then).
   */
  undoState?: Readonly<Record<string, unknown>>;
};

/**
 * The undo of a done change (VAY-2559): its inverse, run at once as the person who pressed Undo,
 * on the change's own property and channel.
 */
export type ProposedUndo = {
  undoes: AiOperation;
  /** Who pressed Undo: the person, or the token's user on MCP. */
  userId: string;
  client: string;
  action: Pick<ChangeAction, "name" | "version">;
  /** The inverse's request input, with the versions the change left behind. */
  arguments: Record<string, unknown>;
};

export type AiChangeListQuery = {
  organizationId: string;
  /** Only this person's changes. */
  userId?: string;
  propertyId?: string;
  /**
   * Only changes that wait for an answer at this time, or that ended done after this time (the
   * Undo window's start).
   */
  only?: { waitingAt: Date } | { doneAfter: Date };
  /** The page after this change (the last one of the page before). */
  before?: { createdAt: string; id: string };
  limit: number;
};

export type AiChangeListRow = {
  change: AiOperation;
  latestUndo: AiOperation | null;
  /** Once undone: that undo's newest undo (its Redo); null if none. */
  latestRedo?: AiOperation | null;
  /** The person the AI acted for, as their account names them; null when it can't be read. */
  person: { name: string | null; email: string } | null;
  /** Where the next page starts: the exact creation time (microseconds), not createdAt's. */
  cursor: { createdAt: string; id: string };
};

/** Who wants a run: a lease token is made from it at every start and take-over. */
export type AiOperationHolder = { holder: string; ms: number };

export type AiOperationStore = {
  /**
   * The live or just-ended operation of this change (see RETRY_JOIN_MS), or a new pending one.
   * Throws for arguments that are not plain JSON or name another property.
   */
  propose(change: ProposedChange, now: Date): Promise<{ operation: AiOperation; created: boolean }>;
  /**
   * What a retry of this change joins, as `propose` joins it: a running change, or an ended one
   * (done, declined, revoked, AI switched off, failed after sending) in its scope and window; never
   * a pending one, and nothing is written. For an ask whose record is gone, maybe because that run
   * made it go (a block it released): the retry gets that outcome.
   */
  findRun(change: ProposedChange, now: Date): Promise<AiOperation | null>;
  /**
   * Starts a pending change for exactly one caller (`won`); every other caller gets the row as it
   * is (a running change: join it). An unanswered change past its expiry is closed as expired.
   * Null for an unknown id.
   */
  start(
    id: string,
    holder: AiOperationHolder,
    now: Date,
  ): Promise<{ operation: AiOperation; won: boolean } | null>;
  /**
   * A change saved without a Yes (a draft, decision 250; an AI app's MCP change, decision 279a):
   * starts it at once, leased like a started change, for exactly one caller (`won`). A retry of
   * the same tool call (running, or ended in its window) gets that change instead, as `propose`
   * joins one. A new MCP change over its hotel account's caps throws AiChangeCapError.
   */
  startNow(
    change: ProposedChange,
    holder: AiOperationHolder,
    now: Date,
  ): Promise<{ operation: AiOperation; won: boolean }>;
  /** Runs whose lease ran out, now leased to this holder; runs out of attempts give up. */
  takeOverExpired(holder: AiOperationHolder, now: Date, limit: number): Promise<AiOperation[]>;
  /** False once the lease is no longer this token's (taken over or finished). */
  renewLease(id: string, leaseOwner: string, ms: number, now: Date): Promise<boolean>;
  /** Records a step, replacing an earlier record of the same step (a replay after a take-over). */
  recordStep(id: string, leaseOwner: string, step: AiOperationStep): Promise<boolean>;
  /** A result too large to keep is not kept: the change still counts as done. */
  finish(
    id: string,
    leaseOwner: string,
    outcome: { status: "done"; result: unknown } | { status: "failed"; errorCode: string },
    now: Date,
  ): Promise<boolean>;
  /**
   * Closes a pending change that never ran (an expired one as "expired", whatever the reason
   * given); null if it is not pending any more.
   */
  closePending(id: string, reason: AiOperationCloseReason, now: Date): Promise<AiOperation | null>;
  /** Closes pending changes nobody answered in time; returns how many. */
  expirePending(now: Date, limit: number): Promise<number>;
  /**
   * Starts the undo of a done change for exactly one caller (`won`, leased like a started change);
   * every other caller gets the undo that is running or done. A failed undo changed nothing, so
   * another may start.
   */
  startUndo(
    undo: ProposedUndo,
    holder: AiOperationHolder,
    now: Date,
  ): Promise<{ operation: AiOperation; won: boolean }>;
  /**
   * The undo of a change that counts: the running or done one if there is one (at most one), else
   * the newest; null if none.
   */
  findUndo(operationId: string): Promise<AiOperation | null>;
  /** The hotel's time zone, from its location: Undo counts nights on its calendar. */
  propertyTimeZone(propertyId: string): Promise<string | null>;
  /**
   * An account's AI changes, newest first, each with its newest undo (VAY-2559: the AI changes
   * list). Undos are not listed on their own.
   */
  listChanges(query: AiChangeListQuery): Promise<AiChangeListRow[]>;
  find(id: string): Promise<AiOperation | null>;
  end(): Promise<void>;
};

/** A database error without the row it was about (rows hold arguments, which can hold text). */
/** VAY-2663: a new MCP change its hotel account's daily cap leaves no place for; nothing stored. */
export class AiChangeCapError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AiChangeCapError";
  }
}

/**
 * VAY-2663: an account's MCP changes of some actions in the last 24 hours. Counted inside the
 * insert's transaction, under a lock per account, so parallel calls take the places one by one.
 * A failed run may still have sent something, so it counts; a change that never ran (closed),
 * and an undo, don't.
 */
const MCP_ACCOUNT_CAP_COUNT = `
  SELECT count(*)::int AS made FROM platform.ai_operations
   WHERE organization_id = $1::uuid AND surface = 'mcp' AND action = ANY($2::text[])
     AND undoes_operation_id IS NULL AND status <> 'closed'
     AND created_at > $3::timestamptz - interval '1 day'`;

export class AiOperationStoreError extends Error {
  constructor(
    message: string,
    readonly code?: string,
    readonly constraint?: string,
  ) {
    super(message);
    this.name = "AiOperationStoreError";
  }
}

/**
 * The arguments as they are stored: plain JSON, no NUL and no broken characters (the database
 * refuses those, quoting the text), small enough for the table.
 */
export function storedArguments(value: Record<string, unknown>): {
  json: string;
  parsed: Record<string, unknown>;
} {
  let json: string | undefined;
  try {
    json = JSON.stringify(value);
  } catch {
    throw new AiOperationStoreError("AI change arguments are not JSON");
  }
  const parsed: unknown = json === undefined ? undefined : JSON.parse(json);
  if (!json || !parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new AiOperationStoreError("AI change arguments must be an object");
  }
  if (Buffer.byteLength(json) > MAX_ARGUMENT_BYTES) {
    throw new AiOperationStoreError("AI change arguments are too large");
  }
  if (!cleanText(parsed)) throw new AiOperationStoreError("AI change arguments hold broken text");
  return { json, parsed: parsed as Record<string, unknown> };
}

/** Undo state as it is stored: plain JSON within the table's limit, else none (no Undo). */
function keptUndoState(value: Readonly<Record<string, unknown>> | undefined): string | null {
  if (!value) return null;
  try {
    const { json } = storedArguments({ ...value });
    return Buffer.byteLength(json) <= MAX_UNDO_STATE_BYTES ? json : null;
  } catch {
    return null;
  }
}

/** True when no string in the value holds NUL or half a surrogate pair. */
function cleanText(node: unknown): boolean {
  return typeof node === "string"
    ? !LONE_SURROGATE.test(node) && !node.includes("\u0000")
    : Array.isArray(node)
      ? node.every(cleanText)
      : node !== null && typeof node === "object"
        ? Object.entries(node).every(([key, child]) => cleanText(key) && cleanText(child))
        : true;
}

/**
 * Who asked, where (the conversation or connection), for which action, with which arguments. The
 * request scope is not part of it: it only decides whether an ended change is joined.
 */
export function operationBusinessKey(change: ProposedChange): string {
  return createHash("sha256")
    .update(
      canonicalJson([
        change.organizationId,
        change.propertyId,
        change.userId,
        change.surface,
        change.connectionId ?? null,
        change.conversationId ?? null,
        change.action.name,
        change.action.version,
        // Exactly what is stored: dates as their JSON text, no undefined members.
        storedArguments(change.arguments).parsed,
      ]),
    )
    .digest("hex");
}

/** JSON with every object's keys sorted, so equal values hash alike. For parsed JSON only. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .map(
        (key) => `${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`,
      )
      .join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

const COLUMNS = `
  id, organization_id AS "organizationId", property_id AS "propertyId", user_id AS "userId",
  surface, connection_id AS "connectionId", conversation_id AS "conversationId",
  request_scope AS "requestScope", client, action, action_version AS "actionVersion",
  action_group AS "group", business_key AS "businessKey", arguments, status,
  close_reason AS "closeReason", expires_at AS "expiresAt", preview_sha256 AS "previewSha256",
  lease_owner AS "leaseOwner", lease_expires_at AS "leaseExpiresAt", attempts,
  step_cursor AS "stepCursor", steps, result, error_code AS "errorCode", created_at AS "createdAt",
  started_at AS "startedAt", finished_at AS "finishedAt",
  undoes_operation_id AS "undoesOperationId", undo_state AS "undoState"`;
const TIMES = ["expiresAt", "leaseExpiresAt", "createdAt", "startedAt", "finishedAt"] as const;
const HOLDER = /^[A-Za-z0-9._-]{1,64}$/;
const TOKEN = /^[A-Za-z0-9:._-]{1,128}$/;
const ERROR_CODE = /^[a-z][a-z0-9_]{0,63}$/;
const SHA256 = /^[0-9a-f]{64}$/;

type Row = Omit<AiOperation, (typeof TIMES)[number]> & Record<(typeof TIMES)[number], Date | null>;

/** The row as callers see it: the lease token only for the lease holder (`withLease`). */
function toOperation(row: Row, withLease = false): AiOperation {
  const operation = { ...row } as unknown as AiOperation;
  if (!withLease) operation.leaseOwner = null;
  for (const field of TIMES) {
    const value = row[field];
    (operation as Record<string, unknown>)[field] = value ? value.toISOString() : null;
  }
  return operation;
}

/** A fresh lease token for this holder, and the lease's end. */
function newLease(holder: AiOperationHolder, now: Date): { token: string; until: string } {
  if (!HOLDER.test(holder.holder)) throw new AiOperationStoreError("AI change holder is invalid");
  return {
    token: `${holder.holder}:${randomBytes(8).toString("hex")}`,
    until: leaseUntil(holder.ms, now),
  };
}

function leaseUntil(ms: number, now: Date): string {
  if (!Number.isSafeInteger(ms) || ms < 1) throw new AiOperationStoreError("AI lease is invalid");
  return new Date(now.getTime() + ms).toISOString();
}

function positive(limit: number): number {
  if (!Number.isSafeInteger(limit) || limit < 1) throw new AiOperationStoreError("bad limit");
  return limit;
}

type Queryable = {
  query<T extends pg.QueryResultRow>(text: string, values?: unknown[]): Promise<pg.QueryResult<T>>;
};

/** Runs a statement; a database error loses its row detail before anyone logs it. */
async function run<T extends pg.QueryResultRow>(
  db: Queryable,
  text: string,
  values: unknown[],
): Promise<pg.QueryResult<T>> {
  try {
    return await db.query<T>(text, values);
  } catch (error) {
    const { code, constraint } = (error ?? {}) as { code?: string; constraint?: string };
    throw new AiOperationStoreError(
      `AI operation store query failed${code ? ` (${code}${constraint ? ` ${constraint}` : ""})` : ""}`,
      code,
      constraint,
    );
  }
}

/**
 * The row a retry of `business_key` ($1) joins, newest first: `live` rows always, ended ones within
 * the join window ($2: the earliest end) and their request scope ($3), as RETRY_JOIN_MS says.
 */
const joinableSql = (live: string) =>
  `SELECT ${COLUMNS} FROM platform.ai_operations operation
    WHERE business_key = $1
      AND (${live}
           OR (finished_at > $2::timestamptz
               AND request_scope IS NOT DISTINCT FROM $3
               AND (status = 'done'
                    OR (status = 'closed'
                        AND close_reason IN ('declined', 'revoked', 'ai_switched_off'))
                    -- It sent a request, or gave up (nobody knows if it changed anything).
                    OR (status = 'failed'
                        AND (jsonb_array_length(steps) > 0 OR error_code = 'gave_up')))
               -- A retry comes before anything new is asked in its conversation or
               -- connection after it ended ("block, release, block again" asks again);
               -- its own turn's other changes don't count.
               AND NOT EXISTS (
                 SELECT 1 FROM platform.ai_operations later
                  WHERE later.user_id = operation.user_id
                    AND later.connection_id IS NOT DISTINCT FROM operation.connection_id
                    AND later.conversation_id IS NOT DISTINCT FROM operation.conversation_id
                    AND later.created_at > operation.finished_at
                    AND (operation.request_scope IS NULL
                         OR later.request_scope IS DISTINCT FROM operation.request_scope))))
    ORDER BY created_at DESC
    LIMIT 1`;
const joinableValues = (businessKey: string, change: ProposedChange, now: Date) => [
  businessKey,
  new Date(
    now.getTime() - (change.requestScope ? RETRY_JOIN_MS : UNSCOPED_RETRY_JOIN_MS),
  ).toISOString(),
  change.requestScope ?? null,
];

export function createPgAiOperationStore(config: {
  connectionString: string;
  max?: number;
  pool?: pg.Pool;
}): AiOperationStore {
  if (!config.pool && !config.connectionString.trim())
    throw new Error("AI operation store connectionString must not be empty");
  const ownsPool = !config.pool;
  const db =
    config.pool ?? new pg.Pool({ connectionString: config.connectionString, max: config.max });

  const find = async (id: string) => {
    const result = await run<Row>(
      db,
      `SELECT ${COLUMNS} FROM platform.ai_operations WHERE id = $1::uuid`,
      [id],
    );
    return result.rows[0] ? toOperation(result.rows[0]) : null;
  };

  return {
    async propose(change, now) {
      if (change.action.group !== "ask") throw new Error("Only Ask-first AI changes exist yet");
      const versions = storedArguments(change.versions ?? {}).parsed as Record<string, unknown>;
      if (Object.keys(versions).some((field) => Object.hasOwn(change.arguments, field))) {
        throw new AiOperationStoreError("AI change versions clash with its arguments");
      }
      const { json } = storedArguments({ ...change.arguments, ...versions });
      const named = change.arguments["propertyId"];
      if (typeof named !== "string" || named.toLowerCase() !== change.propertyId.toLowerCase()) {
        throw new AiOperationStoreError("AI change arguments name another property");
      }
      if (change.requestScope !== undefined && !TOKEN.test(change.requestScope)) {
        throw new AiOperationStoreError("AI change request scope is invalid");
      }
      if (change.previewSha256 !== undefined && !SHA256.test(change.previewSha256)) {
        throw new AiOperationStoreError("AI change preview digest is invalid");
      }
      const answerMs = change.expiresInMs ?? PENDING_ANSWER_MS;
      if (!Number.isSafeInteger(answerMs) || answerMs < 1 || answerMs > PENDING_ANSWER_MS) {
        throw new AiOperationStoreError("AI change expiry is invalid");
      }
      const businessKey = operationBusinessKey(change);
      const client = await db.connect();
      try {
        await run(client, "BEGIN", []);
        // Two copies of one tool call at once write one row.
        await run(client, "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [businessKey]);
        // An unanswered card past its expiry is closed first: it can never start after this.
        await run(
          client,
          `UPDATE platform.ai_operations
              SET status = 'closed', close_reason = 'expired', finished_at = $2::timestamptz
            WHERE business_key = $1 AND status = 'pending' AND expires_at <= $2::timestamptz`,
          [businessKey, now.toISOString()],
        );
        const existing = await run<Row>(
          client,
          joinableSql("status IN ('pending', 'running')"),
          joinableValues(businessKey, change, now),
        );
        const found = existing.rows[0];
        // Only a digest given on both sides can differ: a retry that brings none joins the card.
        const newPreview =
          found?.status === "pending" &&
          found.previewSha256 !== null &&
          change.previewSha256 !== undefined &&
          found.previewSha256 !== change.previewSha256;
        // The record moved on before anyone answered: the old card is about a state that is gone.
        // (Of two copies of one call that straddle a move, the later one wins; its card then closes
        // as changed when shown, and the AI asks again.)
        const moved =
          found?.status === "pending" &&
          Object.entries(versions).some(
            ([field, value]) => canonicalJson(found.arguments[field]) !== canonicalJson(value),
          );
        if (found && (newPreview || moved)) {
          // What the card shows changed: the old card can't be answered, a new one asks.
          const closed = await run(
            client,
            `UPDATE platform.ai_operations
                SET status = 'closed', close_reason = 'changed', finished_at = $2::timestamptz
              WHERE id = $1::uuid AND status = 'pending'`,
            [found.id, now.toISOString()],
          );
          if ((closed.rowCount ?? 0) === 0) {
            // A Yes started it in the meantime: join that run.
            const current = await run<Row>(
              client,
              `SELECT ${COLUMNS} FROM platform.ai_operations WHERE id = $1::uuid`,
              [found.id],
            );
            await run(client, "COMMIT", []);
            return { operation: toOperation(current.rows[0]!), created: false };
          }
        } else if (found) {
          await run(client, "COMMIT", []);
          return { operation: toOperation(found), created: false };
        }
        const inserted = await run<Row>(
          client,
          `INSERT INTO platform.ai_operations
             (organization_id, property_id, user_id, surface, connection_id, conversation_id,
              request_scope, client, action, action_version, action_group, business_key,
              arguments, status, expires_at, preview_sha256, created_at, undo_state)
           VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5::uuid, $6::uuid, $7, $8, $9, $10, 'ask',
                   $11, $12::jsonb, 'pending', $13::timestamptz, $14, $15::timestamptz,
                   $16::jsonb)
           RETURNING ${COLUMNS}`,
          [
            change.organizationId,
            change.propertyId,
            change.userId,
            change.surface,
            change.connectionId ?? null,
            change.conversationId ?? null,
            change.requestScope ?? null,
            change.client,
            change.action.name,
            change.action.version,
            businessKey,
            json,
            new Date(now.getTime() + answerMs).toISOString(),
            change.previewSha256 ?? null,
            now.toISOString(),
            keptUndoState(change.undoState),
          ],
        );
        await run(client, "COMMIT", []);
        return { operation: toOperation(inserted.rows[0]!), created: true };
      } catch (error) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
    },

    async startNow(change, holder, now) {
      if (change.action.group !== "do") throw new Error("Only a change without a Yes starts now");
      const versions = storedArguments(change.versions ?? {}).parsed as Record<string, unknown>;
      if (Object.keys(versions).some((field) => Object.hasOwn(change.arguments, field))) {
        throw new AiOperationStoreError("AI change versions clash with its arguments");
      }
      const { json } = storedArguments({ ...change.arguments, ...versions });
      const named = change.arguments["propertyId"];
      if (typeof named !== "string" || named.toLowerCase() !== change.propertyId.toLowerCase()) {
        throw new AiOperationStoreError("AI change arguments name another property");
      }
      if (change.requestScope !== undefined && !TOKEN.test(change.requestScope)) {
        throw new AiOperationStoreError("AI change request scope is invalid");
      }
      const businessKey = operationBusinessKey(change);
      const lease = newLease(holder, now);
      const client = await db.connect();
      try {
        await run(client, "BEGIN", []);
        // Two copies of one tool call at once start one change.
        await run(client, "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [businessKey]);
        // An unanswered card past its expiry is closed first, as when a change is asked.
        await run(
          client,
          `UPDATE platform.ai_operations
              SET status = 'closed', close_reason = 'expired', finished_at = $2::timestamptz
            WHERE business_key = $1 AND status = 'pending' AND expires_at <= $2::timestamptz`,
          [businessKey, now.toISOString()],
        );
        // VAY-2635: a retry of a change that asked first (guest data read) joins its card and
        // never starts it: once asked, it stays asked, whatever the next check says.
        const existing = await run<Row>(
          client,
          joinableSql("status IN ('pending', 'running')"),
          joinableValues(businessKey, change, now),
        );
        if (existing.rows[0]) {
          await run(client, "COMMIT", []);
          return { operation: toOperation(existing.rows[0]), won: false };
        }
        // VAY-2663: a new MCP change takes a place under its account's caps, one at a time.
        const caps = change.surface === "mcp" ? mcpAccountCapsOf(change.action.name) : [];
        if (caps.length > 0) {
          await run(client, "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
            `ai-mcp-account-caps:${change.organizationId}`,
          ]);
          for (const cap of caps) {
            const counted = await run<{ made: number }>(client, MCP_ACCOUNT_CAP_COUNT, [
              change.organizationId,
              cap.actions,
              now.toISOString(),
            ]);
            // Thrown before the insert: the catch below rolls back, and nothing is stored.
            if ((counted.rows[0]?.made ?? 0) >= cap.max) throw new AiChangeCapError(cap.message);
          }
        }
        const inserted = await run<Row>(
          client,
          `INSERT INTO platform.ai_operations
             (organization_id, property_id, user_id, surface, connection_id, conversation_id,
              request_scope, client, action, action_version, action_group, business_key,
              arguments, status, lease_owner, lease_expires_at, attempts, started_at, created_at,
              undo_state)
           VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5::uuid, $6::uuid, $7, $8, $9, $10, 'do',
                   $11, $12::jsonb, 'running', $13, $14::timestamptz, 1, $15::timestamptz,
                   $15::timestamptz, $16::jsonb)
           RETURNING ${COLUMNS}`,
          [
            change.organizationId,
            change.propertyId,
            change.userId,
            change.surface,
            change.connectionId ?? null,
            change.conversationId ?? null,
            change.requestScope ?? null,
            change.client,
            change.action.name,
            change.action.version,
            businessKey,
            json,
            lease.token,
            lease.until,
            now.toISOString(),
            keptUndoState(change.undoState),
          ],
        );
        await run(client, "COMMIT", []);
        return { operation: toOperation(inserted.rows[0]!, true), won: true };
      } catch (error) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
    },

    async findRun(change, now) {
      const businessKey = operationBusinessKey(change);
      const result = await run<Row>(
        db,
        joinableSql("status = 'running'"),
        joinableValues(businessKey, change, now),
      );
      return result.rows[0] ? toOperation(result.rows[0]) : null;
    },

    async start(id, holder, now) {
      const lease = newLease(holder, now);
      const result = await run<Row>(
        db,
        `UPDATE platform.ai_operations
            SET status = 'running', lease_owner = $2, lease_expires_at = $3::timestamptz,
                started_at = $4::timestamptz, attempts = attempts + 1
          WHERE id = $1::uuid AND status = 'pending' AND expires_at > $4::timestamptz
          RETURNING ${COLUMNS}`,
        [id, lease.token, lease.until, now.toISOString()],
      );
      if (result.rows[0]) return { operation: toOperation(result.rows[0], true), won: true };
      // Not started: an unanswered change past its expiry is closed, never left looking pending.
      await run(
        db,
        `UPDATE platform.ai_operations
            SET status = 'closed', close_reason = 'expired', finished_at = $2::timestamptz
          WHERE id = $1::uuid AND status = 'pending' AND expires_at <= $2::timestamptz`,
        [id, now.toISOString()],
      );
      const current = await find(id);
      return current ? { operation: current, won: false } : null;
    },

    async takeOverExpired(holder, now, limit) {
      positive(limit);
      newLease(holder, now);
      // Runs that ran out of attempts give up, rather than replaying their requests for ever.
      await run(
        db,
        `UPDATE platform.ai_operations
            SET status = 'failed', error_code = 'gave_up', finished_at = $1::timestamptz,
                lease_owner = NULL, lease_expires_at = NULL
          WHERE status = 'running' AND lease_expires_at <= $1::timestamptz AND attempts >= $2`,
        [now.toISOString(), MAX_ATTEMPTS],
      );
      const due = await run<{ id: string }>(
        db,
        `SELECT id FROM platform.ai_operations
          WHERE status = 'running' AND lease_expires_at <= $1::timestamptz
          ORDER BY lease_expires_at
          LIMIT $2`,
        [now.toISOString(), limit],
      );
      const taken: AiOperation[] = [];
      for (const { id } of due.rows) {
        // One statement per run: the WHERE is checked again on the newest row, so of two
        // recovery jobs only one takes a run, each with a token of its own.
        const lease = newLease(holder, now);
        const result = await run<Row>(
          db,
          `UPDATE platform.ai_operations
              SET lease_owner = $2, lease_expires_at = $3::timestamptz, attempts = attempts + 1
            WHERE id = $1::uuid AND status = 'running' AND lease_expires_at <= $4::timestamptz
              AND attempts < $5
            RETURNING ${COLUMNS}`,
          [id, lease.token, lease.until, now.toISOString(), MAX_ATTEMPTS],
        );
        if (result.rows[0]) taken.push(toOperation(result.rows[0], true));
      }
      return taken;
    },

    async renewLease(id, leaseOwner, ms, now) {
      if (!TOKEN.test(leaseOwner)) return false;
      const result = await run(
        db,
        `UPDATE platform.ai_operations SET lease_expires_at = $3::timestamptz
          WHERE id = $1::uuid AND status = 'running' AND lease_owner = $2`,
        [id, leaseOwner, leaseUntil(ms, now)],
      );
      return (result.rowCount ?? 0) === 1;
    },

    async recordStep(id, leaseOwner, step) {
      if (!TOKEN.test(leaseOwner)) return false;
      if (
        !Number.isSafeInteger(step.step) ||
        step.step < 1 ||
        step.step > MAX_STEPS ||
        !TOKEN.test(step.requestId) ||
        !SHA256.test(step.idempotencyKeySha256) ||
        !Number.isSafeInteger(step.statusCode) ||
        Number.isNaN(Date.parse(step.at))
      ) {
        throw new AiOperationStoreError("AI change step is invalid");
      }
      const record = {
        step: step.step,
        requestId: step.requestId,
        idempotencyKeySha256: step.idempotencyKeySha256,
        statusCode: step.statusCode,
        at: step.at,
      };
      const result = await run(
        db,
        `UPDATE platform.ai_operations
            SET steps = (SELECT jsonb_agg(entry ORDER BY (entry->>'step')::int)
                           FROM (SELECT entry FROM jsonb_array_elements(steps) entry
                                  WHERE (entry->>'step')::int <> $4
                                 UNION ALL SELECT $3::jsonb) recorded(entry)),
                step_cursor = GREATEST(step_cursor, $4)
          WHERE id = $1::uuid AND status = 'running' AND lease_owner = $2`,
        [id, leaseOwner, JSON.stringify(record), step.step],
      );
      return (result.rowCount ?? 0) === 1;
    },

    async finish(id, leaseOwner, outcome, now) {
      if (!TOKEN.test(leaseOwner)) return false;
      let result: string | null = null;
      if (outcome.status === "done") {
        // An answer that can't be kept is dropped: the change still counts as done.
        let json: string | undefined;
        try {
          json = JSON.stringify(outcome.result ?? null);
        } catch {
          json = undefined;
        }
        result =
          json && Buffer.byteLength(json) <= MAX_JSON_BYTES && cleanText(JSON.parse(json))
            ? json
            : null;
      } else if (!ERROR_CODE.test(outcome.errorCode)) {
        throw new AiOperationStoreError("AI change error code is invalid");
      }
      const updated = await run(
        db,
        `UPDATE platform.ai_operations
            SET status = $3,
                result = CASE WHEN octet_length($4::jsonb::text) <= ${MAX_JSON_BYTES}
                              THEN $4::jsonb END,
                error_code = $5, finished_at = $6::timestamptz,
                lease_owner = NULL, lease_expires_at = NULL
          WHERE id = $1::uuid AND status = 'running' AND lease_owner = $2`,
        [
          id,
          leaseOwner,
          outcome.status,
          result,
          outcome.status === "failed" ? outcome.errorCode : null,
          now.toISOString(),
        ],
      );
      return (updated.rowCount ?? 0) === 1;
    },

    async closePending(id, reason, now) {
      const result = await run<Row>(
        db,
        `UPDATE platform.ai_operations
            SET status = 'closed', finished_at = $3::timestamptz,
                close_reason = CASE WHEN expires_at <= $3::timestamptz THEN 'expired' ELSE $2 END
          WHERE id = $1::uuid AND status = 'pending'
          RETURNING ${COLUMNS}`,
        [id, reason, now.toISOString()],
      );
      return result.rows[0] ? toOperation(result.rows[0]) : null;
    },

    async expirePending(now, limit) {
      const result = await run<{ n: number }>(
        db,
        `WITH due AS (
           SELECT id FROM platform.ai_operations
            WHERE status = 'pending' AND expires_at <= $1::timestamptz
            ORDER BY expires_at
            LIMIT $2
            FOR UPDATE SKIP LOCKED
         ), closed AS (
           UPDATE platform.ai_operations operation
              SET status = 'closed', close_reason = 'expired', finished_at = $1::timestamptz
             FROM due
            WHERE operation.id = due.id
           RETURNING 1
         )
         SELECT count(*)::int AS n FROM closed`,
        [now.toISOString(), positive(limit)],
      );
      return result.rows[0]?.n ?? 0;
    },

    async startUndo(undo, holder, now) {
      const original = undo.undoes;
      if (original.status !== "done") throw new AiOperationStoreError("Only a done change undoes");
      const { json } = storedArguments(undo.arguments);
      const lease = newLease(holder, now);
      const client = await db.connect();
      try {
        await run(client, "BEGIN", []);
        // Two Undo presses at once start one undo.
        await run(client, "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
          `undo:${original.id}`,
        ]);
        const existing = await run<Row>(
          client,
          `SELECT ${COLUMNS} FROM platform.ai_operations
            WHERE undoes_operation_id = $1::uuid AND status IN ('running', 'done')
            LIMIT 1`,
          [original.id],
        );
        if (existing.rows[0]) {
          await run(client, "COMMIT", []);
          return { operation: toOperation(existing.rows[0]), won: false };
        }
        const inserted = await run<Row>(
          client,
          `INSERT INTO platform.ai_operations
             (organization_id, property_id, user_id, surface, connection_id, conversation_id,
              client, action, action_version, action_group, business_key, arguments, status,
              lease_owner, lease_expires_at, attempts, started_at, created_at,
              undoes_operation_id)
           SELECT organization_id, property_id, $2::uuid, surface, connection_id, conversation_id,
                  $3, $4, $5, 'do', $6, $7::jsonb, 'running', $8, $9::timestamptz, 1,
                  $10::timestamptz, $10::timestamptz, id
             FROM platform.ai_operations
            WHERE id = $1::uuid AND status = 'done'
           RETURNING ${COLUMNS}`,
          [
            original.id,
            undo.userId,
            undo.client,
            undo.action.name,
            undo.action.version,
            // One live undo per change; a later one (after a failed undo) gets the same key.
            createHash("sha256").update(`undo:${original.id}`).digest("hex"),
            json,
            lease.token,
            lease.until,
            now.toISOString(),
          ],
        );
        if (!inserted.rows[0]) throw new AiOperationStoreError("The change to undo is not done");
        await run(client, "COMMIT", []);
        return { operation: toOperation(inserted.rows[0], true), won: true };
      } catch (error) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
    },

    async findUndo(operationId) {
      const result = await run<Row>(
        db,
        `SELECT ${COLUMNS} FROM platform.ai_operations
          WHERE undoes_operation_id = $1::uuid
          ORDER BY (status IN ('running', 'done')) DESC, created_at DESC, id
          LIMIT 1`,
        [operationId],
      );
      return result.rows[0] ? toOperation(result.rows[0]) : null;
    },

    async propertyTimeZone(propertyId) {
      const result = await run<{ timezone: string | null }>(
        db,
        `SELECT timezone FROM hotel_catalog.property_locations WHERE property_id = $1::uuid`,
        [propertyId],
      );
      return result.rows[0]?.timezone ?? null;
    },

    async listChanges(query) {
      const only = query.only;
      const changes = await run<Row & { exactCreatedAt: string }>(
        db,
        `SELECT ${COLUMNS}, to_json(created_at) #>> '{}' AS "exactCreatedAt"
           FROM platform.ai_operations
          WHERE organization_id = $1::uuid
            AND undoes_operation_id IS NULL
            AND ($2::uuid IS NULL OR user_id = $2::uuid)
            AND ($3::uuid IS NULL OR property_id = $3::uuid)
            AND ($4::timestamptz IS NULL OR (created_at, id) < ($4::timestamptz, $5::uuid))
            AND ($6::timestamptz IS NULL OR (status = 'pending' AND expires_at > $6::timestamptz))
            AND ($7::timestamptz IS NULL OR (status = 'done' AND finished_at > $7::timestamptz))
          ORDER BY created_at DESC, id DESC
          LIMIT $8`,
        [
          query.organizationId,
          query.userId ?? null,
          query.propertyId ?? null,
          query.before?.createdAt ?? null,
          query.before?.id ?? null,
          only && "waitingAt" in only ? only.waitingAt.toISOString() : null,
          only && "doneAfter" in only ? only.doneAfter.toISOString() : null,
          positive(query.limit),
        ],
      );
      if (changes.rows.length === 0) return [];
      const undos = await run<Row>(
        db,
        `SELECT DISTINCT ON (undoes_operation_id) ${COLUMNS} FROM platform.ai_operations
          WHERE undoes_operation_id = ANY($1::uuid[])
          ORDER BY undoes_operation_id, (status IN ('running', 'done')) DESC, created_at DESC, id`,
        [changes.rows.map((row) => row.id)],
      );
      const latest = new Map(undos.rows.map((row) => [row.undoesOperationId, toOperation(row)]));
      // Each undone change's Redo: the newest undo of its done undo.
      const undone = undos.rows.filter((row) => row.status === "done").map((row) => row.id);
      const redos =
        undone.length === 0
          ? []
          : (
              await run<Row>(
                db,
                `SELECT DISTINCT ON (undoes_operation_id) ${COLUMNS} FROM platform.ai_operations
                  WHERE undoes_operation_id = ANY($1::uuid[])
                  ORDER BY undoes_operation_id, (status IN ('running', 'done')) DESC, created_at DESC, id`,
                [undone],
              )
            ).rows;
      const redoOf = new Map(redos.map((row) => [row.undoesOperationId, toOperation(row)]));
      // Who each change was for, as Connected AI apps names them (same login, same columns). Only
      // a label: when it can't be read, the list still shows, without names.
      const people = new Map<string, { name: string | null; email: string }>();
      try {
        const found = await db.query<{ id: string; name: string | null; email: string }>(
          `SELECT id::text, NULLIF(btrim(name), '') AS name, email FROM identity.users
            WHERE id = ANY($1::uuid[])`,
          [[...new Set(changes.rows.map((row) => row.userId))]],
        );
        for (const row of found.rows) people.set(row.id, { name: row.name, email: row.email });
      } catch {
        people.clear();
      }
      return changes.rows.map(({ exactCreatedAt, ...row }) => ({
        change: toOperation(row),
        latestUndo: latest.get(row.id) ?? null,
        latestRedo: redoOf.get(latest.get(row.id)?.id ?? "") ?? null,
        person: people.get(row.userId) ?? null,
        cursor: { createdAt: exactCreatedAt, id: row.id },
      }));
    },

    find,

    async end() {
      if (ownsPool) await db.end();
    },
  };
}
