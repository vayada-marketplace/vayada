import { describe, expect, it, vi } from "vitest";
import { confirmPasswordReset } from "./passwordReset";

const answer = (status: number, body?: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: body === undefined ? {} : { "content-type": "application/json" },
  });

describe("confirmPasswordReset (VAY-2747)", () => {
  it("posts the token and password to the app's auth route", async () => {
    const fetchImpl = vi.fn(async () => answer(200, { message: "ok" }));
    await expect(confirmPasswordReset("reset-token", "new-password-1", fetchImpl)).resolves.toBe(
      "ok",
    );
    expect(fetchImpl).toHaveBeenCalledWith(
      "/auth/password/reset/confirm",
      expect.objectContaining({
        method: "POST",
        credentials: "include",
        body: JSON.stringify({ token: "reset-token", newPassword: "new-password-1" }),
      }),
    );
  });

  it.each([
    [answer(400, { state: "auth_failed", code: "password_too_weak" }), "password_too_weak"],
    [answer(400, { state: "auth_failed", code: "reset_link_invalid" }), "reset_link_invalid"],
    [answer(400, { state: "auth_failed", message: "Invalid or expired" }), "reset_link_invalid"],
    [answer(503, { state: "auth_unavailable", code: "password_reset_unavailable" }), "unavailable"],
    [answer(502), "unavailable"],
    [answer(429, { state: "auth_failed", message: "Slow down" }), "unavailable"],
  ] as const)("reads the answer %#", async (response, outcome) => {
    await expect(
      confirmPasswordReset("reset-token", "new-password-1", async () => response),
    ).resolves.toBe(outcome);
  });

  it("says try again when the network fails, and sends nothing without a token", async () => {
    await expect(
      confirmPasswordReset("reset-token", "new-password-1", async () => {
        throw new TypeError("offline");
      }),
    ).resolves.toBe("unavailable");
    const fetchImpl = vi.fn();
    await expect(confirmPasswordReset("  ", "new-password-1", fetchImpl)).resolves.toBe(
      "reset_link_invalid",
    );
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
