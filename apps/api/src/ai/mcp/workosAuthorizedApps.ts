/**
 * VAY-2513: deletes a person's grant for one AI app at WorkOS, so its refresh tokens stop working
 * there too. WorkOS revokes per person and app across all their accounts, so the upkeep job calls
 * this only once the person has no live vayada connection left for that app.
 *
 * `@workos-inc/node` 10.10 has no method for it (12.3 does), so this is the REST call:
 * `DELETE /user_management/users/{user}/authorized_applications/{id or client_id}`. The client-id
 * form with a Client ID Metadata Document URL comes from the WorkOS reference and the VAY-2500
 * spike; it is first exercised for real in the MCP test week.
 */
export type WorkOSAuthorizedAppRevoker = {
  revoke(input: { workosUserId: string; clientId: string }): Promise<void>;
};

const WORKOS_API = "https://api.workos.com";
const TIMEOUT_MS = 5_000;

export function createWorkOSAuthorizedAppRevoker(config: {
  apiKey: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}): WorkOSAuthorizedAppRevoker {
  const request = config.fetch ?? fetch;
  return {
    async revoke({ workosUserId, clientId }) {
      const url = `${WORKOS_API}/user_management/users/${encodeURIComponent(workosUserId)}/authorized_applications/${encodeURIComponent(clientId)}`;
      const response = await request(url, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${config.apiKey}` },
        signal: AbortSignal.timeout(config.timeoutMs ?? TIMEOUT_MS),
      });
      if (response.ok) return;
      // Already gone (revoked in WorkOS, or never granted) is the same outcome, but only when
      // WorkOS says the grant is not found: a 404 for an unknown route must not pass as done.
      const body = (await response.json().catch(() => null)) as { code?: unknown } | null;
      const code = typeof body?.code === "string" ? body.code.slice(0, 80) : "";
      if (response.status === 404 && /not_found/.test(code)) return;
      throw new Error(
        `WorkOS refused to revoke the AI app grant: HTTP ${response.status}${code ? ` (${code})` : ""}.`,
      );
    },
  };
}
