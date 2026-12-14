import { AuthorizationError, type PropertyAccessRepository } from "@vayada/backend-authorization";
import type {
  BookingPublicationCommandPort,
  BookingPublicationReviewReadPort,
  ReadyBookingPublicationEvidence,
} from "@vayada/domain-booking";
import type { ProductReadinessResult, ReadinessProviderFailure } from "@vayada/domain-hotels";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

import { enforcePropertyRoutePolicy, enforceRoutePolicy } from "./policy.js";

type PropertyParams = { propertyId: string };
type PublicationRequestBody = {
  expectedActiveContentRevisionId: string | null;
  expectedSourceManifestHash: string;
  expectedReadinessHash: string;
};
export interface BookingPublicationReadinessProvider {
  getBookingReadiness(input: {
    organizationId: string;
    propertyId: string;
  }): Promise<ProductReadinessResult | ReadinessProviderFailure>;
}

export type BookingPublicationRoutesOptions = {
  propertyAccessRepository: PropertyAccessRepository;
  repository: BookingPublicationCommandPort & Partial<BookingPublicationReviewReadPort>;
  readinessProvider: BookingPublicationReadinessProvider;
  /** Reads the status without locks (VAY-2662); a publish always checks with `readinessProvider`. */
  statusReadinessProvider?: BookingPublicationReadinessProvider;
  /** Whether the public booking site serves setup publications (PUBLIC_HOTEL_PROFILE_SOURCE=
   * active_publication). Until it does, guests can't open a published page, so the review says
   * so and gives no link (VAY-2134). */
  publicSiteServesPublications: boolean;
};
type AuthorizedPublicationScope = {
  context: Awaited<ReturnType<typeof enforcePropertyRoutePolicy>>;
  propertyId: string;
};

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type StatusReadInput = {
  organizationId: string;
  propertyId: string;
  actorUserId: string;
  idempotencyKey?: string;
};
type BookingPublicationReview = NonNullable<
  Awaited<ReturnType<BookingPublicationReviewReadPort["getPublicationReview"]>>
>;
type BookingPublicationStatus = {
  review: BookingPublicationReview;
  readiness: ProductReadinessResult | ReadinessProviderFailure;
} | null;

/** How long after a read starts an identical one may still join it (VAY-2660). */
export const STATUS_READ_JOIN_WINDOW_MS = 250;

type BookingPublicationStatusRead = ((
  input: StatusReadInput,
) => Promise<BookingPublicationStatus>) & {
  /** After a write: reads already running for the property no longer take new callers. */
  forget(scope: { organizationId: string; propertyId: string }): void;
};

/**
 * The publication review with the hotel's readiness: what GET .../publications/booking answers.
 * The review comes first, then readiness, so a read never holds more pooled connections at once
 * than its readiness check (VAY-2660). A read that arrives within STATUS_READ_JOIN_WINDOW_MS of an
 * identical one starting (same user, account and property; Booking Admin's Live pill and
 * dashboard card ask together) shares it and its outcome, an error included. Later reads, reads
 * after a publish (forget) and reads with a recovery key start their own, so no answer is older
 * than the window.
 */
export function createBookingPublicationStatusRead({
  repository,
  readinessProvider,
  now = Date.now,
}: {
  repository: Pick<BookingPublicationReviewReadPort, "getPublicationReview">;
  readinessProvider: BookingPublicationReadinessProvider;
  now?: () => number;
}): BookingPublicationStatusRead {
  const running = new Map<
    string,
    {
      organizationId: string;
      propertyId: string;
      startedAt: number;
      read: Promise<BookingPublicationStatus>;
    }
  >();
  const evaluate = async (input: StatusReadInput): Promise<BookingPublicationStatus> => {
    const review = await repository.getPublicationReview(input);
    if (!review || review.propertyId !== input.propertyId) return null;
    const scope = {
      organizationId: input.organizationId,
      propertyId: input.propertyId,
      actorUserId: input.actorUserId,
    };
    // Readiness failures must not hide an accepted operation or previous active revision.
    let readiness: ProductReadinessResult | ReadinessProviderFailure;
    try {
      readiness = await readinessProvider.getBookingReadiness(scope);
      if (readiness.propertyId !== input.propertyId || readiness.product !== "booking")
        throw new Error("Readiness scope mismatch");
    } catch {
      readiness = {
        outcome: "provider_failure",
        contractVersion: "onboarding-product-readiness.v1",
        propertyId: input.propertyId,
        product: "booking",
        status: "error",
        error: {
          kind: "system_error",
          errorSource: "provider",
          code: "readiness_unavailable",
          message: "Booking readiness is temporarily unavailable.",
          retryable: true,
        },
        evaluatedAt: new Date().toISOString(),
      };
    }
    return { review, readiness };
  };
  const read = (input: StatusReadInput) => {
    if (input.idempotencyKey) return evaluate(input);
    const key = JSON.stringify([input.actorUserId, input.organizationId, input.propertyId]);
    const shared = running.get(key);
    if (shared && now() - shared.startedAt <= STATUS_READ_JOIN_WINDOW_MS) return shared.read;
    const started = evaluate(input).finally(() => {
      if (running.get(key)?.read === started) running.delete(key);
    });
    running.set(key, {
      organizationId: input.organizationId,
      propertyId: input.propertyId,
      startedAt: now(),
      read: started,
    });
    return started;
  };
  return Object.assign(read, {
    forget({ organizationId, propertyId }: { organizationId: string; propertyId: string }) {
      for (const [key, entry] of running)
        if (entry.organizationId === organizationId && entry.propertyId === propertyId)
          running.delete(key);
    },
  });
}
const HASH_PATTERN = /^sha256:[0-9a-f]{64}$/;

export async function registerBookingPublicationRoutes(
  app: FastifyInstance,
  {
    propertyAccessRepository,
    repository,
    readinessProvider,
    statusReadinessProvider = readinessProvider,
    publicSiteServesPublications,
  }: BookingPublicationRoutesOptions,
): Promise<void> {
  const authorizedScopes = new WeakMap<FastifyRequest, AuthorizedPublicationScope>();
  app.addHook("onClose", async () => repository.close?.());
  const readStatus = repository.getPublicationReview
    ? createBookingPublicationStatusRead({
        repository: { getPublicationReview: repository.getPublicationReview.bind(repository) },
        readinessProvider: statusReadinessProvider,
      })
    : null;

  const authorize = async (request: FastifyRequest, reply: FastifyReply) => {
    const baseContext = enforceRoutePolicy(request, { permission: "booking.settings.manage" });
    const rawPropertyId = (request.params as Partial<PropertyParams>).propertyId;
    if (typeof rawPropertyId !== "string" || !UUID_PATTERN.test(rawPropertyId)) {
      await invalidRequest(reply, "The property ID is invalid.");
      return;
    }
    if (baseContext.selectedOrganization.kind !== "hotel_group") {
      throw new AuthorizationError("Booking publication requires a hotel-group organization.");
    }
    const propertyId = rawPropertyId.toLowerCase();
    try {
      await enforcePropertyRoutePolicy(
        request,
        {
          permission: "booking.settings.manage",
          property: {
            propertyId,
            targetResource: { product: "booking", resourceType: "booking_hotel" },
          },
        },
        propertyAccessRepository,
      );
    } catch (error) {
      if (error instanceof AuthorizationError) {
        await forbidden(reply);
        return;
      }
      throw error;
    }
    const resource = {
      product: "booking",
      resourceType: "booking_hotel",
      resourceId: propertyId,
    } as const;
    const context = enforceRoutePolicy(request, {
      permission: "booking.settings.manage",
      entitlement: { product: "booking", key: "booking-engine", resource },
      resource: { ...resource, allowedRelationships: ["owner", "operator"] },
    });
    authorizedScopes.set(request, { context, propertyId });
  };

  app.get<{ Params: PropertyParams }>(
    "/properties/:propertyId/publications/booking",
    { onRequest: authorize },
    async (request, reply) => {
      const scope = authorizedScopes.get(request);
      if (!scope) return forbidden(reply);
      if (!readStatus) return reply.status(503).send({ code: "publication_review_unavailable" });
      const idempotencyKey =
        request.headers["idempotency-key"] === undefined ? undefined : readIdempotencyKey(request);
      if (idempotencyKey === null) return invalidRequest(reply, "The recovery key is invalid.");
      const input = {
        organizationId: scope.context.selectedOrganization.organizationId,
        propertyId: scope.propertyId,
        actorUserId: scope.context.actor.internalUserId,
      };
      const status = await readStatus({
        ...input,
        ...(idempotencyKey ? { idempotencyKey } : {}),
      });
      if (!status) return reply.status(404).send({ code: "setup_scope_unavailable" });
      const { review, readiness } = status;
      return reply.header("Cache-Control", "no-store").send({
        contractVersion: "booking-publication-review.v1",
        ...review,
        ...(publicSiteServesPublications
          ? { publicSite: "serving" }
          : { publishedUrl: null, publicSite: "waiting_for_switch" }),
        readiness,
      });
    },
  );

  // VAY-2532 F: one publication's status, for the card and change_status of an AI app's publish:
  // pending, succeeded (live) or failed, whatever was published since.
  app.get<{ Params: PropertyParams & { operationId: string } }>(
    "/properties/:propertyId/publications/booking/operations/:operationId",
    { onRequest: authorize },
    async (request, reply) => {
      const scope = authorizedScopes.get(request);
      if (!scope) return forbidden(reply);
      const operationId = request.params.operationId;
      if (typeof operationId !== "string" || !UUID_PATTERN.test(operationId))
        return invalidRequest(reply, "The publication ID is invalid.");
      const operation = await repository.getPublicationStatus({
        organizationId: scope.context.selectedOrganization.organizationId,
        propertyId: scope.propertyId,
        operationId: operationId.toLowerCase(),
        actorUserId: scope.context.actor.internalUserId,
      });
      if (!operation || operation.propertyId !== scope.propertyId)
        return reply.status(404).send({ code: "publication_not_found" });
      return reply.header("Cache-Control", "no-store").send(operation);
    },
  );

  app.post<{ Params: PropertyParams; Body: unknown }>(
    "/properties/:propertyId/publications/booking",
    { onRequest: authorize },
    async (request, reply) => {
      const scope = authorizedScopes.get(request);
      if (!scope) return forbidden(reply);
      const body = parsePublicationRequest(request.body);
      if (!body) return invalidRequest(reply, "The publication request is invalid.");
      const idempotencyKey = readIdempotencyKey(request);
      if (!idempotencyKey) {
        return invalidRequest(
          reply,
          "Idempotency-Key must be provided exactly once and contain 1 to 200 characters.",
        );
      }

      const readiness = await readinessProvider.getBookingReadiness({
        organizationId: scope.context.selectedOrganization.organizationId,
        propertyId: scope.propertyId,
      });
      if (
        readiness.outcome !== "evaluated" ||
        readiness.product !== "booking" ||
        readiness.status !== "ready" ||
        readiness.propertyId !== scope.propertyId ||
        readiness.sourceManifestHash !== body.expectedSourceManifestHash ||
        readiness.readinessHash !== body.expectedReadinessHash
      ) {
        return reply.status(409).send({ code: "invalid_readiness_evidence" });
      }

      const result = await repository.requestPublication({
        organizationId: scope.context.selectedOrganization.organizationId,
        propertyId: scope.propertyId,
        actorUserId: scope.context.actor.internalUserId,
        idempotencyKey,
        expectedActiveContentRevisionId: body.expectedActiveContentRevisionId,
        readiness: readiness as ReadyBookingPublicationEvidence,
        audit: scope.context.audit,
      });
      if (result.ok) {
        // A status read already running began before this publication: later reads start fresh.
        readStatus?.forget({
          organizationId: scope.context.selectedOrganization.organizationId,
          propertyId: scope.propertyId,
        });
        return reply.status(202).send(result.operation);
      }
      return reply
        .status(result.error.code === "setup_scope_unavailable" ? 404 : 409)
        .send(result.error);
    },
  );
}

function parsePublicationRequest(value: unknown): PublicationRequestBody | null {
  if (!isRecord(value)) return null;
  const expectedRevision = value["expectedActiveContentRevisionId"];
  const sourceHash = value["expectedSourceManifestHash"];
  const readinessHash = value["expectedReadinessHash"];
  if (
    !(
      expectedRevision === null ||
      (typeof expectedRevision === "string" && UUID_PATTERN.test(expectedRevision))
    ) ||
    typeof sourceHash !== "string" ||
    !HASH_PATTERN.test(sourceHash) ||
    typeof readinessHash !== "string" ||
    !HASH_PATTERN.test(readinessHash)
  ) {
    return null;
  }
  return {
    expectedActiveContentRevisionId: expectedRevision?.toLowerCase() ?? null,
    expectedSourceManifestHash: sourceHash,
    expectedReadinessHash: readinessHash,
  };
}

function readIdempotencyKey(request: FastifyRequest): string | null {
  const occurrences = request.raw.rawHeaders.filter(
    (value, index) => index % 2 === 0 && value.toLowerCase() === "idempotency-key",
  ).length;
  const header = request.headers["idempotency-key"];
  if (occurrences !== 1 || typeof header !== "string") return null;
  const key = header.trim();
  return key.length > 0 && key.length <= 200 ? key : null;
}

function forbidden(reply: FastifyReply): FastifyReply {
  return reply.status(403).send({
    code: "forbidden",
    message: "Booking publication requires an entitled hotel-group property.",
  });
}

function invalidRequest(reply: FastifyReply, message: string): FastifyReply {
  return reply.status(400).send({ code: "invalid_request", message });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
