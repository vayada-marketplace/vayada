/** @vitest-environment jsdom */
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { NextIntlClientProvider } from "next-intl";
import { expect, it, vi } from "vitest";
import de from "@/messages/de.json";
import StripeProvider from "./StripeProvider";

const seen = vi.hoisted(() => ({ options: null as null | Record<string, unknown> }));
vi.mock("@stripe/react-stripe-js", () => ({
  Elements: ({ options }: { options: Record<string, unknown> }) => {
    seen.options = options;
    return null;
  },
}));
vi.mock("@/lib/stripe", () => ({ default: () => null }));

// VAY-2164: Stripe's own words (a refused card, an unfinished field) follow the page's language.
it("gives Stripe the page's language", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  act(() =>
    root.render(
      createElement(NextIntlClientProvider, {
        locale: "de",
        messages: de,
        children: createElement(StripeProvider, { clientSecret: "pi_secret", children: null }),
      }),
    ),
  );
  expect(seen.options).toMatchObject({ clientSecret: "pi_secret", locale: "de" });
  act(() => root.unmount());
  vi.unstubAllGlobals();
});
