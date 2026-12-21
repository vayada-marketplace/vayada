"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import SharedHotelLoginForm from "@vayada/product-onboarding/SharedHotelLoginForm";
import { handoffReturnToForOrganization } from "@vayada/product-onboarding/returnTo";
import {
  AuthStateError,
  authService,
  isSignInTemporarilyUnavailable,
  storePendingEmailVerification,
} from "@/services/auth";
import { ApiErrorResponse } from "@/services/api/client";
import {
  isAuthOrganizationSelectionResponse,
  type AuthOrganizationSelectionResponse,
} from "@/services/auth/sessionStore";
import { resolvePmsSetupGuard, returnsToAiConnect } from "@/lib/utils/sharedSetupGuard";
import { chooseLinkedPmsProperty } from "@/lib/utils/linkedProperty";
import { useTranslation } from "@/lib/i18n";

// Booking Admin hosts hotel sign-up and setup (VAY-2261).
const BOOKING_ADMIN_URL =
  process.env.NEXT_PUBLIC_BOOKING_ADMIN_URL || "https://admin.booking.vayada.com";

type LoginContentProps = {
  returnTo?: string;
  resumeSession?: boolean;
  authError?: string;
  hotelWorkspaceRequired?: boolean;
  workosReturn?: "complete" | "failed";
};

// VAY-2604: WorkOS being slow or down gets a clear "try again", not a raw server message.
function loginErrorMessage(error: unknown, t: ReturnType<typeof useTranslation>["t"]): string {
  if (isSignInTemporarilyUnavailable(error)) return t("auth.login.signInUnavailable");
  return error instanceof Error ? error.message : t("auth.login.unexpectedError");
}

export function LoginContent({
  returnTo = "/dashboard",
  resumeSession = false,
  authError,
  hotelWorkspaceRequired = false,
  workosReturn,
}: LoginContentProps) {
  const { t } = useTranslation();
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [hotelSetupRequired, setHotelSetupRequired] = useState(hotelWorkspaceRequired);
  const [submitError, setSubmitError] = useState(authError ?? "");
  const [showReturnFailure, setShowReturnFailure] = useState(workosReturn === "failed");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [organizationSelection, setOrganizationSelection] =
    useState<AuthOrganizationSelectionResponse | null>(null);
  const [passwordOrganizations, setPasswordOrganizations] = useState<
    { id: string; name?: string | null }[]
  >([]);

  const redirectAfterLogin = useCallback(
    async (target: string = returnTo) => {
      const returnPath = new URL(target, "https://vayada.local").pathname;
      if (returnPath === "/handoff") {
        window.location.replace(target);
        return;
      }
      // The setup alias (VAY-2266) runs its own session check and handoff; the guard would only
      // nest the alias into another setup path.
      if (returnPath === "/setup") {
        router.push(target);
        return;
      }
      // VAY-2099: a link that names its hotel opens it, also for a login with no hotel chosen yet
      // (which would otherwise land on the hotel picker and lose the link).
      await chooseLinkedPmsProperty(target);
      if (returnsToAiConnect(target)) {
        router.push(target);
        return;
      }
      const decision = await resolvePmsSetupGuard(target);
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
      setShowReturnFailure(false);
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
          storePendingEmailVerification({ ...error, flow: "signup", intent: "hotel", returnTo })
        ) {
          router.push("/verify-email");
          return;
        }
        const noHotelWorkspace =
          error instanceof AuthStateError && error.state === "hotel_workspace_required";
        if (
          workosReturn === "complete" &&
          ((error instanceof ApiErrorResponse && error.status === 403) || noHotelWorkspace)
        ) {
          setSubmitError(t("auth.login.invitationPending"));
          return;
        }
        if (noHotelWorkspace) {
          setHotelSetupRequired(true);
          return;
        }
        setSubmitError(loginErrorMessage(error, t));
      } finally {
        setIsSubmitting(false);
      }
    },
    [email, password, redirectAfterLogin, returnTo, router, t, workosReturn],
  );

  useEffect(() => {
    if (!resumeSession || !authService.isAuthKitEnabled()) return;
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
        setSubmitError(loginErrorMessage(error, t));
      })
      .finally(() => {
        if (!cancelled) {
          setIsSubmitting(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [redirectAfterLogin, resumeSession, t]);

  const workspaceOptions = passwordOrganizations.length
    ? passwordOrganizations.map(({ id, name }, index) => ({
        workosOrganizationId: id,
        displayName: name?.trim() || t("auth.login.unnamedHotelGroup", { index: index + 1 }),
      }))
    : organizationSelection?.organizations;

  return (
    <SharedHotelLoginForm
      copy={{
        title: t("auth.login.formTitle"),
        subtitle:
          workosReturn === "complete"
            ? t("auth.login.workosReturnComplete")
            : t("auth.login.formSubtitle"),
        chooseOrganizationTitle: t("auth.login.chooseHotelGroup"),
        chooseOrganizationSubtitle: t("auth.login.chooseHotelGroupSubtitle"),
        useAnotherAccount: t("auth.login.useAnotherAccount"),
        emailLabel: t("auth.login.emailLabel"),
        passwordLabel: t("auth.login.passwordLabel"),
        forgotPassword: t("auth.login.forgotPassword"),
        googleLogin: t("auth.login.googleLogin"),
        or: t("auth.login.or"),
        submitLabel: t("auth.login.submitButton"),
        submittingLabel: t("auth.login.submitting"),
        noAccount: t("auth.login.noAccount"),
        signUp: t("auth.login.signUp"),
      }}
      email={email}
      password={password}
      isSubmitting={isSubmitting}
      submitError={
        hotelSetupRequired
          ? t("auth.login.hotelWorkspaceRequired")
          : submitError || (showReturnFailure ? t("auth.login.workosReturnFailed") : "")
      }
      submitErrorAction={
        hotelSetupRequired
          ? { label: t("auth.login.setUpHotel"), href: `${BOOKING_ADMIN_URL}/login` }
          : undefined
      }
      organizations={workspaceOptions ?? null}
      forgotPasswordHref="/forgot-password"
      signupHref={
        returnTo === "/dashboard"
          ? "/signup"
          : `/signup?${new URLSearchParams({ returnTo }).toString()}`
      }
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
