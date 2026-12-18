// AI changes in the API (VAY-2524): the record of every change, how an AI asks for one, the one
// executor, its recovery job and the Yes/No routes, switched on together by AI_CHANGES_ENABLED
// (off by default). server.ts wires this; nothing outside apps/api/src/ai touches the executor
// (delegationBoundary.test.ts).
import { randomBytes } from "node:crypto";

import type { AuthorizationResolver, IdentityRepository } from "@vayada/backend-auth";
import type { FastifyBaseLogger, FastifyInstance } from "fastify";
import pg from "pg";

import { createPgAiActionLog } from "../actionLog/actionLog.js";
import type { ConversationStore } from "../assistant/conversationStore.js";
import { createAiChangeExecutor, type AiChangeExecutor } from "../executor/executor.js";
import { createPgAiOperationStore, type AiOperation } from "../executor/operationStore.js";
import type { AiConnectionStore } from "../mcp/connections.js";
import { startAiChangeRecoveryWorker } from "../executor/recoveryWorker.js";
import { createPgChangeCaps } from "./changeCaps.js";
import { readBookingPageLive, readCurrentState } from "./currentState.js";
import type { ChangeListRouteOptions } from "../undo/changeListRoutes.js";
import type { McpUndo } from "../undo/mcpUndo.js";
import type { UndoRouteOptions } from "../undo/undoRoutes.js";
import type { PendingActionRouteOptions } from "./pendingActions.js";
import { createPgGuestDataReads, createPgGuestTextReads } from "./guestDataReads.js";
import { GUEST_SEND_TEXT_REFUSALS, guestSendTextRefusal } from "../../domains/guestSendText.js";
import { createAiChangeProposer } from "./proposeChange.js";

export function createAiChangesRuntime(config: {
  connectionString: string;
  identity: IdentityRepository;
  authorizationResolver: AuthorizationResolver;
  /**
   * AI changes are on for the account on the change's surface: staff's switches (all, the
   * surface, changes), and in the app also a monthly budget above 0 (MCP spends none). Throws
   * when that can't be read now: the person gets "try again" and nothing closes.
   */
  aiEnabled(operation: Pick<AiOperation, "organizationId" | "surface">): Promise<boolean>;
  /**
   * The assistant's chats (VAY-2518), read when a change is answered; undefined with the
   * assistant off.
   */
  chats(): Pick<ConversationStore, "exists"> | undefined;
  /** The AI connections (VAY-2513), read when an MCP change is answered; undefined without MCP. */
  connections?: Pick<AiConnectionStore, "active">;
  allowedOrigins: readonly string[];
  /** The recovery job runs only where background workers do. */
  backgroundWorkersEnabled: boolean;
}) {
  if (!config.connectionString.trim())
    throw new Error("AI changes connectionString must not be empty");
  // A chat turn waits on these: a connection that can't be had in 5 s fails the call, as the
  // other AI pools do.
  const pool = (max: number) =>
    new pg.Pool({ connectionString: config.connectionString, max, connectionTimeoutMillis: 5_000 });
  const storePool = pool(4);
  const store = createPgAiOperationStore({
    connectionString: config.connectionString,
    pool: storePool,
  });
  const log = createPgAiActionLog({ connectionString: config.connectionString, pool: pool(2) });
  // This API task, as leases name it.
  const holder = `api-${process.pid}-${randomBytes(4).toString("hex")}`;
  let started: FastifyInstance | undefined;
  let executor: AiChangeExecutor | undefined;
  let worker: ReturnType<typeof startAiChangeRecoveryWorker> | undefined;
  let appLog: FastifyBaseLogger | undefined;
  const logFailure = (error: unknown) =>
    appLog?.error({ err: error }, "AI action log row not written");

  return {
    /**
     * How an AI asks for a change: the in-app assistant's change tool calls it with the tool
     * call's own delegated context and returns the result as the tool's output; the card finds
     * the change by its `pendingActionId`. It records the ask (with the versions vayada reads
     * through the app's own routes) and runs nothing.
     */
    proposeChange: createAiChangeProposer({
      store,
      log,
      onLogFailure: logFailure,
      caps: createPgChangeCaps(storePool),
      readCurrentState(context, action, input) {
        if (!started) throw new Error("AI changes are not started");
        return readCurrentState(started, context, action, input);
      },
      // A draft runs at once, without a Yes (decision 250).
      startNow(change) {
        if (!executor) throw new Error("AI changes are not started");
        return executor.startNow(change);
      },
      // VAY-2635: after guest data was read, any other change without a Yes asks first.
      guestDataReadSince: createPgGuestDataReads(storePool),
      // VAY-2663: after guest-written text, MCP money and guest-facing changes are made in vayada.
      guestTextReadSince: createPgGuestTextReads(storePool),
      // VAY-2532: a text to a guest, checked before any card is made.
      async guestTextCheck(input) {
        const refusal = await guestSendTextRefusal(storePool, input);
        return refusal ? GUEST_SEND_TEXT_REFUSALS[refusal] : null;
      },
    }),
    /** One change by id: how it stands, for an AI app's change_status (VAY-2528). */
    find: (id: string) => store.find(id),
    /** For buildApp: the Yes/No routes. */
    routes: {
      store,
      startAndRun(operationId) {
        if (!executor) throw new Error("AI changes are not started");
        return executor.startAndRun(operationId);
      },
      aiEnabled: config.aiEnabled,
      // An in-app change needs its chat, still the person's: with the assistant off there is
      // none (Flamur, 2026-11-24: fail closed). An MCP change needs its connection, still live
      // for the person in the account with the owner's AI-apps switch on (VAY-2528).
      async channelActive(operation) {
        const { organizationId, propertyId, userId } = operation;
        if (operation.surface === "mcp") {
          if (!operation.connectionId || !config.connections) return false;
          return config.connections.active({ id: operation.connectionId, organizationId, userId });
        }
        const chats = config.chats();
        if (operation.surface !== "in_app" || !operation.conversationId || !chats) return false;
        return chats.exists({ organizationId, propertyId, userId }, operation.conversationId);
      },
      allowedOrigins: config.allowedOrigins,
    } satisfies Omit<PendingActionRouteOptions, "root">,
    /**
     * For buildApp: Undo of a done change (VAY-2559). Not tied to AI being on, the chat or the
     * connection: switching AI off never stops anyone from undoing what it did.
     */
    undo: {
      store,
      startUndo(undo) {
        if (!executor) throw new Error("AI changes are not started");
        return executor.startUndo(undo);
      },
      allowedOrigins: config.allowedOrigins,
      // VAY-2725: the MCP undo of a setup-only change checks the booking page isn't live.
      async bookingPageLive(context, propertyId) {
        if (!started) return null;
        const live = await readBookingPageLive(started, context, propertyId);
        return typeof live === "boolean" ? live : null;
      },
    } satisfies UndoRouteOptions & McpUndo,
    /**
     * For buildApp: the list of AI changes with their Undo (VAY-2559). Like Undo, not tied to AI
     * being on: what AI did stays visible after it is switched off.
     */
    changeList: {
      store,
      allowedOrigins: config.allowedOrigins,
    } satisfies Omit<ChangeListRouteOptions, "root">,

    /**
     * Once the app exists: asks read their versions and the executor runs its changes in it, and
     * the recovery job starts.
     */
    start(app: FastifyInstance) {
      started = app;
      appLog = app.log;
      executor = createAiChangeExecutor({
        app,
        store,
        identity: config.identity,
        authorizationResolver: config.authorizationResolver,
        log,
        holder,
        onLogFailure: logFailure,
        onRunFailure: (error, operation) =>
          app.log.error(
            { err: error, operationId: operation.id },
            "AI change run broke; the recovery job takes it over",
          ),
      });
      worker = startAiChangeRecoveryWorker({
        executor,
        enabled: config.backgroundWorkersEnabled,
        logger: app.log,
      });
      app.addHook("onClose", async () => {
        await worker?.close();
        await storePool.end();
        await log.close();
      });
    },
  };
}
