import type { AiChangeListItem, UndoView } from "./assistantApi";
import { dateLocale, fill } from "./assistantMessages";
import type { AiChangesMessages } from "./aiChangesMessages";

/** The words of one row of Settings › AI changes (VAY-2559). */

export type Tone = "green" | "amber" | "grey" | "red";

const timeOf = (date: Date, locale: string) =>
  new Intl.DateTimeFormat(dateLocale(locale), { hour: "2-digit", minute: "2-digit" }).format(date);

/** "Today 14:05", "Yesterday 18:02", "Mon 1 Dec 16:20" (in the viewer's own time zone). */
export function whenOf(
  value: string,
  locale: string,
  m: AiChangesMessages,
  now = new Date(),
): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const time = timeOf(date, locale);
  const daysBack = (offset: number) => {
    const day = new Date(now);
    day.setDate(day.getDate() - offset);
    return day.toDateString() === date.toDateString();
  };
  if (daysBack(0)) return fill(m.today, { time });
  if (daysBack(1)) return fill(m.yesterday, { time });
  const day = new Intl.DateTimeFormat(dateLocale(locale), {
    weekday: "short",
    day: "numeric",
    month: "short",
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  }).format(date);
  return `${day} ${time}`;
}

/** Whom the AI acted for: "You", their name, or "Someone else" when it can't be read. */
export const personOf = (item: AiChangeListItem, m: AiChangesMessages): string =>
  item.mine ? m.you : (item.userName ?? m.someone);

/** Where it was asked: Ask AI, or the AI app on MCP. */
export const fromOf = (item: AiChangeListItem, m: AiChangesMessages): string =>
  item.surface === "in_app" ? m.askAi : (item.appName ?? m.aiApp);

/** The status pill, and a line under it when someone else must answer. */
export function statusOf(
  item: AiChangeListItem,
  m: AiChangesMessages,
  locale: string,
): { label: string; tone: Tone; note?: string } {
  const s = m.status;
  switch (item.state) {
    case "needs_answer":
      return {
        label: s.needsAnswer,
        tone: "amber",
        ...(item.mine
          ? {}
          : {
              note: item.userName ? fill(s.onlyAnswers, { name: item.userName }) : s.onlyTheyAnswer,
            }),
      };
    case "running":
      return { label: s.running, tone: "amber" };
    case "done":
      if (item.undo?.state === "undone") {
        const redone = item.undo.redo?.state === "undone";
        const value = redone ? item.undo.redo!.undoneAt : item.undo.undoneAt;
        const at = value ? new Date(value) : null;
        const time = at && !Number.isNaN(at.getTime()) ? timeOf(at, locale) : "";
        // A price change some of whose prices stayed as someone set them since (VAY-2641).
        const stayed = redone ? 0 : (item.undo.prices?.kept ?? 0);
        return redone
          ? { label: fill(s.redone, { time }).trim(), tone: "green" }
          : {
              label: fill(s.undone, { time }).trim(),
              tone: "grey",
              ...(stayed > 0 ? { note: fill(s.pricesStayed, { count: String(stayed) }) } : {}),
            };
      }
      return { label: s.done, tone: "green" };
    case "declined":
      return { label: item.mine ? s.declinedMine : s.declined, tone: "grey" };
    case "expired":
      return { label: s.expired, tone: "grey" };
    case "changed":
      return { label: s.changed, tone: "grey" };
    case "not_allowed":
      return { label: s.notAllowed, tone: "grey" };
    case "stopped":
      return { label: s.stopped, tone: "grey" };
    case "failed":
      return { label: s.failed, tone: "red" };
    case "unsure":
      return { label: s.unsure, tone: "amber" };
    default:
      return { label: s.failed, tone: "grey" };
  }
}

/** Undo's (or Redo's) short note in a row, or null while there is nothing to say. */
export function undoShortNote(
  undo: UndoView,
  m: AiChangesMessages,
  kind: "undo" | "redo" = "undo",
): { text: string; tone: Tone } | null {
  const short = kind === "redo" ? m.redoShort : m.undoShort;
  switch (undo.state) {
    case "changed":
      return { text: short.changed, tone: "amber" };
    case "failed":
      return { text: short.failed, tone: "red" };
    case "unsure":
      return { text: short.unsure, tone: "amber" };
    case "too_late":
      return { text: short.tooLate, tone: "grey" };
    default:
      return null;
  }
}
