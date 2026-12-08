import type { ConciergeConnections, TokenCheck } from "./connections.js";
import type { MetaGraph } from "./metaGraph.js";

/**
 * VAY-2552: once a day Concierge asks Meta (debug_token) whether each connection's Page token
 * still works. A Page token from a long-lived Facebook login has no expiry date, but it dies on a
 * password change, a lost Page role or a removed app; then the connection ends and Concierge
 * pauses. Meta's answer also says when its data access for the person who connected ends (90 days
 * after their last Facebook login through Concierge), for the reminder to reconnect.
 * https://developers.facebook.com/docs/facebook-login/guides/access-tokens
 * https://developers.facebook.com/docs/facebook-login/auth-vs-data/
 */
export const CONCIERGE_TOKEN_CHECK_INTERVAL_MS = 10 * 60 * 1000;

export type TokenCheckRun = { checked: number; retried: number; lostPropertyIds: string[] };

export function createTokenChecks(deps: {
  connections: Pick<
    ConciergeConnections,
    "claimTokenChecks" | "recordTokenCheck" | "retryTokenCheck" | "lose"
  >;
  graph: Pick<MetaGraph, "debugToken">;
  openToken(connection: TokenCheck): Promise<string>;
  /** Only these hotels' connections (CONCIERGE_PROPERTY_IDS). */
  propertyIds: readonly string[];
  now?: () => Date;
}) {
  const now = deps.now ?? (() => new Date());
  /** Kept or lost. Past Meta's end of data access the connection ends even if Meta still calls the
   * token valid: the reminder promised Concierge stops answering then, and Meta's docs don't exempt
   * Instagram messaging from that end. */
  async function check(connection: TokenCheck, at: Date): Promise<"kept" | "lost"> {
    const answer = await deps.graph.debugToken(await deps.openToken(connection));
    const accessEnded = answer.dataAccessExpiresAt !== null && answer.dataAccessExpiresAt <= at;
    if (answer.valid && !accessEnded) {
      await deps.connections.recordTokenCheck(connection, answer.dataAccessExpiresAt);
      return "kept";
    }
    return (await deps.connections.lose(connection, at)) ? "lost" : "kept";
  }
  return {
    /** `stopped`: the worker is closing; the connections not yet checked are due again in an hour. */
    async run(limit = 20, stopped: () => boolean = () => false): Promise<TokenCheckRun> {
      const run: TokenCheckRun = { checked: 0, retried: 0, lostPropertyIds: [] };
      for (const connection of await deps.connections.claimTokenChecks(
        limit,
        now(),
        deps.propertyIds,
      )) {
        const at = now();
        if (!stopped()) {
          try {
            if ((await check(connection, at)) === "lost")
              run.lostPropertyIds.push(connection.propertyId);
            run.checked += 1;
            continue;
          } catch {
            // Meta, KMS or the database failed for a moment, which says nothing about the token.
          }
        }
        await deps.connections.retryTokenCheck(connection, at);
        run.retried += 1;
      }
      return run;
    },
  };
}
