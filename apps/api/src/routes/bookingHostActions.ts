import type { FastifyInstance, FastifyRequest } from "fastify";
import { hasPermission, type PropertyAccessRepository } from "@vayada/backend-authorization";
import type {
  BookingHostActions,
  HostActionAiChange,
  HostActionRequest,
} from "../domains/bookingHostActions.js";
import { aiChangeOperationId } from "./aiChangeRequest.js";
import { enforcePmsPropertyRoutePolicy } from "./pmsPropertyPolicy.js";
import { writePmsOperationsCorsHeaders } from "./pmsOperations.js";

type Params = { propertyId: string; guestBookingId: string };
const uuid = {
  type: "string",
  pattern: "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$",
};
export async function registerBookingHostActionRoutes(
  app: FastifyInstance,
  options: {
    actions: BookingHostActions;
    propertyAccessRepository: PropertyAccessRepository;
    allowedOrigins?: string[];
  },
) {
  const actors = new WeakMap<FastifyRequest, string>();
  // VAY-2099: staff who can accept a request (pms.reservation.update) but not cancel bookings may
  // still reject a "hotel confirms" request; the action checks the booking (requestsOnly).
  const requestsOnly = new WeakMap<FastifyRequest, boolean>();
  const path = "/properties/:propertyId/reservations/:guestBookingId/host-actions";
  const params = {
    type: "object",
    required: ["propertyId", "guestBookingId"],
    properties: { propertyId: uuid, guestBookingId: uuid },
  };
  app.addHook("onClose", () => options.actions.close());
  app.addHook("onRequest", async (request, reply) => {
    if (!writePmsOperationsCorsHeaders(request, reply, options.allowedOrigins ?? []))
      return reply.code(403).send({ message: "Origin is not allowed." });
    if (request.method === "OPTIONS") return;
    const route = request.params as Params;
    route.propertyId = route.propertyId.toLowerCase();
    route.guestBookingId = route.guestBookingId.toLowerCase();
    const context = await enforcePmsPropertyRoutePolicy(
      request,
      {
        propertyId: route.propertyId,
        permission: "pms.reservation.update",
        allowedRelationships: ["owner", "operator", "front_desk"],
      },
      options.propertyAccessRepository,
    );
    actors.set(request, context.actor.internalUserId);
    requestsOnly.set(request, !hasPermission(context, "pms.reservation.cancel"));
  });
  for (const suffix of ["preview", "apply", "card-refund-retry"])
    app.options(`${path}/${suffix}`, async (_, reply) => reply.code(204).send());
  app.post<{ Params: Params; Body: HostActionRequest }>(
    `${path}/preview`,
    {
      schema: {
        params,
        body: {
          type: "object",
          additionalProperties: false,
          required: ["action", "reason"],
          properties: {
            action: { enum: ["edit_dates", "reject", "cancel"] },
            reason: { type: "string", minLength: 1, maxLength: 1000, pattern: "\\S" },
            guestMessage: { type: "string", maxLength: 5000 },
            checkIn: { type: "string", format: "date" },
            checkOut: { type: "string", format: "date" },
            cancellationKind: { enum: ["property", "guest_request"] },
          },
        },
      },
    },
    async (request, reply) => {
      const body = request.body;
      const rejectRequestOnly = body.action === "reject" && requestsOnly.get(request) === true;
      if (body.action !== "edit_dates" && !rejectRequestOnly)
        await enforcePmsPropertyRoutePolicy(
          request,
          {
            propertyId: request.params.propertyId,
            permission: "pms.reservation.cancel",
            allowedRelationships: ["owner", "operator", "front_desk"],
          },
          options.propertyAccessRepository,
        );
      if (
        body.action === "edit_dates"
          ? !body.checkIn || !body.checkOut
          : body.checkIn || body.checkOut
      )
        return reply.code(400).send({ message: "Stay dates are required only for date editing." });
      if (body.cancellationKind && body.action !== "cancel")
        return reply.code(400).send({ message: "A cancellation kind applies only to cancelling." });
      const scope = {
        propertyId: request.params.propertyId,
        bookingId: request.params.guestBookingId,
        actorUserId: actors.get(request)!,
      };
      const action = {
        ...body,
        reason: body.reason.trim(),
        guestMessage: body.guestMessage?.replace(/\r\n?/g, "\n").trim() || undefined,
      };
      // VAY-2532 D2: vayada's read when an AI app asks previews only what the AI may apply.
      if (request.authContext?.delegation)
        return options.actions.preview(scope, action, {
          requestsOnly: rejectRequestOnly,
          waitingRequestsOnly: true,
        });
      return rejectRequestOnly
        ? options.actions.preview(scope, action, { requestsOnly: true })
        : options.actions.preview(scope, action);
    },
  );
  app.post<{ Params: Params; Body: { previewId: string; idempotencyKey: string } }>(
    `${path}/apply`,
    {
      schema: {
        params,
        body: {
          type: "object",
          additionalProperties: false,
          required: ["previewId", "idempotencyKey"],
          properties: {
            previewId: uuid,
            idempotencyKey: { type: "string", minLength: 1, maxLength: 200, pattern: "\\S" },
          },
        },
      },
    },
    async (request, reply) => {
      const scope = {
        propertyId: request.params.propertyId,
        bookingId: request.params.guestBookingId,
        actorUserId: actors.get(request)!,
      };
      const action = await options.actions.findAction(scope, request.body.previewId);
      if (!action)
        return reply.code(409).send({
          code: "stale_preview",
          message: "Preview unavailable. Preview this action again.",
        });
      const rejectRequestOnly = action === "reject" && requestsOnly.get(request) === true;
      if (action !== "edit_dates" && !rejectRequestOnly)
        await enforcePmsPropertyRoutePolicy(
          request,
          {
            propertyId: scope.propertyId,
            permission: "pms.reservation.cancel",
            allowedRelationships: ["owner", "operator", "front_desk"],
          },
          options.propertyAccessRepository,
        );
      // VAY-2532 D2: an AI change applies only through the executor, for a person's Yes on its
      // card (the domain checks which), and the card showed the booking, so the person must
      // still be able to read it. No other delegated request applies anything.
      let aiChange: HostActionAiChange | undefined;
      const context = request.authContext;
      if (context?.delegation) {
        const operationId = aiChangeOperationId(context);
        if (!operationId)
          return reply.code(403).send({
            code: "delegation_refused",
            message: "Only a person's Yes on vayada's card applies this.",
          });
        await enforcePmsPropertyRoutePolicy(
          request,
          {
            propertyId: scope.propertyId,
            permission: "pms.reservation.read",
            allowedRelationships: ["owner", "operator", "front_desk"],
          },
          options.propertyAccessRepository,
        );
        aiChange = { operationId, organizationId: context.selectedOrganization.organizationId };
      }
      const previewId = request.body.previewId.toLowerCase();
      const permissions = rejectRequestOnly ? { requestsOnly: true } : undefined;
      return aiChange
        ? options.actions.apply(
            scope,
            previewId,
            request.body.idempotencyKey,
            permissions,
            aiChange,
          )
        : permissions
          ? options.actions.apply(scope, previewId, request.body.idempotencyKey, permissions)
          : options.actions.apply(scope, previewId, request.body.idempotencyKey);
    },
  );
  // VAY-2532 D2 / VAY-2560: the person's own preview again until it expires, as an AI change's
  // card shows it. Read only: it needs what the preview needed (update), nothing more.
  app.options(`${path}/preview/:previewId`, async (_, reply) => reply.code(204).send());
  app.get<{ Params: Params & { previewId: string } }>(
    `${path}/preview/:previewId`,
    {
      schema: {
        params: {
          type: "object",
          required: ["propertyId", "guestBookingId", "previewId"],
          properties: { propertyId: uuid, guestBookingId: uuid, previewId: uuid },
        },
      },
    },
    async (request, reply) => {
      const preview = await options.actions.findPreview(
        {
          propertyId: request.params.propertyId,
          bookingId: request.params.guestBookingId,
          actorUserId: actors.get(request)!,
        },
        request.params.previewId.toLowerCase(),
      );
      if (!preview)
        return reply.code(404).send({
          code: "stale_preview",
          message: "Preview unavailable. Preview this action again.",
        });
      return preview;
    },
  );
  // VAY-2205: a cancelled stay's card refund failed at Stripe; staff ask again, same amount.
  app.post<{ Params: Params; Body: { idempotencyKey: string } }>(
    `${path}/card-refund-retry`,
    {
      schema: {
        params,
        body: {
          type: "object",
          additionalProperties: false,
          required: ["idempotencyKey"],
          properties: {
            idempotencyKey: { type: "string", minLength: 1, maxLength: 200, pattern: "\\S" },
          },
        },
      },
    },
    async (request) => {
      await enforcePmsPropertyRoutePolicy(
        request,
        {
          propertyId: request.params.propertyId,
          permission: "pms.reservation.cancel",
          allowedRelationships: ["owner", "operator", "front_desk"],
        },
        options.propertyAccessRepository,
      );
      return options.actions.retryCardRefund(
        {
          propertyId: request.params.propertyId,
          bookingId: request.params.guestBookingId,
          actorUserId: actors.get(request)!,
        },
        request.body.idempotencyKey,
      );
    },
  );
}
