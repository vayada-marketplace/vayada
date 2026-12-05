import type { UndoView } from "./assistantApi";
import { dateLocale, fill, type ChangeMessages } from "./assistantMessages";

/**
 * Undo's words and when it can be pressed (VAY-2559; decision 254: one tap, it runs at once), for
 * the change card and the list of AI changes alike.
 */

/** What went wrong with a press, as the card says it. */
export type UndoProblem = "failed" | "unknown" | "not_allowed" | "impersonated";

/** Undo can be pressed: never pressed, or the last one changed nothing (or nobody knows). */
export const canPressUndo = (undo: UndoView | null | undefined): boolean =>
  undo?.state === "available" || undo?.state === "failed" || undo?.state === "unsure";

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

/** Why Undo didn't change anything, or can't be pressed: shown above the button. */
export function undoNote(
  undo: UndoView,
  m: ChangeMessages,
): { text: string; tone: "warning" | "error" | "quiet" } | null {
  switch (undo.state) {
    case "changed":
      return { text: m.undoChanged, tone: "warning" };
    case "failed":
      return { text: m.undoFailed, tone: "error" };
    case "unsure":
      return { text: m.undoUnsure, tone: "warning" };
    case "too_late":
      return { text: m.undoTooLate, tone: "quiet" };
    default:
      return null;
  }
}

export function undoProblemText(problem: UndoProblem, m: ChangeMessages): string {
  return problem === "not_allowed"
    ? m.undoNotAllowed
    : problem === "impersonated"
      ? m.undoImpersonated
      : problem === "unknown"
        ? m.undoUnknown
        : m.undoFailed;
}
