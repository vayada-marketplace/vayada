import { expect, it } from "vitest";
import { languageSwitchQuery } from "./languageSwitch";

it("keeps the query on a language switch, but not a card check's return (VAY-2677)", () => {
  expect(languageSwitchQuery("")).toBe("");
  expect(languageSwitchQuery("?booking=VAY-1&token=t_-1")).toBe("?booking=VAY-1&token=t_-1");
  // A group's rooms are one `pick` each, in order.
  expect(languageSwitchQuery("?checkIn=2027-01-12&pick=a&pick=b&step=details")).toBe(
    "?checkIn=2027-01-12&pick=a&pick=b&step=details",
  );
  expect(
    languageSwitchQuery(
      "?offer=x&step=payment&payment_intent=pi_1&payment_intent_client_secret=pi_1_secret_x&redirect_status=succeeded",
    ),
  ).toBe("?offer=x&step=payment");
  expect(languageSwitchQuery("?redirect_status=failed")).toBe("");
});
