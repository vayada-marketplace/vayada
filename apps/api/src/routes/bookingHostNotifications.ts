import { UnauthorizedError } from "@vayada/backend-auth";
import {
  AuthorizationError,
  hasPermission,
  type PropertyAccessRepository,
} from "@vayada/backend-authorization";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

import {
  HOST_NOTIFICATION_MARK_LIMIT,
  isHostNotificationKey,
  type BookingHostNotificationsRepository,
  type HostNotificationViewer,
  type HostSyncDomain,
} from "../domains/bookingHostNotifications.js";
import {
  canUsePms,
  enforcePropertyRoutePolicy,
  enforceRoutePolicy,
  firstHeldPermission,
} from "./policy.js";

export type BookingHostNotificationRoutesOptions = {
  repository: BookingHostNotificationsRepository;
  propertyAccessRepository: PropertyAccessRepository;
  /** The PMS syncs whose command runs in this environment, so "Retry sync" isn't offered when it would be
   * refused. */
  syncRetryDomains?: readonly HostSyncDomain[];
  /** The hotels on Concierge (CONCIERGE_PROPERTY_IDS): only they get its alerts (VAY-2552). */
  conciergePropertyIds?: ReadonlySet<string>;
};

const PERMISSION = "booking.reservation.read";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type Scope = { propertyId: string; viewer: HostNotificationViewer };

/** Booking Admin's notifications bell (VAY-2349): the selected property's feed, the person's read marks and
 * the team's done marks (VAY-2591).
 * Anyone who may read the property's reservations sees it; promo codes, guest contact and "Retry sync"
 * follow their own permissions. */
export async function registerBookingHostNotificationRoutes(
  app: FastifyInstance,
  options: BookingHostNotificationRoutesOptions,
) {
  const { repository, propertyAccessRepository, syncRetryDomains = [] } = options;
  const conciergePropertyIds = new Set(
    Array.from(options.conciergePropertyIds ?? [], (id) => id.toLowerCase()),
  );
  app.addHook("onClose", async () => repository.close?.());
  const scopes = new WeakMap<FastifyRequest, Scope>();
  const onRequest = async (request: FastifyRequest, reply: FastifyReply) => {
    const scope = await authorize(
      request,
      reply,
      propertyAccessRepository,
      syncRetryDomains,
      conciergePropertyIds,
    );
    if (scope) scopes.set(request, scope);
  };
  const scopeOf = (request: FastifyRequest) => {
    const scope = scopes.get(request);
    if (!scope) throw new Error("Notifications authorization missing");
    return scope;
  };

  app.get("/properties/:propertyId/notifications", { onRequest }, async (request, reply) => {
    const { propertyId, viewer } = scopeOf(request);
    // VAY-2744: only a bell that knows channel problems asks for them; an older one would show their red badge
    // with nothing under it.
    const channelProblems =
      (request.query as { channelProblems?: unknown }).channelProblems === "1";
    try {
      const feed = await repository.read(propertyId, { ...viewer, channelProblems });
      if (!feed) return reply.status(404).send({ code: "property_not_found" });
      return reply.header("Cache-Control", "private, no-store").send(feed);
    } catch (error) {
      request.log.error({ err: error, propertyId }, "Notifications read failed");
      return reply.status(503).send({ code: "notifications_unavailable" });
    }
  });

  app.post("/properties/:propertyId/notifications/read", { onRequest }, async (request, reply) => {
    const { propertyId, viewer } = scopeOf(request);
    const keys = notificationKeys(request.body);
    if (!keys) return reply.status(400).send({ code: "invalid_notification_keys" });
    try {
      await repository.markRead(propertyId, viewer.userId, keys);
      return reply.header("Cache-Control", "no-store").status(204).send();
    } catch (error) {
      request.log.error({ err: error, propertyId }, "Notifications mark read failed");
      return reply.status(503).send({ code: "notifications_unavailable" });
    }
  });

  // VAY-2591: "Mark as unread" removes the person's own read marks, and undoes "Mark as done" for the team.
  app.post(
    "/properties/:propertyId/notifications/unread",
    { onRequest },
    async (request, reply) => {
      const { propertyId, viewer } = scopeOf(request);
      const keys = notificationKeys(request.body);
      if (!keys) return reply.status(400).send({ code: "invalid_notification_keys" });
      try {
        await repository.markUnread(propertyId, viewer, keys);
        return reply.header("Cache-Control", "no-store").status(204).send();
      } catch (error) {
        request.log.error({ err: error, propertyId }, "Notifications mark unread failed");
        return reply.status(503).send({ code: "notifications_unavailable" });
      }
    },
  );

  // VAY-2591: "Mark as done" counts for the property's whole team, on items that need action now.
  app.post("/properties/:propertyId/notifications/done", { onRequest }, async (request, reply) => {
    const { propertyId, viewer } = scopeOf(request);
    const keys = notificationKeys(request.body);
    if (!keys) return reply.status(400).send({ code: "invalid_notification_keys" });
    try {
      const marked = await repository.markDone(propertyId, viewer, keys);
      if (marked.length === 0) return reply.status(404).send({ code: "notification_not_found" });
      return reply.header("Cache-Control", "no-store").status(204).send();
    } catch (error) {
      request.log.error({ err: error, propertyId }, "Notifications mark done failed");
      return reply.status(503).send({ code: "notifications_unavailable" });
    }
  });

  app.post(
    "/properties/:propertyId/notifications/read-all",
    { onRequest },
    async (request, reply) => {
      const { propertyId, viewer } = scopeOf(request);
      // What the person saw: the feed's generatedAt, and the sync card's key when one was shown.
      const body = (request.body ?? {}) as { before?: unknown; syncAlertKey?: unknown };
      const before = typeof body.before === "string" ? new Date(body.before) : null;
      if (
        typeof body !== "object" ||
        Object.keys(body).some((key) => key !== "before" && key !== "syncAlertKey") ||
        !before ||
        Number.isNaN(before.getTime()) ||
        (body.syncAlertKey !== undefined &&
          body.syncAlertKey !== null &&
          !isHostNotificationKey(body.syncAlertKey))
      )
        return reply.status(400).send({ code: "invalid_read_all" });
      try {
        // VAY-2744: a bell that shows channel problems marks them read too.
        const channelProblems =
          (request.query as { channelProblems?: unknown }).channelProblems === "1";
        await repository.markAllRead(
          propertyId,
          { ...viewer, channelProblems },
          {
            before,
            syncAlertKey: typeof body.syncAlertKey === "string" ? body.syncAlertKey : null,
          },
        );
        return reply.header("Cache-Control", "no-store").status(204).send();
      } catch (error) {
        request.log.error({ err: error, propertyId }, "Notifications mark all read failed");
        return reply.status(503).send({ code: "notifications_unavailable" });
      }
    },
  );
}

/** `{ keys: [...] }` with 1 to 100 notification keys, or null. */
function notificationKeys(body: unknown): string[] | null {
  if (!body || typeof body !== "object") return null;
  const keys = (body as { keys?: unknown }).keys;
  if (
    Object.keys(body).some((key) => key !== "keys") ||
    !Array.isArray(keys) ||
    keys.length === 0 ||
    keys.length > HOST_NOTIFICATION_MARK_LIMIT ||
    !keys.every(isHostNotificationKey)
  )
    return null;
  return keys;
}

async function authorize(
  request: FastifyRequest,
  reply: FastifyReply,
  propertyAccessRepository: PropertyAccessRepository,
  syncRetryDomains: readonly HostSyncDomain[],
  conciergePropertyIds: ReadonlySet<string>,
): Promise<Scope | null> {
  try {
    // VAY-2614: staff who may read this property's bookings in PMS (Hotel Admins, Hotel Members) see the
    // bell too, as on the Booking Admin dashboard; the owner-only booking key isn't a team-role permission.
    const permission = firstHeldPermission(request, [PERMISSION, "pms.reservation.read"]);
    const base = enforceRoutePolicy(request, { permission });
    if (base.selectedOrganization.kind !== "hotel_group") {
      reply.status(403).send({ code: "forbidden" });
      return null;
    }
    const rawPropertyId = (request.params as { propertyId?: unknown }).propertyId;
    if (typeof rawPropertyId !== "string" || !UUID_PATTERN.test(rawPropertyId)) {
      reply.status(400).send({ code: "invalid_property" });
      return null;
    }
    const propertyId = rawPropertyId.toLowerCase();
    const resource = {
      product: "booking",
      resourceType: "booking_hotel",
      resourceId: propertyId,
    } as const;
    const context = await enforcePropertyRoutePolicy(
      request,
      {
        permission,
        property: {
          propertyId,
          targetResource: { product: "booking", resourceType: "booking_hotel" },
        },
        entitlement: { product: "booking", key: "booking-engine", resource },
        resource: { ...resource, allowedRelationships: ["owner", "operator"] },
      },
      propertyAccessRepository,
    );
    if (permission !== PERMISSION && !canUsePms(request, propertyId, "pms.reservation.read"))
      throw new AuthorizationError();
    const concierge = conciergePropertyIds.has(propertyId);
    return {
      propertyId,
      viewer: {
        userId: context.actor.internalUserId,
        organizationId: context.selectedOrganization.organizationId,
        canReadPromos: hasPermission(context, "booking.promos.read"),
        canReadGuestContact: hasPermission(context, "pms.guest_contact.read"),
        // VAY-2625: Rooms & Rates staff (Hotel Admin) may retry the price sync, as with Sync now; a
        // booking sync retry stays with the owner.
        retrySyncDomains: canUsePms(request, propertyId, "pms.operations.manage")
          ? syncRetryDomains
          : canUsePms(request, propertyId, "pms.rooms_rates.manage")
            ? syncRetryDomains.filter((domain) => domain === "ari")
            : [],
        // "View details" opens PMS → Channel manager, which staff with its permission read too (VAY-2606).
        canOpenChannelManager:
          canUsePms(request, propertyId, "pms.operations.read") ||
          canUsePms(request, propertyId, "pms.channel_manager.read"),
        // VAY-2744: whoever may Retry import may mark a channel problem as solved.
        canSolveChannelProblems:
          canUsePms(request, propertyId, "pms.operations.manage") ||
          canUsePms(request, propertyId, "pms.rooms_rates.manage"),
        canOpenPmsBookings: canUsePms(request, propertyId, "pms.reservation.read"),
        // VAY-2552: Concierge's chats are in the PMS Inbox; its connection is managed on the Concierge page,
        // which needs both permissions below.
        conciergeHandovers: concierge && canUsePms(request, propertyId, "pms.inbox.read"),
        conciergeConnection:
          concierge &&
          hasPermission(context, "booking.settings.manage") &&
          canUsePms(request, propertyId, "pms.inbox.reply"),
      },
    };
  } catch (error) {
    if (error instanceof UnauthorizedError) {
      reply.status(401).send({ code: "unauthenticated" });
      return null;
    }
    if (error instanceof AuthorizationError) {
      reply.status(403).send({ code: "forbidden" });
      return null;
    }
    throw error;
  }
}
