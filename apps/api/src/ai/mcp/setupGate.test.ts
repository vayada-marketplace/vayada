import { describe, expect, it } from "vitest";

import type { AiSwitchReading } from "../limits/aiSwitches.js";
import { mayRunChange } from "./mcpChanges.js";

const switches = (changes: AiSwitchReading, setup?: AiSwitchReading) => ({
  changesState: async () => changes,
  ...(setup ? { setupState: async () => setup } : {}),
});

describe("staff's switches for a new hotel's setup changes (VAY-2725, decision 4)", () => {
  it("lets every change run where the changes switch is on", async () => {
    expect(await mayRunChange(switches("on"), "org", {})).toBe(true);
    expect(await mayRunChange(switches("on"), "org", { setupOnly: true })).toBe(true);
  });

  it("lets only setup changes run where only MCP is on", async () => {
    expect(await mayRunChange(switches("off", "on"), "org", { setupOnly: true })).toBe(true);
    expect(await mayRunChange(switches("off", "on"), "org", {})).toBe(false);
  });

  it("lets nothing run where MCP is off or a switch can't be read", async () => {
    for (const [changes, setup] of [
      ["off", "off"],
      ["unknown", "unknown"],
      ["off", "unknown"],
    ] as const) {
      expect(await mayRunChange(switches(changes, setup), "org", { setupOnly: true })).toBe(false);
    }
    // Without the MCP reading (an older wiring): as before, only the changes switch.
    expect(await mayRunChange(switches("off"), "org", { setupOnly: true })).toBe(false);
  });
});
