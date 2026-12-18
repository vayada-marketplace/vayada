import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  AuthStateError,
  authService,
  isSignInTemporarilyUnavailable,
  clearPendingEmailVerification,
  getPendingEmailVerification,
  storePendingEmailVerification,
} from "./index";
import {
  clearAuthData,
  getAuthBearerToken,
  getAuthCsrfToken,
  isAuthOrganizationSelectionResponse,
  setAuthKitSession,
} from "./sessionStore";

describe("PMS AuthKit session refresh", () => {
  beforeEach(() => {
    clearAuthData();
    vi.stubEnv("NEXT_PUBLIC_AUTHKIT_COMPATIBILITY_TOKEN_ENABLED", "true");
  });

  afterEach(() => {
    clearAuthData();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("keeps the AuthKit session when the first-run PMS compatibility token is unavailable", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/auth/session?surface=pms-web") {
        return jsonResponse({
          accessToken: "authkit-token",
          csrfToken: "csrf-token",
          organizationId: "org_hotel_group",
          user: {
            id: "user_hotel_admin",
            email: "hotel@example.com",
            status: "active",
          },
        });
      }
      if (url === "/auth/compat/pms-web-token") {
        return jsonResponse({ error: "missing_pms_property_link" }, 403);
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    await expect(authService.refreshSession()).resolves.toMatchObject({
      accessToken: "authkit-token",
      organizationId: "org_hotel_group",
    });
    expect(getAuthBearerToken()).toBe("authkit-token");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("refreshes a persisted compatibility session and keeps using the WorkOS token", async () => {
    const storage = memoryStorage();
    vi.stubGlobal("localStorage", storage);
    vi.stubGlobal("window", { localStorage: storage });
    localStorage.setItem("access_token", "persisted-compatibility-token");
    localStorage.setItem("token_expires_at", String(Date.now() + 3_600_000));
    localStorage.setItem("userType", "hotel");

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/auth/session?surface=pms-web") {
        return jsonResponse({
          accessToken: "workos-access-token",
          csrfToken: "csrf-token",
          organizationId: "org_hotel_group",
          user: {
            id: "user_hotel_admin",
            email: "hotel@example.com",
            status: "active",
          },
        });
      }
      if (url === "/auth/compat/pms-web-token") {
        return jsonResponse({
          accessToken: "new-compatibility-token",
          expiresIn: 3600,
          tokenType: "Bearer",
        });
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    await expect(authService.ensureSession()).resolves.toBe(true);
    expect(getAuthBearerToken()).toBe("workos-access-token");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("keeps an in-memory WorkOS session usable when the AuthKit login UI is disabled", () => {
    vi.stubEnv("NEXT_PUBLIC_AUTHKIT_LOGIN_ENABLED", "false");
    vi.stubEnv("NEXT_PUBLIC_AUTHKIT_COMPATIBILITY_TOKEN_ENABLED", "false");
    setAuthKitSession({
      accessToken: "workos-access-token",
      user: {
        id: "user_hotel_admin",
        email: "hotel@example.com",
        status: "active",
      },
    });

    expect(getAuthBearerToken()).toBe("workos-access-token");
    expect(authService.isLoggedIn()).toBe(true);
  });

  it("uses the refresh-token endpoint when an in-memory session expires", async () => {
    vi.stubEnv("NEXT_PUBLIC_AUTHKIT_COMPATIBILITY_TOKEN_ENABLED", "false");
    setAuthKitSession({
      accessToken: "expired-access-token",
      csrfToken: "csrf-token",
      organizationId: "org_hotel_group",
      user: {
        id: "user_hotel_admin",
        email: "hotel@example.com",
        status: "active",
      },
    });
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        accessToken: "fresh-access-token",
        csrfToken: "fresh-csrf-token",
        organizationId: "org_hotel_group",
        user: {
          id: "user_hotel_admin",
          email: "hotel@example.com",
          status: "active",
        },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(authService.refreshSession()).resolves.toMatchObject({
      accessToken: "fresh-access-token",
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "/auth/session/refresh",
      expect.objectContaining({
        method: "POST",
        credentials: "include",
        headers: expect.objectContaining({ "x-vayada-csrf": "csrf-token" }),
        body: JSON.stringify({ surface: "pms-web" }),
      }),
    );
  });

  it("drops the expired bearer when refresh requires organization selection", async () => {
    vi.stubEnv("NEXT_PUBLIC_AUTHKIT_COMPATIBILITY_TOKEN_ENABLED", "false");
    setAuthKitSession({
      accessToken: "expired-access-token",
      csrfToken: "expired-csrf-token",
      user: {
        id: "user_hotel_admin",
        email: "hotel@example.com",
        status: "active",
      },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse({
          organizationSelectionRequired: true,
          csrfToken: "selection-csrf-token",
          organizations: [],
          user: {
            id: "user_hotel_admin",
            email: "hotel@example.com",
            status: "active",
          },
        }),
      ),
    );

    const response = await authService.refreshSession();

    expect(isAuthOrganizationSelectionResponse(response)).toBe(true);
    expect(getAuthBearerToken()).toBeNull();
    expect(getAuthCsrfToken()).toBe("selection-csrf-token");
  });

  it("preserves verification-required auth state for the verification page", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse(
        {
          state: "email_verification_required",
          message: "Verify your email address to continue.",
          pendingAuthenticationToken: "pending-email-token",
          email: "hotel@example.com",
          emailVerificationId: "email_verification_123",
        },
        403,
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    let thrown: unknown;
    try {
      await authService.signup({
        email: "hotel@example.com",
        password: "correct-password",
      });
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(AuthStateError);
    expect(thrown).toMatchObject({
      state: "email_verification_required",
      pendingAuthenticationToken: "pending-email-token",
      emailVerificationId: "email_verification_123",
    });
  });

  it("preserves password workspace choices and retries the selected organization", async () => {
    vi.stubEnv("NEXT_PUBLIC_AUTHKIT_COMPATIBILITY_TOKEN_ENABLED", "false");
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse(
          {
            state: "organization_selection_required",
            message: "Choose workspace",
            organizations: [
              { id: "org_workos_one", name: "First Hotel" },
              { id: "org_workos_two", name: "Second Hotel" },
            ],
          },
          403,
        ),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          accessToken: "selected-workos-token",
          csrfToken: "csrf-token",
          organizationId: "org_hotel_group",
          user: {
            id: "user_hotel_admin",
            email: "hotel@example.test",
            status: "active",
          },
        }),
      );
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      authService.login({ email: "hotel@example.test", password: "secret" }),
    ).rejects.toMatchObject({
      state: "organization_selection_required",
      organizations: [
        { id: "org_workos_one", name: "First Hotel" },
        { id: "org_workos_two", name: "Second Hotel" },
      ],
    } satisfies Partial<AuthStateError>);
    await expect(
      authService.login({
        email: "hotel@example.test",
        password: "secret",
        organizationId: "org_workos_two",
      }),
    ).resolves.toMatchObject({ accessToken: "selected-workos-token" });

    expect(fetchMock).toHaveBeenLastCalledWith(
      "/auth/password/login",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          email: "hotel@example.test",
          password: "secret",
          organizationId: "org_workos_two",
          surface: "pms-web",
        }),
      }),
    );
  });

  it("uses pending verification state to confirm email and store the PMS AuthKit session", async () => {
    vi.stubEnv("NEXT_PUBLIC_AUTHKIT_COMPATIBILITY_TOKEN_ENABLED", "false");
    mockBrowserStorage();
    expect(
      storePendingEmailVerification({
        pendingAuthenticationToken: "pending-email-token",
        email: "hotel@example.com",
        emailVerificationId: "email_verification_123",
        flow: "signup",
        intent: "hotel",
      }),
    ).toBe(true);
    expect(getPendingEmailVerification()).toMatchObject({
      pendingAuthenticationToken: "pending-email-token",
      flow: "signup",
      intent: "hotel",
    });

    const fetchMock = vi.fn(async () =>
      jsonResponse({
        accessToken: "verified-workos-access-token",
        csrfToken: "verified-csrf-token",
        user: {
          id: "user_hotel_admin",
          email: "hotel@example.com",
          status: "active",
          workosUserId: "user_workos_hotel",
        },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(authService.confirmEmailVerification("123456")).resolves.toMatchObject({
      accessToken: "verified-workos-access-token",
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "/auth/email-verification/confirm",
      expect.objectContaining({
        method: "POST",
        credentials: "include",
        body: JSON.stringify({
          pendingAuthenticationToken: "pending-email-token",
          code: "123456",
          flow: "signup",
          intent: "hotel",
          surface: "pms-web",
        }),
      }),
    );
    expect(getAuthBearerToken()).toBe("verified-workos-access-token");
    expect(getPendingEmailVerification()).toBeNull();
  });

  it("keeps a safe return path through email verification and drops an unsafe one (VAY-2722)", () => {
    mockBrowserStorage();
    const connect = "/ai/connect?external_auth_id=ext_123";
    storePendingEmailVerification({
      pendingAuthenticationToken: "pending-email-token",
      flow: "signup",
      intent: "hotel",
      returnTo: connect,
    });
    expect(getPendingEmailVerification()?.returnTo).toBe(connect);

    for (const unsafe of ["https://evil.example/x", "//evil.example/x", "/%2F%2Fevil.example"]) {
      storePendingEmailVerification({
        pendingAuthenticationToken: "pending-email-token",
        flow: "signup",
        returnTo: unsafe,
      });
      expect(getPendingEmailVerification()?.returnTo).toBeUndefined();
    }
    clearPendingEmailVerification();
  });

  it("resends verification through same-origin auth", async () => {
    mockBrowserStorage();
    expect(
      storePendingEmailVerification({
        pendingAuthenticationToken: "pending-email-token",
        emailVerificationId: "email_verification_123",
      }),
    ).toBe(true);
    const fetchMock = vi.fn(async () => jsonResponse({ message: "Verification code resent." }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(authService.resendEmailVerification()).resolves.toEqual({
      message: "Verification code resent.",
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "/auth/email-verification/resend",
      expect.objectContaining({
        method: "POST",
        credentials: "include",
        body: JSON.stringify({ emailVerificationId: "email_verification_123" }),
      }),
    );
  });

  it("clears the selected shared property when the AuthKit organization changes", () => {
    const storage = memoryStorage();
    vi.stubGlobal("localStorage", storage);
    vi.stubGlobal("window", { localStorage: storage });

    setAuthKitSession({
      accessToken: "org-a-token",
      organizationId: "org_hotel_a",
      user: {
        id: "user_hotel_admin",
        email: "hotel@example.com",
        status: "active",
      },
    });
    localStorage.setItem("selectedSharedPropertyId", "property_a");
    localStorage.setItem("selectedHotelId", "property_a");

    setAuthKitSession({
      accessToken: "org-b-token",
      organizationId: "org_hotel_b",
      user: {
        id: "user_hotel_admin",
        email: "hotel@example.com",
        status: "active",
      },
    });

    expect(localStorage.getItem("selectedSharedPropertyId")).toBeNull();
    expect(localStorage.getItem("selectedHotelId")).toBeNull();
  });

  it("stores the PMS resource scope as the selected property", () => {
    const storage = memoryStorage();
    vi.stubGlobal("localStorage", storage);
    vi.stubGlobal("window", { localStorage: storage });

    setAuthKitSession({
      accessToken: "authkit-token",
      organizationId: "org_hotel_a",
      workosOrganizationId: "org_workos_hotel_a",
      resources: {
        "pms:pms_property": [" property_a "],
      },
      user: {
        id: "user_hotel_admin",
        email: "hotel@example.com",
        status: "active",
      },
    });

    expect(localStorage.getItem("selectedSharedPropertyId")).toBe("property_a");
    expect(localStorage.getItem("selectedHotelId")).toBe("property_a");
    expect(localStorage.getItem("selectedSharedPropertyOrganizationId")).toBe("org_hotel_a");
    expect(localStorage.getItem("selectedWorkosOrganizationId")).toBe("org_workos_hotel_a");
  });

  it("leaves the choice to the setup guard when several properties and none was chosen (VAY-2628)", () => {
    const storage = memoryStorage();
    vi.stubGlobal("localStorage", storage);
    vi.stubGlobal("window", { localStorage: storage });

    setAuthKitSession({
      accessToken: "authkit-token",
      organizationId: "org_hotel_a",
      resources: { "pms:pms_property": ["property_deleted", "property_b"] },
      user: { id: "user_hotel_admin", email: "hotel@example.com", status: "active" },
    });

    // Not the session's first (it may be a deleted property): the guard picks from the setup status.
    expect(localStorage.getItem("selectedSharedPropertyId")).toBeNull();
    expect(localStorage.getItem("selectedHotelId")).toBeNull();
    expect(localStorage.getItem("pmsSessionFirstPropertyId")).toBe("property_deleted");

    // Once a property is remembered, the aside goes.
    localStorage.setItem("selectedSharedPropertyId", "property_b");
    localStorage.setItem("selectedHotelId", "property_b");
    setAuthKitSession({
      accessToken: "authkit-token",
      organizationId: "org_hotel_a",
      resources: { "pms:pms_property": ["property_deleted", "property_b"] },
      user: { id: "user_hotel_admin", email: "hotel@example.com", status: "active" },
    });
    expect(localStorage.getItem("selectedHotelId")).toBe("property_b");
    expect(localStorage.getItem("pmsSessionFirstPropertyId")).toBeNull();
  });

  it("preserves a valid non-first PMS property selection", () => {
    const storage = memoryStorage();
    vi.stubGlobal("localStorage", storage);
    vi.stubGlobal("window", { localStorage: storage });
    localStorage.setItem("selectedSharedPropertyOrganizationId", "org_hotel_a");
    localStorage.setItem("selectedSharedPropertyId", "property_b");
    localStorage.setItem("selectedHotelId", "property_b");

    setAuthKitSession({
      accessToken: "authkit-token",
      organizationId: "org_hotel_a",
      resources: {
        "pms:pms_property": ["property_a", "property_b"],
      },
      user: {
        id: "user_hotel_admin",
        email: "hotel@example.com",
        status: "active",
      },
    });

    expect(localStorage.getItem("selectedSharedPropertyId")).toBe("property_b");
    expect(localStorage.getItem("selectedHotelId")).toBe("property_b");
  });

  it.each([
    { resources: ["property_a", "property_b"], selected: null },
    { resources: ["property_a"], selected: "property_a" },
  ])(
    "forgets a remembered property the login lost access to and chooses another only if it is the only one (VAY-2585): $resources",
    ({ resources, selected }) => {
      const storage = memoryStorage();
      vi.stubGlobal("localStorage", storage);
      vi.stubGlobal("window", { localStorage: storage });
      localStorage.setItem("selectedSharedPropertyOrganizationId", "org_hotel_a");
      localStorage.setItem("selectedSharedPropertyId", "property_removed");
      localStorage.setItem("selectedHotelId", "property_removed");

      setAuthKitSession({
        accessToken: "authkit-token",
        organizationId: "org_hotel_a",
        resources: { "pms:pms_property": resources },
        user: {
          id: "user_hotel_admin",
          email: "hotel@example.com",
          status: "active",
        },
      });

      expect(localStorage.getItem("selectedSharedPropertyId")).toBe(selected);
      expect(localStorage.getItem("selectedHotelId")).toBe(selected);
    },
  );

  it("starts Google login through the AuthKit backend", () => {
    const location = {
      href: "https://pms.localhost/login",
      origin: "https://pms.localhost",
    };
    const storage = memoryStorage();
    vi.stubGlobal("localStorage", storage);
    vi.stubGlobal("window", { location, localStorage: storage });

    authService.startGoogleLogin("/dashboard");

    const url = new URL(location.href);
    expect(`${url.origin}${url.pathname}`).toBe("https://pms.localhost/auth/oauth/google/start");
    expect(url.searchParams.get("surface")).toBe("pms-web");
    expect(url.searchParams.get("flow")).toBe("login");
    expect(url.searchParams.get("return_to")).toBe(
      "https://pms.localhost/login?auth=callback&returnTo=%2Fdashboard",
    );
    expect(url.searchParams.get("error_return_to")).toBe("https://pms.localhost/login");
  });

  it("keeps the AI connect return path on Google signup success and error (VAY-2722)", () => {
    const location = { href: "https://pms.localhost/signup", origin: "https://pms.localhost" };
    const storage = memoryStorage();
    vi.stubGlobal("localStorage", storage);
    vi.stubGlobal("window", { location, localStorage: storage });
    const connect = "/ai/connect?external_auth_id=ext_123";

    authService.startGoogleSignup(connect);

    const url = new URL(location.href);
    expect(new URL(url.searchParams.get("return_to")!).searchParams.get("returnTo")).toBe(connect);
    expect(new URL(url.searchParams.get("error_return_to")!).searchParams.get("returnTo")).toBe(
      connect,
    );
  });

  it("starts hotel Google signup through the AuthKit backend", () => {
    const location = {
      href: "https://pms.localhost/signup",
      origin: "https://pms.localhost",
    };
    const storage = memoryStorage();
    vi.stubGlobal("localStorage", storage);
    vi.stubGlobal("window", { location, localStorage: storage });

    authService.startGoogleSignup("/dashboard");

    const url = new URL(location.href);
    expect(`${url.origin}${url.pathname}`).toBe("https://pms.localhost/auth/oauth/google/start");
    expect(url.searchParams.get("surface")).toBe("pms-web");
    expect(url.searchParams.get("flow")).toBe("signup");
    expect(url.searchParams.get("type")).toBe("hotel");
    expect(url.searchParams.get("return_to")).toBe(
      "https://pms.localhost/login?auth=callback&returnTo=%2Fdashboard",
    );
    expect(url.searchParams.get("error_return_to")).toBe("https://pms.localhost/signup");
  });

  it("requests and confirms password resets through the AuthKit backend", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          message: "If an account with that email exists, a password reset link has been sent.",
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          message: "Password reset successful. Please sign in with your new password.",
        }),
      );
    vi.stubGlobal("fetch", fetchMock);

    await expect(authService.forgotPassword("owner@example.test")).resolves.toEqual({
      message: "If an account with that email exists, a password reset link has been sent.",
    });
    await expect(authService.resetPassword("reset-token", "new-password")).resolves.toEqual({
      message: "Password reset successful. Please sign in with your new password.",
    });
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "/auth/password/reset/request",
      expect.objectContaining({
        method: "POST",
        credentials: "include",
        body: JSON.stringify({ email: "owner@example.test" }),
      }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "/auth/password/reset/confirm",
      expect.objectContaining({
        method: "POST",
        credentials: "include",
        body: JSON.stringify({ token: "reset-token", newPassword: "new-password" }),
      }),
    );
  });

  it("routes password auth, profile refresh, and logout through same-origin auth", async () => {
    vi.stubEnv("NEXT_PUBLIC_AUTHKIT_COMPATIBILITY_TOKEN_ENABLED", "false");
    const session = {
      accessToken: "workos-access-token",
      csrfToken: "csrf-token",
      organizationId: "org_hotel_group",
      user: {
        id: "user_hotel_admin",
        email: "hotel@example.com",
        status: "active",
      },
    };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(session))
      .mockResolvedValueOnce(jsonResponse(session))
      .mockResolvedValueOnce(jsonResponse({ updated: true }))
      .mockResolvedValueOnce(jsonResponse(session))
      .mockResolvedValueOnce(jsonResponse({ logoutUrl: "/login" }));
    vi.stubGlobal("fetch", fetchMock);

    await authService.login({ email: "hotel@example.com", password: "secret" });
    await authService.signup({ email: "new-hotel@example.com", password: "secret" });
    await authService.updateAccountDetails({ firstName: "Hotel", lastName: "Owner" });
    await authService.logout();

    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      "/auth/password/login",
      "/auth/password/signup",
      "/auth/profile",
      "/auth/session/refresh",
      "/auth/logout",
    ]);
  });
});

describe("PMS team invitations (VAY-2274)", () => {
  beforeEach(() => {
    clearAuthData();
    vi.stubEnv("NEXT_PUBLIC_AUTHKIT_COMPATIBILITY_TOKEN_ENABLED", "false");
  });

  afterEach(() => {
    clearAuthData();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("previews and accepts with the token in the body and stores the joined session", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/auth/invitations/preview") {
        return jsonResponse({
          state: "invitation_ready",
          email: "maria.huber@example.com",
          accountExists: false,
          hotelNames: ["Hotel Alpenrose"],
          inviterName: "Anna Keller",
          inviteeName: null,
          roleKey: "front_desk",
          roleName: null,
        });
      }
      if (url === "/auth/invitations/accept") {
        return jsonResponse({
          accessToken: "invitee-token",
          csrfToken: "csrf-token",
          organizationId: "org_hotel_group",
          user: { id: "user_maria", email: "maria.huber@example.com", status: "active" },
        });
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    await expect(authService.previewInvitation("invite-token")).resolves.toMatchObject({
      accountExists: false,
      hotelNames: ["Hotel Alpenrose"],
    });
    await expect(
      authService.acceptInvitation({
        invitationToken: "invite-token",
        password: "long enough password",
        name: "Maria Huber",
      }),
    ).resolves.toMatchObject({ accessToken: "invitee-token" });

    expect(fetchMock.mock.calls).toEqual([
      [
        "/auth/invitations/preview",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ invitationToken: "invite-token", surface: "pms-web" }),
        }),
      ],
      [
        "/auth/invitations/accept",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({
            invitationToken: "invite-token",
            password: "long enough password",
            name: "Maria Huber",
            surface: "pms-web",
          }),
        }),
      ],
    ]);
    expect(getAuthBearerToken()).toBe("invitee-token");
  });

  it("reports why an invitation link no longer works", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse(
          {
            state: "invitation_unavailable",
            reason: "expired",
            message: "This invitation link no longer works.",
          },
          410,
        ),
      ),
    );

    const failure = await authService.previewInvitation("old-token").catch((error) => error);

    expect(failure).toBeInstanceOf(AuthStateError);
    expect(failure).toMatchObject({
      status: 410,
      state: "invitation_unavailable",
      reason: "expired",
    });
  });
});

function mockBrowserStorage(): void {
  const storage = memoryStorage();
  vi.stubGlobal("localStorage", storage);
  vi.stubGlobal("sessionStorage", storage);
  vi.stubGlobal("window", { localStorage: storage, sessionStorage: storage });
  clearPendingEmailVerification();
}

// VAY-2604: WorkOS slow or down (or the sign-in gateway timing out) is "try again", not "signed out".
describe("sign-in temporarily unavailable", () => {
  afterEach(() => {
    clearAuthData();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each([
    [
      "WorkOS is slow or down",
      503,
      {
        state: "auth_unavailable",
        message: "Signing in is taking longer than usual. Please try again in a moment.",
      },
    ],
    ["the sign-in gateway timed out", 504, { error: "auth_gateway_upstream_timeout" }],
  ])("keeps what this browser remembers when %s", async (_name, status, body) => {
    const storage = memoryStorage();
    vi.stubGlobal("localStorage", storage);
    vi.stubGlobal("window", { localStorage: storage });
    localStorage.setItem("userEmail", "owner@example.test");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse(body, status)),
    );

    await expect(authService.ensureSession()).resolves.toBe(false);
    expect(localStorage.getItem("userEmail")).toBe("owner@example.test");
  });

  it("still forgets the sign-in when the session is really over", async () => {
    const storage = memoryStorage();
    vi.stubGlobal("localStorage", storage);
    vi.stubGlobal("window", { localStorage: storage });
    localStorage.setItem("userEmail", "owner@example.test");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse({ error: "invalid_session" }, 401)),
    );

    await expect(authService.ensureSession()).resolves.toBe(false);
    expect(localStorage.getItem("userEmail")).toBeNull();
  });

  it("tells temporary failures apart from answers about the account", async () => {
    const answer = async (body: unknown, status: number) => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => jsonResponse(body, status)),
      );
      return authService
        .login({ email: "owner@example.test", password: "secret-password" })
        .catch((error: unknown) => error);
    };

    expect(
      isSignInTemporarilyUnavailable(
        await answer({ state: "auth_unavailable", message: "Try again." }, 503),
      ),
    ).toBe(true);
    expect(isSignInTemporarilyUnavailable(await answer({ error: "upstream" }, 502))).toBe(true);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }),
    );
    expect(
      isSignInTemporarilyUnavailable(
        await authService
          .login({ email: "owner@example.test", password: "secret-password" })
          .catch((error: unknown) => error),
      ),
    ).toBe(true);
    // A bug in our own code is not "try again".
    expect(isSignInTemporarilyUnavailable(new TypeError("x is not a function"))).toBe(false);
    expect(
      isSignInTemporarilyUnavailable(
        await answer({ state: "invalid_credentials", message: "Wrong password." }, 401),
      ),
    ).toBe(false);
    expect(
      isSignInTemporarilyUnavailable(
        await answer({ state: "auth_failed", message: "Authentication failed." }, 502),
      ),
    ).toBe(false);
  });
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    clear() {
      values.clear();
    },
    getItem(key: string) {
      return values.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(values.keys())[index] ?? null;
    },
    removeItem(key: string) {
      values.delete(key);
    },
    setItem(key: string, value: string) {
      values.set(key, value);
    },
  };
}
