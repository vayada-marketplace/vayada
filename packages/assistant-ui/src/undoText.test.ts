import { describe, expect, it } from "vitest";

import type { UndoView } from "./assistantApi";
import { assistantMessagesFor } from "./assistantMessages";
import {
  affectsBookings,
  canPressUndo,
  dateTimeOf,
  undonePricesText,
  undoNote,
  undoPricesNote,
  undoProblemText,
  undoUntilText,
} from "./undoText";

const en = assistantMessagesFor("en").change;
const de = assistantMessagesFor("de").change;
const view = (state: UndoView["state"], until: string | null = null): UndoView => ({
  state,
  until,
  undoneAt: null,
});

describe("Undo's words (VAY-2559)", () => {
  it("notes that bookings made in the meantime stay, only for changes to what can be booked (VAY-2642)", () => {
    for (const action of [
      "room_block_create@1",
      "room_block_release",
      "room_status_set@1",
      "booking_room_move@1",
    ]) {
      expect(affectsBookings(action), action).toBe(true);
    }
    for (const action of ["booking_note_add@1", "thread_mark_done@1", "booking_check_in@1", ""]) {
      expect(affectsBookings(action), action).toBe(false);
    }
    expect(en.undoBookingsNote).toBe(
      "Undo can't take back bookings made on booking sites in the meantime.",
    );
    expect(de.redoBookingsNote).toMatch(/^Wiederholen nimmt keine Buchungen zurück/);
  });

  it("can be pressed while never pressed, or when the last press changed nothing", () => {
    expect(["available", "failed"].map((s) => canPressUndo(view(s as never)))).toEqual([
      true,
      true,
    ]);
    // Not after an undo nobody can tell went through: the person checks it in vayada.
    for (const state of ["running", "undone", "changed", "unsure", "too_late"] as const) {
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

  it("says the same for a Redo in its own words", () => {
    expect(undoNote(view("available"), en, "redo")).toBeNull();
    expect(undoNote(view("changed"), en, "redo")).toEqual({
      text: en.redoChanged,
      tone: "warning",
    });
    expect(undoNote(view("too_late"), en, "redo")?.text).toBe(en.redoTooLate);
    expect(undoProblemText("unknown", en, "redo")).toBe(en.redoUnknown);
    expect(undoProblemText("not_allowed", en, "redo")).toBe(en.redoNotAllowed);
    expect(undoProblemText("impersonated", en, "redo")).toBe(en.redoImpersonated);
    expect(undoProblemText("failed", en, "redo")).toBe(en.redoFailed);
  });

  it("says what a price change's Undo puts back, and how many came back after it (VAY-2641)", () => {
    const prices = { ...view("available"), what: "prices" as const };
    expect(undoPricesNote(prices, en)).toBe(
      "Undo puts back the prices this change set. A price someone changed since stays as they set it. Guests who booked in the meantime keep the price they booked. Prices have no Redo.",
    );
    expect(undoPricesNote({ ...prices, what: "min_stays" }, en)).toBe(en.undoMinStaysNote);
    expect(undoPricesNote(view("available"), en)).toBeNull();
    expect(en.undoChargesStatement).toBe(
      "By undoing, you confirm these prices include all mandatory taxes and fees.",
    );
    // Its prices changed since, or not sure: about the prices.
    expect(undoNote({ ...prices, state: "changed" }, en)?.text).toBe(
      "Not undone. Someone changed every one of these prices since, so vayada left them as they set them.",
    );
    expect(undoNote({ ...prices, state: "unsure" }, en)?.text).toBe(en.undoPricesUnsure);
    const back = (restored: number, kept: number) => ({ restored, kept, keptCells: [] });
    expect(undonePricesText(back(692, 0), "prices", "10:40", en)).toBe(
      "Undone at 10:40. All 692 prices are back to how they were before.",
    );
    expect(undonePricesText(back(680, 12), "prices", "10:40", en)).toBe(
      "Undone at 10:40. 680 of 692 prices are back. 12 that someone changed since stay as they set them.",
    );
    expect(undonePricesText(back(20, 0), "prices_and_min_stays", "10:40", en)).toBe(
      "Undone at 10:40. All 20 prices and minimum stays are back to how they were before.",
    );
    expect(undonePricesText(back(1, 0), "prices", "10:40", en)).toBe(
      "Undone at 10:40. The price is back to how it was before.",
    );
    expect(undonePricesText(back(1, 0), "min_stays", "10:40", en)).toBe(
      "Undone at 10:40. The minimum stay is back to how it was before.",
    );
    // Exactly one stayed: singular.
    expect(undonePricesText(back(46, 1), "prices", "10:40", en)).toBe(
      "Undone at 10:40. 46 of 47 prices are back. 1 that someone changed since stays as they set it.",
    );
    expect(undonePricesText(back(46, 1), "prices", "10:40", de)).toBe(
      "Um 10:40 rückgängig gemacht. 46 von 47 Preise sind wieder so wie vorher. Einer, den jemand seitdem geändert hat, bleibt so, wie er gesetzt wurde.",
    );
    expect(undonePricesText(back(680, 12), "prices", "10:40", de)).toBe(
      "Um 10:40 rückgängig gemacht. 680 von 692 Preise sind wieder so wie vorher. 12, die jemand seitdem geändert hat, bleiben so, wie sie gesetzt wurden.",
    );
  });

  it("has every Undo and Redo word in English and German", () => {
    const keys = Object.keys(en).filter((key) => key.startsWith("undo") || key.startsWith("redo"));
    expect(keys.length).toBeGreaterThan(20);
    for (const key of keys) {
      expect(de[key as keyof typeof de], key).toBeTruthy();
      expect(de[key as keyof typeof de], key).not.toBe(en[key as keyof typeof en]);
    }
  });
});
