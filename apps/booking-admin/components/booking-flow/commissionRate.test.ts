import { describe, expect, it } from "vitest";
import { commissionRateText } from "./commissionRate";

describe("commissionRateText (VAY-2162)", () => {
  it("shows a stored rate as people write it", () => {
    expect(commissionRateText("15.0000")).toBe("15");
    expect(commissionRateText("12.5000")).toBe("12.5");
    expect(commissionRateText("100.0000")).toBe("100");
    expect(commissionRateText("10.0")).toBe("10");
    expect(commissionRateText("0.0001")).toBe("0.0001");
    expect(commissionRateText("25.125")).toBe("25.125");
    expect(commissionRateText("15")).toBe("15");
    expect(commissionRateText(null)).toBe("");
    expect(commissionRateText(undefined)).toBe("");
  });
});
