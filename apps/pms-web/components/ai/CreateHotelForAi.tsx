"use client";

import { useState, type FormEvent } from "react";
import { SHARED_PROPERTY_TYPE_OPTIONS, type SetupTrack } from "@vayada/domain-hotels";
import { COUNTRY_OPTIONS } from "@vayada/locale-constants";
import PhoneNumberInput, { phoneCountryOrEmpty } from "@/components/PhoneNumberInput";
import { useTranslation } from "@/lib/i18n";
import { ApiErrorResponse } from "@/services/api/client";
import { sharedHotelSetupApi, sharedSetupClient } from "@/services/api/sharedHotelSetupClient";
import { getAuthSessionUser } from "@/services/auth/sessionStore";
import {
  AI_CONNECT_FIRST_RUN_REQUEST,
  createHotelForAi,
  firstRunPath,
  isAiConnectHotelDraftComplete,
  ownListingConfirmationPath,
  type AiConnectHotelDraft,
} from "./aiConnectHotel";

const input =
  "h-10 w-full rounded-md border border-gray-300 bg-white px-3 text-sm text-gray-900 focus:border-primary-600 focus:outline-none";

/**
 * VAY-2723: an account with no hotel yet names it here, then connects its AI app, which fills in
 * the rest (description, photos, rooms, prices) from the hotel's own listing.
 */
const runFirstRun = (propertyId: string) =>
  sharedSetupClient.post(firstRunPath(propertyId), AI_CONNECT_FIRST_RUN_REQUEST);

/** VAY-2723: the person's tick on this form, saved for the hotel (the first tick is kept). */
const confirmOwnListing = (propertyId: string) =>
  sharedSetupClient.put(ownListingConfirmationPath(propertyId), {});

/**
 * A hotel this form didn't just create (another tab's, or a save whose answer was lost) may still
 * lack the tick and its first run: save them now. A live hotel refuses the first run (409
 * hotel_already_live): nothing to do there.
 */
async function finishExistingHotel(propertyId: string): Promise<boolean> {
  const confirmed = await confirmOwnListing(propertyId).then(
    () => true,
    () => false,
  );
  try {
    await runFirstRun(propertyId);
    return confirmed;
  } catch (error) {
    return (
      confirmed && error instanceof ApiErrorResponse && error.data.code === "hotel_already_live"
    );
  }
}

async function firstExistingHotel(): Promise<string | null> {
  const status = await sharedHotelSetupApi.getStatus({ entryProduct: "pms", propertyId: null });
  return status.propertySelection.availableProperties[0]?.propertyId ?? null;
}

export default function CreateHotelForAi({
  organization,
  onCreated,
}: {
  organization: { selectedTracks: readonly SetupTrack[]; trackRevision: number };
  /** `firstRunDone` false: the hotel exists, but its defaults (payments, plan…) didn't all save. */
  onCreated: (propertyId: string, firstRunDone: boolean) => void;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<AiConnectHotelDraft>({
    displayName: "",
    propertyType: "",
    countryCode: "",
    city: "",
    streetAddress: "",
    email: getAuthSessionUser()?.email ?? "",
    phoneCountry: "",
    phoneNumber: "",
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
      // Another tab or AI app may have added the hotel meanwhile: one hotel per new account.
      const existing = await firstExistingHotel();
      if (existing) {
        onCreated(existing, await finishExistingHotel(existing));
        return;
      }
      const { propertyId, firstRunDone } = await createHotelForAi(draft, organization, key, {
        setup: sharedHotelSetupApi,
        runFirstRun,
        confirmOwnListing,
        storage: typeof window === "undefined" ? null : window.localStorage,
      });
      onCreated(propertyId, firstRunDone);
    } catch (caught) {
      // A save that went through before the error (a timeout, a changed retry): use that hotel.
      const existing = await firstExistingHotel().catch(() => null);
      if (existing) {
        onCreated(existing, await finishExistingHotel(existing));
        return;
      }
      setError(
        caught instanceof ApiErrorResponse && caught.status === 403
          ? t("aiConnect.hotel.ownerOnly")
          : t("aiConnect.hotel.failed"),
      );
      setBusy(false);
    }
  }

  const field = (
    name: "displayName" | "propertyType" | "countryCode" | "city" | "streetAddress" | "email",
  ) => ({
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
        {t("aiConnect.hotel.type")}
        <select className={input} required {...field("propertyType")}>
          <option value="">{t("aiConnect.hotel.chooseType")}</option>
          {SHARED_PROPERTY_TYPE_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {t(`aiConnect.hotel.types.${option.value}`)}
            </option>
          ))}
        </select>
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
      <label className="flex flex-col gap-1 text-xs font-medium text-gray-700">
        {t("aiConnect.hotel.email")}
        <input className={input} type="email" maxLength={320} required {...field("email")} />
      </label>
      <PhoneNumberInput
        label={t("aiConnect.hotel.phone")}
        countryLabel={t("aiConnect.hotel.phoneCountry")}
        countryPlaceholder={t("aiConnect.hotel.chooseCountry")}
        country={draft.phoneCountry || phoneCountryOrEmpty(draft.countryCode)}
        number={draft.phoneNumber}
        onChange={(next) =>
          setDraft((current) => ({
            ...current,
            phoneCountry: next.country,
            phoneNumber: next.number,
          }))
        }
        suggestedCountries={draft.countryCode ? [draft.countryCode] : []}
        className="flex flex-col gap-1"
        labelClassName="text-xs font-medium text-gray-700"
        inputClassName={input}
      />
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
