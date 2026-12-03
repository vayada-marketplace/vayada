import { createAiCallLimits, type AiCallLimits, type AiLimitSettings } from "./aiCallLimits.js";
import type { AiSwitchRow } from "./aiSwitches.js";
import { createCachedAiSwitches } from "./aiSwitches.js";

/** Every switch on, as after migration 0559 with MCP opened. */
export const ALL_ON: readonly AiSwitchRow[] = [
  { surface: "all", organizationId: null, state: "on" },
  { surface: "mcp", organizationId: null, state: "on" },
  { surface: "in_app", organizationId: null, state: "on" },
];

/**
 * AI call limits for tests: switches from `rows` (all on by default), no calls yet today, and the
 * given limits over limits too high to reach.
 */
export function testLimits(
  options: {
    rows?: readonly AiSwitchRow[];
    settings?: Partial<AiLimitSettings>;
    now?: () => number;
  } = {},
): AiCallLimits {
  return createAiCallLimits({
    switches: createCachedAiSwitches({ load: async () => options.rows ?? ALL_ON, ttlMs: 0 }),
    dailyCount: async () => 0,
    settings: {
      perConnectionPerMinute: 1_000_000,
      perConnectionPerDay: 1_000_000,
      perAccountPerMinute: 1_000_000,
      mcpPerMinute: 1_000_000,
      inFlight: 1_000,
      pricingInFlight: 1_000,
      mcpInFlight: 1_000,
      ...options.settings,
    },
    summaryEveryMs: 0,
    ...(options.now ? { now: options.now } : {}),
  });
}
