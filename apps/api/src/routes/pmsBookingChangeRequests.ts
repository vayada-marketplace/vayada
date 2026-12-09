import type { PropertyAccessRepository } from "@vayada/backend-authorization";
import type { FastifyInstance } from "fastify";
import {
  registerBookingChangeRequestRoutes,
  type BookingHotelChangeRequestRepository,
} from "./bookingChangeRequests.js";
import { enforcePmsPropertyRoutePolicy } from "./pmsPropertyPolicy.js";
import { writePmsOperationsCorsHeaders } from "./pmsOperations.js";

export async function registerPmsBookingChangeRequestRoutes(
  app: FastifyInstance,
  options: {
    repository: BookingHotelChangeRequestRepository;
    propertyAccessRepository: PropertyAccessRepository;
    allowedOrigins: string[];
  },
) {
  app.addHook("onRequest", async (request, reply) => {
    if (!writePmsOperationsCorsHeaders(request, reply, options.allowedOrigins)) {
      return reply
        .code(403)
        .send({ code: "missing_permission", message: "PMS operations origin is not allowed." });
    }
  });
  await registerBookingChangeRequestRoutes(app, options.repository, {
    basePath: "/properties/:hotelId/reservations",
    authorize: async (request, propertyId, access) => {
      const policy = (permission: "pms.reservation.read" | "pms.reservation.update") =>
        enforcePmsPropertyRoutePolicy(
          request,
          { propertyId, permission, allowedRelationships: ["owner", "operator", "front_desk"] },
          options.propertyAccessRepository,
        );
      const context = await policy(
        access === "read" ? "pms.reservation.read" : "pms.reservation.update",
      );
      // VAY-2532 E: an AI change's card shows the booking and its request (only the change
      // executor mints that delegation). A person's request is unchanged.
      if (access === "write" && context.delegation?.access === "change") {
        await policy("pms.reservation.read");
      }
      return context;
    },
  });
}
