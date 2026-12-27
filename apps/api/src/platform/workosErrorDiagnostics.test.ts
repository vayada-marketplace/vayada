import { describe, expect, it } from "vitest";
import { workosErrorDiagnostics } from "./workosErrorDiagnostics.js";

describe("workosErrorDiagnostics", () => {
  it.each([
    null,
    undefined,
    "secret",
    new Error("secret"),
    {
      code: "private@example.test",
      status: "401",
      requestID: "Bearer secret",
    },
  ])("omits unsafe or absent metadata", (error) => {
    expect(JSON.stringify(workosErrorDiagnostics(error))).toBe("{}");
  });

  it("keeps only the safe reason codes WorkOS lists", () => {
    expect(
      workosErrorDiagnostics({
        code: "user_creation_error",
        status: 400,
        errors: [
          { code: "email_not_available", message: "private@example.test is not available." },
          { code: "Bearer secret" },
          "secret",
          null,
        ],
      }),
    ).toEqual({ code: "user_creation_error", errorCodes: ["email_not_available"], status: 400 });
    expect(JSON.stringify(workosErrorDiagnostics({ errors: [{ code: "Bearer secret" }] }))).toBe(
      "{}",
    );
  });
  it("reads the requirement codes the SDK folds into a 422 message, and nothing else", () => {
    const error = Object.assign(new Error(), {
      name: "UnprocessableEntityException",
      status: 422,
      message:
        "The following requirements must be met:\n\tpassword_too_weak\n\tprivate@example.test\n",
    });
    expect(workosErrorDiagnostics(error)).toEqual({
      code: undefined,
      errorCodes: ["password_too_weak"],
      status: 422,
      requestId: undefined,
    });
    expect(
      workosErrorDiagnostics(
        Object.assign(new Error("\tsecret_code"), { name: "BadRequestException", status: 400 }),
      ).errorCodes,
    ).toBeUndefined();
  });
});
