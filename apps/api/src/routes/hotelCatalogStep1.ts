import { createHash } from "node:crypto";

import {
  authorityNarrowing,
  narrowingAllowsChange,
  UnauthorizedError,
  type RequestContext,
} from "@vayada/backend-auth";
import {
  AuthorizationError,
  hasActiveEntitlement,
  hasActiveLinkedResource,
  type EntitlementRequirement,
  type ResourceRequirement,
} from "@vayada/backend-authorization";
import {
  PROPERTY_MEDIA_AUTHORIZATION,
  createHotelCatalogStep1MediaAssignments,
  parseHotelCatalogStep1ReadModel,
  parseSaveHotelCatalogStep1Request,
  type PropertyMediaAssignment,
  type SaveHotelCatalogStep1Error,
  type SaveHotelCatalogStep1Result,
} from "@vayada/domain-hotels";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";

import type { HotelCatalogStep1Repository } from "../domains/hotelCatalogStep1Repository.js";
import type { PropertyMediaCommandRepository } from "../domains/propertyMediaCommandRepository.js";
import type { GuardedImage, ImportedImageType } from "../platform/guardedImageFetch.js";
import { enforceRoutePolicy } from "./policy.js";

type Step1Params = { propertyId?: string };
type AuthorizedRequest = {
  propertyId: string;
  context: ReturnType<typeof enforceRoutePolicy>;
};
type ProductAccess = {
  product: EntitlementRequirement["product"];
  key: string;
  resourceType: ResourceRequirement["resourceType"];
};

const PRODUCT_ACCESS: readonly ProductAccess[] = [
  { product: "booking", key: "booking-engine", resourceType: "booking_hotel" },
  { product: "pms", key: "property-management", resourceType: "pms_property" },
];

/** VAY-2726: at most this many photos per import call (each is downloaded and sized at once). */
export const PHOTO_IMPORTS_PER_CALL = 5;
const GALLERY_MAX = 25;
/** Past this, no new photo is started: the call answers before an AI app's 55 s cut-off. */
export const PHOTO_IMPORT_BUDGET_MS = 40_000;

export type HotelPhotoImports = {
  /** `timeoutMs`: what is left of the call's time for this one download. */
  fetchImage(url: string, timeoutMs: number): Promise<GuardedImage>;
  createMedia(
    context: RequestContext,
    input: {
      purpose: "property.gallery_image" | "property.hero_image";
      propertyId: string;
      filename: string;
      contentType: ImportedImageType;
      bytes: Buffer;
    },
  ): Promise<{ ok: true; mediaObjectId: string } | { ok: false; code: string; message: string }>;
  now?: () => number;
  /** The photos this account imported in the last 24 hours (the daily cap); absent: no cap. */
  importedSince?(organizationId: string, since: Date): Promise<number>;
};

/** At most this many photos imported per account a day (decision 2026-12-18). */
export const PHOTO_IMPORTS_PER_DAY = 100;

const PHOTO_IMPORT_BODY = z.strictObject({
  expectedProfileRevision: z.number().int().positive(),
  urls: z.array(z.string().min(1).max(2048)).min(1).max(PHOTO_IMPORTS_PER_CALL),
  coverUrl: z.string().min(1).max(2048).optional(),
});

export async function registerHotelCatalogStep1Routes(
  app: FastifyInstance,
  options: {
    repository: HotelCatalogStep1Repository;
    mediaCommands: Pick<PropertyMediaCommandRepository, "replacePresentation">;
    /** VAY-2726: photos from addresses, for a new hotel's setup; off without it. */
    photoImports?: HotelPhotoImports;
  },
): Promise<void> {
  const authorized = new WeakMap<FastifyRequest, AuthorizedRequest>();
  const onRequest = async (request: FastifyRequest, reply: FastifyReply) => {
    const access = authorize(request, reply);
    if (access) authorized.set(request, access);
  };

  app.addHook("onClose", async () => options.repository.close());

  app.get("/properties/:propertyId/steps/present-hotel", { onRequest }, async (request, reply) => {
    const access = requireAuthorized(authorized, request);
    const state = await options.repository.getState(scope(access));
    if (!state) return reply.status(404).send({ code: "property_not_found" });
    const readModel = parseHotelCatalogStep1ReadModel(state.readModel);
    return readModel?.propertyId === access.propertyId
      ? reply.send(readModel)
      : reply.status(500).send({ code: "hotel_catalog_step1_read_contract_violation" });
  });

  app.put("/properties/:propertyId/steps/present-hotel", { onRequest }, async (request, reply) => {
    const access = requireAuthorized(authorized, request);
    const parsed = parseSaveHotelCatalogStep1Request(request.body);
    if (!parsed) return invalidRequest(reply, "A complete canonical Step 1 profile is required.");
    const idempotencyKey = readIdempotencyKey(request);
    if (!idempotencyKey) {
      return invalidRequest(
        reply,
        "Idempotency-Key must be provided exactly once and contain 1 to 200 characters.",
      );
    }
    const baseCommand = {
      ...scope(access),
      idempotencyKey,
      audit: access.context.audit,
      request: parsed,
    };
    const prepared = await options.repository.prepare(baseCommand);
    if (prepared.kind === "result") return sendResult(reply, prepared.result);
    const state = prepared.state;

    const assignments = createHotelCatalogStep1MediaAssignments(
      parsed.media,
      state.readModel.displayName,
    );
    let writeProfileRevision = state.readModel.profileRevision;
    if (prepared.mediaRequired || !sameAssignments(state.presentationAssignments, assignments)) {
      const mediaResult = await options.mediaCommands.replacePresentation({
        organizationId: access.context.selectedOrganization.organizationId,
        propertyId: access.propertyId,
        actorUserId: access.context.actor.internalUserId,
        audit: access.context.audit,
        idempotencyKey: mediaIdempotencyKey(idempotencyKey),
        expectedProfileRevision: parsed.expectedProfileRevision,
        assignments,
        ...mediaNarrowing(access),
      });
      if (!mediaResult.ok) {
        return sendResult(
          reply,
          await options.repository.completeFailure({
            ...baseCommand,
            claimToken: prepared.claimToken,
            error: mediaResult.error,
          }),
        );
      }
      writeProfileRevision = mediaResult.response.profileRevision;
    }

    return sendResult(
      reply,
      await options.repository.save({
        ...baseCommand,
        claimToken: prepared.claimToken,
        writeProfileRevision,
      }),
    );
  });

  if (options.photoImports) {
    const photoImports = options.photoImports;
    app.post("/properties/:propertyId/photo-imports", { onRequest }, async (request, reply) => {
      const access = requireAuthorized(authorized, request);
      const started = (photoImports.now ?? Date.now)();
      const body = PHOTO_IMPORT_BODY.safeParse(request.body);
      if (!body.success) {
        return invalidRequest(
          reply,
          `Send expectedProfileRevision and 1 to ${PHOTO_IMPORTS_PER_CALL} photo urls (coverUrl, if any, one of them).`,
        );
      }
      const { expectedProfileRevision, urls, coverUrl } = body.data;
      if (new Set(urls).size !== urls.length || (coverUrl && !urls.includes(coverUrl))) {
        return invalidRequest(reply, "Each photo url once; coverUrl must be one of the urls.");
      }
      // An AI request may only change what its limits allow: refused before any download (and
      // again inside the media write).
      if (!narrowingAllowsChange(authorityNarrowing(access.context), access.propertyId)) {
        return reply.status(404).send({ code: "property_not_found" });
      }
      const state = await options.repository.getState(scope(access));
      if (!state) return reply.status(404).send({ code: "property_not_found" });
      const current = state.readModel.profile.media;
      if (state.readModel.profileRevision !== expectedProfileRevision) {
        return reply.status(409).send({
          code: "profile_revision_conflict",
          message: "The hotel's profile changed; read it again and send its current revision.",
          currentProfileRevision: state.readModel.profileRevision,
        });
      }
      const galleryUrls = urls.filter((url) => url !== coverUrl);
      if (current.galleryMediaObjectIds.length + galleryUrls.length > GALLERY_MAX) {
        return reply.status(422).send({
          code: "gallery_full",
          message: `A hotel's gallery holds at most ${GALLERY_MAX} photos; it has ${current.galleryMediaObjectIds.length}.`,
        });
      }

      if (photoImports.importedSince) {
        const now = (photoImports.now ?? Date.now)();
        const today = await photoImports.importedSince(
          access.context.selectedOrganization.organizationId,
          new Date(now - 24 * 60 * 60_000),
        );
        if (today + urls.length > PHOTO_IMPORTS_PER_DAY) {
          return reply.status(429).send({
            code: "photo_import_daily_limit",
            message: `At most ${PHOTO_IMPORTS_PER_DAY} photos a day are imported per account; ${Math.max(0, PHOTO_IMPORTS_PER_DAY - today)} are left today. Add more in vayada.`,
          });
        }
      }

      // All photos are downloaded before any is stored: one refused url refuses the call.
      const downloads: { url: string; bytes: Buffer; contentType: ImportedImageType }[] = [];
      const refused: { url: string; code: string; message: string }[] = [];
      const elapsed = () => (photoImports.now ?? Date.now)() - started;
      const tooSlow = () =>
        reply.status(503).send({
          code: "photo_import_too_slow",
          message: "No photo was added: this took too long. Send fewer photos per call.",
        });
      for (const url of urls) {
        const left = PHOTO_IMPORT_BUDGET_MS - elapsed();
        if (left <= 0) return tooSlow();
        const image = await photoImports.fetchImage(url, Math.min(15_000, left));
        if (image.ok) downloads.push({ url, bytes: image.bytes, contentType: image.contentType });
        else refused.push({ url, code: image.code, message: image.message });
      }
      if (refused.length > 0) {
        return reply.status(422).send({
          code: "photo_refused",
          message: "No photo was added: these addresses were refused.",
          refused,
        });
      }

      const imported: { url: string; mediaObjectId: string; role: "cover" | "gallery" }[] = [];
      for (const [index, download] of downloads.entries()) {
        if (elapsed() > PHOTO_IMPORT_BUDGET_MS) return tooSlow();
        const role = download.url === coverUrl ? "cover" : "gallery";
        const created = await photoImports.createMedia(access.context, {
          purpose: role === "cover" ? "property.hero_image" : "property.gallery_image",
          propertyId: access.propertyId,
          filename: `photo-${index + 1}.${download.contentType.slice("image/".length).replace("jpeg", "jpg")}`,
          contentType: download.contentType,
          bytes: download.bytes,
        });
        if (!created.ok) {
          return reply.status(422).send({
            code: "photo_refused",
            message: "No photo was added: vayada couldn't take this photo.",
            refused: [{ url: download.url, code: created.code, message: created.message }],
          });
        }
        imported.push({ url: download.url, mediaObjectId: created.mediaObjectId, role });
      }

      const cover = imported.find(({ role }) => role === "cover")?.mediaObjectId;
      const media = {
        coverMediaObjectId: cover ?? current.coverMediaObjectId,
        galleryMediaObjectIds: [
          ...current.galleryMediaObjectIds,
          ...imported
            .filter(({ role }) => role === "gallery")
            .map(({ mediaObjectId }) => mediaObjectId),
        ],
      };
      if (elapsed() > PHOTO_IMPORT_BUDGET_MS) return tooSlow();
      // The photos already there keep their own alt text.
      const kept = new Map(
        state.presentationAssignments.map((each) => [
          `${each.role}:${each.mediaObjectId}`,
          each.altText,
        ]),
      );
      // In the step's order (cover first, then the gallery, numbered from 0), each keeping its
      // own alt text: the media write takes no other order.
      const ordered = (selection: typeof media) =>
        createHotelCatalogStep1MediaAssignments(selection, state.readModel.displayName).map(
          (each) => {
            const altText = kept.get(`${each.role}:${each.mediaObjectId}`);
            return altText === undefined ? each : { ...each, altText };
          },
        );
      const assignments = ordered(media);
      // What the cover and gallery were before, for the AI change's Undo.
      const previous = ordered(current).map(({ mediaObjectId, role, altText, sortOrder }) => ({
        mediaObjectId,
        role,
        altText,
        sortOrder,
      }));
      const outerKey = readIdempotencyKey(request);
      const saved = await options.mediaCommands.replacePresentation({
        organizationId: access.context.selectedOrganization.organizationId,
        propertyId: access.propertyId,
        actorUserId: access.context.actor.internalUserId,
        audit: access.context.audit,
        // A retry with the same Idempotency-Key never adds its photos twice: its new media
        // differ, so the media command refuses the key's reuse (and the revision check would too).
        idempotencyKey: `hotel-photo-import:${createHash("sha256")
          .update(
            JSON.stringify([access.propertyId, expectedProfileRevision, outerKey ?? imported]),
          )
          .digest("hex")}`,
        expectedProfileRevision,
        assignments,
        ...mediaNarrowing(access),
      });
      if (!saved.ok) {
        const status = step1ErrorStatus(saved.error as SaveHotelCatalogStep1Error);
        return reply.status(status).send(saved.error);
      }
      return reply.send({
        propertyId: access.propertyId,
        profileRevision: saved.response.profileRevision,
        media,
        imported,
        previous,
      });
    });
  }
}

/** VAY-2726: an AI request's limits for the media write (a person's request has none). */
function mediaNarrowing(access: AuthorizedRequest) {
  const narrowing = authorityNarrowing(access.context);
  return narrowing ? { authorityNarrowing: narrowing } : {};
}

function authorize(request: FastifyRequest, reply: FastifyReply): AuthorizedRequest | null {
  try {
    const baseContext = enforceRoutePolicy(request, {
      permission: PROPERTY_MEDIA_AUTHORIZATION.permission,
    });
    if (baseContext.selectedOrganization.kind !== "hotel_group") {
      forbidden(reply, "Hotel setup requires a hotel-group organization.");
      return null;
    }
    const rawPropertyId = (request.params as Step1Params).propertyId;
    if (!rawPropertyId || !isUuid(rawPropertyId)) {
      invalidRequest(reply, "propertyId must be a UUID.");
      return null;
    }
    const propertyId = rawPropertyId.toLowerCase();
    const context = enforceRoutePolicy(request, {
      permission: PROPERTY_MEDIA_AUTHORIZATION.permission,
      resource: {
        product: PROPERTY_MEDIA_AUTHORIZATION.product,
        resourceType: PROPERTY_MEDIA_AUTHORIZATION.resourceType,
        resourceId: propertyId,
        allowedRelationships: PROPERTY_MEDIA_AUTHORIZATION.allowedRelationships,
      },
    });
    if (
      !PRODUCT_ACCESS.some((access) => {
        const requirements = productRequirements(access, propertyId);
        return (
          hasActiveEntitlement(context, requirements.entitlement) &&
          hasActiveLinkedResource(context, requirements.resource)
        );
      })
    ) {
      forbidden(reply, "Property setup requires an active selected product.");
      return null;
    }
    return { propertyId, context };
  } catch (error) {
    if (error instanceof UnauthorizedError) {
      reply
        .status(401)
        .send(accessError(401, "unauthenticated", "A valid access token is required."));
      return null;
    }
    if (error instanceof AuthorizationError) {
      const hasPermission = request.authContext?.membership.permissions.includes(
        PROPERTY_MEDIA_AUTHORIZATION.permission,
      );
      reply
        .status(403)
        .send(
          accessError(
            403,
            hasPermission ? "missing_property_resource_link" : "missing_permission",
            hasPermission
              ? "The selected hotel group is not linked to that property."
              : "Missing required hotel setup permission.",
          ),
        );
      return null;
    }
    throw error;
  }
}

function productRequirements(access: ProductAccess, propertyId: string) {
  const resource = {
    product: access.product,
    resourceType: access.resourceType,
    resourceId: propertyId,
  };
  return {
    entitlement: { product: access.product, key: access.key, resource },
    resource: { ...resource, allowedRelationships: ["owner", "operator"] },
  } satisfies { entitlement: EntitlementRequirement; resource: ResourceRequirement };
}

function scope(access: AuthorizedRequest) {
  // VAY-2725: an AI request's limits, checked again inside the write (a person's request has none).
  const narrowing = authorityNarrowing(access.context);
  return {
    ...(narrowing ? { authorityNarrowing: narrowing } : {}),
    organizationId: access.context.selectedOrganization.organizationId,
    propertyId: access.propertyId,
    actorUserId: access.context.actor.internalUserId,
  };
}

function sameAssignments(
  left: readonly (PropertyMediaAssignment & { role: "cover" | "gallery" })[],
  right: readonly (PropertyMediaAssignment & { role: "cover" | "gallery" })[],
): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function mediaIdempotencyKey(outerKey: string): string {
  return `hotel-catalog-step1-media:${createHash("sha256").update(outerKey).digest("hex")}`;
}

function sendResult(
  reply: FastifyReply,
  result: SaveHotelCatalogStep1Result,
): FastifyReply | object {
  if (result.ok) return reply.send(result.response);
  return reply.status(step1ErrorStatus(result.error)).send(result.error);
}

function step1ErrorStatus(error: SaveHotelCatalogStep1Error): number {
  if (error.code === "property_not_found" || error.code === "media_not_found") return 404;
  if (error.code === "media_not_authorized") return 403;
  if (error.code === "media_not_ready") return 422;
  if (error.code === "media_publication_failed") return 503;
  return 409;
}

function readIdempotencyKey(request: FastifyRequest): string | null {
  const occurrences = request.raw.rawHeaders.filter(
    (value, index) => index % 2 === 0 && value.toLowerCase() === "idempotency-key",
  ).length;
  const header = request.headers["idempotency-key"];
  if (occurrences !== 1 || typeof header !== "string") return null;
  const value = header.trim();
  return value.length >= 1 && value.length <= 200 ? value : null;
}

function requireAuthorized(
  authorized: WeakMap<FastifyRequest, AuthorizedRequest>,
  request: FastifyRequest,
): AuthorizedRequest {
  const access = authorized.get(request);
  if (!access) throw new Error("Hotel Catalog Step 1 access was not resolved before body parsing");
  return access;
}

function invalidRequest(reply: FastifyReply, message: string): FastifyReply {
  return reply.status(422).send({ code: "invalid_hotel_catalog_step1_request", message });
}

function forbidden(reply: FastifyReply, message: string): FastifyReply {
  return reply.status(403).send(accessError(403, "forbidden", message));
}

function accessError(statusCode: 401 | 403, code: string, message: string) {
  return {
    statusCode,
    code,
    category: statusCode === 401 ? "authentication" : "authorization",
    message,
  };
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}
