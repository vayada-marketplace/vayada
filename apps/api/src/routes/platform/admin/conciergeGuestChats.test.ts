import {
  createFakeVerifier,
  type IdentityRepository,
  type PermissionKey,
  type VerifiedSession,
} from "@vayada/backend-auth";
import { injectJson } from "@vayada/backend-test";
import { afterEach, describe, expect, it } from "vitest";

import type {
  ConciergeGuestDeletion,
  GuestChat,
  GuestDeletionAudit,
} from "../../../concierge/guestDeletion.js";
import { buildApp } from "../../../app.js";
import { agencyPropertyAccessRepository } from "../../../testAuthorization.js";

const session: VerifiedSession = {
  workosUserId: "workos-platform-user",
  workosOrgId: "workos-platform-org",
  sessionId: "platform-session",
  expiresAt: Math.floor(Date.now() / 1_000) + 60,
};
const CONVERSATION = "33333333-3333-4333-8333-333333333333";
const PROPERTY = "44444444-4444-4444-8444-444444444444";
const CHAT: GuestChat = {
  conversationId: CONVERSATION,
  propertyId: PROPERTY,
  hotelName: "Test Villas",
  hotelAccount: "testvillas",
  guestUsername: "mara.guest",
  guestName: "Mara",
  status: "offer_sent",
  lastGuestMessageAt: new Date("2026-12-04T09:00:00.000Z"),
  messages: 3,
};
const STAFF: PermissionKey[] = ["platform.admin.read", "platform.user.suspend"];

describe("vayada staff delete a guest's Concierge chat (VAY-2553)", () => {
  let app: ReturnType<typeof buildApp> | undefined;
  afterEach(async () => app?.close());

  const search = (payload: unknown) =>
    injectJson(app!, {
      method: "POST",
      url: "/api/platform/admin/concierge/guest-chats/search",
      headers: { authorization: "Bearer platform-token" },
      payload: payload as Record<string, unknown>,
    });
  const erase = (conversationId: string) =>
    injectJson(app!, {
      method: "POST",
      url: `/api/platform/admin/concierge/guest-chats/${conversationId}/delete`,
      headers: { authorization: "Bearer platform-token" },
    });

  it("finds chats by the username as the guest wrote it, for staff who can read", async () => {
    const target = harness();
    app = build(target, { permissions: ["platform.admin.read"] });

    const response = await search({ username: "  @Mara.Guest " });

    expect(response.statusCode).toBe(200);
    expect(response.body).toEqual({
      chats: [{ ...CHAT, lastGuestMessageAt: "2026-12-04T09:00:00.000Z" }],
      unnamed: 2,
    });
    expect(target.searched).toEqual(["mara.guest"]);
  });

  it("refuses a username Instagram can't have", async () => {
    const target = harness();
    app = build(target);
    for (const username of ["", "@", "mara guest", "x".repeat(31), 42, null])
      expect((await search({ username })).body, String(username)).toMatchObject({
        code: "invalid_instagram_username",
      });
    expect(target.searched).toEqual([]);
  });

  it("deletes for platform admins with who did it, and answers 404 when there is nothing left", async () => {
    const target = harness();
    app = build(target);

    const deleted = await erase(CONVERSATION.toUpperCase());
    expect(deleted.statusCode).toBe(200);
    expect(deleted.body).toEqual({ deleted: true, propertyId: PROPERTY });
    expect(target.erased).toEqual([
      {
        conversationId: CONVERSATION,
        audit: {
          actorUserId: "platform-user",
          actorOrganizationId: "platform-org",
          requestId: expect.any(String),
          correlationId: expect.any(String),
          requestedAt: expect.any(String),
        },
      },
    ]);

    expect((await erase("not-a-uuid")).body).toEqual({ code: "invalid_conversation_id" });
    await app.close();
    app = build(harness(null));
    const gone = await erase(CONVERSATION);
    expect(gone.statusCode).toBe(404);
    expect(gone.body).toEqual({ code: "guest_chat_not_found" });
  });

  it("lets only vayada staff search, and only platform admins delete", async () => {
    const target = harness();
    app = build(target, { permissions: ["platform.admin.read"] });
    expect((await erase(CONVERSATION)).statusCode).toBe(403);
    await app.close();
    app = build(target, { resourceAccess: false });
    expect((await search({ username: "mara.guest" })).statusCode).toBe(403);
    expect((await erase(CONVERSATION)).statusCode).toBe(403);
    await app.close();
    app = build(target, { organizationKind: "hotel_group" });
    expect((await search({ username: "mara.guest" })).statusCode).toBe(403);
    expect((await erase(CONVERSATION)).statusCode).toBe(403);
    expect([target.searched, target.erased]).toEqual([[], []]);
  });
});

function harness(result: { propertyId: string } | null = { propertyId: PROPERTY }) {
  const searched: string[] = [];
  const erased: Array<{ conversationId: string; audit: GuestDeletionAudit }> = [];
  const deletion: ConciergeGuestDeletion = {
    async find(username) {
      searched.push(username);
      return { chats: [CHAT], unnamed: 2 };
    },
    async erase(conversationId, audit) {
      erased.push({ conversationId, audit });
      return result;
    },
    async close() {},
  };
  return { deletion, searched, erased };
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
    platformConciergeGuestChats: { deletion: target.deletion },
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
