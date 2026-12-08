import type { UndoView } from "./assistantApi";
import { dateLocale, fill, type ChangeMessages } from "./assistantMessages";

/**
 * Undo's words and when it can be pressed (VAY-2559; decision 254: one tap, it runs at once), for
 * the change card and the list of AI changes alike.
 */

/** What went wrong with a press, as the card says it. */
export type UndoProblem = "failed" | "unknown" | "not_allowed" | "impersonated";

/** Undo, or Redo: the Undo of an undo (VAY-2559), in the same states. */
export type UndoKind = "undo" | "redo";

/**
 * Undo can be pressed: never pressed, or the last one changed nothing. Not after an undo nobody
 * can tell went through: a second one could do it twice, so the person checks it in vayada.
 */
export const canPressUndo = (undo: UndoView | null | undefined): boolean =>
  undo?.state === "available" || undo?.state === "failed";

/**
 * Changes to what can be booked (VAY-2642): a booking made on a booking site in the meantime stays,
 * whatever Undo or Redo does, so their card says so.
 */
const AFFECTS_BOOKINGS = new Set([
  "room_block_create",
  "room_block_release",
  "room_status_set",
  "booking_room_move",
]);
export const affectsBookings = (action: string): boolean =>
  AFFECTS_BOOKINGS.has(action.split("@")[0] ?? "");

/** "Thu 11 Dec, 14:05": when Undo stops working. */
export function dateTimeOf(value: string | null, locale: string): string {
  if (!value || Number.isNaN(Date.parse(value))) return "";
  return new Intl.DateTimeFormat(dateLocale(locale), {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(value));
}

/** "until Thu 11 Dec, 14:05", or "" when there is no end. */
export const undoUntilText = (undo: UndoView, m: ChangeMessages, locale: string): string => {
  const date = dateTimeOf(undo.until, locale);
  return date ? fill(m.undoUntil, { date }) : "";
};

/** Why Undo (or Redo) didn't change anything, or can't be pressed: shown above the button. */
export function undoNote(
  undo: UndoView,
  m: ChangeMessages,
  kind: UndoKind = "undo",
): { text: string; tone: "warning" | "error" | "quiet" } | null {
  const redo = kind === "redo";
  switch (undo.state) {
    case "changed":
      return { text: redo ? m.redoChanged : m.undoChanged, tone: "warning" };
    case "failed":
      return { text: redo ? m.redoFailed : m.undoFailed, tone: "error" };
    case "unsure":
      return { text: redo ? m.redoUnsure : m.undoUnsure, tone: "warning" };
    case "too_late":
      return { text: redo ? m.redoTooLate : m.undoTooLate, tone: "quiet" };
    default:
      return null;
  }
}

export function undoProblemText(
  problem: UndoProblem,
  m: ChangeMessages,
  kind: UndoKind = "undo",
): string {
  const redo = kind === "redo";
  return problem === "not_allowed"
    ? redo
      ? m.redoNotAllowed
      : m.undoNotAllowed
    : problem === "impersonated"
      ? redo
        ? m.redoImpersonated
        : m.undoImpersonated
      : problem === "unknown"
        ? redo
          ? m.redoUnknown
          : m.undoUnknown
        : redo
          ? m.redoFailed
          : m.undoFailed;
}
