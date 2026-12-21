// VAY-2723: sign-up and email verification that started at an AI app's connect link go straight
// back there, without the setup guard (which sends an account with no hotel to Booking Admin).
import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  push: vi.fn(),
  guard: vi.fn(),
  signup: vi.fn(),
  confirm: vi.fn(),
  pending: null as unknown,
  signupProps: null as null | { onSubmit: (data: unknown) => Promise<void> },
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: mocks.push }) }));
vi.mock("next/image", () => ({ default: () => null }));
vi.mock("next/link", () => ({
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("@/lib/i18n", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@/lib/utils/sharedSetupGuard", async (original) => ({
  ...(await original<typeof import("@/lib/utils/sharedSetupGuard")>()),
  resolvePmsSetupGuard: mocks.guard,
}));
vi.mock("@vayada/product-onboarding/SharedSignupPage", () => ({
  default: (props: { onSubmit: (data: unknown) => Promise<void> }) => {
    mocks.signupProps = props;
    return null;
  },
}));
vi.mock("@/services/auth", () => ({
  AuthStateError: class extends Error {},
  authService: {
    signup: mocks.signup,
    confirmEmailVerification: mocks.confirm,
    startGoogleSignup: vi.fn(),
  },
  storePendingEmailVerification: vi.fn(),
  getPendingEmailVerification: () => mocks.pending,
  clearPendingEmailVerification: vi.fn(),
}));

import SignupPage from "./page";
import VerifyEmailPage from "../verify-email/page";

const CONNECT = "/ai/connect?external_auth_id=ext_123";
const replace = vi.fn();
const toSetup = { action: "redirect_to_setup", redirectPath: "/setup?returnProduct=pms" };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.guard.mockResolvedValue(toSetup);
  mocks.signup.mockResolvedValue({});
  mocks.confirm.mockResolvedValue({});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function stubWindow(search: string) {
  vi.stubGlobal("window", { location: { search, replace } });
}

async function signUp(search: string) {
  stubWindow(search);
  let view!: ReactTestRenderer;
  await act(async () => {
    view = create(<SignupPage />);
  });
  await act(async () => {
    await mocks.signupProps!.onSubmit({ email: "new@example.test" });
  });
  view.unmount();
}

async function verify(returnTo?: string) {
  stubWindow("");
  vi.useFakeTimers();
  mocks.pending = { pendingAuthenticationToken: "t", flow: "signup", returnTo };
  let view!: ReactTestRenderer;
  await act(async () => {
    view = create(<VerifyEmailPage />);
  });
  await act(async () => {
    view.root.findByType("input").props.onChange({ target: { value: "123456" } });
  });
  await act(async () => {
    await view.root.findByType("form").props.onSubmit({ preventDefault() {} });
  });
  await act(async () => {
    vi.advanceTimersByTime(1500);
  });
  view.unmount();
}

describe("sign-up from an AI app's connect link (VAY-2723)", () => {
  it("goes straight back to the connect page, not to setup", async () => {
    await signUp(`?returnTo=${encodeURIComponent(CONNECT)}`);
    expect(mocks.guard).not.toHaveBeenCalled();
    expect(mocks.push).toHaveBeenCalledWith(CONNECT);
    expect(replace).not.toHaveBeenCalled();
  });

  it("still sends any other sign-up through the setup guard", async () => {
    await signUp(`?returnTo=${encodeURIComponent("/ai/connected")}`);
    expect(mocks.guard).toHaveBeenCalledWith("/ai/connected");
    expect(replace).toHaveBeenCalledWith(toSetup.redirectPath);
    await signUp("");
    expect(mocks.guard).toHaveBeenCalledWith("/dashboard");
  });
});

describe("email verification after such a sign-up (VAY-2723)", () => {
  it("goes straight back to the connect page, not to setup", async () => {
    await verify(CONNECT);
    expect(mocks.guard).not.toHaveBeenCalled();
    expect(mocks.push).toHaveBeenCalledWith(CONNECT);
    expect(replace).not.toHaveBeenCalled();
  });

  it("still sends any other verification through the setup guard", async () => {
    await verify();
    expect(mocks.guard).toHaveBeenCalledWith("/dashboard");
    expect(replace).toHaveBeenCalledWith(toSetup.redirectPath);
  });
});
