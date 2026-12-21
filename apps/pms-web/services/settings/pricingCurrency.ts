import type { PmsPricingCurrencyChangeBlocker } from "@vayada/domain-pms";
import type { PropertyLaunchSettings } from "@vayada/product-onboarding";
import { ApiErrorResponse } from "../api/client";
import { pmsOperationsClient, pmsOperationsRequestOptions } from "../api/pmsOperationsClient";
import { resolveSelectedPmsPropertyId } from "../api/pmsPropertyClient";
import { sharedSetupClient } from "../api/sharedHotelSetupClient";

/** VAY-2390 P5: the property's pricing currency, which guests are charged in, as the Owner's
 * protected change needs it: its revision and the currencies it may change to. */
export type PricingCurrencyState = {
  propertyId: string;
  currency: string;
  revision: number;
  supported: string[];
};

export type PricingCurrencyChangeOutcome =
  | { kind: "changed"; currency: string }
  | { kind: "blocked"; blockers: PmsPricingCurrencyChangeBlocker[] }
  | { kind: "stale" };

const endpoint = (id: string) => `/api/pms/properties/${encodeURIComponent(id)}/pricing-source`;

const notConfigured = (error: unknown) =>
  error instanceof ApiErrorResponse &&
  error.status === 404 &&
  error.data.code === "pricing_currency_not_configured";

/** VAY-2737: a new hotel's own currency: for its prices, and as the one guests see first
 * (VAY-2741). Asks what is saved first, so trying again after a lost answer is safe. `onlyIfUnset`
 * leaves a hotel that already has one as it is, and never changes what its guests see. */
export async function saveNewHotelCurrency(
  propertyId: string,
  currency: string,
  key: string,
  onlyIfUnset: boolean,
): Promise<void> {
  const saved = await pmsOperationsClient
    .get<{
      pricingCurrency: { currency: string; pricingCurrencyRevision: number };
    }>(endpoint(propertyId), pmsOperationsRequestOptions)
    .then(
      ({ pricingCurrency }) => pricingCurrency,
      (error: unknown) => {
        if (notConfigured(error)) return null;
        throw error;
      },
    );
  if (saved && onlyIfUnset) return;
  if (saved?.currency !== currency) await savePricingCurrency(propertyId, currency, key, saved);
  if (!onlyIfUnset) await showGuestsCurrency(propertyId, currency);
}

async function savePricingCurrency(
  propertyId: string,
  currency: string,
  key: string,
  saved: { pricingCurrencyRevision: number } | null,
): Promise<void> {
  const revision = saved?.pricingCurrencyRevision ?? 0;
  // The setup route takes a hotel's first currency only; another one is the owner's change.
  await pmsOperationsClient.put(
    `${endpoint(propertyId)}/${revision === 0 ? "currency" : "currency-change"}`,
    { expectedPricingCurrencyRevision: revision, currency },
    {
      ...pmsOperationsRequestOptions,
      headers: {
        ...pmsOperationsRequestOptions.headers,
        "Idempotency-Key": `ai-connect:currency:${key}:${revision}:${currency}`,
      },
    },
  );
}

/** A hotel is made with euros as the currency guests see first (Localization's guest display
 * currency), whatever its prices are in. The other settings go back as they are. */
async function showGuestsCurrency(propertyId: string, currency: string): Promise<void> {
  const path = `/api/hotel-setup/properties/${encodeURIComponent(propertyId)}/launch-settings`;
  const settings = await sharedSetupClient.get<PropertyLaunchSettings>(path);
  if (settings.defaultCurrency === currency) return;
  await sharedSetupClient.put(path, { ...settings, defaultCurrency: currency });
}

export const pricingCurrencyService = {
  /** `shownCurrency` is the currency the page shows. A hotel without its own pricing currency yet
   * (VAY-2453) changes from it at revision 0; the API adopts it, then changes it. */
  async load(shownCurrency: string): Promise<PricingCurrencyState> {
    const propertyId = await resolveSelectedPmsPropertyId("loading the property currency");
    const [source, capabilities] = await Promise.all([
      pmsOperationsClient
        .get<{
          pricingCurrency: { currency: string; pricingCurrencyRevision: number };
        }>(endpoint(propertyId), pmsOperationsRequestOptions)
        .catch((error: unknown) => {
          if (notConfigured(error))
            return { pricingCurrency: { currency: shownCurrency, pricingCurrencyRevision: 0 } };
          throw error;
        }),
      pmsOperationsClient.get<{ supportedCurrencies: { code: string }[] }>(
        `${endpoint(propertyId)}/currency-capabilities`,
        pmsOperationsRequestOptions,
      ),
    ]);
    return {
      propertyId,
      currency: source.pricingCurrency.currency,
      revision: source.pricingCurrency.pricingCurrencyRevision,
      supported: capabilities.supportedCurrencies.map(({ code }) => code),
    };
  },

  /** What would refuse a change right now, read without locks for the dialog to say up front; the
   * change checks again in its own transaction. Empty when nothing is in the way. */
  async blockers(state: PricingCurrencyState): Promise<PmsPricingCurrencyChangeBlocker[]> {
    const response = await pmsOperationsClient.get<{
      blockers: PmsPricingCurrencyChangeBlocker[];
    }>(`${endpoint(state.propertyId)}/currency-change/blockers`, pmsOperationsRequestOptions);
    return response.blockers;
  },

  /** A refusal for upcoming bookings, channels or older records comes back as `blocked`, with
   * nothing changed; another change since the state was read comes back as `stale`. */
  async change(
    state: PricingCurrencyState,
    currency: string,
    key: string,
  ): Promise<PricingCurrencyChangeOutcome> {
    try {
      const response = await pmsOperationsClient.put<{ pricingCurrency: { currency: string } }>(
        `${endpoint(state.propertyId)}/currency-change`,
        {
          expectedPricingCurrencyRevision: state.revision,
          currency,
          // Revision 0: the API adopts the currency shown, only while the hotel still shows it.
          ...(state.revision === 0 ? { expectedPricingCurrency: state.currency } : {}),
        },
        {
          ...pmsOperationsRequestOptions,
          headers: { ...pmsOperationsRequestOptions.headers, "Idempotency-Key": key },
        },
      );
      return { kind: "changed", currency: response.pricingCurrency.currency };
    } catch (error) {
      if (error instanceof ApiErrorResponse && error.status === 409) {
        const body = error.data as { code?: unknown; blockers?: unknown };
        if (body.code === "pricing_currency_change_blocked" && Array.isArray(body.blockers))
          return { kind: "blocked", blockers: body.blockers as PmsPricingCurrencyChangeBlocker[] };
        if (body.code === "pricing_currency_revision_conflict") return { kind: "stale" };
      }
      throw error;
    }
  },
};
