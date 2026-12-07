import type { RequestContext } from "@vayada/backend-auth";

const AI_CHANGE_CALL = /^op_([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

/** The AI change a request runs for (the executor's delegation), or null for anyone else. */
export function aiChangeOperationId(context: RequestContext): string | null {
  if (context.delegation?.access !== "change") return null;
  return AI_CHANGE_CALL.exec(context.delegation.toolCallId)?.[1]?.toLowerCase() ?? null;
}
