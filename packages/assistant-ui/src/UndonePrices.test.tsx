import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { AssistantApi, UndoView } from "./assistantApi";
import { assistantMessagesFor } from "./assistantMessages";
import { UndonePrices } from "./UndonePrices";
import { UndoRow, type UndoControl } from "./UndoRow";

const m = assistantMessagesFor("en").change;
const control = (undo: UndoView): UndoControl => ({
  undo,
  busy: false,
  problem: null,
  problemKind: "undo",
  press: vi.fn(),
  pressRedo: vi.fn(),
});
const available: UndoView = {
  state: "available",
  until: "2026-12-15T10:05:00.000Z",
  undoneAt: null,
  what: "prices",
};

describe("a price change's Undo on the card (VAY-2641)", () => {
  it("says under Undo what it puts back, and gives the charges statement where the hotel needs it", () => {
    const plain = renderToStaticMarkup(<UndoRow control={control(available)} m={m} locale="en" />);
    expect(plain).toContain(m.undoPricesNote);
    expect(plain).not.toContain(m.undoChargesStatement);
    const statement = renderToStaticMarkup(
      <UndoRow control={control({ ...available, chargesStatement: true })} m={m} locale="en" />,
    );
    // The statement right under the button, then what Undo puts back.
    const at = statement.indexOf(m.undoChargesStatement);
    expect(at).toBeGreaterThan(statement.indexOf(">Undo<"));
    expect(statement.indexOf(m.undoPricesNote)).toBeGreaterThan(at);
    // Other changes: neither.
    const other = renderToStaticMarkup(
      <UndoRow control={control({ ...available, what: undefined })} m={m} locale="en" />,
    );
    expect(other).not.toContain(m.undoPricesNote);
  });

  it("says how many came back, offers the ones that stayed, and that prices have no Redo", () => {
    const api = { priceNames: vi.fn() } as unknown as AssistantApi;
    const undone = (kept: number): Parameters<typeof UndonePrices>[0]["undo"] => ({
      state: "undone",
      until: null,
      undoneAt: "2026-12-09T10:40:00.000Z",
      what: "prices",
      prices: { restored: 692 - kept, kept, keptCells: [] },
    });
    const some = renderToStaticMarkup(
      <UndonePrices api={api} propertyId="p" undo={undone(12)} time="10:40" m={m} locale="en" />,
    );
    expect(some).toContain(
      "Undone at 10:40. 680 of 692 prices are back. 12 that someone changed since stay as they set them.",
    );
    expect(some).toContain('aria-expanded="false"');
    expect(some).toContain("See the 12 that stay");
    expect(some).toContain("Prices have no Redo: ask the AI again if you still want this change.");
    const all = renderToStaticMarkup(
      <UndonePrices api={api} propertyId="p" undo={undone(0)} time="10:40" m={m} locale="en" />,
    );
    expect(all).toContain("All 692 prices are back to how they were before.");
    expect(all).not.toContain("that stay");
    // Names are read only when the list is opened.
    expect(api.priceNames).not.toHaveBeenCalled();
  });
});
