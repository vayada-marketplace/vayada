// VAY-2736: the API as an AI app reaches it, for the walk that sets a new hotel up over /mcp on a
// real database (hotelFirstRunWalk.integration.test.ts): the real sign-in gate's options, AI
// connection, change runtime, setup routes and stores, wired as in server.ts. Only the token check,
// the photo download and the photo files are stand-ins.
import { randomUUID } from "node:crypto";

import { createFakeVerifier, createPgIdentityRepository } from "@vayada/backend-auth";
import {
  createAuthorizationResolver,
  createPgEntitlementRepository,
  createPgPropertyAccessRepository,
  createPgRolePermissionRepository,
} from "@vayada/backend-authorization";
import type { HotelMediaResolutionPort } from "@vayada/domain-hotels";
import pg from "pg";

import { buildApp } from "../../app.js";
import type { createBookingPublicationProductionRuntime } from "../../domains/bookingPublicationProductionRuntime.js";
import type { createPgBookingDesignRepository } from "../../domains/bookingDesignRepository.js";
import { createPgHotelCatalogStep1Repository } from "../../domains/hotelCatalogStep1Repository.js";
import type { createHotelFirstRunRuntime } from "../../domains/hotelFirstRunRuntime.js";
import { createPgHotelSetupTrackCommandRepository } from "../../domains/hotelSetupTrackCommandRepository.js";
import { createTargetPmsOperationsReadRepository } from "../../domains/pmsOperationsReadModel.js";
import type { createPgPmsPhysicalRoomUnitReconcileRepository } from "../../domains/pmsPhysicalRoomUnitReconcileRepository.js";
import { createPmsRoomAmenityVocabularyValidationPort } from "../../domains/pmsRoomAmenityVocabulary.js";
import type { createPgPmsRoomFactsCommandRepository } from "../../domains/pmsRoomFactsCommandRepository.js";
import type { createPgPmsRoomFactsReadModel } from "../../domains/pmsRoomFactsReadModel.js";
import { createPgPmsRoomPublicationCommandRepository } from "../../domains/pmsRoomPublicationCommandRepository.js";
import { createPgPmsRoomPublicationReadModel } from "../../domains/pmsRoomPublicationReadModel.js";
import { createPgS3PropertyMediaCommandRepository } from "../../domains/propertyMediaCommandRepository.js";
import { createPgPropertyListingSourceRepository } from "../../domains/propertyListingSource.js";
import { createReplacementPricingCommands } from "../../domains/replacementPricingCommands.js";
import { insertPublicPhoto, insertStagedPhoto } from "../../hotelSetupPhotos.fixture.js";
import type { PlatformMediaServingConfig } from "../../platform/mediaServing.js";
import { projectPropertyPublicProfile } from "../../platform/propertyPublicProfileProjection.js";
import { createPgSharedHotelSetupStatusRepository } from "../../platform/sharedHotelSetupStatusReadModel.js";
import { memoryAiActionLog } from "../actionLog/memoryActionLog.fixtures.js";
import { CHANGE_ACTIONS } from "../actions/registry.js";
import { createAiChangesRuntime } from "../changes/runtime.js";
import { testLimits } from "../limits/limits.fixtures.js";
import { createPgAiConnectionStore } from "./connections.js";

export type McpSetupParts = {
  admin: pg.Client;
  connectionString: string;
  pool: pg.Pool;
  serving: PlatformMediaServingConfig;
  mediaResolver: HotelMediaResolutionPort;
  roomFacts: ReturnType<typeof createPgPmsRoomFactsReadModel>;
  roomCommands: ReturnType<typeof createPgPmsRoomFactsCommandRepository>;
  units: ReturnType<typeof createPgPmsPhysicalRoomUnitReconcileRepository>;
  designRepository: ReturnType<typeof createPgBookingDesignRepository>;
  publication: ReturnType<typeof createBookingPublicationProductionRuntime>;
  createService: ReturnType<typeof createHotelFirstRunRuntime>;
  owner: string;
  organizationId: string;
  propertyId: string;
};

type ToolResult = {
  isError?: boolean;
  content: { type: string; text: string }[];
  structuredContent?: Record<string, unknown>;
};

const CLIENT = "https://claude.ai/oauth/mcp-oauth-client-metadata";
const UUIDS = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

export async function createMcpSetupApp(parts: McpSetupParts) {
  const { admin, connectionString, pool, owner, organizationId, propertyId } = parts;
  const workosUserId = `wk-user-${owner}`;
  // What sign-up through WorkOS leaves, and the hotel's PMS.
  await admin.query("UPDATE identity.organizations SET workos_org_id = $2 WHERE id = $1", [
    organizationId,
    `wk-org-${organizationId}`,
  ]);
  await admin.query(
    `INSERT INTO identity.external_identities (user_id, provider, provider_user_id)
     VALUES ($1, 'workos', $2)`,
    [owner, workosUserId],
  );
  await admin.query(
    `INSERT INTO identity.product_entitlements (organization_id, product, entitlement_key, status)
     SELECT $1::uuid, 'pms', 'property-management', 'active'
      WHERE NOT EXISTS (SELECT 1 FROM identity.product_entitlements
                         WHERE organization_id = $1::uuid AND product = 'pms'
                           AND entitlement_key = 'property-management')`,
    [organizationId],
  );

  const auth = {
    verifier: createFakeVerifier(new Map()),
    repository: createPgIdentityRepository({ connectionString }),
    rolePermissionRepository: createPgRolePermissionRepository({ connectionString }),
    entitlementRepository: createPgEntitlementRepository({ connectionString }),
    propertyAccessRepository: createPgPropertyAccessRepository({ connectionString }),
  };
  const connections = createPgAiConnectionStore({ connectionString });
  const changes = createAiChangesRuntime({
    connectionString,
    identity: auth.repository,
    authorizationResolver: createAuthorizationResolver(
      auth.rolePermissionRepository,
      auth.entitlementRepository,
      auth.propertyAccessRepository,
    ),
    aiEnabled: async () => true,
    chats: () => undefined,
    connections,
    allowedOrigins: [],
    backgroundWorkersEnabled: false,
  });
  const listingPool = new pg.Pool({ connectionString, max: 2 });
  const amenityVocabulary = createPmsRoomAmenityVocabularyValidationPort();
  const roomPublication = createPgPmsRoomPublicationCommandRepository({
    connectionString,
    mediaResolver: parts.mediaResolver,
    amenityVocabulary,
  });
  const roomSnapshot = createPgPmsRoomPublicationReadModel({
    connectionString,
    roomFacts: parts.roomFacts,
    roomCapacity: parts.roomFacts,
    amenityVocabulary,
    mediaResolver: parts.mediaResolver,
  });
  const mediaCommands = createPgS3PropertyMediaCommandRepository({
    connectionString,
    serving: parts.serving,
    syncReadModels: projectPropertyPublicProfile,
    publisher: { copyToPublic: async () => {}, deletePublic: async () => {} },
  });
  const step1 = createPgHotelCatalogStep1Repository({ connectionString });
  const operations = createTargetPmsOperationsReadRepository({ connectionString });
  const tracks = createPgHotelSetupTrackCommandRepository({ connectionString });
  const setupStatus = createPgSharedHotelSetupStatusRepository({ connectionString });
  const fetchImage = async () => ({
    ok: true as const,
    bytes: Buffer.from("photo"),
    contentType: "image/jpeg" as const,
  });
  const photo = async (insert: typeof insertStagedPhoto) => {
    const mediaObjectId = randomUUID();
    await insert(admin, mediaObjectId, { organizationId, propertyId, owner });
    return { ok: true as const, mediaObjectId };
  };

  const log = memoryAiActionLog();
  const publicationRoutes = parts.publication.routes;
  const app = buildApp({
    logger: false,
    auth,
    aiLimits: testLimits(),
    mcp: {
      resource: "http://localhost:8787/mcp",
      authorizationServer: "https://auth.example.test",
      perIpLimitPerMinute: 10_000,
      requestsPerMinute: 10_000,
      verify: async () => ({
        subject: owner,
        workosOrgId: null,
        consentId: `consent_${owner}`,
        clientId: CLIENT,
        expiresAt: 4_102_444_800,
      }),
      connections,
      actionLog: log,
      changes: {
        propose: changes.proposeChange,
        find: changes.find,
        changesState: async () => "on",
        pmsOrigin: "https://pms.example.test",
        undo: changes.undo,
        publication: (operation, publicationId) =>
          publicationRoutes.repository.getPublicationStatus({
            organizationId: operation.organizationId,
            propertyId: operation.propertyId,
            operationId: publicationId,
            actorUserId: operation.userId,
          }),
      },
    },
    sharedHotelSetupStatusRepository: setupStatus,
    hotelSetupTrackCommandRepository: tracks,
    pmsOperationsRepository: operations,
    propertyListingSource: createPgPropertyListingSourceRepository(listingPool),
    hotelCatalogStep1: {
      repository: step1,
      mediaCommands,
      photoImports: { fetchImage, createMedia: () => photo(insertStagedPhoto) },
    },
    hotelFirstRun: parts.createService,
    pmsRoomSetup: {
      facts: {
        commandPort: parts.roomCommands,
        factsReadPort: parts.roomFacts,
        bindingReadPort: parts.roomFacts,
        unitReadPort: parts.roomFacts,
        capacityReadPort: parts.roomFacts,
      },
      physicalUnits: { commandPort: parts.units },
    },
    pmsRoomPublication: {
      mediaCommandPort: roomPublication,
      amenitiesCommandPort: roomPublication,
      snapshotPort: roomSnapshot,
      photoImports: {
        fetchImage,
        createMedia: () => photo(insertPublicPhoto),
        mediaReadPort: roomPublication,
      },
    },
    replacementPricing: {
      commands: (context) => createReplacementPricingCommands(pool, context),
    },
    bookingDesign: {
      commandPort: parts.designRepository,
      readPort: parts.designRepository,
      propertyAccessRepository: auth.propertyAccessRepository,
    },
    bookingPublication: {
      ...publicationRoutes,
      propertyAccessRepository: auth.propertyAccessRepository,
      publicSiteServesPublications: true,
    },
  });
  changes.start(app);
  // The owner's Yes on the connect page.
  await connections.approve({ organizationId, userId: owner, workosUserId });

  const post = async (method: string, params: Record<string, unknown>) => {
    const response = await app.inject({
      method: "POST",
      url: "/mcp",
      headers: {
        host: "localhost:8787",
        authorization: "Bearer token",
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-11-25",
      },
      payload: { jsonrpc: "2.0", id: 1, method, params },
    });
    const body = response.json() as { result?: unknown };
    if (!body.result) throw new Error(`${method} ${response.statusCode}: ${response.body}`);
    return body.result;
  };
  const offered = ((await post("tools/list", {})) as { tools: { name: string }[] }).tools.map(
    (tool) => tool.name,
  );

  /** Every id a tool answered so far. */
  const seen = new Set<string>();
  const used = new Set<string>();
  const idsIn = (value: unknown) =>
    (JSON.stringify(value) ?? "").match(UUIDS)?.map((id) => id.toLowerCase()) ?? [];
  const call = async (name: string, args: Record<string, unknown>): Promise<ToolResult> => {
    if (!offered.includes(name)) throw new Error(`${name} is not offered to the AI app`);
    const unknown = idsIn(args).filter((id) => !seen.has(id));
    if (unknown.length > 0) {
      throw new Error(`${name}: no tool answered the id ${unknown.join(", ")} before`);
    }
    used.add(name);
    const result = (await post("tools/call", { name, arguments: args })) as ToolResult;
    for (const id of idsIn(result)) seen.add(id);
    return result;
  };
  const read = async (name: string, args: Record<string, unknown>) => {
    const result = await call(name, args);
    if (result.isError || !result.structuredContent) {
      throw new Error(`${name}: ${JSON.stringify(result.content)}`);
    }
    return result.structuredContent;
  };

  return {
    log,
    seen,
    call,
    read,
    /** A change, once it is done. */
    async change(name: string, args: Record<string, unknown>) {
      let answer = await read(name, args);
      const { pendingActionId } = answer as { pendingActionId: string };
      for (let tries = 0; answer.state === "running" && tries < 60; tries += 1) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        answer = await read("change_status", { pendingActionId });
      }
      if (answer.state !== "done") throw new Error(`${name}: ${JSON.stringify(answer)}`);
      return { pendingActionId };
    },
    /** The setup tools offered that nothing here called. */
    unusedSetupTools: () =>
      CHANGE_ACTIONS.filter((action) => action.setupOnly && offered.includes(action.name))
        .map((action) => action.name)
        .filter((name) => !used.has(name)),
    async close() {
      await app.close();
      await Promise.allSettled([
        connections.close(),
        listingPool.end(),
        ...[
          auth.repository,
          auth.rolePermissionRepository,
          auth.entitlementRepository,
          auth.propertyAccessRepository,
          roomPublication,
          roomSnapshot,
          mediaCommands,
          step1,
          operations,
          setupStatus,
          tracks,
        ].map((each) => (each as { close?(): Promise<unknown> }).close?.()),
      ]);
    },
  };
}
