import { pmsOperationsClient, pmsOperationsRequestOptions } from "./pmsOperationsClient";

/** One AI app connected to the account (VAY-2514, "Connected AI apps"). */
export type AiAppConnection = {
  id: string;
  userId: string;
  clientId: string;
  /** "Claude", "ChatGPT", "Claude Code", "Codex"; "Unknown app" otherwise. */
  appName: string;
  createdAt: string;
  lastUsedAt: string;
  personName: string | null;
  personEmail: string;
  /** A custom role's name; null for a built-in role, named from roleKey. */
  roleName: string | null;
  roleKey: string;
  mine: boolean;
};

export type AiAppsOverview = {
  connections: AiAppConnection[];
  /** The account owner sees everyone's apps and the on/off switch. */
  owner: boolean;
  connectionsEnabled: boolean;
  accountName: string;
  switchedOff: { at: string | null; byMe: boolean; byName: string | null } | null;
  /** Whether AI apps may connect to this account now (the test-week gate). */
  available: boolean;
  /** The address AI apps add as a connector, when available. */
  mcpAddress: string | null;
};

export function getAiApps(): Promise<AiAppsOverview> {
  return pmsOperationsClient.get("/api/ai/connections", pmsOperationsRequestOptions);
}

/** Whether Settings shows the "Connected AI apps" card. */
export function getAiAppsSettings(): Promise<{ connectionsEnabled: boolean; available: boolean }> {
  return pmsOperationsClient.get("/api/ai/settings", pmsOperationsRequestOptions);
}

/**
 * Whether Settings shows the "AI changes" card (VAY-2559): the list answers while AI changes are
 * on (with them off the route doesn't exist), whoever asks.
 */
export async function hasAiChanges(): Promise<boolean> {
  try {
    await pmsOperationsClient.get("/api/ai/changes?limit=1", pmsOperationsRequestOptions);
    return true;
  } catch {
    return false;
  }
}

export function removeAiApp(connectionId: string): Promise<{ revoked: number }> {
  return pmsOperationsClient.post(
    `/api/ai/connections/${encodeURIComponent(connectionId)}/revoke`,
    {},
    pmsOperationsRequestOptions,
  );
}

/** All of mine, or, for the owner, the whole account's. */
export function removeAllAiApps(scope: "mine" | "account"): Promise<{ revoked: number }> {
  return pmsOperationsClient.post(
    "/api/ai/connections/revoke-all",
    { scope },
    pmsOperationsRequestOptions,
  );
}

export function setAiAppsEnabled(
  connectionsEnabled: boolean,
): Promise<{ connectionsEnabled: boolean }> {
  return pmsOperationsClient.put(
    "/api/ai/settings",
    { connectionsEnabled },
    pmsOperationsRequestOptions,
  );
}
