import { describe, expect, it, vi } from "vitest";

import { createWorkOSAuthorizedAppRevoker } from "./workosAuthorizedApps.js";

const respond = (status: number) => vi.fn(async () => new Response(null, { status }));

describe("WorkOS AI app grant revoke (VAY-2513)", () => {
  it("deletes the person's grant for the app by its client id, with the API key", async () => {
    const fetch = respond(204);
    await createWorkOSAuthorizedAppRevoker({ apiKey: "sk_test_key", fetch }).revoke({
      workosUserId: "user_01ABC",
      clientId: "https://claude.ai/oauth/mcp-oauth-client-metadata",
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(
      "https://api.workos.com/user_management/users/user_01ABC/authorized_applications/" +
        "https%3A%2F%2Fclaude.ai%2Foauth%2Fmcp-oauth-client-metadata",
    );
    expect(init.method).toBe("DELETE");
    expect(init.headers).toEqual({ Authorization: "Bearer sk_test_key" });
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("treats an already deleted grant as done and fails on anything else", async () => {
    const revoke = (status: number) =>
      createWorkOSAuthorizedAppRevoker({ apiKey: "sk", fetch: respond(status) }).revoke({
        workosUserId: "user_01",
        clientId: "https://chatgpt.com/oauth/client.json",
      });
    await expect(revoke(200)).resolves.toBeUndefined();
    await expect(revoke(404)).resolves.toBeUndefined();
    await expect(revoke(500)).rejects.toThrow("HTTP 500");
    await expect(revoke(401)).rejects.toThrow("HTTP 401");
  });
});
