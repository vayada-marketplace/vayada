// VAY-2747: set a new password from a reset link, through the apps/api auth route of the app the
// page runs on. The answer says what to show: the password was refused, the link no longer works,
// or "try again". The token and password are only sent, never kept or logged.

export type PasswordResetOutcome =
  | "ok"
  | "password_too_weak"
  | "reset_link_invalid"
  | "unavailable";

export async function confirmPasswordReset(
  token: string,
  newPassword: string,
  fetchImpl: typeof fetch = fetch,
): Promise<PasswordResetOutcome> {
  if (!token.trim()) return "reset_link_invalid";
  let response: Response;
  try {
    response = await fetchImpl("/auth/password/reset/confirm", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token, newPassword }),
    });
  } catch {
    return "unavailable";
  }
  if (response.ok) return "ok";
  const code = await response
    .json()
    .then((body: unknown) => (body as { code?: unknown } | null)?.code)
    .catch(() => undefined);
  if (code === "password_too_weak") return "password_too_weak";
  if (code === "reset_link_invalid") return "reset_link_invalid";
  // An API from before VAY-2747 answers every refusal with a 400 and no code.
  if (response.status === 400 && code === undefined) return "reset_link_invalid";
  return "unavailable";
}
