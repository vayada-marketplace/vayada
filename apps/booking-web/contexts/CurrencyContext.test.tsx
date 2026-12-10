/** @vitest-environment jsdom */
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { CurrencyProvider, useCurrency } from "./CurrencyContext";
const hotel = {
  currency: "EUR",
  displayCurrencies: ["EUR", "USD", "JPY"],
  displayDefaultCurrency: null as string | null,
  headerSettings: { showCurrencySelector: true },
};
const get = vi.fn();
// A hotel's page, or an agency's (VAY-2459, no hotel).
const source: { hotel: typeof hotel | null; agency: unknown } = { hotel, agency: null };
vi.mock("@/contexts/HotelContext", () => ({
  useHotel: () => ({ hotel: source.hotel }),
  useAgencyPage: () => ({ agency: source.agency }),
  useSlug: () => ({ slug: "currency-test" }),
}));
vi.mock("@/services/api/client", () => ({
  bookingWebPublic: { get: (path: string) => get(path) },
}));
const rates = { base: "EUR", rates: { USD: 1.1, JPY: 160 } };

async function renderCurrency(stored: string | null = null) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("localStorage", { getItem: () => stored, setItem: vi.fn() });
  const container = document.createElement("div");
  const root = createRoot(container);
  const probe: { current?: ReturnType<typeof useCurrency> } = {};
  function Probe() {
    probe.current = useCurrency();
    return null;
  }
  await act(async () => root.render(createElement(CurrencyProvider, null, createElement(Probe))));
  return { currency: () => probe.current!, unmount: () => act(() => root.unmount()) };
}

afterEach(() => {
  source.hotel = hotel;
  source.agency = null;
  hotel.displayCurrencies = ["EUR", "USD", "JPY"];
  hotel.displayDefaultCurrency = null;
  hotel.headerSettings.showCurrencySelector = true;
  get.mockReset();
  vi.unstubAllGlobals();
});

it("shows the charged amount with cents first and the conversion as approximate", async () => {
  get.mockResolvedValue(rates);
  const { currency, unmount } = await renderCurrency();
  expect(get).toHaveBeenCalledWith("/api/booking-web/hotels/currency-test/exchange-rates");
  expect(currency().availableCurrencies).toEqual(["EUR", "USD", "JPY"]);
  expect(currency().formatPrice(610.25, "EUR")).toBe("€610.25");
  expect(currency().formatPrice(600, "EUR")).toBe("€600");
  // VAY-2164: cents as charged, never one decimal; a three-decimal currency keeps all three.
  expect(currency().formatPrice(382.5, "EUR")).toBe("€382.50");
  expect(currency().formatPrice(52.425, "KWD").replace(/\s/g, " ")).toBe("KWD 52.425");
  expect(currency().approximate(610.25, "EUR")).toBeNull();
  act(() => currency().setSelectedCurrency("USD"));
  expect(currency().formatPrice(610.25, "EUR")).toBe("€610.25 (≈ US$671)");
  expect(currency().approximate(610.25, "EUR")).toBe("≈ US$671");
  act(() => currency().setSelectedCurrency("JPY"));
  expect(currency().formatPrice(10.25, "EUR")).toBe("€10.25 (≈ JP¥1,640)");
  unmount();
});

it("shows a price in the guest's currency only: converted in whole units, its own exactly (VAY-2588)", async () => {
  get.mockResolvedValue(rates);
  const { currency, unmount } = await renderCurrency();
  expect(currency().displayPrice(610.25, "EUR")).toBe("€610.25");
  expect(currency().displayPrice(600, "EUR")).toBe("€600");
  act(() => currency().setSelectedCurrency("USD"));
  // 671.275 and 52.415: rounded to the whole dollar, never "≈", never the euro amount.
  expect(currency().displayPrice(610.25, "EUR")).toBe("US$671");
  expect(currency().displayPrice(47.65, "EUR")).toBe("US$52");
  act(() => currency().setSelectedCurrency("JPY"));
  expect(currency().displayPrice(10.25, "EUR")).toBe("JP¥1,640");
  // An amount in a currency without a rate stays in it, exactly.
  expect(currency().displayPrice(12.5, "GBP")).toBe("£12.50");
  unmount();
});

it("shows checkout amounts exactly in the guest's currency, with its cents (VAY-2588)", async () => {
  get.mockResolvedValue(rates);
  const { currency, unmount } = await renderCurrency();
  // The hotel's own currency: as charged.
  expect(currency().displayExact(610.25, "EUR")).toBe("€610.25");
  expect(currency().displayExact(600, "EUR")).toBe("€600");
  expect(currency().converts("EUR")).toBe(false);
  act(() => currency().setSelectedCurrency("USD"));
  // 671.275 and 660: the guest's currency with its cents, never "≈".
  expect(currency().displayExact(610.25, "EUR")).toBe("US$671.28");
  expect(currency().displayExact(600, "EUR")).toBe("US$660.00");
  expect(currency().converts("EUR")).toBe(true);
  // Without a rate, an amount stays in its own currency, unconverted.
  expect(currency().displayExact(12.5, "GBP")).toBe("£12.50");
  expect(currency().converts("GBP")).toBe(false);
  act(() => currency().setSelectedCurrency("JPY"));
  // The yen has no cents.
  expect(currency().displayExact(10.25, "EUR")).toBe("JP¥1,640");
  // As charged, with as many decimals as pricing keeps for the currency (Intl puts a no-break
  // space after a currency code).
  const charged = (amount: number, code: string) =>
    currency().chargedPrice(amount, code).replace(/\s/g, " ");
  expect(charged(52.425, "KWD")).toBe("KWD 52.425");
  expect(charged(20000.5, "HUF")).toBe("HUF 20,000.50");
  expect(charged(950000, "IDR")).toBe("IDR 950,000");
  // Float noise from adding amounts is still a whole amount.
  expect(charged(120.1 + 10.2 - 0.3, "EUR")).toBe("€130");
  unmount();
});

it("converts another booking currency through the hotel currency, never a zero amount", async () => {
  get.mockResolvedValue(rates);
  const { currency, unmount } = await renderCurrency();
  expect(currency().formatPrice(110, "USD")).toBe("US$110 (≈ €100)");
  act(() => currency().setSelectedCurrency("USD"));
  expect(currency().formatPrice(0, "EUR")).toBe("€0");
  expect(currency().approximate(0.3, "EUR")).toBeNull();
  unmount();
});

it("never converts an amount in a currency without a rate", async () => {
  get.mockResolvedValue(rates);
  const { currency, unmount } = await renderCurrency("USD");
  expect(currency().selectedCurrency).toBe("USD");
  expect(currency().formatPrice(120, "GBP")).toBe("£120");
  expect(currency().approximate(120, "GBP")).toBeNull();
  expect(currency().formatPrice(110, "USD")).toBe("US$110");
  unmount();
});

it("ignores a saved currency the hotel no longer offers", async () => {
  get.mockResolvedValue(rates);
  hotel.displayCurrencies = ["EUR", "USD"];
  const { currency, unmount } = await renderCurrency("JPY");
  expect(currency().selectedCurrency).toBe("EUR");
  expect(currency().availableCurrencies).toEqual(["EUR", "USD"]);
  expect(currency().formatPrice(610.25, "EUR")).toBe("€610.25");
  unmount();
});

it("keeps the hotel currency and hides other currencies when rates are missing", async () => {
  get.mockRejectedValue(new Error("offline"));
  const { currency, unmount } = await renderCurrency("USD");
  expect(currency().selectedCurrency).toBe("EUR");
  expect(currency().availableCurrencies).toEqual(["EUR"]);
  expect(currency().formatPrice(610.25, "EUR")).toBe("€610.25");
  unmount();
});

it("asks for no rates when the hotel offers only its own currency", async () => {
  hotel.displayCurrencies = ["EUR"];
  const { currency, unmount } = await renderCurrency("USD");
  expect(get).not.toHaveBeenCalled();
  expect(currency().selectedCurrency).toBe("EUR");
  expect(currency().loading).toBe(false);
  unmount();
});

it("keeps the hotel currency when the hotel switched the selector off", async () => {
  hotel.headerSettings.showCurrencySelector = false;
  const { currency, unmount } = await renderCurrency("USD");
  expect(get).not.toHaveBeenCalled();
  expect(currency().selectedCurrency).toBe("EUR");
  expect(currency().availableCurrencies).toEqual(["EUR"]);
  unmount();
});

it("opens in the hotel's guest display currency until the guest picks another (VAY-2390)", async () => {
  get.mockResolvedValue(rates);
  hotel.displayDefaultCurrency = "USD";
  const first = await renderCurrency();
  expect(first.currency().selectedCurrency).toBe("USD");
  expect(first.currency().approximate(610.25, "EUR")).toBe("≈ US$671");
  first.unmount();
  const returning = await renderCurrency("JPY");
  expect(returning.currency().selectedCurrency).toBe("JPY");
  returning.unmount();
});

it("keeps the hotel currency while the guest display currency has no rate (VAY-2390)", async () => {
  get.mockRejectedValue(new Error("offline"));
  hotel.displayDefaultCurrency = "USD";
  const { currency, unmount } = await renderCurrency();
  expect(currency().selectedCurrency).toBe("EUR");
  expect(currency().approximate(610.25, "EUR")).toBeNull();
  unmount();
});

it("converts on an agency page with its design stay's rates and guest currency (VAY-2459)", async () => {
  source.hotel = null;
  source.agency = {
    header: { currency: true },
    design: {
      slug: "escape-villa",
      currency: "EUR",
      displayCurrencies: ["EUR", "USD"],
      displayDefaultCurrency: "USD",
    },
  };
  get.mockResolvedValue(rates);
  const { currency, unmount } = await renderCurrency();
  expect(get).toHaveBeenCalledWith("/api/booking-web/hotels/escape-villa/exchange-rates");
  expect(currency().availableCurrencies).toEqual(["EUR", "USD"]);
  expect(currency().selectedCurrency).toBe("USD");
  expect(currency().approximate(100, "EUR")).toBe("≈ US$110");
  unmount();
});

it("shows an agency page in its own currency while its switch is off (VAY-2459)", async () => {
  source.hotel = null;
  source.agency = {
    header: { currency: false },
    design: {
      slug: "escape-villa",
      currency: "EUR",
      displayCurrencies: ["EUR", "USD"],
      displayDefaultCurrency: "USD",
    },
  };
  const { currency, unmount } = await renderCurrency();
  expect(get).not.toHaveBeenCalled();
  expect(currency().selectedCurrency).toBe("EUR");
  expect(currency().approximate(100, "EUR")).toBeNull();
  unmount();
});
