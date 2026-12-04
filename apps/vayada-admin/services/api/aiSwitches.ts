import { apiClient } from "./client";

/**
 * VAY-2510: vayada staff switch AI off or on (GET/PUT /api/platform/admin/ai-switches): all AI,
 * AI apps over MCP, the in-app assistant, AI changes (VAY-2528: an AI may ask for a change only
 * where its surface and this switch are on), and the same for one hotel account. A change reaches
 * every API task within 10 seconds. The env flags still decide whether a surface exists at all.
 */
export type AiSwitchSurface = "all" | "mcp" | "in_app" | "changes";
/** For every account: on, off or listed (only listed accounts). For one account: off or listed. */
export type AiSwitchState = "on" | "off" | "listed";

export type AiSwitch = {
  surface: AiSwitchSurface;
  /** Null: the switch for every account. */
  organizationId: string | null;
  state: AiSwitchState;
  /** The account's name; null for a switch that covers every account. */
  accountName: string | null;
  reason: string;
  updatedAt: string;
};

const BASE = "/api/platform/admin/ai-switches";

export const aiSwitchesService = {
  list: () => apiClient.get<{ switches: AiSwitch[] }>(BASE),
  /** state null removes an account's switch. The server keeps the reason in the audit log. */
  set: (input: {
    surface: AiSwitchSurface;
    organizationId: string | null;
    state: AiSwitchState | null;
    reason: string;
  }) => apiClient.put<{ switches: AiSwitch[] }>(BASE, input),
};

export const SURFACES: readonly AiSwitchSurface[] = ["all", "mcp", "in_app", "changes"];

export const SURFACE_LABEL: Record<AiSwitchSurface, string> = {
  all: "All AI",
  mcp: "AI apps (MCP)",
  in_app: "In-app assistant",
  changes: "AI changes",
};

export const SURFACE_NOTE: Record<AiSwitchSurface, string> = {
  all: "Every AI feature, for every hotel account",
  mcp: "ChatGPT, Claude and other AI apps connected to vayada",
  in_app: "The assistant inside the PMS",
  changes: "AI asks for changes; the person taps Yes in vayada",
};

/** How a state reads for every account, or for one account. */
export function stateLabel(state: AiSwitchState, forAccount: boolean): string {
  if (state === "on") return "On";
  if (state === "off") return "Off";
  return forAccount ? "On the list" : "Only listed accounts";
}

/** The switch for every account on this surface; a missing one counts as off on the server. */
export function surfaceSwitch(switches: readonly AiSwitch[], surface: AiSwitchSurface): AiSwitch {
  return (
    switches.find((item) => item.surface === surface && item.organizationId === null) ?? {
      surface,
      organizationId: null,
      state: "off",
      accountName: null,
      reason: "No switch set: counts as off",
      updatedAt: "",
    }
  );
}

/** Each hotel account's own switches, by account name, then all/MCP/in-app/changes. */
export function accountSwitches(switches: readonly AiSwitch[]): AiSwitch[] {
  return switches
    .filter((item) => item.organizationId !== null)
    .sort(
      (a, b) =>
        (a.accountName ?? "").localeCompare(b.accountName ?? "") ||
        SURFACES.indexOf(a.surface) - SURFACES.indexOf(b.surface),
    );
}

/** What an AI surface does for an account, from the switches (as the server decides). */
export function surfaceOnFor(
  switches: readonly AiSwitch[],
  surface: Exclude<AiSwitchSurface, "all" | "changes">,
  organizationId: string,
): boolean {
  for (const scope of ["all", surface] as const) {
    const everyone = switches.find((s) => s.surface === scope && s.organizationId === null);
    const own = switches.find((s) => s.surface === scope && s.organizationId === organizationId);
    if (!everyone || everyone.state === "off") return false;
    if (own?.state === "off") return false;
    if (everyone.state === "listed" && own?.state !== "listed") return false;
  }
  return true;
}
