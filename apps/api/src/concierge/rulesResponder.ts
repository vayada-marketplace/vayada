import { pricingCurrencyScale } from "@vayada/domain-pms";

import type { LiveStaySearch, LiveStaySearchResult } from "../domains/liveStaySearch.js";
import type { OfferCard, QuickReply } from "./channel.js";
import type { ConciergeResponder, ConciergeTurn } from "./core.js";
import { OFFER_ROOMS_MAX, type ConciergeOffers, type OfferRoom } from "./offers.js";
import { parseGuestText, type ParsedStay } from "./requestParser.js";
import type { ConciergeRequest, ConversationState } from "./store.js";

/**
 * VAY-2544, rules first (coordinator 2026-12-09; Flamur's A/B/C pick pending): Concierge reads the
 * guest's dates and guests with strict rules (requestParser), asks when it isn't sure (at most 3
 * questions), searches with the live stay search and sends an offer link. No AI and no guest text
 * to any provider: every price, date and room comes from the search.
 *
 * Texts: the approved boards (VAY-2531 chats 1–4) and the new lines A–F on the design page
 * https://app.paradev.com/page/concierge-offers-without-ai-gaaya6 (waiting for Flamur's yes).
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

/** What Concierge knows of the guest's request so far, kept in the conversation. */
type RulesRequest = {
  stay?: ParsedStay;
  nights?: number;
  checkIn?: string;
  adults?: number;
  children?: number;
  childAges?: number[];
  asked?: Asked;
  /** The nearest free dates Concierge asked about ("Shall I send you an offer?"). */
  nearest?: { checkIn: string; checkOut: string };
};

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const int = (v: unknown, max: number) =>
  typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= max ? v : undefined;

/** The stored request, read defensively: anything it doesn't recognise is dropped. */
function readRequest(value: ConciergeRequest | null): RulesRequest {
  const v = (value ?? {}) as Record<string, unknown>;
  const out: RulesRequest = {};
  const stay = v["stay"] as Record<string, unknown> | undefined;
  if (
    stay &&
    typeof stay.checkIn === "string" &&
    DAY.test(stay.checkIn) &&
    typeof stay.checkOut === "string" &&
    DAY.test(stay.checkOut)
  )
    out.stay = { checkIn: stay.checkIn, checkOut: stay.checkOut };
  else if (
    stay &&
    typeof stay.month === "string" &&
    /^\d{4}-\d{2}$/.test(stay.month) &&
    int(stay.nights, 30)
  )
    out.stay = { month: stay.month, nights: stay.nights as number };
  const nearest = v["nearest"] as Record<string, unknown> | undefined;
  if (
    nearest &&
    typeof nearest.checkIn === "string" &&
    DAY.test(nearest.checkIn) &&
    typeof nearest.checkOut === "string" &&
    DAY.test(nearest.checkOut)
  )
    out.nearest = { checkIn: nearest.checkIn, checkOut: nearest.checkOut };
  if (int(v["nights"], 30)) out.nights = v["nights"] as number;
  if (typeof v["checkIn"] === "string" && DAY.test(v["checkIn"])) out.checkIn = v["checkIn"];
  if (int(v["adults"], 30)) out.adults = v["adults"] as number;
  if (int(v["children"], 10) !== undefined) out.children = v["children"] as number;
  const ages = v["childAges"];
  if (Array.isArray(ages) && ages.every((age) => int(age, 17) !== undefined))
    out.childAges = ages as number[];
  if (["dates", "guests", "both", "ages"].includes(v["asked"] as string))
    out.asked = v["asked"] as Asked;
  return out;
}

function addDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** Today's message on top of what Concierge knew; a bare answer to its own question counts. */
function merge(prior: RulesRequest, text: string, today: string) {
  const parsed = parseGuestText(text, today);
  const next: RulesRequest = { ...prior };
  if (parsed.stay) {
    next.stay = parsed.stay;
    delete next.nights;
    delete next.checkIn;
  }
  if (parsed.nights !== null) next.nights = parsed.nights;
  if (parsed.checkIn !== null) next.checkIn = parsed.checkIn;
  if (!next.stay && next.checkIn && next.nights) {
    next.stay = { checkIn: next.checkIn, checkOut: addDays(next.checkIn, next.nights) };
    delete next.nights;
    delete next.checkIn;
  }
  if (parsed.adults !== null) next.adults = parsed.adults;
  if (parsed.children !== null) {
    next.children = parsed.children;
    if (parsed.childAges === null) delete next.childAges;
  }
  if (parsed.childAges !== null) next.childAges = parsed.childAges;
  // "2" after "How many guests…?", "5 and 8" after "How old are the children?".
  const numbers = text.trim().match(/^\d{1,2}(?:\s*(?:,|and|&)\s*\d{1,2})*\s*[.!]?$/i)
    ? (text.match(/\d{1,2}/g) ?? []).map(Number)
    : [];
  if (
    prior.asked === "ages" &&
    parsed.childAges === null &&
    next.children &&
    numbers.length === next.children &&
    numbers.every((age) => age <= 17)
  )
    next.childAges = numbers;
  if (
    (prior.asked === "guests" || prior.asked === "both") &&
    parsed.adults === null &&
    numbers.length === 1 &&
    numbers[0]! >= 1 &&
    numbers[0]! <= 30
  )
    next.adults = numbers[0];
  return { next, parsed };
}

function missing(request: RulesRequest): Asked | null {
  const dates = !request.stay;
  const guests = request.adults === undefined;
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
function shortRange(from: string, to: string) {
  return sameMonth(from, to)
    ? `${fmt(from, { day: "numeric" })}–${fmt(to, { day: "numeric", month: "short" })}`
    : `${fmt(from, { day: "numeric", month: "short" })}–${fmt(to, { day: "numeric", month: "short" })}`;
}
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
const party = (adults: number, children: number) =>
  [
    plural(adults, "adult", "adults"),
    ...(children ? [plural(children, "child", "children")] : []),
  ].join(", ");
/** "Anna" from "Anna Berger": a plain first word only, else no name. */
const firstName = (name: string | null) => {
  const word = name?.trim().split(/\s+/)[0] ?? "";
  return /^\p{L}[\p{L}'-]{0,29}$/u.test(word) ? word : null;
};

type Picked = { room: OfferRoom; freeCancellationUntil: string | null };

/** Up to 3 rooms that take the whole party with a priced rate, cheapest first. */
function pickRooms(result: LiveStaySearchResult): Picked[] {
  const picked: (Picked & { total: number })[] = [];
  for (const room of result.rooms) {
    if (room.status !== "available") continue;
    const rate = room.rates.find((r) => r.totalMinor !== null && r.rateId);
    if (!rate) continue;
    picked.push({
      room: {
        roomTypeId: room.roomTypeId,
        rateId: rate.rateId!,
        name: room.name,
        totalMinor: rate.totalMinor!,
      },
      freeCancellationUntil: rate.freeCancellationUntil,
      total: Number(rate.totalMinor),
    });
  }
  return picked.sort((a, b) => a.total - b.total).slice(0, OFFER_ROOMS_MAX);
}

export type RulesResponderDeps = {
  hotelName(propertyId: string): Promise<string | null>;
  /** The hotel's today (YYYY-MM-DD in its time zone). */
  today(propertyId: string): Promise<string>;
  search(input: LiveStaySearch): Promise<LiveStaySearchResult | null>;
  offers: Pick<ConciergeOffers, "create">;
  /** The offer page on the hotel's booking page; null without one. */
  offerUrl(propertyId: string, token: string): Promise<string | null>;
  /** The guest's name as the channel gave it, for "Good news, Anna". */
  guestName(conversationId: string): Promise<string | null>;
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
      const say = (text: string) => (first ? `${RULES_TEXTS.greeting(hotel)}\n${text}` : text);
      const today = await deps.today(conversation.propertyId);
      const prior = readRequest(conversation.request);
      const text = event.kind === "guest_message" ? (event.text ?? "") : "";
      const { next, parsed } = merge(prior, text, today);
      const tappedYes =
        (event.kind === "button_tap" && event.payload === SEND_OFFER_PAYLOAD) ||
        (event.kind === "guest_message" && event.quickReply === SEND_OFFER_PAYLOAD) ||
        parsed.yes ||
        text.trim().toLowerCase() === RULES_TEXTS.sendOfferButton.toLowerCase();

      const turn = (
        message: string,
        update: Pick<ConversationState, "status" | "statusReason" | "questionsAsked"> & {
          request: RulesRequest | null;
        },
        quickReplies?: QuickReply[],
      ): ConciergeTurn => ({
        messages: [{ kind: "text", text: say(message), ...(quickReplies ? { quickReplies } : {}) }],
        update: { ...update, request: update.request as ConciergeRequest | null },
      });
      const handover = (message: string, reason: string) =>
        turn(message, {
          status: "handed_over",
          statusReason: reason,
          questionsAsked: conversation.questionsAsked,
          request: next,
        });
      // At most 3 questions per chat (the table's limit too), then the team has it.
      const ask = (kind: Asked, message?: string, request: RulesRequest = next): ConciergeTurn =>
        conversation.questionsAsked >= QUESTIONS_MAX
          ? handover(RULES_TEXTS.handover, "unclear")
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
                statusReason: null,
                questionsAsked: conversation.questionsAsked + 1,
                request: { ...request, asked: kind },
              },
            );

      // Not a booking request: the holding reply, and the team has the chat (decision 248).
      if (first && !parsed.bookingIntent && !tappedYes)
        return handover(RULES_TEXTS.holding, "not_a_request");
      if (tappedYes && prior.nearest) {
        next.stay = prior.nearest;
        delete next.nearest;
      }
      if (parsed.unclear) return ask(missing(next) ?? prior.asked ?? "both");
      const need = missing(next);
      if (need) return ask(need);
      const stay = next.stay!;
      if ("checkIn" in stay && stay.checkIn < today) {
        const rest = { ...next };
        delete rest.stay;
        return ask("dates", RULES_TEXTS.pastDates, rest);
      }

      const adults = next.adults!;
      const childAges = next.childAges ?? [];
      const result = await deps.search({
        propertyId: conversation.propertyId,
        stay,
        adults,
        childAges,
      });
      if (!result || result.status === "not_bookable" || result.status === "no_fit")
        return handover(RULES_TEXTS.handover, result?.status ?? "search_failed");
      if (result.status === "past") {
        const rest = { ...next };
        delete rest.stay;
        return ask("dates", RULES_TEXTS.pastDates, rest);
      }
      const guests = party(adults, childAges.length);
      if (result.status === "unavailable") {
        if (!result.nearestFree) return handover(RULES_TEXTS.handover, "nothing_free");
        const [from, to] = [
          fmt(result.checkIn, { day: "numeric" }),
          fmt(result.checkOut, { day: "numeric", month: "long" }),
        ];
        const [nearFrom, nearTo] = weekdayRange(
          result.nearestFree.checkIn,
          result.nearestFree.checkOut,
          "long",
        );
        if (conversation.questionsAsked >= QUESTIONS_MAX)
          return handover(RULES_TEXTS.handover, "unclear");
        return turn(
          RULES_TEXTS.fullyBooked(
            sameMonth(result.checkIn, result.checkOut)
              ? from
              : fmt(result.checkIn, { day: "numeric", month: "long" }),
            to,
            guests,
            nearFrom!,
            nearTo!,
          ),
          {
            status: "asking",
            statusReason: null,
            questionsAsked: conversation.questionsAsked + 1,
            request: { ...next, nearest: result.nearestFree },
          },
          [{ title: RULES_TEXTS.sendOfferButton, payload: SEND_OFFER_PAYLOAD }],
        );
      }
      const picked = pickRooms(result);
      if (picked.length === 0)
        return handover(
          result.split ? RULES_TEXTS.handoverGroup : RULES_TEXTS.handover,
          result.split ? "group" : "nothing_priced",
        );

      const currency = result.rooms
        .flatMap((room) => room.rates)
        .find((rate) => rate.totalMinor)?.currency;
      if (!currency) return handover(RULES_TEXTS.handover, "nothing_priced");
      const best = picked[0]!;
      const nights = result.nights;
      const [from, to] = weekdayRange(result.checkIn, result.checkOut, "short");
      const cards = (url: string): OfferCard[] =>
        picked.map(({ room }) => ({
          title: `${room.name} · ${shortRange(result.checkIn, result.checkOut)}`.slice(0, 80),
          subtitle: `${plural(nights, "night", "nights")} · ${guests} · ${money(room.totalMinor, currency)} total`,
          imageUrl: null,
          url,
          buttonLabel: RULES_TEXTS.cardButton,
        }));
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
          { kind: "offer_cards", cards: cards("https://example.invalid/") },
        ],
        update: {
          status: "offer_sent",
          statusReason: null,
          questionsAsked: conversation.questionsAsked,
          request: {
            ...next,
            stay: { checkIn: result.checkIn, checkOut: result.checkOut },
          } as ConciergeRequest,
        },
        // Created only now that the turn is claimed, so an offer never replaces the guest's for nothing.
        async prepare() {
          const created = await deps.offers.create(
            {
              conversationId: conversation.id,
              checkIn: result.checkIn,
              checkOut: result.checkOut,
              adults,
              childAges,
              currency,
              rooms: picked.map((entry) => entry.room),
              perk: null,
            },
            now(),
          );
          if (!created) return null;
          const url = await deps.offerUrl(conversation.propertyId, created.token);
          if (!url) return null;
          return [
            { kind: "text", text: offerText(firstName(await deps.guestName(conversation.id))) },
            { kind: "offer_cards", cards: cards(url) },
          ];
        },
      };
    },
  };
}
