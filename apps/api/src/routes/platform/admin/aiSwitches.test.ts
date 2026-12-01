import {
  createFakeVerifier,
  type IdentityRepository,
  type PermissionKey,
  type VerifiedSession,
} from "@vayada/backend-auth";
import { injectJson } from "@vayada/backend-test";
import { afterEach, describe, expect, it } from "vitest";

import type { AiSwitchAdmin, AiSwitchChange, AiSwitchView } from "../../../ai/limits/aiSwitches.js";
import { buildApp } from "../../../app.js";
import { agencyPropertyAccessRepository } from "../../../testAuthorization.js";

const organizationId = "22222222-2222-4222-8222-222222222222";
const session: VerifiedSession = {
  workosUserId: "workos-platform-user",
  workosOrgId: "workos-platform-org",
  sessionId: "platform-session",
  expiresAt: Math.floor(Date.now() / 1_000) + 60,
};
const SWITCHES: AiSwitchView[] = [
  {
    surface: "mcp",
    organizationId: null,
    state: "listed",
    accountName: null,
    reason: "Test week",
    updatedAt: "2026-12-14T08:00:00.000Z",
  },
  {
    surface: "mcp",
    organizationId,
    state: "listed",
    accountName: "Alpine Lodge",
    reason: "Test hotel",
    updatedAt: "2026-12-14T08:01:00.000Z",
  },
];
const STAFF: PermissionKey[] = ["platform.admin.read", "platform.user.suspend"];

describe("vayada staff switch AI off and on (VAY-2510)", () => {
  let app: ReturnType<typeof buildApp> | undefined;
  afterEach(async () => app?.close());

  const put = (payload: unknown) =>
    injectJson(app!, {
      method: "PUT",
      url: "/api/platform/admin/ai-switches",
      headers: { authorization: "Bearer platform-token" },
      payload: payload as Record<string, unknown>,
    });
  const get = () =>
    injectJson(app!, {
      method: "GET",
      url: "/api/platform/admin/ai-switches",
      headers: { authorization: "Bearer platform-token" },
    });

  it("lists the switches for staff who can read the platform", async () => {
    app = build(harness(), { permissions: ["platform.admin.read"] });
    const response = await get();
    expect(response.statusCode).toBe(200);
    expect(response.body).toEqual({ switches: SWITCHES });
  });

  it("lets only platform admins of an active vayada organization change one", async () => {
    const target = harness();
    const change = { surface: "mcp", organizationId: null, state: "off", reason: "Incident" };
    app = build(target, { permissions: ["platform.admin.read"] });
    expect((await put(change)).statusCode).toBe(403);
    await app.close();
    app = build(target, { resourceAccess: false });
    expect((await put(change)).statusCode).toBe(403);
    expect((await get()).statusCode).toBe(403);
    await app.close();
    app = build(target, { organizationKind: "hotel_group" });
    expect((await put(change)).statusCode).toBe(403);
    expect(target.changes).toEqual([]);
  });

  it("sets a switch for every account, or one account's, with the reason and who did it", async () => {
    const target = harness();
    app = build(target);
    const off = await put({
      surface: "all",
      organizationId: null,
      state: "off",
      reason: " Incident ",
    });
    const listed = await put({
      surface: "mcp",
      organizationId: organizationId.toUpperCase(),
      state: "listed",
      reason: "Test hotel",
    });
    const removed = await put({ surface: "mcp", organizationId, state: null, reason: "Done" });
    expect([off.statusCode, listed.statusCode, removed.statusCode]).toEqual([200, 200, 200]);
    expect(off.body).toEqual({ switches: SWITCHES });
    expect(target.changes).toEqual([
      {
        surface: "all",
        organizationId: null,
        state: "off",
        reason: "Incident",
        audit: {
          actorUserId: "platform-user",
          requestId: expect.any(String),
          correlationId: expect.any(String),
          requestedAt: expect.any(String),
        },
      },
      expect.objectContaining({ surface: "mcp", organizationId, state: "listed" }),
      expect.objectContaining({ surface: "mcp", organizationId, state: null }),
    ]);
  });

  it("refuses an unknown surface or state, a bad id, and a missing or long reason", async () => {
    const target = harness();
    app = build(target);
    for (const payload of [
      { surface: "concierge", organizationId: null, state: "off", reason: "x" },
      { surface: "mcp", organizationId: null, state: "paused", reason: "x" },
      { surface: "mcp", organizationId: "not-a-uuid", state: "off", reason: "x" },
      { surface: "mcp", state: "off", reason: "No account given" },
      { surface: "mcp", organizationId: null, state: "off", reason: "  " },
      { surface: "mcp", organizationId: null, state: "off", reason: "x".repeat(501) },
    ])
      expect((await put(payload)).body, JSON.stringify(payload)).toMatchObject({
        code: "invalid_ai_switch",
      });
    expect(target.changes).toEqual([]);
  });

  it("answers 400 for a state the switch can't take and 404 for an id that is not a hotel's", async () => {
    app = build(harness("invalid"));
    expect(
      (await put({ surface: "mcp", organizationId: null, state: null, reason: "x" })).body,
    ).toMatchObject({
      code: "invalid_ai_switch",
    });
    await app.close();
    app = build(harness("unknown_account"));
    const response = await put({ surface: "mcp", organizationId, state: "off", reason: "x" });
    expect(response.statusCode).toBe(404);
    expect(response.body).toEqual({ code: "hotel_account_not_found" });
  });
});

function harness(result: AiSwitchView[] | "invalid" | "unknown_account" = SWITCHES) {
  const changes: AiSwitchChange[] = [];
  const admin: AiSwitchAdmin = {
    async list() {
      return SWITCHES;
    },
    async set(change) {
      changes.push(change);
      return result;
    },
  };
  return { admin, changes };
}

function build(
  target: ReturnType<typeof harness>,
  options: {
    permissions?: PermissionKey[];
    resourceAccess?: boolean;
    organizationKind?: "platform" | "hotel_group";
  } = {},
) {
  return buildApp({
    logger: false,
    platformAiSwitches: { admin: target.admin },
    auth: {
      verifier: createFakeVerifier(new Map([["platform-token", session]])),
      repository: identityRepository(
        options.resourceAccess !== false,
        options.organizationKind ?? "platform",
      ),
      propertyAccessRepository: agencyPropertyAccessRepository,
      rolePermissionRepository: {
        async findPermissionsForRole() {
          return options.permissions ?? STAFF;
        },
      },
    },
  });
}

function identityRepository(
  resourceAccess: boolean,
  kind: "platform" | "hotel_group",
): IdentityRepository {
  return {
    async findUserByProviderUserId() {
      return { userId: "platform-user", email: "admin@vayada.com", status: "active" };
    },
    async findOrganizationByWorkosOrgId() {
      return {
        organizationId: "platform-org",
        workosOrgId: "workos-platform-org",
        kind,
        status: "active",
      };
    },
    async findActiveMembership() {
      return {
        membershipId: "platform-membership",
        status: "active",
        roleKey: kind === "platform" ? "platform_admin" : "hotel_owner",
        workosMembershipId: "workos-platform-membership",
        workosRoleSlugs: [kind === "platform" ? "platform_admin" : "hotel_owner"],
      };
    },
    async findLinkedResources() {
      return resourceAccess
        ? [
            {
              product: "platform",
              resourceType: "platform",
              resourceId: "vayada",
              relationship: "operator",
              status: "active",
            },
          ]
        : [];
    },
  };
}
