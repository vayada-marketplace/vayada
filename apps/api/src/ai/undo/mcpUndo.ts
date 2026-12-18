// The MCP endpoint's undo_change tool (VAY-2559; plan 3.6, decision 254): an AI app undoes a change
// it made, when its person says "undo that". The same checks as the Undo button (undoRoutes.ts),
// and it runs at once through the one executor, as the person, like the button: only this AI app's
// own done change for its own person and account, within 7 days, only if the person may make the
// undo, and the route it calls refuses it if a person changed the record since (undoPlan.ts).
// Unlike the button, only while staff's AI changes switch is on: an AI app changes nothing while
// it is off. The AI app gets the undo's state only, never hotel data.
// Prices that need the person's charges statement (VAY-2641, decision 273) are undone only with
// the Undo button, where the person gives it: undo_change refuses them and says so.
import { randomUUID } from "node:crypto";

import type { RequestContext } from "@vayada/backend-auth";
import { z } from "zod";

import type { AiActionLog, AiActionOutcome } from "../actionLog/actionLog.js";
import { findChangeAction } from "../actions/registry.js";
import { admissionError, type ActionResult } from "../actions/runRouteAction.js";
import { undoKeptText } from "../changes/changeCard.js";
import { mayMakeChange } from "../changes/pendingActions.js";
import type { AiOperation, AiOperationStore, ProposedUndo } from "../executor/operationStore.js";
import type { AiCallLimits } from "../limits/aiCallLimits.js";
import type { CheckedConnection } from "../mcp/connections.js";
import type { McpChanges } from "../mcp/mcpChanges.js";
import { undoPlan } from "./undoPlan.js";
import { isUnsureUndo, pricesNoun, undoneCounts, undoView, type UndoState } from "./undoRoutes.js";

/** What undo_change needs of AI changes: Undo's own store and executor (runtime.ts `undo`). */
export type McpUndo = {
  store: Pick<AiOperationStore, "findUndo"> & Partial<Pick<AiOperationStore, "propertyTimeZone">>;
  startUndo(undo: ProposedUndo): Promise<AiOperation>;
  /**
   * VAY-2725: whether the property's booking page is live, read as the person; anything but
   * false (a failed read) means the AI app may not undo a setup-only change.
   */
  bookingPageLive?(context: RequestContext, propertyId: string): Promise<boolean | null>;
};

export const UNDO_CHANGE_TOOL = "undo_change";

export const UNDO_CHANGE_INPUT = z.strictObject({
  pendingActionId: z.uuid().describe("The pendingActionId of the change to undo."),
});

export const UNDO_CHANGE_DESCRIPTION =
  "Undoes a change this AI app made in vayada (one it made, or a reply draft it saved): vayada " +
  "puts back " +
  "what it changed, at once, as the Undo button in vayada does. Only within 7 days, and only if " +
  "nobody changed it in vayada since. Use it only when the person asks to undo that change.";

/** Honest labels: it changes something, and calling it again never undoes twice. */
export const UNDO_CHANGE_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: true,
  openWorldHint: false,
} as const;

type UndoChangeState =
  | Exclude<UndoState, "available">
  | "redone"
  | "not_undoable"
  | "not_done"
  | "undo_in_vayada"
  | "hotel_live";

/** What undo_change answers, as the AI app reads it. */
export const UNDO_ANSWER = z.object({
  pendingActionId: z.string(),
  state: z.string(),
  /** When it was undone; null until then. */
  undoneAt: z.string().nullable(),
  message: z.string(),
  /**
   * An undone price change (VAY-2641): how many of its prices (and minimum stays) are back, and
   * how many stay as a person set them since. Absent for every other change.
   */
  prices: z.object({ restored: z.number().int(), kept: z.number().int() }).optional(),
});
export type UndoAnswer = z.infer<typeof UNDO_ANSWER>;

/** For the AI app, by state. Never hotel data: the id, the state and what it means. */
const MESSAGE: Record<UndoChangeState, string> = {
  undone: "Undone: vayada put back what this change changed.",
  redone:
    "Not undone: it was undone, and then a person in vayada made the change again. It stands now, and it can't be undone again. Nothing was changed.",
  running:
    "vayada is undoing this change now. Call undo_change again in a moment to learn how it ended; it never undoes twice.",
  changed:
    "Not undone: a person changed this in vayada since, and it stays as they left it. Nothing was changed.",
  failed: "vayada tried to undo this change and nothing was changed.",
  unsure:
    "vayada tried several times and can't tell whether this change was undone. The person should check in vayada.",
  too_late: "It's too late to undo this change. Nothing was changed.",
  not_undoable: "vayada can't undo this change. Nothing was changed.",
  not_done:
    "This change was not made, so there is nothing to undo. change_status tells how it stands.",
  hotel_live:
    "Not undone: this hotel's booking page is live, so AI apps no longer change its setup. The person can undo it with Undo in vayada (Settings, AI changes), or change it in Booking Admin. Nothing was changed.",
  undo_in_vayada:
    "Not undone: this hotel's prices need the person to confirm they include all mandatory taxes and fees, so only the person can undo this change, with Undo in vayada (Settings, AI changes). Nothing was changed.",
};

/** An undone price change (VAY-2641): what came back, and what a person changed since and stays. */
function pricesUndoneMessage(change: AiOperation, prices: { restored: number; kept: number }) {
  const noun = pricesNoun(change);
  return prices.kept === 0
    ? `Undone: all ${prices.restored} ${noun} this change set are back to how they were.`
    : `Undone: ${prices.restored} of the ${prices.restored + prices.kept} ${noun} this change set ` +
        `are back to how they were. ${undoKeptText(prices.kept)}.`;
}

/** How each answer is logged: an undo that ran or is running is "ok", whatever it found. */
const OUTCOME: Record<UndoChangeState, AiActionOutcome> = {
  undone: "ok",
  redone: "ok",
  running: "ok",
  changed: "ok",
  failed: "ok",
  unsure: "ok",
  too_late: "refused",
  not_undoable: "refused",
  not_done: "refused",
  undo_in_vayada: "refused",
  hotel_live: "refused",
};

export function createMcpUndoCalls(options: {
  changes: Pick<McpChanges, "find" | "changesState" | "setupState">;
  undo: McpUndo;
  limits: Pick<AiCallLimits, "admit" | "slot">;
  log: AiActionLog;
  onLogFailure?: (error: unknown) => void;
  now?: () => Date;
}) {
  const now = options.now ?? (() => new Date());

  return {
    /** undo_change: undoes one of this AI app's done changes now, with the button's checks. */
    async undo(
      context: RequestContext,
      connection: CheckedConnection,
      input: unknown,
      externalCallId: string | null,
    ): Promise<ActionResult> {
      const admission = await options.limits.admit({
        surface: "mcp",
        organizationId: connection.organizationId,
        userId: connection.userId,
        connectionId: connection.id,
      });
      if (!admission.ok) return { ok: false, error: admissionError(admission) };
      const switchedOff = {
        ok: false,
        error: {
          code: "switched_off",
          message: "AI changes are not available for this vayada account right now.",
        },
      } as const;
      // VAY-2725: with only MCP on, a new hotel's setup changes are still undone here.
      const changesOn = (await options.changes.changesState(connection.organizationId)) === "on";
      if (!changesOn && (await options.changes.setupState?.(connection.organizationId)) !== "on") {
        return switchedOff;
      }
      const started = performance.now();
      const parsed = UNDO_CHANGE_INPUT.safeParse(input ?? {});
      const id = parsed.success ? parsed.data.pendingActionId.toLowerCase() : null;
      const operation = id ? await options.changes.find(id) : null;
      // Only this AI app's own changes, for its own person and account (as change_status).
      const own =
        operation &&
        operation.surface === "mcp" &&
        operation.connectionId === connection.id &&
        operation.userId === connection.userId &&
        operation.organizationId === connection.organizationId
          ? operation
          : null;
      const log = (
        outcome: AiActionOutcome,
        errorCode: string | null,
        undoId: string | null = null,
      ) =>
        options.log
          .record({
            organizationId: connection.organizationId,
            propertyId: own?.propertyId ?? null,
            userId: connection.userId,
            surface: "mcp",
            client: connection.clientId,
            connectionId: connection.id,
            conversationId: null,
            action: UNDO_CHANGE_TOOL,
            actionVersion: 1,
            group: "do",
            arguments: own ? { pendingActionId: own.id } : undefined,
            argumentKinds: { pendingActionId: "id" },
            outcome,
            errorCode,
            latencyMs: performance.now() - started,
            requestId: `mcp-${randomUUID()}`,
            correlationId: own ? `op_${own.id}` : null,
            operationId: undoId ?? own?.id ?? null,
            externalCallId,
            model: null,
          })
          .catch((error: unknown) => options.onLogFailure?.(error));
      const answer = async (
        change: AiOperation,
        state: UndoChangeState,
        undo: AiOperation | null = null,
      ): Promise<ActionResult> => {
        await log(OUTCOME[state], OUTCOME[state] === "ok" ? null : state, undo?.id ?? null);
        const prices = state === "undone" ? undoneCounts(undo) : null;
        const data: UndoAnswer = {
          pendingActionId: change.id,
          state,
          undoneAt: state === "undone" ? (undo?.finishedAt ?? null) : null,
          message: prices ? pricesUndoneMessage(change, prices) : MESSAGE[state],
          ...(prices ? { prices } : {}),
        };
        return { ok: true, data };
      };

      if (!parsed.success) {
        await log("invalid", "invalid_input");
        return {
          ok: false,
          error: { code: "invalid_input", message: "Send the pendingActionId a change tool gave." },
        };
      }
      if (!own) {
        await log("invalid", "not_found");
        return {
          ok: false,
          error: { code: "not_found", message: "This AI app made no change with this id." },
        };
      }
      // VAY-2725: with only MCP on, nothing about a change other than a setup one.
      if (!changesOn && !findChangeAction(`${own.action}@${own.actionVersion}`)?.setupOnly)
        return switchedOff;
      // An undo is not undone itself here (Redo is the person's, in vayada).
      if (own.status !== "done" || own.undoesOperationId) {
        return answer(own, own.status === "done" ? "not_undoable" : "not_done");
      }
      // Undone or being undone: that undo, never a second one. Redone (a person undid the undo in
      // vayada): the change stands again, and it is undone only once.
      const latest = await options.undo.store.findUndo(own.id);
      if (latest?.status === "running") return answer(own, "running", latest);
      if (latest?.status === "done") {
        const redo = await options.undo.store.findUndo(latest.id);
        return answer(own, redo?.status === "done" ? "redone" : "undone", latest);
      }
      // Unsure whether the last undo went through: never a second one.
      if (isUnsureUndo(latest)) return answer(own, "unsure", latest);
      const timeZone = (await options.undo.store.propertyTimeZone?.(own.propertyId)) ?? null;
      const plan = undoPlan(own, now(), undefined, null, timeZone);
      if (!plan.ok) return answer(own, plan.reason);
      // The charges statement is the person's to give, in vayada: never an AI app's.
      if (plan.arguments.chargesStatement === true) return answer(own, "undo_in_vayada");
      if (!mayMakeChange(context, plan.action, own.propertyId)) {
        await log("denied", "not_allowed");
        return {
          ok: false,
          error: {
            code: "not_allowed",
            message: "The person's vayada access doesn't allow undoing this. Nothing was changed.",
          },
        };
      }
      if (!changesOn && !plan.action.setupOnly) return switchedOff;
      // VAY-2725: a setup-only change is an AI app's only while the booking page was never
      // published; on a live hotel (or when vayada can't tell) its undo is made in vayada.
      if (
        plan.action.setupOnly &&
        (await options.undo.bookingPageLive?.(context, own.propertyId).catch(() => null)) !== false
      ) {
        return answer(own, "hotel_live");
      }
      // Running the undo's request holds a slot, as a read does.
      const release = await options.limits.slot("general");
      if (!release) {
        return {
          ok: false,
          error: {
            code: "busy",
            message: "Too many AI requests are running right now. Try again in a moment.",
            retryAfterSeconds: 2,
          },
        };
      }
      let ran: AiOperation;
      try {
        // One winner runs it; a second call gets that undo, running or done. A refused undo (a
        // person changed the record since) comes back as "changed".
        ran = await options.undo.startUndo({
          undoes: own,
          userId: connection.userId,
          client: connection.clientId,
          action: plan.action,
          arguments: plan.arguments,
        });
      } finally {
        release();
      }
      const view = undoView(own, ran, now(), undefined, { timeZone });
      const state: UndoChangeState =
        !view || view.state === "available" ? "failed" : (view.state as UndoChangeState);
      return answer(own, state, ran);
    },
  };
}
