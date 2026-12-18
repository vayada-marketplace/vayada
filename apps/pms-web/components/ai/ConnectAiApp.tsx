"use client";

import { useEffect, useState } from "react";
import type { SetupTrack } from "@vayada/domain-hotels";
import { useTranslation } from "@/lib/i18n";
import { ApiErrorResponse } from "@/services/api/client";
import {
  connectAiApp,
  getAiConnectPreview,
  type AiConnectPreview,
} from "@/services/api/aiConnectClient";
import { sharedHotelSetupApi } from "@/services/api/sharedHotelSetupClient";
import { getAuthSessionUser } from "@/services/auth/sessionStore";
import CreateHotelForAi from "./CreateHotelForAi";
import { roleLabel } from "./roleLabel";

/** VAY-2723: an account with no hotel names it first; "ready" once it has one (or can't tell). */
type HotelState =
  | { kind: "checking" }
  | { kind: "needed"; organization: { selectedTracks: SetupTrack[]; trackRevision: number } }
  | { kind: "ready" };

/** What the page shows instead of the card (approved VAY-2511 outcomes board). */
type Outcome =
  | "not_open"
  | "switched_off"
  | "no_access"
  | "link_expired"
  | "cancelled"
  | "unavailable"
  | "almost_done";

function outcomeOf(error: unknown): Outcome {
  if (!(error instanceof ApiErrorResponse)) return "unavailable";
  const code = error.data.code;
  if (code === "not_open" || code === "switched_off" || code === "no_access") return code;
  if (code === "link_expired") return "link_expired";
  return error.status >= 500 ? "unavailable" : "no_access";
}

/**
 * The connect page (VAY-2512, approved VAY-2511 board): WorkOS's Login URI sends the browser
 * here with `external_auth_id` whenever an AI app connects to a vayada login, also after a
 * remove. The PMS sign-in comes first; then this card asks every time. It can't know which app
 * asks: the AI app's own screen (WorkOS) names it next.
 */
export default function ConnectAiApp({ externalAuthId }: { externalAuthId: string | null }) {
  const { t } = useTranslation();
  const [preview, setPreview] = useState<AiConnectPreview | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(externalAuthId ? null : "link_expired");
  const [busy, setBusy] = useState(false);
  const [hotel, setHotel] = useState<HotelState>({ kind: "checking" });
  // VAY-2723: the new hotel exists, but its first run (payments, plan…) didn't finish.
  const [firstRunMissed, setFirstRunMissed] = useState(false);
  const name = getAuthSessionUser()?.name;

  useEffect(() => {
    if (!externalAuthId) return;
    let cancelled = false;
    sharedHotelSetupApi
      .getStatus({ entryProduct: "pms", propertyId: null })
      .then((status) => {
        if (cancelled) return;
        setHotel(
          status.propertySelection.availableProperties.length === 0
            ? {
                kind: "needed",
                organization: {
                  selectedTracks: status.organization.selectedTracks,
                  trackRevision: status.organization.trackRevision,
                },
              }
            : { kind: "ready" },
        );
      })
      // Can't tell: the card's own preview says what this login can do.
      .catch(() => {
        if (!cancelled) setHotel({ kind: "ready" });
      });
    return () => {
      cancelled = true;
    };
  }, [externalAuthId]);

  useEffect(() => {
    if (!externalAuthId || hotel.kind !== "ready") return;
    let cancelled = false;
    getAiConnectPreview()
      .then((result) => {
        if (cancelled) return;
        setPreview(result);
        if (result.blocked) setOutcome(result.blocked);
      })
      .catch((error: unknown) => {
        if (!cancelled) setOutcome(outcomeOf(error));
      });
    return () => {
      cancelled = true;
    };
  }, [externalAuthId, hotel.kind]);

  async function connect() {
    if (!externalAuthId || busy) return;
    setBusy(true);
    try {
      const { redirectUri } = await connectAiApp(externalAuthId);
      setOutcome("almost_done");
      window.location.assign(redirectUri);
    } catch (error) {
      setOutcome(outcomeOf(error));
      setBusy(false);
    }
  }

  // No preview when the API refused this login outright: the account stays unnamed.
  const account = preview?.accountName ?? t("aiConnect.thisAccount");
  const role = preview ? roleLabel(t, preview) : "";

  return (
    <div className="mx-auto flex max-w-[480px] flex-col gap-5 px-4 py-8 md:py-12">
      {/* Outcomes replace the title and text: read out when they change. */}
      <div className="flex flex-col gap-2" aria-live="polite">
        <div className="flex items-center gap-2 text-xs">
          <span className="rounded-full border border-gray-200 bg-white px-2.5 py-1 font-medium text-gray-700">
            {t("aiConnect.pill")}
          </span>
          <span className="text-gray-500">{t("aiConnect.step")}</span>
        </div>
        <h1 className="text-[22px] font-bold leading-[30px] text-gray-900">
          {t(outcome ? `aiConnect.outcome.${outcome}.title` : "aiConnect.title", { account })}
        </h1>
        <p className="text-sm text-gray-600">
          {t(outcome ? `aiConnect.outcome.${outcome}.body` : "aiConnect.intro", { account })}
        </p>
      </div>

      {!outcome && preview && (
        <div className="overflow-hidden rounded-xl border-[1.5px] border-primary-600 bg-white shadow-sm">
          <div className="flex items-center gap-2 bg-primary-50 px-3.5 py-2.5 text-xs font-semibold text-primary-700">
            <span className="flex-1">{t("aiConnect.cardHeader")}</span>
            <span className="text-[11px] font-medium">{t("aiConnect.linkLifetime")}</span>
          </div>
          <div className="flex flex-col gap-3 px-3.5 pt-3.5">
            <h2 className="text-base font-semibold text-gray-900">
              {t("aiConnect.question", { account: preview.accountName })}
            </h2>
            <dl className="rounded-lg border border-gray-100 text-[13px]">
              {[
                [t("aiConnect.account"), preview.accountName],
                [t("aiConnect.login"), name ? `${name} · ${preview.email}` : preview.email],
                [t("aiConnect.rights"), t("aiConnect.rightsValue", { role })],
              ].map(([label, value], index) => (
                <div
                  key={label}
                  className={`flex gap-3 px-2.5 py-2 ${index < 2 ? "border-b border-gray-100" : ""}`}
                >
                  <dt className="w-16 shrink-0 text-xs text-gray-500">{label}</dt>
                  <dd className="flex-1 font-medium text-gray-900">{value}</dd>
                </div>
              ))}
            </dl>
            <div className="flex flex-col gap-1.5">
              <p className="text-xs font-semibold text-gray-700">{t("aiConnect.canDo")}</p>
              <p className="flex gap-2 text-[13px] text-gray-700">
                <span className="mt-[7px] h-[5px] w-[5px] shrink-0 rounded-full bg-gray-400" />
                {t("aiConnect.canRead")}
              </p>
              <p className="flex gap-2 text-[13px] text-gray-700">
                <span className="mt-[7px] h-[5px] w-[5px] shrink-0 rounded-full bg-amber-600" />
                {t("aiConnect.cannot")}
              </p>
            </div>
            <p className="rounded-lg border border-gray-100 bg-gray-50 px-3 py-2.5 text-xs text-gray-700">
              <span className="font-semibold">{t("aiConnect.tipTitle")}</span>{" "}
              {t("aiConnect.tipBody")}
            </p>
          </div>
          <div className="flex flex-col gap-2.5 p-3.5">
            <div className="flex gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => setOutcome("cancelled")}
                className="h-10 rounded-md border border-gray-300 bg-white px-4 text-[13px] font-medium text-gray-700"
              >
                {t("common.cancel")}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void connect()}
                className="h-10 flex-1 rounded-md bg-primary-600 px-4 text-[13px] font-semibold text-white disabled:opacity-60"
              >
                {t("aiConnect.yes")}
              </button>
            </div>
            <p className="text-[11px] text-gray-500">{t("aiConnect.footnote")}</p>
          </div>
        </div>
      )}

      {!outcome && hotel.kind === "needed" && (
        <CreateHotelForAi
          organization={hotel.organization}
          onCreated={(_propertyId, firstRunDone) => {
            setFirstRunMissed(!firstRunDone);
            setHotel({ kind: "ready" });
          }}
        />
      )}

      {firstRunMissed && (
        <p
          role="status"
          className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 text-xs text-amber-900"
        >
          {t("aiConnect.hotel.firstRunMissed")}
        </p>
      )}

      {!outcome && !preview && hotel.kind !== "needed" && (
        <p role="status" className="px-1 text-sm text-gray-500">
          {t("common.loading")}
        </p>
      )}

      {!outcome && preview && (
        <div className="flex flex-col gap-2.5 px-1 text-[13px] text-gray-600">
          <p>{t("aiConnect.notYou")}</p>
          <p>{t("aiConnect.ownerEmail")}</p>
        </div>
      )}
    </div>
  );
}
