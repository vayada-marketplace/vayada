import type { PermissionKey } from "@vayada/backend-auth";
import type { FastifyInstance, FastifyRequest } from "fastify";

import {
  AI_SWITCH_SURFACES,
  type AiSwitchAdmin,
  type AiSwitchState,
  type AiSwitchSurface,
} from "../../../ai/limits/aiSwitches.js";
import { enforceRoutePolicy } from "../../policy.js";

export type PlatformAiSwitchRoutesOptions = { admin: AiSwitchAdmin };

const PLATFORM_RESOURCE = {
  product: "platform",
  resourceType: "platform",
  resourceId: "vayada",
  allowedRelationships: ["operator"],
} as const;
/** The platform admin write permission, as for AI budgets. */
const MANAGE: PermissionKey = "platform.user.suspend";
const READ: PermissionKey = "platform.admin.read";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const STATES: readonly (AiSwitchState | null)[] = ["on", "off", "listed", null];

/**
 * vayada staff switch AI off or on: all AI, AI apps over MCP, the in-app assistant, and the same
 * for one hotel account (VAY-2510, decision 206). Only staff: /api/platform/admin is on the AI
 * never list, so no AI can switch itself on.
 */
export async function registerPlatformAiSwitchRoutes(
  app: FastifyInstance,
  options: PlatformAiSwitchRoutesOptions,
): Promise<void> {
  app.get("/ai-switches", async (request, reply) => {
    authorize(request, READ);
    reply.header("Cache-Control", "private, no-store");
    return { switches: await options.admin.list() };
  });

  app.put("/ai-switches", async (request, reply) => {
    const context = authorize(request, MANAGE);
    const body = record(request.body);
    const surface = body?.["surface"];
    const organizationId = body?.["organizationId"];
    const state = body?.["state"];
    const reason = typeof body?.["reason"] === "string" ? body["reason"].trim() : "";
    if (
      !AI_SWITCH_SURFACES.includes(surface as AiSwitchSurface) ||
      !(
        organizationId === null ||
        (typeof organizationId === "string" && UUID_PATTERN.test(organizationId))
      ) ||
      !STATES.includes(state as AiSwitchState | null) ||
      !reason ||
      reason.length > 500
    )
      return reply.status(400).send({
        code: "invalid_ai_switch",
        detail:
          'Provide surface ("all", "mcp", "in_app" or "changes"), organizationId (a hotel account id, or null for every account), state and a reason of up to 500 characters.',
      });
    const result = await options.admin.set({
      surface: surface as AiSwitchSurface,
      organizationId: organizationId === null ? null : (organizationId as string).toLowerCase(),
      state: state as AiSwitchState | null,
      reason,
      audit: {
        actorUserId: context.actor.internalUserId,
        requestId: context.audit.requestId,
        correlationId: context.audit.correlationId ?? context.audit.requestId,
        requestedAt: context.audit.receivedAt,
      },
    });
    if (result === "unknown_account")
      return reply.status(404).send({ code: "hotel_account_not_found" });
    if (result === "invalid")
      return reply.status(400).send({
        code: "invalid_ai_switch",
        detail:
          'The switch for every account is "on", "off" or "listed"; an account\'s is "off", "listed" or null to remove it.',
      });
    return { switches: result };
  });
}

/** vayada staff only: the permission, the Vayada operator resource and vayada's own organization. */
function authorize(request: FastifyRequest, permission: PermissionKey) {
  const context = enforceRoutePolicy(request, { permission, resource: PLATFORM_RESOURCE });
  if (
    context.selectedOrganization.kind !== "platform" ||
    context.selectedOrganization.status !== "active"
  )
    throw Object.assign(new Error("vayada staff access is required."), { statusCode: 403 });
  return context;
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}
