// VAY-2735: a hotel that left sign-up before its email code signs in and goes on to enter it.
import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  router: { push: vi.fn(), replace: vi.fn() },
  login: vi.fn(),
  store: vi.fn(),
  form: null as null | Record<string, unknown>,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => mocks.router,
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/lib/i18n", () => {
  const t = (key: string) => key;
  return { useTranslation: () => ({ t }) };
});
vi.mock("@vayada/product-onboarding/SharedHotelLoginForm", () => ({
  default: (props: Record<string, unknown>) => {
    mocks.form = props;
    return null;
  },
}));
vi.mock("@/services/auth", async (original) => {
  const actual = await original<typeof import("@/services/auth")>();
  return {
    ...actual,
    authService: { ...actual.authService, login: mocks.login, isAuthKitEnabled: () => false },
    storePendingEmailVerification: mocks.store,
  };
});

import { AuthStateError } from "@/services/auth";
import { LoginContent } from "./LoginContent";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.store.mockReturnValue(true);
});
afterEach(() => vi.unstubAllGlobals());

async function signIn(flow?: string) {
  mocks.login.mockRejectedValue(
    new AuthStateError(403, {
      state: "email_verification_required",
      message: "Verify your email address to continue.",
      pendingAuthenticationToken: "signed-sign-up-state",
      emailVerificationId: "email_verification_1",
      ...(flow ? { flow } : {}),
    }),
  );
  let view!: ReactTestRenderer;
  await act(async () => {
    view = create(<LoginContent returnTo="/ai/connect?external_auth_id=ext_1" />);
  });
  await act(async () => {
    await (mocks.form!.onSubmit as (event: unknown) => Promise<void>)({ preventDefault() {} });
  });
  return view;
}

it("goes on to the code page, keeping the way back to the AI app", async () => {
  const view = await signIn("signup");
  expect(mocks.store).toHaveBeenCalledWith(
    expect.objectContaining({
      pendingAuthenticationToken: "signed-sign-up-state",
      emailVerificationId: "email_verification_1",
      flow: "signup",
      intent: "hotel",
      returnTo: "/ai/connect?external_auth_id=ext_1",
    }),
  );
  expect(mocks.router.push).toHaveBeenCalledWith("/verify-email");
  view.unmount();
});

it("shows anyone else the message, as before", async () => {
  const view = await signIn();
  expect(mocks.store).not.toHaveBeenCalled();
  expect(mocks.router.push).not.toHaveBeenCalled();
  expect(JSON.stringify(mocks.form)).toContain("Verify your email address to continue.");
  view.unmount();
});
