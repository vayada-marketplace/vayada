// The MCP endpoint's tools (VAY-2515): the registry's read actions for the MCP surface, served with
// the official TypeScript SDK to both protocol eras (2026-07-28 stateless, and the 2025 initialize
// era) as plain JSON. Every call is the connection's person, in the connection's account, with
// exactly their own rights, as the in-app assistant runs its tools (registryTools.ts): a fresh
// delegated context per tool call, the shared AI call limits and one action log row per call.
// VAY-2528: with AI changes on, also the changes the person may make (mcpChanges.ts). VAY-2663
// (decision 279a): a change runs at once from the chat, with no Yes page in vayada.
// VAY-2559: and undo_change, an AI app's Undo of its own change (ai/undo/mcpUndo.ts).
import { randomUUID } from "node:crypto";

import {
  createMcpHandler,
  isLegacyRequest,
  McpServer,
  WebStandardStreamableHTTPServerTransport,
  type AuthInfo,
  type McpRequestContext,
  type StandardSchemaWithJSON,
} from "@modelcontextprotocol/server";
import {
  AuthError,
  DelegationRefusedError,
  resolveDelegatedContext,
  type AuthorizationResolver,
  type IdentityRepository,
  type RequestContext,
} from "@vayada/backend-auth";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

import type { AiActionLog } from "../actionLog/actionLog.js";
import type { ChangeAction } from "../actions/defineChangeAction.js";
import type { AiAction } from "../actions/defineComposedAction.js";
import { AI_ACTIONS, toolDefinition } from "../actions/registry.js";
import { admissionError, runRouteAction, type ActionResult } from "../actions/runRouteAction.js";
import type { AiCallLimits } from "../limits/aiCallLimits.js";
import { offeredActions } from "../limits/index.js";
import type { AiConnectionStore, CheckedConnection, ConnectionRefusal } from "./connections.js";
import {
  CHANGE_ANSWER,
  CHANGE_STATUS_DESCRIPTION,
  CHANGE_STATUS_INPUT,
  CHANGE_STATUS_TOOL,
  changeAnnotations,
  createMcpChangeCalls,
  jsonInput,
  mcpChangeActions,
  mcpChangeDescription,
  mcpChangeInput,
  resumedChange,
  type McpChanges,
} from "./mcpChanges.js";
import type { McpTokenClaims } from "./mcpToken.js";
import {
  createMcpUndoCalls,
  UNDO_ANSWER,
  UNDO_CHANGE_ANNOTATIONS,
  UNDO_CHANGE_DESCRIPTION,
  UNDO_CHANGE_INPUT,
  UNDO_CHANGE_TOOL,
} from "../undo/mcpUndo.js";

/** A read tool only reads (plan 3.8): explicit booleans, as clients treat a missing hint as risky. */
const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;
/** How long an AI app may reuse the tool list: short, it follows the person's role and the switches. */
const TOOL_LIST_TTL_MS = 60_000;
/**
 * Signed-in requests of one AI app grant a minute, of any kind (tool lists, pings, calls): each
 * reads the connection and the person's rights. Tool calls also pass the AI call limits.
 */
const DEFAULT_REQUESTS_PER_MINUTE = 120;
const GRANTS_TRACKED = 50_000;
/** Tools answer well within the AI apps' own timeouts (Codex 60 s); a stuck request ends here. */
const REQUEST_TIMEOUT_MS = 55_000;

export type McpToolsOptions = {
  connections: Pick<AiConnectionStore, "check">;
  identityRepository: IdentityRepository;
  authorizationResolver: AuthorizationResolver;
  log: AiActionLog;
  /** The task's AI call limits (VAY-2510), shared with the in-app assistant. */
  limits: AiCallLimits;
  /** The MCP address, for the web request the SDK reads. */
  resource: string;
  /** VAY-2528: AI changes the person answers in vayada; absent while AI_CHANGES_ENABLED is off. */
  changes?: McpChanges;
  requestsPerMinute?: number;
  onError?: (error: unknown) => void;
  now?: () => number;
};

export type McpTools = {
  /** Answers one signed-in POST /mcp; `signInAgain` sends the 401 that starts a new sign-in. */
  serve(
    request: FastifyRequest,
    reply: FastifyReply,
    signInAgain: () => FastifyReply,
  ): Promise<FastifyReply>;
};

/** One request's connection and what it may offer, handed to the SDK's server factory. */
type McpSession = {
  actions: readonly AiAction[];
  call(action: AiAction, input: unknown, jsonRpcId: unknown): Promise<ActionResult>;
  /** The changes the person may ask for here: none while staff's changes switch is off. */
  changes: readonly ChangeAction[];
  ask(action: ChangeAction, input: unknown, jsonRpcId: unknown): Promise<ActionResult>;
  status(input: unknown, jsonRpcId: unknown): Promise<ActionResult>;
  /** A change tool's call back after its page was offered: how that change stands. */
  resume(action: ChangeAction, pendingActionId: string, jsonRpcId: unknown): Promise<ActionResult>;
  /** VAY-2559: undo_change. */
  undo(input: unknown, jsonRpcId: unknown): Promise<ActionResult>;
};

/** Why a connection may not call at all: the person reads this in their AI app. */
const REFUSED: Record<"no_access" | "switched_off" | "not_open", string> = {
  no_access:
    "This vayada login can't use AI apps in this account any more. Ask the account owner, or connect again with a login that has PMS access.",
  switched_off:
    "The account owner switched AI apps off for this account. They can switch them back on in vayada under Settings › Connected AI apps.",
  not_open: "AI apps aren't available for this vayada account right now.",
};
const UNAVAILABLE = "This is unavailable right now. Try again in a minute.";

/** A connection that ended (or never was): a new sign-in leads through vayada's connect page. */
const SIGN_IN_AGAIN: ReadonlySet<ConnectionRefusal> = new Set([
  "not_connected",
  "revoked",
  "expired",
  "account_mismatch",
]);

/**
 * The tool's input schema as the AI app sees it, without the SDK checking it first: the action's
 * own check (runRouteAction, the proposer) answers "invalid input" with a log row and counts
 * against the limits, as every other call does.
 */
function listedInput(schema: Record<string, unknown>): StandardSchemaWithJSON {
  return {
    "~standard": {
      version: 1,
      vendor: "vayada",
      validate: (value: unknown) => ({ value }),
      jsonSchema: { input: () => schema, output: () => schema },
    },
  } as unknown as StandardSchemaWithJSON;
}

export function createMcpTools(app: FastifyInstance, options: McpToolsOptions): McpTools {
  const now = options.now ?? Date.now;
  const requestsPerMinute = options.requestsPerMinute ?? DEFAULT_REQUESTS_PER_MINUTE;
  const windows = new Map<string, { resetAt: number; count: number }>();
  /** Seconds to wait when this grant is over its requests this minute, else null (and counted). */
  const overLimit = (grant: string): number | null => {
    const at = now();
    let window = windows.get(grant);
    if (!window || window.resetAt <= at) {
      windows.delete(grant);
      if (windows.size >= GRANTS_TRACKED)
        for (const [key, entry] of windows) if (entry.resetAt <= at) windows.delete(key);
      if (windows.size >= GRANTS_TRACKED) windows.delete(windows.keys().next().value!);
      window = { resetAt: at + 60_000, count: 0 };
      windows.set(grant, window);
    }
    if (window.count >= requestsPerMinute)
      return Math.max(1, Math.ceil((window.resetAt - at) / 1000));
    window.count += 1;
    return null;
  };

  const delegate = (connection: CheckedConnection, toolCallId: string) =>
    resolveDelegatedContext(
      options.identityRepository,
      {
        userId: connection.userId,
        organizationId: connection.organizationId,
        delegation: { channel: "mcp", connectionId: connection.id, toolCallId },
      },
      { authorizationResolver: options.authorizationResolver },
    );

  const changeCalls = options.changes
    ? createMcpChangeCalls({
        changes: options.changes,
        limits: options.limits,
        log: options.log,
        onLogFailure: (error) => options.onError?.(error),
      })
    : null;
  const undoCalls = options.changes?.undo
    ? createMcpUndoCalls({
        changes: options.changes,
        undo: options.changes.undo,
        limits: options.limits,
        log: options.log,
        onLogFailure: (error) => options.onError?.(error),
      })
    : null;

  /** One tool call's answer as the AI app reads it. */
  const toolResult = async (run: () => Promise<ActionResult>) => {
    let result: ActionResult;
    try {
      result = await run();
    } catch (error) {
      // Never the database's or the resolver's own words.
      options.onError?.(error);
      return { isError: true, content: [{ type: "text" as const, text: UNAVAILABLE }] };
    }
    if (result.ok)
      return {
        content: [{ type: "text" as const, text: JSON.stringify(result.data) }],
        structuredContent: result.data as Record<string, unknown>,
      };
    const { message, retryAfterSeconds } = result.error;
    const text =
      retryAfterSeconds === undefined
        ? message
        : `${message.replace(/\s*Try again later\.$/, "")} Try again in ${retryAfterSeconds} seconds.`;
    return { isError: true, content: [{ type: "text" as const, text }] };
  };

  const factory = ({ authInfo }: McpRequestContext) => {
    const session = authInfo?.extra?.["vayada"] as McpSession | undefined;
    const server = new McpServer(
      { name: "vayada", version: "1.0.0" },
      { cacheHints: { "tools/list": { ttlMs: TOOL_LIST_TTL_MS, cacheScope: "private" } } },
    );
    if (!session) return server;
    for (const action of session.actions)
      server.registerTool(
        action.name,
        {
          description: action.description,
          inputSchema: listedInput(toolDefinition(action).inputSchema),
          outputSchema: action.output,
          annotations: READ_ONLY,
        },
        (input: unknown, ctx) => toolResult(() => session.call(action, input, ctx.mcpReq.id)),
      );
    // VAY-2528: each change the person may make, and how one of them stands. VAY-2663: it runs
    // when called; a call back about a change asked before (its page offered) only reports it.
    for (const action of session.changes)
      server.registerTool(
        action.name,
        {
          description: mcpChangeDescription(action),
          inputSchema: listedInput(jsonInput(mcpChangeInput(action))),
          outputSchema: CHANGE_ANSWER,
          annotations: changeAnnotations(action),
        },
        (input: unknown, ctx) => {
          const { id } = ctx.mcpReq;
          const resumed = resumedChange(ctx.mcpReq.requestState());
          if (resumed) return toolResult(() => session.resume(action, resumed, id));
          return toolResult(() => session.ask(action, input, id));
        },
      );
    if (session.changes.length > 0)
      server.registerTool(
        CHANGE_STATUS_TOOL,
        {
          description: CHANGE_STATUS_DESCRIPTION,
          inputSchema: listedInput(jsonInput(CHANGE_STATUS_INPUT)),
          outputSchema: CHANGE_ANSWER,
          annotations: READ_ONLY,
        },
        (input: unknown, ctx) => toolResult(() => session.status(input, ctx.mcpReq.id)),
      );
    if (undoCalls && session.changes.length > 0)
      server.registerTool(
        UNDO_CHANGE_TOOL,
        {
          description: UNDO_CHANGE_DESCRIPTION,
          inputSchema: listedInput(jsonInput(UNDO_CHANGE_INPUT)),
          outputSchema: UNDO_ANSWER,
          annotations: UNDO_CHANGE_ANNOTATIONS,
        },
        (input: unknown, ctx) => toolResult(() => session.undo(input, ctx.mcpReq.id)),
      );
    return server;
  };
  const onerror = (error: Error) => options.onError?.(error);
  // 2026-07-28 traffic; plain JSON, never an event stream.
  const modern = createMcpHandler(factory, { legacy: "reject", responseMode: "json", onerror });
  app.addHook("onClose", async () => {
    await modern.close();
  });

  /** 2025-era traffic: one fresh stateless server per request, plain JSON (research 09d). */
  async function serveLegacy(request: Request, authInfo: AuthInfo, parsedBody: unknown) {
    const server = factory({ era: "legacy", authInfo });
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    await server.connect(transport);
    // The AI app hung up, or the request ran too long: the answer is not waited for.
    const stop = AbortSignal.any([request.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]);
    const handled = transport.handleRequest(request, { authInfo, parsedBody });
    // Settles after close when the race was lost: nobody waits for it any more.
    handled.catch(() => undefined);
    try {
      return await Promise.race([
        handled,
        new Promise<Response>((resolve) =>
          stop.addEventListener(
            "abort",
            () =>
              resolve(
                Response.json(
                  {
                    jsonrpc: "2.0",
                    id: jsonRpcIdOf(parsedBody),
                    error: { code: -32603, message: UNAVAILABLE },
                  },
                  { status: 503 },
                ),
              ),
            { once: true },
          ),
        ),
      ]);
    } finally {
      await server.close();
    }
  }

  /**
   * A tools/call of an MCP read tool that the AI limits refuse now, from memory alone. A change
   * tool's call is refused by the same limits after the person's rights are read.
   */
  async function refusedFromMemory(
    body: unknown,
    connection: CheckedConnection,
  ): Promise<McpSession | null> {
    const message = body as { method?: unknown; params?: { name?: unknown } } | null;
    if (message?.method !== "tools/call") return null;
    const action = AI_ACTIONS.find(
      (candidate) => candidate.name === message.params?.name && candidate.surfaces.includes("mcp"),
    );
    if (!action) return null;
    const admission = await options.limits.precheck({
      surface: "mcp",
      organizationId: connection.organizationId,
      userId: connection.userId,
      connectionId: connection.id,
    });
    if (admission.ok || admission.code !== "rate_limited") return null;
    const refused = async (): Promise<ActionResult> => ({
      ok: false,
      error: admissionError(admission),
    });
    return {
      actions: [action],
      call: refused,
      changes: [],
      ask: refused,
      status: refused,
      resume: refused,
      undo: refused,
    };
  }

  async function answer(
    request: FastifyRequest,
    reply: FastifyReply,
    body: unknown,
    token: McpTokenClaims,
    connection: CheckedConnection,
    session: McpSession,
  ) {
    // Built here, never from the request: the SDK reads the session from `extra`.
    const authInfo: AuthInfo = {
      token: "",
      clientId: connection.clientId,
      scopes: [],
      expiresAt: token.expiresAt,
      extra: { vayada: session },
    };
    const webRequest = toWebRequest(request, reply, options.resource);
    const response = (await isLegacyRequest(webRequest, body))
      ? await serveLegacy(webRequest, authInfo, body)
      : await modern.fetch(webRequest, { authInfo, parsedBody: body });
    return reply.send(response);
  }

  const refuse = (reply: FastifyReply, body: unknown, status: 403, reason: keyof typeof REFUSED) =>
    reply.code(status).send({
      jsonrpc: "2.0",
      id: jsonRpcIdOf(body),
      error: { code: -32001, message: REFUSED[reason], data: { reason } },
    });

  /**
   * One /mcp request after the per-grant limit, holding its place among the 4 at once. `track`
   * starts each tool call: the answer can go out before the call is done (the AI app hung up, or
   * the 55 s cut-off), and the call keeps the place until it is.
   */
  async function served(
    request: FastifyRequest,
    reply: FastifyReply,
    body: unknown,
    token: McpTokenClaims,
    signInAgain: () => FastifyReply,
    track: (start: () => Promise<ActionResult>) => Promise<ActionResult>,
  ): Promise<FastifyReply> {
    const checked = await options.connections.check({
      subject: token.subject,
      workosOrgId: token.workosOrgId,
      clientId: token.clientId,
      consentId: token.consentId,
      issuedAt: token.issuedAt,
    });
    if (!checked.ok) {
      if (SIGN_IN_AGAIN.has(checked.reason)) return signInAgain();
      return refuse(reply, body, 403, checked.reason as "no_access" | "switched_off");
    }
    const connection = checked.connection;
    // Staff's MCP switch for the account (VAY-2510); during the test week only the test
    // accounts have it on. A switch that can't be read counts as off.
    if (!(await options.limits.isOn("mcp", connection.organizationId)))
      return refuse(reply, body, 403, "not_open");
    // VAY-2510: a tool call over the AI limits ends here, decided from memory before the
    // person's rights are resolved (about 7 queries, twice). The AI app gets the same answer
    // the call itself would give; runRouteAction admits a call that passes.
    const refusal = await refusedFromMemory(body, connection);
    if (refusal) return answer(request, reply, body, token, connection, refusal);
    let context: RequestContext;
    try {
      context = await delegate(connection, `mcp-${randomUUID()}`);
    } catch (error) {
      if (error instanceof AuthError || error instanceof DelegationRefusedError)
        return refuse(reply, body, 403, "no_access");
      throw error;
    }
    // A fresh context for every tool call: a role changed meanwhile counts at once.
    const fresh = async (
      run: (callContext: RequestContext) => Promise<ActionResult>,
    ): Promise<ActionResult> => {
      let callContext: RequestContext;
      try {
        callContext = await delegate(connection, `mcp-${randomUUID()}`);
      } catch (error) {
        if (error instanceof AuthError || error instanceof DelegationRefusedError)
          return { ok: false, error: { code: "not_allowed", message: REFUSED.no_access } };
        throw error;
      }
      return run(callContext);
    };
    const call: McpSession["call"] = (action, input, jsonRpcId) =>
      fresh((callContext) =>
        runRouteAction(app, callContext, action, input, {
          log: options.log,
          limits: options.limits,
          client: connection.clientId,
          externalCallId: externalCallIdOf(jsonRpcId),
          // VAY-2529: as the owner set it when this request's connection was checked.
          guestData: connection.guestData ?? [],
        }),
      );
    // VAY-2528: changes only where staff's changes switch is on for the account (all, mcp,
    // changes); one that can't be read counts as off. VAY-2725: with only MCP on, a new hotel's
    // setup changes.
    let changes: ChangeAction[] = [];
    if (changeCalls) {
      const offered = mcpChangeActions(context);
      if ((await options.changes!.changesState(connection.organizationId)) === "on") {
        changes = offered;
      } else if (offered.some((action) => action.setupOnly)) {
        const setupOn = (await options.changes!.setupState?.(connection.organizationId)) === "on";
        changes = setupOn ? offered.filter((action) => action.setupOnly) : [];
      }
    }
    const session: McpSession = {
      actions: await offeredActions(context, options.limits),
      call: (action, input, jsonRpcId) => track(() => call(action, input, jsonRpcId)),
      changes,
      ask: (action, input, jsonRpcId) =>
        track(() =>
          fresh((callContext) =>
            changeCalls!.ask(callContext, connection, action, input, externalCallIdOf(jsonRpcId)),
          ),
        ),
      status: (input, jsonRpcId) =>
        track(() => changeCalls!.status(connection, input, externalCallIdOf(jsonRpcId))),
      resume: (action, pendingActionId, jsonRpcId) =>
        track(() =>
          changeCalls!.status(
            connection,
            { pendingActionId },
            externalCallIdOf(jsonRpcId),
            action.name,
          ),
        ),
      undo: (input, jsonRpcId) =>
        track(() =>
          fresh((callContext) =>
            undoCalls!.undo(callContext, connection, input, externalCallIdOf(jsonRpcId)),
          ),
        ),
    };
    return answer(request, reply, body, token, connection, session);
  }

  return {
    async serve(request, reply, signInAgain) {
      const body = request.body;
      // One message per request: a batch could run hundreds of calls at once (2025-06-18 and
      // later have no batches).
      if (Array.isArray(body))
        return reply.code(400).send({
          jsonrpc: "2.0",
          id: null,
          error: { code: -32600, message: "Send one JSON-RPC message per request." },
        });
      // No streams: vayada offers nothing to subscribe to.
      if ((body as { method?: unknown } | null)?.method === "subscriptions/listen")
        return reply.send({
          jsonrpc: "2.0",
          id: jsonRpcIdOf(body),
          error: { code: -32601, message: "vayada offers no subscriptions." },
        });
      const token = request.mcpToken as McpTokenClaims;
      const retryAfter = overLimit(`${token.subject} ${token.clientId} ${token.consentId}`);
      if (retryAfter !== null)
        return reply
          .code(429)
          .header("retry-after", String(retryAfter))
          .send({ error: "rate_limited" });
      // VAY-2510: at most 4 requests work at once in this task, from the connection check to the
      // answer, so a flood of AI requests (tool lists, wrong tool names, many first calls at once)
      // waits here and not in the database pool ahead of the PMS pages and webhooks.
      const release = await options.limits.mcpRequest();
      if (release === null)
        return reply
          .code(429)
          .header(
            "retry-after",
            String(Math.max(1, Math.ceil(options.limits.settings.slotWaitMs / 1000))),
          )
          .send({ error: "busy" });
      const calls: Promise<ActionResult>[] = [];
      let answered = false;
      const track = (start: () => Promise<ActionResult>): Promise<ActionResult> => {
        // The AI app hung up before the SDK reached the tool: the call never starts, so it
        // can't run outside the 4.
        if (answered)
          return Promise.resolve<ActionResult>({
            ok: false,
            error: { code: "unavailable", message: UNAVAILABLE },
          });
        const call = start();
        calls.push(call);
        return call;
      };
      try {
        return await served(request, reply, body, token, signInAgain, track);
      } finally {
        answered = true;
        // A tool call that outlived its answer gives the place back when it is done (or after
        // 60 s, see mcpRequest), so it can't run outside the 4.
        if (calls.length === 0) release();
        else void Promise.allSettled(calls).then(release);
      }
    },
  };
}

/** The AI app's JSON-RPC id of a tool call: logged, never the identity. */
function externalCallIdOf(jsonRpcId: unknown): string | null {
  return typeof jsonRpcId === "string" || typeof jsonRpcId === "number" ? String(jsonRpcId) : null;
}

function jsonRpcIdOf(body: unknown): string | number | null {
  const id = (body as { id?: unknown } | null)?.id;
  return typeof id === "string" || typeof id === "number" ? id : null;
}

/** Headers the SDK never needs: the token was checked already, and cookies are not MCP's. */
const KEPT_BACK = new Set(["authorization", "cookie", "proxy-authorization"]);

/** The Fastify request as the web Request the SDK reads; the body is handed over parsed. */
function toWebRequest(request: FastifyRequest, reply: FastifyReply, resource: string): Request {
  const abort = new AbortController();
  // The AI app hung up: the tool's signal aborts.
  reply.raw.on("close", () => {
    if (!reply.raw.writableFinished) abort.abort();
  });
  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers))
    if (value !== undefined && !KEPT_BACK.has(name))
      headers.set(name, Array.isArray(value) ? value.join(", ") : value);
  return new Request(new URL(request.url, resource), {
    method: request.method,
    headers,
    signal: abort.signal,
  });
}
