import { createPgTeamRoleRepository } from "./teamRoles.js";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createPgStaffInvitationDeliveryRepository,
  createStaffInvitationDeliveryCoordinator,
  type StaffInvitationDeliveryClaim,
  type StaffInvitationProvider,
  type StaffInvitationProviderResponse,
} from "./staffInvitationDelivery.js";
import {
  createPgStaffInvitationAcceptanceRepository,
  loadLinkedStaffInvitationPropertyIds,
  type StaffInvitationAcceptanceEvent,
} from "./staffInvitationAcceptance.js";
import {
  createPgStaffInvitationRepository,
  enqueueInboxAssignmentReconciliation,
} from "./staffInvitations.js";
import { createPgStaffInvitationJoinRepository } from "./staffInvitationJoin.js";
import { createStaffRemovalCoordinator, type StaffRemovalProvider } from "./staffRemoval.js";
import { createPgStaffRemovalJobRepository } from "./staffRemovalJobs.js";
import type {
  CreateStaffInviteCommand,
  RemoveStaffCommand,
  UpdateStaffAccessCommand,
  UpdateStaffStatusCommand,
} from "./lifecycle.js";

const TEST_DATABASE_URL = process.env["TEST_DATABASE_URL"];
const readyMadeRoles = new URL(
  "../../backend-migration/fixtures/ready-made-team-roles.sql",
  import.meta.url,
);
const org = "11111111-1111-4111-8111-111111111111";
const otherOrg = "22222222-2222-4222-8222-222222222222";
const owner = "33333333-3333-4333-8333-333333333333";
const otherUser = "44444444-4444-4444-8444-444444444444";
const membership = "55555555-5555-4555-8555-555555555555";
const otherMembership = "88888888-8888-4888-8888-888888888888";
const property = "66666666-6666-4666-8666-666666666666";
const foreignProperty = "77777777-7777-4777-8777-777777777777";
const workosIdentity = "99999999-9999-4999-8999-999999999999";
const ambiguousIdentity = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const staffUser = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const staffMembership = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const staffIdentity = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const secondProperty = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
// Production's identity login and its privileges, as granted by vayada-platform
// scripts/grant-target-database-identity-runtime.mjs (which refuses anything broader). Keep in step.
const identityRuntimeRole = "vayada_next_identity_runtime";
const identityRuntimeGrants = [
  ["hotel_catalog.properties", "SELECT"],
  ["identity.users", "SELECT, INSERT, UPDATE"],
  ["identity.external_identities", "SELECT, INSERT, UPDATE"],
  ["identity.organizations", "SELECT, INSERT, UPDATE"],
  ["identity.organization_memberships", "SELECT, INSERT, UPDATE"],
  ["identity.organization_resource_links", "SELECT, INSERT, UPDATE"],
  ["identity.role_permission_grants", "SELECT, INSERT"],
  ["identity.permission_catalog", "SELECT"],
  ["identity.product_entitlements", "SELECT"],
  ["identity.auth_reconciliation_events", "SELECT, INSERT"],
  ["identity.auth_session_handoffs", "SELECT, INSERT, UPDATE, DELETE"],
  ["identity.staff_invitations", "SELECT, INSERT, UPDATE"],
  ["identity.staff_invitation_property_assignments", "SELECT, INSERT"],
  ["identity.membership_property_assignments", "SELECT, INSERT, DELETE"],
  ["identity.membership_delegations", "SELECT, DELETE"],
  ["identity.organization_roles", "SELECT, INSERT, UPDATE, DELETE"],
  ["identity.account_admin_guards", "SELECT, INSERT"],
  ["identity.account_admin_transfer_proofs", "SELECT, INSERT, UPDATE"],
  ["identity.cookie_consents", "SELECT, INSERT, UPDATE"],
  ["identity.user_consent_status", "SELECT, INSERT, UPDATE"],
  ["identity.consent_history", "SELECT, INSERT"],
  ["identity.gdpr_requests", "SELECT, INSERT, UPDATE"],
  ["platform.external_webhook_events", "SELECT, INSERT, UPDATE"],
  ["platform.idempotency_keys", "SELECT, INSERT, UPDATE"],
  ["platform.jobs", "SELECT, INSERT, UPDATE"],
  ["platform.dead_letter_events", "SELECT, INSERT, UPDATE"],
  ["platform.product_audit_events", "SELECT, INSERT"],
] as const;
type RejectionReason =
  | "inviter_not_authorized"
  | "idempotency_conflict"
  | "configuration_conflict"
  | "property_scope_invalid";

function command(
  input: Partial<{
    commandId: string;
    idempotencyKey: string;
    revision: number;
    email: string;
    organizationId: string;
    actorUserId: string;
    propertyIds: string[];
    roleKey: "hotel_manager" | "front_desk" | "housekeeping";
  }> = {},
): CreateStaffInviteCommand {
  return {
    commandType: "identity.invite.staff.create",
    commandId: input.commandId ?? "command-1",
    idempotencyKey: input.idempotencyKey ?? "invite-1",
    audit: {
      actor: {
        kind: "user",
        userId: input.actorUserId ?? owner,
        organizationId: input.organizationId ?? org,
      },
      source: "admin",
      requestId: "request-1",
      reason: "Invite staff",
      requestedAt: "2026-08-24T00:00:00.000Z",
    },
    payload: {
      organizationId: input.organizationId ?? org,
      email: input.email ?? " Staff@Example.com ",
      name: " Staff Example ",
      roleKey: input.roleKey ?? "front_desk",
      propertyAccessMode: "assigned",
      propertyIds: input.propertyIds ?? [property],
      permissionOverrides: { grant: [], deny: ["booking.analytics.read"] },
      configurationRevision: input.revision ?? 1,
    },
  };
}

function updateCommand(
  input: Partial<{
    idempotencyKey: string;
    organizationId: string;
    membershipId: string;
    actorUserId: string;
    propertyIds: string[];
    roleKey: "hotel_manager" | "front_desk" | "housekeeping";
  }> = {},
): UpdateStaffAccessCommand {
  const organizationId = input.organizationId ?? org;
  return {
    commandType: "identity.staff.access.update",
    commandId: randomUUID(),
    idempotencyKey: input.idempotencyKey ?? `update-${randomUUID()}`,
    audit: {
      actor: { kind: "user", userId: input.actorUserId ?? owner, organizationId },
      source: "admin",
      requestId: `request-${randomUUID()}`,
      reason: "Update staff access",
      requestedAt: "2026-08-24T00:00:00.000Z",
    },
    payload: {
      organizationId,
      membershipId: input.membershipId ?? staffMembership,
      roleKey: input.roleKey ?? "front_desk",
      propertyAccessMode: "assigned",
      propertyIds: input.propertyIds ?? [property],
      permissionOverrides: { grant: [], deny: ["booking.analytics.read"] },
    },
  };
}

function statusCommand(
  input: Partial<{
    idempotencyKey: string;
    organizationId: string;
    membershipId: string;
    actorUserId: string;
    membershipStatus: "active" | "suspended";
  }> = {},
): UpdateStaffStatusCommand {
  const organizationId = input.organizationId ?? org;
  return {
    commandType: "identity.staff.status.update",
    commandId: randomUUID(),
    idempotencyKey: input.idempotencyKey ?? `status-${randomUUID()}`,
    audit: {
      actor: { kind: "user", userId: input.actorUserId ?? owner, organizationId },
      source: "admin",
      requestId: `request-${randomUUID()}`,
      reason: "Update staff status",
      requestedAt: "2026-08-24T00:00:00.000Z",
    },
    payload: {
      organizationId,
      membershipId: input.membershipId ?? staffMembership,
      membershipStatus: input.membershipStatus ?? "suspended",
    },
  };
}

function removalCommand(
  input: Partial<{
    idempotencyKey: string;
    organizationId: string;
    membershipId: string;
    actorUserId: string;
  }> = {},
): RemoveStaffCommand {
  const organizationId = input.organizationId ?? org;
  return {
    commandType: "identity.staff.remove",
    commandId: randomUUID(),
    idempotencyKey: input.idempotencyKey ?? `remove-${randomUUID()}`,
    audit: {
      actor: { kind: "user", userId: input.actorUserId ?? owner, organizationId },
      source: "admin",
      requestId: `request-${randomUUID()}`,
      reason: "Remove staff membership",
      requestedAt: "2026-08-24T00:00:00.000Z",
    },
    payload: {
      organizationId,
      membershipId: input.membershipId ?? staffMembership,
    },
  };
}

function providerResponse(
  claim: StaffInvitationDeliveryClaim,
  patch: Partial<StaffInvitationProviderResponse> = {},
): StaffInvitationProviderResponse {
  return {
    invitationId: `invitation_${claim.invitationId}`,
    email: claim.email,
    organizationId: claim.organizationId,
    inviterUserId: claim.inviterUserId,
    roleSlug: claim.roleSlug,
    state: "pending",
    expiresAt: "2099-01-01T00:00:00.000Z",
    ...patch,
  };
}

function acceptanceEvent(
  providerInvitationId: string,
  patch: Partial<StaffInvitationAcceptanceEvent> = {},
): StaffInvitationAcceptanceEvent {
  return {
    providerEventId: `event_${providerInvitationId}`,
    providerInvitationId,
    providerUserId: "user_staff_acceptance",
    providerOrganizationId: "org_staff_delivery",
    invitationEmail: "staff@example.com",
    ...patch,
  };
}

async function expectRejection(
  repository: ReturnType<typeof createPgStaffInvitationRepository>,
  invitation: CreateStaffInviteCommand,
  reason: RejectionReason,
) {
  expect(await repository.persist(invitation)).toEqual({ outcome: "rejected", reason });
}

describe.skipIf(!TEST_DATABASE_URL)("PostgreSQL staff invitation repository", () => {
  let client: pg.Client;
  let repository: ReturnType<typeof createPgStaffInvitationRepository>;
  let deliveryRepository: ReturnType<typeof createPgStaffInvitationDeliveryRepository>;
  let acceptanceRepository: ReturnType<typeof createPgStaffInvitationAcceptanceRepository>;
  let removalJobRepository: ReturnType<typeof createPgStaffRemovalJobRepository>;

  beforeAll(async () => {
    const dbName = new URL(TEST_DATABASE_URL!).pathname.replace(/^\//, "");
    if (!/(^|[_-])test([_-]|$)/i.test(dbName)) throw new Error(`Refusing database ${dbName}`);
    client = new pg.Client({ connectionString: TEST_DATABASE_URL });
    await client.connect();
    repository = createPgStaffInvitationRepository({ connectionString: TEST_DATABASE_URL! });
    deliveryRepository = createPgStaffInvitationDeliveryRepository({
      connectionString: TEST_DATABASE_URL!,
    });
    acceptanceRepository = createPgStaffInvitationAcceptanceRepository({
      connectionString: TEST_DATABASE_URL!,
    });
    removalJobRepository = createPgStaffRemovalJobRepository({
      connectionString: TEST_DATABASE_URL!,
    });
    await client.query(`
      INSERT INTO identity.users (id, email, name, status) VALUES
        ('${owner}', 'owner@example.com', 'Owner Example', 'active'), ('${otherUser}', 'other@example.com', 'Other User', 'active'),
        ('${staffUser}', 'staff@example.com', 'Staff Example', 'active')
      ON CONFLICT (id) DO NOTHING;
      INSERT INTO identity.organizations (id, kind, name, slug, status) VALUES
        ('${org}', 'hotel_group', 'Owner Org', 'owner-org', 'active'), ('${otherOrg}', 'hotel_group', 'Other Org', 'other-org', 'active')
      ON CONFLICT (id) DO NOTHING;
      INSERT INTO identity.organization_memberships (id, organization_id, user_id, status, role_key, property_access_mode, access_origin) VALUES
        ('${membership}', '${org}', '${owner}', 'active', 'hotel_owner', 'all', 'agency'),
        ('${otherMembership}', '${otherOrg}', '${otherUser}', 'active', 'hotel_owner', 'all', 'agency'),
        ('${staffMembership}', '${org}', '${staffUser}', 'active', 'housekeeping', 'assigned', 'agency')
      ON CONFLICT (id) DO NOTHING;
      INSERT INTO hotel_catalog.properties (id, public_id, display_name) VALUES
        ('${property}', 'owner-property', 'Owner Property'), ('${foreignProperty}', 'foreign-property', 'Foreign Property'),
        ('${secondProperty}', 'second-property', 'Second Property')
      ON CONFLICT (id) DO NOTHING;
      INSERT INTO identity.organization_resource_links (organization_id, product, resource_type, resource_id, relationship, status) VALUES
        ('${org}', 'hotel_catalog', 'property', '${property}', 'owner', 'active'),
        ('${org}', 'hotel_catalog', 'property', '${secondProperty}', 'owner', 'active'),
        ('${otherOrg}', 'hotel_catalog', 'property', '${foreignProperty}', 'owner', 'active')
      ON CONFLICT DO NOTHING;
      UPDATE identity.organizations SET workos_org_id = 'org_staff_delivery' WHERE id = '${org}';
      UPDATE identity.organization_memberships SET workos_membership_id = 'om_staff_delivery'
      WHERE id = '${membership}';
      INSERT INTO identity.external_identities
        (id, user_id, provider, provider_user_id, provider_email, provider_email_verified)
      VALUES ('${workosIdentity}', '${owner}', 'workos', 'user_staff_delivery',
              'owner@example.com', true)
      ON CONFLICT (id) DO UPDATE SET provider_user_id = EXCLUDED.provider_user_id;
      INSERT INTO identity.external_identities
        (id, user_id, provider, provider_user_id, provider_email, provider_email_verified)
      VALUES ('${staffIdentity}', '${staffUser}', 'workos', 'user_staff_acceptance',
              'staff@example.com', true)
      ON CONFLICT (id) DO UPDATE SET provider_user_id = EXCLUDED.provider_user_id;
    `);
    // New accounts no longer get the ready-made staff roles (VAY-2276); these fixtures are older accounts.
    await client.query(await readFile(readyMadeRoles, "utf8"), [[org, otherOrg]]);
  });

  beforeEach(async () => {
    await client.query("DELETE FROM identity.staff_invitations");
    await client.query("BEGIN");
    await client.query(
      "DELETE FROM identity.membership_delegations WHERE subject_membership_id = $1",
      [staffMembership],
    );
    await client.query(
      "UPDATE identity.organization_memberships SET access_origin = 'agency', role_definition_id = NULL WHERE id = $1",
      [staffMembership],
    );
    await client.query(
      `UPDATE identity.organization_memberships SET role_key = 'hotel_owner', access_origin = 'agency', property_access_mode = 'all',
      role_definition_id = NULL, pms_access_enabled = true, booking_access_enabled = true WHERE id = $1`,
      [membership],
    );
    await client.query(
      "DELETE FROM identity.organization_roles WHERE organization_id = $1 AND preset_key = 'agency_manager'",
      [org],
    );
    await client.query("COMMIT");
    await client.query(
      "DELETE FROM identity.organization_memberships WHERE organization_id = $1 AND user_id = $2",
      [otherOrg, staffUser],
    );
    await client.query(
      "DELETE FROM identity.membership_property_assignments WHERE membership_id = $1",
      [staffMembership],
    );
    await client.query(
      `UPDATE identity.organization_memberships
       SET status = 'active', permission_overrides = NULL, workos_membership_id = 'om_staff_delivery'
       WHERE id = $1`,
      [membership],
    );
    await client.query(`
      UPDATE identity.users SET status = 'active' WHERE id = '${owner}';
      UPDATE identity.organizations SET status = 'active', workos_org_id = 'org_staff_delivery'
      WHERE id = '${org}';
      DELETE FROM identity.external_identities WHERE id = '${ambiguousIdentity}';
      UPDATE identity.users SET status = 'active' WHERE id = '${staffUser}';
      UPDATE identity.organization_memberships
      SET status = 'active', role_key = 'housekeeping', permission_overrides = NULL,
          property_access_mode = 'assigned', workos_membership_id = 'om_staff_acceptance',
          pms_access_enabled = true, booking_access_enabled = true,
          invited_at = NULL
      WHERE id = '${staffMembership}';
      UPDATE identity.organization_memberships
      SET status = 'active', role_key = 'hotel_owner', property_access_mode = 'all'
      WHERE organization_id = '${otherOrg}' AND user_id = '${otherUser}';
      UPDATE identity.external_identities
      SET provider_user_id = 'user_staff_acceptance', provider_email = 'staff@example.com',
          last_login_at = NULL
      WHERE id = '${staffIdentity}';
      UPDATE identity.organization_resource_links SET status = 'active'
      WHERE organization_id = '${org}' AND resource_id IN ('${property}', '${secondProperty}');
    `);
  });

  afterAll(async () => {
    await removalJobRepository.close();
    await deliveryRepository.close();
    await acceptanceRepository.close();
    await repository.close();
    await client.end();
  });

  it("fails closed for invalid inviter and property scope without writes", async () => {
    await expectRejection(
      repository,
      command({ actorUserId: otherUser }),
      "inviter_not_authorized",
    );
    await client.query(
      `UPDATE identity.organization_memberships SET status = 'suspended' WHERE id = $1`,
      [membership],
    );
    await expectRejection(repository, command(), "inviter_not_authorized");
    await client.query(
      `UPDATE identity.organization_memberships SET status = 'active', permission_overrides = '{"grant":[],"deny":["pms.calendar.read"]}' WHERE id = $1`,
      [membership],
    );
    await expectRejection(repository, command(), "inviter_not_authorized");
    await client.query(
      `UPDATE identity.organization_memberships SET status = 'active', permission_overrides = '{"grant":[],"deny":["identity.staff.manage"]}' WHERE id = $1`,
      [membership],
    );
    await expectRejection(repository, command(), "inviter_not_authorized");
    await client.query(
      `UPDATE identity.organization_memberships SET permission_overrides = NULL WHERE id = $1`,
      [membership],
    );
    await expectRejection(
      repository,
      command({ propertyIds: [foreignProperty] }),
      "property_scope_invalid",
    );
    const count = await client.query(
      "SELECT count(*)::int AS count FROM identity.staff_invitations",
    );
    expect(count.rows[0]?.count).toBe(0);
  });

  it("reads actual account owners within the organization without choosing among anomalies", async () => {
    expect(await repository.listAccountAdmins(org)).toEqual([
      {
        membershipId: membership,
        name: "Owner Example",
        email: "owner@example.com",
        roleKey: "hotel_owner",
        active: true,
        revision: expect.stringMatching(/^[a-f0-9]{64}$/),
      },
    ]);
    expect(await repository.listAccountAdmins(otherOrg)).toEqual([
      expect.objectContaining({ membershipId: otherMembership }),
    ]);
    await client.query(
      "UPDATE identity.organization_memberships SET role_key = 'owner', property_access_mode = 'all' WHERE id = $1",
      [staffMembership],
    );
    expect(await repository.listAccountAdmins(org)).toHaveLength(2);
    await client.query("UPDATE identity.users SET status = 'suspended' WHERE id = $1", [owner]);
    expect(
      (await repository.listAccountAdmins(org)).find((row) => row.membershipId === membership)
        ?.active,
    ).toBe(false);
    await client.query(
      "UPDATE identity.organization_memberships SET status = 'inactive' WHERE id = ANY($1::uuid[])",
      [[membership, staffMembership]],
    );
    expect(await repository.listAccountAdmins(org)).toEqual([]);
  });

  it("lists active, pending, and deactivated staff but hides removed memberships", async () => {
    await client.query(
      `INSERT INTO identity.membership_property_assignments (membership_id, property_id)
       VALUES ($1, $2)`,
      [staffMembership, property],
    );
    await client.query("UPDATE identity.external_identities SET last_login_at = $2 WHERE id = $1", [
      staffIdentity,
      "2026-08-24T12:00:00.000Z",
    ]);
    await client.query(
      `UPDATE identity.organization_memberships
       SET role_key = 'front_desk', property_access_mode = 'all'
       WHERE organization_id = $1 AND user_id = $2`,
      [otherOrg, otherUser],
    );
    const pending = await repository.persist(
      command({ email: "pending@example.com", idempotencyKey: "pending-roster" }),
    );
    if (pending.outcome !== "created") throw new Error("expected invitation creation");

    expect(await repository.listRoster(org)).toEqual([
      {
        id: staffMembership,
        name: "Staff Example",
        email: "staff@example.com",
        roleKey: "housekeeping",
        roleDefinitionId: null,
        roleName: null,
        propertyAccessMode: "assigned",
        propertyIds: [property],
        status: "active",
        lastActiveAt: "2026-08-24T12:00:00.000Z",
      },
      {
        id: pending.invitationId,
        name: "Staff Example",
        email: "pending@example.com",
        roleKey: "front_desk",
        roleDefinitionId: null,
        roleName: null,
        propertyAccessMode: "assigned",
        propertyIds: [property],
        status: "pending",
        lastActiveAt: null,
      },
    ]);

    await client.query(
      `UPDATE identity.organization_memberships SET property_access_mode = 'all' WHERE id = $1`,
      [staffMembership],
    );
    expect((await repository.listRoster(org))[0]?.propertyIds).toEqual([property, secondProperty]);
    await client.query(
      `UPDATE identity.staff_invitations
       SET delivery_state = 'delivered', delivery_attempted_at = now(),
           provider_invitation_id = 'invitation_expired_roster', expires_at = now() - interval '1 minute'
       WHERE id = $1`,
      [pending.invitationId],
    );
    await client.query("UPDATE identity.users SET status = 'suspended' WHERE id = $1", [staffUser]);
    expect(await repository.listRoster(org)).toEqual([
      expect.objectContaining({ id: staffMembership, status: "deactivated" }),
    ]);

    await client.query(
      `UPDATE identity.organization_memberships
       SET status = 'inactive', property_access_mode = 'assigned' WHERE id = $1`,
      [staffMembership],
    );
    await client.query(
      `UPDATE identity.organization_resource_links SET status = 'suspended'
       WHERE organization_id = $1 AND resource_id = $2`,
      [org, property],
    );
    expect(await repository.listRoster(org)).toEqual([]);
  });

  it.each(["expired", "revoked"])(
    "prepares a fresh revision after a %s invitation and rejects concurrent reuse",
    async (status) => {
      expect(await repository.prepareInvitation(org, "STAFF@example.com")).toEqual({
        configurationRevision: 1,
      });
      const first = await repository.persist(command());
      if (first.outcome !== "created") throw new Error("expected invitation");
      expect(await repository.prepareInvitation(org, "staff@example.com")).toBeNull();
      await client.query(
        "UPDATE identity.staff_invitations SET status = $2, delivery_state = 'delivered', delivery_attempted_at = now(), provider_invitation_id = 'synthetic-old-invitation', expires_at = now() - interval '1 minute' WHERE id = $1",
        [first.invitationId, status],
      );
      const prepared = await repository.prepareInvitation(org, "staff@example.com");
      expect(prepared).toEqual({ configurationRevision: 2 });
      expect(await repository.prepareInvitation(otherOrg, "staff@example.com")).toEqual({
        configurationRevision: 1,
      });
      const replacement = command({
        revision: prepared!.configurationRevision,
        idempotencyKey: "replacement",
        commandId: "replacement-command",
      });
      expect(await repository.persist(replacement)).toMatchObject({ outcome: "created" });
      expect(
        await repository.persist({ ...replacement, idempotencyKey: "competing" }),
      ).toMatchObject({ outcome: "rejected", reason: "configuration_conflict" });
      expect(await repository.persist(replacement)).toMatchObject({ outcome: "idempotent_replay" });
    },
  );

  it("shows live saved-role names and all-property invitation scope", async () => {
    const invite = command({ email: "all-roster@example.com" });
    invite.payload.propertyAccessMode = "all";
    invite.payload.propertyIds = [];
    const pending = await repository.persist(invite);
    if (pending.outcome !== "created") throw new Error("expected invitation");
    const definition = await client.query(
      "SELECT id FROM identity.organization_roles WHERE organization_id = $1 AND preset_key = 'front_desk'",
      [org],
    );
    const roleId = definition.rows[0].id;
    await client.query(
      "UPDATE identity.staff_invitations SET role_definition_id = $2 WHERE id = $1",
      [pending.invitationId, roleId],
    );
    expect(
      (await repository.listRoster(org)).find((row) => row.id === pending.invitationId),
    ).toMatchObject({
      roleDefinitionId: roleId,
      roleName: "Front desk",
      propertyAccessMode: "all",
      propertyIds: [property, secondProperty],
    });
    await client.query(
      "UPDATE identity.organization_resource_links SET status = 'suspended' WHERE organization_id = $1 AND resource_id = $2",
      [org, secondProperty],
    );
    expect(
      (await repository.listRoster(org)).find((row) => row.id === pending.invitationId)
        ?.propertyIds,
    ).toEqual([property]);
  });

  it("normalizes absent overrides and rejects unsupported delegated scope", async () => {
    expect(await repository.getAccess(org, staffMembership)).toMatchObject({
      permissionOverrides: { grant: [], deny: [] },
    });
    await client.query("BEGIN");
    await client.query(
      "UPDATE identity.organization_memberships SET role_key = 'external_owner', property_access_mode = 'assigned' WHERE id = $1",
      [membership],
    );
    await client.query(
      "UPDATE identity.organization_memberships SET access_origin = 'external_owner' WHERE id = $1",
      [staffMembership],
    );
    await client.query(
      `INSERT INTO identity.membership_delegations
      (organization_id, subject_membership_id, delegator_membership_id, created_by_membership_id)
      VALUES ($1, $2, $3, $3)`,
      [org, staffMembership, membership],
    );
    await client.query("COMMIT");
    try {
      await expect(repository.getAccess(org, staffMembership)).rejects.toThrow(
        "Staff access configuration is unavailable",
      );
    } finally {
      await client.query("BEGIN");
      await client.query(
        "DELETE FROM identity.membership_delegations WHERE subject_membership_id = $1",
        [staffMembership],
      );
      await client.query(
        "UPDATE identity.organization_memberships SET access_origin = 'agency' WHERE id = $1",
        [staffMembership],
      );
      await client.query(
        "UPDATE identity.organization_memberships SET role_key = 'hotel_owner', property_access_mode = 'all' WHERE id = $1",
        [membership],
      );
      await client.query("COMMIT");
    }
  });

  it("reads saved overrides and scope without replacing them with role defaults", async () => {
    const edit = updateCommand();
    await repository.updateAccess(edit);
    expect(await repository.getAccess(org, staffMembership)).toEqual({
      membershipId: staffMembership,
      roleDefinitionId: null,
      roleDefinition: null,
      configuredPermissions: expect.arrayContaining(["pms.inbox.read", "pms.inbox.reply"]),
      revision: expect.stringMatching(/^[a-f0-9]{64}$/),
      productAccess: { pms: true, booking: true },
      roleKey: "front_desk",
      status: "active",
      propertyAccessMode: "assigned",
      propertyIds: [property],
      permissionOverrides: edit.payload.permissionOverrides,
    });
    await client.query(
      "UPDATE identity.organization_memberships SET property_access_mode = 'all', status = 'suspended' WHERE id = $1",
      [staffMembership],
    );
    expect(await repository.getAccess(org, staffMembership)).toMatchObject({
      propertyAccessMode: "all",
      status: "suspended",
      propertyIds: [property],
    });
  });

  it("reads saved role defaults and invalidates the access revision when the role changes", async () => {
    await repository.updateAccess(updateCommand());
    const roleId = randomUUID();
    try {
      await client.query(
        `INSERT INTO identity.organization_roles (id, organization_id, name, security_class, base_role_key, default_permissions)
         VALUES ($1, $2, 'Saved front desk', 'staff', 'front_desk', '["pms.inbox.read"]')`,
        [roleId, org],
      );
      await client.query(
        `UPDATE identity.organization_memberships SET role_definition_id = $2,
         permission_overrides = '{"grant":["pms.inbox.reply"],"deny":[]}' WHERE id = $1`,
        [staffMembership, roleId],
      );
      const before = (await repository.getAccess(org, staffMembership))!;
      expect(before).toMatchObject({
        roleDefinitionId: roleId,
        roleDefinition: { id: roleId, name: "Saved front desk", baseRoleKey: "front_desk" },
        configuredPermissions: ["pms.inbox.read", "pms.inbox.reply"],
      });
      await client.query(
        `UPDATE identity.organization_roles SET default_permissions = '["pms.inbox.read","pms.calendar.read"]' WHERE id = $1`,
        [roleId],
      );
      const after = (await repository.getAccess(org, staffMembership))!;
      expect(after.revision).not.toBe(before.revision);
      expect(after.configuredPermissions).toEqual([
        "pms.calendar.read",
        "pms.inbox.read",
        "pms.inbox.reply",
      ]);
      expect(await repository.updateAccess(updateCommand())).toEqual({
        outcome: "rejected",
        reason: "invalid_command",
      });
      expect(await repository.getAccess(org, staffMembership)).toEqual(after);
      await client.query(
        `UPDATE identity.organization_roles SET default_permissions = '["identity.staff.manage"]' WHERE id = $1`,
        [roleId],
      );
      await expect(repository.getAccess(org, staffMembership)).rejects.toThrow(
        "Staff access configuration is unavailable",
      );
    } finally {
      await client.query(
        "UPDATE identity.organization_memberships SET role_definition_id = NULL WHERE id = $1",
        [staffMembership],
      );
      await client.query("DELETE FROM identity.organization_roles WHERE id = $1", [roleId]);
    }
  });

  it("assigns a saved worker role atomically with role and member revision checks", async () => {
    const invitation = await deliveredInvitation(55);
    const roleId = randomUUID(),
      replacementId = randomUUID();
    try {
      for (const id of [roleId, replacementId])
        await client.query(
          `INSERT INTO identity.organization_roles (id, organization_id, name, security_class, base_role_key, default_permissions)
         VALUES ($1::uuid, $2, $1::text, 'staff', 'hotel_custom', '["pms.inbox.read"]')`,
          [id, org],
        );
      const before = (await repository.getAccess(org, staffMembership))!;
      const edit = updateCommand();
      edit.payload = {
        ...edit.payload,
        roleKey: "hotel_custom",
        roleDefinitionId: roleId,
        expectedRoleRevision: "1",
        expectedRevision: before.revision,
        permissionOverrides: { grant: ["pms.inbox.reply"], deny: [] },
      };
      for (const patch of [
        { expectedRoleRevision: "2" },
        { roleDefinitionId: randomUUID() },
        { roleKey: "front_desk" as const },
        { expectedRevision: "0".repeat(64) },
        {
          permissionOverrides: { grant: [], deny: ["pms.inbox.read"] as const },
          roleDefinitionId: undefined,
        },
      ]) {
        const invalid = { ...updateCommand(), payload: { ...edit.payload, ...patch } };
        expect(await repository.updateAccess(invalid)).toMatchObject({ outcome: "rejected" });
        expect(await repository.getAccess(org, staffMembership)).toEqual(before);
      }
      await client.query(
        "UPDATE identity.organization_memberships SET role_key = 'hotel_manager', booking_access_enabled = false WHERE id = $1",
        [membership],
      );
      expect(await repository.updateAccess(edit)).toMatchObject({
        outcome: "rejected",
        reason: "inviter_not_authorized",
      });
      await client.query(
        "UPDATE identity.organization_memberships SET role_key = 'hotel_owner', booking_access_enabled = true WHERE id = $1",
        [membership],
      );
      expect(await repository.updateAccess(edit)).toMatchObject({ outcome: "updated" });
      expect(await repository.updateAccess(edit)).toMatchObject({ outcome: "idempotent_replay" });
      const saved = (await repository.getAccess(org, staffMembership))!;
      await expectAcceptance(invitation, { outcome: "rejected", reason: "membership_protected" });
      expect(await repository.getAccess(org, staffMembership)).toEqual(saved);
      expect(saved).toMatchObject({
        roleDefinitionId: roleId,
        configuredPermissions: ["pms.inbox.read", "pms.inbox.reply"],
      });
      const switchRole = {
        ...updateCommand(),
        payload: {
          ...edit.payload,
          roleDefinitionId: replacementId,
          expectedRevision: saved.revision,
        },
      };
      expect(await repository.updateAccess(switchRole)).toMatchObject({ outcome: "updated" });
      const jobs = await client.query(
        "SELECT job_metadata FROM platform.jobs WHERE job_metadata->>'commandId' = $1",
        [switchRole.commandId],
      );
      expect(jobs.rows).toMatchObject([{ job_metadata: { reason: "role_permissions_changed" } }]);
      expect(await repository.updateAccess(edit)).toMatchObject({ outcome: "idempotent_replay" });
      expect((await repository.getAccess(org, staffMembership))!.roleDefinitionId).toBe(
        replacementId,
      );
    } finally {
      await client.query(
        "UPDATE identity.organization_memberships SET role_definition_id = NULL WHERE id = $1",
        [staffMembership],
      );
      await client.query(
        "UPDATE identity.organization_memberships SET role_key = 'hotel_owner' WHERE id = $1",
        [membership],
      );
      await client.query("DELETE FROM identity.organization_roles WHERE id = ANY($1::uuid[])", [
        [roleId, replacementId],
      ]);
    }
  });

  it("allows bounded manager status changes and rejects broader workers before removal", async () => {
    const managerRole = randomUUID(),
      workerRole = randomUUID(),
      cloneRole = randomUUID();
    try {
      await client.query(
        `INSERT INTO identity.organization_roles (id, organization_id, name, security_class, base_role_key, preset_key, default_permissions)
        VALUES ($1, $3, 'Bounded manager', 'staff', 'hotel_manager', 'agency_manager', '["identity.staff.manage","pms.calendar.read"]'),
               ($2, $3, 'Bounded worker', 'staff', 'hotel_custom', NULL, '["pms.calendar.read"]')`,
        [managerRole, workerRole, org],
      );
      await client.query(
        `INSERT INTO identity.organization_roles (id, organization_id, name, security_class, base_role_key, default_permissions)
        VALUES ($1, $2, 'Manager clone without authority', 'staff', 'hotel_manager', '["pms.calendar.read"]')`,
        [cloneRole, org],
      );
      await client.query(
        `UPDATE identity.organization_memberships SET role_key = 'hotel_manager', role_definition_id = $2, property_access_mode = 'assigned' WHERE id = $1`,
        [membership, managerRole],
      );
      await client.query(
        `UPDATE identity.organization_memberships SET role_key = 'hotel_custom', role_definition_id = $2 WHERE id = $1`,
        [staffMembership, workerRole],
      );
      await client.query(
        `INSERT INTO identity.membership_property_assignments (membership_id, property_id) VALUES ($1, $3), ($2, $3)`,
        [membership, staffMembership, property],
      );
      const beforeAccess = (await repository.getAccess(org, staffMembership))!;
      const edit = updateCommand();
      edit.payload = {
        ...edit.payload,
        roleKey: "hotel_custom",
        roleDefinitionId: workerRole,
        expectedRoleRevision: "1",
        expectedRevision: beforeAccess.revision,
        permissionOverrides: { grant: [], deny: [] },
        membershipStatus: "suspended",
      };
      for (const patch of [
        { permissionOverrides: { grant: ["pms.calendar.manage"] as const, deny: [] } },
        { propertyIds: [secondProperty] },
        { propertyAccessMode: "all" as const, propertyIds: [] },
        { roleDefinitionId: managerRole, roleKey: "hotel_manager" as const },
      ]) {
        expect(
          await repository.updateAccess({
            ...updateCommand(),
            payload: { ...edit.payload, ...patch },
          }),
        ).toMatchObject({ outcome: "rejected" });
        expect(await repository.getAccess(org, staffMembership)).toEqual(beforeAccess);
      }
      expect(await repository.updateAccess(edit)).toMatchObject({ outcome: "updated" });
      expect(await repository.updateAccess(edit)).toMatchObject({ outcome: "idempotent_replay" });
      expect(await repository.updateStatus(statusCommand())).toMatchObject({ outcome: "updated" });
      expect(
        await repository.updateStatus(statusCommand({ membershipStatus: "active" })),
      ).toMatchObject({ outcome: "updated" });
      await client.query(
        `UPDATE identity.organization_memberships SET role_definition_id = NULL,
        permission_overrides = '{"grant":["pms.calendar.read"],"deny":[]}' WHERE id = $1`,
        [staffMembership],
      );
      expect(await repository.updateStatus(statusCommand())).toMatchObject({ outcome: "updated" });
      expect(
        await repository.updateStatus(statusCommand({ membershipStatus: "active" })),
      ).toMatchObject({ outcome: "updated" });
      const invite = command({ commandId: randomUUID(), idempotencyKey: randomUUID() });
      invite.payload = {
        ...invite.payload,
        roleKey: "hotel_custom",
        roleDefinitionId: workerRole,
        expectedRoleRevision: "1",
        permissionOverrides: { grant: [], deny: [] },
      };
      for (const patch of [
        { propertyIds: [secondProperty] },
        { roleKey: "hotel_manager" as const, roleDefinitionId: managerRole },
        { permissionOverrides: { grant: ["pms.calendar.manage"] as const, deny: [] } },
      ]) {
        expect(
          await repository.persist({ ...invite, payload: { ...invite.payload, ...patch } }),
        ).toMatchObject({ outcome: "rejected" });
      }
      const created = await repository.persist(invite);
      if (created.outcome !== "created") throw new Error("Expected bounded invitation");
      const resend = command({
        commandId: randomUUID(),
        idempotencyKey: randomUUID(),
        revision: 2,
      });
      resend.payload = {
        ...invite.payload,
        configurationRevision: 2,
        expectedInvitationId: created.invitationId,
        propertyIds: [secondProperty],
      };
      expect(await repository.persist(resend)).toMatchObject({ outcome: "rejected" });
      expect(await repository.getInvitation(org, created.invitationId)).not.toBeNull();
      await client.query(
        `UPDATE identity.staff_invitations SET delivery_state = 'delivered', delivery_attempted_at = now(),
        provider_invitation_id = $2, expires_at = now() + interval '7 days' WHERE id = $1`,
        [created.invitationId, `invitation_${created.invitationId}`],
      );
      await client.query(
        `UPDATE identity.organization_roles SET default_permissions = '["identity.staff.manage"]' WHERE id = $1`,
        [managerRole],
      );
      const event = acceptanceEvent(`invitation_${created.invitationId}`);
      expect(await acceptanceRepository.reconcile(event)).toMatchObject({
        outcome: "rejected",
        reason: "invitation_access_invalid",
      });
      await client.query(
        `UPDATE identity.organization_roles SET default_permissions = '["identity.staff.manage","pms.calendar.read"]' WHERE id = $1`,
        [managerRole],
      );
      expect(await acceptanceRepository.reconcile(event)).toMatchObject({ outcome: "accepted" });
      await client.query(
        `UPDATE identity.organization_memberships SET role_key = 'hotel_manager', role_definition_id = $2,
        permission_overrides = NULL WHERE id = $1`,
        [staffMembership, cloneRole],
      );
      expect(
        await repository.updateStatus(statusCommand({ membershipStatus: "active" })),
      ).toMatchObject({ outcome: "updated" });
      await client.query(
        `UPDATE identity.organization_memberships SET role_key = 'hotel_custom', role_definition_id = $2 WHERE id = $1`,
        [staffMembership, workerRole],
      );
      expect(
        await repository.updateStatus(statusCommand({ membershipId: membership })),
      ).toMatchObject({ outcome: "rejected" });
      await client.query(
        `UPDATE identity.organization_memberships SET booking_access_enabled = false WHERE id = $1`,
        [membership],
      );
      expect(await repository.remove(removalCommand())).toMatchObject({
        outcome: "rejected",
        reason: "inviter_not_authorized",
      });
      await client.query(
        `UPDATE identity.organization_memberships SET booking_access_enabled = true WHERE id = $1`,
        [membership],
      );
      await client.query(
        `UPDATE identity.organization_roles SET default_permissions = '["pms.calendar.read","pms.calendar.manage"]' WHERE id = $1`,
        [workerRole],
      );
      expect(await repository.updateStatus(statusCommand())).toMatchObject({
        outcome: "rejected",
        reason: "inviter_not_authorized",
      });
      await client.query(
        `UPDATE identity.organization_roles SET default_permissions = '["pms.calendar.read"]' WHERE id = $1`,
        [workerRole],
      );
      await client.query(
        `UPDATE identity.membership_property_assignments SET property_id = $2 WHERE membership_id = $1`,
        [staffMembership, secondProperty],
      );
      expect(await repository.remove(removalCommand())).toMatchObject({
        outcome: "rejected",
        reason: "inviter_not_authorized",
      });
      await client.query(
        `UPDATE identity.membership_property_assignments SET property_id = $2 WHERE membership_id = $1`,
        [staffMembership, property],
      );
      expect(await repository.remove(removalCommand())).toMatchObject({ outcome: "removed" });
    } finally {
      await client.query(
        `UPDATE identity.organization_memberships SET role_definition_id = NULL WHERE id = ANY($1::uuid[])`,
        [[membership, staffMembership]],
      );
      await client.query(
        `UPDATE identity.organization_memberships SET role_key = 'hotel_owner', property_access_mode = 'all', booking_access_enabled = true WHERE id = $1`,
        [membership],
      );
      await client.query(
        `DELETE FROM identity.membership_property_assignments WHERE membership_id = $1`,
        [membership],
      );
      await client.query(
        `UPDATE identity.staff_invitations SET role_definition_id = NULL WHERE role_definition_id = ANY($1::uuid[])`,
        [[managerRole, workerRole, cloneRole]],
      );
      await client.query(`DELETE FROM identity.organization_roles WHERE id = ANY($1::uuid[])`, [
        [managerRole, workerRole, cloneRole],
      ]);
    }
  });

  it("rejects managers whose live permissions do not cover the worker", async () => {
    const roleId = randomUUID();
    try {
      await client.query(
        `INSERT INTO identity.organization_roles (id, organization_id, name, security_class, base_role_key, preset_key, default_permissions)
         VALUES ($1, $2, 'Agency manager test', 'staff', 'hotel_manager', 'agency_manager', '["identity.staff.manage"]')`,
        [roleId, org],
      );
      await client.query(
        "UPDATE identity.organization_memberships SET role_key = 'hotel_manager', role_definition_id = $2 WHERE id = $1",
        [membership, roleId],
      );
      expect(await repository.persist(command())).toMatchObject({
        outcome: "rejected",
        reason: "inviter_not_authorized",
      });
      expect(await repository.updateAccess(updateCommand())).toMatchObject({
        outcome: "rejected",
        reason: "inviter_not_authorized",
      });
      expect(await repository.updateStatus(statusCommand())).toMatchObject({
        outcome: "rejected",
        reason: "inviter_not_authorized",
      });
      expect(await repository.remove(removalCommand())).toMatchObject({
        outcome: "rejected",
        reason: "inviter_not_authorized",
      });
    } finally {
      await client.query(
        "UPDATE identity.organization_memberships SET role_key = 'hotel_owner', role_definition_id = NULL WHERE id = $1",
        [membership],
      );
      await client.query("DELETE FROM identity.organization_roles WHERE id = $1", [roleId]);
    }
  });

  it("saves dynamic scope without assignment rows and returns safely to selected properties", async () => {
    const before = (await repository.getAccess(org, staffMembership))!;
    const edit = updateCommand();
    edit.payload = {
      ...edit.payload,
      propertyAccessMode: "all",
      propertyIds: [],
      expectedRevision: before.revision,
    };
    expect(await repository.updateAccess(edit)).toMatchObject({ outcome: "updated" });
    const all = (await repository.getAccess(org, staffMembership))!;
    expect(all).toMatchObject({ propertyAccessMode: "all", propertyIds: [] });
    const restrict = updateCommand();
    restrict.payload.expectedRevision = all.revision;
    expect(await repository.updateAccess(restrict)).toMatchObject({ outcome: "updated" });
    expect(await repository.getAccess(org, staffMembership)).toMatchObject({
      propertyAccessMode: "assigned",
      propertyIds: [property],
    });
    const jobs = await client.query(
      `SELECT job_metadata FROM platform.jobs WHERE job_metadata->>'commandId' = $1`,
      [restrict.commandId],
    );
    expect(jobs.rows).toMatchObject([{ job_metadata: { reason: "property_access_removed" } }]);
    expect(await repository.updateAccess(edit)).toMatchObject({ outcome: "idempotent_replay" });
    expect((await repository.getAccess(org, staffMembership))!.propertyAccessMode).toBe("assigned");
  });

  it("rejects all-property saves without revisions or with snapshot property IDs", async () => {
    const before = (await repository.getAccess(org, staffMembership))!;
    for (const propertyIds of [[], [property]]) {
      const edit = updateCommand();
      edit.payload = {
        ...edit.payload,
        propertyAccessMode: "all",
        propertyIds,
        ...(propertyIds.length ? { expectedRevision: before.revision } : {}),
      };
      expect(await repository.updateAccess(edit)).toEqual({
        outcome: "rejected",
        reason: "invalid_command",
      });
      expect(await repository.getAccess(org, staffMembership)).toEqual(before);
    }
  });

  it("hides foreign, admin, missing and removed access targets", async () => {
    for (const [tenant, target] of [
      [otherOrg, staffMembership],
      [org, membership],
      [org, "invalid"],
    ]) {
      expect(await repository.getAccess(tenant!, target!)).toBeNull();
    }
    await client.query(
      "UPDATE identity.organization_memberships SET status = 'inactive' WHERE id = $1",
      [staffMembership],
    );
    expect(await repository.getAccess(org, staffMembership)).toBeNull();
  });

  it("rejects malformed overrides and unlinked assignments without exposing their values", async () => {
    await client.query(
      "UPDATE identity.organization_memberships SET permission_overrides = $2 WHERE id = $1",
      [staffMembership, { grant: ["private.permission"], deny: [] }],
    );
    await expect(repository.getAccess(org, staffMembership)).rejects.toThrow(
      "Staff access configuration is unavailable",
    );
    await client.query(
      "UPDATE identity.organization_memberships SET permission_overrides = NULL WHERE id = $1",
      [staffMembership],
    );
    await client.query(
      "INSERT INTO identity.membership_property_assignments (membership_id, property_id) VALUES ($1, $2)",
      [staffMembership, property],
    );
    await client.query(
      "UPDATE identity.organization_resource_links SET status = 'suspended' WHERE organization_id = $1 AND resource_id = $2",
      [org, property],
    );
    await expect(repository.getAccess(org, staffMembership)).rejects.toThrow(
      "Staff access configuration is unavailable",
    );
  });

  it("saves access and status atomically and rejects competing stale saves", async () => {
    const access = await repository.getAccess(org, staffMembership);
    const first = updateCommand();
    first.payload = {
      ...first.payload,
      expectedRevision: access!.revision,
      membershipStatus: "suspended",
      productAccess: { pms: false, booking: true },
    };
    const second = updateCommand();
    second.payload = { ...second.payload, expectedRevision: access!.revision };
    const results = await Promise.all([
      repository.updateAccess(first),
      repository.updateAccess(second),
    ]);
    expect(results.filter((result) => result.outcome === "updated")).toHaveLength(1);
    expect(results).toContainEqual({ outcome: "rejected", reason: "revision_conflict" });
    const winner = results[0]?.outcome === "updated" ? first : second;
    expect(await repository.getAccess(org, staffMembership)).toMatchObject({
      roleKey: winner.payload.roleKey,
      status: winner.payload.membershipStatus ?? "active",
      permissionOverrides: winner.payload.permissionOverrides,
      productAccess: winner.payload.productAccess ?? { pms: true, booking: true },
    });
    expect(await repository.updateAccess(winner)).toMatchObject({ outcome: "idempotent_replay" });
  });

  it("cannot reactivate a globally suspended user through combined access saves", async () => {
    const before = (await repository.getAccess(org, staffMembership))!;
    await client.query("UPDATE identity.users SET status = 'suspended' WHERE id = $1", [staffUser]);
    const edit = updateCommand();
    edit.payload = {
      ...edit.payload,
      expectedRevision: before.revision,
      membershipStatus: "active",
    };
    expect(await repository.updateAccess(edit)).toEqual({
      outcome: "rejected",
      reason: "target_not_found",
    });
    expect(await repository.getAccess(org, staffMembership)).toEqual(before);
    const sideEffects = await client.query(
      `SELECT (SELECT count(*)::int FROM platform.idempotency_keys WHERE idempotency_metadata->>'commandId' = $1) AS keys,
              (SELECT count(*)::int FROM platform.product_audit_events WHERE causation_id = $1) AS audits`,
      [edit.commandId],
    );
    expect(sideEffects.rows[0]).toEqual({ keys: 0, audits: 0 });
  });

  it("preserves product flags for legacy saves and includes them in revisions and audit", async () => {
    const before = (await repository.getAccess(org, staffMembership))!;
    const edit = updateCommand();
    edit.payload = {
      ...edit.payload,
      expectedRevision: before.revision,
      productAccess: { pms: false, booking: true },
    };
    expect(await repository.updateAccess(edit)).toMatchObject({ outcome: "updated" });
    const saved = (await repository.getAccess(org, staffMembership))!;
    expect(saved.productAccess).toEqual({ pms: false, booking: true });
    const jobs = await client.query(
      `SELECT job_metadata FROM platform.jobs WHERE job_metadata->>'commandId' = $1 AND job_type = 'pms.inbox.assignment.reconcile'`,
      [edit.commandId],
    );
    expect(jobs.rows).toMatchObject([{ job_metadata: { reason: "product_access_removed" } }]);
    expect(saved.revision).not.toBe(before.revision);
    const audit = await client.query(
      `SELECT private_payload FROM platform.product_audit_events WHERE causation_id = $1`,
      [edit.commandId],
    );
    expect(audit.rows[0].private_payload).toMatchObject({
      previous: { productAccess: { pms: true, booking: true } },
      next: { productAccess: { pms: false, booking: true } },
    });
    expect(await repository.updateAccess(updateCommand())).toMatchObject({ outcome: "updated" });
    expect((await repository.getAccess(org, staffMembership))!.productAccess).toEqual(
      saved.productAccess,
    );
    const current = (await repository.getAccess(org, staffMembership))!;
    await client.query(
      `UPDATE identity.organization_memberships SET booking_access_enabled = false WHERE id = $1`,
      [staffMembership],
    );
    expect((await repository.getAccess(org, staffMembership))!.revision).not.toBe(current.revision);
  });

  it.each([
    null,
    { pms: true },
    { pms: "true", booking: false },
    { pms: true, booking: true, extra: true },
  ])("rejects malformed product flags %j without changing access", async (productAccess) => {
    const before = (await repository.getAccess(org, staffMembership))!;
    const edit = updateCommand();
    edit.payload = {
      ...edit.payload,
      expectedRevision: before.revision,
      productAccess: productAccess as never,
    };
    expect(await repository.updateAccess(edit)).toEqual({
      outcome: "rejected",
      reason: "invalid_command",
    });
    expect(await repository.getAccess(org, staffMembership)).toEqual(before);
  });

  it("invalidates a revision after status changes and rolls back failed combined saves", async () => {
    const initial = (await repository.getAccess(org, staffMembership))!;
    await repository.updateStatus(statusCommand());
    const edit = updateCommand();
    edit.payload = {
      ...edit.payload,
      expectedRevision: initial.revision,
      membershipStatus: "active",
    };
    expect(await repository.updateAccess(edit)).toEqual({
      outcome: "rejected",
      reason: "revision_conflict",
    });
    const current = (await repository.getAccess(org, staffMembership))!;
    edit.payload = {
      ...edit.payload,
      expectedRevision: current.revision,
      propertyIds: [foreignProperty],
      productAccess: { pms: false, booking: false },
    };
    expect(await repository.updateAccess(edit)).toEqual({
      outcome: "rejected",
      reason: "property_scope_invalid",
    });
    expect(await repository.getAccess(org, staffMembership)).toEqual(current);
  });

  it("atomically updates, audits, and replays staff access", async () => {
    const edit = updateCommand();
    await expect(repository.updateAccess(edit)).resolves.toEqual({
      outcome: "updated",
      membershipId: staffMembership,
    });
    await client.query(
      "UPDATE identity.organization_resource_links SET status = 'suspended' WHERE organization_id = $1 AND resource_id = $2",
      [org, property],
    );
    await expect(repository.updateAccess({ ...edit, commandId: randomUUID() })).resolves.toEqual({
      outcome: "idempotent_replay",
      membershipId: staffMembership,
    });
    await client.query(
      "UPDATE identity.organization_resource_links SET status = 'active' WHERE organization_id = $1 AND resource_id = $2",
      [org, property],
    );
    await expect(
      repository.updateAccess({
        ...edit,
        commandId: randomUUID(),
        payload: { ...edit.payload, roleKey: "housekeeping" },
      }),
    ).resolves.toEqual({ outcome: "rejected", reason: "idempotency_conflict" });
    const stored = await client.query(
      `SELECT membership.role_key, membership.permission_overrides, membership.property_access_mode,
              ARRAY(SELECT property_id::text FROM identity.membership_property_assignments
                    WHERE membership_id = membership.id ORDER BY property_id) AS properties
       FROM identity.organization_memberships membership WHERE membership.id = $1`,
      [staffMembership],
    );
    expect(stored.rows[0]).toMatchObject({
      role_key: "front_desk",
      permission_overrides: { grant: [], deny: ["booking.analytics.read"] },
      property_access_mode: "assigned",
      properties: [property],
    });
    const audit = await client.query(
      `SELECT action, actor_user_id::text, target_resource_id, occurred_at, redacted_payload, audit_metadata
       FROM platform.product_audit_events WHERE product = 'identity' AND causation_id = $1`,
      [edit.commandId],
    );
    expect(audit.rows[0]).toMatchObject({
      action: "identity.staff.access.updated",
      actor_user_id: owner,
      target_resource_id: staffMembership,
      redacted_payload: { outcome: "updated", roleKey: "front_desk", propertyCount: 1 },
      audit_metadata: {
        requestedAt: edit.audit.requestedAt,
        actorNameSnapshot: "Owner Example",
      },
    });
    expect(audit.rows[0].occurred_at.toISOString()).not.toBe(edit.audit.requestedAt);
  });

  it("schedules one Inbox assignment reconciliation when property access is removed", async () => {
    await client.query(
      `INSERT INTO identity.membership_property_assignments (membership_id, property_id)
       VALUES ($1, $2), ($1, $3)`,
      [staffMembership, property, secondProperty],
    );
    const edit = updateCommand({ propertyIds: [property] });
    await expect(repository.updateAccess(edit)).resolves.toEqual({
      outcome: "updated",
      membershipId: staffMembership,
    });
    await expect(repository.updateAccess({ ...edit, commandId: randomUUID() })).resolves.toEqual({
      outcome: "idempotent_replay",
      membershipId: staffMembership,
    });

    const jobs = await client.query(
      `SELECT queue_name, job_type, tenant_scope, organization_id::text, resource_product,
              resource_type, resource_id, payload, job_metadata
       FROM platform.jobs
       WHERE job_type = 'pms.inbox.assignment.reconcile'
         AND job_metadata ->> 'commandId' = $1`,
      [edit.commandId],
    );
    expect(jobs.rows).toEqual([
      expect.objectContaining({
        queue_name: "pms-inbox",
        job_type: "pms.inbox.assignment.reconcile",
        tenant_scope: "organization",
        organization_id: org,
        resource_product: "pms",
        resource_type: "inbox_assignment",
        resource_id: staffMembership,
        payload: { membershipId: staffMembership },
        job_metadata: expect.objectContaining({
          commandId: edit.commandId,
          reason: "property_access_removed",
        }),
      }),
    ]);
  });

  it("fails closed for unauthorized, owner, cross-tenant, and foreign-property updates", async () => {
    await expect(
      repository.updateAccess(updateCommand({ actorUserId: otherUser })),
    ).resolves.toEqual({ outcome: "rejected", reason: "inviter_not_authorized" });
    await expect(
      repository.updateAccess(updateCommand({ membershipId: membership })),
    ).resolves.toEqual({ outcome: "rejected", reason: "target_not_found" });
    await client.query(
      "UPDATE identity.organization_memberships SET role_key = 'front_desk' WHERE id = $1",
      [otherMembership],
    );
    await expect(
      repository.updateAccess(
        updateCommand({
          membershipId: otherMembership,
        }),
      ),
    ).resolves.toEqual({ outcome: "rejected", reason: "target_not_found" });
    await expect(
      repository.updateAccess(updateCommand({ propertyIds: [foreignProperty] })),
    ).resolves.toEqual({ outcome: "rejected", reason: "property_scope_invalid" });
    expect(
      (
        await client.query("SELECT role_key FROM identity.organization_memberships WHERE id = $1", [
          staffMembership,
        ])
      ).rows[0]?.role_key,
    ).toBe("housekeeping");
  });

  it("deactivates, audits, replays, and reactivates staff without losing access settings", async () => {
    await client.query(
      "INSERT INTO identity.membership_property_assignments (membership_id, property_id) VALUES ($1, $2)",
      [staffMembership, property],
    );
    const deactivate = statusCommand();
    await expect(repository.updateStatus(deactivate)).resolves.toEqual({
      outcome: "updated",
      membershipId: staffMembership,
      membershipStatus: "suspended",
    });
    await expect(
      repository.updateStatus({ ...deactivate, commandId: randomUUID() }),
    ).resolves.toEqual({
      outcome: "idempotent_replay",
      membershipId: staffMembership,
      membershipStatus: "suspended",
    });
    await expect(
      repository.updateStatus({
        ...deactivate,
        commandId: randomUUID(),
        payload: { ...deactivate.payload, membershipStatus: "active" },
      }),
    ).resolves.toEqual({ outcome: "rejected", reason: "idempotency_conflict" });
    const stored = await client.query(
      `SELECT membership.status, membership.role_key, membership.permission_overrides,
              ARRAY(SELECT property_id::text FROM identity.membership_property_assignments
                    WHERE membership_id = membership.id ORDER BY property_id) AS properties
       FROM identity.organization_memberships membership WHERE membership.id = $1`,
      [staffMembership],
    );
    expect(stored.rows[0]).toMatchObject({
      status: "suspended",
      role_key: "housekeeping",
      permission_overrides: null,
      properties: [property],
    });
    expect((await repository.listRoster(org))[0]?.status).toBe("deactivated");
    const audit = await client.query(
      `SELECT action, actor_user_id::text, target_resource_id, redacted_payload, private_payload
       FROM platform.product_audit_events WHERE product = 'identity' AND causation_id = $1`,
      [deactivate.commandId],
    );
    expect(audit.rows[0]).toMatchObject({
      action: "identity.staff.status.updated",
      actor_user_id: owner,
      target_resource_id: staffMembership,
      redacted_payload: { outcome: "updated", membershipStatus: "suspended" },
      private_payload: {
        targetUserId: staffUser,
        previous: { membershipStatus: "active" },
        next: { membershipStatus: "suspended" },
      },
    });
    await expect(
      repository.updateStatus(statusCommand({ membershipStatus: "active" })),
    ).resolves.toMatchObject({ outcome: "updated", membershipStatus: "active" });
    expect((await repository.listRoster(org))[0]?.status).toBe("active");
  });

  it("hides unauthorized, owner, removed, cross-tenant, and globally suspended targets", async () => {
    await expect(
      repository.updateStatus(statusCommand({ actorUserId: otherUser })),
    ).resolves.toEqual({ outcome: "rejected", reason: "inviter_not_authorized" });
    await expect(
      repository.updateStatus(statusCommand({ membershipId: membership })),
    ).resolves.toEqual({ outcome: "rejected", reason: "target_not_found" });
    await client.query(
      "UPDATE identity.organization_memberships SET role_key = 'front_desk' WHERE id = $1",
      [otherMembership],
    );
    await expect(
      repository.updateStatus(statusCommand({ membershipId: otherMembership })),
    ).resolves.toEqual({ outcome: "rejected", reason: "target_not_found" });
    await client.query(
      "UPDATE identity.organization_memberships SET status = 'inactive' WHERE id = $1",
      [staffMembership],
    );
    await expect(repository.updateStatus(statusCommand())).resolves.toEqual({
      outcome: "rejected",
      reason: "target_not_found",
    });
    await client.query(
      "UPDATE identity.organization_memberships SET status = 'active' WHERE id = $1",
      [staffMembership],
    );
    await client.query("UPDATE identity.users SET status = 'suspended' WHERE id = $1", [staffUser]);
    await expect(repository.updateStatus(statusCommand())).resolves.toEqual({
      outcome: "rejected",
      reason: "target_not_found",
    });
  });

  it("removes only the selected tenant membership and durably schedules provider revocation", async () => {
    const otherStaffMembership = randomUUID();
    await client.query(
      `INSERT INTO identity.organization_memberships
         (id, organization_id, user_id, status, role_key, property_access_mode, access_origin)
       VALUES ($1, $2, $3, 'active', 'front_desk', 'assigned', 'agency')`,
      [otherStaffMembership, otherOrg, staffUser],
    );
    await client.query(
      "INSERT INTO identity.membership_property_assignments (membership_id, property_id) VALUES ($1, $2)",
      [staffMembership, property],
    );
    await client.query(
      "UPDATE identity.organization_memberships SET status = 'suspended' WHERE id = $1",
      [staffMembership],
    );
    const command = removalCommand();
    const removed = await repository.remove(command);
    expect(removed).toMatchObject({ outcome: "removed", membershipId: staffMembership });
    if (removed.outcome !== "removed") throw new Error("expected staff removal");
    await expect(repository.remove({ ...command, commandId: randomUUID() })).resolves.toEqual({
      outcome: "idempotent_replay",
      membershipId: staffMembership,
      providerRevocationJobId: removed.providerRevocationJobId,
    });

    const stored = await client.query(
      `SELECT membership.status, membership.role_key, membership.permission_overrides,
              staff.status AS user_status,
              ARRAY(SELECT property_id::text FROM identity.membership_property_assignments
                    WHERE membership_id = membership.id ORDER BY property_id) AS properties,
              (SELECT status FROM identity.organization_memberships WHERE id = $2) AS other_status
       FROM identity.organization_memberships membership
       JOIN identity.users staff ON staff.id = membership.user_id
       WHERE membership.id = $1`,
      [staffMembership, otherStaffMembership],
    );
    expect(stored.rows[0]).toMatchObject({
      status: "inactive",
      role_key: "housekeeping",
      permission_overrides: null,
      user_status: "active",
      properties: [property],
      other_status: "active",
    });
    expect(await repository.listRoster(org)).toEqual([]);
    await expect(repository.updateAccess(updateCommand())).resolves.toEqual({
      outcome: "rejected",
      reason: "target_not_found",
    });

    const job = await client.query(
      `SELECT status, queue_name, job_type, organization_id::text, resource_id, payload
       FROM platform.jobs WHERE id = $1`,
      [removed.providerRevocationJobId],
    );
    expect(job.rows[0]).toMatchObject({
      status: "pending",
      queue_name: "identity-provider",
      job_type: "workos.organization-membership.delete",
      organization_id: org,
      resource_id: staffMembership,
      payload: {
        workosMembershipId: "om_staff_acceptance",
        expectedWorkosOrganizationId: "org_staff_delivery",
        expectedWorkosUserId: "user_staff_acceptance",
      },
    });
    const audit = await client.query(
      `SELECT action, actor_user_id::text, target_resource_id, job_id::text,
              redacted_payload, private_payload
       FROM platform.product_audit_events WHERE causation_id = $1`,
      [command.commandId],
    );
    expect(audit.rows[0]).toMatchObject({
      action: "identity.staff.removed",
      actor_user_id: owner,
      target_resource_id: staffMembership,
      job_id: removed.providerRevocationJobId,
      redacted_payload: { outcome: "access_revoked", providerRevocation: "pending" },
      private_payload: {
        targetUserId: staffUser,
        previous: { membershipStatus: "suspended" },
        next: { membershipStatus: "inactive" },
      },
    });
  });

  it("fails closed for unauthorized, owner, cross-tenant, removed, and invalid removal targets", async () => {
    await expect(repository.remove(removalCommand({ actorUserId: otherUser }))).resolves.toEqual({
      outcome: "rejected",
      reason: "inviter_not_authorized",
    });
    await expect(repository.remove(removalCommand({ membershipId: membership }))).resolves.toEqual({
      outcome: "rejected",
      reason: "target_not_found",
    });
    await client.query(
      "UPDATE identity.organization_memberships SET role_key = 'front_desk' WHERE id = $1",
      [otherMembership],
    );
    await expect(
      repository.remove(removalCommand({ membershipId: otherMembership })),
    ).resolves.toEqual({ outcome: "rejected", reason: "target_not_found" });
    await client.query(
      "UPDATE identity.organization_memberships SET status = 'inactive' WHERE id = $1",
      [staffMembership],
    );
    await expect(repository.remove(removalCommand())).resolves.toEqual({
      outcome: "rejected",
      reason: "target_not_found",
    });
    await expect(
      repository.remove(removalCommand({ membershipId: "not-a-membership" })),
    ).resolves.toEqual({ outcome: "rejected", reason: "invalid_command" });
  });

  it("fences stale removal workers with a unique claim token", async () => {
    const removed = await repository.remove(removalCommand());
    if (removed.outcome !== "removed") throw new Error("expected staff removal");
    const first = await removalJobRepository.claim(removed.providerRevocationJobId);
    if (first.outcome !== "claimed") throw new Error("expected first claim");
    await client.query(
      "UPDATE platform.jobs SET locked_at = now() - interval '6 minutes' WHERE id = $1",
      [removed.providerRevocationJobId],
    );
    const second = await removalJobRepository.claim(removed.providerRevocationJobId);
    if (second.outcome !== "claimed") throw new Error("expected reclaimed job");
    expect(second.leaseToken).not.toBe(first.leaseToken);
    await expect(
      removalJobRepository.markSucceeded(
        removed.providerRevocationJobId,
        first.leaseToken,
        "deleted",
      ),
    ).resolves.toBe(false);
    await expect(
      removalJobRepository.markSucceeded(
        removed.providerRevocationJobId,
        second.leaseToken,
        "deleted",
      ),
    ).resolves.toBe(true);
  });

  it("dead-letters a stale final-attempt removal claim", async () => {
    const removed = await repository.remove(removalCommand());
    if (removed.outcome !== "removed") throw new Error("expected staff removal");
    await client.query(
      `UPDATE platform.jobs SET status = 'running', attempts_count = max_attempts,
         locked_at = now() - interval '6 minutes', locked_by = 'stale-worker' WHERE id = $1`,
      [removed.providerRevocationJobId],
    );
    await expect(removalJobRepository.claim(removed.providerRevocationJobId)).resolves.toEqual({
      outcome: "dead_lettered",
      jobId: removed.providerRevocationJobId,
    });
    expect(
      (
        await client.query("SELECT status, job_metadata FROM platform.jobs WHERE id = $1", [
          removed.providerRevocationJobId,
        ])
      ).rows[0],
    ).toMatchObject({
      status: "dead_lettered",
      job_metadata: { failureCode: "worker_lease_expired" },
    });
  });

  it("returns transient removal failures to the retry queue", async () => {
    const removed = await repository.remove(removalCommand());
    if (removed.outcome !== "removed") throw new Error("expected staff removal");
    const claim = await removalJobRepository.claim(removed.providerRevocationJobId);
    if (claim.outcome !== "claimed") throw new Error("expected removal claim");
    await expect(
      removalJobRepository.markRetryableFailure(removed.providerRevocationJobId, claim.leaseToken),
    ).resolves.toBe("pending");
  });

  it("lists only due or stale staff removal jobs", async () => {
    await client.query(
      `UPDATE platform.jobs
       SET status = 'succeeded', finished_at = now(), locked_at = NULL, locked_by = NULL
       WHERE queue_name = 'identity-provider'
         AND job_type = 'workos.organization-membership.delete'
         AND status IN ('pending', 'running')`,
    );
    const removed = await repository.remove(removalCommand());
    if (removed.outcome !== "removed") throw new Error("expected staff removal");
    await client.query(
      "UPDATE platform.jobs SET run_after = now() + interval '1 hour' WHERE id = $1",
      [removed.providerRevocationJobId],
    );
    await expect(removalJobRepository.listDueJobIds()).resolves.toEqual([]);

    await client.query(
      "UPDATE platform.jobs SET run_after = now() - interval '1 second' WHERE id = $1",
      [removed.providerRevocationJobId],
    );
    await expect(removalJobRepository.listDueJobIds()).resolves.toEqual([
      removed.providerRevocationJobId,
    ]);
    const claim = await removalJobRepository.claim(removed.providerRevocationJobId);
    if (claim.outcome !== "claimed") throw new Error("expected removal claim");
    await client.query(
      "UPDATE platform.jobs SET locked_at = now() - interval '6 minutes' WHERE id = $1",
      [removed.providerRevocationJobId],
    );
    await expect(removalJobRepository.listDueJobIds()).resolves.toEqual([
      removed.providerRevocationJobId,
    ]);
    await removalJobRepository.markSucceeded(
      removed.providerRevocationJobId,
      claim.leaseToken,
      "deleted",
    );
    await expect(removalJobRepository.listDueJobIds()).resolves.toEqual([]);
  });

  it("deletes only the expected provider membership and replays safely", async () => {
    const removed = await repository.remove(removalCommand());
    if (removed.outcome !== "removed") throw new Error("expected staff removal");
    const provider: StaffRemovalProvider = {
      getMembership: vi.fn(async (id) => ({
        id,
        organizationId: "org_staff_delivery",
        userId: "user_staff_acceptance",
      })),
      deleteMembership: vi.fn(async () => "deleted" as const),
    };
    const coordinator = createStaffRemovalCoordinator({
      repository: removalJobRepository,
      provider,
    });

    await expect(coordinator.revoke(removed.providerRevocationJobId)).resolves.toEqual({
      outcome: "revoked",
      jobId: removed.providerRevocationJobId,
    });
    await expect(coordinator.revoke(removed.providerRevocationJobId)).resolves.toEqual({
      outcome: "revoked",
      jobId: removed.providerRevocationJobId,
    });
    expect(provider.deleteMembership).toHaveBeenCalledTimes(1);
  });

  it("converges when the provider membership is already absent", async () => {
    const removed = await repository.remove(removalCommand());
    if (removed.outcome !== "removed") throw new Error("expected staff removal");
    const provider: StaffRemovalProvider = {
      getMembership: vi.fn(async () => null),
      deleteMembership: vi.fn(async () => "deleted" as const),
    };

    await expect(
      createStaffRemovalCoordinator({ repository: removalJobRepository, provider }).revoke(
        removed.providerRevocationJobId,
      ),
    ).resolves.toMatchObject({ outcome: "revoked" });
    expect(provider.deleteMembership).not.toHaveBeenCalled();
  });

  it("dead-letters missing or mismatched provider bindings without deleting", async () => {
    await client.query(
      "UPDATE identity.external_identities SET provider_user_id = NULL WHERE id = $1",
      [staffIdentity],
    );
    const missing = await repository.remove(removalCommand());
    if (missing.outcome !== "removed") throw new Error("expected staff removal");
    const provider: StaffRemovalProvider = {
      getMembership: vi.fn(async (id) => ({
        id,
        organizationId: "org_other",
        userId: "user_other",
      })),
      deleteMembership: vi.fn(async () => "deleted" as const),
    };
    const coordinator = createStaffRemovalCoordinator({
      repository: removalJobRepository,
      provider,
    });
    await expect(coordinator.revoke(missing.providerRevocationJobId)).resolves.toMatchObject({
      outcome: "reconciliation_required",
    });
    expect(provider.getMembership).not.toHaveBeenCalled();

    await client.query(
      "UPDATE identity.organization_memberships SET status = 'active' WHERE id = $1",
      [staffMembership],
    );
    await client.query(
      "UPDATE identity.external_identities SET provider_user_id = 'user_staff_acceptance' WHERE id = $1",
      [staffIdentity],
    );
    const mismatched = await repository.remove(removalCommand());
    if (mismatched.outcome !== "removed") throw new Error("expected staff removal");
    await expect(coordinator.revoke(mismatched.providerRevocationJobId)).resolves.toMatchObject({
      outcome: "reconciliation_required",
    });
    expect(provider.getMembership).toHaveBeenCalledTimes(1);
    expect(provider.deleteMembership).not.toHaveBeenCalled();
  });

  it("keeps provider failures retryable", async () => {
    const removed = await repository.remove(removalCommand());
    if (removed.outcome !== "removed") throw new Error("expected staff removal");
    const provider: StaffRemovalProvider = {
      getMembership: vi.fn().mockRejectedValueOnce(new Error("provider unavailable")),
      deleteMembership: vi.fn(async () => "deleted" as const),
    };

    await expect(
      createStaffRemovalCoordinator({ repository: removalJobRepository, provider }).revoke(
        removed.providerRevocationJobId,
      ),
    ).resolves.toMatchObject({ outcome: "pending" });
  });

  it("converges when provider deletion races with another worker", async () => {
    const removed = await repository.remove(removalCommand());
    if (removed.outcome !== "removed") throw new Error("expected staff removal");
    const provider: StaffRemovalProvider = {
      getMembership: vi.fn(async (id) => ({
        id,
        organizationId: "org_staff_delivery",
        userId: "user_staff_acceptance",
      })),
      deleteMembership: vi.fn(async () => "already_absent" as const),
    };

    await expect(
      createStaffRemovalCoordinator({ repository: removalJobRepository, provider }).revoke(
        removed.providerRevocationJobId,
      ),
    ).resolves.toMatchObject({ outcome: "revoked" });
    expect(
      (
        await client.query("SELECT job_metadata FROM platform.jobs WHERE id = $1", [
          removed.providerRevocationJobId,
        ])
      ).rows[0],
    ).toMatchObject({ job_metadata: { providerOutcome: "already_absent" } });
  });

  it("persists, normalizes, and replays one intent", async () => {
    const created = await repository.persist(command());
    if (created.outcome !== "created") throw new Error("expected invitation creation");
    await expect(repository.persist(command({ commandId: "retry" }))).resolves.toEqual({
      outcome: "idempotent_replay",
      invitationId: created.invitationId,
    });
    await expectRejection(repository, command({ roleKey: "housekeeping" }), "idempotency_conflict");
    await expectRejection(
      repository,
      command({ commandId: "other", idempotencyKey: "other" }),
      "configuration_conflict",
    );
    const row = await client.query(
      `SELECT invitation.email, invitation.provider_invitation_id,
              count(assignment.property_id)::int AS properties
       FROM identity.staff_invitations invitation
       LEFT JOIN identity.staff_invitation_property_assignments assignment ON assignment.invitation_id = invitation.id
       GROUP BY invitation.id`,
    );
    expect(row.rows[0]).toMatchObject({
      email: "staff@example.com",
      provider_invitation_id: null,
      properties: 1,
    });
  });

  it("rolls back invalid replacement and serializes concurrent replacements", async () => {
    expect((await repository.persist(command())).outcome).toBe("created");
    await expectRejection(
      repository,
      command({
        commandId: "bad",
        idempotencyKey: "bad",
        revision: 2,
        propertyIds: [foreignProperty],
      }),
      "property_scope_invalid",
    );
    expect((await client.query("SELECT status FROM identity.staff_invitations")).rows).toEqual([
      { status: "pending" },
    ]);

    const race = await Promise.all(
      [1, 2].map((revision) =>
        repository.persist(
          command({
            commandId: `race-${revision}`,
            idempotencyKey: `race-${revision}`,
            email: "race@example.com",
            revision,
          }),
        ),
      ),
    );
    expect(race.map(({ outcome }) => outcome)).toEqual(["created", "created"]);
    const states = await client.query<{ pending: number; total: number }>(
      `SELECT count(*) FILTER (WHERE status = 'pending')::int AS pending, count(*)::int AS total
       FROM identity.staff_invitations WHERE email = 'race@example.com'`,
    );
    expect(states.rows).toEqual([{ pending: 1, total: 2 }]);
  });

  it("serializes a globally repeated idempotency key across organizations", async () => {
    const results = await Promise.all([
      repository.persist(command({ email: "global@example.com" })),
      repository.persist(
        command({
          commandId: "other-command",
          organizationId: otherOrg,
          actorUserId: otherUser,
          propertyIds: [foreignProperty],
          email: "global@example.com",
        }),
      ),
    ]);
    expect(results.map((result) => result.outcome).sort()).toEqual(["created", "rejected"]);
    expect(results.find((result) => result.outcome === "rejected")).toMatchObject({
      reason: "idempotency_conflict",
    });
  });

  it("claims once and atomically records a matching provider invitation", async () => {
    const created = await repository.persist(command({ roleKey: "hotel_manager" }));
    if (created.outcome !== "created") throw new Error("expected invitation creation");
    const sendInvitation = vi.fn(async (claim: StaffInvitationDeliveryClaim) =>
      providerResponse(claim, { invitationId: ` invitation_${claim.invitationId} ` }),
    );
    const coordinator = createStaffInvitationDeliveryCoordinator({
      repository: deliveryRepository,
      provider: { sendInvitation, revokeInvitation: vi.fn(async () => "revoked" as const) },
    });

    const outcomes = await Promise.all([
      coordinator.deliver(created.invitationId),
      coordinator.deliver(created.invitationId),
    ]);
    expect(outcomes.map(({ outcome }) => outcome).sort()).toEqual(["delivered", "not_ready"]);
    expect(outcomes).toContainEqual({
      outcome: "delivered",
      invitationId: created.invitationId,
      providerInvitationId: `invitation_${created.invitationId}`,
    });
    expect(sendInvitation).toHaveBeenCalledOnce();
    expect(sendInvitation).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: "org_staff_delivery",
        inviterUserId: "user_staff_delivery",
        roleSlug: "hotel_admin",
        expiresInDays: 7,
      }),
    );
    expect(
      (
        await client.query(
          `SELECT delivery_state, provider_invitation_id FROM identity.staff_invitations WHERE id = $1`,
          [created.invitationId],
        )
      ).rows,
    ).toEqual([
      {
        delivery_state: "delivered",
        provider_invitation_id: `invitation_${created.invitationId}`,
      },
    ]);
  });

  it("quarantines provider failures and mismatched responses without retrying", async () => {
    const failed = await repository.persist(command());
    if (failed.outcome !== "created") throw new Error("expected invitation creation");
    const sendInvitation = vi
      .fn<StaffInvitationProvider["sendInvitation"]>()
      .mockRejectedValue(new Error("ambiguous provider failure"));
    const coordinator = createStaffInvitationDeliveryCoordinator({
      repository: deliveryRepository,
      provider: { sendInvitation, revokeInvitation: vi.fn(async () => "revoked" as const) },
    });

    await expect(coordinator.deliver(failed.invitationId)).resolves.toMatchObject({
      outcome: "unknown",
    });
    await expect(coordinator.deliver(failed.invitationId)).resolves.toMatchObject({
      outcome: "not_ready",
    });
    expect(sendInvitation).toHaveBeenCalledOnce();

    const mismatch = await repository.persist(
      command({ commandId: "mismatch", idempotencyKey: "mismatch", email: "mismatch@example.com" }),
    );
    if (mismatch.outcome !== "created") throw new Error("expected invitation creation");
    sendInvitation.mockReset();
    sendInvitation.mockImplementation(async (claim) =>
      providerResponse(claim, { organizationId: "org_foreign" }),
    );
    await expect(coordinator.deliver(mismatch.invitationId)).resolves.toMatchObject({
      outcome: "unknown",
    });
  });

  it("does not claim revoked, inactive, or ambiguous identity context", async () => {
    const created = await repository.persist(command());
    if (created.outcome !== "created") throw new Error("expected invitation creation");
    const provider = {
      sendInvitation: vi.fn<StaffInvitationProvider["sendInvitation"]>(),
      revokeInvitation: vi.fn<StaffInvitationProvider["revokeInvitation"]>(),
    };
    const coordinator = createStaffInvitationDeliveryCoordinator({
      repository: deliveryRepository,
      provider,
    });
    await client.query("UPDATE identity.staff_invitations SET status = 'revoked' WHERE id = $1", [
      created.invitationId,
    ]);
    await expect(coordinator.deliver(created.invitationId)).resolves.toMatchObject({
      outcome: "not_ready",
    });

    const inactive = await repository.persist(
      command({ commandId: "inactive", idempotencyKey: "inactive", email: "inactive@example.com" }),
    );
    if (inactive.outcome !== "created") throw new Error("expected invitation creation");
    await client.query(
      "UPDATE identity.organization_memberships SET status = 'suspended' WHERE id = $1",
      [membership],
    );
    await expect(coordinator.deliver(inactive.invitationId)).resolves.toMatchObject({
      outcome: "not_ready",
    });

    await client.query(
      "UPDATE identity.organization_memberships SET status = 'active' WHERE id = $1",
      [membership],
    );
    await client.query(
      `INSERT INTO identity.external_identities
         (id, user_id, provider, provider_user_id, provider_email_verified)
       VALUES ($1, $2, 'workos', 'user_staff_ambiguous', true)`,
      [ambiguousIdentity, owner],
    );
    await expect(coordinator.deliver(inactive.invitationId)).resolves.toMatchObject({
      outcome: "not_ready",
    });
    await client.query("DELETE FROM identity.external_identities WHERE id = $1", [
      ambiguousIdentity,
    ]);
    await client.query(
      "UPDATE identity.organization_memberships SET workos_membership_id = NULL WHERE id = $1",
      [membership],
    );
    await expect(coordinator.deliver(inactive.invitationId)).resolves.toMatchObject({
      outcome: "not_ready",
    });
    expect(provider.sendInvitation).not.toHaveBeenCalled();
  });

  async function deliveredInvitation(
    revision = 1,
    productAccess?: { pms: boolean; booking: boolean },
    propertyAccessMode: "assigned" | "all" = "assigned",
  ) {
    const invite = command({
      commandId: `accept-command-${revision}`,
      idempotencyKey: `accept-key-${revision}`,
      revision,
    });
    if (productAccess !== undefined) invite.payload.productAccess = productAccess;
    invite.payload.propertyAccessMode = propertyAccessMode;
    if (propertyAccessMode === "all") invite.payload.propertyIds = [];
    const created = await repository.persist(invite);
    if (created.outcome !== "created") throw new Error("expected invitation creation");
    const providerInvitationId = `invitation_${created.invitationId}`;
    await client.query(
      `UPDATE identity.staff_invitations
       SET delivery_state = 'delivered', delivery_attempted_at = now(),
           provider_invitation_id = $2, expires_at = now() + interval '7 days'
       WHERE id = $1`,
      [created.invitationId, providerInvitationId],
    );
    return { ...created, providerInvitationId };
  }

  it("shows the invitee only the current invitation, with catalog hotel names", async () => {
    const join = createPgStaffInvitationJoinRepository({ connectionString: TEST_DATABASE_URL! });
    try {
      const assigned = await deliveredInvitation();
      const current = { providerInvitationId: assigned.providerInvitationId };
      await expect(
        join.findCurrent({ ...current, workosOrganizationId: "org_staff_delivery" }),
      ).resolves.toEqual({
        email: "staff@example.com",
        inviteeName: "Staff Example",
        inviterName: "Owner Example",
        roleKey: "front_desk",
        roleName: null,
        hotelNames: ["Owner Property"],
      });
      await expect(
        join.findCurrent({ ...current, workosOrganizationId: "org_other" }),
      ).resolves.toBeNull();
      await client.query(
        "UPDATE identity.staff_invitations SET expires_at = now() - interval '1 minute' WHERE id = $1",
        [assigned.invitationId],
      );
      await expect(
        join.findCurrent({ ...current, workosOrganizationId: "org_staff_delivery" }),
      ).resolves.toBeNull();
      await client.query("UPDATE identity.staff_invitations SET status = 'revoked' WHERE id = $1", [
        assigned.invitationId,
      ]);

      const allProperties = await deliveredInvitation(2, undefined, "all");
      await expect(
        join.findCurrent({
          providerInvitationId: allProperties.providerInvitationId,
          workosOrganizationId: "org_staff_delivery",
        }),
      ).resolves.toMatchObject({ hotelNames: ["Owner Property", "Second Property"] });
      await client.query("UPDATE identity.organizations SET status = 'suspended' WHERE id = $1", [
        org,
      ]);
      await expect(
        join.findCurrent({
          providerInvitationId: allProperties.providerInvitationId,
          workosOrganizationId: "org_staff_delivery",
        }),
      ).resolves.toBeNull();
    } finally {
      await client.query("UPDATE identity.organizations SET status = 'active' WHERE id = $1", [
        org,
      ]);
      await join.close();
    }
  });

  it("verifies a joining WorkOS identity only for its own address", async () => {
    const join = createPgStaffInvitationJoinRepository({ connectionString: TEST_DATABASE_URL! });
    const verified = async () =>
      (
        await client.query<{ verified: boolean }>(
          "SELECT provider_email_verified AS verified FROM identity.external_identities WHERE id = $1",
          [staffIdentity],
        )
      ).rows[0]?.verified;
    try {
      await client.query(
        "UPDATE identity.external_identities SET provider_email_verified = false WHERE id = $1",
        [staffIdentity],
      );
      await join.markProviderEmailVerified({
        workosUserId: "user_staff_acceptance",
        email: "other@example.com",
      });
      expect(await verified()).toBe(false);
      await join.markProviderEmailVerified({
        workosUserId: "user_staff_acceptance",
        email: " Staff@Example.com ",
      });
      expect(await verified()).toBe(true);
    } finally {
      await client.query(
        "UPDATE identity.external_identities SET provider_email_verified = true WHERE id = $1",
        [staffIdentity],
      );
      await join.close();
    }
  });

  it("claims a replaced invitation's WorkOS revoke until it is confirmed", async () => {
    const first = await deliveredInvitation(1);
    const resent = await deliveredInvitation(2);
    const replaced = {
      invitationId: first.invitationId,
      providerInvitationId: first.providerInvitationId,
    };

    // Right after delivery: exactly the invitation this one replaced.
    await expect(
      deliveryRepository.claimReplacedRevocations({ replacedBy: resent.invitationId }),
    ).resolves.toEqual([replaced]);
    await expect(
      deliveryRepository.claimReplacedRevocations({ replacedBy: first.invitationId }),
    ).resolves.toEqual([]);
    // A claim is a five-minute lease: no second attempt meanwhile, from any worker.
    await expect(deliveryRepository.claimReplacedRevocations({})).resolves.toEqual([]);
    await client.query(
      `UPDATE identity.staff_invitations
       SET provider_revoke_attempted_at = now() - interval '6 minutes' WHERE id = $1`,
      [first.invitationId],
    );
    await expect(deliveryRepository.claimReplacedRevocations({})).resolves.toEqual([replaced]);

    // Confirmed revoked: never claimed again.
    await deliveryRepository.markProviderRevoked(replaced);
    await client.query(
      `UPDATE identity.staff_invitations
       SET provider_revoke_attempted_at = now() - interval '6 minutes' WHERE id = $1`,
      [first.invitationId],
    );
    await expect(deliveryRepository.claimReplacedRevocations({})).resolves.toEqual([]);

    // Not before the replacement was delivered, and not once the old invitation has expired.
    const third = await repository.persist(
      command({ commandId: "c-3", idempotencyKey: "k-3", revision: 3 }),
    );
    if (third.outcome !== "created") throw new Error("expected invitation creation");
    await expect(deliveryRepository.claimReplacedRevocations({})).resolves.toEqual([]);
    await client.query(
      `UPDATE identity.staff_invitations
       SET delivery_state = 'delivered', delivery_attempted_at = now(),
           provider_invitation_id = 'invitation_third', expires_at = now() + interval '7 days'
       WHERE id = $1`,
      [third.invitationId],
    );
    await client.query(
      "UPDATE identity.staff_invitations SET expires_at = now() - interval '1 minute' WHERE id = $1",
      [resent.invitationId],
    );
    await expect(deliveryRepository.claimReplacedRevocations({})).resolves.toEqual([]);
  });

  it("validates invitation property links without assignment update privilege", async () => {
    const invitation = await deliveredInvitation();
    const restrictedRole = `vayada_acceptance_lock_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
    await client.query(`CREATE ROLE ${restrictedRole} NOLOGIN`);
    try {
      await client.query(`GRANT ${restrictedRole} TO CURRENT_USER`);
      await client.query(`GRANT USAGE ON SCHEMA identity TO ${restrictedRole}`);
      await client.query(
        `GRANT SELECT ON identity.staff_invitation_property_assignments TO ${restrictedRole}`,
      );
      await client.query(
        `GRANT SELECT, UPDATE ON identity.organization_resource_links TO ${restrictedRole}`,
      );
      await client.query(`SET ROLE ${restrictedRole}`);
      expect(
        (
          await client.query<{ allowed: boolean }>(
            `SELECT has_table_privilege(current_user,
              'identity.staff_invitation_property_assignments', 'UPDATE') AS allowed`,
          )
        ).rows[0]?.allowed,
      ).toBe(false);
      await expect(
        loadLinkedStaffInvitationPropertyIds(client, invitation.invitationId, org),
      ).resolves.toEqual([property]);
    } finally {
      await client.query("RESET ROLE");
      await client.query(`DROP OWNED BY ${restrictedRole}`);
      await client.query(`REVOKE ${restrictedRole} FROM CURRENT_USER`);
      await client.query(`DROP ROLE ${restrictedRole}`);
    }
  });

  // VAY-2395: the scope check locked properties FOR SHARE, which needs UPDATE on them, so every
  // update failed in production with 42501 while superuser suites passed.
  it("updates staff access as the restricted identity login", async () => {
    const password = "identity_runtime_test_only";
    const existing = await client.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [
      identityRuntimeRole,
    ]);
    if (existing.rowCount) {
      await client.query(`DROP OWNED BY ${identityRuntimeRole}`);
      await client.query(`DROP ROLE ${identityRuntimeRole}`);
    }
    await client.query(
      `CREATE ROLE ${identityRuntimeRole} LOGIN PASSWORD '${password}' NOINHERIT NOBYPASSRLS`,
    );
    let restricted: ReturnType<typeof createPgStaffInvitationRepository> | undefined;
    try {
      await client.query(
        `GRANT USAGE ON SCHEMA hotel_catalog, identity, platform TO ${identityRuntimeRole}`,
      );
      for (const [table, privileges] of identityRuntimeGrants) {
        await client.query(`GRANT ${privileges} ON ${table} TO ${identityRuntimeRole}`);
      }
      const login = new URL(TEST_DATABASE_URL!);
      login.username = identityRuntimeRole;
      login.password = password;
      restricted = createPgStaffInvitationRepository({ connectionString: login.toString() });

      const update = updateCommand({ propertyIds: [secondProperty] });
      expect(await restricted.updateAccess(update)).toEqual({
        outcome: "updated",
        membershipId: staffMembership,
      });
      expect(
        (
          await client.query(
            "SELECT property_id::text FROM identity.membership_property_assignments WHERE membership_id = $1",
            [staffMembership],
          )
        ).rows,
      ).toEqual([{ property_id: secondProperty }]);
      expect(
        (
          await client.query(
            `SELECT 1 FROM platform.product_audit_events
             WHERE action = 'identity.staff.access.updated' AND target_resource_id = $1
               AND correlation_id = $2`,
            [staffMembership, update.audit.requestId],
          )
        ).rowCount,
      ).toBe(1);
      expect(
        await restricted.updateAccess(updateCommand({ propertyIds: [foreignProperty] })),
      ).toEqual({ outcome: "rejected", reason: "property_scope_invalid" });
    } finally {
      await restricted?.close();
      await client.query(`DROP OWNED BY ${identityRuntimeRole}`);
      await client.query(`DROP ROLE ${identityRuntimeRole}`);
    }
  });

  it("enqueues an unreadable PMS Inbox job as the restricted identity role", async () => {
    const restrictedRole = "vayada_next_identity_runtime";
    const idempotencyId = randomUUID();
    const jobKey = `pms.inbox.assignment.reconcile:${idempotencyId}:${staffMembership}`;
    await client.query(`CREATE ROLE ${restrictedRole} NOLOGIN`);
    const pool = new pg.Pool({ connectionString: TEST_DATABASE_URL });
    try {
      await client.query(`GRANT ${restrictedRole} TO CURRENT_USER`);
      await client.query(`GRANT USAGE ON SCHEMA platform TO ${restrictedRole}`);
      await client.query(`GRANT INSERT, SELECT ON platform.jobs TO ${restrictedRole}`);
      const restrictedClient = await pool.connect();
      try {
        await restrictedClient.query(`SET ROLE ${restrictedRole}`);
        await restrictedClient.query("BEGIN");
        const input = {
          organizationId: org,
          membershipId: staffMembership,
          idempotencyId,
          correlationId: randomUUID(),
          commandId: randomUUID(),
          reason: "role_permissions_changed" as const,
        };
        await expect(
          enqueueInboxAssignmentReconciliation(restrictedClient, input),
        ).resolves.toBeUndefined();
        expect(
          (
            await restrictedClient.query("SELECT id FROM platform.jobs WHERE job_key = $1", [
              jobKey,
            ])
          ).rows,
        ).toEqual([]);
        await expect(enqueueInboxAssignmentReconciliation(restrictedClient, input)).rejects.toThrow(
          "PMS Inbox assignment reconciliation job was not scheduled",
        );
      } finally {
        await restrictedClient.query("ROLLBACK");
        await restrictedClient.query("RESET ROLE");
        restrictedClient.release();
      }
    } finally {
      await pool.end();
      await client.query(`DROP OWNED BY ${restrictedRole}`);
      await client.query(`REVOKE ${restrictedRole} FROM CURRENT_USER`);
      await client.query(`DROP ROLE ${restrictedRole}`);
    }
  });

  it("reads saved invitation settings and rejects stale replacement requests", async () => {
    const invite = command();
    const first = await repository.persist(invite);
    if (first.outcome !== "created") throw new Error("Expected invitation");
    expect(await repository.getInvitation(otherOrg, first.invitationId)).toBeNull();
    expect(await repository.getInvitation(org, "invalid")).toBeNull();
    expect(await repository.getInvitation(org, first.invitationId)).toMatchObject({
      id: first.invitationId,
      email: invite.payload.email.trim().toLowerCase(),
      configurationRevision: 1,
      propertyIds: [property],
      permissionOverrides: invite.payload.permissionOverrides,
      roleDefinitionId: null,
      deliveryState: "ready",
    });
    const replacement = command({
      commandId: randomUUID(),
      idempotencyKey: randomUUID(),
      revision: 2,
    });
    replacement.payload.expectedInvitationId = first.invitationId;
    const second = await repository.persist(replacement);
    expect(second).toMatchObject({
      outcome: "created",
      supersededInvitationId: first.invitationId,
    });
    expect(await repository.getInvitation(org, first.invitationId)).toBeNull();
    expect(await repository.persist(replacement)).toMatchObject({ outcome: "idempotent_replay" });
    const stale = command({ commandId: randomUUID(), idempotencyKey: randomUUID(), revision: 3 });
    stale.payload.expectedInvitationId = first.invitationId;
    expect(await repository.persist(stale)).toMatchObject({
      outcome: "rejected",
      reason: "configuration_conflict",
    });
    if (second.outcome !== "created") throw new Error("Expected replacement");
    expect(await repository.getInvitation(org, second.invitationId)).not.toBeNull();
  });

  it.each(["revoked", "elapsed"])(
    "deletes unused owner roles after %s invitation history",
    async (state) => {
      const roles = createPgTeamRoleRepository({ connectionString: TEST_DATABASE_URL! });
      const roleId = randomUUID();
      try {
        await client.query(
          "INSERT INTO identity.organization_roles (id, organization_id, name, security_class, base_role_key, default_permissions) VALUES ($1, $2, 'Historical owner', 'external_owner', 'external_owner', '[\"pms.calendar.read\"]')",
          [roleId, org],
        );
        const invite = command({ commandId: randomUUID(), idempotencyKey: randomUUID() });
        invite.payload = {
          ...invite.payload,
          roleKey: "external_owner",
          roleDefinitionId: roleId,
          expectedRoleRevision: "1",
          permissionOverrides: { grant: [], deny: [] },
        };
        const created = await repository.persist(invite);
        if (created.outcome !== "created") throw new Error(JSON.stringify(created));
        await client.query(
          "UPDATE identity.staff_invitations SET status = $2, delivery_state = 'delivered', delivery_attempted_at = now(), provider_invitation_id = id::text, expires_at = now() - interval '1 day' WHERE id = $1",
          [created.invitationId, state === "revoked" ? "revoked" : "pending"],
        );
        expect(
          await roles.change({
            ...invite,
            commandId: randomUUID(),
            idempotencyKey: randomUUID(),
            payload: { organizationId: org, roleId, expectedRevision: "1", operation: "delete" },
          }),
        ).toMatchObject({ outcome: "deleted" });
        expect(
          (
            await client.query(
              "SELECT status, role_definition_id FROM identity.staff_invitations WHERE id = $1",
              [created.invitationId],
            )
          ).rows[0],
        ).toEqual({
          status: state === "revoked" ? "revoked" : "expired",
          role_definition_id: null,
        });
      } finally {
        await client.query("DELETE FROM identity.staff_invitations WHERE role_definition_id = $1", [
          roleId,
        ]);
        await client.query("DELETE FROM identity.organization_roles WHERE id = $1", [roleId]);
        await roles.close();
      }
    },
  );

  it("invites a saved external owner with assigned read-only access and protects the member from replacement", async () => {
    const role = (
      await client.query(
        "SELECT id, revision::text FROM identity.organization_roles WHERE organization_id = $1 AND preset_key = 'property_owner'",
        [org],
      )
    ).rows[0];
    const invite = command({ commandId: randomUUID(), idempotencyKey: randomUUID() });
    invite.payload = {
      ...invite.payload,
      roleKey: "external_owner",
      roleDefinitionId: role.id,
      expectedRoleRevision: role.revision,
      permissionOverrides: { grant: [], deny: [] },
    };
    for (const patch of [
      { propertyAccessMode: "all" as const, propertyIds: [] },
      { roleDefinitionId: undefined, expectedRoleRevision: undefined },
      { permissionOverrides: { grant: ["identity.staff.manage" as const], deny: [] } },
      { permissionOverrides: { grant: ["pms.settings.manage" as const], deny: [] } },
    ])
      expect(
        await repository.persist({ ...invite, payload: { ...invite.payload, ...patch } }),
      ).toMatchObject({ outcome: "rejected" });
    const created = await repository.persist(invite);
    if (created.outcome !== "created") throw new Error(JSON.stringify(created));
    expect(await repository.getInvitation(org, created.invitationId)).toMatchObject({
      roleKey: "external_owner",
      roleDefinitionId: role.id,
      propertyAccessMode: "assigned",
    });
    const sendInvitation = vi.fn(async (claim: StaffInvitationDeliveryClaim) =>
      providerResponse(claim),
    );
    const delivery = createStaffInvitationDeliveryCoordinator({
      repository: deliveryRepository,
      provider: { sendInvitation, revokeInvitation: vi.fn(async () => "revoked" as const) },
    });
    expect(await delivery.deliver(created.invitationId)).toMatchObject({ outcome: "delivered" });
    expect(sendInvitation).toHaveBeenCalledWith(
      expect.objectContaining({ roleSlug: "hotel_member" }),
    );
    expect(
      await acceptanceRepository.reconcile(acceptanceEvent(`invitation_${created.invitationId}`)),
    ).toMatchObject({ outcome: "accepted", membershipId: staffMembership });
    const saved = (await repository.getAccess(org, staffMembership))!;
    expect(saved.roleKey).toBe("external_owner");
    expect(saved.configuredPermissions.every((key) => key.endsWith(".read"))).toBe(true);
    expect(saved.configuredPermissions).not.toContain("pms.guest_contact.read");
    expect(
      (await repository.listRoster(org)).find((member) => member.id === staffMembership)?.roleKey,
    ).toBe("external_owner");
    expect(await repository.getAccess(otherOrg, staffMembership)).toBeNull();
    const update = updateCommand({ idempotencyKey: randomUUID() });
    update.payload = {
      ...update.payload,
      roleKey: "external_owner",
      roleDefinitionId: role.id,
      expectedRoleRevision: role.revision,
      expectedRevision: saved.revision,
      propertyIds: saved.propertyIds,
      permissionOverrides: { grant: [], deny: [] },
      productAccess: { pms: false, booking: true },
    };
    expect(await repository.updateAccess(update)).toMatchObject({ outcome: "updated" });
    expect(await repository.getAccess(org, staffMembership)).toMatchObject({
      productAccess: { pms: false, booking: true },
    });
    // VAY-2621: a new invitation is refused when sent; joining refuses one sent earlier (see the saved
    // worker role test).
    expect(
      await repository.persist(
        command({ commandId: randomUUID(), idempotencyKey: randomUUID(), revision: 2 }),
      ),
    ).toEqual({ outcome: "rejected", reason: "already_member" });
    expect(await repository.getAccess(org, staffMembership)).toMatchObject({
      roleKey: "external_owner",
      roleDefinitionId: role.id,
      productAccess: { pms: false, booking: true },
    });
    expect(await repository.updateStatus(statusCommand())).toMatchObject({ outcome: "updated" });
    expect(
      await repository.updateStatus(statusCommand({ membershipStatus: "active" })),
    ).toMatchObject({ outcome: "updated" });
    const managerRole = randomUUID();
    try {
      await client.query(
        "INSERT INTO identity.organization_roles (id, organization_id, name, security_class, base_role_key, preset_key, default_permissions) SELECT $1, organization_id, 'Owner ceiling manager', 'staff', 'hotel_manager', 'agency_manager', default_permissions || '[\"identity.staff.manage\"]'::jsonb FROM identity.organization_roles WHERE id = $2",
        [managerRole, role.id],
      );
      await client.query(
        "UPDATE identity.organization_memberships SET role_key = 'hotel_manager', role_definition_id = $2 WHERE id = $1",
        [membership, managerRole],
      );
      const before = await repository.getAccess(org, staffMembership);
      expect(
        await repository.updateStatus(statusCommand({ idempotencyKey: randomUUID() })),
      ).toMatchObject({ outcome: "rejected", reason: "inviter_not_authorized" });
      expect(await repository.remove(removalCommand())).toMatchObject({
        outcome: "rejected",
        reason: "inviter_not_authorized",
      });
      expect(
        await repository.updateAccess({
          ...update,
          commandId: randomUUID(),
          idempotencyKey: randomUUID(),
          payload: { ...update.payload, expectedRevision: before!.revision },
        }),
      ).toMatchObject({ outcome: "rejected", reason: "inviter_not_authorized" });
      expect(
        await repository.persist({
          ...invite,
          commandId: randomUUID(),
          idempotencyKey: randomUUID(),
          payload: { ...invite.payload, email: "new-owner@example.com" },
        }),
      ).toMatchObject({ outcome: "rejected", reason: "inviter_not_authorized" });
      expect(await repository.getAccess(org, staffMembership)).toEqual(before);
    } finally {
      await client.query(
        "UPDATE identity.organization_memberships SET role_key = 'hotel_owner', role_definition_id = NULL WHERE id = $1",
        [membership],
      );
      await client.query("DELETE FROM identity.organization_roles WHERE id = $1", [managerRole]);
    }
  });

  it("validates invitation role revisions and applies live defaults on acceptance", async () => {
    const roleId = randomUUID();
    let invitationId: string | undefined;
    try {
      await client.query(
        `INSERT INTO identity.organization_roles (id, organization_id, name, security_class, base_role_key, default_permissions)
         VALUES ($1, $2, 'Invitation role', 'staff', 'hotel_custom', '["pms.inbox.read"]')`,
        [roleId, org],
      );
      const invite = command({ commandId: randomUUID(), idempotencyKey: randomUUID() });
      invite.payload = {
        ...invite.payload,
        roleKey: "hotel_custom",
        roleDefinitionId: roleId,
        expectedRoleRevision: "1",
        permissionOverrides: { grant: ["pms.inbox.reply"], deny: [] },
      };
      for (const patch of [
        { expectedRoleRevision: "2" },
        { roleDefinitionId: randomUUID() },
        { roleKey: "front_desk" as const },
        { expectedRoleRevision: undefined },
      ]) {
        expect(
          await repository.persist({ ...invite, payload: { ...invite.payload, ...patch } }),
        ).toMatchObject({ outcome: "rejected" });
      }
      const created = await repository.persist(invite);
      expect(created.outcome).toBe("created");
      if (created.outcome !== "created") throw new Error("Expected saved role invitation");
      invitationId = created.invitationId;
      expect(await repository.getInvitation(org, invitationId)).toMatchObject({
        roleDefinitionId: roleId,
        roleDefinition: { id: roleId, revision: "1" },
      });
      await client.query(
        `UPDATE identity.staff_invitations SET delivery_state = 'delivered', delivery_attempted_at = now(), provider_invitation_id = $2, expires_at = now() + interval '7 days' WHERE id = $1`,
        [invitationId, `invitation_${invitationId}`],
      );
      await client.query(
        `UPDATE identity.organization_roles SET default_permissions = '["pms.calendar.read","pms.inbox.read"]' WHERE id = $1`,
        [roleId],
      );
      expect(await repository.persist(invite)).toMatchObject({
        outcome: "idempotent_replay",
        invitationId,
      });
      const event = acceptanceEvent(`invitation_${invitationId}`);
      expect(await acceptanceRepository.reconcile(event)).toMatchObject({
        outcome: "accepted",
        membershipId: staffMembership,
      });
      const saved = (await repository.getAccess(org, staffMembership))!;
      expect(saved).toMatchObject({
        roleDefinitionId: roleId,
        configuredPermissions: ["pms.calendar.read", "pms.inbox.read", "pms.inbox.reply"],
      });
      expect(await acceptanceRepository.reconcile(event)).toMatchObject({
        outcome: "idempotent_replay",
      });
      expect(await repository.getAccess(org, staffMembership)).toEqual(saved);
      const jobs = await client.query(
        "SELECT job_metadata FROM platform.jobs WHERE job_metadata->>'commandId' = $1",
        [event.providerEventId],
      );
      expect(jobs.rows).toMatchObject([{ job_metadata: { reason: "role_permissions_changed" } }]);
    } finally {
      await client.query(
        "UPDATE identity.organization_memberships SET role_definition_id = NULL WHERE id = $1",
        [staffMembership],
      );
      if (invitationId)
        await client.query(
          "UPDATE identity.staff_invitations SET role_definition_id = NULL WHERE id = $1",
          [invitationId],
        );
      await client.query("DELETE FROM identity.organization_roles WHERE id = $1", [roleId]);
    }
  });

  async function expectAcceptance(
    invitation: Awaited<ReturnType<typeof deliveredInvitation>>,
    expected: object,
    patch: Partial<StaffInvitationAcceptanceEvent> = {},
  ) {
    expect(
      await acceptanceRepository.reconcile(acceptanceEvent(invitation.providerInvitationId, patch)),
    ).toMatchObject(expected);
  }

  it("acceptance waits for the organization before locking its invitation", async () => {
    const invitation = await deliveredInvitation();
    await client.query("BEGIN");
    await client.query("SELECT id FROM identity.organizations WHERE id = $1 FOR UPDATE", [org]);
    const accepting = acceptanceRepository.reconcile(
      acceptanceEvent(invitation.providerInvitationId),
    );
    let result;
    try {
      let waiting = false;
      for (let attempt = 0; attempt < 100 && !waiting; attempt++) {
        await client.query("SELECT pg_stat_clear_snapshot()");
        waiting = (
          await client.query<{ waiting: boolean }>(`SELECT EXISTS (
          SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid()
            AND wait_event_type = 'Lock' AND query LIKE '%FOR UPDATE OF organization%'
        ) AS waiting`)
        ).rows[0]!.waiting;
        if (!waiting) await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(waiting).toBe(true);
      await client.query(
        "SELECT id FROM identity.staff_invitations WHERE id = $1 FOR UPDATE NOWAIT",
        [invitation.invitationId],
      );
    } finally {
      await client.query("ROLLBACK");
      result = await accepting;
    }
    expect(result).toMatchObject({ outcome: "accepted" });
  });

  it("atomically replaces staff access and leaves later edits intact on replay", async () => {
    await client.query(
      `INSERT INTO identity.membership_property_assignments (membership_id, property_id) VALUES ($1, $2)`,
      [staffMembership, secondProperty],
    );
    const invitation = await deliveredInvitation();
    expect(
      (
        await Promise.all([
          acceptanceRepository.reconcile(acceptanceEvent(invitation.providerInvitationId)),
          acceptanceRepository.reconcile(acceptanceEvent(invitation.providerInvitationId)),
        ])
      )
        .map(({ outcome }) => outcome)
        .sort(),
    ).toEqual(["accepted", "idempotent_replay"]);
    expect(
      (
        await client.query(
          `SELECT membership.status, membership.role_key, membership.permission_overrides,
              membership.property_access_mode, membership.access_origin,
              membership.workos_membership_id, membership.invited_at,
              ARRAY(SELECT property_id::text FROM identity.membership_property_assignments
                    WHERE membership_id = membership.id ORDER BY property_id) AS properties
       FROM identity.organization_memberships membership WHERE membership.id = $1`,
          [staffMembership],
        )
      ).rows[0],
    ).toMatchObject({
      status: "active",
      role_key: "front_desk",
      permission_overrides: { grant: [], deny: ["booking.analytics.read"] },
      property_access_mode: "assigned",
      access_origin: "agency",
      workos_membership_id: "om_staff_acceptance",
      invited_at: expect.any(Date),
      properties: [property],
    });
    await client.query(
      "UPDATE identity.organization_memberships SET role_key = 'housekeeping' WHERE id = $1",
      [staffMembership],
    );
    await expectAcceptance(invitation, {
      outcome: "idempotent_replay",
      membershipId: staffMembership,
    });
    expect(
      (
        await client.query("SELECT role_key FROM identity.organization_memberships WHERE id = $1", [
          staffMembership,
        ])
      ).rows[0]?.role_key,
    ).toBe("housekeeping");
  });

  it("accepts a dynamic property invitation without materializing assignments", async () => {
    const invitation = await deliveredInvitation(1, undefined, "all");
    await expectAcceptance(invitation, { outcome: "accepted" });
    expect(await repository.getAccess(org, staffMembership)).toMatchObject({
      propertyAccessMode: "all",
      propertyIds: [],
    });
  });

  it.each([
    [false, true],
    [true, false],
    [false, false],
    [true, true],
  ])(
    "copies invitation PMS=%s Booking=%s over existing member flags and preserves later edits on replay",
    async (pms, booking) => {
      const invitation = await deliveredInvitation(1, { pms, booking });
      const stored = await client.query(
        `SELECT pms_access_enabled, booking_access_enabled FROM identity.staff_invitations WHERE id = $1`,
        [invitation.invitationId],
      );
      expect(stored.rows[0]).toEqual({ pms_access_enabled: pms, booking_access_enabled: booking });
      await client.query(
        `UPDATE identity.organization_memberships SET pms_access_enabled = $2, booking_access_enabled = $3 WHERE id = $1`,
        [staffMembership, !pms, !booking],
      );
      await expectAcceptance(invitation, { outcome: "accepted" });
      expect((await repository.getAccess(org, staffMembership))!.productAccess).toEqual({
        pms,
        booking,
      });
      await client.query(
        `UPDATE identity.organization_memberships SET pms_access_enabled = $2, booking_access_enabled = $3 WHERE id = $1`,
        [staffMembership, !pms, !booking],
      );
      await expectAcceptance(invitation, { outcome: "idempotent_replay" });
      expect((await repository.getAccess(org, staffMembership))!.productAccess).toEqual({
        pms: !pms,
        booking: !booking,
      });
    },
  );

  it("includes invitation product flags in the normalized idempotency fingerprint", async () => {
    const invite = command();
    invite.payload.productAccess = { pms: false, booking: true };
    expect(await repository.persist(invite)).toMatchObject({ outcome: "created" });
    invite.payload.productAccess = { booking: true, pms: false };
    expect(await repository.persist(invite)).toMatchObject({ outcome: "idempotent_replay" });
    invite.payload.productAccess.pms = true;
    expect(await repository.persist(invite)).toEqual({
      outcome: "rejected",
      reason: "idempotency_conflict",
    });
  });

  it("creates a new membership with the invitation product restriction", async () => {
    const newUser = randomUUID();
    const newEmail = `${newUser}@example.test`;
    let invitationId: string | undefined;
    let newMembership: string | undefined;
    try {
      await client.query(
        "INSERT INTO identity.users (id, email, status) VALUES ($1, $2, 'active')",
        [newUser, newEmail],
      );
      await client.query(
        `INSERT INTO identity.external_identities (user_id, provider, provider_user_id, provider_email, provider_email_verified) VALUES ($1, 'workos', $2, $3, true)`,
        [newUser, newUser, newEmail],
      );
      const invite = command({ email: newEmail });
      invite.payload.productAccess = { pms: false, booking: true };
      const created = await repository.persist(invite);
      if (created.outcome !== "created") throw new Error("expected new invitation");
      invitationId = created.invitationId;
      await client.query(
        `UPDATE identity.staff_invitations SET delivery_state = 'delivered', delivery_attempted_at = now(), provider_invitation_id = $2, expires_at = now() + interval '7 days' WHERE id = $1`,
        [invitationId, newUser],
      );
      const accepted = await acceptanceRepository.reconcile(
        acceptanceEvent(newUser, { providerUserId: newUser, invitationEmail: newEmail }),
      );
      if (accepted.outcome !== "accepted") throw new Error("expected new membership");
      newMembership = accepted.membershipId;
      expect((await repository.getAccess(org, newMembership))!.productAccess).toEqual({
        pms: false,
        booking: true,
      });
    } finally {
      await client.query("BEGIN; SET LOCAL session_replication_role = replica");
      await client.query("DELETE FROM platform.product_audit_events WHERE actor_user_id = $1", [
        newUser,
      ]);
      await client.query(
        "DELETE FROM identity.staff_invitation_property_assignments WHERE invitation_id = $1",
        [invitationId ?? null],
      );
      await client.query("DELETE FROM identity.staff_invitations WHERE id = $1", [
        invitationId ?? null,
      ]);
      await client.query(
        "DELETE FROM identity.membership_property_assignments WHERE membership_id = $1",
        [newMembership ?? null],
      );
      await client.query("DELETE FROM identity.organization_memberships WHERE user_id = $1", [
        newUser,
      ]);
      await client.query("DELETE FROM identity.external_identities WHERE user_id = $1", [newUser]);
      await client.query("DELETE FROM identity.users WHERE id = $1", [newUser]);
      await client.query("COMMIT");
    }
  });

  // VAY-2621: removing a teammate keeps their entry, its team role and the WorkOS membership removal deleted.
  it("lets a removed teammate join again, with or without the team role they had", async () => {
    const roleId = randomUUID();
    const state = async () =>
      (
        await client.query(
          `SELECT status, role_key, role_definition_id, workos_membership_id
           FROM identity.organization_memberships WHERE id = $1`,
          [staffMembership],
        )
      ).rows[0];
    try {
      await client.query(
        `INSERT INTO identity.organization_roles (id, organization_id, name, security_class, base_role_key, default_permissions)
         VALUES ($1, $2, 'Removed role', 'staff', 'hotel_custom', '["pms.inbox.read"]')`,
        [roleId, org],
      );
      for (const [revision, teamRole, providerMembershipId] of [
        [81, roleId, "om_staff_rejoined"],
        [82, roleId, undefined],
        [83, null, "om_staff_rejoined_plain"],
      ] as const) {
        await client.query(
          `UPDATE identity.organization_memberships
           SET status = 'inactive', role_key = 'hotel_custom', role_definition_id = $2,
               workos_membership_id = 'om_staff_acceptance'
           WHERE id = $1`,
          [staffMembership, teamRole],
        );
        const invitation = await deliveredInvitation(revision);
        await expectAcceptance(
          invitation,
          { outcome: "accepted", membershipId: staffMembership },
          providerMembershipId ? { providerMembershipId } : {},
        );
        // The invitation's role and access; the new WorkOS membership, or none until WorkOS's message.
        expect(await state()).toEqual({
          status: "active",
          role_key: "front_desk",
          role_definition_id: null,
          workos_membership_id: providerMembershipId ?? null,
        });
      }
      // An active teammate keeps their WorkOS membership when no new one is read.
      const legacy = await deliveredInvitation(84);
      await expectAcceptance(legacy, { outcome: "accepted", membershipId: staffMembership });
      expect(await state()).toMatchObject({ workos_membership_id: "om_staff_rejoined_plain" });
    } finally {
      await client.query(
        "UPDATE identity.organization_memberships SET role_definition_id = NULL WHERE id = $1",
        [staffMembership],
      );
      await client.query("DELETE FROM identity.organization_roles WHERE id = $1", [roleId]);
    }
  });

  it("refuses to invite someone joining would refuse, and invites a removed teammate again", async () => {
    const roleId = randomUUID();
    try {
      await client.query(
        `INSERT INTO identity.organization_roles (id, organization_id, name, security_class, base_role_key, default_permissions)
         VALUES ($1, $2, 'Current role', 'staff', 'hotel_custom', '["pms.inbox.read"]')`,
        [roleId, org],
      );
      for (const [revision, status, roleKey, teamRole, refused] of [
        [91, "active", "hotel_custom", roleId, true],
        [92, "suspended", "housekeeping", null, true],
        [93, "active", "hotel_owner", null, true],
        [94, "inactive", "hotel_custom", roleId, false],
        [95, "active", "housekeeping", null, false],
      ] as const) {
        await client.query(
          `UPDATE identity.organization_memberships
           SET status = $2, role_key = $3, role_definition_id = $4 WHERE id = $1`,
          [staffMembership, status, roleKey, teamRole],
        );
        const result = await repository.persist(
          command({
            commandId: `already-member-${revision}`,
            idempotencyKey: `already-member-${revision}`,
            revision,
          }),
        );
        expect(result, `${status} ${roleKey}`).toMatchObject(
          refused ? { outcome: "rejected", reason: "already_member" } : { outcome: "created" },
        );
      }
    } finally {
      await client.query(
        "UPDATE identity.organization_memberships SET role_definition_id = NULL WHERE id = $1",
        [staffMembership],
      );
      await client.query("DELETE FROM identity.organization_roles WHERE id = $1", [roleId]);
    }
  });

  it("fails closed across provider, identity, membership, expiry, and access denials", async () => {
    const invitation = await deliveredInvitation();
    await expectAcceptance(
      invitation,
      { outcome: "rejected", reason: "provider_context_mismatch" },
      { providerEventId: "event_wrong_org", providerOrganizationId: "org_other" },
    );
    await client.query("DELETE FROM identity.external_identities WHERE id = $1", [staffIdentity]);
    await expectAcceptance(
      invitation,
      { outcome: "deferred", reason: "identity_not_found" },
      { providerEventId: "event_missing_user" },
    );
    await client.query(
      `INSERT INTO identity.external_identities
         (id, user_id, provider, provider_user_id, provider_email, provider_email_verified)
       VALUES ($1, $2, 'workos', 'user_staff_acceptance', 'staff@example.com', true)`,
      [staffIdentity, staffUser],
    );
    await client.query(
      "UPDATE identity.external_identities SET provider_email_verified = false WHERE id = $1",
      [staffIdentity],
    );
    await expectAcceptance(
      invitation,
      { outcome: "rejected", reason: "provider_identity_mismatch" },
      { providerEventId: "event_unverified_email" },
    );
    await client.query(
      "UPDATE identity.external_identities SET provider_email_verified = true WHERE id = $1",
      [staffIdentity],
    );
    await client.query("UPDATE identity.users SET status = 'suspended' WHERE id = $1", [staffUser]);
    await expectAcceptance(
      invitation,
      { outcome: "rejected", reason: "user_inactive" },
      { providerEventId: "event_inactive_user" },
    );
    await client.query("UPDATE identity.users SET status = 'active' WHERE id = $1", [staffUser]);
    await client.query(
      "UPDATE identity.organization_memberships SET status = 'suspended' WHERE id = $1",
      [staffMembership],
    );
    await expectAcceptance(
      invitation,
      { outcome: "rejected", reason: "membership_protected" },
      { providerEventId: "event_suspended" },
    );
    await client.query("BEGIN");
    await client.query(
      "UPDATE identity.organization_memberships SET role_key = 'external_owner', property_access_mode = 'assigned' WHERE id = $1",
      [membership],
    );
    await client.query(
      "UPDATE identity.organization_memberships SET status = 'active', access_origin = 'external_owner' WHERE id = $1",
      [staffMembership],
    );
    await client.query(
      `INSERT INTO identity.membership_delegations
         (organization_id, subject_membership_id, delegator_membership_id, created_by_membership_id)
       VALUES ($1, $2, $3, $3)`,
      [org, staffMembership, membership],
    );
    await client.query("COMMIT");
    await expectAcceptance(
      invitation,
      { outcome: "rejected", reason: "invitation_access_invalid" },
      { providerEventId: "event_external_owner_origin" },
    );
    await client.query("BEGIN");
    await client.query(
      "DELETE FROM identity.membership_delegations WHERE subject_membership_id = $1",
      [staffMembership],
    );
    await client.query(
      "UPDATE identity.organization_memberships SET access_origin = 'agency' WHERE id = $1",
      [staffMembership],
    );
    await client.query(
      "UPDATE identity.organization_memberships SET role_key = 'hotel_owner', property_access_mode = 'all' WHERE id = $1",
      [membership],
    );
    await client.query("COMMIT");
    await client.query(
      "UPDATE identity.organization_memberships SET status = 'active', role_key = 'hotel_owner' WHERE id = $1",
      [staffMembership],
    );
    await expectAcceptance(
      invitation,
      { outcome: "rejected", reason: "membership_protected" },
      { providerEventId: "event_owner" },
    );
    await client.query(
      "UPDATE identity.organization_memberships SET role_key = 'housekeeping' WHERE id = $1",
      [staffMembership],
    );
    await client.query("UPDATE identity.organizations SET status = 'suspended' WHERE id = $1", [
      org,
    ]);
    await expectAcceptance(
      invitation,
      { outcome: "rejected", reason: "organization_inactive" },
      { providerEventId: "event_inactive_org" },
    );
    await client.query("UPDATE identity.organizations SET status = 'active' WHERE id = $1", [org]);
    await client.query(
      "UPDATE identity.staff_invitations SET expires_at = now() - interval '1 minute' WHERE id = $1",
      [invitation.invitationId],
    );
    await expectAcceptance(
      invitation,
      { outcome: "rejected", reason: "invitation_expired" },
      { providerEventId: "event_expired" },
    );
    expect(
      (
        await client.query("SELECT status FROM identity.staff_invitations WHERE id = $1", [
          invitation.invitationId,
        ])
      ).rows[0]?.status,
    ).toBe("expired");

    const revoked = await deliveredInvitation(2);
    await client.query("UPDATE identity.staff_invitations SET status = 'revoked' WHERE id = $1", [
      revoked.invitationId,
    ]);
    await expectAcceptance(revoked, {
      outcome: "rejected",
      reason: "invitation_not_current",
    });

    const invalid = await deliveredInvitation(3);
    await client.query(
      `UPDATE identity.staff_invitations SET permission_overrides = '{"grant":["unknown"],"deny":[]}' WHERE id = $1`,
      [invalid.invitationId],
    );
    await expectAcceptance(invalid, { outcome: "rejected", reason: "invitation_access_invalid" });
    await client.query(
      `UPDATE identity.staff_invitations
       SET permission_overrides = '{"grant":[],"deny":["booking.analytics.read"]}' WHERE id = $1`,
      [invalid.invitationId],
    );
    await client.query(
      `UPDATE identity.organization_resource_links SET status = 'suspended'
      WHERE organization_id = $1 AND resource_id = $2`,
      [org, property],
    );
    await expectAcceptance(
      invalid,
      { outcome: "rejected", reason: "invitation_access_invalid" },
      { providerEventId: "event_unlinked_property" },
    );
  });

  it("rejects malformed provider fields without throwing", async () => {
    await expect(
      acceptanceRepository.reconcile({
        ...acceptanceEvent("malformed"),
        providerUserId: undefined,
      } as unknown as StaffInvitationAcceptanceEvent),
    ).resolves.toEqual({ outcome: "rejected", reason: "invalid_event" });
  });
});
