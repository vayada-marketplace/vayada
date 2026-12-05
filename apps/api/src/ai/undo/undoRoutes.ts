// Undo of a done AI change (VAY-2559; plan 3.6):
//
//   GET  /api/ai/pending-actions/:id/undo   whether the change can be undone now, and until when
//   POST /api/ai/pending-actions/:id/undo   undo it now (empty body)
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
};

/** What the routes answer: the change and its Undo (null: it has none). */
export type UndoAnswer = { id: string; undo: UndoView | null };

/** A change's Undo, from its newest undo (if any) and what Undo would run now. */
export function undoView(
  change: AiOperation,
  latestUndo: AiOperation | null,
  now: Date,
  findAction?: (key: string) => ChangeAction | undefined,
): UndoView | null {
  if (change.status !== "done" || change.undoesOperationId) return null;
  if (latestUndo?.status === "running") return { state: "running", until: null, undoneAt: null };
  if (latestUndo?.status === "done") {
    return { state: "undone", until: null, undoneAt: latestUndo.finishedAt };
  }
  const plan = undoPlan(change, now, findAction);
  if (!plan.ok && plan.reason === "not_undoable") return null;
  // A failed undo changed nothing: it can be pressed again (a changed record refuses it again).
  const last = latestUndo ? stateOf(latestUndo, now) : null;
  const state: UndoState = !plan.ok
    ? "too_late"
    : last === "changed"
      ? "changed"
      : last === "unsure"
        ? "unsure"
        : last
          ? "failed"
          : "available";
  return { state, until: plan.ok ? plan.until : null, undoneAt: null };
}

export type UndoRouteOptions = {
  store: Pick<AiOperationStore, "find" | "findUndo">;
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

  const answerOf = (change: AiOperation, latestUndo: AiOperation | null): UndoAnswer => ({
    id: change.id,
    undo: undoView(change, latestUndo, now(), findAction),
  });

  app.get<{ Params: Params }>("/pending-actions/:id/undo", async (request, reply) => {
    const loaded = await load(request, reply, false);
    if (!loaded) return reply;
    try {
      const { operation } = loaded;
      return answerOf(operation, await options.store.findUndo(operation.id));
    } catch (error) {
      return unavailable(request, reply, error);
    }
  });

  app.post<{ Params: Params; Body: unknown }>(
    "/pending-actions/:id/undo",
    async (request, reply) => {
      const loaded = await load(request, reply, true);
      if (!loaded) return reply;
      const body = request.body;
      if (
        body !== undefined &&
        body !== null &&
        (typeof body !== "object" || Array.isArray(body) || Object.keys(body).length > 0)
      ) {
        return sendError(reply, {
          statusCode: 422,
          code: "invalid_body",
          message: "Send an empty body.",
        });
      }
      const { context, operation } = loaded;
      try {
        const latest = await options.store.findUndo(operation.id);
        if (latest?.status === "running" || latest?.status === "done") {
          return sendError(
            reply,
            { statusCode: 409, code: "already_undone", message: "This was undone already." },
            answerOf(operation, latest),
          );
        }
        const plan = undoPlan(operation, now(), findAction);
        if (!plan.ok) {
          return sendError(
            reply,
            plan.reason === "too_late"
              ? { statusCode: 409, code: "too_late", message: "It's too late to undo this." }
              : { statusCode: 409, code: "not_undoable", message: "vayada can't undo this." },
            answerOf(operation, latest),
          );
        }
        if (!mayMakeChange(context, plan.action, operation.propertyId)) {
          return sendError(reply, {
            statusCode: 403,
            code: "not_allowed",
            message: "Your access doesn't allow undoing this. Nothing was changed.",
          });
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
        return answerOf(operation, ran);
      } catch (error) {
        return unavailable(request, reply, error);
      }
    },
  );
}
