import { requireAuthContext } from "@vayada/backend-auth";
import type { HttpErrorEnvelope } from "@vayada/backend-http";
import type { FastifyInstance, FastifyPluginOptions, FastifyReply, FastifyRequest } from "fastify";

import type { AiConnectionStore } from "../ai/mcp/connections.js";

/**
 * VAY-2513: "Connected AI apps" (the pages come with VAY-2514).
 * - `GET /api/ai/connections`: your own AI apps in this account; the account owner sees everyone's.
 * - `POST /api/ai/connections/:connectionId/revoke`: yours, or any as the owner.
 * - `POST /api/ai/connections/revoke-all`: all of yours; the owner may pass `scope: "account"`.
 * - `GET|PUT /api/ai/settings`: the owner's switch "AI connections: on (default) / off".
 * Self-scoped like the AI activity routes: the owner is the `hotel_owner` membership, and no AI
 * ever reaches these (never-list: AI connections), so a delegated context is refused.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function sendError(
  reply: FastifyReply,
  statusCode: 403 | 404 | 422,
  code: string,
  message: string,
): FastifyReply {
  const body: HttpErrorEnvelope = {
    statusCode,
    code,
    category:
      statusCode === 403 ? "authorization" : statusCode === 404 ? "not_found" : "validation",
    message,
  };
  return reply.status(statusCode).send(body);
}

/** The signed-in person in a hotel account, or the error already sent. */
function personOf(request: FastifyRequest, reply: FastifyReply) {
  const context = requireAuthContext(request);
  if (context.audit.source === "agent") {
    sendError(reply, 403, "forbidden", "AI connections are not available to AI actions.");
    return null;
  }
  if (context.selectedOrganization.kind !== "hotel_group") {
    sendError(reply, 403, "forbidden", "AI connections belong to a hotel account.");
    return null;
  }
  return {
    organizationId: context.selectedOrganization.organizationId,
    userId: context.actor.internalUserId,
    owner: context.membership.roleKey === "hotel_owner",
  };
}

export async function registerAiConnectionRoutes(
  app: FastifyInstance,
  options: FastifyPluginOptions & { store: AiConnectionStore },
): Promise<void> {
  const { store } = options;

  app.get("/connections", async (request, reply) => {
    const person = personOf(request, reply);
    if (!person) return reply;
    const [connections, connectionsEnabled] = await Promise.all([
      store.list({
        organizationId: person.organizationId,
        ...(person.owner ? {} : { userId: person.userId }),
      }),
      store.connectionsEnabled(person.organizationId),
    ]);
    return reply.header("cache-control", "private, no-store").send({
      connections: connections.map((connection) => ({
        ...connection,
        mine: connection.userId === person.userId,
      })),
      owner: person.owner,
      connectionsEnabled,
    });
  });

  app.post<{ Params: { connectionId: string } }>(
    "/connections/:connectionId/revoke",
    async (request, reply) => {
      const person = personOf(request, reply);
      if (!person) return reply;
      if (!UUID.test(request.params.connectionId))
        return sendError(reply, 404, "not_found", "No such AI connection.");
      // Your own connection, or, as the owner, anyone's in the account.
      const revoked =
        (await store.revoke({
          organizationId: person.organizationId,
          connectionId: request.params.connectionId,
          userId: person.userId,
          actorUserId: person.userId,
          reason: "self",
        })) ||
        (person.owner
          ? await store.revoke({
              organizationId: person.organizationId,
              connectionId: request.params.connectionId,
              actorUserId: person.userId,
              reason: "owner",
            })
          : 0);
      if (!revoked) return sendError(reply, 404, "not_found", "No such AI connection.");
      return reply.send({ revoked });
    },
  );

  app.post<{ Body: { scope?: unknown } | undefined }>(
    "/connections/revoke-all",
    async (request, reply) => {
      const person = personOf(request, reply);
      if (!person) return reply;
      const scope = request.body?.scope ?? "mine";
      if (scope !== "mine" && scope !== "account")
        return sendError(reply, 422, "invalid_scope", 'scope must be "mine" or "account".');
      if (scope === "account" && !person.owner)
        return sendError(reply, 403, "forbidden", "Only the account owner revokes everyone's.");
      const revoked = await store.revoke({
        organizationId: person.organizationId,
        ...(scope === "mine" ? { userId: person.userId } : {}),
        actorUserId: person.userId,
        reason: scope === "mine" ? "self" : "owner",
      });
      return reply.send({ revoked });
    },
  );

  app.get("/settings", async (request, reply) => {
    const person = personOf(request, reply);
    if (!person) return reply;
    return reply.header("cache-control", "private, no-store").send({
      connectionsEnabled: await store.connectionsEnabled(person.organizationId),
    });
  });

  app.put<{ Body: { connectionsEnabled?: unknown } | undefined }>(
    "/settings",
    async (request, reply) => {
      const person = personOf(request, reply);
      if (!person) return reply;
      if (!person.owner)
        return sendError(reply, 403, "forbidden", "Only the account owner switches AI on or off.");
      const enabled = request.body?.connectionsEnabled;
      if (typeof enabled !== "boolean")
        return sendError(
          reply,
          422,
          "invalid_setting",
          "connectionsEnabled must be true or false.",
        );
      await store.setConnectionsEnabled({
        organizationId: person.organizationId,
        enabled,
        actorUserId: person.userId,
      });
      return reply.send({ connectionsEnabled: enabled });
    },
  );
}
