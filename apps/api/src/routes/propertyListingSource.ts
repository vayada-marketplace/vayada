import { authorityNarrowing, UnauthorizedError, type RequestContext } from "@vayada/backend-auth";
import { AuthorizationError } from "@vayada/backend-authorization";
import { PROPERTY_MEDIA_AUTHORIZATION } from "@vayada/domain-hotels";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";

import {
  airbnbListingIdFromUrl,
  type ListingSourceChange,
  type ListingSourceScope,
  type PropertyListingSourceRepository,
} from "../domains/propertyListingSource.js";
import { enforceRoutePolicy } from "./policy.js";

/**
 * VAY-2729 (AI onboarding from an Airbnb link, VAY-2721): the Airbnb listing a new hotel is set
 * up from. A listing sets up one hotel, from any account.
 *   GET /api/hotel-setup/properties/:propertyId/listing-source          { revision, listing }
 *   PUT /api/hotel-setup/properties/:propertyId/listing-source          { expectedRevision, listingUrl }
 *   PUT /api/hotel-setup/properties/:propertyId/listing-source/restore  { expectedRevision, listingId }
 *       (Undo's: puts back the listing before, or none)
 *   PUT /api/hotel-setup/properties/:propertyId/own-listing-confirmation  {}
 *       (VAY-2723: the AI connect page's "this is my own listing" tick; a person's own session
 *       only, never an AI app. The first tick is kept.)
 */
export type PropertyListingSourceRouteOptions = {
  repository: PropertyListingSourceRepository;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const REVISION = z.number().int().min(0).max(2_147_483_646);
const SET_BODY = z.strictObject({
  expectedRevision: REVISION,
  listingUrl: z.string().min(1).max(2048),
});
const RESTORE_BODY = z.strictObject({
  expectedRevision: REVISION,
  listingId: z
    .string()
    .regex(/^[1-9][0-9]{0,24}$/)
    .nullable(),
});

const MESSAGES = {
  property_not_found: "This property isn't there, or you can't set it up.",
  revision_conflict:
    "The property's listing changed meanwhile. Read it again (GET .../listing-source).",
  listing_already_used:
    "This Airbnb listing is already set up in vayada (another account). One listing, one hotel.",
  invalid_listing_url:
    "Give the listing's Airbnb address, e.g. https://www.airbnb.com/rooms/12345678.",
} as const;

export async function registerPropertyListingSourceRoutes(
  app: FastifyInstance,
  options: PropertyListingSourceRouteOptions,
): Promise<void> {
  app.get("/properties/:propertyId/listing-source", async (request, reply) => {
    const scope = authorize(request, reply);
    if (!scope) return reply;
    const state = await options.repository.read(scope);
    if (!state) return reply.status(404).send({ code: "property_not_found" });
    return reply.header("Cache-Control", "private, no-store").send(state);
  });

  app.put("/properties/:propertyId/listing-source", async (request, reply) => {
    const scope = authorize(request, reply);
    if (!scope) return reply;
    const body = SET_BODY.safeParse(request.body);
    if (!body.success) return reply.status(400).send({ code: "invalid_request" });
    const listingId = airbnbListingIdFromUrl(body.data.listingUrl);
    if (!listingId) {
      return reply
        .status(400)
        .send({ code: "invalid_listing_url", message: MESSAGES.invalid_listing_url });
    }
    return change(reply, scope, { expectedRevision: body.data.expectedRevision, listingId });
  });

  app.put("/properties/:propertyId/listing-source/restore", async (request, reply) => {
    const scope = authorize(request, reply);
    if (!scope) return reply;
    const body = RESTORE_BODY.safeParse(request.body);
    if (!body.success) return reply.status(400).send({ code: "invalid_request" });
    return change(reply, scope, body.data);
  });

  app.put("/properties/:propertyId/own-listing-confirmation", async (request, reply) => {
    const scope = authorize(request, reply, { personOnly: true });
    if (!scope) return reply;
    const body = request.body;
    if (
      body !== undefined &&
      body !== null &&
      (typeof body !== "object" || Array.isArray(body) || Object.keys(body).length > 0)
    ) {
      return reply.status(400).send({ code: "invalid_request" });
    }
    const confirmation = await options.repository.confirmOwnListing(scope);
    if (!confirmation) {
      return reply
        .status(404)
        .send({ code: "property_not_found", message: MESSAGES.property_not_found });
    }
    return reply.send(confirmation);
  });

  async function change(
    reply: FastifyReply,
    scope: ListingSourceScope,
    input: ListingSourceChange,
  ) {
    const result = await options.repository.change(scope, input);
    if (!result.ok) {
      const status = result.code === "property_not_found" ? 404 : 409;
      return reply.status(status).send({ code: result.code, message: MESSAGES[result.code] });
    }
    return reply.send({
      revision: result.revision,
      replayed: result.replayed,
      listingId: result.listingId,
      previousListingId: result.previousListingId,
    });
  }
}

function authorize(
  request: FastifyRequest,
  reply: FastifyReply,
  options: Readonly<{ personOnly?: boolean }> = {},
): ListingSourceScope | null {
  const raw = (request.params as { propertyId?: unknown }).propertyId;
  if (typeof raw !== "string" || !UUID.test(raw)) {
    reply.status(400).send({ code: "invalid_request" });
    return null;
  }
  const propertyId = raw.toLowerCase();
  let context: RequestContext;
  try {
    context = enforceRoutePolicy(request, {
      permission: PROPERTY_MEDIA_AUTHORIZATION.permission,
      resource: {
        product: PROPERTY_MEDIA_AUTHORIZATION.product,
        resourceType: PROPERTY_MEDIA_AUTHORIZATION.resourceType,
        resourceId: propertyId,
        allowedRelationships: PROPERTY_MEDIA_AUTHORIZATION.allowedRelationships,
      },
    });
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
  if (context.selectedOrganization.kind !== "hotel_group") {
    reply.status(403).send({ code: "forbidden" });
    return null;
  }
  // The tick is the person's own word: their signed-in session, never an AI app on their behalf.
  if (
    options.personOnly &&
    (authorityNarrowing(context) !== null || !context.actor.providerIdentity.sessionId)
  ) {
    reply.status(403).send({ code: "person_session_required" });
    return null;
  }
  return {
    organizationId: context.selectedOrganization.organizationId,
    propertyId,
    actorUserId: context.actor.internalUserId,
    authorityNarrowing: authorityNarrowing(context),
  };
}
