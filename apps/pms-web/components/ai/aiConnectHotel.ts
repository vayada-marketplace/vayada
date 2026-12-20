import type { CreatePropertyProfileRequest, SetupTrack } from "@vayada/domain-hotels";
import type { SharedHotelSetupApi } from "@vayada/product-onboarding";
import { SHARED_PROPERTY_TYPE_OPTIONS } from "@vayada/domain-hotels";
import { defaultTimezoneForCountry } from "@vayada/product-onboarding/timezones";

import { phoneCountryOrEmpty, phoneToE164 } from "@/components/PhoneNumberInput";

import {
  SELECTED_PMS_PROPERTY_ID_KEY,
  SELECTED_SHARED_PROPERTY_ID_KEY,
} from "@/lib/utils/pmsPropertySelectionKeys";

/** VAY-2723: what the connect page asks a new hotel before its AI app fills in the rest. */
export type AiConnectHotelDraft = {
  displayName: string;
  /** A SHARED_PROPERTY_TYPE_OPTIONS value: hotel, villa, guesthouse… */
  propertyType: string;
  countryCode: string;
  city: string;
  streetAddress: string;
  /** The hotel's email and phone: the API needs both to create a hotel, guests see them. */
  email: string;
  phoneCountry: string;
  phoneNumber: string;
};

const PROPERTY_TYPES: ReadonlySet<string> = new Set(
  SHARED_PROPERTY_TYPE_OPTIONS.map((option) => option.value),
);

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** The phone's country: the one picked, else the hotel's (the picker shows it preselected). */
const phoneCountry = (draft: AiConnectHotelDraft) =>
  draft.phoneCountry || phoneCountryOrEmpty(draft.countryCode);

/**
 * The smallest complete hotel the setup API creates: the time zone is the country's (the AI app
 * or the hotel can change it), the email and phone are the hotel's contacts for guests (as in
 * Booking Admin's quick setup), and the map stays hidden. The owner picks the type (decision 11, 2026-12-18:
 * AI apps don't change the profile).
 */
export function aiConnectHotelRequest(draft: AiConnectHotelDraft): CreatePropertyProfileRequest {
  const countryCode = draft.countryCode.trim().toUpperCase();
  return {
    displayName: draft.displayName.trim(),
    propertyType: draft.propertyType,
    location: {
      countryCode,
      city: draft.city.trim(),
      streetAddress: draft.streetAddress.trim(),
      postalCode: "",
      timezone: defaultTimezoneForCountry(countryCode),
      latitude: null,
      longitude: null,
      localityPublic: false,
      geoPublic: false,
      mapDisplayMode: "hidden",
    },
    contacts: [
      {
        channelType: "email",
        value: draft.email.trim().toLowerCase(),
        purpose: "general",
        isPublic: true,
      },
      {
        channelType: "phone",
        value: phoneToE164(phoneCountry(draft), draft.phoneNumber) ?? "",
        purpose: "general",
        isPublic: true,
      },
    ],
  };
}

export function isAiConnectHotelDraftComplete(draft: AiConnectHotelDraft): boolean {
  return (
    draft.displayName.trim().length > 0 &&
    draft.displayName.trim().length <= 200 &&
    PROPERTY_TYPES.has(draft.propertyType) &&
    /^[A-Za-z]{2}$/.test(draft.countryCode.trim()) &&
    defaultTimezoneForCountry(draft.countryCode) !== "" &&
    draft.city.trim().length > 0 &&
    draft.city.trim().length <= 120 &&
    draft.streetAddress.trim().length > 0 &&
    draft.streetAddress.trim().length <= 240 &&
    EMAIL.test(draft.email.trim()) &&
    draft.email.trim().length <= 320 &&
    Boolean(phoneToE164(phoneCountry(draft), draft.phoneNumber))
  );
}

/**
 * Creates the account's first hotel: the hotel-operations track first if the account has not
 * chosen it (the PMS, and so the AI app, works only with it), then the hotel, then the server's
 * first run (Flamur, 2026-12-18): guests pay at the property, the calendar opens for 365 days,
 * the guest rules, and the Commission plan, all changeable later in Settings. `key` is one per
 * form, so a retry of the same Continue never makes a second hotel. The new hotel becomes the
 * selected one. Before the first run it records the person's "this is my own listing" tick
 * (VAY-2723: who and when). A tick or first run that fails doesn't stop the connection (the hotel
 * exists); the page says so, and the setup status the AI app reads says what is still missing.
 */
export async function createHotelForAi(
  draft: AiConnectHotelDraft,
  organization: { selectedTracks: readonly SetupTrack[]; trackRevision: number },
  key: string,
  deps: {
    setup: Pick<SharedHotelSetupApi, "createPropertyProfile" | "updateTracks">;
    runFirstRun: (propertyId: string) => Promise<unknown>;
    confirmOwnListing: (propertyId: string) => Promise<unknown>;
    storage: Pick<Storage, "setItem"> | null;
  },
): Promise<{ propertyId: string; firstRunDone: boolean }> {
  if (!organization.selectedTracks.includes("hotel_operations")) {
    await deps.setup.updateTracks(
      {
        selectedTracks: [...organization.selectedTracks, "hotel_operations"],
        expectedRevision: organization.trackRevision,
      },
      `ai-connect:tracks:${key}`,
    );
  }
  const profile = await deps.setup.createPropertyProfile(
    aiConnectHotelRequest(draft),
    `ai-connect:create:${key}`,
  );
  deps.storage?.setItem(SELECTED_SHARED_PROPERTY_ID_KEY, profile.propertyId);
  deps.storage?.setItem(SELECTED_PMS_PROPERTY_ID_KEY, profile.propertyId);
  const confirmed = await deps.confirmOwnListing(profile.propertyId).then(
    () => true,
    (error: unknown) => {
      console.warn("AI connect: the own-listing tick was not saved", error);
      return false;
    },
  );
  const firstRunDone = await deps.runFirstRun(profile.propertyId).then(
    () => true,
    (error: unknown) => {
      console.warn("AI connect: the new hotel's first run did not finish", error);
      return false;
    },
  );
  return { propertyId: profile.propertyId, firstRunDone: confirmed && firstRunDone };
}

/** The four-step setup's body: the only first run the API accepts (VAY-2451). */
export const AI_CONNECT_FIRST_RUN_REQUEST = Object.freeze({ guestPayment: "pay_at_property" });

/** VAY-2723: where the person's "this is my own listing" tick is saved (a person's session only). */
export function ownListingConfirmationPath(propertyId: string): string {
  return `/api/hotel-setup/properties/${encodeURIComponent(propertyId)}/own-listing-confirmation`;
}

export function firstRunPath(propertyId: string): string {
  return `/api/hotel-setup/properties/${encodeURIComponent(propertyId)}/first-run`;
}
