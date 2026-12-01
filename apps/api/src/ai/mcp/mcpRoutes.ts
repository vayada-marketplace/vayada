import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { extractBearerToken } from "@vayada/backend-auth";

import { McpTokenError, type McpTokenClaims, type McpTokenVerifier } from "./mcpToken.js";

export const MCP_PATH = "/mcp";
/** RFC 9728: the metadata of https://mcp.vayada.com/mcp; some clients only try the root one. */
export const MCP_METADATA_PATHS = [
  "/.well-known/oauth-protected-resource/mcp",
  "/.well-known/oauth-protected-resource",
] as const;
/** Paths the API's own token check never looks at: MCP tokens are not app tokens. */
export const MCP_PATH_PREFIXES = [MCP_PATH, "/.well-known/oauth-protected-resource"] as const;
/** MCP calls are small JSON-RPC messages; nothing bigger is read. */
const MCP_BODY_LIMIT_BYTES = 64 * 1024;
const PER_IP_WINDOW_MS = 60_000;
const PER_IP_MAX_TRACKED = 50_000;

export type McpRoutesOptions = {
  /** The MCP address, e.g. https://mcp.vayada.com/mcp. */
  resource: string;
  /** The AuthKit domain the AI apps sign in with. */
  authorizationServer: string;
  verify: McpTokenVerifier;
  /** Requests per IP address and minute, counted before any token work. */
  perIpLimitPerMinute: number;
};

declare module "fastify" {
  interface FastifyRequest {
    /** Set on /mcp once the MCP token passed (VAY-2512). */
    mcpToken?: McpTokenClaims;
  }
}

const MCP_ROUTES: ReadonlySet<string> = new Set([MCP_PATH, ...MCP_METADATA_PATHS]);

/** The Host header's name (and port, when asked), or "" when it is not a plain host. */
function hostOf(header: string | undefined, withPort: boolean): string {
  try {
    const url = new URL(`http://${header ?? ""}`);
    if (url.username || url.password || url.pathname !== "/" || url.search || url.hash) return "";
    return (withPort ? url.host : url.hostname).replace(/\.$/, "");
  } catch {
    return "";
  }
}

/**
 * The Host check (VAY-2512), as a root onRequest hook added before every other: the MCP paths
 * answer only on the MCP host. On a real (https) deployment the MCP host also answers nothing
 * else; a local http setup shares its host with the API. The load balancer forwards only the MCP
 * paths for the MCP host too.
 */
export function mcpHostGuard(resource: string) {
  const url = new URL(resource);
  // A real deployment compares host names (any port); a local one shares its name with the API.
  const mcpHostOnly = url.protocol === "https:";
  const mcpHost = mcpHostOnly ? url.hostname : url.host;
  return async (request: FastifyRequest, reply: FastifyReply) => {
    // The Host header as sent, not X-Forwarded-Host.
    const host = hostOf(request.headers.host, !mcpHostOnly);
    // The route the router matched, so an encoded or odd spelling of a path can't slip past.
    const route = request.routeOptions.url;
    const onMcpRoute = route !== undefined && MCP_ROUTES.has(route);
    if (onMcpRoute ? host !== mcpHost : mcpHostOnly && host === mcpHost)
      return reply.code(404).send({ error: "not_found" });
  };
}

/** Fixed one-minute windows per IP address. Returns the seconds to wait once over the limit. */
export function createPerIpLimiter(limitPerMinute: number, now: () => number = Date.now) {
  const windows = new Map<string, { resetAt: number; count: number }>();
  return (ip: string): number | null => {
    const at = now();
    let window = windows.get(ip);
    if (!window || window.resetAt <= at) {
      if (windows.size >= PER_IP_MAX_TRACKED) {
        for (const [key, old] of windows) if (old.resetAt <= at) windows.delete(key);
        // Still full: a flood from many addresses. Forgetting is safer than growing.
        if (windows.size >= PER_IP_MAX_TRACKED) windows.clear();
      }
      window = { resetAt: at + PER_IP_WINDOW_MS, count: 0 };
      windows.set(ip, window);
    }
    window.count += 1;
    return window.count > limitPerMinute
      ? Math.max(1, Math.ceil((window.resetAt - at) / 1000))
      : null;
  };
}

/** The MCP endpoint's sign-in gate and its metadata (VAY-2512). The tools come with VAY-2515. */
export async function registerMcpRoutes(app: FastifyInstance, options: McpRoutesOptions) {
  app.decorateRequest("mcpToken", undefined);
  const metadataUrl = `${new URL(options.resource).origin}${MCP_METADATA_PATHS[0]}`;
  const metadata = {
    resource: options.resource,
    authorization_servers: [options.authorizationServer],
    bearer_methods_supported: ["header"],
    resource_name: "vayada",
  };
  for (const path of MCP_METADATA_PATHS)
    app.get(path, async (_request, reply) =>
      reply.header("cache-control", "public, max-age=300").send(metadata),
    );

  const overLimit = createPerIpLimiter(options.perIpLimitPerMinute);
  const signInFirst = (reply: FastifyReply, error?: "invalid_token") =>
    reply
      .code(401)
      .header("cache-control", "no-store")
      .header(
        "www-authenticate",
        `Bearer resource_metadata="${metadataUrl}"${error ? `, error="${error}"` : ""}`,
      )
      .send({ error: error ?? "unauthorized" });

  app.route({
    method: ["GET", "POST", "DELETE"],
    url: MCP_PATH,
    bodyLimit: MCP_BODY_LIMIT_BYTES,
    // onRequest runs before the body is read: ChatGPT probes with empty octet-stream POSTs and
    // must get the 401 with the metadata pointer, not a 415 (research 09).
    onRequest: async (request, reply) => {
      const retryAfter = overLimit(request.ip);
      if (retryAfter !== null)
        return reply
          .code(429)
          .header("retry-after", String(retryAfter))
          .send({ error: "rate_limited" });
      const token = extractBearerToken(request.headers.authorization);
      if (!token) return signInFirst(reply);
      try {
        request.mcpToken = await options.verify(token);
      } catch (error) {
        if (!(error instanceof McpTokenError)) throw error;
        if (error.reason === "unavailable")
          return reply.code(503).header("retry-after", "5").send({ error: "auth_unavailable" });
        // An app outside the known list: signing in again would not help.
        if (error.reason === "unknown_app") return reply.code(403).send({ error: "unknown_app" });
        return signInFirst(reply, "invalid_token");
      }
    },
    handler: async (request, reply) => {
      // Stateless JSON only: no event stream to open and no session to end.
      if (request.method !== "POST")
        return reply.code(405).header("allow", "POST").send({ error: "method_not_allowed" });
      return reply.code(503).send({ error: "mcp_not_available" });
    },
  });
}
