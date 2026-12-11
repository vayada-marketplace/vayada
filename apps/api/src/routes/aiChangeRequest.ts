import type { RequestContext } from "@vayada/backend-auth";

const AI_CHANGE_CALL = /^op_([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

/** The AI change a request runs for (the executor's delegation), or null for anyone else. */
export function aiChangeOperationId(context: RequestContext): string | null {
  if (context.delegation?.access !== "change") return null;
  return AI_CHANGE_CALL.exec(context.delegation.toolCallId)?.[1]?.toLowerCase() ?? null;
}

type Queryable = {
  query<Row extends Record<string, unknown>>(
    text: string,
    values?: unknown[],
  ): Promise<{ rows: Row[] }>;
};

/**
 * VAY-2532: whether an AI change runs a change someone said Yes to. Some routes (a review's
 * Submit response, the inbox Send) take no AI call but this one: the executor's request for an
 * operation that asked first, of the named action, on this property, for this person, running.
 * An operation that asks first runs only after a person's Yes on its card (pendingActions.ts).
 * VAY-2663 (decision 279a): or an AI app's MCP change, which runs at once from the chat once
 * proposeChange's guard, caps and amount check let it (an in-app change still needs the Yes).
 */
export async function isAskedFirstAiChange(
  db: Queryable,
  operationId: string,
  expected: {
    action: string;
    organizationId: string;
    propertyId: string;
    userId: string;
    /** The record the Yes was for, as the operation's arguments name it (e.g. its reviewId). */
    argument?: { name: string; value: string };
  },
): Promise<boolean> {
  const result = await db.query<{ found: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM platform.ai_operations
       WHERE id = $1::uuid AND (action_group = 'ask' OR surface = 'mcp') AND action = $2
         AND organization_id = $3::uuid AND property_id = $4::uuid AND user_id = $5::uuid
         AND status = 'running'
         AND ($6::text IS NULL OR lower(arguments ->> $6::text) = lower($7::text))
     ) AS found`,
    [
      operationId,
      expected.action,
      expected.organizationId,
      expected.propertyId,
      expected.userId,
      expected.argument?.name ?? null,
      expected.argument?.value ?? null,
    ],
  );
  return result.rows[0]?.found === true;
}
