// The list of AI changes (VAY-2559; design page "Undo for AI changes", section 2):
//
//   GET /api/ai/changes   what AI did or asked to do in the account, newest first, with Undo
//
// For the vayada apps' own signed-in sessions only, never an AI (the same checks as the Undo
// route's GET; /api/ai/* is on the never-list). The account owner (`hotel_owner`) sees everyone's
// changes and may filter by person; everyone else sees their own. Each row's words come from the
// change card vayada writes (changeCard.ts), read as the viewer with their own rights: a row whose
// records the viewer can't read any more, or that are gone, has no title.
import { requireAuthContext } from "@vayada/backend-auth";
import type { HttpErrorEnvelope } from "@vayada/backend-http";
import type { FastifyInstance, FastifyPluginOptions, FastifyReply, FastifyRequest } from "fastify";

import type { ChangeAction } from "../actions/defineChangeAction.js";
import { findChangeAction } from "../actions/registry.js";
import { createCardReader } from "../changes/cardReader.js";
import { writeChangeCard, type CardReader } from "../changes/changeCard.js";
import { stateOf, type PendingActionState } from "../changes/pendingActions.js";
import type { AiChangeListRow, AiOperation, AiOperationStore } from "../executor/operationStore.js";
import { KNOWN_AI_APPS } from "../mcp/knownAiApps.js";
import { UNDO_WINDOW_MS } from "./inverses.js";
import { undoView, type UndoView } from "./undoRoutes.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// The store's exact timestamp form (to_json of a timestamptz), nothing looser.
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/;
const DEFAULT_LIMIT = 25;
const MAX_LIMIT = 50;

/** One row of the list. */
export type AiChangeListItem = {
  id: string;
  state: PendingActionState;
  surface: AiOperation["surface"];
  /** "in_app_assistant", or the AI app's name on MCP. */
  client: string;
  propertyId: string;
  /** The person the AI acted for. */
  userId: string;
  /** Their name (or email) for the owner's list; null when it can't be read. */
  userName: string | null;
  /** The AI app on MCP ("Claude", "ChatGPT"); null for the in-app assistant. */
  appName: string | null;
  action: string;
  createdAt: string;
  /** While it waits for an answer: until when. */
  answerBy: string | null;
  finishedAt: string | null;
  /** vayada's words: "Blocked room 12 for 3 nights" once done, else what was asked. */
  title: string | null;
  undo: UndoView | null;
  /** The viewer is the person the AI acted for: only they answer it; they and the owner undo it. */
  mine: boolean;
};

export type AiChangeListAnswer = {
  items: AiChangeListItem[];
  nextCursor: string | null;
  /** The viewer owns the account: they see everyone's changes and may undo each (decision 254). */
  owner: boolean;
};

export type ChangeListRouteOptions = {
  store: Pick<AiOperationStore, "listChanges"> &
    Partial<Pick<AiOperationStore, "propertyTimeZone">>;
  /** The app whose read routes write the titles, as the viewer (the root instance). */
  root: FastifyInstance;
  /** The vayada apps' origins (AUTH_ALLOWED_ORIGINS). */
  allowedOrigins: readonly string[];
  findAction?: (key: string) => ChangeAction | undefined;
  /** For tests: the titles' reads. */
  reader?: (authorization: string) => CardReader;
  now?: () => Date;
};

type Query = {
  limit?: string;
  cursor?: string;
  userId?: string;
  /** "true": only the viewer's own changes (the owner's "Only mine"). */
  mine?: string;
  propertyId?: string;
  show?: string;
};

function sendError(
  reply: FastifyReply,
  statusCode: 403 | 422 | 503,
  code: string,
  message: string,
): FastifyReply {
  const body: HttpErrorEnvelope = {
    statusCode,
    code,
    category:
      statusCode === 403 ? "authorization" : statusCode === 422 ? "validation" : "dependency",
    message,
  };
  return reply.status(statusCode).send(body);
}

function encodeCursor(cursor: AiChangeListRow["cursor"]): string {
  return Buffer.from(JSON.stringify([cursor.createdAt, cursor.id])).toString("base64url");
}

function decodeCursor(cursor: string): AiChangeListRow["cursor"] | null {
  try {
    const value: unknown = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    if (
      Array.isArray(value) &&
      value.length === 2 &&
      typeof value[0] === "string" &&
      TIMESTAMP.test(value[0]) &&
      !Number.isNaN(Date.parse(value[0])) &&
      typeof value[1] === "string" &&
      UUID.test(value[1])
    )
      return { createdAt: value[0], id: value[1] };
  } catch {
    // fall through
  }
  return null;
}

export async function registerChangeListRoutes(
  app: FastifyInstance,
  options: FastifyPluginOptions & ChangeListRouteOptions,
): Promise<void> {
  const now = options.now ?? (() => new Date());
  const findAction = options.findAction ?? findChangeAction;
  const readerFor =
    options.reader ?? ((authorization: string) => createCardReader(options.root, authorization));

  /** vayada's own words for the row, or null when they can't be written now. */
  async function titleOf(change: AiOperation, reader: CardReader, at: Date) {
    try {
      const card = await writeChangeCard(`${change.action}@${change.actionVersion}`, {
        propertyId: change.propertyId,
        arguments: change.arguments,
        reader,
        now: at,
        waiting: false,
        result: change.result,
      });
      return change.status === "done" ? card.doneTitle : card.question.replace(/\?$/, "");
    } catch {
      return null;
    }
  }

  app.get<{ Querystring: Query }>(
    "/changes",
    async (request: FastifyRequest<{ Querystring: Query }>, reply) => {
      const context = requireAuthContext(request);
      if (context.audit.source === "agent" || context.delegation)
        return sendError(reply, 403, "first_party_only", "An AI can't see its own changes.");
      if (!context.actor.providerIdentity.sessionId)
        return sendError(
          reply,
          403,
          "first_party_only",
          "Look in vayada, signed in with your own login.",
        );
      const origin = request.headers.origin;
      if (!origin || !options.allowedOrigins.includes(origin))
        return sendError(reply, 403, "first_party_only", "Look in a vayada app.");
      if (context.selectedOrganization.kind !== "hotel_group")
        return sendError(reply, 403, "forbidden", "AI changes belong to a hotel account.");

      const query = request.query;
      const limit = query.limit === undefined ? DEFAULT_LIMIT : Number(query.limit);
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_LIMIT)
        return sendError(reply, 422, "invalid_query", `limit must be 1 to ${MAX_LIMIT}.`);
      if (query.propertyId !== undefined && !UUID.test(query.propertyId))
        return sendError(reply, 422, "invalid_query", "propertyId must be a UUID.");
      if (query.userId !== undefined && !UUID.test(query.userId))
        return sendError(reply, 422, "invalid_query", "userId must be a UUID.");
      if (query.mine !== undefined && query.mine !== "true" && query.mine !== "false")
        return sendError(reply, 422, "invalid_query", "mine must be true or false.");
      const show = query.show ?? "all";
      if (show !== "all" && show !== "waiting" && show !== "undoable")
        return sendError(reply, 422, "invalid_query", "show must be all, waiting or undoable.");
      const before = query.cursor === undefined ? undefined : decodeCursor(query.cursor);
      if (before === null) return sendError(reply, 422, "invalid_query", "cursor is not valid.");

      const self = context.actor.internalUserId;
      const owner = context.membership.roleKey === "hotel_owner";
      if (!owner && query.userId !== undefined && query.userId !== self)
        return sendError(
          reply,
          403,
          "forbidden",
          "Only the account owner sees other people's AI changes.",
        );

      const at = now();
      let rows: AiChangeListRow[];
      try {
        rows = await options.store.listChanges({
          organizationId: context.selectedOrganization.organizationId,
          userId: owner && query.mine !== "true" ? query.userId : self,
          propertyId: query.propertyId,
          only:
            show === "waiting"
              ? { waitingAt: at }
              : show === "undoable"
                ? { doneAfter: new Date(at.getTime() - UNDO_WINDOW_MS) }
                : undefined,
          before,
          limit: limit + 1,
        });
      } catch (error) {
        // A cursor date the database still refuses (e.g. 30 February).
        const code = (error as { code?: string }).code;
        if (code === "22008" || code === "22007")
          return sendError(reply, 422, "invalid_query", "cursor is not valid.");
        request.log.error({ err: error }, "AI change list failed");
        return sendError(
          reply,
          503,
          "unavailable",
          "vayada can't show AI changes right now. Try again.",
        );
      }

      const page = rows.slice(0, limit);
      // One reader for the page: a property's rooms and room types are read once.
      const reader = readerFor(request.headers.authorization ?? "");
      // Each hotel's time zone, once: Undo counts nights on its calendar.
      const zones = new Map<string, string | null>();
      try {
        for (const propertyId of new Set(page.map(({ change }) => change.propertyId)))
          zones.set(propertyId, (await options.store.propertyTimeZone?.(propertyId)) ?? null);
      } catch (error) {
        request.log.error({ err: error }, "AI change list failed");
        return sendError(
          reply,
          503,
          "unavailable",
          "vayada can't show AI changes right now. Try again.",
        );
      }
      const items = await Promise.all(
        page.map(async ({ change, latestUndo, latestRedo, person }): Promise<AiChangeListItem> => {
          const state = stateOf(change, at);
          return {
            id: change.id,
            state,
            surface: change.surface,
            client: change.client,
            propertyId: change.propertyId,
            userId: change.userId,
            userName: person ? (person.name ?? person.email) : null,
            appName:
              change.surface === "mcp"
                ? Object.hasOwn(KNOWN_AI_APPS, change.client)
                  ? KNOWN_AI_APPS[change.client]!
                  : null
                : null,
            action: change.action,
            createdAt: change.createdAt,
            answerBy: state === "needs_answer" ? change.expiresAt : null,
            finishedAt: change.finishedAt,
            title: await titleOf(change, reader, at),
            undo: undoView(change, latestUndo, at, findAction, {
              redo: latestRedo ?? null,
              timeZone: zones.get(change.propertyId) ?? null,
            }),
            mine: change.userId === self,
          };
        }),
      );
      const shown =
        show === "undoable"
          ? items.filter(
              (item) => item.undo?.state === "available" || item.undo?.state === "failed",
            )
          : items;
      // The next page starts after the last row read, also when the Undo filter dropped it.
      const last = page[page.length - 1];
      return {
        items: shown,
        nextCursor: rows.length > limit && last ? encodeCursor(last.cursor) : null,
        owner,
      } satisfies AiChangeListAnswer;
    },
  );
}
