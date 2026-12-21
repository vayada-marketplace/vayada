// The MCP endpoint's change tools (VAY-2528; plan 3.4.3, D4a). VAY-2663 (decision 279a,
// 2026-12-11): a change an AI app asks for over MCP runs at once from the chat, with no Yes page.
// A change tool hands it to VAY-2524's proposer, which checks it as before (the person's rights,
// the switches, the caps, the record's version, the text and money rules of mcpChangePolicy.ts)
// and runs it; the tool answers with how it went and how to undo it. `change_status` tells the AI
// app how a change stands later, and whether it was undone since (by a person or undo_change).
import { randomUUID } from "node:crypto";

import type { RequestContext } from "@vayada/backend-auth";
import { z } from "zod";

import type { AiActionLog } from "../actionLog/actionLog.js";
import { changeNeeds, type ChangeAction } from "../actions/defineChangeAction.js";
import { CHANGE_ACTIONS, surfaceOf } from "../actions/registry.js";
import {
  admissionError,
  type ActionErrorCode,
  type ActionResult,
} from "../actions/runRouteAction.js";
import { undoKeptText } from "../changes/changeCard.js";
import { stateOf, type PendingActionState } from "../changes/pendingActions.js";
import type {
  ProposeChangeError,
  ProposeChangeRequest,
  ProposeChangeResult,
} from "../changes/proposeChange.js";
import type { AiOperation } from "../executor/operationStore.js";
import type { AiCallLimits } from "../limits/aiCallLimits.js";
import type { AiSwitchReading } from "../limits/aiSwitches.js";
import type { McpUndo } from "../undo/mcpUndo.js";
import { pricesNoun, undoneCounts } from "../undo/undoRoutes.js";
import { undoSpecOf, UNDO_WINDOW_MS } from "../undo/inverses.js";
import { reachOf, reachesOutside } from "./mcpChangePolicy.js";
import type { CheckedConnection } from "./connections.js";

/** What /mcp needs of AI changes; absent while AI_CHANGES_ENABLED is off. */
export type McpChanges = {
  /** VAY-2524's proposer, with the tool call's own delegated context. */
  propose(context: RequestContext, request: ProposeChangeRequest): Promise<ProposeChangeResult>;
  /** One change by id (the operation store's find). */
  find(id: string): Promise<AiOperation | null>;
  /** Staff's switches for changes for this account (all, mcp, changes). */
  changesState(organizationId: string): Promise<AiSwitchReading>;
  /**
   * VAY-2725: staff's switches for AI apps over MCP alone (all, mcp), without "changes". With it
   * on, a new hotel's setup changes (setupOnly) run even where the changes switch is off.
   */
  setupState?(organizationId: string): Promise<AiSwitchReading>;
  /** The PMS's origin: the one-tap page lives there (VAY-2528 #4257). */
  pmsOrigin: string;
  /** VAY-2559: Undo, for undo_change (ai/undo/mcpUndo.ts). */
  undo?: McpUndo;
  /**
   * VAY-2532 F: the status of the booking page publication a done booking_page_publish started,
   * read as the person it ran for; null when it can't be read.
   */
  publication?(
    operation: AiOperation,
    publicationId: string,
  ): Promise<{ status: string; completedAt: string | null; failureCode: string | null } | null>;
};

/** The publish action whose done change_status reads the publication it started (VAY-2532 F). */
const PUBLISH_ACTION = "booking_page_publish";
/** vayada's words for why a publication didn't go live (BOOKING_PUBLICATION_FAILURE_CODES). */
const PUBLICATION_FAILURES: Readonly<Record<string, string>> = {
  source_content_changed: "the setup changed while it was being published",
  projection_failed: "vayada couldn't build the new version of the page",
  external_result_unconfirmed: "vayada couldn't confirm that the new version went online",
};
type PublicationState = NonNullable<ChangeAnswer["publication"]>;

/** What the AI app hears about a publish that ran: never "live" before it is. */
function publicationMessage(publication: PublicationState): string {
  if (publication.state === "live")
    return `Done: the booking page is live (since ${publication.at ?? "just now"}). It can't be undone in vayada: a person changes the page and publishes it again.`;
  if (publication.state === "failed")
    return (
      `The booking page was not published: ${publication.reason}. ` +
      "Nothing changed for guests; a person can publish it again in vayada."
    );
  if (publication.state === "unconfirmed")
    return (
      "vayada took the request to publish the booking page, but it can't confirm whether the page " +
      "is live. Don't say it is live; the person can check in vayada."
    );
  return (
    "vayada is publishing the booking page: it is not live yet. " +
    "It takes up to a minute; call change_status again to learn when it is live."
  );
}

export const CHANGE_STATUS_TOOL = "change_status";

/** What a change tool and change_status answer, as the AI app reads it. */
export const CHANGE_ANSWER = z.object({
  pendingActionId: z.string(),
  state: z.string(),
  /**
   * Only for a change asked before VAY-2663 that still waits: the vayada page where the person
   * taps Yes or No. Null for every change made since: they run at once.
   */
  answerUrl: z.string().nullable(),
  /** Only for such a waiting change: the answer is due by then. */
  answerBy: z.string().nullable(),
  message: z.string(),
  /**
   * Done, and undone since, by a person or undo_change ("undone"), or undone and made again
   * ("redone"; VAY-2642). Absent otherwise.
   */
  undo: z.enum(["undone", "redone"]).optional(),
  /**
   * A price change undone since (VAY-2641): how many of its prices (and minimum stays) are back,
   * and how many stay as a person set them since. Absent otherwise.
   */
  prices: z.object({ restored: z.number().int(), kept: z.number().int() }).optional(),
  /**
   * A booking page publish that ran (VAY-2532 F): whether the page is live yet ("publishing", then
   * "live" with the time, or "failed" with vayada's reason; "unconfirmed" when vayada can't tell).
   * Absent otherwise.
   */
  publication: z
    .object({
      state: z.enum(["publishing", "live", "failed", "unconfirmed"]),
      at: z.string().nullable(),
      reason: z.string().nullable(),
    })
    .optional(),
});
export type ChangeAnswer = z.infer<typeof CHANGE_ANSWER>;

export const CHANGE_STATUS_INPUT = z.strictObject({
  pendingActionId: z.uuid().describe("The pendingActionId a change tool answered with."),
});
export const CHANGE_STATUS_DESCRIPTION =
  "How a change this AI app made stands: running, done (and how to undo it), failed or stopped, " +
  "and whether it was undone since (by a person in vayada or with undo_change). Changes nothing.";

/** A tool's input as JSON Schema, as the registry lists a read's (registry.ts toolDefinition). */
export function jsonInput(schema: z.ZodType): Record<string, unknown> {
  return z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }) as Record<string, unknown>;
}

/** For the AI app, by state. Never hotel data: ids, the state and the link only. */
const MESSAGE: Record<PendingActionState, string> = {
  needs_answer:
    "Waiting for the person's answer in vayada. Give them the link: they open it signed in to vayada and tap Yes or No. Nothing changes until they tap Yes there; a yes typed here changes nothing. The link works for 15 minutes. Call change_status with the pendingActionId to learn the outcome.",
  running: "vayada is making the change now. Call change_status again in a moment.",
  done: "Done: vayada made the change.",
  declined: "The person said no in vayada. Nothing was changed.",
  expired:
    "Nobody answered in vayada within 15 minutes. Nothing was changed. Ask again if it is still needed.",
  changed:
    "This changed in vayada after it was asked. Nothing was changed. Read the current state and ask again if it is still needed.",
  not_allowed: "The person's vayada access doesn't allow this change. Nothing was changed.",
  stopped:
    "AI changes were switched off for this account, or this AI app was removed. Nothing was changed.",
  failed: "vayada tried to make the change and it did not happen. Nothing was changed.",
  unsure:
    "vayada tried several times and can't tell whether the change happened. The person should check in vayada.",
};

/** A done change undone since (in vayada or with undo_change), or made again after (VAY-2642). */
const UNDO_MESSAGE = {
  undone:
    "Done, then undone: vayada made the change, and later it was undone (by a person in vayada or with undo_change), so it is back to how it was. Ask again only if the person still wants it.",
  redone:
    "Done: it was undone, and then a person made it again in vayada, so it stands as asked. It can't be undone again.",
} as const;

/**
 * A draft saved without a Yes (decision 250, VAY-2527): what the AI app hears. It never waits for
 * an answer; a person sends the draft in vayada, and undo_change discards it.
 */
const DRAFT_MESSAGE: Partial<Record<PendingActionState, string>> = {
  running: "vayada is saving the draft now. Call change_status again in a moment.",
  done: "The reply was saved as a draft in vayada's Inbox, marked AI draft. A person reads it there and sends or discards it; nothing reaches the guest until they press Send. undo_change with this pendingActionId discards it while it waits.",
  failed: "vayada could not save the draft. Nothing was saved.",
  unsure:
    "vayada can't tell whether the draft was saved. The person should look in vayada's Inbox.",
};

/** A review's response draft (VAY-2527): published only when a person presses Submit response. */
const REVIEW_DRAFT_MESSAGE: Partial<Record<PendingActionState, string>> = {
  ...DRAFT_MESSAGE,
  done: "The response was saved as a draft for the review in vayada's Reviews, marked AI draft. A person reads it there and submits or discards it; nothing is published until they press Submit response. undo_change with this pendingActionId discards it while it waits.",
  changed:
    "Nothing was saved: a draft already waits for this review, or it has a response now. Read it again (review_get) before saving.",
  unsure:
    "vayada can't tell whether the draft was saved. The person should look in vayada's Reviews.",
};

/** Each draft action's own words (by action name); every "do" action has an entry. */
export const DRAFT_MESSAGES: Readonly<Record<string, Partial<Record<PendingActionState, string>>>> =
  {
    inbox_reply_draft_save: DRAFT_MESSAGE,
    review_reply_draft_save: REVIEW_DRAFT_MESSAGE,
  };

/**
 * VAY-2663: MCP changes run at once, so no page is offered any more. A change asked before (its
 * page offered by URL elicitation) can still be called back with the state it was offered with:
 * that call only reports how it stands.
 */
const RESUME_STATE =
  /^vayada-change:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

/**
 * The change a call back after its page was offered asks about, or null for a new ask. The echoed
 * state alone decides, whatever the AI app answered (opened, declined, or a shape it got wrong):
 * a call back never asks again.
 */
export function resumedChange(requestState: unknown): string | null {
  if (typeof requestState !== "string") return null;
  return RESUME_STATE.exec(requestState.toLowerCase())?.[1] ?? null;
}

/** The proposer's refusals as the MCP tools' error codes. */
const ERROR_CODE: Record<ProposeChangeError, ActionErrorCode> = {
  unknown_action: "invalid_input",
  invalid_input: "invalid_input",
  not_allowed: "not_allowed",
  not_found: "not_found",
  unavailable: "unavailable",
  limited: "rate_limited",
  outside_limits: "invalid_input",
  // VAY-2532: the AI leaves the details out and asks again.
  guest_text: "invalid_input",
  // VAY-2663: made in vayada for now; the AI app says so.
  after_guest_text: "not_allowed",
  // VAY-2663: the AI app names the amount back and calls again.
  confirm_amount: "invalid_input",
};

/**
 * VAY-2663: how a done change can be undone, for the AI app to tell the person: undo_change within
 * 7 days or the Undo button in vayada, or that it can't be undone in vayada.
 */
export function undoHint(operation: Pick<AiOperation, "action" | "actionVersion">): string {
  const days = Math.round(UNDO_WINDOW_MS / (24 * 60 * 60_000));
  return undoSpecOf(`${operation.action}@${operation.actionVersion}`)
    ? `To undo it, call undo_change with this pendingActionId within ${days} days, or a person can press Undo in vayada (Settings › AI changes).`
    : "It can't be undone in vayada; a person changes it there by hand if needed.";
}

/** The one-tap page of a change, in its hotel. */
export function answerUrl(pmsOrigin: string, operation: Pick<AiOperation, "id" | "propertyId">) {
  const url = new URL(`/ai/changes/${operation.id}`, pmsOrigin);
  url.searchParams.set("property", operation.propertyId);
  return url.toString();
}

export function changeAnswer(
  operation: AiOperation,
  pmsOrigin: string,
  now: Date,
  /** A done change's Undo by a person since (VAY-2642). */
  undo?: "undone" | "redone" | null,
  /** An undone price change's counts (VAY-2641). */
  undonePrices?: { restored: number; kept: number } | null,
): ChangeAnswer {
  const state = stateOf(operation, now);
  const waiting = state === "needs_answer";
  const undone = state === "done" && undo ? undo : null;
  const prices = undone === "undone" && undonePrices ? undonePrices : null;
  return {
    pendingActionId: operation.id,
    state,
    answerUrl: waiting ? answerUrl(pmsOrigin, operation) : null,
    answerBy: waiting ? operation.expiresAt : null,
    message: waiting
      ? `${MESSAGE.needs_answer} Link: ${answerUrl(pmsOrigin, operation)}`
      : prices && prices.kept > 0
        ? `Done, then undone: vayada made the change, and later it was undone (by a person in vayada or with undo_change). ` +
          `${prices.restored} of the ${prices.restored + prices.kept} ${pricesNoun(operation)} it ` +
          `set are back to how they were; ${undoKeptText(prices.kept)}. Ask again only if the person ` +
          `still wants it.`
        : undone
          ? UNDO_MESSAGE[undone]
          : ((operation.group === "do" && !operation.undoesOperationId
              ? DRAFT_MESSAGES[operation.action]?.[state]
              : undefined) ??
            (state === "done" && !operation.undoesOperationId
              ? `${MESSAGE.done} ${undoHint(operation)}`
              : MESSAGE[state])),
    ...(undone ? { undo: undone } : {}),
    ...(prices ? { prices } : {}),
  };
}

/** VAY-2663: what every MCP change tool adds to its description: it runs when called. */
export const MCP_RUNS_AT_ONCE =
  "Calling this tool makes the change at once in vayada, as the person you are connected as: " +
  "only call it when the person asked for this exact change. The answer says how it went and how " +
  "to undo it.";
/** VAY-2663: what a change that moves money adds: its amount is named back before it runs. */
export const MCP_CONFIRM_AMOUNT =
  "It involves money, so it runs in two calls: call it first without confirmAmount, and vayada " +
  "answers with the amount and changes nothing; tell the person, then call it again with the same " +
  'arguments and confirmAmount set to exactly that amount (e.g. "120.00 EUR"). It is made here ' +
  "only where the hotel account lets AI apps see payment amounts; otherwise in vayada.";
/** VAY-2728: what a change that sets a first price adds: the price is named back before it runs. */
export const MCP_CONFIRM_PRICE =
  "It sets a price, so it runs in two calls: call it first without confirmAmount, and vayada " +
  "answers with the price a night and changes nothing; tell the person, then call it again with " +
  'the same arguments and confirmAmount set to exactly that price (e.g. "120.00 EUR"). That ' +
  "second call is the person's confirmation of the price, including that it includes all " +
  "mandatory taxes and fees.";

/** Whether a change's tool takes confirmAmount: one that moves money or sets a first price. */
const namesAmount = (name: string): boolean => {
  const reach = reachOf(name);
  return reach.money === true || reach.price === true;
};

/** The description an MCP change tool is listed with (VAY-2663). */
export function mcpChangeDescription(action: Pick<ChangeAction, "description" | "name">): string {
  const reach = reachOf(action.name);
  const named = reach.money ? ` ${MCP_CONFIRM_AMOUNT}` : reach.price ? ` ${MCP_CONFIRM_PRICE}` : "";
  return `${action.description} ${MCP_RUNS_AT_ONCE}${named}`;
}

/** The input an MCP change tool is listed with: a money change's also takes confirmAmount. */
export function mcpChangeInput(action: Pick<ChangeAction, "input" | "name">): z.ZodType {
  if (!namesAmount(action.name)) return action.input;
  return (action.input as unknown as z.ZodObject).extend({
    confirmAmount: z
      .string()
      .max(40)
      .optional()
      .describe(
        'The amount vayada named for this change, exactly ("120.00 EUR"). Leave it out on the first call.',
      ),
  });
}

/**
 * Whether staff's switches let an AI app make this change for the account now: every change where
 * the changes switch is on; a setup-only change also where only MCP is (VAY-2725, decision 4). A
 * switch that can't be read counts as off.
 */
export async function mayRunChange(
  changes: Pick<McpChanges, "changesState" | "setupState">,
  organizationId: string,
  action: Pick<ChangeAction, "setupOnly">,
): Promise<boolean> {
  if ((await changes.changesState(organizationId)) === "on") return true;
  return action.setupOnly === true && (await changes.setupState?.(organizationId)) === "on";
}

/** The change actions to offer this connection's person on MCP: every right the route checks. */
export function mcpChangeActions(
  context: RequestContext,
  actions: readonly ChangeAction[] = CHANGE_ACTIONS,
): ChangeAction[] {
  if (surfaceOf(context) !== "mcp") return [];
  const held = new Set(context.membership.permissions);
  return actions.filter(
    (action) =>
      action.surfaces.includes("mcp") && changeNeeds(action).every((key) => held.has(key)),
  );
}

/**
 * Honest labels, so an AI app can ask its person before it calls a tool that changes something
 * (VAY-2663: the change runs as soon as it is called). One that only adds (a note, a block)
 * destroys nothing; calling again for the same change gets the same one back; a change that
 * reaches guests, the public, the channels or money reaches past vayada (mcpChangePolicy.ts).
 */
export function changeAnnotations(action: Pick<ChangeAction, "addsNew" | "draft" | "name">) {
  const reach = reachOf(action.name);
  return {
    readOnlyHint: false,
    // A draft destroys nothing either: it only waits for a person (VAY-2527).
    destructiveHint: action.addsNew !== true && action.draft !== true,
    // A retry within its window gets the same change back; a message, an email or money sent
    // again later is another one, so those don't claim it (VAY-2663).
    idempotentHint: reach.guests !== true && reach.money !== true && reach.price !== true,
    openWorldHint: reachesOutside(action.name),
  } as const;
}

export function createMcpChangeCalls(options: {
  changes: McpChanges;
  limits: Pick<AiCallLimits, "admit" | "slot">;
  log: AiActionLog;
  onLogFailure?: (error: unknown) => void;
  now?: () => Date;
}) {
  const now = options.now ?? (() => new Date());
  const admit = async (connection: CheckedConnection) => {
    const admission = await options.limits.admit({
      surface: "mcp",
      organizationId: connection.organizationId,
      userId: connection.userId,
      connectionId: connection.id,
    });
    return admission.ok ? null : ({ ok: false, error: admissionError(admission) } as const);
  };

  return {
    /** One change tool call: makes the change at once and answers with how it went (VAY-2663). */
    async ask(
      context: RequestContext,
      connection: CheckedConnection,
      action: ChangeAction,
      input: unknown,
      externalCallId: string | null,
    ): Promise<ActionResult> {
      const refused = await admit(connection);
      if (refused) return refused;
      if (!(await mayRunChange(options.changes, connection.organizationId, action))) {
        return {
          ok: false,
          error: {
            code: "switched_off",
            message: "AI changes are not available for this vayada account right now.",
          },
        };
      }
      // Reading the record's version holds a slot, as a read does.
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
      // A money change's amount comes beside its arguments, never in them (VAY-2663).
      const money = namesAmount(action.name);
      const { confirmAmount, ...args } =
        money && input && typeof input === "object" && !Array.isArray(input)
          ? (input as Record<string, unknown>)
          : { confirmAmount: undefined };
      let result: ProposeChangeResult;
      try {
        result = await options.changes.propose(context, {
          action: action.key,
          arguments: money ? args : input,
          client: connection.clientId,
          externalCallId,
          ...(money && typeof confirmAmount === "string" ? { confirmAmount } : {}),
          // A money change names its amount only where finance figures may go (VAY-2663).
          ...(money ? { guestData: connection.guestData ?? [] } : {}),
        });
      } finally {
        release();
      }
      if (!result.ok) {
        return {
          ok: false,
          error: { code: ERROR_CODE[result.error.code], message: result.error.message },
        };
      }
      const operation = await options.changes.find(result.pendingActionId);
      if (!operation) throw new Error("A recorded AI change is missing");
      return {
        ok: true,
        data: await withPublication(
          operation,
          changeAnswer(operation, options.changes.pmsOrigin, now()),
        ),
      };
    },

    /**
     * change_status: how one of this AI app's changes stands. Also a change tool's call that comes
     * back after its page was offered (`tool`): then only a change of that tool counts.
     */
    async status(
      connection: CheckedConnection,
      input: unknown,
      externalCallId: string | null,
      tool?: string,
    ): Promise<ActionResult> {
      const refused = await admit(connection);
      if (refused) return refused;
      const started = performance.now();
      const parsed = CHANGE_STATUS_INPUT.safeParse(input ?? {});
      const id = parsed.success ? parsed.data.pendingActionId.toLowerCase() : null;
      const operation = id ? await options.changes.find(id) : null;
      // Only this AI app's own changes, for its own person and account.
      const own =
        operation &&
        operation.surface === "mcp" &&
        operation.connectionId === connection.id &&
        operation.userId === connection.userId &&
        operation.organizationId === connection.organizationId &&
        (tool === undefined || operation.action === tool)
          ? operation
          : null;
      const outcome = !parsed.success ? "invalid" : own ? "ok" : "invalid";
      await options.log
        .record({
          organizationId: connection.organizationId,
          propertyId: own?.propertyId ?? null,
          userId: connection.userId,
          surface: "mcp",
          client: connection.clientId,
          connectionId: connection.id,
          conversationId: null,
          action: CHANGE_STATUS_TOOL,
          actionVersion: 1,
          group: "R0",
          arguments: own ? { pendingActionId: own.id } : undefined,
          argumentKinds: { pendingActionId: "id" },
          outcome,
          errorCode: outcome === "ok" ? null : parsed.success ? "not_found" : "invalid_input",
          latencyMs: performance.now() - started,
          requestId: `mcp-${randomUUID()}`,
          correlationId: own ? `op_${own.id}` : null,
          operationId: own?.id ?? null,
          externalCallId,
          model: null,
        })
        .catch((error: unknown) => options.onLogFailure?.(error));
      if (!parsed.success) {
        return {
          ok: false,
          error: { code: "invalid_input", message: "Send the pendingActionId a change tool gave." },
        };
      }
      if (!own) {
        return {
          ok: false,
          error: { code: "not_found", message: "This AI app asked for no change with this id." },
        };
      }
      // VAY-2642: a done change undone since (its newest done undo), or undone and made
      // again (that undo's own done undo, the Redo).
      let undo: "undone" | "redone" | null = null;
      let undonePrices: { restored: number; kept: number } | null = null;
      if (own.status === "done" && options.changes.undo) {
        const undos = options.changes.undo.store;
        const latest = await undos.findUndo(own.id);
        if (latest?.status === "done") {
          undo = (await undos.findUndo(latest.id))?.status === "done" ? "redone" : "undone";
          undonePrices = undoneCounts(latest);
        }
      }
      return {
        ok: true,
        data: await withPublication(
          own,
          changeAnswer(own, options.changes.pmsOrigin, now(), undo, undonePrices),
        ),
      };
    },
  };

  /**
   * VAY-2532 F: a publish is done once vayada took it; the page is live only once its publication
   * succeeded. Every answer about a done publish (change_status, or a change tool's call that joins
   * it) says which.
   */
  async function withPublication(
    operation: AiOperation,
    answer: ChangeAnswer,
  ): Promise<ChangeAnswer> {
    if (operation.action !== PUBLISH_ACTION || answer.state !== "done") return answer;
    const publicationId = (operation.result as { operationId?: unknown } | null)?.operationId;
    const lookUp = options.changes?.publication;
    const ran =
      typeof publicationId === "string" && lookUp
        ? await lookUp(operation, publicationId).catch(() => null)
        : null;
    const publication: PublicationState =
      ran?.status === "succeeded"
        ? { state: "live", at: ran.completedAt, reason: null }
        : ran?.status === "failed"
          ? {
              state: "failed",
              at: ran.completedAt,
              reason: PUBLICATION_FAILURES[ran.failureCode ?? ""] ?? "vayada couldn't publish it",
            }
          : ran?.status === "pending"
            ? { state: "publishing", at: null, reason: null }
            : { state: "unconfirmed", at: null, reason: null };
    return { ...answer, message: publicationMessage(publication), publication };
  }
}
