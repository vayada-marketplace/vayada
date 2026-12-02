/**
 * The in-app assistant's own limit (VAY-2510, decision 206): staff's in-app switch, and at most
 * 50 questions a day per person (UTC day), counted from the stored turns. Checked once when a
 * question starts; its tool calls then pass the AI call limits like any AI read.
 */
import type { AiSwitches } from "./aiSwitches.js";

export const IN_APP_TURNS_PER_DAY = 50;

/** ok, or why the question is refused: switched off, the day's questions used, or busy. */
export type TurnAdmission = "ok" | "unavailable" | "daily_limit" | "busy";
export type AdmitTurn = (owner: {
  organizationId: string;
  userId: string;
}) => Promise<TurnAdmission>;

/** Questions this person started since `since`, in any account. */
export type TurnsSince = (userId: string, since: Date) => Promise<number>;

const DAY_MS = 24 * 60 * 60 * 1000;

export function createTurnAdmission(config: {
  switches: Pick<AiSwitches, "state">;
  turnsSince: TurnsSince;
  perDay?: number;
  now?: () => number;
}): AdmitTurn {
  const perDay = config.perDay ?? IN_APP_TURNS_PER_DAY;
  const now = config.now ?? Date.now;
  return async (owner) => {
    const switched = await config.switches.state("in_app", owner.organizationId);
    // The panel shows "AI is off" for unavailable; a switch read that failed is only a moment.
    if (switched === "unknown") return "busy";
    if (switched === "off") return "unavailable";
    const at = now();
    let turns: number;
    try {
      turns = await config.turnsSince(owner.userId, new Date(at - (at % DAY_MS)));
    } catch {
      // Not counted: the question waits for another moment rather than running uncounted.
      return "busy";
    }
    return turns >= perDay ? "daily_limit" : "ok";
  };
}

export function createPgTurnsSince(pool: {
  query<Row extends object>(text: string, values?: unknown[]): Promise<{ rows: Row[] }>;
}): TurnsSince {
  return async (userId, since) => {
    // The person's chats active since then (their user index: a turn's question moves its chat's
    // last activity), then each chat's turns.
    const { rows } = await pool.query<{ turns: number }>(
      `SELECT count(*)::int AS turns
         FROM platform.ai_conversations conversation
         JOIN platform.ai_conversation_turns turn ON turn.conversation_id = conversation.id
        WHERE conversation.user_id = $1::uuid AND conversation.last_activity_at >= $2
          AND turn.started_at >= $2`,
      [userId, since],
    );
    return rows[0]?.turns ?? 0;
  };
}
