import { describe, expect, it } from "vitest";

import type { UndoView } from "./assistantApi";
import { assistantMessagesFor } from "./assistantMessages";
import { canPressUndo, dateTimeOf, undoNote, undoProblemText, undoUntilText } from "./undoText";

const en = assistantMessagesFor("en").change;
const de = assistantMessagesFor("de").change;
const view = (state: UndoView["state"], until: string | null = null): UndoView => ({
  state,
  until,
  undoneAt: null,
});

describe("Undo's words (VAY-2559)", () => {
  it("can be pressed while never pressed, or when the last press changed nothing", () => {
    expect(["available", "failed", "unsure"].map((s) => canPressUndo(view(s as never)))).toEqual([
      true,
      true,
      true,
    ]);
    for (const state of ["running", "undone", "changed", "too_late"] as const) {
      expect(canPressUndo(view(state)), state).toBe(false);
    }
    expect(canPressUndo(null)).toBe(false);
    expect(canPressUndo(undefined)).toBe(false);
  });

  it("says until when, in the person's language", () => {
    const at = new Date(2026, 11, 11, 14, 5).toISOString();
    expect(undoUntilText(view("available", at), en, "en")).toBe("until Fri 11 Dec, 14:05");
    expect(undoUntilText(view("available", at), de, "de")).toMatch(
      /^bis Fr\., 11\. Dez\.?,? 14:05$/,
    );
    expect(undoUntilText(view("too_late"), en, "en")).toBe("");
    expect(dateTimeOf("not a date", "en")).toBe("");
  });

  it("says why an Undo changed nothing, and nothing while it can simply be pressed", () => {
    expect(undoNote(view("available"), en)).toBeNull();
    expect(undoNote(view("running"), en)).toBeNull();
    expect(undoNote(view("changed"), en)).toEqual({ text: en.undoChanged, tone: "warning" });
    expect(undoNote(view("failed"), en)).toEqual({ text: en.undoFailed, tone: "error" });
    expect(undoNote(view("unsure"), en)?.tone).toBe("warning");
    expect(undoNote(view("too_late"), en)).toEqual({ text: en.undoTooLate, tone: "quiet" });
    expect(undoProblemText("unknown", en)).toBe(en.undoUnknown);
    expect(undoProblemText("not_allowed", en)).toBe(en.undoNotAllowed);
    expect(undoProblemText("impersonated", en)).toBe(en.undoImpersonated);
    expect(undoProblemText("failed", en)).toBe(en.undoFailed);
  });

  it("has every Undo word in English and German", () => {
    const keys = Object.keys(en).filter((key) => key.startsWith("undo"));
    expect(keys.length).toBeGreaterThan(10);
    for (const key of keys) {
      expect(de[key as keyof typeof de], key).toBeTruthy();
      expect(de[key as keyof typeof de], key).not.toBe(en[key as keyof typeof en]);
    }
  });
});
