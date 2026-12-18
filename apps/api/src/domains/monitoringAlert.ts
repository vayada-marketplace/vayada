import { createHash } from "node:crypto";
import type pg from "pg";

/** VAY-2716: one thing a check watches (usually a hotel) and how this run found it. */
export type MonitoredResult = Readonly<{ key: string; name: string; ok: boolean }>;

/** What was last emailed per key, kept in platform.product_audit_events so a restart or release
 * neither repeats a "broken" email nor loses the "fixed" one. */
export type MonitoringAlertStore = {
  load(): Promise<Map<string, { broken: boolean; at: number }>>;
  save(
    entries: readonly { key: string; name: string; broken: boolean; at: number }[],
  ): Promise<void>;
};

export function createMonitoringAlertStore(
  pool: Pick<pg.Pool, "query">,
  options: { check: string; resourceType: string },
): MonitoringAlertStore {
  const broken = `platform.monitoring.${options.check}.broken`;
  const fixed = `platform.monitoring.${options.check}.fixed`;
  const keyPrefix = options.check.replaceAll("_", "-");
  return {
    async load() {
      const { rows } = await pool.query<{ id: string; action: string; at: Date }>(
        `SELECT DISTINCT ON (target_resource_id) target_resource_id AS id, action, occurred_at AS at
           FROM platform.product_audit_events
          WHERE product = 'platform' AND action IN ($1, $2)
          ORDER BY target_resource_id, occurred_at DESC`,
        [broken, fixed],
      );
      return new Map(
        rows.map((row) => [row.id, { broken: row.action === broken, at: row.at.getTime() }]),
      );
    },
    async save(entries) {
      for (const entry of entries) {
        const at = new Date(entry.at);
        await pool.query(
          `INSERT INTO platform.product_audit_events (
             audit_key, product, action, occurred_at, tenant_scope, actor_type,
             target_resource_product, target_resource_type, target_resource_id, redacted_payload
           ) VALUES ($1, 'platform', $2, $3, 'platform', 'system',
             'platform', $4, $5, $6::jsonb)
           ON CONFLICT (product, audit_key) DO NOTHING`,
          [
            `${keyPrefix}:${entry.key}:${entry.broken ? "broken" : "fixed"}:${at.toISOString()}`,
            entry.broken ? broken : fixed,
            at,
            options.resourceType,
            entry.key,
            JSON.stringify({ name: entry.name }),
          ],
        );
      }
    },
  };
}

const HOUR_MS = 60 * 60 * 1000;

/** One email when something breaks and one when it's fixed, at most one per key an hour; a change
 * inside that hour goes out with the next run after it. `breakAfter` failures among the last
 * `outOf` runs count as broken (so a check that fails every other run still emails), and
 * `fixAfter` good runs in a row as fixed. A key that is no longer checked sends nothing. */
export function createMonitoringAlert<R extends MonitoredResult>(options: {
  check: string;
  to: string;
  delivery: {
    send(input: {
      to: string;
      subject: string;
      text: string;
      idempotencyKey: string;
      emailProduct?: "platform";
    }): Promise<void>;
  };
  store: MonitoringAlertStore;
  breakAfter: number;
  outOf: number;
  fixAfter: number;
  render(change: { broken: R[]; fixed: R[] }): { subject: string; text: string };
  now?: () => Date;
}) {
  const history = new Map<string, boolean[]>();
  let reported: Map<string, { broken: boolean; at: number }> | undefined;
  const keep = Math.max(options.outOf, options.fixAfter);
  return async (results: readonly R[]): Promise<boolean> => {
    // Loaded on the first run; a failed load is retried on the next one.
    reported ??= await options.store.load();
    const sent = reported;
    const now = (options.now?.() ?? new Date()).getTime();
    const broken: R[] = [];
    const fixed: R[] = [];
    const checked = new Set<string>();
    for (const result of results) {
      checked.add(result.key);
      const runs = [...(history.get(result.key) ?? []), result.ok].slice(-keep);
      history.set(result.key, runs);
      const last = sent.get(result.key);
      if (last && now - last.at < HOUR_MS) continue;
      const failures = runs.slice(-options.outOf).filter((ok) => !ok).length;
      if (!last?.broken && !result.ok && failures >= options.breakAfter) broken.push(result);
      else if (
        last?.broken &&
        runs.length >= options.fixAfter &&
        runs.slice(-options.fixAfter).every(Boolean)
      )
        fixed.push(result);
    }
    for (const key of [...history.keys()]) if (!checked.has(key)) history.delete(key);
    if (broken.length === 0 && fixed.length === 0) return false;
    const { subject, text } = options.render({ broken, fixed });
    await options.delivery.send({
      to: options.to,
      subject,
      text,
      idempotencyKey: `${options.check.replaceAll("_", "-")}:${createHash("sha256")
        .update(`${Math.floor(now / HOUR_MS)}\n${text}`)
        .digest("hex")
        .slice(0, 32)}`,
      // VAY-2293: the Resend webhook acknowledges platform events instead of retrying them.
      emailProduct: "platform",
    });
    const changes = [
      ...broken.map((r) => ({ key: r.key, name: r.name, broken: true, at: now })),
      ...fixed.map((r) => ({ key: r.key, name: r.name, broken: false, at: now })),
    ];
    for (const change of changes) sent.set(change.key, { broken: change.broken, at: now });
    // Written after the send: if this fails, a restart may email the same change once more.
    await options.store.save(changes);
    return true;
  };
}
