"use client";

import { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import ConnectAiApp from "@/components/ai/ConnectAiApp";
import { authService } from "@/services/auth";

/**
 * /ai/connect: WorkOS's Login URI for AI apps (VAY-2512). WorkOS adds `external_auth_id`; a
 * signed-out person signs in to the PMS first and comes back to this same link.
 *
 * VAY-2723: outside the PMS shell, so its setup guard doesn't send an account with no hotel to
 * Booking Admin's setup: this page names the hotel itself, and the AI app fills in the rest.
 */
export default function AiConnectPage() {
  return (
    <Suspense fallback={null}>
      <SignedInConnect />
    </Suspense>
  );
}

function SignedInConnect() {
  const router = useRouter();
  const externalAuthId = useSearchParams().get("external_auth_id");
  const [signedIn, setSignedIn] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const toLogin = () => {
      const returnTo = `${window.location.pathname}${window.location.search}`;
      router.replace(`/login?${new URLSearchParams({ returnTo }).toString()}`);
    };
    authService
      .ensureSession()
      .then((authorized) => {
        if (cancelled) return;
        if (!authorized || !authService.isHotelAdmin()) toLogin();
        else setSignedIn(true);
      })
      .catch(() => {
        if (!cancelled) toLogin();
      });
    return () => {
      cancelled = true;
    };
  }, [router]);

  if (!signedIn) return null;
  return (
    <main className="min-h-[100dvh] bg-gray-50">
      <ConnectAiApp externalAuthId={externalAuthId} />
    </main>
  );
}
