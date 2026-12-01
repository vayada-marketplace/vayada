import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";

import { buildApp } from "../../app.js";
import { createPerIpLimiter } from "./mcpRoutes.js";
import { McpTokenError, type McpTokenClaims } from "./mcpToken.js";

const resource = "https://mcp.vayada.com/mcp";
const host = "mcp.vayada.com";
const metadataUrl = "https://mcp.vayada.com/.well-known/oauth-protected-resource/mcp";
const claims: McpTokenClaims = {
  workosUserId: "user_01",
  workosOrgId: "org_01",
  consentId: "app_consent_01",
  clientId: "https://claude.ai/oauth/claude-code-client-metadata",
  expiresAt: 1_900_000_000,
};
let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

function build(perIpLimitPerMinute = 100) {
  const verify = vi.fn(async (token: string) => {
    if (token === "good") return claims;
    throw new McpTokenError(
      token === "stranger" ? "unknown_app" : token === "down" ? "unavailable" : "invalid_token",
    );
  });
  const appVerifier = vi.fn(async () => {
    throw new Error("the app's token check must not see MCP requests");
  });
  app = buildApp({
    logger: false,
    mcp: {
      resource,
      authorizationServer: "https://example.authkit.app",
      verify,
      perIpLimitPerMinute,
    },
    auth: {
      verifier: appVerifier,
      repository: {} as never,
      propertyAccessRepository: {} as never,
      rolePermissionRepository: {} as never,
      entitlementRepository: {} as never,
    },
  });
  return { app, verify, appVerifier };
}

describe("MCP sign-in gate", () => {
  it("publishes the protected-resource metadata on the MCP host", async () => {
    const { app } = build();
    for (const url of [
      "/.well-known/oauth-protected-resource/mcp",
      "/.well-known/oauth-protected-resource",
    ]) {
      const response = await app.inject({ method: "GET", url, headers: { host } });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        resource,
        authorization_servers: ["https://example.authkit.app"],
        bearer_methods_supported: ["header"],
        resource_name: "vayada",
      });
    }
  });

  it("answers ChatGPT's empty octet-stream probe with 401 and the metadata, before reading it", async () => {
    const { app, verify } = build();
    const probe = await app.inject({
      method: "POST",
      url: "/mcp",
      headers: { host, "content-type": "application/octet-stream" },
      payload: Buffer.alloc(0),
    });
    expect(probe.statusCode).toBe(401);
    expect(probe.headers["www-authenticate"]).toBe(`Bearer resource_metadata="${metadataUrl}"`);
    const tooBig = await app.inject({
      method: "POST",
      url: "/mcp",
      headers: { host, "content-type": "application/json" },
      payload: JSON.stringify({ padding: "x".repeat(200_000) }),
    });
    expect(tooBig.statusCode).toBe(401);
    expect(verify).not.toHaveBeenCalled();
  });

  it("refuses bad tokens with a fresh sign-in, unknown apps with 403, and says when WorkOS is down", async () => {
    const { app, appVerifier } = build();
    const call = (token: string) =>
      app.inject({
        method: "POST",
        url: "/mcp",
        headers: { host, authorization: `Bearer ${token}`, "content-type": "application/json" },
        payload: { jsonrpc: "2.0", id: 1, method: "tools/list" },
      });
    const bad = await call("app-session-token");
    expect(bad.statusCode).toBe(401);
    expect(bad.headers["www-authenticate"]).toBe(
      `Bearer resource_metadata="${metadataUrl}", error="invalid_token"`,
    );
    expect((await call("stranger")).statusCode).toBe(403);
    const down = await call("down");
    expect(down.statusCode).toBe(503);
    expect(down.headers["retry-after"]).toBe("5");
    // Signed in: the tools come with VAY-2515; until then the gate says so.
    expect((await call("good")).statusCode).toBe(503);
    expect(appVerifier).not.toHaveBeenCalled();
  });

  it("keeps the MCP paths on the MCP host and the MCP host to the MCP paths", async () => {
    const { app, verify } = build();
    for (const [url, onHost] of [
      ["/mcp", "next-api.vayada.com"],
      ["/.well-known/oauth-protected-resource/mcp", "next-api.vayada.com"],
      ["/health", host],
      ["/api/pms/properties", host],
      ["/auth/session", host],
      ["/mcp/", host],
    ] as const) {
      const response = await app.inject({
        method: "GET",
        url,
        headers: { host: onHost, authorization: "Bearer good" },
      });
      expect([url, onHost, response.statusCode]).toEqual([url, onHost, 404]);
    }
    expect(verify).not.toHaveBeenCalled();
    expect((await app.inject({ method: "GET", url: "/health" })).statusCode).not.toBe(404);
  });

  it("allows only stateless POSTs once signed in", async () => {
    const { app } = build();
    for (const method of ["GET", "DELETE"] as const) {
      const response = await app.inject({
        method,
        url: "/mcp",
        headers: { host, authorization: "Bearer good" },
      });
      expect(response.statusCode).toBe(405);
      expect(response.headers.allow).toBe("POST");
    }
  });

  it("limits each IP address before any token work", async () => {
    const { app, verify } = build(2);
    const call = () =>
      app.inject({ method: "POST", url: "/mcp", headers: { host, authorization: "Bearer x" } });
    expect((await call()).statusCode).toBe(401);
    expect((await call()).statusCode).toBe(401);
    const limited = await call();
    expect(limited.statusCode).toBe(429);
    expect(Number(limited.headers["retry-after"])).toBeGreaterThan(0);
    expect(verify).toHaveBeenCalledTimes(2);
  });
});

describe("per-IP limiter", () => {
  it("counts per address in one-minute windows", () => {
    let now = 0;
    const overLimit = createPerIpLimiter(2, () => now);
    expect([overLimit("a"), overLimit("a"), overLimit("b")]).toEqual([null, null, null]);
    expect(overLimit("a")).toBe(60);
    now = 59_500;
    expect(overLimit("a")).toBe(1);
    now = 60_000;
    expect(overLimit("a")).toBeNull();
  });
});
