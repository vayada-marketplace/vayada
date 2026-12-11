import type pg from "pg";

import type { GuestDataReadSince } from "./proposeChange.js";

/**
 * VAY-2635: whether the person's AI app read guest data (any sensitive read the action log kept:
 * guest-written text, names, contacts or finance) on this MCP connection or in this chat since a
 * time. No mark of its own: the action log is the record (coordinator, 12-08). A change without
 * a connection or chat to look at counts as read, so it asks first.
 */
export function createPgGuestDataReads(pool: Pick<pg.Pool, "query">): GuestDataReadSince {
  return async (input) => {
    const channel = input.surface === "mcp" ? input.connectionId : input.conversationId;
    if (!channel) return true;
    const result = await pool.query<{ read: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM platform.ai_tool_calls call
          WHERE call.organization_id = $1::uuid AND call.user_id = $2::uuid
            AND call.occurred_at > $3::timestamptz AND call.sensitive
            AND call.surface = $4
            AND CASE WHEN $4 = 'mcp' THEN call.connection_id ELSE call.conversation_id END
                = $5::uuid
       ) AS read`,
      [input.organizationId, input.userId, input.since.toISOString(), input.surface, channel],
    );
    // Anything but a plain "no" asks first.
    return result.rows[0]?.read !== false;
  };
}

/**
 * VAY-2663: whether the person's AI app read guest-written text (the guest_text kind: messages,
 * reviews, notes guests wrote) on this MCP connection or in this chat since a time. Then an MCP
 * change that moves money or reaches a guest is made in vayada (proposeChange.ts).
 */
export function createPgGuestTextReads(pool: Pick<pg.Pool, "query">): GuestDataReadSince {
  return async (input) => {
    const channel = input.surface === "mcp" ? input.connectionId : input.conversationId;
    if (!channel) return true;
    const result = await pool.query<{ read: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM platform.ai_tool_calls call
          WHERE call.organization_id = $1::uuid AND call.user_id = $2::uuid
            AND call.occurred_at > $3::timestamptz
            AND 'guest_text' = ANY(call.guest_data_kinds)
            AND call.surface = $4
            AND CASE WHEN $4 = 'mcp' THEN call.connection_id ELSE call.conversation_id END
                = $5::uuid
       ) AS read`,
      [input.organizationId, input.userId, input.since.toISOString(), input.surface, channel],
    );
    // Anything but a plain "no" refuses.
    return result.rows[0]?.read !== false;
  };
}
