import { describe, expect, it } from "vitest";
import {
  accountSwitches,
  stateLabel,
  surfaceOnFor,
  surfaceSwitch,
  type AiSwitch,
} from "./aiSwitches";

const HOTEL = "6f1c2a4e-0000-4000-8000-000000000001";
const OTHER = "6f1c2a4e-0000-4000-8000-000000000002";
const row = (overrides: Partial<AiSwitch>): AiSwitch => ({
  surface: "all",
  organizationId: null,
  state: "on",
  accountName: null,
  reason: "test",
  updatedAt: "2026-12-01T10:00:00.000Z",
  ...overrides,
});
const STARTING = [
  row({ surface: "all", state: "on" }),
  row({ surface: "in_app", state: "on" }),
  row({ surface: "mcp", state: "off" }),
];

describe("AI switches for vayada staff (VAY-2510)", () => {
  it("reads the starting switches: in-app on, AI apps off", () => {
    expect(surfaceOnFor(STARTING, "in_app", HOTEL)).toBe(true);
    expect(surfaceOnFor(STARTING, "mcp", HOTEL)).toBe(false);
  });

  it("opens AI apps only for listed accounts in the test week", () => {
    const switches = [
      row({ surface: "all", state: "on" }),
      row({ surface: "mcp", state: "listed" }),
      row({ surface: "mcp", organizationId: HOTEL, state: "listed", accountName: "Test Hotel" }),
    ];
    expect(surfaceOnFor(switches, "mcp", HOTEL)).toBe(true);
    expect(surfaceOnFor(switches, "mcp", OTHER)).toBe(false);
  });

  it("turns one account off everywhere, and everything off with All AI", () => {
    const accountOff = [
      ...STARTING,
      row({ surface: "all", organizationId: HOTEL, state: "off", accountName: "Test Hotel" }),
    ];
    expect(surfaceOnFor(accountOff, "in_app", HOTEL)).toBe(false);
    expect(surfaceOnFor(accountOff, "in_app", OTHER)).toBe(true);
    const allOff = [row({ surface: "all", state: "off" }), row({ surface: "in_app", state: "on" })];
    expect(surfaceOnFor(allOff, "in_app", OTHER)).toBe(false);
  });

  it("treats a missing switch as off, as the server does", () => {
    expect(surfaceSwitch([], "mcp").state).toBe("off");
    expect(surfaceOnFor([row({ surface: "all", state: "on" })], "in_app", HOTEL)).toBe(false);
  });

  it("labels states for every account and for one", () => {
    expect(stateLabel("listed", false)).toBe("Only listed accounts");
    expect(stateLabel("listed", true)).toBe("On the list");
    expect(stateLabel("off", true)).toBe("Off");
  });

  it("orders account switches by name, then All AI, AI apps, in-app", () => {
    const sorted = accountSwitches([
      row({ surface: "in_app", organizationId: OTHER, state: "off", accountName: "Beta" }),
      row({ surface: "mcp", organizationId: HOTEL, state: "listed", accountName: "Alpha" }),
      row({ surface: "all", organizationId: OTHER, state: "off", accountName: "Beta" }),
      row({ surface: "all", state: "on" }),
    ]);
    expect(sorted.map((item) => `${item.accountName}:${item.surface}`)).toEqual([
      "Alpha:mcp",
      "Beta:all",
      "Beta:in_app",
    ]);
  });
});
