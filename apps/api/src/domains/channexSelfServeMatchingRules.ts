/**
 * VAY-2657 (self-serve part 3, screen 4): what a channel's rate says about meals and cancellation, and
 * which hotel room is suggested for a channel room. Pure rules; channexSelfServeMatching.ts applies them,
 * and `selfServePlaceRates` (@vayada/domain-pms-channex) places a rate by what it says.
 *
 * A misread rate sells a room at the wrong price. So where a name mentions meals or refunds, every word
 * beside the mention counts:
 * - part of a known phrase, or known to change nothing: read.
 * - a word that may change it ("extra", "not", a number), or meals these rules don't know: "unclear", so
 *   the rate isn't sold. It is never taken as "says nothing".
 * - any other unknown word, with a meal or without ("Breakfast Seaside Package", "Petit déjeuner inclus"):
 *   what's read isn't sure (`mealSure` false), as the word may name a meal in another language. The owner
 *   confirms that the rate includes no more.
 */
import type { SelfServeOfferNameKey, SelfServeRateSays } from "@vayada/domain-pms-channex";

type Meal = SelfServeOfferNameKey["meal"];
type Cancellation = NonNullable<SelfServeOfferNameKey["cancellation"]>;

/** A phrase pattern over `plain` text. `@` stands for the rest of a word ("storn@": "Stornierung"). */
const phrase = (source: string) =>
  new RegExp(`\\b(?:${source.replaceAll("@", "\\p{L}*")})\\b`, "gu");
const has = (text: string, pattern: RegExp) => text.search(pattern) >= 0;
/** The end of a part: "Breakfast excluded", but not "Breakfast excluding city tax". */
const END = "(?= *$)";

// A short answer after a separator belongs to what stands before it: "Refundable: no", "Breakfast (extra)".
const ANSWER =
  / \| (no|nein|yes|ja|(?:not|nicht) \p{L}+|excluded|excl|exkl\p{L}*|included|incl|inkl\p{L}*|extra|optional)(?= \||$)/gu;

/**
 * Plain lower-case words, one space apart: no accents or apostrophes, hyphens as spaces, "&" as "and".
 * Commas, brackets and the like become "|", so no phrase reaches across them.
 */
function plain(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/['’`´]/g, "")
    .replace(/\bw\/o\b/g, "without")
    .replace(/\bn\/r\b/g, "nr")
    .replace(/\b(incl|excl|inkl|exkl|zzgl|min|max)\./g, "$1 ")
    .replace(/(\d)[:.,](\d\d)\b/g, "$1$2")
    .replace(/%/g, " percent ")
    .replace(/[&+]/g, " and ")
    .replace(/[€$£]/g, " eur ")
    .replace(/\s\p{Pd}+\s|[,;:.!?|/\\()[\]{}•·*]/gu, " | ")
    .replace(/[^\p{L}\p{N}|]+/gu, " ")
    .replace(/(?: ?\| ?)+/g, " | ")
    .trim()
    .replace(/^\| | \|$/g, "")
    .replace(ANSWER, " $1");
}

// What a rate's name may say besides meals and refunds without changing either.
const ASIDE = phrase(
  [
    "best available(?: rate| price)?",
    "no (?:pre ?payment|deposit|credit card|pets|parties|visitors)(?: needed| required| allowed)?|keine haustiere",
    // A tax on top isn't a meal left out: "B&B excl. city tax".
    "(?:excl|excluding|exkl|exklusive|zzgl|plus) (?:of )?(?:(?:city|local|tourist|tourism) )?(?:tax|taxes|vat|mwst|kurtaxe|ortstaxe|bettensteuer)",
    "welcome drinks?|willkommensgetranke?|begrussungsgetranke?",
    "(?:early (?:booker|booking|bird)|fruhbucher|last minute|genius)(?: (?:deal|rate|rabatt))? (?:minus )?\\d+ percent",
    "(?:for|fur) (?:2|two|zwei)(?: (?:persons?|people|adults|guests|personen|erwachsene))?",
    "(?:ohne|keine) (?:vorauszahlung|anzahlung|kreditkarte)",
    "pay (?:at (?:the )?(?:property|hotel)|later)|zahlung (?:vor ort|im hotel)",
    "extra (?:large|king|long)|no smoking|non ?smoking",
    "(?:min|minimum|mindestens) (?:stay )?\\d+ (?:nights?|nachte|nacht)|\\d+ (?:nights?|nachte|nacht) (?:min|minimum|stay)",
    "20\\d\\d",
  ].join("|"),
);
const PLAIN_WORDS = new Set(
  (
    "a an the and of in at for with to by on is are it our your this all per " +
    "der die das den dem ein eine im in am und mit fur pro ist sind auf " +
    "incl include includes included including inkl inklusive inkludiert inbegriffen enthalten included yes ja " +
    "rate rates tarif tarife rata price preis prices plan offer offers angebot angebote deal deals special specials " +
    "package paket promo promotion saver sale discounted standard basic classic regular normal flexible " +
    "room rooms zimmer suite suites villa villas studio apartment bungalow kamar bed beds double single twin triple " +
    "king queen family deluxe superior executive premium comfort budget economy view garden sea ocean pool balcony " +
    "doppelzimmer einzelzimmer familienzimmer dreibettzimmer zweibettzimmer mehrbettzimmer ubernachtung uebernachtung " +
    "ubernachtungen bar sparpreis sparrate spartarif bestpreis sommer fruhling herbst wochenende termasuk dengan " +
    "airbnb com days nights nachte hours getaway escape black friday corporate country company firmenrate " +
    "wochenpreis wochenrate monatspreis monatsrate tagespreis tagesrate wochenendangebot sommerangebot " +
    "winterangebot fruhbucherrabatt langzeitaufenthalt mindestaufenthalt " +
    "early late booker booking book bird fruhbucher last minute advance purchase long stay stays " +
    "week weekly weekend month monthly day daily taglich night nightly nacht summer winter spring autumn fall season " +
    "member members only mobile genius direct online website guest guests person persons people adult adults erwachsene " +
    "free gratis kostenlos kostenlose kostenloses kostenfrei kostenfreies complimentary " +
    "full english american continental style hot cold cooked healthy rich fresh local grosses " +
    "reichhaltig reichhaltiges lecker leckeres tax taxes vat mwst service standardrate standardtarif zimmerrate " +
    "wifi wlan internet spa sauna wellness massage airport transfer transfers shuttle parking parkplatz"
  ).split(" "),
);
/** Words that may change what's said about meals or refunds, wherever in the name they stand. */
const CHANGES_IT = phrase(
  [
    "no|not|non|none|never|without|excl|excluding|excludes?|excluded|exclusive|except|kein@|ohne|nicht|exkl@|ausser|tanpa",
    "doesnt|isnt|arent|minus|nein|unless|but|aber|or|oder|until|before|after|from|once|within|innerhalb|ab|vor|nach|bis",
    "anfrage|zahlbar|zahlen|paid|pay|separat@|added|add|dazu|hinzu@|upgrade|half|partly|partially|teilweise|deposit|anzahlung",
    "extra|surcharges?|supplement@|optional@|aufpreis@|zuschlag@|zzgl|gegen|additional|available|verfugbar|possible",
    "moglich|request|wunsch|@buchbar|payable|charges?|charged|costs?|fees?|vouchers?|gutschein@|discount|eur|euro|usd|idr|\\d+",
  ].join("|"),
);

type Part = { found: Set<string>; rest: string; left: string[] };

/**
 * Splits a text at its separators and takes the phrases out of each part, in order. `found` names the
 * phrases; `left` is every word that's neither part of one nor plain.
 */
function readParts(text: string): Part[] {
  const parts = plain(text)
    .split("|")
    .map((part) => {
      const found = new Set<string>();
      let rest = part;
      for (const [name, pattern] of PHRASES) {
        if (!has(rest, pattern)) continue;
        if (name !== "aside") found.add(name);
        rest = rest.replace(pattern, " ");
      }
      // A deadline belongs to a free cancellation: "until 7 days before arrival".
      if (found.has("free")) rest = rest.replace(DEADLINE, " ");
      return { found, rest: rest.replace(/ +/g, " ").trim() };
    });
  const free = parts.some((part) => part.found.has("free"));
  return parts.map((part) => {
    let { rest } = part;
    if (!part.found.size) {
      // "Early Booker 10%"; beside a meal or a refund, a percentage is about that.
      if (!has(rest, MEAL_WORD) && !has(rest, REFUND_WORD)) rest = rest.replace(DISCOUNT, " ");
      // "Free cancellation - 14 days": the deadline in a part of its own.
      if (free && has(rest, DEADLINE_PART)) rest = "";
    }
    return { ...part, rest, left: rest.split(" ").filter((w) => w && !PLAIN_WORDS.has(w)) };
  });
}

/**
 * How well the parts that speak about a subject are understood: "changed" when a word beside it, or in
 * another part, may change what it says; "unknown" when a word in `where` isn't known; else "sure".
 */
function reading(
  parts: readonly Part[],
  about: (part: Part) => boolean,
  subject: RegExp,
  where: "beside it" | "anywhere",
) {
  const changed = parts.some((part) => {
    const left = part.left.join(" ");
    return has(left, CHANGES_IT) || (about(part) && has(left, subject));
  });
  if (changed) return "changed";
  return parts.some((part) => (where === "anywhere" || about(part)) && part.left.length)
    ? "unknown"
    : "sure";
}

// Cancellation ---------------------------------------------------------------------------------------

const FEES = "(?:fees?|charges?|costs?|penalt(?:y|ies))";
const DEADLINE = phrase(
  "until|till|up to|bis(?: zu)?|\\d+ ?(?:h|d)?|days?|hours?|weeks?|h|d|tage?n?|stunden?|wochen?|uhr|am|pm|before|prior(?: to)?|vor(?: der)?|day of arrival|arrival|anreise|anreisetag|ankunft|check ?in|checkin",
);
const DEADLINE_PART =
  /^(?:(?:until|till|bis) )?\d+ ?(?:days?|hours?|weeks?|h|d|tage?n?|stunden?|wochen?)(?: (?:before|prior|prior to|vor))?(?: (?:arrival|anreise|ankunft|checkin|check in))?$/g;
const DISCOUNT = phrase(
  "(?:minus |save )?\\d+ percent(?: (?:off|discount|rabatt))?|discount|rabatt",
);
/** Anything about refunds, also in words the phrases below don't read. */
const REFUND_WORD = phrase(
  "@refund@|@cancel@|@storn@|@erstatt@|flex@|@flexib@|@batal@|@kembali@|nr|nrf",
);

const CANCELLATION_PHRASES: readonly (readonly [string, RegExp])[] = [
  ["aside", ASIDE],
  [
    "partial_refund",
    phrase(
      "(?<!no )(?:partial|partially|partly|(?!100 |0 )\\d+ percent) refund@|(?!100 |0 )\\d+ percent (?:ruck|rueck)?erstatt@|semi ?flex@|teil(?:weise)? ?(?:ruck|rueck)?erstatt@",
    ),
  ],
  [
    "free",
    // Before the refusals: "no cancellation fee" has "no cancellation" in it.
    phrase(`no cancell?ation ${FEES}|keine stornogebuhr(?:en)?`),
  ],
  [
    "non_refundable",
    phrase(
      [
        // "NR" after a rate's kind; "Zimmer Nr. 5" is a number.
        "0 percent (?:refund@|(?:ruck|rueck)?erstatt@)",
        "non ?ref|nrf|(?<=\\b(?:bb|ro|hb|fb|ai|bar|rate|only|breakfast|fruhstuck) )nr",
        "(?:non|not|un) ?refundable",
        `refundable (?:no|nein)${END}`,
        "no (?:partial )?refunds?",
        "(?:non|not) ?(?:cancell?able|flex|flexi|flexible)",
        "no (?:free )?cancell?ations?(?: possible| allowed)?",
        "(?:free )?cancell?ations? (?:is )?not (?:possible|allowed|available|permitted)",
        "nicht (?:ruck|rueck)?erstatt@",
        "nicht (?:(?:kostenlos|kostenfrei) )?stornierbar@",
        "nicht flexib@",
        "keine (?:ruck|rueck)?erstattung",
        "keine (?:(?:kostenlose|kostenfreie) )?stornierung",
        "storn(?:o|ierung) nicht moglich",
        "tidak (?:dapat|bisa) (?:dikembalikan|dibatalkan)",
      ].join("|"),
    ),
  ],
  [
    "free",
    phrase(
      [
        "free (?:cancell?ation|cancel)|cancell?ation free|free to cancel",
        "flex(?:i|ible|ibel|ibler|ible[rs])? cancell?ation(?: policy)?",
        "(?:fully )?refundable(?: (?:yes|ja))?|100 percent (?:refund@|(?:ruck|rueck)?erstatt@)",
        "(?:freely )?cancell?able",
        "(?:(?:fully|full|voll) ?)?(?:flex ?(?:rate|tarif)|flex|flexi|flexible|flexibel|flexible[rs])",
        // "Cancellation until 6 pm on the day of arrival": free until then.
        "cancell?ation (?=until |till |up to )|storn(?:o|ierung) (?=bis )",
        "(?:kostenlos|kostenfrei|gratis)@ storn(?:o|ierung)|storn(?:o|ierung) (?:kostenlos|kostenfrei|gratis)",
        "(?:(?:kostenlos|kostenfrei) )?stornierbar@|(?:voll )?(?:ruck|rueck)?erstattbar@",
        "pembatalan gratis",
      ].join("|"),
    ),
  ],
];
const TERMS: readonly Cancellation[] = ["free", "partial_refund", "non_refundable"];

/** The terms a text states, null when it states none, "unclear" when it can't be read in full. */
export function cancellationOf(text: string): SelfServeRateSays["cancellation"] {
  const parts = readParts(text);
  const about = (part: Part) =>
    TERMS.some((kind) => part.found.has(kind)) || has(part.left.join(" "), REFUND_WORD);
  if (!parts.some(about)) return null;
  const stated = TERMS.filter((kind) => parts.some((part) => part.found.has(kind)));
  if (stated.length !== 1) return "unclear";
  const read = reading(parts, about, REFUND_WORD, "beside it");
  // Beside a free cancellation, an unknown word costs the hotel nothing: that's the dearest offer.
  return read === "sure" || (read === "unknown" && stated[0] === "free") ? stated[0]! : "unclear";
}

// Meals ----------------------------------------------------------------------------------------------

const BREAKFAST_WORDS =
  "(?:buffet )?breakfasts?(?: buffet)?|(?:fruhstuck|fruehstueck)(?:s ?(?:buffet|bufett))?|sarapan|bb|bnb|b and b|uf";
const MEALS_WORDS = "meals?|mahlzeiten|verpflegung|food";
const LUNCH_WORDS = "lunch(?:es)?|mittag(?:s|essen)?|makan siang";
const DINNER_WORDS = "dinners?|evening meals?|abend(?:essen|brot)|makan malam|supper";
/** Anything about meals, also in words the phrases below don't read ("3-Gang-Menü", "Verwöhnpension"). */
const MEAL_WORD = phrase(
  "@breakfast@|@fruhstuck@|@fruehstueck@|sarapan|@lunch@|mittag@|@dinner@|abend@|supper|makan|brunch@|" +
    "@meals?|mahlzeit@|@verpflegung@|foods?|@pension@|@board|buffet@|@menus?|@menue|gang|gange|courses?|" +
    "snacks?|drinks?|@getranke?|bbq|barbecue|grill@|coffee|kaffee|tea|teatime|cakes?|kuchen|tapas|vesper|jause|imbiss|" +
    "aperitif|apero|picnic|picknick|gourmet@|kulinar@|schlemmer@|bermuda|ai|ap|cp|ep|map",
);
const LEFT_OUT_WORD = "(?:excluded|excl|exkl|exklusive|no|nein)";

const MEAL_PHRASES: readonly (readonly [string, RegExp])[] = [
  ["aside", ASIDE],
  [
    "left_out",
    phrase(
      `(?:no|without|excl|excluding|excludes?|not incl|not including|kein|keine|ohne|exkl|exklusive|tanpa|doesnt include|does not include) (?:(?:any|the|daily|das) )?(?:${BREAKFAST_WORDS}|${MEALS_WORDS})(?: included)?` +
        `|(?:${BREAKFAST_WORDS}|${MEALS_WORDS}) (?:(?:is|are|ist) )?(?:(?:not|nicht) (?:incl|included|inkl|inklusive|inbegriffen|enthalten|available)|${LEFT_OUT_WORD})${END}`,
    ),
  ],
  ["all_inclusive", phrase("all ?(?:incl|inclusive|inkl|inklusive?)|alles ?(?:inkl|inklusive?)")],
  // Before full board: "modified American plan" has "American plan" in it.
  [
    "half_board",
    phrase("half ?board|halb ?pension|demi ?pension|modified american(?: plan)?|hb|hp|dbb"),
  ],
  [
    "full_board",
    phrase(
      "full ?board|voll ?pension|full pension|pension complete|american plan|(?:all|3|three) meals|fb|vp",
    ),
  ],
  [
    "room_only",
    phrase(
      "room only|ro|kamar saja|(?:accommodation|sleep|lodging) only|european plan|nur (?:ubernachtung|uebernachtung)",
    ),
  ],
  ["breakfast", phrase(`bed and breakfasts?|${BREAKFAST_WORDS}`)],
  ["lunch", phrase(LUNCH_WORDS)],
  ["dinner", phrase(DINNER_WORDS)],
];
/** Refunds are taken out before meals: what's refused in "Non-refundable breakfast" is the refund. */
const PHRASES = [...CANCELLATION_PHRASES, ...MEAL_PHRASES];
const KINDS: readonly Meal[] = ["all_inclusive", "half_board", "full_board", "room_only"];

/** The meals a text states, null when it states none, "unclear" when it can't be read. `mealSure` is false
 * when a word in the name isn't known: it may name a meal, or one more. */
export function mealOf(text: string): Pick<SelfServeRateSays, "meal" | "mealSure"> {
  const parts = readParts(text);
  const about = (part: Part) =>
    MEAL_PHRASES.some(([name]) => part.found.has(name)) || has(part.left.join(" "), MEAL_WORD);
  if (!parts.some(about)) {
    // Says nothing about meals, or says it in words these rules don't know. Numbers and conditions aren't food.
    const unknown = parts.some((part) => part.left.some((word) => !has(word, CHANGES_IT)));
    return { meal: null, mealSure: !unknown };
  }
  // "Breakfast, seafood platter": what stands apart may be more food too.
  const read = reading(parts, about, MEAL_WORD, "anywhere");
  const meal = read === "changed" ? "unclear" : mealKind(parts);
  return { meal, mealSure: meal === "unclear" || read === "sure" };
}

function mealKind(parts: readonly Part[]): Meal | "unclear" {
  const says = (name: string) => parts.some((part) => part.found.has(name));
  const [breakfast, lunch, dinner] = [says("breakfast"), says("lunch"), says("dinner")];
  const named = KINDS.filter(says);
  if (named.length > 1) return "unclear";
  const [kind] = named;
  const meals = breakfast || lunch || dinner;
  if (kind === "room_only") return meals ? "unclear" : kind;
  if (says("left_out")) return kind || meals ? "unclear" : "room_only";
  if (kind === "half_board") return lunch ? "unclear" : kind;
  if (kind) return kind;
  if (!breakfast) return "unclear";
  if (lunch) return dinner ? "full_board" : "unclear";
  return dinner ? "half_board" : "breakfast";
}

// Short codes a channel may use for a meal plan.
const MEAL_CODES: ReadonlyMap<string, Meal> = new Map([
  ["ro", "room_only"],
  ["ep", "room_only"],
  ["cp", "breakfast"],
  ["map", "half_board"],
  ["ap", "full_board"],
  ["ai", "all_inclusive"],
]);

/**
 * What a rate states: the channel's own meal plan and refundability where it gives them, else the rate's
 * name. Where both speak and disagree, it's unclear.
 */
export function rateSays(
  rate: Readonly<{ name: string; mealPlan: string | null; refundable: boolean | null }>,
): SelfServeRateSays {
  const plan = plain(rate.mealPlan ?? "");
  const named = mealOf(rate.name);
  // "None" doesn't tell "no meals" from "not filled in": the name decides.
  const code = MEAL_CODES.get(plan);
  const planned: typeof named | null =
    !plan || plan === "none" ? null : code ? { meal: code, mealSure: true } : mealOf(plan);
  // A plan in words that name no meal at all still says something: it can't be read.
  const plannedMeal = planned && (planned.meal ?? "unclear");
  const meals: typeof named =
    plannedMeal === null
      ? named
      : named.meal !== null && named.meal !== plannedMeal
        ? { meal: "unclear", mealSure: true }
        : { meal: plannedMeal, mealSure: planned!.mealSure && named.mealSure };

  const terms = cancellationOf(rate.name);
  if (rate.refundable === null) return { ...meals, cancellation: terms };
  if (rate.refundable)
    return {
      ...meals,
      cancellation:
        terms === "non_refundable" ? "unclear" : terms === "partial_refund" ? terms : "free",
    };
  return {
    ...meals,
    cancellation: terms === "free" || terms === "partial_refund" ? "unclear" : "non_refundable",
  };
}

// Suggestions by name -------------------------------------------------------------------------------

const STOP_WORDS = new Set([
  "room",
  "rooms",
  "the",
  "a",
  "an",
  "with",
  "and",
  "of",
  "mit",
  "und",
  "zimmer",
  "kamar",
]);

function nameWords(name: string): Set<string> {
  const all = plain(name).split(/[ |]+/).filter(Boolean);
  const kept = all.filter((word) => !STOP_WORDS.has(word));
  return new Set(kept.length ? kept : all);
}

/**
 * How alike two room names are: shared words over all words, stop words left out. 0 when each name has a
 * word the other lacks: "One-Bedroom Villa" and "Two-Bedroom Villa", or a sea view and a garden view, are
 * different rooms however many words they share.
 */
function similarity(left: ReadonlySet<string>, right: ReadonlySet<string>): number {
  const shared = [...left].filter((word) => right.has(word)).length;
  if (shared < left.size && shared < right.size) return 0;
  const all = left.size + right.size - shared;
  return all === 0 ? 0 : shared / all;
}

/** A suggestion's names share more than half of their words. */
const SUGGESTION_THRESHOLD = 0.5;

/**
 * Suggests a hotel room for each channel room by name, one to one: only a clear best (alike enough,
 * no tie), and a hotel room two channel rooms both want goes to the closer one, or to neither on a tie.
 * Rooms in `taken` (already chosen in a saved match) aren't suggested again.
 */
export function suggestRooms(
  channelRooms: readonly Readonly<{ externalRoomId: string; name: string }>[],
  vayadaRooms: readonly Readonly<{ roomTypeId: string; name: string }>[],
  taken: ReadonlySet<string> = new Set(),
): Map<string, string> {
  const free = vayadaRooms
    .filter((room) => !taken.has(room.roomTypeId))
    .map((room) => ({ id: room.roomTypeId, words: nameWords(room.name) }));
  const best = new Map<string, { roomTypeId: string; score: number }>();
  for (const room of channelRooms) {
    const words = nameWords(room.name);
    const [top, second] = free
      .map((candidate) => ({ roomTypeId: candidate.id, score: similarity(words, candidate.words) }))
      .sort((left, right) => right.score - left.score);
    if (top && top.score > SUGGESTION_THRESHOLD && (!second || second.score < top.score))
      best.set(room.externalRoomId, top);
  }
  const suggestions = new Map<string, string>();
  for (const [externalRoomId, pick] of best) {
    const rivals = [...best.values()].filter(
      (other) => other !== pick && other.roomTypeId === pick.roomTypeId,
    );
    if (rivals.every((other) => other.score < pick.score))
      suggestions.set(externalRoomId, pick.roomTypeId);
  }
  return suggestions;
}
