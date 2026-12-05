import type { PermissionKey } from "@vayada/backend-auth";
import type { FastifyInstance, FastifyRequest } from "fastify";

import {
  normaliseInstagramUsername,
  type ConciergeGuestDeletion,
} from "../../../concierge/guestDeletion.js";
import { enforceRoutePolicy } from "../../policy.js";

export type PlatformConciergeGuestChatRoutesOptions = { deletion: ConciergeGuestDeletion };

const PLATFORM_RESOURCE = {
  product: "platform",
  resourceType: "platform",
  resourceId: "vayada",
  allowedRelationships: ["operator"],
} as const;
/** The platform admin write permission, as for AI budgets and switches. */
const MANAGE: PermissionKey = "platform.user.suspend";
const READ: PermissionKey = "platform.admin.read";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * vayada staff delete a guest's Concierge chat on the guest's request (VAY-2553, decision 255).
 * The search takes the username in the body, so it never shows up in request logs. Only staff:
 * /api/platform/admin is on the AI never list.
 */
export async function registerPlatformConciergeGuestChatRoutes(
  app: FastifyInstance,
  options: PlatformConciergeGuestChatRoutesOptions,
): Promise<void> {
  app.addHook("onClose", async () => options.deletion.close());

  app.post("/concierge/guest-chats/search", async (request, reply) => {
    authorize(request, READ);
    reply.header("Cache-Control", "private, no-store");
    const username = normaliseInstagramUsername(record(request.body)?.["username"]);
    if (!username)
      return reply.status(400).send({
        code: "invalid_instagram_username",
        detail: "Provide the guest's Instagram username: letters, digits, dots and underscores.",
      });
    return { chats: await options.deletion.find(username) };
  });

  app.post("/concierge/guest-chats/:conversationId/delete", async (request, reply) => {
    const context = authorize(request, MANAGE);
    const conversationId = record(request.params)?.["conversationId"];
    if (typeof conversationId !== "string" || !UUID_PATTERN.test(conversationId))
      return reply.status(400).send({ code: "invalid_conversation_id" });
    const deleted = await options.deletion.erase(conversationId.toLowerCase(), {
      actorUserId: context.actor.internalUserId,
      actorOrganizationId: context.selectedOrganization.organizationId,
      requestId: context.audit.requestId,
      correlationId: context.audit.correlationId ?? context.audit.requestId,
      requestedAt: context.audit.receivedAt,
    });
    if (!deleted) return reply.status(404).send({ code: "guest_chat_not_found" });
    return { deleted: true, propertyId: deleted.propertyId };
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
