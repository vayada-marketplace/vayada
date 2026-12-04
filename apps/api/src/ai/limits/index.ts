/**
 * VAY-2510: what an AI surface needs to stay inside the task's AI limits, in one place, so the
 * MCP endpoint (VAY-2515) and the in-app assistant import the same names and codes.
 */
import type { RequestContext } from "@vayada/backend-auth";

import type { AiAction } from "../actions/defineComposedAction.js";
import { listActionsFor, surfaceOf } from "../actions/registry.js";
import type { AiCallLimits } from "./aiCallLimits.js";

export type { AiSurface } from "../actions/defineRouteAction.js";
export { MAX_LIST_ROWS } from "../actions/defineRouteAction.js";
export {
  ACTION_ERROR_CODES,
  admissionError,
  type ActionError,
  type ActionErrorCode,
  type ActionResult,
} from "../actions/runRouteAction.js";
export {
  createAiCallLimits,
  createPgDailyCallCount,
  DEFAULT_AI_LIMITS,
  type Admission,
  type AiCallLimits,
  type AiCaller,
  type AiLane,
  type AiLimitSettings,
  type AiRefusal,
} from "./aiCallLimits.js";
export {
  AI_SWITCH_SURFACES,
  createCachedAiSwitches,
  createPgAiSwitchAdmin,
  createPgAiSwitches,
  changesSwitchedOn,
  switchedOn,
  type AiSwitchAdmin,
  type AiSwitchChange,
  type AiSwitchReading,
  type AiSwitchRow,
  type AiSwitches,
  type AiSwitchState,
  type AiSwitchSurface,
  type AiSwitchView,
} from "./aiSwitches.js";
export {
  createPgTurnsSince,
  createTurnAdmission,
  IN_APP_TURNS_PER_DAY,
  type AdmitTurn,
  type TurnAdmission,
} from "./turnLimit.js";

/** The error codes the limits add, which a surface shows as "try later" or "AI is off". */
export const AI_LIMIT_ERROR_CODES = ["switched_off", "rate_limited", "too_large", "busy"] as const;

/**
 * The actions to offer this user on this surface now: none while staff have AI switched off
 * there (the MCP tool list, VAY-2515). The in-app assistant keeps its list (a chat's tools are
 * part of its contract) and refuses the question instead (turnLimit.ts).
 */
export async function offeredActions(
  context: RequestContext,
  limits: Pick<AiCallLimits, "isOn">,
): Promise<AiAction[]> {
  const surface = surfaceOf(context);
  if (!surface) return [];
  if (!(await limits.isOn(surface, context.selectedOrganization.organizationId))) return [];
  return listActionsFor(context);
}
