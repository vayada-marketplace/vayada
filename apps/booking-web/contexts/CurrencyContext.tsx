"use client";

import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  useCallback,
  ReactNode,
} from "react";
import { pricingCurrencyScale } from "@vayada/domain-booking/replacement-pricing";
import { useAgencyPage, useHotel, useSlug } from "@/contexts/HotelContext";
import { bookingWebPublic } from "@/services/api/client";

export type RateAttribution = { label: string; url: string };

interface CurrencyContextValue {
  /** The currency `rates` start from: the hotel's (an agency's: its design stay's). */
  baseCurrency: string;
  selectedCurrency: string;
  setSelectedCurrency: (currency: string) => void;
  /** The hotel currency plus each display currency that has a rate. */
  availableCurrencies: string[];
  rates: Record<string, number>;
  attribution: RateAttribution | null;
  loading: boolean;
  convertPrice: (amount: number, fromCurrency: string) => number;
  /** "≈ US$671" in the guest's display currency, or null when nothing is converted. */
  approximate: (amount: number, fromCurrency: string) => string | null;
  /** The amount in its own (charged) currency, then the approximation in brackets. */
  formatPrice: (amount: number, fromCurrency: string) => string;
  /** VAY-2588: the room list's price, in the guest's currency only: converted ones in whole units
   * (for display; the charge stays in the hotel's currency), its own currency exactly. */
  displayPrice: (amount: number, fromCurrency: string) => string;
  /** VAY-2588: checkout's amounts, in the guest's currency only: converted ones exactly, with that
   * currency's cents; the hotel's own currency exactly. */
  displayExact: (amount: number, fromCurrency: string) => string;
  /** Whether amounts in this currency are shown converted into the guest's currency. */
  converts: (fromCurrency: string) => boolean;
  /** The amount as charged, in its own currency, with cents only when it has them. */
  chargedPrice: (amount: number, currency: string) => string;
}

const CurrencyContext = createContext<CurrencyContextValue>({
  baseCurrency: "EUR",
  selectedCurrency: "EUR",
  setSelectedCurrency: () => {},
  availableCurrencies: ["EUR"],
  rates: {},
  attribution: null,
  loading: true,
  convertPrice: (amount) => amount,
  approximate: () => null,
  formatPrice: (amount) => String(amount),
  displayPrice: (amount) => String(amount),
  displayExact: (amount) => String(amount),
  converts: () => false,
  chargedPrice: (amount) => String(amount),
});

const STORAGE_KEY_PREFIX = "vayada-selected-currency";

function getStorageKey(slug: string) {
  return `${STORAGE_KEY_PREFIX}-${slug}`;
}

export function CurrencyProvider({ children }: { children: ReactNode }) {
  const { hotel } = useHotel();
  const { agency } = useAgencyPage();
  const { slug } = useSlug();
  // VAY-2459: an agency page converts as its design stay's page does, with that stay's rates.
  const design = hotel ? null : agency?.design;
  const ratesSlug = design ? (design.slug ?? "") : slug;
  const baseCurrency = hotel?.currency || design?.currency || "EUR";
  // With the selector switched off in Design Studio, guests only ever see the hotel currency.
  const displayKey = design
    ? agency?.header.currency
      ? design.displayCurrencies.join(",")
      : ""
    : hotel?.headerSettings?.showCurrencySelector === false
      ? ""
      : (hotel?.displayCurrencies ?? []).join(",");

  // Always start with the hotel's base currency so SSR and the first client
  // render agree. The effect below replaces it with the persisted choice once
  // we're definitively on the client and the slug has been resolved.
  const [chosenCurrency, setChosenCurrency] = useState<string>(baseCurrency);
  const [rates, setRates] = useState<Record<string, number>>({});
  const [attribution, setAttribution] = useState<RateAttribution | null>(null);
  const [loading, setLoading] = useState(true);

  const displayDefault = hotel ? hotel.displayDefaultCurrency : design?.displayDefaultCurrency;
  useEffect(() => {
    if (!(hotel || design) || !slug) return;
    const stored = localStorage.getItem(getStorageKey(slug));
    // VAY-2390: without a saved choice, guests start in the hotel's guest display currency.
    setChosenCurrency(stored || displayDefault || baseCurrency);
  }, [hotel, design, slug, displayDefault, baseCurrency]);

  // Rates only for this hotel's display currencies; a hotel with one currency asks for none.
  useEffect(() => {
    setRates({});
    setAttribution(null);
    if (!ratesSlug || !displayKey.split(",").some((code) => code && code !== baseCurrency)) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    bookingWebPublic
      .get<{ base: string; rates: Record<string, unknown>; attribution?: RateAttribution }>(
        `/api/booking-web/hotels/${encodeURIComponent(ratesSlug)}/exchange-rates`,
      )
      .then((data) => {
        if (cancelled || data.base !== baseCurrency) return;
        setRates(
          Object.fromEntries(
            Object.entries(data.rates ?? {}).filter(
              (entry): entry is [string, number] =>
                typeof entry[1] === "number" && Number.isFinite(entry[1]) && entry[1] > 0,
            ),
          ),
        );
        setAttribution(data.attribution?.url?.startsWith("https://") ? data.attribution : null);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [ratesSlug, baseCurrency, displayKey]);

  const availableCurrencies = useMemo(
    () =>
      Array.from(
        new Set([
          baseCurrency,
          ...displayKey.split(",").filter((code) => code !== baseCurrency && rates[code] > 0),
        ]),
      ),
    [baseCurrency, displayKey, rates],
  );
  // A saved choice the hotel no longer offers, or one without a rate, falls back to the
  // hotel currency, so an amount is never labelled with a currency it was not converted to.
  const selectedCurrency = availableCurrencies.includes(chosenCurrency)
    ? chosenCurrency
    : baseCurrency;

  const setSelectedCurrency = useCallback(
    (currency: string) => {
      setChosenCurrency(currency);
      if (typeof window !== "undefined" && slug) {
        localStorage.setItem(getStorageKey(slug), currency);
      }
    },
    [slug],
  );

  const convertPrice = useCallback(
    (amount: number, fromCurrency: string): number => {
      if (fromCurrency === selectedCurrency) return amount;
      // fromCurrency -> baseCurrency -> selectedCurrency
      let amountInBase = amount;
      if (fromCurrency !== baseCurrency) {
        const fromRate = rates[fromCurrency];
        if (!fromRate) return amount;
        amountInBase = amount / fromRate;
      }
      if (selectedCurrency === baseCurrency) return amountInBase;
      const toRate = rates[selectedCurrency];
      if (!toRate) return amount;
      return amountInBase * toRate;
    },
    [selectedCurrency, baseCurrency, rates],
  );

  // The display currency is only ever an approximation: null when it is the amount's own
  // currency or no rate converts it. Whole units, so it never looks like a charged amount.
  const approximate = useCallback(
    (amount: number, fromCurrency: string): string | null => {
      if (fromCurrency === selectedCurrency) return null;
      if (fromCurrency !== baseCurrency && !rates[fromCurrency]) return null;
      const converted = convertPrice(amount, fromCurrency);
      // Nothing to approximate for zero ("Due now" at the property) or less than one unit.
      if (Math.abs(converted) < 0.5) return null;
      return `≈ ${new Intl.NumberFormat("en-GB", {
        style: "currency",
        currency: selectedCurrency,
        minimumFractionDigits: 0,
        maximumFractionDigits: 0,
      }).format(converted)}`;
    },
    [convertPrice, selectedCurrency, baseCurrency, rates],
  );

  const converts = useCallback(
    (fromCurrency: string): boolean =>
      fromCurrency !== selectedCurrency &&
      (fromCurrency === baseCurrency || rates[fromCurrency] > 0),
    [selectedCurrency, baseCurrency, rates],
  );
  const chargedPrice = useCallback((amount: number, currency: string): string => {
    // Cents only when it has them, as many as pricing keeps for the currency (KWD 52.425,
    // HUF 20,000.50), as quoteMoneyAmount reads them.
    // Rounded to that scale first, so float noise from adding amounts (129.99999999999997) is
    // still a whole amount, not "130.00".
    const scale = pricingCurrencyScale(currency) ?? 2;
    const digits = Number.isInteger(Number(amount.toFixed(scale))) ? 0 : scale;
    return new Intl.NumberFormat("en-GB", {
      style: "currency",
      currency,
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    }).format(amount);
  }, []);
  // A booking amount always shows what is charged, in its own currency, then any approximation.
  // Cents as charged: "€382.50", never "€382.5" (VAY-2164).
  const formatPrice = useCallback(
    (amount: number, fromCurrency: string): string => {
      const exact = chargedPrice(amount, fromCurrency);
      const approx = approximate(amount, fromCurrency);
      return approx ? `${exact} (${approx})` : exact;
    },
    [approximate, chargedPrice],
  );
  const displayPrice = useCallback(
    (amount: number, fromCurrency: string): string =>
      converts(fromCurrency)
        ? new Intl.NumberFormat("en-GB", {
            style: "currency",
            currency: selectedCurrency,
            minimumFractionDigits: 0,
            maximumFractionDigits: 0,
          }).format(convertPrice(amount, fromCurrency))
        : chargedPrice(amount, fromCurrency),
    [converts, convertPrice, chargedPrice, selectedCurrency],
  );
  const displayExact = useCallback(
    (amount: number, fromCurrency: string): string =>
      converts(fromCurrency)
        ? new Intl.NumberFormat("en-GB", { style: "currency", currency: selectedCurrency }).format(
            convertPrice(amount, fromCurrency),
          )
        : chargedPrice(amount, fromCurrency),
    [converts, convertPrice, chargedPrice, selectedCurrency],
  );

  return (
    <CurrencyContext.Provider
      value={{
        baseCurrency,
        selectedCurrency,
        setSelectedCurrency,
        availableCurrencies,
        rates,
        attribution,
        loading,
        convertPrice,
        approximate,
        formatPrice,
        displayPrice,
        displayExact,
        converts,
        chargedPrice,
      }}
    >
      {children}
    </CurrencyContext.Provider>
  );
}

export function useCurrency() {
  return useContext(CurrencyContext);
}
