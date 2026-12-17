import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

import {
  decodeBookingsCursor,
  encodeBookingsCursor,
  PARTNER_BOOKINGS_PAGE_SIZE,
  type PartnerBookingsRepository,
} from "../domains/partnerBookings.js";
import type { PartnerAccess } from "../domains/partnerConnections.js";

/**
 * VAY-2440: a connected partner app reads its bookings to catch up on missed updates (contract
 * "What Vayada accepts and sends", section 3, "Catching up"). Needs the bookings scope. Each booking
 * is the one the last event described, version included.
 *
 *   GET /partner/v1/bookings?updatedSince=<ISO time>&cursor=<cursor>
 *         { bookings, nextCursor } bookings whose last update was sent at or after updatedSince
 *         (all when absent), oldest first, 100 a page; nextCursor null on the last page
 *   GET /partner/v1/bookings/:bookingId   one booking, or 404
 */
type Fail = (
  reply: FastifyReply,
  status: number,
  code: "invalid_payload" | "forbidden" | "not_found",
  message: string,
  details?: string[],
) => FastifyReply;

const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/;

export function registerPartnerBookingRoutes(
  app: FastifyInstance,
  options: {
    repository: PartnerBookingsRepository;
    accessOf: (request: FastifyRequest) => PartnerAccess;
    fail: Fail;
    pageSize?: number;
  },
) {
  const { repository, fail } = options;
  const pageSize = options.pageSize ?? PARTNER_BOOKINGS_PAGE_SIZE;
  const scopeOf = (request: FastifyRequest, reply: FastifyReply) => {
    const access = options.accessOf(request);
    if (access.scopes.includes("bookings"))
      return { appId: access.appId, propertyId: access.propertyId };
    fail(reply, 403, "forbidden", "This connection may not read bookings.");
    return null;
  };

  app.get("/bookings", async (request, reply) => {
    const scope = scopeOf(request, reply);
    if (!scope) return reply;
    const query = request.query as Record<string, unknown>;
    const details: string[] = [];
    const since = query["updatedSince"];
    if (since !== undefined && (typeof since !== "string" || !ISO_TIME.test(since)))
      details.push("updatedSince must be an ISO 8601 time, like 2026-12-01T00:00:00Z.");
    const cursorText = query["cursor"];
    const after =
      cursorText === undefined
        ? null
        : typeof cursorText === "string"
          ? decodeBookingsCursor(cursorText)
          : null;
    if (cursorText !== undefined && !after)
      details.push("cursor must be a nextCursor this API returned.");
    if (details.length)
      return fail(reply, 422, "invalid_payload", "The booking query is not valid.", details);
    const page = await repository.list(scope, {
      updatedSince: typeof since === "string" ? new Date(since) : null,
      after,
      limit: pageSize,
    });
    return reply.header("Cache-Control", "private, no-store").send({
      bookings: page.bookings,
      nextCursor: page.next ? encodeBookingsCursor(page.next) : null,
    });
  });

  app.get<{ Params: { bookingId: string } }>("/bookings/:bookingId", async (request, reply) => {
    const scope = scopeOf(request, reply);
    if (!scope) return reply;
    const booking = await repository.find(scope, request.params.bookingId);
    if (!booking) return fail(reply, 404, "not_found", "There is no such booking for this app.");
    return reply.header("Cache-Control", "private, no-store").send(booking);
  });
}
