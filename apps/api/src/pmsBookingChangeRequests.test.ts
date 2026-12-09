import Fastify from "fastify";
import { expect, it, vi } from "vitest";
import { requestContextFixtureCases } from "./platform/requestContext.fixtures.js";
import { registerPmsBookingChangeRequestRoutes } from "./routes/pmsBookingChangeRequests.js";

const propertyId = "10000000-0000-4000-8000-000000000001";
// VAY-2360: guests' extras requests share the change requests' routes and rules.
it.each(
  ["change-request", "extras-request"]
    .flatMap((kind) => ["read", "accept", "decline"].map((action) => ({ kind, action })))
    .flatMap(({ kind, action }) =>
      [
        "allowed",
        "read-only",
        "missing",
        "permission",
        "entitlement",
        "suspended",
        "resource",
        "unassigned",
        "origin",
        "legacy-only",
      ].map((mode) => ({ kind, action, mode })),
    ),
)("PMS $kind $action with $mode", async ({ kind, action, mode }) => {
  const app = Fastify();
  const context = structuredClone(requestContextFixtureCases[0]!.context);
  context.membership.roleKey = "front_desk";
  context.membership.permissions =
    mode === "legacy-only"
      ? ["booking.reservation.read", "pms.booking.update"]
      : mode === "permission"
        ? []
        : mode === "read-only"
          ? ["pms.reservation.read"]
          : ["pms.reservation.read", "pms.reservation.update"];
  context.entitlements =
    mode === "entitlement"
      ? []
      : [
          {
            product: "pms",
            key: "property-management",
            status: mode === "suspended" ? "suspended" : "active",
          },
        ];
  context.linkedResources =
    mode === "resource"
      ? []
      : [
          {
            product: "hotel_catalog",
            resourceType: "property",
            resourceId: propertyId,
            relationship: "front_desk",
            status: "active",
          },
          {
            product: "pms",
            resourceType: "pms_property",
            resourceId: propertyId,
            relationship: "front_desk",
            status: "active",
          },
        ];
  app.decorateRequest("authContext", null);
  app.addHook("onRequest", async (request) => {
    if (mode !== "missing") request.authContext = context;
  });
  const handler = vi.fn(async () => ({
    providerRequest: { allowedActions: ["accept", "decline"], refreshAction: "accept" },
  }));
  app.register(registerPmsBookingChangeRequestRoutes, {
    prefix: "/api/pms",
    repository: {
      findLatestChangeRequest: handler,
      acceptChangeRequest: handler,
      declineChangeRequest: handler,
      findExtrasRequests: vi.fn(async () => [handler()]),
      decideExtrasRequest: handler,
    },
    propertyAccessRepository: {
      findMembershipPropertyScope: async () => ({
        mode: "assigned",
        roleKey: "front_desk",
        accessOrigin: "agency",
        assignedPropertyIds: mode === "unassigned" ? [] : [propertyId],
      }),
    },
    allowedOrigins: ["https://pms.test"],
  });
  const response = await app.inject({
    method: action === "read" ? "GET" : "POST",
    url: `/api/pms/properties/${propertyId}/reservations/booking/${kind}${action === "read" ? "" : `/request/${action}`}`,
    headers: {
      origin: mode === "origin" ? "https://wrong.test" : "https://pms.test",
      // VAY-2523: every decision carries its own Idempotency-Key.
      ...(action === "read" ? {} : { "idempotency-key": `decide-${kind}-${action}` }),
    },
  });
  const allowed = mode === "allowed" || (mode === "read-only" && action === "read");
  expect(response.statusCode, response.body).toBe(allowed ? 200 : mode === "missing" ? 401 : 403);
  expect(handler).toHaveBeenCalledTimes(allowed ? 1 : 0);
  if (mode === "read-only" && action === "read" && kind === "change-request")
    expect(response.json().providerRequest).toEqual({ allowedActions: [], refreshAction: null });
  if (allowed && kind === "extras-request" && action !== "read")
    expect(handler).toHaveBeenCalledWith(
      propertyId,
      "booking",
      "request",
      action,
      null,
      expect.objectContaining({ actorUserId: expect.any(String) }),
    );
  if (allowed) expect(response.headers["access-control-allow-origin"]).toBe("https://pms.test");
  await app.close();
});

// VAY-2532 E: vayada's executor runs an AI change a person said Yes to. Its card shows the booking
// and the request, so the person also needs reservation read; the repository learns which change.
// E3/E4: the same for the extras a guest asked for.
it.each(
  ["change-request", "extras-request"].flatMap((kind) =>
    ["accept", "decline"].flatMap((action) =>
      ["ai-change", "ai-change-no-read", "ai-read", "ai-not-operation"].map((mode) => ({
        kind,
        action,
        mode,
      })),
    ),
  ),
)("PMS $kind $action as $mode", async ({ kind, action, mode }) => {
  const app = Fastify();
  const operationId = "aeaeaeae-0000-4000-8000-0000000000aa";
  const context = structuredClone(requestContextFixtureCases[0]!.context);
  context.membership.roleKey = "front_desk";
  context.membership.permissions =
    mode === "ai-change-no-read"
      ? ["pms.reservation.update"]
      : ["pms.reservation.read", "pms.reservation.update"];
  context.entitlements = [{ product: "pms", key: "property-management", status: "active" }];
  const assigned = {
    resourceId: propertyId,
    relationship: "front_desk",
    status: "active",
  } as const;
  context.linkedResources = [
    { product: "hotel_catalog", resourceType: "property", ...assigned },
    { product: "pms", resourceType: "pms_property", ...assigned },
  ];
  context.delegation = {
    channel: "mcp",
    connectionId: "c1",
    toolCallId: mode === "ai-not-operation" ? "call_1" : `op_${operationId.toUpperCase()}`,
    access: mode === "ai-read" ? "read" : "change",
  };
  app.decorateRequest("authContext", null);
  app.addHook("onRequest", async (request) => {
    request.authContext = context;
  });
  const handler = vi.fn(async () => ({ id: "request", status: "approved" }));
  app.register(registerPmsBookingChangeRequestRoutes, {
    prefix: "/api/pms",
    repository: {
      findLatestChangeRequest: handler,
      acceptChangeRequest: handler,
      declineChangeRequest: handler,
      findExtrasRequests: vi.fn(async () => []),
      decideExtrasRequest: handler,
    },
    propertyAccessRepository: {
      findMembershipPropertyScope: async () => ({
        mode: "assigned",
        roleKey: "front_desk",
        accessOrigin: "agency",
        assignedPropertyIds: [propertyId],
      }),
    },
    allowedOrigins: [],
  });
  const response = await app.inject({
    method: "POST",
    url: `/api/pms/properties/${propertyId}/reservations/booking/${kind}/request/${action}`,
    headers: { "idempotency-key": `op_${operationId}:1:booking_${kind}_${action}` },
    ...(action === "decline" ? { payload: { reason: "We are full that night." } } : {}),
  });
  if (mode === "ai-change") {
    expect(response.statusCode, response.body).toBe(200);
    // The repository checks it is the card a person said Yes to, for this hotel account.
    expect(handler.mock.calls[0]!.at(-1)).toMatchObject({
      aiChange: { operationId, organizationId: context.selectedOrganization.organizationId },
    });
  } else {
    // An AI decides only as vayada's executor running its change, with the read key too.
    expect(response.statusCode, response.body).toBe(403);
    if (mode !== "ai-change-no-read") expect(response.json().code).toBe("delegation_refused");
    expect(handler).not.toHaveBeenCalled();
  }
  await app.close();
});
