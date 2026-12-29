import { parseInventoryRules } from "@vayada/domain-pms-channex";
import {
  NoShowReportingConflict,
  type NoShowReportingStore,
} from "../domains/pmsNoShowReporting.js";
import {
  CHANNEX_MANAGEMENT_OPERATION_TYPES,
  type ChannelManagerOta,
  type ChannexManagementCapabilityModes,
  type ChannexManagementOperationType,
} from "@vayada/domain-pms-channex";
import { AuthorizationError, type PropertyAccessRepository } from "@vayada/backend-authorization";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";

import type { PmsChannexManagementCommandPort } from "../domains/pmsChannexManagementCommands.js";
import type { PmsChannexIframeSessionPort } from "../domains/pmsChannexIframeSession.js";
import type { PmsChannexManagementReadRepository } from "../domains/pmsChannexManagementReadModel.js";
import { enforcePmsPropertyRoutePolicy } from "./pmsPropertyPolicy.js";
import { enforceRoutePolicy, firstHeldPermission } from "./policy.js";
import { channexOwnedIds, type ChannexOwnedIds } from "../channexOwnedHotels.js";
import type { ChannexSelfServeReadinessReader } from "../domains/channexSelfServeReadiness.js";
import {
  isSelfServeOta,
  type ChannexSelfServeChannelsPort,
  type SelfServeAnswer,
} from "../domains/channexSelfServeChannels.js";
import type {
  ChannexSelfServeRetryResult,
  ChannexSelfServeSetup,
  ChannexSelfServeStartResult,
} from "../domains/channexSelfServeSetup.js";
import type { RequestContext } from "@vayada/backend-auth";

export type PmsChannexManagementRoutesOptions = {
  repository: PmsChannexManagementReadRepository;
  noShowReports?: NoShowReportingStore;
  noShowReportingEnabled?: boolean;
  noShowReportingPropertyId?: string;
  capabilityModes: ChannexManagementCapabilityModes;
  /** VAY-2055: only `enable` is processed; `disable` is refused like a paused capability. */
  connectionOnly?: boolean;
  commandPort?: PmsChannexManagementCommandPort;
  iframeSessionPort?: PmsChannexIframeSessionPort;
  publishedOfferProvisioningEnabled?: boolean;
  publishedOfferProvisioningPropertyId?: string;
  /** VAY-2108 D7: the claimed scope's owned hotels may provision their published offers. */
  publishedOfferProvisioningPropertyIds?: ChannexOwnedIds;
  /** VAY-2108 D7: under the claimed ARI scope only these hotels get ARI commands; plain
   * provisioning, inventory rules and ARI alert recovery are refused for everyone (the claimed
   * worker never claims those jobs). */
  claimedOwnedPropertyIds?: ChannexOwnedIds;
  /** VAY-2622: under the claimed scope the routes see booking sync as observe_only, but the booking
   * worker imports these owned hotels' jobs, so their refused bookings can be imported again. */
  claimedBookingRecoveryPropertyIds?: ChannexOwnedIds;
  /** VAY-2606: limits the Channel manager page to the hotels a staff member works for. */
  propertyAccessRepository?: PropertyAccessRepository;
  /** VAY-2656: set only with PMS_CHANNEX_SELF_SERVE=true; `propertyIds` is the pilot list. */
  selfServe?: Readonly<{
    readiness: ChannexSelfServeReadinessReader;
    propertyIds: readonly string[];
    /** Whether the hotel may take part (channexSelfServeHotels.ts selfServeAllows); without it, the pilot list. */
    allows?: (propertyId: string) => Promise<boolean>;
    /** VAY-2656 part 2b: Start, the set-up's status and Retry (screen 2). */
    setup?: {
      get(propertyId: string): Promise<ChannexSelfServeSetup | null>;
      start(context: RequestContext, propertyId: string): Promise<ChannexSelfServeStartResult>;
      retry(context: RequestContext, propertyId: string): Promise<ChannexSelfServeRetryResult>;
    };
    /** VAY-2657/2658 (parts 3 and 4): Booking.com and Airbnb (screens 3-6). */
    channels?: ChannexSelfServeChannelsPort;
  }>;
};

export async function registerPmsChannexManagementRoutes(
  app: FastifyInstance,
  options: PmsChannexManagementRoutesOptions,
): Promise<void> {
  // VAY-2652: the pilot list, or every hotel owner but the ones we own and the reserved test hotels.
  const selfServeOpenFor = (propertyId: string): Promise<boolean> =>
    options.selfServe?.allows
      ? options.selfServe.allows(propertyId)
      : Promise.resolve(Boolean(options.selfServe?.propertyIds.includes(propertyId.toLowerCase())));
  app.addHook("onClose", async () => {
    await options.repository.close?.();
    await options.commandPort?.close?.();
    await options.iframeSessionPort?.close?.();
  });

  const reportingEnabled = (propertyId: string) =>
    options.noShowReportingEnabled &&
    (!options.noShowReportingPropertyId || options.noShowReportingPropertyId === propertyId);
  const reportPath = "/properties/:propertyId/reservations/:bookingId/no-show-report";
  type ReportParams = { propertyId: string; bookingId: string };
  app.get<{ Params: ReportParams }>(reportPath, async (request, reply) => {
    const { propertyId, bookingId } = request.params;
    // VAY-2614: the booking page shows the Booking.com no-show status to staff who may read the booking;
    // reporting a no-show stays on pms.operations.manage.
    enforcePmsChannexPolicy(
      request,
      propertyId,
      firstHeldPermission(request, ["pms.operations.read", "pms.reservation.read"]),
    );
    if (!options.noShowReports)
      return reply.code(503).send({ message: "Reporting is unavailable." });
    const result = await options.noShowReports.get(propertyId, bookingId);
    if (!result) return reply.code(404).send({ message: "Reservation not found." });
    return reportingEnabled(propertyId)
      ? result
      : {
          ...result,
          eligible: false,
          retryable: false,
          reason: "Booking.com reporting is disabled in this environment. Use the extranet.",
        };
  });
  app.post<{ Params: ReportParams; Body: unknown }>(reportPath, async (request, reply) => {
    const { propertyId, bookingId } = request.params;
    const context = enforcePmsChannexPolicy(request, propertyId, "pms.operations.manage");
    if (!reportingEnabled(propertyId) || !options.noShowReports)
      return reply
        .code(409)
        .send({ message: "Booking.com reporting is disabled in this environment." });
    const body = request.body as Record<string, unknown> | null;
    if (
      !body ||
      typeof body.waivedFees !== "boolean" ||
      typeof body.retry !== "boolean" ||
      Object.keys(body).some((key) => !["waivedFees", "retry"].includes(key))
    )
      return reply.code(400).send({ message: "Choose whether to waive the no-show fee." });
    try {
      const result = await options.noShowReports.submit(
        context,
        propertyId,
        bookingId,
        body.waivedFees,
        body.retry,
      );
      return result
        ? reply.code(202).send(result)
        : reply.code(404).send({ message: "Reservation not found." });
    } catch (error) {
      if (error instanceof NoShowReportingConflict)
        return reply.code(409).send({ message: error.message });
      throw error;
    }
  });

  app.get<{ Params: { propertyId: string } }>(
    "/properties/:propertyId/channex",
    async (request) => {
      const { propertyId } = request.params;
      // VAY-2614: the calendar's channel legend reads the connected channels for staff who may read the
      // Channel manager page too (VAY-2606), and only those; every write stays on pms.operations.manage.
      const permission = firstHeldPermission(request, [
        "pms.operations.read",
        "pms.channel_manager.read",
      ]);
      enforcePmsChannexPolicy(request, propertyId, permission);
      const snapshot = await options.repository.getSnapshot(propertyId, options.capabilityModes);
      if (permission === "pms.operations.read") return snapshot;
      return {
        channels: snapshot.channels.map(({ key, application, title, isActive }) => ({
          key,
          application,
          title,
          isActive,
        })),
      };
    },
  );

  // VAY-2694: read right before prices are saved that could close a rate, so it needs what saving them needs.
  app.get<{ Params: { propertyId: string } }>(
    "/properties/:propertyId/channel-manager/sold-offers",
    async (request, reply) => {
      const { propertyId } = request.params;
      if (!z.uuid().safeParse(propertyId).success)
        return reply.code(400).send({ code: "invalid_property" });
      if (!options.propertyAccessRepository)
        return reply.code(503).send({ code: "authorization_unavailable" });
      await enforcePmsPropertyRoutePolicy(
        request,
        {
          propertyId,
          permission: "pms.rooms_rates.manage",
          allowedRelationships: ["owner", "operator"],
        },
        options.propertyAccessRepository,
      );
      reply.header("Cache-Control", "private, no-store");
      if (!options.repository.listChannelSoldOffers)
        return reply.code(503).send({ code: "channel_manager_unavailable" });
      const [offers, settingUp] = await Promise.all([
        options.repository.listChannelSoldOffers(propertyId),
        // VAY-2709: never costs the sold offers; without it the editor asks nothing about set-ups.
        options.repository.listChannelSettingUpOffers?.(propertyId).catch((error: unknown) => {
          request.log.warn(
            { propertyId, code: (error as { code?: unknown })?.code ?? null },
            "Channel offers being set up unavailable",
          );
          return undefined;
        }),
      ]);
      return settingUp ? { offers, settingUp } : { offers };
    },
  );

  // VAY-2606: the read-only Channel manager page. Account admins and staff whose role has the Channel manager
  // permission read it for the hotels they work for; every write on the page stays on pms.operations.manage.
  app.get<{ Params: { propertyId: string } }>(
    "/properties/:propertyId/channel-manager",
    async (request, reply) => {
      const { propertyId } = request.params;
      if (!z.uuid().safeParse(propertyId).success)
        return reply.code(400).send({ code: "invalid_property" });
      if (!options.propertyAccessRepository)
        return reply.code(503).send({ code: "authorization_unavailable" });
      await enforcePmsPropertyRoutePolicy(
        request,
        {
          propertyId,
          permission: "pms.channel_manager.read",
          allowedRelationships: ["owner", "operator", "front_desk"],
        },
        options.propertyAccessRepository,
      );
      reply.header("Cache-Control", "private, no-store");
      if (!options.repository.getChannelManagerView)
        return reply.code(503).send({ code: "channel_manager_unavailable" });
      const view = await options.repository.getChannelManagerView(propertyId);
      // VAY-2625: Sync now, and a sync shown as running, only where price syncs run for this hotel (see the
      // commands route): elsewhere a queued sync is never picked up, so it would read "Syncing…" forever.
      const runs = priceSyncRuns(options, propertyId);
      return {
        ...view,
        sync: {
          ...view.sync,
          prices: {
            ...view.sync.prices,
            run: runs ? (view.sync.prices.run ?? null) : null,
            syncNowAvailable: runs && Boolean(options.commandPort),
          },
        },
      };
    },
  );

  // VAY-2744: the open channel problems alone, for the PMS dashboard's card: no Channex call, so it stays cheap.
  // The same people as the Channel manager page read it.
  app.get<{ Params: { propertyId: string } }>(
    "/properties/:propertyId/channel-manager/problems",
    async (request, reply) => {
      const { propertyId } = request.params;
      if (!z.uuid().safeParse(propertyId).success)
        return reply.code(400).send({ code: "invalid_property" });
      if (!options.propertyAccessRepository)
        return reply.code(503).send({ code: "authorization_unavailable" });
      await enforcePmsPropertyRoutePolicy(
        request,
        {
          propertyId,
          permission: "pms.channel_manager.read",
          allowedRelationships: ["owner", "operator", "front_desk"],
        },
        options.propertyAccessRepository,
      );
      reply.header("Cache-Control", "private, no-store");
      if (!options.repository.getChannelProblems)
        return reply.code(503).send({ code: "channel_manager_unavailable" });
      return { problems: await options.repository.getChannelProblems(propertyId) };
    },
  );

  // VAY-2656 (self-serve part 2, screen 1): the ready check for connecting Booking.com and Airbnb.
  // Everyone who reads the Channel manager page sees it; only the account owner may start. Only hotels
  // that may take part are checked (the price check takes the publication's row locks briefly): the
  // pilot list, or every hotel but the ones we own and the reserved test hotels; the others read
  // `available: false`. Unknown (404) while self-serve set-up is off.
  app.get<{ Params: { propertyId: string } }>(
    "/properties/:propertyId/channel-manager/self-serve",
    async (request, reply) => {
      const { propertyId } = request.params;
      if (!z.uuid().safeParse(propertyId).success)
        return reply.code(400).send({ code: "invalid_property" });
      if (!options.propertyAccessRepository)
        return reply.code(503).send({ code: "authorization_unavailable" });
      await enforcePmsPropertyRoutePolicy(
        request,
        {
          propertyId,
          permission: "pms.channel_manager.read",
          allowedRelationships: ["owner", "operator", "front_desk"],
        },
        options.propertyAccessRepository,
      );
      reply.header("Cache-Control", "private, no-store");
      if (!options.selfServe) return reply.code(404).send({ code: "self_serve_unavailable" });
      const owner = await isAccountOwner(request, propertyId, options.propertyAccessRepository);
      if (!(await selfServeOpenFor(propertyId)))
        return { available: false, owner, canStart: false };
      const readiness = await options.selfServe.readiness.read(propertyId);
      if (!readiness) return reply.code(404).send({ code: "property_not_found" });
      return { available: true, owner, canStart: owner && readiness.ready, ...readiness };
    },
  );

  // VAY-2656 (self-serve part 2b, screen 2): the set-up's steps, for everyone who reads the page.
  app.get<{ Params: { propertyId: string } }>(
    "/properties/:propertyId/channel-manager/self-serve/setup",
    async (request, reply) => {
      const { propertyId } = request.params;
      if (!z.uuid().safeParse(propertyId).success)
        return reply.code(400).send({ code: "invalid_property" });
      if (!options.propertyAccessRepository)
        return reply.code(503).send({ code: "authorization_unavailable" });
      await enforcePmsPropertyRoutePolicy(
        request,
        {
          propertyId,
          permission: "pms.channel_manager.read",
          allowedRelationships: ["owner", "operator", "front_desk"],
        },
        options.propertyAccessRepository,
      );
      reply.header("Cache-Control", "private, no-store");
      if (!options.selfServe?.setup)
        return reply.code(404).send({ code: "self_serve_unavailable" });
      return { setup: await options.selfServe.setup.get(propertyId) };
    },
  );

  // VAY-2656: Start and Retry, the account owner only, on a pilot hotel. Start re-runs the ready
  // check itself; Retry runs the stopped step again. Nothing here undoes a step.
  for (const action of ["start", "retry"] as const)
    app.post<{ Params: { propertyId: string } }>(
      action === "start"
        ? "/properties/:propertyId/channel-manager/self-serve/start"
        : "/properties/:propertyId/channel-manager/self-serve/setup/retry",
      async (request, reply) => {
        const { propertyId } = request.params;
        if (!z.uuid().safeParse(propertyId).success)
          return reply.code(400).send({ code: "invalid_property" });
        if (!options.propertyAccessRepository)
          return reply.code(503).send({ code: "authorization_unavailable" });
        const context = await enforcePmsPropertyRoutePolicy(
          request,
          { propertyId, permission: "finance.billing.manage", allowedRelationships: ["owner"] },
          options.propertyAccessRepository,
        );
        if (!options.selfServe?.setup)
          return reply.code(404).send({ code: "self_serve_unavailable" });
        if (!(await selfServeOpenFor(propertyId)))
          return reply.code(409).send({ code: "not_in_pilot" });
        const result =
          action === "start"
            ? await options.selfServe.setup.start(context, propertyId)
            : await options.selfServe.setup.retry(context, propertyId);
        return result.ok
          ? reply.code(202).send({ setup: result.setup })
          : reply.code(409).send({ code: result.code });
      },
    );

  // VAY-2657/2658 (self-serve parts 3 and 4, screens 3-6): Booking.com and Airbnb, one channel at a
  // time (docs/channex-self-serve-channels.md). Reads for everyone who reads the Channel manager page;
  // actions for the account owner on a pilot hotel. A step that isn't built yet answers 404
  // `self_serve_unavailable`, which the screens treat as "not available".
  const channelsPath = "/properties/:propertyId/channel-manager/self-serve/channels";
  type ChannelParams = { propertyId: string; ota?: string; attemptId?: string };
  const channelRequest = async (
    request: FastifyRequest<{ Params: ChannelParams }>,
    reply: FastifyReply,
    action: boolean,
  ) => {
    const { propertyId, ota } = request.params;
    if (!z.uuid().safeParse(propertyId).success) {
      await reply.code(400).send({ code: "invalid_property" });
      return null;
    }
    if (ota !== undefined && !isSelfServeOta(ota)) {
      await reply.code(400).send({ code: "invalid_body" });
      return null;
    }
    if (!options.propertyAccessRepository) {
      await reply.code(503).send({ code: "authorization_unavailable" });
      return null;
    }
    const context = await enforcePmsPropertyRoutePolicy(
      request,
      action
        ? { propertyId, permission: "finance.billing.manage", allowedRelationships: ["owner"] }
        : {
            propertyId,
            permission: "pms.channel_manager.read",
            allowedRelationships: ["owner", "operator", "front_desk"],
          },
      options.propertyAccessRepository,
    );
    reply.header("Cache-Control", "private, no-store");
    const channels = options.selfServe?.channels;
    if (!channels) {
      await reply.code(404).send({ code: "self_serve_unavailable" });
      return null;
    }
    if (action && !(await selfServeOpenFor(propertyId))) {
      await reply.code(409).send({ code: "not_in_pilot" });
      return null;
    }
    return { context, propertyId, ota: ota as ChannelManagerOta, channels };
  };
  const answer = (reply: FastifyReply, result: SelfServeAnswer<unknown> | undefined) =>
    result
      ? reply.code(result.status).send(result.body)
      : reply.code(404).send({ code: "self_serve_unavailable" });
  const invalidBody = (reply: FastifyReply) => reply.code(400).send({ code: "invalid_body" });

  app.get<{ Params: ChannelParams }>(channelsPath, async (request, reply) => {
    const call = await channelRequest(request, reply, false);
    if (!call) return reply;
    const owner = await isAccountOwner(request, call.propertyId, options.propertyAccessRepository!);
    return { owner, channels: await call.channels.list(call.propertyId) };
  });

  const hotelIdBody = z.object({ hotelId: z.string().max(64) }).strict();
  for (const step of ["check", "connect"] as const)
    app.post<{ Params: ChannelParams; Body: unknown }>(
      `${channelsPath}/booking_com/${step}`,
      async (request, reply) => {
        const call = await channelRequest(request, reply, true);
        if (!call) return reply;
        const body = hotelIdBody.safeParse(request.body);
        if (!body.success) return invalidBody(reply);
        const run =
          step === "check" ? call.channels.bookingComCheck : call.channels.bookingComConnect;
        return answer(reply, await run?.(call.context, call.propertyId, body.data.hotelId.trim()));
      },
    );

  app.post<{ Params: ChannelParams }>(`${channelsPath}/airbnb/sign-in`, async (request, reply) => {
    const call = await channelRequest(request, reply, true);
    if (!call) return reply;
    return answer(reply, await call.channels.airbnbSignIn?.(call.context, call.propertyId));
  });

  const completeBody = z.object({ token: z.string().max(200).nullable() }).strict();
  app.post<{ Params: ChannelParams; Body: unknown }>(
    `${channelsPath}/airbnb/sign-in/:attemptId/complete`,
    async (request, reply) => {
      const call = await channelRequest(request, reply, true);
      if (!call) return reply;
      if (!call.channels.airbnbComplete) return answer(reply, undefined);
      // An attempt id is always a UUID: anything else is no attempt of this hotel.
      if (!z.uuid().safeParse(request.params.attemptId).success)
        return reply.code(404).send({ code: "sign_in_not_found" });
      const body = completeBody.safeParse(request.body);
      if (!body.success) return invalidBody(reply);
      return answer(
        reply,
        await call.channels.airbnbComplete(
          call.context,
          call.propertyId,
          request.params.attemptId!,
          body.data.token,
        ),
      );
    },
  );

  app.get<{ Params: ChannelParams }>(`${channelsPath}/:ota/matching`, async (request, reply) => {
    const call = await channelRequest(request, reply, false);
    if (!call) return reply;
    return answer(reply, await call.channels.matching?.read(call.propertyId, call.ota));
  });

  const matchingBody = z
    .object({
      markupPercent: z.string().max(20),
      roomsReadAt: z.string().max(40),
      rooms: z
        .array(
          z
            .object({
              externalRoomId: z.string().min(1).max(100),
              roomTypeId: z.uuid().nullable(),
              confirmGuests: z
                .object({
                  channel: z.number().int().min(1).max(999),
                  room: z.number().int().min(1).max(999),
                })
                .strict()
                .optional(),
              // The meals the owner confirmed, each for the offer the screen showed (VAY-2657).
              confirmMeals: z
                .array(
                  z
                    .object({
                      externalRateId: z.string().min(1).max(100),
                      offerId: z.uuid(),
                      meal: z.enum([
                        "room_only",
                        "breakfast",
                        "half_board",
                        "full_board",
                        "all_inclusive",
                      ]),
                    })
                    .strict(),
                )
                .max(100)
                .optional(),
            })
            .strict(),
        )
        .max(500),
    })
    .strict();
  app.put<{ Params: ChannelParams; Body: unknown }>(
    `${channelsPath}/:ota/matching`,
    async (request, reply) => {
      const call = await channelRequest(request, reply, true);
      if (!call) return reply;
      if (!call.channels.matching) return answer(reply, undefined);
      const body = matchingBody.safeParse(request.body);
      if (!body.success) return invalidBody(reply);
      return answer(
        reply,
        await call.channels.matching.save(call.context, call.propertyId, call.ota, body.data),
      );
    },
  );

  app.post<{ Params: ChannelParams }>(
    `${channelsPath}/:ota/matching/refresh`,
    async (request, reply) => {
      const call = await channelRequest(request, reply, true);
      if (!call) return reply;
      const { matching, refreshRooms } = call.channels;
      if (!matching || !refreshRooms) return answer(reply, undefined);
      const read = await refreshRooms(call.context, call.propertyId, call.ota);
      return answer(
        reply,
        read.status === 200 ? await matching.read(call.propertyId, call.ota) : read,
      );
    },
  );

  app.post<{ Params: ChannelParams }>(
    `${channelsPath}/:ota/go-live-check`,
    async (request, reply) => {
      const call = await channelRequest(request, reply, true);
      if (!call) return reply;
      return answer(
        reply,
        await call.channels.goLiveCheck?.start(call.context, call.propertyId, call.ota),
      );
    },
  );
  app.get<{ Params: ChannelParams }>(
    `${channelsPath}/:ota/go-live-check`,
    async (request, reply) => {
      const call = await channelRequest(request, reply, false);
      if (!call) return reply;
      return answer(reply, await call.channels.goLiveCheck?.read(call.propertyId, call.ota));
    },
  );

  const goLiveBody = z
    .object({ checkId: z.uuid(), confirmReplace: z.unknown().optional() })
    .strict();
  app.post<{ Params: ChannelParams; Body: unknown }>(
    `${channelsPath}/:ota/go-live`,
    async (request, reply) => {
      const call = await channelRequest(request, reply, true);
      if (!call) return reply;
      if (!call.channels.goLive) return answer(reply, undefined);
      const body = goLiveBody.safeParse(request.body);
      if (!body.success) return invalidBody(reply);
      // Going live replaces the channel's own rooms and prices: the owner confirms it every time.
      if (body.data.confirmReplace !== true)
        return reply.code(409).send({ code: "confirmation_required" });
      return answer(
        reply,
        await call.channels.goLive(call.context, call.propertyId, call.ota, body.data.checkId),
      );
    },
  );

  const removeBody = z
    .object({
      ota: z.enum(["booking_com", "airbnb"]),
      otaPropertyId: z.string().max(64).nullable(),
      connectedAt: z.iso.datetime(),
    })
    .strict();
  app.post<{ Params: ChannelParams; Body: unknown }>(
    `${channelsPath}/:ota/remove`,
    async (request, reply) => {
      const call = await channelRequest(request, reply, true);
      if (!call) return reply;
      if (!call.channels.remove) return answer(reply, undefined);
      const body = removeBody.safeParse(request.body);
      if (!body.success) return invalidBody(reply);
      return answer(
        reply,
        await call.channels.remove(call.context, call.propertyId, call.ota, body.data),
      );
    },
  );

  for (const step of ["pause", "retry"] as const)
    app.post<{ Params: ChannelParams }>(`${channelsPath}/:ota/${step}`, async (request, reply) => {
      const call = await channelRequest(request, reply, true);
      if (!call) return reply;
      const run = step === "pause" ? call.channels.pause : call.channels.retry;
      return answer(reply, await run?.(call.context, call.propertyId, call.ota));
    });

  app.get<{ Params: { propertyId: string } }>(
    "/properties/:propertyId/channex/alerts",
    async (request, reply) => {
      enforcePmsChannexPolicy(request, request.params.propertyId, "pms.operations.read");
      if (!options.repository.getAlerts)
        return reply.code(503).send({ code: "alerts_unavailable" });
      return options.repository.getAlerts(request.params.propertyId);
    },
  );
  app.get<{ Params: { propertyId: string; alertId: string } }>(
    "/properties/:propertyId/channex/alerts/:alertId/diagnostics",
    async (request, reply) => {
      const { propertyId, alertId } = request.params;
      enforcePmsChannexPolicy(request, propertyId, "pms.operations.read");
      reply.header("Cache-Control", "no-store");
      if (!z.uuid().safeParse(alertId).success || !z.uuid().safeParse(propertyId).success)
        return reply.code(400).send({ code: "invalid_alert" });
      if (!options.repository.getAlertDiagnostics)
        return reply.code(503).send({ code: "diagnostics_unavailable" });
      return (
        (await options.repository.getAlertDiagnostics(propertyId, alertId)) ??
        reply.code(404).send({ code: "alert_not_found" })
      );
    },
  );
  app.post<{
    Params: { propertyId: string; alertId: string };
    Body: { round?: unknown; confirmed?: unknown };
  }>("/properties/:propertyId/channex/alerts/:alertId/:action", async (request, reply) => {
    const { propertyId, alertId, action } = request.params as {
      propertyId: string;
      alertId: string;
      action: string;
    };
    // VAY-2622: re-importing a refused OTA booking is Rooms & Rates work, so Hotel Admin
    // (pms.rooms_rates.manage) may Retry import. VAY-2744: whoever may Retry import may also mark a problem
    // as solved and undo that; every other alert action keeps the owner key.
    const solving = action === "solve" || action === "acknowledge" || action === "unsolve";
    const context = enforcePmsChannexPolicy(
      request,
      propertyId,
      action === "recover" || solving
        ? (firstHeldPermission(request, ["pms.operations.manage", "pms.rooms_rates.manage"]) as
            | "pms.operations.manage"
            | "pms.rooms_rates.manage")
        : "pms.operations.manage",
    );
    if (!/^[0-9a-f-]{36}$/i.test(alertId)) return reply.code(400).send({ code: "invalid_alert" });
    // VAY-2744: "acknowledge" is the Channel manager page's "Mark as seen" from before "Mark as solved", which never
    // asked; it keeps working for that page until the new one is live. Remove it once it is.
    if (action === "solve" || action === "acknowledge") {
      if (!options.repository.solveAlert)
        return reply.code(503).send({ code: "alerts_unavailable" });
      const result = await options.repository.solveAlert(
        propertyId,
        alertId,
        context.actor.internalUserId,
        action === "acknowledge" || request.body?.confirmed === true,
      );
      if (result === "not_found") return reply.code(404).send({ code: "alert_not_found" });
      // A booking that couldn't be added: its guest isn't in the PMS, so the hotel answers first.
      if (result === "confirmation_required")
        return reply.code(409).send({ code: "confirmation_required" });
      return { ok: true };
    }
    if (action === "unsolve") {
      if (!options.repository.unsolveAlert)
        return reply.code(503).send({ code: "alerts_unavailable" });
      return (await options.repository.unsolveAlert(propertyId, alertId))
        ? { ok: true }
        : reply.code(409).send({ code: "undo_unavailable" });
    }
    if (action !== "recover") return reply.code(404).send({ code: "action_not_found" });
    const alerts = await options.repository.getAlerts?.(propertyId);
    const alert = alerts?.find((item) => item.id === alertId);
    if (!alert) return reply.code(404).send({ code: "alert_not_found" });
    // The Rooms & Rates key re-imports a refused booking only; everything else stays owner-only.
    if (alert.eventType !== "booking_not_imported")
      enforcePmsChannexPolicy(request, propertyId, "pms.operations.manage");
    // VAY-2108 W1d: a booking that landed on a closed night has nothing to re-import; VAY-2622:
    // nor has a cancellation of a booking the PMS has no link to. VAY-2623: the drift check
    // itself resends and closes an availability drift alert.
    if (
      alert.eventType === "booking_on_closed_night" ||
      alert.eventType === "booking_cancel_unlinked" ||
      alert.eventType === "booking_room_changed" ||
      alert.eventType === "availability_drift"
    )
      return reply.code(409).send({ code: "alert_not_recoverable" });
    const booking = [
      "booking_unmapped_room",
      "booking_unmapped_rate",
      "non_acked_booking",
      "booking_not_imported",
      "disconnected_channel",
    ].includes(alert.eventType);
    const ari = ["rate_error", "sync_error", "sync_warning", "disconnected_channel"].includes(
      alert.eventType,
    );
    // VAY-2622: our own refused import, for an owned hotel the claimed booking worker serves.
    const claimedRecovery =
      alert.eventType === "booking_not_imported" &&
      Boolean(channexOwnedIds(options.claimedBookingRecoveryPropertyIds)?.includes(propertyId));
    const scoped =
      !claimedRecovery && booking && !ari && options.capabilityModes.bookingSync === "observe_only"
        ? options.commandPort?.recoverStagingAlert
        : undefined;
    // VAY-2108 D7: the claimed worker never claims recovery jobs (0519 excludes them), so an
    // ARI alert recovery under the claimed scope would queue forever.
    if (
      (booking &&
        options.capabilityModes.bookingSync !== "mutating" &&
        !scoped &&
        !claimedRecovery) ||
      (ari && (options.capabilityModes.ariSync !== "mutating" || options.claimedOwnedPropertyIds))
    )
      return reply.code(409).send({ code: "channex_capability_not_mutating" });
    if (
      !Number.isInteger(request.body?.round) ||
      Number(request.body.round) < 0 ||
      Number(request.body.round) >= 3
    )
      return reply.code(400).send({ code: "invalid_recovery_round" });
    const recover = scoped ?? options.commandPort?.recoverAlert;
    if (!recover) return reply.code(503).send({ code: "recovery_unavailable" });
    const result = await recover(context, propertyId, alertId, Number(request.body.round));
    return reply.code(result.ok ? 202 : 409).send(result);
  });

  app.get<{ Params: { propertyId: string; operationId: string } }>(
    "/properties/:propertyId/channex/operations/:operationId",
    async (request, reply) => {
      const { propertyId, operationId } = request.params;
      // VAY-2625: Rooms & Rates staff follow the price syncs they may start (the bell's Retry sync),
      // and nothing else.
      const permission = firstHeldPermission(request, [
        "pms.operations.read",
        "pms.rooms_rates.manage",
      ]);
      enforcePmsChannexPolicy(request, propertyId, permission);
      if (!z.uuid().safeParse(operationId).success)
        return reply.code(404).send({ code: "operation_not_found" });
      const operation = await options.repository.getOperation(propertyId, operationId);
      if (
        !operation ||
        (permission !== "pms.operations.read" && operation.operationType !== "sync_ari")
      )
        return reply.code(404).send({ code: "operation_not_found" });
      return operation;
    },
  );

  app.post<{ Params: { propertyId: string }; Body: unknown }>(
    "/properties/:propertyId/channex/commands",
    async (request, reply) => {
      // VAY-2625: Sync now (prices and availability) is Rooms & Rates work too, so Hotel Admin may
      // press it, as with Retry import; every other command keeps the owner key.
      const priceSync = (request.body as { operationType?: unknown } | null)?.operationType;
      const context = enforcePmsChannexPolicy(
        request,
        request.params.propertyId,
        priceSync === "sync_ari"
          ? firstHeldPermission(request, ["pms.operations.manage", "pms.rooms_rates.manage"])
          : "pms.operations.manage",
      );
      const input = parseCommand(request.body);
      if (!input) return reply.code(400).send({ code: "invalid_channex_command" });
      // VAY-2653: an empty Channex property helps no hotel until self-serve connection ships
      // (VAY-2652). Booking Admin's Airbnb import prepares its own through its import route.
      if (input.operationType === "enable")
        return reply.code(409).send({
          code: "channex_enable_closed",
          message: "Connecting a channel manager isn't open here yet.",
        });
      // VAY-2055: the connection-only worker never claims disable jobs. VAY-2108 D7: the claimed
      // worker claims ARI and provisioning only for the owned hotels, and no inventory rules.
      if (
        !isMutating(options.capabilityModes, input.operationType) ||
        (options.connectionOnly && input.operationType === "disable") ||
        (input.operationType === "sync_ari" &&
          !priceSyncRuns(options, request.params.propertyId)) ||
        (options.claimedOwnedPropertyIds &&
          // VAY-2656: plain provisioning (room types, D7b) runs only from the self-serve set-up, never from here.
          (input.operationType === "provision" || input.operationType === "update_inventory_rules"))
      ) {
        return reply.code(409).send({ code: "channex_capability_not_mutating" });
      }
      if (!options.commandPort) {
        return reply.code(503).send({ code: "channex_commands_unavailable" });
      }
      return sendCommandResult(
        reply,
        await options.commandPort.enqueue(context, request.params.propertyId, input),
      );
    },
  );

  app.post<{ Params: { propertyId: string }; Body: unknown }>(
    "/properties/:propertyId/channex/published-offers/provision",
    async (request, reply) => {
      const context = enforcePmsChannexPolicy(
        request,
        request.params.propertyId,
        "pms.operations.manage",
      );
      const input = parsePublishedOfferProvision(request.body);
      if (!input) return reply.code(400).send({ code: "invalid_published_offer_provision" });
      if (
        options.capabilityModes.provisioning !== "mutating" ||
        !options.publishedOfferProvisioningEnabled ||
        !(
          request.params.propertyId === options.publishedOfferProvisioningPropertyId ||
          channexOwnedIds(options.publishedOfferProvisioningPropertyIds)?.includes(
            request.params.propertyId,
          )
        )
      )
        return reply.code(409).send({ code: "channex_capability_not_mutating" });
      if (!options.commandPort)
        return reply.code(503).send({ code: "channex_commands_unavailable" });
      return sendCommandResult(
        reply,
        await options.commandPort.enqueue(context, request.params.propertyId, {
          commandId: input.commandId,
          idempotencyKey: input.idempotencyKey,
          operationType: "provision",
          publishedOffer: input.publishedOffer,
        }),
      );
    },
  );

  app.put<{ Params: { propertyId: string }; Body: unknown }>(
    "/properties/:propertyId/channex/markups",
    async (request, reply) => {
      const context = enforcePmsChannexPolicy(
        request,
        request.params.propertyId,
        "pms.operations.manage",
      );
      const input = parseMarkups(request.body);
      if (!input) return reply.code(400).send({ code: "invalid_channex_markups" });
      if (options.capabilityModes.markups !== "mutating") {
        return reply.code(409).send({ code: "channex_capability_not_mutating" });
      }
      if (!options.commandPort) {
        return reply.code(503).send({ code: "channex_commands_unavailable" });
      }
      return sendCommandResult(
        reply,
        await options.commandPort.enqueue(context, request.params.propertyId, {
          ...input,
          operationType: "update_markups",
        }),
      );
    },
  );

  app.put<{ Params: { propertyId: string }; Body: unknown }>(
    "/properties/:propertyId/channex/inventory-rules",
    async (request, reply) => {
      const context = enforcePmsChannexPolicy(
        request,
        request.params.propertyId,
        "pms.operations.manage",
      );
      const body = request.body as Record<string, unknown> | null;
      const inventoryRules = parseInventoryRules(body);
      if (!body || !inventoryRules || !isCommandIdentity(body.commandId, body.idempotencyKey))
        return reply.code(400).send({ code: "invalid_inventory_rules" });
      if (options.capabilityModes.ariSync !== "mutating" || options.claimedOwnedPropertyIds)
        return reply.code(409).send({ code: "channex_capability_not_mutating" });
      if (!options.commandPort)
        return reply.code(503).send({ code: "channex_commands_unavailable" });
      return sendCommandResult(
        reply,
        await options.commandPort.enqueue(context, request.params.propertyId, {
          commandId: body.commandId as string,
          idempotencyKey: body.idempotencyKey as string,
          operationType: "update_inventory_rules",
          inventoryRules,
        }),
      );
    },
  );

  app.post<{ Params: { propertyId: string } }>(
    "/properties/:propertyId/channex/iframe-session",
    async (request, reply) => {
      const context = enforcePmsChannexPolicy(
        request,
        request.params.propertyId,
        "pms.operations.manage",
      );
      if (options.capabilityModes.iframe !== "mutating") {
        return reply.code(409).send({ code: "channex_capability_not_mutating" });
      }
      if (!options.iframeSessionPort) {
        return reply.code(503).send({ code: "channex_iframe_unavailable" });
      }
      const result = await options.iframeSessionPort.createSession(
        context,
        request.params.propertyId,
      );
      if (result.ok) return result;
      return reply.code(result.code === "connection_required" ? 409 : 502).send(result);
    },
  );
}

function parseCommand(body: unknown) {
  if (!body || typeof body !== "object") return null;
  const value = body as Record<string, unknown>;
  if (!isCommandIdentity(value.commandId, value.idempotencyKey)) return null;
  if (
    typeof value.operationType !== "string" ||
    value.operationType === "update_markups" ||
    value.operationType === "update_inventory_rules" ||
    !CHANNEX_MANAGEMENT_OPERATION_TYPES.includes(
      value.operationType as ChannexManagementOperationType,
    )
  ) {
    return null;
  }
  return {
    commandId: value.commandId as string,
    idempotencyKey: value.idempotencyKey as string,
    operationType: value.operationType as Exclude<ChannexManagementOperationType, "update_markups">,
  };
}

function parsePublishedOfferProvision(body: unknown) {
  if (!body || typeof body !== "object") return null;
  const value = body as Record<string, unknown>;
  if (
    !isCommandIdentity(value.commandId, value.idempotencyKey) ||
    !z.uuid().safeParse(value.commandId).success ||
    !z.uuid().safeParse(value.roomTypeId).success ||
    typeof value.offerId !== "string" ||
    !value.offerId.trim() ||
    value.offerId !== value.offerId.trim() ||
    typeof value.publicationRevision !== "number" ||
    !Number.isSafeInteger(value.publicationRevision) ||
    value.publicationRevision < 1 ||
    typeof value.primaryOccupancy !== "number" ||
    !Number.isSafeInteger(value.primaryOccupancy) ||
    value.primaryOccupancy < 1 ||
    value.primaryOccupancy > 100
  )
    return null;
  if (
    Object.keys(value).some(
      (key) =>
        ![
          "commandId",
          "idempotencyKey",
          "roomTypeId",
          "offerId",
          "publicationRevision",
          "primaryOccupancy",
        ].includes(key),
    )
  )
    return null;
  return {
    commandId: value.commandId as string,
    idempotencyKey: value.idempotencyKey as string,
    publishedOffer: {
      roomTypeId: value.roomTypeId as string,
      offerId: value.offerId as string,
      publicationRevision: value.publicationRevision as number,
      primaryOccupancy: value.primaryOccupancy as number,
    },
  };
}

function parseMarkups(body: unknown) {
  if (!body || typeof body !== "object") return null;
  const value = body as Record<string, unknown>;
  if (!isCommandIdentity(value.commandId, value.idempotencyKey) || !Array.isArray(value.markups)) {
    return null;
  }
  const markups = value.markups.map((item) => {
    if (!item || typeof item !== "object") return null;
    const markup = item as Record<string, unknown>;
    return (markup.channel === "booking_com" || markup.channel === "airbnb") &&
      typeof markup.markupPercent === "number" &&
      /^-?\d+(?:\.\d{1,4})?$/.test(String(markup.markupPercent)) &&
      markup.markupPercent >= -50 &&
      markup.markupPercent <= 200
      ? { channel: markup.channel, markupPercent: markup.markupPercent }
      : null;
  });
  if (markups.some((item) => item === null)) return null;
  return {
    commandId: value.commandId as string,
    idempotencyKey: value.idempotencyKey as string,
    markups: markups as Array<{ channel: string; markupPercent: number }>,
  };
}

function isCommandIdentity(commandId: unknown, idempotencyKey: unknown) {
  return (
    typeof commandId === "string" &&
    commandId.trim().length > 0 &&
    typeof idempotencyKey === "string" &&
    idempotencyKey.trim().length > 0
  );
}

function isMutating(modes: ChannexManagementCapabilityModes, type: ChannexManagementOperationType) {
  const capability = {
    enable: "connection",
    disable: "connection",
    provision: "provisioning",
    sync_ari: "ariSync",
    sync_bookings: "bookingSync",
    update_markups: "markups",
    install_messaging: "messaging",
    update_inventory_rules: "ariSync",
  }[type] as keyof ChannexManagementCapabilityModes;
  return modes[capability] === "mutating";
}

/** VAY-2108 D7: under the claimed scope the worker syncs prices only for the owned hotels. */
function priceSyncRuns(options: PmsChannexManagementRoutesOptions, propertyId: string) {
  return (
    isMutating(options.capabilityModes, "sync_ari") &&
    (!options.claimedOwnedPropertyIds ||
      channexOwnedIds(options.claimedOwnedPropertyIds).includes(propertyId))
  );
}

function sendCommandResult(
  reply: FastifyReply,
  result: Awaited<ReturnType<PmsChannexManagementCommandPort["enqueue"]>>,
) {
  // VAY-2625: a joined Sync now answers with the sync it joined.
  if (result.ok)
    return reply
      .code(202)
      .send(result.joined ? { ...result.operation, joined: true } : result.operation);
  return reply.code(409).send({ code: result.code, message: result.message });
}

export function enforcePmsChannexPolicy(
  request: FastifyRequest,
  propertyId: string,
  permission:
    | "pms.operations.read"
    | "pms.operations.manage"
    | "pms.rooms_rates.manage"
    | "pms.reservation.read"
    | "pms.channel_manager.read",
) {
  return enforceRoutePolicy(request, {
    permission,
    entitlement: {
      product: "pms",
      key: "property-management",
      resource: { product: "pms", resourceType: "pms_property", resourceId: propertyId },
    },
    resource: {
      product: "pms",
      resourceType: "pms_property",
      resourceId: propertyId,
      allowedRelationships: ["owner", "operator", "front_desk"],
    },
  });
}

/** VAY-2656: whether the caller is this hotel's account owner: finance.billing.manage, which no team
 * role or override carries, on the owner relationship. Never fails the request. */
async function isAccountOwner(
  request: FastifyRequest,
  propertyId: string,
  repository: PropertyAccessRepository,
): Promise<boolean> {
  try {
    await enforcePmsPropertyRoutePolicy(
      request,
      { propertyId, permission: "finance.billing.manage", allowedRelationships: ["owner"] },
      repository,
    );
    return true;
  } catch (error) {
    if (error instanceof AuthorizationError) return false;
    throw error;
  }
}
