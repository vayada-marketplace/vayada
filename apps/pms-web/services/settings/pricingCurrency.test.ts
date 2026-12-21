import { beforeEach, expect, it, vi } from "vitest";

const http = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn() }));
const setup = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn() }));
vi.mock("../api/sharedHotelSetupClient", () => ({ sharedSetupClient: setup }));
vi.mock("../api/pmsOperationsClient", () => ({
  pmsOperationsClient: http,
  pmsOperationsRequestOptions: { cache: "no-store" },
}));
vi.mock("../api/pmsPropertyClient", () => ({ resolveSelectedPmsPropertyId: vi.fn() }));

import { ApiErrorResponse } from "../api/client";
import { saveNewHotelCurrency } from "./pricingCurrency";

const saved = (currency: string, pricingCurrencyRevision: number) =>
  http.get.mockResolvedValue({ pricingCurrency: { currency, pricingCurrencyRevision } });
const none = () =>
  http.get.mockRejectedValue(
    new ApiErrorResponse(404, { code: "pricing_currency_not_configured" }),
  );

const SETTINGS = {
  defaultCurrency: "EUR",
  supportedCurrencies: [],
  defaultLanguage: "en",
  supportedLanguages: ["id"],
  instagram: "https://instagram.com/hotel",
  facebook: "",
  tiktok: "",
  youtube: "",
};

beforeEach(() => {
  vi.resetAllMocks();
  http.put.mockResolvedValue({});
  setup.get.mockResolvedValue(SETTINGS);
  setup.put.mockResolvedValue({});
});

it("saves a new hotel's currency", async () => {
  none();
  await saveNewHotelCurrency("p1", "USD", "k", false);
  const [path, body, options] = http.put.mock.calls[0]!;
  expect(path).toBe("/api/pms/properties/p1/pricing-source/currency");
  expect(body).toEqual({ expectedPricingCurrencyRevision: 0, currency: "USD" });
  expect(options.headers["Idempotency-Key"]).toBe("ai-connect:currency:k:0:USD");
});

it("does nothing when it is saved already, or for another tab's hotel that has one", async () => {
  saved("USD", 1);
  await saveNewHotelCurrency("p1", "USD", "k", false);
  saved("EUR", 1);
  await saveNewHotelCurrency("p1", "USD", "k", true);
  expect(http.put).not.toHaveBeenCalled();
});

it("shows guests the new hotel's own currency first (VAY-2741)", async () => {
  none();
  await saveNewHotelCurrency("p1", "USD", "k", false);
  // Only the currency changes; the other settings go back as they were.
  expect(setup.put.mock.calls).toEqual([
    ["/api/hotel-setup/properties/p1/launch-settings", { ...SETTINGS, defaultCurrency: "USD" }],
  ]);
});

it("sets what guests see on Try again, when only that failed", async () => {
  none();
  setup.put.mockRejectedValueOnce(
    new ApiErrorResponse(503, { code: "launch_settings_unavailable" }),
  );
  await expect(saveNewHotelCurrency("p1", "USD", "k", false)).rejects.toThrow();

  saved("USD", 1);
  await saveNewHotelCurrency("p1", "USD", "k", false);
  expect(http.put).toHaveBeenCalledTimes(1);
  expect(setup.put).toHaveBeenLastCalledWith("/api/hotel-setup/properties/p1/launch-settings", {
    ...SETTINGS,
    defaultCurrency: "USD",
  });
});

it("leaves what guests see alone when it fits, and at another tab's hotel", async () => {
  none();
  setup.get.mockResolvedValue({ ...SETTINGS, defaultCurrency: "USD" });
  await saveNewHotelCurrency("p1", "USD", "k", false);
  setup.get.mockClear();
  await saveNewHotelCurrency("p1", "USD", "k", true);
  expect(setup.get).not.toHaveBeenCalled();
  expect(setup.put).not.toHaveBeenCalled();
});

it("replaces an earlier choice of the same form", async () => {
  saved("EUR", 1);
  await saveNewHotelCurrency("p1", "USD", "k", false);
  const [path, body] = http.put.mock.calls[0]!;
  // The setup route refuses to replace a currency (its change guard always blocks).
  expect(path).toBe("/api/pms/properties/p1/pricing-source/currency-change");
  expect(body).toEqual({ expectedPricingCurrencyRevision: 1, currency: "USD" });
  expect(setup.put.mock.calls[0]![1].defaultCurrency).toBe("USD");
});

it("fails when it can't tell what is saved", async () => {
  http.get.mockRejectedValue(new ApiErrorResponse(404, { code: "not_found" }));
  await expect(saveNewHotelCurrency("p1", "USD", "k", false)).rejects.toThrow();
  expect(http.put).not.toHaveBeenCalled();
});
