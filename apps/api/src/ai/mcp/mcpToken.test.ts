import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTPayload } from "jose";
import { beforeAll, describe, expect, it } from "vitest";

import { createMcpTokenVerifier, McpTokenError } from "./mcpToken.js";

const issuer = "https://example-staging.authkit.app";
const resource = "https://mcp.vayada.com/mcp";
const claudeCode = "https://claude.ai/oauth/claude-code-client-metadata";
let sign: (claims: JWTPayload, options?: { expiresIn?: string }) => Promise<string>;
let verify: ReturnType<typeof createMcpTokenVerifier>;

beforeAll(async () => {
  const { privateKey, publicKey } = await generateKeyPair("RS256");
  const jwk = { ...(await exportJWK(publicKey)), kid: "key", alg: "RS256" };
  verify = createMcpTokenVerifier({
    issuer,
    resource,
    keys: createLocalJWKSet({ keys: [jwk] }),
  });
  sign = (claims, options = {}) =>
    new SignJWT(claims)
      .setProtectedHeader({ alg: "RS256", kid: "key" })
      .setIssuedAt()
      .setExpirationTime(options.expiresIn ?? "5m")
      .sign(privateKey);
});

/** A Connect token as WorkOS minted it on staging (research 09 T3). */
const connectClaims = (patch: Record<string, unknown> = {}): JWTPayload => ({
  iss: issuer,
  aud: resource,
  sub: "user_01",
  client_id: claudeCode,
  org_id: "org_01",
  sid: "app_consent_01",
  jti: "jti",
  auth_time: 1_800_000_000,
  ...patch,
});

async function refusal(token: Promise<string>): Promise<string> {
  try {
    await verify(await token);
  } catch (error) {
    expect(error).toBeInstanceOf(McpTokenError);
    return (error as McpTokenError).reason;
  }
  throw new Error("token was accepted");
}

describe("MCP token check", () => {
  it("accepts a known AI app's Connect token for the MCP address", async () => {
    await expect(verify(await sign(connectClaims()))).resolves.toEqual({
      subject: "user_01",
      workosOrgId: "org_01",
      consentId: "app_consent_01",
      clientId: claudeCode,
      expiresAt: expect.any(Number),
      // VAY-2633: a removed connection comes back only for a token issued after the Remove.
      issuedAt: expect.any(Number),
    });
    await expect(verify(await sign(connectClaims({ org_id: undefined })))).resolves.toMatchObject({
      workosOrgId: null,
    });
  });

  it("refuses the app's own tokens and tokens for anything but the MCP address", async () => {
    // The app's session token: its own issuer, our client id, no MCP audience.
    const appClient = "client_01KTBXE63NZ9GHNSSYJXGBJKPE";
    expect(
      await refusal(
        sign(
          connectClaims({
            iss: `https://api.workos.com/user_management/${appClient}`,
            aud: undefined,
            client_id: appClient,
          }),
        ),
      ),
    ).toBe("invalid_token");
    for (const aud of [undefined, appClient, "https://mcp.vayada.com/other", [appClient]])
      expect(await refusal(sign(connectClaims({ aud })))).toBe("invalid_token");
    expect(await refusal(sign(connectClaims({ iss: "https://other.authkit.app" })))).toBe(
      "invalid_token",
    );
  });

  it("refuses agent tokens, impersonation, missing consent or app, and expired tokens", async () => {
    // Signed right but a kind we never take: refused for good, so no sign-in loop.
    for (const patch of [
      { sub_profile: "ai_agent" },
      { act: { sub: "support" } },
      { sid: undefined },
      { sid: "" },
      { client_id: undefined },
    ])
      expect(await refusal(sign(connectClaims(patch)))).toBe("not_allowed");
    expect(await refusal(sign(connectClaims({ sub: undefined })))).toBe("invalid_token");
    expect(await refusal(sign(connectClaims(), { expiresIn: "-1s" }))).toBe("invalid_token");
    expect(await refusal(Promise.resolve("not.a.token"))).toBe("invalid_token");
  });

  it("refuses apps outside the known list", async () => {
    for (const client_id of ["https://evil.example/client.json", "client_01DCR", "toString"])
      expect(await refusal(sign(connectClaims({ client_id })))).toBe("unknown_app");
  });

  it("says unavailable, not invalid, when WorkOS's key set does not answer", async () => {
    const down = createMcpTokenVerifier({
      issuer,
      resource,
      keys: async () => {
        throw Object.assign(new Error("request timed out"), { code: "ERR_JWKS_TIMEOUT" });
      },
    });
    await expect(down(await sign(connectClaims()))).rejects.toMatchObject({
      reason: "unavailable",
    });
  });
});
