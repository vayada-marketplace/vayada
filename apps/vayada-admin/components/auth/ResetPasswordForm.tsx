"use client";

import { useState, useEffect, Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { EyeIcon, EyeSlashIcon } from "@heroicons/react/24/outline";
import PasswordChecklist, {
  passwordMeetsLength,
  passwordsMatch,
} from "@vayada/product-onboarding/PasswordChecklist";
import { confirmPasswordReset } from "@vayada/product-onboarding/passwordReset";

interface ResetPasswordFormProps {
  loginHref?: string;
  forgotPasswordHref?: string;
  onSuccess?: () => void;
}

function ResetPasswordFormInner({
  loginHref = "/login",
  forgotPasswordHref = "/forgot-password",
  onSuccess,
}: ResetPasswordFormProps) {
  const searchParams = useSearchParams();
  const token = searchParams.get("token");

  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [showUnmet, setShowUnmet] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [linkInvalid, setLinkInvalid] = useState(false);
  const lengthOk = passwordMeetsLength(password);
  const matchOk = passwordsMatch(password, confirmPassword);
  const [isSuccess, setIsSuccess] = useState(false);

  useEffect(() => {
    if (isSuccess && onSuccess) {
      const timer = setTimeout(() => {
        onSuccess();
      }, 3000);
      return () => clearTimeout(timer);
    }
  }, [isSuccess, onSuccess]);

  if ((!token || linkInvalid) && !isSuccess) {
    return (
      <div className="text-center space-y-5">
        <div role="alert" className="bg-red-50 border border-red-200 rounded-lg p-4">
          <p className="text-sm text-red-700 font-medium">
            {linkInvalid
              ? "This reset link has expired or was already used. Request a new link."
              : "Invalid or missing reset token. Please request a new password reset link."}
          </p>
        </div>
        <a
          href={forgotPasswordHref}
          className="inline-block w-full text-center px-4 py-2.5 bg-primary-600 text-white rounded-lg text-sm font-medium hover:bg-primary-700 transition-colors"
        >
          Request New Reset Link
        </a>
      </div>
    );
  }

  if (isSuccess) {
    return (
      <div className="text-center space-y-5">
        <div className="bg-green-50 border border-green-200 rounded-lg p-4">
          <p className="text-sm text-green-700 font-medium">
            Password reset successful! Redirecting to sign in...
          </p>
        </div>
        <a
          href={loginHref}
          className="inline-block w-full text-center px-4 py-2.5 bg-primary-600 text-white rounded-lg text-sm font-medium hover:bg-primary-700 transition-colors"
        >
          Back to Sign In
        </a>
      </div>
    );
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    setSubmitError("");
    if (!lengthOk || !matchOk) {
      setShowUnmet(true);
      return;
    }

    setIsSubmitting(true);
    const outcome = await confirmPasswordReset(token ?? "", password);
    setIsSubmitting(false);
    if (outcome === "ok") setIsSuccess(true);
    else if (outcome === "reset_link_invalid") setLinkInvalid(true);
    else if (outcome === "password_too_weak")
      setSubmitError(
        "This password is too easy to guess or appeared in a data leak. Try several unrelated words, or let a password manager create one.",
      );
    else setSubmitError("We couldn't reset your password just now. Please try again in a moment.");
  };

  return (
    <form method="post" onSubmit={handleSubmit} className="space-y-5">
      {/* New Password */}
      <div>
        <label htmlFor="password" className="block text-sm font-medium text-gray-700 mb-1.5">
          New Password
        </label>
        <div className="relative">
          <input
            id="password"
            type={showPassword ? "text" : "password"}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            placeholder="At least 10 characters"
            autoComplete="new-password"
            aria-describedby="password-rules"
            aria-invalid={showUnmet && !lengthOk}
            className={`w-full px-4 py-2.5 border rounded-lg focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-transparent pr-12 text-sm text-gray-900 ${
              showUnmet && !lengthOk ? "border-red-300 ring-1 ring-red-300" : "border-gray-300"
            }`}
          />
          <button
            type="button"
            onClick={() => setShowPassword(!showPassword)}
            className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-500 hover:text-gray-700"
          >
            {showPassword ? <EyeSlashIcon className="w-5 h-5" /> : <EyeIcon className="w-5 h-5" />}
          </button>
        </div>
      </div>

      {/* Confirm Password */}
      <div>
        <label htmlFor="confirmPassword" className="block text-sm font-medium text-gray-700 mb-1.5">
          Confirm Password
        </label>
        <div className="relative">
          <input
            id="confirmPassword"
            type={showConfirmPassword ? "text" : "password"}
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            required
            placeholder="Confirm your password"
            autoComplete="new-password"
            aria-describedby="password-rules"
            aria-invalid={showUnmet && !matchOk}
            className={`w-full px-4 py-2.5 border rounded-lg focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-transparent pr-12 text-sm text-gray-900 ${
              showUnmet && !matchOk ? "border-red-300 ring-1 ring-red-300" : "border-gray-300"
            }`}
          />
          <button
            type="button"
            onClick={() => setShowConfirmPassword(!showConfirmPassword)}
            className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-500 hover:text-gray-700"
          >
            {showConfirmPassword ? (
              <EyeSlashIcon className="w-5 h-5" />
            ) : (
              <EyeIcon className="w-5 h-5" />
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
          minLength: "At least 10 characters",
          match: "Both passwords match",
          hardToGuess:
            "Hard to guess: use several unrelated words, or let a password manager create one. Avoid names, dates and simple sequences like 12345.",
          notLeaked: "Not from a known data leak. Passwords that appeared in a leak are refused.",
          met: "done",
          notMet: "not yet",
        }}
      />

      {/* Submit Error */}
      {submitError && (
        <div role="alert" className="bg-red-50 border-2 border-red-300 rounded-lg p-4">
          <p className="text-sm text-red-800 font-semibold">{submitError}</p>
        </div>
      )}

      {/* Submit Button */}
      <button
        type="submit"
        disabled={isSubmitting}
        className="w-full px-4 py-2.5 bg-primary-600 text-white text-sm font-medium rounded-lg hover:bg-primary-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
      >
        {isSubmitting ? "Resetting..." : "Reset Password"}
      </button>

      {/* Login Link */}
      <div className="text-center">
        <p className="text-sm text-gray-600">
          Remember your password?{" "}
          <a href={loginHref} className="text-primary-600 hover:text-primary-700 font-medium">
            Sign in
          </a>
        </p>
      </div>
    </form>
  );
}

export default function ResetPasswordForm(props: ResetPasswordFormProps) {
  return (
    <Suspense fallback={<div className="text-center text-sm text-gray-500">Loading...</div>}>
      <ResetPasswordFormInner {...props} />
    </Suspense>
  );
}
