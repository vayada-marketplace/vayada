// What vayada reads when the AI asks for a change (VAY-2524; Flamur, 2026-11-24): the current
// version of the record the change names. The change keeps it and the route compares it, so a
// record a person changed before the Yes is refused, not overwritten; the card checks it too. The
// AI never sends it: it can't read versions, and a version from the model would decide nothing.
//
// The read is the change's own read route (its `currentState`), run as the person through the
// tool call's delegation: read only (or a route that only stores a preview, VAY-2532 D2), on the
// delegation's properties (the read's property is checked
// against them), with the route's own rights checks. Only the version is kept; nothing of the
// answer reaches the model or the log.
import { DelegationRefusedError, type RequestContext } from "@vayada/backend-auth";
import type { FastifyInstance } from "fastify";
import { z } from "zod";

import {
  HOTEL_IS_LIVE,
  SETUP_ONLY_READ,
  type ChangeAction,
  type ChangeRefusal,
} from "../actions/defineChangeAction.js";
import { splitRouteKey } from "../actions/defineRouteAction.js";
import { runDelegatedPreview, runDelegatedRead } from "../delegatedRead.js";
import { undoSpecOf } from "../undo/inverses.js";

export type CurrentState =
  | {
      ok: true;
      values: Readonly<Record<string, unknown>>;
      /** What the record is now, kept for the change's Undo (VAY-2559; ai/undo/inverses.ts). */
      undoState?: Readonly<Record<string, unknown>>;
      /** Until when the values hold (a preview's expiry, VAY-2532 D2): the card closes before. */
      answerBy?: string;
      /** VAY-2663: the money the change moves, as read (ChangeCurrentState.money). */
      money?: Readonly<{ amountDecimal: string; currency: string }>;
    }
  /** missing: the record is not there (any more); not_allowed: the person can't read it. */
  | { ok: false; reason: "missing" | "not_allowed" | "unavailable" }
  /** vayada refuses the change on what it read (the action's `currentState.refusal`). */
  | { ok: false; reason: "refused"; refusal: ChangeRefusal };

export type CurrentStateReader = (
  context: RequestContext,
  action: ChangeAction,
  input: Readonly<Record<string, unknown>>,
) => Promise<CurrentState>;

/** Reads a change's preconditions through `app`, as the person of the tool call's `context`. */
export async function readCurrentState(
  app: FastifyInstance,
  context: RequestContext,
  action: ChangeAction,
  input: Readonly<Record<string, unknown>>,
): Promise<CurrentState> {
  if (action.setupOnly) {
    const live = await readBookingPageLive(app, context, String(input["propertyId"]));
    if (live !== false)
      return live === true ? { ok: false, reason: "refused", refusal: HOTEL_IS_LIVE } : live;
  }
  const read = action.currentState;
  if (!read) return { ok: true, values: {} };
  const [, routeUrl] = splitRouteKey(read.route);
  // Its path parameters are the change's own (defineChangeAction checks); the AI's input calls the
  // property propertyId, whatever the read calls it (VAY-2532: Booking Admin reads say :hotelId).
  const params: Record<string, string> = {};
  for (const segment of routeUrl.split("/")) {
    if (!segment.startsWith(":")) continue;
    const name = segment.slice(1);
    params[name] = String(input[name === "hotelId" ? "propertyId" : name]);
  }
  let answer: Awaited<ReturnType<typeof runDelegatedRead>>;
  try {
    const preview = read.preview;
    if (preview) {
      // The AI's fields the preview takes, then what vayada always sends (VAY-2532 D2).
      const body: Record<string, unknown> = {};
      for (const field of Object.keys(preview.fields.shape)) {
        if (input[field] !== undefined) body[field] = input[field];
      }
      answer = await runDelegatedPreview(app, {
        context,
        routeUrl,
        params,
        body: { ...body, ...preview.fixed },
      });
    } else {
      answer = await runDelegatedRead(app, {
        context,
        routeUrl,
        params,
        ...(read.query ? { query: read.query } : {}),
      });
    }
  } catch (error) {
    // A property outside the delegation, or the gate: the person can't read it this way.
    if (error instanceof DelegationRefusedError) return { ok: false, reason: "not_allowed" };
    throw error;
  }
  if (answer.statusCode === 404) {
    return read.missing
      ? { ok: false, reason: "refused", refusal: read.missing }
      : { ok: false, reason: "missing" };
  }
  if (answer.statusCode === 401 || answer.statusCode === 403) {
    return { ok: false, reason: "not_allowed" };
  }
  if (answer.statusCode !== 200) {
    // The read's own no in vayada's words (a preview of a booking that can't be changed so).
    let refusal: ChangeRefusal | null = null;
    try {
      refusal = read.refused?.(answer.statusCode, answer.body) ?? null;
    } catch {
      refusal = null;
    }
    return refusal
      ? { ok: false, reason: "refused", refusal }
      : { ok: false, reason: "unavailable" };
  }
  let values: Readonly<Record<string, unknown>> | null;
  let answerBy: string | null = null;
  try {
    const refusal = read.refusal?.(answer.body, input) ?? null;
    if (refusal) return { ok: false, reason: "refused", refusal };
    values = read.pick(answer.body, input);
    answerBy = read.answerBy?.(answer.body) ?? null;
    // A read that says how long it holds must say a time: else the card could outlive it.
    if (read.answerBy && (answerBy === null || Number.isNaN(Date.parse(answerBy)))) {
      return { ok: false, reason: "unavailable" };
    }
  } catch {
    // An answer of another shape: nothing to compare with, so nothing to ask.
    return { ok: false, reason: "unavailable" };
  }
  if (!values) return { ok: false, reason: "missing" };
  // What Undo sets back; a change whose answer lacks it still runs, only without Undo.
  let undoState: Record<string, unknown> | null = null;
  try {
    undoState = undoSpecOf(action.key)?.before?.(answer.body, input) ?? null;
  } catch {
    undoState = null;
  }
  // The money it moves; an answer that doesn't show it leaves it out, and an MCP money change
  // then isn't made (proposeChange.ts).
  let money: Readonly<{ amountDecimal: string; currency: string }> | null = null;
  try {
    money = read.money?.(answer.body, values, input) ?? null;
  } catch {
    money = null;
  }
  return {
    ok: true,
    values,
    ...(undoState ? { undoState } : {}),
    ...(answerBy !== null ? { answerBy } : {}),
    ...(money ? { money } : {}),
  };
}

const publication = z.object({ activeContentRevisionId: z.string().nullable() });

/**
 * VAY-2725: whether the property's booking page was ever published (a live version), read as the
 * person through the tool call's delegation; a failure the change must stop on otherwise.
 */
export async function readBookingPageLive(
  app: FastifyInstance,
  context: RequestContext,
  propertyId: string,
): Promise<boolean | Extract<CurrentState, { ok: false }>> {
  const [, routeUrl] = splitRouteKey(SETUP_ONLY_READ);
  let answer: Awaited<ReturnType<typeof runDelegatedRead>>;
  try {
    answer = await runDelegatedRead(app, { context, routeUrl, params: { propertyId } });
  } catch (error) {
    if (error instanceof DelegationRefusedError) return { ok: false, reason: "not_allowed" };
    throw error;
  }
  if (answer.statusCode === 401 || answer.statusCode === 403) {
    return { ok: false, reason: "not_allowed" };
  }
  if (answer.statusCode === 404) return { ok: false, reason: "missing" };
  const parsed = answer.statusCode === 200 ? publication.safeParse(answer.body) : null;
  if (!parsed?.success) return { ok: false, reason: "unavailable" };
  return parsed.data.activeContentRevisionId !== null;
}
