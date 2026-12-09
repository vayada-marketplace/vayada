import { describe, expect, it } from "vitest";

import type { AiChangeListItem } from "./assistantApi";
import { aiChangesMessagesFor } from "./aiChangesMessages";
import { fromOf, personOf, statusOf, undoShortNote, whenOf } from "./aiChangesText";

const m = aiChangesMessagesFor("en");
const NOW = new Date(2026, 11, 4, 16, 0);

const item = (overrides: Partial<AiChangeListItem> = {}): AiChangeListItem => ({
  id: "c1",
  state: "done",
  surface: "in_app",
  propertyId: "p1",
  userId: "u1",
  userName: "Anna Test",
  appName: null,
  action: "room_block_create",
  createdAt: new Date(2026, 11, 4, 14, 5).toISOString(),
  answerBy: null,
  finishedAt: new Date(2026, 11, 4, 14, 5).toISOString(),
  title: "Blocked room 12 for 3 nights",
  undo: { state: "available", until: new Date(2026, 11, 11, 14, 5).toISOString(), undoneAt: null },
  mine: true,
  ...overrides,
});

describe("Settings › AI changes rows (VAY-2559)", () => {
  it("says when: today, yesterday, then the day", () => {
    expect(whenOf(new Date(2026, 11, 4, 14, 5).toISOString(), "en", m, NOW)).toBe("Today 14:05");
    expect(whenOf(new Date(2026, 11, 3, 18, 2).toISOString(), "en", m, NOW)).toBe(
      "Yesterday 18:02",
    );
    expect(whenOf(new Date(2026, 11, 1, 16, 20).toISOString(), "en", m, NOW)).toBe(
      "Tue 1 Dec 16:20",
    );
    // ICU adds a comma after the weekday when the year is shown, and versions differ.
    expect(whenOf(new Date(2025, 11, 1, 16, 20).toISOString(), "en", m, NOW)).toMatch(
      /^Mon,? 1 Dec 2025 16:20$/,
    );
    expect(whenOf("x", "en", m, NOW)).toBe("");
  });

  it("names whom it was for and where it was asked", () => {
    expect(personOf(item(), m)).toBe("You");
    expect(personOf(item({ mine: false }), m)).toBe("Anna Test");
    expect(personOf(item({ mine: false, userName: null }), m)).toBe("Someone else");
    expect(fromOf(item(), m)).toBe("Ask AI");
    expect(fromOf(item({ surface: "mcp", appName: "Claude" }), m)).toBe("Claude");
    expect(fromOf(item({ surface: "mcp", appName: null }), m)).toBe("AI app");
  });

  it("shows how each change stands, and who must answer one that waits", () => {
    expect(statusOf(item(), m, "en")).toEqual({ label: "Done", tone: "green" });
    const undoneAt = new Date(2026, 11, 4, 9, 30).toISOString();
    expect(statusOf(item({ undo: { state: "undone", until: null, undoneAt } }), m, "en")).toEqual({
      label: "Undone 09:30",
      tone: "grey",
    });
    // An undone price change some of whose prices stayed (VAY-2641): how many, under the pill.
    const prices = (kept: number) => ({ restored: 680, kept, keptCells: [] });
    expect(
      statusOf(
        item({ undo: { state: "undone", until: null, undoneAt, prices: prices(12) } }),
        m,
        "en",
      ),
    ).toEqual({ label: "Undone 09:30", tone: "grey", note: "12 stayed: changed since" });
    expect(
      statusOf(
        item({ undo: { state: "undone", until: null, undoneAt, prices: prices(0) } }),
        m,
        "en",
      ),
    ).toEqual({ label: "Undone 09:30", tone: "grey" });
    // Undone, then redone: done again, at the Redo's time.
    const redoneAt = new Date(2026, 11, 4, 9, 45).toISOString();
    const redo = { state: "undone" as const, until: null, undoneAt: redoneAt };
    expect(
      statusOf(item({ undo: { state: "undone", until: null, undoneAt, redo } }), m, "en"),
    ).toEqual({ label: "Redone 09:45", tone: "green" });
    expect(
      statusOf(
        item({
          undo: { state: "undone", until: null, undoneAt, redo: { ...redo, state: "available" } },
        }),
        m,
        "en",
      ).label,
    ).toBe("Undone 09:30");
    expect(statusOf(item({ state: "needs_answer", undo: null }), m, "en")).toEqual({
      label: "Waiting for an answer",
      tone: "amber",
    });
    expect(
      statusOf(
        item({ state: "needs_answer", undo: null, mine: false, userName: "Marco" }),
        m,
        "en",
      ),
    ).toMatchObject({ note: "Only Marco can answer" });
    expect(
      statusOf(item({ state: "needs_answer", undo: null, mine: false, userName: null }), m, "en")
        .note,
    ).toBe(m.status.onlyTheyAnswer);
    expect(statusOf(item({ state: "declined" }), m, "en").label).toBe("Not done: you said no");
    expect(statusOf(item({ state: "declined", mine: false }), m, "en").label).toBe(
      "Not done: the answer was no",
    );
    expect(statusOf(item({ state: "failed" }), m, "en").tone).toBe("red");
  });

  it("gives Undo a short note in a row", () => {
    const at = { until: null, undoneAt: null };
    expect(undoShortNote({ state: "available", ...at }, m)).toBeNull();
    expect(undoShortNote({ state: "too_late", ...at }, m)).toEqual({
      text: "Too late to undo",
      tone: "grey",
    });
    expect(undoShortNote({ state: "changed", ...at }, m)?.text).toBe("Not undone: changed since");
    expect(undoShortNote({ state: "failed", ...at }, m)?.tone).toBe("red");
    expect(undoShortNote({ state: "changed", ...at }, m, "redo")?.text).toBe(
      "Not redone: changed since",
    );
    expect(undoShortNote({ state: "too_late", ...at }, m, "redo")?.text).toBe("Too late to redo");
  });

  it("has German words for every English one", () => {
    const de = aiChangesMessagesFor("de-DE");
    expect(de.title).toBe("KI-Änderungen");
    expect(Object.keys(de.status).sort()).toEqual(Object.keys(m.status).sort());
    expect(Object.keys(de.redoShort).sort()).toEqual(Object.keys(m.redoShort).sort());
    expect(de.change.undo).toBe("Rückgängig");
    expect(aiChangesMessagesFor("fr").title).toBe("AI changes");
  });
});
