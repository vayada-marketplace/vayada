// What pressing Undo on an AI change would run now (VAY-2559; plan 3.6): its inverse
// (inverses.ts) as a registered change action with its full request, or why there is none. The
// Undo route and the MCP undo tool run it through the one executor (executor.startUndo), as the
// person who pressed Undo; only someone who may make the inverse change gets it.
// Redo is the same for an undo, given the change it undid: once, so a Redo has no Undo.
import type { ChangeAction } from "../actions/defineChangeAction.js";
import { findChangeAction } from "../actions/registry.js";
import type { AiOperation } from "../executor/operationStore.js";
import { hotelToday } from "./hotelDate.js";
import { UNDO_WINDOW_MS, undoSpecOf } from "./inverses.js";

export type UndoPlan =
  | {
      ok: true;
      action: ChangeAction;
      /** The inverse's request input, checked against its action. */
      arguments: Record<string, unknown>;
      /** Undo works until then (7 days after the change). */
      until: string;
    }
  /** not_undoable: no inverse for this change; too_late: 7 days or its nights have passed. */
  | { ok: false; reason: "not_undoable" | "too_late" };

const NOT_UNDOABLE = { ok: false, reason: "not_undoable" } as const;

export function undoPlan(
  change: AiOperation,
  now: Date,
  findAction: (key: string) => ChangeAction | undefined = findChangeAction,
  /** For Redo, when `change` is an undo: the change it undid. */
  undid?: AiOperation | null,
  /** The hotel's time zone: nights count on its own calendar (UTC without one). */
  timeZone?: string | null,
): UndoPlan {
  // Only a change that happened.
  if (change.status !== "done" || !change.finishedAt) return NOT_UNDOABLE;
  // An undo is undone (Redo) only with the change it undid, and only once: a Redo has no Undo.
  if (
    change.undoesOperationId &&
    (!undid || undid.id !== change.undoesOperationId || undid.undoesOperationId)
  ) {
    return NOT_UNDOABLE;
  }
  const until = Date.parse(change.finishedAt) + UNDO_WINDOW_MS;
  if (!(until > now.getTime())) return { ok: false, reason: "too_late" };
  const spec = undoSpecOf(`${change.action}@${change.actionVersion}`);
  // What the record was before: for an undo, what the change it undid set.
  const undoState =
    change.undoesOperationId && undid
      ? (spec?.beforeUndo?.({
          action: `${undid.action}@${undid.actionVersion}`,
          arguments: undid.arguments,
        }) ?? null)
      : change.undoState;
  const inverse = spec?.inverse(
    {
      arguments: change.arguments,
      result: change.result,
      undoState,
      today: hotelToday(now, timeZone),
    },
    now,
  );
  if (!inverse) return NOT_UNDOABLE;
  if (!inverse.ok) return inverse;
  const action = findAction(inverse.action);
  const parsed = action?.requestInput.safeParse(inverse.arguments);
  // On the change's own property, and nothing its action would not send.
  if (
    !action ||
    !parsed?.success ||
    String(parsed.data.propertyId).toLowerCase() !== change.propertyId.toLowerCase()
  ) {
    return NOT_UNDOABLE;
  }
  return { ok: true, action, arguments: parsed.data, until: new Date(until).toISOString() };
}
