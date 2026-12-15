import {
  paymentMethodLabel,
  paymentMethodLabelKey,
  type BookingPageLanguage,
} from "@vayada/locale-constants";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { formatBankTransferInstructions } from "../domains/financeBankTransferBooking.js";
import { GUEST_EMAIL_TEXTS } from "./bookingEmailTexts.js";
import {
  enqueueBookingLifecycleEmailJob,
  type BookingLifecycleEmailInput,
} from "./bookingEmails.js";

type Booking = BookingLifecycleEmailInput["booking"];
const LANGUAGES = Object.keys(GUEST_EMAIL_TEXTS) as BookingPageLanguage[];
/** The guest emails written in the saved page language so far. */
const TRANSLATED = [
  "final_confirmation",
  "request_received",
  "booking_accepted",
  "booking_canceled",
  "booking_updated",
  "booking_rejected",
  "booking_expired",
  "reserved_pending_payment",
  "payment_reminder",
] as const;
const free = {
  kind: "flexible",
  terms: { flexibleCancellationType: "free", freeCancellationDeadlineDays: 3 },
} as unknown as NonNullable<Booking["cancellation"]>["rooms"][number]["cancellation"];

/** A stay with everything the email can say. */
const full: Booking = {
  propertyId: "f2000000-0000-0000-0000-000000000951",
  guestBookingId: "book_001",
  bookingReference: "VAY-001",
  guestEmail: "guest@example.test",
  guestName: "Ana Silva",
  propertyName: "Hotel Alpenrose",
  checkIn: "2026-10-12",
  checkOut: "2026-10-14",
  totalAmount: "600.00",
  balanceAmount: "400.00",
  currency: "EUR",
  paymentMethod: "card",
  adults: 2,
  children: 1,
  roomCount: 2,
  accommodation: "Double + Beach Villa",
  specialRequests: "Late arrival",
  bookingMetadata: { conciergeOffer: { perk: "Welcome drink" } },
  addonLines: [
    { addonId: "a", name: "Breakfast", quantity: 2, serviceDates: ["2026-10-12"] },
    { addonId: "a", name: "Breakfast", quantity: 2, serviceDates: ["2026-10-13"] },
    { addonId: "b", name: "Airport transfer", quantity: 1, serviceDates: ["2026-10-12"] },
  ],
  cancellation: {
    checkIn: "2026-10-12",
    currency: "EUR",
    timeZone: "Europe/Berlin",
    totalMinor: "60000",
    rooms: [{ roomName: "Double", cancellation: free, subtotalMinor: "60000" }],
  },
  propertyLocation: {
    streetAddress: "Marienplatz 1",
    area: "Altstadt",
    postalCode: "80331",
    city: "Munich",
    countryCode: "DE",
    latitude: 48.137154,
    longitude: 11.576124,
    arrivalDirections: "Ring the bell.",
  },
  bookedRooms: [
    { name: "Double", attributes: { locationSource: "property" } },
    {
      name: "Beach Villa",
      attributes: {
        locationSource: "custom",
        locationAddress: "Fraunhoferstraße 5, 80469 München",
        locationPrecision: "approximate",
        locationArea: "Isarvorstadt",
        latitude: 48.1301234,
        longitude: 11.5734567,
      },
    },
  ],
};

async function email(
  pageLanguage: unknown,
  kind: BookingLifecycleEmailInput["kind"] = "final_confirmation",
  booking: Partial<Booking> = {},
): Promise<{ subject: string; text: string }> {
  let payload = "";
  await enqueueBookingLifecycleEmailJob(
    {
      async query(text: string, values?: readonly unknown[]) {
        if (text.includes("INSERT INTO platform.domain_events"))
          return { rows: [{ eventId: "event" }] as never[] };
        if (!text.includes("INSERT INTO platform.jobs")) return { rows: [] };
        payload = String(values?.[8]);
        return { rows: [{ jobId: "job", replay: false }] as never[] };
      },
    },
    {
      kind,
      occurredAt: "2026-09-01T10:00:00.000Z",
      booking: {
        ...full,
        bookingMetadata: { ...(full.bookingMetadata as object), pageLanguage },
        ...booking,
      },
    },
  );
  return JSON.parse(payload) as { subject: string; text: string };
}

describe("the guest's confirmation email in the booking page's language (VAY-2680)", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("writes the whole email in the saved language; what the hotel and the guest typed stays", async () => {
    vi.stubEnv("GUEST_EMAIL_LANGUAGES_ENABLED", "true");
    const { subject, text } = await email("de");
    expect(subject).toBe("Buchung bestätigt - VAY-001");
    expect(text).toBe(
      [
        "Hallo Ana Silva,",
        "Ihre Buchung bei Hotel Alpenrose ist bestätigt.",
        "Aufenthalt: Mo., 12. Okt. 2026 bis Mi., 14. Okt. 2026",
        "Gesamt: 600 EUR",
        "Mit Karte bezahlt: 200 EUR",
        "Fällig im Hotel: 400 EUR",
        "Zahlungsart: Karte",
        "Gäste: 2 Erwachsene, 1 Kind",
        "Zimmer: 2",
        "Unterkunft: Double + Beach Villa",
        "Inklusive mit Ihrem Angebot: Welcome drink",
        "Zusatzleistungen: Breakfast × 2 (12. Okt. – 13. Okt.), Airport transfer × 1 (Mo., 12. Okt.)",
        "Besondere Wünsche: Late arrival",
        "Stornierung: Kostenlose Stornierung bis Ende Fr., 9. Okt. 2026, Ortszeit des Hotels. Bei einer späteren Stornierung zahlen Sie den Gesamtbetrag (600 EUR).",
        "Hier wohnen Sie:\nHotel Alpenrose · Double\nMarienplatz 1, Altstadt, 80331 Munich, Deutschland\nHinweise zur Anreise: Ring the bell.\nIn Google Maps öffnen: https://www.google.com/maps/dir/?api=1&destination=48.137154,11.576124",
        "Beach Villa\nFraunhoferstraße 5, 80469 München\nAuf der Buchungsseite war nur das Gebiet angegeben: Isarvorstadt. Oben steht die genaue Adresse.\nIn Google Maps öffnen: https://www.google.com/maps/dir/?api=1&destination=48.1301234,11.5734567",
        "Buchungsreferenz: VAY-001",
        "Wir freuen uns auf Sie!",
      ].join("\n\n"),
    );
  });

  it("writes the request emails in the saved language (VAY-2707)", async () => {
    vi.stubEnv("GUEST_EMAIL_LANGUAGES_ENABLED", "true");
    const received = await email("de", "request_received");
    expect(received).toMatchObject({
      subject: "Buchungsanfrage erhalten - VAY-001",
      text: [
        "Hallo Ana Silva,",
        "Ihre Buchungsanfrage für Hotel Alpenrose ist bei uns eingegangen.",
        "Aufenthalt: Mo., 12. Okt. 2026 bis Mi., 14. Okt. 2026",
        "Wir prüfen Ihre Anfrage und melden uns so schnell wie möglich bei Ihnen.",
        "Buchungsreferenz: VAY-001",
      ].join("\n\n"),
    });
    const accepted = await email("de", "booking_accepted");
    expect(accepted.subject).toBe("Buchungsanfrage angenommen - VAY-001");
    const confirmed = (await email("de", "final_confirmation")).text.split("\n\n");
    // The same details and closing as "Booking confirmed", after its own opening.
    expect(accepted.text.split("\n\n")).toEqual([
      "Hallo Ana Silva,",
      "Ihre Buchungsanfrage für Hotel Alpenrose wurde angenommen. Ihre Buchung ist damit bestätigt.",
      ...confirmed.slice(2),
    ]);
    // Decision 308: English says so too, and ends as "Booking confirmed" does.
    const english = (await email(undefined, "booking_accepted")).text.split("\n\n");
    expect(english[1]).toBe(
      "We've accepted your booking request for Hotel Alpenrose. Your booking is now confirmed.",
    );
    expect(english.at(-1)).toBe("We look forward to welcoming you!");

    // Indonesian keeps "received" apart from "accepted": both would be "diterima".
    expect((await email("id", "request_received")).subject).toBe(
      "Permintaan pemesanan terkirim - VAY-001",
    );
    expect((await email("id", "booking_accepted")).subject).toBe(
      "Permintaan pemesanan disetujui - VAY-001",
    );
  });

  it("adds decision 310's sentences in English too", async () => {
    const lines = async (
      kind: BookingLifecycleEmailInput["kind"],
      booking: Partial<Booking>,
      extra = {},
    ) => {
      let payload = "";
      await enqueueBookingLifecycleEmailJob(
        {
          async query(text: string, values?: readonly unknown[]) {
            if (text.includes("INSERT INTO platform.domain_events"))
              return { rows: [{ eventId: "event" }] as never[] };
            if (!text.includes("INSERT INTO platform.jobs")) return { rows: [] };
            payload = String(values?.[8]);
            return { rows: [{ jobId: "job", replay: false }] as never[] };
          },
        },
        {
          kind,
          occurredAt: "2026-09-01T10:00:00.000Z",
          booking: { ...full, bookingMetadata: {}, ...booking },
          ...extra,
        },
      );
      return (JSON.parse(payload) as { text: string }).text.split("\n\n");
    };
    expect((await lines("booking_rejected", { paymentMethod: "card" }))[1]).toBe(
      "We couldn't accept your booking request for Hotel Alpenrose. Any authorization hold on your card has been released.",
    );
    expect((await lines("booking_rejected", { paymentMethod: "pay_at_property" }))[1]).toBe(
      "We couldn't accept your booking request for Hotel Alpenrose.",
    );
    expect(
      (await lines("booking_expired", { paymentMethod: "pay_at_property" })).slice(1, 3),
    ).toEqual(["Your booking for Hotel Alpenrose has expired.", "Nothing has been charged."]);
    expect(
      (
        await lines(
          "extras_declined",
          {},
          {
            extras: {
              items: [{ name: "Late check-out", amountMinor: "0" }],
              totalMinor: "0",
              currency: "EUR",
            },
          },
        )
      )[1],
    ).toBe(
      "We can't offer this extra for your stay at Hotel Alpenrose: Late check-out. Nothing has been charged.",
    );
  });

  it("writes one adult and one child in the singular in English", async () => {
    const guests = async (adults: number, children: number) =>
      (await email(undefined, "final_confirmation", { adults, children })).text
        .split("\n\n")
        .find((line) => line.startsWith("Guests: "));
    expect(await guests(1, 1)).toBe("Guests: 1 adult, 1 child");
    expect(await guests(2, 0)).toBe("Guests: 2 adults, 0 children");
    expect(await guests(3, 2)).toBe("Guests: 3 adults, 2 children");
  });

  it("writes the cancellation and the change in the saved language (VAY-2707)", async () => {
    vi.stubEnv("GUEST_EMAIL_LANGUAGES_ENABLED", "true");
    const send = async (kind: BookingLifecycleEmailInput["kind"], extra: object) => {
      let payload = "";
      await enqueueBookingLifecycleEmailJob(
        {
          async query(text: string, values?: readonly unknown[]) {
            if (text.includes("INSERT INTO platform.domain_events"))
              return { rows: [{ eventId: "event" }] as never[] };
            if (!text.includes("INSERT INTO platform.jobs")) return { rows: [] };
            payload = String(values?.[8]);
            return { rows: [{ jobId: "job", replay: false }] as never[] };
          },
        },
        {
          kind,
          occurredAt: "2026-09-01T10:00:00.000Z",
          booking: { ...full, bookingMetadata: { pageLanguage: "de" } },
          ...extra,
        },
      );
      return JSON.parse(payload) as { subject: string; text: string };
    };
    const byGuest = await send("booking_canceled", {
      transition: {
        eventType: "guest_booking.canceled",
        toStatus: "canceled",
        reason: "guest_cancellation",
      },
      cancellationMoney: {
        currency: "IDR",
        paidMinor: "150000000",
        refundMinor: "112500000",
        feeMinor: "37500000",
      },
    });
    expect(byGuest).toEqual({
      ...byGuest,
      subject: "Buchung storniert - VAY-001",
      text: [
        "Hallo Ana Silva,",
        "Sie haben Ihre Buchung bei Hotel Alpenrose storniert.",
        "Sie erhalten eine teilweise Rückerstattung von 1.125.000 IDR (75%).",
        "Aufenthalt: Mo., 12. Okt. 2026 bis Mi., 14. Okt. 2026",
        "Buchungsreferenz: VAY-001",
      ].join("\n\n"),
    });
    const byHotel = await send("booking_canceled", {
      guestMessage: "Leider ein Wasserschaden.\r\nEntschuldigung!",
    });
    expect(byHotel.text.split("\n\n").slice(1, 3)).toEqual([
      "Ihre Buchung bei Hotel Alpenrose wurde von uns storniert.",
      "Nachricht von uns:\nLeider ein Wasserschaden.\nEntschuldigung!",
    ]);
    const updated = await send("booking_updated", { guestMessage: "New dates as agreed." });
    expect(updated.subject).toBe("Buchung geändert - VAY-001");
    expect(updated.text).toContain(
      "\n\nIhre Buchung bei Hotel Alpenrose wurde von uns geändert.\n\n",
    );
    expect(updated.text).toContain(
      "\n\nNachricht von uns:\nNew dates as agreed.\n\nBuchungsreferenz",
    );
  });

  it("writes the payment, expiry, decline and extras emails in the saved language (VAY-2707)", async () => {
    vi.stubEnv("GUEST_EMAIL_LANGUAGES_ENABLED", "true");
    const send = async (
      kind: BookingLifecycleEmailInput["kind"],
      extra: object = {},
      booking: Partial<Booking> = {},
    ) => {
      let payload = "";
      await enqueueBookingLifecycleEmailJob(
        {
          async query(text: string, values?: readonly unknown[]) {
            if (text.includes("INSERT INTO platform.domain_events"))
              return { rows: [{ eventId: "event" }] as never[] };
            if (!text.includes("INSERT INTO platform.jobs")) return { rows: [] };
            payload = String(values?.[8]);
            return { rows: [{ jobId: "job", replay: false }] as never[] };
          },
        },
        {
          kind,
          occurredAt: "2026-09-01T10:00:00.000Z",
          booking: {
            ...full,
            totalAmount: "4500000.00",
            balanceAmount: "4500000.00",
            currency: "IDR",
            propertyTimeZone: "Asia/Makassar",
            paymentMethod: "bank_transfer",
            bookingMetadata: { pageLanguage: "de", targetSource: "pricing_quote_draft" },
            ...booking,
          },
          ...extra,
        },
      );
      return JSON.parse(payload) as Record<string, unknown> & { subject: string; text: string };
    };
    const pending = await send("reserved_pending_payment", {
      paymentDeadlineAt: "2026-09-03T04:00:00.000Z",
    });
    expect(pending).toMatchObject({
      subject: "Ihr Zimmer ist bis zur Zahlungsfrist reserviert - VAY-001",
      guestLanguage: "de",
      requiresBankTransferInstructions: true,
      text: [
        "Hallo Ana Silva,",
        "Ihr Zimmer bei Hotel Alpenrose ist für Sie reserviert, während wir auf Ihre Überweisung warten.",
        "Zu zahlender Betrag: 4.500.000 IDR",
        "Zahlungsfrist: Do., 3. Sept. 2026, 12:00 GMT+8",
        "Bitte geben Sie bei der Zahlung Ihre Buchungsreferenz an: VAY-001",
        "Das Hotel bestätigt Ihre Buchung, sobald Ihre Zahlung eingegangen ist. Geht sie nicht bis zum Ablauf der Frist ein, verfällt die Buchung und das Zimmer wird wieder freigegeben.",
      ].join("\n\n"),
    });
    const paypal = await send(
      "reserved_pending_payment",
      {},
      {
        paymentMethod: "paypal",
        bookingMetadata: {
          pageLanguage: "de",
          targetSource: "pricing_quote_draft",
          paymentInstructions: { paypalEmail: "pay@hotel.test" },
        },
      },
    );
    expect(paypal.text).toContain("auf Ihre PayPal-Zahlung warten.\n\nZu zahlender Betrag");
    expect(paypal.text).toContain("Bitte senden Sie den Betrag per PayPal an pay@hotel.test.");
    expect(paypal.text).toContain("Zahlungsfrist: so bald wie möglich");
    expect(paypal).not.toHaveProperty("guestLanguage");
    const reminder = await send("payment_reminder", {
      paymentDeadlineAt: "2026-09-03T04:00:00.000Z",
    });
    expect(reminder.subject).toBe("Erinnerung: Ihre Überweisung ist fällig - VAY-001");
    expect(reminder.text.split("\n\n").at(-1)).toBe(
      "Falls Ihre Überweisung zu spät eingehen könnte, wenden Sie sich bitte an Hotel Alpenrose.",
    );
    const expired = await send("booking_expired");
    expect(expired.text.split("\n\n").slice(1, 5)).toEqual([
      "Ihre Buchung bei Hotel Alpenrose ist abgelaufen.",
      "Ihre Zahlung ist nicht bis zum Ablauf der Frist eingegangen, daher ist das Zimmer nicht mehr reserviert.",
      "Es wurde nichts berechnet.",
      "Falls Sie bereits bezahlt haben, wenden Sie sich bitte an Hotel Alpenrose.",
    ]);
    // Decision 310: a request that simply ran out says so too; a declined card request says its hold is gone.
    expect(
      (
        await send(
          "booking_expired",
          {},
          { paymentMethod: "pay_at_property", bookingMetadata: { pageLanguage: "de" } },
        )
      ).text
        .split("\n\n")
        .slice(1, 3),
    ).toEqual(["Ihre Buchung bei Hotel Alpenrose ist abgelaufen.", "Es wurde nichts berechnet."]);
    expect(
      (await send("booking_rejected", {}, { paymentMethod: "card" })).text.split("\n\n")[1],
    ).toBe(
      "Ihre Buchungsanfrage bei Hotel Alpenrose konnten wir leider nicht annehmen. Die Autorisierung auf Ihrer Karte wurde freigegeben.",
    );
    const declined = await send("booking_rejected", { guestMessage: "Leider ausgebucht." });
    expect(declined.subject).toBe("Zu Ihrer Buchungsanfrage - VAY-001");
    expect(declined.text.split("\n\n").slice(1, 3)).toEqual([
      "Ihre Buchungsanfrage bei Hotel Alpenrose konnten wir leider nicht annehmen.",
      "Nachricht von uns:\nLeider ausgebucht.",
    ]);
    const extras = {
      extras: {
        items: [
          { name: "Airport transfer", amountMinor: "25000000" },
          { name: "Breakfast", amountMinor: "12550" },
        ],
        totalMinor: "25012550",
        currency: "IDR",
      },
    };
    const extrasOk = await send("extras_accepted", extras);
    expect(extrasOk.text.split("\n\n").slice(1, 4)).toEqual([
      "Ihre Zusatzleistungen für Ihren Aufenthalt bei Hotel Alpenrose sind bestätigt:",
      "- Airport transfer: 250.000 IDR\n- Breakfast: 125,50 IDR",
      "Sie zahlen 250.125,50 IDR im Hotel. Es wurde nichts berechnet.",
    ]);
    const oneExtra = await send("extras_declined", {
      extras: {
        items: [{ name: "Late check-out", amountMinor: "0" }],
        totalMinor: "0",
        currency: "IDR",
      },
    });
    expect(oneExtra.text.split("\n\n")[1]).toBe(
      "Diese Zusatzleistung können wir für Ihren Aufenthalt bei Hotel Alpenrose leider nicht anbieten: Late check-out. Es wurde nichts berechnet.",
    );
    const extrasNo = await send("extras_declined", { ...extras, guestMessage: "Shuttle is full." });
    expect(extrasNo.text.split("\n\n").slice(1, 3)).toEqual([
      "Diese Zusatzleistungen können wir für Ihren Aufenthalt bei Hotel Alpenrose leider nicht anbieten: Airport transfer, Breakfast. Es wurde nichts berechnet.",
      "Nachricht von uns:\nShuttle is full.",
    ]);
    // English bank transfer jobs carry no language: the bank details stay English when sent.
    vi.unstubAllEnvs();
    expect(await send("reserved_pending_payment")).not.toHaveProperty("guestLanguage");
  });

  it("labels the hotel's bank details in the guest's language; the details stay as typed", () => {
    const details = {
      accountHolder: "Villa Kelapa PT",
      bankName: "Bank Mandiri",
      accountType: "account_number",
      accountNumber: "1234567890",
      bicSwift: "BMRIIDJA",
      instructions: "Please add your booking reference.",
    } as never;
    const { bank, line } = GUEST_EMAIL_TEXTS.fr;
    expect(formatBankTransferInstructions(details, { ...bank, line })).toBe(
      [
        "Titulaire du compte : Villa Kelapa PT",
        "Banque : Bank Mandiri",
        "Numéro de compte : 1234567890",
        "SWIFT/BIC : BMRIIDJA",
        "Please add your booking reference.",
      ].join("\n"),
    );
    expect(formatBankTransferInstructions(details, GUEST_EMAIL_TEXTS.en.bank)).toBe(
      [
        "Account holder: Villa Kelapa PT",
        "Bank: Bank Mandiri",
        "Account number: 1234567890",
        "SWIFT/BIC: BMRIIDJA",
        "Please add your booking reference.",
      ].join("\n"),
    );
  });

  it("leaves no English line in any other language, with and without the optional parts", async () => {
    vi.stubEnv("GUEST_EMAIL_LANGUAGES_ENABLED", "true");
    const bare: Partial<Booking> = {
      guestName: null,
      propertyName: null,
      paymentMethod: "pay_at_property",
      adults: 1,
      children: 0,
      addonLines: [],
      accommodation: null,
      specialRequests: null,
    };
    for (const [kind, booking] of TRANSLATED.flatMap((kind) => [
      [kind, {}],
      [kind, bare],
    ]) as Array<[BookingLifecycleEmailInput["kind"], Partial<Booking>]>) {
      const english = await email("en", kind, booking);
      // The same words in another language: the hotel's name, the address, the reference.
      const typed = /^(Hotel Alpenrose · Double|Beach Villa|Fraunhoferstraße 5, 80469 München|)$/;
      for (const language of LANGUAGES.filter((code) => code !== "en")) {
        const other = await email(language, kind, booking);
        expect(other.subject, `${kind} ${language}`).not.toBe(english.subject);
        const lines = other.text.split("\n").filter((line) => !typed.test(line));
        expect(
          lines.filter((line) => english.text.split("\n").includes(line)),
          `${kind} ${language}`,
        ).toEqual(
          ["es", "id"].includes(language) &&
            ["final_confirmation", "booking_accepted", "booking_updated"].includes(kind)
            ? ["Total: 600 EUR"]
            : [],
        );
        expect(other.text.split("\n"), `${kind} ${language}`).toHaveLength(
          english.text.split("\n").length,
        );
        expect(other.text, `${kind} ${language}`).not.toMatch(/undefined|null|[{}]/);
      }
    }
  });

  it("stays in English while the setting is off, without a language, and for a language the page doesn't have", async () => {
    const english = await email(undefined);
    expect(english.subject).toBe("Booking confirmed - VAY-001");
    expect(english.text).toBe(
      [
        "Hi Ana Silva,",
        "Your booking at Hotel Alpenrose is confirmed.",
        "Stay: Mon, 12 Oct 2026 to Wed, 14 Oct 2026",
        "Total: 600 EUR",
        "Paid by card: 200 EUR",
        "Due at the hotel: 400 EUR",
        "Payment method: Card",
        "Guests: 2 adults, 1 child",
        "Rooms: 2",
        "Accommodation: Double + Beach Villa",
        "Included with your offer: Welcome drink",
        "Add-ons: Breakfast × 2 (12 Oct – 13 Oct), Airport transfer × 1 (Mon 12 Oct)",
        "Special requests: Late arrival",
        "Cancellation: Free cancellation until the end of Fri, 9 Oct 2026, hotel time. If you cancel after that, you pay the full amount (600 EUR).",
        "Where you'll stay:\nHotel Alpenrose · Double\nMarienplatz 1, Altstadt, 80331 Munich, Germany\nArrival directions: Ring the bell.\nOpen in Google Maps: https://www.google.com/maps/dir/?api=1&destination=48.137154,11.576124",
        "Beach Villa\nFraunhoferstraße 5, 80469 München\nYour booking page showed the area, Isarvorstadt. This is the exact address.\nOpen in Google Maps: https://www.google.com/maps/dir/?api=1&destination=48.1301234,11.5734567",
        "Booking reference: VAY-001",
        "We look forward to welcoming you!",
      ].join("\n\n"),
    );
    expect(await email("de")).toEqual(english);
    vi.stubEnv("GUEST_EMAIL_LANGUAGES_ENABLED", "true");
    for (const language of [undefined, null, "", "en", "ja", "DE", "__proto__", 3, { de: 1 }])
      expect(await email(language), String(language)).toEqual(english);
  });

  it("writes amounts in the language's own style, without empty cents (decision 302)", async () => {
    const amounts = async (language: string) =>
      (
        await email(language, "final_confirmation", {
          totalAmount: "4500000.00",
          balanceAmount: "4499873.50",
          currency: "IDR",
          paymentMethod: "pay_at_property",
          cancellation: null,
        })
      ).text
        .split("\n\n")
        .slice(3, 5);
    expect(await amounts("en")).toEqual(["Total: 4,500,000 IDR", "Balance: 4,499,873.50 IDR"]);
    vi.stubEnv("GUEST_EMAIL_LANGUAGES_ENABLED", "true");
    expect(await amounts("de")).toEqual([
      "Gesamt: 4.500.000 IDR",
      "Offener Betrag: 4.499.873,50 IDR",
    ]);
    expect(await amounts("fr")).toEqual([
      "Total : 4\u202f500\u202f000 IDR",
      "Reste à payer : 4\u202f499\u202f873,50 IDR",
    ]);
  });

  it("keeps the hotel's emails in English", async () => {
    const kinds = [
      "host_new_booking",
      "host_review_required",
      "host_payment_pending",
      "host_payment_expired",
      "host_booking_canceled",
      "host_request_expired",
    ] as const;
    const before = await Promise.all(kinds.map((kind) => email(undefined, kind)));
    vi.stubEnv("GUEST_EMAIL_LANGUAGES_ENABLED", "true");
    expect(await Promise.all(kinds.map((kind) => email("de", kind)))).toEqual(before);
  });

  it("says what the booking page says, in every language", () => {
    for (const language of LANGUAGES) {
      const page = JSON.parse(
        readFileSync(
          new URL(`../../../booking-web/messages/${language}.json`, import.meta.url),
          "utf8",
        ),
      );
      const { cancelLine, labels, payment, refundLine } = GUEST_EMAIL_TEXTS[language];
      // VAY-2476: the cancellation email's money line, as the cancel preview words it.
      for (const [key, words] of Object.entries(refundLine))
        expect(page.myBooking[key], `${language} ${key}`).toBe(words);
      // VAY-2392: the cancellation line, part by part.
      expect(Object.keys(cancelLine)).toEqual(Object.keys(GUEST_EMAIL_TEXTS.en.cancelLine));
      for (const [key, words] of Object.entries(cancelLine))
        expect(
          key.split(".").reduce((node, part) => node?.[part], page.confirmation.cancelLine),
          `${language} ${key}`,
        ).toBe(words);
      expect(
        {
          total: labels.total,
          paidByCard: labels.paidByCard,
          dueAtHotel: labels.dueAtHotel,
          guests: labels.guests,
          perkIncluded: labels.withOffer,
          addons: labels.addons,
          payAtProperty: payment.payAtProperty,
          where: labels.where,
          specialRequests: labels.specialRequests,
        },
        language,
      ).toEqual({
        total: page.confirmation.total,
        paidByCard: page.confirmation.paidByCard,
        dueAtHotel: page.confirmation.dueAtHotel,
        guests: page.confirmation.guests,
        perkIncluded: page.confirmation.perkIncluded,
        addons: page.confirmation.addons,
        payAtProperty: page.payment.payAtProperty,
        where: page.roomPlace.title,
        specialRequests: page.guestDetails.specialRequests,
      });
    }
  });

  it("names the other payment methods in English as the PMS does", () => {
    for (const method of [
      "card",
      "credit_card",
      "bank_transfer",
      "cash",
      "manual_card",
      "paypal",
      "xendit",
      null,
    ])
      expect(GUEST_EMAIL_TEXTS.en.payment[paymentMethodLabelKey(method)]).toBe(
        paymentMethodLabel(method),
      );
  });
});
