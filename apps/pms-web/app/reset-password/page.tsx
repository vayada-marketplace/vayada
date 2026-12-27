"use client";

import { Suspense, useEffect, useState } from "react";
import Image from "next/image";
import { useRouter, useSearchParams } from "next/navigation";
import { EyeIcon, EyeSlashIcon } from "@heroicons/react/24/outline";
import PasswordChecklist, {
  passwordMeetsLength,
  passwordsMatch,
} from "@vayada/product-onboarding/PasswordChecklist";
import { confirmPasswordReset } from "@vayada/product-onboarding/passwordReset";
import { useTranslation } from "@/lib/i18n";

function ResetPasswordContent() {
  const { t } = useTranslation();
  const router = useRouter();
  const searchParams = useSearchParams();
  const token = searchParams.get("token") ?? "";
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [showUnmet, setShowUnmet] = useState(false);
  const [linkInvalid, setLinkInvalid] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isSuccess, setIsSuccess] = useState(false);
  const lengthOk = passwordMeetsLength(password);
  const matchOk = passwordsMatch(password, confirmPassword);

  useEffect(() => {
    if (!isSuccess) return;
    const timer = window.setTimeout(() => router.push("/login"), 3000);
    return () => window.clearTimeout(timer);
  }, [isSuccess, router]);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isSubmitting) return;
    setSubmitError("");
    if (!lengthOk || !matchOk) {
      setShowUnmet(true);
      return;
    }

    setIsSubmitting(true);
    const outcome = await confirmPasswordReset(token, password);
    setIsSubmitting(false);
    if (outcome === "ok") setIsSuccess(true);
    else if (outcome === "reset_link_invalid") setLinkInvalid(true);
    else if (outcome === "password_too_weak") setSubmitError(t("auth.passwordReset.tooWeak"));
    else setSubmitError(t("auth.passwordReset.unavailable"));
  }

  return (
    <div className="flex min-h-screen bg-gray-50">
      <div className="flex min-h-screen w-full flex-col px-4 lg:w-[40%]">
        <div className="flex flex-1 items-center justify-center py-10">
          <div className="w-full max-w-sm">
            <div className="mb-6 text-center">
              <Image
                src="/vayada-logo.png"
                alt="vayada"
                width={120}
                height={40}
                className="mx-auto mb-4 h-10 w-auto"
              />
              <h1 className="text-xl font-bold text-gray-900">{t("auth.password.resetTitle")}</h1>
              <p className="mt-1 text-[13px] text-gray-500">
                {t("auth.password.resetDescription")}
              </p>
            </div>

            {(!token || linkInvalid) && !isSuccess ? (
              <div className="space-y-5 text-center">
                <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-4">
                  <p className="text-sm font-medium text-red-700">
                    {linkInvalid
                      ? t("auth.passwordReset.linkInvalid")
                      : t("auth.password.invalidToken")}
                  </p>
                </div>
                <a
                  href="/forgot-password"
                  className="inline-block w-full rounded-lg bg-primary-600 px-4 py-2.5 text-center text-sm font-medium text-white transition-colors hover:bg-primary-700"
                >
                  {t("auth.password.requestNewLink")}
                </a>
              </div>
            ) : isSuccess ? (
              <div className="space-y-5 text-center">
                <div className="rounded-lg border border-green-200 bg-green-50 p-4">
                  <p className="text-sm font-medium text-green-700">
                    {t("auth.password.resetSuccess")}
                  </p>
                </div>
                <a
                  href="/login"
                  className="inline-block w-full rounded-lg bg-primary-600 px-4 py-2.5 text-center text-sm font-medium text-white transition-colors hover:bg-primary-700"
                >
                  {t("auth.password.backToSignIn")}
                </a>
              </div>
            ) : (
              <form method="post" onSubmit={handleSubmit} className="space-y-5">
                <div>
                  <label
                    htmlFor="password"
                    className="mb-1.5 block text-sm font-medium text-gray-700"
                  >
                    {t("auth.password.newPassword")}
                  </label>
                  <div className="relative">
                    <input
                      id="password"
                      type={showPassword ? "text" : "password"}
                      value={password}
                      onChange={(event) => setPassword(event.target.value)}
                      required
                      placeholder={t("auth.passwordRules.placeholder")}
                      autoComplete="new-password"
                      aria-describedby="password-rules"
                      aria-invalid={showUnmet && !lengthOk}
                      className={`w-full rounded-lg border px-4 py-2.5 pr-12 text-sm text-gray-900 focus:border-transparent focus:outline-none focus:ring-2 focus:ring-primary-500 ${
                        showUnmet && !lengthOk
                          ? "border-red-300 ring-1 ring-red-300"
                          : "border-gray-300"
                      }`}
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword(!showPassword)}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-500 hover:text-gray-700"
                      aria-label={showPassword ? t("auth.password.hide") : t("auth.password.show")}
                    >
                      {showPassword ? (
                        <EyeSlashIcon className="h-5 w-5" />
                      ) : (
                        <EyeIcon className="h-5 w-5" />
                      )}
                    </button>
                  </div>
                </div>
                <div>
                  <label
                    htmlFor="confirmPassword"
                    className="mb-1.5 block text-sm font-medium text-gray-700"
                  >
                    {t("auth.register.confirmPasswordLabel")}
                  </label>
                  <div className="relative">
                    <input
                      id="confirmPassword"
                      type={showConfirmPassword ? "text" : "password"}
                      value={confirmPassword}
                      onChange={(event) => setConfirmPassword(event.target.value)}
                      required
                      placeholder={t("auth.register.confirmPasswordPlaceholder")}
                      autoComplete="new-password"
                      aria-describedby="password-rules"
                      aria-invalid={showUnmet && !matchOk}
                      className={`w-full rounded-lg border px-4 py-2.5 pr-12 text-sm text-gray-900 focus:border-transparent focus:outline-none focus:ring-2 focus:ring-primary-500 ${
                        showUnmet && !matchOk
                          ? "border-red-300 ring-1 ring-red-300"
                          : "border-gray-300"
                      }`}
                    />
                    <button
                      type="button"
                      onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-500 hover:text-gray-700"
                      aria-label={
                        showConfirmPassword ? t("auth.password.hide") : t("auth.password.show")
                      }
                    >
                      {showConfirmPassword ? (
                        <EyeSlashIcon className="h-5 w-5" />
                      ) : (
                        <EyeIcon className="h-5 w-5" />
                      )}
                    </button>
                  </div>
                </div>
                <PasswordChecklist
                  id="password-rules"
                  password={password}
                  confirmPassword={confirmPassword}
                  showUnmet={showUnmet}
                  copy={{
                    minLength: t("auth.passwordRules.minLength"),
                    match: t("auth.passwordRules.match"),
                    hardToGuess: t("auth.passwordRules.hardToGuess"),
                    notLeaked: t("auth.passwordRules.notLeaked"),
                    met: t("auth.passwordRules.met"),
                    notMet: t("auth.passwordRules.notMet"),
                  }}
                />
                {submitError && (
                  <div role="alert" className="rounded-lg border-2 border-red-300 bg-red-50 p-4">
                    <p className="text-sm font-semibold text-red-800">{submitError}</p>
                  </div>
                )}
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="w-full rounded-lg bg-primary-600 px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-primary-700 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {isSubmitting ? t("auth.password.resetting") : t("auth.password.resetButton")}
                </button>
                <p className="text-center text-sm text-gray-600">
                  {t("auth.password.rememberPassword")}{" "}
                  <a href="/login" className="font-medium text-primary-600 hover:text-primary-700">
                    {t("auth.register.signIn")}
                  </a>
                </p>
              </form>
            )}
          </div>
        </div>
      </div>
      <div
        className="relative hidden min-h-screen flex-1 overflow-hidden bg-cover bg-center lg:block"
        style={{ backgroundImage: "url('/hotel-hero.JPG')" }}
        aria-hidden="true"
      >
        <div className="absolute inset-0 bg-gray-950/20" />
      </div>
    </div>
  );
}

export default function ResetPasswordPage() {
  return (
    <Suspense fallback={<div className="min-h-screen bg-gray-50" />}>
      <ResetPasswordContent />
    </Suspense>
  );
}
