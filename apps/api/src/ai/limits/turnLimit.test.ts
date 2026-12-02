import { describe, expect, it, vi } from "vitest";

import { createCachedAiSwitches } from "./aiSwitches.js";
import { ALL_ON } from "./limits.fixtures.js";
import { createTurnAdmission } from "./turnLimit.js";

const OWNER = {
  organizationId: "11111111-1111-4111-8111-111111111111",
  userId: "33333333-3333-4333-8333-333333333333",
};
const switches = (rows = ALL_ON) => createCachedAiSwitches({ load: async () => rows, ttlMs: 0 });
/** 2026-12-14 16:20 UTC. */
const NOW = Date.UTC(2026, 11, 14, 16, 20);

describe("the in-app assistant's own limit (VAY-2510)", () => {
  it("lets 50 questions a day through per person, counted from the start of the UTC day", async () => {
    const turnsSince = vi.fn(async () => 49);
    const admit = createTurnAdmission({ switches: switches(), turnsSince, now: () => NOW });
    expect(await admit(OWNER)).toBe("ok");
    expect(turnsSince).toHaveBeenCalledWith(OWNER.userId, new Date(Date.UTC(2026, 11, 14)));
    turnsSince.mockResolvedValue(50);
    expect(await admit(OWNER)).toBe("daily_limit");
  });

  it("refuses as AI off while staff have the in-app assistant switched off", async () => {
    const turnsSince = vi.fn(async () => 0);
    const off = switches([
      { surface: "all", organizationId: null, state: "on" },
      { surface: "in_app", organizationId: null, state: "on" },
      { surface: "in_app", organizationId: OWNER.organizationId, state: "off" },
    ]);
    const admit = createTurnAdmission({ switches: off, turnsSince });
    expect(await admit(OWNER)).toBe("unavailable");
    expect(turnsSince).not.toHaveBeenCalled();
  });

  it("asks to try again, never says AI is off, while the switches can't be read", async () => {
    const admit = createTurnAdmission({
      switches: createCachedAiSwitches({
        load: () => Promise.reject(new Error("pool timeout")),
        ttlMs: 0,
        retryMs: 0,
      }),
      turnsSince: async () => 0,
    });
    expect(await admit(OWNER)).toBe("busy");
  });

  it("asks to wait, never runs uncounted, when the questions can't be counted", async () => {
    const admit = createTurnAdmission({
      switches: switches(),
      turnsSince: async () => {
        throw new Error("pool timeout");
      },
    });
    expect(await admit(OWNER)).toBe("busy");
  });
});
