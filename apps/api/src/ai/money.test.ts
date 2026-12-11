// VAY-2663: amounts are compared exactly, as plain decimals, never as floating point.
import { describe, expect, it } from "vitest";

import {
  absoluteAmount,
  compareAmounts,
  decimalDifference,
  formatMoney,
  minorToDecimal,
  parseMoney,
  sameMoney,
} from "./money.js";

describe("AI money amounts (VAY-2663)", () => {
  it("reads an amount as an AI app names it, and writes it back the same way", () => {
    expect(parseMoney("120.00 EUR")).toEqual({ amountDecimal: "120.00", currency: "EUR" });
    expect(parseMoney("  120 eur ")).toEqual({ amountDecimal: "120", currency: "EUR" });
    for (const text of ["120,00 EUR", "EUR 120", "€120", "120.00", "1e3 EUR", "", 120, null]) {
      expect(parseMoney(text), String(text)).toBeNull();
    }
    expect(formatMoney({ amountDecimal: "120.00", currency: "EUR" })).toBe("120.00 EUR");
  });

  it("treats the same amount written with other zeros as the same, and nothing else", () => {
    const eur = (amountDecimal: string) => ({ amountDecimal, currency: "EUR" });
    expect(sameMoney(eur("120.00"), eur("120"))).toBe(true);
    expect(sameMoney(eur("0120.50"), eur("120.5"))).toBe(true);
    expect(sameMoney(eur("-0.00"), eur("0"))).toBe(true);
    expect(sameMoney(eur("120.00"), eur("120.01"))).toBe(false);
    expect(sameMoney(eur("120.00"), { amountDecimal: "120.00", currency: "USD" })).toBe(false);
    expect(sameMoney(eur("-120"), eur("120"))).toBe(false);
    expect(sameMoney(eur("abc"), eur("abc"))).toBe(false);
  });

  it("compares sizes exactly, also past floating point", () => {
    expect(compareAmounts("500", "500.00")).toBe(0);
    expect(compareAmounts("500.01", "500")).toBe(1);
    expect(compareAmounts("99.999", "100")).toBe(-1);
    // Both are the same number as floating point.
    expect(Number("999999999999999.12")).toBe(Number("999999999999999.11"));
    expect(compareAmounts("999999999999999.12", "999999999999999.11")).toBe(1);
    expect(() => compareAmounts("-1", "2")).toThrow(TypeError);
    expect(absoluteAmount("-45.50")).toBe("45.5");
    expect(absoluteAmount("1,000")).toBeNull();
  });

  it("turns minor units into a decimal, and takes one total from another exactly", () => {
    expect(minorToDecimal("12050", 2)).toBe("120.50");
    expect(minorToDecimal("5", 2)).toBe("0.05");
    expect(minorToDecimal("-5", 2)).toBe("-0.05");
    expect(minorToDecimal("150000", 0)).toBe("150000");
    expect(minorToDecimal("1.5", 2)).toBeNull();
    expect(minorToDecimal("15", 7)).toBeNull();
    expect(decimalDifference("300.10", "200.20")).toBe("99.90");
    expect(decimalDifference("200", "300.5")).toBe("-100.5");
    expect(decimalDifference("0.3", "0.1")).toBe("0.2");
    expect(decimalDifference("1,000", "0")).toBeNull();
  });
});
