// What pressing Undo on an AI change would run now (VAY-2559; plan 3.6): its inverse
// (inverses.ts) as a registered change action with its full request, or why there is none. The
// Undo route and the MCP undo tool run it through the one executor (executor.startUndo), as the
// person who pressed Undo; only someone who may make the inverse change gets it.
import type { ChangeAction } from "../actions/defineChangeAction.js";
import { findChangeAction } from "../actions/registry.js";
import type { AiOperation } from "../executor/operationStore.js";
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
): UndoPlan {
  // Only a change that happened. An undo is not undone itself yet (plan 3.6 allows it later).
  if (change.status !== "done" || change.undoesOperationId || !change.finishedAt) {
    return NOT_UNDOABLE;
  }
  const until = Date.parse(change.finishedAt) + UNDO_WINDOW_MS;
  if (!(until > now.getTime())) return { ok: false, reason: "too_late" };
  const inverse = undoSpecOf(`${change.action}@${change.actionVersion}`)?.inverse(
    { arguments: change.arguments, result: change.result, undoState: change.undoState },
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
