import { pricingCurrencyScale } from "@vayada/domain-pms";

import type { LiveStaySearch, LiveStaySearchResult } from "../domains/liveStaySearch.js";
import type { FirstMessageSort, SortFirstMessage } from "./aiSorting.js";
import type { OfferCard, QuickReply } from "./channel.js";
import type { ConciergeResponder, ConciergeTurn } from "./core.js";
import { OFFER_ROOMS_MAX, offerLink, type ConciergeOffers, type OfferRoom } from "./offers.js";
import { parseGuestText, type ParsedStay } from "./requestParser.js";
import type { ConciergeRequest, ConversationState } from "./store.js";

/**
 * VAY-2544, rules first (decision 274): Concierge reads the
 * guest's dates and guests with strict rules (requestParser), asks when it isn't sure (at most 3
 * questions), searches with the live stay search and sends an offer link. Every price, date and
 * room comes from the search. Only a chat's first message may go to an AI, to sort it (VAY-2695,
 * aiSorting.ts, off unless the hotel is listed); every reply stays the rules'.
 *
 * Texts: the approved boards (VAY-2531 chats 1–4) and the new lines A–F on the design page
 * https://app.paradev.com/page/concierge-offers-without-ai-gaaya6 (approved, decision 274).
 * English only, as every Concierge reply until it knows the guest's language (VAY-2542).
 */
export const RULES_TEXTS = {
  greeting: (hotel: string) => `Hi! I'm the automated booking assistant of ${hotel}.`,
  // Decision 248, live today: not a booking request.
  holding: "Thanks for your message! Our team will reply here in this chat as soon as they can.",
  askGuests: "How many guests will be staying?",
  // New lines, design page picks A, B, C, F.
  askDates: "Which dates would you like to stay? For example: 12 to 15 December.",
  askBoth: "Which dates would you like to stay, and how many guests will be staying?",
  askAges: "How old are the children? Their ages decide the price.",
  pastDates: "Those dates have passed. Which dates would you like to stay?",
  // Board chat 3, and the button under it (pick D).
  fullyBooked: (from: string, to: string, guests: string, nearFrom: string, nearTo: string) =>
    `Sorry, we're fully booked from ${from} to ${to}. The nearest free dates for ${guests} are ` +
    `${nearFrom} to ${nearTo}. Shall I send you an offer?`,
  sendOfferButton: "Yes, send the offer",
  // Board chat 4 for groups; pick E for every other handover.
  handoverGroup:
    "For groups and transfers, our team will help you personally. They'll reply here in this chat.",
  handover: "Our team will help you personally. They'll reply here in this chat.",
  cardButton: "View & book offer",
} as const;

export const SEND_OFFER_PAYLOAD = "concierge:send-offer";

/**
 * VAY-2692 (decision 301): the PMS Inbox's "Check guest" mark, on a chat Concierge asks for dates
 * although its first message may come from a guest who is already staying. It stays while Concierge
 * keeps asking without dates or guests, and goes once the guest names them or an offer is sent.
 */
export const CHECK_GUEST = "check_guest";

/**
 * What the Concierge page's guest preview (decision 257) shows: the reply to its sample message
 * ("Is the villa free from 12 to 15 Dec?"), board chat 1. Null without the hotel's name, as then
 * Concierge sends nothing.
 */
export function previewReply(hotelName: string | null): string | null {
  const name = hotelName?.trim();
  return name ? `${RULES_TEXTS.greeting(name)}\n${RULES_TEXTS.askGuests}` : null;
}

export const QUESTIONS_MAX = 3;

type Asked = "dates" | "guests" | "both" | "ages";
type Stay = { checkIn: string; checkOut: string };
type Party = { adults: number; childAges: number[] };

/** What Concierge knows of the guest's request so far, kept in the conversation. */
type RulesRequest = {
  stay?: ParsedStay;
  nights?: number;
  checkIn?: string;
  /** Adults as the guest named them, or everyone together until the children are known. */
  adults?: number;
  total?: number;
  children?: number;
  childAges?: number[];
  /** The question of the last turn ("offer": "Shall I send you an offer?"); one turn only. */
  asked?: Asked | "offer";
  /** The nearest free dates that question named; one turn only. */
  nearest?: Stay;
  /** The guest's own stay that was full (dates or nights in a month), kept with that question for
   * the handover's "Asked about" (VAY-2552); one turn only. */
  wanted?: ParsedStay;
  /** The stay and party of the last offer sent, so the same one is never sent again. */
  offered?: Stay & Party;
};

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const int = (v: unknown, max: number) =>
  typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= max ? v : undefined;
const record = (v: unknown) =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
const stayOf = (v: unknown): Stay | null => {
  const r = record(v);
  return r &&
    typeof r.checkIn === "string" &&
    DAY.test(r.checkIn) &&
    typeof r.checkOut === "string" &&
    DAY.test(r.checkOut)
    ? { checkIn: r.checkIn, checkOut: r.checkOut }
    : null;
};
const agesOf = (v: unknown) =>
  Array.isArray(v) && v.length <= 10 && v.every((age) => int(age, 17) !== undefined)
    ? (v as number[])
    : null;

/** Exact dates, or a number of nights in a month. */
function parsedStayOf(v: unknown): ParsedStay | null {
  const r = record(v);
  if (stayOf(r)) return stayOf(r);
  if (r && typeof r.month === "string" && /^\d{4}-\d{2}$/.test(r.month) && int(r.nights, 30))
    return { month: r.month, nights: r.nights as number };
  return null;
}

/** The stored request, read defensively: anything it doesn't recognise is dropped. */
function readRequest(value: ConciergeRequest | null): RulesRequest {
  const v = record(value) ?? {};
  const out: RulesRequest = {};
  const stay = parsedStayOf(v.stay);
  if (stay) out.stay = stay;
  if (int(v.nights, 30)) out.nights = v.nights as number;
  if (typeof v.checkIn === "string" && DAY.test(v.checkIn)) out.checkIn = v.checkIn;
  if (int(v.adults, 30)) out.adults = v.adults as number;
  if (int(v.total, 30)) out.total = v.total as number;
  if (int(v.children, 10) !== undefined) out.children = v.children as number;
  if (agesOf(v.childAges)) out.childAges = agesOf(v.childAges)!;
  if (["dates", "guests", "both", "ages", "offer"].includes(v.asked as string))
    out.asked = v.asked as RulesRequest["asked"];
  if (stayOf(v.nearest)) out.nearest = stayOf(v.nearest)!;
  const wanted = parsedStayOf(v.wanted);
  if (wanted) out.wanted = wanted;
  const offered = record(v.offered);
  if (stayOf(offered) && int(offered!.adults, 30) && agesOf(offered!.childAges))
    out.offered = {
      ...stayOf(offered)!,
      adults: offered!.adults as number,
      childAges: agesOf(offered!.childAges)!,
    };
  return out;
}

function addDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/**
 * Today's message on top of what Concierge knew. `changed`: the message named a stay or a party.
 * The last turn's question and its nearest dates count for this message only.
 */
function merge(prior: RulesRequest, text: string, today: string) {
  const parsed = parseGuestText(text, today);
  const next: RulesRequest = { ...prior };
  delete next.asked;
  delete next.nearest;
  delete next.wanted;
  let stayChanged = false;
  const known = next.stay && "checkIn" in next.stay ? next.stay : null;
  if (parsed.stay) {
    next.stay = parsed.stay;
    delete next.nights;
    delete next.checkIn;
    stayChanged = true;
  } else if (known && (parsed.nights !== null || parsed.checkIn !== null)) {
    // "4 nights" or "arriving 13 December" once the dates are known: the stay moves with it.
    const checkIn = parsed.checkIn ?? known.checkIn;
    const nights =
      parsed.nights ??
      Math.round((Date.parse(known.checkOut) - Date.parse(known.checkIn)) / 86_400_000);
    next.stay = { checkIn, checkOut: addDays(checkIn, nights) };
    stayChanged = true;
  } else {
    if (parsed.nights !== null) [next.nights, stayChanged] = [parsed.nights, true];
    if (parsed.checkIn !== null) [next.checkIn, stayChanged] = [parsed.checkIn, true];
    if (!next.stay && next.checkIn && next.nights) {
      next.stay = { checkIn: next.checkIn, checkOut: addDays(next.checkIn, next.nights) };
      delete next.nights;
      delete next.checkIn;
    }
  }
  let changed = stayChanged;
  if (parsed.adults !== null) {
    next.adults = parsed.adults;
    delete next.total;
    changed = true;
  } else if (parsed.total !== null) {
    next.total = parsed.total;
    delete next.adults;
    changed = true;
  }
  if (parsed.children !== null) {
    next.children = parsed.children;
    if (parsed.childAges === null) delete next.childAges;
    changed = true;
  }
  if (parsed.childAges !== null) [next.childAges, changed] = [parsed.childAges, true];
  // A bare answer to Concierge's own question: "4" to "How many guests…?", "5 and 8" to the ages.
  const bare = /^\s*\d{1,2}(?:\s*(?:,|and|&)\s*\d{1,2})*\s*[.!]?\s*$/i.test(text)
    ? (text.match(/\d{1,2}/g) ?? []).map(Number)
    : [];
  if (prior.asked === "ages" && next.children && next.childAges === undefined) {
    const ages = parsed.ages.length > 0 ? parsed.ages : bare;
    if (ages.length === next.children && ages.every((age) => age <= 17))
      [next.childAges, changed] = [ages, true];
  }
  if (
    (prior.asked === "guests" || prior.asked === "both") &&
    parsed.adults === null &&
    parsed.total === null &&
    bare.length === 1 &&
    bare[0]! >= 1 &&
    bare[0]! <= 30
  ) {
    next.total = bare[0];
    delete next.adults;
    changed = true;
  }
  return { next, parsed, changed, stayChanged };
}

/** The adults: as named, or everyone together less the children; null while unknown or wrong. */
function adultsOf(request: RulesRequest): number | null {
  const adults =
    request.adults ??
    (request.total !== undefined ? request.total - (request.children ?? 0) : null);
  return adults !== null && adults >= 1 ? adults : null;
}

function missing(request: RulesRequest): Asked | null {
  const dates = !request.stay;
  const guests = adultsOf(request) === null;
  if (dates && guests) return "both";
  if (dates) return "dates";
  if (guests) return "guests";
  if (request.children && (request.childAges?.length ?? 0) !== request.children) return "ages";
  return null;
}

// Dates and money the way the boards write them ("Sat 12 to Tue 15 Dec", "US$1,140").
const fmt = (day: string, options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", ...options }).format(
    new Date(`${day}T00:00:00Z`),
  );
const sameMonth = (a: string, b: string) => a.slice(0, 7) === b.slice(0, 7);
const weekdayRange = (from: string, to: string, month: "short" | "long") => [
  fmt(from, { weekday: "short", day: "numeric", ...(sameMonth(from, to) ? {} : { month }) }),
  fmt(to, { weekday: "short", day: "numeric", month }),
];
/** "12–15 Dec", "30 Dec–2 Jan". */
export const shortRange = (from: string, to: string) =>
  sameMonth(from, to)
    ? `${fmt(from, { day: "numeric" })}–${fmt(to, { day: "numeric", month: "short" })}`
    : `${fmt(from, { day: "numeric", month: "short" })}–${fmt(to, { day: "numeric", month: "short" })}`;

/** "US$1,140", "€1,140.50", "IDR 1,500,000": in the currency's decimals as vayada prices it. */
export function money(minor: string, currency: string): string {
  const digits = pricingCurrencyScale(currency) ?? 2;
  const value = Number(minor) / 10 ** digits;
  return new Intl.NumberFormat("en-GB", {
    style: "currency",
    currency,
    minimumFractionDigits: Number.isInteger(value) ? 0 : digits,
    maximumFractionDigits: digits,
  }).format(value);
}
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const partyText = (adults: number, children: number) =>
  [
    plural(adults, "adult", "adults"),
    ...(children ? [plural(children, "child", "children")] : []),
  ].join(", ");
/**
 * The offer's cards, one per room in order: "Villa Five · 12–15 Dec", "3 nights · 2 adults ·
 * US$1,140 total" (board chat 2). VAY-2550: reminder 2 sends them again with its own link, at the
 * total the offer page shows now; when that differs from the one first shown, the card says so as
 * the page does: "US$1,200 total (was US$1,140)". Instagram cuts a subtitle at 80 characters, so a
 * line too long for that leaves out the party rather than the old total.
 */
export function offerCards(
  stay: { checkIn: string; checkOut: string; adults: number; children: number; currency: string },
  rooms: readonly { name: string; totalMinor: string; wasMinor?: string | null }[],
  url: string,
): OfferCard[] {
  const nights = Math.round((Date.parse(stay.checkOut) - Date.parse(stay.checkIn)) / 86_400_000);
  const night = plural(nights, "night", "nights");
  const party = partyText(stay.adults, stay.children);
  return rooms.map((room) => {
    const total = `${money(room.totalMinor, stay.currency)} total`;
    const was =
      room.wasMinor && room.wasMinor !== room.totalMinor
        ? ` (was ${money(room.wasMinor, stay.currency)})`
        : "";
    const subtitle = `${night} · ${party} · ${total}${was}`;
    return {
      title: `${room.name} · ${shortRange(stay.checkIn, stay.checkOut)}`.slice(0, 80),
      subtitle: subtitle.length <= 80 ? subtitle : `${night} · ${total}${was}`,
      imageUrl: null,
      url,
      buttonLabel: RULES_TEXTS.cardButton,
    };
  });
}
/** "Anna" from "Anna Berger": a plain first word only, else no name. */
export const firstName = (name: string | null) => {
  const word = name?.trim().split(/\s+/)[0] ?? "";
  return /^\p{L}[\p{L}'-]{0,29}$/u.test(word) ? word : null;
};

type Picked = { room: OfferRoom; currency: string; freeCancellationUntil: string | null };

/** Up to 3 rooms that take the whole party, each at its cheapest priced rate, cheapest first, in
 * the first one's currency. */
function pickRooms(result: LiveStaySearchResult): Picked[] {
  const picked: (Picked & { total: number })[] = [];
  for (const room of result.rooms) {
    if (room.status !== "available") continue;
    const rates = room.rates.filter((rate) => rate.totalMinor !== null && rate.rateId);
    const rate = rates.sort((a, b) => Number(a.totalMinor) - Number(b.totalMinor))[0];
    if (!rate) continue;
    picked.push({
      room: {
        roomTypeId: room.roomTypeId,
        rateId: rate.rateId!,
        name: room.name,
        totalMinor: rate.totalMinor!,
      },
      currency: rate.currency,
      freeCancellationUntil: rate.freeCancellationUntil,
      total: Number(rate.totalMinor),
    });
  }
  picked.sort((a, b) => a.total - b.total);
  return picked.filter((entry) => entry.currency === picked[0]?.currency).slice(0, OFFER_ROOMS_MAX);
}

export type RulesResponderDeps = {
  hotelName(propertyId: string): Promise<string | null>;
  /** The hotel's today (YYYY-MM-DD in its time zone). */
  today(propertyId: string): Promise<string>;
  search(input: LiveStaySearch): Promise<LiveStaySearchResult>;
  offers: Pick<ConciergeOffers, "create">;
  /** The hotel's live booking page (https origin), where the offer page is; null without one. */
  bookingPage(propertyId: string): Promise<string | null>;
  /** The guest's name as the channel gave it, for "Good news, Anna". */
  guestName(conversationId: string): Promise<string | null>;
  /** VAY-2695: Claude sorts a chat's first message where the hotel has it on; else the rules do. */
  sortFirstMessage?: SortFirstMessage;
  now?: () => Date;
};

export function createRulesResponder(deps: RulesResponderDeps): ConciergeResponder {
  const now = deps.now ?? (() => new Date());
  return {
    async respond({ conversation, event }) {
      if (!["new", "asking", "offer_sent", "offer_opened"].includes(conversation.status))
        return null;
      const hotel = (await deps.hotelName(conversation.propertyId))?.trim();
      if (!hotel) return null;
      const first = conversation.status === "new";
      const afterOffer =
        conversation.status === "offer_sent" || conversation.status === "offer_opened";
      const say = (text: string) => (first ? `${RULES_TEXTS.greeting(hotel)}\n${text}` : text);
      const today = await deps.today(conversation.propertyId);
      const prior = readRequest(conversation.request);
      const text = event.kind === "guest_message" ? (event.text ?? "") : "";
      const { next, parsed, changed, stayChanged } = merge(prior, text, today);
      const tapped =
        (event.kind === "button_tap" && event.payload === SEND_OFFER_PAYLOAD) ||
        (event.kind === "guest_message" && event.quickReply === SEND_OFFER_PAYLOAD);
      // A yes counts only as the answer to "Shall I send you an offer?" of the last turn.
      const yes = prior.asked === "offer" && prior.nearest !== undefined && (tapped || parsed.yes);

      const turn = (
        message: string,
        update: Pick<ConversationState, "status" | "statusReason" | "questionsAsked"> & {
          request: RulesRequest;
        },
        quickReplies?: QuickReply[],
      ): ConciergeTurn => ({
        messages: [{ kind: "text", text: say(message), ...(quickReplies ? { quickReplies } : {}) }],
        update: { ...update, request: update.request as ConciergeRequest },
      });
      const handover = (message: string, reason: string, request: RulesRequest = next) =>
        turn(message, {
          status: "handed_over",
          statusReason: reason,
          questionsAsked: conversation.questionsAsked,
          request,
        });
      // What Concierge knew before this message, without the last turn's question.
      const before = (): RulesRequest => {
        const out = { ...prior };
        delete out.asked;
        delete out.nearest;
        delete out.wanted;
        return out;
      };
      // The "Check guest" mark: from a doubtful first message, until the guest names dates or guests.
      let doubtfulFirst = parsed.doubtful;
      const checkGuest = () =>
        (first ? doubtfulFirst : conversation.statusReason === CHECK_GUEST && !changed) &&
        !next.stay &&
        next.adults === undefined &&
        next.total === undefined;
      // At most 3 questions per chat (the table's limit too), then the team has it.
      const ask = (kind: Asked, message?: string, request: RulesRequest = next): ConciergeTurn =>
        conversation.questionsAsked >= QUESTIONS_MAX
          ? handover(
              RULES_TEXTS.handover,
              "unclear",
              // Right after "Shall I send you an offer?": the guest's full dates stay for the team.
              !request.stay && prior.asked === "offer" && prior.wanted
                ? { ...request, stay: prior.wanted }
                : request,
            )
          : turn(
              message ??
                {
                  dates: RULES_TEXTS.askDates,
                  guests: RULES_TEXTS.askGuests,
                  both: RULES_TEXTS.askBoth,
                  ages: RULES_TEXTS.askAges,
                }[kind],
              {
                status: "asking",
                statusReason: checkGuest() ? CHECK_GUEST : null,
                questionsAsked: conversation.questionsAsked + 1,
                request: { ...request, asked: kind },
              },
            );

      // The guest asked for a person (the privacy page's promise): the team has the chat at once,
      // with what the guest asked about (after an offer, what was offered; right after "Shall I
      // send you an offer?", the guest's own dates).
      if (parsed.wantsPerson)
        return handover(
          RULES_TEXTS.handover,
          "asked_for_person",
          afterOffer
            ? before()
            : prior.asked === "offer" && prior.wanted && !next.stay
              ? { ...next, stay: prior.wanted }
              : next,
        );
      if (first) {
        const rules: FirstMessageSort = !parsed.bookingIntent
          ? "team"
          : parsed.doubtful
            ? "check"
            : "answer";
        const sort = deps.sortFirstMessage
          ? await deps.sortFirstMessage({
              conversationId: conversation.id,
              propertyId: conversation.propertyId,
              text,
              rules,
              named: !!next.stay || next.adults !== undefined || next.total !== undefined,
            })
          : rules;
        // Not a booking request: the holding reply, and the team has the chat (decision 248).
        if (sort === "team") return handover(RULES_TEXTS.holding, "not_a_request");
        doubtfulFirst = sort === "check";
      }
      if (yes) next.stay = prior.nearest!;
      // "No thanks" to the nearest dates, or anything but a new stay or party after an offer
      // ("Thanks!", "Is breakfast included?"): the team answers, and the guest's offer stays.
      else if (prior.asked === "offer" && !changed)
        // The guest's own dates stay with the handover, for the team's "Asked about".
        return handover(RULES_TEXTS.handover, "declined_nearest", {
          ...next,
          ...(prior.wanted ? { stay: prior.wanted } : {}),
        });
      // After an offer only new dates or a party named in words ("3 adults", not "for 2?") is a new
      // request; anything else ("Thanks!", "Is breakfast included for 2?") the team answers.
      else if (afterOffer && !(stayChanged || (changed && parsed.partyNamed)))
        // What was offered stays the request: not a count the reply didn't take as a new party.
        return handover(RULES_TEXTS.handover, "after_offer", before());
      if (parsed.unclear) return ask(missing(next) ?? "dates");
      const need = missing(next);
      if (need) return ask(need);
      const stay = next.stay!;
      const withoutStay = () => {
        const rest = { ...next };
        delete rest.stay;
        return rest;
      };
      if ("checkIn" in stay && stay.checkIn < today)
        return ask("dates", RULES_TEXTS.pastDates, withoutStay());

      const adults = adultsOf(next)!;
      const childAges = next.childAges ?? [];
      const sameParty = (offered: RulesRequest["offered"], dates: Stay) =>
        offered !== undefined &&
        offered.checkIn === dates.checkIn &&
        offered.checkOut === dates.checkOut &&
        offered.adults === adults &&
        offered.childAges.join() === childAges.join();
      if ("checkIn" in stay && sameParty(next.offered, stay))
        return handover(RULES_TEXTS.handover, "after_offer");
      // Checked before the turn is claimed: without a booking page no offer link can be made. When
      // the page or the rooms can't be read, the team has the chat: no silence for the guest.
      let page: string | null;
      let result: LiveStaySearchResult;
      try {
        page = await deps.bookingPage(conversation.propertyId);
        if (!page) return handover(RULES_TEXTS.handover, "no_booking_page");
        result = await deps.search({
          propertyId: conversation.propertyId,
          stay,
          adults,
          childAges,
        });
      } catch {
        return handover(RULES_TEXTS.handover, "search_failed");
      }
      const bookingPage = page;
      if (result.status === "not_bookable" || result.status === "no_fit")
        return handover(RULES_TEXTS.handover, result.status);
      if (result.status === "past") return ask("dates", RULES_TEXTS.pastDates, withoutStay());
      const guests = partyText(adults, childAges.length);
      // Once a reply named "N adults", they are adults: children added later don't take from them.
      const shown = (request: RulesRequest): RulesRequest => {
        const out = { ...request, adults };
        delete out.total;
        return out;
      };
      // Only a group over several rooms fits: the team (board chat 4), as an offer can't be sent.
      const group =
        result.rooms.length > 0 && result.rooms.every((room) => room.status === "too_small");
      if (result.status === "unavailable") {
        if (group) return handover(RULES_TEXTS.handoverGroup, "group");
        if (!result.nearestFree) return handover(RULES_TEXTS.handover, "nothing_free");
        // The dates are full and there's no question left to offer the nearest free ones.
        if (conversation.questionsAsked >= QUESTIONS_MAX)
          return handover(RULES_TEXTS.handover, "full_no_questions_left");
        const from = sameMonth(result.checkIn, result.checkOut)
          ? fmt(result.checkIn, { day: "numeric" })
          : fmt(result.checkIn, { day: "numeric", month: "long" });
        const to = fmt(result.checkOut, { day: "numeric", month: "long" });
        const [nearFrom, nearTo] = weekdayRange(
          result.nearestFree.checkIn,
          result.nearestFree.checkOut,
          "long",
        );
        return turn(
          RULES_TEXTS.fullyBooked(from, to, guests, nearFrom!, nearTo!),
          {
            status: "asking",
            statusReason: null,
            questionsAsked: conversation.questionsAsked + 1,
            request: {
              ...shown(withoutStay()),
              asked: "offer",
              nearest: result.nearestFree,
              // As the guest asked: dates, or nights in a month.
              wanted: stay,
            },
          },
          [{ title: RULES_TEXTS.sendOfferButton, payload: SEND_OFFER_PAYLOAD }],
        );
      }
      const picked = pickRooms(result);
      if (picked.length === 0)
        return handover(
          result.split || group ? RULES_TEXTS.handoverGroup : RULES_TEXTS.handover,
          result.split || group ? "group" : "nothing_priced",
        );
      const dates = { checkIn: result.checkIn, checkOut: result.checkOut };
      if (sameParty(next.offered, dates)) return handover(RULES_TEXTS.handover, "after_offer");

      const best = picked[0]!;
      const currency = best.currency;
      const nights = result.nights;
      const [from, to] = weekdayRange(result.checkIn, result.checkOut, "short");
      const cards = (url: string) =>
        offerCards(
          { ...dates, adults, children: childAges.length, currency },
          picked.map((entry) => entry.room),
          url,
        );
      const offerText = (name: string | null) =>
        say(
          [
            `Good news${name ? `, ${name}` : ""}: ${best.room.name} is free from ${from} to ${to}.`,
            `${money(best.room.totalMinor, currency)} for ${plural(nights, "night", "nights")}.`,
            ...(best.freeCancellationUntil
              ? [
                  `Free cancellation until ${fmt(best.freeCancellationUntil, { weekday: "short", day: "numeric", month: "short" })}.`,
                ]
              : []),
          ].join("\n"),
        );
      return {
        // What the turn counts: one text and one offer.
        messages: [
          { kind: "text", text: offerText(null) },
          { kind: "offer_cards", cards: cards(bookingPage) },
        ],
        update: {
          status: "offer_sent",
          statusReason: null,
          questionsAsked: conversation.questionsAsked,
          request: {
            ...shown(next),
            stay: dates,
            offered: { ...dates, adults, childAges },
          } satisfies RulesRequest as ConciergeRequest,
        },
        // Created only now that the turn is claimed, so an offer never replaces the guest's for nothing.
        async prepare() {
          const created = await deps.offers.create(
            {
              conversationId: conversation.id,
              ...dates,
              adults,
              childAges,
              currency,
              rooms: picked.map((entry) => entry.room),
              perk: null,
            },
            now(),
          );
          if (!created) return null;
          const url = offerLink(bookingPage, created.token);
          return [
            { kind: "text", text: offerText(firstName(await deps.guestName(conversation.id))) },
            { kind: "offer_cards", cards: cards(url) },
          ];
        },
      };
    },
  };
}
