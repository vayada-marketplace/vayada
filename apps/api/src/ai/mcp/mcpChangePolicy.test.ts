// VAY-2663 (decision 279a): every MCP change action says what it reaches past vayada, so its
// openWorldHint, the guest-text guard and the account caps can't miss a new one.
import { describe, expect, it } from "vitest";

import { CHANGE_ACTIONS } from "../actions/registry.js";
import {
  MCP_CHANGE_REACH,
  MCP_GUEST_CHANGES_PER_DAY,
  MCP_GUEST_TEXT_GUARD_MS,
  MCP_MONEY_CEILING,
  MCP_MONEY_CHANGES_PER_DAY,
  reachesOutside,
  reachOf,
  withinMoneyCeiling,
} from "./mcpChangePolicy.js";

describe("what an MCP change reaches (VAY-2663)", () => {
  it("names exactly the change actions offered on MCP", () => {
    const onMcp = CHANGE_ACTIONS.filter((action) => action.surfaces.includes("mcp")).map(
      (action) => action.name,
    );
    expect(Object.keys(MCP_CHANGE_REACH).sort()).toEqual([...new Set(onMcp)].sort());
    expect(onMcp).toHaveLength(28);
  });

  it("marks money, guests and the channels as reaching past vayada", () => {
    expect(reachOf("booking_mark_paid")).toMatchObject({ money: true });
    expect(reachOf("booking_cancel")).toMatchObject({ money: true, guests: true, channels: true });
    expect(reachOf("inbox_message_send")).toMatchObject({ guests: true });
    expect(reachesOutside("room_block_create")).toBe(true);
    for (const inside of ["booking_note_add", "room_status_set", "inbox_reply_draft_save"]) {
      expect(reachesOutside(inside), inside).toBe(false);
    }
    // An action the table doesn't know reaches nothing: it is never offered on MCP.
    expect(reachOf("not_an_action")).toEqual({});
  });

  it("keeps the caps and the guard as decided, and money under its ceiling", () => {
    expect(MCP_GUEST_TEXT_GUARD_MS).toBe(24 * 60 * 60 * 1000);
    expect([MCP_MONEY_CHANGES_PER_DAY, MCP_GUEST_CHANGES_PER_DAY]).toEqual([3, 10]);
    expect(MCP_MONEY_CEILING["EUR"]).toBe("500");
    expect(withinMoneyCeiling({ amountDecimal: "500.00", currency: "EUR" })).toBe(true);
    expect(withinMoneyCeiling({ amountDecimal: "-500.00", currency: "EUR" })).toBe(true);
    expect(withinMoneyCeiling({ amountDecimal: "500.01", currency: "EUR" })).toBe(false);
    expect(withinMoneyCeiling({ amountDecimal: "10.00", currency: "BRL" })).toBe(false);
    expect(withinMoneyCeiling({ amountDecimal: "ten", currency: "EUR" })).toBe(false);
  });
});
