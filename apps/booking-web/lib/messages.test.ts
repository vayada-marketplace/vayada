import { createTranslator } from "next-intl";
import { expect, it } from "vitest";
import { routing } from "@/i18n/routing";
import de from "@/messages/de.json";
import en from "@/messages/en.json";
import es from "@/messages/es.json";
import fr from "@/messages/fr.json";
import id from "@/messages/id.json";
import nl from "@/messages/nl.json";
import { ROOM_AMENITY_NAMES } from "@vayada/locale-constants";

const languages = { en, de, es, fr, id, nl };
const others = Object.entries({ de, es, fr, id, nl });

const flat = (value: object, path = ""): [string, string][] =>
  Object.entries(value).flatMap(([key, entry]): [string, string][] =>
    typeof entry === "string" ? [[path + key, entry]] : flat(entry as object, `${path}${key}.`),
  );

/** The values a text is given, each one its own number, so the text shows which of them it uses. */
const values = Object.fromEntries(
  Array.from(new Set(flat(en).flatMap(([, text]) => text.match(/(?<=\{)\w+(?=[,}])/g) ?? [])))
    .sort()
    .map((name, index) => [name, 90001 + index]),
);
const tags = Object.fromEntries(
  ["policy", "strong", "b"].map((tag) => [tag, (text: unknown) => `<${tag}>${String(text)}`]),
);

/** The numbers and tags a text shows, in any order; it throws when the text can't be read. */
function used(locale: string, messages: object, key: string): string[] {
  const t = createTranslator({
    locale,
    messages: messages as never,
    timeZone: "UTC",
    onError: (error) => {
      throw error;
    },
  }) as unknown as { rich: (key: string, values: object) => unknown };
  const text = [t.rich(key, { ...values, ...tags })].flat().join("");
  return (text.replace(/(?<=\d)[.,\s  ](?=\d{3})/g, "").match(/90\d{3}|<\w+>/g) ?? []).sort();
}

it("has a message file for every language of the booking pages", () => {
  expect(Object.keys(languages).sort()).toEqual([...routing.locales].sort());
});

// A missing message shows as nothing (i18n/request.ts), and one that can't be read breaks the page:
// every language has every text, with the same values in it.
it.each(others)("has every text in %s", (locale, messages) => {
  const english = flat(en);
  expect(
    flat(messages)
      .map(([key]) => key)
      .sort(),
  ).toEqual(english.map(([key]) => key).sort());
  for (const [key] of english)
    expect([key, used(locale, messages, key)]).toEqual([key, used("en", en, key)]);
});

// VAY-2683: a new standard amenity needs its name here, and with the test above in every language.
it("names every amenity a hotel can pick, in English as the API does", () => {
  expect(en.amenities).toEqual(ROOM_AMENITY_NAMES);
});

// VAY-2676: and the newer parts are translated, not copied.
it.each(others)("translates the checkout, promo and calendar words into %s", (_, messages) => {
  for (const name of ["checkout", "bookingErrors", "promo", "calendar"] as const) {
    const translated = new Map(flat(messages[name]));
    for (const [key, text] of flat(en[name]))
      if (!key.startsWith("unit")) expect([key, translated.get(key)]).not.toEqual([key, text]);
  }
});
