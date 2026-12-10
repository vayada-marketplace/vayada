import pg from "pg";

/**
 * VAY-2654: the hotels whose Channex property next-api runs under the claimed scope.
 *
 * - `list` (the default): exactly the PMS_CHANNEX_OWNED_PROPERTY_IDS list, as before.
 * - `claims`: that list plus every hotel with an active self-serve or handover claim on a connected
 *   (or degraded) binding whose ids aren't reserved, read from the database and refreshed every
 *   minute. A failed refresh keeps the last good set. Enable claims (Booking Admin's Airbnb import)
 *   never count: they hold an empty Channex property that sells nothing.
 *
 * Every consumer reads `ids()` when it acts, so a hotel joins or leaves without a deploy.
 */
export type ChannexOwnedHotels = {
  ids(): readonly string[];
  refresh(): Promise<void>;
  close(): Promise<void>;
};

/** A consumer takes a fixed list (tests, staging) or the live set. */
export type ChannexOwnedIds = readonly string[] | (() => readonly string[]);

export function channexOwnedIds(value: ChannexOwnedIds): readonly string[];
export function channexOwnedIds(
  value: ChannexOwnedIds | null | undefined,
): readonly string[] | undefined;
export function channexOwnedIds(value: ChannexOwnedIds | null | undefined) {
  if (value === null || value === undefined) return undefined;
  return typeof value === "function" ? value() : value;
}

export const CHANNEX_OWNING_CLAIM_SOURCES = Object.freeze(["handover", "self_serve"]);

export const CHANNEX_OWNED_HOTELS_SQL = `SELECT DISTINCT claim.property_id::text AS id
  FROM pms.channel_binding_claims claim
  JOIN pms.channel_connections connection ON connection.property_id = claim.property_id
    AND connection.provider = claim.provider
    AND connection.external_property_id = claim.external_property_id
  WHERE claim.provider = 'channex' AND claim.claim_state = 'active'
    AND claim.claim_source = ANY($1::text[])
    AND connection.connection_status IN ('connected', 'degraded')
    AND NOT (claim.property_id::text = ANY($2::text[])
      OR lower(claim.external_property_id) = ANY($2::text[]))
  ORDER BY 1`;

export function createChannexOwnedHotels(input: {
  mode: "list" | "claims";
  list: readonly string[];
  /** Reserved staging/test ids that never count outside staging Channex. */
  excludedIds: readonly string[];
  connectionString?: string;
  pool?: Pick<pg.Pool, "query" | "end">;
  refreshMs?: number;
  onRefreshFailed?: (error: unknown) => void;
  /** A hotel starts or stops being owned without a deploy, so every change is reported. */
  onChange?: (change: { added: readonly string[]; removed: readonly string[] }) => void;
}): ChannexOwnedHotels {
  const list = Object.freeze([...input.list]);
  if (input.mode === "list")
    return { ids: () => list, refresh: async () => undefined, close: async () => undefined };
  if (!input.pool && !input.connectionString)
    throw new Error("Channex claim ownership needs a database connection");
  const pool = input.pool ?? new pg.Pool({ connectionString: input.connectionString, max: 1 });
  let current: readonly string[] = list;
  let inFlight: Promise<void> | null = null;
  const refresh = () =>
    (inFlight ??= pool
      .query<{ id: string }>(CHANNEX_OWNED_HOTELS_SQL, [
        [...CHANNEX_OWNING_CLAIM_SOURCES],
        [...input.excludedIds],
      ])
      .then((result) => {
        const next = Object.freeze([...new Set([...list, ...result.rows.map((row) => row.id)])]);
        const added = next.filter((id) => !current.includes(id));
        const removed = current.filter((id) => !next.includes(id));
        current = next;
        if (added.length || removed.length) input.onChange?.({ added, removed });
      })
      .catch((error: unknown) => input.onRefreshFailed?.(error))
      .finally(() => {
        inFlight = null;
      }));
  const timer = setInterval(() => void refresh(), input.refreshMs ?? 60_000);
  timer.unref?.();
  void refresh();
  return {
    ids: () => current,
    refresh,
    async close() {
      clearInterval(timer);
      await inFlight;
      if (!input.pool) await pool.end();
    },
  };
}
