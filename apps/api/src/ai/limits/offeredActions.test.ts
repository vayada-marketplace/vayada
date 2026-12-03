import type { RequestContext } from "@vayada/backend-auth";
import { describe, expect, it } from "vitest";

import { ACTION_ERROR_CODES, AI_LIMIT_ERROR_CODES, offeredActions } from "./index.js";
import { testLimits } from "./limits.fixtures.js";

const ORG = "11111111-1111-4111-8111-111111111111";
const context = (channel: "mcp" | "in_app" | undefined) =>
  ({
    actor: { internalUserId: "33333333-3333-4333-8333-333333333333" },
    selectedOrganization: { organizationId: ORG },
    membership: { permissions: ["pms.room_status.read", "pms.calendar.read"] },
    delegation: channel ? { channel, toolCallId: "t" } : undefined,
  }) as unknown as RequestContext;

describe("the tools an AI app is offered (VAY-2510, for VAY-2515's tool list)", () => {
  it("offers the user's actions while AI is on there", async () => {
    const names = (await offeredActions(context("mcp"), testLimits())).map((a) => a.name);
    expect(names).toEqual(["rooms_list", "calendar_days", "why_not_bookable"]);
  });

  it("offers none while staff have AI apps switched off, or to a context that isn't delegated", async () => {
    const mcpOff = testLimits({
      rows: [
        { surface: "all", organizationId: null, state: "on" },
        { surface: "in_app", organizationId: null, state: "on" },
        { surface: "mcp", organizationId: null, state: "off" },
      ],
    });
    expect(await offeredActions(context("mcp"), mcpOff)).toEqual([]);
    expect(await offeredActions(context("in_app"), mcpOff)).not.toEqual([]);
    expect(await offeredActions(context(undefined), testLimits())).toEqual([]);
  });

  it("names every error code the limits add among the runner's codes", () => {
    for (const code of AI_LIMIT_ERROR_CODES) expect(ACTION_ERROR_CODES).toContain(code);
  });
});
