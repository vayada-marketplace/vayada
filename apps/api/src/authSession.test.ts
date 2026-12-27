import type {
  IdentityLifecycleCommand,
  IdentityLifecycleCommandBus,
  IdentityRepository,
  IdentityUser,
  TokenVerifier,
} from "@vayada/backend-auth";
import type {
  MembershipPropertyScope,
  PropertyAccessRepository,
} from "@vayada/backend-authorization";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BadRequestException } from "@workos-inc/node";

import { buildApp } from "./app.js";
import { AuthProviderUnavailableError } from "./platform/workosAuthState.js";
import type {
  AuthKitClient,
  AuthKitSession,
  AuthSurface,
  AuthSessionRouteOptions,
  AuthSurfacePolicy,
  ProductAuditEvent,
} from "./routes/authSession.js";
import type {
  AuthSessionHandoff,
  AuthSessionHandoffRepository,
} from "./platform/authSessionHandoffs.js";
import type { ApprovedPublicProfileImageRepository } from "./routes/platformMedia.js";
import type { HotelAccountInviteRepository } from "./routes/hotelAccountInvites.js";
import type { AdminTransferCoordinator } from "./platform/adminTransferCoordinator.js";

const user: IdentityUser = {
  userId: "user_platform_admin",
  email: "f.maliqi@vayada.com",
  name: "Admin Example",
  phone: "+49 89 123456",
  status: "active",
};

const session: AuthKitSession = {
  accessToken: "workos-access-token",
  sealedSession: "sealed-session",
  sessionId: "session_workos",
  organizationId: "org_workos_platform",
  user: {
    id: "user_workos_platform",
    email: "f.maliqi@vayada.com",
    emailVerified: true,
    name: "Admin Example",
  },
};

const handoffHotelSession: AuthKitSession = {
  ...session,
  accessToken: "hotel-workos-access-token",
  sealedSession: "hotel-sealed-session",
  organizationId: "org_workos_hotel_group",
  user: {
    ...session.user,
    id: "user_workos_hotel",
    email: "owner@alpenrose.example",
  },
};

describe("AuthKit session routes", () => {
  let app: ReturnType<typeof buildApp> | undefined;

  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  it.each(["/auth/workos/login", "/auth/workos/signup"])(
    "does not expose hosted AuthKit route %s",
    async (url) => {
      app = buildAuthSessionApp();

      const response = await app.inject({
        method: "GET",
        url,
      });

      expect(response.statusCode).toBe(404);
    },
  );

  it("returns hosted invitation users to the configured PMS login without forwarding the auth code", async () => {
    const authenticateWithCode = vi.fn(async () => session);
    app = buildAuthSessionApp({
      authKitClient: createAuthKitClient({ authenticateWithCode }),
      allowedOrigins: ["https://pms.localhost"],
      surfacePolicies: {
        "pms-web": {
          requiredOrganizationKind: "hotel_group",
          publicOrigin: "https://pms.localhost",
        },
      },
    });

    const response = await app.inject({
      method: "GET",
      url: "/auth/workos/callback?code=one-time-workos-code",
    });

    expect(response.statusCode).toBe(302);
    expect(response.headers.location).toBe("https://pms.localhost/login?workos_return=complete");
    expect(authenticateWithCode).toHaveBeenCalledWith(
      expect.objectContaining({ code: "one-time-workos-code" }),
    );
    expect(response.headers["cache-control"]).toContain("no-store");
    expect(response.headers["referrer-policy"]).toBe("no-referrer");
    expect(response.headers["set-cookie"]).toBeUndefined();
  });

  it("returns an error to PMS login if hosted invitation code exchange fails", async () => {
    const authenticateWithCode = vi.fn(async () => {
      throw new Error("provider-secret");
    });
    app = buildAuthSessionApp({
      authKitClient: createAuthKitClient({ authenticateWithCode }),
      allowedOrigins: ["https://pms.localhost"],
      surfacePolicies: {
        "pms-web": {
          requiredOrganizationKind: "hotel_group",
          publicOrigin: "https://pms.localhost",
        },
      },
    });

    const response = await app.inject({
      method: "GET",
      url: "/auth/workos/callback?code=one-time-workos-code",
    });

    expect(response.statusCode).toBe(302);
    expect(response.headers.location).toBe("https://pms.localhost/login?workos_return=failed");
    expect(response.headers.location).not.toContain("provider-secret");
    expect(response.headers["set-cookie"]).toBeUndefined();
  });

  it("does not exchange a hosted callback without a code", async () => {
    const authenticateWithCode = vi.fn(async () => session);
    app = buildAuthSessionApp({
      authKitClient: createAuthKitClient({ authenticateWithCode }),
      allowedOrigins: ["https://pms.localhost"],
      surfacePolicies: {
        "pms-web": {
          requiredOrganizationKind: "hotel_group",
          publicOrigin: "https://pms.localhost",
        },
      },
    });

    const response = await app.inject({ method: "GET", url: "/auth/workos/callback?error=denied" });

    expect(response.statusCode).toBe(302);
    expect(response.headers.location).toBe("https://pms.localhost/login?workos_return=failed");
    expect(authenticateWithCode).not.toHaveBeenCalled();
  });

  it("does not redirect hosted callbacks to an unconfigured origin", async () => {
    app = buildAuthSessionApp();

    const response = await app.inject({
      method: "GET",
      url: "/auth/workos/callback?code=one-time-workos-code",
    });

    expect(response.statusCode).toBe(503);
    expect(response.headers.location).toBeUndefined();
    expect(response.json()).toEqual({
      error: "invitation_return_unavailable",
      message: "Sign-in is temporarily unavailable. Please try again later.",
    });
  });

  it("keeps legacy password register absent from next-api", async () => {
    app = buildAuthSessionApp();

    const response = await app.inject({
      method: "POST",
      url: "/auth/register",
    });

    expect(response.statusCode).toBe(404);
  });

  it("binds administrator transfer reauthentication to the live first-party PMS session", async () => {
    const hotelSession: AuthKitSession = {
      ...session,
      sealedSession: "hotel-sealed-session",
      organizationId: "org_workos_hotel",
      user: { ...session.user, id: "user_workos_hotel", email: "owner@example.test" },
    };
    const adminTransfer = {
      start: vi.fn(async () => ({
        outcome: "prepared" as const,
        authorizationUrl: "https://auth.workos.test/reauthenticate",
        flowCookie: "encrypted-flow",
      })),
      completeReauthentication: vi.fn(async () => ({ proofId: "proof-id", binding: {} })),
      transfer: vi.fn(async () => ({ outcome: "transferred" as const })),
      reauthenticateWithPassword: vi.fn(async () => ({
        outcome: "verified" as const,
        proofId: "password-proof-id",
      })),
    } as unknown as AdminTransferCoordinator;
    app = buildAuthSessionApp({
      adminTransfer,
      allowedOrigins: ["https://pms.localhost"],
      authKitClient: createAuthKitClient({
        async authenticateSession() {
          return hotelSession;
        },
      }),
      tokenVerifier: createTokenVerifier(hotelSession),
      identityRepository: createIdentityRepository({
        organizationByWorkosOrgId: async () => ({
          organizationId: "org_hotel",
          workosOrgId: "org_workos_hotel",
          name: "Hotel",
          kind: "hotel_group",
          status: "active",
        }),
        activeMembership: async () => ({
          membershipId: "membership_owner",
          status: "active",
          roleKey: "hotel_owner",
          workosMembershipId: "om_owner",
          workosRoleSlugs: ["hotel_owner"],
        }),
        linkedResources: async () => [
          {
            organizationId: "org_hotel",
            product: "pms",
            resourceType: "pms_property",
            resourceId: "property",
            relationship: "owner",
            status: "active",
          },
        ],
      }),
      surfacePolicies: {
        "pms-web": {
          requiredOrganizationKind: "hotel_group",
          publicOrigin: "https://pms.localhost",
          firstPartySession: true,
          selectedOrganizationCookieName: "vayada_pms_selected_org",
          requiredResourceLink: { product: "pms", resourceType: "pms_property" },
        },
      },
    });
    const baseCookie =
      "vayada_fp_workos_session=hotel-sealed-session; vayada_fp_auth_csrf=csrf; vayada_fp_pms_selected_org=org_workos_hotel";
    const denied = await app.inject({
      method: "POST",
      url: "/auth/admin-transfer/start",
      headers: { origin: "https://pms.localhost", cookie: baseCookie },
      payload: { transfer: { complete: true } },
    });
    expect(denied.statusCode).toBe(403);
    expect(adminTransfer.start).not.toHaveBeenCalled();
    const start = await app.inject({
      method: "POST",
      url: "/auth/admin-transfer/start",
      headers: { origin: "https://pms.localhost", "x-vayada-csrf": "csrf", cookie: baseCookie },
      payload: { transfer: { complete: true } },
    });
    expect(start.statusCode).toBe(200);
    expect(start.json()).toEqual({ authorizationUrl: "https://auth.workos.test/reauthenticate" });
    const flowCookie = cookieHeader(start, "vayada_fp_admin_transfer_flow");
    expect(start.headers["set-cookie"]?.toString()).toContain("Path=/auth/admin-transfer/callback");

    const callback = await app.inject({
      method: "GET",
      url: "/auth/admin-transfer/callback?state=state&code=code",
      headers: { cookie: `${baseCookie}; ${flowCookie}` },
    });
    expect(callback.statusCode).toBe(302);
    expect(callback.headers.location).toBe(
      "https://pms.localhost/settings/team?adminTransfer=verified",
    );
    const proofCookie = cookieHeader(callback, "vayada_fp_admin_transfer_proof");
    expect(callback.headers["set-cookie"]?.toString()).toContain(
      "Path=/auth/admin-transfer/complete",
    );

    const complete = await app.inject({
      method: "POST",
      url: "/auth/admin-transfer/complete",
      headers: {
        origin: "https://pms.localhost",
        "x-vayada-csrf": "csrf",
        cookie: `${baseCookie}; ${proofCookie}`,
      },
      payload: { transfer: { complete: true } },
    });
    expect(complete.statusCode).toBe(200);
    expect(complete.json()).toEqual({ outcome: "transferred" });
    expect(complete.headers["set-cookie"]).toBeUndefined();
    expect(adminTransfer.start).toHaveBeenCalledWith(
      expect.objectContaining({ organizationId: "org_hotel", sessionId: "session_workos" }),
      { complete: true },
      "owner@example.test",
      "authkit",
    );
    expect(adminTransfer.transfer).toHaveBeenCalledWith(
      expect.objectContaining({ actorUserId: "user_platform_admin" }),
      { complete: true },
      "proof-id",
    );

    // Our own "Confirm it's you" page: Google goes straight to Google, other methods are refused.
    const csrfHeaders = {
      origin: "https://pms.localhost",
      "x-vayada-csrf": "csrf",
      cookie: baseCookie,
    };
    const google = await app.inject({
      method: "POST",
      url: "/auth/admin-transfer/start",
      headers: csrfHeaders,
      payload: { transfer: { complete: true }, method: "google" },
    });
    expect(google.statusCode).toBe(200);
    expect(adminTransfer.start).toHaveBeenLastCalledWith(
      expect.objectContaining({ sessionId: "session_workos" }),
      { complete: true },
      "owner@example.test",
      "google",
    );
    const otherMethod = await app.inject({
      method: "POST",
      url: "/auth/admin-transfer/start",
      headers: csrfHeaders,
      payload: { transfer: { complete: true }, method: "authkit" },
    });
    expect(otherMethod.statusCode).toBe(400);

    // The password check uses the live session's email and hands back the proof cookie.
    const password = await app.inject({
      method: "POST",
      url: "/auth/admin-transfer/password",
      headers: csrfHeaders,
      payload: { transfer: { complete: true }, password: "secret", email: "other@example.test" },
    });
    expect(password.statusCode).toBe(200);
    expect(password.json()).toEqual({ verified: true });
    expect(password.headers["cache-control"]).toBe("private, no-store");
    expect(cookieHeader(password, "vayada_fp_admin_transfer_proof")).toBe(
      "vayada_fp_admin_transfer_proof=password-proof-id",
    );
    expect(password.headers["set-cookie"]?.toString()).toContain(
      "Path=/auth/admin-transfer/complete",
    );
    expect(adminTransfer.reauthenticateWithPassword).toHaveBeenCalledWith(
      expect.objectContaining({
        source: expect.objectContaining({ sessionId: "session_workos" }),
        request: { complete: true },
        email: "owner@example.test",
        password: "secret",
      }),
    );
    vi.mocked(adminTransfer.reauthenticateWithPassword).mockResolvedValueOnce({
      outcome: "rejected",
      reason: "invalid_credentials",
    });
    const wrong = await app.inject({
      method: "POST",
      url: "/auth/admin-transfer/password",
      headers: csrfHeaders,
      payload: { transfer: { complete: true }, password: "wrong" },
    });
    expect(wrong.statusCode).toBe(401);
    expect(wrong.json()).toEqual({ error: "invalid_credentials", triesLeft: 4 });
    expect(wrong.headers["set-cookie"]?.toString() ?? "").not.toContain("admin_transfer_proof");
    vi.mocked(adminTransfer.reauthenticateWithPassword).mockClear();
    for (const attempt of [
      { headers: csrfHeaders, payload: { transfer: { complete: true } }, status: 400 },
      {
        headers: { origin: "https://pms.localhost", cookie: baseCookie },
        payload: { transfer: { complete: true }, password: "secret" },
        status: 403,
      },
    ]) {
      const refused = await app.inject({
        method: "POST",
        url: "/auth/admin-transfer/password",
        headers: attempt.headers,
        payload: attempt.payload,
      });
      expect(refused.statusCode).toBe(attempt.status);
    }
    expect(adminTransfer.reauthenticateWithPassword).not.toHaveBeenCalled();

    // WorkOS down: "try again", with a pause.
    vi.mocked(adminTransfer.reauthenticateWithPassword).mockResolvedValueOnce({
      outcome: "rejected",
      reason: "unavailable",
    });
    const passwordApp = app;
    const tryPassword = () =>
      passwordApp.inject({
        method: "POST",
        url: "/auth/admin-transfer/password",
        headers: csrfHeaders,
        payload: { transfer: { complete: true }, password: "wrong" },
      });
    const down = await tryPassword();
    expect(down.statusCode).toBe(503);
    expect(down.headers["retry-after"]).toBe("5");
    // Five wrong passwords per signed-in session (one above; WorkOS down gave its try back), then a
    // pause before WorkOS is asked. A try counts before WorkOS answers: guesses sent side by side
    // can't get past the cap.
    let answer!: () => void;
    const answered = new Promise<void>((resolve) => {
      answer = resolve;
    });
    vi.mocked(adminTransfer.reauthenticateWithPassword).mockClear();
    vi.mocked(adminTransfer.reauthenticateWithPassword).mockImplementation(async () => {
      await answered;
      return { outcome: "rejected", reason: "invalid_credentials" };
    });
    const sideBySide = Array.from({ length: 6 }, () => tryPassword());
    await vi.waitFor(() =>
      expect(adminTransfer.reauthenticateWithPassword).toHaveBeenCalledTimes(4),
    );
    answer();
    const answers = await Promise.all(sideBySide);
    expect(answers.map((answer) => answer.statusCode).sort()).toEqual([
      401, 401, 401, 401, 429, 429,
    ]);
    expect(adminTransfer.reauthenticateWithPassword).toHaveBeenCalledTimes(4);
    expect(answers.find((answer) => answer.statusCode === 401)!.json()).toEqual({
      error: "invalid_credentials",
      triesLeft: 0,
    });
    vi.mocked(adminTransfer.reauthenticateWithPassword).mockClear();
    const paused = await tryPassword();
    expect(paused.statusCode).toBe(429);
    expect(Number(paused.headers["retry-after"])).toBeGreaterThan(800);
    expect(adminTransfer.reauthenticateWithPassword).not.toHaveBeenCalled();
  });

  it("logs in with email and password through WorkOS and creates the AuthKit browser session", async () => {
    const auditEvents: ProductAuditEvent[] = [];
    let passwordAuthInput: Parameters<AuthKitClient["authenticateWithPassword"]>[0] | undefined;
    const hotelSession: AuthKitSession = {
      ...session,
      accessToken: "hotel-workos-access-token",
      sealedSession: "hotel-sealed-session",
      organizationId: "org_workos_hotel",
      user: {
        ...session.user,
        id: "user_workos_hotel",
        email: "hotel@example.test",
      },
    };
    app = buildAuthSessionApp({
      allowedOrigins: ["https://admin.booking.localhost"],
      cookieSecure: true,
      authKitClient: createAuthKitClient({
        async authenticateWithPassword(input) {
          passwordAuthInput = input;
          return hotelSession;
        },
      }),
      identityRepository: createIdentityRepository({
        userByProviderUserId: async () => ({
          userId: "user_hotel",
          email: "hotel@example.test",
          name: "Hotel Example",
          phone: "+49 30 123456",
          profilePictureUrl: "https://media.example/hotel.webp",
          profilePictureMediaObjectId: "media_hotel_profile",
          status: "active",
        }),
        organizationByWorkosOrgId: async () => ({
          organizationId: "org_hotel",
          workosOrgId: "org_workos_hotel",
          name: "Hotel Group",
          kind: "hotel_group",
          status: "active",
        }),
        activeMembership: async () => ({
          membershipId: "membership_hotel_owner",
          status: "active",
          roleKey: "hotel_owner",
          workosMembershipId: "om_hotel_owner",
          workosRoleSlugs: ["hotel_owner"],
        }),
      }),
      surfacePolicies: {
        "booking-admin": {
          requiredOrganizationKind: ["hotel_group"],
          publicOrigin: "https://admin.booking.localhost",
          firstPartySession: true,
        },
      },
      productAuditSink: {
        async record(event) {
          auditEvents.push(event);
        },
      },
    });

    const response = await app.inject({
      method: "POST",
      url: "/auth/password/login",
      headers: {
        origin: "https://admin.booking.localhost",
        "user-agent": "vitest",
      },
      payload: {
        email: " hotel@example.test ",
        password: "correct-password",
        surface: "booking-admin",
      },
    });

    expect(response.statusCode).toBe(200);
    expect(passwordAuthInput).toMatchObject({
      email: "hotel@example.test",
      password: "correct-password",
      userAgent: "vitest",
      ipAddress: expect.any(String),
    });
    expect(response.json()).toMatchObject({
      accessToken: "hotel-workos-access-token",
      csrfToken: expect.any(String),
      organizationId: "org_hotel",
      workosOrganizationId: "org_workos_hotel",
      organizationKind: "hotel_group",
      user: {
        id: "user_hotel",
        email: "hotel@example.test",
        name: "Hotel Example",
        phone: "+49 30 123456",
        profilePictureUrl: "https://media.example/hotel.webp",
        profilePictureMediaObjectId: "media_hotel_profile",
        workosUserId: "user_workos_hotel",
      },
    });
    expect(response.json()).not.toHaveProperty("sealedSession");
    expect(response.json()).not.toHaveProperty("clientSecret");
    expect(response.headers["set-cookie"]).toEqual(
      expect.arrayContaining([
        expect.stringContaining("vayada_fp_workos_session=hotel-sealed-session"),
        expect.stringContaining("vayada_fp_auth_csrf="),
      ]),
    );
    expect(auditEvents).toEqual([
      expect.objectContaining({
        action: "auth.login",
        authFlow: "login",
        actorUserId: "user_hotel",
        organizationId: "org_hotel",
        surface: "booking-admin",
        workosUserId: "user_workos_hotel",
      }),
    ]);
  });

  it("selects the configured platform organization when WorkOS requires a workspace", async () => {
    let selectionInput:
      | Parameters<AuthKitClient["authenticateWithOrganizationSelection"]>[0]
      | undefined;
    app = buildAuthSessionApp({
      authKitClient: createAuthKitClient({
        async authenticateWithPassword() {
          throw {
            code: "organization_selection_required",
            pending_authentication_token: "pending_platform_selection",
            organizations: [
              { id: "org_workos_hotel_group", name: "Hotel Group" },
              { id: "org_workos_platform", name: "Vayada Platform" },
            ],
          };
        },
        async authenticateWithOrganizationSelection(input) {
          selectionInput = input;
          return session;
        },
      }),
    });

    const response = await app.inject({
      method: "POST",
      url: "/auth/password/login",
      headers: {
        origin: "https://admin.localhost",
        "user-agent": "vitest",
      },
      payload: {
        email: "f.maliqi@vayada.com",
        password: "correct-password",
        surface: "platform-admin",
        organizationId: "org_workos_platform",
      },
    });

    expect(response.statusCode).toBe(200);
    expect(selectionInput).toEqual({
      organizationId: "org_workos_platform",
      pendingAuthenticationToken: "pending_platform_selection",
      ipAddress: expect.any(String),
      userAgent: "vitest",
    });
    expect(response.json()).toMatchObject({
      organizationId: "org_platform",
      workosOrganizationId: "org_workos_platform",
      organizationKind: "platform",
    });
  });

  it("does not select a platform organization that WorkOS did not offer", async () => {
    const authenticateWithOrganizationSelection = vi.fn();
    app = buildAuthSessionApp({
      authKitClient: createAuthKitClient({
        async authenticateWithPassword() {
          throw {
            code: "organization_selection_required",
            pending_authentication_token: "pending_platform_selection",
            organizations: [{ id: "org_workos_hotel_group", name: "Hotel Group" }],
          };
        },
        authenticateWithOrganizationSelection,
      }),
    });

    const response = await app.inject({
      method: "POST",
      url: "/auth/password/login",
      headers: { origin: "https://admin.localhost" },
      payload: {
        email: "f.maliqi@vayada.com",
        password: "correct-password",
        surface: "platform-admin",
        organizationId: "org_workos_platform",
      },
    });

    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({ state: "organization_selection_required" });
    expect(authenticateWithOrganizationSelection).not.toHaveBeenCalled();
  });

  it.each([
    "allowed",
    "unoffered",
    "inactive",
    "wrong_surface",
    "mismatched_session",
    "direct_mismatched_session",
  ])("guards requested Marketplace password workspace: %s", async (scenario) => {
    const select = vi.fn(async () => ({
      ...session,
      organizationId: scenario === "mismatched_session" ? "org_other" : "org_hotel",
    }));
    app = buildAuthSessionApp({
      allowedOrigins: ["https://admin.booking.localhost"],
      surfacePolicies: {
        "booking-admin": {
          requiredOrganizationKind: "hotel_group",
          firstPartySession: true,
          publicOrigin: "https://admin.booking.localhost",
        },
      },
      identityRepository: createIdentityRepository({
        organizationByWorkosOrgId: async (id) => ({
          organizationId: id,
          workosOrgId: id,
          name: id,
          kind: scenario === "wrong_surface" ? "platform" : "hotel_group",
          status: "active",
        }),
        activeMembership: async () =>
          scenario === "inactive"
            ? null
            : {
                membershipId: "membership",
                workosMembershipId: "om_membership",
                status: "active",
                roleKey: "hotel_owner",
                workosRoleSlugs: [],
              },
      }),
      authKitClient: createAuthKitClient({
        async authenticateWithPassword() {
          if (scenario === "direct_mismatched_session")
            return { ...session, organizationId: "org_other" };
          throw {
            code: "organization_selection_required",
            pending_authentication_token: "pending-secret",
            organizations: [
              { id: "org_hotel", name: "Hotel" },
              { id: "org_other", name: "Other" },
            ],
          };
        },
        authenticateWithOrganizationSelection: select,
      }),
    });
    const response = await app.inject({
      method: "POST",
      url: "/auth/password/login",
      headers: { origin: "https://admin.booking.localhost" },
      payload: {
        email: "owner@example.test",
        password: "password",
        surface: "booking-admin",
        organizationId: scenario === "unoffered" ? "org_unoffered" : "org_hotel",
      },
    });
    expect(response.statusCode, response.body).toBe(scenario === "allowed" ? 200 : 403);
    if (scenario === "unoffered") expect(select).not.toHaveBeenCalled();
    if (scenario === "allowed") {
      expect(response.json()).toMatchObject({ workosOrganizationId: "org_hotel" });
      expect(response.headers["set-cookie"]).toBeDefined();
      expect(response.body).not.toContain("pending-secret");
    }
  });

  it("starts Google OAuth with a signed callback state", async () => {
    let authorizationInput: Parameters<AuthKitClient["getAuthorizationUrl"]>[0] | undefined;
    app = buildAuthSessionApp({
      allowedOrigins: ["https://admin.booking.localhost"],
      surfacePolicies: {
        "booking-admin": {
          requiredOrganizationKind: ["hotel_group"],
        },
      },
      authKitClient: createAuthKitClient({
        getAuthorizationUrl(input) {
          authorizationInput = input;
          return `https://auth.workos.test/google?state=${encodeURIComponent(input.state)}`;
        },
      }),
    });

    const response = await app.inject({
      method: "GET",
      url:
        "/auth/oauth/google/start?surface=booking-admin&flow=login" +
        "&return_to=https%3A%2F%2Fadmin.booking.localhost%2Flogin%3Fauth%3Dcallback" +
        "&error_return_to=https%3A%2F%2Fadmin.booking.localhost%2Flogin",
      headers: { host: "api.localhost", "x-forwarded-proto": "https" },
    });

    expect(response.statusCode).toBe(302);
    expect(response.headers.location).toContain("https://auth.workos.test/google");
    expect(String(response.headers["set-cookie"])).toContain("vayada_oauth_state=");
    expect(authorizationInput).toMatchObject({
      provider: "GoogleOAuth",
      redirectUri: "https://api.localhost/auth/oauth/google/callback",
    });
  });

  it.each([
    ["platform-admin", "https://admin.localhost"],
    ["booking-admin", "https://admin.booking.localhost"],
    ["pms-web", "https://pms.localhost"],
  ] as const)("uses the configured first-party callback for %s", async (surface, publicOrigin) => {
    let authorizationInput: Parameters<AuthKitClient["getAuthorizationUrl"]>[0] | undefined;
    app = buildAuthSessionApp({
      allowedOrigins: [publicOrigin],
      cookieSecure: true,
      authKitClient: createAuthKitClient({
        getAuthorizationUrl(input) {
          authorizationInput = input;
          return "https://auth.workos.test/google";
        },
      }),
      surfacePolicies: {
        [surface]: {
          requiredOrganizationKind: "platform",
          publicOrigin,
          firstPartySession: true,
        },
      },
    });

    const url = new URL(publicOrigin);
    const response = await app.inject({
      method: "GET",
      url:
        `/auth/oauth/google/start?surface=${surface}&flow=login` +
        `&return_to=${encodeURIComponent(`${publicOrigin}/login?auth=callback`)}` +
        `&error_return_to=${encodeURIComponent(`${publicOrigin}/login`)}`,
      headers: {
        "x-forwarded-host": `${url.host}, attacker.example`,
        "x-forwarded-proto": `${url.protocol.slice(0, -1)}, http`,
      },
    });

    expect(response.statusCode).toBe(302);
    expect(authorizationInput?.redirectUri).toBe(`${publicOrigin}/auth/oauth/google/callback`);
    const stateCookie = (response.headers["set-cookie"] as string[]).find((value) =>
      value.startsWith("vayada_fp_oauth_state="),
    );
    expect(stateCookie).toContain("Path=/auth");
    expect(stateCookie).toContain("SameSite=Lax");
    expect(stateCookie).toContain("HttpOnly");
    expect(stateCookie).toContain("Secure");
    expect(stateCookie).not.toContain("Domain=");
  });

  it.each([
    { host: "attacker.example", proto: "https" },
    { host: "api.localhost", proto: "javascript" },
    { host: "attacker.example, api.localhost", proto: "https, http" },
  ])("rejects untrusted forwarded callback origin $host/$proto", async ({ host, proto }) => {
    const getAuthorizationUrl = vi.fn(() => "https://auth.workos.test/google");
    app = buildAuthSessionApp({
      allowedOrigins: ["https://admin.booking.localhost"],
      authKitClient: createAuthKitClient({ getAuthorizationUrl }),
      surfacePolicies: {
        "booking-admin": {
          requiredOrganizationKind: ["hotel_group"],
          publicOrigin: "https://admin.booking.localhost",
          firstPartySession: true,
        },
      },
    });

    const response = await app.inject({
      method: "GET",
      url:
        "/auth/oauth/google/start?surface=booking-admin&flow=login" +
        "&return_to=https%3A%2F%2Fadmin.booking.localhost%2Flogin" +
        "&error_return_to=https%3A%2F%2Fadmin.booking.localhost%2Flogin",
      headers: { "x-forwarded-host": host, "x-forwarded-proto": proto },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ error: "invalid_callback_origin" });
    expect(getAuthorizationUrl).not.toHaveBeenCalled();
  });

  it("rejects a callback delivered through the wrong public origin", async () => {
    let state = "";
    const authenticateWithCode = vi.fn(async () => session);
    app = buildAuthSessionApp({
      allowedOrigins: ["https://admin.booking.localhost"],
      authKitClient: createAuthKitClient({
        getAuthorizationUrl(input) {
          state = input.state;
          return "https://auth.workos.test/google";
        },
        authenticateWithCode,
      }),
      surfacePolicies: {
        "booking-admin": {
          requiredOrganizationKind: ["hotel_group"],
          publicOrigin: "https://admin.booking.localhost",
          firstPartySession: true,
        },
      },
    });
    const start = await app.inject({
      method: "GET",
      url:
        "/auth/oauth/google/start?surface=booking-admin&flow=login" +
        "&return_to=https%3A%2F%2Fadmin.booking.localhost%2Flogin" +
        "&error_return_to=https%3A%2F%2Fadmin.booking.localhost%2Flogin",
      headers: {
        "x-forwarded-host": "admin.booking.localhost",
        "x-forwarded-proto": "https",
      },
    });
    const callback = await app.inject({
      method: "GET",
      url: `/auth/oauth/google/callback?code=google-code&state=${encodeURIComponent(state)}`,
      headers: {
        cookie: cookieHeader(start, "vayada_fp_oauth_state"),
        "x-forwarded-host": "attacker.example",
        "x-forwarded-proto": "https",
      },
    });

    expect(callback.statusCode).toBe(400);
    expect(callback.json()).toEqual({ error: "invalid_callback_origin" });
    expect(authenticateWithCode).not.toHaveBeenCalled();
  });

  it("filters password workspace choices to active organizations allowed on the surface", async () => {
    app = buildAuthSessionApp({
      allowedOrigins: ["https://pms.localhost"],
      surfacePolicies: {
        "pms-web": { requiredOrganizationKind: "hotel_group" },
      },
      identityRepository: createIdentityRepository({
        organizationByWorkosOrgId: async (id) => {
          if (id === "org_hotel") {
            return {
              organizationId: "hotel",
              workosOrgId: id,
              name: "Hotel Group",
              kind: "hotel_group",
              status: "active",
            };
          }
          if (id === "org_inactive") {
            return {
              organizationId: "inactive",
              workosOrgId: id,
              name: "Inactive Hotel",
              kind: "hotel_group",
              status: "suspended",
            };
          }
          if (id === "org_platform") {
            return {
              organizationId: "platform",
              workosOrgId: id,
              name: "Platform",
              kind: "platform",
              status: "active",
            };
          }
          return null;
        },
      }),
      authKitClient: createAuthKitClient({
        async authenticateWithPassword() {
          throw {
            code: "organization_selection_required",
            pending_authentication_token: "pending-secret",
            organizations: [
              { id: "org_hotel", name: "Hotel Group" },
              { id: "org_inactive", name: "Inactive Hotel" },
              { id: "org_platform", name: "Platform" },
              { id: "org_unmapped", name: "Unmapped" },
            ],
          };
        },
      }),
    });

    const response = await app.inject({
      method: "POST",
      url: "/auth/password/login",
      headers: { origin: "https://pms.localhost" },
      payload: {
        email: "owner@example.test",
        password: "correct-password",
        surface: "pms-web",
      },
    });

    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({
      state: "organization_selection_required",
      organizations: [{ id: "org_hotel", name: "Hotel Group" }],
    });
  });

  it("uses host-only HttpOnly cookies and response CSRF tokens in first-party mode", async () => {
    app = buildAuthSessionApp({
      cookieSecure: true,
      cookieDomain: ".localhost",
      surfacePolicies: {
        "platform-admin": {
          requiredOrganizationKind: "platform",
          publicOrigin: "https://admin.localhost",
          firstPartySession: true,
        },
      },
    });

    const login = await app.inject({
      method: "POST",
      url: "/auth/password/login",
      headers: { origin: "https://admin.localhost" },
      payload: {
        email: "f.maliqi@vayada.com",
        password: "correct-password",
        surface: "platform-admin",
      },
    });

    expect(login.statusCode).toBe(200);
    const csrfToken = login.json().csrfToken as string;
    expect(csrfToken).toEqual(expect.any(String));
    const loginCookies = login.headers["set-cookie"] as string[];
    for (const [activeCookieName, legacyCookieName] of [
      ["vayada_fp_workos_session", "vayada_workos_session"],
      ["vayada_fp_auth_csrf", "vayada_auth_csrf"],
    ]) {
      const cookie = loginCookies.find(
        (value) => value.startsWith(`${activeCookieName}=`) && !value.includes("Domain="),
      );
      const legacyCleanup = loginCookies.find(
        (value) => value.startsWith(`${legacyCookieName}=`) && value.includes("Domain=.localhost"),
      );
      expect(cookie).toContain("Path=/auth");
      expect(cookie).toContain("SameSite=Lax");
      expect(cookie).toContain("HttpOnly");
      expect(cookie).toContain("Secure");
      expect(cookie).not.toContain("Domain=");
      expect(legacyCleanup).toContain("Max-Age=0");
    }

    const refresh = await app.inject({
      method: "POST",
      url: "/auth/session/refresh",
      headers: {
        cookie: [
          cookieHeader(login, "vayada_fp_workos_session"),
          cookieHeader(login, "vayada_fp_auth_csrf"),
        ].join("; "),
        origin: "https://admin.localhost",
        "x-vayada-csrf": csrfToken,
      },
      payload: { surface: "platform-admin" },
    });

    expect(refresh.statusCode).toBe(200);
    expect(refresh.json().csrfToken).toBe(csrfToken);
  });

  // VAY-2604: WorkOS slow or down gets a clear "try again" (503), never a hang or a sign-out.
  it("answers 'try again' with 503 when WorkOS times out during a password sign-in", async () => {
    app = buildAuthSessionApp({
      authKitClient: createAuthKitClient({
        async authenticateWithPassword() {
          // The shape @workos-inc/node 10.x throws when its own timeout fires.
          throw Object.assign(new Error("Request timeout after 4000ms"), {
            status: 408,
            error: "Request timeout",
          });
        },
      }),
    });

    const response = await app.inject({
      method: "POST",
      url: "/auth/password/login",
      headers: { origin: "https://admin.localhost" },
      payload: {
        email: "f.maliqi@vayada.com",
        password: "correct-password",
        surface: "platform-admin",
      },
    });

    expect(response.statusCode).toBe(503);
    expect(response.headers["retry-after"]).toBe("5");
    expect(response.json()).toEqual({
      state: "auth_unavailable",
      message: "Signing in is taking longer than usual. Please try again in a moment.",
    });
    expect(response.headers["set-cookie"]).toBeUndefined();
  });

  it("answers 503, not 403, when WorkOS is unavailable while the sign-in resolves the account", async () => {
    app = buildAuthSessionApp({
      identityRepository: createIdentityRepository({
        userByProviderUserId: async () => {
          throw new AuthProviderUnavailableError("timeout");
        },
      }),
    });

    const response = await app.inject({
      method: "POST",
      url: "/auth/password/login",
      headers: { origin: "https://admin.localhost" },
      payload: {
        email: "f.maliqi@vayada.com",
        password: "correct-password",
        surface: "platform-admin",
      },
    });

    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({
      code: "auth_unavailable",
      state: "auth_unavailable",
      message: "Signing in is taking longer than usual. Please try again in a moment.",
    });
  });

  it.each([
    ["session refresh", "POST", "/auth/session/refresh"],
    ["session read", "GET", "/auth/session?surface=platform-admin"],
  ] as const)(
    "keeps the session and answers 503 when WorkOS is unavailable during a %s",
    async (_name, method, url) => {
      const unavailable = async (): Promise<never> => {
        throw new AuthProviderUnavailableError("timeout");
      };
      let workosDown = false;
      const healthy = createAuthKitClient();
      app = buildAuthSessionApp({
        cookieSecure: true,
        surfacePolicies: {
          "platform-admin": {
            requiredOrganizationKind: "platform",
            publicOrigin: "https://admin.localhost",
            firstPartySession: true,
          },
        },
        authKitClient: createAuthKitClient({
          authenticateSession: (input) =>
            workosDown ? unavailable() : healthy.authenticateSession(input),
          refreshSession: (input) => (workosDown ? unavailable() : healthy.refreshSession(input)),
        }),
      });
      const login = await app.inject({
        method: "POST",
        url: "/auth/password/login",
        headers: { origin: "https://admin.localhost" },
        payload: {
          email: "f.maliqi@vayada.com",
          password: "correct-password",
          surface: "platform-admin",
        },
      });
      expect(login.statusCode).toBe(200);
      workosDown = true;

      const response = await app.inject({
        method,
        url,
        headers: {
          cookie: [
            cookieHeader(login, "vayada_fp_workos_session"),
            cookieHeader(login, "vayada_fp_auth_csrf"),
          ].join("; "),
          origin: "https://admin.localhost",
          "x-vayada-csrf": login.json().csrfToken as string,
        },
        ...(method === "POST" ? { payload: { surface: "platform-admin" } } : {}),
      });

      expect(response.statusCode).toBe(503);
      expect(response.headers["retry-after"]).toBe("5");
      expect(response.headers["access-control-allow-origin"]).toBe("https://admin.localhost");
      expect(response.json()).toMatchObject({
        code: "auth_unavailable",
        state: "auth_unavailable",
        message: "Signing in is taking longer than usual. Please try again in a moment.",
      });
      // No cookie is cleared: once WorkOS answers again the person is still signed in.
      expect(response.headers["set-cookie"]).toBeUndefined();
    },
  );

  it("preserves cross-origin cookie attributes in compatibility mode", async () => {
    app = buildAuthSessionApp({ cookieSecure: true, cookieDomain: ".localhost" });

    const response = await app.inject({
      method: "POST",
      url: "/auth/password/login",
      headers: { origin: "https://admin.localhost" },
      payload: {
        email: "f.maliqi@vayada.com",
        password: "correct-password",
        surface: "platform-admin",
      },
    });

    expect(response.statusCode).toBe(200);
    const sessionCookie = (response.headers["set-cookie"] as string[]).find((value) =>
      value.startsWith("vayada_workos_session="),
    );
    const csrfCookie = (response.headers["set-cookie"] as string[]).find((value) =>
      value.startsWith("vayada_auth_csrf="),
    );
    expect(sessionCookie).toContain("SameSite=None");
    expect(sessionCookie).toContain("HttpOnly");
    expect(sessionCookie).toContain("Secure");
    expect(sessionCookie).toContain("Domain=.localhost");
    expect(csrfCookie).toContain("SameSite=None");
    expect(csrfCookie).toContain("Secure");
    expect(csrfCookie).toContain("Domain=.localhost");
    expect(csrfCookie).not.toContain("HttpOnly");
  });

  it.each([
    [
      "legacy cookies first",
      "vayada_workos_session=legacy-domain-session; " +
        "vayada_auth_csrf=legacy-domain-csrf; " +
        "vayada_fp_workos_session=first-party-session; " +
        "vayada_fp_auth_csrf=first-party-csrf",
    ],
    [
      "legacy cookies last",
      "vayada_fp_workos_session=first-party-session; " +
        "vayada_fp_auth_csrf=first-party-csrf; " +
        "vayada_workos_session=newer-compatibility-session; " +
        "vayada_auth_csrf=newer-compatibility-csrf",
    ],
  ])("isolates first-party cookies with %s", async (_order, cookie) => {
    let authenticatedSealedSession = "";
    app = buildAuthSessionApp({
      cookieSecure: true,
      cookieDomain: ".localhost",
      authKitClient: createAuthKitClient({
        async authenticateSession(input) {
          authenticatedSealedSession = input.sealedSession;
          return { ...session, sealedSession: input.sealedSession };
        },
      }),
      surfacePolicies: {
        "platform-admin": {
          requiredOrganizationKind: "platform",
          publicOrigin: "https://admin.localhost",
          firstPartySession: true,
        },
      },
    });

    const response = await app.inject({
      method: "GET",
      url: "/auth/session?surface=platform-admin",
      headers: {
        cookie,
        origin: "https://admin.localhost",
      },
    });

    expect(response.statusCode).toBe(200);
    expect(authenticatedSealedSession).toBe("first-party-session");
    expect(response.json().csrfToken).toBe("first-party-csrf");
    expect(response.headers["set-cookie"]).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^vayada_workos_session=;.*Max-Age=0.*Domain=\.localhost/),
        expect.stringMatching(/^vayada_auth_csrf=;.*Max-Age=0.*Domain=\.localhost/),
      ]),
    );
  });

  it("fails closed when active first-party session or CSRF cookies are duplicated", async () => {
    app = buildAuthSessionApp({
      cookieSecure: true,
      surfacePolicies: {
        "platform-admin": {
          requiredOrganizationKind: "platform",
          publicOrigin: "https://admin.localhost",
          firstPartySession: true,
        },
      },
    });

    const duplicateSession = await app.inject({
      method: "GET",
      url: "/auth/session?surface=platform-admin",
      headers: {
        cookie:
          "vayada_fp_workos_session=first-session; " + "vayada_fp_workos_session=second-session",
        origin: "https://admin.localhost",
      },
    });
    expect(duplicateSession.statusCode).toBe(401);
    expect(duplicateSession.json()).toEqual({ error: "missing_session" });

    const duplicateCsrf = await app.inject({
      method: "POST",
      url: "/auth/session/refresh",
      headers: {
        cookie:
          "vayada_fp_workos_session=sealed-session; " +
          "vayada_fp_auth_csrf=csrf-token; vayada_fp_auth_csrf=csrf-token",
        origin: "https://admin.localhost",
        "x-vayada-csrf": "csrf-token",
      },
      payload: { surface: "platform-admin" },
    });
    expect(duplicateCsrf.statusCode).toBe(403);
    expect(duplicateCsrf.json()).toEqual({ error: "csrf_rejected" });
  });

  it("fails closed when the active first-party OAuth-state cookie is duplicated", async () => {
    let state = "";
    const authenticateWithCode = vi.fn(async () => session);
    app = buildAuthSessionApp({
      allowedOrigins: ["https://admin.booking.localhost"],
      cookieSecure: true,
      authKitClient: createAuthKitClient({
        getAuthorizationUrl(input) {
          state = input.state;
          return "https://auth.workos.test/google";
        },
        authenticateWithCode,
      }),
      surfacePolicies: {
        "booking-admin": {
          requiredOrganizationKind: ["hotel_group"],
          publicOrigin: "https://admin.booking.localhost",
          firstPartySession: true,
        },
      },
    });
    const forwardedHeaders = {
      "x-forwarded-host": "admin.booking.localhost",
      "x-forwarded-proto": "https",
    };
    const start = await app.inject({
      method: "GET",
      url:
        "/auth/oauth/google/start?surface=booking-admin&flow=login" +
        "&return_to=https%3A%2F%2Fadmin.booking.localhost%2Flogin" +
        "&error_return_to=https%3A%2F%2Fadmin.booking.localhost%2Flogin",
      headers: forwardedHeaders,
    });
    const stateCookie = cookieHeader(start, "vayada_fp_oauth_state");
    const callback = await app.inject({
      method: "GET",
      url: `/auth/oauth/google/callback?code=google-code&state=${encodeURIComponent(state)}`,
      headers: {
        ...forwardedHeaders,
        cookie: `${stateCookie}; ${stateCookie}`,
      },
    });

    expect(callback.statusCode).toBe(302);
    expect(callback.headers.location).toContain("auth_error=");
    expect(authenticateWithCode).not.toHaveBeenCalled();
  });

  it("logs in an existing hotel account through Google OAuth callback", async () => {
    let state = "";
    const hotelSession: AuthKitSession = {
      ...session,
      accessToken: "google-workos-access-token",
      sealedSession: "google-sealed-session",
      organizationId: "org_workos_hotel",
      user: {
        ...session.user,
        id: "user_workos_google_hotel",
        email: "hotel@example.test",
      },
    };
    app = buildAuthSessionApp({
      allowedOrigins: ["https://admin.booking.localhost"],
      cookieSecure: true,
      cookieDomain: ".localhost",
      authKitClient: createAuthKitClient({
        getAuthorizationUrl(input) {
          state = input.state;
          return `https://auth.workos.test/google?state=${encodeURIComponent(input.state)}`;
        },
        async authenticateWithCode(input) {
          expect(input.code).toBe("google-code");
          return hotelSession;
        },
      }),
      identityRepository: createIdentityRepository({
        userByProviderUserId: async () => ({
          userId: "user_hotel",
          email: "hotel@example.test",
          status: "active",
        }),
        organizationByWorkosOrgId: async () => ({
          organizationId: "org_hotel",
          workosOrgId: "org_workos_hotel",
          name: "Hotel Group",
          kind: "hotel_group",
          status: "active",
        }),
        activeMembership: async () => ({
          membershipId: "membership_hotel_owner",
          status: "active",
          roleKey: "hotel_owner",
          workosMembershipId: "om_hotel_owner",
          workosRoleSlugs: ["hotel_owner"],
        }),
      }),
      surfacePolicies: {
        "booking-admin": {
          requiredOrganizationKind: ["hotel_group"],
          publicOrigin: "https://admin.booking.localhost",
          firstPartySession: true,
        },
      },
    });

    const start = await app.inject({
      method: "GET",
      url:
        "/auth/oauth/google/start?surface=booking-admin&flow=login" +
        "&return_to=https%3A%2F%2Fadmin.booking.localhost%2Flogin%3Fauth%3Dcallback" +
        "&error_return_to=https%3A%2F%2Fadmin.booking.localhost%2Flogin",
      headers: {
        "x-forwarded-host": "admin.booking.localhost",
        "x-forwarded-proto": "https",
      },
    });
    expect(start.headers["set-cookie"]).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^vayada_oauth_state=;.*Max-Age=0.*Domain=\.localhost/),
      ]),
    );
    const callback = await app.inject({
      method: "GET",
      url: `/auth/oauth/google/callback?code=google-code&state=${encodeURIComponent(state)}`,
      headers: {
        cookie: cookieHeader(start, "vayada_fp_oauth_state"),
        "x-forwarded-host": "admin.booking.localhost",
        "x-forwarded-proto": "https",
      },
    });

    expect(callback.statusCode).toBe(302);
    expect(callback.headers.location).toBe("https://admin.booking.localhost/login?auth=callback");
    expect(callback.headers["set-cookie"]).toEqual(
      expect.arrayContaining([
        expect.stringContaining("vayada_fp_workos_session=google-sealed-session"),
        expect.stringContaining("vayada_fp_auth_csrf="),
      ]),
    );
    const restored = await app.inject({
      method: "GET",
      url: "/auth/session?surface=booking-admin",
      headers: {
        cookie: [
          cookieHeader(callback, "vayada_fp_workos_session"),
          cookieHeader(callback, "vayada_fp_auth_csrf"),
        ].join("; "),
        origin: "https://admin.booking.localhost",
      },
    });
    expect(restored.statusCode).toBe(200);
    expect(restored.json().csrfToken).toEqual(expect.any(String));
  });

  it.each([
    { surface: "pms-web", kind: "hotel_group", selected: "org_hotel" },
    { surface: "booking-admin", kind: "hotel_group", selected: "org_hotel" },
    { surface: "platform-admin", kind: "platform", selected: "org_platform" },
  ] as const)(
    "selects only the organization appropriate for Google $surface login",
    async ({ surface, kind, selected }) => {
      let state = "";
      const select = vi.fn(async (input: { organizationId: string }) => ({
        ...session,
        organizationId: input.organizationId,
      }));
      app = buildAuthSessionApp({
        allowedOrigins: ["https://admin.localhost"],
        surfacePolicies: { [surface]: { requiredOrganizationKind: kind } },
        identityRepository: createIdentityRepository({
          organizationByWorkosOrgId: async (id) => ({
            organizationId: id,
            workosOrgId: id,
            name: id,
            kind: id === "org_hotel" ? "hotel_group" : "platform",
            status: "active",
          }),
          activeMembership: async () => ({
            membershipId: "membership",
            status: "active",
            roleKey: kind === "hotel_group" ? "hotel_owner" : "platform_admin",
            workosMembershipId: "om_member",
            workosRoleSlugs: [],
          }),
        }),
        authKitClient: createAuthKitClient({
          getAuthorizationUrl(input) {
            state = input.state;
            return "https://auth.workos.test/google";
          },
          async authenticateWithCode() {
            throw {
              code: "organization_selection_required",
              rawData: {
                pending_authentication_token: "pending-google-secret",
                organizations: [{ id: "org_platform" }, { id: "org_hotel" }, { id: "org_hotel" }],
              },
            };
          },
          authenticateWithOrganizationSelection: select,
        }),
      });
      const start = await app.inject({
        method: "GET",
        url: `/auth/oauth/google/start?surface=${surface}&flow=login&return_to=https%3A%2F%2Fadmin.localhost%2Flogin&error_return_to=https%3A%2F%2Fadmin.localhost%2Flogin`,
        headers: { host: "api.localhost", "x-forwarded-proto": "https" },
      });
      const response = await app.inject({
        method: "GET",
        url: `/auth/oauth/google/callback?code=google-code&state=${encodeURIComponent(state)}`,
        headers: { cookie: cookieHeader(start, "vayada_oauth_state"), "user-agent": "test-agent" },
      });
      expect(select).toHaveBeenCalledExactlyOnceWith({
        organizationId: selected,
        pendingAuthenticationToken: "pending-google-secret",
        ipAddress: "127.0.0.1",
        userAgent: "test-agent",
      });
      expect(response.statusCode).toBe(302);
      expect(response.headers.location).toBe("https://admin.localhost/login");
      expect(cookieHeader(response, "vayada_workos_session")).toContain("sealed-session");
      expect(JSON.stringify(response.headers)).not.toContain("pending-google-secret");
    },
  );

  it.each([
    { surface: "pms-web", kind: "hotel_group", origin: "https://pms.localhost", hotel: true },
    {
      surface: "booking-admin",
      kind: "hotel_group",
      origin: "https://admin.booking.localhost",
      hotel: true,
    },
    {
      surface: "platform-admin",
      kind: "platform",
      origin: "https://admin.localhost",
      hotel: false,
    },
  ] as const)(
    "flags $surface password login without any workspace for hotel setup only on hotel surfaces",
    async ({ surface, kind, origin, hotel }) => {
      app = buildAuthSessionApp({
        allowedOrigins: [origin],
        surfacePolicies: { [surface]: { requiredOrganizationKind: kind } },
        authKitClient: createAuthKitClient({
          async authenticateWithPassword() {
            return { ...session, organizationId: undefined };
          },
        }),
      });
      const response = await app.inject({
        method: "POST",
        url: "/auth/password/login",
        headers: { origin },
        payload: { email: session.user.email, password: "correct-password", surface },
      });

      expect(response.statusCode).toBe(403);
      expect(response.json()).toEqual({
        error: "auth_session_rejected",
        message: `No active ${kind} organization is available for this surface`,
        ...(hotel ? { state: "hotel_workspace_required" } : {}),
      });
    },
  );

  it("returns Google hotel login without a hotel workspace with the setup code", async () => {
    let state = "";
    app = buildAuthSessionApp({
      allowedOrigins: ["https://admin.localhost"],
      surfacePolicies: { "pms-web": { requiredOrganizationKind: "hotel_group" } },
      authKitClient: createAuthKitClient({
        getAuthorizationUrl(input) {
          state = input.state;
          return "https://auth.workos.test/google";
        },
        async authenticateWithCode() {
          return { ...session, organizationId: undefined };
        },
      }),
    });
    const start = await app.inject({
      method: "GET",
      url:
        "/auth/oauth/google/start?surface=pms-web&flow=login" +
        "&return_to=https%3A%2F%2Fadmin.localhost%2Flogin" +
        "&error_return_to=https%3A%2F%2Fadmin.localhost%2Flogin",
      headers: { host: "api.localhost", "x-forwarded-proto": "https" },
    });
    const response = await app.inject({
      method: "GET",
      url: `/auth/oauth/google/callback?code=google-code&state=${encodeURIComponent(state)}`,
      headers: { cookie: cookieHeader(start, "vayada_oauth_state") },
    });

    expect(response.statusCode).toBe(302);
    const location = new URL(String(response.headers.location));
    expect(location.origin + location.pathname).toBe("https://admin.localhost/login");
    expect(location.searchParams.get("auth_error")).toBe(
      "No active hotel_group organization is available for this surface",
    );
    expect(location.searchParams.get("auth_error_code")).toBe("hotel_workspace_required");
  });

  it("sends a Google sign-up for an existing account back with the account_exists code", async () => {
    let state = "";
    app = buildAuthSessionApp({
      allowedOrigins: ["https://admin.booking.localhost"],
      surfacePolicies: { "booking-admin": { requiredOrganizationKind: ["hotel_group"] } },
      authKitClient: createAuthKitClient({
        getAuthorizationUrl(input) {
          state = input.state;
          return "https://auth.workos.test/google";
        },
        async authenticateWithCode() {
          return session;
        },
      }),
    });
    const start = await app.inject({
      method: "GET",
      url:
        "/auth/oauth/google/start?surface=booking-admin&flow=signup&type=hotel" +
        "&return_to=https%3A%2F%2Fadmin.booking.localhost%2Flogin" +
        "&error_return_to=https%3A%2F%2Fadmin.booking.localhost%2Fsignup",
      headers: { host: "api.localhost", "x-forwarded-proto": "https" },
    });
    const response = await app.inject({
      method: "GET",
      url: `/auth/oauth/google/callback?code=google-code&state=${encodeURIComponent(state)}`,
      headers: { cookie: cookieHeader(start, "vayada_oauth_state") },
    });

    expect(response.statusCode).toBe(302);
    const location = new URL(String(response.headers.location));
    expect(location.origin + location.pathname).toBe("https://admin.booking.localhost/signup");
    expect(location.searchParams.get("auth_error")).toBe(
      "This email already has a vayada account. Sign in instead.",
    );
    expect(location.searchParams.get("auth_error_code")).toBe("account_exists");
  });

  it("keeps the plain error for hotel login when the account only has a past hotel membership", async () => {
    app = buildAuthSessionApp({
      allowedOrigins: ["https://pms.localhost"],
      surfacePolicies: { "pms-web": { requiredOrganizationKind: "hotel_group" } },
      identityRepository: createIdentityRepository({
        membershipOrganizations: async () => [
          {
            organizationId: "org_former_hotel",
            workosOrgId: "org_workos_former_hotel",
            name: "Former Hotel",
            kind: "hotel_group",
            status: "active",
            membership: {
              membershipId: "membership_removed",
              status: "inactive",
              roleKey: "front_desk",
              workosMembershipId: null,
              workosRoleSlugs: [],
            },
          },
        ],
      }),
      authKitClient: createAuthKitClient({
        async authenticateWithPassword() {
          return { ...session, organizationId: undefined };
        },
      }),
    });
    const response = await app.inject({
      method: "POST",
      url: "/auth/password/login",
      headers: { origin: "https://pms.localhost" },
      payload: { email: session.user.email, password: "correct-password", surface: "pms-web" },
    });

    expect(response.statusCode).toBe(403);
    expect(response.json()).toEqual({
      error: "auth_session_rejected",
      message: "No active hotel_group organization is available for this surface",
    });
  });

  it.each([
    { reason: "no hotel", offered: ["org_platform"], selectCalled: false },
    { reason: "two hotels", offered: ["org_hotel", "org_hotel_other"], selectCalled: false },
    { reason: "unknown organization", offered: ["org_unknown"], selectCalled: false },
    {
      reason: "inactive organization",
      offered: ["org_hotel"],
      inactiveOrganization: true,
      selectCalled: false,
    },
    {
      reason: "missing pending token",
      offered: ["org_hotel"],
      missingToken: true,
      selectCalled: false,
    },
    {
      reason: "no local membership",
      offered: ["org_hotel"],
      missingMembership: true,
      selectCalled: true,
    },
    { reason: "inactive user", offered: ["org_hotel"], inactiveUser: true, selectCalled: true },
    {
      reason: "wrong returned organization",
      offered: ["org_hotel"],
      wrongSession: true,
      selectCalled: true,
    },
    {
      reason: "provider requires MFA",
      offered: ["org_hotel"],
      providerFailure: true,
      selectCalled: true,
    },
  ])("denies Google organization continuation for $reason", async (scenario) => {
    let state = "";
    const select = vi.fn(async () => {
      if (scenario.providerFailure)
        throw { code: "mfa_challenge", rawData: { pending_authentication_token: "mfa-secret" } };
      return { ...session, organizationId: scenario.wrongSession ? "org_platform" : "org_hotel" };
    });
    app = buildAuthSessionApp({
      surfacePolicies: { "pms-web": { requiredOrganizationKind: "hotel_group" } },
      identityRepository: createIdentityRepository({
        userByProviderUserId: async () => ({
          ...user,
          status: scenario.inactiveUser ? "suspended" : "active",
        }),
        organizationByWorkosOrgId: async (id) =>
          id === "org_unknown"
            ? null
            : {
                organizationId: id,
                workosOrgId: id,
                name: id,
                kind: id === "org_platform" ? "platform" : "hotel_group",
                status: scenario.inactiveOrganization ? "suspended" : "active",
              },
        activeMembership: async () =>
          scenario.missingMembership
            ? null
            : {
                membershipId: "membership",
                status: "active",
                roleKey: "hotel_owner",
                workosMembershipId: "om_member",
                workosRoleSlugs: [],
              },
      }),
      authKitClient: createAuthKitClient({
        getAuthorizationUrl(input) {
          state = input.state;
          return "https://auth.workos.test/google";
        },
        async authenticateWithCode() {
          throw {
            code: "organization_selection_required",
            rawData: {
              pending_authentication_token: scenario.missingToken
                ? undefined
                : "pending-google-secret",
              organizations: scenario.offered.map((id) => ({ id })),
            },
          };
        },
        authenticateWithOrganizationSelection: select,
      }),
    });
    const start = await app.inject({
      method: "GET",
      url: "/auth/oauth/google/start?surface=pms-web&flow=login&return_to=https%3A%2F%2Fadmin.localhost%2Flogin&error_return_to=https%3A%2F%2Fadmin.localhost%2Flogin",
      headers: { host: "api.localhost", "x-forwarded-proto": "https" },
    });
    const response = await app.inject({
      method: "GET",
      url: `/auth/oauth/google/callback?code=google-code&state=${encodeURIComponent(state)}`,
      headers: { cookie: cookieHeader(start, "vayada_oauth_state") },
    });
    expect(select).toHaveBeenCalledTimes(scenario.selectCalled ? 1 : 0);
    expect(response.statusCode).toBe(302);
    expect(new URL(response.headers.location!).searchParams.has("auth_error")).toBe(true);
    const headers = JSON.stringify(response.headers);
    expect(headers).not.toContain("vayada_workos_session=");
    expect(headers).not.toContain("pending-google-secret");
    expect(headers).not.toContain("mfa-secret");
  });

  it("logs sanitized OAuth diagnostics and preserves the failure redirect", async () => {
    const warn = vi.fn();
    let state = "";
    app = buildAuthSessionApp({
      allowedOrigins: ["https://admin.booking.localhost"],
      surfacePolicies: {
        "booking-admin": { requiredOrganizationKind: ["hotel_group"] },
      },
      authKitClient: createAuthKitClient({
        getAuthorizationUrl(input) {
          state = input.state;
          return "https://auth.workos.test/google";
        },
        async authenticateWithCode() {
          throw {
            error: "invalid_grant",
            status: 400,
            requestID: "req_oauth_123",
            errorDescription: "private@example.test secret-token",
            rawData: { code: "secret-code" },
          };
        },
      }),
    });
    app.addHook("onRequest", async (request) => {
      request.log.warn = warn;
    });
    const start = await app.inject({
      method: "GET",
      url: "/auth/oauth/google/start?surface=booking-admin&flow=signup&type=hotel&return_to=https%3A%2F%2Fadmin.booking.localhost%2Flogin&error_return_to=https%3A%2F%2Fadmin.booking.localhost%2Fsignup",
      headers: { host: "api.localhost", "x-forwarded-proto": "https" },
    });
    const response = await app.inject({
      method: "GET",
      url: `/auth/oauth/google/callback?code=secret-code&state=${encodeURIComponent(state)}`,
      headers: { cookie: cookieHeader(start, "vayada_oauth_state") },
    });
    expect(response.statusCode).toBe(302);
    const target = new URL(response.headers.location!);
    expect(target.origin + target.pathname).toBe("https://admin.booking.localhost/signup");
    expect(target.searchParams.get("auth_error")).toBe("Google sign-in failed. Please try again.");
    expect(warn.mock.calls).toEqual([
      [
        {
          workos: { code: "invalid_grant", status: 400, requestId: "req_oauth_123" },
          surface: "booking-admin",
        },
        "WorkOS Google code exchange failed",
      ],
    ]);
  });

  it("signs up a hotel account through Google OAuth and provisions the hotel organization", async () => {
    const commands: IdentityLifecycleCommand[] = [];
    const auditEvents: ProductAuditEvent[] = [];
    const accept = vi.fn(async () => null);
    let identityCreated = false;
    let state = "";
    let signupOrganizationId = "";
    const googleSession: AuthKitSession = {
      ...session,
      accessToken: "booking-google-signup-token",
      sealedSession: "booking-google-signup-sealed-session",
      organizationId: undefined,
      user: {
        ...session.user,
        id: "user_workos_google_hotel",
        email: "hotel-owner@example.test",
      },
    };
    const canonicalUser: IdentityUser = {
      userId: "user_google_hotel",
      email: googleSession.user.email,
      name: googleSession.user.name,
      status: "active",
    };
    app = buildAuthSessionApp({
      allowedOrigins: ["https://admin.booking.localhost"],
      authKitClient: createAuthKitClient({
        getAuthorizationUrl(input) {
          state = input.state;
          return `https://auth.workos.test/google?state=${encodeURIComponent(input.state)}`;
        },
        async authenticateWithCode() {
          return googleSession;
        },
        async createSignupOrganization(input) {
          expect(input.metadata).toMatchObject({
            surface: "booking-admin",
            signup_intent: "hotel",
            organization_kind: "hotel_group",
            role_key: "hotel_owner",
          });
          signupOrganizationId = "org_workos_google_hotel";
          return { organizationId: signupOrganizationId };
        },
        async ensureSignupOrganizationMembership(input) {
          expect(input).toMatchObject({
            workosUserId: "user_workos_google_hotel",
            workosOrganizationId: signupOrganizationId,
            roleKey: "hotel_owner",
          });
          return {
            membershipId: "om_google_hotel_owner",
            roleSlugs: ["hotel_owner"],
            status: "active",
          };
        },
        async refreshSession(input) {
          expect(input.organizationId).toBe(signupOrganizationId);
          return {
            ...googleSession,
            sealedSession: "booking-google-signup-selected-session",
            organizationId: signupOrganizationId,
          };
        },
      }),
      identityRepository: createIdentityRepository({
        userByProviderUserId: async () => (identityCreated ? canonicalUser : null),
        organizationByWorkosOrgId: async () => ({
          organizationId: "org_google_hotel",
          workosOrgId: signupOrganizationId,
          name: "Google Hotel Group",
          kind: "hotel_group",
          status: "active",
        }),
        activeMembership: async () => ({
          membershipId: "membership_google_hotel",
          status: "active",
          roleKey: "hotel_owner",
          workosMembershipId: "om_google_hotel_owner",
          workosRoleSlugs: ["hotel_owner"],
        }),
      }),
      lifecycleCommandBus: {
        async execute(command) {
          commands.push(command);
          identityCreated ||= command.commandType === "identity.user.create";
          return {
            status: "accepted",
            commandId: command.commandId,
            idempotencyKey: command.idempotencyKey,
            userId: canonicalUser.userId,
            events: [],
          };
        },
      },
      productAuditSink: {
        async record(event) {
          auditEvents.push(event);
        },
      },
      surfacePolicies: {
        "booking-admin": {
          requiredOrganizationKind: "hotel_group",
          requiredResourceLink: { product: "booking", resourceType: "booking_hotel" },
        },
      },
      hotelAccountAgreements: { accept },
    });

    const start = await app.inject({
      method: "GET",
      url:
        "/auth/oauth/google/start?surface=booking-admin&flow=signup&type=hotel" +
        "&accepted_terms=2026-12-04&accepted_dpa=2026-12-04" +
        "&return_to=https%3A%2F%2Fadmin.booking.localhost%2Flogin%3Fauth%3Dcallback%26returnTo%3D%252Fdashboard" +
        "&error_return_to=https%3A%2F%2Fadmin.booking.localhost%2Fsignup",
      headers: { host: "api.localhost", "x-forwarded-proto": "https" },
    });
    const callback = await app.inject({
      method: "GET",
      url: `/auth/oauth/google/callback?code=google-code&state=${encodeURIComponent(state)}`,
      headers: { cookie: cookieHeader(start, "vayada_oauth_state") },
    });

    expect(callback.statusCode).toBe(302);
    expect(callback.headers.location).toBe(
      "https://admin.booking.localhost/login?auth=callback&returnTo=%2Fdashboard",
    );
    expect(callback.headers["set-cookie"]).toEqual(
      expect.arrayContaining([
        expect.stringContaining("vayada_workos_session=booking-google-signup-selected-session"),
      ]),
    );
    expect(commands).toEqual([
      expect.objectContaining({
        commandType: "identity.user.create",
        payload: expect.objectContaining({
          legacyUserType: "hotel",
        }),
      }),
      expect.objectContaining({
        commandType: "identity.access.grant",
        payload: expect.objectContaining({
          userId: canonicalUser.userId,
          organization: expect.objectContaining({
            kind: "hotel_group",
            workosOrgId: signupOrganizationId,
          }),
          membership: expect.objectContaining({
            roleKey: "hotel_owner",
            propertyAccessMode: "all",
            permissionKeys: ["hotel_catalog.setup.read", "hotel_catalog.setup.manage"],
          }),
        }),
      }),
    ]);
    expect(auditEvents).toEqual([
      expect.objectContaining({
        action: "auth.login",
        authFlow: "signup",
        organizationId: "org_google_hotel",
        surface: "booking-admin",
        signupIntent: "hotel",
        workosOrgId: signupOrganizationId,
      }),
    ]);
    // VAY-2246: the sign-up tickbox accepted the hotel terms and the DPA for the new account.
    expect(accept).toHaveBeenCalledWith({
      organizationId: "org_google_hotel",
      userId: "user_google_hotel",
      source: "signup",
      versions: { termsVersion: "2026-12-04", dpaVersion: "2026-12-04" },
    });
  });

  it("refuses a Google sign-up that accepted other versions of the hotel terms or DPA", async () => {
    const getAuthorizationUrl = vi.fn(() => "https://auth.workos.test/google");
    app = buildAuthSessionApp({
      allowedOrigins: ["https://admin.booking.localhost"],
      authKitClient: createAuthKitClient({ getAuthorizationUrl }),
    });
    const response = await app.inject({
      method: "GET",
      url:
        "/auth/oauth/google/start?surface=booking-admin&flow=signup&type=hotel" +
        "&accepted_terms=2026-10-20&accepted_dpa=2026-10-24" +
        "&return_to=https%3A%2F%2Fadmin.booking.localhost%2Flogin" +
        "&error_return_to=https%3A%2F%2Fadmin.booking.localhost%2Fsignup",
      headers: { host: "api.localhost", "x-forwarded-proto": "https" },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({
      error: "agreements_outdated",
      message: "Our terms have been updated. Reload the page, read them and accept them again.",
    });
    expect(getAuthorizationUrl).not.toHaveBeenCalled();
  });

  it.each([
    {
      name: "invalid credentials",
      error: { code: "invalid_grant" },
      statusCode: 401,
      body: {
        state: "invalid_credentials",
        message: "Email or password is incorrect.",
      },
    },
    {
      name: "email verification required",
      error: {
        code: "email_verification_required",
        pending_authentication_token: "pending_email",
        email: "hotel@example.test",
      },
      statusCode: 403,
      body: {
        state: "email_verification_required",
        pendingAuthenticationToken: "pending_email",
      },
    },
    {
      name: "organization selection required",
      error: {
        code: "organization_selection_required",
        pending_authentication_token: "pending_org",
        organizations: [{ id: "org_workos_hotel", name: "Hotel Group" }],
      },
      statusCode: 403,
      body: {
        state: "organization_selection_required",
        pendingAuthenticationToken: "pending_org",
        organizations: [{ id: "org_workos_hotel", name: "Hotel Group" }],
      },
    },
    {
      name: "MFA required",
      error: { code: "mfa_challenge", pendingAuthenticationToken: "pending_mfa" },
      statusCode: 403,
      body: {
        state: "mfa_required",
        pendingAuthenticationToken: "pending_mfa",
      },
    },
    {
      name: "SSO required",
      error: { error: "sso_required", connection_ids: ["conn_123"] },
      statusCode: 403,
      body: {
        state: "sso_required",
        connectionIds: ["conn_123"],
      },
    },
    {
      name: "unmapped provider failure",
      error: new Error("WorkOS unavailable"),
      statusCode: 502,
      body: {
        state: "auth_failed",
        message: "Authentication failed. Please try again.",
      },
    },
  ])("returns shared auth state for password login: $name", async ({ error, statusCode, body }) => {
    const auditEvents: ProductAuditEvent[] = [];
    app = buildAuthSessionApp({
      allowedOrigins: ["https://admin.booking.localhost"],
      identityRepository: createIdentityRepository({
        organizationByWorkosOrgId: async (id) => ({
          organizationId: id,
          workosOrgId: id,
          name: "Hotel Group",
          kind: "hotel_group",
          status: "active",
        }),
      }),
      authKitClient: createAuthKitClient({
        async authenticateWithPassword() {
          throw error;
        },
      }),
      surfacePolicies: {
        "booking-admin": {
          requiredOrganizationKind: ["hotel_group"],
        },
      },
      productAuditSink: {
        async record(event) {
          auditEvents.push(event);
        },
      },
    });

    const response = await app.inject({
      method: "POST",
      url: "/auth/password/login",
      headers: { origin: "https://admin.booking.localhost" },
      payload: {
        email: "hotel@example.test",
        password: "wrong-password",
        surface: "booking-admin",
      },
    });

    expect(response.statusCode).toBe(statusCode);
    expect(response.json()).toMatchObject(body);
    expect(auditEvents).toContainEqual(
      expect.objectContaining({
        action: "auth.login.failed",
        authFlow: "login",
        failureReason: body.state,
        surface: "booking-admin",
      }),
    );
  });

  it("returns WorkOS' existing password-login verification challenge without replacing it", async () => {
    let resendCalled = false;
    app = buildAuthSessionApp({
      allowedOrigins: ["https://admin.booking.localhost"],
      authKitClient: createAuthKitClient({
        async authenticateWithPassword() {
          throw {
            code: "email_verification_required",
            pending_authentication_token: "pending_email",
            email: "hotel@example.test",
            email_verification_id: "email_verification_123",
          };
        },
        async resendVerificationEmail() {
          resendCalled = true;
          return { email: "hotel@example.test" };
        },
      }),
      surfacePolicies: {
        "booking-admin": {
          requiredOrganizationKind: ["hotel_group"],
        },
      },
    });

    const response = await app.inject({
      method: "POST",
      url: "/auth/password/login",
      headers: { origin: "https://admin.booking.localhost" },
      payload: {
        email: "hotel@example.test",
        password: "correct-password",
        surface: "booking-admin",
      },
    });

    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({
      state: "email_verification_required",
      pendingAuthenticationToken: "pending_email",
      emailVerificationId: "email_verification_123",
    });
    expect(resendCalled).toBe(false);
  });

  it("records a failed password login audit when identity resolution rejects the session", async () => {
    const auditEvents: ProductAuditEvent[] = [];
    const hotelSession: AuthKitSession = {
      ...session,
      organizationId: "org_workos_missing",
      user: {
        ...session.user,
        id: "user_workos_hotel",
        email: "hotel@example.test",
      },
    };
    app = buildAuthSessionApp({
      allowedOrigins: ["https://admin.booking.localhost"],
      authKitClient: createAuthKitClient({
        async authenticateWithPassword() {
          return hotelSession;
        },
      }),
      identityRepository: createIdentityRepository({
        userByProviderUserId: async () => ({
          userId: "user_hotel",
          email: "hotel@example.test",
          status: "active",
        }),
        organizationByWorkosOrgId: async () => null,
      }),
      surfacePolicies: {
        "booking-admin": {
          requiredOrganizationKind: ["hotel_group"],
        },
      },
      productAuditSink: {
        async record(event) {
          auditEvents.push(event);
        },
      },
    });

    const response = await app.inject({
      method: "POST",
      url: "/auth/password/login",
      headers: { origin: "https://admin.booking.localhost" },
      payload: {
        email: "hotel@example.test",
        password: "correct-password",
        surface: "booking-admin",
      },
    });

    expect(response.statusCode).toBe(403);
    expect(auditEvents).toContainEqual(
      expect.objectContaining({
        action: "auth.login.failed",
        authFlow: "login",
        failureReason: "identity_resolution",
        surface: "booking-admin",
        workosUserId: "user_workos_hotel",
        workosOrgId: "org_workos_missing",
        workosSessionId: "session_workos",
      }),
    );
  });

  it("requests a WorkOS password reset and returns a generic response", async () => {
    let resetEmail: string | undefined;
    app = buildAuthSessionApp({
      allowedOrigins: ["https://admin.booking.localhost"],
      authKitClient: createAuthKitClient({
        async createPasswordReset(input) {
          resetEmail = input.email;
        },
      }),
    });

    const response = await app.inject({
      method: "POST",
      url: "/auth/password/reset/request",
      headers: { origin: "https://admin.booking.localhost" },
      payload: {
        email: " creator@example.test ",
      },
    });

    expect(response.statusCode).toBe(200);
    expect(resetEmail).toBe("creator@example.test");
    expect(response.json()).toEqual({
      message: "If an account with that email exists, a password reset link has been sent.",
    });
  });

  it("throttles repeated WorkOS password reset requests by email", async () => {
    let resetCount = 0;
    app = buildAuthSessionApp({
      allowedOrigins: ["https://admin.booking.localhost"],
      authKitClient: createAuthKitClient({
        async createPasswordReset() {
          resetCount += 1;
        },
      }),
    });

    const firstResponse = await app.inject({
      method: "POST",
      url: "/auth/password/reset/request",
      headers: { origin: "https://admin.booking.localhost" },
      payload: { email: "creator@example.test" },
    });
    const secondResponse = await app.inject({
      method: "POST",
      url: "/auth/password/reset/request",
      headers: { origin: "https://admin.booking.localhost" },
      payload: { email: "creator@example.test" },
    });

    expect(firstResponse.statusCode).toBe(200);
    expect(secondResponse.statusCode).toBe(429);
    expect(secondResponse.json()).toEqual({
      state: "auth_failed",
      message: "Please wait before requesting another email.",
    });
    expect(resetCount).toBe(1);
  });

  it("resets a WorkOS password with a valid reset token", async () => {
    let resetInput: Parameters<AuthKitClient["resetPassword"]>[0] | undefined;
    app = buildAuthSessionApp({
      allowedOrigins: ["https://admin.booking.localhost"],
      authKitClient: createAuthKitClient({
        async resetPassword(input) {
          resetInput = input;
          return session.user;
        },
      }),
    });

    const response = await app.inject({
      method: "POST",
      url: "/auth/password/reset/confirm",
      headers: { origin: "https://admin.booking.localhost" },
      payload: {
        token: "password-reset-token",
        newPassword: "new-secure-password",
      },
    });

    expect(response.statusCode).toBe(200);
    expect(resetInput).toEqual({
      token: "password-reset-token",
      newPassword: "new-secure-password",
    });
    expect(response.json()).toEqual({
      message: "Password reset successful. Please sign in with your new password.",
    });
  });

  it.each([
    {
      name: "an expired or used link (404)",
      error: { status: 404 },
      statusCode: 400,
      body: {
        state: "auth_failed",
        code: "reset_link_invalid",
        message: "This reset link has expired or was already used. Please request a new link.",
      },
    },
    {
      name: "a link code on 400",
      error: { status: 400, code: "password_reset_token_expired" },
      statusCode: 400,
      body: expect.objectContaining({ code: "reset_link_invalid" }),
    },
    {
      name: "a weak password (VAY-2747)",
      error: { status: 422, code: "password_strength_error" },
      statusCode: 400,
      body: {
        state: "auth_failed",
        code: "password_too_weak",
        message:
          "This password is too easy to guess or appeared in a data leak. Try several unrelated words, or let a password manager create one.",
      },
    },
    {
      name: "a breached password listed in errors",
      error: { status: 400, code: "invalid_request", errors: [{ code: "password_pwned" }] },
      statusCode: 400,
      body: expect.objectContaining({ code: "password_too_weak" }),
    },
    {
      name: "a 422 whose requirements the SDK put in its message",
      error: Object.assign(new Error(), {
        name: "UnprocessableEntityException",
        status: 422,
        message: "The following requirement must be met:\n\tpassword_strength_error\n",
      }),
      statusCode: 400,
      body: expect.objectContaining({ code: "password_too_weak" }),
    },
    {
      name: "WorkOS down",
      error: { status: 500 },
      statusCode: 503,
      body: {
        state: "auth_unavailable",
        code: "password_reset_unavailable",
        message: "We couldn't reset your password just now. Please try again in a moment.",
      },
    },
    {
      name: "a 422 without a code",
      error: { status: 422 },
      statusCode: 400,
      body: {
        state: "auth_failed",
        code: "password_reset_unavailable",
        message: "We couldn't reset your password just now. Please try again in a moment.",
      },
    },
    {
      name: "an unknown password_reset_ code (about the link, not the password)",
      error: { status: 400, code: "password_reset_already_used" },
      statusCode: 400,
      body: expect.objectContaining({ code: "password_reset_unavailable" }),
    },
    {
      name: "a rate limit",
      error: { status: 429, code: "rate_limit_exceeded" },
      statusCode: 503,
      body: expect.objectContaining({ state: "auth_unavailable" }),
    },
  ])("answers a WorkOS reset refusal for $name", async ({ error, statusCode, body }) => {
    const warn = vi.fn();
    app = buildAuthSessionApp({
      allowedOrigins: ["https://admin.booking.localhost"],
      authKitClient: createAuthKitClient({
        async resetPassword() {
          throw error;
        },
      }),
    });
    app.addHook("onRequest", async (request) => {
      request.log.warn = warn;
    });

    const response = await app.inject({
      method: "POST",
      url: "/auth/password/reset/confirm",
      headers: { origin: "https://admin.booking.localhost" },
      payload: {
        token: "secret-reset-token",
        newPassword: "secret-new-password",
      },
    });

    expect(response.statusCode).toBe(statusCode);
    expect(response.json()).toEqual(body);
    expect(warn).toHaveBeenCalledWith(expect.anything(), "WorkOS password reset failed");
    const log = JSON.stringify(warn.mock.calls);
    expect(log).not.toContain("secret-reset-token");
    expect(log).not.toContain("secret-new-password");
  });

  it("refuses a reset password shorter than 10 characters before calling WorkOS", async () => {
    const resetPassword = vi.fn();
    app = buildAuthSessionApp({
      allowedOrigins: ["https://admin.booking.localhost"],
      authKitClient: createAuthKitClient({ resetPassword }),
    });

    const response = await app.inject({
      method: "POST",
      url: "/auth/password/reset/confirm",
      headers: { origin: "https://admin.booking.localhost" },
      payload: { token: "password-reset-token", newPassword: "nine-char" },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({
      state: "auth_failed",
      message: "Password must be at least 10 characters long.",
    });
    expect(resetPassword).not.toHaveBeenCalled();
  });

  it("completes PMS signup when the WorkOS user webhook arrives before verification", async () => {
    const commands: IdentityLifecycleCommand[] = [];
    const workosCalls: string[] = [];
    const accept = vi.fn(async () => null);
    let accessGranted = false;
    let webhookArrived = false;
    let signupPending = true;
    const webhookUser: IdentityUser = {
      userId: "user_webhook_first_hotel",
      email: "webhook-first-hotel@example.test",
      name: "Webhook First Hotel",
      status: "active",
    };
    const verifiedSession: AuthKitSession = {
      ...session,
      organizationId: undefined,
      sealedSession: "webhook-first-unselected-session",
      user: {
        id: "user_workos_webhook_first_hotel",
        email: webhookUser.email,
        emailVerified: true,
        name: webhookUser.name,
      },
    };
    const selectedSession: AuthKitSession = {
      ...verifiedSession,
      organizationId: "org_workos_webhook_first_hotel",
      sealedSession: "webhook-first-selected-session",
    };
    app = buildAuthSessionApp({
      allowedOrigins: ["https://pms.localhost"],
      authKitClient: createAuthKitClient({
        async createUser() {
          return { ...verifiedSession.user, emailVerified: false };
        },
        async authenticateWithPassword() {
          if (signupPending) {
            signupPending = false;
            throw {
              code: "email_verification_required",
              pending_authentication_token: "pending-webhook-first-token",
            };
          }
          workosCalls.push("login");
          return selectedSession;
        },
        async authenticateWithEmailVerification() {
          workosCalls.push("verify");
          return verifiedSession;
        },
        async createSignupOrganization() {
          workosCalls.push("create-org");
          return { organizationId: "org_workos_webhook_first_hotel" };
        },
        async ensureSignupOrganizationMembership() {
          workosCalls.push("member");
          return {
            membershipId: "om_webhook_first_hotel_owner",
            roleSlugs: ["hotel_owner"],
            status: "active",
          };
        },
        async refreshSession() {
          workosCalls.push("select-org");
          return selectedSession;
        },
        async updateUserExternalId(input) {
          workosCalls.push("external-id");
          expect(input).toEqual({
            workosUserId: "user_workos_webhook_first_hotel",
            externalId: webhookUser.userId,
          });
        },
      }),
      identityRepository: createIdentityRepository({
        userByProviderUserId: async () => (webhookArrived ? webhookUser : null),
        organizationByWorkosOrgId: async () => ({
          organizationId: "org_webhook_first_hotel",
          workosOrgId: "org_workos_webhook_first_hotel",
          name: "Webhook First Hotel Hotel Group",
          kind: "hotel_group",
          status: "active",
        }),
        activeMembership: async () =>
          accessGranted
            ? {
                membershipId: "membership_webhook_first_hotel_owner",
                status: "active",
                roleKey: "hotel_owner",
                workosMembershipId: "om_webhook_first_hotel_owner",
                workosRoleSlugs: ["hotel_owner"],
              }
            : null,
      }),
      lifecycleCommandBus: {
        async execute(command) {
          commands.push(command);
          webhookArrived ||= command.commandType === "identity.user.create";
          accessGranted ||= command.commandType === "identity.access.grant";
          return {
            status: "accepted",
            commandId: command.commandId,
            idempotencyKey: command.idempotencyKey,
            userId: webhookUser.userId,
            organizationId: "org_webhook_first_hotel",
            events: [],
          };
        },
      },
      surfacePolicies: {
        "pms-web": { requiredOrganizationKind: "hotel_group" },
      },
      hotelAccountAgreements: { accept },
    });

    const pendingAuthenticationToken = await beginPasswordSignup(app, {
      email: webhookUser.email,
      surface: "pms-web",
      type: "hotel",
      acceptedAgreements: { termsVersion: "2026-12-04", dpaVersion: "2026-12-04" },
    });
    // The tickbox's versions wait in the signed verification state until the account exists.
    expect(accept).not.toHaveBeenCalled();

    const verification = await app.inject({
      method: "POST",
      url: "/auth/email-verification/confirm",
      headers: { origin: "https://pms.localhost" },
      payload: {
        pendingAuthenticationToken,
        code: "123456",
        flow: "signup",
        intent: "hotel",
        surface: "pms-web",
      },
    });

    expect(verification.statusCode).toBe(200);
    expect(verification.json()).toMatchObject({
      organizationId: "org_webhook_first_hotel",
      user: { id: webhookUser.userId },
    });
    expect(accept).toHaveBeenCalledWith({
      organizationId: "org_webhook_first_hotel",
      userId: webhookUser.userId,
      source: "signup",
      versions: { termsVersion: "2026-12-04", dpaVersion: "2026-12-04" },
    });
    expect(commands).toEqual([
      expect.objectContaining({
        commandType: "identity.user.create",
        payload: expect.objectContaining({ legacyUserType: "hotel" }),
      }),
      expect.objectContaining({
        commandType: "identity.access.grant",
        idempotencyKey:
          "workos-signup-access:user_workos_webhook_first_hotel:org_workos_webhook_first_hotel",
        payload: expect.objectContaining({
          userId: webhookUser.userId,
          organization: expect.objectContaining({
            workosOrgId: "org_workos_webhook_first_hotel",
          }),
          membership: expect.objectContaining({
            roleKey: "hotel_owner",
            workosMembershipId: "om_webhook_first_hotel_owner",
          }),
        }),
      }),
    ]);
    const login = await app.inject({
      method: "POST",
      url: "/auth/password/login",
      headers: { origin: "https://pms.localhost" },
      payload: {
        email: webhookUser.email,
        password: "correct-password",
        surface: "pms-web",
      },
    });

    expect(login.statusCode).toBe(200);
    expect(login.json()).toMatchObject({
      organizationId: "org_webhook_first_hotel",
      user: { id: webhookUser.userId },
    });
    expect(workosCalls).toEqual([
      "verify",
      "create-org",
      "member",
      "select-org",
      "external-id",
      "login",
    ]);

    const relabeledLogin = await app.inject({
      method: "POST",
      url: "/auth/email-verification/confirm",
      headers: { origin: "https://pms.localhost" },
      payload: {
        pendingAuthenticationToken: "pending-login-token",
        code: "123456",
        flow: "signup",
        intent: "hotel",
        surface: "pms-web",
      },
    });
    expect(relabeledLogin.statusCode).toBe(400);

    webhookUser.email = "conflicting-canonical-email@example.test";
    const conflictingIdentity = await app.inject({
      method: "POST",
      url: "/auth/email-verification/confirm",
      headers: { origin: "https://pms.localhost" },
      payload: {
        pendingAuthenticationToken,
        code: "123456",
        flow: "signup",
        intent: "hotel",
        surface: "pms-web",
      },
    });
    expect(conflictingIdentity.statusCode).toBe(403);
    expect(commands).toHaveLength(2);
    expect(workosCalls).toEqual([
      "verify",
      "create-org",
      "member",
      "select-org",
      "external-id",
      "login",
      "verify",
    ]);
  });

  describe("a hotel that left sign-up before its email code signs in (VAY-2735)", () => {
    const email = "unfinished-hotel@example.test";
    const workosUserId = "user_workos_unfinished";
    const unfinished = {
      id: workosUserId,
      email,
      emailVerified: false,
      lastSignInAt: null,
      externalId: null,
      signupFlow: "signup",
      signupIntent: "hotel",
      createdAt: "2026-12-21T09:24:00.000Z",
    };
    const localUser: IdentityUser = {
      userId: "user_unfinished",
      email,
      name: null,
      status: "active",
    };
    const today = {
      state: "email_verification_required",
      message: "Verify your email address to continue.",
      pendingAuthenticationToken: "workos-pending",
      email,
      emailVerificationId: "email_verification_1",
    };

    function unfinishedApp(
      authKit: Partial<AuthKitClient> = {},
      identity: Parameters<typeof createIdentityRepository>[0] = {},
      extra: Partial<Parameters<typeof buildAuthSessionApp>[0]> = {},
    ) {
      return buildAuthSessionApp({
        allowedOrigins: ["https://pms.localhost", "https://admin.booking.localhost"],
        authKitClient: createAuthKitClient({
          async authenticateWithPassword() {
            throw {
              code: "email_verification_required",
              pending_authentication_token: "workos-pending",
              email,
              email_verification_id: "email_verification_1",
            };
          },
          findUserByEmail: async () => unfinished,
          ...authKit,
        }),
        identityRepository: createIdentityRepository({
          userByProviderUserId: async () => null,
          ...identity,
        }),
        surfacePolicies: {
          "pms-web": { requiredOrganizationKind: "hotel_group" },
          "booking-admin": { requiredOrganizationKind: "hotel_group" },
        },
        ...extra,
      });
    }
    const signIn = (surface = "pms-web") =>
      app!.inject({
        method: "POST",
        url: "/auth/password/login",
        headers: {
          origin:
            surface === "pms-web" ? "https://pms.localhost" : "https://admin.booking.localhost",
        },
        payload: { email, password: "correct-password", surface },
      });

    it.each(["pms-web", "booking-admin"])(
      "answers %s with a sign-up state whose code creates the hotel account",
      async (surface) => {
        let granted = false;
        const accept = vi.fn(async () => null);
        const authenticateWithEmailVerification = vi.fn(async () => ({
          ...session,
          organizationId: undefined,
          user: { ...session.user, id: workosUserId, email, emailVerified: true },
        }));
        app = unfinishedApp(
          {
            authenticateWithEmailVerification,
            async refreshSession(input) {
              return {
                ...session,
                organizationId: input.organizationId,
                user: { ...session.user, id: workosUserId, email, emailVerified: true },
              };
            },
          },
          {
            // The WorkOS webhook made our user already; it has no organization yet.
            userByProviderUserId: async () => localUser,
            organizationByWorkosOrgId: async (workosOrgId) => ({
              organizationId: "org_unfinished",
              workosOrgId,
              name: "Unfinished Hotel Group",
              kind: "hotel_group",
              status: "active",
            }),
            activeMembership: async () =>
              granted
                ? {
                    membershipId: "membership_unfinished",
                    status: "active",
                    roleKey: "hotel_owner",
                    workosMembershipId: "om_signup_hotel_owner",
                    workosRoleSlugs: ["hotel_owner"],
                  }
                : null,
          },
          {
            hotelAccountAgreements: { accept },
            lifecycleCommandBus: {
              async execute(command) {
                granted ||= command.commandType === "identity.access.grant";
                return {
                  status: "accepted",
                  commandId: command.commandId,
                  idempotencyKey: command.idempotencyKey,
                  userId: localUser.userId,
                  organizationId: "org_unfinished",
                  events: [],
                };
              },
            },
          },
        );

        const login = await signIn(surface);
        expect(login.statusCode).toBe(403);
        expect(login.headers["set-cookie"]).toBeUndefined();
        const body = login.json();
        expect(body).toMatchObject({
          state: "email_verification_required",
          flow: "signup",
          intent: "hotel",
          emailVerificationId: "email_verification_1",
        });
        expect(body.pendingAuthenticationToken).not.toBe("workos-pending");
        expect(granted).toBe(false);

        const confirm = (payload: Record<string, unknown>) =>
          app!.inject({
            method: "POST",
            url: "/auth/email-verification/confirm",
            headers: {
              origin:
                surface === "pms-web" ? "https://pms.localhost" : "https://admin.booking.localhost",
            },
            payload: {
              pendingAuthenticationToken: body.pendingAuthenticationToken,
              code: "123456",
              flow: "signup",
              intent: "hotel",
              surface,
              ...payload,
            },
          });
        const other = surface === "pms-web" ? "booking-admin" : "pms-web";
        expect((await confirm({ surface: other })).statusCode).toBe(400);
        expect(authenticateWithEmailVerification).not.toHaveBeenCalled();

        const verified = await confirm({});
        expect(verified.statusCode).toBe(200);
        expect(verified.json()).toMatchObject({
          organizationId: "org_unfinished",
          user: { id: localUser.userId },
        });
        expect(authenticateWithEmailVerification).toHaveBeenCalledWith(
          expect.objectContaining({
            pendingAuthenticationToken: "workos-pending",
            code: "123456",
          }),
        );
        expect(granted).toBe(true);
        // The sign-up's tick isn't known any more: nothing is recorded, the apps ask again.
        expect(accept).not.toHaveBeenCalled();
      },
    );

    const membership = (status: "active" | "suspended") => async () => [
      {
        organizationId: "org_team",
        workosOrgId: "org_workos_team",
        name: "Team Hotel Group",
        kind: "hotel_group" as const,
        status: "active" as const,
        membership: {
          membershipId: "membership_team",
          status,
          roleKey: "hotel_admin",
          workosMembershipId: "om_team",
          workosRoleSlugs: ["hotel_admin"],
        },
      },
    ];
    it.each<
      [string, Partial<AuthKitClient>, Parameters<typeof createIdentityRepository>[0] | undefined]
    >([
      ["no WorkOS account found", { findUserByEmail: async () => null }, undefined],
      [
        "an account that joined by invitation",
        { findUserByEmail: async () => ({ ...unfinished, signupFlow: "invitation" }) },
        undefined,
      ],
      [
        "WorkOS's own placeholder for an invited person",
        {
          findUserByEmail: async () => ({ ...unfinished, signupFlow: null, signupIntent: null }),
        },
        undefined,
      ],
      [
        "a sign-up that was also invited to a team",
        { listInvitationCreatedAts: async () => ["2026-12-20T10:00:00.000Z"] },
        undefined,
      ],
      [
        "a sign-up of another kind",
        { findUserByEmail: async () => ({ ...unfinished, signupIntent: "admin" }) },
        undefined,
      ],
      [
        "an account that finished before",
        { findUserByEmail: async () => ({ ...unfinished, externalId: "user_unfinished" }) },
        undefined,
      ],
      [
        "an account with a verified email",
        { findUserByEmail: async () => ({ ...unfinished, emailVerified: true }) },
        undefined,
      ],
      [
        "another address",
        { findUserByEmail: async () => ({ ...unfinished, email: "other@example.test" }) },
        undefined,
      ],
      [
        "a team member",
        {},
        {
          userByProviderUserId: async () => localUser,
          membershipOrganizations: membership("active"),
        },
      ],
      [
        "a suspended team member",
        {},
        {
          userByProviderUserId: async () => localUser,
          membershipOrganizations: membership("suspended"),
        },
      ],
      [
        "a user we switched off",
        {},
        { userByProviderUserId: async () => ({ ...localUser, status: "suspended" }) },
      ],
      ["a lookup that never answers", { findUserByEmail: () => new Promise(() => {}) }, undefined],
      [
        "a failed lookup",
        {
          findUserByEmail: async () => {
            throw new Error("WorkOS is down");
          },
        },
        undefined,
      ],
    ])("answers exactly as before for %s", async (_name, authKit, identity) => {
      app = unfinishedApp(authKit, identity);
      const response = await signIn();
      expect(response.statusCode).toBe(403);
      expect(response.json()).toEqual(today);
    });

    it("looks nothing up when the password is wrong", async () => {
      const findUserByEmail = vi.fn(async () => unfinished);
      app = unfinishedApp({
        findUserByEmail,
        async authenticateWithPassword() {
          throw { code: "invalid_grant" };
        },
      });
      const response = await signIn();
      expect(response.statusCode).toBe(401);
      expect(response.json()).toEqual({
        state: "invalid_credentials",
        message: "Email or password is incorrect.",
      });
      expect(findUserByEmail).not.toHaveBeenCalled();
    });
  });

  it("returns a controlled error for invalid WorkOS verification state", async () => {
    app = buildAuthSessionApp({
      allowedOrigins: ["https://admin.booking.localhost"],
      authKitClient: createAuthKitClient({
        async authenticateWithEmailVerification() {
          throw { code: "invalid_grant" };
        },
      }),
      surfacePolicies: {
        "booking-admin": {
          requiredOrganizationKind: ["hotel_group"],
        },
      },
    });

    const response = await app.inject({
      method: "POST",
      url: "/auth/email-verification/confirm",
      headers: { origin: "https://admin.booking.localhost" },
      payload: {
        pendingAuthenticationToken: "expired-email-token",
        code: "123456",
        surface: "booking-admin",
      },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({
      state: "auth_failed",
      message: "Invalid or expired verification code. Please sign in again.",
    });
  });

  it("resends a WorkOS verification code from the verification state id", async () => {
    let emailVerificationId: string | undefined;
    app = buildAuthSessionApp({
      allowedOrigins: ["https://admin.booking.localhost"],
      authKitClient: createAuthKitClient({
        async resendVerificationEmail(input) {
          emailVerificationId = input.emailVerificationId;
          return { email: "creator@example.test" };
        },
      }),
    });

    const response = await app.inject({
      method: "POST",
      url: "/auth/email-verification/resend",
      headers: { origin: "https://admin.booking.localhost" },
      payload: {
        emailVerificationId: "email_verification_123",
      },
    });

    expect(response.statusCode).toBe(200);
    expect(emailVerificationId).toBe("email_verification_123");
    expect(response.json()).toEqual({
      message: "A new verification code has been sent.",
    });
  });

  it("throttles repeated WorkOS verification resends by verification state", async () => {
    let resendCount = 0;
    app = buildAuthSessionApp({
      allowedOrigins: ["https://admin.booking.localhost"],
      authKitClient: createAuthKitClient({
        async resendVerificationEmail() {
          resendCount += 1;
          return { email: "creator@example.test" };
        },
      }),
    });

    const firstResponse = await app.inject({
      method: "POST",
      url: "/auth/email-verification/resend",
      headers: { origin: "https://admin.booking.localhost" },
      payload: { emailVerificationId: "email_verification_123" },
    });
    const secondResponse = await app.inject({
      method: "POST",
      url: "/auth/email-verification/resend",
      headers: { origin: "https://admin.booking.localhost" },
      payload: { emailVerificationId: "email_verification_123" },
    });

    expect(firstResponse.statusCode).toBe(200);
    expect(secondResponse.statusCode).toBe(429);
    expect(secondResponse.json()).toEqual({
      state: "auth_failed",
      message: "Please wait before requesting another email.",
    });
    expect(resendCount).toBe(1);
  });

  it.each([
    {
      surface: "booking-admin" as const,
      email: "booking-signup@example.test",
      workosUserId: "user_workos_booking_signup",
      workosOrgId: "org_workos_booking_hotel",
      organizationId: "org_booking_hotel",
      selectedSession: "selected_booking_hotel_session",
      acceptedAgreements: { termsVersion: "2026-12-04", dpaVersion: "2026-12-04" },
    },
    {
      surface: "pms-web" as const,
      email: "pms-signup@example.test",
      workosUserId: "user_workos_pms_signup",
      workosOrgId: "org_workos_pms_hotel",
      organizationId: "org_pms_hotel",
      selectedSession: "selected_pms_hotel_session",
      acceptedAgreements: undefined,
    },
  ])("keeps hotel organization provisioning for $surface password signup", async (scenario) => {
    const commands: IdentityLifecycleCommand[] = [];
    const accept = vi.fn(async () => null);
    const workosCalls: string[] = [];
    let identityCreated = false;
    const unsignedSession: AuthKitSession = {
      ...session,
      organizationId: undefined,
      sealedSession: `${scenario.surface}-unselected-session`,
      user: {
        id: scenario.workosUserId,
        email: scenario.email,
        emailVerified: true,
        name: "Hotel Signup",
      },
    };
    const canonicalUser: IdentityUser = {
      userId: `user_${scenario.surface}`,
      email: scenario.email,
      name: unsignedSession.user.name,
      status: "active",
    };
    app = buildAuthSessionApp({
      allowedOrigins: [
        `https://${scenario.surface === "booking-admin" ? "admin.booking" : "pms"}.localhost`,
      ],
      authKitClient: createAuthKitClient({
        async createUser(input) {
          workosCalls.push("user");
          expect(input).toMatchObject({
            email: scenario.email,
            password: "correct-password",
            metadata: {
              auth_flow: "signup",
              surface: scenario.surface,
              signup_intent: "hotel",
            },
          });
          return unsignedSession.user;
        },
        async authenticateWithPassword(input) {
          workosCalls.push("password");
          expect(input).toMatchObject({
            email: scenario.email,
            password: "correct-password",
          });
          return unsignedSession;
        },
        async createSignupOrganization(input) {
          workosCalls.push("organization");
          expect(input).toMatchObject({
            externalId: `vayada-signup:${scenario.surface}:hotel:${scenario.workosUserId}`,
            metadata: {
              auth_flow: "signup",
              surface: scenario.surface,
              signup_intent: "hotel",
              organization_kind: "hotel_group",
              role_key: "hotel_owner",
            },
          });
          return { organizationId: scenario.workosOrgId };
        },
        async ensureSignupOrganizationMembership(input) {
          workosCalls.push("membership");
          expect(input).toEqual({
            workosUserId: scenario.workosUserId,
            workosOrganizationId: scenario.workosOrgId,
            roleKey: "hotel_owner",
          });
          return {
            membershipId: `om_${scenario.surface}`,
            roleSlugs: ["hotel_owner"],
            status: "active",
          };
        },
        async refreshSession(input) {
          workosCalls.push("refresh");
          expect(input).toEqual({
            sealedSession: `${scenario.surface}-unselected-session`,
            organizationId: scenario.workosOrgId,
          });
          return {
            ...unsignedSession,
            organizationId: scenario.workosOrgId,
            sealedSession: scenario.selectedSession,
          };
        },
      }),
      identityRepository: createIdentityRepository({
        userByProviderUserId: async () => (identityCreated ? canonicalUser : null),
        organizationByWorkosOrgId: async () => ({
          organizationId: scenario.organizationId,
          workosOrgId: scenario.workosOrgId,
          name: "Hotel Group",
          kind: "hotel_group",
          status: "active",
        }),
        activeMembership: async () => ({
          membershipId: `membership_${scenario.surface}`,
          status: "active",
          roleKey: "hotel_owner",
          workosMembershipId: `om_${scenario.surface}`,
          workosRoleSlugs: ["hotel_owner"],
        }),
      }),
      lifecycleCommandBus: {
        async execute(command) {
          commands.push(command);
          identityCreated ||= command.commandType === "identity.user.create";
          return {
            status: "accepted",
            commandId: command.commandId,
            idempotencyKey: command.idempotencyKey,
            userId: canonicalUser.userId,
            events: [],
          };
        },
      },
      surfacePolicies: {
        [scenario.surface]: {
          requiredOrganizationKind: "hotel_group",
          logoutReturnUrl: `https://${scenario.surface === "booking-admin" ? "admin.booking" : "pms"}.localhost/login`,
        },
      },
      hotelAccountAgreements: { accept },
    });

    const response = await app.inject({
      method: "POST",
      url: "/auth/password/signup",
      headers: {
        origin: `https://${scenario.surface === "booking-admin" ? "admin.booking" : "pms"}.localhost`,
      },
      payload: {
        email: scenario.email,
        password: "correct-password",
        surface: scenario.surface,
        type: "hotel",
        ...(scenario.acceptedAgreements ? { acceptedAgreements: scenario.acceptedAgreements } : {}),
      },
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers["set-cookie"]).toEqual(
      expect.arrayContaining([
        expect.stringContaining(`vayada_workos_session=${scenario.selectedSession}`),
      ]),
    );
    expect(response.json()).toMatchObject({
      organizationId: scenario.organizationId,
      workosOrganizationId: scenario.workosOrgId,
      organizationKind: "hotel_group",
      user: {
        id: `user_${scenario.surface}`,
        email: scenario.email,
        workosUserId: scenario.workosUserId,
      },
    });
    expect(commands).toEqual([
      expect.objectContaining({
        commandType: "identity.user.create",
        payload: expect.objectContaining({
          legacyUserType: "hotel",
        }),
      }),
      expect.objectContaining({
        commandType: "identity.access.grant",
        payload: expect.objectContaining({
          userId: canonicalUser.userId,
          organization: expect.objectContaining({
            kind: "hotel_group",
            workosOrgId: scenario.workosOrgId,
          }),
          membership: expect.objectContaining({
            roleKey: "hotel_owner",
            workosMembershipId: `om_${scenario.surface}`,
          }),
        }),
      }),
    ]);
    expect(commands[0]?.payload).not.toHaveProperty("organization");
    expect(commands[0]?.payload).not.toHaveProperty("membership");
    expect(workosCalls).toEqual(["user", "password", "organization", "membership", "refresh"]);
    // VAY-2246: only a ticked sign-up records the hotel terms and the DPA for the new account.
    if (scenario.acceptedAgreements)
      expect(accept).toHaveBeenCalledWith({
        organizationId: scenario.organizationId,
        userId: canonicalUser.userId,
        source: "signup",
        versions: scenario.acceptedAgreements,
      });
    else expect(accept).not.toHaveBeenCalled();
  });

  it("refuses a password sign-up that accepted other versions of the hotel terms or DPA", async () => {
    const createUser = vi.fn();
    app = buildAuthSessionApp({
      allowedOrigins: ["https://admin.booking.localhost"],
      surfacePolicies: { "booking-admin": { requiredOrganizationKind: ["hotel_group"] } },
      authKitClient: createAuthKitClient({ createUser }),
    });
    const response = await app.inject({
      method: "POST",
      url: "/auth/password/signup",
      headers: { origin: "https://admin.booking.localhost" },
      payload: {
        email: "hotel@example.test",
        password: "correct-password",
        surface: "booking-admin",
        type: "hotel",
        acceptedAgreements: { termsVersion: "2026-10-20", dpaVersion: "2026-10-24" },
      },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({
      state: "auth_failed",
      message: "Our terms have been updated. Reload the page, read them and accept them again.",
    });
    expect(createUser).not.toHaveBeenCalled();
  });

  it.each([
    [
      "password_strength_error",
      "This password isn't strong enough. Try several unrelated words or generate a unique password with a password manager.",
    ],
    ["unknown_provider_error", "Signup failed. Please check your details and try again."],
  ])("logs safe signup diagnostics and maps %s to an actionable message", async (code, message) => {
    const warn = vi.fn();
    app = buildAuthSessionApp({
      surfacePolicies: {
        "booking-admin": { requiredOrganizationKind: ["hotel_group"] },
      },
      authKitClient: createAuthKitClient({
        async createUser() {
          throw Object.assign(new Error("secret-password private@example.test"), {
            code,
            status: 422,
            requestID: "req_workos_123",
            rawData: { password: "secret-password", token: "secret-token" },
            headers: { authorization: "Bearer secret-token" },
          });
        },
      }),
    });
    app.addHook("onRequest", async (request) => {
      request.log.warn = warn;
    });
    const response = await app.inject({
      method: "POST",
      url: "/auth/password/signup",
      payload: {
        email: "private@example.test",
        password: "secret-password",
        surface: "booking-admin",
        type: "hotel",
      },
    });
    expect(response.statusCode, response.body).toBe(400);
    expect(response.json()).toEqual({
      state: "auth_failed",
      message,
    });
    expect(warn.mock.calls).toEqual([
      [
        {
          workos: { code, status: 422, requestId: "req_workos_123" },
          surface: "booking-admin",
        },
        "WorkOS password signup failed",
      ],
    ]);
  });

  const accountExists = {
    state: "account_exists",
    message: "This email already has a vayada account. Sign in instead.",
  };

  it.each([
    {
      name: "the 400 WorkOS sends for a taken email",
      // What @workos-inc/node throws for a taken email: a 400, never a 409 (VAY-2250).
      error: new BadRequestException({
        code: "user_creation_error",
        errors: [{ code: "email_not_available", message: "This email is not available." }],
        message: "Could not create user.",
        requestID: "req_workos_taken",
      }),
      statusCode: 409,
      body: accountExists,
    },
    {
      name: "a 409 conflict",
      error: { status: 409, name: "ConflictException" },
      statusCode: 409,
      body: accountExists,
    },
    {
      name: "a creation error for another reason",
      error: new BadRequestException({
        code: "user_creation_error",
        errors: [{ code: "another_reason", message: "Some other reason." }],
        message: "Could not create user.",
        requestID: "req_workos_other",
      }),
      statusCode: 400,
      body: {
        state: "auth_failed",
        message: "Signup failed. Please check your details and try again.",
      },
    },
  ])(
    "answers custom signup when WorkOS refuses with $name",
    async ({ error, statusCode, body }) => {
      let authenticateCalled = false;
      let organizationCalled = false;
      app = buildAuthSessionApp({
        allowedOrigins: ["https://admin.booking.localhost"],
        authKitClient: createAuthKitClient({
          async createUser() {
            throw error;
          },
          async authenticateWithPassword() {
            authenticateCalled = true;
            return session;
          },
          async createSignupOrganization() {
            organizationCalled = true;
            return { organizationId: "org_workos_existing_creator" };
          },
        }),
        surfacePolicies: {
          "booking-admin": {
            requiredOrganizationKind: ["hotel_group"],
          },
        },
      });

      const response = await app.inject({
        method: "POST",
        url: "/auth/password/signup",
        headers: { origin: "https://admin.booking.localhost" },
        payload: {
          email: "existing@example.test",
          password: "correct-password",
          surface: "booking-admin",
          type: "hotel",
        },
      });

      expect(response.statusCode).toBe(statusCode);
      expect(response.json()).toEqual(body);
      expect(authenticateCalled).toBe(false);
      expect(organizationCalled).toBe(false);
    },
  );

  it("returns verification-required state from custom signup without resending the WorkOS email", async () => {
    const commands: IdentityLifecycleCommand[] = [];
    let resendCalled = false;
    app = buildAuthSessionApp({
      allowedOrigins: ["https://admin.booking.localhost"],
      authKitClient: createAuthKitClient({
        async createUser() {
          return {
            id: "user_workos_unverified",
            email: "unverified@example.test",
            emailVerified: false,
          };
        },
        async authenticateWithPassword() {
          throw {
            code: "email_verification_required",
            pending_authentication_token: "pending_email",
            email: "unverified@example.test",
            email_verification_id: "email_verification_signup",
          };
        },
        async resendVerificationEmail() {
          resendCalled = true;
          return { email: "unverified@example.test" };
        },
        async createSignupOrganization() {
          throw new Error("Vayada organization should not be created before verification");
        },
      }),
      lifecycleCommandBus: {
        async execute(command) {
          commands.push(command);
          return {
            status: "accepted",
            commandId: command.commandId,
            idempotencyKey: command.idempotencyKey,
            events: [],
          };
        },
      },
      surfacePolicies: {
        "booking-admin": {
          requiredOrganizationKind: ["hotel_group"],
        },
      },
    });

    const response = await app.inject({
      method: "POST",
      url: "/auth/password/signup",
      headers: { origin: "https://admin.booking.localhost" },
      payload: {
        email: "unverified@example.test",
        password: "correct-password",
        surface: "booking-admin",
        type: "hotel",
      },
    });

    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({
      state: "email_verification_required",
      pendingAuthenticationToken: expect.any(String),
      emailVerificationId: "email_verification_signup",
    });
    expect(response.json().pendingAuthenticationToken).not.toBe("pending_email");
    expect(resendCalled).toBe(false);
    expect(commands).toEqual([]);
  });

  it("creates a hotel account from account type alone", async () => {
    const commands: IdentityLifecycleCommand[] = [];
    const workosCalls: string[] = [];
    const noOrgSession: AuthKitSession = {
      ...session,
      organizationId: undefined,
      sealedSession: "sealed-account-session",
      user: {
        ...session.user,
        id: "user_workos_account_signup",
        email: "account-signup@example.test",
      },
    };
    const hotelSession: AuthKitSession = {
      ...noOrgSession,
      accessToken: "hotel-workos-access-token",
      organizationId: "org_workos_onboarding_hotel",
      sealedSession: "hotel-selected-session",
    };
    app = buildAuthSessionApp({
      allowedOrigins: ["https://admin.booking.localhost"],
      authKitClient: createAuthKitClient({
        async authenticateSession() {
          return noOrgSession;
        },
        async createSignupOrganization(input) {
          workosCalls.push("organization");
          expect(input).toMatchObject({
            name: "Account Signup Hotel Group",
            externalId: "vayada-signup:booking-admin:hotel:user_workos_account_signup",
            metadata: {
              auth_flow: "signup",
              surface: "booking-admin",
              signup_intent: "hotel",
              organization_kind: "hotel_group",
              role_key: "hotel_owner",
            },
          });
          return { organizationId: "org_workos_onboarding_hotel" };
        },
        async ensureSignupOrganizationMembership(input) {
          workosCalls.push("membership");
          expect(input).toEqual({
            workosUserId: "user_workos_account_signup",
            workosOrganizationId: "org_workos_onboarding_hotel",
            roleKey: "hotel_owner",
          });
          return {
            membershipId: "om_onboarding_hotel",
            roleSlugs: ["hotel_owner"],
            status: "active",
          };
        },
        async refreshSession(input) {
          workosCalls.push("refresh");
          expect(input).toEqual({
            sealedSession: "sealed-account-session",
            organizationId: "org_workos_onboarding_hotel",
          });
          return hotelSession;
        },
      }),
      tokenVerifier: createTokenVerifier(noOrgSession),
      identityRepository: createIdentityRepository({
        userByProviderUserId: async () => ({
          userId: "user_signup",
          email: "account-signup@example.test",
          status: "active",
        }),
        organizationByWorkosOrgId: async () => ({
          organizationId: "org_onboarding_hotel",
          workosOrgId: "org_workos_onboarding_hotel",
          name: "Account Signup Hotel Group",
          kind: "hotel_group",
          status: "active",
        }),
        activeMembership: async () => ({
          membershipId: "membership_onboarding_hotel",
          status: "active",
          roleKey: "hotel_owner",
          workosMembershipId: "om_onboarding_hotel",
          workosRoleSlugs: ["hotel_owner"],
        }),
      }),
      lifecycleCommandBus: {
        async execute(command) {
          commands.push(command);
          return {
            status: "accepted",
            commandId: command.commandId,
            idempotencyKey: command.idempotencyKey,
            events: [],
          };
        },
      },
      surfacePolicies: {
        "booking-admin": {
          requiredOrganizationKind: ["hotel_group"],
          allowMissingOrganization: true,
        },
      },
    });

    const response = await app.inject({
      method: "POST",
      url: "/auth/onboarding",
      headers: {
        cookie:
          "vayada_workos_session=sealed-session; vayada_auth_csrf=stale-token; vayada_auth_csrf=csrf-token",
        origin: "https://admin.booking.localhost",
        "x-vayada-csrf": "csrf-token",
      },
      payload: {
        type: "hotel",
        surface: "booking-admin",
      },
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers["set-cookie"]).toEqual(
      expect.arrayContaining([
        expect.stringContaining("vayada_workos_session=hotel-selected-session"),
      ]),
    );
    expect(response.json()).toMatchObject({
      accessToken: "hotel-workos-access-token",
      csrfToken: "csrf-token",
      organizationId: "org_onboarding_hotel",
      workosOrganizationId: "org_workos_onboarding_hotel",
      organizationKind: "hotel_group",
      user: {
        id: "user_signup",
        email: "account-signup@example.test",
      },
    });
    expect(commands).toEqual([
      expect.objectContaining({
        commandType: "identity.access.grant",
        idempotencyKey: "workos-onboarding:user_signup:hotel",
        payload: expect.objectContaining({
          userId: "user_signup",
          organization: expect.objectContaining({
            kind: "hotel_group",
            name: "Account Signup Hotel Group",
            workosOrgId: "org_workos_onboarding_hotel",
          }),
          membership: expect.objectContaining({
            roleKey: "hotel_owner",
            propertyAccessMode: "all",
            workosMembershipId: "om_onboarding_hotel",
          }),
        }),
      }),
    ]);
    expect(workosCalls).toEqual(["organization", "membership", "refresh"]);
  });

  it("selects the server-validated invite-bound hotel organization for an existing multi-org user", async () => {
    const inviteCode = "VAY-secret-invite-code";
    const inviteId = "77777777-7777-4777-8777-777777777777";
    const inviteExternalId = `vayada-signup:booking-admin:hotel:invite:${inviteId}`;
    const commands: IdentityLifecycleCommand[] = [];
    const onboardingInputs: unknown[] = [];
    const existingHotelSession: AuthKitSession = {
      ...session,
      organizationId: "org_workos_existing_hotel",
      sealedSession: "existing-hotel-session",
      user: {
        ...session.user,
        id: "user_workos_invited_owner",
        email: "owner@example.test",
      },
    };
    const invitedHotelSession: AuthKitSession = {
      ...existingHotelSession,
      organizationId: "org_workos_invite_hotel",
      sealedSession: "invite-hotel-session",
      accessToken: "invite-hotel-access-token",
    };

    app = buildAuthSessionApp({
      allowedOrigins: ["https://admin.booking.localhost"],
      authKitClient: createAuthKitClient({
        async authenticateSession() {
          return existingHotelSession;
        },
        async createSignupOrganization(input) {
          expect(input).toMatchObject({
            name: "Alpenrose Hospitality",
            externalId: inviteExternalId,
          });
          expect(JSON.stringify(input)).not.toContain(inviteCode);
          return { organizationId: "org_workos_invite_hotel" };
        },
        async ensureSignupOrganizationMembership(input) {
          expect(input).toEqual({
            workosUserId: "user_workos_invited_owner",
            workosOrganizationId: "org_workos_invite_hotel",
            roleKey: "hotel_owner",
          });
          return {
            membershipId: "om_invite_hotel",
            roleSlugs: ["hotel_owner"],
            status: "active",
          };
        },
        async refreshSession(input) {
          expect(input).toEqual({
            sealedSession: "existing-hotel-session",
            organizationId: "org_workos_invite_hotel",
          });
          return invitedHotelSession;
        },
      }),
      identityRepository: createIdentityRepository({
        userByProviderUserId: async () => ({
          userId: "user_invited_owner",
          email: "owner@example.test",
          status: "active",
        }),
        organizationByWorkosOrgId: async (workosOrgId) =>
          workosOrgId === "org_workos_invite_hotel"
            ? {
                organizationId: "org_invite_hotel",
                workosOrgId,
                name: "Alpenrose Hospitality",
                kind: "hotel_group",
                status: "active",
              }
            : {
                organizationId: "org_existing_hotel",
                workosOrgId,
                name: "Existing Hotel Group",
                kind: "hotel_group",
                status: "active",
              },
        activeMembership: async (_userId, organizationId) => ({
          membershipId: `membership_${organizationId}`,
          status: "active",
          roleKey: "hotel_owner",
          workosMembershipId:
            organizationId === "org_invite_hotel" ? "om_invite_hotel" : "om_existing_hotel",
          workosRoleSlugs: ["hotel_owner"],
        }),
      }),
      lifecycleCommandBus: {
        async execute(command) {
          commands.push(command);
          return {
            status: "accepted",
            commandId: command.commandId,
            idempotencyKey: command.idempotencyKey,
            events: [],
          };
        },
      },
      hotelAccountInviteOnboarding: {
        async resolveForOnboarding(input) {
          onboardingInputs.push(input);
          return {
            inviteId,
            organizationName: "Alpenrose Hospitality",
            organizationExternalId: inviteExternalId,
          };
        },
      },
      surfacePolicies: {
        "booking-admin": {
          requiredOrganizationKind: ["hotel_group"],
        },
      },
    });

    const response = await app.inject({
      method: "POST",
      url: "/auth/onboarding",
      headers: {
        cookie: "vayada_workos_session=sealed-session; vayada_auth_csrf=csrf-token",
        origin: "https://admin.booking.localhost",
        "x-vayada-csrf": "csrf-token",
      },
      payload: { type: "hotel", surface: "booking-admin", inviteCode },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      organizationId: "org_invite_hotel",
      organizationKind: "hotel_group",
      workosOrganizationId: "org_workos_invite_hotel",
    });
    expect(onboardingInputs).toEqual([
      expect.objectContaining({
        code: inviteCode,
        actorEmail: "owner@example.test",
      }),
    ]);
    expect(commands).toEqual([
      expect.objectContaining({
        commandType: "identity.access.grant",
        idempotencyKey: `workos-onboarding:user_invited_owner:hotel:invite:${inviteId}`,
        payload: expect.objectContaining({
          organization: expect.objectContaining({
            name: "Alpenrose Hospitality",
            workosExternalId: inviteExternalId,
          }),
          membership: expect.objectContaining({
            permissionKeys: [
              "hotel_catalog.setup.read",
              "hotel_catalog.setup.manage",
              "hotel_catalog.products.manage",
            ],
          }),
        }),
      }),
    ]);
    expect(JSON.stringify(commands)).not.toContain(inviteCode);
  });

  it.each(["VAY-invalid-or-unavailable", "", "   ", "not-an-invite-code"])(
    "does not provision an organization when invite onboarding validation fails for %j",
    async (inviteCode) => {
      const createOrganization = vi.fn(async () => ({ organizationId: "unexpected" }));
      const resolveForOnboarding = vi.fn(async () => null);
      const noOrgSession = { ...session, organizationId: undefined };
      app = buildAuthSessionApp({
        allowedOrigins: ["https://admin.booking.localhost"],
        authKitClient: createAuthKitClient({
          async authenticateSession() {
            return noOrgSession;
          },
          createSignupOrganization: createOrganization,
        }),
        identityRepository: createIdentityRepository({
          userByProviderUserId: async () => user,
        }),
        hotelAccountInviteOnboarding: {
          resolveForOnboarding,
        },
        surfacePolicies: {
          "booking-admin": {
            requiredOrganizationKind: ["hotel_group"],
            allowMissingOrganization: true,
          },
        },
      });

      const response = await app.inject({
        method: "POST",
        url: "/auth/onboarding",
        headers: {
          cookie: "vayada_workos_session=sealed-session; vayada_auth_csrf=csrf-token",
          origin: "https://admin.booking.localhost",
          "x-vayada-csrf": "csrf-token",
        },
        payload: {
          type: "hotel",
          surface: "booking-admin",
          inviteCode,
        },
      });

      expect(response.statusCode).toBe(403);
      expect(response.json()).toEqual({
        state: "auth_failed",
        message: "This hotel account invitation is invalid or no longer available.",
      });
      expect(resolveForOnboarding).toHaveBeenCalledWith(
        expect.objectContaining({ code: inviteCode }),
      );
      expect(createOrganization).not.toHaveBeenCalled();
    },
  );

  // VAY-2262: the invite page moves to Booking Admin, so its surface may redeem invite-bound onboarding.
  it.each([
    ["booking-admin", "https://admin.booking.localhost", 403],
    ["pms-web", "https://pms.localhost", 400],
  ] as const)(
    "accepts invite-bound hotel onboarding from %s only where the invite page lives",
    async (surface, origin, expectedStatus) => {
      const resolveForOnboarding = vi.fn(async () => null);
      const noOrgSession = { ...session, organizationId: undefined };
      app = buildAuthSessionApp({
        allowedOrigins: [origin],
        authKitClient: createAuthKitClient({
          async authenticateSession() {
            return noOrgSession;
          },
        }),
        identityRepository: createIdentityRepository({
          userByProviderUserId: async () => user,
        }),
        hotelAccountInviteOnboarding: { resolveForOnboarding },
        surfacePolicies: {
          [surface]: { requiredOrganizationKind: "hotel_group", allowMissingOrganization: true },
        },
      });

      const response = await app.inject({
        method: "POST",
        url: "/auth/onboarding",
        headers: {
          cookie: "vayada_workos_session=sealed-session; vayada_auth_csrf=csrf-token",
          origin,
          "x-vayada-csrf": "csrf-token",
        },
        payload: { type: "hotel", surface, inviteCode: "VAY-secret-invite-code" },
      });

      expect(response.statusCode).toBe(expectedStatus);
      if (expectedStatus === 400) {
        expect(response.json()).toEqual({
          state: "auth_failed",
          message: "Unsupported onboarding.",
        });
        expect(resolveForOnboarding).not.toHaveBeenCalled();
      } else {
        expect(resolveForOnboarding).toHaveBeenCalledWith(
          expect.objectContaining({ code: "VAY-secret-invite-code" }),
        );
      }
    },
  );

  it("persists a refreshed WorkOS session when onboarding is already complete", async () => {
    const existingHotelSession: AuthKitSession = {
      ...session,
      sealedSession: "hotel-onboarding-refreshed-session",
      organizationId: "org_workos_hotel_workspace",
      user: {
        ...session.user,
        id: "user_workos_hotel",
        email: "hotel@example.com",
      },
    };
    app = buildAuthSessionApp({
      allowedOrigins: ["https://admin.booking.localhost"],
      authKitClient: createAuthKitClient({
        async authenticateSession() {
          return existingHotelSession;
        },
      }),
      identityRepository: createIdentityRepository({
        userByProviderUserId: async () => ({
          userId: "user_hotel",
          email: "hotel@example.com",
          status: "active",
        }),
        organizationByWorkosOrgId: async () => ({
          organizationId: "org_hotel_workspace",
          workosOrgId: "org_workos_hotel_workspace",
          name: "Hotel Group",
          kind: "hotel_group",
          status: "active",
        }),
        activeMembership: async () => ({
          membershipId: "membership_hotel_owner",
          status: "active",
          roleKey: "hotel_owner",
          workosMembershipId: "om_hotel_owner",
          workosRoleSlugs: ["hotel_owner"],
        }),
      }),
      surfacePolicies: {
        "booking-admin": {
          requiredOrganizationKind: ["hotel_group"],
        },
      },
    });

    const response = await app.inject({
      method: "POST",
      url: "/auth/onboarding",
      headers: {
        cookie: "vayada_workos_session=sealed-session; vayada_auth_csrf=csrf-token",
        origin: "https://admin.booking.localhost",
        "x-vayada-csrf": "csrf-token",
      },
      payload: { type: "hotel", surface: "booking-admin" },
    });

    expect(response.statusCode).toBe(200);
    expect(String(response.headers["set-cookie"])).toContain(
      "vayada_workos_session=hotel-onboarding-refreshed-session",
    );
  });

  // VAY-2260: the Marketplace is closing. No surface accepts a creator sign-up any more.
  // VAY-2271: the Marketplace and affiliate surfaces are gone; naming one is a client error.
  it("answers 400 for a retired or unknown auth surface", async () => {
    app = buildAuthSessionApp({ allowedOrigins: ["https://admin.booking.localhost"] });
    for (const surface of ["marketplace-web", "affiliate-dashboard", "nope"]) {
      const response = await app.inject({
        method: "GET",
        url: `/auth/session?surface=${surface}`,
        headers: { origin: "https://admin.booking.localhost" },
      });
      expect(response.statusCode).toBe(400);
      expect(response.json()).toEqual({
        error: "invalid_surface",
        message: "Unsupported auth surface.",
      });
    }
  });

  it("refuses creator onboarding on the booking-admin surface", async () => {
    const createOrganization = vi.fn();
    app = buildAuthSessionApp({
      allowedOrigins: ["https://admin.booking.localhost"],
      authKitClient: createAuthKitClient({
        async authenticateSession() {
          return { ...session, organizationId: undefined };
        },
        createSignupOrganization: createOrganization,
      }),
      surfacePolicies: {
        "booking-admin": {
          requiredOrganizationKind: ["hotel_group"],
          allowMissingOrganization: true,
        },
      },
    });

    const response = await app.inject({
      method: "POST",
      url: "/auth/onboarding",
      headers: {
        cookie: "vayada_workos_session=sealed-session; vayada_auth_csrf=csrf-token",
        origin: "https://admin.booking.localhost",
        "x-vayada-csrf": "csrf-token",
      },
      payload: { type: "creator", surface: "booking-admin" },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({
      state: "auth_failed",
      message: "Creator sign-ups are closed. The vayada Marketplace is no longer available.",
    });
    expect(createOrganization).not.toHaveBeenCalled();
  });

  it("refuses a creator Google sign-up on every surface", async () => {
    const getAuthorizationUrl = vi.fn(() => "https://auth.workos.test/google");
    for (const [surface, publicOrigin] of [
      ["booking-admin", "https://admin.booking.localhost"],
      ["pms-web", "https://pms.localhost"],
    ] as const) {
      app = buildAuthSessionApp({
        allowedOrigins: [publicOrigin],
        authKitClient: createAuthKitClient({ getAuthorizationUrl }),
        surfacePolicies: {
          [surface]: { requiredOrganizationKind: "hotel_group", allowMissingOrganization: true },
        },
      });

      const response = await app.inject({
        method: "GET",
        url:
          `/auth/oauth/google/start?surface=${surface}&flow=signup&type=creator` +
          `&return_to=${encodeURIComponent(`${publicOrigin}/login?auth=callback`)}`,
        headers: { host: "api.localhost", "x-forwarded-proto": "https" },
      });

      expect(response.statusCode, surface).toBe(400);
      expect(response.json()).toEqual({
        error: "invalid_signup",
        message: "Unsupported Google signup request.",
      });
      await app.close();
    }
    expect(getAuthorizationUrl).not.toHaveBeenCalled();
  });

  it("updates account details and profile media only for the signed-in user", async () => {
    const commands: IdentityLifecycleCommand[] = [];
    const workosNameUpdates: Array<{
      workosUserId: string;
      firstName: string;
      lastName: string;
    }> = [];
    let failWorkosNameUpdate = false;
    const hotelSession: AuthKitSession = {
      ...session,
      sealedSession: "profile-refreshed-session",
      organizationId: "org_workos_hotel_group",
      user: {
        ...session.user,
        id: "user_workos_hotel",
        email: "owner@alpenrose.example",
      },
    };
    app = buildAuthSessionApp({
      allowedOrigins: ["https://admin.booking.localhost"],
      authKitClient: createAuthKitClient({
        async authenticateSession() {
          return hotelSession;
        },
        async updateUserName(input) {
          if (failWorkosNameUpdate) throw new Error("WorkOS unavailable");
          workosNameUpdates.push(input);
        },
      }),
      identityRepository: createIdentityRepository({
        userByProviderUserId: async () => ({
          userId: "user_hotel_owner",
          email: "owner@alpenrose.example",
          status: "active",
        }),
        organizationByWorkosOrgId: async () => ({
          organizationId: "org_hotel_group",
          workosOrgId: "org_workos_hotel_group",
          name: "Alpenrose Hotel Group",
          kind: "hotel_group",
          status: "active",
        }),
        activeMembership: async () => ({
          membershipId: "membership_hotel_owner",
          status: "active",
          roleKey: "hotel_owner",
          workosMembershipId: "om_hotel_owner",
          workosRoleSlugs: ["hotel_owner"],
        }),
      }),
      lifecycleCommandBus: {
        async execute(command) {
          commands.push(command);
          return {
            status: "accepted",
            commandId: command.commandId,
            idempotencyKey: command.idempotencyKey,
            events: [],
          };
        },
      },
      surfacePolicies: {
        "booking-admin": {
          requiredOrganizationKind: ["hotel_group"],
        },
      },
      profileImageMediaRepository: approvedProfileImageRepository({
        actorUserId: "user_hotel_owner",
        ownerOrganizationId: "org_hotel_group",
      }),
    });

    const response = await app.inject({
      method: "POST",
      url: "/auth/profile",
      headers: {
        cookie: "vayada_workos_session=sealed-session; vayada_auth_csrf=csrf-token",
        origin: "https://admin.booking.localhost",
        "x-vayada-csrf": "csrf-token",
      },
      payload: {
        surface: "booking-admin",
        firstName: "Mary Jane",
        lastName: "Watson",
        phone: "+49 89 987654",
        profilePictureUrl: "https://media.example/users/profile.webp",
        profilePictureMediaObjectId: "media_profile_1",
      },
    });

    expect(response.statusCode).toBe(200);
    expect(String(response.headers["set-cookie"])).toContain(
      "vayada_workos_session=profile-refreshed-session",
    );
    expect(workosNameUpdates).toEqual([
      {
        workosUserId: "user_workos_hotel",
        firstName: "Mary Jane",
        lastName: "Watson",
      },
    ]);
    expect(commands).toEqual([
      expect.objectContaining({
        commandType: "identity.user.profile.update",
        payload: expect.objectContaining({
          userId: "user_hotel_owner",
          name: "Mary Jane Watson",
          phone: "+49 89 987654",
          profilePictureUrl: "https://media.example/users/profile.webp",
          profilePictureMediaObjectId: "media_profile_1",
        }),
      }),
    ]);

    const invalidPhone = await app.inject({
      method: "POST",
      url: "/auth/profile",
      headers: {
        cookie: "vayada_workos_session=sealed-session; vayada_auth_csrf=csrf-token",
        origin: "https://admin.booking.localhost",
        "x-vayada-csrf": "csrf-token",
      },
      payload: {
        surface: "booking-admin",
        phone: "sdfdsfsfsdfdsf",
      },
    });

    expect(invalidPhone.statusCode).toBe(400);
    expect(commands).toHaveLength(1);

    const clearedPhone = await app.inject({
      method: "POST",
      url: "/auth/profile",
      headers: {
        cookie: "vayada_workos_session=sealed-session; vayada_auth_csrf=csrf-token",
        origin: "https://admin.booking.localhost",
        "x-vayada-csrf": "csrf-token",
      },
      payload: {
        surface: "booking-admin",
        phone: "",
      },
    });

    expect(clearedPhone.statusCode).toBe(200);
    expect(commands[1]).toEqual(
      expect.objectContaining({
        commandType: "identity.user.profile.update",
        payload: expect.objectContaining({ userId: "user_hotel_owner", phone: null }),
      }),
    );
    expect(workosNameUpdates).toHaveLength(1);

    const clearedPhoto = await app.inject({
      method: "POST",
      url: "/auth/profile",
      headers: {
        cookie: "vayada_workos_session=sealed-session; vayada_auth_csrf=csrf-token",
        origin: "https://admin.booking.localhost",
        "x-vayada-csrf": "csrf-token",
      },
      payload: {
        surface: "booking-admin",
        profilePictureUrl: "",
        profilePictureMediaObjectId: "",
      },
    });

    expect(clearedPhoto.statusCode).toBe(200);
    expect(commands[2]).toEqual(
      expect.objectContaining({
        commandType: "identity.user.profile.update",
        payload: expect.objectContaining({
          userId: "user_hotel_owner",
          profilePictureUrl: null,
          profilePictureMediaObjectId: null,
        }),
      }),
    );

    const forged = await app.inject({
      method: "POST",
      url: "/auth/profile",
      headers: {
        cookie: "vayada_workos_session=sealed-session; vayada_auth_csrf=csrf-token",
        origin: "https://admin.booking.localhost",
        "x-vayada-csrf": "csrf-token",
      },
      payload: {
        surface: "booking-admin",
        userId: "user_someone_else",
        profilePictureUrl: "https://media.example/other.webp",
      },
    });

    expect(forged.statusCode).toBe(400);
    expect(commands).toHaveLength(3);

    failWorkosNameUpdate = true;
    const unavailable = await app.inject({
      method: "POST",
      url: "/auth/profile",
      headers: {
        cookie: "vayada_workos_session=sealed-session; vayada_auth_csrf=csrf-token",
        origin: "https://admin.booking.localhost",
        "x-vayada-csrf": "csrf-token",
      },
      payload: {
        surface: "booking-admin",
        firstName: "Mary",
        lastName: "Watson",
      },
    });

    expect(unavailable.statusCode).toBe(500);
    expect(commands).toHaveLength(3);
  });

  it("auto-selects a single PMS hotel-group organization without showing a selector", async () => {
    const noOrgSession: AuthKitSession = {
      ...session,
      organizationId: undefined,
      user: {
        ...session.user,
        id: "user_workos_hotel",
        email: "hotel@example.com",
      },
    };
    const pmsSession: AuthKitSession = {
      ...noOrgSession,
      accessToken: "pms-workos-access-token",
      sealedSession: "pms-sealed-session",
      organizationId: "org_workos_hotel_group",
    };
    let refreshedOrganizationId: string | undefined;

    app = buildAuthSessionApp({
      allowedOrigins: ["https://pms.localhost"],
      authKitClient: createAuthKitClient({
        async authenticateSession() {
          return noOrgSession;
        },
        async refreshSession(input) {
          refreshedOrganizationId = input.organizationId;
          return pmsSession;
        },
      }),
      tokenVerifier: createTokenVerifier(noOrgSession),
      identityRepository: createIdentityRepository({
        userByProviderUserId: async () => ({
          userId: "user_hotel_admin",
          email: "hotel@example.com",
          status: "active",
        }),
        membershipOrganizations: async () => [
          {
            organizationId: "org_platform",
            workosOrgId: "org_workos_platform",
            name: "Vayada Platform",
            kind: "platform",
            status: "active",
            membership: {
              membershipId: "membership_platform",
              status: "active",
              roleKey: "platform_admin",
              workosMembershipId: "om_platform",
              workosRoleSlugs: ["platform_admin"],
            },
          },
          {
            organizationId: "org_hotel_group",
            workosOrgId: "org_workos_hotel_group",
            name: "Alpenrose Hotel Group",
            kind: "hotel_group",
            status: "active",
            membership: {
              membershipId: "membership_hotel",
              status: "active",
              roleKey: "hotel_owner",
              workosMembershipId: "om_hotel",
              workosRoleSlugs: ["hotel_owner"],
            },
          },
        ],
        organizationByWorkosOrgId: async () => ({
          organizationId: "org_hotel_group",
          workosOrgId: "org_workos_hotel_group",
          name: "Alpenrose Hotel Group",
          kind: "hotel_group",
          status: "active",
        }),
        activeMembership: async () => ({
          membershipId: "membership_hotel",
          status: "active",
          roleKey: "hotel_owner",
          workosMembershipId: "om_hotel",
          workosRoleSlugs: ["hotel_owner"],
        }),
        linkedResources: async () => [],
      }),
      surfacePolicies: {
        "pms-web": {
          requiredOrganizationKind: "hotel_group",
          logoutReturnUrl: "https://pms.localhost/login",
          requireExplicitOrganizationSelection: true,
          selectedOrganizationCookieName: "vayada_pms_selected_org",
          requiredResourceLink: { product: "pms", resourceType: "pms_property" },
        },
      },
    });

    const response = await app.inject({
      method: "GET",
      url: "/auth/session?surface=pms-web",
      headers: {
        cookie: "vayada_workos_session=sealed-session; vayada_auth_csrf=csrf-token",
        origin: "https://pms.localhost",
      },
    });

    expect(response.statusCode).toBe(200);
    expect(refreshedOrganizationId).toBe("org_workos_hotel_group");
    expect(response.headers["set-cookie"]).toEqual(
      expect.arrayContaining([
        expect.stringContaining("vayada_workos_session=pms-sealed-session"),
        expect.stringContaining("vayada_pms_selected_org=org_workos_hotel_group"),
      ]),
    );
    expect(response.json()).toMatchObject({
      accessToken: "pms-workos-access-token",
      organizationId: "org_hotel_group",
      workosOrganizationId: "org_workos_hotel_group",
      organizationKind: "hotel_group",
      user: {
        id: "user_hotel_admin",
        email: "hotel@example.com",
      },
    });
    expect(response.json().organizationSelectionRequired).toBeUndefined();
    expect(response.json().resources).toEqual({ "pms:pms_property": [] });
  });

  it("returns a PMS organization selector filtered to active hotel groups", async () => {
    const noOrgSession: AuthKitSession = {
      ...session,
      sealedSession: "refreshed-no-org-session",
      organizationId: undefined,
    };
    const refreshedNoOrgSession: AuthKitSession = {
      ...noOrgSession,
      sealedSession: "refreshed-no-org-session-after-refresh",
    };
    app = buildAuthSessionApp({
      allowedOrigins: ["https://pms.localhost"],
      authKitClient: createAuthKitClient({
        async authenticateSession() {
          return noOrgSession;
        },
        async refreshSession() {
          return refreshedNoOrgSession;
        },
      }),
      tokenVerifier: createTokenVerifier(noOrgSession),
      identityRepository: createIdentityRepository({
        membershipOrganizations: async () => [
          {
            organizationId: "org_platform",
            workosOrgId: "org_workos_platform",
            name: "Vayada Platform",
            kind: "platform",
            status: "active",
            membership: {
              membershipId: "membership_platform",
              status: "active",
              roleKey: "platform_admin",
              workosMembershipId: "om_platform",
              workosRoleSlugs: ["platform_admin"],
            },
          },
          {
            organizationId: "org_hotel_alpenrose",
            workosOrgId: "org_workos_hotel_alpenrose",
            name: "Alpenrose Hotel Group",
            kind: "hotel_group",
            status: "active",
            membership: {
              membershipId: "membership_alpenrose",
              status: "active",
              roleKey: "hotel_owner",
              workosMembershipId: "om_alpenrose",
              workosRoleSlugs: ["hotel_owner"],
            },
          },
          {
            organizationId: "org_hotel_salzburg",
            workosOrgId: "org_workos_hotel_salzburg",
            name: "Alpenrose Salzburg",
            kind: "hotel_group",
            status: "active",
            membership: {
              membershipId: "membership_salzburg",
              status: "active",
              roleKey: "hotel_admin",
              workosMembershipId: "om_salzburg",
              workosRoleSlugs: ["hotel_admin"],
            },
          },
          {
            organizationId: "org_hotel_archived",
            workosOrgId: "org_workos_hotel_archived",
            name: "Archived Hotel",
            kind: "hotel_group",
            status: "archived",
            membership: {
              membershipId: "membership_archived",
              status: "active",
              roleKey: "hotel_admin",
              workosMembershipId: "om_archived",
              workosRoleSlugs: ["hotel_admin"],
            },
          },
        ],
      }),
      surfacePolicies: {
        "pms-web": {
          requiredOrganizationKind: "hotel_group",
          logoutReturnUrl: "https://pms.localhost/login",
        },
      },
    });

    const response = await app.inject({
      method: "GET",
      url: "/auth/session?surface=pms-web",
      headers: {
        cookie: "vayada_workos_session=sealed-session; vayada_auth_csrf=csrf-token",
        origin: "https://pms.localhost",
      },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      organizationSelectionRequired: true,
      csrfToken: expect.any(String),
      organizations: [
        {
          organizationId: "org_hotel_alpenrose",
          workosOrganizationId: "org_workos_hotel_alpenrose",
          displayName: "Alpenrose Hotel Group",
          kind: "hotel_group",
        },
        {
          organizationId: "org_hotel_salzburg",
          workosOrganizationId: "org_workos_hotel_salzburg",
          displayName: "Alpenrose Salzburg",
          kind: "hotel_group",
        },
      ],
    });
    expect(response.headers["set-cookie"]).toEqual(
      expect.arrayContaining([
        expect.stringContaining("vayada_workos_session=refreshed-no-org-session"),
        expect.stringContaining("vayada_auth_csrf="),
      ]),
    );

    const refreshResponse = await app.inject({
      method: "POST",
      url: "/auth/session/refresh",
      headers: {
        cookie: "vayada_workos_session=sealed-session; vayada_auth_csrf=csrf-token",
        origin: "https://pms.localhost",
        "x-vayada-csrf": "csrf-token",
      },
      payload: { surface: "pms-web" },
    });

    expect(refreshResponse.statusCode).toBe(200);
    expect(refreshResponse.json()).toMatchObject({
      organizationSelectionRequired: true,
      csrfToken: expect.any(String),
    });
    expect(refreshResponse.headers["set-cookie"]).toEqual(
      expect.arrayContaining([
        expect.stringContaining("vayada_workos_session=refreshed-no-org-session-after-refresh"),
        expect.stringContaining("vayada_auth_csrf="),
      ]),
    );
  });

  it("requires PMS organization selection when an ambient WorkOS org is ambiguous", async () => {
    const pmsSession: AuthKitSession = {
      ...session,
      sealedSession: "refreshed-ambiguous-pms-session",
      organizationId: "org_workos_hotel_alpenrose",
      user: {
        ...session.user,
        id: "user_workos_hotel",
        email: "hotel@example.com",
      },
    };
    app = buildAuthSessionApp({
      allowedOrigins: ["https://pms.localhost"],
      authKitClient: createAuthKitClient({
        async authenticateSession() {
          return null;
        },
        async refreshSession() {
          return { ...pmsSession, sealedSession: "refreshed-pms-unselected-session" };
        },
      }),
      tokenVerifier: createTokenVerifier(pmsSession),
      identityRepository: createIdentityRepository({
        userByProviderUserId: async () => ({
          userId: "user_hotel_admin",
          email: "hotel@example.com",
          status: "active",
        }),
        organizationByWorkosOrgId: async () => ({
          organizationId: "org_hotel_alpenrose",
          workosOrgId: "org_workos_hotel_alpenrose",
          name: "Alpenrose Hotel Group",
          kind: "hotel_group",
          status: "active",
        }),
        activeMembership: async () => ({
          membershipId: "membership_alpenrose",
          status: "active",
          roleKey: "hotel_owner",
          workosMembershipId: "om_alpenrose",
          workosRoleSlugs: ["hotel_owner"],
        }),
        membershipOrganizations: async () => [
          {
            organizationId: "org_hotel_alpenrose",
            workosOrgId: "org_workos_hotel_alpenrose",
            name: "Alpenrose Hotel Group",
            kind: "hotel_group",
            status: "active",
            membership: {
              membershipId: "membership_alpenrose",
              status: "active",
              roleKey: "hotel_owner",
              workosMembershipId: "om_alpenrose",
              workosRoleSlugs: ["hotel_owner"],
            },
          },
          {
            organizationId: "org_hotel_salzburg",
            workosOrgId: "org_workos_hotel_salzburg",
            name: "Alpenrose Salzburg",
            kind: "hotel_group",
            status: "active",
            membership: {
              membershipId: "membership_salzburg",
              status: "active",
              roleKey: "hotel_admin",
              workosMembershipId: "om_salzburg",
              workosRoleSlugs: ["hotel_admin"],
            },
          },
        ],
      }),
      surfacePolicies: {
        "pms-web": {
          requiredOrganizationKind: "hotel_group",
          logoutReturnUrl: "https://pms.localhost/login",
          requireExplicitOrganizationSelection: true,
          selectedOrganizationCookieName: "vayada_pms_selected_org",
        },
      },
    });

    const response = await app.inject({
      method: "GET",
      url: "/auth/session?surface=pms-web",
      headers: {
        cookie: "vayada_workos_session=sealed-session; vayada_auth_csrf=csrf-token",
        origin: "https://pms.localhost",
      },
    });

    expect(response.statusCode).toBe(200);
    expect(String(response.headers["set-cookie"])).toContain(
      "vayada_workos_session=refreshed-pms-unselected-session",
    );
    expect(response.json()).toMatchObject({
      organizationSelectionRequired: true,
      csrfToken: expect.any(String),
      organizations: [
        {
          organizationId: "org_hotel_alpenrose",
          workosOrganizationId: "org_workos_hotel_alpenrose",
          displayName: "Alpenrose Hotel Group",
          kind: "hotel_group",
        },
        {
          organizationId: "org_hotel_salzburg",
          workosOrganizationId: "org_workos_hotel_salzburg",
          displayName: "Alpenrose Salzburg",
          kind: "hotel_group",
        },
      ],
    });
    expect(response.headers["set-cookie"]).toEqual(
      expect.arrayContaining([
        expect.stringContaining("vayada_workos_session=refreshed-pms-unselected-session"),
        expect.stringContaining("vayada_auth_csrf="),
      ]),
    );

    const refreshResponse = await app.inject({
      method: "POST",
      url: "/auth/session/refresh",
      headers: {
        cookie: "vayada_workos_session=expired-session; vayada_auth_csrf=csrf-token",
        origin: "https://pms.localhost",
        "x-vayada-csrf": "csrf-token",
      },
      payload: { surface: "pms-web" },
    });
    expect(refreshResponse.statusCode).toBe(200);
    expect(refreshResponse.json()).toMatchObject({ organizationSelectionRequired: true });
    expect(String(refreshResponse.headers["set-cookie"])).toContain(
      "vayada_workos_session=refreshed-pms-unselected-session",
    );
  });

  it("returns a PMS organization selector from the compatibility token route when selection is required", async () => {
    const pmsSession: AuthKitSession = {
      ...session,
      organizationId: "org_workos_hotel_alpenrose",
      user: {
        ...session.user,
        id: "user_workos_hotel",
        email: "hotel@example.com",
      },
    };
    app = buildAuthSessionApp({
      allowedOrigins: ["https://pms.localhost"],
      authKitClient: createAuthKitClient({
        async authenticateSession() {
          return pmsSession;
        },
      }),
      tokenVerifier: createTokenVerifier(pmsSession),
      identityRepository: createIdentityRepository({
        userByProviderUserId: async () => ({
          userId: "user_hotel_admin",
          email: "hotel@example.com",
          status: "active",
        }),
        organizationByWorkosOrgId: async () => ({
          organizationId: "org_hotel_alpenrose",
          workosOrgId: "org_workos_hotel_alpenrose",
          name: "Alpenrose Hotel Group",
          kind: "hotel_group",
          status: "active",
        }),
        activeMembership: async () => ({
          membershipId: "membership_alpenrose",
          status: "active",
          roleKey: "hotel_owner",
          workosMembershipId: "om_alpenrose",
          workosRoleSlugs: ["hotel_owner"],
        }),
        membershipOrganizations: async () => [
          {
            organizationId: "org_hotel_alpenrose",
            workosOrgId: "org_workos_hotel_alpenrose",
            name: "Alpenrose Hotel Group",
            kind: "hotel_group",
            status: "active",
            membership: {
              membershipId: "membership_alpenrose",
              status: "active",
              roleKey: "hotel_owner",
              workosMembershipId: "om_alpenrose",
              workosRoleSlugs: ["hotel_owner"],
            },
          },
          {
            organizationId: "org_hotel_salzburg",
            workosOrgId: "org_workos_hotel_salzburg",
            name: "Alpenrose Salzburg",
            kind: "hotel_group",
            status: "active",
            membership: {
              membershipId: "membership_salzburg",
              status: "active",
              roleKey: "hotel_admin",
              workosMembershipId: "om_salzburg",
              workosRoleSlugs: ["hotel_admin"],
            },
          },
        ],
      }),
      surfacePolicies: {
        "pms-web": {
          requiredOrganizationKind: "hotel_group",
          logoutReturnUrl: "https://pms.localhost/login",
          legacyJwtSecret: "legacy-pms-secret",
          legacyJwtUserType: "hotel",
          requireExplicitOrganizationSelection: true,
          selectedOrganizationCookieName: "vayada_pms_selected_org",
          requiredResourceLink: { product: "pms", resourceType: "pms_property" },
        },
      },
    });

    const response = await app.inject({
      method: "POST",
      url: "/auth/compat/pms-web-token",
      headers: {
        cookie: "vayada_workos_session=sealed-session; vayada_auth_csrf=csrf-token",
        origin: "https://pms.localhost",
        "x-vayada-csrf": "csrf-token",
      },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      organizationSelectionRequired: true,
      csrfToken: "csrf-token",
      user: {
        id: "user_hotel_admin",
        email: "hotel@example.com",
      },
      organizations: [
        {
          organizationId: "org_hotel_alpenrose",
          workosOrganizationId: "org_workos_hotel_alpenrose",
          displayName: "Alpenrose Hotel Group",
          kind: "hotel_group",
        },
        {
          organizationId: "org_hotel_salzburg",
          workosOrganizationId: "org_workos_hotel_salzburg",
          displayName: "Alpenrose Salzburg",
          kind: "hotel_group",
        },
      ],
    });
  });

  it("stores the explicitly selected PMS organization after refresh", async () => {
    const pmsSession: AuthKitSession = {
      ...session,
      accessToken: "pms-workos-access-token",
      sealedSession: "pms-sealed-session",
      organizationId: "org_workos_hotel_salzburg",
      user: {
        ...session.user,
        id: "user_workos_hotel",
        email: "hotel@example.com",
      },
    };
    let refreshedOrganizationId: string | undefined;
    app = buildAuthSessionApp({
      allowedOrigins: ["https://pms.localhost"],
      authKitClient: createAuthKitClient({
        async refreshSession(input) {
          refreshedOrganizationId = input.organizationId;
          return pmsSession;
        },
      }),
      tokenVerifier: createTokenVerifier(pmsSession),
      identityRepository: createIdentityRepository({
        userByProviderUserId: async () => ({
          userId: "user_hotel_admin",
          email: "hotel@example.com",
          status: "active",
        }),
        organizationByWorkosOrgId: async () => ({
          organizationId: "org_hotel_salzburg",
          workosOrgId: "org_workos_hotel_salzburg",
          name: "Alpenrose Salzburg",
          kind: "hotel_group",
          status: "active",
        }),
        activeMembership: async () => ({
          membershipId: "membership_salzburg",
          status: "active",
          roleKey: "hotel_admin",
          workosMembershipId: "om_salzburg",
          workosRoleSlugs: ["hotel_admin"],
        }),
        membershipOrganizations: async () => [
          {
            organizationId: "org_hotel_alpenrose",
            workosOrgId: "org_workos_hotel_alpenrose",
            name: "Alpenrose Hotel Group",
            kind: "hotel_group",
            status: "active",
            membership: {
              membershipId: "membership_alpenrose",
              status: "active",
              roleKey: "hotel_owner",
              workosMembershipId: "om_alpenrose",
              workosRoleSlugs: ["hotel_owner"],
            },
          },
          {
            organizationId: "org_hotel_salzburg",
            workosOrgId: "org_workos_hotel_salzburg",
            name: "Alpenrose Salzburg",
            kind: "hotel_group",
            status: "active",
            membership: {
              membershipId: "membership_salzburg",
              status: "active",
              roleKey: "hotel_admin",
              workosMembershipId: "om_salzburg",
              workosRoleSlugs: ["hotel_admin"],
            },
          },
        ],
      }),
      surfacePolicies: {
        "pms-web": {
          requiredOrganizationKind: "hotel_group",
          logoutReturnUrl: "https://pms.localhost/login",
          requireExplicitOrganizationSelection: true,
          selectedOrganizationCookieName: "vayada_pms_selected_org",
        },
      },
    });

    const response = await app.inject({
      method: "POST",
      url: "/auth/session/refresh",
      headers: {
        cookie: "vayada_workos_session=sealed-session; vayada_auth_csrf=csrf-token",
        origin: "https://pms.localhost",
        "x-vayada-csrf": "csrf-token",
      },
      payload: {
        organizationId: "org_workos_hotel_salzburg",
        surface: "pms-web",
      },
    });

    expect(response.statusCode).toBe(200);
    expect(refreshedOrganizationId).toBe("org_workos_hotel_salzburg");
    expect(response.headers["set-cookie"]).toEqual(
      expect.arrayContaining([
        expect.stringContaining("vayada_workos_session=pms-sealed-session"),
        expect.stringContaining("vayada_pms_selected_org=org_workos_hotel_salzburg"),
      ]),
    );
    expect(response.json()).toMatchObject({
      organizationId: "org_hotel_salzburg",
      workosOrganizationId: "org_workos_hotel_salzburg",
      organizationKind: "hotel_group",
    });
  });

  it("refreshes a sealed session and returns an in-memory bearer token", async () => {
    app = buildAuthSessionApp();

    const response = await app.inject({
      method: "POST",
      url: "/auth/session/refresh",
      headers: {
        cookie: "vayada_workos_session=sealed-session; vayada_auth_csrf=csrf-token",
        origin: "https://admin.localhost",
        "x-vayada-csrf": "csrf-token",
      },
      payload: {
        organizationId: "org_workos_platform",
      },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().accessToken).toBe("refreshed-workos-access-token");
    expect(response.json().csrfToken).toBe("csrf-token");
    expect(response.headers["set-cookie"]).toContain(
      "vayada_workos_session=refreshed-sealed-session",
    );
  });

  it("refreshes an expired sealed session during cookie bootstrap", async () => {
    const authenticateSession = vi.fn(async () => null);
    const refreshSession = vi.fn(async () => ({
      ...session,
      accessToken: "refreshed-workos-access-token",
      sealedSession: "refreshed-sealed-session",
    }));
    app = buildAuthSessionApp({
      authKitClient: createAuthKitClient({ authenticateSession, refreshSession }),
    });

    const response = await app.inject({
      method: "GET",
      url: "/auth/session?surface=platform-admin",
      headers: {
        cookie: "vayada_workos_session=expired-sealed-session; vayada_auth_csrf=csrf-token",
        origin: "https://admin.localhost",
      },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().accessToken).toBe("refreshed-workos-access-token");
    expect(authenticateSession).toHaveBeenCalledWith({
      sealedSession: "expired-sealed-session",
    });
    expect(refreshSession).toHaveBeenCalledWith({
      sealedSession: "expired-sealed-session",
    });
    expect(String(response.headers["set-cookie"])).toContain(
      "vayada_workos_session=refreshed-sealed-session",
    );
  });

  it("sets CORS headers for credentialed browser session refreshes", async () => {
    app = buildAuthSessionApp();

    const preflight = await app.inject({
      method: "OPTIONS",
      url: "/auth/session/refresh",
      headers: {
        origin: "https://admin.localhost",
        "access-control-request-method": "POST",
      },
    });

    expect(preflight.statusCode).toBe(204);
    expect(preflight.headers["access-control-allow-origin"]).toBe("https://admin.localhost");
    expect(preflight.headers["access-control-allow-credentials"]).toBe("true");
  });

  it("no longer mints a legacy Marketplace compatibility token for platform admins", async () => {
    app = buildAuthSessionApp();

    const response = await app.inject({
      method: "POST",
      url: "/auth/compat/marketplace-admin-token",
      headers: {
        cookie: "vayada_workos_session=sealed-session; vayada_auth_csrf=csrf-token",
        origin: "https://admin.localhost",
        "x-vayada-csrf": "csrf-token",
      },
    });

    expect(response.statusCode).toBe(404);
  });

  it("mints a hotel-scoped booking compatibility token for a hotel-group session", async () => {
    const auditEvents: ProductAuditEvent[] = [];
    const hotelSession: AuthKitSession = {
      ...session,
      organizationId: "org_workos_hotel_group",
      user: {
        ...session.user,
        id: "user_workos_hotel",
        email: "hotel@example.com",
      },
    };
    app = buildAuthSessionApp({
      allowedOrigins: ["https://admin.booking.localhost"],
      authKitClient: createAuthKitClient({
        async authenticateSession() {
          return hotelSession;
        },
      }),
      tokenVerifier: createTokenVerifier(hotelSession),
      identityRepository: createIdentityRepository({
        userByProviderUserId: async () => ({
          userId: "user_hotel_admin",
          email: "hotel@example.com",
          status: "active",
        }),
        organizationByWorkosOrgId: async () => ({
          organizationId: "org_hotel_group",
          workosOrgId: "org_workos_hotel_group",
          name: "Alpenrose Hotel Group",
          kind: "hotel_group",
          status: "active",
        }),
        activeMembership: async () => ({
          membershipId: "membership_hotel",
          status: "active",
          roleKey: "hotel_owner",
          workosMembershipId: "om_hotel",
          workosRoleSlugs: ["hotel_owner"],
        }),
        linkedResources: async () => [
          {
            product: "hotel_catalog",
            resourceType: "property",
            resourceId: "booking_hotel_alpenrose",
            relationship: "owner",
            status: "active",
          },
          {
            product: "booking",
            resourceType: "booking_hotel",
            resourceId: "booking_hotel_alpenrose",
            relationship: "owner",
            status: "active",
          },
        ],
      }),
      surfacePolicies: {
        "booking-admin": {
          requiredOrganizationKind: "hotel_group",
          logoutReturnUrl: "https://admin.booking.localhost/login",
          legacyJwtSecret: "legacy-booking-secret",
          legacyJwtUserType: "hotel",
          requiredResourceLink: { product: "booking", resourceType: "booking_hotel" },
        },
      },
      productAuditSink: {
        async record(event) {
          auditEvents.push(event);
        },
      },
    });

    const response = await app.inject({
      method: "POST",
      url: "/auth/compat/booking-admin-token",
      headers: {
        cookie: "vayada_workos_session=sealed-session; vayada_auth_csrf=csrf-token",
        origin: "https://admin.booking.localhost",
        "x-vayada-csrf": "csrf-token",
      },
    });

    expect(response.statusCode).toBe(200);
    expect(readJwtPayload(response.json().accessToken)).toMatchObject({
      sub: "user_hotel_admin",
      email: "hotel@example.com",
      type: "hotel",
      org: "org_hotel_group",
      surface: "booking-admin",
      resources: {
        "booking:booking_hotel": ["booking_hotel_alpenrose"],
      },
    });
    expect(auditEvents).toContainEqual(
      expect.objectContaining({
        action: "auth.compatibility_token.issued",
        actorUserId: "user_hotel_admin",
        organizationId: "org_hotel_group",
        surface: "booking-admin",
        resourceScope: {
          "booking:booking_hotel": ["booking_hotel_alpenrose"],
        },
      }),
    );
  });

  it("recomputes assigned booking properties and fails closed on invalid access state", async () => {
    const hotelSession: AuthKitSession = {
      ...session,
      organizationId: "org_workos_hotel_group",
      user: {
        ...session.user,
        id: "user_workos_hotel",
        email: "hotel@example.com",
      },
    };
    let userStatus: IdentityUser["status"] = "active";
    let propertyScope: MembershipPropertyScope | null = {
      mode: "assigned",
      roleKey: "hotel_owner",
      accessOrigin: "agency",
      assignedPropertyIds: [
        "booking_hotel_bergwald",
        "booking_hotel_alpenrose",
        "foreign_property",
      ],
    };
    let propertyScopeError: Error | undefined;
    const findMembershipPropertyScope = vi.fn(async () => {
      if (propertyScopeError) throw propertyScopeError;
      return propertyScope;
    });
    app = buildAuthSessionApp({
      allowedOrigins: ["https://admin.booking.localhost"],
      authKitClient: createAuthKitClient({
        async authenticateSession() {
          return hotelSession;
        },
      }),
      tokenVerifier: createTokenVerifier(hotelSession),
      identityRepository: createIdentityRepository({
        userByProviderUserId: async () => ({
          userId: "user_hotel_admin",
          email: "hotel@example.com",
          status: userStatus,
        }),
        organizationByWorkosOrgId: async () => ({
          organizationId: "org_hotel_group",
          workosOrgId: "org_workos_hotel_group",
          name: "Alpenrose Hotel Group",
          kind: "hotel_group",
          status: "active",
        }),
        activeMembership: async () => ({
          membershipId: "membership_hotel",
          status: "active",
          roleKey: "hotel_owner",
          workosMembershipId: "om_hotel",
          workosRoleSlugs: ["hotel_owner"],
        }),
        linkedResources: async () => [
          {
            product: "hotel_catalog",
            resourceType: "property",
            resourceId: "booking_hotel_alpenrose",
            relationship: "owner",
            status: "active",
          },
          {
            product: "hotel_catalog",
            resourceType: "property",
            resourceId: "booking_hotel_bergwald",
            relationship: "operator",
            status: "active",
          },
          {
            product: "booking",
            resourceType: "booking_hotel",
            resourceId: "booking_hotel_alpenrose",
            relationship: "owner",
            status: "active",
          },
          {
            product: "booking",
            resourceType: "booking_hotel",
            resourceId: "booking_hotel_bergwald",
            relationship: "front_desk",
            status: "active",
          },
        ],
      }),
      propertyAccessRepository: { findMembershipPropertyScope },
      surfacePolicies: {
        "booking-admin": {
          requiredOrganizationKind: "hotel_group",
          logoutReturnUrl: "https://admin.booking.localhost/login",
          requiredResourceLink: { product: "booking", resourceType: "booking_hotel" },
        },
      },
    });

    const response = await app.inject({
      method: "GET",
      url: "/auth/session?surface=booking-admin",
      headers: {
        cookie: "vayada_workos_session=sealed-session; vayada_auth_csrf=csrf-token",
        origin: "https://admin.booking.localhost",
      },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      accessToken: "workos-access-token",
      organizationId: "org_hotel_group",
      workosOrganizationId: "org_workos_hotel_group",
      organizationKind: "hotel_group",
      resources: {
        "booking:booking_hotel": ["booking_hotel_alpenrose"],
      },
      user: {
        id: "user_hotel_admin",
        email: "hotel@example.com",
      },
    });

    propertyScope = { ...propertyScope, assignedPropertyIds: [] };
    const emptyResponse = await app.inject({
      method: "GET",
      url: "/auth/session?surface=booking-admin",
      headers: {
        cookie: "vayada_workos_session=sealed-session; vayada_auth_csrf=csrf-token",
        origin: "https://admin.booking.localhost",
      },
    });
    expect(emptyResponse.statusCode).toBe(200);
    expect(emptyResponse.json().resources).toEqual({ "booking:booking_hotel": [] });

    propertyScope = { ...propertyScope, mode: "unknown" };
    const invalidResponse = await app.inject({
      method: "GET",
      url: "/auth/session?surface=booking-admin",
      headers: {
        cookie: "vayada_workos_session=sealed-session",
        origin: "https://admin.booking.localhost",
      },
    });
    expect(invalidResponse.statusCode).toBe(403);

    propertyScopeError = new Error("database password leaked");
    const failureResponse = await app.inject({
      method: "GET",
      url: "/auth/session?surface=booking-admin",
      headers: {
        cookie: "vayada_workos_session=sealed-session",
        origin: "https://admin.booking.localhost",
      },
    });
    expect(failureResponse.statusCode).toBe(403);
    expect(failureResponse.json()).toEqual({
      error: "auth_session_rejected",
      message: "AuthKit session was rejected.",
    });

    propertyScopeError = undefined;
    userStatus = "suspended";
    const scopeCalls = findMembershipPropertyScope.mock.calls.length;
    const suspendedResponse = await app.inject({
      method: "GET",
      url: "/auth/session?surface=booking-admin",
      headers: {
        cookie: "vayada_workos_session=sealed-session",
        origin: "https://admin.booking.localhost",
      },
    });
    expect(suspendedResponse.statusCode).toBe(403);
    expect(findMembershipPropertyScope).toHaveBeenCalledTimes(scopeCalls);
  });

  it("returns an explicit empty PMS scope before a PMS product resource link exists", async () => {
    const pmsSession: AuthKitSession = {
      ...session,
      organizationId: "org_workos_hotel_group",
      user: {
        ...session.user,
        id: "user_workos_hotel",
        email: "hotel@example.com",
      },
    };
    app = buildAuthSessionApp({
      allowedOrigins: ["https://pms.localhost"],
      authKitClient: createAuthKitClient({
        async authenticateSession() {
          return pmsSession;
        },
      }),
      tokenVerifier: createTokenVerifier(pmsSession),
      identityRepository: createIdentityRepository({
        userByProviderUserId: async () => ({
          userId: "user_hotel_admin",
          email: "hotel@example.com",
          status: "active",
        }),
        organizationByWorkosOrgId: async () => ({
          organizationId: "org_hotel_group",
          workosOrgId: "org_workos_hotel_group",
          name: "Alpenrose Hotel Group",
          kind: "hotel_group",
          status: "active",
        }),
        activeMembership: async () => ({
          membershipId: "membership_hotel",
          status: "active",
          roleKey: "hotel_owner",
          workosMembershipId: "om_hotel",
          workosRoleSlugs: ["hotel_owner"],
        }),
        linkedResources: async () => [],
      }),
      surfacePolicies: {
        "pms-web": {
          requiredOrganizationKind: "hotel_group",
          logoutReturnUrl: "https://pms.localhost/login",
          requiredResourceLink: { product: "pms", resourceType: "pms_property" },
        },
      },
    });

    const response = await app.inject({
      method: "GET",
      url: "/auth/session?surface=pms-web",
      headers: {
        cookie: "vayada_workos_session=sealed-session; vayada_auth_csrf=csrf-token",
        origin: "https://pms.localhost",
      },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      organizationId: "org_hotel_group",
      workosOrganizationId: "org_workos_hotel_group",
      organizationKind: "hotel_group",
      user: {
        id: "user_hotel_admin",
        email: "hotel@example.com",
      },
    });
    expect(response.json().resources).toEqual({ "pms:pms_property": [] });
  });

  it("rejects hotel-admin compatibility tokens when no properties are assigned", async () => {
    const hotelSession: AuthKitSession = {
      ...session,
      organizationId: "org_workos_hotel_group",
    };
    app = buildAuthSessionApp({
      allowedOrigins: ["https://admin.booking.localhost"],
      authKitClient: createAuthKitClient({
        async authenticateSession() {
          return hotelSession;
        },
      }),
      tokenVerifier: createTokenVerifier(hotelSession),
      identityRepository: createIdentityRepository({
        organizationByWorkosOrgId: async () => ({
          organizationId: "org_hotel_group",
          workosOrgId: "org_workos_hotel_group",
          name: "Alpenrose Hotel Group",
          kind: "hotel_group",
          status: "active",
        }),
        activeMembership: async () => ({
          membershipId: "membership_hotel",
          status: "active",
          roleKey: "hotel_owner",
          workosMembershipId: "om_hotel",
          workosRoleSlugs: ["hotel_owner"],
        }),
        linkedResources: async () => [
          {
            product: "hotel_catalog",
            resourceType: "property",
            resourceId: "booking_hotel_alpenrose",
            relationship: "owner",
            status: "active",
          },
          {
            product: "booking",
            resourceType: "booking_hotel",
            resourceId: "booking_hotel_alpenrose",
            relationship: "owner",
            status: "active",
          },
        ],
      }),
      propertyAccessRepository: {
        async findMembershipPropertyScope() {
          return {
            mode: "assigned",
            roleKey: "hotel_owner",
            accessOrigin: "agency",
            assignedPropertyIds: [],
          };
        },
      },
      surfacePolicies: {
        "booking-admin": {
          requiredOrganizationKind: "hotel_group",
          logoutReturnUrl: "https://admin.booking.localhost/login",
          legacyJwtSecret: "legacy-booking-secret",
          legacyJwtUserType: "hotel",
          requiredResourceLink: { product: "booking", resourceType: "booking_hotel" },
        },
      },
    });

    const response = await app.inject({
      method: "POST",
      url: "/auth/compat/booking-admin-token",
      headers: {
        cookie: "vayada_workos_session=sealed-session; vayada_auth_csrf=csrf-token",
        origin: "https://admin.booking.localhost",
        "x-vayada-csrf": "csrf-token",
      },
    });

    expect(response.statusCode).toBe(403);
    expect(response.json().message).toContain("booking/booking_hotel resource link");
  });

  it("mints a PMS compatibility token scoped to the selected PMS property", async () => {
    const pmsSession: AuthKitSession = {
      ...session,
      organizationId: "org_workos_hotel_group",
    };
    app = buildAuthSessionApp({
      allowedOrigins: ["https://pms.localhost"],
      authKitClient: createAuthKitClient({
        async authenticateSession() {
          return pmsSession;
        },
      }),
      tokenVerifier: createTokenVerifier(pmsSession),
      identityRepository: createIdentityRepository({
        organizationByWorkosOrgId: async () => ({
          organizationId: "org_hotel_group",
          workosOrgId: "org_workos_hotel_group",
          name: "Alpenrose Hotel Group",
          kind: "hotel_group",
          status: "active",
        }),
        activeMembership: async () => ({
          membershipId: "membership_hotel",
          status: "active",
          roleKey: "hotel_owner",
          workosMembershipId: "om_hotel",
          workosRoleSlugs: ["hotel_owner"],
        }),
        linkedResources: async () => [
          {
            product: "hotel_catalog",
            resourceType: "property",
            resourceId: "property_alpenrose",
            relationship: "operator",
            status: "active",
          },
          {
            product: "pms",
            resourceType: "pms_property",
            resourceId: "property_alpenrose",
            relationship: "operator",
            status: "active",
          },
        ],
      }),
      surfacePolicies: {
        "pms-web": {
          requiredOrganizationKind: "hotel_group",
          logoutReturnUrl: "https://pms.localhost/login",
          legacyJwtSecret: "legacy-pms-secret",
          legacyJwtUserType: "hotel",
          requiredResourceLink: { product: "pms", resourceType: "pms_property" },
        },
      },
    });

    const response = await app.inject({
      method: "POST",
      url: "/auth/compat/pms-web-token",
      headers: {
        cookie: "vayada_workos_session=sealed-session; vayada_auth_csrf=csrf-token",
        origin: "https://pms.localhost",
        "x-vayada-csrf": "csrf-token",
      },
    });

    expect(response.statusCode).toBe(200);
    expect(readJwtPayload(response.json().accessToken)).toMatchObject({
      sub: "user_platform_admin",
      email: "f.maliqi@vayada.com",
      type: "hotel",
      org: "org_hotel_group",
      surface: "pms-web",
      resources: {
        "pms:pms_property": ["property_alpenrose"],
      },
    });
  });

  it("clears the sealed session and returns the WorkOS logout URL", async () => {
    const auditEvents: ProductAuditEvent[] = [];
    app = buildAuthSessionApp({
      productAuditSink: {
        async record(event) {
          auditEvents.push(event);
        },
      },
    });

    const response = await app.inject({
      method: "POST",
      url: "/auth/logout",
      headers: {
        cookie: "vayada_workos_session=sealed-session; vayada_auth_csrf=csrf-token",
        origin: "https://admin.localhost",
        "x-vayada-csrf": "csrf-token",
      },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      logoutUrl: "https://auth.workos.test/logout?return_to=https%3A%2F%2Fadmin.localhost%2Flogin",
    });
    expect(response.headers["set-cookie"]).toEqual(
      expect.arrayContaining([expect.stringContaining("vayada_workos_session=;")]),
    );
    expect(auditEvents).toEqual([
      expect.objectContaining({
        action: "auth.logout",
        actorUserId: "user_platform_admin",
      }),
    ]);
  });

  it("uses a validated logout return_to for product surfaces", async () => {
    app = buildAuthSessionApp({
      allowedOrigins: ["https://admin.booking.localhost"],
      surfacePolicies: {
        "booking-admin": {
          requiredOrganizationKind: ["hotel_group"],
        },
      },
    });

    const response = await app.inject({
      method: "POST",
      url: "/auth/logout",
      headers: {
        cookie: "vayada_workos_session=sealed-session; vayada_auth_csrf=csrf-token",
        origin: "https://admin.booking.localhost",
        "x-vayada-csrf": "csrf-token",
      },
      payload: {
        surface: "booking-admin",
        return_to: "https://admin.booking.localhost/login",
      },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      logoutUrl:
        "https://auth.workos.test/logout?return_to=https%3A%2F%2Fadmin.booking.localhost%2Flogin",
    });
  });

  it("uses the refreshed sealed session when generating the WorkOS logout URL", async () => {
    const refreshedSession: AuthKitSession = {
      ...session,
      sealedSession: "refreshed-logout-sealed-session",
    };
    let logoutSealedSession: string | undefined;
    app = buildAuthSessionApp({
      authKitClient: createAuthKitClient({
        async authenticateSession() {
          return refreshedSession;
        },
        async getLogoutUrl(input) {
          logoutSealedSession = input.sealedSession;
          return `https://auth.workos.test/logout?return_to=${encodeURIComponent(input.returnTo)}`;
        },
      }),
    });

    const response = await app.inject({
      method: "POST",
      url: "/auth/logout",
      headers: {
        cookie: "vayada_workos_session=expired-sealed-session; vayada_auth_csrf=csrf-token",
        origin: "https://admin.localhost",
        "x-vayada-csrf": "csrf-token",
      },
    });

    expect(response.statusCode).toBe(200);
    expect(logoutSealedSession).toBe("refreshed-logout-sealed-session");
  });

  it.each([
    { failedOperation: "session authentication", expectedAuditCalls: 0, usesFallbackUrl: false },
    { failedOperation: "audit recording", expectedAuditCalls: 1, usesFallbackUrl: false },
    { failedOperation: "logout URL generation", expectedAuditCalls: 1, usesFallbackUrl: true },
  ] as const)(
    "expires every auth cookie when $failedOperation rejects",
    async ({ failedOperation, expectedAuditCalls, usesFallbackUrl }) => {
      const authenticateSession = vi.fn(async () => {
        if (failedOperation === "session authentication") {
          throw new Error("WorkOS session authentication unavailable");
        }
        return session;
      });
      const getLogoutUrl = vi.fn(async (input: { returnTo: string }) => {
        if (failedOperation === "logout URL generation") {
          throw new Error("WorkOS logout endpoint unavailable");
        }
        return `https://auth.workos.test/logout?return_to=${encodeURIComponent(input.returnTo)}`;
      });
      const recordAudit = vi.fn(async () => {
        if (failedOperation === "audit recording") {
          throw new Error("Audit sink unavailable");
        }
      });
      app = buildAuthSessionApp({
        cookieSecure: true,
        cookieDomain: ".localhost",
        authKitClient: createAuthKitClient({ authenticateSession, getLogoutUrl }),
        productAuditSink: { record: recordAudit },
        surfacePolicies: {
          "platform-admin": {
            requiredOrganizationKind: "platform",
            publicOrigin: "https://admin.localhost",
            firstPartySession: true,
            logoutReturnUrl: "https://admin.localhost/login",
            selectedOrganizationCookieName: "vayada_platform_selected_org",
          },
        },
      });

      const response = await app.inject({
        method: "POST",
        url: "/auth/logout",
        headers: {
          cookie:
            "vayada_fp_workos_session=sealed-session; vayada_fp_auth_csrf=csrf-token; " +
            "vayada_fp_platform_selected_org=org_workos_platform",
          origin: "https://admin.localhost",
          "x-vayada-csrf": "csrf-token",
        },
        payload: { surface: "platform-admin" },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        logoutUrl: usesFallbackUrl
          ? "https://admin.localhost/login"
          : "https://auth.workos.test/logout?return_to=https%3A%2F%2Fadmin.localhost%2Flogin",
      });
      const setCookieHeaders = response.headers["set-cookie"];
      expect(Array.isArray(setCookieHeaders)).toBe(true);
      for (const [activeCookieName, legacyCookieName] of [
        ["vayada_fp_workos_session", "vayada_workos_session"],
        ["vayada_fp_auth_csrf", "vayada_auth_csrf"],
        ["vayada_fp_oauth_state", "vayada_oauth_state"],
        ["vayada_fp_platform_selected_org", "vayada_platform_selected_org"],
      ]) {
        const expiredCookie = (setCookieHeaders as string[]).find(
          (cookie) => cookie.startsWith(`${activeCookieName}=`) && !cookie.includes("Domain="),
        );
        expect(expiredCookie).toContain("Max-Age=0");
        const expiredDomainCookie = (setCookieHeaders as string[]).find(
          (cookie) =>
            cookie.startsWith(`${legacyCookieName}=`) && cookie.includes("Domain=.localhost"),
        );
        expect(expiredDomainCookie).toContain("Max-Age=0");
      }
      expect(authenticateSession).toHaveBeenCalledTimes(1);
      expect(recordAudit).toHaveBeenCalledTimes(expectedAuditCalls);
      expect(getLogoutUrl).toHaveBeenCalledTimes(1);
    },
  );

  it("creates and atomically redeems an audience-bound first-party handoff", async () => {
    const handoffs = createMemoryHandoffRepository();
    app = buildAuthSessionApp(handoffAuthOptions(handoffs.repository));

    const created = await createBookingHandoff(app);
    expect(created.statusCode).toBe(200);
    expect(created.headers["set-cookie"]).toEqual(
      expect.arrayContaining([
        expect.stringContaining("vayada_fp_workos_session=hotel-sealed-session"),
      ]),
    );
    const destination = new URL(created.json().destination);
    expect(`${destination.origin}${destination.pathname}`).toBe(
      "https://admin.booking.localhost/handoff",
    );
    expect(destination.search).toBe("");
    const code = new URLSearchParams(destination.hash.slice(1)).get("code");
    expect(code).toMatch(/^[A-Za-z0-9_-]{43}$/);

    const redeemed = await redeemHandoff(app, code!, "booking-admin");
    expect(redeemed.statusCode).toBe(200);
    expect(redeemed.json()).toEqual({
      routingHints: {
        organizationId: "org_hotel_group",
        propertyId: "property_alpenrose",
        workosOrganizationId: "org_workos_hotel_group",
      },
      targetPath: "/dashboard?from=marketplace",
    });
    expect(redeemed.headers["set-cookie"]).toEqual(
      expect.arrayContaining([
        expect.stringContaining("vayada_fp_workos_session=hotel-sealed-session"),
        expect.stringContaining("vayada_fp_auth_csrf="),
      ]),
    );

    const replayed = await redeemHandoff(app, code!, "booking-admin");
    expect(replayed.statusCode).toBe(401);
    expect(replayed.json()).toEqual({ error: "invalid_handoff" });
    expect(replayed.headers["set-cookie"]).toBeUndefined();
  });

  it("refuses to mint a target cookie after the provider session was logged out", async () => {
    const handoffs = createMemoryHandoffRepository();
    const isSessionActive = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    app = buildAuthSessionApp(
      handoffAuthOptions(
        handoffs.repository,
        createAuthKitClient({
          async authenticateSession() {
            return handoffHotelSession;
          },
          isSessionActive,
        }),
      ),
    );

    const destination = new URL((await createBookingHandoff(app)).json().destination);
    const code = new URLSearchParams(destination.hash.slice(1)).get("code")!;
    const response = await redeemHandoff(app, code, "booking-admin");

    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({ error: "invalid_handoff" });
    expect(response.headers["set-cookie"]).toBeUndefined();
    expect(isSessionActive).toHaveBeenNthCalledWith(2, {
      sessionId: "session_workos",
      workosUserId: "user_workos_hotel",
    });
  });

  it("does not consume a handoff for the wrong audience and rejects expired codes", async () => {
    const handoffs = createMemoryHandoffRepository();
    app = buildAuthSessionApp(handoffAuthOptions(handoffs.repository));

    const firstDestination = new URL((await createBookingHandoff(app)).json().destination);
    const firstCode = new URLSearchParams(firstDestination.hash.slice(1)).get("code")!;
    const wrongAudience = await redeemHandoff(app, firstCode, "pms-web");
    expect(wrongAudience.statusCode).toBe(401);
    expect((await redeemHandoff(app, firstCode, "booking-admin")).statusCode).toBe(200);

    const expiredDestination = new URL((await createBookingHandoff(app)).json().destination);
    const expiredCode = new URLSearchParams(expiredDestination.hash.slice(1)).get("code")!;
    handoffs.expireAll();
    const expired = await redeemHandoff(app, expiredCode, "booking-admin");
    expect(expired.statusCode).toBe(401);
    expect(expired.json()).toEqual({ error: "invalid_handoff" });
  });

  it("requires the exact source gateway origin and a safe relative target path", async () => {
    const handoffs = createMemoryHandoffRepository();
    app = buildAuthSessionApp(handoffAuthOptions(handoffs.repository));
    const baseRequest = {
      method: "POST" as const,
      url: "/auth/handoff/create",
      headers: {
        cookie: "vayada_fp_workos_session=source-sealed-session; vayada_fp_auth_csrf=source-csrf",
        origin: "https://pms.localhost",
        "x-vayada-csrf": "source-csrf",
      },
      payload: {
        sourceSurface: "pms-web",
        targetPath: "/dashboard",
        targetSurface: "booking-admin",
      },
    };

    const bypassingGateway = await app.inject(baseRequest);
    expect(bypassingGateway.statusCode).toBe(403);
    expect(bypassingGateway.json()).toEqual({ error: "origin_rejected" });

    const unsafeTarget = await app.inject({
      ...baseRequest,
      headers: {
        ...baseRequest.headers,
        "x-forwarded-host": "pms.localhost",
        "x-forwarded-proto": "https",
      },
      payload: { ...baseRequest.payload, targetPath: "//evil.example/steal" },
    });
    expect(unsafeTarget.statusCode).toBe(400);
    expect(unsafeTarget.json()).toEqual({ error: "invalid_handoff_target" });
  });

  it("releases a claimed handoff when WorkOS refresh fails transiently", async () => {
    const handoffs = createMemoryHandoffRepository();
    let authenticationCalls = 0;
    const authKitClient = createAuthKitClient({
      async authenticateSession() {
        authenticationCalls += 1;
        if (authenticationCalls === 2) {
          throw new Error("temporary WorkOS outage");
        }
        return handoffHotelSession;
      },
      async refreshSession() {
        return handoffHotelSession;
      },
    });
    app = buildAuthSessionApp(handoffAuthOptions(handoffs.repository, authKitClient));
    const destination = new URL((await createBookingHandoff(app)).json().destination);
    const code = new URLSearchParams(destination.hash.slice(1)).get("code")!;

    const transient = await redeemHandoff(app, code, "booking-admin");
    expect(transient.statusCode).toBe(503);
    expect(transient.json()).toEqual({ error: "handoff_retryable" });
    expect(transient.headers["set-cookie"]).toBeUndefined();
    expect((await redeemHandoff(app, code, "booking-admin")).statusCode).toBe(200);
  });

  it("returns the retryable handoff contract when claiming storage fails", async () => {
    const handoffs = createMemoryHandoffRepository();
    const claim = handoffs.repository.claim.bind(handoffs.repository);
    let failClaim = false;
    const repository: AuthSessionHandoffRepository = {
      ...handoffs.repository,
      async claim(input) {
        if (failClaim) throw new Error("temporary database outage");
        return claim(input);
      },
    };
    app = buildAuthSessionApp(handoffAuthOptions(repository));
    const destination = new URL((await createBookingHandoff(app)).json().destination);
    const code = new URLSearchParams(destination.hash.slice(1)).get("code")!;
    failClaim = true;

    const transient = await redeemHandoff(app, code, "booking-admin");

    expect(transient.statusCode).toBe(503);
    expect(transient.json()).toEqual({ error: "handoff_retryable" });
    expect(transient.headers["set-cookie"]).toBeUndefined();
  });

  it("rejects handoffs for recognized but unconfigured surfaces", async () => {
    const handoffs = createMemoryHandoffRepository();
    app = buildAuthSessionApp(handoffAuthOptions(handoffs.repository));

    const response = await app.inject({
      method: "POST",
      url: "/auth/handoff/create",
      headers: { origin: "https://pms.localhost" },
      payload: {
        sourceSurface: "platform-admin",
        targetPath: "/dashboard",
        targetSurface: "booking-admin",
      },
    });

    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({ error: "handoff_not_enabled" });
  });

  it("releases a claimed handoff when target authorization storage fails transiently", async () => {
    const handoffs = createMemoryHandoffRepository();
    let lookupCalls = 0;
    const options = handoffAuthOptions(handoffs.repository);
    app = buildAuthSessionApp({
      ...options,
      identityRepository: createIdentityRepository({
        userByProviderUserId: async () => {
          lookupCalls += 1;
          if (lookupCalls === 2) throw new Error("temporary database outage");
          return {
            userId: "user_hotel_admin",
            email: "owner@alpenrose.example",
            status: "active",
          };
        },
        organizationByWorkosOrgId: options.identityRepository.findOrganizationByWorkosOrgId,
        activeMembership: options.identityRepository.findActiveMembership,
        linkedResources: options.identityRepository.findLinkedResources,
      }),
    });
    const destination = new URL((await createBookingHandoff(app)).json().destination);
    const code = new URLSearchParams(destination.hash.slice(1)).get("code")!;

    const transient = await redeemHandoff(app, code, "booking-admin");
    expect(transient.statusCode).toBe(503);
    expect(transient.json()).toEqual({ error: "handoff_retryable" });
    expect(transient.headers["set-cookie"]).toBeUndefined();
    expect((await redeemHandoff(app, code, "booking-admin")).statusCode).toBe(200);
  });

  it("clears a stale first-party cookie after the provider session is terminal", async () => {
    app = buildAuthSessionApp({
      ...handoffAuthOptions(createMemoryHandoffRepository().repository),
      authKitClient: createAuthKitClient({
        async authenticateSession() {
          return null;
        },
        async refreshSession() {
          return null;
        },
      }),
    });

    const response = await app.inject({
      method: "GET",
      url: "/auth/session?surface=booking-admin",
      headers: {
        cookie: "vayada_fp_workos_session=stale-sealed-session",
        origin: "https://admin.booking.localhost",
      },
    });

    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({ error: "invalid_session" });
    expect(response.headers["set-cookie"]).toEqual(
      expect.arrayContaining([
        expect.stringContaining("vayada_fp_workos_session=; Path=/auth; Max-Age=0"),
        expect.stringContaining("vayada_fp_auth_csrf=; Path=/auth; Max-Age=0"),
      ]),
    );
    expect(response.headers["set-cookie"]).not.toEqual(
      expect.arrayContaining([expect.stringContaining("vayada_fp_oauth_state=")]),
    );
  });

  it("rejects refresh when CSRF header is missing", async () => {
    app = buildAuthSessionApp();

    const response = await app.inject({
      method: "POST",
      url: "/auth/session/refresh",
      headers: {
        cookie: "vayada_workos_session=sealed-session; vayada_auth_csrf=csrf-token",
        origin: "https://admin.localhost",
      },
    });

    expect(response.statusCode).toBe(403);
    expect(response.json()).toEqual({ error: "csrf_rejected" });
  });
});

function handoffAuthOptions(
  handoffRepository: AuthSessionHandoffRepository,
  authKitClient: AuthKitClient = createAuthKitClient({
    async authenticateSession() {
      return handoffHotelSession;
    },
    async refreshSession() {
      return handoffHotelSession;
    },
  }),
) {
  return {
    allowedOrigins: ["https://admin.booking.localhost", "https://pms.localhost"],
    authKitClient,
    cookieSecure: true,
    handoffRepository,
    identityRepository: createIdentityRepository({
      userByProviderUserId: async () => ({
        userId: "user_hotel_admin",
        email: "owner@alpenrose.example",
        status: "active",
      }),
      organizationByWorkosOrgId: async () => ({
        organizationId: "org_hotel_group",
        workosOrgId: "org_workos_hotel_group",
        name: "Alpenrose Hotel Group",
        kind: "hotel_group",
        status: "active",
      }),
      activeMembership: async () => ({
        membershipId: "membership_hotel",
        status: "active",
        roleKey: "hotel_owner",
        workosMembershipId: "om_hotel",
        workosRoleSlugs: ["hotel_owner"],
      }),
      linkedResources: async () => [
        {
          product: "booking",
          resourceType: "booking_hotel",
          resourceId: "booking_hotel_alpenrose",
          relationship: "owner",
          status: "active",
        },
        {
          product: "pms",
          resourceType: "pms_property",
          resourceId: "pms_property_alpenrose",
          relationship: "owner",
          status: "active",
        },
      ],
    }),
    surfacePolicies: {
      "booking-admin": {
        requiredOrganizationKind: "hotel_group",
        publicOrigin: "https://admin.booking.localhost",
        firstPartySession: true,
        requiredResourceLink: { product: "booking", resourceType: "booking_hotel" },
      },
      "pms-web": {
        requiredOrganizationKind: "hotel_group",
        publicOrigin: "https://pms.localhost",
        firstPartySession: true,
        requiredResourceLink: { product: "pms", resourceType: "pms_property" },
      },
    } satisfies Partial<Record<string, AuthSurfacePolicy>>,
    tokenVerifier: createTokenVerifier(handoffHotelSession),
  };
}

function createBookingHandoff(app: ReturnType<typeof buildApp>) {
  return app.inject({
    method: "POST",
    url: "/auth/handoff/create",
    headers: {
      cookie: "vayada_fp_workos_session=source-sealed-session; vayada_fp_auth_csrf=source-csrf",
      origin: "https://pms.localhost",
      "x-forwarded-host": "pms.localhost",
      "x-forwarded-proto": "https",
      "x-vayada-csrf": "source-csrf",
    },
    payload: {
      routingHints: { propertyId: "property_alpenrose" },
      sourceSurface: "pms-web",
      targetPath: "/dashboard?from=marketplace",
      targetSurface: "booking-admin",
    },
  });
}

function redeemHandoff(
  app: ReturnType<typeof buildApp>,
  code: string,
  targetSurface: "booking-admin" | "pms-web",
) {
  const origin =
    targetSurface === "booking-admin" ? "https://admin.booking.localhost" : "https://pms.localhost";
  return app.inject({
    method: "POST",
    url: "/auth/handoff/redeem",
    headers: {
      origin,
      "x-forwarded-host": new URL(origin).host,
      "x-forwarded-proto": "https",
    },
    payload: { code, targetSurface },
  });
}

function createMemoryHandoffRepository(): {
  expireAll(): void;
  repository: AuthSessionHandoffRepository;
} {
  type Record = AuthSessionHandoff & {
    claimedBy?: string;
    consumed: boolean;
    expiresAt: Date;
  };
  const records = new Map<string, Record>();

  return {
    expireAll() {
      for (const record of records.values()) record.expiresAt = new Date(0);
    },
    repository: {
      async create(input) {
        if (records.has(input.codeDigest)) return false;
        records.set(input.codeDigest, {
          consumed: false,
          expiresAt: input.expiresAt,
          routingHints: input.routingHints,
          sealedSession: input.sealedSession,
          sourceSurface: input.sourceSurface,
          targetPath: input.targetPath,
          targetPublicOrigin: input.targetPublicOrigin,
          targetSurface: input.targetSurface,
        });
        return true;
      },
      async claim(input) {
        const record = records.get(input.codeDigest);
        if (
          !record ||
          record.consumed ||
          record.claimedBy ||
          record.expiresAt <= input.now ||
          record.targetSurface !== input.targetSurface ||
          record.targetPublicOrigin !== input.targetPublicOrigin
        ) {
          return null;
        }
        record.claimedBy = input.redemptionId;
        return record;
      },
      async complete(input) {
        const record = [...records.values()].find(
          (candidate) => candidate.claimedBy === input.redemptionId && !candidate.consumed,
        );
        if (!record) return false;
        record.consumed = true;
        delete record.claimedBy;
        return true;
      },
      async release(input) {
        const record = [...records.values()].find(
          (candidate) => candidate.claimedBy === input.redemptionId && !candidate.consumed,
        );
        if (record) delete record.claimedBy;
      },
      async scrubExpired(input) {
        for (const [digest, record] of records) {
          if (record.expiresAt < input.deleteBefore) records.delete(digest);
        }
      },
    },
  };
}

async function beginPasswordSignup(
  app: ReturnType<typeof buildAuthSessionApp>,
  input: {
    email: string;
    surface: AuthSurface;
    type?: "hotel";
    acceptedAgreements?: { termsVersion: string; dpaVersion: string };
  },
): Promise<string> {
  const response = await app.inject({
    method: "POST",
    url: "/auth/password/signup",
    headers: { origin: `https://${input.surface === "pms-web" ? "pms" : "marketplace"}.localhost` },
    payload: { ...input, password: "correct-password" },
  });
  const body = response.json() as { state?: string; pendingAuthenticationToken?: string };
  expect(response.statusCode).toBe(403);
  expect(body.state).toBe("email_verification_required");
  expect(body.pendingAuthenticationToken).toEqual(expect.any(String));
  return body.pendingAuthenticationToken!;
}

function buildAuthSessionApp(
  options: {
    authKitClient?: AuthKitClient;
    identityRepository?: IdentityRepository;
    lifecycleCommandBus?: IdentityLifecycleCommandBus;
    productAuditSink?: { record(event: ProductAuditEvent): Promise<void> };
    tokenVerifier?: TokenVerifier;
    allowedOrigins?: string[];
    compatibilityCallbackOrigin?: string;
    cookieSecure?: boolean;
    cookieDomain?: string;
    surfacePolicies?: Partial<
      Record<"platform-admin" | "booking-admin" | "pms-web", AuthSurfacePolicy>
    >;
    profileImageMediaRepository?: ApprovedPublicProfileImageRepository;
    hotelAccountInviteOnboarding?: Pick<HotelAccountInviteRepository, "resolveForOnboarding">;
    handoffRepository?: AuthSessionHandoffRepository;
    propertyAccessRepository?: PropertyAccessRepository;
    adminTransfer?: AdminTransferCoordinator;
    hotelAccountAgreements?: AuthSessionRouteOptions["hotelAccountAgreements"];
  } = {},
) {
  const compatibilityCallbackOrigin =
    options.compatibilityCallbackOrigin ?? "https://api.localhost";
  return buildApp({
    logger: false,
    authSession: {
      authKitClient: options.authKitClient ?? createAuthKitClient(),
      identityRepository: options.identityRepository ?? createIdentityRepository(),
      lifecycleCommandBus: options.lifecycleCommandBus ?? createLifecycleCommandBus(),
      productAuditSink: options.productAuditSink ?? {
        async record() {},
      },
      tokenVerifier: options.tokenVerifier ?? createTokenVerifier(),
      logoutReturnUrl: "https://admin.localhost/login",
      allowedOrigins: [
        ...new Set([
          ...(options.allowedOrigins ?? ["https://admin.localhost"]),
          compatibilityCallbackOrigin,
        ]),
      ],
      compatibilityCallbackOrigin,
      requiredOrganizationKind: "platform",
      surfacePolicies: options.surfacePolicies,
      oauthStateSecret: "test-oauth-state-secret",
      cookieSecure: options.cookieSecure ?? false,
      ...(options.cookieDomain ? { cookieDomain: options.cookieDomain } : {}),
      profileImageMediaRepository: options.profileImageMediaRepository,
      hotelAccountInviteOnboarding: options.hotelAccountInviteOnboarding,
      handoffRepository: options.handoffRepository,
      propertyAccessRepository: options.propertyAccessRepository ?? {
        async findMembershipPropertyScope(context) {
          return {
            mode: "all",
            roleKey: context.membership.roleKey,
            accessOrigin: "agency",
            assignedPropertyIds: [],
          };
        },
      },
      adminTransfer: options.adminTransfer,
      hotelAccountAgreements: options.hotelAccountAgreements,
    },
  });
}

function approvedProfileImageRepository(input: {
  actorUserId: string;
  ownerOrganizationId: string;
}): ApprovedPublicProfileImageRepository {
  return {
    persistent: true,
    publicCdnBaseUrl: "https://media.example/",
    async findMediaObject(mediaId) {
      if (mediaId !== "media_profile_1") return null;
      return {
        mediaId,
        purpose: "identity.user.profile_image",
        visibility: "public",
        requestedVisibility: "public",
        approvalStatus: "approved",
        lifecycleStatus: "active",
        storageKind: "vayada_managed",
        bucket: "vayada-media",
        storageKey: "public/users/profile.webp",
        ownerOrganizationId: input.ownerOrganizationId,
        actorUserId: input.actorUserId,
        resourceProduct: "platform",
        resourceType: "user_profile",
        resourceId: input.actorUserId,
        contentType: "image/webp",
        sizeBytes: 1024,
        originalFilename: "profile.webp",
        variants: [
          {
            variantName: "original_safe",
            visibility: "public",
            storageKey: "public/users/profile-original.webp",
            contentType: "image/webp",
            sizeBytes: 1024,
            publicCdnUrl: "https://media.example/users/profile.webp",
          },
        ],
        createdAt: "2026-07-15T10:00:00.000Z",
      };
    },
  };
}

function readJwtPayload(token: string): Record<string, unknown> {
  const [, payload] = token.split(".");
  if (!payload) throw new Error("JWT payload segment missing");
  return JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
}

function cookieHeader(response: { headers: Record<string, unknown> }, name: string): string {
  const setCookie = response.headers["set-cookie"];
  const values = Array.isArray(setCookie) ? setCookie : [setCookie];
  const cookie = values.find(
    (value): value is string => typeof value === "string" && value.startsWith(`${name}=`),
  );
  if (!cookie) throw new Error(`Missing cookie ${name}`);
  return cookie.split(";")[0]!;
}

function createAuthKitClient(overrides: Partial<AuthKitClient> = {}): AuthKitClient {
  return {
    getAuthorizationUrl(input) {
      return `https://auth.workos.test/oauth?state=${encodeURIComponent(input.state)}`;
    },
    async authenticateWithCode() {
      return session;
    },
    async authenticateWithPassword() {
      return session;
    },
    async authenticateWithOrganizationSelection() {
      return session;
    },
    async authenticateWithEmailVerification() {
      return session;
    },
    async createUser() {
      return session.user;
    },
    async findInvitationByToken() {
      throw Object.assign(new Error("Invitation not found"), { status: 404 });
    },
    async getInvitation() {
      throw Object.assign(new Error("Invitation not found"), { status: 404 });
    },
    async findUserByEmail() {
      return {
        id: session.user.id,
        email: session.user.email,
        emailVerified: true,
        lastSignInAt: null,
        externalId: null,
        signupFlow: null,
        signupIntent: null,
        createdAt: "2026-10-01T08:00:00.000Z",
      };
    },
    async listInvitationCreatedAts() {
      return [];
    },
    async activateInvitedUser() {},
    async resendVerificationEmail() {
      return { email: session.user.email };
    },
    async createPasswordReset() {},
    async resetPassword() {
      return session.user;
    },
    async authenticateSession() {
      return session;
    },
    async isSessionActive() {
      return true;
    },
    async refreshSession() {
      return {
        ...session,
        accessToken: "refreshed-workos-access-token",
        sealedSession: "refreshed-sealed-session",
      };
    },
    async createSignupOrganization(input) {
      return {
        organizationId: `org_workos_signup_${input.metadata.signup_intent}`,
      };
    },
    async ensureSignupOrganizationMembership(input) {
      return {
        membershipId: `om_signup_${input.roleKey}`,
        roleSlugs: [input.roleKey],
        status: "active",
      };
    },
    async getLogoutUrl(input) {
      return `https://auth.workos.test/logout?return_to=${encodeURIComponent(input.returnTo)}`;
    },
    async updateUserExternalId() {},
    async updateUserName() {},
    ...overrides,
  };
}

function createIdentityRepository(
  overrides: {
    userByProviderUserId?: IdentityRepository["findUserByProviderUserId"];
    organizationByWorkosOrgId?: IdentityRepository["findOrganizationByWorkosOrgId"];
    activeMembership?: IdentityRepository["findActiveMembership"];
    membershipOrganizations?: IdentityRepository["listMembershipOrganizations"];
    linkedResources?: IdentityRepository["findLinkedResources"];
  } = {},
): IdentityRepository {
  return {
    findUserByProviderUserId: overrides.userByProviderUserId ?? (async () => user),
    findOrganizationByWorkosOrgId:
      overrides.organizationByWorkosOrgId ??
      (async () => ({
        organizationId: "org_platform",
        workosOrgId: "org_workos_platform",
        name: "Vayada Platform",
        kind: "platform",
        status: "active",
      })),
    findActiveMembership:
      overrides.activeMembership ??
      (async () => ({
        membershipId: "membership_platform",
        status: "active",
        roleKey: "platform_admin",
        workosMembershipId: "om_platform",
        workosRoleSlugs: ["platform_admin"],
      })),
    listMembershipOrganizations: overrides.membershipOrganizations ?? (async () => []),
    findLinkedResources: overrides.linkedResources ?? (async () => []),
  };
}

function createLifecycleCommandBus(): IdentityLifecycleCommandBus {
  return {
    async execute(command) {
      return {
        status: "accepted",
        commandId: command.commandId,
        idempotencyKey: command.idempotencyKey,
        userId: "user_jit_created",
        events: [],
      };
    },
  };
}

function createTokenVerifier(tokenSession: AuthKitSession = session): TokenVerifier {
  return async (token) => ({
    workosUserId: tokenSession.user.id,
    workosOrgId: tokenSession.organizationId ?? null,
    sessionId:
      token === "refreshed-workos-access-token" ? "session_refreshed" : tokenSession.sessionId!,
    expiresAt: Math.floor(Date.now() / 1000) + 3600,
  });
}
