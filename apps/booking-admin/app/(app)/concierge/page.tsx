"use client";

import { CheckIcon } from "@heroicons/react/24/outline";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState, type ReactNode } from "react";

import { PageHeader, PageLayout } from "@/components/layout/PageLayout";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { ToggleSwitch } from "@/components/ui/ToggleSwitch";
import { shareConciergeState } from "@/components/concierge/conciergeFeature";
import { useTranslation } from "@/lib/i18n";
import { getSelectedBookingHotelId } from "@/services/api/bookingHotelScope";
import { ApiErrorResponse } from "@/services/api/client";
import {
  beginConciergeConnect,
  disconnectConcierge,
  readConciergeConnection,
  setConciergeLive,
  type ConciergeState,
} from "@/services/api/conciergeConnectClient";

/**
 * Concierge's page (VAY-2551, first slice): connect Instagram through Facebook (board "Setup 1"),
 * then the switch, the account and disconnecting (board "Concierge · Settings"), and the reply a
 * new chat gets (decision 257: the page is the setup; no wizard yet). Results and the other
 * settings come with the conversation engine.
 */

// Why a connect failed (from /concierge/connect/callback): board "Setup 1 · Connection errors".
const CONNECT_ERRORS: Record<string, { title?: string; body: string; support?: boolean }> = {
  cancelled: {
    title: "concierge.connect.cancelled.title",
    body: "concierge.connect.cancelled.body",
  },
  no_instagram_account: {
    title: "concierge.connect.noInstagram.title",
    body: "concierge.connect.noInstagram.body",
  },
  instagram_connected_elsewhere: {
    title: "concierge.connect.elsewhere.title",
    body: "concierge.connect.elsewhere.body",
    support: true,
  },
  connect_expired: { body: "concierge.connect.expired" },
  several_instagram_accounts: { body: "concierge.connect.severalAccounts" },
  page_messaging_not_allowed: { body: "concierge.connect.messagingNotAllowed" },
};
// "Before you connect"; the Facebook Page line is decision 257 (Facebook login only finds
// Instagram accounts linked to a Page the person manages).
const CHECKLIST = [
  "concierge.connect.checkProfessional",
  "concierge.connect.checkMessages",
  "concierge.connect.checkPage",
];
const META_DOWN = {
  title: "concierge.connect.failed.title",
  body: "concierge.connect.failed.body",
};

/** Bold for the parts a translation wraps in <b>…</b>; everything else stays plain text. */
function withBold(text: string): ReactNode[] {
  return text
    .split(/<b>(.*?)<\/b>/)
    .map((part, index) => (index % 2 ? <strong key={index}>{part}</strong> : part));
}

const initials = (name: string) =>
  name
    .split(/[\s._-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word[0]!.toUpperCase())
    .join("") || "IG";

function Concierge() {
  const { t, locale } = useTranslation();
  const params = useSearchParams();
  // undefined until read in the browser, null when no hotel is selected.
  const [hotelId, setHotelId] = useState<string | null>();
  const [state, setState] = useState<ConciergeState | null>(null);
  const [problem, setProblem] = useState<"not_available" | "failed" | null>(null);
  const [connectError] = useState(() => params.get("connect_error"));
  const [busy, setBusy] = useState(false);
  const [actionFailed, setActionFailed] = useState(false);
  const [confirming, setConfirming] = useState(false);

  useEffect(() => {
    // The error shows once; reloading the page doesn't bring it back.
    if (connectError) window.history.replaceState(null, "", window.location.pathname);
    const selected = getSelectedBookingHotelId();
    setHotelId(selected);
    if (!selected) return;
    readConciergeConnection(selected)
      .then((next) => {
        setState(next);
        // The menu and Feature Hub follow what this page shows (VAY-2547).
        shareConciergeState(selected, next);
      })
      .catch((error: unknown) =>
        setProblem(
          error instanceof ApiErrorResponse && error.data.code === "concierge_not_available"
            ? "not_available"
            : "failed",
        ),
      );
  }, [connectError]);

  async function run(action: () => Promise<ConciergeState | void>) {
    setBusy(true);
    setActionFailed(false);
    try {
      const next = await action();
      if (next) setState(next);
      if (next && hotelId) shareConciergeState(hotelId, next);
    } catch {
      setActionFailed(true);
    } finally {
      setBusy(false);
    }
  }
  const connect = () => run(() => beginConciergeConnect(hotelId!));

  const connection = state?.connection?.status === "active" ? state.connection : null;
  const account = connection ? (connection.username ?? connection.displayName ?? "") : "";
  const handle = connection?.username ? `@${connection.username}` : account;
  const live = Boolean(connection && state?.live);

  const header = (
    <PageHeader
      title={
        <span className="flex items-center gap-3">
          {t("concierge.page.title")}
          {connection && (
            <span
              className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[12px] font-semibold ${
                live ? "bg-green-50 text-green-700" : "bg-gray-100 text-gray-600"
              }`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${live ? "bg-green-500" : "bg-gray-400"}`}
              />
              {t(live ? "concierge.page.live" : "concierge.page.paused")}
            </span>
          )}
        </span>
      }
      subtitle={
        connection ? `${t("concierge.page.subtitle")} · ${handle}` : t("concierge.page.subtitle")
      }
    />
  );

  if (!hotelId || problem || !state)
    return (
      <PageLayout>
        {header}
        <p role={problem ? "alert" : "status"} className="text-[13px] text-gray-600">
          {problem === "not_available"
            ? t("concierge.page.notAvailable")
            : problem || hotelId === null
              ? t("concierge.page.failed")
              : t("common.loading")}
        </p>
      </PageLayout>
    );

  const failed = actionFailed && (
    <p role="alert" className="text-[13px] text-red-700">
      {t("concierge.page.failed")}
    </p>
  );

  if (!connection) {
    const error = connectError ? (CONNECT_ERRORS[connectError] ?? META_DOWN) : null;
    return (
      <PageLayout>
        {header}
        <section className="max-w-2xl space-y-5 rounded-xl border border-gray-200 bg-white p-6">
          <div className="space-y-1.5">
            <h2 className="text-[18px] font-semibold text-gray-900">
              {t("concierge.connect.title")}
            </h2>
            <p className="text-[14px] text-gray-700">{t("concierge.connect.intro")}</p>
          </div>
          <div className="space-y-2.5 rounded-lg bg-gray-50 p-4">
            <p className="text-[13px] font-semibold text-gray-900">
              {t("concierge.connect.before")}
            </p>
            <ul className="space-y-2">
              {CHECKLIST.map((key) => (
                <li key={key} className="flex gap-2.5 text-[13px] text-gray-800">
                  <CheckIcon className="mt-0.5 h-4 w-4 shrink-0 text-green-600" aria-hidden />
                  <span>{withBold(t(key))}</span>
                </li>
              ))}
            </ul>
          </div>
          {error && (
            <div role="alert" className="space-y-1 rounded-lg border border-red-200 bg-red-50 p-4">
              {error.title && (
                <p className="text-[13px] font-semibold text-red-800">{t(error.title)}</p>
              )}
              <p className="text-[13px] text-red-800">{t(error.body)}</p>
              <div className="pt-2">
                {error.support ? (
                  <a
                    href="https://vayada.com/contact"
                    target="_blank"
                    rel="noreferrer"
                    className="text-[13px] font-medium text-red-800 underline"
                  >
                    {t("concierge.connect.contactSupport")}
                  </a>
                ) : (
                  <Button variant="outline" size="sm" onClick={connect} disabled={busy}>
                    {t("concierge.connect.tryAgain")}
                  </Button>
                )}
              </div>
            </div>
          )}
          {failed}
          <Button onClick={connect} disabled={busy}>
            {t("concierge.connect.continue")}
          </Button>
        </section>
      </PageLayout>
    );
  }

  return (
    <PageLayout>
      {header}
      <div className="max-w-5xl space-y-4">
        {failed}
        {/* The guest preview sits under the switch on a phone and beside the cards on a laptop. */}
        <div
          className={`grid items-start gap-4 ${
            state.firstReply ? "lg:grid-cols-[minmax(0,1fr)_280px] lg:grid-rows-[auto_1fr]" : ""
          }`}
        >
          <section className="rounded-xl border border-gray-200 bg-white px-5 py-2 lg:col-start-1 lg:row-start-1">
            <ToggleSwitch
              enabled={live}
              disabled={busy}
              label={t(live ? "concierge.settings.liveTitle" : "concierge.settings.pausedTitle")}
              description={t(
                live ? "concierge.settings.liveText" : "concierge.settings.pausedText",
              )}
              onChange={() => run(() => setConciergeLive(hotelId, !live))}
            />
          </section>
          {state.firstReply && (
            <section
              aria-labelledby="concierge-preview"
              className="lg:col-start-2 lg:row-span-2 lg:row-start-1"
            >
              <h2
                id="concierge-preview"
                className="mb-1.5 text-[11px] font-bold uppercase tracking-wider text-gray-500"
              >
                {t("concierge.preview.title")}
              </h2>
              <div className="rounded-xl border border-gray-200 bg-white p-3">
                <p className="mb-2 flex items-center gap-2 border-b border-gray-100 pb-2 text-[12px] font-semibold text-gray-900">
                  <span aria-hidden className="h-6 w-6 rounded-full bg-gray-700" />
                  {connection.username ?? account}
                </p>
                <p className="my-1.5 ml-auto w-fit max-w-[85%] rounded-2xl bg-primary-500 px-3 py-2 text-[12px] leading-snug text-white">
                  {t("concierge.preview.guest")}
                </p>
                {/* Concierge's reply is English for every guest in v1. */}
                <p
                  lang="en"
                  className="my-1.5 w-fit max-w-[85%] rounded-2xl bg-gray-100 px-3 py-2 text-[12px] leading-snug text-gray-900"
                >
                  {state.firstReply}
                </p>
              </div>
              <p className="mt-1.5 text-[12px] text-gray-500">{t("concierge.preview.note")}</p>
            </section>
          )}
          <section className="flex flex-wrap items-center gap-4 rounded-xl border border-gray-200 bg-white p-5 lg:col-start-1 lg:row-start-2">
            <span
              aria-hidden
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-gray-700 text-[14px] font-semibold text-white"
            >
              {initials(connection.displayName ?? account)}
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-[12px] text-gray-500">{t("concierge.settings.account")}</p>
              <p className="truncate text-[15px] font-semibold text-gray-900">{handle}</p>
              <p className="text-[12px] text-green-700">
                {t("concierge.settings.connectedSince", {
                  // "14 Nov 2026" as on the board, in the admin's language.
                  date: new Date(connection.connectedAt).toLocaleDateString(
                    locale === "en" ? "en-GB" : locale,
                    {
                      day: "numeric",
                      month: "short",
                      year: "numeric",
                    },
                  ),
                })}
              </p>
            </div>
            <div className="flex gap-2">
              <Button variant="outline" onClick={connect} disabled={busy}>
                {t("concierge.settings.reconnect")}
              </Button>
              <Button
                variant="outline"
                className="text-red-700"
                onClick={() => setConfirming(true)}
                disabled={busy}
              >
                {t("concierge.settings.disconnect")}
              </Button>
            </div>
          </section>
        </div>
      </div>
      <ConfirmDialog
        open={confirming}
        tone="danger"
        title={t("concierge.disconnect.title", { account: handle })}
        message={t("concierge.disconnect.text")}
        confirmLabel={t("concierge.settings.disconnect")}
        cancelLabel={t("common.cancel")}
        loading={busy}
        onCancel={() => setConfirming(false)}
        onConfirm={() =>
          run(async () => {
            const next = await disconnectConcierge(hotelId);
            setConfirming(false);
            return next;
          })
        }
      />
    </PageLayout>
  );
}

export default function ConciergePage() {
  return (
    <Suspense>
      <Concierge />
    </Suspense>
  );
}
