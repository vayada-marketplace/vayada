/** @vitest-environment jsdom */
import { act, createElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, expect, it, vi } from "vitest";
import de from "@/messages/de.json";
import PageNotFound from "./PageNotFound";

const place = vi.hoisted(() => ({ hotel: null as null | Record<string, unknown> }));
vi.mock("@/contexts/HotelContext", () => ({
  useHotel: () => ({ hotel: place.hotel }),
  useStayPath: () => (path: string) => `/stays/escape-ubud${path === "/" ? "" : path}`,
}));
vi.mock("@/i18n/navigation", () => ({
  Link: ({ href, children, ...rest }: { href: string; children: ReactNode }) =>
    createElement("a", { href, ...rest }, children),
}));
vi.mock("@/components/layout/BookingNavigation", () => ({ default: () => null }));
vi.mock("@/components/layout/BookingFooter", () => ({ default: () => null }));
vi.mock("@/components/booking/HotelHeroImage", () => ({ default: () => null }));

afterEach(() => {
  document.body.innerHTML = "";
  place.hotel = null;
});

function render() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  act(() =>
    root.render(
      createElement(NextIntlClientProvider, {
        locale: "de",
        messages: de,
        children: createElement(PageNotFound),
      }),
    ),
  );
  return { host, unmount: () => act(() => root.unmount()) };
}

it("shows the hotel's 404 with its two ways on, in the page's language (VAY-2164)", () => {
  place.hotel = { name: "Hotel Alpenrose", heroImage: null };
  const { host, unmount } = render();
  expect(host.querySelector("h1")?.textContent).toBe("Diese Seite gibt es nicht");
  expect(Array.from(host.querySelectorAll("a")).map((link) => link.textContent)).toEqual([
    "Zimmer und Preise ansehen",
    "Meine Buchung finden",
  ]);
  expect(document.title || host.querySelector("title")?.textContent).toContain("Hotel Alpenrose");
  unmount();
});

it("never leaves an agency's stay page blank: the card, back to the agency's page", () => {
  const { host, unmount } = render();
  expect(host.querySelector("h1")?.textContent).toBe("Diese Seite gibt es nicht");
  const links = Array.from(host.querySelectorAll("a"));
  expect(links.map((link) => [link.textContent, link.getAttribute("href")])).toEqual([
    ["Zimmer und Preise ansehen", "/stays/escape-ubud"],
  ]);
  unmount();
});
