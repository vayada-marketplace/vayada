"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useRef } from "react";

import { PageLayout } from "@/components/layout/PageLayout";
import { useTranslation } from "@/lib/i18n";
import { ApiErrorResponse } from "@/services/api/client";
import {
  conciergeConnectHotelId,
  finishConciergeConnect,
} from "@/services/api/conciergeConnectClient";

/**
 * VAY-2539: Facebook Login for Business sends the hotel back here with a code. Once next-api has
 * it, the hotel goes back to the Concierge page, which shows the account or why it failed.
 */
function ConnectCallback() {
  const { t } = useTranslation();
  const params = useSearchParams();
  const router = useRouter();
  // Meta's code works once; React runs effects twice in development.
  const sent = useRef(false);

  useEffect(() => {
    if (sent.current) return;
    sent.current = true;
    const code = params.get("code");
    const state = params.get("state");
    // Keep the code out of the browser history.
    window.history.replaceState(null, "", window.location.pathname);
    const hotelId = state ? conciergeConnectHotelId(state) : null;
    const back = (error?: string) =>
      router.replace(
        error ? `/concierge?connect_error=${encodeURIComponent(error)}` : "/concierge",
      );
    if (!code || !state || !hotelId) return back("cancelled");
    finishConciergeConnect(hotelId, { code, state })
      .then(() => back())
      .catch((error: unknown) =>
        back((error instanceof ApiErrorResponse && error.data.code) || "failed"),
      );
  }, [params, router]);

  return (
    <PageLayout>
      <p role="status" className="mx-auto max-w-lg py-12 text-center text-base text-gray-900">
        {t("concierge.connect.connecting")}
      </p>
    </PageLayout>
  );
}

export default function ConciergeConnectCallbackPage() {
  return (
    <Suspense>
      <ConnectCallback />
    </Suspense>
  );
}
