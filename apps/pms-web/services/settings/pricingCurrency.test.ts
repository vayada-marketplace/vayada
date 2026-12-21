import { beforeEach, expect, it, vi } from "vitest";

const http = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn() }));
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

beforeEach(() => {
  vi.resetAllMocks();
  http.put.mockResolvedValue({});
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

it("replaces an earlier choice of the same form", async () => {
  saved("EUR", 1);
  await saveNewHotelCurrency("p1", "USD", "k", false);
  const [path, body] = http.put.mock.calls[0]!;
  // The setup route refuses to replace a currency (its change guard always blocks).
  expect(path).toBe("/api/pms/properties/p1/pricing-source/currency-change");
  expect(body).toEqual({ expectedPricingCurrencyRevision: 1, currency: "USD" });
});

it("fails when it can't tell what is saved", async () => {
  http.get.mockRejectedValue(new ApiErrorResponse(404, { code: "not_found" }));
  await expect(saveNewHotelCurrency("p1", "USD", "k", false)).rejects.toThrow();
  expect(http.put).not.toHaveBeenCalled();
});
