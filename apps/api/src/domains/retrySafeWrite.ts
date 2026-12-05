import { createHash, randomUUID } from "node:crypto";

import type { FastifyRequest } from "fastify";
import type { QueryResultRow } from "pg";

/**
 * VAY-2523: a write that is safe to repeat and leaves an audit row.
 *
 * One transaction: claim the Idempotency-Key, make the change, write the audit row (actor and
 * correlation id), and store the result on the key. A repeat with the same key and request gets
 * the stored result and changes nothing; the same key with another request is refused. A write
 * that fails or changes nothing rolls back with its key, so a retry runs again.
 * Without a key the write still runs once per request and still leaves the audit row.
 */

export type RetrySafeQueryable = {
  query<T extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: unknown[],
  ): Promise<{ rows: T[] }>;
};

export type RetrySafePool = RetrySafeQueryable & {
  connect?(): Promise<RetrySafeQueryable & { release(): void }>;
};

/** Who asked for the write, and the key that makes a repeat safe. */
export type WriteContext = {
  idempotencyKey: string | null;
  actorUserId: string | null;
  requestId: string;
  correlationId: string | null;
  source: string;
};

/** What a write changed: the value the route sends, and the resource the audit row names. */
export type RetrySafeChange<T> = {
  value: T;
  status: number;
  resource: { type: string; id: string };
  auditPayload?: Record<string, unknown>;
};

export type RetrySafeOutcome<T> =
  | { kind: "changed"; value: T; replayed: boolean }
  /** Nothing was changed (not found, or refused before writing): rolled back, key not kept. */
  | { kind: "unchanged"; value: T | null };

/** The key was used before for another request. */
export class IdempotencyKeyConflictError extends Error {
  constructor() {
    super("This Idempotency-Key was used for another request.");
    this.name = "IdempotencyKeyConflictError";
  }
}

const KEY_DAYS = 90;

export async function runRetrySafeWrite<T>(
  pool: RetrySafePool,
  spec: {
    product: "booking" | "pms";
    /** e.g. "booking.promo_code.create"; also the audit action. */
    operation: string;
    write: WriteContext;
    /** What makes two requests the same request (params and parsed body). */
    request: unknown;
    resolvePropertyId(client: RetrySafeQueryable): Promise<string | null>;
    /** Returns null when it changed nothing; `unchanged` keeps a value for the route. */
    run(
      client: RetrySafeQueryable,
      propertyId: string,
    ): Promise<RetrySafeChange<T> | { unchanged: T } | null>;
  },
): Promise<RetrySafeOutcome<T>> {
  if (!pool.connect) throw new Error(`${spec.operation} requires transactional pool access`);
  const client = await pool.connect();
  let open = false;
  try {
    await client.query("BEGIN");
    open = true;
    const propertyId = await spec.resolvePropertyId(client);
    if (!propertyId) {
      await client.query("ROLLBACK");
      open = false;
      return { kind: "unchanged", value: null };
    }

    const key = spec.write.idempotencyKey;
    const keyHash = key === null ? null : sha256(key);
    const fingerprint = sha256(stableJson({ operation: spec.operation, request: spec.request }));
    let keyId: string | null = null;
    if (keyHash) {
      const claimed = await claimKey(client, spec, propertyId, keyHash, fingerprint);
      if (claimed.kind === "replay") {
        await client.query("COMMIT");
        open = false;
        return { kind: "changed", value: claimed.value as T, replayed: true };
      }
      keyId = claimed.id;
    }

    const change = await spec.run(client, propertyId);
    if (change === null || "unchanged" in change) {
      await client.query("ROLLBACK");
      open = false;
      return { kind: "unchanged", value: change === null ? null : change.unchanged };
    }

    const at = new Date().toISOString();
    await insertAudit(client, spec, propertyId, change, keyId, keyHash, at);
    if (keyId) await completeKey(client, keyId, spec.product, change, at);
    await client.query("COMMIT");
    open = false;
    return { kind: "changed", value: change.value, replayed: false };
  } catch (error) {
    if (open) await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/** A write made by vayada itself rather than for a request: no key, no person. */
export function systemWrite(source = "system"): WriteContext {
  return {
    idempotencyKey: null,
    actorUserId: null,
    requestId: randomUUID(),
    correlationId: null,
    source,
  };
}

/** The request's audit facts and its Idempotency-Key header (null when absent). */
export function writeContextOf(
  request: FastifyRequest,
  context: {
    actor: { internalUserId?: string | null };
    audit: { requestId: string; correlationId?: string | null; source: string };
  },
): WriteContext {
  return {
    idempotencyKey: readIdempotencyKeyHeader(request),
    actorUserId: context.actor.internalUserId ?? null,
    requestId: context.audit.requestId,
    correlationId: context.audit.correlationId ?? null,
    source: context.audit.source,
  };
}

/** The Idempotency-Key header, or null when none was sent. Throws InvalidIdempotencyKeyError
 * when it is sent twice or isn't 1-200 characters. */
export function readIdempotencyKeyHeader(request: FastifyRequest): string | null {
  const header = request.headers["idempotency-key"];
  if (header === undefined) return null;
  const occurrences = request.raw.rawHeaders.filter(
    (value, index) => index % 2 === 0 && value.toLowerCase() === "idempotency-key",
  ).length;
  if (occurrences !== 1 || typeof header !== "string") throw new InvalidIdempotencyKeyError();
  const key = header.trim();
  if (key.length < 1 || key.length > 200) throw new InvalidIdempotencyKeyError();
  return key;
}

export class InvalidIdempotencyKeyError extends Error {
  constructor() {
    super("Send one Idempotency-Key header of 1 to 200 characters.");
    this.name = "InvalidIdempotencyKeyError";
  }
}

type KeyRow = {
  id: string;
  status: string;
  fingerprint: string;
  metadata: { result?: unknown } | null;
};

async function claimKey(
  client: RetrySafeQueryable,
  spec: { product: string; operation: string; write: WriteContext },
  propertyId: string,
  keyHash: string,
  fingerprint: string,
): Promise<{ kind: "claimed"; id: string } | { kind: "replay"; value: unknown }> {
  const inserted = await client.query<{ id: string }>(
    `INSERT INTO platform.idempotency_keys (
       operation_scope, operation, key_hash, request_fingerprint_hash,
       tenant_scope, organization_id, property_id, correlation_id,
       first_seen_at, last_seen_at, expires_at
     ) VALUES (
       $1, $2, $3, $4, 'property', NULL, $5::uuid, $6,
       now(), now(), now() + make_interval(days => $7)
     )
     ON CONFLICT (operation_scope, operation, key_hash, scope_key) DO NOTHING
     RETURNING id::text AS id`,
    [
      spec.product,
      spec.operation,
      keyHash,
      fingerprint,
      propertyId,
      spec.write.correlationId ?? spec.write.requestId,
      KEY_DAYS,
    ],
  );
  if (inserted.rows[0]) return { kind: "claimed", id: inserted.rows[0].id };

  // Taken: by a finished write (its result is stored), or by one that just committed while this
  // insert waited on it. A key whose write rolled back is gone again, and the insert above won.
  const existing = await client.query<KeyRow>(
    `SELECT id::text AS id, status, request_fingerprint_hash AS fingerprint,
            idempotency_metadata AS metadata
     FROM platform.idempotency_keys
     WHERE operation_scope = $1 AND operation = $2 AND key_hash = $3
       AND tenant_scope = 'property' AND organization_id IS NULL AND property_id = $4::uuid
     FOR UPDATE`,
    [spec.product, spec.operation, keyHash, propertyId],
  );
  const row = existing.rows[0];
  if (!row || row.fingerprint !== fingerprint || row.status !== "completed")
    throw new IdempotencyKeyConflictError();
  if (!row.metadata || !("result" in row.metadata)) throw new IdempotencyKeyConflictError();
  await client.query(`UPDATE platform.idempotency_keys SET last_seen_at = now() WHERE id = $1`, [
    row.id,
  ]);
  return { kind: "replay", value: row.metadata.result };
}

async function completeKey(
  client: RetrySafeQueryable,
  keyId: string,
  product: string,
  change: RetrySafeChange<unknown>,
  at: string,
): Promise<void> {
  const body = stableJson(change.value);
  await client.query(
    `UPDATE platform.idempotency_keys
     SET status = 'completed', response_status_code = $2, response_body_hash = $3,
         response_resource_product = $4, response_resource_type = $5, response_resource_id = $6,
         completed_at = $7::timestamptz, last_seen_at = $7::timestamptz,
         idempotency_metadata = jsonb_build_object('result', $8::jsonb)
     WHERE id = $1 AND status = 'in_progress'`,
    [
      keyId,
      change.status,
      sha256(body),
      product,
      change.resource.type,
      change.resource.id,
      at,
      body,
    ],
  );
}

async function insertAudit(
  client: RetrySafeQueryable,
  spec: { product: string; operation: string; write: WriteContext },
  propertyId: string,
  change: RetrySafeChange<unknown>,
  keyId: string | null,
  keyHash: string | null,
  at: string,
): Promise<void> {
  const { write } = spec;
  // One row per write: per key when there is one, else per request.
  const auditKey = `${spec.operation}.${propertyId}.${
    keyHash ? `key.${keyHash}` : `request.${write.requestId}.${change.resource.id}`
  }`;
  await client.query(
    `INSERT INTO platform.product_audit_events (
       audit_key, product, action, occurred_at,
       tenant_scope, organization_id, property_id,
       actor_type, actor_user_id,
       target_resource_product, target_resource_type, target_resource_id,
       idempotency_key_id, correlation_id, causation_id,
       redacted_payload, audit_metadata
     ) VALUES (
       $1, $2, $3, $4::timestamptz,
       'property', NULL, $5::uuid,
       $6, $7::uuid,
       $2, $8, $9,
       $10::uuid, $11, $12,
       $13::jsonb, jsonb_build_object('source', $14::text)
     )`,
    [
      auditKey,
      spec.product,
      spec.operation,
      at,
      propertyId,
      write.actorUserId ? "user" : "system",
      write.actorUserId,
      change.resource.type,
      change.resource.id,
      keyId,
      write.correlationId ?? write.requestId,
      write.requestId,
      JSON.stringify(change.auditPayload ?? {}),
      write.source,
    ],
  );
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/** JSON with object keys sorted, so the same request hashes the same. */
export function stableJson(value: unknown): string {
  return JSON.stringify(sortKeys(value)) ?? "null";
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value instanceof Date) return value.toISOString();
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .filter((key) => (value as Record<string, unknown>)[key] !== undefined)
        .map((key) => [key, sortKeys((value as Record<string, unknown>)[key])]),
    );
  }
  return value;
}
