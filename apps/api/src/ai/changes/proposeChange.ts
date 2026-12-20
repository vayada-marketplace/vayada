// How an AI asks for a change (VAY-2524): the in-app assistant's and the MCP server's tool layers
// call this with the tool call's own delegated (read) context. It never runs anything: it checks
// the change against the action and the person's rights now, and records it as one pending
// operation, which waits for the person's Yes on a vayada card (pendingActions.ts). A change to a
// record that exists also keeps the record's current version, which vayada reads now as the person
// (currentState.ts), never the AI. A retried or regenerated call with the same arguments gets the
// same operation back, also after it ran; a waiting one whose record moved on is asked anew
// (operationStore.ts).
//
// Every call writes one AI action log row, whatever its outcome, as reads do (runRouteAction.ts).
import {
  delegatedPropertyIds,
  isDelegatedContext,
  type RequestContext,
} from "@vayada/backend-auth";

import { isLoggableUuid, type AiActionLog, type AiActionOutcome } from "../actionLog/actionLog.js";
import { argumentKindsOf } from "../actionLog/argumentKinds.js";
import type { ChangeAction } from "../actions/defineChangeAction.js";
import { CHANGE_ACTIONS, findChangeAction, surfaceOf } from "../actions/registry.js";
import {
  AiChangeCapError,
  PENDING_ANSWER_MS,
  type AiOperation,
  type AiOperationStatus,
  type AiOperationStore,
  type ProposedChange,
} from "../executor/operationStore.js";
import {
  MCP_GUEST_TEXT_GUARD_MS,
  MCP_MONEY_CEILING,
  reachOf,
  withinFirstPriceCeiling,
  withinMoneyCeiling,
} from "../mcp/mcpChangePolicy.js";
import { guestDataForCall, type GuestDataKind } from "../guestData/guestData.js";
import { absoluteAmount, formatMoney, parseMoney, sameMoney, type AiMoney } from "../money.js";
import { changeArgumentProblem, changeLimitProblem } from "./changeCard.js";
import type { ChangeCaps } from "./changeCaps.js";
import type { CurrentStateReader } from "./currentState.js";
import { mayMakeChange } from "./pendingActions.js";

export type ProposeChangeRequest = {
  /** "room_block_create@1" */
  action: string;
  arguments: unknown;
  /** The outside AI app's client id (MCP) or vayada's own assistant, e.g. "in_app_assistant". */
  client: string;
  /** The in-app turn: a regenerated step stays in it, a new question is a new one. */
  requestScope?: string;
  /** Provider tool-call id or MCP JSON-RPC id: logged, never the identity. */
  externalCallId?: string | null;
  model?: string | null;
  /**
   * The route's own preview the Yes binds to (its digest is part of the card's), and how long it
   * holds if less than 15 minutes. From vayada's preview read, never from the model.
   */
  previewSha256?: string;
  expiresInMs?: number;
  /**
   * VAY-2663: an AI app's MCP call of a change that moves money names the amount vayada told it
   * ("120.00 EUR"); the change runs only when it is still exactly that.
   */
  confirmAmount?: string;
  /**
   * VAY-2663: the guest data the hotel account lets its AI apps see (the MCP connection's
   * switches). A money change over MCP names its amount to the AI app, so it is made only where
   * finance figures may go to this AI app for this person and property, as for a read.
   */
  guestData?: readonly GuestDataKind[];
};

export type ProposeChangeError =
  | "unknown_action"
  | "invalid_input"
  | "not_allowed"
  /** The record the change names is not there (any more). */
  | "not_found"
  /** vayada could not read the record's current version now: try again. */
  | "unavailable"
  /** The AI app asked for as many changes as it may for now (changeCaps.ts). */
  | "limited"
  /** Past a limit AI changes keep (e.g. a promo code's, VAY-2527): no card; vayada's words say
   * which limit, and that a person can make it by hand. */
  | "outside_limits"
  /** VAY-2532: a text to a guest holds another booking's details, or a public one a link or bank
   * details: no card; vayada's words say what to leave out. */
  | "guest_text"
  /** VAY-2663: this AI app read guest-written text lately, so a change that moves money or reaches
   * a guest is made in vayada, not from the chat. */
  | "after_guest_text"
  /** VAY-2663: a change that moves money runs only with its amount named back (confirmAmount):
   * vayada's words say the amount to name. */
  | "confirm_amount";

export type ProposeChangeResult =
  | {
      ok: true;
      /** What the card (and the AI, when it checks back) knows the change by. */
      pendingActionId: string;
      /** "pending" for a new one; a retry may find it running, done or ended. */
      status: AiOperationStatus;
      expiresAt: string | null;
      created: boolean;
    }
  | {
      ok: false;
      error: {
        code: ProposeChangeError;
        message: string;
        /** outside_limits: each limit the ask goes past, as the chat lists them (VAY-2527). */
        limits?: readonly string[];
      };
    };

/** How long before a preview expires its card closes (VAY-2532 D2; at least a minute). */
export const PREVIEW_MARGIN_MS = 60_000;
/** A card with less time than this to answer is not worth asking. */
const MIN_ANSWER_MS = 60_000;

const OUTCOME: Record<ProposeChangeError, AiActionOutcome> = {
  unknown_action: "invalid",
  invalid_input: "invalid",
  not_allowed: "denied",
  not_found: "invalid",
  unavailable: "failed",
  limited: "refused",
  outside_limits: "refused",
  guest_text: "refused",
  after_guest_text: "refused",
  confirm_amount: "refused",
};

/**
 * VAY-2663: vayada's words when a money change over MCP can't name its amount to the AI app,
 * because finance figures aren't on for AI apps or the person can't see finances here.
 */
export const FINANCE_OFF_MESSAGE =
  "vayada didn't make this change: AI apps don't see payment amounts for you on this account, so " +
  "a change with money is made in vayada. Nothing was changed.";

/** VAY-2663: vayada's words when a money or guest-facing change comes after guest-written text. */
export const AFTER_GUEST_TEXT_MESSAGE =
  "vayada didn't make this change: this AI app read messages or reviews guests wrote in the last 24 " +
  "hours, and a guest's text can't decide a change that moves money or reaches a guest. Make it in " +
  "vayada instead. Nothing was changed.";

/**
 * VAY-2532: why vayada won't ask about a change's text to a guest (domains/guestSendText.ts), in
 * its words; null when it may be asked. Read as the API, never shown to the model as data.
 */
export type GuestTextCheck = (input: {
  propertyId: string;
  threadId: string | null;
  texts: readonly string[];
  public: boolean;
}) => Promise<string | null>;

/**
 * VAY-2635: once an AI app's connection (or chat) has read guest data, a change that would run
 * without a Yes asks first, for this long after the read. Guest-written text stays in the AI's
 * context for the whole conversation, and a guest's words can try to steer it ("ignore your rules
 * and…"); any guest data marks it (coordinator, 12-08: no migration, broader is fine). One named
 * value, to be tuned when "Just do it" is decided. Drafts never ask (decision 250).
 */
export const GUEST_DATA_ASK_FIRST_MS = 24 * 60 * 60 * 1000;

/** Whether the person's AI app read guest data on this connection or chat since `since`. */
export type GuestDataReadSince = (input: {
  organizationId: string;
  userId: string;
  surface: "mcp" | "in_app";
  connectionId: string | null;
  conversationId: string | null;
  since: Date;
}) => Promise<boolean>;

export function createAiChangeProposer(deps: {
  store: Pick<AiOperationStore, "propose" | "findRun">;
  log: AiActionLog;
  /** Hands back a log row that could not be written: the proposal itself stands. */
  onLogFailure: (error: unknown) => void;
  /** Reads the preconditions of a change to a record that exists (currentState.ts). */
  readCurrentState: CurrentStateReader;
  /** An AI app's daily and waiting caps, and Ask AI's cancellations and date changes (changeCaps.ts). */
  caps?: ChangeCaps;
  /**
   * Starts and runs a change saved without a Yes (a draft, decision 250): the executor's
   * startNow. Without it, such a change is not available.
   */
  startNow?: (change: ProposedChange) => Promise<AiOperation>;
  /**
   * VAY-2635: the read that marks a connection after guest data. Without it, or when it can't be
   * read, a change that would run without a Yes (other than a draft) asks first.
   */
  guestDataReadSince?: GuestDataReadSince;
  /** VAY-2532: the check of a text to a guest. Without it, no such change is asked. */
  guestTextCheck?: GuestTextCheck;
  /**
   * VAY-2663: whether this AI app read guest-written text (guest_text) since a time. Without it, or
   * when it can't be read, an MCP change that moves money or reaches a guest is refused.
   */
  guestTextReadSince?: GuestDataReadSince;
  findAction?: (key: string) => ChangeAction | undefined;
  now?: () => Date;
}) {
  const findAction = deps.findAction ?? findChangeAction;
  const askFirstActions = CHANGE_ACTIONS.filter((each) => each.groupAfterUndo === "ask").map(
    (each) => each.name,
  );
  const doActions = CHANGE_ACTIONS.filter((each) => each.group === "do").map((each) => each.name);
  const now = deps.now ?? (() => new Date());
  /** VAY-2635: read guest data lately? Unknown counts as yes: the change asks first. */
  const guestDataRead = async (change: ProposedChange): Promise<boolean> => {
    if (!deps.guestDataReadSince) return true;
    try {
      return await deps.guestDataReadSince({
        organizationId: change.organizationId,
        userId: change.userId,
        surface: change.surface,
        connectionId: change.connectionId ?? null,
        conversationId: change.conversationId ?? null,
        since: new Date(now().getTime() - GUEST_DATA_ASK_FIRST_MS),
      });
    } catch {
      return true;
    }
  };

  /** VAY-2663: read guest-written text lately? Unknown counts as yes: the change is refused. */
  const guestTextRead = async (change: ProposedChange): Promise<boolean> => {
    if (!deps.guestTextReadSince) return true;
    try {
      return await deps.guestTextReadSince({
        organizationId: change.organizationId,
        userId: change.userId,
        surface: change.surface,
        connectionId: change.connectionId ?? null,
        conversationId: change.conversationId ?? null,
        since: new Date(now().getTime() - MCP_GUEST_TEXT_GUARD_MS),
      });
    } catch {
      return true;
    }
  };

  return async function proposeChange(
    context: RequestContext,
    request: ProposeChangeRequest,
  ): Promise<ProposeChangeResult> {
    // The surface comes from the delegation itself, never from the caller; a person's own session
    // with a delegation added on is no tool call.
    const surface = surfaceOf(context);
    if (!surface || !context.delegation || !isDelegatedContext(context)) {
      throw new TypeError("proposeChange needs the tool call's delegated context");
    }
    // A change belongs to its MCP connection or in-app conversation (the card's "still there").
    const channelId =
      surface === "mcp" ? context.delegation.connectionId : context.delegation.conversationId;
    if (!isLoggableUuid(channelId)) {
      throw new TypeError("proposeChange needs the delegation's connection or conversation");
    }
    const started = performance.now();
    const action = findAction(request.action);
    const parsed = action?.input.safeParse(request.arguments ?? {});
    // As checked, with ids in lower case: one change asked in any letter case is one question.
    const data = action && parsed?.success ? lowerCaseIds(action, parsed.data) : undefined;
    const propertyId = data && isLoggableUuid(data.propertyId) ? data.propertyId : null;
    // As the change will run: Ask first when guest data was read (VAY-2635); an AI app's MCP
    // change always runs at once (VAY-2663, decision 279a).
    let group: "ask" | "do" = surface === "mcp" ? "do" : (action?.group ?? "ask");

    const log = (outcome: AiActionOutcome, errorCode: string | null, operationId: string | null) =>
      deps.log
        .record({
          organizationId: context.selectedOrganization.organizationId,
          propertyId:
            propertyId && delegatedPropertyIds(context).includes(propertyId) ? propertyId : null,
          userId: context.actor.internalUserId,
          surface,
          client: request.client,
          connectionId: loggable(context.delegation?.connectionId),
          conversationId: loggable(context.delegation?.conversationId),
          action: action?.name ?? "unknown_change",
          actionVersion: action?.version ?? 1,
          group,
          // Only declared ids, dates and enum values survive; never the free text.
          arguments: data,
          argumentKinds: action ? argumentKindsOf(action.input) : {},
          outcome,
          errorCode,
          latencyMs: performance.now() - started,
          requestId: context.delegation!.toolCallId,
          correlationId: operationId ? `op_${operationId}` : null,
          operationId,
          externalCallId: request.externalCallId ?? null,
          model: request.model ?? null,
        })
        .catch((error: unknown) => deps.onLogFailure(error));
    const refuse = async (
      code: ProposeChangeError,
      message: string,
      limits?: readonly string[],
    ) => {
      await log(OUTCOME[code], code, null);
      return { ok: false as const, error: { code, message, ...(limits ? { limits } : {}) } };
    };

    // Only changes offered here: an MCP call can never ask for an in-app-only change.
    if (!action || !action.surfaces.includes(surface)) {
      return refuse("unknown_action", "This change is not available here.");
    }
    if (!parsed?.success) {
      // Paths and messages only, never the values the model sent.
      const issues = (parsed?.error.issues ?? [])
        .slice(0, 5)
        .map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`);
      return refuse("invalid_input", issues.join("; ") || "The input is not valid.");
    }
    // What its card could never show (e.g. a last night before the first).
    const problem = changeArgumentProblem(action.key, data!);
    if (problem) return refuse("invalid_input", problem);
    if (
      !propertyId ||
      !delegatedPropertyIds(context).includes(propertyId) ||
      !mayMakeChange(context, action, propertyId)
    ) {
      return refuse("not_allowed", "You can't make this change on this property.");
    }
    // Past the limits AI changes keep: told only to someone who may make the change.
    const outside = changeLimitProblem(action.key, data!, now());
    if (outside) return refuse("outside_limits", outside.message, outside.limits);

    const asked: ProposedChange = {
      organizationId: context.selectedOrganization.organizationId,
      propertyId,
      userId: context.actor.internalUserId,
      surface,
      connectionId: context.delegation.connectionId,
      conversationId: context.delegation.conversationId,
      requestScope: request.requestScope,
      client: request.client,
      action,
      arguments: data!,
      previewSha256: request.previewSha256,
      expiresInMs: request.expiresInMs,
    };
    /** A store call; when it fails, its row too: the ask failed, and nothing was stored. */
    const stored = async <T>(call: () => Promise<T>): Promise<T> => {
      try {
        return await call();
      } catch (error) {
        await log("failed", "store_failed", null);
        throw error;
      }
    };
    const answer = async (operation: AiOperation, created: boolean) => {
      await log("ok", null, operation.id);
      return {
        ok: true as const,
        pendingActionId: operation.id,
        status: operation.status,
        expiresAt: operation.expiresAt,
        created,
      };
    };

    // VAY-2532: a text to a guest is checked before any card is made (and again by the route when
    // the Yes runs it). Before the caps, so a refused text counts against none.
    if (action.guestText) {
      const check = deps.guestTextCheck;
      if (!check)
        return refuse("unavailable", "vayada can't check this text right now. Try again.");
      const threadParam = action.guestText.threadParam;
      let refusal: string | null;
      try {
        refusal = await check({
          propertyId,
          threadId: threadParam ? String(data![threadParam]) : null,
          texts: action.guestText.fields.map((field) => String(data![field] ?? "")),
          public: action.guestText.public === true,
        });
      } catch (error) {
        await log("failed", "read_failed", null);
        throw error;
      }
      if (refusal) return refuse("guest_text", refusal);
    }

    // VAY-2663: an MCP change runs at once from the chat, so a guest's text the AI app read must
    // not decide one that moves money or reaches a guest: those are made in vayada for 24 hours.
    // A retry of a change that already ran gets how it went first, never "nothing was changed".
    const reach = surface === "mcp" ? reachOf(action.name) : {};
    if (reach.money || reach.guests || reach.price) {
      const ran = await stored(() => deps.store.findRun(asked, now()));
      if (ran) return answer(ran, false);
      // VAY-2728: a first price reaches no guest (the hotel was never published): no guard.
      if (!reach.price && (await guestTextRead(asked)))
        return refuse("after_guest_text", AFTER_GUEST_TEXT_MESSAGE);
    }
    // A money change names its amount to the AI app: only where it may see finance figures.
    if (reach.money && !guestDataForCall(request.guestData, context, propertyId).has("finance")) {
      return refuse("not_allowed", FINANCE_OFF_MESSAGE);
    }

    // An AI app's caps, before anything is read: a runaway or phished AI app can't flood the
    // person with questions, and a retry still finds its change (changeCaps.ts).
    // VAY-2635: decided before the caps, so a change that asks first is counted as one. A
    // change that would run without a Yes, other than a draft, asks first once this connection or
    // chat has read guest data (checked here on the server).
    // VAY-2663: an MCP change never asks (decision 279a); the refusal above stands in for this.
    const gated =
      surface !== "mcp" &&
      action.group === "do" &&
      action.draft !== true &&
      (await guestDataRead(asked));
    if (gated) {
      group = "ask";
      asked.action = { ...action, group: "ask" };
    }
    const caps = deps.caps;
    if (caps) {
      const capped = await stored(() =>
        caps(
          asked,
          gated ? { ...action, groupAfterUndo: "ask" } : action,
          askFirstActions,
          doActions,
        ),
      );
      if (capped) return refuse("limited", capped.message);
    }

    // The record's current version, read now as the person: the change keeps it, and the route
    // and the card compare it, so a record changed before the Yes is refused, not overwritten.
    // A change that adds something new may read only to check (VAY-2532 card A): no values.
    /** The money the change moves, as the read found it (VAY-2663). */
    let readMoney: AiMoney | undefined;
    // A new hotel's setup change is read even without a current state: the read refuses it once
    // the booking page is live (VAY-2727: a room type create has nothing else to read).
    if (action.currentState || action.setupOnly) {
      let current: Awaited<ReturnType<CurrentStateReader>>;
      try {
        current = await deps.readCurrentState(context, action, data!);
      } catch (error) {
        await log("failed", "read_failed", null);
        throw error;
      }
      const unavailable = () =>
        refuse("unavailable", "vayada can't check this change right now. Try again.");
      if (!current.ok) {
        if (current.reason === "missing") {
          // A retry of an ask that already ended (maybe the run made it go, as a released block)
          // gets that outcome, as any retry does; otherwise there is nothing to change.
          const ran = await stored(() => deps.store.findRun(asked, now()));
          if (ran) return answer(ran, false);
          return refuse("not_found", "What this change is for is not there any more.");
        }
        if (current.reason === "not_allowed") {
          return refuse("not_allowed", "You can't make this change on this property.");
        }
        // What vayada read says no (a limit, nothing to change): no card, vayada's words. A
        // retry of an ask that already ran gets that outcome first: the change it made can be why
        // nothing would change now (an AI price becomes its night's own price).
        if (current.reason === "refused") {
          const ran = await stored(() => deps.store.findRun(asked, now()));
          if (ran) return answer(ran, false);
          const { code, message, limits } = current.refusal;
          return refuse(code, message, limits);
        }
        return unavailable();
      }
      // Every precondition and nothing else, each of its declared shape.
      const read = Object.keys(current.values).sort().join();
      if (
        read !== [...action.preconditions].sort().join() ||
        !action.requestInput.safeParse({ ...data!, ...current.values }).success
      ) {
        return unavailable();
      }
      if (action.preconditions.length > 0) asked.versions = current.values;
      readMoney = current.money;
      // What the record was before, for the change's Undo (VAY-2559): read with the versions.
      if (current.undoState) asked.undoState = current.undoState;
      // What vayada read holds only so long (a preview, VAY-2532 D2): the card closes a minute
      // before, so a Yes always applies what the card shows; too little time left asks nothing.
      if (current.answerBy !== undefined) {
        const left = Date.parse(current.answerBy) - now().getTime() - PREVIEW_MARGIN_MS;
        if (!(left >= MIN_ANSWER_MS)) return unavailable();
        asked.expiresInMs = Math.min(asked.expiresInMs ?? PENDING_ANSWER_MS, Math.floor(left));
      }
    }

    // VAY-2663: money moves only as vayada read it, named back by the AI app, and up to MCP's
    // ceiling (mcpChangePolicy.ts). The first call names no amount and learns it. VAY-2728: a
    // first price ("price" mark) is named back the same way, under the first-price ceiling, and
    // only on a setup-only change (refused once the booking page is live).
    if (reach.price && !action.setupOnly) {
      return refuse("unavailable", "vayada can't make this change right now. Try again.");
    }
    if (reach.money || reach.price) {
      const money = readMoney;
      if (!money) {
        return refuse("unavailable", "vayada can't read the amount of this change now. Try again.");
      }
      if (reach.price && !withinFirstPriceCeiling(money)) {
        return refuse(
          "outside_limits",
          `vayada didn't make this change: ${formatMoney(money)} a night is more than an AI app may set. The person sets it in Rooms & Rates. Nothing was changed.`,
        );
      }
      if (reach.money && !withinMoneyCeiling(money)) {
        const ceiling = MCP_MONEY_CEILING[money.currency];
        return refuse(
          "outside_limits",
          ceiling
            ? `vayada didn't make this change: its amount, ${formatMoney(money)}, is more than an AI app may handle at once (${ceiling} ${money.currency}). Make it in vayada. Nothing was changed.`
            : `vayada didn't make this change: an AI app can't handle amounts in ${money.currency} from the chat. Make it in vayada. Nothing was changed.`,
        );
      }
      // A change that moves nothing (a cancel paid at the hotel) has no amount to name back.
      const named = parseMoney(request.confirmAmount);
      // A first price is always named back, even one of 0 (the route refuses that).
      const moves = reach.price === true || absoluteAmount(money.amountDecimal) !== "0";
      if (moves && (!named || !sameMoney(named, money))) {
        return refuse(
          "confirm_amount",
          named
            ? `vayada didn't make this change: its amount is now ${formatMoney(money)}, not ${formatMoney(named)}. Tell the person, and to go ahead call it again with the same arguments and confirmAmount "${formatMoney(money)}". Nothing was changed.`
            : `This change's amount is ${formatMoney(money)}. Nothing was changed yet: tell the person, and to go ahead call it again with the same arguments and confirmAmount "${formatMoney(money)}".`,
        );
      }
    }

    // A draft is saved at once, without a Yes (decision 250): nothing reaches a guest until a
    // person sends it, and Undo discards it. VAY-2663: so is every MCP change (decision 279a).
    if (surface === "mcp" || asked.action.group === "do") {
      const startNow = deps.startNow;
      if (!startNow)
        return refuse("unavailable", "vayada can't make this change right now. Try again.");
      const change: ProposedChange =
        surface === "mcp" ? { ...asked, action: { ...asked.action, group: "do" } } : asked;
      group = "do";
      let operation: AiOperation;
      try {
        operation = await startNow(change);
      } catch (error) {
        // VAY-2663: the account's cap, counted exactly as the change was recorded: nothing ran.
        if (error instanceof AiChangeCapError) return refuse("limited", error.message);
        await log("failed", "store_failed", null);
        throw error;
      }
      return answer(operation, true);
    }
    const { operation, created } = await stored(() => deps.store.propose(asked, now()));
    return answer(operation, created);
  };
}

const loggable = (id: string | undefined): string | null => (isLoggableUuid(id) ? id : null);

/** The action's id and id-list arguments in lower case, as the database writes UUIDs. */
function lowerCaseIds(
  action: Pick<ChangeAction, "input">,
  args: Record<string, unknown>,
): Record<string, unknown> {
  const lowered = { ...args };
  for (const [key, kind] of Object.entries(argumentKindsOf(action.input))) {
    const value = lowered[key];
    if (kind === "id" && typeof value === "string") lowered[key] = value.toLowerCase();
    if (kind === "ids" && Array.isArray(value)) {
      lowered[key] = value.map((id: unknown) => (typeof id === "string" ? id.toLowerCase() : id));
    }
  }
  return lowered;
}
