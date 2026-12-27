"use client";

import { useRouter } from "next/navigation";
import ResetPasswordForm from "@/components/auth/ResetPasswordForm";

export default function ResetPasswordPage() {
  const router = useRouter();

  return (
    <div className="min-h-screen flex items-center justify-center bg-gray-50 px-4">
      <div className="w-full max-w-sm bg-white rounded-lg shadow-lg p-8">
        {/* Logo/Title */}
        <div className="mb-6 text-center">
          <div className="inline-flex items-center justify-center w-10 h-10 bg-primary-600 rounded-lg mb-3">
            <span className="text-white font-bold text-[16px]">V</span>
          </div>
          <h1 className="text-xl font-bold text-gray-900">Vayada Admin</h1>
          <p className="text-[13px] text-gray-500 mt-1">Set your new password</p>
        </div>

        <ResetPasswordForm onSuccess={() => router.push("/login")} />
      </div>
    </div>
  );
}
