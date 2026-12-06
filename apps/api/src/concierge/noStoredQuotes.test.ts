import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

/**
 * VAY-2538 (decision 2026-12-06): Concierge stores no price quotes. An offer keeps its own price,
 * and the checkout makes its own quote when the guest books. `booking.pricing_quotes` is
 * append-only and nothing may delete from it yet (VAY-2639), so neither Concierge code nor any
 * module it loads writes to that table.
 *
 * Concierge code is every source file whose path says "concierge". Relative imports are followed;
 * workspace packages are not (none of them writes booking tables).
 */
const API_SRC = fileURLToPath(new URL("..", import.meta.url));
const IMPORT = /(?:\bfrom\s*|\bimport\s*\(?\s*)["'](\.{1,2}\/[^"']+)["']/g;
const storesQuotes = (source: string) => /INSERT\s+INTO\s+booking\.pricing_quotes\b/i.test(source);

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : sourceFiles(path);
    return /\.ts$/.test(entry.name) && !/\.(test|fixture)\.ts$/.test(entry.name) ? [path] : [];
  });
}

function resolveImport(from: string, specifier: string): string | null {
  const base = resolve(dirname(from), specifier).replace(/\.js$/, "");
  return [`${base}.ts`, join(base, "index.ts")].find((path) => existsSync(path)) ?? null;
}

/** Each module reached from `start`, with the module that first loaded it. */
function reachable(start: string[]): Map<string, string | null> {
  const loadedBy = new Map<string, string | null>(start.map((file) => [file, null]));
  const queue = [...start];
  for (let file = queue.shift(); file; file = queue.shift())
    for (const [, specifier] of readFileSync(file, "utf8").matchAll(IMPORT)) {
      const target = resolveImport(file, specifier!);
      if (target && !loadedBy.has(target)) {
        loadedBy.set(target, file);
        queue.push(target);
      }
    }
  return loadedBy;
}

const name = (file: string) => relative(API_SRC, file).split(sep).join("/");

describe("Concierge stores no price quotes (VAY-2538)", () => {
  const concierge = sourceFiles(API_SRC).filter((file) => /concierge/i.test(name(file)));

  it("checks Concierge's own code and what it loads", () => {
    const names = concierge.map(name);
    expect(names).toEqual(expect.arrayContaining(["concierge/core.ts", "routes/concierge.ts"]));
    // The walk follows imports beyond those files: the token codec loads a finance module.
    expect(names).not.toContain("domains/financeFolioRecipientCodec.ts");
    expect([...reachable(concierge).keys()].map(name)).toContain(
      "domains/financeFolioRecipientCodec.ts",
    );
    // And the check would see the quote store if Concierge ever loaded it.
    const store = join(API_SRC, "domains/currentPricingQuoteStore.ts");
    expect(storesQuotes(readFileSync(store, "utf8"))).toBe(true);
  });

  it("never writes to booking.pricing_quotes", () => {
    const loadedBy = reachable(concierge);
    const offenders = [...loadedBy.keys()]
      .filter((file) => storesQuotes(readFileSync(file, "utf8")))
      .map((file) => {
        const chain = [name(file)];
        for (let by = loadedBy.get(file); by; by = loadedBy.get(by)) chain.push(name(by));
        return chain.join(" ← ");
      });
    expect(offenders).toEqual([]);
  });
});
