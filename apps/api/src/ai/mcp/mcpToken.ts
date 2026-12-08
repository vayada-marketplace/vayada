import { createRemoteJWKSet, jwtVerify, type JWTPayload, type JWTVerifyGetKey } from "jose";

import { isWorkOSUnavailableError } from "../../platform/workosAuthState.js";
import { isKnownAiApp } from "./knownAiApps.js";

/** What an MCP request may rely on once its token passed (VAY-2512). */
export type McpTokenClaims = {
  /**
   * The token's `sub`. WorkOS Standalone Connect puts the external id the connect page gave
   * (`completeOAuth2`'s `user.id`, our own user id) here, not the WorkOS user id; a WorkOS user
   * without an external id keeps the WorkOS id. Connections resolve both (VAY-2513).
   */
  subject: string;
  /** Only present when the token names an account; Standalone Connect documents none. */
  workosOrgId: string | null;
  /** WorkOS's consent id (`sid`): one per person, AI app and grant. Connections key on it. */
  consentId: string;
  /** The AI app, one of KNOWN_AI_APPS. */
  clientId: string;
  expiresAt: number;
  /** When WorkOS issued the token (`iat`, seconds); null when it names none (VAY-2633). */
  issuedAt?: number | null;
};

export type McpTokenVerifier = (token: string) => Promise<McpTokenClaims>;

export class McpTokenError extends Error {
  constructor(readonly reason: "invalid_token" | "not_allowed" | "unknown_app" | "unavailable") {
    super(`MCP token refused: ${reason}`);
    this.name = "McpTokenError";
  }
}

/**
 * The MCP server's own token check, separate from /api's (which refuses these tokens, VAY-2501).
 * WorkOS Connect signs MCP tokens as the AuthKit domain; `aud` is the MCP address from the default
 * resource indicator. The app's own tokens, agent tokens (`sub_profile`), impersonation (`act`)
 * and AI apps outside the known list are refused.
 */
export function createMcpTokenVerifier(config: {
  /** The AuthKit domain, e.g. https://<name>.authkit.app: the tokens' `iss`. */
  issuer: string;
  /** The MCP address, e.g. https://mcp.vayada.com/mcp: the tokens' `aud`. */
  resource: string;
  /** Tests pass a local key set; otherwise AuthKit's JWKS, cached by jose. */
  keys?: JWTVerifyGetKey;
}): McpTokenVerifier {
  const keys = config.keys ?? createRemoteJWKSet(new URL("/oauth2/jwks", config.issuer));
  return async (token) => {
    let payload: JWTPayload;
    try {
      ({ payload } = await jwtVerify(token, keys, {
        issuer: config.issuer,
        audience: config.resource,
        algorithms: ["RS256"],
        requiredClaims: ["sub", "exp"],
      }));
    } catch (error) {
      // WorkOS's key set not answering is not a bad token: "try again", not "sign in again".
      throw new McpTokenError(isWorkOSUnavailableError(error) ? "unavailable" : "invalid_token");
    }
    const claims = payload as Record<string, unknown>;
    // A valid signature on a token kind we never take: refused for good, not "sign in again".
    if (
      claims["sub_profile"] !== undefined ||
      claims["act"] !== undefined ||
      typeof claims["sid"] !== "string" ||
      !claims["sid"] ||
      typeof claims["client_id"] !== "string"
    )
      throw new McpTokenError("not_allowed");
    if (!isKnownAiApp(claims["client_id"])) throw new McpTokenError("unknown_app");
    return {
      subject: payload.sub!,
      workosOrgId: typeof claims["org_id"] === "string" ? claims["org_id"] : null,
      consentId: claims["sid"],
      clientId: claims["client_id"],
      expiresAt: payload.exp!,
      issuedAt: typeof payload.iat === "number" ? payload.iat : null,
    };
  };
}
