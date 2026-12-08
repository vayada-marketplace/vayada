import { requireAuthContext } from "@vayada/backend-auth";
import type { HttpErrorEnvelope } from "@vayada/backend-http";
import type { FastifyInstance, FastifyPluginOptions, FastifyReply, FastifyRequest } from "fastify";

import {
  GUEST_DATA_KINDS,
  GUEST_DATA_PERMISSION,
  isGuestDataKind,
} from "../ai/guestData/guestData.js";
import type { AiConnectionStore, GrantPair } from "../ai/mcp/connections.js";
import type { WorkOSAuthorizedAppRevoker } from "../ai/mcp/workosAuthorizedApps.js";

/**
 * VAY-2513: "Connected AI apps" (the pages come with VAY-2514).
 * - `GET /api/ai/connections`: your own AI apps in this account; the account owner sees everyone's.
 * - `POST /api/ai/connections/:connectionId/revoke`: yours, or any as the owner.
 * - `POST /api/ai/connections/revoke-all`: all of yours; the owner may pass `scope: "account"`.
 * - `GET|PUT /api/ai/settings`: the owner's switch "AI connections: on (default) / off".
 * - `PUT /api/ai/settings/guest-data`: the owner turns one kind of guest data on or off for every
 *   AI app in the account (VAY-2529); "Connected AI apps" lists them for everyone.
 * - `GET /api/ai/connect/preview` and `POST /api/ai/connect`: the connect page, WorkOS's Login URI
 *   page (VAY-2512). The Yes records an approval for this account, then WorkOS completes the
 *   AI app's sign-in and answers where the browser goes next. Asked on every new connection.
 * Only the vayada apps' own signed-in sessions (the same gate as the Yes/No to AI changes); no AI
 * ever reaches these (never-list: AI connections). Staff signed in as the person may look, never
 * change. The owner is the `hotel_owner` membership, as for the AI activity.
 */

export type AiConnectionRoutesOptions = {
  store: AiConnectionStore;
  /**
   * VAY-2633: clears a removed AI app's grant at WorkOS at once, so its refresh token stops with
   * the Remove. Without it (or when WorkOS fails) the upkeep clears it a minute later, as before.
   */
  grantRevoker?: WorkOSAuthorizedAppRevoker;
  /** The vayada apps' origins (AUTH_ALLOWED_ORIGINS). */
  allowedOrigins: readonly string[];
  /** The connect page's WorkOS side; without it the connect page says AI apps are not open. */
  connect?: {
    /** Whether AI apps may connect to this account now (MCP on for it, the test-week gate). */
    available(organizationId: string): Promise<boolean>;
    /** WorkOS Standalone Connect: hand the signed-in person to the AI app's pending sign-in. */
    complete(input: {
      externalAuthId: string;
      user: { id: string; email: string };
    }): Promise<{ redirectUri: string }>;
  };
  /** The address AI apps add as a connector (MCP_RESOURCE_URL), shown on "Connected AI apps". */
  mcpAddress?: string;
};

/** WorkOS's external_auth_id: opaque, short, URL-safe. */
const EXTERNAL_AUTH_ID = /^[A-Za-z0-9_-]{1,200}$/;

/** Why the connect page can't connect: the page shows the matching outcome (VAY-2511 board). */
type ConnectBlock = "not_open" | "switched_off" | "no_access";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function sendError(
  reply: FastifyReply,
  statusCode: 403 | 404 | 409 | 422,
  code: string,
  message: string,
): FastifyReply {
  const body: HttpErrorEnvelope = {
    statusCode,
    code,
    category:
      statusCode === 403
        ? "authorization"
        : statusCode === 404
          ? "not_found"
          : statusCode === 409
            ? "conflict"
            : "validation",
    message,
  };
  return reply.status(statusCode).send(body);
}

export async function registerAiConnectionRoutes(
  app: FastifyInstance,
  options: FastifyPluginOptions & AiConnectionRoutesOptions,
): Promise<void> {
  const { store, allowedOrigins, connect, mcpAddress, grantRevoker } = options;
  const availableFor = async (organizationId: string) =>
    connect ? connect.available(organizationId) : false;

  /**
   * VAY-2633: after a Remove, the person's grant for that AI app is deleted at WorkOS at once, when
   * no live connection of that app is left for them (the upkeep's rule), so the removed app can't
   * get a new token and come back on the next Yes. The Remove stands whatever WorkOS answers: a
   * grant not cleared here, the upkeep clears a minute later.
   */
  async function clearGrantsNow(
    request: FastifyRequest,
    target: { organizationId: string; connectionId?: string; userId?: string },
  ) {
    if (!grantRevoker || !store.grantsToClear || !store.grantStillFree || !store.markGrantCleared)
      return;
    let pairs: GrantPair[];
    try {
      pairs = await store.grantsToClear(target);
    } catch (err) {
      request.log.warn({ err }, "AI app grants to clear on Remove could not be read");
      return;
    }
    // One app at a time would add WorkOS's timeout per app to "Remove all of mine".
    await Promise.allSettled(
      pairs.map(async (pair) => {
        try {
          // Asked again right before the call, as the upkeep does: a reconnect may have bound.
          if (!(await store.grantStillFree!(pair))) return;
          await grantRevoker.revoke(pair);
          await store.markGrantCleared!(pair);
        } catch (err) {
          request.log.warn(
            { err, clientId: pair.clientId },
            "AI app grant not cleared at WorkOS on Remove; the upkeep will clear it",
          );
        }
      }),
    );
  }

  /** The signed-in person in a hotel account, or null once the refusal is sent. */
  function personOf(request: FastifyRequest, reply: FastifyReply, changing: boolean) {
    const context = requireAuthContext(request);
    const refuse = (message: string) => {
      sendError(reply, 403, "forbidden", message);
      return null;
    };
    if (context.audit.source === "agent" || context.delegation)
      return refuse("AI connections are not available to AI actions.");
    if (!context.actor.providerIdentity.sessionId)
      return refuse("Manage AI apps in vayada, signed in with your own login.");
    const origin = request.headers.origin;
    if (!origin || !allowedOrigins.includes(origin))
      return refuse("Manage AI apps in a vayada app.");
    if (changing && context.actor.providerIdentity.impersonated)
      return refuse("Staff signed in as this person can't change their AI apps.");
    if (context.selectedOrganization.kind !== "hotel_group")
      return refuse("AI connections belong to a hotel account.");
    return {
      organizationId: context.selectedOrganization.organizationId,
      userId: context.actor.internalUserId,
      workosUserId: context.actor.providerIdentity.providerUserId,
      email: context.actor.email,
      owner: context.membership.roleKey === "hotel_owner",
      permissions: context.membership.permissions,
    };
  }

  /** The first reason this person can't connect an AI app to this account, if any. */
  async function connectBlock(
    person: { organizationId: string; userId: string },
    mayConnect: boolean,
  ): Promise<ConnectBlock | null> {
    if (!connect || !(await connect.available(person.organizationId))) return "not_open";
    // No PMS access first: switching AI apps on would not help this login.
    if (!mayConnect) return "no_access";
    if (!(await store.connectionsEnabled(person.organizationId))) return "switched_off";
    return null;
  }

  app.get("/connect/preview", async (request, reply) => {
    const person = personOf(request, reply, true);
    if (!person) return reply;
    const preview = await store.preview(person);
    if (!preview) return sendError(reply, 403, "no_access", "This account can't connect AI apps.");
    return reply.header("cache-control", "private, no-store").send({
      accountName: preview.accountName,
      roleName: preview.roleName,
      roleKey: preview.roleKey,
      email: person.email,
      blocked: await connectBlock(person, preview.mayConnect),
    });
  });

  app.post<{ Body: { externalAuthId?: unknown } | undefined }>(
    "/connect",
    async (request, reply) => {
      const person = personOf(request, reply, true);
      if (!person) return reply;
      const externalAuthId = request.body?.externalAuthId;
      if (typeof externalAuthId !== "string" || !EXTERNAL_AUTH_ID.test(externalAuthId))
        return sendError(reply, 422, "link_expired", "This connect link is not valid.");
      const preview = await store.preview(person);
      const blocked = await connectBlock(person, preview?.mayConnect ?? false);
      if (blocked || !connect)
        return sendError(
          reply,
          403,
          blocked ?? "not_open",
          "This account can't connect AI apps now.",
        );
      // The Yes first, so it is there when the AI app's first call arrives.
      const approval = await store.approve(person);
      if (!approval) return sendError(reply, 403, "no_access", "This login can't connect AI apps.");
      try {
        const { redirectUri } = await connect.complete({
          externalAuthId,
          user: { id: person.userId, email: person.email },
        });
        return reply.header("cache-control", "private, no-store").send({ redirectUri });
      } catch (error) {
        const status = (error as { status?: unknown } | null)?.status;
        request.log.warn(
          { status: typeof status === "number" ? status : undefined },
          "AI connect: WorkOS did not complete the sign-in",
        );
        // No grant came of this Yes: it must not wait for another grant's first call.
        await store
          .withdrawApproval({ id: approval.id, userId: person.userId })
          .catch((withdrawError: unknown) =>
            request.log.warn({ err: withdrawError }, "AI connect: withdrawing the Yes failed"),
          );
        // WorkOS refusing the link (unknown, expired, already used) vs. anything else (our key,
        // a rate limit, WorkOS down): only the first is fixed by starting again in the AI app.
        return status === 400 || status === 404 || status === 410
          ? sendError(reply, 422, "link_expired", "This connect link has expired.")
          : reply.status(503).header("retry-after", "5").send({
              statusCode: 503,
              code: "unavailable",
              category: "dependency",
              message: "Couldn't finish connecting. Try again in a minute.",
            });
      }
    },
  );

  app.get("/connections", async (request, reply) => {
    const person = personOf(request, reply, false);
    if (!person) return reply;
    const [connections, settings, available] = await Promise.all([
      store.list({
        organizationId: person.organizationId,
        ...(person.owner ? {} : { userId: person.userId }),
      }),
      store.accountSettings(person.organizationId),
      availableFor(person.organizationId),
    ]);
    const connectionsEnabled = settings?.connectionsEnabled ?? true;
    return reply.header("cache-control", "private, no-store").send({
      connections: connections.map((connection) => ({
        ...connection,
        mine: connection.userId === person.userId,
      })),
      owner: person.owner,
      connectionsEnabled,
      accountName: settings?.accountName ?? "",
      // "Switched off by you on 16 Dec": when, and by whom.
      switchedOff:
        settings && !connectionsEnabled
          ? {
              at: settings.updatedAt,
              byMe: settings.updatedByUserId === person.userId,
              byName: settings.updatedByName,
            }
          : null,
      // VAY-2529: what every AI app here also sees; null for a kind that is off.
      guestData: Object.fromEntries(
        Object.entries(settings?.guestData ?? {}).map(([kind, on]) => [
          kind,
          on ? { at: on.at, byMe: on.byUserId === person.userId, byName: on.byName } : null,
        ]),
      ),
      // The kinds this person's own AI apps get: those on that the person may also see in vayada
      // (finance further needs finance access to the property it asks about).
      guestDataForMe: GUEST_DATA_KINDS.filter((kind) => {
        const needs = GUEST_DATA_PERMISSION[kind];
        return settings?.guestData[kind] && (!needs || person.permissions.includes(needs));
      }),
      // Whether AI apps may connect to this account now (the test-week gate), and where to.
      available,
      mcpAddress: available ? (mcpAddress ?? null) : null,
    });
  });

  app.post<{ Params: { connectionId: string } }>(
    "/connections/:connectionId/revoke",
    async (request, reply) => {
      const person = personOf(request, reply, true);
      if (!person) return reply;
      const { connectionId } = request.params;
      if (!UUID.test(connectionId))
        return sendError(reply, 404, "not_found", "No such AI connection.");
      // Your own connection, or, as the owner, anyone's in the account.
      const revoked =
        (await store.revoke({
          organizationId: person.organizationId,
          target: { connectionId, userId: person.userId },
          actorUserId: person.userId,
          reason: "self",
        })) ||
        (person.owner
          ? await store.revoke({
              organizationId: person.organizationId,
              target: { connectionId },
              actorUserId: person.userId,
              reason: "owner",
            })
          : 0);
      if (!revoked) return sendError(reply, 404, "not_found", "No such AI connection.");
      await clearGrantsNow(request, { organizationId: person.organizationId, connectionId });
      return reply.send({ revoked });
    },
  );

  app.post<{ Body: { scope?: unknown } | undefined }>(
    "/connections/revoke-all",
    async (request, reply) => {
      const person = personOf(request, reply, true);
      if (!person) return reply;
      const scope = request.body?.scope ?? "mine";
      if (scope !== "mine" && scope !== "account")
        return sendError(reply, 422, "invalid_scope", 'scope must be "mine" or "account".');
      if (scope === "account" && !person.owner)
        return sendError(reply, 403, "forbidden", "Only the account owner revokes everyone's.");
      const revoked = await store.revoke({
        organizationId: person.organizationId,
        target: scope === "mine" ? { userId: person.userId } : { wholeAccount: true },
        actorUserId: person.userId,
        reason: scope === "mine" ? "self" : "owner",
      });
      // The person's own apps: cleared at once. The whole account's: the upkeep, as before.
      if (scope === "mine" && revoked)
        await clearGrantsNow(request, {
          organizationId: person.organizationId,
          userId: person.userId,
        });
      return reply.send({ revoked });
    },
  );

  app.get("/settings", async (request, reply) => {
    const person = personOf(request, reply, false);
    if (!person) return reply;
    const [connectionsEnabled, available] = await Promise.all([
      store.connectionsEnabled(person.organizationId),
      availableFor(person.organizationId),
    ]);
    // `available` decides whether Settings shows the "Connected AI apps" card at all.
    return reply.header("cache-control", "private, no-store").send({
      connectionsEnabled,
      available,
    });
  });

  app.put<{ Body: { connectionsEnabled?: unknown } | undefined }>(
    "/settings",
    async (request, reply) => {
      const person = personOf(request, reply, true);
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

  app.put<{ Body: { kind?: unknown; on?: unknown } | undefined }>(
    "/settings/guest-data",
    async (request, reply) => {
      const person = personOf(request, reply, true);
      if (!person) return reply;
      if (!person.owner)
        return sendError(
          reply,
          403,
          "forbidden",
          "Only the account owner decides what AI apps may see.",
        );
      const { kind, on } = request.body ?? {};
      if (!isGuestDataKind(kind) || typeof on !== "boolean")
        return sendError(
          reply,
          422,
          "invalid_setting",
          "kind must be finance, guest_names, guest_text or contact_details; on true or false.",
        );
      const saved = await store.setGuestData({
        organizationId: person.organizationId,
        kind,
        on,
        actorUserId: person.userId,
      });
      if (saved === "locked")
        return sendError(
          reply,
          409,
          "guest_data_locked",
          "Guest-written text and contact details can't both be on. Turn the other one off first.",
        );
      // Ids and the kind only: who let AI apps see what, and when.
      request.log.info(
        { organizationId: person.organizationId, userId: person.userId, kind, on },
        "AI apps guest data setting changed",
      );
      const settings = await store.accountSettings(person.organizationId);
      const now = settings?.guestData[kind] ?? null;
      return reply.send({
        kind,
        on: now !== null,
        switch: now
          ? { at: now.at, byMe: now.byUserId === person.userId, byName: now.byName }
          : null,
      });
    },
  );
}
