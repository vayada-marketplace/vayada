import { describe, expect, it, vi } from "vitest";

import {
  changesSwitchedOn,
  createCachedAiSwitches,
  switchedOn,
  validSwitchState,
  type AiSwitchRow,
} from "./aiSwitches.js";

const HOTEL = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const every = (surface: AiSwitchRow["surface"], state: AiSwitchRow["state"]): AiSwitchRow => ({
  surface,
  organizationId: null,
  state,
});
const account = (
  surface: AiSwitchRow["surface"],
  state: AiSwitchRow["state"],
  organizationId = HOTEL,
): AiSwitchRow => ({ surface, organizationId, state });
/** As migration 0559 leaves them. */
const STARTING = [every("all", "on"), every("in_app", "on"), every("mcp", "off")];

describe("staff's AI switches (VAY-2510)", () => {
  it("start with the in-app assistant on and AI apps off", () => {
    expect(switchedOn(STARTING, "in_app", HOTEL)).toBe(true);
    expect(switchedOn(STARTING, "mcp", HOTEL)).toBe(false);
  });

  it("turn everything off with the switch for all AI", () => {
    const rows = [every("all", "off"), every("in_app", "on"), every("mcp", "on")];
    expect(switchedOn(rows, "in_app", HOTEL)).toBe(false);
    expect(switchedOn(rows, "mcp", HOTEL)).toBe(false);
  });

  it("count a missing switch as off", () => {
    expect(switchedOn([every("all", "on")], "in_app", HOTEL)).toBe(false);
    expect(switchedOn([every("in_app", "on")], "in_app", HOTEL)).toBe(false);
    expect(switchedOn([], "mcp", HOTEL)).toBe(false);
  });

  it("let only listed accounts in while a surface is 'listed' (the test-accounts gate)", () => {
    const rows = [every("all", "on"), every("mcp", "listed"), account("mcp", "listed")];
    expect(switchedOn(rows, "mcp", HOTEL)).toBe(true);
    expect(switchedOn(rows, "mcp", OTHER)).toBe(false);
    // A listing for another surface doesn't count here.
    const elsewhere = [every("all", "on"), every("mcp", "listed"), account("in_app", "listed")];
    expect(switchedOn(elsewhere, "mcp", HOTEL)).toBe(false);
  });

  it("turn one account off, for all AI or one surface, whatever the switch for everyone says", () => {
    const open = [every("all", "on"), every("in_app", "on"), every("mcp", "on")];
    expect(switchedOn([...open, account("all", "off")], "mcp", HOTEL)).toBe(false);
    expect(switchedOn([...open, account("all", "off")], "in_app", OTHER)).toBe(true);
    expect(switchedOn([...open, account("mcp", "off")], "mcp", HOTEL)).toBe(false);
    expect(switchedOn([...open, account("mcp", "off")], "in_app", HOTEL)).toBe(true);
    // Off beats listed.
    const gated = [
      every("all", "on"),
      every("mcp", "listed"),
      account("all", "off"),
      account("mcp", "listed"),
    ];
    expect(switchedOn(gated, "mcp", HOTEL)).toBe(false);
  });

  it("take only the states each kind of switch has", () => {
    expect(validSwitchState(null, "listed")).toBe(true);
    expect(validSwitchState(null, null)).toBe(false);
    expect(validSwitchState(HOTEL, "on")).toBe(false);
    expect(validSwitchState(HOTEL, null)).toBe(true);
  });
});

describe("staff's switch for AI changes (VAY-2528, migration 0563)", () => {
  /** As migration 0563 leaves them, with AI apps open for everyone. */
  const open = [every("all", "on"), every("in_app", "on"), every("mcp", "on")];

  it("starts off: AI apps read, nobody's AI asks for changes", () => {
    const rows = [...open, every("changes", "off")];
    expect(switchedOn(rows, "mcp", HOTEL)).toBe(true);
    expect(changesSwitchedOn(rows, "mcp", HOTEL)).toBe(false);
    expect(changesSwitchedOn(rows, "in_app", HOTEL)).toBe(false);
    // No row counts as off too.
    expect(changesSwitchedOn(open, "mcp", HOTEL)).toBe(false);
  });

  it("opens changes only for listed accounts while it is 'listed'", () => {
    const rows = [...open, every("changes", "listed"), account("changes", "listed")];
    expect(changesSwitchedOn(rows, "mcp", HOTEL)).toBe(true);
    expect(changesSwitchedOn(rows, "mcp", OTHER)).toBe(false);
    // A listing for AI apps is no listing for changes.
    const appsOnly = [...open, every("changes", "listed"), account("mcp", "listed")];
    expect(changesSwitchedOn(appsOnly, "mcp", HOTEL)).toBe(false);
  });

  it("never opens changes where the surface or all AI is off", () => {
    const changes = every("changes", "on");
    expect(changesSwitchedOn([...open, changes], "mcp", HOTEL)).toBe(true);
    expect(changesSwitchedOn([...open, changes, account("mcp", "off")], "mcp", HOTEL)).toBe(false);
    expect(changesSwitchedOn([...open, changes, account("all", "off")], "mcp", HOTEL)).toBe(false);
    expect(changesSwitchedOn([...open, changes, account("changes", "off")], "mcp", HOTEL)).toBe(
      false,
    );
    const appsOff = [every("all", "on"), every("mcp", "off"), changes];
    expect(changesSwitchedOn(appsOff, "mcp", HOTEL)).toBe(false);
    // Changes off leaves reading alone.
    expect(switchedOn([...open, account("changes", "off")], "mcp", HOTEL)).toBe(true);
  });

  it("lets Concierge's sorting run only where the 'all AI' switch does (VAY-2695)", async () => {
    let rows: AiSwitchRow[] = open;
    let fail = false;
    const switches = createCachedAiSwitches({
      load: async () => {
        if (fail) throw new Error("57P01");
        return rows;
      },
      ttlMs: 0,
      retryMs: 0,
    });
    expect(await switches.allOn(HOTEL)).toBe(true);
    // The assistant's and MCP's own switches don't matter here.
    rows = [every("all", "on"), every("in_app", "off"), every("mcp", "off")];
    expect(await switches.allOn(HOTEL)).toBe(true);
    rows = [every("all", "off")];
    expect(await switches.allOn(HOTEL)).toBe(false);
    rows = [every("all", "on"), account("all", "off")];
    expect(await switches.allOn(HOTEL)).toBe(false);
    rows = [every("all", "listed")];
    expect(await switches.allOn(HOTEL)).toBe(false);
    rows = [every("all", "listed"), account("all", "listed")];
    expect(await switches.allOn(HOTEL)).toBe(true);
    fail = true;
    expect(await switches.allOn(HOTEL)).toBe(false);
  });

  it("reads 'unknown' while the switches can't be read", async () => {
    let fail = false;
    const switches = createCachedAiSwitches({
      load: async () => {
        if (fail) throw new Error("57P01");
        return [...open, every("changes", "on")];
      },
      ttlMs: 0,
      retryMs: 0,
    });
    expect(await switches.changesState("mcp", HOTEL)).toBe("on");
    fail = true;
    expect(await switches.changesState("mcp", HOTEL)).toBe("unknown");
  });
});

describe("reading the switches (VAY-2510)", () => {
  it("reads the table once per 10 s, shared by the calls waiting for it", async () => {
    let now = 0;
    const load = vi.fn(async () => STARTING);
    const switches = createCachedAiSwitches({ load, now: () => now });
    await Promise.all([switches.isOn("in_app", HOTEL), switches.isOn("mcp", HOTEL)]);
    expect(load).toHaveBeenCalledOnce();
    now = 9_999;
    await switches.isOn("in_app", HOTEL);
    expect(load).toHaveBeenCalledOnce();
    now = 10_000;
    await switches.isOn("in_app", HOTEL);
    expect(load).toHaveBeenCalledTimes(2);
    // A staff change in this task is read at the next call.
    switches.invalidate();
    await switches.isOn("in_app", HOTEL);
    expect(load).toHaveBeenCalledTimes(3);
  });

  it("never stores a read that started before a staff change", async () => {
    let release!: (rows: readonly AiSwitchRow[]) => void;
    const load = vi
      .fn<() => Promise<readonly AiSwitchRow[]>>()
      .mockImplementationOnce(() => new Promise((resolve) => (release = resolve)))
      .mockResolvedValue([every("all", "on"), every("in_app", "off"), every("mcp", "off")]);
    const switches = createCachedAiSwitches({ load });
    const before = switches.state("in_app", HOTEL);
    // Staff switch the in-app assistant off while the first read is still running.
    switches.invalidate();
    expect(await switches.state("in_app", HOTEL)).toBe("off");
    release(STARTING);
    expect(await before).toBe("on");
    // The old answer did not replace the newer one.
    expect(await switches.state("in_app", HOTEL)).toBe("off");
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("counts a read that hangs as failed after 2 s", async () => {
    vi.useFakeTimers();
    try {
      const switches = createCachedAiSwitches({ load: () => new Promise(() => {}) });
      const reading = switches.state("in_app", HOTEL);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(await reading).toBe("unknown");
    } finally {
      vi.useRealTimers();
    }
  });

  it("counts everything as off while the table can't be read, and tries again after 2 s", async () => {
    let now = 0;
    const onError = vi.fn();
    const load = vi
      .fn<() => Promise<readonly AiSwitchRow[]>>()
      .mockRejectedValueOnce(new Error("database down"))
      .mockResolvedValue(STARTING);
    const switches = createCachedAiSwitches({ load, now: () => now, onError });
    expect(await switches.isOn("in_app", HOTEL)).toBe(false);
    expect(await switches.state("in_app", HOTEL)).toBe("unknown");
    expect(onError).toHaveBeenCalledOnce();
    now = 1_999;
    expect(await switches.isOn("in_app", HOTEL)).toBe(false);
    expect(load).toHaveBeenCalledOnce();
    now = 2_000;
    expect(await switches.isOn("in_app", HOTEL)).toBe(true);
  });
});
