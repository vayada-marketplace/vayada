import { getAuthCsrfToken } from "./sessionStore";

export type AdminTransferRequest = {
  targetMembershipId: string;
  expectedActorRevision: string;
  expectedTargetRevision: string;
  formerAdmin: {
    roleDefinitionId: string;
    expectedRoleRevision: string;
    propertyAccessMode: "all";
    propertyIds: [];
    permissionOverrides: { grant: []; deny: [] };
    productAccess: { pms: true; booking: true };
  };
};

const PENDING_TRANSFER_KEY = "vayada.pending-admin-transfer.v1";

export class AdminTransferHttpError extends Error {
  constructor(
    readonly status: number,
    code: string,
    /** After a wrong password: tries left before the 15-minute pause. */
    readonly triesLeft?: number,
  ) {
    super(code);
  }
}

export function isTerminalAdminTransferError(error: unknown): boolean {
  return error instanceof AdminTransferHttpError && error.status >= 400 && error.status < 500;
}

async function post<T>(
  path: string,
  transfer: AdminTransferRequest,
  extra: Record<string, string> = {},
): Promise<T> {
  const csrf = getAuthCsrfToken();
  if (!csrf) throw new Error("session_expired");
  const response = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json", "x-vayada-csrf": csrf },
    body: JSON.stringify({ ...extra, transfer }),
  });
  const body = (await response.json().catch(() => null)) as
    | T
    | { error?: string; triesLeft?: unknown }
    | null;
  if (!response.ok) {
    const failure = (typeof body === "object" && body !== null ? body : {}) as {
      error?: string;
      triesLeft?: unknown;
    };
    throw new AdminTransferHttpError(
      response.status,
      failure.error || "transfer_failed",
      typeof failure.triesLeft === "number" ? failure.triesLeft : undefined,
    );
  }
  return body as T;
}

/** "Confirm it's you" with Google: straight to Google, back to /settings/team (VAY-2512). */
export async function startAdminTransfer(transfer: AdminTransferRequest): Promise<void> {
  const result = await post<{ authorizationUrl: string }>("/auth/admin-transfer/start", transfer, {
    method: "google",
  });
  sessionStorage.setItem(PENDING_TRANSFER_KEY, JSON.stringify(transfer));
  window.location.assign(result.authorizationUrl);
}

/**
 * "Confirm it's you" with the password of the signed-in admin. On success the transfer waits in
 * this tab for completePendingAdminTransfer, as after the Google round trip.
 */
export async function confirmAdminTransferWithPassword(
  transfer: AdminTransferRequest,
  password: string,
): Promise<void> {
  await post<{ verified: true }>("/auth/admin-transfer/password", transfer, { password });
  sessionStorage.setItem(PENDING_TRANSFER_KEY, JSON.stringify(transfer));
}

export async function completePendingAdminTransfer(): Promise<
  "transferred" | "idempotent_replay" | "missing"
> {
  const raw = sessionStorage.getItem(PENDING_TRANSFER_KEY);
  if (!raw) return "missing";
  let transfer: AdminTransferRequest;
  try {
    transfer = JSON.parse(raw) as AdminTransferRequest;
  } catch {
    sessionStorage.removeItem(PENDING_TRANSFER_KEY);
    return "missing";
  }
  const result = await post<{ outcome: "transferred" | "idempotent_replay" }>(
    "/auth/admin-transfer/complete",
    transfer,
  );
  if (!result || !["transferred", "idempotent_replay"].includes(result.outcome))
    throw new Error("transfer_response_invalid");
  sessionStorage.removeItem(PENDING_TRANSFER_KEY);
  return result.outcome;
}

export function clearPendingAdminTransfer(): void {
  sessionStorage.removeItem(PENDING_TRANSFER_KEY);
}
