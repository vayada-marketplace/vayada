import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AdminTransferBinding } from "@vayada/backend-auth";
import { createWorkOSAdminReauthentication } from "./workosAdminReauthentication.js";
const mocks = vi.hoisted(() => ({ exchange: vi.fn(), password: vi.fn(), select: vi.fn() }));
vi.mock("@workos-inc/node", async (original) => {
  const sdk = await original<typeof import("@workos-inc/node")>();
  return {
    ...sdk,
    WorkOS: class extends sdk.WorkOS {
      constructor(...args: ConstructorParameters<typeof sdk.WorkOS>) {
        super(...args);
        this.userManagement.authenticateWithCode = mocks.exchange;
        this.userManagement.authenticateWithPassword = mocks.password;
        this.userManagement.authenticateWithOrganizationSelection = mocks.select;
      }
    },
  };
});
const binding: AdminTransferBinding = {
  organizationId: "org_internal",
  actorMembershipId: "actor",
  targetMembershipId: "target",
  workosUserId: "user_workos",
  workosOrgId: "org_workos",
  sessionId: "source_session",
  requestDigest: "a".repeat(64),
};
const state = "s".repeat(43);
const callbackUrl = "https://api.example.com/identity/staff/admin-transfer/callback";
const verifyProof = vi.fn();
const config = {
  apiKey: "sk_test",
  clientId: "client_test",
  callbackUrl,
  cookieSecret: "secret".repeat(8),
  verifyProof,
};
const input = (flowCookie: string) => ({
  flowCookie,
  state,
  code: "provider_code",
  source: binding,
});
beforeEach(() => {
  mocks.exchange.mockReset().mockResolvedValue({ accessToken: "provider_token" });
  mocks.password.mockReset().mockResolvedValue({ accessToken: "password_token" });
  mocks.select.mockReset().mockResolvedValue({ accessToken: "selected_token" });
  verifyProof.mockReset().mockResolvedValue("proof_id");
});
afterEach(() => {
  vi.useRealTimers();
});
describe("WorkOS admin reauthentication", () => {
  it("forces hosted reauthentication and exchanges the matching PKCE verifier without exposing tokens", async () => {
    const adapter = createWorkOSAdminReauthentication(config);
    const flow = await adapter.start(binding, state, "admin@example.com");
    const url = new URL(flow.authorizationUrl);
    for (const [key, value] of Object.entries({
      provider: "authkit",
      max_age: "0",
      organization_id: binding.workosOrgId,
      redirect_uri: callbackUrl,
      state,
      code_challenge_method: "S256",
    }))
      expect(url.searchParams.get(key)).toBe(value);
    expect(flow.authorizationUrl).not.toContain(binding.requestDigest);
    expect(flow.flowCookie).not.toContain(binding.sessionId);
    expect(await adapter.complete(input(flow.flowCookie))).toEqual({
      proofId: "proof_id",
      binding,
    });
    const exchanged = mocks.exchange.mock.calls[0]![0];
    expect(createHash("sha256").update(exchanged.codeVerifier).digest("base64url")).toBe(
      url.searchParams.get("code_challenge"),
    );
    expect(exchanged).toMatchObject({ code: "provider_code", clientId: "client_test" });
    expect(exchanged.session).toBeUndefined();
    expect(verifyProof).toHaveBeenCalledWith(binding, state, "provider_token");
  });
  it("rejects changed source bindings before exchanging the code", async () => {
    const adapter = createWorkOSAdminReauthentication(config);
    const flow = await adapter.start(binding, state, "admin@example.com");
    for (const key of [
      "organizationId",
      "actorMembershipId",
      "workosUserId",
      "workosOrgId",
      "sessionId",
    ]) {
      expect(
        await adapter.complete({
          ...input(flow.flowCookie),
          source: { ...binding, [key]: "other" },
        }),
      ).toBeNull();
    }
    expect(mocks.exchange).not.toHaveBeenCalled();
  });
  it("rejects missing, tampered, expired or wrong-callback cookies and mismatched state", async () => {
    const adapter = createWorkOSAdminReauthentication(config);
    const flow = await adapter.start(binding, state, "admin@example.com");
    for (const patch of [
      { flowCookie: "" },
      { flowCookie: flow.flowCookie.slice(0, -12) + "x".repeat(12) },
      { state: "different" },
      { code: "" },
    ]) {
      expect(await adapter.complete({ ...input(flow.flowCookie), ...patch })).toBeNull();
    }
    expect(
      await createWorkOSAdminReauthentication({
        ...config,
        callbackUrl: "https://other.example/callback",
      }).complete(input(flow.flowCookie)),
    ).toBeNull();
    vi.useFakeTimers();
    vi.setSystemTime(Date.now() + 301_000);
    expect(await adapter.complete(input(flow.flowCookie))).toBeNull();
    expect(mocks.exchange).not.toHaveBeenCalled();
  });
  it("fails closed on provider errors, impersonation and rejected proofs", async () => {
    const adapter = createWorkOSAdminReauthentication(config);
    const flow = await adapter.start(binding, state, "admin@example.com");
    mocks.exchange.mockRejectedValueOnce(new Error("sensitive provider details"));
    expect(await adapter.complete(input(flow.flowCookie))).toBeNull();
    mocks.exchange.mockResolvedValueOnce({
      accessToken: "token",
      impersonator: { email: "support@example.com" },
    });
    expect(await adapter.complete(input(flow.flowCookie))).toBeNull();
    expect(verifyProof).not.toHaveBeenCalled();
    verifyProof.mockResolvedValueOnce(null);
    expect(await adapter.complete(input(flow.flowCookie))).toBeNull();
    verifyProof.mockRejectedValueOnce(new Error("repository unavailable"));
    expect(await adapter.complete(input(flow.flowCookie))).toBeNull();
  });
  it("hands the swallowed cause to the caller's error hook", async () => {
    const adapter = createWorkOSAdminReauthentication(config);
    const flow = await adapter.start(binding, state, "admin@example.com");
    const denied = Object.assign(new Error("permission denied"), { code: "42501" });
    verifyProof.mockRejectedValueOnce(denied);
    const onError = vi.fn();
    expect(await adapter.complete({ ...input(flow.flowCookie), onError })).toBeNull();
    expect(onError).toHaveBeenCalledWith(denied);
  });

  it("sends Google re-login straight to Google, never the hosted page", async () => {
    const adapter = createWorkOSAdminReauthentication(config);
    const flow = await adapter.start(binding, state, "admin@example.com", "google");
    const url = new URL(flow.authorizationUrl);
    for (const [key, value] of Object.entries({
      provider: "GoogleOAuth",
      "provider_query_params[prompt]": "select_account",
      login_hint: "admin@example.com",
      redirect_uri: callbackUrl,
      state,
      code_challenge_method: "S256",
    }))
      expect(url.searchParams.get(key)).toBe(value);
    expect(url.searchParams.has("max_age")).toBe(false);
    expect(url.searchParams.has("organization_id")).toBe(false);
    expect(await adapter.complete(input(flow.flowCookie))).toEqual({
      proofId: "proof_id",
      binding,
    });
    expect(verifyProof).toHaveBeenCalledWith(binding, state, "provider_token");
  });
  it("picks the transfer's account when WorkOS asks which account, and only that one", async () => {
    const adapter = createWorkOSAdminReauthentication(config);
    const flow = await adapter.start(binding, state, "admin@example.com", "google");
    const selectionRequired = (organizations: { id: string }[]) =>
      Object.assign(new Error("organization selection required"), {
        code: "organization_selection_required",
        pendingAuthenticationToken: "pending_token",
        rawData: { organizations },
      });
    mocks.exchange.mockRejectedValueOnce(
      selectionRequired([{ id: "org_other" }, { id: binding.workosOrgId }]),
    );
    expect(await adapter.complete(input(flow.flowCookie))).toEqual({
      proofId: "proof_id",
      binding,
    });
    expect(mocks.select).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: binding.workosOrgId,
        pendingAuthenticationToken: "pending_token",
        clientId: "client_test",
      }),
    );
    expect(verifyProof).toHaveBeenCalledWith(binding, state, "selected_token");
    mocks.select.mockClear();
    verifyProof.mockClear();
    mocks.exchange.mockRejectedValueOnce(selectionRequired([{ id: "org_other" }]));
    expect(await adapter.complete(input(flow.flowCookie))).toBeNull();
    expect(mocks.select).not.toHaveBeenCalled();
    expect(verifyProof).not.toHaveBeenCalled();
  });
  it("checks the admin's password on our own page and proves it with the fresh token", async () => {
    const adapter = createWorkOSAdminReauthentication(config);
    const check = (patch: Record<string, unknown> = {}) =>
      adapter.verifyPassword({
        binding,
        state,
        email: "admin@example.com",
        password: "correct horse",
        ...patch,
      });
    expect(await check()).toEqual({ outcome: "verified", proofId: "proof_id" });
    const call = mocks.password.mock.calls[0]![0];
    expect(call).toMatchObject({
      email: "admin@example.com",
      password: "correct horse",
      clientId: "client_test",
    });
    expect(call.session).toBeUndefined();
    expect(verifyProof).toHaveBeenCalledWith(binding, state, "password_token");

    mocks.password.mockRejectedValueOnce(
      Object.assign(new Error("bad"), { code: "invalid_credentials" }),
    );
    expect(await check()).toEqual({ outcome: "rejected", reason: "invalid_credentials" });
    mocks.password.mockRejectedValueOnce(Object.assign(new Error("down"), { status: 503 }));
    expect(await check()).toEqual({ outcome: "rejected", reason: "unavailable" });
    for (const code of ["mfa_challenge", "sso_required", "email_verification_required"]) {
      mocks.password.mockRejectedValueOnce(Object.assign(new Error(code), { code }));
      expect(await check()).toEqual({ outcome: "rejected", reason: "method_unavailable" });
    }
    mocks.password.mockRejectedValueOnce(new Error("unknown"));
    expect(await check()).toEqual({ outcome: "rejected", reason: "reauthentication_failed" });
    mocks.password.mockResolvedValueOnce({
      accessToken: "token",
      impersonator: { email: "support@example.com" },
    });
    verifyProof.mockClear();
    expect(await check()).toEqual({ outcome: "rejected", reason: "reauthentication_failed" });
    expect(verifyProof).not.toHaveBeenCalled();
    verifyProof.mockResolvedValueOnce(null);
    expect(await check()).toEqual({ outcome: "rejected", reason: "reauthentication_failed" });
    // Our own failure to store the proof is a server error, not a refused sign-in.
    verifyProof.mockRejectedValueOnce(new Error("database down"));
    await expect(check()).rejects.toThrow("database down");
    // A person in several accounts: the transfer's account is picked after the password too.
    mocks.password.mockRejectedValueOnce(
      Object.assign(new Error("organization selection required"), {
        code: "organization_selection_required",
        pendingAuthenticationToken: "pending_token",
        rawData: { organizations: [{ id: binding.workosOrgId }] },
      }),
    );
    expect(await check()).toEqual({ outcome: "verified", proofId: "proof_id" });
    expect(mocks.select).toHaveBeenCalledWith(
      expect.objectContaining({ organizationId: binding.workosOrgId }),
    );
    expect(verifyProof).toHaveBeenLastCalledWith(binding, state, "selected_token");
    mocks.password.mockClear();
    expect(await check({ password: "" })).toEqual({
      outcome: "rejected",
      reason: "invalid_credentials",
    });
    expect(await check({ password: "x".repeat(1025) })).toEqual({
      outcome: "rejected",
      reason: "invalid_credentials",
    });
    expect(mocks.password).not.toHaveBeenCalled();
  });
});
