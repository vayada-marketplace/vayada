const SAFE_CODE = /^[a-z][a-z0-9_]{0,79}$/;

function safeCode(value: unknown): string | undefined {
  return typeof value === "string" && SAFE_CODE.test(value) ? value : undefined;
}

// Never log provider messages, stacks, headers, or raw data: they can contain credentials/PII.
export function workosErrorDiagnostics(error: unknown) {
  const value = error && typeof error === "object" ? (error as Record<string, unknown>) : {};
  // The reasons WorkOS lists for a refused request, such as email_not_available (VAY-2250).
  const errorCodes = Array.isArray(value.errors)
    ? value.errors
        .slice(0, 10)
        .map((detail) => safeCode((detail as { code?: unknown } | null)?.code))
        .filter((code): code is string => code !== undefined)
    : unprocessableRequirementCodes(value);
  return {
    code: safeCode(value.code ?? value.error),
    errorCodes: errorCodes.length > 0 ? errorCodes : undefined,
    status:
      typeof value.status === "number" &&
      Number.isInteger(value.status) &&
      value.status >= 400 &&
      value.status <= 599
        ? value.status
        : undefined,
    requestId:
      typeof value.requestID === "string" && /^[a-zA-Z0-9_-]{1,100}$/.test(value.requestID)
        ? value.requestID
        : undefined,
  };
}

// The WorkOS SDK's UnprocessableEntityException (422) drops `errors` and lists only their codes in
// its message, one per tab-indented line (VAY-2747). Only those code lines are read, never the text.
function unprocessableRequirementCodes(value: Record<string, unknown>): string[] {
  if (value.name !== "UnprocessableEntityException" || typeof value.message !== "string") return [];
  if (!value.message.startsWith("The following requirement")) return [];
  return value.message
    .split("\n")
    .slice(1, 11)
    .map((line) => (line.startsWith("\t") ? safeCode(line.slice(1)) : undefined))
    .filter((code): code is string => code !== undefined);
}
