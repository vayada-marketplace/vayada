import type { RequestContext } from "@vayada/backend-auth";
import Fastify, { type FastifyRequest } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import type { PmsCalendarDay } from "./domains/pmsOperationsReadModel.js";
import {
  registerPmsOperationsRoutes,
  type PmsOperationsReadRepository,
} from "./routes/pmsOperations.js";
import { agencyPropertyAccessRepository } from "./testAuthorization.js";

const propertyId = "88000000-0000-4000-8000-000000000001";
const roomTypeId = "88000000-0000-4000-8000-000000000002";
const organizationId = "88000000-0000-4000-8000-000000000003";
const auth = {
  actor: { internalUserId: "88000000-0000-4000-8000-000000000004", status: "active" },
  selectedOrganization: { organizationId, kind: "hotel_group", status: "active" },
  membership: {
    status: "active",
    roleKey: "hotel_owner",
    permissions: ["pms.calendar.read"],
  },
  entitlements: [
    {
      product: "pms",
      key: "property-management",
      status: "active",
      resource: { product: "pms", resourceType: "pms_property", resourceId: propertyId },
    },
  ],
  linkedResources: [
    {
      product: "hotel_catalog",
      resourceType: "property",
      resourceId: propertyId,
      relationship: "operator",
      status: "active",
    },
    {
      product: "pms",
      resourceType: "pms_property",
      resourceId: propertyId,
      relationship: "operator",
      status: "active",
    },
  ],
  audit: { requestId: "request-1", source: "api" },
} as RequestContext;

const day = (stayDate: string, counts: Partial<PmsCalendarDay> = {}): PmsCalendarDay => ({
  stayDate,
  roomTypeId,
  totalCount: 2,
  assignedCount: 0,
  occupiedCount: 0,
  blockedCount: 1,
  availableCount: 1,
  status: "open",
  blocks: [
    {
      blockId: "88000000-0000-4000-8000-000000000005",
      version: "room-block-v1",
      roomTypeId,
      roomId: null,
      startsOn: stayDate,
      endsOn: stayDate,
      blockedCount: 1,
      reason: "Held for Ms Example",
      status: "active",
      kind: "manual",
      sourceRoomTypeId: null,
      sourceRoomTypeName: null,
      sourceSummary: null,
      protected: false,
    },
  ] as PmsCalendarDay["blocks"],
  assignmentRefs: [],
  sourceFreshness: {} as PmsCalendarDay["sourceFreshness"],
  ...counts,
});

describe("PMS calendar read failures are logged (cal500)", () => {
  let app: ReturnType<typeof Fastify>;
  afterEach(async () => {
    await app?.close();
  });

  async function read(
    listCalendarDaysByPropertyId: PmsOperationsReadRepository["listCalendarDaysByPropertyId"],
  ) {
    let logs = "";
    app = Fastify({
      logger: { level: "info", stream: { write: (line: string) => (logs += line) } },
    });
    app.decorateRequest("authContext", null);
    app.addHook("onRequest", async (request: FastifyRequest) => {
      request.authContext = auth;
    });
    await app.register(registerPmsOperationsRoutes, {
      repository: { listCalendarDaysByPropertyId } as PmsOperationsReadRepository,
      propertyAccessRepository: agencyPropertyAccessRepository,
    });
    const response = await app.inject({
      method: "GET",
      url: `/properties/${propertyId}/calendar?from=2026-12-14&to=2026-12-16`,
    });
    const errors = logs
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter((line) => line.level === 50);
    return { response, errors, logs };
  }

  it("logs the first day whose counts don't add up, with counts only", async () => {
    const { response, errors, logs } = await read(async () => ({
      items: [
        day("2026-12-13"),
        day("2026-12-14", { occupiedCount: -1 }),
        day("2026-12-15", { occupiedCount: -1 }),
      ],
    }));

    expect(response.statusCode).toBe(500);
    expect(response.json()).toMatchObject({ code: "read_model_unavailable" });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({
      msg: "PMS calendar counts don't add up",
      propertyId,
      from: "2026-12-14",
      to: "2026-12-16",
      unbalancedDays: 2,
      day: {
        stayDate: "2026-12-14",
        roomTypeId,
        status: "open",
        totalCount: 2,
        assignedCount: 0,
        occupiedCount: -1,
        blockedCount: 1,
        availableCount: 1,
      },
    });
    expect(logs).not.toContain("Ms Example");
  });

  it("logs a failed read with its error, and keeps the error out of the answer", async () => {
    const { response, errors } = await read(async () => {
      throw new Error("relation pms.inventory_days is locked");
    });

    expect(response.statusCode).toBe(500);
    expect(JSON.stringify(response.json())).not.toContain("locked");
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({
      msg: "PMS calendar read failed",
      propertyId,
      from: "2026-12-14",
      to: "2026-12-16",
      err: { message: "relation pms.inventory_days is locked" },
    });
  });

  it("logs nothing when every day adds up", async () => {
    const { response, errors } = await read(async () => ({ items: [day("2026-12-14")] }));

    expect(response.statusCode).toBe(200);
    expect(errors).toHaveLength(0);
  });
});
