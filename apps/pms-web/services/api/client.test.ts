import { afterEach, describe, expect, it, vi } from "vitest";

import type { ApiSessionRecoveryHandlers } from "@vayada/product-onboarding/apiSessionRecovery";
import { clearAuthData, setAuthKitSession } from "../auth/sessionStore";
import { ApiClient, followPageLeaving } from "./client";
import { pmsOperationsRequestOptions } from "./pmsOperationsClient";

afterEach(() => {
  clearAuthData();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("PMS API client", () => {
  it("does not reuse stale operational read-model responses", () => {
    expect(pmsOperationsRequestOptions.cache).toBe("no-store");
  });

  it("doesn't report a read that a page being left aborted (VAY-2423)", async () => {
    const page = new EventTarget();
    followPageLeaving(page);
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }),
    );
    const client = new ApiClient("https://api.localhost");
    try {
      // While the page stays, a failed read rejects and is logged.
      await expect(client.get("/api/pms/properties/property_1/rooms")).rejects.toThrow(
        "Failed to fetch",
      );
      expect(logged).toHaveBeenCalledOnce();

      // Once the page is being left, the aborted read never settles, so nothing logs it.
      page.dispatchEvent(new Event("pagehide"));
      const settled = vi.fn();
      void client.get("/api/pms/properties/property_1/rooms").then(settled, settled);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(settled).not.toHaveBeenCalled();
      expect(logged).toHaveBeenCalledOnce();

      // Back from the back/forward cache, reads report failures again.
      page.dispatchEvent(new Event("pageshow"));
      await expect(client.get("/api/pms/properties/property_1/rooms")).rejects.toThrow(
        "Failed to fetch",
      );
    } finally {
      page.dispatchEvent(new Event("pageshow"));
      logged.mockRestore();
    }
  });

  it("says JSON only when a request has a body, and always sends the caller's headers (VAY-2523)", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response("{}", { status: 200, headers: { "content-type": "application/json" } }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const client = new ApiClient("https://api.localhost");
    const keyed = { headers: { "Idempotency-Key": "key-1" } };
    await client.delete("/api/pms/properties/p/guests/g/notes/n", keyed);
    await client.post("/api/pms/properties/p/guests/g/notes", { body: "Note" }, keyed);
    await client.delete("/api/pms/properties/p/reservations/r/notes/n", {
      body: JSON.stringify({ commandId: "c" }),
    });
    await client.post("/api/pms/properties/p/messaging/threads/t/read", undefined, keyed);
    await client.get("/api/pms/properties/p/rooms");
    const sent = fetchMock.mock.calls.map((call) => {
      const init = (call as unknown as [string, RequestInit])[1];
      const headers = new Headers(init.headers);
      return [init.method, headers.get("Content-Type"), headers.get("Idempotency-Key")];
    });
    expect(sent).toEqual([
      // A Delete without a body (a guest note's) has no JSON content type, and keeps its key.
      ["DELETE", null, "key-1"],
      ["POST", "application/json", "key-1"],
      // A Delete with a body (a booking note's) still says JSON.
      ["DELETE", "application/json", null],
      // A POST with no data has no body either.
      ["POST", null, "key-1"],
      ["GET", null, null],
    ]);
  });

  it("refreshes an expired AuthKit session and retries the request once", async () => {
    setAuthKitSession({
      accessToken: "expired-workos-token",
      csrfToken: "csrf-token",
      user: {
        id: "user_1",
        email: "owner@example.com",
        status: "active",
      },
    });
    const handlers: ApiSessionRecoveryHandlers = {
      refresh: vi.fn(async () => {
        setAuthKitSession({
          accessToken: "fresh-workos-token",
          csrfToken: "fresh-csrf-token",
          user: {
            id: "user_1",
            email: "owner@example.com",
            status: "active",
          },
        });
      }),
      signOut: vi.fn(),
    };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ detail: "expired" }, 401))
      .mockResolvedValueOnce(jsonResponse({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      new ApiClient("https://api.localhost", handlers).get("/api/pms/properties/property_1/rooms"),
    ).resolves.toEqual({ ok: true });

    expect(handlers.refresh).toHaveBeenCalledOnce();
    expect(handlers.signOut).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(authorizationHeader(fetchMock, 0)).toBe("Bearer expired-workos-token");
    expect(authorizationHeader(fetchMock, 1)).toBe("Bearer fresh-workos-token");
  });
});

function authorizationHeader(fetchMock: ReturnType<typeof vi.fn>, call: number): string | null {
  return new Headers(fetchMock.mock.calls[call]?.[1]?.headers).get("Authorization");
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}
