import { pmsOperationsClient, pmsOperationsRequestOptions } from "./pmsOperationsClient";

/** Why the connect page can't connect this account (VAY-2512). */
export type AiConnectBlock = "not_open" | "switched_off" | "no_access";

export type AiConnectPreview = {
  accountName: string;
  /** A custom role's name; null for a built-in role, named from roleKey. */
  roleName: string | null;
  roleKey: string;
  email: string;
  blocked: AiConnectBlock | null;
};

export function getAiConnectPreview(): Promise<AiConnectPreview> {
  return pmsOperationsClient.get("/api/ai/connect/preview", pmsOperationsRequestOptions);
}

/** The Yes: vayada records it, WorkOS answers where the browser goes next. */
export function connectAiApp(externalAuthId: string): Promise<{ redirectUri: string }> {
  return pmsOperationsClient.post(
    "/api/ai/connect",
    { externalAuthId },
    pmsOperationsRequestOptions,
  );
}
