import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

/**
 * VAY-2538 (decision 2026-12-06): Concierge stores no price quotes. An offer keeps its own price,
 * and the checkout makes its own quote when the guest books. `booking.pricing_quotes` is
 * append-only and nothing may delete from it yet (VAY-2639), so Concierge code never writes to it,
 * neither itself nor through a module that does (the quote store, a stay date change).
 *
 * Concierge code is every source file whose path says "concierge". Only its own imports are
 * checked: the live stay search it reads prices with loads booking modules that can store quotes,
 * but it never calls them (it reads on a read-only pool).
 */
const API_SRC = fileURLToPath(new URL("..", import.meta.url));
const IMPORT = /(?:\bfrom\s*|\bimport\s*\(?\s*)["'](\.{1,2}\/[^"']+)["']/g;
const storesQuotes = (file: string) =>
  /INSERT\s+INTO\s+booking\.pricing_quotes\b/i.test(readFileSync(file, "utf8"));

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : sourceFiles(path);
    return /\.ts$/.test(entry.name) && !/\.(test|fixture)\.ts$/.test(entry.name) ? [path] : [];
  });
}

/** The API modules a file imports directly. */
function imports(file: string): string[] {
  return [...readFileSync(file, "utf8").matchAll(IMPORT)].flatMap(([, specifier]) => {
    const base = resolve(dirname(file), specifier!).replace(/\.js$/, "");
    const target = [`${base}.ts`, join(base, "index.ts")].find((path) => existsSync(path));
    return target ? [target] : [];
  });
}

const name = (file: string) => relative(API_SRC, file).split(sep).join("/");

/** "file" when it writes quotes itself, "writer ← file" for each quote writer it imports. */
function quoteWrites(file: string): string[] {
  return [
    ...(storesQuotes(file) ? [name(file)] : []),
    ...imports(file)
      .filter(storesQuotes)
      .map((writer) => `${name(writer)} ← ${name(file)}`),
  ];
}

describe("Concierge stores no price quotes (VAY-2538)", () => {
  const concierge = sourceFiles(API_SRC).filter((file) => /concierge/i.test(name(file)));

  it("finds Concierge's code and would see a quote writer it loads", () => {
    expect(concierge.map(name)).toEqual(
      expect.arrayContaining(["concierge/core.ts", "routes/concierge.ts"]),
    );
    // A booking module that does load the quote store is caught, with the chain.
    expect(quoteWrites(join(API_SRC, "domains/currentQuoteRevalidation.ts"))).toContain(
      "domains/currentPricingQuoteStore.ts ← domains/currentQuoteRevalidation.ts",
    );
  });

  it("never writes to booking.pricing_quotes", () => {
    expect(concierge.flatMap(quoteWrites)).toEqual([]);
  });
});
