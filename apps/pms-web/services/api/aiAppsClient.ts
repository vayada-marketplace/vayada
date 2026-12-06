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

/** What AI apps may also see, set by the account owner for every AI app (VAY-2529). */
export type GuestDataKind = "finance" | "guest_names" | "guest_text" | "contact_details";
export const GUEST_DATA_KINDS: readonly GuestDataKind[] = [
  "finance",
  "guest_names",
  "guest_text",
  "contact_details",
];
/** A kind that is on: when, and who turned it on. */
export type GuestDataSwitch = { at: string; byMe: boolean; byName: string | null };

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
  /** VAY-2529: null for a kind that is off. Absent from an API without it. */
  guestData?: Record<GuestDataKind, GuestDataSwitch | null>;
  /** The kinds on that this person's own AI apps get, by the person's own rights. */
  guestDataForMe?: GuestDataKind[];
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

/** The owner turns one kind of guest data on or off (VAY-2529); 409 while its pair is on. */
export function setGuestData(
  kind: GuestDataKind,
  on: boolean,
): Promise<{ kind: GuestDataKind; on: boolean; switch: GuestDataSwitch | null }> {
  return pmsOperationsClient.put(
    "/api/ai/settings/guest-data",
    { kind, on },
    pmsOperationsRequestOptions,
  );
}
