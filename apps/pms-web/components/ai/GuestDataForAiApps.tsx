"use client";

import { useState } from "react";
import {
  CheckIcon,
  ClockIcon,
  InformationCircleIcon,
  LockClosedIcon,
  ShieldCheckIcon,
} from "@heroicons/react/24/outline";
import Modal from "@/components/Modal";
import { ApiErrorResponse } from "@/services/api/client";
import { useTranslation } from "@/lib/i18n";
import {
  GUEST_DATA_KINDS,
  setGuestData,
  type AiAppsOverview,
  type GuestDataKind,
  type GuestDataSwitch,
} from "@/services/api/aiAppsClient";

/** Every kind's words, as static keys (the catalogue test finds them). */
const WORDS: Record<
  GuestDataKind,
  {
    title: string;
    text: string;
    off: string;
    ask: string;
    who: string;
    leave: string;
    turnOn: string;
  }
> = {
  finance: {
    title: "aiApps.guest.finance",
    text: "aiApps.guest.financeText",
    off: "aiApps.guest.offFinance",
    ask: "aiApps.guest.askFinance",
    who: "aiApps.guest.whoFinance",
    leave: "aiApps.guest.leaveFinance",
    turnOn: "aiApps.guest.turnOnFinance",
  },
  guest_names: {
    title: "aiApps.guest.guestNames",
    text: "aiApps.guest.guestNamesText",
    off: "aiApps.guest.offGuestNames",
    ask: "aiApps.guest.askGuestNames",
    who: "aiApps.guest.whoGuestNames",
    leave: "aiApps.guest.leaveGuestNames",
    turnOn: "aiApps.guest.turnOnGuestNames",
  },
  guest_text: {
    title: "aiApps.guest.guestText",
    text: "aiApps.guest.guestTextText",
    off: "aiApps.guest.offGuestText",
    ask: "aiApps.guest.askGuestText",
    who: "aiApps.guest.whoGuestText",
    leave: "aiApps.guest.leaveGuestText",
    turnOn: "aiApps.guest.turnOnGuestText",
  },
  contact_details: {
    title: "aiApps.guest.contactDetails",
    text: "aiApps.guest.contactDetailsText",
    off: "aiApps.guest.offContactDetails",
    ask: "aiApps.guest.askContactDetails",
    who: "aiApps.guest.whoContactDetails",
    leave: "aiApps.guest.leaveContactDetails",
    turnOn: "aiApps.guest.turnOnContactDetails",
  },
};

/** Never on together (the server refuses it too): the other switch locks and says why. */
const PAIR: Partial<Record<GuestDataKind, { other: GuestDataKind; locked: string }>> = {
  guest_text: { other: "contact_details", locked: "aiApps.guest.lockedByContactDetails" },
  contact_details: { other: "guest_text", locked: "aiApps.guest.lockedByGuestText" },
};

/** The kinds that are on, in the page's order. */
export function guestDataOn(overview: AiAppsOverview): GuestDataKind[] {
  return GUEST_DATA_KINDS.filter((kind) => overview.guestData?.[kind]);
}

/** The words for a kind's name, for the line above the list of apps. */
export const guestDataTitle = (kind: GuestDataKind) => WORDS[kind].title;

/**
 * Settings › Connected AI apps › Guest data for AI apps (VAY-2529, decision 257). The owner turns
 * each kind on after one dialog and off in one tap; everyone else sees what is on, and who turned
 * it on. One setting for the whole account; it works on each AI app's next call.
 */
export default function GuestDataForAiApps({
  overview,
  onChanged,
}: {
  overview: AiAppsOverview & { guestData: NonNullable<AiAppsOverview["guestData"]> };
  /** Reloads the page's data; false when that failed. */
  onChanged: () => Promise<boolean>;
}) {
  const { t, locale } = useTranslation();
  const [asking, setAsking] = useState<GuestDataKind | null>(null);
  const [notice, setNotice] = useState<GuestDataKind | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { owner, accountName, connectionsEnabled, guestData } = overview;
  const onCount = guestDataOn(overview).length;

  // "5 Dec" as on the boards; plain "en" would give the US "Dec 5".
  const dateOf = (value: string) => {
    const date = new Date(value);
    return new Intl.DateTimeFormat(locale === "en" ? "en-GB" : locale, {
      day: "numeric",
      month: "short",
      ...(date.getFullYear() === new Date().getFullYear() ? {} : { year: "numeric" }),
    }).format(date);
  };
  const turnedOn = (on: GuestDataSwitch) => {
    const date = dateOf(on.at);
    if (on.byMe) return t("aiApps.guest.onByYou", { date });
    return on.byName
      ? t("aiApps.guest.onByName", { name: on.byName, date })
      : t("aiApps.guest.onOn", { date });
  };

  async function change(kind: GuestDataKind, on: boolean) {
    setBusy(true);
    setError("");
    try {
      await setGuestData(kind, on);
      setAsking(null);
      setNotice(on ? null : kind);
      if (!(await onChanged())) setError(t("aiApps.reloadError"));
    } catch (failure) {
      const status = failure instanceof ApiErrorResponse ? failure.status : 0;
      setError(
        t(
          status === 409
            ? "aiApps.guest.locked"
            : status === 403
              ? "aiApps.forbidden"
              : status === 401
                ? "aiApps.signedOut"
                : "aiApps.error",
        ),
      );
      // The other kind went on meanwhile: close the question and show the lock as it is now.
      if (status === 409) {
        setAsking(null);
        await onChanged();
      }
    }
    setBusy(false);
  }

  const row = (kind: GuestDataKind, inPair: boolean) => {
    const on = guestData[kind];
    const pair = PAIR[kind];
    const locked = !on && pair && guestData[pair.other] ? pair.locked : null;
    const titleId = `guest-data-${kind}`;
    return (
      <div
        key={kind}
        className={`flex items-start gap-4 border-t ${
          inPair ? "border-gray-200 bg-white px-3.5 py-3" : "border-gray-100 px-4 py-3.5 md:px-5"
        }`}
      >
        <div className="min-w-0 flex-1">
          <p id={titleId} className="text-sm font-semibold text-gray-900">
            {t(WORDS[kind].title)}
          </p>
          <p className="mt-px text-[13px] leading-[19px] text-gray-600">{t(WORDS[kind].text)}</p>
          {on && (
            <p className="mt-1.5 flex items-center gap-1.5 text-xs text-green-700">
              <CheckIcon className="h-3.5 w-3.5 shrink-0" aria-hidden />
              {turnedOn(on)}
            </p>
          )}
          {locked && owner && (
            <p className="mt-1.5 flex items-center gap-1.5 text-xs text-gray-500">
              <LockClosedIcon className="h-3.5 w-3.5 shrink-0" aria-hidden />
              {t(locked)}
            </p>
          )}
        </div>
        {owner ? (
          <button
            type="button"
            role="switch"
            aria-labelledby={titleId}
            aria-checked={Boolean(on)}
            disabled={busy || Boolean(locked)}
            onClick={() => {
              setError("");
              setNotice(null);
              if (on) void change(kind, false);
              else setAsking(kind);
            }}
            className={`relative mt-0.5 inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 focus-visible:ring-offset-2 disabled:opacity-50 ${
              on ? "bg-primary-600" : "bg-gray-300"
            }`}
          >
            <span
              className={`inline-block h-5 w-5 rounded-full bg-white shadow transition-transform ${
                on ? "translate-x-5" : "translate-x-0.5"
              }`}
            />
          </button>
        ) : (
          <span
            className={`mt-0.5 shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold ${
              on ? "bg-green-50 text-green-700" : "bg-gray-100 text-gray-600"
            }`}
          >
            {t(on ? "aiApps.on" : "aiApps.off")}
          </span>
        )}
      </div>
    );
  };

  return (
    <section className="rounded-xl border border-gray-200 bg-white" aria-labelledby="guest-data">
      <div className="flex items-start gap-4 p-4 md:p-5">
        <span className="hidden h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-primary-50 text-primary-600 sm:flex">
          <ShieldCheckIcon className="h-5 w-5" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 id="guest-data" className="text-[15px] font-semibold text-gray-900">
              {t("aiApps.guest.title")}
            </h2>
            <span
              className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                onCount > 0 ? "bg-primary-50 text-primary-700" : "bg-gray-100 text-gray-600"
              }`}
            >
              {onCount > 0
                ? t("aiApps.guest.countOn", { count: String(onCount) })
                : t("aiApps.guest.allOff")}
            </span>
          </div>
          <p className="mt-1 text-[13px] leading-5 text-gray-600">
            {owner
              ? t("aiApps.guest.intro", { account: accountName })
              : t("aiApps.guest.introStaff")}
          </p>
        </div>
      </div>
      {owner && !connectionsEnabled && (
        <p
          role="status"
          className="mx-4 mb-3 rounded-lg bg-amber-50 p-3 text-[13px] text-amber-900 md:mx-5"
        >
          {t("aiApps.guest.appsOff")}
        </p>
      )}
      {notice && (
        <p
          role="status"
          className="mx-4 mb-3 rounded-lg bg-gray-100 p-3 text-[13px] text-gray-700 md:mx-5"
        >
          {t(WORDS[notice].off)}
        </p>
      )}
      {error && !asking && (
        <p role="alert" className="mx-4 mb-3 rounded-lg bg-red-50 p-3 text-sm text-red-700 md:mx-5">
          {error}
        </p>
      )}
      <div>
        {row("finance", false)}
        {row("guest_names", false)}
        <div className="mx-2 mb-2.5 mt-1 overflow-hidden rounded-[10px] border border-gray-200 bg-gray-50 md:mx-3 md:mb-3">
          <p className="flex items-start gap-2 px-3.5 py-2.5 text-xs leading-[18px] text-gray-600">
            <InformationCircleIcon className="mt-px h-4 w-4 shrink-0 text-gray-500" aria-hidden />
            <span>
              <b className="font-semibold text-gray-900">{t("aiApps.guest.pairTitle")}</b>{" "}
              {t("aiApps.guest.pairText")}
            </span>
          </p>
          {row("guest_text", true)}
          {row("contact_details", true)}
        </div>
      </div>
      <p className="flex items-start gap-2 rounded-b-xl border-t border-gray-100 bg-gray-50 px-4 py-3 text-xs text-gray-500 md:px-5">
        {owner ? (
          <ClockIcon className="h-4 w-4 shrink-0" aria-hidden />
        ) : (
          <LockClosedIcon className="h-4 w-4 shrink-0" aria-hidden />
        )}
        <span>
          {t(owner ? "aiApps.guest.footer" : "aiApps.guest.footerStaff")}{" "}
          {t("aiApps.guest.readAlerts")}
        </span>
      </p>

      {asking && (
        // No `footer`: a small centred card on phones too, like the page's other dialogs.
        <Modal
          ariaLabel={t(WORDS[asking].ask)}
          onClose={() => {
            if (busy) return;
            setAsking(null);
            setError("");
          }}
        >
          <h2 className="text-lg font-semibold text-gray-900">{t(WORDS[asking].ask)}</h2>
          <p className="mt-2 text-sm text-gray-600">
            {t(WORDS[asking].who, { account: accountName })}
          </p>
          <p className="mt-3 text-sm text-gray-600">{t(WORDS[asking].leave)}</p>
          <p className="mt-3 text-sm text-gray-600">{t("aiApps.guest.anyTime")}</p>
          {error && (
            <p role="alert" className="mt-4 rounded-lg bg-red-50 p-3 text-sm text-red-700">
              {error}
            </p>
          )}
          <div className="mt-6 flex flex-wrap justify-end gap-3">
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setAsking(null);
                setError("");
              }}
              className="rounded-lg border border-gray-300 px-4 py-2 text-sm"
            >
              {t("common.cancel")}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void change(asking, true)}
              className="rounded-lg bg-primary-600 px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
            >
              {t(WORDS[asking].turnOn)}
            </button>
          </div>
        </Modal>
      )}
    </section>
  );
}
