// Undo of a done AI change (VAY-2559; plan 3.6):
//
//   GET  /api/ai/pending-actions/:id/undo   whether the change can be undone now, and until when
//   POST /api/ai/pending-actions/:id/undo   undo it now (empty body; or {"chargesStatement": true}
//                                           when its view asks for the charges statement)
//   POST /api/ai/pending-actions/:id/redo   undo its Undo now (empty body): Redo, once
//
// The person the AI asked and the account's owner (decision 254, 3B), in a vayada app, with their
// own signed-in session, never an AI; staff signed in as them may look, not undo. An owner's Undo
// runs with the owner's own rights.
// Not tied to AI being on or the chat or connection still being there: switching AI off never
// stops anyone from undoing what it did. The undo runs at once through the one executor, as the
// person, and the route it calls refuses it if a person changed the record since (undoPlan.ts).
// The model never reaches these routes: /api/ai/* is on the never-list (neverList.ts).
import { requireAuthContext, type RequestContext } from "@vayada/backend-auth";
import type { HttpErrorEnvelope } from "@vayada/backend-http";
import type { FastifyInstance, FastifyPluginOptions, FastifyReply, FastifyRequest } from "fastify";

import type { ChangeAction } from "../actions/defineChangeAction.js";
import { findChangeAction } from "../actions/registry.js";
import { mayMakeChange, stateOf } from "../changes/pendingActions.js";
import type { AiOperation, AiOperationStore, ProposedUndo } from "../executor/operationStore.js";
import { undoPlan } from "./undoPlan.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/**
 * Refusals of an undo that mean a person changed it since or it is gone, beyond the version
 * conflicts every change shares: the old room taken, the block or note removed, the booking moved
 * on, a room now with bookings or blocks.
 */
const GONE_OR_TAKEN_SINCE =
  /^(room_unavailable|room_block_not_found|note_not_found|invalid_status_transition|physical_room_protected)$/;

export type UndoState =
  /** Undo works now. */
  | "available"
  | "running"
  | "undone"
  /** The last Undo changed nothing: a person changed it since, and it stays as they left it. */
  | "changed"
  /** The last Undo changed nothing (refused or failed). */
  | "failed"
  /** vayada tried several times and can't tell whether it was undone. */
  | "unsure"
  /** 7 days, or its nights, have passed. */
  | "too_late";

export type UndoView = {
  state: UndoState;
  /** Undo can be pressed until then; null while it can't. */
  until: string | null;
  undoneAt: string | null;
  /**
   * Once undone: its Redo, the Undo of that undo, in the same words ("undone": redone); null when
   * it has none. Only on an undone change's view from the routes.
   */
  redo?: UndoView | null;
  /** A bulk price change (VAY-2641): what it set, for the app's words about its Undo. */
  what?: PricesWhat;
  /**
   * An undone price change (VAY-2641): how many prices and minimum stays it put back, how many
   * stayed as someone set them since, and the first of those.
   */
  prices?: {
    restored: number;
    kept: number;
    /** The first 50 kept, with what each is now: its price (minor units) or minimum stay. */
    keptCells: {
      roomTypeId: string;
      offerId: string;
      date: string;
      kind: "price" | "min_stay";
      nowMinor?: string;
      nowNights?: number;
    }[];
    /** The prices' currency, and its minor units per unit as 10^scale. */
    currency?: string;
    scale?: number;
  };
  /**
   * Undo puts back prices that need the person's charges statement (VAY-2641, decision 273): the
   * app shows "By undoing, you confirm these prices include all mandatory taxes and fees" under
   * Undo, and the press sends it. Only while Undo can be pressed.
   */
  chargesStatement?: true;
};

/** What an undo of prices reports (prices_change_undo@1's answer), or nothing. */
export function pricesOutcome(result: unknown): UndoView["prices"] | undefined {
  const value = result as {
    restored?: unknown;
    kept?: unknown;
    keptCells?: unknown;
    currency?: unknown;
    scale?: unknown;
  } | null;
  if (
    !value ||
    typeof value.restored !== "number" ||
    typeof value.kept !== "number" ||
    !Array.isArray(value.keptCells)
  )
    return undefined;
  return {
    restored: value.restored,
    kept: value.kept,
    keptCells: value.keptCells as NonNullable<UndoView["prices"]>["keptCells"],
    ...(typeof value.currency === "string" && typeof value.scale === "number"
      ? { currency: value.currency, scale: value.scale }
      : {}),
  };
}

/**
 * For an AI app (VAY-2641): how many of a price change's prices (and minimum stays) its done undo
 * put back, and how many stayed as a person set them since; null for any other undo. Counts only.
 */
export function undoneCounts(
  undo: AiOperation | null | undefined,
): { restored: number; kept: number } | null {
  const prices = undo?.status === "done" ? pricesOutcome(undo.result) : undefined;
  return prices ? { restored: prices.restored, kept: prices.kept } : null;
}

export type PricesWhat = "prices" | "min_stays" | "prices_and_min_stays";

/** What a bulk price change set (VAY-2641): prices, minimum stays or both; nothing for others. */
export function pricesWhat(change: Pick<AiOperation, "action" | "arguments">): PricesWhat | null {
  if (change.action !== "prices_change") return null;
  const args = (change.arguments ?? {}) as Record<string, unknown>;
  // Stored changes keep counts; older ones kept every price and minimum stay.
  const count = (counted: unknown, listed: unknown, otherwise: number) =>
    typeof counted === "number" ? counted : Array.isArray(listed) ? listed.length : otherwise;
  const prices = count(args.priceCount, args.prices, 1);
  const stays = count(args.minStayCount, args.minStay, 0);
  return prices === 0 ? "min_stays" : stays > 0 ? "prices_and_min_stays" : "prices";
}

/** What a price change set, in words: its prices, and its minimum stays when it set those too. */
export function pricesNoun(change: Pick<AiOperation, "arguments">): string {
  return (change.arguments as { minStayNights?: unknown } | null)?.minStayNights === undefined
    ? "prices"
    : "prices and minimum stays";
}

/** What the routes answer: the change and its Undo (null: it has none). */
export type UndoAnswer = { id: string; undo: UndoView | null };

/**
 * A change's Undo, from its newest undo (if any) and what Undo would run now. With `redo` (the
 * newest undo of that undo, if any), an undone change's view also says how its Redo stands. For
 * an undo itself (`undid`: the change it undid), its Redo alone.
 */
export function undoView(
  change: AiOperation,
  latestUndo: AiOperation | null,
  now: Date,
  findAction?: (key: string) => ChangeAction | undefined,
  options: {
    redo?: AiOperation | null;
    undid?: AiOperation;
    /** The hotel's time zone: nights count on its calendar. */
    timeZone?: string | null;
  } = {},
): UndoView | null {
  if (change.status !== "done" || (change.undoesOperationId && !options.undid)) return null;
  const what = pricesWhat(change);
  const about = what ? { what } : {};
  if (latestUndo?.status === "running")
    return { state: "running", until: null, undoneAt: null, ...about };
  if (latestUndo?.status === "done") {
    const prices = pricesOutcome(latestUndo.result);
    return {
      state: "undone",
      until: null,
      undoneAt: latestUndo.finishedAt,
      ...about,
      ...(prices ? { prices } : {}),
      ...(options.redo !== undefined
        ? {
            redo: undoView(latestUndo, options.redo, now, findAction, {
              undid: change,
              timeZone: options.timeZone ?? null,
            }),
          }
        : {}),
    };
  }
  const plan = undoPlan(change, now, findAction, options.undid, options.timeZone);
  if (!plan.ok && plan.reason === "not_undoable") return null;
  // A failed undo changed nothing: it can be pressed again (a changed record refuses it again).
  const last = latestUndo ? stateOf(latestUndo, now) : null;
  const refusedAs = latestUndo?.status === "failed" ? latestUndo.errorCode : null;
  const state: UndoState =
    !plan.ok || refusedAs === "stay_ended"
      ? "too_late"
      : last === "changed" || (refusedAs !== null && GONE_OR_TAKEN_SINCE.test(refusedAs))
        ? "changed"
        : last === "unsure"
          ? "unsure"
          : last
            ? "failed"
            : "available";
  // After an unsure undo, never a second one: the first may have gone through (VAY-2559 review).
  const until = plan.ok && state !== "unsure" && state !== "too_late" ? plan.until : null;
  return {
    state,
    until,
    undoneAt: null,
    ...about,
    ...(until && plan.ok && plan.arguments.chargesStatement === true
      ? { chargesStatement: true as const }
      : {}),
  };
}

/** An undo (or Redo) vayada tried several times and can't tell went through. */
export const isUnsureUndo = (undo: AiOperation | null) =>
  undo?.status === "failed" && undo.errorCode === "gave_up";

export type UndoRouteOptions = {
  store: Pick<AiOperationStore, "find" | "findUndo"> &
    Partial<Pick<AiOperationStore, "propertyTimeZone">>;
  /** The one executor's undo (executor.ts): one winner runs it; others get that undo. */
  startUndo(undo: ProposedUndo): Promise<AiOperation>;
  /** The vayada apps' origins (AUTH_ALLOWED_ORIGINS). */
  allowedOrigins: readonly string[];
  findAction?: (key: string) => ChangeAction | undefined;
  now?: () => Date;
};

type Params = { id: string };
type Refusal = { statusCode: 403 | 404 | 409 | 422 | 503; code: string; message: string };

function sendError(reply: FastifyReply, refusal: Refusal, answer?: UndoAnswer): FastifyReply {
  const body: HttpErrorEnvelope & { undo?: UndoView | null } = {
    statusCode: refusal.statusCode,
    code: refusal.code,
    category:
      refusal.statusCode === 403
        ? "authorization"
        : refusal.statusCode === 404
          ? "not_found"
          : refusal.statusCode === 422
            ? "validation"
            : refusal.statusCode === 409
              ? "conflict"
              : "dependency",
    message: refusal.message,
    ...(answer ? { undo: answer.undo } : {}),
  };
  return reply.status(refusal.statusCode).send(body);
}

export async function registerUndoRoutes(
  app: FastifyInstance,
  options: FastifyPluginOptions & UndoRouteOptions,
): Promise<void> {
  const now = options.now ?? (() => new Date());
  const findAction = options.findAction ?? findChangeAction;
  /** Anything unexpected: no detail leaves (store or executor errors name tables and states). */
  const unavailable = (request: FastifyRequest, reply: FastifyReply, error: unknown) => {
    request.log.error({ err: error }, "AI change undo failed");
    return sendError(reply, {
      statusCode: 503,
      code: "unavailable",
      message: "vayada can't do this right now. Try again.",
    });
  };

  /**
   * The person's own done change (or, for the account's owner, anyone's in the account), or the
   * reply that refused the request. The same checks, in the same order and with the same codes,
   * as the Yes/No's (pendingActions.ts): keep the two alike.
   */
  async function load(
    request: FastifyRequest<{ Params: Params }>,
    reply: FastifyReply,
    undoing: boolean,
  ): Promise<{ context: RequestContext; operation: AiOperation } | undefined> {
    const context = requireAuthContext(request);
    const refuse = (refusal: Refusal) => {
      sendError(reply, refusal);
      return undefined;
    };
    const firstPartyOnly = (message: string) =>
      refuse({ statusCode: 403, code: "first_party_only", message });
    if (context.audit.source === "agent" || context.delegation) {
      return firstPartyOnly("An AI can't see or undo its own changes.");
    }
    if (!context.actor.providerIdentity.sessionId) {
      return firstPartyOnly("Undo in vayada, signed in with your own login.");
    }
    const origin = request.headers.origin;
    if (!origin || !options.allowedOrigins.includes(origin)) {
      return firstPartyOnly("Undo in a vayada app.");
    }
    if (undoing && context.actor.providerIdentity.impersonated) {
      return refuse({
        statusCode: 403,
        code: "impersonated",
        message: "You're signed in as someone else. Only they can undo this.",
      });
    }
    const id = request.params.id;
    let operation: AiOperation | null = null;
    try {
      operation = UUID.test(id) ? await options.store.find(id) : null;
    } catch (error) {
      unavailable(request, reply, error);
      return undefined;
    }
    if (!operation)
      return refuse({ statusCode: 404, code: "not_found", message: "No such change." });
    const sameAccount = operation.organizationId === context.selectedOrganization.organizationId;
    const owner = sameAccount && context.membership.roleKey === "hotel_owner";
    if (operation.userId !== context.actor.internalUserId && !owner) {
      return refuse({
        statusCode: 403,
        code: "not_your_change",
        message:
          "Only the person the AI asked or the account owner can undo this. Nothing was changed.",
      });
    }
    if (!sameAccount) {
      return refuse({
        statusCode: 403,
        code: "other_account",
        message: "This change belongs to another account. Switch to it to undo it.",
      });
    }
    return { context, operation };
  }

  const answerOf = (
    change: AiOperation,
    latestUndo: AiOperation | null,
    latestRedo: AiOperation | null,
    timeZone: string | null,
  ): UndoAnswer => ({
    id: change.id,
    undo: undoView(change, latestUndo, now(), findAction, { redo: latestRedo, timeZone }),
  });
  /** The hotel's time zone (null: UTC). */
  const timeZoneOf = async (change: AiOperation) =>
    (await options.store.propertyTimeZone?.(change.propertyId)) ?? null;
  /** A change's newest undo, and that undo's newest undo (its Redo) once it is undone. */
  const undosOf = async (change: AiOperation) => {
    const latest = await options.store.findUndo(change.id);
    const redo = latest?.status === "done" ? await options.store.findUndo(latest.id) : null;
    return { latest, redo };
  };
  const notEmpty = (body: unknown) =>
    body !== undefined &&
    body !== null &&
    (typeof body !== "object" || Array.isArray(body) || Object.keys(body).length > 0);
  const invalidBody = (reply: FastifyReply, message = "Send an empty body.") =>
    sendError(reply, { statusCode: 422, code: "invalid_body", message });
  /** Undo's body: empty (false), or only the person's charges statement (true); null otherwise. */
  const statementIn = (body: unknown): boolean | null =>
    !notEmpty(body)
      ? false
      : typeof body === "object" &&
          body !== null &&
          !Array.isArray(body) &&
          Object.keys(body).length === 1 &&
          (body as { chargesStatement?: unknown }).chargesStatement === true
        ? true
        : null;

  app.get<{ Params: Params }>("/pending-actions/:id/undo", async (request, reply) => {
    const loaded = await load(request, reply, false);
    if (!loaded) return reply;
    try {
      const { operation } = loaded;
      const { latest, redo } = await undosOf(operation);
      return answerOf(operation, latest, redo, await timeZoneOf(operation));
    } catch (error) {
      return unavailable(request, reply, error);
    }
  });

  app.post<{ Params: Params; Body: unknown }>(
    "/pending-actions/:id/undo",
    async (request, reply) => {
      const loaded = await load(request, reply, true);
      if (!loaded) return reply;
      const statement = statementIn(request.body);
      if (statement === null)
        return invalidBody(reply, "Send an empty body, or only chargesStatement: true.");
      const { context, operation } = loaded;
      try {
        const { latest, redo } = await undosOf(operation);
        const zone = await timeZoneOf(operation);
        if (latest?.status === "running" || latest?.status === "done") {
          return sendError(
            reply,
            { statusCode: 409, code: "already_undone", message: "This was undone already." },
            answerOf(operation, latest, redo, zone),
          );
        }
        if (isUnsureUndo(latest)) {
          return sendError(
            reply,
            {
              statusCode: 409,
              code: "unsure",
              message: "vayada can't tell whether the last undo went through. Check it in vayada.",
            },
            answerOf(operation, latest, null, zone),
          );
        }
        const plan = undoPlan(operation, now(), findAction, null, zone);
        if (!plan.ok) {
          return sendError(
            reply,
            plan.reason === "too_late"
              ? { statusCode: 409, code: "too_late", message: "It's too late to undo this." }
              : { statusCode: 409, code: "not_undoable", message: "vayada can't undo this." },
            answerOf(operation, latest, null, zone),
          );
        }
        if (!mayMakeChange(context, plan.action, operation.propertyId)) {
          return sendError(reply, {
            statusCode: 403,
            code: "not_allowed",
            message: "Your access doesn't allow undoing this. Nothing was changed.",
          });
        }
        // Prices that need the charges statement: the press gives it, under the line the app
        // shows (chargesStatement on the view). Without it, nothing runs.
        if (plan.arguments.chargesStatement === true && !statement) {
          return sendError(
            reply,
            {
              statusCode: 422,
              code: "charges_statement_needed",
              message:
                "Undoing these prices needs your statement that they include all mandatory taxes and fees. Nothing was changed.",
            },
            answerOf(operation, latest, null, zone),
          );
        }
        // One winner runs it; a second press or tab gets that undo, running or done. A refused
        // undo (a person changed the record since) comes back as its view: "changed".
        const ran = await options.startUndo({
          undoes: operation,
          userId: context.actor.internalUserId,
          client: "vayada_app",
          action: plan.action,
          arguments: plan.arguments,
        });
        // Another tab's undo may have won, and been redone since.
        return answerOf(
          operation,
          ran,
          ran.status === "done" ? await options.store.findUndo(ran.id) : null,
          zone,
        );
      } catch (error) {
        return unavailable(request, reply, error);
      }
    },
  );

  // Redo: the Undo of the change's undo, by the same people, with the same checks, once.
  app.post<{ Params: Params; Body: unknown }>(
    "/pending-actions/:id/redo",
    async (request, reply) => {
      const loaded = await load(request, reply, true);
      if (!loaded) return reply;
      if (notEmpty(request.body)) return invalidBody(reply);
      const { context, operation } = loaded;
      try {
        const { latest, redo } = await undosOf(operation);
        const zone = await timeZoneOf(operation);
        if (latest?.status !== "done") {
          return sendError(
            reply,
            { statusCode: 409, code: "not_undone", message: "This was not undone." },
            answerOf(operation, latest, redo, zone),
          );
        }
        if (redo?.status === "running" || redo?.status === "done") {
          return sendError(
            reply,
            { statusCode: 409, code: "already_redone", message: "This was redone already." },
            answerOf(operation, latest, redo, zone),
          );
        }
        if (isUnsureUndo(redo)) {
          return sendError(
            reply,
            {
              statusCode: 409,
              code: "unsure",
              message: "vayada can't tell whether the last redo went through. Check it in vayada.",
            },
            answerOf(operation, latest, redo, zone),
          );
        }
        const plan = undoPlan(latest, now(), findAction, operation, zone);
        if (!plan.ok) {
          return sendError(
            reply,
            plan.reason === "too_late"
              ? { statusCode: 409, code: "too_late", message: "It's too late to redo this." }
              : { statusCode: 409, code: "not_undoable", message: "vayada can't redo this." },
            answerOf(operation, latest, redo, zone),
          );
        }
        if (!mayMakeChange(context, plan.action, operation.propertyId)) {
          return sendError(reply, {
            statusCode: 403,
            code: "not_allowed",
            message: "Your access doesn't allow redoing this. Nothing was changed.",
          });
        }
        // One winner runs it, as for Undo; a refused Redo comes back as its view: "changed".
        const ran = await options.startUndo({
          undoes: latest,
          userId: context.actor.internalUserId,
          client: "vayada_app",
          action: plan.action,
          arguments: plan.arguments,
        });
        return answerOf(operation, latest, ran, zone);
      } catch (error) {
        return unavailable(request, reply, error);
      }
    },
  );
}
