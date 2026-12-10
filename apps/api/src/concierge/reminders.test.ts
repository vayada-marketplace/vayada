import { describe, expect, it } from "vitest";

import type { LiveStaySearch, LiveStaySearchResult } from "../domains/liveStaySearch.js";
import type { OutboundMessage } from "./channel.js";
import { offerTokenHash, type StoredOffer } from "./offers.js";
import {
  createReminders,
  REMINDER_TEXTS,
  type ClaimedReminder,
  type DueReminder,
  type ReminderStore,
} from "./reminders.js";
import { offerCards } from "./rulesResponder.js";
import type { ActiveConnection } from "./store.js";

const NOW = new Date("2027-03-01T10:00:00.000Z");
const PROPERTY = "11111111-1111-4111-8111-111111111111";
const FIVE = "44444444-4444-4444-8444-444444444444";
const SIX = "55555555-5555-4555-8555-555555555555";
const OFFER = "33333333-3333-4333-8333-333333333333";
const PAGE = "https://book.aether.example";

const connection: ActiveConnection = {
  id: "connection-1",
  propertyId: PROPERTY,
  channel: "instagram",
  externalAccountId: "1784",
  externalPageId: null,
  tokenRevision: 1,
  token: { ciphertext: Buffer.alloc(32), keyArn: "arn" },
};

const claimed: ClaimedReminder = {
  conversationId: "chat-1",
  propertyId: PROPERTY,
  connectionId: connection.id,
  channel: "instagram",
  externalAccountId: "1784",
  guestExternalId: "guest-1",
  repliesToday: 1,
};

const storedOffer = (overrides: Partial<StoredOffer> = {}): StoredOffer => ({
  id: OFFER,
  propertyId: PROPERTY,
  guestName: "Anna Berger",
  instagramUsername: "aetherhilltopvillas",
  checkIn: "2027-03-12",
  checkOut: "2027-03-15",
  adults: 2,
  childAges: [],
  currency: "USD",
  rooms: [
    { roomTypeId: FIVE, rateId: "flex", name: "Villa Five", totalMinor: "114000" },
    { roomTypeId: SIX, rateId: "flex", name: "Villa Six", totalMinor: "126000" },
  ],
  perk: null,
  perkUntil: null,
  expiresAt: new Date("2027-03-08T10:00:00.000Z"),
  replacedAt: null,
  bookingReference: null,
  bookedRoomTypeId: null,
  bookingPending: false,
  ...overrides,
});

/** One room's live search: free at the offer's rate unless named in `gone`. */
const searchOf =
  (gone: string[] = [], total = "114000") =>
  async (input: LiveStaySearch): Promise<LiveStaySearchResult> =>
    ({
      status: "available",
      rooms: [
        {
          roomTypeId: input.roomTypeId,
          name: input.roomTypeId === FIVE ? "Villa Five" : "Villa Six",
          status: gone.includes(input.roomTypeId!) ? "unavailable" : "available",
          roomsLeft: 2,
          rates: gone.includes(input.roomTypeId!)
            ? []
            : [
                {
                  publicOfferKey: `pricing-offer.v2:${input.roomTypeId}`,
                  rateId: "flex",
                  totalMinor: total,
                  currency: "USD",
                  freeCancellationUntil: null,
                },
              ],
        },
      ],
    }) as unknown as LiveStaySearchResult;

function setup(
  options: {
    due?: DueReminder[];
    claim?: ClaimedReminder | null;
    offer?: StoredOffer | null;
    gone?: string[];
    /** Each free room's total now. */
    total?: string;
    hotelToday?: number;
    found?: ActiveConnection | null;
    bookingPage?: string | null;
    counted?: boolean;
    sendFails?: "window_closed" | null;
    /** Reading this offer fails (a database error). */
    readFails?: string;
  } = {},
) {
  const claims: { due: DueReminder; linkHash: string | null }[] = [];
  const counts: string[] = [];
  const sent: { guest: string; conversation: string; messages: readonly OutboundMessage[] }[] = [];
  const store: ReminderStore = {
    due: async () => options.due ?? [{ offerId: OFFER, stage: 1 }],
    async claim(due, linkHash) {
      claims.push({ due, linkHash });
      return options.claim === undefined ? claimed : options.claim;
    },
    async countReply(offerId) {
      counts.push(offerId);
      return options.counted ?? true;
    },
  };
  const reminders = createReminders({
    reminders: store,
    offers: {
      async readById(offerId) {
        if (offerId === options.readFails) throw new Error("connection reset");
        return options.offer === undefined ? storedOffer() : options.offer;
      },
    },
    store: {
      findActiveConnection: async () => (options.found === undefined ? connection : options.found),
      hotelRepliesToday: async () => options.hotelToday ?? 10,
    },
    search: searchOf(options.gone, options.total),
    bookingPage: async () => (options.bookingPage === undefined ? PAGE : options.bookingPage),
    async send(_connection, guest, conversation, messages) {
      sent.push({ guest, conversation, messages });
      return options.sendFails ?? null;
    },
    now: () => NOW,
  });
  return { reminders, claims, counts, sent };
}

describe("Concierge offer reminders (VAY-2550)", () => {
  it('has the texts of picks 2A and 3A, and "Hi!" without a first name', () => {
    expect(REMINDER_TEXTS.first("Anna", "Villa Five", "12–15 Dec")).toBe(
      "Hi Anna, Villa Five is still free for 12–15 Dec.",
    );
    expect(REMINDER_TEXTS.first(null, "Villa Five", "12–15 Dec")).toBe(
      "Hi! Villa Five is still free for 12–15 Dec.",
    );
    expect(REMINDER_TEXTS.second("Anna", "Villa Five", "12–15 Dec")).toBe(
      "Hi Anna, your offer for Villa Five on 12–15 Dec is still open. Here it is again:",
    );
    expect(REMINDER_TEXTS.second(null, "Villa Five", "12–15 Dec")).toBe(
      "Hi! Your offer for Villa Five on 12–15 Dec is still open. Here it is again:",
    );
  });

  it("reminder 1 is one line naming the first offered room that is still free", async () => {
    const { reminders, claims, counts, sent } = setup({ gone: [FIVE] });
    expect(await reminders.run()).toEqual({ handled: 1, sent: 1 });
    expect(claims).toEqual([{ due: { offerId: OFFER, stage: 1 }, linkHash: null }]);
    expect(counts).toEqual([OFFER]);
    expect(sent).toEqual([
      {
        guest: "guest-1",
        conversation: "chat-1",
        messages: [{ kind: "text", text: "Hi Anna, Villa Six is still free for 12–15 Mar." }],
      },
    ]);
  });

  it("reminder 2 sends the offer's card again with a second link, for the rooms still free", async () => {
    const { reminders, claims, sent } = setup({
      due: [{ offerId: OFFER, stage: 2 }],
      gone: [SIX],
      offer: storedOffer({ guestName: "🌴 travels" }),
    });
    expect(await reminders.run()).toEqual({ handled: 1, sent: 1 });
    const [text, cards] = sent[0]!.messages;
    expect(text).toEqual({
      kind: "text",
      text: "Hi! Your offer for Villa Five on 12–15 Mar is still open. Here it is again:",
    });
    expect(cards?.kind).toBe("offer_cards");
    const url = cards?.kind === "offer_cards" ? cards.cards[0]!.url : "";
    // The card as the offer showed it, with the shown total; only the link is new.
    expect(cards).toEqual({
      kind: "offer_cards",
      cards: offerCards(
        { checkIn: "2027-03-12", checkOut: "2027-03-15", adults: 2, children: 0, currency: "USD" },
        [{ name: "Villa Five", totalMinor: "114000" }],
        url,
      ),
    });
    const token = decodeURIComponent(url.slice(`${PAGE}/en/offer/`.length));
    expect(url.startsWith(`${PAGE}/en/offer/`)).toBe(true);
    // Only the link's hash is stored, with the claim.
    expect(claims[0]!.linkHash).toBe(offerTokenHash(token));
  });

  it("names the guest as the offer did, and shows today's total and the old one when it changed", async () => {
    const { reminders, sent } = setup({
      due: [{ offerId: OFFER, stage: 2 }],
      offer: storedOffer({ guestName: "anna berger" }),
      total: "120000",
    });
    await reminders.run();
    const [text, cards] = sent[0]!.messages;
    expect(text).toMatchObject({
      text: expect.stringMatching(/^Hi anna, your offer for Villa Five/),
    });
    expect(cards?.kind === "offer_cards" && cards.cards.map((card) => card.subtitle)).toEqual([
      "3 nights · 2 adults · US$1,200 total (was US$1,140)",
      "3 nights · 2 adults · US$1,200 total (was US$1,260)",
    ]);
  });

  it("keeps the old total on a card too long for Instagram's 80 characters by leaving out the party", () => {
    const stay = {
      checkIn: "2027-03-01",
      checkOut: "2027-03-13",
      adults: 10,
      children: 10,
      currency: "IDR",
    };
    // Intl writes "IDR" with a no-break space; the length counts it as one character.
    const subtitle = (wasMinor: string) =>
      offerCards(
        stay,
        [{ name: "Villa Five", totalMinor: "150000000000", wasMinor }],
        PAGE,
      )[0]!.subtitle.replace(/\u00a0/g, " ");
    expect(subtitle("145000000000")).toBe(
      "12 nights · IDR 1,500,000,000 total (was IDR 1,450,000,000)",
    );
    expect(subtitle("150000000000")).toBe(
      "12 nights · 10 adults, 10 children · IDR 1,500,000,000 total",
    );
  });

  it("sends nothing over a daily limit, without a handover", async () => {
    for (const limits of [{ claim: { ...claimed, repliesToday: 20 } }, { hotelToday: 500 }]) {
      const { reminders, counts, sent } = setup(limits);
      expect(await reminders.run()).toEqual({ handled: 1, over_limit: 1 });
      expect(counts).toEqual([]);
      expect(sent).toEqual([]);
    }
  });

  it("sends nothing when the hotel's Instagram isn't this chat's connection any more", async () => {
    for (const found of [null, { ...connection, id: "connection-2" }]) {
      const { reminders, sent } = setup({ found });
      expect(await reminders.run()).toEqual({ handled: 1, not_connected: 1 });
      expect(sent).toEqual([]);
    }
  });

  it("sends nothing without a live booking page", async () => {
    const { reminders, sent } = setup({ bookingPage: null });
    expect(await reminders.run()).toEqual({ handled: 1, no_booking_page: 1 });
    expect(sent).toEqual([]);
  });

  it("sends nothing when no offered room is free now, or the offer ended meanwhile", async () => {
    for (const options of [
      { gone: [FIVE, SIX] },
      { offer: storedOffer({ replacedAt: NOW }) },
      { offer: storedOffer({ expiresAt: NOW }) },
      { offer: storedOffer({ bookingReference: "VAY-1" }) },
    ]) {
      const { reminders, counts, sent } = setup(options);
      expect(await reminders.run()).toEqual({ handled: 1, not_free: 1 });
      expect(counts).toEqual([]);
      expect(sent).toEqual([]);
    }
  });

  it("sends nothing when the guest wrote or the team took over while it was checked", async () => {
    const { reminders, sent } = setup({ counted: false });
    expect(await reminders.run()).toEqual({ handled: 1, superseded: 1 });
    expect(sent).toEqual([]);
  });

  it("skips a reminder another task has, and counts a send the channel refused", async () => {
    expect(await setup({ claim: null }).reminders.run()).toEqual({ handled: 0 });
    expect(await setup({ sendFails: "window_closed" }).reminders.run()).toEqual({
      handled: 1,
      window_closed: 1,
    });
  });

  it("a reminder that fails doesn't stop the others, and a closing worker stops between them", async () => {
    const due: DueReminder[] = [
      { offerId: "broken", stage: 1 },
      { offerId: OFFER, stage: 1 },
    ];
    const failing = setup({ due, readFails: "broken" });
    expect(await failing.reminders.run()).toEqual({ handled: 2, failed: 1, sent: 1 });
    expect(failing.sent).toHaveLength(1);

    const closing = setup({ due });
    let checks = 0;
    expect(await closing.reminders.run(20, () => ++checks > 1)).toEqual({ handled: 1, sent: 1 });
    expect(closing.claims).toHaveLength(1);
  });
});
