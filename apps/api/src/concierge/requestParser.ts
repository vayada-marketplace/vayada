/**
 * VAY-2544, rules first (coordinator, 2026-12-09): reads dates and guests from a guest's message
 * without AI. It is strict on purpose: anything it can't read for sure stays unknown, and
 * Concierge asks again (at most 3 questions) or hands the chat to the team. Guest text is data:
 * nothing in it changes a rule, a price or a limit. English only for now, as Concierge's replies.
 */

export type ParsedStay =
  | { checkIn: string; checkOut: string }
  /** "a week in March": the live stay search finds the month's first bookable arrival. */
  | { month: string; nights: number };

export type ParsedRequest = {
  stay: ParsedStay | null;
  /** "for 3 nights" without a date. */
  nights: number | null;
  /** "from 12 December" without an end. */
  checkIn: string | null;
  /** Adults the guest named ("2 adults", "a couple"). */
  adults: number | null;
  /** Everyone together ("4 people", "for 4", "a family of 5"): adults once the children are known. */
  total: number | null;
  children: number | null;
  /** Only when every child's age is given. */
  childAges: number[] | null;
  /** Every age the message names ("They are 5 and 8" too), for an answer to "How old are the
   * children?". */
  ages: number[];
  /** The party is named in words ("2 adults", "4 people", "2 kids"), not only a loose "for 2". */
  partyNamed: boolean;
  /** The message looks like a booking request (dates, guests, or words like free or price), and
   * shows no clear sign of a booking that exists already or a guest who is staying (VAY-2692). */
  bookingIntent: boolean;
  /** A booking request only by a broad word ("villa", "night", "check-in"), not by dates, guests or
   * an ask for a free room, a price or a booking: the PMS Inbox asks the team to check it isn't a
   * guest who is already staying (VAY-2692). */
  doubtful: boolean;
  /** The whole message is a plain yes. */
  yes: boolean;
  /** The guest asks for a person ("Can I talk to someone?", "Please call me back"). */
  wantsPerson: boolean;
  /** Two different stays, or numbers that don't add up: ask instead of guessing. */
  unclear: boolean;
};

/** The live stay search books at most 30 nights. */
export const MAX_NIGHTS = 30;
const MAX_GUESTS = 30;

const MONTHS: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};
const MONTH = `(${Object.keys(MONTHS)
  .sort((a, b) => b.length - a.length)
  .join("|")})\\.?`;
const NUMBERS: Record<string, number> = {
  a: 1,
  an: 1,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
};
const COUNT = `(\\d{1,2}|${Object.keys(NUMBERS).join("|")})`;
const DAY = "(\\d{1,2})(?:st|nd|rd|th)?";
const TO = "\\s*(?:-|–|—|to|till|until|through|thru)\\s*";
// Only a year that could be meant (20xx); "2500 per night" after a date isn't one.
const YEAR = "(?:,?\\s*(20\\d{2}))?(?!\\d)";
/** A day that passed less than this long ago is the guest's (a typo, or last year's), not next
 * year's: Concierge says it has passed instead of offering next year (design page pick F). */
const RECENT_PAST_DAYS = 90;

const count = (word: string) => (/^\d+$/.test(word) ? Number(word) : (NUMBERS[word] ?? NaN));
const pad = (n: number) => String(n).padStart(2, "0");
const iso = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;

function validDate(y: number, m: number, d: number): boolean {
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

function addDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

const nightsBetween = (checkIn: string, checkOut: string) =>
  Math.round(
    (Date.parse(`${checkOut}T00:00:00Z`) - Date.parse(`${checkIn}T00:00:00Z`)) / 86_400_000,
  );

/** The next time a day and month come, from the hotel's today (this year or next), or the given
 * year. A day that passed recently stays in the past. */
function upcoming(today: string, month: number, day: number, year?: number): string | null {
  const thisYear = Number(today.slice(0, 4));
  if (year !== undefined)
    return year >= thisYear - 1 && year <= thisYear + 2 && validDate(year, month, day)
      ? iso(year, month, day)
      : null;
  for (const y of [thisYear, thisYear + 1]) {
    if (!validDate(y, month, day)) continue;
    const date = iso(y, month, day);
    if (date >= today || nightsBetween(date, today) <= RECENT_PAST_DAYS) return date;
  }
  return null;
}

/** A stay from its two ends; the end's year follows the start (28 Dec to 2 Jan crosses the year). */
function stayOf(checkIn: string | null, endMonth: number, endDay: number, endYear?: number) {
  if (!checkIn) return null;
  let year = endYear ?? Number(checkIn.slice(0, 4));
  if (endYear === undefined && !validDate(year, endMonth, endDay)) return null;
  let checkOut = iso(year, endMonth, endDay);
  if (endYear === undefined && checkOut <= checkIn) {
    year += 1;
    if (!validDate(year, endMonth, endDay)) return null;
    checkOut = iso(year, endMonth, endDay);
  }
  if (!validDate(year, endMonth, endDay)) return null;
  if (endYear !== undefined && Math.abs(endYear - Number(checkIn.slice(0, 4))) > 1) return null;
  const nights = nightsBetween(checkIn, checkOut);
  return nights >= 1 && nights <= MAX_NIGHTS ? { checkIn, checkOut } : null;
}

type Found = { stay: ParsedStay; at: number; end: number };

/** Every stay the text names, with where it stands, so overlapping patterns count once. */
function findStays(text: string, today: string): Found[] {
  const found: Found[] = [];
  const add = (stay: ParsedStay | null, match: RegExpExecArray) => {
    if (stay) found.push({ stay, at: match.index, end: match.index + match[0].length });
  };
  const month = (word: string) => MONTHS[word.toLowerCase()]!;
  const year = (word: string | undefined) => (word ? Number(word) : undefined);
  let m: RegExpExecArray | null;

  // 12 to 15 December, 12th-15th of Dec 2026
  const dayDayMonth = new RegExp(`\\b${DAY}${TO}${DAY}\\s+(?:of\\s+)?${MONTH}${YEAR}\\b`, "gi");
  while ((m = dayDayMonth.exec(text))) {
    const mo = month(m[3]!);
    add(stayOf(upcoming(today, mo, Number(m[1]), year(m[4])), mo, Number(m[2]), year(m[4])), m);
  }
  // December 12-15, Dec 12th to 15th
  const monthDayDay = new RegExp(`\\b${MONTH}\\s+${DAY}${TO}${DAY}${YEAR}\\b`, "gi");
  while ((m = monthDayDay.exec(text))) {
    const mo = month(m[1]!);
    add(stayOf(upcoming(today, mo, Number(m[2]), year(m[4])), mo, Number(m[3]), year(m[4])), m);
  }
  // 28 December to 2 January
  const dayMonthDayMonth = new RegExp(
    `\\b${DAY}\\s+(?:of\\s+)?${MONTH}${TO}${DAY}\\s+(?:of\\s+)?${MONTH}${YEAR}\\b`,
    "gi",
  );
  while ((m = dayMonthDayMonth.exec(text))) {
    // "28 Dec to 2 Jan 2027": the year is the end's; the start is the year before.
    const y = year(m[5]);
    const startYear = y !== undefined && month(m[2]!) > month(m[4]!) ? y - 1 : y;
    add(
      stayOf(upcoming(today, month(m[2]!), Number(m[1]), startYear), month(m[4]!), Number(m[3]), y),
      m,
    );
  }
  // Dec 28 to Jan 2
  const monthDayMonthDay = new RegExp(
    `\\b${MONTH}\\s+${DAY}${TO}${MONTH}\\s+${DAY}${YEAR}\\b`,
    "gi",
  );
  while ((m = monthDayMonthDay.exec(text))) {
    const y = year(m[5]);
    const startYear = y !== undefined && month(m[1]!) > month(m[3]!) ? y - 1 : y;
    add(
      stayOf(upcoming(today, month(m[1]!), Number(m[2]), startYear), month(m[3]!), Number(m[4]), y),
      m,
    );
  }
  // 2026-12-12 to 2026-12-15
  const isoRange =
    /\b(\d{4})-(\d{2})-(\d{2})\s*(?:-|–|to|till|until)\s*(\d{4})-(\d{2})-(\d{2})\b/gi;
  while ((m = isoRange.exec(text))) {
    const [y1, m1, d1, y2, m2, d2] = m.slice(1).map(Number) as number[];
    const checkIn = validDate(y1!, m1!, d1!) ? iso(y1!, m1!, d1!) : null;
    add(stayOf(checkIn, m2!, d2!, y2), m);
  }
  // 12/12 - 15/12, 12/12/2026, or with dots only as dates are written (12.12.-15.12.2026), never
  // a time or an amount ("9.15 - 10.15", "1.5 - 2.5 million"). Day first; one that also reads as
  // month first is unclear. A year on either end counts for both.
  const slash = "(\\d{1,2})/(\\d{1,2})(?:/(20\\d{2}))?";
  const dot = "(\\d{1,2})\\.(\\d{1,2})\\.(20\\d{2})?";
  const numeric = new RegExp(
    `(?<!\\d|\\d[.,/])(?:${slash}${TO}${slash}|${dot}${TO}${dot})(?![\\d/]|[.,]\\d)`,
    "gi",
  );
  while ((m = numeric.exec(text))) {
    const parts = (m[1] !== undefined ? m.slice(1, 7) : m.slice(7, 13)).map((v) =>
      v === undefined ? undefined : Number(v),
    );
    const [a, b, y1, c, d, y2] = parts;
    // A year on one end only: the other end's is the same, or one off over New Year.
    const read = (startMonth: number, startDay: number, endMonth: number, endDay: number) => {
      const turn = startMonth > endMonth ? 1 : 0;
      const startYear = y1 ?? (y2 !== undefined ? y2 - turn : undefined);
      const endYear = y2 ?? (y1 !== undefined ? y1 + turn : undefined);
      return stayOf(upcoming(today, startMonth, startDay, startYear), endMonth, endDay, endYear);
    };
    const dayFirst = read(b!, a!, d!, c!);
    const monthFirst = read(a!, b!, c!, d!);
    if (dayFirst && monthFirst && JSON.stringify(dayFirst) !== JSON.stringify(monthFirst)) {
      found.push({
        stay: { checkIn: "unclear", checkOut: "unclear" },
        at: m.index,
        end: m.index + m[0].length,
      });
      continue;
    }
    add(dayFirst ?? monthFirst, m);
  }
  // a week in March, 3 nights in April. "late January" names no arrival the search can use: ask.
  const inMonth = new RegExp(
    `\\b(?:(a|one|two|1|2)\\s+weeks?|${COUNT}\\s+nights?)\\s+in\\s+(early\\s+|mid\\s+|middle\\s+of\\s+|late\\s+|end\\s+of\\s+)?${MONTH}${YEAR}\\b`,
    "gi",
  );
  while ((m = inMonth.exec(text))) {
    if (m[3]) {
      found.push({
        stay: { checkIn: "unclear", checkOut: "unclear" },
        at: m.index,
        end: m.index + m[0].length,
      });
      continue;
    }
    const nights = m[1] ? count(m[1].toLowerCase()) * 7 : count(m[2]!.toLowerCase());
    const mo = month(m[4]!);
    let y = year(m[5]) ?? Number(today.slice(0, 4));
    if (!year(m[5]) && iso(y, mo, 1) < today.slice(0, 7) + "-01") y += 1;
    if (nights >= 1 && nights <= MAX_NIGHTS) add({ month: `${y}-${pad(mo)}`, nights }, m);
  }
  return found;
}

/** A start date without an end: "from 12 December", "arriving Dec 12", "on the 12th of December". */
function findStart(text: string, today: string): string[] {
  const starts: string[] = [];
  let m: RegExpExecArray | null;
  const dayMonth = new RegExp(
    `\\b(?:from|arriving|arrive|arrival|check-?in)\\s+(?:on\\s+)?(?:the\\s+)?${DAY}\\s+(?:of\\s+)?${MONTH}${YEAR}\\b`,
    "gi",
  );
  while ((m = dayMonth.exec(text))) {
    const start = upcoming(
      today,
      MONTHS[m[2]!.toLowerCase()]!,
      Number(m[1]),
      m[3] ? Number(m[3]) : undefined,
    );
    if (start) starts.push(start);
  }
  const monthDay = new RegExp(
    `\\b(?:from|arriving|arrive|arrival|check-?in)\\s+(?:on\\s+)?${MONTH}\\s+${DAY}${YEAR}\\b`,
    "gi",
  );
  while ((m = monthDay.exec(text))) {
    const start = upcoming(
      today,
      MONTHS[m[1]!.toLowerCase()]!,
      Number(m[2]),
      m[3] ? Number(m[3]) : undefined,
    );
    if (start) starts.push(start);
  }
  return [...new Set(starts)];
}

function findNights(text: string): number[] {
  const nights: number[] = [];
  let m: RegExpExecArray | null;
  const n = new RegExp(`\\b(?:for\\s+)?${COUNT}\\s+nights?\\b(?!\\s+in\\b)`, "gi");
  while ((m = n.exec(text))) nights.push(count(m[1]!.toLowerCase()));
  const w = /\b(?:for\s+)?(a|one|two|1|2)\s+weeks?\b(?!\s+in\b)/gi;
  while ((m = w.exec(text))) nights.push(count(m[1]!.toLowerCase()) * 7);
  return [...new Set(nights)].filter((value) => value >= 1 && value <= MAX_NIGHTS);
}

// Counts after "for", "we are", "family of" are numbers only: "for a couple" and "a room" are no count.
const NUMBER = `(\\d{1,2}|${Object.keys(NUMBERS)
  .filter((word) => word !== "a" && word !== "an")
  .join("|")})`;
// What follows a number that makes it no guest count: nights, rooms, a date, a time.
const NOT_GUESTS = `(?!\\s*(?:nights?|weeks?|days?|rooms?|villas?|apartments?|units?|suites?|bedrooms?|beds?|houses?|adults?|grown|kids?|child|children|toddlers?|bab|infants?|people|persons?|guests?|pax|am\\b|pm\\b|h\\b|hrs?\\b|o'?clock|to\\b|till\\b|until\\b|and\\s+\\d|months?|years?|more|cars?|bikes?|scooters?|dinners?|breakfasts?|lunch|meals?|tables?|[-–.:/]\\s*\\d|st\\b|nd\\b|rd\\b|th\\b|of\\b|${MONTH}))`;
// One age: not the start of a date or a range ("12-15 Dec", "12 to 15", "12th").
const AGE = `\\d{1,2}(?!\\d|\\s*[-–./:]\\s*\\d|\\s+to\\s+\\d|(?:st|nd|rd|th)\\b|\\s+(?:of\\s+)?${MONTH}|\\s*(?:adults?|grown|people|persons?|guests?|pax|nights?|weeks?|days?|rooms?|kids?|child|children)\\b)`;
const AGES = `(${AGE}(?:\\s*(?:,|and|&)\\s*${AGE})*)`;

function findGuests(text: string) {
  const all = (pattern: RegExp) => {
    const values = new Set<number>();
    let m: RegExpExecArray | null;
    while ((m = pattern.exec(text))) values.add(count(m[1]!.toLowerCase()));
    return [...values].filter((value) => Number.isInteger(value));
  };
  const adults = all(new RegExp(`\\b${COUNT}\\s+(?:adults?|grown-?ups?)\\b`, "gi"));
  // Everyone together: named ("4 people", "a family of 5"), or loose ("for 4", "we are 3"): a
  // loose count only where nothing follows that makes it something else ("for 2 cars").
  const named = [
    ...all(new RegExp(`\\b${NUMBER}\\s+(?:people|persons?|guests?|pax)\\b`, "gi")),
    ...all(new RegExp(`\\b(?:party|group|family)\\s+of\\s+${NUMBER}\\b${NOT_GUESTS}`, "gi")),
  ];
  const loose = [
    ...all(new RegExp(`\\b(?:we\\s+are|we're)\\s+${NUMBER}\\b${NOT_GUESTS}`, "gi")),
    ...all(
      new RegExp(
        `\\bfor\\s+${NUMBER}(?=\\s*(?:[?!.,;]|$)|\\s+(?:of\\s+us|from|on|in|between)\\b)`,
        "gi",
      ),
    ),
  ];
  const couple =
    /\b(?:a\s+couple(?!\s+of)|the\s+two\s+of\s+us|my\s+(?:wife|husband|partner|girlfriend|boyfriend)\s+and\s+(?:i|me)|me\s+and\s+my\s+(?:wife|husband|partner|girlfriend|boyfriend))\b/i.test(
      text,
    );
  const children = all(
    new RegExp(
      `\\b${COUNT}\\s+(?:kids?|child|children|toddlers?|babies|baby|infants?)\\b(?![-\\s]*(?:club|friendly|menu|cots?|beds?|pool|area|corner|seats?|chairs?|rooms?|meals?))`,
      "gi",
    ),
  );
  // Ages: "aged 5 and 8", "ages 5, 8", "5 and 8 years old", "a 5yo", "child of 5".
  // By where each age stands, so an age two patterns find ("aged 5 years old") counts once.
  const ages = new Map<number, number>();
  const collect = (pattern: RegExp, into = ages) => {
    let m: RegExpExecArray | null;
    while ((m = pattern.exec(text))) {
      const at = m.index + m[0].indexOf(m[1]!);
      for (const age of m[1]!.matchAll(/\d{1,2}/g)) into.set(at + age.index, Number(age[0]));
    }
  };
  collect(new RegExp(`\\b(?:aged?|ages)\\s+${AGES}`, "gi"));
  collect(new RegExp(`\\b${AGES}[\\s-]*(?:years?[\\s-]*old|y\\/?o|yrs?)\\b`, "gi"));
  collect(new RegExp(`\\b(?:child|kid|son|daughter)\\s+(?:of|is)\\s+(${AGE})`, "gi"));
  // "They are 5 and 8": an answer to "How old are the children?" only, never a count.
  const answers = new Map(ages);
  collect(new RegExp(`\\b(?:they|kids|children|sons|daughters)\\s+are\\s+${AGES}`, "gi"), answers);
  const list = (found: Map<number, number>) =>
    [...found.entries()]
      .sort(([a], [b]) => a - b)
      .map(([, age]) => age)
      .filter((age) => age <= 17);
  return {
    adults: couple && adults.length === 0 ? [2] : adults,
    total: [...new Set([...named, ...loose])],
    named: named.length > 0 || adults.length > 0 || couple || children.length > 0,
    children,
    ages: list(ages),
    answers: list(answers),
  };
}

const INTENT =
  /\b(free|availab|vacanc|book|reserv|price|prices|cost|rate|rates|how\s+much|stay|room|rooms|villa|villas|night|nights|check-?in|check-?out)/i;
// VAY-2692: clear signs that a first message without dates or guests comes from a guest who has
// booked or is staying (design page "Concierge first messages", decision 301). Such a chat goes to the
// team, with the holding line and the hotel's alert, unless the message also asks for a free room, a
// price or a booking. Narrow on purpose: a missed sign still gets the Inbox's "Check guest" mark.
// A booking exists. It counts even when the message names dates or guests ("can I move my reservation
// from 5 to 12 February?").
const BOOKED = [
  String.raw`(?<!\b(?:make|making|do|doing|place|placing)\s+)\b(?:my|our|existing|current)\s+(?:\w+\s+)?(?:bookings?|reservations?)\b(?!\s+(?:at|elsewhere|request|with\s+another)\b)`,
  String.raw`\b(?:i|we|(?:my|our)\s+(?:husband|wife|partner|boyfriend|girlfriend|friends?|mom|mum|mother|dad|father|parents|sister|brother|son|daughter|company|agent))(?:'ve|\s+have|\s+has|\s+had)?\s+(?:already\s+|just\s+)?(?:booked|reserved)\b(?!\s+(?:(?:my|our|the|some|a|an|another)\s+)?(?:flights?|tickets?|holidays?|trip|vacation|honeymoon|wedding|car|time\s+off|nothing|hotel|place|other|different)\b)`,
  String.raw`(?<!\b(?:can|could|may|shall|should|if)\s+)\b(?:i|we)(?:'ve)?\s+(?:(?:already|just)\s+)?(?:have|had|got|made)\s+(?:already\s+)?(?:a|the)\s+(?:[\w.]+\s+)?(?:booking|reservation)\b(?!\s+(?:at|elsewhere|request|with\s+another)\b)`,
  String.raw`(?<!\ban?\s+)\b(?:booking|reservation)\s+(?:number|no|id|code|reference|confirmation|details)\b`,
  String.raw`\b(?:cancel|change|move|modify|reschedule)\s+(?:the|a)\s+(?:booking|reservation)\b`,
  String.raw`\bbooked\s+(?:on|via|through|with)\s+(?:airbnb|booking\.com|agoda|expedia|traveloka|trip\.com)\b|\b(?:airbnb|booking\.com|agoda|expedia|traveloka|trip\.com)\s+(?:booking|reservation)\b`,
].join("|");
const BOOKED_SIGN = new RegExp(BOOKED, "i");
// The booking was for an earlier stay: new dates next to it are a request.
const EARLIER =
  /\b(?:last\s+(?:year|time|summer|winter|spring|autumn|stay|visit|trip|booking)|years?\s+ago|a\s+while\s+(?:ago|back)|previously|stayed|booked\s+(?:\w+\s+){0,4}before(?=\W*$|\s*[.,!?]|\s+(?:and|but)\b)|cancell?ed|had\s+(?:booked|(?:a|the)\s+(?:booking|reservation)))\b/i;
// The guest wants to come again: always a request.
const AGAIN =
  /\b(?:(?<!\bhop(?:e|ing)\s+)to|(?:can|could|may)\s+(?:i|we))\s+(?:return|(?:come|be)\s+back|(?:come|stay|book|be)\s+(?:[\w']+\s+){0,3}again)\b(?!\s+(?:to\s+(?:get|pick|collect|take|find)|late|at\s+(?:night|midnight)|in\s+the\s+(?:morning|evening|afternoon)))/i;
// Dates the reader names no stay from ("from the 10th to the 14th", "in June", "next weekend").
const LOOSE_DATES = new RegExp(
  String.raw`\b(?:(?:from|to|until|till)\s+(?:the\s+)?\d{1,2}(?:st|nd|rd|th)|(?:in|for|next|this|over|at|during|around|of)\s+(?:(?:early|mid|late|next|this|the)\s+)?(?:weekend|week|month|summer|winter|spring|autumn|season|easter|christmas|xmas|new\s+year|${MONTH})|\d{1,2}(?:st|nd|rd|th)?\s+(?:of\s+)?${MONTH}|${MONTH}\s+\d{1,2}(?:st|nd|rd|th)?|(?:mon|tues|wednes|thurs|fri|satur|sun)day\s+(?:to|until|till)\s+\w+day|(?:from|starting)\s+(?:tomorrow|today|tonight|\w+day)|\d{1,2}/\d{1,2})\b`,
  "i",
);
const CLEAR_SIGN = new RegExp(
  [
    BOOKED,
    // Staying now.
    String.raw`\b(?:we'?re|we\s+are|i'?m|i\s+am)\s+(?:now\s+)?(?:at|in)\s+(?:the|your)\s+(?:villa|hotel|reception|lobby|room|resort|property|gate|entrance)\b(?!\s+next\s+door)`,
    String.raw`\b(?:we|i)(?:'ve|\s+have)?\s+(?:just\s+)?arrived\b(?!\s+(?:early\s+)?in\s+(?!the\b|your\b|our\b))`,
    String.raw`\b(?:our|my)\s+(?:room|villa|bungalow|suite|apartment|cottage|cabin)\b`,
    String.raw`\b(?:room|villa|bungalow|suite)\s+(?:no\.?\s*|number\s+)?\d{1,4}\b(?!\s*(?:-|–|to)\s*\d)`,
    String.raw`\b(?:the|a|our|my)\s+(?:room\s+|villa\s+|door\s+)?keys?\b`,
    String.raw`\bwi-?fi\s+(?:password|code)\b`,
    String.raw`\b(?:what\s+time\s+is\s+)?check-?\s?out\s+time\b|\bwhat\s+time\s+is\s+check-?\s?out\b`,
    String.raw`\b(?:late\s+check-?\s?out|early\s+check-?\s?in)\b`,
    // Something wrong.
    String.raw`(?<!\b(?:website|site|link|page|calendar|form)\b[^.,!?]{0,30})\b(?:(?:not|isn'?t|doesn'?t|don'?t|aren'?t|stopped)\s+work(?:ing|s)?|broken)\b|\bno\s+hot\s+water\b`,
    String.raw`\b(?:left|forgot|lost)\s+(?:my|our|a|the)\s+[\w' -]{1,30}?\s+(?:in|at)\s+(?:the|our|my)\s+(?:room|villa)\b`,
    // After the stay.
    String.raw`\b(?:thank\s+you|thanks)\s+(?:so\s+much\s+)?for\s+(?:our|the|a)\s+(?:lovely\s+|wonderful\s+|great\s+|amazing\s+)?stay\b`,
    String.raw`\b(?:loved|enjoyed)\s+(?:our|the|my)\s+stay\b`,
  ].join("|"),
  "i",
);

// VAY-2692, the stricter check: does a message without dates or guests ask for a free room, a price
// or a booking? Concierge still answers what INTENT finds (a word list that sends real requests to
// the team costs bookings); when this check says no, the PMS Inbox asks the team to make sure it isn't
// a guest who is already staying. Measured on labelled first messages: it marks about 1 in 7 booking
// chats and 9 in 10 of the others Concierge answers.
const PLACE = String.raw`(?:rooms?|villas?|suites?|bungalows?|apartments?|cottages?|cabins?|huts?|lofts?|tents?|treehouses?|chalets?|studios?|houses?|units?|acc?omm?odations?|places?(?:\s+to\s+stay)?)\b(?!\s+(?:service|keys?|number|card|entrance|owners?|for\s+(?:\w+\s+)?(?:luggage|bags?|surfboards?|negotiation|improvement|sale))\b)`;
// Other things a guest asks the price or the times of, or books, and what others write about: the
// team's.
const OTHER_WORDS = String.raw`\b(?:breakfasts?|brunch|lunch(?:es)?|dinners?|meals?|food|menus?|restaurants?|tables?|bar|drinks?|minibar|wi-?fi|internet|password|parking|park|pools?|spa|massages?|gym|sauna|yoga|class(?:es)?|courses?|lessons?|surf\w*|div(?:e|es|ing)|tours?|(?:day|boat|snorkel\w*|island)\s+trips?|excursions?|boats?|ferry|flights?|bikes?|bicycles?|scooters?|motorbikes?|cars?|tax(?:i|is|es)|drivers?|transfers?|shuttles?|pick-?\s?ups?|airport|laundry|towels?|cots?|cribs?|sunbeds?|umbrellas?|keys?|luggage|bags?|cleaning|housekeeping|babysitters?|air\s?-?con\w*|beach(?:es)?|deposits?|refunds?|invoices?|bill|owe|tips?|paid|pay|charged|events?|weddings?|vouchers?|gifts?|exchange|room\s+service|late\s+check-?\s?out|early\s+check-?\s?in|jobs?|hiring|work|vacanc(?:y|ies)\s+(?:for|in)\s+(?:an?|the)\s+(?!room|villa)|owners?|manag(?:e|er)|followers|marketing|seo|websites?|agency|collab\w*|content|photograph\w*|shoot|invest\w*)\b`;
const OTHER = new RegExp(OTHER_WORDS, "i");
// With the usual misspellings ("availabilty", "avaliable").
const AVAILABLE = String.raw`(?:\b(?:free(?!\s+(?:of|to|day|time)\b)|avai\w*|avalia\w*|vacanc(?:y|ies)|vacant|(?:are|r)\s+(?:you|u)\s+(?:\w+\s+){0,2}(?:booked|full|sold)(?:\s+(?:out|up))?|(?:any|have|still|got)\s+(?:space|openings?|capacity|a\s+spot)|anything\s+(?:open|left|cheaper)|(?:have|got)\s+anything(?=\W*$|\s*[?!.,]|\s+(?:for|in)\b))\b|^\W*fully\s+booked\b)`;
const RATES = String.raw`\b(?:pricing|rates?(?!\s+(?:my|our|your|this|us|it|service)\b)|your\s+prices?|per\s+(?:night|nyt))\b`;
// "How much?", "how much is it", "how much for next weekend", not "how much is a coffee".
const PRICE = String.raw`(?:${RATES}|\bprices?\b|\bquote\b|\bhow\s+much\b(?=\W*$|\s*[?!.,/]|\s+(?:pls|please|u|it|you|would|(?:to|2)\s+(?:stay|book|rent)|(?:a|per|one|each)\s+night|in|for\s+(?:\d+\s+(?:nights?|weeks?)|a\s+(?:week|month|night|couple|family)|next|this|the\s+(?:week|month|night|summer|holidays?)|tonight|new|christmas|easter|${MONTH}))|\s+(?:is|are|does|do|for|would)\s+(?:it|this|that|one|you|u|they|a\s+night|to\s+stay)\b)|\bcosts?\b(?=\W*$|\s*[?!,]|\s+(?:(?:to|2)\s+(?:stay|book|rent)|per|a\s+night|for|in)\b))`;
// "book" as a verb ("my book" is none, "we'll book again" is a goodbye), or a booking or
// reservation the guest wants to make. Booking something else needs its own name ("a table").
const BOOK_VERB = String.raw`(?:(?<!(?:\b(?:a|the|my|our|your|his|her|this|that|what|nice|will|would|definitely)|'ll)\s+)\bbook|(?<!\bnature\s+)\breserve)\b`;
const BOOK_STAY = String.raw`${BOOK_VERB}(?!\s+(?:(?:me|us|you)\s+)?(?:an?|the|some|one|two|\d)\s+(?!stay|nights?|weeks?|weekend|few|couple|vacation|holiday|trip|getaway|honeymoon|date))`;
const BOOK = String.raw`(?:${BOOK_STAY}|\b(?:make|making|do|take|accept|place|want|need|like|with|request)\s+(?:an?\s+(?:new\s+)?|my\s+|our\s+)?(?:booking|reservation)s?\b|\b(?:interested\s+in|thinking\s+(?:of|about))\s+booking\b|(?:^\W*(?:(?:hi|hello|hey|hiya)(?:\s+there)?\W+)?|\b(?:room|villa)\s+)(?:a\s+)?(?:booking|reservation)\b(?!\.com\b|\s+(?:under|for\s+(?:mr|mrs|ms)\b|made|confirm\w*|number|no|id|code|\w*\d)))`;
// "I'd like to stay with you", "can we stay at your place", not "stay longer" or "our stay".
const STAY = String.raw`\b(?:(?:want(?:ing)?|like|love|need|hop(?:e|ing)|plan(?:ning)?|look(?:ing)?|possible|how)\s+to\s+(?:come\s+(?:and\s+)?)?|wanna\s+(?:come\s+(?:and\s+)?)?|(?:can|could|may)\s+(?:i|we)\s+(?:come\s+(?:and\s+)?)?)stay\b(?!\s+(?:longer|later|until|till|another|one|but|ahead|anonymous|in\s+(?:touch|(?:the|our|my)\s)|a\s+(?:bit|little)|for\s+(?:another|one\s+more)))|\b(?:interested\s+in|thinking\s+(?:of|about)|about|enquir\w+\s+about)\s+(?:coming\s+to\s+stay|staying|a\s+stay)\b|\b(?:a\s+)?few\s+nights\b|\b(?:can|could)\s+you\s+(?:take|host|fit|accommodate)\s+(?:us|me|\d)\b(?!\s+to\b)`;
// The words between an ask and its room ("a big", "cheapest"): none that ends the ask ("a
// hairdryer in the room", "help with our villa"), and no other thing.
const WORDS = String.raw`(?:(?!${OTHER_WORDS}|\b(?:in|at|to|of|on|for|with|about|near|behind|my|our|me|us|we|anyone|someone|problem|different|another|other)\b)[\w'-]+\s+){0,3}`;
const COUNTED = String.raw`(?:(?:an?|any|some|one|two|\d)\s+)?`;
// An ask about the room itself counts even when the message also names something else ("a villa
// with a pool"). Who looks for "the villa" or "your villa" is on the way there.
const ROOM_ASK = new RegExp(
  [
    String.raw`(?:\b(?:do\s+(?:you|u|ya)(?:\s+guys)?\s+(?:still\s+)?(?:have|got)|(?:have\s+)?(?:you|u)\s+got|(?:is|are)\s+there|any|need|want|(?:would|'d)\s+like|(?:can|could|may)\s+(?:i|we|you)\s+(?:have|get|hold)|rent)|${BOOK_VERB})\s+(?:(?:the|your|me|us)\s+)?${COUNTED}${WORDS}${PLACE}`,
    String.raw`\b(?:(?:look|search|hunt|seek|request)\w*(?:\s+(?:for|4))?|on\s+the\s+lookout\s+for|interested\s+in|i'm\s+after)\s+(?!the\b|your\b)${COUNTED}(?!the\b|your\b)${WORDS}${PLACE}`,
    String.raw`\b(?:how\s+much\s+(?:is|are|for|does|do|would)|what'?s|(?:prices?|rates?|cost|quote)\s+(?:of|for|is|are)|price\s+list\s+for)\s+(?:(?:an?|the|your|one)\s+)?${WORDS}${PLACE}(?!\s+(?:like|address))`,
    String.raw`\b(?:how\s+much|prices?|rates?|cost)\s+(?:(?:is|are|for|it|the|a|one|does|do|you)\s+){0,3}(?:per\s+)?night\b`,
    String.raw`\b${PLACE}\s+${WORDS}${AVAILABLE}`,
    String.raw`${AVAILABLE}\s+${PLACE}`,
    String.raw`\bis\s+(?:it|the\s+(?:whole\s+)?${PLACE})\s+(?:already\s+)?(?:booked|taken|full)\b`,
    String.raw`^\W*(?:an?|one|two|\d)\s+${PLACE}\s+(?:please|pls)\b`,
  ].join("|"),
  "i",
);
const ASK = new RegExp([AVAILABLE, PRICE, BOOK, STAY].join("|"), "i");
// An ask that stands on its own after a question about something else ("Is breakfast included? Any
// availability in March?"). Not "How much?" there: it can mean the something else.
const OWN_ASK = new RegExp([AVAILABLE, RATES, BOOK, STAY].join("|"), "i");
// "free" and "available" that aren't about a room: "free parking", "smoke-free", "feel free", "are
// you free for a call?", "is the manager available?".
const NOT_VACANT = new RegExp(
  [
    String.raw`\bfeel\s+free\b`,
    String.raw`\bfree\s+(?:and\s+)?(?=${OTHER_WORDS}|quote|audit|signals?|upgrade)`,
    String.raw`\w+-free\b|\b(?:for|gluten|sugar)\s+free\b`,
    String.raw`\b(?:free|avai\w*)\s+(?:for\s+(?:an?\s+)?(?:\w+\s+)?(?:call|chat|meeting|guests?)|on\s+spotify|to\s+buy)\b`,
    String.raw`\b(?:is|are)\s+(?:(?:the|this|that|these|your)\s+(?:(?!${PLACE}|week\w*|nights?|dates?)[a-z'-]+\s+){1,4}|(?:anyone|any\s+one|coffee|water)\s+(?:[a-z]+\s+){0,3})(?:free|avai\w*)\b`,
  ].join("|"),
  "gi",
);
// The guest has a booking already: the team's, unless another part of the message asks.
const HAS_BOOKING = new RegExp(
  `${BOOKED}|\\babout\\s+(?:a|the)\\s+(?:booking|reservation)\\b`,
  "i",
);

/** Asks for a free room, a price or a booking, without naming dates or guests. */
function asksToBook(text: string): boolean {
  // The ask stands early; a longer text only costs time.
  const asked = text.slice(0, 1000).replace(NOT_VACANT, " ");
  // "Do we get the key on arrival if we book?": not booked yet.
  if (/\bif\s+(?:i|we)\s+(?:book|reserve)\b/i.test(asked)) return true;
  const booked = HAS_BOOKING.test(asked);
  if (ROOM_ASK.test(asked) && !booked) return true;
  if (!booked && !OTHER.test(asked)) return ASK.test(asked);
  let other = booked;
  for (const part of asked.split(/(?:\.(?!com\b)|[,;:!?\n])+|\b(?:and|also|but)\b/i)) {
    if (OTHER.test(part) || HAS_BOOKING.test(part)) other = true;
    else if ((other ? OWN_ASK : ASK).test(part) || (booked && ROOM_ASK.test(part))) return true;
  }
  return false;
}

const YES =
  /^\s*(?:yes|yeah|yep|yup|sure|ok|okay|please\s+do|sounds\s+good|go\s+ahead|send\s+it|send\s+the\s+offer)(?:[\s,]+(?:please|send\s+it|send\s+the\s+offer|thanks|thank\s+you))*[\s.!]*[\p{Extended_Pictographic}\u{FE0F}\s]*$/iu;

// Who a guest may ask to talk to. No "you" (that's Concierge), no "our" ("talk to our kids") and
// no "hotel" (the guest is already writing to the hotel: "I want to talk to the hotel about…").
const WHO = String.raw`(?:(?:a|an|the|your|some|any|one\s+of\s+your)\s+)?(?:real\s+|actual\s+|live\s+)?(?:person|human(?:\s+being)?|someone|somebody|anyone|anybody|staff(?:\s+member)?|member\s+of\s+(?:staff|the\s+team|your\s+team)|team|manager|owner|host|receptionist|reception|front\s+desk|reservations?(?:\s+team)?|customer\s+(?:service|support)|support|employee|representative|operator|agent)`;
// Not an ask: "without having to speak to anyone", "no need to call me back", "don't call me",
// and the guest's own plans ("I'll talk to the team and come back to you", "let me talk to…").
const NOT_ASKED = String.raw`(?<!\b(?:without(?:\s+having\s+to)?|no\s+need\s+to|(?:don'?t|do\s+not|doesn'?t|does\s+not|not)\s+(?:need|have|want)\s+to|don'?t|do\s+not|never|i'?ll|i\s+will|we'?ll|we\s+will|let\s+(?:me|us)|let'?s)\s+)`;
// "I'm a real person", "we're not a bot": the guest about themselves.
const NOT_SELF = String.raw`(?<!\b(?:i'?m|i\s+am|we'?re|we\s+are)\s+(?:not\s+)?(?:a\s+)?)`;
// A guest asking for a person (the privacy page: "You can ask for a person at any time"). Narrow on
// purpose: "someone" or "person" counts only after talk, speak, chat, contact or "in touch with",
// so "a room for someone else" and "price per person" stay booking requests. A missed ask still
// reaches the team after Concierge's third question.
const PERSON = new RegExp(
  [
    // "Can I talk to someone?", "I'd like to speak directly with a real person", "chatting with the manager"
    String.raw`${NOT_ASKED}\b(?:talk(?:ing)?|speak(?:ing)?|chat(?:ting)?)\s+(?:(?:directly|personally)\s+)?(?:to|with)\s+${WHO}\b`,
    // "Is there anyone I can talk to?"
    String.raw`\b(?:someone|somebody|anyone|anybody)\s+(?:i|we)\s+(?:can|could)\s+(?:talk|speak|chat)\b`,
    // "Connect me with reception", "put me through to the manager", "How can I contact someone?",
    // "Could you put me in touch with the owner?"
    String.raw`\b(?:connect|put)\s+(?:me|us)\s+(?:through\s+)?(?:to|with)\s+${WHO}\b`,
    String.raw`${NOT_ASKED}\bcontact\s+${WHO}\b`,
    String.raw`\bin\s+touch\s+with\s+(?:me|us|${WHO})\b`,
    // "Is this a real person?", "a human please", "any human here?"
    String.raw`${NOT_SELF}\b(?:real|actual|live)\s+(?:person|humans?|agent)\b`,
    String.raw`${NOT_SELF}\b(?:a|any)\s+human\b(?!-)`,
    String.raw`^\s*(?:human|agent|operator|representative)(?:\s+(?:please|pls))?[\s.!?]*$`,
    String.raw`^\s*(?:a\s+)?(?:real\s+)?person\s+(?:please|pls)[\s.!?]*$`,
    // "Can someone call me?", "Could someone from the hotel contact me?", "Please call me back"
    // (not "You can call me Anna", nor "No need to call me back")
    String.raw`\b(?:can|could|would|will)\s+(?:you|someone|somebody|anyone|the\s+team|your\s+team|the\s+hotel)\s+(?:from\s+(?:the\s+)?(?:hotel|team|reception)\s+)?(?:please\s+)?(?:call|phone|ring|contact)\s+(?:me|us)\b`,
    String.raw`\b(?:please|pls)\s+(?:call|phone|ring|contact)\s+(?:me|us)\b`,
    String.raw`${NOT_ASKED}\bcall\s+(?:me|us)\s+(?:back|please|pls|asap)\b`,
    // "No bot please", "Not a bot please", "I don't want to talk to bots"
    String.raw`\bno\s+(?:bots?|robots?)\b`,
    String.raw`${NOT_SELF}\bnot\s+a\s+(?:bot|robot)\b`,
    String.raw`\b(?:don'?t|do\s+not)\s+want\s+(?:to\s+(?:talk|speak|chat)\s+(?:to|with)\s+)?(?:(?:a|the|this)\s+)?(?:bots?|robots?)\b`,
  ].join("|"),
  "i",
);

/** What a guest's message says about their stay; `today` is the hotel's (YYYY-MM-DD). */
export function parseGuestText(text: string, today: string): ParsedRequest {
  const clean = text.replace(/[\p{Cc}\p{Cf}]+/gu, " ").slice(0, 2000);
  const stays = findStays(clean, today);
  const distinct = [
    ...new Map(stays.map((found) => [JSON.stringify(found.stay), found.stay])).values(),
  ];
  let unclear =
    distinct.length > 1 || distinct.some((stay) => "checkIn" in stay && stay.checkIn === "unclear");
  const stay = !unclear && distinct.length === 1 ? distinct[0]! : null;

  const nightsFound = findNights(clean);
  const starts = findStart(clean, today);
  let nights = nightsFound.length === 1 ? nightsFound[0]! : null;
  if (nightsFound.length > 1) unclear = true;
  let checkIn = starts.length === 1 ? starts[0]! : null;
  if (starts.length > 1) unclear = true;
  // A stay named twice (dates and "3 nights") must agree.
  if (
    stay &&
    "checkIn" in stay &&
    nights !== null &&
    nightsBetween(stay.checkIn, stay.checkOut) !== nights
  )
    unclear = true;
  let built: ParsedStay | null = stay;
  if (!built && checkIn && nights !== null) {
    built = { checkIn, checkOut: addDays(checkIn, nights) };
    checkIn = null;
    nights = null;
  }

  const guests = findGuests(clean);
  let adults: number | null = null;
  if (guests.adults.length === 1) adults = guests.adults[0]!;
  else if (guests.adults.length > 1) unclear = true;
  let children: number | null = null;
  if (guests.children.length === 1) children = guests.children[0]!;
  else if (guests.children.length > 1) unclear = true;
  let total: number | null = null;
  if (guests.total.length === 1) total = guests.total[0]!;
  else if (guests.total.length > 1) unclear = true;
  // "a 5 year old" names a child even without the word.
  if (children === null && guests.ages.length > 0 && adults !== null) children = guests.ages.length;
  let childAges: number[] | null = null;
  if (children !== null && children > 0 && guests.ages.length > 0) {
    if (guests.ages.length === children) childAges = guests.ages;
    else unclear = true;
  }
  if (children === 0) childAges = [];
  if (
    (adults !== null && (adults < 1 || adults > MAX_GUESTS)) ||
    (total !== null && (total < 1 || total > MAX_GUESTS)) ||
    (children !== null && children > 10)
  ) {
    unclear = true;
    adults = null;
    total = null;
    children = null;
    childAges = null;
  }

  const plain = clean.replace(/[\u2018\u2019\u02BC\u00B4\u0060\uFF07]/g, "'");
  // Dates or guests the message names.
  const named =
    built !== null || stays.length > 0 || adults !== null || total !== null || children !== null;
  const pastNights =
    /\b(?:stayed|spent|loved|enjoyed|(?:been|we'?re|we\s+are|i'?m)\s+here)\b[^.,!?]*\bnights?\b/i.test(
      plain,
    );
  const pastYear = (plain.match(/\b20\d\d\b/g) ?? []).some((year) => year < today.slice(0, 4));
  // With dates or guests only a booking that exists is a clear sign, and not one of an earlier stay.
  const sign =
    named || unclear || (nightsFound.length > 0 && !pastNights) || LOOSE_DATES.test(plain)
      ? BOOKED_SIGN.test(plain) && !EARLIER.test(plain) && !pastYear
      : CLEAR_SIGN.test(plain);
  const parsed: ParsedRequest = {
    stay: unclear ? null : built,
    nights: unclear || built ? null : nights,
    checkIn: unclear || built ? null : checkIn,
    adults,
    total,
    children,
    childAges,
    ages: guests.answers,
    partyNamed: guests.named,
    // A clear sign counts only when the message asks for nothing to book ("I booked with you last
    // year, do you have a free villa?" is a request).
    bookingIntent:
      (named || INTENT.test(clean)) && !(sign && !AGAIN.test(plain) && !asksToBook(plain)),
    doubtful: false,
    yes: YES.test(clean),
    wantsPerson: PERSON.test(plain),
    unclear,
  };
  // The stricter check, as measured: an arrival day alone or past nights name no stay to book.
  const strict =
    named ||
    (starts.length > 0 &&
      (!/\b(?:arriv|check-?\s?in)/i.test(clean) ||
        /\b(?:check-?\s?out|leav\w*|depart\w*)\W+(?:on\s+)?(?:the\s+)?\d/i.test(clean))) ||
    (nightsFound.length > 0 && !pastNights) ||
    unclear ||
    asksToBook(plain);
  return { ...parsed, doubtful: parsed.bookingIntent && !strict };
}
