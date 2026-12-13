import { readdirSync } from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import {
  isConfirmationWithoutBooking,
  PAGE_ROOTS,
  pageAddressKind,
  plainNotFoundPage,
} from "./pageAddress";

it("tells pages, unknown pages in a language and scanners' junk apart (VAY-2164)", () => {
  for (const page of [
    "/",
    "/book",
    "/booking/VAY-1",
    "/my-booking/typo",
    "/stays/x/book",
    "/de",
    "/de/book",
    "/en/my-booking",
  ])
    expect(pageAddressKind(page)).toBe("page");
  for (const unknown of ["/en/nope", "/de/gibt-es-nicht/mehr", "/fr/wp-admin"])
    expect(pageAddressKind(unknown)).toBe("unknown-in-language");
  for (const junk of [
    "/wp-admin",
    "/wp-admin/install",
    "/admin",
    "/phpmyadmin",
    "/xmlrpc",
    "/cgi-bin/luci",
    "/nope",
    "/xx/book",
    "/Book",
  ])
    expect(pageAddressKind(junk)).toBe("junk");
});

// A new page's folder must be added to PAGE_ROOTS, or its English address would answer 404.
it("knows every page folder of the app", () => {
  const app = path.join(__dirname, "..", "app", "[locale]");
  const folders = (dir: string) =>
    readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
  const roots = folders(app).flatMap((name) =>
    name.startsWith("(") ? folders(path.join(app, name)) : [name],
  );
  expect(roots.length).toBeGreaterThan(5);
  for (const root of roots) expect([root, PAGE_ROOTS.has(root)]).toEqual([root, true]);
});

it("answers the plain 404 with no lookup", async () => {
  const response = plainNotFoundPage();
  expect(response.status).toBe(404);
  expect(response.headers.get("X-Robots-Tag")).toBe("noindex");
  expect(await response.text()).toContain("This page could not be found.");
});

it("knows a confirmation link without its booking (VAY-2677)", () => {
  const without = (path: string) =>
    isConfirmationWithoutBooking(new URL(path, "https://hotel.example"));
  for (const link of [
    "/confirmation",
    "/de/confirmation?token=x",
    "/confirmation/?booking=",
    "/stays/villa/confirmation",
    "/de/stays/villa/confirmation",
  ])
    expect([link, without(link)]).toEqual([link, true]);
  for (const link of [
    "/confirmation?booking=VAY-1&token=x",
    "/de/stays/villa/confirmation?booking=VAY-1",
    "/booking/confirmation",
    "/stays/confirmation",
    "/book",
    "/",
  ])
    expect([link, without(link)]).toEqual([link, false]);
});
