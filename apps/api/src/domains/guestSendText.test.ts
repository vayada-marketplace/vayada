import { describe, expect, it, vi } from "vitest";

import {
  GUEST_SEND_TEXT_REFUSALS,
  guestSendTextRefusal,
  holdsLinkOrBankDetails,
  holdsNonHotelContact,
  visibleText,
} from "./guestSendText.js";

describe("public text: links and bank details (VAY-2532)", () => {
  it.each([
    "See https://example.com for our offers.",
    "Book direct at http://hotel.example/rooms",
    "Find us at www.example.com",
    "Our offers: example.com/summer",
    // A bare domain is a link too, in any form a reader can type in.
    "Book direct next time at ourhotel.com for 10% off.",
    "Visit ourhotel.de next time.",
    "Book at OURHOTEL.COM",
    "Our site hotel.co.id has the offers.",
    "See example.com?ref=review",
    "Pay to IBAN DE89 3704 0044 0532 0130 00 please.",
    "DE89370400440532013000",
    // An IBAN in a sentence, with no word that names it, and with more words after it.
    "Please pay the deposit to DE89 3704 0044 0532 0130 00 before arrival.",
    "Transfer to GB82 WEST 1234 5698 7654 32 and we will confirm.",
    "Our account number is 1234567890.",
    "Bank transfer to rekening 123-456-7890.",
    "Kontonummer: 0532013000",
    "Send it to 0532013000, our account number.",
    // Invisible characters hide nothing.
    "Book at ourhotel​.com/offer",
    "Pay to DE89​3704​0044​0532​0130​00 please.",
  ])("refuses %s", (text) => {
    expect(holdsLinkOrBankDetails(text)).toBe(true);
  });

  it.each([
    "Thank you for your Booking.com review, we hope to see you again!",
    "Thanks for staying with us via Airbnb.com and Expedia.com.",
    "We fixed the shower in room 12 and added 2 towels.",
    "Check-in is from 14:00, check-out until 11:00.",
    "We were open 365 days in 2026 and welcomed 12,345 guests.",
    "Thank you for staying 3 nights with us. Dear Test Guest, welcome back anytime.",
    "We loved hosting you.It was a pleasure.",
    "e.g. breakfast, a.m. and p.m. are all fine.",
    // An IBAN-looking code that fails the checksum is not bank details.
    "Your voucher code is GB00 AAAA 1111 2222 3333.",
    // "account" and "bank" alone name no bank details.
    "We took your comments into account; call us on 0171 2345678.",
    "We were full over the bank holiday, 2026-12-05 to 2026-12-07.",
    // An email address is left to the contact check.
    "Write to us at info@ourhotel.com.",
  ])("lets %s through", (text) => {
    expect(holdsLinkOrBankDetails(text)).toBe(false);
  });

  it("reads text as a reader sees it", () => {
    expect(visibleText("our​hotel⁠.ｃｏｍ")).toBe("ourhotel.com");
  });
});

/** A database that answers the hotel's own contacts, and the booking check with `found`. */
const client = (
  found: boolean,
  hotel: { email: string | null; phone_digits: string }[] = [],
  /** The conversation's booking's OTA reservation numbers (VAY-2644). */
  codes: (string | null)[] = [],
) => ({
  query: vi.fn(async (sql: string) =>
    sql.includes("guest_bookings")
      ? { rows: [{ found }], rowCount: 1 }
      : sql.includes("channel_booking_mappings")
        ? { rows: codes.map((code) => ({ code })), rowCount: codes.length }
        : { rows: hotel, rowCount: hotel.length },
  ),
});

describe("public text: no contact details but the hotel's own (VAY-2532)", () => {
  const hotel = [
    { email: "info@ourhotel.com", phone_digits: "" },
    { email: null, phone_digits: "6281234567890" },
    { email: "inbox@mail.ourhotel.com", phone_digits: "" },
  ];

  it("refuses an address or a number that isn't the hotel's, reading no booking", async () => {
    for (const text of [
      "Write to anna.keller@example.test about it.",
      "Call our manager on 0171 2345678.",
    ]) {
      const db = client(false, hotel);
      await expect(holdsNonHotelContact(db as never, "p", text)).resolves.toBe(true);
      expect(db.query).toHaveBeenCalledTimes(1);
      expect(String(db.query.mock.calls[0]![0])).not.toMatch(/guest_bookings|booking_guests/);
    }
  });

  it("lets the hotel's own through, and dates are no phone numbers", async () => {
    for (const text of [
      "Write to info@ourhotel.com or INBOX@mail.ourhotel.com.",
      "Call us on +62 812-3456-7890 any time.",
      "See you again from 05.12.2026 or 2027-01-15.",
    ])
      await expect(holdsNonHotelContact(client(false, hotel) as never, "p", text)).resolves.toBe(
        false,
      );
    const db = client(false, hotel);
    await expect(holdsNonHotelContact(db as never, "p", "Thank you!")).resolves.toBe(false);
    expect(db.query).not.toHaveBeenCalled();
  });
});

describe("guestSendTextRefusal", () => {
  it("refuses a public text with a link before reading anything", async () => {
    const db = client(false);
    await expect(
      guestSendTextRefusal(db as never, {
        propertyId: "p",
        threadId: null,
        texts: ["Visit www.example.com"],
        public: true,
      }),
    ).resolves.toBe("public_link_or_bank");
    expect(db.query).not.toHaveBeenCalled();
  });

  it("refuses a public text with a guest's address before the booking check, which never runs", async () => {
    const db = client(true);
    await expect(
      guestSendTextRefusal(db as never, {
        propertyId: "p",
        threadId: null,
        texts: ["Thanks! Anna can be reached at anna@example.test."],
        public: true,
      }),
    ).resolves.toBe("public_contact");
    expect(db.query).toHaveBeenCalledTimes(1);
  });

  it("refuses another booking's reference in a public text", async () => {
    await expect(
      guestSendTextRefusal(client(true) as never, {
        propertyId: "p",
        threadId: null,
        texts: ["Your booking PMS-25320000AA01 is noted."],
        public: true,
      }),
    ).resolves.toBe("other_booking_details");
  });

  // The coordinator's call of 12-08: a message an AI change sends is held to the same rules, with
  // its own words; only the conversation's own booking references pass.
  it("refuses a link, bank details or another's contact in a private message, in its own words", async () => {
    const hotel = [{ email: "info@ourhotel.com", phone_digits: "" }];
    const refusal = (text: string, found = false) =>
      guestSendTextRefusal(client(found, hotel) as never, {
        propertyId: "p",
        threadId: "t",
        texts: [text],
        public: false,
      });
    await expect(refusal("Your booking: www.example.com/b/ABC")).resolves.toBe(
      "message_link_or_bank",
    );
    await expect(refusal("Pay to IBAN DE89 3704 0044 0532 0130 00 please.")).resolves.toBe(
      "message_link_or_bank",
    );
    await expect(refusal("Write to other.guest@example.com")).resolves.toBe("message_contact");
    await expect(refusal("Call our driver on 0171 2345678.")).resolves.toBe("message_contact");
    // The hotel's own contact passes; the booking check then decides.
    await expect(refusal("Write to info@ourhotel.com any time.")).resolves.toBeNull();
    await expect(refusal("Your booking PMS-25320000AA01 is noted.", true)).resolves.toBe(
      "other_booking_details",
    );
  });

  it("checks a private message's booking references against its own conversation", async () => {
    const db = client(false);
    await expect(
      guestSendTextRefusal(db as never, {
        propertyId: "p",
        threadId: "t",
        texts: ["Your booking PMS-25320000AA01 is confirmed."],
        public: false,
      }),
    ).resolves.toBeNull();
    const calls = db.query.mock.calls as unknown as [string, readonly unknown[]][];
    const bookingCheck = calls.find(([sql]) => sql.includes("guest_bookings"));
    expect(bookingCheck?.[1]).toContain("t");
  });

  it("reads nothing for empty or invisible texts", async () => {
    const db = client(true);
    await expect(
      guestSendTextRefusal(db as never, {
        propertyId: "p",
        threadId: null,
        texts: [" ", "​‍"],
        public: true,
      }),
    ).resolves.toBeNull();
    expect(db.query).not.toHaveBeenCalled();
  });
});

describe("a message may name its own booking's OTA reservation number (VAY-2644)", () => {
  const hotel = [{ email: null, phone_digits: "6281234567890" }];
  const message = (text: string, codes: (string | null)[], db = client(false, hotel, codes)) =>
    guestSendTextRefusal(db as never, {
      propertyId: "p",
      threadId: "t",
      texts: [text],
      public: false,
    });

  it("lets the conversation's own booking's number through, exactly or written in groups", async () => {
    await expect(
      message("Your Booking.com reservation 5012345678 is confirmed.", ["5012345678"]),
    ).resolves.toBeNull();
    await expect(
      message("Reservation 5012 345 678 is confirmed.", ["5012345678"]),
    ).resolves.toBeNull();
    // Digits next to it are read on their own: the number isn't joined to them.
    for (const text of [
      "Reservation 5012345678 (2 adults, 3 nights) is confirmed.",
      "Reservation 5012345678 / 2 rooms.",
      "Reservation 5012345678 – 20–23 December.",
      "Reservations 5012345678 and 5012345678 are the same.",
    ])
      await expect(message(text, ["5012345678"])).resolves.toBeNull();
    // The hotel's own number still passes beside it.
    await expect(
      message("Reservation 5012345678; call us on +62 812-3456-7890.", ["5012345678"]),
    ).resolves.toBeNull();
    const db = client(false, hotel, ["5012345678"]);
    await message("Reservation 5012345678.", ["5012345678"], db);
    const read = (db.query.mock.calls as unknown as [string, readonly unknown[]][]).find(([sql]) =>
      sql.includes("channel_booking_mappings"),
    );
    expect(read?.[1]).toEqual(["p", "t"]);
  });

  it("refuses every other digit run as a phone number", async () => {
    await expect(
      message("Reservation 5012345678; call our driver on 0171 2345678.", ["5012345678"]),
    ).resolves.toBe("message_contact");
    // A phone number written right after it is still one.
    await expect(message("Reservation 5012345678 0171 2345678.", ["5012345678"])).resolves.toBe(
      "message_contact",
    );
    // Not exactly the number: one digit more on either side, or another booking's.
    await expect(message("Reservation 15012345678.", ["5012345678"])).resolves.toBe(
      "message_contact",
    );
    await expect(message("Reservation 50123456789.", ["5012345678"])).resolves.toBe(
      "message_contact",
    );
    await expect(message("Reservation 5099999999.", ["5012345678"])).resolves.toBe(
      "message_contact",
    );
  });

  it("refuses the number when the booking has none stored", async () => {
    await expect(message("Your reservation 5012345678.", [])).resolves.toBe("message_contact");
    await expect(message("Your reservation 5012345678.", [null])).resolves.toBe("message_contact");
  });

  it("a public text never reads a booking's number, and refuses it", async () => {
    const db = client(false, hotel, ["5012345678"]);
    await expect(
      guestSendTextRefusal(db as never, {
        propertyId: "p",
        threadId: null,
        texts: ["Thanks! Reservation 5012345678."],
        public: true,
      }),
    ).resolves.toBe("public_contact");
    expect(
      (db.query.mock.calls as unknown as [string][]).some(([sql]) =>
        sql.includes("channel_booking_mappings"),
      ),
    ).toBe(false);
  });

  it("reads no number when the message holds no digit run", async () => {
    const db = client(false, hotel, ["5012345678"]);
    await expect(message("See you on Friday!", ["5012345678"], db)).resolves.toBeNull();
    expect(
      (db.query.mock.calls as unknown as [string][]).some(([sql]) =>
        sql.includes("channel_booking_mappings"),
      ),
    ).toBe(false);
  });
});

describe("vayada's words for a refused message (VAY-2532)", () => {
  it("tells the AI app that a person can add the details in vayada's Inbox", () => {
    expect(GUEST_SEND_TEXT_REFUSALS.message_contact).toMatch(
      /person can add them in vayada's Inbox/,
    );
    expect(GUEST_SEND_TEXT_REFUSALS.message_link_or_bank).toMatch(
      /person can add them in vayada's Inbox/,
    );
  });
});
