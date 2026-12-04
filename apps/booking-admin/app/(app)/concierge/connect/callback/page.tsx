"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useRef, useState } from "react";

import { PageLayout } from "@/components/layout/PageLayout";
import { useTranslation } from "@/lib/i18n";
import { ApiErrorResponse } from "@/services/api/client";
import {
  conciergeConnectHotelId,
  finishConciergeConnect,
} from "@/services/api/conciergeConnectClient";

/** VAY-2539: Facebook Login for Business sends the hotel back here with a code. */
const ERROR_KEYS: Record<string, string> = {
  connect_expired: "concierge.connect.expired",
  no_instagram_account: "concierge.connect.noInstagram",
  several_instagram_accounts: "concierge.connect.severalAccounts",
  page_messaging_not_allowed: "concierge.connect.messagingNotAllowed",
  instagram_connected_elsewhere: "concierge.connect.elsewhere",
};

function ConnectCallback() {
  const { t } = useTranslation();
  const params = useSearchParams();
  const [messageKey, setMessageKey] = useState("concierge.connect.connecting");
  const [username, setUsername] = useState<string | null>(null);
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
    if (!code || !state || !hotelId) {
      setMessageKey("concierge.connect.cancelled");
      return;
    }
    finishConciergeConnect(hotelId, { code, state })
      .then(({ connection }) => {
        setUsername(connection?.username ?? null);
        setMessageKey("concierge.connect.connected");
      })
      .catch((error: unknown) =>
        setMessageKey(
          (error instanceof ApiErrorResponse && ERROR_KEYS[error.data.code ?? ""]) ||
            "concierge.connect.failed",
        ),
      );
  }, [params]);

  return (
    <PageLayout>
      <div className="mx-auto max-w-lg space-y-4 py-12 text-center">
        <p role="status" className="text-base text-gray-900">
          {t(messageKey)}
          {username ? ` (@${username})` : ""}
        </p>
        {messageKey !== "concierge.connect.connecting" && (
          <Link href="/concierge" className="text-sm font-medium text-primary-600 underline">
            {t("concierge.connect.back")}
          </Link>
        )}
      </div>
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
