import { expect, it } from "vitest";
import de from "@/messages/de.json";
import en from "@/messages/en.json";
import es from "@/messages/es.json";
import fr from "@/messages/fr.json";
import id from "@/messages/id.json";

const flat = (value: object, path = ""): [string, string][] =>
  Object.entries(value).flatMap(([key, entry]): [string, string][] =>
    typeof entry === "string" ? [[path + key, entry]] : flat(entry as object, `${path}${key}.`),
  );
const placeholders = (text: string) => (text.match(/\{\w+/g) ?? []).sort();

// VAY-2676: a missing message shows as nothing (i18n/request.ts), so the checkout's own words are
// checked here: every language has each of them, translated, with the same values in it.
it.each(Object.entries({ de, es, fr, id }))(
  "has the checkout, promo and calendar words in %s",
  (_, messages) => {
    for (const name of ["checkout", "bookingErrors", "promo", "calendar"] as const) {
      const translated = new Map(flat(messages[name]));
      const english = flat(en[name]);
      expect(Array.from(translated.keys())).toEqual(english.map(([key]) => key));
      for (const [key, text] of english) {
        expect([key, placeholders(translated.get(key)!)]).toEqual([key, placeholders(text)]);
        if (!key.startsWith("unit")) expect([key, translated.get(key)]).not.toEqual([key, text]);
      }
    }
  },
);
