"use client";

import { useState, type FormEvent } from "react";
import { SHARED_PROPERTY_TYPE_OPTIONS, type SetupTrack } from "@vayada/domain-hotels";
import { COUNTRY_OPTIONS, defaultCurrencyForCountry } from "@vayada/locale-constants";
import PhoneNumberInput, { phoneCountryOrEmpty } from "@/components/PhoneNumberInput";
import { useTranslation } from "@/lib/i18n";
import { ApiErrorResponse } from "@/services/api/client";
import { sharedHotelSetupApi, sharedSetupClient } from "@/services/api/sharedHotelSetupClient";
import { saveNewHotelCurrency } from "@/services/settings/pricingCurrency";
import { getAuthSessionUser } from "@/services/auth/sessionStore";
import {
  AI_CONNECT_CURRENCIES,
  AI_CONNECT_FIRST_RUN_REQUEST,
  HotelCurrencyNotSaved,
  aiConnectCurrency,
  createHotelForAi,
  firstRunPath,
  isAiConnectHotelDraftComplete,
  ownListingConfirmationPath,
  type AiConnectHotelDraft,
} from "./aiConnectHotel";

const input =
  "h-10 w-full rounded-md border border-gray-300 bg-white px-3 text-sm text-gray-900 focus:border-primary-600 focus:outline-none disabled:bg-gray-50 disabled:text-gray-500";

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

async function firstExistingHotel() {
  const status = await sharedHotelSetupApi.getStatus({ entryProduct: "pms", propertyId: null });
  return status.propertySelection.availableProperties[0] ?? null;
}

/** "USD ($) · US Dollar" in the page's language. */
function currencyLabel(code: string, locale: string): string {
  const symbol = new Intl.NumberFormat(locale, {
    style: "currency",
    currency: code,
    currencyDisplay: "narrowSymbol",
  })
    .formatToParts(0)
    .find((part) => part.type === "currency")?.value;
  const name = new Intl.DisplayNames([locale], { type: "currency" }).of(code) ?? code;
  return `${code}${symbol && symbol !== code ? ` (${symbol})` : ""} · ${name}`;
}

export default function CreateHotelForAi({
  organization,
  onCreated,
}: {
  organization: { selectedTracks: readonly SetupTrack[]; trackRevision: number };
  /** `firstRunDone` false: the hotel exists, but its defaults (payments, plan…) didn't all save. */
  onCreated: (propertyId: string, firstRunDone: boolean) => void;
}) {
  const { t, locale } = useTranslation();
  const [draft, setDraft] = useState<AiConnectHotelDraft>({
    displayName: "",
    propertyType: "",
    countryCode: "",
    currency: "",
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
  // The hotel exists, but its currency didn't save: Try again saves only that, so only the
  // currency stays open. `ours`: this form made it, not another tab.
  const [unsaved, setUnsaved] = useState<{ propertyId: string; ours: boolean } | null>(null);
  // The name of a hotel this form tried to create without learning whether it worked (VAY-2741).
  const [triedName, setTriedName] = useState<string | null>(null);
  const locked = busy || unsaved !== null;
  const currency = aiConnectCurrency(draft);
  const ready = ownListing && isAiConnectHotelDraftComplete(draft);

  /** A hotel that already exists: this form's own gets the currency chosen here, another tab's
   * keeps the one it has. */
  async function finish(propertyId: string, ours: boolean) {
    try {
      await saveNewHotelCurrency(propertyId, currency, key, !ours);
    } catch (caught) {
      // Having no right to set it, or no PMS there, doesn't stop connecting to another tab's hotel.
      const refused = caught instanceof ApiErrorResponse && [403, 404, 409].includes(caught.status);
      if (ours || !refused) return currencyFailed(propertyId, ours);
    }
    onCreated(propertyId, await finishExistingHotel(propertyId));
  }

  function currencyFailed(propertyId: string, ours: boolean) {
    setUnsaved({ propertyId, ours });
    setError(t("aiConnect.hotel.currencyFailed"));
    setBusy(false);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    setError("");
    let createSent = false;
    try {
      // Another tab or AI app may have added the hotel meanwhile: one hotel per new account.
      if (unsaved) return await finish(unsaved.propertyId, unsaved.ours);
      const existing = await firstExistingHotel();
      if (existing) return await finish(existing.propertyId, existing.displayName === triedName);
      createSent = true;
      const { propertyId, firstRunDone } = await createHotelForAi(draft, organization, key, {
        setup: sharedHotelSetupApi,
        runFirstRun,
        confirmOwnListing,
        saveCurrency: (id, code) => saveNewHotelCurrency(id, code, key, false),
        storage: typeof window === "undefined" ? null : window.localStorage,
      });
      onCreated(propertyId, firstRunDone);
    } catch (caught) {
      if (caught instanceof HotelCurrencyNotSaved) return currencyFailed(caught.propertyId, true);
      // A save that went through before the error (a timeout, a changed retry): use that hotel.
      const existing = await firstExistingHotel().catch(() => null);
      // There was none just before, so one with this name is the hotel whose answer was lost.
      if (existing)
        return finish(existing.propertyId, existing.displayName === draft.displayName.trim());
      // A refusal (4xx) made no hotel: one that appears later is someone else's.
      const refused =
        caught instanceof ApiErrorResponse && caught.status >= 400 && caught.status < 500;
      if (createSent && !refused) setTriedName(draft.displayName.trim());
      setError(
        caught instanceof ApiErrorResponse && caught.status === 403
          ? t("aiConnect.hotel.ownerOnly")
          : t("aiConnect.hotel.failed"),
      );
      setBusy(false);
    }
  }

  const countryName = draft.countryCode
    ? (new Intl.DisplayNames([locale], { type: "region" }).of(draft.countryCode) ??
      draft.countryCode)
    : "";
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
      <fieldset disabled={locked} className="contents">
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
      </fieldset>
      {currency && (
        <div className="flex flex-col gap-1">
          <label className="flex flex-col gap-1 text-xs font-medium text-gray-700">
            {t("aiConnect.hotel.currency")}
            <select
              className={input}
              required
              disabled={busy}
              aria-describedby="ai-connect-currency-note"
              value={currency}
              onChange={(event) =>
                setDraft((current) => ({ ...current, currency: event.target.value }))
              }
            >
              {AI_CONNECT_CURRENCIES.map((code) => (
                <option key={code} value={code}>
                  {currencyLabel(code, locale)}
                </option>
              ))}
            </select>
          </label>
          <p id="ai-connect-currency-note" className="text-[11px] text-gray-500">
            {currency === defaultCurrencyForCountry(draft.countryCode)
              ? t("aiConnect.hotel.currencyFromCountry", { country: countryName })
              : t("aiConnect.hotel.currencyChosen")}
          </p>
        </div>
      )}
      <fieldset disabled={locked} className="contents">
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
      </fieldset>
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
        {busy
          ? t("aiConnect.hotel.saving")
          : unsaved
            ? t("aiConnect.hotel.tryAgain")
            : t("aiConnect.hotel.continue")}
      </button>
      <p className="text-[11px] text-gray-500">{t("aiConnect.hotel.footnote")}</p>
    </form>
  );
}
