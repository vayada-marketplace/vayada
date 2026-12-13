import { expect, it } from "vitest";
import { withdrawMoney } from "./withdrawMoney";

it("says a held card is released and an unpaid request cost nothing (VAY-2164)", () => {
  expect(withdrawMoney({ paymentMethod: "card", paymentStatus: "authorized" })).toBe("hold");
  // A card booking whose payment was never made holds nothing.
  expect(withdrawMoney({ paymentMethod: "card", paymentStatus: "unpaid" })).toBe("nothing");
  expect(withdrawMoney({ paymentMethod: "pay_at_property", paymentStatus: "unpaid" })).toBe(
    "nothing",
  );
  expect(withdrawMoney({ paymentMethod: "paypal", paymentStatus: "pending" })).toBe("nothing");
  // Paid money is never said to be uncharged.
  for (const paymentStatus of ["paid", "partially_paid", "captured", "refunded"])
    expect(withdrawMoney({ paymentMethod: "bank_transfer", paymentStatus })).toBeNull();
  expect(withdrawMoney({ paymentMethod: "card" })).toBe("hold");
  expect(withdrawMoney({ paymentMethod: "pay_at_property", paymentStatus: null })).toBe("nothing");
});
