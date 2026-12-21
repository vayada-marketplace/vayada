"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import SharedSignupPage from "@vayada/product-onboarding/SharedSignupPage";
import { safeRelativeReturnTo } from "@vayada/product-onboarding/returnTo";
import { useTranslation } from "@/lib/i18n";
import { resolvePmsSetupGuard, returnsToAiConnect } from "@/lib/utils/sharedSetupGuard";
import {
  AuthStateError,
  authService,
  storePendingEmailVerification,
  type SignupRequest,
} from "@/services/auth";

const DEFAULT_RETURN_TO = "/dashboard";

export default function SignupPage() {
  const { t } = useTranslation();
  const router = useRouter();
  const [submitError, setSubmitError] = useState("");
  // The email already has an account: say so and offer to sign in instead.
  const [accountExists, setAccountExists] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  // VAY-2722: a hotel that started from its AI app's connect link goes back there after sign-up.
  const [returnTo, setReturnTo] = useState(DEFAULT_RETURN_TO);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    setReturnTo(safeRelativeReturnTo(params.get("returnTo"), DEFAULT_RETURN_TO));
    setAccountExists(params.get("auth_error_code") === "account_exists");
    setSubmitError(params.get("auth_error") ?? "");
  }, []);

  function clearError() {
    setSubmitError("");
    setAccountExists(false);
  }

  async function handleSignup(data: SignupRequest) {
    clearError();
    setIsSubmitting(true);
    try {
      await authService.signup(data);
      if (returnsToAiConnect(returnTo)) {
        router.push(returnTo);
        return;
      }
      const decision = await resolvePmsSetupGuard(returnTo);
      if (decision.action === "redirect_to_setup") {
        window.location.replace(decision.redirectPath);
        return;
      }
      router.push(returnTo);
    } catch (error) {
      if (
        error instanceof AuthStateError &&
        error.state === "email_verification_required" &&
        storePendingEmailVerification({ ...error, flow: "signup", intent: "hotel", returnTo })
      ) {
        router.push("/verify-email");
        return;
      }
      if (error instanceof AuthStateError && error.state === "account_exists") {
        setAccountExists(true);
        return;
      }
      setSubmitError(error instanceof Error ? error.message : t("auth.register.unexpectedError"));
    } finally {
      setIsSubmitting(false);
    }
  }

  const loginHref =
    returnTo === DEFAULT_RETURN_TO
      ? "/login"
      : `/login?${new URLSearchParams({ returnTo }).toString()}`;

  return (
    <SharedSignupPage
      onSubmit={handleSignup}
      isSubmitting={isSubmitting}
      submitError={accountExists ? t("auth.register.emailExists") : submitError}
      submitErrorAction={
        accountExists ? { label: t("auth.register.signIn"), href: loginHref } : undefined
      }
      onErrorClear={clearError}
      loginHref={loginHref}
      onGoogleSignup={(acceptedAgreements) =>
        authService.startGoogleSignup(returnTo, acceptedAgreements)
      }
    />
  );
}
