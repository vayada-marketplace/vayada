import { createHmac, timingSafeEqual } from "node:crypto";

import type { FastifyInstance, FastifyRequest } from "fastify";
import type { PropertyAccessRepository } from "@vayada/backend-authorization";
import { AuthorizationError } from "@vayada/backend-authorization";
import { z } from "zod";

import type { ChannelEvent, ConciergeChannelAdapter } from "../concierge/channel.js";
import type { ConciergeConnections } from "../concierge/connections.js";
import type { createConnectStateSigner } from "../concierge/connectState.js";
import {
  isMetaPermissionError,
  metaErrorFields,
  MetaGraphError,
  verifyMetaSignedRequest,
  type MetaGraph,
} from "../concierge/metaGraph.js";
import { previewReply } from "../concierge/rulesResponder.js";
import type { ConciergeTokenCodec } from "../concierge/tokenCodec.js";
import { enforcePmsPropertyRoutePolicy } from "./pmsPropertyPolicy.js";
import { enforcePropertyRoutePolicy, enforceRoutePolicy } from "./policy.js";

/**
 * Concierge's Instagram connection in Booking Admin (VAY-2539): start Facebook Login, finish it
 * with the code Booking Admin's callback page receives, read the connection, disconnect; and the
 * hotel's on/off switch (VAY-2551). Who may do it: whoever may change the hotel's booking settings
 * and reply in its PMS Inbox, because Concierge's chats land in the Inbox (decision 243) and
 * hotels without the PMS don't get v1.
 */
export type ConciergeConnectRoutesOptions = {
  graph: Pick<
    MetaGraph,
    "loginUrl" | "exchangeCode" | "userId" | "listPages" | "subscribePage" | "unsubscribePage"
  >;
  state: ReturnType<typeof createConnectStateSigner>;
  connections: ConciergeConnections;
  tokens: Pick<ConciergeTokenCodec, "open">;
  resolvePropertyId(hotelId: string): Promise<string | null>;
  /** The hotel's name as guests know it, for the reply preview. */
  hotelName(propertyId: string): Promise<string | null>;
  /** The hotels that may use Concierge (CONCIERGE_PROPERTY_IDS). */
  propertyIds: ReadonlySet<string>;
  propertyAccessRepository: PropertyAccessRepository;
  allowedOrigins: readonly string[];
};

type Scope = { hotelId: string; propertyId: string; userId: string };
const hotelIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const completion = z.strictObject({
  code: z.string().min(1).max(2048),
  state: z.string().min(1).max(1024),
});

export async function registerConciergeConnectRoutes(
  app: FastifyInstance,
  options: ConciergeConnectRoutesOptions,
) {
  const scopes = new WeakMap<FastifyRequest, Scope>();
  app.addHook("onRequest", async (request, reply) => {
    reply.header("Cache-Control", "private, no-store");
    const hotelId = (request.params as { hotelId?: string }).hotelId ?? "";
    if (!hotelIdSchema.safeParse(hotelId).success)
      return reply.code(400).send({ code: "invalid_hotel_id" });
    const context = enforceRoutePolicy(request, { permission: "booking.settings.manage" });
    if (context.selectedOrganization.kind !== "hotel_group") throw new AuthorizationError();
    const propertyId = await options.resolvePropertyId(hotelId);
    if (!propertyId) throw new AuthorizationError();
    const resource = {
      product: "booking",
      resourceType: "booking_hotel",
      resourceId: hotelId,
    } as const;
    await enforcePropertyRoutePolicy(
      request,
      {
        permission: "booking.settings.manage",
        property: {
          propertyId,
          targetResource: { product: "booking", resourceType: "booking_hotel" },
        },
        entitlement: { product: "booking", key: "booking-engine", resource },
        resource: { ...resource, allowedRelationships: ["owner", "operator"] },
      },
      options.propertyAccessRepository,
    );
    await enforcePmsPropertyRoutePolicy(
      request,
      { propertyId, permission: "pms.inbox.reply" },
      options.propertyAccessRepository,
    );
    if (!options.propertyIds.has(propertyId))
      return reply.code(403).send({ code: "concierge_not_available" });
    if (
      request.method !== "GET" &&
      (!request.headers.origin || !options.allowedOrigins.includes(request.headers.origin))
    )
      return reply.code(403).send({ code: "invalid_origin" });
    scopes.set(request, { hotelId, propertyId, userId: context.actor.internalUserId });
  });

  const path = "/hotels/:hotelId/concierge/instagram";
  const summary = async (propertyId: string) => {
    const [connection, live, handoverEmail, hotelName] = await Promise.all([
      options.connections.summary(propertyId),
      options.connections.isLive(propertyId),
      options.connections.handoverEmail(propertyId),
      // Only for the preview: if the name can't be read, the preview is hidden.
      options.hotelName(propertyId).catch(() => null),
    ]);
    // What a new chat gets, shown under the switch (decision 257).
    return { connection, live, handoverEmail, firstReply: previewReply(hotelName) };
  };

  app.get(path, async (request) => summary(scopes.get(request)!.propertyId));

  app.post(path + "/connect/start", { bodyLimit: 1024 }, async (request, reply) => {
    if (request.body !== undefined && !z.strictObject({}).safeParse(request.body).success)
      return reply.code(400).send({ code: "invalid_connect_request" });
    return { url: options.graph.loginUrl(options.state.sign(scopes.get(request)!)) };
  });

  app.post(path + "/connect", { bodyLimit: 4096 }, async (request, reply) => {
    const parsed = completion.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ code: "invalid_connect_request" });
    const scope = scopes.get(request)!;
    const state = options.state.verify(parsed.data.state);
    if (
      !state ||
      state.hotelId !== scope.hotelId ||
      state.propertyId !== scope.propertyId ||
      state.userId !== scope.userId
    )
      return reply.code(409).send({ code: "connect_expired" });
    let exchanging = true;
    try {
      const userToken = await options.graph.exchangeCode(parsed.data.code);
      exchanging = false;
      const shared = (await options.graph.listPages(userToken)).filter((page) => page.instagram);
      if (shared.length === 0) return reply.code(409).send({ code: "no_instagram_account" });
      // Someone who manages several hotels may have shared their Pages too, now or at an earlier
      // login: those whose account another hotel uses don't count. We don't guess between the rest.
      const taken = await options.connections.connectedElsewhere(
        scope.propertyId,
        shared.map((page) => page.instagram!.id),
      );
      const pages = shared.filter((page) => !taken.has(page.instagram!.id));
      if (pages.length === 0)
        return reply.code(409).send({ code: "instagram_connected_elsewhere" });
      if (pages.length > 1) return reply.code(409).send({ code: "several_instagram_accounts" });
      const page = pages[0]!;
      if (page.tasks.length > 0 && !page.tasks.includes("MESSAGING"))
        return reply.code(409).send({ code: "page_messaging_not_allowed" });
      const outcome = await options.connections.connect({
        propertyId: scope.propertyId,
        account: page.instagram!,
        pageId: page.id,
        externalUserId: await options.graph.userId(userToken),
        actorUserId: scope.userId,
        pageToken: page.accessToken,
      });
      if (outcome.status === "connected_elsewhere")
        return reply.code(409).send({ code: "instagram_connected_elsewhere" });
      if (outcome.status === "busy") return reply.code(409).send({ code: "connect_busy" });
      // Subscribed only once stored, so a disconnect in between can't leave it unsubscribed.
      try {
        await options.graph.subscribePage(page.id, page.accessToken);
      } catch (error) {
        await options.connections.abandon(outcome.connection);
        throw error;
      }
      request.log.info({ propertyId: scope.propertyId }, "Concierge Instagram account connected");
      // VAY-2552: the account Meta had ended while Concierge was live is back.
      if (await options.connections.resumeAfterReconnect(outcome.connection))
        request.log.info(
          { propertyId: scope.propertyId },
          "Concierge is live again after a reconnect",
        );
      return summary(scope.propertyId);
    } catch (error) {
      if (!(error instanceof MetaGraphError)) throw error;
      request.log.warn(
        { propertyId: scope.propertyId, exchanging, ...metaErrorFields(error) },
        "Concierge Instagram connect refused by Meta",
      );
      // A used, expired or foreign code: Meta answers 400 (OAuth code 100 or 190).
      if (exchanging && error.httpStatus === 400)
        return reply.code(409).send({ code: "connect_expired" });
      // Trying again can't help: the page says so instead of "in a few minutes".
      if (!exchanging && isMetaPermissionError(error))
        return reply.code(409).send({ code: "meta_permission_refused" });
      return reply.code(502).send({ code: "meta_unavailable" });
    }
  });

  // VAY-2551: the hotel's switch. It turns on only while an Instagram account is connected.
  app.put("/hotels/:hotelId/concierge/live", { bodyLimit: 1024 }, async (request, reply) => {
    const parsed = z.strictObject({ live: z.boolean() }).safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ code: "invalid_live_request" });
    const { propertyId, userId } = scopes.get(request)!;
    if (!(await options.connections.setLive(propertyId, parsed.data.live, userId)))
      return reply.code(409).send({ code: "instagram_not_connected" });
    request.log.info({ propertyId, live: parsed.data.live }, "Concierge switched");
    return summary(propertyId);
  });

  // VAY-2552: "Email me when a chat is handed over".
  app.put("/hotels/:hotelId/concierge/settings", { bodyLimit: 1024 }, async (request, reply) => {
    const parsed = z.strictObject({ handoverEmail: z.boolean() }).safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ code: "invalid_settings_request" });
    const { propertyId, userId } = scopes.get(request)!;
    await options.connections.setHandoverEmail(propertyId, parsed.data.handoverEmail, userId);
    request.log.info(
      { propertyId, handoverEmail: parsed.data.handoverEmail },
      "Concierge settings changed",
    );
    return summary(propertyId);
  });

  app.delete(path, async (request) => {
    const { propertyId } = scopes.get(request)!;
    const active = await options.connections.activeForProperty(propertyId);
    // Ended first: if a reconnect changed the connection meanwhile, its Page stays subscribed.
    // Ending it also turns the switch off.
    if (active && (await options.connections.end(active, "disconnected", "hotel_disconnected"))) {
      request.log.info({ propertyId }, "Concierge Instagram account disconnected");
      // Stop Meta sending this Page's messages to us; the connection is ended either way.
      if (active.pageId)
        try {
          const token = await options.tokens.open(
            { propertyId, connectionId: active.id, revision: active.tokenRevision },
            active.token,
          );
          await options.graph.unsubscribePage(active.pageId, token);
        } catch (error) {
          request.log.warn(
            { propertyId, ...(error instanceof MetaGraphError ? metaErrorFields(error) : {}) },
            "Concierge could not unsubscribe a disconnected Page",
          );
        }
    }
    return summary(propertyId);
  });
}

/**
 * Meta's "app removed" callback (Facebook Login settings > Deauthorize callback URL): ends every
 * connection the person made. Signed with the app secret; answers 200 so Meta doesn't retry.
 */
export async function registerMetaDeauthorizeRoute(
  app: FastifyInstance,
  options: { appSecret: string; connections: Pick<ConciergeConnections, "revokeForUser"> },
) {
  app.addContentTypeParser(
    "application/x-www-form-urlencoded",
    { parseAs: "string", bodyLimit: 8192 },
    (_request, body, done) => done(null, Object.fromEntries(new URLSearchParams(String(body)))),
  );
  app.post("/webhooks/meta/deauthorize", { bodyLimit: 8192 }, async (request, reply) => {
    const signed = (request.body as { signed_request?: unknown } | null)?.signed_request;
    const payload =
      typeof signed === "string" ? verifyMetaSignedRequest(signed, options.appSecret) : null;
    if (!payload) return reply.code(400).send({ code: "invalid_signed_request" });
    const ended = await options.connections.revokeForUser(payload.userId);
    request.log.info({ ended }, "Meta app removed: Concierge connections ended");
    return {};
  });
}

/**
 * The token Meta's webhook settings ask for, derived from the app secret so there is no extra
 * secret to keep: `printf %s vayada-concierge-webhook-verify-v1 | openssl dgst -sha256 -hmac
 * "$APP_SECRET"`, first 32 characters.
 */
export function metaWebhookVerifyToken(appSecret: string): string {
  return createHmac("sha256", appSecret)
    .update("vayada-concierge-webhook-verify-v1")
    .digest("hex")
    .slice(0, 32);
}

/**
 * Meta's Instagram messages webhook (VAY-2540): GET answers Meta's subscription check, POST takes
 * the events. Only bodies with the app secret's signature are read. Guest messages are in the
 * Inbox before Meta gets its 200; if that fails Meta gets 503 and delivers them again.
 */
export async function registerMetaMessageWebhookRoutes(
  app: FastifyInstance,
  options: {
    appSecret: string;
    adapter: Pick<ConciergeChannelAdapter, "verifySignature" | "parseEvents">;
    intake: { accept(events: readonly ChannelEvent[]): Promise<void> };
  },
) {
  // The signature covers the exact bytes Meta sent.
  app.removeContentTypeParser("application/json");
  app.addContentTypeParser(
    "application/json",
    { parseAs: "buffer", bodyLimit: 1024 * 1024 },
    (_request, body, done) => done(null, body),
  );

  app.get("/webhooks/meta", async (request, reply) => {
    const query = request.query as Record<string, unknown>;
    const verifyToken = Buffer.from(metaWebhookVerifyToken(options.appSecret));
    const token = Buffer.from(String(query["hub.verify_token"] ?? ""));
    const challenge = query["hub.challenge"];
    if (
      query["hub.mode"] !== "subscribe" ||
      token.length !== verifyToken.length ||
      !timingSafeEqual(token, verifyToken) ||
      typeof challenge !== "string" ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(challenge)
    )
      return reply.code(403).send({ code: "invalid_verification" });
    return reply.type("text/plain").send(challenge);
  });

  app.post("/webhooks/meta", { bodyLimit: 1024 * 1024 }, async (request, reply) => {
    const body = request.body;
    if (!Buffer.isBuffer(body) || !options.adapter.verifySignature(body, request.headers))
      return reply.code(401).send({ code: "invalid_signature" });
    try {
      await options.intake.accept(options.adapter.parseEvents(body));
    } catch (error) {
      // Only the error's kind: database errors can quote a row with guest text.
      request.log.warn(
        { errorName: (error as Error).name, errorCode: (error as { code?: unknown }).code },
        "Concierge could not take Meta's events; Meta will deliver them again",
      );
      return reply.code(503).send({ code: "try_again" });
    }
    return {};
  });
}
