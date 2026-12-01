import { request as httpRequest } from "node:http";

import type {
  CreateStaffInviteCommand,
  PermissionKey,
  RemoveStaffCommand,
  RequestContext,
  UpdateStaffAccessCommand,
  UpdateStaffStatusCommand,
  TeamRoleCreateCommand,
  TeamRoleChangeCommand,
} from "@vayada/backend-auth";
import { injectJson } from "@vayada/backend-test";
import Fastify from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  registerStaffInvitationRoutes,
  type StaffInvitationRoutesOptions,
} from "./routes/staffInvitations.js";

const organizationId = "11111111-1111-4111-8111-111111111111";
const propertyId = "22222222-2222-4222-8222-222222222222";
const foreignPropertyId = "33333333-3333-4333-8333-333333333333";
const invitationId = "44444444-4444-4444-8444-444444444444";
const staffMembershipId = "55555555-5555-4555-8555-555555555555";
type PersistResult = Awaited<ReturnType<StaffInvitationRoutesOptions["repository"]["persist"]>>;
type UpdateResult = Awaited<ReturnType<StaffInvitationRoutesOptions["repository"]["updateAccess"]>>;
type StatusResult = Awaited<ReturnType<StaffInvitationRoutesOptions["repository"]["updateStatus"]>>;
type RemoveResult = Awaited<ReturnType<StaffInvitationRoutesOptions["repository"]["remove"]>>;
type RevocationResult = Awaited<ReturnType<StaffInvitationRoutesOptions["removal"]["revoke"]>>;
type Auth = {
  authenticated?: boolean;
  actorStatus?: RequestContext["actor"]["status"];
  organizationKind?: RequestContext["selectedOrganization"]["kind"];
  organizationStatus?: RequestContext["selectedOrganization"]["status"];
  membershipStatus?: RequestContext["membership"]["status"];
  permissions?: PermissionKey[];
  roleKey?: string;
};

function fakes() {
  const commands: CreateStaffInviteCommand[] = [];
  const accessCommands: UpdateStaffAccessCommand[] = [];
  const statusCommands: UpdateStaffStatusCommand[] = [];
  const removalCommands: RemoveStaffCommand[] = [];
  const revocationJobs: string[] = [];
  const deliveries: string[] = [];
  const rosterOrganizations: string[] = [];
  const accessReads: string[][] = [];
  const roleReads: string[] = [];
  const roleWrites: (TeamRoleCreateCommand | TeamRoleChangeCommand)[] = [];
  let roleResult: Awaited<ReturnType<StaffInvitationRoutesOptions["roles"]["create"]>> = {
    outcome: "created",
    roleId: invitationId,
  };
  let result: PersistResult = { outcome: "created", invitationId };
  let updateResult: UpdateResult = { outcome: "updated", membershipId: staffMembershipId };
  let statusResult: StatusResult = {
    outcome: "updated",
    membershipId: staffMembershipId,
    membershipStatus: "suspended",
  };
  let removeResult: RemoveResult = {
    outcome: "removed",
    membershipId: staffMembershipId,
    providerRevocationJobId: "66666666-6666-4666-8666-666666666666",
  };
  let revocationResult: RevocationResult = {
    outcome: "revoked",
    jobId: "66666666-6666-4666-8666-666666666666",
  };
  return {
    commands,
    accessCommands,
    statusCommands,
    removalCommands,
    revocationJobs,
    deliveries,
    rosterOrganizations,
    accessReads,
    roleReads,
    roleWrites,
    setRoleResult(value: typeof roleResult) {
      roleResult = value;
    },
    setResult(value: PersistResult) {
      result = value;
    },
    setUpdateResult(value: UpdateResult) {
      updateResult = value;
    },
    setStatusResult(value: StatusResult) {
      statusResult = value;
    },
    setRemoveResult(value: RemoveResult) {
      removeResult = value;
    },
    setRevocationResult(value: RevocationResult) {
      revocationResult = value;
    },
    options: {
      roles: {
        async list(id) {
          roleReads.push(id);
          return [];
        },
        async create(command) {
          roleWrites.push(command);
          return roleResult;
        },
        async change(command) {
          roleWrites.push(command);
          return roleResult;
        },
      },
      repository: {
        async getInvitation(org, id) {
          accessReads.push([org, id]);
          return id === staffMembershipId
            ? {
                id,
                email: "staff@example.test",
                name: null,
                roleKey: "front_desk" as const,
                propertyAccessMode: "assigned" as const,
                propertyIds: [propertyId],
                permissionOverrides: { grant: [], deny: [] },
                configurationRevision: 1,
                productAccess: { pms: true, booking: true },
                roleDefinitionId: null,
                roleDefinition: null,
                deliveryState: "delivered",
                expiresAt: null,
              }
            : null;
        },
        async getAccess(org, id) {
          accessReads.push([org, id]);
          return id === staffMembershipId
            ? {
                membershipId: id,
                roleDefinitionId: null,
                roleDefinition: null,
                configuredPermissions: ["pms.inbox.read"],
                revision: "a".repeat(64),
                productAccess: { pms: true, booking: true },
                roleKey: "front_desk" as const,
                status: "active" as const,
                propertyAccessMode: "assigned" as const,
                propertyIds: [propertyId],
                permissionOverrides: { grant: [], deny: ["booking.analytics.read"] },
              }
            : null;
        },
        async listAccountAdmins() {
          return [];
        },
        async prepareInvitation() {
          return { configurationRevision: 2 };
        },
        async listRoster(id) {
          rosterOrganizations.push(id);
          return [
            {
              id: staffMembershipId,
              name: "Staff Example",
              email: "staff@example.test",
              roleKey: "front_desk" as const,
              roleDefinitionId: null,
              roleName: null,
              propertyAccessMode: "assigned" as const,
              propertyIds: [propertyId],
              status: "active" as const,
              lastActiveAt: "2026-08-24T00:00:00.000Z",
            },
          ];
        },
        async persist(command) {
          commands.push(command);
          return result;
        },
        async updateAccess(command) {
          accessCommands.push(command);
          return updateResult;
        },
        async updateStatus(command) {
          statusCommands.push(command);
          return statusResult;
        },
        async remove(command) {
          removalCommands.push(command);
          return removeResult;
        },
      },
      delivery: {
        async deliver(id) {
          deliveries.push(id);
          return {
            outcome: "delivered" as const,
            invitationId: id,
            providerInvitationId: "provider-invitation",
          };
        },
      },
      removal: {
        async revoke(jobId) {
          revocationJobs.push(jobId);
          return revocationResult;
        },
      },
    } satisfies StaffInvitationRoutesOptions,
  };
}

async function testApp(
  options: StaffInvitationRoutesOptions,
  auth: Auth = {},
  logLines?: string[],
) {
  const app = Fastify({
    logger: logLines
      ? { level: "warn", stream: { write: (line: string) => void logLines.push(line) } }
      : false,
  });
  app.decorateRequest("authContext", null);
  app.addHook("onRequest", async (request) => {
    if (auth.authenticated === false || request.headers.authorization !== "Bearer valid-token") {
      return;
    }
    request.authContext = {
      actor: {
        internalUserId: "user-owner",
        providerIdentity: { provider: "workos", providerUserId: "user-workos" },
        email: "owner@example.test",
        status: auth.actorStatus ?? "active",
      },
      selectedOrganization: {
        organizationId,
        kind: auth.organizationKind ?? "hotel_group",
        status: auth.organizationStatus ?? "active",
      },
      membership: {
        membershipId: "membership-owner",
        status: auth.membershipStatus ?? "active",
        roleKey: auth.roleKey ?? "hotel_owner",
        workosRoleSlugs: ["hotel_owner"],
        permissions: auth.permissions ?? ["identity.staff.manage"],
      },
      linkedResources: [],
      entitlements: [],
      locale: "en",
      currency: "EUR",
      audit: {
        requestId: "request-1",
        correlationId: "correlation-1",
        source: "api",
        receivedAt: "2026-08-24T00:00:00.000Z",
      },
    };
  });
  await app.register(registerStaffInvitationRoutes, {
    prefix: "/api/identity/staff",
    ...options,
  });
  return app;
}

describe("staff invitation routes", () => {
  let app: Awaited<ReturnType<typeof testApp>> | undefined;
  afterEach(async () => app?.close());

  const roleBody = {
    name: "Custom",
    description: "Worker role",
    defaultPermissions: ["pms.calendar.read"],
  };
  it.each(["POST", "PATCH", "DELETE"] as const)(
    "builds a tenant-bound audited role command for %s",
    async (method) => {
      const fake = fakes();
      fake.setRoleResult({
        outcome: method === "POST" ? "created" : method === "PATCH" ? "updated" : "deleted",
        roleId: invitationId,
      });
      app = await testApp(fake.options);
      const response = await app.inject({
        method,
        url:
          method === "POST"
            ? "/api/identity/staff/roles"
            : `/api/identity/staff/roles/${invitationId}`,
        headers: { authorization: "Bearer valid-token", "idempotency-key": "role-command" },
        payload:
          method === "POST"
            ? roleBody
            : method === "PATCH"
              ? { ...roleBody, expectedRevision: "2" }
              : { expectedRevision: "2" },
      });
      expect(response.statusCode).toBe(method === "POST" ? 201 : 200);
      expect(fake.roleWrites).toHaveLength(1);
      expect(fake.roleWrites[0]).toMatchObject({
        idempotencyKey: `hotel:${organizationId}:role-command`,
        payload: { organizationId },
        audit: { actor: { kind: "user", organizationId } },
      });
      if (method !== "POST")
        expect(fake.roleWrites[0]!.payload).toMatchObject({
          roleId: invitationId,
          expectedRevision: "2",
          operation: method === "PATCH" ? "update" : "delete",
        });
    },
  );

  it.each(["POST", "PATCH", "DELETE"] as const)(
    "denies manager role writes for %s",
    async (method) => {
      const fake = fakes();
      app = await testApp(fake.options, { roleKey: "hotel_manager" });
      const response = await app.inject({
        method,
        url:
          method === "POST"
            ? "/api/identity/staff/roles"
            : `/api/identity/staff/roles/${invitationId}`,
        headers: { authorization: "Bearer valid-token", "idempotency-key": "role-command" },
        payload: {},
      });
      expect(response.statusCode).toBe(403);
      expect(fake.roleWrites).toEqual([]);
    },
  );

  it.each([
    { ...roleBody, organizationId: "foreign" },
    { ...roleBody, securityClass: "account_admin" },
    { ...roleBody, presetKey: "agency_manager" },
    { ...roleBody, sourceRoleId: "invalid" },
    { ...roleBody, defaultPermissions: [1] },
    { ...roleBody, name: " " },
  ])("rejects invalid role creation fields %j", async (payload) => {
    const fake = fakes();
    app = await testApp(fake.options);
    const response = await app.inject({
      method: "POST",
      url: "/api/identity/staff/roles",
      headers: { authorization: "Bearer valid-token", "idempotency-key": "role-command" },
      payload,
    });
    expect(response.statusCode).toBe(400);
    expect(fake.roleWrites).toEqual([]);
  });

  it.each([
    [{ authenticated: false }, 401],
    [{ permissions: [] }, 403],
    [{ actorStatus: "suspended" }, 403],
    [{ membershipStatus: "suspended" }, 403],
    [{ organizationStatus: "suspended" }, 403],
    [{ organizationKind: "platform" }, 403],
  ] as const)("denies unauthorized role creation %j", async (auth, status) => {
    const fake = fakes();
    app = await testApp(fake.options, auth as Auth);
    const response = await app.inject({
      method: "POST",
      url: "/api/identity/staff/roles",
      headers: { authorization: "Bearer valid-token", "idempotency-key": "role-command" },
      payload: roleBody,
    });
    expect(response.statusCode).toBe(status);
    expect(fake.roleWrites).toEqual([]);
  });

  it.each([
    "stale_revision",
    "role_in_use",
    "invalid_member_overrides",
    "name_conflict",
    "idempotency_conflict",
  ] as const)("returns a conflict for %s", async (reason) => {
    const fake = fakes();
    fake.setRoleResult({ outcome: "rejected", reason });
    app = await testApp(fake.options);
    const response = await app.inject({
      method: "PATCH",
      url: `/api/identity/staff/roles/${invitationId}`,
      headers: { authorization: "Bearer valid-token", "idempotency-key": "role-command" },
      payload: { ...roleBody, expectedRevision: "1" },
    });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({ code: reason });
  });

  it.each([
    ["PATCH", roleBody],
    ["DELETE", {}],
    ["DELETE", { expectedRevision: "1", name: "injected" }],
  ] as const)("requires a strict revision-bearing %s body", async (method, payload) => {
    const fake = fakes();
    app = await testApp(fake.options);
    const response = await app.inject({
      method,
      url: `/api/identity/staff/roles/${invitationId}`,
      headers: { authorization: "Bearer valid-token", "idempotency-key": "role-command" },
      payload,
    });
    expect(response.statusCode).toBe(400);
    expect(fake.roleWrites).toEqual([]);
  });

  it.each(["hotel_owner", "hotel_manager"])(
    "reads only the selected organization's role catalog for %s",
    async (roleKey) => {
      const fake = fakes();
      app = await testApp(fake.options, { roleKey });
      const response = await app.inject({
        method: "GET",
        url: "/api/identity/staff/roles?organizationId=foreign",
        headers: { authorization: "Bearer valid-token" },
      });
      expect(response.statusCode).toBe(200);
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(response.json()).toEqual({ roles: [], canManageRoles: roleKey === "hotel_owner" });
      expect(fake.roleReads).toEqual([organizationId]);
    },
  );

  it.each([
    [{ authenticated: false }, 401],
    [{ permissions: [] }, 403],
    [{ actorStatus: "suspended" }, 403],
    [{ membershipStatus: "suspended" }, 403],
    [{ organizationStatus: "suspended" }, 403],
    [{ organizationKind: "platform" }, 403],
  ] as const)("denies unauthorized role catalog reads %j", async (auth, status) => {
    const fake = fakes();
    app = await testApp(fake.options, auth as Auth);
    const response = await app.inject({
      method: "GET",
      url: "/api/identity/staff/roles",
      headers: { authorization: "Bearer valid-token" },
    });
    expect(response.statusCode).toBe(status);
    expect(fake.roleReads).toEqual([]);
  });

  it("reads saved staff configuration without product entitlement or resource requirements", async () => {
    const fake = fakes();
    app = await testApp(fake.options);
    const response = await app.inject({
      method: "GET",
      url: `/api/identity/staff/members/${staffMembershipId}/access?organizationId=foreign`,
      headers: { authorization: "Bearer valid-token" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.json()).toMatchObject({
      propertyAccessMode: "assigned",
      permissionOverrides: { grant: [], deny: ["booking.analytics.read"] },
    });
    expect(fake.accessReads).toEqual([[organizationId, staffMembershipId]]);
    expect(JSON.stringify(response.json())).not.toMatch(/workos|provider|token/i);
  });

  it.each([
    [{ authenticated: false }, 401],
    [{ permissions: [] }, 403],
    [{ actorStatus: "suspended" }, 403],
    [{ membershipStatus: "suspended" }, 403],
    [{ organizationStatus: "suspended" }, 403],
    [{ organizationKind: "platform" }, 403],
  ] as const)("denies unauthorized access reads %j", async (auth, status) => {
    const fake = fakes();
    app = await testApp(fake.options, auth as Auth);
    const response = await app.inject({
      method: "GET",
      url: `/api/identity/staff/members/${staffMembershipId}/access`,
      headers: { authorization: "Bearer valid-token" },
    });
    expect(response.statusCode).toBe(status);
    expect(fake.accessReads).toEqual([]);
  });

  it("hides missing targets and database errors", async () => {
    const fake = fakes();
    app = await testApp(fake.options);
    const request = {
      method: "GET" as const,
      url: `/api/identity/staff/members/missing/access`,
      headers: { authorization: "Bearer valid-token" },
    };
    const missing = await app.inject(request);
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toEqual({ code: "staff_member_not_found" });
    fake.options.repository.getAccess = async () => {
      throw new Error("private SQL data");
    };
    const failed = await app.inject(request);
    expect(failed.statusCode).toBe(500);
    expect(failed.json()).toEqual({ code: "staff_access_read_failed" });
  });

  it("creates and delivers an assigned invitation from authenticated context", async () => {
    const fake = fakes();
    app = await testApp(fake.options);
    const response = await post(app);
    expect(response).toMatchObject({
      statusCode: 201,
      body: { outcome: "created", invitationId, delivery: "delivered" },
    });
    expect(fake.commands[0]).toMatchObject({
      commandType: "identity.invite.staff.create",
      idempotencyKey: `hotel:${organizationId}:invite-key`,
      audit: { actor: { userId: "user-owner", organizationId }, source: "api" },
      payload: { organizationId, propertyAccessMode: "assigned", propertyIds: [propertyId] },
    });
    expect(fake.deliveries).toEqual([invitationId]);
    expect(JSON.stringify(response.body)).not.toMatch(/provider|token|accept/i);
  });

  it("prepares invitation revisions only with management permission and a valid email", async () => {
    const fake = fakes();
    const prepared = vi.fn(async () => ({ configurationRevision: 2 }));
    fake.options.repository.prepareInvitation = prepared;
    app = await testApp(fake.options);
    const send = (email: string, authenticated = true) =>
      injectJson(app!, {
        method: "POST",
        url: "/api/identity/staff/invitations/prepare",
        headers: authenticated ? { authorization: "Bearer valid-token" } : {},
        payload: { email },
      });
    expect(await send("test@example.test")).toMatchObject({
      statusCode: 200,
      body: { configurationRevision: 2 },
    });
    expect(prepared).toHaveBeenCalledWith(organizationId, "test@example.test");
    expect((await send("invalid")).statusCode).toBe(400);
    expect((await send("test@example.test", false)).statusCode).toBe(401);
    expect(prepared).toHaveBeenCalledOnce();
  });

  it.each([
    [{}, 200],
    [{ authenticated: false }, 401],
    [{ permissions: [] }, 403],
    [{ actorStatus: "suspended" }, 403],
    [{ membershipStatus: "suspended" }, 403],
    [{ organizationStatus: "suspended" }, 403],
    [{ organizationKind: "platform" }, 403],
  ] as const)(
    "scopes account-admin reads to authorized organization context %j",
    async (auth, status) => {
      const fake = fakes();
      const reads = vi.fn(async () => []);
      fake.options.repository.listAccountAdmins = reads;
      app = await testApp(fake.options, auth as Auth);
      const response = await app.inject({
        method: "GET",
        url: "/api/identity/staff/account-admins?organizationId=foreign",
        headers: { authorization: "Bearer valid-token" },
      });
      expect(response.statusCode).toBe(status);
      if (status === 200) {
        expect(reads).toHaveBeenCalledWith(organizationId);
        expect(response.json()).toEqual({ admins: [], actorMembershipId: "membership-owner" });
        expect(response.headers["cache-control"]).toBe("no-store");
      } else expect(reads).not.toHaveBeenCalled();
    },
  );

  it("returns the caller's live permissions without requiring staff-management access", async () => {
    const fake = fakes();
    app = await testApp(fake.options, {
      roleKey: "front_desk",
      permissions: ["pms.calendar.read"],
    });
    const response = await app.inject({
      method: "GET",
      url: "/api/identity/staff/self-access",
      headers: { authorization: "Bearer valid-token" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      membershipId: "membership-owner",
      roleKey: "front_desk",
      permissions: ["pms.calendar.read"],
    });
    expect(response.headers["cache-control"]).toBe("private, no-store");
  });

  it("lists only the authenticated organization's roster", async () => {
    const fake = fakes();
    app = await testApp(fake.options);
    const response = await get(app);
    expect(response).toMatchObject({
      statusCode: 200,
      body: {
        members: [
          {
            id: staffMembershipId,
            email: "staff@example.test",
            status: "active",
            propertyIds: [propertyId],
          },
        ],
      },
    });
    expect(fake.rosterOrganizations).toEqual([organizationId]);
    expect(JSON.stringify(response.body)).not.toMatch(/workos|provider|token/i);
  });

  it("passes revision-checked combined changes and maps stale saves to conflict", async () => {
    const fake = fakes();
    app = await testApp(fake.options);
    const request = {
      method: "PATCH" as const,
      url: `/api/identity/staff/members/${staffMembershipId}`,
      headers: { authorization: "Bearer valid-token", "Idempotency-Key": "combined" },
      payload: {
        roleKey: "front_desk",
        propertyIds: [propertyId],
        permissionOverrides: { grant: [], deny: [] },
        expectedRevision: "a".repeat(64),
        membershipStatus: "suspended",
        productAccess: { pms: false, booking: true },
      },
    };
    expect((await app.inject(request)).statusCode).toBe(200);
    expect(fake.accessCommands[0]?.payload).toMatchObject({
      expectedRevision: "a".repeat(64),
      membershipStatus: "suspended",
      productAccess: { pms: false, booking: true },
    });
    fake.setUpdateResult({ outcome: "rejected", reason: "revision_conflict" });
    const stale = await app.inject(request);
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toEqual({ code: "staff_access_revision_conflict" });
    for (const payload of [
      { ...request.payload, expectedRevision: "bad" },
      { ...request.payload, expectedRevision: undefined },
      { ...request.payload, membershipStatus: "inactive" },
      { ...request.payload, productAccess: null },
      { ...request.payload, productAccess: { pms: true } },
      { ...request.payload, productAccess: { pms: "false", booking: true } },
      { ...request.payload, productAccess: { pms: true, booking: true, extra: true } },
      { ...request.payload, membershipStatus: undefined, expectedRevision: undefined },
    ]) {
      expect((await app.inject({ ...request, payload })).statusCode).toBe(400);
    }
  });

  it("logs why an access update failed by its SQLSTATE, never its message", async () => {
    const fake = fakes();
    const logLines: string[] = [];
    app = await testApp(fake.options, {}, logLines);
    fake.options.repository.updateAccess = async () => {
      throw Object.assign(new Error("permission denied for staff@example.test"), {
        code: "42501",
      });
    };
    const response = await app.inject({
      method: "PATCH",
      url: `/api/identity/staff/members/${staffMembershipId}`,
      headers: { authorization: "Bearer valid-token", "Idempotency-Key": "denied" },
      payload: {
        roleKey: "front_desk",
        propertyIds: [propertyId],
        permissionOverrides: { grant: [], deny: [] },
      },
    });
    expect(response.statusCode).toBe(500);
    expect(response.json()).toEqual({ code: "staff_access_update_failed" });
    expect(logLines.map((line) => JSON.parse(line))).toEqual([
      expect.objectContaining({
        level: 50,
        msg: "Staff route failed",
        response: "staff_access_update_failed",
        errorName: "Error",
        errorCode: "42501",
      }),
    ]);
    expect(logLines.join("")).not.toContain("staff@example.test");
  });

  it("reads saved invitation settings with tenant routing and no caching", async () => {
    const fake = fakes();
    app = await testApp(fake.options);
    const url = `/api/identity/staff/invitations/${staffMembershipId}`;
    expect((await app.inject({ method: "GET", url })).statusCode).toBe(401);
    const response = await app.inject({
      method: "GET",
      url,
      headers: { authorization: "Bearer valid-token" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.json()).toMatchObject({ id: staffMembershipId, configurationRevision: 1 });
    expect(fake.accessReads).toEqual([[organizationId, staffMembershipId]]);
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/api/identity/staff/invitations/missing",
          headers: { authorization: "Bearer valid-token" },
        })
      ).statusCode,
    ).toBe(404);
  });

  it("passes invitation role references and rejects incomplete role revisions", async () => {
    const fake = fakes();
    app = await testApp(fake.options);
    const payload = {
      ...body(),
      roleKey: "hotel_custom",
      roleDefinitionId: staffMembershipId,
      expectedRoleRevision: "1",
      permissionOverrides: { grant: ["pms.inbox.reply"], deny: [] },
    };
    expect((await post(app, payload)).statusCode).toBe(201);
    for (const patch of [
      { roleDefinitionId: undefined },
      { expectedRoleRevision: undefined },
      { roleDefinitionId: null },
      { expectedRoleRevision: "0" },
    ]) {
      expect((await post(app, { ...payload, ...patch })).statusCode).toBe(400);
    }
  });

  it("requires paired saved-role revisions and defers role hierarchy to the repository", async () => {
    const fake = fakes();
    app = await testApp(fake.options);
    const payload = {
      roleKey: "hotel_custom",
      propertyIds: [propertyId],
      permissionOverrides: { grant: ["pms.inbox.reply"], deny: [] },
      roleDefinitionId: staffMembershipId,
      expectedRoleRevision: "1",
      expectedRevision: "a".repeat(64),
    };
    expect((await patchAccess(app, payload)).statusCode).toBe(200);
    expect(fake.accessCommands[0]?.payload).toMatchObject(payload);
    for (const patch of [
      { roleDefinitionId: undefined },
      { expectedRoleRevision: undefined },
      { expectedRevision: undefined },
      { roleDefinitionId: null },
      { roleDefinitionId: "invalid" },
      { expectedRoleRevision: "0" },
      { expectedRoleRevision: 1 },
    ])
      expect((await patchAccess(app, { ...payload, ...patch })).statusCode).toBe(400);
    expect(fake.accessCommands).toHaveLength(1);
  });

  it("accepts dynamic invitation scope and requires a revision for explicit member scope saves", async () => {
    const fake = fakes();
    app = await testApp(fake.options);
    const access = { ...body(), propertyAccessMode: "all", propertyIds: [] };
    expect((await post(app, access)).statusCode).toBe(201);
    expect(fake.commands[0]?.payload).toMatchObject({ propertyAccessMode: "all", propertyIds: [] });
    const update = {
      roleKey: "front_desk",
      permissionOverrides: { grant: [], deny: [] },
      propertyAccessMode: "all",
      propertyIds: [],
    };
    expect((await patchAccess(app, update)).statusCode).toBe(400);
    expect(
      (await patchAccess(app, { ...update, expectedRevision: "a".repeat(64) })).statusCode,
    ).toBe(200);
    expect(fake.accessCommands[0]?.payload).toMatchObject({
      propertyAccessMode: "all",
      propertyIds: [],
    });
    expect((await post(app, { ...access, propertyIds: [propertyId] })).statusCode).toBe(400);
  });

  it("updates assigned staff access from authenticated context", async () => {
    const fake = fakes();
    app = await testApp(fake.options);
    expect(await patchAccess(app)).toMatchObject({
      statusCode: 200,
      body: { outcome: "updated", membershipId: staffMembershipId },
    });
    expect(fake.accessCommands[0]).toMatchObject({
      commandType: "identity.staff.access.update",
      idempotencyKey: `hotel:${organizationId}:access-key`,
      audit: { actor: { userId: "user-owner", organizationId }, source: "api" },
      payload: {
        organizationId,
        membershipId: staffMembershipId,
        propertyAccessMode: "assigned",
        propertyIds: [propertyId],
      },
    });
  });

  it("deactivates and reactivates staff from authenticated context", async () => {
    const fake = fakes();
    app = await testApp(fake.options);
    expect(await patchStatus(app)).toMatchObject({
      statusCode: 200,
      body: { outcome: "updated", membershipId: staffMembershipId, status: "deactivated" },
    });
    expect(fake.statusCommands[0]).toMatchObject({
      commandType: "identity.staff.status.update",
      idempotencyKey: `hotel:${organizationId}:status-key`,
      audit: { actor: { userId: "user-owner", organizationId }, source: "api" },
      payload: {
        organizationId,
        membershipId: staffMembershipId,
        membershipStatus: "suspended",
      },
    });
    fake.setStatusResult({
      outcome: "updated",
      membershipId: staffMembershipId,
      membershipStatus: "active",
    });
    expect(await patchStatus(app, { status: "active" }, "reactivate-key")).toMatchObject({
      statusCode: 200,
      body: { status: "active" },
    });
    expect(fake.statusCommands[1]?.payload.membershipStatus).toBe("active");
  });

  it("removes tenant staff and revokes only its provider membership", async () => {
    const fake = fakes();
    app = await testApp(fake.options);
    const response = await remove(app);
    expect(response).toMatchObject({
      statusCode: 200,
      body: { membershipId: staffMembershipId, status: "removed", providerStatus: "revoked" },
    });
    expect(fake.removalCommands[0]).toMatchObject({
      commandType: "identity.staff.remove",
      idempotencyKey: `hotel:${organizationId}:remove-key`,
      audit: { actor: { userId: "user-owner", organizationId }, source: "api" },
      payload: { organizationId, membershipId: staffMembershipId },
    });
    expect(fake.revocationJobs).toEqual(["66666666-6666-4666-8666-666666666666"]);
    expect(JSON.stringify(response.body)).not.toMatch(/workos|jobId|userId|organizationId/i);
  });

  it.each([
    ["unauthenticated", { authenticated: false }, 401],
    ["wrong organization", { organizationKind: "platform" }, 403],
    ["inactive actor", { actorStatus: "suspended" }, 403],
    ["inactive organization", { organizationStatus: "suspended" }, 403],
    ["inactive membership", { membershipStatus: "inactive" }, 403],
    ["missing permission", { permissions: [] }, 403],
  ] as const)("denies %s before persistence", async (_name, auth, statusCode) => {
    const fake = fakes();
    app = await testApp(fake.options, auth as Auth);
    expect((await post(app, { unsafe: true })).statusCode).toBe(statusCode);
    expect((await get(app)).statusCode).toBe(statusCode);
    expect((await patchAccess(app, { unsafe: true })).statusCode).toBe(statusCode);
    expect((await patchStatus(app, { unsafe: true })).statusCode).toBe(statusCode);
    expect((await remove(app)).statusCode).toBe(statusCode);
    expect(fake.commands).toHaveLength(0);
    expect(fake.accessCommands).toHaveLength(0);
    expect(fake.statusCommands).toHaveLength(0);
    expect(fake.removalCommands).toHaveLength(0);
    expect(fake.revocationJobs).toHaveLength(0);
    expect(fake.rosterOrganizations).toHaveLength(0);
  });

  it("fails closed for malformed access and cross-tenant properties", async () => {
    const fake = fakes();
    app = await testApp(fake.options);
    expect(
      (await post(app, { ...body(), permissionOverrides: { grant: ["unknown"] } })).statusCode,
    ).toBe(400);
    expect((await post(app, { ...body(), configurationRevision: 2_147_483_648 })).statusCode).toBe(
      400,
    );
    expect((await post(app, body(), null)).statusCode).toBe(400);
    fake.setResult({ outcome: "rejected", reason: "property_scope_invalid" });
    const foreign = await post(app, { ...body(), propertyIds: [foreignPropertyId] });
    expect(foreign).toMatchObject({
      statusCode: 404,
      body: { code: "staff_access_scope_not_found" },
    });
    expect(fake.deliveries).toHaveLength(0);
  });

  it("passes invitation product flags and rejects malformed flags before delivery", async () => {
    const fake = fakes();
    app = await testApp(fake.options);
    expect(
      (await post(app, { ...body(), productAccess: { pms: false, booking: true } })).statusCode,
    ).toBe(201);
    expect(fake.commands[0]?.payload.productAccess).toEqual({ pms: false, booking: true });
    for (const productAccess of [
      null,
      { pms: true },
      { pms: "false", booking: true },
      { pms: true, booking: true, extra: true },
    ]) {
      expect((await post(app, { ...body(), productAccess })).statusCode).toBe(400);
    }
    expect(fake.commands).toHaveLength(1);
  });

  it.each([
    ["inviter_not_authorized", 403],
    ["idempotency_conflict", 409],
  ] as const)("maps %s without delivery", async (reason, statusCode) => {
    const fake = fakes();
    fake.setResult({ outcome: "rejected", reason });
    app = await testApp(fake.options);
    expect((await post(app)).statusCode).toBe(statusCode);
    expect(fake.deliveries).toHaveLength(0);
  });

  // VAY-2621: someone joining would refuse is refused before WorkOS sends anything.
  it("answers someone already on the team with its own code, without delivery", async () => {
    const fake = fakes();
    fake.setResult({ outcome: "rejected", reason: "already_member" });
    app = await testApp(fake.options);
    expect(await post(app)).toMatchObject({
      statusCode: 409,
      body: { code: "staff_already_member" },
    });
    expect(fake.deliveries).toHaveLength(0);
  });

  it("rejects malformed and cross-tenant staff access updates", async () => {
    const fake = fakes();
    app = await testApp(fake.options);
    expect((await patchAccess(app, { ...accessBody(), roleKey: "hotel_owner" })).statusCode).toBe(
      400,
    );
    expect((await patchAccess(app, accessBody(), null)).statusCode).toBe(400);
    fake.setUpdateResult({ outcome: "rejected", reason: "target_not_found" });
    expect((await patchAccess(app)).statusCode).toBe(404);
    fake.setUpdateResult({ outcome: "rejected", reason: "property_scope_invalid" });
    expect((await patchAccess(app)).statusCode).toBe(404);
    fake.setUpdateResult({ outcome: "rejected", reason: "idempotency_conflict" });
    expect((await patchAccess(app)).statusCode).toBe(409);
  });

  it("rejects malformed and hidden staff status updates", async () => {
    const fake = fakes();
    app = await testApp(fake.options);
    expect((await patchStatus(app, { status: "inactive" })).statusCode).toBe(400);
    expect((await patchStatus(app, { status: "deactivated", organizationId })).statusCode).toBe(
      400,
    );
    expect((await patchStatus(app, { status: "deactivated" }, null)).statusCode).toBe(400);
    fake.setStatusResult({ outcome: "rejected", reason: "target_not_found" });
    expect((await patchStatus(app)).statusCode).toBe(404);
    fake.setStatusResult({ outcome: "rejected", reason: "idempotency_conflict" });
    expect((await patchStatus(app)).statusCode).toBe(409);
  });

  it("fails closed for malformed, hidden, and cross-tenant removal targets", async () => {
    const fake = fakes();
    app = await testApp(fake.options);
    expect((await remove(app, null)).statusCode).toBe(400);
    expect(fake.removalCommands).toHaveLength(0);
    fake.setRemoveResult({ outcome: "rejected", reason: "target_not_found" });
    expect((await remove(app, "remove-key", foreignPropertyId)).statusCode).toBe(404);
    fake.setRemoveResult({ outcome: "rejected", reason: "inviter_not_authorized" });
    expect((await remove(app)).statusCode).toBe(403);
    fake.setRemoveResult({ outcome: "rejected", reason: "idempotency_conflict" });
    expect((await remove(app)).statusCode).toBe(409);
    expect(fake.revocationJobs).toHaveLength(0);
  });

  it("rejects repeated Idempotency-Key headers before removal", async () => {
    const fake = fakes();
    app = await testApp(fake.options);
    expect(await repeatedIdempotencyDelete(app)).toBe(400);
    expect(fake.removalCommands).toHaveLength(0);
    expect(fake.revocationJobs).toHaveLength(0);
  });

  it.each([
    ["pending", "pending"],
    ["reconciliation_required", "reconciliation_required"],
  ] as const)(
    "returns accepted while provider revocation is %s",
    async (outcome, providerStatus) => {
      const fake = fakes();
      fake.setRevocationResult({
        outcome,
        jobId: "66666666-6666-4666-8666-666666666666",
      });
      app = await testApp(fake.options);
      expect(await remove(app)).toMatchObject({
        statusCode: 202,
        body: { status: "removed", providerStatus },
      });
    },
  );
});

function body() {
  return {
    email: " Staff@Example.test ",
    name: " Staff Example ",
    roleKey: "front_desk",
    propertyIds: [propertyId],
    permissionOverrides: { grant: [], deny: [] },
    configurationRevision: 1,
  };
}

function accessBody() {
  return {
    roleKey: "front_desk",
    propertyIds: [propertyId],
    permissionOverrides: { grant: [], deny: [] },
  };
}

function post(
  app: Awaited<ReturnType<typeof testApp>>,
  payload: Record<string, unknown> = body(),
  key: string | null = "invite-key",
) {
  return injectJson(app, {
    method: "POST",
    url: "/api/identity/staff/invitations",
    headers: {
      authorization: "Bearer valid-token",
      ...(key === null ? {} : { "idempotency-key": key }),
    },
    payload,
  });
}

function get(app: Awaited<ReturnType<typeof testApp>>) {
  return injectJson(app, {
    method: "GET",
    url: "/api/identity/staff/members",
    headers: { authorization: "Bearer valid-token" },
  });
}

function patchAccess(
  app: Awaited<ReturnType<typeof testApp>>,
  payload: Record<string, unknown> = accessBody(),
  key: string | null = "access-key",
) {
  return injectJson(app, {
    method: "PATCH",
    url: `/api/identity/staff/members/${staffMembershipId}`,
    headers: {
      authorization: "Bearer valid-token",
      ...(key === null ? {} : { "idempotency-key": key }),
    },
    payload,
  });
}

function patchStatus(
  app: Awaited<ReturnType<typeof testApp>>,
  payload: Record<string, unknown> = { status: "deactivated" },
  key: string | null = "status-key",
) {
  return injectJson(app, {
    method: "PATCH",
    url: `/api/identity/staff/members/${staffMembershipId}/status`,
    headers: {
      authorization: "Bearer valid-token",
      ...(key === null ? {} : { "idempotency-key": key }),
    },
    payload,
  });
}

function remove(
  app: Awaited<ReturnType<typeof testApp>>,
  key: string | null = "remove-key",
  membershipId = staffMembershipId,
) {
  return injectJson(app, {
    method: "DELETE",
    url: `/api/identity/staff/members/${membershipId}`,
    headers: {
      authorization: "Bearer valid-token",
      ...(key === null ? {} : { "idempotency-key": key }),
    },
  });
}

async function repeatedIdempotencyDelete(app: Awaited<ReturnType<typeof testApp>>) {
  await app.listen({ host: "127.0.0.1", port: 0 });
  const address = app.server.address();
  if (!address || typeof address === "string") throw new Error("Test server did not bind");
  return new Promise<number>((resolve, reject) => {
    const request = httpRequest(
      {
        host: "127.0.0.1",
        port: address.port,
        path: `/api/identity/staff/members/${staffMembershipId}`,
        method: "DELETE",
        headers: {
          authorization: "Bearer valid-token",
          "idempotency-key": ["first", "second"],
        },
      },
      (response) => {
        response.resume();
        response.on("end", () => resolve(response.statusCode ?? 0));
      },
    );
    request.on("error", reject);
    request.end();
  });
}
