import type { CreatePropertyProfileRequest, SetupTrack } from "@vayada/domain-hotels";
import type { SharedHotelSetupApi } from "@vayada/product-onboarding";
import { defaultTimezoneForCountry } from "@vayada/product-onboarding/timezones";

import {
  SELECTED_PMS_PROPERTY_ID_KEY,
  SELECTED_SHARED_PROPERTY_ID_KEY,
} from "@/lib/utils/pmsPropertySelectionKeys";

/** VAY-2723: what the connect page asks a new hotel before its AI app fills in the rest. */
export type AiConnectHotelDraft = {
  displayName: string;
  countryCode: string;
  city: string;
  streetAddress: string;
};

/**
 * The smallest hotel the setup API creates: the time zone is the country's (the AI app or the
 * hotel can change it), nothing is public yet, and no contact is given (the AI fills those in).
 * "hotel" is the starting type; the AI app changes it to the listing's type (villa, guesthouse…).
 */
export function aiConnectHotelRequest(draft: AiConnectHotelDraft): CreatePropertyProfileRequest {
  const countryCode = draft.countryCode.trim().toUpperCase();
  return {
    displayName: draft.displayName.trim(),
    propertyType: "hotel",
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
    contacts: [],
  };
}

export function isAiConnectHotelDraftComplete(draft: AiConnectHotelDraft): boolean {
  return (
    draft.displayName.trim().length > 0 &&
    draft.displayName.trim().length <= 200 &&
    /^[A-Za-z]{2}$/.test(draft.countryCode.trim()) &&
    defaultTimezoneForCountry(draft.countryCode) !== "" &&
    draft.city.trim().length > 0 &&
    draft.city.trim().length <= 120 &&
    draft.streetAddress.trim().length > 0 &&
    draft.streetAddress.trim().length <= 240
  );
}

/**
 * Creates the account's first hotel: the hotel-operations track first if the account has not
 * chosen it (the PMS, and so the AI app, works only with it), then the hotel, then the server's
 * first run (Flamur, 2026-12-18): guests pay at the property, the calendar opens for 365 days,
 * the guest rules, and the Commission plan, all changeable later in Settings. `key` is one per
 * form, so a retry of the same Continue never makes a second hotel. The new hotel becomes the
 * selected one. A first run that fails doesn't stop the connection: the hotel exists, and the
 * setup status the AI app reads says what is still missing.
 */
export async function createHotelForAi(
  draft: AiConnectHotelDraft,
  organization: { selectedTracks: readonly SetupTrack[]; trackRevision: number },
  key: string,
  deps: {
    setup: Pick<SharedHotelSetupApi, "createPropertyProfile" | "updateTracks">;
    runFirstRun: (propertyId: string) => Promise<unknown>;
    storage: Pick<Storage, "setItem"> | null;
  },
): Promise<string> {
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
  await deps.runFirstRun(profile.propertyId).catch((error: unknown) => {
    console.warn("AI connect: the new hotel's first run did not finish", error);
  });
  return profile.propertyId;
}

/** The four-step setup's body: the only first run the API accepts (VAY-2451). */
export const AI_CONNECT_FIRST_RUN_REQUEST = Object.freeze({ guestPayment: "pay_at_property" });

export function firstRunPath(propertyId: string): string {
  return `/api/hotel-setup/properties/${encodeURIComponent(propertyId)}/first-run`;
}
