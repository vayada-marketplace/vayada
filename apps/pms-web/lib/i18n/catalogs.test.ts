import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { firstPricingSetupEnglish } from "@vayada/product-onboarding/firstPricingSetupMessages";
import { describe, expect, it } from "vitest";

import deMessages from "../../messages/de.json";
import enMessages from "../../messages/en.json";

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const sourceRoots = ["app", "components", "lib"].map((directory) => path.join(appRoot, directory));
// Shared components PMS shows that take PMS's translations: the notifications bell (VAY-2591).
const sharedSources = ["NotificationsBell.tsx", "notificationRows.ts"].map((file) =>
  path.join(appRoot, "../../packages/product-onboarding/src", file),
);

function sourceFiles(directory: string): string[] {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(entryPath);
    if (!/\.[tj]sx?$/.test(entry.name) || /\.(test|spec)\.[tj]sx?$/.test(entry.name)) return [];
    return [entryPath];
  });
}

function staticallyReferencedKeys(): string[] {
  const keys = new Set<string>();
  for (const file of [...sourceRoots.flatMap(sourceFiles), ...sharedSources]) {
    const source = fs.readFileSync(file, "utf8");
    for (const match of Array.from(source.matchAll(/\bt\(\s*["'`]([^"'`$]+)["'`]/g))) {
      keys.add(match[1]);
    }
  }
  return Array.from(keys).sort();
}

describe("PMS localization catalogs", () => {
  it("defines every statically referenced key in English and German", () => {
    const keys = staticallyReferencedKeys();
    const missingEnglish = keys.filter((key) => !(key in enMessages));
    const missingGerman = keys.filter((key) => !(key in deMessages));

    expect(missingEnglish).toEqual([]);
    expect(missingGerman).toEqual([]);
  });

  // VAY-2703: the German PMS speaks to the hotel with "Sie", everywhere. "ihr" is left out: it is also "her",
  // "its" and "their" ("in ihr Zimmer"), and "Sie" also means "it" or "they".
  it('addresses the hotel with "Sie" in every German text', () => {
    const verbs =
      "Wähle|Lass|Gib|Leg|Lege|Mach|Mache|Speichere|Stell|Stelle|Prüfe|Öffne|Füge|Trag|Trage|Klicke|Klick|Wechsle|Lies|Nimm|Setz|Setze|Lade|Entferne|Erstelle|Aktiviere|Bearbeite|Schreibe|Schreib|Warte|Ändere|Aktualisiere|Schalte|Versuche|Verschiebe|Sende|Verwirf|Brich|Gehe|Geh|Wende|Teile|Kopiere|Achte|Hole|Hol|Sieh|Schau|Tippe|Melde|Ergänze|Lösche|Wiederhole|Bestätige|Verbinde|Richte|Behalte|Schließe|Storniere";
    const informal = [
      /\b(du|dich|dir|dein\w*|euch|euer\w*)\b/i,
      // An informal command opening a sentence, a quote or a bracket ("Lass mindestens einen Tarif an.")…
      new RegExp(`(?:^|[.!?:;]\\s+|„|\\(|—\\s+)(?:${verbs})\\b`, "u"),
      // …or joined to one ("und speichere erneut").
      new RegExp(`\\b(?:und|oder|dann)\\s+(?:${verbs.toLowerCase()})\\b`, "u"),
    ];
    const offenders = Object.entries(deMessages as Record<string, string>)
      .filter(([, text]) => informal.some((pattern) => pattern.test(text)))
      .map(([key, text]) => `${key}: ${text}`);
    expect(offenders).toEqual([]);
    // The rule itself still catches what it should.
    for (const text of [
      "Lass mindestens einen Tarif an.",
      "Welche Unterkunft möchtest du verwalten?",
      "Deine Änderungen bleiben erhalten.",
      "Prüfe, ob der Gast nicht schon bei euch wohnt.",
      "Wähle Karte und speichere erneut.",
    ])
      expect(
        informal.some((pattern) => pattern.test(text)),
        text,
      ).toBe(true);
    for (const text of [
      "Wie Gäste in ihr Zimmer kommen.",
      "Versuch {attempt} von {total}",
      "Sie hat 1 bevorstehende Buchung.",
    ])
      expect(
        informal.some((pattern) => pattern.test(text)),
        text,
      ).toBe(false);
  });

  it("uses German umlauts without corrupting legitimate vowel pairs", () => {
    const copy = Object.values(deMessages).join("\n");
    expect(copy).not.toMatch(/Gaeste|Ankuenfte|Ueber|Aenderungen|groesse|fuer|waehlen|Loeschen/);
    expect(deMessages["rooms.form.bedTypeQueen"]).toBe("Queen-Bett");
    expect(deMessages["search.pageSettingsHint"]).toContain("Steuern");
    expect(deMessages["bookings.tableSource"]).toBe("Quelle");
    expect(deMessages["rooms.new.title"]).toBe("Neuer Zimmertyp");
  });

  it("translates the shared first pricing setup with its exact English text", () => {
    for (const [key, text] of Object.entries(firstPricingSetupEnglish)) {
      expect((enMessages as Record<string, string>)[key]).toBe(text);
      expect(key in deMessages).toBe(true);
    }
  });

  it("keeps translated room-option keys aligned", () => {
    const prefix = "rooms.form.option.";
    const englishKeys = Object.keys(enMessages)
      .filter((key) => key.startsWith(prefix))
      .sort();
    const germanKeys = Object.keys(deMessages)
      .filter((key) => key.startsWith(prefix))
      .sort();

    expect(germanKeys).toEqual(englishKeys);
  });
});
