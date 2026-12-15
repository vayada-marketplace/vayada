import { describe, expect, it, vi } from "vitest";

import type { LiveStaySearchResult } from "../domains/liveStaySearch.js";
import { createAiSorting, type FirstMessageSort, type SortFirstMessage } from "./aiSorting.js";
import type { ChannelEvent } from "./channel.js";
import type { ConciergeTurn } from "./core.js";
import {
  CHECK_GUEST,
  createRulesResponder,
  money,
  RULES_TEXTS,
  SEND_OFFER_PAYLOAD,
} from "./rulesResponder.js";
import type { ConversationState } from "./store.js";

// VAY-2544, rules first: the hotel's today is 9 December 2026.
const GREETING = "Hi! I'm the automated booking assistant of Aether Hilltop Villas.";

const conversation = (overrides: Partial<ConversationState> = {}): ConversationState => ({
  id: "c1",
  propertyId: "p1",
  connectionId: "k1",
  guestExternalId: "g1",
  status: "new",
  statusReason: null,
  questionsAsked: 0,
  request: null,
  lastGuestMessageAt: null,
  teamActiveUntil: null,
  repliesToday: 0,
  offersSent: 0,
  version: 1,
  ...overrides,
});
const message = (
  text: string,
  quickReply: string | null = null,
): Extract<ChannelEvent, { kind: "guest_message" }> => ({
  channel: "instagram",
  kind: "guest_message",
  externalAccountId: "a1",
  guestExternalId: "g1",
  occurredAt: new Date("2026-12-09T10:00:00Z"),
  messageId: "m1",
  text,
  hasAttachment: false,
  quickReply,
});

const rate = (totalMinor: string | null, freeCancellationUntil: string | null = "2026-12-05") => ({
  publicOfferKey: "key",
  rateId: "rate-1",
  mealPlan: "room_only",
  cancellation: null,
  freeCancellationUntil,
  paymentMethods: [],
  totalMinor,
  nightlyMinor: null,
  currency: "USD",
  withinBudget: null,
});
const room = (id: string, name: string, totalMinor: string | null, status = "available") => ({
  roomTypeId: id,
  name,
  occupancy: { maxGuests: 4, maxAdults: 4, maxChildren: 2 },
  status: status as "available",
  minNights: null,
  roomsLeft: null,
  rates: status === "available" ? [rate(totalMinor)] : [],
});
const result = (overrides: Partial<LiveStaySearchResult> = {}): LiveStaySearchResult => ({
  version: "live-stay-search.v1",
  propertyId: "p1",
  status: "available",
  checkIn: "2026-12-12",
  checkOut: "2026-12-15",
  nights: 3,
  month: null,
  adults: 2,
  childAges: [],
  childrenPriced: true,
  childrenAccepted: true,
  rooms: [
    room("r3", "Villa Three", "102000"),
    room("r5", "Villa Five", "114000"),
    room("r1", "Villa One", "99000", "sold_out"),
  ],
  split: null,
  nearestFree: null,
  ...overrides,
});

function setup(
  search: LiveStaySearchResult | Error = result(),
  sortFirstMessage?: SortFirstMessage,
) {
  const deps = {
    ...(sortFirstMessage ? { sortFirstMessage } : {}),
    hotelName: vi.fn(async () => "Aether Hilltop Villas"),
    today: vi.fn(async () => "2026-12-09"),
    search: vi.fn(async (): Promise<LiveStaySearchResult> => {
      if (search instanceof Error) throw search;
      return search;
    }),
    offers: {
      create: vi.fn(
        async (): Promise<{ offerId: string; token: string } | null> => ({
          offerId: "o1",
          token: "secret-token",
        }),
      ),
    },
    bookingPage: vi.fn(async (): Promise<string | null> => "https://book.example"),
    guestName: vi.fn(async () => "Anna Berger"),
    now: () => new Date("2026-12-09T10:00:00Z"),
  };
  return { deps, responder: createRulesResponder(deps) };
}
const textOf = (turn: ConciergeTurn | null) =>
  turn?.messages.map((entry) => (entry.kind === "text" ? entry.text : entry.kind)).join("\n");

describe("Concierge's rules-first replies (VAY-2544)", () => {
  it("answers a message that isn't a booking request with the holding reply, and the team has it", async () => {
    const { responder } = setup();
    const turn = await responder.respond({
      conversation: conversation(),
      event: message("Where can I park the car?"),
    });
    expect(textOf(turn)).toBe(`${GREETING}\n${RULES_TEXTS.holding}`);
    expect(turn?.update).toMatchObject({ status: "handed_over", statusReason: "not_a_request" });
  });

  it("hands the chat to the team at once when the guest asks for a person", async () => {
    const { responder, deps } = setup();
    // First message: the greeting, then the team.
    const first = await responder.respond({
      conversation: conversation(),
      event: message("Hi, can I talk to someone about 12-15 December for 2 adults?"),
    });
    expect(textOf(first)).toBe(`${GREETING}\n${RULES_TEXTS.handover}`);
    expect(first?.update).toMatchObject({
      status: "handed_over",
      statusReason: "asked_for_person",
      questionsAsked: 0,
      request: { stay: { checkIn: "2026-12-12", checkOut: "2026-12-15" }, adults: 2 },
    });
    // In the middle of the questions: no further question, and what's known stays.
    const middle = await responder.respond({
      conversation: conversation({
        status: "asking",
        questionsAsked: 1,
        request: { adults: 2, asked: "dates" },
      }),
      event: message("Please call me back"),
    });
    expect(textOf(middle)).toBe(RULES_TEXTS.handover);
    expect(middle?.update).toMatchObject({
      status: "handed_over",
      statusReason: "asked_for_person",
      questionsAsked: 1,
      request: { adults: 2 },
    });
    expect(middle?.update.request).not.toHaveProperty("asked");
    expect(deps.search).not.toHaveBeenCalled();
    expect(deps.offers.create).not.toHaveBeenCalled();
  });

  it("marks a doubtful first message for the team until the guest names dates or guests (VAY-2692)", async () => {
    const { responder } = setup();
    const first = await responder.respond({
      conversation: conversation(),
      event: message("Can we bring our dog to the villa?"),
    });
    expect(textOf(first)).toBe(`${GREETING}\n${RULES_TEXTS.askBoth}`);
    expect(first?.update).toMatchObject({ status: "asking", statusReason: CHECK_GUEST });

    // Still no dates or guests: the mark stays.
    const asked = conversation({
      status: "asking",
      statusReason: CHECK_GUEST,
      questionsAsked: 1,
      request: { asked: "both" },
    });
    const vague = await responder.respond({
      conversation: asked,
      event: message("Is it allowed?"),
    });
    expect(vague?.update).toMatchObject({ status: "asking", statusReason: CHECK_GUEST });

    // Dates: clearly a booking, the mark goes.
    const dated = await responder.respond({
      conversation: asked,
      event: message("12 to 15 December please"),
    });
    expect(dated?.update).toMatchObject({ status: "asking", statusReason: null });

    const nights = await responder.respond({ conversation: asked, event: message("3 nights") });
    expect(nights?.update).toMatchObject({ status: "asking", statusReason: null });

    // An arrival day alone names no stay: a guest who has booked writes this too.
    const arriving = await responder.respond({
      conversation: conversation(),
      event: message("Arriving on 13 December, is the villa near the beach?"),
    });
    expect(arriving?.update).toMatchObject({ status: "asking", statusReason: CHECK_GUEST });

    // A plain request never carries it, and no later question adds it.
    const request = await responder.respond({
      conversation: conversation(),
      event: message("Is anything available?"),
    });
    expect(request?.update).toMatchObject({ status: "asking", statusReason: null });
    const second = await responder.respond({
      conversation: { ...asked, statusReason: null },
      event: message("Can we bring our dog to the villa?"),
    });
    expect(second?.update).toMatchObject({ status: "asking", statusReason: null });
  });

  it("sends a guest with a clear sign of a stay straight to the team (VAY-2692)", async () => {
    const { responder } = setup();
    const turn = await responder.respond({
      conversation: conversation(),
      event: message("We're at the villa, how do we get the key?"),
    });
    expect(textOf(turn)).toBe(`${GREETING}\n${RULES_TEXTS.holding}`);
    expect(turn?.update).toMatchObject({ status: "handed_over", statusReason: "not_a_request" });
  });

  it("lets the AI sorting decide a first message, with the rules' view (VAY-2695)", async () => {
    const sorted = (sort: FirstMessageSort) => vi.fn<SortFirstMessage>(async () => sort);

    // The rules would answer this one; sorted to the team, it gets the holding reply.
    const toTeam = sorted("team");
    const booked = await setup(result(), toTeam).responder.respond({
      conversation: conversation(),
      event: message("12 to 15 December, 2 adults, we arrive late"),
    });
    expect(toTeam).toHaveBeenCalledWith({
      conversationId: "c1",
      propertyId: "p1",
      text: "12 to 15 December, 2 adults, we arrive late",
      rules: "answer",
      named: true,
    });
    expect(textOf(booked)).toBe(`${GREETING}\n${RULES_TEXTS.holding}`);
    expect(booked?.update).toMatchObject({ status: "handed_over", statusReason: "not_a_request" });

    // The rules would hand this one over; sorted as a request, Concierge asks and marks it.
    const toCheck = sorted("check");
    const asked = await setup(result(), toCheck).responder.respond({
      conversation: conversation(),
      event: message("Do you do weddings?"),
    });
    expect(toCheck).toHaveBeenCalledWith(expect.objectContaining({ rules: "team", named: false }));
    expect(textOf(asked)).toBe(`${GREETING}\n${RULES_TEXTS.askBoth}`);
    expect(asked?.update).toMatchObject({ status: "asking", statusReason: CHECK_GUEST });

    // Sorted as a plain request: no mark, even where the rules had doubts.
    const toAnswer = sorted("answer");
    const plain = await setup(result(), toAnswer).responder.respond({
      conversation: conversation(),
      event: message("Can we bring our dog to the villa?"),
    });
    expect(toAnswer).toHaveBeenCalledWith(expect.objectContaining({ rules: "check" }));
    expect(plain?.update).toMatchObject({ status: "asking", statusReason: null });

    // A booked guest naming dates: the rules give it to the team and Claude isn't asked, as an
    // offer would carry no "Check guest" mark (review).
    const run = vi.fn();
    const sorting = createAiSorting({
      provider: { run },
      propertyIds: new Set(["p1"]),
      sources: { accountOf: async () => "o1", sortsSince: async () => 0, aiOn: async () => true },
      log: { info: () => {} },
    });
    const moved = await setup(result(), sorting).responder.respond({
      conversation: conversation(),
      event: message("Can I move my reservation to 12 to 15 January 2027? 2 adults"),
    });
    expect(run).not.toHaveBeenCalled();
    expect(moved?.update).toMatchObject({ status: "handed_over", statusReason: "not_a_request" });
  });

  it("asks the AI sorting about first messages only, and not when the guest asks for a person (VAY-2695)", async () => {
    const sort = vi.fn<SortFirstMessage>(async () => "team");
    const { responder } = setup(result(), sort);
    const person = await responder.respond({
      conversation: conversation(),
      event: message("Can I talk to someone please?"),
    });
    expect(person?.update).toMatchObject({ statusReason: "asked_for_person" });
    const later = await responder.respond({
      conversation: conversation({
        status: "asking",
        questionsAsked: 1,
        request: { asked: "both" },
      }),
      event: message("12 to 15 December"),
    });
    expect(later?.update).toMatchObject({ status: "asking" });
    expect(sort).not.toHaveBeenCalled();
  });

  it("asks for what's missing, one question per turn, and remembers the answers", async () => {
    const { responder, deps } = setup();
    const both = await responder.respond({
      conversation: conversation(),
      event: message("Hi! Can I book a villa with you?"),
    });
    expect(textOf(both)).toBe(`${GREETING}\n${RULES_TEXTS.askBoth}`);
    expect(both?.update).toMatchObject({ status: "asking", questionsAsked: 1 });

    // The dates come; the guests are still missing.
    const guests = await responder.respond({
      conversation: conversation({
        status: "asking",
        questionsAsked: 1,
        request: both!.update.request,
      }),
      event: message("12 to 15 December"),
    });
    expect(textOf(guests)).toBe(RULES_TEXTS.askGuests);
    // A bare number answers "How many guests…?".
    const offer = await responder.respond({
      conversation: conversation({
        status: "asking",
        questionsAsked: 2,
        request: guests!.update.request,
      }),
      event: message("2"),
    });
    expect(offer?.update).toMatchObject({ status: "offer_sent", questionsAsked: 2 });
    expect(deps.search).toHaveBeenLastCalledWith({
      propertyId: "p1",
      stay: { checkIn: "2026-12-12", checkOut: "2026-12-15" },
      adults: 2,
      childAges: [],
    });
  });

  it("asks for the children's ages before it prices the stay", async () => {
    const { responder, deps } = setup();
    const ages = await responder.respond({
      conversation: conversation(),
      event: message("Anything free from 12 to 15 December for 2 adults and 2 kids?"),
    });
    expect(textOf(ages)).toBe(`${GREETING}\n${RULES_TEXTS.askAges}`);
    await responder.respond({
      conversation: conversation({
        status: "asking",
        questionsAsked: 1,
        request: ages!.update.request,
      }),
      event: message("5 and 8"),
    });
    expect(deps.search).toHaveBeenLastCalledWith(expect.objectContaining({ childAges: [5, 8] }));
  });

  it("says when the dates have passed, and hands over after 3 questions", async () => {
    const { responder } = setup();
    const past = await responder.respond({
      conversation: conversation(),
      event: message("Is Villa Five free from 2 to 5 March 2025 for 2 adults?"),
    });
    expect(textOf(past)).toBe(`${GREETING}\n${RULES_TEXTS.pastDates}`);
    const done = await responder.respond({
      conversation: conversation({
        status: "asking",
        questionsAsked: 3,
        request: past!.update.request,
      }),
      event: message("not sure yet"),
    });
    expect(textOf(done)).toBe(RULES_TEXTS.handover);
    expect(done?.update).toMatchObject({ status: "handed_over", statusReason: "unclear" });
    // Past dates at the limit: the team takes over, never a 4th question (the table allows 3).
    const pastAtLimit = await responder.respond({
      conversation: conversation({ status: "asking", questionsAsked: 3 }),
      event: message("2 to 5 March 2025 for 2 adults"),
    });
    expect(pastAtLimit?.update).toMatchObject({ status: "handed_over", questionsAsked: 3 });
  });

  it("sends the board's offer: the cheapest room first, up to 3 cards, the offer made only when sent", async () => {
    const { responder, deps } = setup();
    const turn = await responder.respond({
      conversation: conversation(),
      event: message("Do you have something free from 12 to 15 December for 2 adults?"),
    });
    // Nothing is created before the turn is claimed.
    expect(deps.offers.create).not.toHaveBeenCalled();
    expect(turn?.messages.map((entry) => entry.kind)).toEqual(["text", "offer_cards"]);
    const sent = await turn!.prepare!();
    expect(deps.offers.create).toHaveBeenCalledWith(
      {
        conversationId: "c1",
        checkIn: "2026-12-12",
        checkOut: "2026-12-15",
        adults: 2,
        childAges: [],
        currency: "USD",
        rooms: [
          { roomTypeId: "r3", rateId: "rate-1", name: "Villa Three", totalMinor: "102000" },
          { roomTypeId: "r5", rateId: "rate-1", name: "Villa Five", totalMinor: "114000" },
        ],
        perk: null,
      },
      new Date("2026-12-09T10:00:00Z"),
    );
    expect(sent?.[0]).toEqual({
      kind: "text",
      text: [
        GREETING,
        "Good news, Anna: Villa Three is free from Sat 12 to Tue 15 Dec.",
        "US$1,020 for 3 nights.",
        "Free cancellation until Sat 5 Dec.",
      ].join("\n"),
    });
    expect(sent?.[1]).toEqual({
      kind: "offer_cards",
      cards: [
        {
          title: "Villa Three · 12–15 Dec",
          subtitle: "3 nights · 2 adults · US$1,020 total",
          imageUrl: null,
          url: "https://book.example/en/offer/secret-token",
          buttonLabel: "View & book offer",
        },
        {
          title: "Villa Five · 12–15 Dec",
          subtitle: "3 nights · 2 adults · US$1,140 total",
          imageUrl: null,
          url: "https://book.example/en/offer/secret-token",
          buttonLabel: "View & book offer",
        },
      ],
    });
    // The conversation went (made anonymous meanwhile): nothing is sent.
    deps.offers.create.mockResolvedValueOnce(null);
    expect(await turn!.prepare!()).toBeNull();
    // Without a booking page the team has it, before anything is claimed or created.
    deps.offers.create.mockClear();
    deps.bookingPage.mockResolvedValueOnce(null);
    const noPage = await responder.respond({
      conversation: conversation({ status: "asking" }),
      event: message("12 to 15 December for 2 adults"),
    });
    expect(noPage?.update).toMatchObject({
      status: "handed_over",
      statusReason: "no_booking_page",
    });
    expect(noPage?.prepare).toBeUndefined();
    // Nor does the guest wait for nothing when the page can't be read.
    deps.bookingPage.mockRejectedValueOnce(new Error("database down"));
    const unread = await responder.respond({
      conversation: conversation({ status: "asking" }),
      event: message("12 to 15 December for 2 adults"),
    });
    expect(unread?.messages).toEqual([{ kind: "text", text: RULES_TEXTS.handover }]);
    expect(unread?.update).toMatchObject({ status: "handed_over", statusReason: "search_failed" });
  });

  it("offers the nearest free dates with a button, and sends the offer on yes", async () => {
    const full = result({
      status: "unavailable",
      checkIn: "2026-12-24",
      checkOut: "2026-12-27",
      rooms: [],
      nearestFree: { checkIn: "2027-01-03", checkOut: "2027-01-06" },
      adults: 4,
    });
    const { responder, deps } = setup(full);
    const ask = await responder.respond({
      conversation: conversation(),
      event: message("Anything free from 24 to 27 December for 4 adults?"),
    });
    expect(ask?.messages[0]).toEqual({
      kind: "text",
      text: `${GREETING}\nSorry, we're fully booked from 24 to 27 December. The nearest free dates for 4 adults are Sun 3 to Wed 6 January. Shall I send you an offer?`,
      quickReplies: [{ title: "Yes, send the offer", payload: SEND_OFFER_PAYLOAD }],
    });
    deps.search.mockResolvedValueOnce(
      result({ checkIn: "2027-01-03", checkOut: "2027-01-06", adults: 4 }),
    );
    for (const event of [
      message("Yes, send the offer", SEND_OFFER_PAYLOAD),
      message("yes please"),
    ]) {
      const yes = await responder.respond({
        conversation: conversation({
          status: "asking",
          questionsAsked: 1,
          request: ask!.update.request,
        }),
        event,
      });
      expect(deps.search).toHaveBeenLastCalledWith(
        expect.objectContaining({
          stay: { checkIn: "2027-01-03", checkOut: "2027-01-06" },
          adults: 4,
        }),
      );
      deps.search.mockResolvedValueOnce(result({ checkIn: "2027-01-03", checkOut: "2027-01-06" }));
      expect(yes?.update.status).toBe("offer_sent");
    }
  });

  it("hands groups and everything it can't offer to the team", async () => {
    const cases: [LiveStaySearchResult | Error, string, string][] = [
      [result({ rooms: [], split: { roomCount: 2 } as never }), RULES_TEXTS.handoverGroup, "group"],
      [result({ status: "unavailable", rooms: [] }), RULES_TEXTS.handover, "nothing_free"],
      [result({ status: "not_bookable", rooms: [] }), RULES_TEXTS.handover, "not_bookable"],
      [result({ status: "no_fit", rooms: [] }), RULES_TEXTS.handover, "no_fit"],
      [new Error("database down"), RULES_TEXTS.handover, "search_failed"],
      // Only several rooms together take the party: an offer can't be sent.
      [
        result({ status: "unavailable", rooms: [room("r1", "Villa One", null, "too_small")] }),
        RULES_TEXTS.handoverGroup,
        "group",
      ],
    ];
    for (const [search, text, reason] of cases) {
      const { responder } = setup(search);
      const turn = await responder.respond({
        conversation: conversation({ status: "asking" }),
        event: message("12 to 15 December for 2 adults"),
      });
      expect(textOf(turn), reason).toBe(text);
      expect(turn?.update).toMatchObject({ status: "handed_over", statusReason: reason });
    }
  });

  it("after an offer, sends a new one only for a new stay or party; anything else goes to the team", async () => {
    const { responder, deps } = setup();
    const offer = await responder.respond({
      conversation: conversation(),
      event: message("12 to 15 December for 2 adults"),
    });
    const sent = conversation({
      status: "offer_sent",
      request: offer!.update.request,
      offersSent: 1,
    });
    for (const text of ["Thanks!", "ok", "Is breakfast included?", "3"]) {
      const next = await responder.respond({ conversation: sent, event: message(text) });
      expect(next?.update, text).toMatchObject({
        status: "handed_over",
        statusReason: "after_offer",
      });
      expect(textOf(next), text).toBe(RULES_TEXTS.handover);
    }
    // Asking for a person after the offer: the team has it, with what was offered.
    const person = await responder.respond({
      conversation: sent,
      event: message("Can I speak with a real person?"),
    });
    expect(person?.update).toMatchObject({
      status: "handed_over",
      statusReason: "asked_for_person",
      request: { stay: { checkIn: "2026-12-12", checkOut: "2026-12-15" }, adults: 2 },
    });
    // The same stay and party again: no second offer that would replace the first.
    expect(
      (await responder.respond({ conversation: sent, event: message("12-15 Dec, 2 adults") }))
        ?.update.statusReason,
    ).toBe("after_offer");
    // New dates: a new offer.
    deps.search.mockResolvedValueOnce(result({ checkIn: "2026-12-20", checkOut: "2026-12-23" }));
    const moved = await responder.respond({
      conversation: sent,
      event: message("What about 20 to 23 December?"),
    });
    expect(moved?.update.status).toBe("offer_sent");
    expect(deps.search).toHaveBeenLastCalledWith(
      expect.objectContaining({ stay: { checkIn: "2026-12-20", checkOut: "2026-12-23" } }),
    );
  });

  it("after an offer, a loose count isn't a new party; a named one, children or more nights are", async () => {
    const { responder, deps } = setup();
    const offer = await responder.respond({
      conversation: conversation(),
      event: message("for 4 people, 12-15 Dec"),
    });
    const sent = conversation({
      status: "offer_sent",
      request: offer!.update.request,
      offersSent: 1,
    });
    for (const text of ["Is breakfast included for 2?", "Can we extend for 1 more night?"]) {
      const next = await responder.respond({ conversation: sent, event: message(text) });
      expect(next?.update.statusReason, text).toBe("after_offer");
      // The handover keeps what was offered, not the count it didn't take as a party.
      expect(next?.update.request, text).toMatchObject({ adults: 4 });
      expect(next?.update.request, text).not.toHaveProperty("total");
    }
    // "4 adults" was shown, so children added later don't take from them.
    await responder.respond({
      conversation: sent,
      event: message("We also have 2 kids aged 3 and 5"),
    });
    expect(deps.search).toHaveBeenLastCalledWith(
      expect.objectContaining({ adults: 4, childAges: [3, 5] }),
    );
    await responder.respond({ conversation: sent, event: message("3 adults please") });
    expect(deps.search).toHaveBeenLastCalledWith(expect.objectContaining({ adults: 3 }));
    // More nights once the dates are known: the stay moves with it.
    await responder.respond({ conversation: sent, event: message("Make it 4 nights") });
    expect(deps.search).toHaveBeenLastCalledWith(
      expect.objectContaining({ stay: { checkIn: "2026-12-12", checkOut: "2026-12-16" } }),
    );
  });

  it("forgets the nearest dates after one turn, and 'no thanks' goes to the team", async () => {
    const full = result({
      status: "unavailable",
      checkIn: "2026-12-24",
      checkOut: "2026-12-27",
      rooms: [room("r1", "Villa One", null, "sold_out")],
      nearestFree: { checkIn: "2027-01-03", checkOut: "2027-01-06" },
    });
    const { responder, deps } = setup(full);
    const ask = await responder.respond({
      conversation: conversation(),
      event: message("24 to 27 December for 2 adults"),
    });
    const asking = conversation({
      status: "asking",
      questionsAsked: 1,
      request: ask!.update.request,
    });
    expect(
      (await responder.respond({ conversation: asking, event: message("No thanks") }))?.update,
    ).toMatchObject({
      status: "handed_over",
      statusReason: "declined_nearest",
      // The guest's own dates stay with the handover, for the team's "Asked about".
      request: { stay: { checkIn: "2026-12-24", checkOut: "2026-12-27" } },
    });
    expect(
      (
        await responder.respond({
          conversation: asking,
          event: message("Can I talk to someone? We could do 4 nights"),
        })
      )?.update,
    ).toMatchObject({
      status: "handed_over",
      statusReason: "asked_for_person",
      request: { stay: { checkIn: "2026-12-24", checkOut: "2026-12-27" } },
    });
    // "Yes" or new dates end the kept dates: they last one turn.
    deps.search.mockResolvedValueOnce(result({ checkIn: "2027-01-03", checkOut: "2027-01-06" }));
    expect(
      (await responder.respond({ conversation: asking, event: message("yes please") }))?.update
        .request,
    ).not.toHaveProperty("wanted");
    // At the question limit right after that question, the guest's full dates stay too.
    const atLimit = await responder.respond({
      conversation: conversation({ ...asking, questionsAsked: 3 }),
      event: message("We are 3 actually, not sure about dates"),
    });
    expect(atLimit?.update).toMatchObject({
      status: "handed_over",
      questionsAsked: 3,
      request: { stay: { checkIn: "2026-12-24", checkOut: "2026-12-27" } },
    });
    // Full, and no question left to offer the nearest free dates: its own reason.
    expect(
      (
        await responder.respond({
          conversation: conversation({ status: "asking", questionsAsked: 3 }),
          event: message("24 to 27 December for 2 adults"),
        })
      )?.update.statusReason,
    ).toBe("full_no_questions_left");
    // Other dates instead: offered; a later "ok" no longer means the old nearest dates.
    deps.search.mockResolvedValueOnce(result({ checkIn: "2026-12-20", checkOut: "2026-12-23" }));
    const other = await responder.respond({
      conversation: asking,
      event: message("What about 20 to 23 December?"),
    });
    expect(other?.update.status).toBe("offer_sent");
    const ok = await responder.respond({
      conversation: conversation({ status: "offer_sent", request: other!.update.request }),
      event: message("Ok"),
    });
    expect(ok?.update.statusReason).toBe("after_offer");
    // No search for "Ok": the first ask, the yes, the full dates at the limit and the other dates.
    expect(deps.search).toHaveBeenCalledTimes(4);
  });

  it("counts everyone together less the children, and reads ages written as a sentence", async () => {
    const { responder, deps } = setup();
    const ask = await responder.respond({
      conversation: conversation(),
      event: message("We have 2 kids aged 5 and 8, free 12-15 Dec?"),
    });
    expect(textOf(ask)).toBe(`${GREETING}\n${RULES_TEXTS.askGuests}`);
    await responder.respond({
      conversation: conversation({
        status: "asking",
        questionsAsked: 1,
        request: ask!.update.request,
      }),
      event: message("4 people"),
    });
    expect(deps.search).toHaveBeenLastCalledWith(
      expect.objectContaining({ adults: 2, childAges: [5, 8] }),
    );
    const ages = await responder.respond({
      conversation: conversation(),
      event: message("12 to 15 December, 2 adults and 2 kids"),
    });
    await responder.respond({
      conversation: conversation({
        status: "asking",
        questionsAsked: 1,
        request: ages!.update.request,
      }),
      event: message("They are 5 and 8 years old"),
    });
    expect(deps.search).toHaveBeenLastCalledWith(
      expect.objectContaining({ adults: 2, childAges: [5, 8] }),
    );
  });

  it("offers each room at its cheapest rate, in one currency", async () => {
    const twoRates = {
      ...room("r5", "Villa Five", "114000"),
      rates: [
        { ...rate("120000"), rateId: "flexible" },
        { ...rate("108000"), rateId: "saver" },
      ],
    };
    const euro = {
      ...room("r9", "Villa Nine", "50000"),
      rates: [{ ...rate("50000"), currency: "EUR", rateId: "eur" }],
    };
    const { responder, deps } = setup(
      result({ rooms: [twoRates, euro, room("r3", "Villa Three", "112000")] }),
    );
    const turn = await responder.respond({
      conversation: conversation(),
      event: message("12 to 15 December for 2 adults"),
    });
    await turn!.prepare!();
    // The euro room is the cheapest, so the offer is in euros, and only that room is in it.
    expect(deps.offers.create).toHaveBeenLastCalledWith(
      expect.objectContaining({
        currency: "EUR",
        rooms: [{ roomTypeId: "r9", rateId: "eur", name: "Villa Nine", totalMinor: "50000" }],
      }),
      expect.any(Date),
    );
    const usd = setup(result({ rooms: [twoRates, room("r3", "Villa Three", "112000")] }));
    const usdTurn = await usd.responder.respond({
      conversation: conversation(),
      event: message("12 to 15 December for 2 adults"),
    });
    await usdTurn!.prepare!();
    expect(usd.deps.offers.create).toHaveBeenLastCalledWith(
      expect.objectContaining({
        currency: "USD",
        rooms: [
          { roomTypeId: "r5", rateId: "saver", name: "Villa Five", totalMinor: "108000" },
          { roomTypeId: "r3", rateId: "rate-1", name: "Villa Three", totalMinor: "112000" },
        ],
      }),
      expect.any(Date),
    );
  });

  it("stays out of chats the team has, and without the hotel's name", async () => {
    const { responder, deps } = setup();
    for (const status of ["handed_over", "booked", "expired"] as const)
      expect(
        await responder.respond({
          conversation: conversation({ status }),
          event: message("2 adults"),
        }),
      ).toBeNull();
    deps.hotelName.mockResolvedValueOnce(" ");
    expect(
      await responder.respond({ conversation: conversation(), event: message("2 adults") }),
    ).toBeNull();
  });

  it("writes amounts the way the boards do", () => {
    expect(money("114000", "USD")).toBe("US$1,140");
    expect(money("114050", "USD")).toBe("US$1,140.50");
    expect(money("114000", "EUR")).toBe("€1,140");
    // IDR keeps 2 decimals in vayada's prices (whole rupiah).
    expect(money("150000000", "IDR")).toMatch(/^IDR\s1,500,000$/);
  });
});
