import { describe, expect, it } from "vitest";

import {
  confirmationText,
  createBookingConfirmations,
  startBookingConfirmationWorker,
  stayDates,
  type BookedChat,
  type ConfirmationFacts,
} from "./bookingConfirmations.js";
import type { OutboundMessage } from "./channel.js";
import type { ActiveConnection } from "./store.js";

const FACTS: ConfirmationFacts = {
  firstName: "Anna",
  roomName: "Villa Five",
  checkIn: "2026-12-12",
  checkOut: "2026-12-15",
  reference: "VAY-4737A1C0",
  perk: "Free airport pickup",
};

describe("Concierge booking confirmation text (VAY-2549)", () => {
  it("thanks the guest, names the stay, the booking number and the perk", () => {
    expect(confirmationText("en", FACTS)).toBe(
      "Thank you, Anna! Villa Five is booked for Sat 12 to Tue 15 Dec.\n" +
        "Booking number VAY-4737A1C0.\n" +
        "Your confirmation is in your email.\n" +
        "Included with your offer: Free airport pickup",
    );
    expect(confirmationText("de", FACTS)).toBe(
      "Vielen Dank, Anna! Villa Five ist vom Sa., 12. bis Di., 15. Dez. gebucht.\n" +
        "Buchungsnummer VAY-4737A1C0.\n" +
        "Ihre Bestätigung finden Sie in Ihrer E-Mail.\n" +
        "Im Angebot enthalten: Free airport pickup",
    );
  });

  it("leaves out what it doesn't know: no name, several rooms, no perk", () => {
    const bare = { ...FACTS, firstName: null, roomName: null, perk: null };
    expect(confirmationText("en", bare)).toBe(
      "Thank you! Your stay is booked for Sat 12 to Tue 15 Dec.\n" +
        "Booking number VAY-4737A1C0.\n" +
        "Your confirmation is in your email.",
    );
    expect(confirmationText("de", bare)).toBe(
      "Vielen Dank! Ihr Aufenthalt ist vom Sa., 12. bis Di., 15. Dez. gebucht.\n" +
        "Buchungsnummer VAY-4737A1C0.\n" +
        "Ihre Bestätigung finden Sie in Ihrer E-Mail.",
    );
  });

  it("names both months for a stay into the next one", () => {
    expect(stayDates("2026-12-31", "2027-01-02", "en")).toBe("Thu 31 Dec to Sat 2 Jan");
    expect(stayDates("2026-12-31", "2027-01-02", "de")).toBe("Do., 31. Dez. bis Sa., 2. Jan.");
  });
});

const CONNECTION: ActiveConnection = {
  id: "11111111-1111-4111-8111-111111111111",
  propertyId: "22222222-2222-4222-8222-222222222222",
  channel: "instagram",
  externalAccountId: "17841400000000001",
  externalPageId: null,
  tokenRevision: 1,
  token: { ciphertext: Buffer.alloc(32), keyArn: "arn:aws:kms:eu-west-1:269416271598:key/test" },
};

const chat = (over: Partial<BookedChat> = {}): BookedChat => ({
  conversationId: "33333333-3333-4333-8333-333333333333",
  propertyId: CONNECTION.propertyId,
  connectionId: CONNECTION.id,
  channel: "instagram",
  externalAccountId: CONNECTION.externalAccountId,
  guestExternalId: "guest-1",
  guestKnown: true,
  windowOpen: true,
  stayAhead: true,
  facts: FACTS,
  ...over,
});

/** One confirmed booking whose chat `markBooked` gives, the hotel's switch and connection. */
function confirmations(
  booked: BookedChat | null,
  hotel: { live?: boolean; connection?: ActiveConnection | null } = {},
) {
  const sent: { guest: string; messages: readonly OutboundMessage[] }[] = [];
  let failure: "window_closed" | null = null;
  const run = createBookingConfirmations({
    confirmations: {
      due: async () => [{ offerId: "offer-1", bookingId: "booking-1" }],
      markBooked: async () => booked,
    },
    store: {
      isLive: async () => hotel.live ?? true,
      findActiveConnection: async () =>
        hotel.connection === undefined ? CONNECTION : hotel.connection,
    },
    async send(_connection, guest, _conversation, messages) {
      if (failure) return failure;
      sent.push({ guest, messages });
      return null;
    },
  });
  return {
    sent,
    run: () => run.run(),
    failNext: () => {
      failure = "window_closed";
    },
  };
}

describe("Concierge booking confirmations (VAY-2549)", () => {
  it("sends one thank-you, in English for now, while the window is open", async () => {
    const one = confirmations(chat());
    expect(await one.run()).toEqual({ booked: 1, sent: 1 });
    expect(one.sent).toEqual([
      { guest: "guest-1", messages: [{ kind: "text", text: confirmationText("en", FACTS) }] },
    ]);
  });

  it("marks the chat booked but sends nothing when it may not write", async () => {
    const cases: [ReturnType<typeof confirmations>, string][] = [
      [confirmations(chat({ windowOpen: false })), "window_closed"],
      [confirmations(chat({ guestKnown: false })), "guest_removed"],
      [confirmations(chat({ stayAhead: false })), "stay_over"],
      [confirmations(chat(), { live: false }), "not_live"],
      [confirmations(chat(), { connection: null }), "not_connected"],
      // The account was connected again: the chat belongs to its earlier connection.
      [
        confirmations(chat(), { connection: { ...CONNECTION, id: "a-new-connection" } }),
        "not_connected",
      ],
    ];
    for (const [one, outcome] of cases) {
      expect(await one.run()).toEqual({ booked: 1, [outcome]: 1 });
      expect(one.sent).toEqual([]);
    }
  });

  it("counts what the channel refused, and skips a booking another task handled", async () => {
    const refused = confirmations(chat());
    refused.failNext();
    expect(await refused.run()).toEqual({ booked: 1, window_closed: 1 });
    expect(await confirmations(null).run()).toEqual({ booked: 0 });
  });
});

describe("Concierge booking confirmations worker (VAY-2549)", () => {
  it("stops between bookings when it closes, and runs one sweep at a time", async () => {
    const marked: string[] = [];
    let release = () => {};
    let started = () => {};
    const working = new Promise<void>((resolve) => (started = resolve));
    const sweep = createBookingConfirmations({
      confirmations: {
        due: async () => [
          { offerId: "offer-1", bookingId: "booking-1" },
          { offerId: "offer-2", bookingId: "booking-2" },
        ],
        async markBooked(offerId) {
          marked.push(offerId);
          started();
          // The first booking's send takes a while; the worker closes meanwhile.
          await new Promise<void>((resolve) => (release = resolve));
          return null;
        },
      },
      store: { isLive: async () => true, findActiveConnection: async () => null },
      send: async () => null,
    });
    let runs = 0;
    const worker = startBookingConfirmationWorker({
      run: (stopped) => (runs++, sweep.run(50, stopped)),
      intervalMs: 3_600_000,
      logger: { info: () => {}, error: () => {} },
    });
    const first = worker.runNow();
    void worker.runNow();
    await working;
    const closed = worker.close();
    release();
    await Promise.all([first, closed]);
    expect(runs).toBe(1);
    expect(marked).toEqual(["offer-1"]);
  });
});
