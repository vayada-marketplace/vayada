import type { FastifyInstance, FastifyRequest } from "fastify";

import {
  bookingHotelChangeDecisionFingerprint,
  type BookingHotelChangeDecisionBinding,
  type BookingHotelChangeDecisionContext,
  type BookingHotelChangeRequestRepository,
} from "./bookingWebPublic.js";
import { aiChangeOperationId } from "./aiChangeRequest.js";
import { enforceRoutePolicy } from "./policy.js";
import { InvalidIdempotencyKeyError, readIdempotencyKeyHeader } from "../domains/retrySafeWrite.js";

export type { BookingHotelChangeRequestRepository } from "./bookingWebPublic.js";

type BookingChangeRequestParams = {
  hotelId: string;
  bookingId: string;
};

type BookingChangeDecisionParams = BookingChangeRequestParams & {
  changeRequestId: string;
};

type BookingChangeDeclineBody = {
  reason?: string;
};

type BookingExtrasDecisionParams = BookingChangeRequestParams & {
  requestId: string;
};

export async function registerBookingChangeRequestRoutes(
  app: FastifyInstance,
  repository: BookingHotelChangeRequestRepository,
  routeOptions: {
    basePath: string;
    authorize: (
      request: FastifyRequest,
      propertyId: string,
      access: "read" | "write",
    ) =>
      | ReturnType<typeof enforceBookingChangePolicy>
      | Promise<ReturnType<typeof enforceBookingChangePolicy>>;
  } = { basePath: "/hotels/:hotelId/reservations", authorize: enforceBookingChangePolicy },
): Promise<void> {
  app.get<{ Params: BookingChangeRequestParams }>(
    `${routeOptions.basePath}/:bookingId/change-request`,
    async (request) => {
      await routeOptions.authorize(request, request.params.hotelId, "read");
      const result = await repository.findLatestChangeRequest(
        request.params.hotelId,
        request.params.bookingId,
      );
      if (
        result &&
        typeof result === "object" &&
        "providerRequest" in result &&
        result.providerRequest &&
        typeof result.providerRequest === "object"
      ) {
        try {
          await routeOptions.authorize(request, request.params.hotelId, "write");
        } catch {
          return {
            ...result,
            providerRequest: { ...result.providerRequest, allowedActions: [], refreshAction: null },
          };
        }
      }
      return result;
    },
  );

  app.post<{ Params: BookingChangeDecisionParams }>(
    `${routeOptions.basePath}/:bookingId/change-request/:changeRequestId/accept`,
    async (request) => {
      const context = await routeOptions.authorize(request, request.params.hotelId, "write");
      return repository.acceptChangeRequest(
        request.params.hotelId,
        request.params.bookingId,
        request.params.changeRequestId,
        decisionContext(request, context, {
          propertyId: request.params.hotelId,
          bookingId: request.params.bookingId,
          changeRequestId: request.params.changeRequestId,
          decision: "accept",
          note: null,
        }),
      );
    },
  );

  app.post<{ Params: BookingChangeDecisionParams; Body: BookingChangeDeclineBody }>(
    `${routeOptions.basePath}/:bookingId/change-request/:changeRequestId/decline`,
    async (request) => {
      const context = await routeOptions.authorize(request, request.params.hotelId, "write");
      const note = optionalDecisionNote(request.body?.reason);
      return repository.declineChangeRequest(
        request.params.hotelId,
        request.params.bookingId,
        request.params.changeRequestId,
        note,
        decisionContext(request, context, {
          propertyId: request.params.hotelId,
          bookingId: request.params.bookingId,
          changeRequestId: request.params.changeRequestId,
          decision: "decline",
          note,
        }),
      );
    },
  );

  // VAY-2360 part 3: the extras a guest asked for after booking, answered on the PMS booking page.
  app.get<{ Params: BookingChangeRequestParams }>(
    `${routeOptions.basePath}/:bookingId/extras-request`,
    async (request) => {
      await routeOptions.authorize(request, request.params.hotelId, "read");
      if (!repository.findExtrasRequests) throw notFound();
      return {
        version: "booking-extras-requests.v1",
        items: await repository.findExtrasRequests(
          request.params.hotelId,
          request.params.bookingId,
        ),
      };
    },
  );

  for (const decision of ["accept", "decline"] as const)
    app.post<{ Params: BookingExtrasDecisionParams; Body: BookingChangeDeclineBody }>(
      `${routeOptions.basePath}/:bookingId/extras-request/:requestId/${decision}`,
      async (request) => {
        const context = await routeOptions.authorize(request, request.params.hotelId, "write");
        if (!repository.decideExtrasRequest) throw notFound();
        const note = decision === "decline" ? optionalDecisionNote(request.body?.reason) : null;
        return repository.decideExtrasRequest(
          request.params.hotelId,
          request.params.bookingId,
          request.params.requestId,
          decision,
          note,
          decisionContext(request, context, {
            propertyId: request.params.hotelId,
            bookingId: request.params.bookingId,
            changeRequestId: request.params.requestId,
            decision,
            note,
          }),
        );
      },
    );
}

function notFound() {
  const error = new Error("Extras requests aren't available here.") as Error & {
    statusCode: number;
  };
  error.statusCode = 404;
  return error;
}

function enforceBookingChangePolicy(
  request: FastifyRequest,
  hotelId: string,
  access: "read" | "write",
) {
  const permission = access === "read" ? "booking.reservation.read" : "pms.booking.update";
  return enforceRoutePolicy(request, {
    permission,
    entitlement: {
      product: "booking",
      key: "booking-engine",
      resource: {
        product: "booking",
        resourceType: "booking_hotel",
        resourceId: hotelId,
      },
    },
    resource: {
      product: "booking",
      resourceType: "booking_hotel",
      resourceId: hotelId,
      allowedRelationships: ["owner", "operator"],
    },
  });
}

/** VAY-2523: a decision needs its own Idempotency-Key, so a retry never decides twice. */
function decisionContext(
  request: FastifyRequest,
  context: Awaited<ReturnType<typeof enforceBookingChangePolicy>>,
  decision: BookingHotelChangeDecisionBinding,
): BookingHotelChangeDecisionContext {
  const requestId = String(request.id);
  const correlationHeader = request.headers["x-correlation-id"];
  // VAY-2532 E: an AI decides only as vayada's executor, running the card a person said Yes to.
  const operationId = aiChangeOperationId(context);
  if (context.delegation && !operationId) {
    const error = new Error("Only a person answers a guest's change request.") as Error & {
      statusCode: number;
      code: string;
    };
    error.statusCode = 403;
    error.code = "delegation_refused";
    throw error;
  }
  return {
    actorUserId: context.actor.internalUserId,
    requestId,
    correlationId:
      context.audit.correlationId ??
      (typeof correlationHeader === "string" ? correlationHeader : requestId),
    idempotencyKey: requireIdempotencyKey(request),
    fingerprint: bookingHotelChangeDecisionFingerprint(decision),
    occurredAt: new Date(),
    aiChange: operationId
      ? { operationId, organizationId: context.selectedOrganization.organizationId }
      : null,
  };
}

function requireIdempotencyKey(request: FastifyRequest): string {
  let key: string | null = null;
  try {
    key = readIdempotencyKeyHeader(request);
  } catch (error) {
    if (!(error instanceof InvalidIdempotencyKeyError)) throw error;
  }
  if (key) return key;
  const error = new Error("Send one Idempotency-Key header of 1 to 200 characters.") as Error & {
    statusCode: number;
    code: string;
  };
  error.statusCode = 400;
  error.code = "idempotency_key_required";
  throw error;
}

function optionalDecisionNote(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const note = value.trim();
  if (!note) return null;
  if (note.length > 1000) {
    const error = new Error("Decline reason must be 1000 characters or fewer.") as Error & {
      statusCode: number;
    };
    error.statusCode = 400;
    throw error;
  }
  return note;
}
