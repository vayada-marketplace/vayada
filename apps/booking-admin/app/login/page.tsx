"use client";

import { Suspense, useCallback, useEffect, useState, type FormEvent } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import SharedHotelLoginForm from "@vayada/product-onboarding/SharedHotelLoginForm";
import {
  handoffReturnToForOrganization,
  safeRelativeReturnTo,
} from "@vayada/product-onboarding/returnTo";
import {
  AuthStateError,
  authService,
  isSignInTemporarilyUnavailable,
  storePendingEmailVerification,
} from "@/services/auth";
import {
  isAuthOrganizationSelectionResponse,
  type AuthOrganizationSelectionResponse,
} from "@/services/auth/sessionStore";
import { resolveBookingSetupGuard } from "@/lib/utils/sharedSetupGuard";
import { hasPendingHotelAccountInvite } from "@/services/api/hotelAccountInvites";
import { useTranslation } from "@/lib/i18n";

// VAY-2604: WorkOS being slow or down gets a clear "try again", not a raw server message.
function loginErrorMessage(error: unknown, t: ReturnType<typeof useTranslation>["t"]): string {
  if (isSignInTemporarilyUnavailable(error)) return t("auth.login.signInUnavailable");
  return error instanceof Error ? error.message : t("auth.login.errorUnexpected");
}

function LoginContent() {
  const { t } = useTranslation();
  const router = useRouter();
  const searchParams = useSearchParams();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [hotelSetupRequired, setHotelSetupRequired] = useState(
    searchParams.get("auth_error_code") === "hotel_workspace_required",
  );
  const [submitError, setSubmitError] = useState(
    searchParams.get("auth_error") ??
      (searchParams.get("expired") === "true" ? t("auth.login.errorSessionExpired") : ""),
  );
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [organizationSelection, setOrganizationSelection] =
    useState<AuthOrganizationSelectionResponse | null>(null);
  const [passwordOrganizations, setPasswordOrganizations] = useState<
    { id: string; name?: string | null }[]
  >([]);
  const returnTo = safeRelativeReturnTo(searchParams.get("returnTo"), "/dashboard");

  const redirectAfterLogin = useCallback(
    async (target: string = returnTo) => {
      // /handoff and /setup carry their own context (entry product, step, PMS return); the
      // setup page checks access itself, so the booking guard must not rewrite them. Neither may it
      // rewrite a partner app's approval page, which carries the app's request (VAY-2436).
      if (
        ["/handoff", "/setup", "/partner/oauth/authorize"].includes(
          new URL(target, "https://vayada.local").pathname,
        )
      ) {
        router.replace(target);
        return;
      }
      // An owner who came from /invite (incl. Google sign-up) finishes the invitation first.
      if (hasPendingHotelAccountInvite()) {
        router.replace("/invite");
        return;
      }
      const decision = await resolveBookingSetupGuard(target);
      if (decision.action === "redirect_to_setup") {
        window.location.replace(decision.redirectPath);
        return;
      }
      router.push(target);
    },
    [returnTo, router],
  );

  const handleOrganizationSelect = useCallback(
    async (workosOrganizationId: string) => {
      setSubmitError("");
      setHotelSetupRequired(false);
      setIsSubmitting(true);
      try {
        const response = passwordOrganizations.length
          ? await authService.login({ email, password, organizationId: workosOrganizationId })
          : await authService.refreshSession(workosOrganizationId);
        setPasswordOrganizations([]);
        if (isAuthOrganizationSelectionResponse(response)) {
          setOrganizationSelection(response);
          return;
        }
        // VAY-2181: a hotel group chosen here replaces the hand-off's hint, which named another
        // (or none the login can open); /handoff would otherwise refuse the chosen group.
        await redirectAfterLogin(
          handoffReturnToForOrganization(returnTo, {
            organizationId: response.organizationId,
            workosOrganizationId: response.workosOrganizationId ?? workosOrganizationId,
          }),
        );
      } catch (error) {
        setSubmitError(loginErrorMessage(error, t));
      } finally {
        setIsSubmitting(false);
      }
    },
    [email, password, passwordOrganizations.length, redirectAfterLogin, returnTo, t],
  );

  const handleLogin = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      setSubmitError("");
      setHotelSetupRequired(false);
      setIsSubmitting(true);
      setPasswordOrganizations([]);
      try {
        const response = await authService.login({ email, password });
        if (isAuthOrganizationSelectionResponse(response)) {
          setOrganizationSelection(response);
          return;
        }
        await redirectAfterLogin();
      } catch (error) {
        if (
          error instanceof AuthStateError &&
          error.state === "organization_selection_required" &&
          error.organizations?.length
        ) {
          setPasswordOrganizations(error.organizations);
          return;
        }
        // VAY-2735: a hotel that left sign-up before its email code enters the new code now.
        if (
          error instanceof AuthStateError &&
          error.state === "email_verification_required" &&
          error.flow === "signup" &&
          storePendingEmailVerification({ ...error, flow: "signup", intent: "hotel" })
        ) {
          router.push("/verify-email");
          return;
        }
        if (error instanceof AuthStateError && error.state === "hotel_workspace_required") {
          setHotelSetupRequired(true);
          return;
        }
        setSubmitError(loginErrorMessage(error, t));
      } finally {
        setIsSubmitting(false);
      }
    },
    [email, password, redirectAfterLogin, router, t],
  );

  useEffect(() => {
    if (searchParams.get("auth") !== "callback" || !authService.isAuthKitEnabled()) return;
    let cancelled = false;
    setIsSubmitting(true);
    authService
      .refreshSession()
      .then(async (response) => {
        if (cancelled) return;
        if (isAuthOrganizationSelectionResponse(response)) {
          setOrganizationSelection(response);
          return;
        }
        await redirectAfterLogin();
      })
      .catch((error) => {
        if (cancelled) return;
        setSubmitError(
          isSignInTemporarilyUnavailable(error)
            ? t("auth.login.signInUnavailable")
            : t("auth.login.errorUnexpected"),
        );
      })
      .finally(() => {
        if (!cancelled) {
          setIsSubmitting(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [redirectAfterLogin, returnTo, searchParams, t]);

  const workspaceOptions = passwordOrganizations.length
    ? passwordOrganizations.map(({ id, name }, index) => ({
        workosOrganizationId: id,
        displayName: name?.trim() || t("auth.login.unnamedHotelGroup", { index: index + 1 }),
      }))
    : organizationSelection?.organizations;

  return (
    <SharedHotelLoginForm
      copy={{
        showPasswordLabel: t("admin.showPassword"),
        hidePasswordLabel: t("admin.hidePassword"),
        legalPrefix: t("admin.byContinuingYouAgreeToOur"),
        termsLabel: t("admin.termsOfService"),
        legalConnector: t("admin.and"),
        privacyLabel: t("admin.privacyPolicy"),

        title: t("admin.signInToVayada"),
        subtitle: t("admin.useYourEmailAndPasswordToContinue"),
        chooseOrganizationTitle: t("auth.login.chooseHotelGroup"),
        chooseOrganizationSubtitle: t("auth.login.chooseHotelGroupSubtitle"),
        useAnotherAccount: t("auth.login.useAnotherAccount"),
        emailLabel: t("auth.login.emailLabel"),
        passwordLabel: t("auth.login.passwordLabel"),
        forgotPassword: t("auth.login.forgotPassword"),
        googleLogin: t("admin.continueWithGoogle"),
        or: t("setup.welcome.or"),
        submitLabel: t("auth.login.submit"),
        submittingLabel: t("auth.login.submitting"),
        noAccount: t("auth.login.noAccount"),
        signUp: t("auth.login.signUp"),
      }}
      email={email}
      password={password}
      isSubmitting={isSubmitting}
      submitError={hotelSetupRequired ? t("auth.login.hotelWorkspaceRequired") : submitError}
      organizations={workspaceOptions ?? null}
      forgotPasswordHref="/forgot-password"
      onEmailChange={setEmail}
      onPasswordChange={setPassword}
      onSubmit={handleLogin}
      onGoogleLogin={() => authService.startGoogleLogin(returnTo)}
      onOrganizationSelect={handleOrganizationSelect}
      onUseAnotherAccount={
        passwordOrganizations.length
          ? () => {
              setEmail("");
              setPassword("");
              setPasswordOrganizations([]);
              setSubmitError("");
              setHotelSetupRequired(false);
            }
          : undefined
      }
    />
  );
}

export default function LoginPage() {
  return (
    <Suspense fallback={<div className="min-h-screen bg-gray-50" />}>
      <LoginContent />
    </Suspense>
  );
}
