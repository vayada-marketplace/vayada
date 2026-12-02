import { createHash, randomBytes } from "node:crypto";
import { EncryptJWT, jwtDecrypt } from "jose";
import { WorkOS } from "@workos-inc/node";
import type { AdminTransferBinding } from "@vayada/backend-auth";
import { mapWorkOSAuthError } from "./workosAuthState.js";

type SourceSession = Omit<AdminTransferBinding, "targetMembershipId" | "requestDigest">;
type Config = {
  apiKey: string;
  clientId: string;
  /** Fixed trusted callback URL from server configuration, never a request parameter. */
  callbackUrl: string;
  cookieSecret: string;
  /** Repository verification includes signed JWT identity/freshness and single-use state checks. */
  verifyProof(
    binding: AdminTransferBinding,
    state: string,
    accessToken: string,
  ): Promise<string | null>;
};
const purpose = "vayada-account-admin-reauthentication.v1";

/** "authkit" is WorkOS's hosted page. It stops working once the Login URI is set (VAY-2512), so
 * the PMS moves to our own "Confirm it's you" page ("google" or the password check) first. */
export type AdminReauthenticationMethod = "authkit" | "google";
export type PasswordRefusal =
  | "invalid_credentials"
  /** The account needs another step (MFA, SSO, email check): the page offers Google instead. */
  | "method_unavailable"
  | "unavailable"
  | "reauthentication_failed";
export type PasswordReauthenticationResult =
  | { outcome: "verified"; proofId: string }
  | { outcome: "rejected"; reason: PasswordRefusal };

type ProviderResponse = { accessToken: string; impersonator?: unknown };

/** Internal redirect/callback adapter. Callers authorize the source session and create the
 * validated database intent before start. Store flowCookie only in a Secure, HttpOnly,
 * SameSite=Lax cookie restricted to the callback path, max-age 300. Never put it in a URL.
 */
export function createWorkOSAdminReauthentication(config: Config) {
  if (config.cookieSecret.length < 32)
    throw new Error("Reauthentication cookie secret is too short");
  const key = createHash("sha256").update(purpose).update(config.cookieSecret).digest();
  const workos = new WorkOS(config.apiKey, {
    clientId: config.clientId,
    maxRetries: 0,
    // Two WorkOS calls (sign-in, account pick) plus the session check fit the PMS gateway's 20 s.
    timeout: 5_000,
  });
  return {
    async start(
      binding: AdminTransferBinding,
      state: string,
      loginHint: string,
      method: AdminReauthenticationMethod = "authkit",
    ) {
      if (!/^[A-Za-z0-9_-]{43}$/.test(state)) throw new Error("Invalid transfer state");
      const codeVerifier = randomBytes(32).toString("base64url");
      const codeChallenge = createHash("sha256").update(codeVerifier).digest("base64url");
      const flowCookie = await new EncryptJWT({ binding, state, codeVerifier })
        .setProtectedHeader({ alg: "dir", enc: "A256GCM" })
        .setIssuer(purpose)
        .setAudience(config.callbackUrl)
        .setIssuedAt()
        .setExpirationTime("5m")
        .encrypt(key);
      const authorizationUrl = workos.userManagement.getAuthorizationUrl(
        method === "google"
          ? {
              // Straight to Google, never the hosted page. Google has no "sign in again" switch;
              // the account chooser makes it a visible step, and the proof check still needs a
              // sign-in newer than this transfer request (auth_time).
              provider: "GoogleOAuth",
              providerQueryParams: { prompt: "select_account" },
              clientId: config.clientId,
              redirectUri: config.callbackUrl,
              loginHint,
              state,
              codeChallenge,
              codeChallengeMethod: "S256",
            }
          : {
              provider: "authkit",
              clientId: config.clientId,
              redirectUri: config.callbackUrl,
              organizationId: binding.workosOrgId,
              loginHint,
              state,
              maxAge: 0,
              codeChallenge,
              codeChallengeMethod: "S256",
            },
      );
      return { authorizationUrl, flowCookie };
    },

    /** Call after resolving the still-live original browser session. Clear the flow cookie on
     * success or failure. Do not replace the original login cookie or return provider tokens.
     */
    async complete(input: {
      flowCookie: string;
      state: string;
      code: string;
      source: SourceSession;
      ipAddress?: string;
      userAgent?: string;
      /** Hears why verification failed; log only the error's name and code (VAY-2396). */
      onError?: (error: unknown) => void;
    }): Promise<{ proofId: string; binding: AdminTransferBinding } | null> {
      try {
        if (
          !input.code ||
          input.code.length > 4096 ||
          !input.flowCookie ||
          input.flowCookie.length > 8192
        )
          return null;
        const { payload } = await jwtDecrypt(input.flowCookie, key, {
          issuer: purpose,
          audience: config.callbackUrl,
          keyManagementAlgorithms: ["dir"],
          contentEncryptionAlgorithms: ["A256GCM"],
        });
        // This encrypted payload is authored only by start; validate its required structure too.
        const binding = payload.binding as AdminTransferBinding | undefined;
        if (
          !binding ||
          typeof binding !== "object" ||
          typeof payload.state !== "string" ||
          payload.state !== input.state ||
          typeof payload.codeVerifier !== "string" ||
          !/^[A-Za-z0-9_-]{43}$/.test(payload.codeVerifier)
        )
          return null;
        for (const field of [
          "organizationId",
          "actorMembershipId",
          "workosUserId",
          "workosOrgId",
          "sessionId",
        ] as const) {
          if (!input.source[field] || binding[field] !== input.source[field]) return null;
        }
        if (!binding.targetMembershipId || !/^[a-f0-9]{64}$/.test(binding.requestDigest))
          return null;
        const codeVerifier = payload.codeVerifier;
        const response = await inSourceOrganization(binding, input, () =>
          workos.userManagement.authenticateWithCode({
            code: input.code,
            codeVerifier,
            clientId: config.clientId,
            ipAddress: input.ipAddress,
            userAgent: input.userAgent,
          }),
        );
        const proofId = await proofFor(binding, input.state, response);
        return proofId ? { proofId, binding } : null;
      } catch (error) {
        // Provider errors can contain authorization codes/tokens; callers receive no raw diagnostics.
        input.onError?.(error);
        return null;
      }
    },

    /** Our own "Confirm it's you" page: the password of the signed-in admin (the email comes from
     * the live session, never the request). One call; the caller prepared the proof just before. */
    async verifyPassword(input: {
      binding: AdminTransferBinding;
      state: string;
      email: string;
      password: string;
      ipAddress?: string;
      userAgent?: string;
      onError?: (error: unknown) => void;
    }): Promise<PasswordReauthenticationResult> {
      const rejected = (reason: PasswordRefusal) => ({ outcome: "rejected", reason }) as const;
      if (!input.email || !input.password || input.password.length > 1024)
        return rejected("invalid_credentials");
      let response: ProviderResponse;
      try {
        response = await inSourceOrganization(input.binding, input, () =>
          workos.userManagement.authenticateWithPassword({
            email: input.email,
            password: input.password,
            clientId: config.clientId,
            ipAddress: input.ipAddress,
            userAgent: input.userAgent,
          }),
        );
      } catch (error) {
        input.onError?.(error);
        const state = mapWorkOSAuthError(error).state;
        return rejected(
          state === "invalid_credentials"
            ? "invalid_credentials"
            : state === "auth_unavailable"
              ? "unavailable"
              : state === "mfa_required" ||
                  state === "sso_required" ||
                  state === "email_verification_required"
                ? "method_unavailable"
                : "reauthentication_failed",
        );
      }
      // Our own failure storing the proof is a server error, not a refused sign-in.
      const proofId = await proofFor(input.binding, input.state, response);
      return proofId ? { outcome: "verified", proofId } : rejected("reauthentication_failed");
    },
  };

  /** A person in several accounts must pick one after Google or a password; pick the account the
   * transfer is for, and only if WorkOS offers it. The hosted page got it from organization_id. */
  async function inSourceOrganization(
    binding: AdminTransferBinding,
    request: { ipAddress?: string; userAgent?: string },
    authenticate: () => Promise<ProviderResponse>,
  ): Promise<ProviderResponse> {
    try {
      return await authenticate();
    } catch (error) {
      const mapped = mapWorkOSAuthError(error);
      if (
        mapped.state !== "organization_selection_required" ||
        !mapped.pendingAuthenticationToken ||
        !mapped.organizations?.some(({ id }) => id === binding.workosOrgId)
      )
        throw error;
      return workos.userManagement.authenticateWithOrganizationSelection({
        organizationId: binding.workosOrgId,
        pendingAuthenticationToken: mapped.pendingAuthenticationToken,
        clientId: config.clientId,
        ipAddress: request.ipAddress,
        userAgent: request.userAgent,
      });
    }
  }

  async function proofFor(
    binding: AdminTransferBinding,
    state: string,
    response: ProviderResponse,
  ) {
    // Support staff signed in as the admin must never pass as the admin.
    if (response.impersonator) return null;
    return config.verifyProof(binding, state, response.accessToken);
  }
}
