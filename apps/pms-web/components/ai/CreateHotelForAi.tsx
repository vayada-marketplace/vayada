"use client";

import { useState, type FormEvent } from "react";
import type { SetupTrack } from "@vayada/domain-hotels";
import { COUNTRY_OPTIONS } from "@vayada/locale-constants";
import { useTranslation } from "@/lib/i18n";
import { ApiErrorResponse } from "@/services/api/client";
import { sharedHotelSetupApi, sharedSetupClient } from "@/services/api/sharedHotelSetupClient";
import {
  AI_CONNECT_FIRST_RUN_REQUEST,
  createHotelForAi,
  firstRunPath,
  isAiConnectHotelDraftComplete,
  type AiConnectHotelDraft,
} from "./aiConnectHotel";

const input =
  "h-10 w-full rounded-md border border-gray-300 bg-white px-3 text-sm text-gray-900 focus:border-primary-600 focus:outline-none";

/**
 * VAY-2723: an account with no hotel yet names it here, then connects its AI app, which fills in
 * the rest (description, photos, rooms, prices) from the hotel's own listing.
 */
export default function CreateHotelForAi({
  organization,
  onCreated,
}: {
  organization: { selectedTracks: readonly SetupTrack[]; trackRevision: number };
  onCreated: (propertyId: string) => void;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<AiConnectHotelDraft>({
    displayName: "",
    countryCode: "",
    city: "",
    streetAddress: "",
  });
  const [ownListing, setOwnListing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // One key per form: a retry of the same Continue never makes a second hotel.
  const [key] = useState(() => globalThis.crypto.randomUUID());
  const ready = ownListing && isAiConnectHotelDraftComplete(draft);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    setError("");
    try {
      const propertyId = await createHotelForAi(draft, organization, key, {
        setup: sharedHotelSetupApi,
        runFirstRun: (id) => sharedSetupClient.post(firstRunPath(id), AI_CONNECT_FIRST_RUN_REQUEST),
        storage: typeof window === "undefined" ? null : window.localStorage,
      });
      onCreated(propertyId);
    } catch (caught) {
      setError(
        caught instanceof ApiErrorResponse && caught.status === 403
          ? t("aiConnect.hotel.ownerOnly")
          : t("aiConnect.hotel.failed"),
      );
      setBusy(false);
    }
  }

  const field = (name: keyof AiConnectHotelDraft) => ({
    value: draft[name],
    onChange: (event: { target: { value: string } }) =>
      setDraft((current) => ({ ...current, [name]: event.target.value })),
  });

  return (
    <form
      onSubmit={(event) => void submit(event)}
      className="flex flex-col gap-3 rounded-xl border border-gray-200 bg-white p-4 shadow-sm"
    >
      <h2 className="text-base font-semibold text-gray-900">{t("aiConnect.hotel.title")}</h2>
      <p className="text-[13px] text-gray-600">{t("aiConnect.hotel.intro")}</p>
      <label className="flex flex-col gap-1 text-xs font-medium text-gray-700">
        {t("aiConnect.hotel.name")}
        <input className={input} maxLength={200} required {...field("displayName")} />
      </label>
      <label className="flex flex-col gap-1 text-xs font-medium text-gray-700">
        {t("aiConnect.hotel.country")}
        <select className={input} required {...field("countryCode")}>
          <option value="">{t("aiConnect.hotel.chooseCountry")}</option>
          {COUNTRY_OPTIONS.map((country) => (
            <option key={country.code} value={country.code}>
              {country.flag} {country.name}
            </option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-1 text-xs font-medium text-gray-700">
        {t("aiConnect.hotel.city")}
        <input className={input} maxLength={120} required {...field("city")} />
      </label>
      <label className="flex flex-col gap-1 text-xs font-medium text-gray-700">
        {t("aiConnect.hotel.street")}
        <input className={input} maxLength={240} required {...field("streetAddress")} />
      </label>
      <label className="flex items-start gap-2 text-[13px] text-gray-700">
        <input
          type="checkbox"
          className="mt-0.5"
          checked={ownListing}
          onChange={(event) => setOwnListing(event.target.checked)}
        />
        <span>{t("aiConnect.hotel.ownListing")}</span>
      </label>
      {error && (
        <p role="alert" className="text-[13px] text-red-700">
          {error}
        </p>
      )}
      <button
        type="submit"
        disabled={!ready || busy}
        className="h-10 rounded-md bg-primary-600 px-4 text-[13px] font-semibold text-white disabled:opacity-60"
      >
        {busy ? t("aiConnect.hotel.saving") : t("aiConnect.hotel.continue")}
      </button>
      <p className="text-[11px] text-gray-500">{t("aiConnect.hotel.footnote")}</p>
    </form>
  );
}
