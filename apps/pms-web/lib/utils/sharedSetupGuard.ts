import {
  resolveSharedHotelSetupGuard,
  type SharedHotelSetupApi,
  type SharedHotelSetupGuardDecision,
} from "@vayada/product-onboarding";

import { sharedHotelSetupApi } from "@/services/api/sharedHotelSetupClient";
import {
  PMS_SESSION_FIRST_PROPERTY_ID_KEY,
  SELECTED_PMS_PROPERTY_ID_KEY,
  SELECTED_SHARED_PROPERTY_ID_KEY,
} from "@/lib/utils/pmsPropertySelectionKeys";

type HotelSelectionStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;
type PmsSetupGuardOptions = {
  propertyId?: string | null;
};

/**
 * VAY-2723: sign-in and sign-up that started at an AI app's connect link go straight back there,
 * without the setup guard. The connect page makes a new account's hotel itself (one with none sees
 * its hotel step), so the guard would only send it to Booking Admin's setup instead. Only the
 * exact path /ai/connect, with any query.
 */
export function returnsToAiConnect(returnTo: string): boolean {
  try {
    const url = new URL(returnTo, "https://vayada.local");
    return url.origin === "https://vayada.local" && url.pathname === "/ai/connect";
  } catch {
    return false;
  }
}

/**
 * Booking Admin hosts the shared hotel setup wizard (VAY-2261). By default a redirect decision
 * points at the PMS's own relative /setup alias, which hands the session to Booking Admin
 * (VAY-2266); an explicit setupBaseUrl makes the path absolute for callers that need it.
 */
export async function resolvePmsSetupGuard(
  returnTo: string,
  api: Pick<SharedHotelSetupApi, "getStatus"> = sharedHotelSetupApi,
  storage: HotelSelectionStorage | null = browserStorage(),
  setupBaseUrl?: string,
  options: PmsSetupGuardOptions = {},
): Promise<SharedHotelSetupGuardDecision> {
  const explicitPropertyId = options.propertyId?.trim() || null;
  const decision = await resolveSharedHotelSetupGuard(api, {
    entryProduct: "pms",
    returnProduct: "pms",
    returnTo,
    setupBaseUrl,
    propertyId:
      explicitPropertyId ??
      readSelectedSharedPropertyId(storage) ??
      (await firstOpenableProperty(api, storage)),
    // A deleted or unlinked property (VAY-2493): forget both copies, or the PMS's own key would put
    // it back into the shared one on the next page.
    onInvalidPropertyId: () => {
      storage?.removeItem(SELECTED_SHARED_PROPERTY_ID_KEY);
      storage?.removeItem(SELECTED_PMS_PROPERTY_ID_KEY);
    },
    fallbackOnInvalidPropertyId: !explicitPropertyId,
  });
  persistEnteredSharedProperty(decision, storage);
  return decision;
}

export function persistEnteredSharedProperty(
  decision: SharedHotelSetupGuardDecision,
  storage: HotelSelectionStorage | null = browserStorage(),
): void {
  if (decision.action === "enter_product") {
    storage?.setItem(SELECTED_PMS_PROPERTY_ID_KEY, decision.propertyId);
    storage?.setItem(SELECTED_SHARED_PROPERTY_ID_KEY, decision.propertyId);
    storage?.removeItem(PMS_SESSION_FIRST_PROPERTY_ID_KEY);
  }
}

/**
 * VAY-2628: with several properties and none chosen yet (sign-in left the session's first aside), the
 * first property the setup status lists: it leaves out deleted ones, whose own status read is refused.
 * If it lists none, or can't be read, the session's first one, as before.
 */
async function firstOpenableProperty(
  api: Pick<SharedHotelSetupApi, "getStatus">,
  storage: HotelSelectionStorage | null,
): Promise<string | null> {
  const sessionFirst = storage?.getItem(PMS_SESSION_FIRST_PROPERTY_ID_KEY)?.trim() || null;
  if (!sessionFirst) return null;
  try {
    const status = await api.getStatus({ entryProduct: "pms", propertyId: null });
    return status.propertySelection.availableProperties[0]?.propertyId ?? sessionFirst;
  } catch {
    return sessionFirst;
  }
}

export function readSelectedSharedPropertyId(
  storage: Pick<Storage, "getItem"> | null = browserStorage(),
): string | null {
  const value = storage?.getItem(SELECTED_SHARED_PROPERTY_ID_KEY)?.trim();
  return value || null;
}

function browserStorage(): HotelSelectionStorage | null {
  return typeof window === "undefined" ? null : window.localStorage;
}
