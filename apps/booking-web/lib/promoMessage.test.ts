import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import en from "@/messages/en.json";
import { promoMessage } from "./promoMessage";

const words = en.promo as Record<string, string>;

it("knows each of the API's refusals by its words", () => {
  const { minimum, failed, ...refusals } = words;
  for (const [key, text] of Object.entries(refusals)) expect(promoMessage(text)).toEqual({ key });
  expect(promoMessage(minimum!.replace("{amount}", "EUR 250.00"))).toEqual({
    key: "minimum",
    amount: "EUR 250.00",
  });
  expect(promoMessage("Something new.")).toBeNull();
  expect(promoMessage(failed!)).toBeNull();
});

// The API's answer has no code (VAY-2676 follow-up): its words may not change unnoticed.
it("has the words the API uses", () => {
  const api = readFileSync(
    path.join(__dirname, "../../api/src/routes/bookingWebPublic.ts"),
    "utf8",
  );
  for (const [key, text] of Object.entries(words))
    if (key !== "failed" && key !== "minimum")
      expect([key, api.includes(`"${text}"`)]).toEqual([key, true]);
  expect(api).toContain("Your booking must be at least ${");
  expect(api).toContain("} to use this code.`");
});
