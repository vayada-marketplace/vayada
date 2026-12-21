// Runs one registered AI action as the signed-in user and returns only its allow-listed output
// (VAY-2507). Errors come back in one shape whatever the route answered (VAY-2567 rank 5), and
// never carry the route's own body, so nothing outside the allow-list leaves through an error.
//
// Every call writes exactly one AI action log row (VAY-2508), whatever its outcome: who, where,
// which action, the ids, dates and enum values of its input (never free text, never its output)
// and the keys that join it to the route's own audit rows.
//
// Before any of that, the call passes the AI call limits (VAY-2510): staff's switches, calls a
// minute and a day, and a slot among the few AI reads that may run at once. A call refused by a
// switch or a limit writes no row (they are summed in the app log instead); one that waited for a
// slot in vain is logged as busy.
//
// Whatever the AI sends comes back as a result. It throws only for the caller's own mistakes,
// before anything runs: a context that is not delegated, or an entry the log would refuse.
import { randomUUID } from "node:crypto";

import {
  delegatedPropertyIds,
  DelegationRefusedError,
  type RequestContext,
} from "@vayada/backend-auth";
import type { FastifyInstance } from "fastify";

import {
  isLoggableUuid,
  withAiActionLog,
  type AiActionLog,
  type AiActionOutcome,
} from "../actionLog/actionLog.js";
import { argumentKindsOf } from "../actionLog/argumentKinds.js";
import { DEFAULT_PROPERTY_PARAMS, runDelegatedRead } from "../delegatedRead.js";
import {
  guestDataForCall,
  keepAllowedGuestData,
  type GuestDataKind,
} from "../guestData/guestData.js";
import type { Admission, AiCallLimits } from "../limits/aiCallLimits.js";
import {
  isComposedAction,
  type AiAction,
  type BaseReadResult,
  type ComposedAction,
} from "./defineComposedAction.js";
import type { AiSurface, RouteAction } from "./defineRouteAction.js";
import { surfaceOf } from "./registry.js";

export type ActionErrorCode =
  | "invalid_input"
  | "not_allowed"
  | "not_found"
  | "busy"
  | "unavailable"
  | "unexpected_response"
  | "failed"
  // VAY-2510: staff switched AI off here; too many calls (retryAfterSeconds says when to try
  // again); the answer is larger than the AI may get in one go.
  | "switched_off"
  | "rate_limited"
  | "too_large";

/** Every code, for a surface that maps them (MCP tool errors, VAY-2515). */
export const ACTION_ERROR_CODES: readonly ActionErrorCode[] = [
  "invalid_input",
  "not_allowed",
  "not_found",
  "busy",
  "unavailable",
  "unexpected_response",
  "failed",
  "switched_off",
  "rate_limited",
  "too_large",
];

export type ActionError = { code: ActionErrorCode; message: string; retryAfterSeconds?: number };
export type ActionResult = { ok: true; data: unknown } | { ok: false; error: ActionError };

export type RunRouteActionOptions = {
  /** Where the call's one row goes. Required: no AI action runs without its row. */
  log: AiActionLog;
  /** The task's AI call limits (VAY-2510). Required: no AI action runs uncounted. */
  limits: AiCallLimits;
  /** The outside AI app's client id (MCP) or our own feature, e.g. "in_app_assistant". */
  client: string;
  /** The provider's tool-call id or the MCP JSON-RPC id: logged, never the identity. */
  externalCallId?: string | null;
  /** provider/model/region when vayada pays for the model (in-app). */
  model?: string | null;
  /**
   * VAY-2529: the guest data kinds the account owner turned on for AI apps (MCP passes the
   * connection's account settings). Absent: none, so every guest data field is dropped.
   */
  guestData?: readonly GuestDataKind[];
  /** Told when a row could not be written; defaults to the app's error log. */
  onLogFailure?: (error: unknown) => void;
  clock?: () => number;
};

/** How each answer is logged; the error code itself is logged too. */
const OUTCOME: Record<ActionErrorCode, AiActionOutcome> = {
  invalid_input: "invalid",
  not_allowed: "denied",
  // Nothing broke: what was asked for isn't there (e.g. no prices published yet).
  not_found: "invalid",
  busy: "failed",
  unavailable: "failed",
  // The route answered, but outside the allow-list: we refused to pass it on.
  unexpected_response: "refused",
  failed: "failed",
  // Refused before the row opens, so never logged; listed for completeness.
  switched_off: "denied",
  rate_limited: "refused",
  // The route answered, but more than the AI may get: we refused to pass it on.
  too_large: "refused",
};

const REFUSED_MESSAGE: Record<"switched_off" | "rate_limited" | "unavailable", string> = {
  switched_off: "AI is switched off here right now.",
  rate_limited: "Too many requests. Try again later.",
  unavailable: "This is unavailable right now.",
};

const failure = (code: ActionErrorCode, message: string): ActionResult => ({
  ok: false,
  error: { code, message },
});

/** What the AI is told when the limits refuse a call (also a change proposal's refusal). */
export function admissionError(admission: Extract<Admission, { ok: false }>): ActionError {
  const error: ActionError = { code: admission.code, message: REFUSED_MESSAGE[admission.code] };
  if (admission.retryAfterSeconds !== undefined) {
    error.retryAfterSeconds = admission.retryAfterSeconds;
  }
  return error;
}

type ParsedInput = ReturnType<RouteAction["input"]["safeParse"]>;

/**
 * Runs one AI action as the person: a route action's route, or a combined action's base reads
 * (VAY-2509). Either way one admission, one log row and one slot.
 */
export async function runRouteAction(
  app: FastifyInstance,
  context: RequestContext,
  action: AiAction,
  rawInput: unknown,
  options: RunRouteActionOptions,
): Promise<ActionResult> {
  // The surface comes from the delegation itself, so an MCP call can never run an in-app action.
  const surface = surfaceOf(context);
  if (!surface) {
    // Not an AI call: there is nobody to attribute a row to, so nothing runs.
    throw new TypeError("runRouteAction needs a delegated context");
  }
  // The caller's own mistakes still throw before anything runs, even when a limit would refuse.
  if (
    !isLoggableUuid(context.selectedOrganization.organizationId) ||
    !isLoggableUuid(context.actor.internalUserId)
  ) {
    throw new TypeError("runRouteAction needs a context with an account and a user id");
  }
  const admission = await options.limits.admit({
    surface,
    organizationId: context.selectedOrganization.organizationId,
    userId: context.actor.internalUserId,
    connectionId: context.delegation?.connectionId ?? null,
  });
  if (!admission.ok) return { ok: false, error: admissionError(admission) };
  const parsed = action.input.safeParse(rawInput ?? {});
  const propertyId = parsed.success ? propertyInScope(context, parsed.data) : null;
  // The id the route sees as its request id, so the row joins the route's own audit rows.
  const requestId = randomUUID();
  // VAY-2529: what this call may return besides the safe slice, and what it did return.
  const allowed = guestDataForCall(options.guestData, context, propertyId);
  const returned = new Set<GuestDataKind>();
  let ran = false;
  try {
    return await withAiActionLog<ActionResult>(
      options.log,
      {
        organizationId: context.selectedOrganization.organizationId,
        userId: context.actor.internalUserId,
        propertyId,
        surface,
        client: options.client,
        connectionId: loggable(context.delegation?.connectionId),
        conversationId: loggable(context.delegation?.conversationId),
        action: action.name,
        actionVersion: action.version,
        group: action.tier,
        // Invalid input is logged as sent: only declared ids, dates and enum values survive.
        arguments: parsed.success ? parsed.data : rawInput,
        argumentKinds: argumentKindsOf(action.input),
        sensitive: action.tier === "R2" || action.tier === "R2-finance",
        // What the route's own audit rows carry: this request id and the tool call's id.
        requestId,
        correlationId: context.audit.correlationId ?? null,
        externalCallId: options.externalCallId ?? null,
        model: options.model ?? null,
      },
      async () => {
        ran = true;
        let result: ActionResult;
        try {
          result = await runChecked(app, context, action, surface, parsed, requestId, {
            limits: options.limits,
            allowed,
            returned,
          });
        } catch {
          result = failure("failed", "The request did not succeed.");
        }
        if (!result.ok) {
          return {
            value: result,
            outcome: OUTCOME[result.error.code],
            errorCode: result.error.code,
          };
        }
        const recordsRead = propertyId ? [{ type: "property", id: propertyId }] : [];
        // Guest data that left is a security event (VAY-2529), whatever the action's tier.
        return {
          value: result,
          recordsRead,
          // VAY-2634: which kinds left, by name only.
          ...(returned.size > 0 ? { sensitive: true, guestDataKinds: [...returned] } : {}),
        };
      },
      { clock: options.clock },
    );
  } catch (error) {
    // Before the action ran, the entry itself was wrong: the caller's code, never the AI's input.
    if (!ran) throw error;
    // The row could not be written, so the answer is not handed on: an AI action that is not
    // logged did not happen as far as the AI knows. The database's error text stays here.
    const report =
      options.onLogFailure ??
      ((logError: unknown) => app.log.error({ err: logError }, "AI action log row not written"));
    report(error);
    return failure("unavailable", "This is unavailable right now.");
  }
}

/** The property column: only one the member may use, so it always names a real property. */
function propertyInScope(context: RequestContext, input: Record<string, unknown>): string | null {
  const allowed = new Set(delegatedPropertyIds(context));
  for (const name of DEFAULT_PROPERTY_PARAMS) {
    const value = input[name];
    if (isLoggableUuid(value) && allowed.has(value)) return value;
  }
  return null;
}

const loggable = (id: string | undefined): string | null => (isLoggableUuid(id) ? id : null);

/** The guest data one call may return, and the kinds it did return (VAY-2529). */
type GuestDataScope = {
  allowed: ReadonlySet<GuestDataKind>;
  returned: Set<GuestDataKind>;
};

async function runChecked(
  app: FastifyInstance,
  context: RequestContext,
  action: AiAction,
  surface: AiSurface,
  parsed: ParsedInput,
  requestId: string,
  { limits, ...guestData }: GuestDataScope & { limits: AiCallLimits },
): Promise<ActionResult> {
  if (!action.surfaces.includes(surface)) {
    return failure("not_allowed", "This action is not available here.");
  }
  if (!parsed.success) {
    // Paths and messages only, never the values the model sent.
    const issues = parsed.error.issues
      .slice(0, 5)
      .map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`);
    return failure("invalid_input", issues.join("; "));
  }
  if (!context.membership.permissions.includes(action.permission)) {
    return failure("not_allowed", "You do not have access to this.");
  }

  // Only now, with everything checked, does the call take one of the few slots.
  const release = await limits.slot(action.lane ?? "general");
  if (!release) {
    return failure("busy", "Too many AI requests are running right now. Try again in a moment.");
  }
  let result: ActionResult;
  try {
    result = isComposedAction(action)
      ? await runComposed(app, context, action, parsed.data, requestId)
      : await callRoute(app, context, action, parsed.data, requestId, guestData);
  } finally {
    release();
  }
  if (!result.ok) return result;
  const maxBytes = action.maxAnswerBytes ?? limits.settings.maxAnswerBytes;
  if (Buffer.byteLength(JSON.stringify(result.data)) > maxBytes) {
    return failure("too_large", "The answer is too long. Ask for a shorter range or fewer rows.");
  }
  return result;
}

/**
 * One base read inside a combined action, as the person (VAY-2509): its input and permission are
 * checked, then its route runs through its own allow-list. No admission, row or slot of its own:
 * the combined action holds them.
 */
export async function runBaseRead(
  app: FastifyInstance,
  context: RequestContext,
  base: RouteAction,
  input: Record<string, unknown>,
  requestId?: string,
): Promise<ActionResult> {
  const parsed = base.input.safeParse(input);
  // The combined action built a wrong input: its own mistake, never passed to the route.
  if (!parsed.success) return failure("failed", "The request did not succeed.");
  if (!context.membership.permissions.includes(base.permission)) {
    return failure("not_allowed", "You do not have access to this.");
  }
  // A combined action's part never hands guest data on (VAY-2529).
  return callRoute(app, context, base, parsed.data, requestId ?? randomUUID(), {
    allowed: new Set(),
    returned: new Set(),
  });
}

async function runComposed(
  app: FastifyInstance,
  context: RequestContext,
  action: ComposedAction,
  input: Record<string, unknown>,
  requestId: string,
): Promise<ActionResult> {
  const outcome = await action.run(input, (base, baseInput) =>
    action.uses.includes(base)
      ? runBaseRead(app, context, base, baseInput, requestId)
      : // A read it did not declare: the action's own mistake, refused before any route runs.
        Promise.resolve(failure("failed", "The request did not succeed.")),
  );
  if (!outcome.ok) return failure(knownCode(outcome), outcome.error.message);
  const output = action.output.safeParse(outcome.data);
  if (!output.success) {
    return failure("unexpected_response", "The answer changed shape; the action needs review.");
  }
  return { ok: true, data: output.data };
}

function knownCode(outcome: Extract<BaseReadResult, { ok: false }>): ActionErrorCode {
  const code = outcome.error.code as ActionErrorCode;
  return ACTION_ERROR_CODES.includes(code) ? code : "failed";
}

/** A route action's route as the person, with the answer mapped and through its allow-list. */
async function callRoute(
  app: FastifyInstance,
  context: RequestContext,
  action: RouteAction,
  data: Record<string, unknown>,
  requestId: string,
  guestData: GuestDataScope,
): Promise<ActionResult> {
  const params: Record<string, string> = {};
  const query: Record<string, string | number | boolean> = {};
  for (const [name, value] of Object.entries(data)) {
    if (value === undefined) continue;
    if (action.pathParamNames.includes(name)) params[name] = String(value);
    else query[name] = value as string | number | boolean;
  }
  const rows = action.guestData?.rowsWithGuestData;
  if (rows !== undefined && guestData.allowed.size > 0) {
    query.limit = typeof query.limit === "number" ? Math.min(query.limit, rows) : rows;
  }

  let response: { statusCode: number; body: unknown };
  try {
    response = await runDelegatedRead(app, {
      context,
      routeUrl: action.routeUrl,
      params,
      query,
      requestId,
    });
  } catch (error) {
    if (error instanceof DelegationRefusedError) {
      return failure("not_allowed", "You do not have access to this.");
    }
    // Never pass an error's own text on: it can carry bytes of a route's body.
    return failure("failed", "The request did not succeed.");
  }

  const { statusCode, body } = response;
  if (statusCode === 401 || statusCode === 403) {
    return failure("not_allowed", "You do not have access to this.");
  }
  if (statusCode === 404) return failure("not_found", "Not found.");
  if (statusCode === 409 || statusCode === 429) {
    return failure("busy", "Someone else is changing this right now. Try again in a moment.");
  }
  if (statusCode === 400 || statusCode === 422) {
    return failure("invalid_input", "The request was not accepted.");
  }
  if (statusCode >= 500) return failure("unavailable", "This is unavailable right now.");
  if (statusCode !== 200) return failure("failed", "The request did not succeed.");

  if (action.contractVersion !== undefined) {
    const version = (body as { contractVersion?: unknown } | null)?.contractVersion;
    if (version !== action.contractVersion) {
      return failure("unexpected_response", "The answer changed shape; the action needs review.");
    }
  }
  let projected = body;
  if (action.guestData && guestData.allowed.size === 0) {
    // Nothing is on for this call: guest data is never built, and a route field that happens to
    // sit at a tagged path goes before the parse (the body is this call's own copy).
    keepAllowedGuestData(body, action.guestData.fields, guestData.allowed);
  } else if (action.guestData) {
    try {
      projected = action.guestData.project(body);
    } catch {
      return failure("unexpected_response", "The answer changed shape; the action needs review.");
    }
  }
  const output = action.output.safeParse(projected);
  if (!output.success) {
    return failure("unexpected_response", "The answer changed shape; the action needs review.");
  }
  if (action.guestData) {
    const kinds = keepAllowedGuestData(output.data, action.guestData.fields, guestData.allowed);
    for (const kind of kinds) guestData.returned.add(kind);
  }
  return { ok: true, data: output.data };
}
