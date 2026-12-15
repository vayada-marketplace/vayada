/**
 * vayada staff's switches for AI (VAY-2510, decision 206): all AI, AI apps over MCP, the in-app
 * assistant, and the same for one hotel account (platform.ai_switches, migration 0559). Staff
 * flip them on the vayada-admin AI page; no AI can (/api/platform/admin is on the never list).
 *
 * Every API task reads the whole table at most every 10 seconds, so a flip reaches every call
 * within that, without a deploy. A read that fails counts as off until the next read works: an
 * AI call is never let through because the switches could not be read. The env flags stay a hard
 * off on top (AI_ASSISTANT_ENABLED, the MCP config).
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";

import type { AiSurface } from "../actions/defineRouteAction.js";

/**
 * What a switch covers: every AI surface, or one, or AI changes on any surface (VAY-2528,
 * migration 0563): an AI may ask for a change only where its surface's switch and this one are on.
 */
export type AiSwitchSurface = "all" | AiSurface | "changes";
export const AI_SWITCH_SURFACES: readonly AiSwitchSurface[] = ["all", "mcp", "in_app", "changes"];

/**
 * For every account: on, off, or "listed" (only the accounts listed for the surface: the
 * test-accounts gate). For one account: off, or listed.
 */
export type AiSwitchState = "on" | "off" | "listed";

export type AiSwitchRow = {
  surface: AiSwitchSurface;
  /** Null: the switch for every account. */
  organizationId: string | null;
  state: AiSwitchState;
};

/**
 * Whether AI may run for this account on this surface. Off when the "all" switch or the
 * surface's switch is off (or missing), when either is "listed" and the account is not listed
 * there, or when the account is switched off for all AI or for this surface.
 */
export function switchedOn(
  rows: readonly AiSwitchRow[],
  surface: AiSurface,
  organizationId: string,
): boolean {
  return scopesOn(rows, ["all", surface], organizationId);
}

/** Whether an AI may ask for changes for this account on this surface: its switches and "changes". */
export function changesSwitchedOn(
  rows: readonly AiSwitchRow[],
  surface: AiSurface,
  organizationId: string,
): boolean {
  return scopesOn(rows, ["all", surface, "changes"], organizationId);
}

function scopesOn(
  rows: readonly AiSwitchRow[],
  scopes: readonly AiSwitchSurface[],
  organizationId: string,
): boolean {
  for (const scope of scopes) {
    const everyone = rows.find((row) => row.surface === scope && row.organizationId === null);
    const account = rows.find(
      (row) => row.surface === scope && row.organizationId === organizationId,
    );
    if (!everyone || everyone.state === "off") return false;
    if (account?.state === "off") return false;
    if (everyone.state === "listed" && account?.state !== "listed") return false;
  }
  return true;
}

/** "unknown": the switches could not be read just now; counts as off, but says "try again". */
export type AiSwitchReading = "on" | "off" | "unknown";

export type AiSwitches = {
  /** Whether AI may run for this account here, or "unknown" while the switches can't be read. */
  state(surface: AiSurface, organizationId: string): Promise<AiSwitchReading>;
  /** Whether AI may run for this account here; false whenever the switches can't be read. */
  isOn(surface: AiSurface, organizationId: string): Promise<boolean>;
  /** Whether an AI may ask for changes for this account here, or "unknown" (VAY-2528). */
  changesState(surface: AiSurface, organizationId: string): Promise<AiSwitchReading>;
  /**
   * Whether the "all AI" switch lets AI run for this account; false whenever the switches can't
   * be read. For Concierge's sorting (VAY-2695), which has no switch of its own.
   */
  allOn(organizationId: string): Promise<boolean>;
  /** Reads the table again at the next call (after a staff change in this task). */
  invalidate(): void;
};

/** How long one read of the switches is used; a flip reaches every task within this. */
export const SWITCH_CACHE_MS = 10_000;
/** After a failed read, how long calls count as off before the next read is tried. */
export const SWITCH_RETRY_MS = 2_000;
/** A read that takes longer counts as failed, so no AI call ever waits on a stuck one. */
export const SWITCH_LOAD_TIMEOUT_MS = 2_000;

/** Rejects when `promise` takes longer than `ms` (it keeps running; its answer is ignored). */
export function withTimeout<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} took longer than ${ms} ms`)), ms);
    timer.unref?.();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * The switches as every AI call checks them: one small read per task at most every 10 s, shared
 * by the calls waiting for it.
 */
export function createCachedAiSwitches(config: {
  load: () => Promise<readonly AiSwitchRow[]>;
  now?: () => number;
  ttlMs?: number;
  retryMs?: number;
  loadTimeoutMs?: number;
  onError?: (error: unknown) => void;
}): AiSwitches {
  const now = config.now ?? Date.now;
  const ttlMs = config.ttlMs ?? SWITCH_CACHE_MS;
  const retryMs = config.retryMs ?? SWITCH_RETRY_MS;
  const loadTimeoutMs = config.loadTimeoutMs ?? SWITCH_LOAD_TIMEOUT_MS;
  // null rows: the last read failed, so everything is off until `until`.
  let cached: { rows: readonly AiSwitchRow[] | null; until: number } | undefined;
  let loading: Promise<readonly AiSwitchRow[] | null> | undefined;
  // A read started before a staff change must not store the switches from before it.
  let generation = 0;

  function current(): Promise<readonly AiSwitchRow[] | null> {
    if (cached && now() < cached.until) return Promise.resolve(cached.rows);
    if (loading) return loading;
    const started = generation;
    const read: Promise<readonly AiSwitchRow[] | null> = withTimeout(
      config.load(),
      loadTimeoutMs,
      "Reading the AI switches",
    )
      .then(
        (rows) => {
          if (started === generation) cached = { rows, until: now() + ttlMs };
          return rows;
        },
        (error: unknown) => {
          config.onError?.(error);
          if (started === generation) cached = { rows: null, until: now() + retryMs };
          return null;
        },
      )
      .finally(() => {
        if (loading === read) loading = undefined;
      });
    loading = read;
    return read;
  }

  async function state(surface: AiSurface, organizationId: string): Promise<AiSwitchReading> {
    const rows = await current();
    if (rows === null) return "unknown";
    return switchedOn(rows, surface, organizationId) ? "on" : "off";
  }

  return {
    state,
    isOn: async (surface, organizationId) => (await state(surface, organizationId)) === "on",
    async changesState(surface, organizationId) {
      const rows = await current();
      if (rows === null) return "unknown";
      return changesSwitchedOn(rows, surface, organizationId) ? "on" : "off";
    },
    async allOn(organizationId) {
      const rows = await current();
      return rows !== null && scopesOn(rows, ["all"], organizationId);
    },
    invalidate() {
      generation += 1;
      cached = undefined;
      loading = undefined;
    },
  };
}

type SwitchRecord = {
  surface: AiSwitchSurface;
  organization_id: string | null;
  state: AiSwitchState;
};

export function createPgAiSwitches(config: {
  pool: Pick<pg.Pool, "query">;
  onError?: (error: unknown) => void;
  now?: () => number;
}): AiSwitches {
  return createCachedAiSwitches({
    load: async () => {
      const { rows } = await config.pool.query<SwitchRecord>(
        "SELECT surface, organization_id::text AS organization_id, state FROM platform.ai_switches",
      );
      return rows.map((row) => ({
        surface: row.surface,
        organizationId: row.organization_id,
        state: row.state,
      }));
    },
    ...(config.onError ? { onError: config.onError } : {}),
    ...(config.now ? { now: config.now } : {}),
  });
}

/** One switch as the staff page shows it. */
export type AiSwitchView = AiSwitchRow & {
  /** The account's name; null for a switch that covers every account. */
  accountName: string | null;
  reason: string;
  updatedAt: string;
};

export type AiSwitchChange = {
  surface: AiSwitchSurface;
  /** Null: the switch for every account. */
  organizationId: string | null;
  /**
   * For every account: on, off or listed. For one account: off, listed, or null to remove its
   * switch (the account then follows the switch for every account).
   */
  state: AiSwitchState | null;
  reason: string;
  /** requestedAt: ISO time the request arrived. */
  audit: { actorUserId: string; requestId: string; correlationId: string; requestedAt: string };
};

export type AiSwitchAdmin = {
  /** Every switch: the ones for every account first, then each account's. */
  list(): Promise<AiSwitchView[]>;
  /**
   * Sets one switch and records who, why and what it was before. "unknown_account" when the id
   * is not a hotel account; "invalid" for a state the switch can't take.
   */
  set(change: AiSwitchChange): Promise<AiSwitchView[] | "unknown_account" | "invalid">;
};

/** Which states a switch can take: every account's, or one account's (null removes it). */
export function validSwitchState(
  organizationId: string | null,
  state: AiSwitchState | null,
): boolean {
  return organizationId === null
    ? state === "on" || state === "off" || state === "listed"
    : state === null || state === "off" || state === "listed";
}

type ViewRecord = SwitchRecord & { account_name: string | null; reason: string; updated_at: Date };

export function createPgAiSwitchAdmin(config: {
  pool: pg.Pool;
  /** This task's cached switches, read again after a change. */
  switches?: AiSwitches;
}): AiSwitchAdmin {
  async function list(client: pg.Pool | pg.PoolClient): Promise<AiSwitchView[]> {
    const { rows } = await client.query<ViewRecord>(
      `SELECT switch.surface, switch.organization_id::text AS organization_id, switch.state,
              account.name AS account_name, switch.reason, switch.updated_at
         FROM platform.ai_switches switch
         LEFT JOIN identity.organizations account ON account.id = switch.organization_id
        ORDER BY switch.organization_id IS NOT NULL, account.name NULLS FIRST,
                 switch.organization_id, array_position(ARRAY['all', 'mcp', 'in_app', 'changes'], switch.surface)`,
    );
    return rows.map((row) => ({
      surface: row.surface,
      organizationId: row.organization_id,
      state: row.state,
      accountName: row.account_name,
      reason: row.reason,
      updatedAt: row.updated_at.toISOString(),
    }));
  }

  return {
    list: () => list(config.pool),

    async set(change) {
      if (!validSwitchState(change.organizationId, change.state)) return "invalid";
      const client = await config.pool.connect();
      try {
        await client.query("BEGIN");
        // Two staff changes to the same switch take turns.
        await client.query(
          "SELECT pg_advisory_xact_lock(hashtext('platform.ai_switches'), hashtext($1))",
          [`${change.surface}:${change.organizationId ?? "*"}`],
        );
        if (change.organizationId !== null) {
          const account = await client.query(
            "SELECT 1 FROM identity.organizations WHERE id = $1::uuid AND kind = 'hotel_group'",
            [change.organizationId],
          );
          if (!account.rowCount) {
            await client.query("ROLLBACK");
            return "unknown_account";
          }
        }
        const before = await client.query<{ state: AiSwitchState }>(
          `SELECT state FROM platform.ai_switches
            WHERE surface = $1 AND organization_id IS NOT DISTINCT FROM $2::uuid FOR UPDATE`,
          [change.surface, change.organizationId],
        );
        if (change.state === null) {
          await client.query(
            "DELETE FROM platform.ai_switches WHERE surface = $1 AND organization_id = $2::uuid",
            [change.surface, change.organizationId],
          );
        } else if (before.rowCount) {
          await client.query(
            `UPDATE platform.ai_switches
                SET state = $3, reason = $4, updated_by_user_id = $5::uuid, updated_at = $6
              WHERE surface = $1 AND organization_id IS NOT DISTINCT FROM $2::uuid`,
            [
              change.surface,
              change.organizationId,
              change.state,
              change.reason,
              change.audit.actorUserId,
              change.audit.requestedAt,
            ],
          );
        } else {
          await client.query(
            `INSERT INTO platform.ai_switches
               (surface, organization_id, state, reason, updated_by_user_id, updated_at)
             VALUES ($1, $2::uuid, $3, $4, $5::uuid, $6)`,
            [
              change.surface,
              change.organizationId,
              change.state,
              change.reason,
              change.audit.actorUserId,
              change.audit.requestedAt,
            ],
          );
        }
        await client.query(
          `INSERT INTO platform.product_audit_events (
             audit_key, product, action, occurred_at, tenant_scope, organization_id,
             actor_type, actor_user_id, target_resource_product, target_resource_type,
             target_resource_id, correlation_id, causation_id,
             redacted_payload, private_payload, privacy_scope
           ) VALUES ($1, 'platform', 'platform.ai.switch.set', $2, $3, $4::uuid,
             'user', $5::uuid, 'platform', 'ai_switch', $6, $7, $8, $9::jsonb, $10::jsonb,
             'confidential')`,
          [
            `platform-ai-switch-set:${randomUUID()}`,
            change.audit.requestedAt,
            change.organizationId === null ? "platform" : "organization",
            change.organizationId,
            change.audit.actorUserId,
            `${change.surface}:${change.organizationId ?? "all_accounts"}`,
            change.audit.correlationId,
            change.audit.requestId,
            JSON.stringify({
              surface: change.surface,
              from: before.rows[0]?.state ?? null,
              to: change.state,
            }),
            JSON.stringify({ reason: change.reason }),
          ],
        );
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
      config.switches?.invalidate();
      return list(config.pool);
    },
  };
}
