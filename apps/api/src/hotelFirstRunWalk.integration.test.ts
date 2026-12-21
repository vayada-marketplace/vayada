import { createHash, randomUUID } from "node:crypto";

import type { RequestContext } from "@vayada/backend-auth";
import { createPgPropertyAccessRepository } from "@vayada/backend-authorization";
import {
  FIRST_RUN_DEFAULT_FREE_CANCELLATION_DAYS,
  FIRST_RUN_GUEST_TERMS,
  createBookingDesignReadinessProvider,
  type FirstRunRoomInput,
} from "@vayada/domain-booking";
import {
  createHotelMediaResolutionPort,
  type ProductReadinessResult,
  type ReadinessProviderFailure,
} from "@vayada/domain-hotels";
import Fastify from "fastify";
import pg from "pg";
import { describe, expect, it, vi } from "vitest";

import { createPgBookingDesignCatalogEvidenceRepository } from "./domains/bookingDesignCatalogEvidenceRepository.js";
import { createPgBookingDesignRepository } from "./domains/bookingDesignRepository.js";
import { createBookingGuestChoicePublicationReader } from "./domains/bookingGuestChoicePublication.js";
import { createBookingGuestChoiceStore } from "./domains/bookingGuestChoiceStore.js";
import { createBookingGuestTermsStore } from "./domains/bookingGuestTermsStore.js";
import { createPgBookingGuestPolicyScopeAuthorizationPort } from "./domains/bookingGuestPolicyScopeAuthorization.js";
import { lockPmsInventoryMutationScope } from "./domains/pmsInventoryMutationLock.js";
import { lockPmsRoomFactsMutationScope } from "./domains/pmsRoomFactsMutationLock.js";
import { createBookingPublicationProductionRuntime } from "./domains/bookingPublicationProductionRuntime.js";
import {
  BOOKING_STATUS_CHECKS,
  createBookingStatusOwners,
  createBookingStatusReads,
} from "./domains/bookingStatusReads.js";
import { createBookingPublicationStatusRead } from "./routes/bookingPublication.js";
import { createPgFinancePaymentReadinessCommandRepository } from "./domains/financePaymentReadinessCommandRepository.js";
import { createPgFinancePaymentReadinessReadModel } from "./domains/financePaymentReadinessReadModel.js";
import { createFinanceSubscriptionService } from "./domains/financeSubscriptionService.js";
import { createPgFinanceSubscriptionStore } from "./domains/financeSubscriptionStore.js";
import { createPgHotelCatalogOperatingCalendarPropertyProfileEvidencePort } from "./domains/hotelCatalogOperatingCalendarPropertyProfileEvidence.js";
import {
  createDedicatedLockConnections,
  createHotelFirstRunRuntime,
  type HotelFirstRunRuntimeDependencies,
} from "./domains/hotelFirstRunRuntime.js";
import type { HotelFirstRunRequest } from "./domains/hotelFirstRunService.js";
import { createHotelFirstRunStateReads } from "./domains/hotelFirstRunStateReads.js";
import type { HotelFirstRunActor } from "./domains/hotelFirstRunSteps.js";
import { createPgHotelSetupChecklistRepository } from "./domains/hotelSetupChecklistRepository.js";
import {
  runFirstRunRooms,
  type FirstRunSetupRoomPorts,
} from "./hotelFirstRunSetupRoomTestSupport.js";
import { createHotelSetupChecklistService } from "./domains/hotelSetupChecklistService.js";
import { createPgHotelSetupTrackCommandRepository } from "./domains/hotelSetupTrackCommandRepository.js";
import { createPgPmsCalendarAutoOpenSettingsRepository } from "./domains/pmsCalendarAutoOpenSettingsRepository.js";
import { createPgPmsOperatingCalendarReadModel } from "./domains/pmsOperatingCalendarReadModel.js";
import { createPmsOperatingCalendarProductionRuntime } from "./domains/pmsOperatingCalendarProductionRuntime.js";
import { createPgPmsPhysicalRoomOperationalLabelRepository } from "./domains/pmsPhysicalRoomOperationalLabelRepository.js";
import { createPgPmsPhysicalRoomUnitReconcileRepository } from "./domains/pmsPhysicalRoomUnitReconcileRepository.js";
import { createPgPmsPricingCommandRepository } from "./domains/pmsPricingCommandRepository.js";
import { PMS_PRICING_CURRENCY_CHANGE_FAIL_CLOSED_GUARD } from "./domains/pmsPricingCurrencyCapabilities.js";
import { createPgPmsPricingReadModel } from "./domains/pmsPricingReadModel.js";
import { createTargetPmsRoomInventoryReadPort } from "./domains/pmsRoomInventoryReadModel.js";
import { createPmsRoomAmenityVocabularyValidationPort } from "./domains/pmsRoomAmenityVocabulary.js";
import { createPgPmsRoomFactsCommandRepository } from "./domains/pmsRoomFactsCommandRepository.js";
import { createPgPmsRoomFactsReadModel } from "./domains/pmsRoomFactsReadModel.js";
import { createPmsRoomFactsVocabularyValidationPort } from "./domains/pmsRoomFactsVocabulary.js";
import { createPgPmsRoomPublicationReadModel } from "./domains/pmsRoomPublicationReadModel.js";
import { createReplacementPricingCommands } from "./domains/replacementPricingCommands.js";
import { createReplacementPricingPublicationReader } from "./domains/replacementPricingPublicationReader.js";
import {
  refreshPmsOperatingCalendarRooms,
  type PmsOperatingCalendarRoomRefreshPorts,
} from "./domains/pmsOperatingCalendarRoomRefresh.js";
import { createHotelSetupOrdinaryLoginFixture } from "./hotelSetupOrdinaryLogin.fixture.js";
import { createPgHotelMediaResolutionPort } from "./platform/hotelMediaResolver.js";
import {
  createOrdinaryHotelSetupActivation,
  createOrdinaryHotelSetupProfileCommand,
  isHotelLive,
} from "./platform/hotelSetupProfileWriter.js";
import { createMcpSetupApp, type McpSetupParts } from "./ai/mcp/mcpSetupApp.fixture.js";
import type { PlatformMediaServingConfig } from "./platform/mediaServing.js";
import { installPostgresPoolRuntime } from "./platform/postgresRuntime.js";
import { createPgProductAuditSink } from "./platform/productAudit.js";
import {
  advancePublicProfileRevision,
  createPgSharedHotelSetupStatusRepository,
} from "./platform/sharedHotelSetupStatusReadModel.js";
import { createActiveBookingPublicationProfileRepository } from "./routes/activeBookingPublicationProfile.js";
import { createTargetPlatformAdminDashboardRepository } from "./routes/platform/admin/dashboard/bookingCompatible.js";
import { registerSharedHotelSetupStatusRoutes } from "./routes/sharedHotelSetupStatus.js";

const url = process.env["TEST_DATABASE_URL"];
const TIME_ZONE = "Asia/Colombo";
const serving: PlatformMediaServingConfig = {
  bucketName: "vayada-media-test",
  cdnBaseUrl: "https://cdn.example.test",
  cdnOriginHost: "vayada-media-test.s3.example.test",
  publicPathPrefix: "media",
  publicCacheControl: "public, max-age=31536000, immutable",
  privateDownloadTtlSeconds: 300,
  privateDownloadMaxTtlSeconds: 900,
};
/** All Booking Admin's four-step setup sends (VAY-2451); it makes its room type itself (`setupRoom`). */
const request: HotelFirstRunRequest = { guestPayment: "pay_at_property" };

function blockerCodes(readiness: ProductReadinessResult | ReadinessProviderFailure): string[] {
  if (readiness.outcome !== "evaluated") return [`provider_failure:${readiness.error.code}`];
  return readiness.groups
    .flatMap((group) =>
      group.steps.flatMap((step) =>
        step.entities.flatMap((entity) =>
          entity.blockers.map((blocker) => `${group.groupId}:${blocker.code}`),
        ),
      ),
    )
    .sort();
}

/** An approved public hotel photo, written straight to the tables (as the 0482 backfill test does). */
async function insertPublicPhoto(client: pg.Client, propertyId: string) {
  const mediaId = randomUUID();
  const checksum = createHash("sha256").update(`${mediaId}:original_safe`).digest("hex");
  const path = `media/${mediaId}/original_safe/sha256-${checksum}.webp`;
  await client.query("BEGIN");
  try {
    await client.query("SET LOCAL session_replication_role = replica");
    await client.query(
      `INSERT INTO platform.media_objects (
         id, bucket, storage_key, storage_kind, visibility, purpose, property_id,
         resource_product, resource_type, resource_id, lifecycle_status, content_type,
         width_px, height_px, size_bytes, checksum_sha256, public_approved
       ) VALUES ($1, 'vayada-media-test', $2, 'vayada_managed', 'public', 'property.hero_image', $3::uuid,
         'hotel_catalog', 'property', $3::text, 'active', 'image/webp', 1200, 800, 900, $4, TRUE)`,
      [mediaId, `public/${path}`, propertyId, checksum],
    );
    await client.query(
      `INSERT INTO platform.media_variants (
         media_object_id, variant_name, visibility, storage_key, content_type,
         width_px, height_px, size_bytes, checksum_sha256, public_cdn_url
       ) VALUES ($1, 'original_safe', 'public', $2, 'image/webp', 1200, 800, 900, $3, $4)`,
      [mediaId, `public/${path}`, checksum, `https://cdn.example.test/${path}`],
    );
    await client.query(
      `INSERT INTO hotel_catalog.property_media
         (property_id, media_type, url, sort_order, source_system, public_approved,
          platform_media_object_id)
       VALUES ($1, 'hero_image', $2, 0, 'platform', TRUE, $3)`,
      [propertyId, `https://cdn.example.test/${path}`, mediaId],
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

/**
 * VAY-2247 wave 1: a brand-new self-serve hotel, created in Sri Lanka with only its basics, goes through the
 * server's first run with the real owner commands on the production-shaped API login. Every default lands as
 * real data, a second run writes nothing, a run without the taxes tick stops before pricing and resumes, and
 * two runs at once for the same hotel are refused. Calendar auto-open (on by default) has no setup error,
 * because every room has a confirmed name (1.10). What still blocks publishing is exactly what the later
 * wave 1 PRs (1.3/1.4/1.5) relax: photos, amenities review, the hotel description and activation.
 */
describe.skipIf(!url)(
  "hotel first run on the real database (VAY-2247)",
  { timeout: 300_000 },
  () => {
    async function hotel(place = { countryCode: "LK", city: "Galle", timezone: TIME_ZONE }) {
      const endpoint = new URL(url!);
      if (
        !["127.0.0.1", "localhost"].includes(endpoint.hostname) ||
        !/(^|[_-])test([_-]|$)/i.test(endpoint.pathname.slice(1))
      )
        throw new Error("Local test DB required");
      const admin = new pg.Client({ connectionString: url });
      await admin.connect();
      const login = await createHotelSetupOrdinaryLoginFixture(admin, url!);
      const cs = login.connectionString;
      const closers: (() => Promise<unknown>)[] = [];
      const closing = <T extends { close(): Promise<unknown> }>(value: T): T => {
        closers.push(() => value.close());
        return value;
      };
      const pool = new pg.Pool({ connectionString: cs, max: 8 });
      closers.push(() => pool.end());
      const suffix = randomUUID().replaceAll("-", "").slice(0, 12);
      const [organizationId, owner, membershipId] = [randomUUID(), randomUUID(), randomUUID()];
      const now = () => new Date().toISOString();

      await admin.query("INSERT INTO identity.users(id,email,status) VALUES($1,$2,'active')", [
        owner,
        `owner-${suffix}@example.test`,
      ]);
      await admin.query(
        "INSERT INTO identity.organizations(id,kind,name,slug,status) VALUES($1,'hotel_group','First run hotels',$2,'active')",
        [organizationId, `first-run-${suffix}`],
      );
      await admin.query(
        `INSERT INTO identity.organization_memberships
         (id,organization_id,user_id,status,role_key,access_origin,property_access_mode)
       VALUES($1,$2,$3,'active','hotel_owner','agency','all')`,
        [membershipId, organizationId, owner],
      );
      await closing(
        createPgHotelSetupTrackCommandRepository({ connectionString: cs }),
      ).updateTracks({
        organizationId,
        actorUserId: owner,
        idempotencyKey: `tracks-${suffix}`,
        selectedTracks: ["hotel_operations"],
        expectedRevision: 0,
        audit: {
          requestId: `tracks-${suffix}`,
          correlationId: `tracks-${suffix}`,
          source: "web",
          receivedAt: now(),
        },
      });
      const profiles = createPgSharedHotelSetupStatusRepository({
        connectionString: cs,
        pool,
        hotelSetupOwnerCreation: true,
      });
      // "Your hotel": basics only, the city hidden, no photo, no description.
      const created = await profiles.createPropertyProfile({
        organizationId,
        idempotencyKey: `create-${suffix}`,
        correlationId: `create-${suffix}`,
        profile: {
          displayName: "First Run Beach Hotel",
          propertyType: "hotel",
          contacts: [
            {
              channelType: "email",
              value: "reception@first-run.example.test",
              purpose: "general",
              isPublic: true,
            },
            { channelType: "phone", value: "+94 91 222 3344", purpose: "general", isPublic: true },
          ],
          location: {
            countryCode: place.countryCode,
            city: place.city,
            streetAddress: "Lighthouse Street 12",
            postalCode: "",
            timezone: place.timezone,
            latitude: null,
            longitude: null,
            localityPublic: false,
            geoPublic: false,
            mapDisplayMode: "hidden",
          },
        },
        audit: { actorUserId: owner, requestId: `create-${suffix}`, receivedAt: now() },
      });
      const propertyId = created.propertyId;

      // The API's runtimes, composed like server.ts.
      const mediaAdapter = createPgHotelMediaResolutionPort({ connectionString: cs, serving });
      closers.push(async () => mediaAdapter.close?.());
      const mediaResolver = createHotelMediaResolutionPort(mediaAdapter);
      const roomFacts = closing(createPgPmsRoomFactsReadModel({ connectionString: cs }));
      const pricingRead = closing(createPgPmsPricingReadModel({ connectionString: cs }));
      const designRepository = closing(createPgBookingDesignRepository({ connectionString: cs }));
      const catalogEvidence = closing(
        createPgBookingDesignCatalogEvidenceRepository({ connectionString: cs, mediaResolver }),
      );
      const profileEvidence = closing(
        createPgHotelCatalogOperatingCalendarPropertyProfileEvidencePort({ connectionString: cs }),
      );
      const operatingCalendar = closing(
        createPgPmsOperatingCalendarReadModel({
          connectionString: cs,
          propertyProfileEvidence: closing(
            createPgHotelCatalogOperatingCalendarPropertyProfileEvidencePort({
              connectionString: cs,
              readOnly: true,
            }),
          ),
          roomEvidence: { roomFacts, roomCapacity: roomFacts },
        }),
      );
      const calendar = createPmsOperatingCalendarProductionRuntime({
        enabled: true,
        connectionString: cs,
        confirmationSecret: "vay2247-first-run-confirmation-secret",
        authorizationPool: pool,
        propertyProfileEvidence: profileEvidence,
        roomEvidence: { roomFacts, roomCapacity: roomFacts },
        operatingCalendar,
      });
      if (!calendar?.routes.materializationPort) throw new Error("Calendar runtime is disabled");
      closers.push(() => calendar.close());
      const financeRead = closing(
        createPgFinancePaymentReadinessReadModel({
          connectionString: cs,
          pricingReadPort: pricingRead,
        }),
      );
      const statusReads = createBookingStatusReads(cs);
      closers.push(() => statusReads.end());
      // Runs inside a status check, before its connection goes back.
      const hooks: { statusRead?: (reads: pg.Pool) => Promise<void> } = {};
      const readErrors: Record<string, unknown>[] = [];
      const publication = createBookingPublicationProductionRuntime({
        connectionString: cs,
        bookingHostBase: "booking.example.test",
        mediaResolver,
        design: createBookingDesignReadinessProvider({
          design: designRepository,
          profile: catalogEvidence.profile,
          coverAssignment: catalogEvidence.coverAssignment,
          safeMedia: catalogEvidence.safeMedia,
        }),
        guestRules: createBookingGuestChoicePublicationReader(pool),
        rooms: closing(
          createPgPmsRoomPublicationReadModel({
            connectionString: cs,
            roomFacts,
            roomCapacity: roomFacts,
            amenityVocabulary: createPmsRoomAmenityVocabularyValidationPort(),
            mediaResolver,
          }),
        ),
        pricing: createReplacementPricingPublicationReader(pool),
        pricingCurrency: pricingRead,
        operatingCalendar,
        inventory: calendar.inventory,
        finance: financeRead,
        financeScope: financeRead,
        statusReads: {
          check: (run) =>
            statusReads.check(async (reads) => {
              const result = await run(reads);
              await hooks.statusRead?.(reads);
              return result;
            }),
          owners: (reads) =>
            createBookingStatusOwners(reads, { connectionString: cs, mediaServing: serving }),
        },
        warn: (fields) => {
          if ("errorCode" in fields) readErrors.push(fields);
        },
      });
      closers.push(() => publication.close());
      closers.push(async () => publication.routes.repository.close?.());
      const paymentCommands = closing(
        createPgFinancePaymentReadinessCommandRepository({
          connectionString: cs,
          max: 2,
          pricingReadPort: pricingRead,
        }),
      );
      const termsStore = createBookingGuestTermsStore(pool, (client) =>
        createPgBookingGuestPolicyScopeAuthorizationPort({ pool: client }),
      );
      const roomCommands = closing(
        createPgPmsRoomFactsCommandRepository({
          connectionString: cs,
          vocabularyValidator: createPmsRoomFactsVocabularyValidationPort(),
        }),
      );
      const units = closing(
        createPgPmsPhysicalRoomUnitReconcileRepository({ connectionString: cs }),
      );
      const labels = closing(
        createPgPmsPhysicalRoomOperationalLabelRepository({ connectionString: cs }),
      );
      const firstRun: HotelFirstRunRuntimeDependencies = {
        lockPool: createDedicatedLockConnections(cs),
        pricingPool: pool,
        profile: profiles,
        profileCommand: createOrdinaryHotelSetupProfileCommand(pool),
        activateProperty: createOrdinaryHotelSetupActivation(pool),
        launchSettings: { readDefaultLanguage: async () => "en" },
        pricingRead,
        currency: closing(
          createPgPmsPricingCommandRepository({
            connectionString: cs,
            pool,
            hotelSetupOrdinaryOwner: true,
            currencyChangeGuard: PMS_PRICING_CURRENCY_CHANGE_FAIL_CLOSED_GUARD,
          }),
        ),
        roomRead: roomFacts,
        paymentRead: financeRead,
        payments: {
          replacePaymentMethods: (command) =>
            paymentCommands.replacePaymentMethods({ command, currentPricing: null }),
        },
        calendarRead: operatingCalendar,
        preview: calendar.routes.impactPreviewPort,
        calendar: calendar.routes.commandPort,
        materialization: calendar.routes.materializationPort,
        guestRules: createBookingGuestChoiceStore(pool, (client) =>
          createPgBookingGuestPolicyScopeAuthorizationPort({ pool: client }),
        ),
        terms: {
          read: (scope) => termsStore.read(scope),
          save: async (scope, text, expected) => ({
            termsText: (await termsStore.save(scope, text, expected)).termsText ?? "",
          }),
        },
        designRead: designRepository,
        design: designRepository,
        plans: createFinanceSubscriptionService({
          store: createPgFinanceSubscriptionStore({ connectionString: cs, max: 2 }),
          roomInventory: createTargetPmsRoomInventoryReadPort({ connectionString: cs }),
          pricing: pricingRead,
          returnBaseUrls: { bookingAdmin: "https://admin.booking.example.test" },
        }),
        readiness: publication.routes.readinessProvider,
        lifecycle: { isLive: (id) => isHotelLive(pool, id) },
      };
      const createService = createHotelFirstRunRuntime({
        ...firstRun,
        stateReads: createHotelFirstRunStateReads(
          statusReads,
          publication.routes.statusReadinessProvider,
        ),
      });

      // The owner's signed-in session, carrying every resource link setup created for the hotel.
      const ownerLinks = (
        await admin.query(
          `SELECT product, resource_type AS "resourceType", resource_id AS "resourceId", relationship, status
         FROM identity.organization_resource_links
         WHERE organization_id=$1 AND resource_id=$2 AND status='active'`,
          [organizationId, propertyId],
        )
      ).rows as RequestContext["linkedResources"];
      const context = {
        actor: {
          internalUserId: owner,
          email: `owner-${suffix}@example.test`,
          status: "active",
          providerIdentity: {
            provider: "workos",
            providerUserId: `user-${suffix}`,
            sessionId: `session-${suffix}`,
          },
        },
        selectedOrganization: { organizationId, kind: "hotel_group", status: "active" },
        membership: {
          membershipId,
          roleKey: "hotel_owner",
          status: "active",
          permissions: [
            "hotel_catalog.setup.manage",
            "pms.rooms_rates.read",
            "pms.rooms_rates.manage",
            "pms.operations.manage",
            "pms.finance.read",
            "booking.settings.manage",
          ],
          workosRoleSlugs: [],
        },
        linkedResources: ownerLinks,
        entitlements: [{ product: "pms", key: "property-management", status: "active" }],
        locale: "en",
        currency: "EUR",
        audit: {
          requestId: `first-run-${suffix}`,
          correlationId: `first-run-${suffix}`,
          source: "web",
          receivedAt: now(),
        },
      } as unknown as RequestContext;
      const actor: HotelFirstRunActor = {
        organizationId,
        propertyId,
        userId: owner,
        requestId: `first-run-${suffix}`,
        correlationId: `first-run-${suffix}`,
        requestedAt: now(),
      };
      const close = async () => {
        for (const closer of closers.reverse()) await closer().catch(() => undefined);
        await admin.end();
      };
      return {
        admin,
        connectionString: cs,
        // The pricing commands' read, as the first run and the Rates page run it for the owner.
        pricing: () => createReplacementPricingCommands(pool, context),
        pool,
        propertyId,
        organizationId,
        actor,
        /** What the MCP setup walk mounts the API's routes on (VAY-2736). */
        mcpParts: {
          admin,
          connectionString: cs,
          pool,
          serving,
          mediaResolver,
          roomFacts,
          roomCommands,
          units,
          designRepository,
          publication,
          createService,
          owner,
          organizationId,
          propertyId,
        } satisfies McpSetupParts,
        service: () => createService(context),
        /** The first run's state through the reads POST keeps, which lock. */
        lockingState: () => createHotelFirstRunRuntime(firstRun)(context).read(actor),
        /** VAY-2451: a room type made the way the four-step setup makes it, under the first run's draft id. */
        setupRoom: (
          name: string,
          numberOfRooms: number,
          maxGuests: number,
          ...more: FirstRunRoomInput[]
        ) =>
          runFirstRunRooms(
            {
              roomRead: roomFacts,
              roomFacts: roomCommands,
              units,
              labels,
            } as unknown as FirstRunSetupRoomPorts,
            actor,
            [{ name, numberOfRooms, maxGuests, pricePerNight: "1" }, ...more],
          ),
        ports: {
          pricingRead,
          roomFacts,
          financeRead,
          termsStore,
          profiles,
          designRepository,
          operatingCalendar,
          // PMS Settings › Calendar's "Save calendar again", composed as in server.ts (VAY-2582).
          calendarRefresh: {
            pool,
            calendarRead: operatingCalendar,
            rooms: { roomFacts, roomCapacity: roomFacts },
            preview: calendar.routes.impactPreviewPort,
            calendar: calendar.routes.commandPort,
            materialization: calendar.routes.materializationPort,
          } as PmsOperatingCalendarRoomRefreshPorts,
        },
        email: `owner-${suffix}@example.test`,
        context,
        // "Publish booking page", and the refresh a save runs on a live page.
        publish: publication.refresh.bind(publication),
        readiness: () =>
          publication.routes.readinessProvider.getBookingReadiness({ organizationId, propertyId }),
        /** What the dashboard's booking page status reads (VAY-2662). */
        status: () =>
          publication.routes.statusReadinessProvider.getBookingReadiness({
            organizationId,
            propertyId,
          }),
        repository: publication.routes.repository,
        statusReadinessProvider: publication.routes.statusReadinessProvider,
        readErrors,
        hooks,
        close,
      };
    }

    /** The owner's own price (18,500.00 a night) in Prices, replacing the placeholder: draft, declaration, publish. */
    const saveRealPrices = async (h: Awaited<ReturnType<typeof hotel>>) => {
      const pricing = h.pricing();
      const current = (await pricing.read(h.propertyId))!;
      const draftId = randomUUID();
      const draft = { draftId, baseRevision: current.revision };
      const prepared = await pricing.prepare(
        h.propertyId,
        {
          currency: current.currency,
          rooms: current.rooms.map((room) => ({
            ...JSON.parse(
              JSON.stringify(room).replace('"amountMinor":"10000"', '"amountMinor":"1850000"'),
            ),
            revision: current.revision + 1,
          })),
        },
        draft,
      );
      await pricing.saveDraft(h.propertyId, {
        draftId,
        expectedDraftRevision: 0,
        baseRevision: current.revision,
        ...prepared,
      });
      const review = (await pricing.reviewCharges(h.propertyId, draftId))!;
      const charges = await pricing.confirmCharges(h.propertyId, {
        draftId,
        expectedDraftRevision: review.revision,
        claimedFingerprint: review.fingerprint,
        declaration: review.declaration,
        declaredVia: "save_prices",
        requestId: randomUUID(),
      });
      const snapshot = {
        ...review.snapshot,
        ownerReferences: { ...review.snapshot.ownerReferences, charges: charges.id },
      };
      const saved = await pricing.saveDraft(h.propertyId, {
        draftId,
        expectedDraftRevision: review.revision,
        baseRevision: current.revision,
        sources: review.sources,
        ...(review.effectiveSources ? { effectiveSources: review.effectiveSources } : {}),
        snapshot,
      });
      await pricing.publish(h.propertyId, {
        requestId: randomUUID(),
        expectedRevision: current.revision,
        sources: review.sources,
        ...(review.effectiveSources ? { effectiveSources: review.effectiveSources } : {}),
        snapshot,
        draft: { id: draftId, revision: saved },
      });
    };

    it("saves every default a new hotel needs, then a second run writes nothing", async () => {
      const h = await hotel();
      try {
        // The four-step setup made its room type before Finish setup (VAY-2451).
        expect(await h.setupRoom("Garden Suite", 3, 2)).toMatchObject({ ok: true, wrote: true });
        const result = await h.service().run(h.actor, request);
        expect(result, JSON.stringify(result)).toMatchObject({
          ok: true,
          ran: ["currency", "payments", "pricing", "calendar", "guest_rules", "plan"],
        });
        if (!result.ok) return;
        expect(result.state.nextStep).toBeNull();
        expect(new Set(result.state.steps.map((step) => step.state))).toEqual(new Set(["done"]));
        // The go-live list's light read agrees, without the booking readiness (VAY-2247 incident).
        expect(await h.service().readSetupProgress(h.actor)).toEqual({
          guestPayment: true,
          live: false,
        });
        // It takes no locks either: it answers while a pricing save holds the owner locks.
        let timer: NodeJS.Timeout | undefined;
        await h.admin.query("BEGIN");
        try {
          await lockPmsInventoryMutationScope(h.admin, h.propertyId);
          await h.admin.query("SELECT 1 FROM identity.organizations WHERE id=$1 FOR UPDATE", [
            h.organizationId,
          ]);
          const late = new Promise<never>((_resolve, reject) => {
            timer = setTimeout(
              () => reject(new Error("the light read waited on the pricing locks")),
              3_000,
            );
          });
          expect(await Promise.race([h.service().readSetupProgress(h.actor), late])).toEqual({
            guestPayment: true,
            live: false,
          });
        } finally {
          clearTimeout(timer);
          await h.admin.query("ROLLBACK");
        }

        // Sri Lanka → LKR; rooms named Room 1–3; pay at the hotel; the default terms; Grand Classic; the city shown.
        const scope = { organizationId: h.organizationId, propertyId: h.propertyId };
        const {
          pricingRead,
          roomFacts,
          financeRead,
          termsStore,
          profiles,
          designRepository,
          operatingCalendar,
        } = h.ports;
        expect(await pricingRead.getPropertyPricingCurrency(h.propertyId)).toMatchObject({
          currency: "LKR",
        });
        const [room] = await roomFacts.listRoomTypeFacts(h.propertyId);
        expect(room?.facts.occupancy).toEqual({ maxGuests: 2, maxAdults: 2, maxChildren: 1 });
        const units = await roomFacts.listPhysicalRoomUnitIdentities(
          h.propertyId,
          room!.roomTypeId,
        );
        expect(
          units.map((unit) => `${unit.operationalLabel}:${unit.operationalLabelStatus}`).sort(),
        ).toEqual(["Room 1:verified", "Room 2:verified", "Room 3:verified"]);
        const payments = await financeRead.getPaymentReadiness(scope);
        expect(
          payments?.methods.filter((method) => method.selected).map((method) => method.method),
        ).toEqual(["pay_at_property"]);
        expect(
          await operatingCalendar.getCurrentOperatingCalendarConfiguration(h.propertyId),
        ).toBeTruthy();
        expect((await termsStore.read({ ...scope, actorUserId: h.actor.userId })).termsText).toBe(
          FIRST_RUN_GUEST_TERMS,
        );
        expect(JSON.stringify(await designRepository.getCurrentDesign(scope))).toContain(
          "grand-classic",
        );
        expect((await profiles.getPropertyProfile(scope))?.profile.location.localityPublic).toBe(
          true,
        );
        // Auto-open is on by default (VAY-2066) but waits until every room has a confirmed name:
        // the auto-named rooms let it keep the calendar open 12 months ahead from the first day.
        const autoOpen = createPgPmsCalendarAutoOpenSettingsRepository({ connectionString: url! });
        try {
          expect(await autoOpen.findContext(h.propertyId)).toMatchObject({
            setting: { revision: 0, enabled: true, mode: "rolling", rollingMonths: 12 },
            setupError: null,
          });
        } finally {
          await autoOpen.close();
        }

        // Only the placeholder price keeps the page from going live: the owner sets the real price in
        // Prices (the four-step tests below). Photos, a description and an amenities review are optional.
        expect(blockerCodes(await h.readiness())).toEqual([
          expect.stringMatching(/:pricing_rates_placeholder$/),
        ]);
        const property = (
          await h.admin.query(
            `SELECT property.lifecycle_status AS lifecycle, property.profile_status AS profile,
                    slug.slug, count(audit.id)::int AS activations
             FROM hotel_catalog.properties property
             LEFT JOIN hotel_catalog.property_slugs slug ON slug.property_id = property.id
               AND slug.purpose = 'canonical' AND slug.status = 'active'
             LEFT JOIN platform.product_audit_events audit ON audit.property_id = property.id
               AND audit.action = 'hotel_catalog.property.lifecycle.auto_activate'
             WHERE property.id = $1 GROUP BY property.id, slug.slug`,
            [h.propertyId],
          )
        ).rows[0];
        // The address was reserved at creation from the name; the hotel went live once, with an audit row.
        expect(property).toMatchObject({
          lifecycle: "active",
          profile: "complete",
          // The name, or the name and the hotel's id when another test hotel took it first.
          slug: expect.stringMatching(/^first-run-beach-hotel(-[a-z0-9]+)?$/),
          activations: 1,
        });

        // A second run finds everything in place (active, but not live yet: no page, no Channex).
        const again = await h.service().run(h.actor, request);
        expect(again).toMatchObject({ ok: true, ran: [] });
      } finally {
        await h.close();
      }
    });

    it("a hotel-detail save reaches the live page, also right after another save (VAY-2344)", async () => {
      const h = await hotel();
      const closers: Array<() => Promise<unknown>> = [];
      try {
        expect(await h.setupRoom("Garden Suite", 3, 2)).toMatchObject({ ok: true, wrote: true });
        expect(await h.service().run(h.actor, request)).toMatchObject({ ok: true });
        // The owner's own price replaces the placeholder, so the page can be published.
        await saveRealPrices(h);
        const scope = { organizationId: h.organizationId, propertyId: h.propertyId };
        const audit = (name: string) => ({
          requestId: `${name}-${h.propertyId}`,
          correlationId: `${name}-${h.propertyId}`,
          source: "web",
        });
        const refresh = (name: string, onlyIfLive?: boolean) =>
          h.publish({
            ...scope,
            actorUserId: h.actor.userId,
            idempotencyKey: `${name}-${h.propertyId}`,
            audit: audit(name),
            ...(onlyIfLive ? { onlyIfLive } : {}),
          });
        expect(await refresh("publish")).toMatchObject({ status: "succeeded" });
        const { slug } = (
          await h.admin.query<{ slug: string }>(
            `SELECT slug FROM hotel_catalog.property_slugs
             WHERE property_id = $1 AND purpose = 'canonical' AND status = 'active'`,
            [h.propertyId],
          )
        ).rows[0]!;
        const guests = createActiveBookingPublicationProfileRepository({
          connectionString: h.connectionString,
          pool: h.pool,
        });
        const page = () => guests.findProfileBySlug(slug);
        expect(await page()).toMatchObject({ hotel: { location: { city: "Galle" } } });

        // Booking Admin › Location saves through the hotel-setup route, composed as in production:
        // no target-mode refresher, only the publication refresh. Before, the page kept "Galle".
        const api = Fastify({ logger: false });
        closers.push(() => api.close());
        let requests = 0;
        api.decorateRequest("authContext", null);
        api.addHook("onRequest", async (incoming) => {
          requests += 1;
          incoming.authContext = {
            ...h.context,
            audit: { ...h.context.audit, requestId: `location-${requests}-${h.propertyId}` },
          } as RequestContext;
        });
        const propertyAccess = createPgPropertyAccessRepository({ connectionString: url!, max: 1 });
        closers.push(async () => propertyAccess.close?.());
        await api.register(registerSharedHotelSetupStatusRoutes, {
          prefix: "/api/hotel-setup",
          repository: createPgSharedHotelSetupStatusRepository({
            connectionString: h.connectionString,
          }),
          trackCommandRepository: createPgHotelSetupTrackCommandRepository({
            connectionString: h.connectionString,
          }),
          propertyAccessRepository: propertyAccess,
          profileCommand: createOrdinaryHotelSetupProfileCommand(h.pool),
          bookingPublicationRefresh: { refresh: h.publish },
        });
        const current = (await h.ports.profiles.getPropertyProfile(scope))!;
        const saved = await api.inject({
          method: "PUT",
          url: `/api/hotel-setup/properties/${h.propertyId}/profile`,
          headers: { "idempotency-key": `location-${h.propertyId}` },
          payload: {
            expectedProfileRevision: current.profileRevision,
            patch: { location: { city: "Ahangama", streetAddress: "Welhengoda Road" } },
          },
        });
        expect(saved.statusCode, saved.body).toBe(200);
        await vi.waitFor(
          async () =>
            expect(await page()).toMatchObject({ hotel: { location: { city: "Ahangama" } } }),
          { timeout: 20_000, interval: 250 },
        );
        // VAY-2582: the street and city kept the time zone, so the calendar and the page stay valid.
        expect(blockerCodes(await h.readiness())).toEqual([]);
        // The published hotel is live: the first run writes nothing to it, and the dashboard's go-live
        // list never offers Finish setup...
        expect(await h.service().readSetupProgress(h.actor)).toEqual({
          guestPayment: true,
          live: true,
        });
        expect(await h.service().run(h.actor, request)).toMatchObject({
          ok: false,
          code: "hotel_already_live",
          ran: [],
        });
        // ...and its time zone and country move only when confirmed (Aether, 2026-11-21).
        const placed = (await h.ports.profiles.getPropertyProfile(scope))!;
        const moved = await api.inject({
          method: "PUT",
          url: `/api/hotel-setup/properties/${h.propertyId}/profile`,
          headers: { "idempotency-key": `move-${h.propertyId}` },
          payload: {
            expectedProfileRevision: placed.profileRevision,
            patch: {
              location: {
                city: "Sheffield",
                streetAddress: "London Road",
                countryCode: "GB",
                timezone: "Europe/London",
              },
            },
          },
        });
        expect(moved.statusCode, moved.body).toBe(409);
        expect(moved.json()).toMatchObject({
          code: "location_change_needs_confirmation",
          changes: {
            timezone: { from: placed.profile.location.timezone, to: "Europe/London" },
            countryCode: { from: placed.profile.location.countryCode, to: "GB" },
          },
        });
        expect((await h.ports.profiles.getPropertyProfile(scope))?.profileRevision).toBe(
          placed.profileRevision,
        );
        expect(blockerCodes(await h.readiness())).toEqual([]);

        // VAY-2582: the owner confirms a time zone move. Its calendar falls behind and the page can't
        // sell...
        const payMethods = async () =>
          (await h.ports.financeRead.getPaymentReadiness(scope))?.methods
            .filter((method) => method.selected)
            .map((method) => method.method);
        const paidBefore = await payMethods();
        const zone = await api.inject({
          method: "PUT",
          url: `/api/hotel-setup/properties/${h.propertyId}/profile`,
          headers: { "idempotency-key": `zone-${h.propertyId}` },
          payload: {
            expectedProfileRevision: placed.profileRevision,
            patch: { location: { timezone: "Asia/Kolkata" } },
            confirmLocationChange: true,
          },
        });
        expect(zone.statusCode, zone.body).toBe(200);
        expect(blockerCodes(await h.readiness())).toContainEqual(
          expect.stringMatching(/operating_calendar_source_stale$/),
        );
        const refresher = {
          organizationId: h.organizationId,
          propertyId: h.propertyId,
          userId: h.actor.userId,
          requestId: `calendar-refresh-${h.propertyId}`,
          correlationId: null,
        };
        // ...a room change or the hourly repair never takes a new time zone...
        expect(await refreshPmsOperatingCalendarRooms(h.ports.calendarRefresh, refresher)).toEqual({
          outcome: "not_room_change",
          reason: "property_profile_revision_conflict",
        });
        // ..."Save calendar again" does, with the hotel's own calendar settings: the page sells again,
        // and how guests pay is untouched (the first run switched on pay at property for Aether).
        expect(
          await refreshPmsOperatingCalendarRooms(h.ports.calendarRefresh, refresher, {
            acceptTimeZone: true,
          }),
        ).toMatchObject({ outcome: "refreshed", savedCalendar: true });
        expect(
          (await h.ports.operatingCalendar.getCurrentOperatingCalendarConfiguration(h.propertyId))
            ?.configuration.sourceInputs.propertyTimeZone,
        ).toBe("Asia/Kolkata");
        expect(blockerCodes(await h.readiness())).toEqual([]);
        expect(await payMethods()).toEqual(paidBefore);

        // Two saves a moment apart (General saves the profile, then the settings): the second
        // refresh meets the first one's publication, waits for it and still lands.
        await h.admin.query(
          `UPDATE booking.booking_settings SET hero_subtext = 'Surf, then jungle', updated_at = now()
           WHERE property_id = $1`,
          [h.propertyId],
        );
        expect(blockerCodes(await h.readiness())).toEqual([]);
        const both = await Promise.all([refresh("profile", true), refresh("settings", true)]);
        expect(both.map((operation) => operation?.status)).not.toContain(undefined);
        expect(await page()).toMatchObject({
          hotel: { location: { city: "Ahangama" }, branding: { heroSubtext: "Surf, then jungle" } },
        });
      } finally {
        for (const close of closers.reverse()) await close().catch(() => undefined);
        await h.close();
      }
    });

    describe("the four-step setup (VAY-2451)", () => {
      const fourStep = request;
      /** The dashboards' go-live list, read on the ordinary login like the API does. */
      const goLive = (h: Awaited<ReturnType<typeof hotel>>) =>
        createHotelSetupChecklistService({
          firstRun: h.service(),
          ...createPgHotelSetupChecklistRepository(h.pool),
          onlineCardsOffered: false,
        }).readGoLive(h.actor);
      const pricingHead = async (h: Awaited<ReturnType<typeof hotel>>) =>
        (
          await h.admin.query<{ request_id: string }>(
            `SELECT revision.request_id FROM pms.pricing_v2_heads head
             JOIN pms.pricing_v2_revisions revision
               ON revision.property_id = head.property_id AND revision.revision = head.revision
             WHERE head.property_id = $1`,
            [h.propertyId],
          )
        ).rows[0]?.request_id ?? null;

      it("prices the room type the setup made with the placeholder, declared by the first run", async () => {
        const h = await hotel();
        try {
          expect(await h.setupRoom("Pool Villa", 2, 4)).toMatchObject({ ok: true, wrote: true });
          const result = await h.service().run(h.actor, fourStep);
          expect(result, JSON.stringify(result)).toMatchObject({
            ok: true,
            ran: ["currency", "payments", "pricing", "calendar", "guest_rules", "plan"],
          });
          if (!result.ok) return;
          expect(new Set(result.state.steps.map((step) => step.state))).toEqual(new Set(["done"]));

          // 100 a night in the hotel's currency (LKR, two decimals), sized to the villa's own guests.
          const prices = await h.pricing().read(h.propertyId);
          expect(prices?.currency).toBe("LKR");
          expect(prices?.rooms).toHaveLength(1);
          expect(JSON.stringify(prices?.rooms[0])).toContain('"amountMinor":"10000"');
          expect(prices?.rooms[0]?.capacity).toEqual({ total: 4, adults: 4, children: 3 });
          // The publish carries the placeholder marker, and the audit says the first run declared the taxes.
          expect(await pricingHead(h)).toMatch(/^first-run:v1:pricing_placeholder_publish:/);
          const declared = await h.admin.query(
            `SELECT audit_metadata FROM platform.product_audit_events
             WHERE property_id = $1 AND action = 'pricing.v2.charges.confirmed'`,
            [h.propertyId],
          );
          expect(declared.rows).toEqual([
            { audit_metadata: { declaredVia: "first_run_placeholder" } },
          ]);
          // Commission, as nobody picked a plan; the hotel is live (its page is not published yet).
          const plan = await h.admin.query(
            `SELECT plan_key FROM finance.billing_entitlements
             WHERE property_id = $1 AND product = 'booking' AND entitlement_key = 'direct-booking-finance'`,
            [h.propertyId],
          );
          expect(plan.rows.map((row) => row.plan_key)).toEqual(["commission"]);
          const lifecycle = await h.admin.query(
            "SELECT lifecycle_status FROM hotel_catalog.properties WHERE id = $1",
            [h.propertyId],
          );
          expect(lifecycle.rows[0]?.lifecycle_status).toBe("active");

          // A second run leaves the placeholder alone.
          expect(await h.service().run(h.actor, fourStep)).toMatchObject({
            ok: true,
            ran: [],
          });

          // The placeholder is the one thing keeping the page from going live...
          expect(blockerCodes(await h.readiness())).toEqual([
            expect.stringMatching(/:pricing_rates_placeholder$/),
          ]);
          // ...and the go-live list says so: rates wait on real prices. The room is in; its missing photo
          // is only suggested.
          expect(await goLive(h)).toMatchObject({
            phase: "go_live",
            setup: { done: 4, total: 4, next: null },
            canPublish: false,
            roomPhotosMissing: true,
            placeholderPrices: true,
            firstRoomType: { name: "Pool Villa", rooms: 2, maxGuests: 4, photos: 0, priced: true },
          });
          // ...until the owner saves real prices, the way the Prices page does.
          await saveRealPrices(h);
          expect(await pricingHead(h)).not.toMatch(/^first-run:/);
          expect(blockerCodes(await h.readiness())).toEqual([]);
          const after = await goLive(h);
          expect(after?.placeholderPrices).toBe(false);
          expect(after?.items.find((item) => item.id === "rates")?.state).toBe("done");
          // Publish is offered without a room photo, as readiness has no blocker left.
          expect(after?.items.find((item) => item.id === "room_types")?.state).toBe("done");
          expect(after?.canPublish).toBe(true);
        } finally {
          await h.close();
        }
      });

      it("finishes without a room: no price and no calendar until the hotel has a room type", async () => {
        const h = await hotel();
        try {
          const result = await h.service().run(h.actor, fourStep);
          expect(result, JSON.stringify(result)).toMatchObject({
            ok: true,
            ran: ["currency", "payments", "guest_rules", "plan"],
          });
          if (!result.ok) return;
          expect(result.state.steps.map((step) => `${step.id}:${step.state}`)).toEqual([
            "currency:done",
            "rooms:todo",
            "payments:done",
            "pricing:todo",
            "calendar:todo",
            "guest_rules:done",
            "plan:done",
          ]);
          expect(await pricingHead(h)).toBeNull();
          expect(
            await h.ports.operatingCalendar.getCurrentOperatingCalendarConfiguration(h.propertyId),
          ).toBeNull();
          // Setup is done (how guests pay and the plan); the room is what the go-live list asks for.
          expect(await h.service().readSetupProgress(h.actor)).toEqual({
            guestPayment: true,
            live: false,
          });
          const checklist = await goLive(h);
          expect(checklist).toMatchObject({
            phase: "go_live",
            setup: { done: 4, total: 4, next: null },
            canPublish: false,
            firstRoomType: null,
            placeholderPrices: false,
          });
          expect(Object.fromEntries(checklist!.items.map((item) => [item.id, item.state]))).toEqual(
            {
              property_details: "done",
              room_types: "todo",
              rates: "todo",
              booking_rules: "default_in_use",
              property_photos: "todo",
              booking_published: "todo",
            },
          );
        } finally {
          await h.close();
        }
      });
    });

    // VAY-2729 (AI onboarding from an Airbnb link, VAY-2721): the AI app's hotel gets its rooms after
    // its first run, so the first run left the calendar for later; calendar_open opens it.
    it("opens a new hotel's calendar after its rooms, so its first prices leave nothing blocking the page (VAY-2729)", async () => {
      const h = await hotel();
      try {
        expect(await h.service().run(h.actor, request)).toMatchObject({
          ok: true,
          ran: ["currency", "payments", "guest_rules", "plan"],
        });
        // Not before the hotel has a room type.
        expect(await h.service().openCalendar(h.actor, null)).toEqual({
          ok: false,
          code: "room_type_required",
        });
        expect(await h.setupRoom("Pool Villa", 2, 4)).toMatchObject({ ok: true, wrote: true });
        // Only the calendar and the price are left.
        expect(blockerCodes(await h.readiness())).toEqual([
          "booking.calendar:operating_calendar_missing",
          "booking.pricing:pricing_not_published",
        ]);

        // An AI request whose limits don't allow changing this hotel writes nothing.
        for (const narrowing of [
          { access: "read" as const, propertyIds: [h.propertyId] },
          { access: "change" as const, propertyIds: [randomUUID()] },
        ]) {
          expect(await h.service().openCalendar(h.actor, narrowing)).toEqual({
            ok: false,
            code: "setup_scope_unavailable",
          });
        }
        expect(
          await h.ports.operatingCalendar.getCurrentOperatingCalendarConfiguration(h.propertyId),
        ).toBeNull();

        expect(
          await h
            .service()
            .openCalendar(h.actor, { access: "change", propertyIds: [h.propertyId] }),
        ).toEqual({ ok: true, opened: true });
        expect(
          await h.ports.operatingCalendar.getCurrentOperatingCalendarConfiguration(h.propertyId),
        ).not.toBeNull();
        // Once more: the calendar it has stays as it is.
        expect(await h.service().openCalendar(h.actor, null)).toEqual({ ok: true, opened: false });
        expect(blockerCodes(await h.readiness())).toEqual([
          "booking.pricing:pricing_not_published",
        ]);

        // The first price (prices_set_initial), and nothing blocks the page any more.
        const pricing = h.pricing();
        const basis = await pricing.firstPricesBasis(h.propertyId);
        expect(basis.rooms).toEqual([expect.objectContaining({ state: "none" })]);
        await pricing.firstPrices(h.propertyId, {
          requestId: randomUUID(),
          expectedRevision: basis.revision,
          roomTypeId: basis.rooms[0]!.roomTypeId,
          pricePerNight: "18500",
          freeCancellationDays: FIRST_RUN_DEFAULT_FREE_CANCELLATION_DAYS,
        });
        expect(blockerCodes(await h.readiness())).toEqual([]);
      } finally {
        await h.close();
      }
    });

    // VAY-2736: run 1 with a real AI app stopped because no tool told it the new room type's id. Here
    // an AI app sets a hotel up over /mcp alone, and may only send ids an earlier tool answered.
    it("an AI app sets a new hotel up and publishes it with only the ids its tools answer (VAY-2736)", async () => {
      const h = await hotel({ countryCode: "ID", city: "Canggu", timezone: "Asia/Makassar" });
      const mcp = await createMcpSetupApp(h.mcpParts).catch(async (error: unknown) => {
        await h.close();
        throw error;
      });
      try {
        // What the connect page does before the AI app starts.
        expect(await h.service().run(h.actor, request)).toMatchObject({ ok: true });

        const properties = await mcp.read("properties_list", {});
        expect(mcp.seen.has(h.propertyId)).toBe(true);
        expect(JSON.stringify(properties)).toContain("First Run Beach Hotel");
        const propertyId = h.propertyId;
        expect(await mcp.read("setup_status_get", { propertyId })).toMatchObject({
          checked: true,
          ready: false,
          live: false,
          photosChecked: true,
          warnings: [{ code: "hotel_photos_missing" }],
        });

        await mcp.change("listing_source_set", {
          propertyId,
          listingUrl: `https://www.airbnb.com/rooms/${Date.now()}`,
        });
        await mcp.change("property_presentation_set", {
          propertyId,
          shortDescription:
            "A small beach hotel in Canggu with garden rooms, slow breakfasts and a quiet pool.",
          amenities: { reviewed: true, keys: ["wifi", "swimming_pool"] },
        });
        const photo = (name: string) => `https://a0.muscache.com/im/pictures/${name}.jpg`;
        await mcp.change("property_photos_import", {
          propertyId,
          urls: [photo("cover"), photo("pool")],
          coverUrl: photo("cover"),
        });

        await mcp.change("room_type_create", {
          propertyId,
          draftRoomId: "ai-pool-villa",
          facts: {
            name: "Pool Villa",
            description: "A villa with a private terrace and garden views.",
            category: "villa",
            occupancy: { maxGuests: 4, maxAdults: 4, maxChildren: 2 },
            beds: [{ type: "king", quantity: 2 }],
            bedrooms: 2,
            bathrooms: 2,
            bathroomType: "private",
            size: { value: 90, unit: "sqm" },
          },
        });
        // Right after it was added, before it has a room, a price or a confirmed room name.
        const roomTypes = await mcp.read("room_types_list", { propertyId });
        expect(roomTypes).toEqual({
          propertyId,
          items: [{ roomTypeId: expect.any(String), name: "Pool Villa", roomCount: 0 }],
        });
        const { roomTypeId } = (roomTypes.items as { roomTypeId: string }[])[0]!;
        await mcp.change("room_count_set", { propertyId, roomTypeId, targetActiveUnitCount: 1 });
        expect(await mcp.read("room_types_list", { propertyId })).toMatchObject({
          items: [{ roomTypeId, roomCount: 1 }],
        });
        // rooms_list can't stand in for it: the new room's name is not confirmed yet.
        expect(await mcp.read("rooms_list", { propertyId })).toMatchObject({ items: [] });
        // The walk itself refuses an id no tool answered.
        await expect(
          mcp.call("room_count_set", {
            propertyId,
            roomTypeId: randomUUID(),
            targetActiveUnitCount: 1,
          }),
        ).rejects.toThrow(/no tool answered the id/);
        await mcp.change("room_amenities_set", { propertyId, roomTypeId, amenities: ["wifi"] });
        // VAY-2742: the hotel has photos by now, this room type none yet.
        expect(await mcp.read("setup_status_get", { propertyId })).toMatchObject({
          photosChecked: true,
          warnings: [
            {
              code: "room_photos_missing",
              message: 'The room type "Pool Villa" has no photos for guests yet.',
              roomTypeId,
            },
          ],
        });
        await mcp.change("room_photos_import", { propertyId, roomTypeId, urls: [photo("room")] });
        await mcp.change("booking_design_set", {
          propertyId,
          primaryColor: "#2D6A4F",
          fontPairing: "modern-minimalist",
        });
        await mcp.change("calendar_open", { propertyId });

        // No price yet: said in words, and not logged as something that broke.
        const window = { propertyId, from: "2027-03-01", to: "2027-03-07" };
        const noPrices = await mcp.call("pricing_get", window);
        expect(noPrices).toMatchObject({
          isError: true,
          content: [{ text: "This property has no published prices yet." }],
        });
        expect(mcp.log.rows.at(-1)).toMatchObject({ action: "pricing_get", outcome: "invalid" });

        const price = { propertyId, roomTypeId, pricePerNight: "1500000", freeCancellationDays: 7 };
        const asked = await mcp.call("prices_set_initial", price);
        const confirmAmount = /"([^"]+ IDR)"/.exec(
          JSON.stringify(asked.content).replaceAll("\\", ""),
        )?.[1];
        expect(confirmAmount, JSON.stringify(asked)).toBeDefined();
        await mcp.change("prices_set_initial", { ...price, confirmAmount });
        expect(await mcp.read("pricing_get", window)).toMatchObject({ rooms: [{ roomTypeId }] });

        expect(await mcp.read("setup_status_get", { propertyId })).toMatchObject({
          ready: true,
          missing: [],
          photosChecked: true,
          warnings: [],
        });
        const published = await mcp.change("booking_page_publish", { propertyId });
        const status = () =>
          mcp.read("change_status", { pendingActionId: published.pendingActionId });
        expect(await status()).toMatchObject({ publication: { state: "publishing" } });
        // The background worker's next round (the API runs it every few seconds).
        await h.mcpParts.publication.projector.projectPending({ propertyId });
        expect(await status()).toMatchObject({ publication: { state: "live" } });
        expect(await mcp.read("setup_status_get", { propertyId })).toMatchObject({ live: true });
        // Every setup tool an AI app is offered was used, so a new one can't skip this walk.
        expect(mcp.unusedSetupTools()).toEqual(["room_type_update"]);
      } finally {
        await mcp.close();
        await h.close();
      }
    });

    it("keeps a hotel with only its basics being set up on old-setup saves until it has a description and a photo", async () => {
      const h = await hotel();
      try {
        const state = async () =>
          (
            await h.admin.query(
              `SELECT property.lifecycle_status AS lifecycle, property.profile_status AS profile,
                      count(audit.id)::int AS activations
               FROM hotel_catalog.properties property
               LEFT JOIN platform.product_audit_events audit ON audit.property_id = property.id
                 AND audit.action = 'hotel_catalog.property.lifecycle.auto_activate'
               WHERE property.id = $1 GROUP BY property.id`,
              [h.propertyId],
            )
          ).rows[0];
        const dashboard = createTargetPlatformAdminDashboardRepository({
          connectionString: url!,
          pool: {
            query: (text: string, values?: readonly unknown[]) =>
              h.admin.query(text, values as unknown[]),
            end: async () => undefined,
          } as never,
        });
        const label = async () =>
          (await dashboard.listGrowthProperties({ excludeTestData: false })).find(
            (property) => property.id === h.propertyId,
          )?.status;

        // Its profile is complete, but it isn't live: operators don't count it as live, and the
        // owner is told what makes it live.
        expect(await state()).toEqual({
          lifecycle: "provisioning",
          profile: "complete",
          activations: 0,
        });
        expect(await label()).toBe("demo");
        expect(blockerCodes(await h.readiness())).toContain(
          "booking.hotel_profile:hotel_setup_content_missing",
        );

        // An old-setup save or a finished photo upload doesn't make it live on the basics alone,
        // nor with only a description.
        await advancePublicProfileRevision(h.pool, h.propertyId);
        expect(await state()).toMatchObject({ lifecycle: "provisioning", activations: 0 });
        await h.admin.query(
          `INSERT INTO hotel_catalog.property_profiles (property_id, locale, short_description)
           VALUES ($1, 'en', 'A calm hotel by the lighthouse.')
           ON CONFLICT (property_id, locale) DO UPDATE SET short_description = EXCLUDED.short_description`,
          [h.propertyId],
        );
        await advancePublicProfileRevision(h.pool, h.propertyId);
        expect(await state()).toMatchObject({ lifecycle: "provisioning", activations: 0 });
        expect(await label()).toBe("demo");

        // With a description and an approved photo, the next save makes it live, as before VAY-2247.
        await insertPublicPhoto(h.admin, h.propertyId);
        await advancePublicProfileRevision(h.pool, h.propertyId);
        expect(await state()).toEqual({ lifecycle: "active", profile: "complete", activations: 1 });
        expect(await label()).toBe("live");
      } finally {
        await h.close();
      }
    });

    it("a burst of dashboard loads on production pool sizes finishes without starving the pools (VAY-2247 incident)", async () => {
      // As server.ts does: every pool goes through the API's pool runtime (a shared pool of 8 per
      // connection string; one connection for a pool with connection options).
      const OriginalPool = pg.Pool;
      const runtime = installPostgresPoolRuntime(pg);
      let h: Awaited<ReturnType<typeof hotel>> | undefined;
      try {
        h = await hotel();
        const { actor, pool } = h;
        const status = async () => {
          const result = await h!.status();
          // A check that ran out of connections answers this instead of failing.
          if (result.outcome !== "evaluated") throw new Error(`status: ${result.outcome}`);
        };
        expect((await h.service().run(actor, request)).ok).toBe(true);
        const checklist = createHotelSetupChecklistService({
          firstRun: h.service(),
          ...createPgHotelSetupChecklistRepository(pool),
          onlineCardsOffered: false,
        });
        // Each maximum on its own, so a later busier sample can't hide an earlier stall.
        const peak = { waitingRequests: 0, stalledPools: 0, totalConnections: 0 };
        const sampler = setInterval(() => {
          const now = runtime.snapshot();
          peak.waitingRequests = Math.max(peak.waitingRequests, now.waitingRequests);
          peak.stalledPools = Math.max(peak.stalledPools, now.stalledPools);
          peak.totalConnections = Math.max(peak.totalConnections, now.totalConnections);
        }, 10);
        // What one Booking Admin dashboard load fires at once: the go-live list, the booking page status
        // (the booking readiness) and the dashboard's other reads on the shared pool.
        const load = () => [
          checklist.readGoLive(actor),
          status(),
          ...Array.from({ length: 8 }, () => pool.query("SELECT pg_sleep(0.02)")),
        ];
        const started = Date.now();
        // Three at once, as at 10:17:58 (the two apps and a reload): three checklist reads in parallel.
        const results = await Promise.allSettled([...load(), ...load(), ...load()]);
        const tookMs = Date.now() - started;
        clearInterval(sampler);
        const failures = results.flatMap((result) =>
          result.status === "rejected" ? [String(result.reason)] : [],
        );
        expect(failures).toEqual([]);
        expect(tookMs, JSON.stringify(peak)).toBeLessThan(10_000);
        expect(peak.stalledPools, JSON.stringify(peak)).toBe(0);
        // Every go-live list came back with setup finished (how guests pay and the plan saved).
        for (const [index, result] of results.entries())
          if (index % 10 === 0)
            expect(result).toMatchObject({
              status: "fulfilled",
              value: { contractVersion: "hotel-setup-checklist.v2", setup: { next: null } },
            });
      } finally {
        await h?.close();
        await runtime.close();
        Object.defineProperty(pg, "Pool", {
          configurable: true,
          writable: true,
          value: OriginalPool,
        });
      }
    });

    it("a pricing read and the booking readiness that wait on each other give up within seconds; a sign-in still lands (VAY-2247 incident)", async () => {
      const h = await hotel();
      try {
        expect(await h.setupRoom("Garden Suite", 3, 2)).toMatchObject({ ok: true, wrote: true });
        expect((await h.service().run(h.actor, request)).ok).toBe(true);
        const settled = (work: Promise<unknown>) =>
          work.then(
            () => "done",
            (error: unknown) => (error as { code?: string }).code ?? String(error),
          );
        let pricing: Promise<string> | undefined;
        let signIn: Promise<string> | undefined;
        let calendar: Promise<string> | undefined;
        let waited = 0;
        // The readiness's profile check: its transaction holds the property row while it awaits a
        // calendar read on another connection.
        await h.admin.query("BEGIN");
        try {
          await h.admin.query("SELECT 1 FROM hotel_catalog.properties WHERE id=$1 FOR SHARE", [
            h.propertyId,
          ]);
          // The pricing read takes the inventory lock, the organization row and the room-facts lock,
          // then waits for the property row.
          pricing = settled(h.pricing().read(h.propertyId));
          const lockWaits = async () =>
            Number(
              (
                await h.admin.query(
                  "SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND datname = current_database()",
                )
              ).rows[0].n,
            );
          for (let attempt = 0; attempt < 60 && (await lockWaits()) < 1; attempt += 1)
            await new Promise((resolve) => setTimeout(resolve, 50));
          expect(await lockWaits()).toBeGreaterThan(0);
          const started = Date.now();
          // The readiness's calendar read needs the room-facts lock the pricing read holds: the cycle.
          calendar = settled(
            h.ports.operatingCalendar.getCurrentOperatingCalendarConfiguration(h.propertyId),
          );
          // A sign-in meanwhile writes its audit row, which references the locked organization row.
          signIn = settled(
            createPgProductAuditSink({ connectionString: h.connectionString }).record({
              action: "auth.login",
              authFlow: "login",
              actorUserId: h.actor.userId,
              organizationId: h.organizationId,
              surface: "booking-admin",
              workosSessionId: `session-cycle-${h.propertyId}`,
              requestId: `cycle-${h.propertyId}`,
              occurredAt: new Date().toISOString(),
            }),
          );
          // Like the readiness, end the transaction only once the calendar read is back.
          await calendar;
          waited = Date.now() - started;
        } finally {
          await h.admin.query("COMMIT");
        }
        // The pricing read gave up on its lock (55P03) after 5 s; then the calendar read and the
        // sign-in went through. Before the fix all three waited forever.
        expect(await pricing).toBe("55P03");
        expect(await calendar).toBe("done");
        expect(await signIn).toBe("done");
        expect(waited).toBeLessThan(8_000);
      } finally {
        await h.close();
      }
    });

    describe("the booking page status without locks (VAY-2662)", () => {
      type Readiness = Awaited<ReturnType<Awaited<ReturnType<typeof hotel>>["status"]>>;
      /** Everything but when it was asked: the hashes publishing checks are part of it. */
      const evidence = ({ evaluatedAt: _evaluatedAt, ...result }: Readiness) => result;
      const ready = async (h: Awaited<ReturnType<typeof hotel>>) => {
        expect(await h.setupRoom("Garden Suite", 3, 2)).toMatchObject({ ok: true, wrote: true });
        expect((await h.service().run(h.actor, request)).ok).toBe(true);
        await saveRealPrices(h);
      };

      /** The locks a booking, a price save and a room change hold, until `other` ends its transaction. */
      const holdLocks = async (other: pg.Client, h: Awaited<ReturnType<typeof hotel>>) => {
        await other.query("BEGIN");
        await lockPmsInventoryMutationScope(other, h.propertyId);
        await lockPmsRoomFactsMutationScope(other, h.propertyId);
        await other.query(
          "SELECT pg_advisory_xact_lock(hashtext('booking.guest_policy'), hashtext($1::uuid::text))",
          [h.propertyId],
        );
        for (const [table, column, id] of [
          ["identity.organizations", "id", h.organizationId],
          ["hotel_catalog.properties", "id", h.propertyId],
          ["pms.room_types", "property_id", h.propertyId],
          ["finance.payment_settings", "property_id", h.propertyId],
        ])
          await other.query(`SELECT 1 FROM ${table} WHERE ${column}=$1 FOR UPDATE`, [id]);
      };

      it("says what the locking read says, hashes included", async () => {
        const h = await hotel();
        try {
          const same = async () => {
            const locked = evidence(await h.readiness());
            expect(locked.outcome).toBe("evaluated");
            expect(evidence(await h.status())).toEqual(locked);
            return JSON.stringify(locked);
          };
          // Nothing set up, the placeholder price, the hotel's own prices, then outdated ones.
          expect(await same()).toContain("pricing_not_published");
          expect(await h.setupRoom("Garden Suite", 3, 2)).toMatchObject({ ok: true, wrote: true });
          expect((await h.service().run(h.actor, request)).ok).toBe(true);
          expect(await same()).toContain("pricing_rates_placeholder");
          await saveRealPrices(h);
          expect(await same()).toContain('"status":"ready"');
          await h.admin.query(
            "UPDATE finance.payment_settings SET payment_methods_revision = payment_methods_revision + 1 WHERE property_id=$1",
            [h.propertyId],
          );
          expect(await same()).toContain("pricing_payments_changed");
          expect(h.readErrors).toEqual([]);
        } finally {
          await h.close();
        }
      });

      it("waits for no lock a booking, a price save or a room change holds, and takes none", async () => {
        const h = await hotel();
        const other = new pg.Client({ connectionString: url });
        await other.connect();
        try {
          await ready(h);
          const before = evidence(await h.status());
          expect(before).toMatchObject({ outcome: "evaluated", status: "ready" });

          await holdLocks(other, h);

          // What the check's own transaction holds once it has read everything.
          let held: unknown[] = [];
          let second: Readiness | undefined;
          h.hooks.statusRead = async () => {
            h.hooks.statusRead = undefined;
            held = (
              await h.admin.query(
                `SELECT DISTINCT lock.locktype, lock.mode
                 FROM pg_locks lock JOIN pg_stat_activity activity USING (pid)
                 WHERE activity.application_name = 'vayada-booking-status'
                   AND activity.datname = current_database()
                   AND lock.locktype <> 'virtualxid'`,
              )
            ).rows;
            // Another check of the same hotel, start to end, while the first one is still open: the
            // two that stopped each other in production.
            second = await h.status();
          };
          const first = await h.status();
          expect(evidence(first)).toEqual(before);
          expect(evidence(second!)).toEqual(before);
          // Plain reads only: no advisory lock, no FOR UPDATE or FOR SHARE (RowShareLock), no write.
          expect(held).toEqual([{ locktype: "relation", mode: "AccessShareLock" }]);
          expect(h.readErrors).toEqual([]);

          // The same moment for the locking read: it waits until the other session is done.
          const locking = h.readiness();
          await vi.waitFor(
            async () =>
              expect(
                (
                  await h.admin.query(
                    "SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND datname = current_database()",
                  )
                ).rows[0].n,
              ).toBeGreaterThan(0),
            4_000,
          );
          await other.query("COMMIT");
          expect(await locking).toMatchObject({ propertyId: h.propertyId });
        } finally {
          await other.end();
          await h.close();
        }
      });

      it("GET /first-run says what the locking reads say, at every setup step (VAY-2687)", async () => {
        const h = await hotel();
        try {
          const same = async () => {
            const locked = await h.lockingState();
            expect(await h.service().read(h.actor)).toEqual(locked);
            return locked.steps.map((step) => `${step.id}:${step.state}`).join(" ");
          };
          const states = [await same()];
          expect(await h.setupRoom("Garden Suite", 3, 2)).toMatchObject({ ok: true, wrote: true });
          states.push(await same());
          expect((await h.service().run(h.actor, request)).ok).toBe(true);
          states.push(await same());
          // Outdated prices, which only the readiness check knows.
          await h.admin.query(
            "UPDATE finance.payment_settings SET payment_methods_revision = payment_methods_revision + 1 WHERE property_id=$1",
            [h.propertyId],
          );
          states.push(await same());
          // A second room type, which the calendar doesn't cover yet.
          expect(
            await h.setupRoom("Garden Suite", 3, 2, {
              name: "Pool Villa",
              numberOfRooms: 1,
              maxGuests: 4,
              pricePerNight: "1",
            }),
          ).toMatchObject({ ok: true, wrote: true });
          states.push(await same());
          // Five different states, so the comparison never compared one thing with itself.
          expect(new Set(states).size, states.join("\n")).toBe(5);
        } finally {
          await h.close();
        }
      });

      it("GET /first-run waits for no lock, also when two ask at once (VAY-2687)", async () => {
        const h = await hotel();
        const other = new pg.Client({ connectionString: url });
        await other.connect();
        try {
          await ready(h);
          const before = await h.service().read(h.actor);
          await holdLocks(other, h);
          const state = () => h.service().read(h.actor);
          expect(await Promise.all([state(), state()])).toEqual([before, before]);
          // The reads the first run keeps wait here until PostgreSQL ends them (lock_timeout).
          await expect(h.lockingState()).rejects.toMatchObject({ code: "55P03" });
        } finally {
          await other.end();
          await h.close();
        }
      });

      it("never writes: the whole status read works on a login that can only read", async () => {
        // As server.ts does: the pool runtime also survives the connections ended below.
        const OriginalPool = pg.Pool;
        const runtime = installPostgresPoolRuntime(pg);
        let h: Awaited<ReturnType<typeof hotel>> | undefined;
        try {
          h = await hotel();
          const { admin, propertyId, organizationId, actor } = h;
          await ready(h);
          const before = evidence(await h.status());

          // Even where the login may write, a check's own connection refuses it.
          h.hooks.statusRead = async (reads) => {
            await expect(
              reads.query("UPDATE hotel_catalog.properties SET id = id WHERE id=$1", [propertyId]),
            ).rejects.toMatchObject({ code: "25006" });
          };
          expect(evidence(await h.status())).toEqual(before);
          h.hooks.statusRead = undefined;

          // From here every transaction of the API's login is read-only, on new connections.
          const login = decodeURIComponent(new URL(h.connectionString).username);
          await admin.query(`ALTER ROLE "${login}" SET default_transaction_read_only = on`);
          await admin.query(
            "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename = $1",
            [login],
          );
          const write = () =>
            h!.pool
              .query("UPDATE hotel_catalog.properties SET id = id WHERE id=$1", [propertyId])
              .then(
                () => "written",
                (error: { code?: string }) => error.code,
              );
          await vi.waitFor(async () => expect(await write()).toBe("25006"), 10_000);

          const read = createBookingPublicationStatusRead({
            repository: {
              getPublicationReview: h.repository.getPublicationReview.bind(h.repository),
            },
            readinessProvider: h.statusReadinessProvider,
          });
          const answer = await read({ propertyId, organizationId, actorUserId: actor.userId });
          expect(answer?.review).toMatchObject({ propertyId });
          expect(evidence(answer!.readiness as Readiness)).toEqual(before);
          expect(h.readErrors).toEqual([]);
          // The locking read can't run there at all: PostgreSQL refuses its row locks. The log says why.
          expect(await h.readiness()).toMatchObject({ outcome: "provider_failure" });
          expect(h.readErrors).toEqual([
            { port: "pms", propertyId, errorCode: "25006", reason: expect.any(String) },
          ]);
        } finally {
          await h?.close();
          await runtime.close();
          Object.defineProperty(pg, "Pool", {
            configurable: true,
            writable: true,
            value: OriginalPool,
          });
        }
      });

      it("uses one connection for a whole check", async () => {
        const h = await hotel();
        try {
          await ready(h);
          const before = evidence(await h.status());
          let inside = 0;
          let connections = 0;
          let bothInside!: () => void;
          const opened = new Promise<void>((resolve) => (bothInside = resolve));
          // Both checks stay open until the second one has read everything too.
          h.hooks.statusRead = async () => {
            inside += 1;
            if (inside === BOOKING_STATUS_CHECKS) {
              const { rows } = await h.admin.query(
                "SELECT count(*)::int AS n FROM pg_stat_activity WHERE application_name = 'vayada-booking-status' AND datname = current_database()",
              );
              connections = rows[0].n;
              bothInside();
            }
            await opened;
          };
          const together = await Promise.all([h.status(), h.status()]);
          for (const result of together) expect(evidence(result)).toEqual(before);
          expect(connections).toBe(BOOKING_STATUS_CHECKS);
        } finally {
          await h.close();
        }
      });
    });

    it("refuses a second run for the same hotel while one is running", async () => {
      const h = await hotel();
      try {
        const [first, second] = await Promise.all([
          h.service().run(h.actor, request),
          h.service().run(h.actor, request),
        ]);
        const codes = [first, second].map((result) => (result.ok ? "ok" : result.code)).sort();
        expect(codes).toEqual(["first_run_in_progress", "ok"]);
      } finally {
        await h.close();
      }
    });
  },
);
