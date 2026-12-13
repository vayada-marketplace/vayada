import { expect, it, vi } from "vitest";

vi.mock("@/i18n/navigation", () => ({
  Link: () => null,
  useRouter: () => null,
  usePathname: () => "",
}));
vi.mock("@/contexts/HotelContext", () => ({ useHotel: () => ({}), useAgencyPage: () => ({}) }));
vi.mock("@/contexts/CurrencyContext", () => ({ useCurrency: () => ({}) }));
vi.mock("@/components/booking/PropertyGallery", () => ({ default: () => null }));

import { currencyLabel } from "./BookingNavigation";

it("names a currency in the page's language, behind its symbol", () => {
  expect(currencyLabel("CHF", "en")).toBe("CHF Swiss Franc");
  expect(currencyLabel("CHF", "de")).toBe("CHF Schweizer Franken");
  expect(currencyLabel("USD", "es")).toBe("$ D\u00f3lar estadounidense");
  expect(currencyLabel("IDR", "id")).toBe("Rp Rupiah Indonesia");
  expect(currencyLabel("XYZ", "de")).toBe("XYZ");
});
