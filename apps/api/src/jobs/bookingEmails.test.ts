import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import type { QueryResultRow } from "pg";

import {
  BOOKING_EMAIL_QUEUE,
  BOOKING_FINAL_CONFIRMATION_EMAIL_JOB_TYPE,
  BOOKING_RESERVED_PENDING_PAYMENT_EMAIL_JOB_TYPE,
  PMS_MANUAL_BOOKING_CREATED_REASON,
  REFUND_LINE_TEXT,
  bookedAddonsText,
  bookingLifecycleEmailJobKey,
  enqueueBookingLifecycleEmailJob,
  enqueueBookingTransitionNotifications,
  type BookingLifecycleEmailInput,
  type BookingLifecycleTransition,
} from "./bookingEmails.js";

describe("booked extras in booking emails (VAY-2428)", () => {
  const line = (addonId: string, name: string, quantity: number, serviceDates: string[] = []) => ({
    addonId,
    name,
    quantity,
    serviceDates,
  });
  it("lists an extra booked for every night once, with its days", () => {
    expect(
      bookedAddonsText([
        line("breakfast", "Breakfast", 2, ["2026-11-01"]),
        line("breakfast", "Breakfast", 2, ["2026-11-02"]),
        line("transfer", "Airport transfer", 1, ["2026-11-01"]),
        line("late", "Late check-out", 1),
      ]),
    ).toBe("Breakfast × 2 (1 Nov – 2 Nov), Airport transfer × 1 (Sun 1 Nov), Late check-out × 1");
  });
  it("names separate days apart, adds up older lines that differ, and says nothing without extras", () => {
    expect(
      bookedAddonsText([
        line("spa", "Spa", 1, ["2026-11-03"]),
        line("spa", "Spa", 2, ["2026-11-01"]),
      ]),
    ).toBe("Spa × 3 (Sun 1 Nov · Tue 3 Nov)");
    expect(bookedAddonsText([])).toBeNull();
    expect(bookedAddonsText(null)).toBeNull();
  });
});

describe("booking lifecycle email jobs", () => {
  it("rejects unverified booking money before serializing or queueing email", async () => {
    const target = createTargetEmailStore();
    const input = bookingEmailInput({ kind: "final_confirmation" });
    input.booking.bookingMetadata = { airbnbMoneyStatus: "unverified" };
    await expect(enqueueBookingLifecycleEmailJob(target, input)).rejects.toThrow(
      "booking_amount_unverified",
    );
    expect(target.calls).toHaveLength(0);
  });
  it("suppresses transition notifications with unverified booking money", async () => {
    const target = createTargetEmailStore({ bookingMetadata: { airbnbMoneyStatus: "unverified" } });
    expect(
      await enqueueBookingTransitionNotifications(target, {
        propertyId: "f2000000-0000-0000-0000-000000000951",
        guestBookingId: "book_bank_001",
        occurredAt: "2026-09-01T00:00:00.000Z",
        transition: { eventType: "guest_booking.confirmed", toStatus: "confirmed" },
      }),
    ).toEqual([]);
    expect(target.calls.some((call) => call.text.includes("INSERT"))).toBe(false);
  });
  it("tells the hotel about a guest's extras request and the guest about the answer (VAY-2360)", async () => {
    const extras = {
      items: [
        { name: "Airport transfer", amountMinor: "2500" },
        { name: "Breakfast", amountMinor: "2400" },
      ],
      totalMinor: "4900",
      currency: "USD",
    };
    const sent = async (
      kind: "host_extras_requested" | "extras_accepted" | "extras_declined",
      role: "host" | "guest",
      guestMessage?: string,
    ) => {
      const target = createTargetEmailStore();
      await enqueueBookingLifecycleEmailJob(target, {
        ...bookingEmailInput({ kind }),
        recipient: { role, email: role === "host" ? "host@example.test" : "guest@example.test" },
        transition: {
          eventType: "guest_booking.extras_request",
          toStatus: "pending",
          revision: "r1",
        },
        extras,
        ...(guestMessage ? { guestMessage } : {}),
      });
      return JSON.parse(String(target.requiredCall("INSERT INTO platform.jobs").values?.[8]));
    };
    const host = await sent("host_extras_requested", "host");
    expect(host.to).toBe("host@example.test");
    expect(host.text).toContain("- Airport transfer: 25.00 USD\n- Breakfast: 24.00 USD");
    expect(host.text).toContain("To charge at check-in: 49.00 USD");
    expect(host.text).toContain("Accepting doesn't change the booking's total");
    const accepted = await sent("extras_accepted", "guest");
    expect(accepted.subject).toContain("Your extras are confirmed");
    expect(accepted.text).toContain("You pay 49.00 USD at the hotel. Nothing has been charged.");
    const declined = await sent("extras_declined", "guest", "The shuttle is full that day.");
    expect(declined.text).toContain("We can't offer these extras for your stay");
    expect(declined.text).toContain("Airport transfer, Breakfast");
    expect(declined.text).toContain("Message from us:\nThe shuttle is full that day.");
  });
  it("names the booked rooms in every hotel email, right after the stay (VAY-2651)", async () => {
    // Right after the Stay line (its month reads "Sep" or "Sept" depending on Node's locale data).
    const afterStay = (line: string) =>
      new RegExp(`\\nStay: [^\\n]+\\n\\n${line.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\n\\n`);
    const sent = async (
      kind: BookingLifecycleEmailInput["kind"],
      booking: Partial<BookingLifecycleEmailInput["booking"]>,
    ): Promise<string> => {
      const target = createTargetEmailStore();
      const input = bookingEmailInput({
        kind,
        recipient: {
          role: kind.startsWith("host_") ? "host" : "guest",
          email: kind.startsWith("host_") ? "host@example.test" : "guest@example.test",
        },
        paymentDeadlineAt: "2026-09-02T10:00:00.000Z",
        ...(kind === "host_extras_requested"
          ? {
              transition: {
                eventType: "guest_booking.extras_request",
                toStatus: "pending",
                revision: "r1",
              },
              extras: {
                items: [{ name: "Breakfast", amountMinor: "2400" }],
                totalMinor: "2400",
                currency: "EUR",
              },
            }
          : {}),
      });
      Object.assign(input.booking, booking);
      await enqueueBookingLifecycleEmailJob(target, input);
      return String(
        JSON.parse(String(target.requiredCall("INSERT INTO platform.jobs").values?.[8])).text,
      );
    };
    const one = { bookedRooms: [{ name: "Villa Sunset", attributes: {}, count: 1 }] };
    const several = {
      roomCount: 3,
      bookedRooms: [
        { name: "Deluxe Double", attributes: {}, count: 2 },
        { name: "Villa Sunset", attributes: {}, count: 1 },
      ],
    };
    for (const kind of [
      "host_new_booking",
      "host_review_required",
      "host_payment_pending",
      "host_payment_expired",
      "host_booking_canceled",
      "host_request_expired",
    ] as const) {
      expect(await sent(kind, one)).toMatch(afterStay("Room: Villa Sunset"));
      expect(await sent(kind, several)).toMatch(
        afterStay("Rooms: 2 × Deluxe Double, Villa Sunset"),
      );
    }
    // The extras email names the stay in its first sentence; the rooms follow the extras.
    expect(await sent("host_extras_requested", several)).toContain(
      "- Breakfast: 24.00 EUR\n\nRooms: 2 × Deluxe Double, Villa Sunset\n\n",
    );
    // An email queued before the counts: one room of each type.
    expect(
      await sent("host_new_booking", {
        bookedRooms: [
          { name: "Double", attributes: {} },
          { name: "Twin", attributes: {} },
        ],
      }),
    ).toMatch(afterStay("Rooms: Double, Twin"));
    // Without the room types, what was booked by name; with nothing, no line.
    expect(
      await sent("host_new_booking", {
        bookedRooms: [],
        accommodation: "Garden Room",
        roomCount: 1,
      }),
    ).toMatch(afterStay("Room: Garden Room"));
    const none = await sent("host_new_booking", { bookedRooms: null, accommodation: null });
    expect(none).not.toMatch(/^Rooms?: /m);
    // Guest emails are unchanged: their rooms stay in "Accommodation".
    for (const kind of ["final_confirmation", "request_received", "booking_canceled"] as const)
      expect(await sent(kind, several)).not.toContain("Rooms: 2 × Deluxe Double");
  });
  it("includes every accommodation name in confirmation email content", async () => {
    const target = createTargetEmailStore();
    const input = bookingEmailInput({ kind: "final_confirmation" });
    input.booking.accommodation = "2 × Double + 1 × Twin";
    await enqueueBookingLifecycleEmailJob(target, input);
    const payload = JSON.parse(
      String(target.requiredCall("INSERT INTO platform.jobs").values?.[8]),
    );
    expect(payload.text).toContain("Accommodation: 2 × Double + 1 × Twin");
  });

  it("tells the guest where they'll stay once the stay is confirmed (VAY-2322)", async () => {
    const propertyLocation = {
      streetAddress: "Marienplatz 1",
      area: "Altstadt",
      postalCode: "80331",
      city: "Munich",
      countryCode: "DE",
      latitude: 48.137154,
      longitude: 11.576124,
      arrivalDirections: "Ring the bell at the side door.",
    };
    const maps = "Open in Google Maps: https://www.google.com/maps/dir/?api=1&destination=";
    const atProperty = [
      "Where you'll stay:",
      "Hotel Alpenrose · Double",
      "Marienplatz 1, Altstadt, 80331 Munich, Germany",
      "Arrival directions: Ring the bell at the side door.",
      `${maps}48.137154,11.576124`,
    ].join("\n");
    const villa = (name: string, attributes: Record<string, unknown> = {}) => ({
      name,
      attributes: {
        locationSource: "custom",
        locationAddress: "Fraunhoferstraße 5, 80469 München",
        latitude: 48.1301234,
        longitude: 11.5734567,
        ...attributes,
      },
    });
    const text = async (
      kind: BookingLifecycleEmailInput["kind"],
      booking: Partial<BookingLifecycleEmailInput["booking"]> = {},
    ) => {
      const target = createTargetEmailStore();
      const input = bookingEmailInput({ kind });
      Object.assign(input.booking, {
        propertyLocation,
        bookedRooms: [{ name: "Double", attributes: { locationSource: "property" } }],
        ...booking,
      });
      await enqueueBookingLifecycleEmailJob(target, input);
      return String(
        JSON.parse(String(target.requiredCall("INSERT INTO platform.jobs").values?.[8])).text,
      );
    };

    for (const kind of ["final_confirmation", "booking_accepted", "booking_updated"] as const)
      expect(await text(kind)).toContain(`\n\n${atProperty}\n\nBooking reference: B-BANK-001`);
    for (const kind of [
      "request_received",
      "reserved_pending_payment",
      "booking_rejected",
      "booking_canceled",
      "host_new_booking",
    ] as const)
      expect(await text(kind)).not.toContain("Where you'll stay");

    // Older rooms count as the property's without a pin of their own away from it, and so does a room on the
    // property's pin without an address of its own. Rooms at one villa share its paragraph; an approximate one
    // gets the exact address with a word on why; a room elsewhere with nothing saved is left out.
    const mixed = await text("final_confirmation", {
      propertyLocation: { ...propertyLocation, arrivalDirections: null },
      bookedRooms: [
        { name: "Double", attributes: {} },
        { name: "Twin", attributes: { latitude: 48.137154, longitude: 11.576124 } },
        {
          name: "Studio",
          attributes: { locationSource: "custom", latitude: 48.137154, longitude: 11.576124 },
        },
        villa("Beach Villa", { locationPrecision: "approximate", locationArea: "Isarvorstadt" }),
        villa("Garden Villa"),
        { name: "Lake Lodge", attributes: { locationSource: "custom" } },
      ],
    });
    expect(mixed).toContain(
      [
        "Where you'll stay:",
        "Hotel Alpenrose · Double, Twin, Studio",
        "Marienplatz 1, Altstadt, 80331 Munich, Germany",
        `${maps}48.137154,11.576124`,
        "",
        "Beach Villa, Garden Villa",
        "Fraunhoferstraße 5, 80469 München",
        "Your booking page showed the area, Isarvorstadt. This is the exact address.",
        `${maps}48.1301234,11.5734567`,
        "",
        "Booking reference: B-BANK-001",
      ].join("\n"),
    );
    expect(mixed).not.toMatch(/Lake Lodge|Arrival directions/);

    // Only a villa: no paragraph for the property. Without a pin, the link looks the address up.
    const onlyVilla = await text("booking_accepted", {
      bookedRooms: [villa("Beach Villa", { latitude: undefined, longitude: undefined })],
    });
    expect(onlyVilla).toContain(
      `Where you'll stay:\nBeach Villa\nFraunhoferstraße 5, 80469 München\n${maps}Fraunhoferstra%C3%9Fe%205%2C%2080469%20M%C3%BCnchen\n\n`,
    );
    expect(onlyVilla).not.toContain("Marienplatz");
    expect(
      await text("final_confirmation", {
        propertyLocation: { ...propertyLocation, latitude: null, longitude: null, area: null },
      }),
    ).toContain(`${maps}Marienplatz%201%2C%2080331%20Munich%2C%20Germany`);

    // Nothing to show: a property without an address or pin, rooms booked elsewhere with nothing saved, or no
    // snapshot at all.
    const empty = {
      ...propertyLocation,
      streetAddress: null,
      area: null,
      postalCode: null,
      city: null,
      latitude: null,
      longitude: null,
      arrivalDirections: null,
    };
    for (const booking of [
      { propertyLocation: empty, bookedRooms: [] },
      { bookedRooms: [{ name: "Lake Lodge", attributes: { locationSource: "custom" } }] },
      { propertyLocation: null, bookedRooms: null },
    ])
      expect(await text("final_confirmation", booking)).not.toContain("Where you'll stay");
  });

  it("tells the guest how the confirmed stay cancels, as its confirmation page does (VAY-2392)", async () => {
    type Cancellation = NonNullable<BookingLifecycleEmailInput["booking"]["cancellation"]>;
    type Terms = Cancellation["rooms"][number]["cancellation"];
    const free = {
      kind: "flexible",
      terms: { flexibleCancellationType: "free", freeCancellationDeadlineDays: 3 },
    } as unknown as Terms;
    const none: Terms = { kind: "non_refundable" };
    const stay = (...rooms: Array<[string, Terms]>): Cancellation => ({
      checkIn: "2026-10-12",
      currency: "EUR",
      timeZone: "Asia/Colombo",
      totalMinor: "60000",
      rooms: rooms.map(([roomName, cancellation]) => ({
        roomName,
        cancellation,
        subtotalMinor: "30000",
      })),
    });
    const text = async (
      kind: BookingLifecycleEmailInput["kind"],
      cancellation: Cancellation | null,
      occurredAt = "2026-09-01T10:00:00.000Z",
    ) => {
      const target = createTargetEmailStore();
      const input = bookingEmailInput({ kind, occurredAt });
      input.booking.cancellation = cancellation;
      await enqueueBookingLifecycleEmailJob(target, input);
      return String(
        JSON.parse(String(target.requiredCall("INSERT INTO platform.jobs").values?.[8])).text,
      );
    };
    const payFull = "If you cancel or don't arrive, you pay the full amount (600 EUR).";

    // Free until 3 days before the 12th: to the end of the 9th on the hotel's calendar.
    for (const kind of ["final_confirmation", "booking_accepted"] as const)
      expect(await text(kind, stay(["Double", free]))).toContain(
        "\n\nCancellation: Free cancellation until the end of Fri, 9 Oct 2026, hotel time. If you cancel after that, you pay the full amount (600 EUR).\n\n",
      );
    // 23:30 on the 9th in Colombo still counts. Half an hour later it's the 10th there: a last-minute
    // booking can't be refunded.
    expect(
      await text("final_confirmation", stay(["Double", free]), "2026-10-09T18:00:00.000Z"),
    ).toContain("Cancellation: Free cancellation until the end of Fri, 9 Oct 2026, hotel time.");
    expect(
      await text("final_confirmation", stay(["Double", free]), "2026-10-09T18:30:00.000Z"),
    ).toContain(`Cancellation: Free cancellation ended on Fri, 9 Oct 2026. ${payFull}`);
    // Booked that late, it never had free cancellation (VAY-2392).
    expect(
      await text(
        "final_confirmation",
        { ...stay(["Double", free]), bookedOn: "2026-10-10" },
        "2026-10-09T18:30:00.000Z",
      ),
    ).toContain(
      `Cancellation: No free cancellation: booked less than 3 days before arrival. ${payFull}`,
    );
    expect(await text("final_confirmation", stay(["Double", none]))).toContain(
      `Cancellation: Non-refundable. ${payFull}`,
    );
    expect(await text("final_confirmation", stay(["Double", free], ["Suite $$", none]))).toContain(
      "Cancellation: Your rooms cancel differently. Double: free until the end of Fri, 9 Oct 2026. Suite $$: non-refundable.",
    );
    // VAY-2587: a Flexible room booked after its free cancellation ended isn't called non-refundable.
    const freeOneDay = {
      kind: "flexible",
      terms: { flexibleCancellationType: "free", freeCancellationDeadlineDays: 1 },
    } as unknown as Terms;
    expect(
      await text(
        "final_confirmation",
        { ...stay(["Double", free], ["Suite", freeOneDay]), bookedOn: "2026-10-10" },
        "2026-10-09T18:30:00.000Z",
      ),
    ).toContain(
      "Cancellation: Your rooms cancel differently. Double: no free cancellation. Suite: free until the end of Sun, 11 Oct 2026.",
    );
    // Without trusted pricing terms, and in the other emails, nothing is said about cancelling.
    expect(await text("final_confirmation", null)).not.toContain("Cancellation:");
    for (const kind of ["request_received", "booking_updated", "host_new_booking"] as const)
      expect(await text(kind, stay(["Double", free]))).not.toContain("Cancellation:");
  });

  it("reads the booked terms only for a confirmed pricing stay's guest confirmation emails (VAY-2392)", async () => {
    const reads = async (
      snapshot: Record<string, unknown>,
      transition: BookingLifecycleTransition,
    ) => {
      const target = createTargetEmailStore(snapshot);
      await enqueueBookingTransitionNotifications(target, {
        propertyId: "f2000000-0000-0000-0000-000000000951",
        guestBookingId: "book_bank_001",
        occurredAt: "2026-09-01T10:00:00.000Z",
        transition,
      });
      return target.calls.filter((call) => call.text.includes("booking.pricing_quote_acceptances"))
        .length;
    };
    const pricing = {
      status: "confirmed",
      bookingMetadata: { targetSource: "pricing_quote_draft" },
    };
    const confirmed = {
      eventType: "guest_booking.payment_received",
      fromStatus: "pending_payment",
      toStatus: "confirmed",
    };
    expect(await reads(pricing, confirmed)).toBe(1);
    // Other bookings, stays not confirmed, and the other emails don't read them.
    expect(await reads({ status: "confirmed" }, confirmed)).toBe(0);
    expect(await reads({ ...pricing, status: "pending_payment" }, confirmed)).toBe(0);
    expect(
      await reads(pricing, {
        eventType: "guest_booking.canceled",
        fromStatus: "confirmed",
        toStatus: "canceled",
        reason: "guest_request",
      }),
    ).toBe(0);
  });

  it("writes the guest's confirmation, not the hotel's email, in the language saved with the booking (VAY-2680)", async () => {
    vi.stubEnv("GUEST_EMAIL_LANGUAGES_ENABLED", "true");
    try {
      const target = createTargetEmailStore({ bookingMetadata: { pageLanguage: "de" } });
      await enqueueBookingTransitionNotifications(target, {
        propertyId: "f2000000-0000-0000-0000-000000000951",
        guestBookingId: "book_bank_001",
        occurredAt: "2026-09-01T10:00:00.000Z",
        transition: { eventType: "guest_booking.created", toStatus: "confirmed" },
      });
      const subjects = target.calls
        .filter((call) => call.text.includes("INSERT INTO platform.jobs"))
        .map((call) => JSON.parse(String(call.values?.[8])).subject);
      expect(subjects.sort()).toEqual([
        "Buchung bestätigt - B-BANK-001",
        "New confirmed booking - B-BANK-001",
      ]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("reads the property's place and the booked rooms with the booking (VAY-2322)", async () => {
    const target = createTargetEmailStore({
      propertyLocation: {
        streetAddress: "Marienplatz 1",
        area: null,
        postalCode: "80331",
        city: "Munich",
        countryCode: "DE",
        latitude: null,
        longitude: null,
        arrivalDirections: "Side door.",
      },
      bookedRooms: [{ name: "Double", attributes: { locationSource: "property" } }],
    });
    await enqueueBookingTransitionNotifications(target, {
      propertyId: "f2000000-0000-0000-0000-000000000951",
      guestBookingId: "book_bank_001",
      occurredAt: "2026-09-01T10:00:00.000Z",
      transition: {
        eventType: "guest_booking.payment_received",
        fromStatus: "pending_payment",
        toStatus: "confirmed",
      },
    });
    const payloads = target.calls
      .filter((call) => call.text.includes("INSERT INTO platform.jobs"))
      .map((call) => JSON.parse(String(call.values?.[8])));
    const guest = payloads.find((payload) => payload.recipientRole === "guest");
    const host = payloads.find((payload) => payload.recipientRole === "host");
    expect(guest.text).toContain(
      "Where you'll stay:\nHotel Alpenrose · Double\nMarienplatz 1, 80331 Munich, Germany\nArrival directions: Side door.",
    );
    expect(host.text).not.toContain("Where you'll stay");
  });

  it("deduplicates retries but sends each accepted host date revision", async () => {
    const target = createTargetEmailStore();
    const enqueue = (revision: string) =>
      enqueueBookingLifecycleEmailJob(
        target,
        bookingEmailInput({
          kind: "booking_updated",
          transition: {
            eventType: "guest_booking.host_dates_updated",
            fromStatus: "confirmed",
            toStatus: "confirmed",
            revision,
          },
        }),
      );
    const first = await enqueue("preview-one");
    const retry = await enqueue("preview-one");
    const second = await enqueue("preview-two");
    expect(retry.jobKey).toBe(first.jobKey);
    expect(second.jobKey).not.toBe(first.jobKey);
    expect(target.requiredCall("INSERT INTO platform.jobs").values?.[2]).toBe(
      "email.booking-updated",
    );
  });

  it.each([undefined, "  ", "Sorry.\r\n\r\nCall us.\r\n<script>alert(1)</script>"])(
    "renders optional cancellation text safely with paragraphs: %s",
    async (guestMessage) => {
      const target = createTargetEmailStore();
      await enqueueBookingLifecycleEmailJob(
        target,
        bookingEmailInput({
          kind: "booking_canceled",
          guestMessage,
          transition: {
            eventType: "guest_booking.canceled",
            fromStatus: "confirmed",
            toStatus: "canceled",
            reason: "property_cancellation",
          },
        }),
      );
      const payload = JSON.parse(
        String(target.requiredCall("INSERT INTO platform.jobs").values?.[8]),
      );
      expect(payload.subject).toContain("Booking canceled");
      expect(payload.text).toContain("We've canceled your booking");
      expect(payload.html).toBeUndefined();
      if (guestMessage?.trim())
        expect(payload.text).toContain(`Message from us:\n${guestMessage.replace(/\r\n/g, "\n")}`);
      else expect(payload.text).not.toContain("Message from us:");
    },
  );

  // VAY-2476: the guest cancelled on the booking page.
  const guestCancel = async (
    cancellationMoney: { paidMinor: string; refundMinor: string; feeMinor: string },
    currency = "EUR",
  ) => {
    const target = createTargetEmailStore({ currency });
    const enqueue = () =>
      enqueueBookingTransitionNotifications(target, {
        propertyId: "f2000000-0000-0000-0000-000000000951",
        guestBookingId: "book_bank_001",
        occurredAt: "2026-09-01T10:00:00.000Z",
        transition: {
          eventType: "guest_booking.canceled",
          fromStatus: "confirmed",
          toStatus: "canceled",
          reason: "guest_cancellation",
        },
        cancellationMoney: { currency, ...cancellationMoney },
      });
    const enqueued = await enqueue();
    const retried = await enqueue();
    // Node's en-GB short September is "Sep" or "Sept", by ICU version.
    const [guest, host] = target.calls
      .filter((call) => call.text.includes("INSERT INTO platform.jobs"))
      .map((call) => JSON.parse(String(call.values?.[8])) as Record<string, string>)
      .map((payload) => ({ ...payload, text: payload.text!.replace(/\bSept\b/g, "Sep") }));
    return { enqueued, retried, guest: guest!, host: host! };
  };

  it("tells a guest who cancelled online what happens to their money, and tells the hotel (VAY-2476)", async () => {
    const full = await guestCancel({ paidMinor: "60000", refundMinor: "60000", feeMinor: "0" });
    expect(full.enqueued.map((job) => [job.jobType, job.status])).toEqual([
      ["email.booking-canceled", "queued"],
      ["email.booking-host-booking-canceled", "queued"],
    ]);
    // A retried cancel queues nothing new: the same jobs, by their keys.
    expect(full.retried.map((job) => [job.jobKey, job.status])).toEqual(
      full.enqueued.map((job) => [job.jobKey, "idempotent_replay"]),
    );
    expect(full.guest).toMatchObject({
      to: "guest@example.test",
      recipientRole: "guest",
      subject: "Booking canceled - B-BANK-001",
    });
    expect(full.guest.text).toBe(
      [
        "Hi Ada Guest,",
        "You canceled your booking at Hotel Alpenrose.",
        "You will receive a full refund of 600.00 EUR.",
        "Stay: Sat, 12 Sep 2026 to Tue, 15 Sep 2026",
        "Booking reference: B-BANK-001",
      ].join("\n\n"),
    );
    expect(full.host).toMatchObject({
      to: "reservations@alpenrose.test",
      recipientRole: "host",
      subject: "Booking canceled by the guest - B-BANK-001",
    });
    expect(full.host.text).toBe(
      [
        "A guest canceled their booking on your booking page. The rooms are available again.",
        "Guest: Ada Guest",
        "Stay: Sat, 12 Sep 2026 to Tue, 15 Sep 2026",
        "Total: 600.00 EUR",
        "Paid by card: 600.00 EUR",
        "Refund to the guest's card: 600.00 EUR",
        "Booking reference: B-BANK-001",
      ].join("\n\n"),
    );

    const partial = await guestCancel(
      { paidMinor: "50000000", refundMinor: "12500000", feeMinor: "37500000" },
      "IDR",
    );
    expect(partial.guest.text).toContain(
      "You will receive a partial refund of 125000.00 IDR (25%).",
    );
    expect(partial.host.text).toContain(
      "Paid by card: 500000.00 IDR\n\nRefund to the guest's card: 125000.00 IDR\n\nYou keep: 375000.00 IDR",
    );

    const kept = await guestCancel({ paidMinor: "60000", refundMinor: "0", feeMinor: "60000" });
    expect(kept.guest.text).toContain("No refund will be issued for this cancellation.");
    expect(kept.host.text).toContain(
      "Refund to the guest's card: 0.00 EUR\n\nYou keep: 600.00 EUR",
    );

    // Pay at the hotel: nothing was paid online, so nothing goes back; the terms may leave a fee.
    const unpaid = await guestCancel({ paidMinor: "0", refundMinor: "0", feeMinor: "0" });
    expect(unpaid.guest.text).toContain(
      "You canceled your booking at Hotel Alpenrose.\n\nNo payment was collected, so there is nothing to refund.\n\nStay:",
    );
    expect(unpaid.host.text).toContain("Nothing was paid online, so there is nothing to refund.");
    const fee = await guestCancel({ paidMinor: "0", refundMinor: "0", feeMinor: "81000" });
    expect(fee.guest.text).toContain(
      "No payment was collected, so there is nothing to refund. Under your booking terms, the property may charge a cancellation fee of 810.00 EUR.",
    );
    expect(fee.host.text).toContain(
      "Nothing was paid online. Under the booking's terms you may charge a cancellation fee of 810.00 EUR.",
    );
  });

  it("keeps the guest's cancellation money line in the cancel preview's English words (VAY-2476)", () => {
    const preview = JSON.parse(
      readFileSync(new URL("../../../booking-web/messages/en.json", import.meta.url), "utf8"),
    ).myBooking;
    for (const [key, words] of Object.entries(REFUND_LINE_TEXT))
      expect(preview[key], key).toBe(words);
  });

  it.each(["property_cancellation", "guest_request"])(
    "still tells only the guest when the hotel cancels (%s)",
    async (reason) => {
      const target = createTargetEmailStore();
      const enqueued = await enqueueBookingTransitionNotifications(target, {
        propertyId: "f2000000-0000-0000-0000-000000000951",
        guestBookingId: "book_bank_001",
        occurredAt: "2026-09-01T10:00:00.000Z",
        transition: {
          eventType: "guest_booking.canceled",
          fromStatus: "confirmed",
          toStatus: "canceled",
          reason,
        },
      });
      expect(enqueued.map((job) => job.jobType)).toEqual(["email.booking-canceled"]);
      const { text } = JSON.parse(
        String(target.requiredCall("INSERT INTO platform.jobs").values?.[8]),
      ) as { text: string };
      expect(text).toContain("We've canceled your booking at Hotel Alpenrose.");
      expect(text).not.toMatch(/You canceled|refund/);
    },
  );

  it("enqueues a bank-transfer email without storing credentials", async () => {
    const target = createTargetEmailStore();

    const result = await enqueueBookingLifecycleEmailJob(
      target,
      bookingEmailInput({
        kind: "reserved_pending_payment",
        paymentDeadlineAt: "2026-09-02T10:00:00.000Z",
        bankTransferDetails: {
          accountHolder: "Hotel Alpenrose GmbH",
          iban: "DE89370400440532013000",
          bic: "COBADEFFXXX",
        },
      }),
    );

    expect(result).toMatchObject({
      status: "queued",
      jobType: BOOKING_RESERVED_PENDING_PAYMENT_EMAIL_JOB_TYPE,
      jobKey: bookingLifecycleEmailJobKey("reserved_pending_payment", "book_bank_001", "guest", {
        eventType: "guest_booking.accepted",
        fromStatus: "pending_payment",
        toStatus: "confirmed",
      }),
    });

    const jobInsert = target.requiredCall("INSERT INTO platform.jobs");
    expect(jobInsert.values?.[1]).toBe(BOOKING_EMAIL_QUEUE);
    expect(jobInsert.values?.[2]).toBe(BOOKING_RESERVED_PENDING_PAYMENT_EMAIL_JOB_TYPE);

    const payload = JSON.parse(String(jobInsert.values?.[8]));
    expect(payload.emailProduct).toBe("booking");
    expect(jobInsert.text).toContain("ON CONFLICT (queue_name, job_key) DO NOTHING");
    expect(payload.subject).toContain("reserved pending payment");
    expect(payload.text).toContain("We've reserved your room");
    // 24-hour and readable, in UTC when the hotel's time zone isn't known (VAY-2195).
    expect(payload.text).toMatch(/Payment deadline: Wed, 2 Sept? 2026, 10:00 UTC/);
    expect(JSON.stringify(payload)).not.toContain("DE89370400440532013000");
    expect(payload.bankTransferDetails).toBeUndefined();
    expect(payload.requiresBankTransferInstructions).toBe(true);

    expect(target.requiredCall("INSERT INTO platform.domain_events").values?.[1]).toBe(
      "booking.notification.reserved_pending_payment_requested",
    );
    expect(target.requiredCall("INSERT INTO platform.product_audit_events").values?.[1]).toBe(
      "booking.notification.reserved_pending_payment_requested",
    );
  });

  it("renders confirmation resends without requesting protected bank instructions", async () => {
    const target = createTargetEmailStore();

    await enqueueBookingLifecycleEmailJob(
      target,
      bookingEmailInput({
        kind: "final_confirmation",
        resendKey: "booking.confirmation.resend:test",
      }),
    );

    const jobInsert = target.requiredCall("INSERT INTO platform.jobs");
    expect(jobInsert.values?.[2]).toBe(BOOKING_FINAL_CONFIRMATION_EMAIL_JOB_TYPE);

    const payload = JSON.parse(String(jobInsert.values?.[8]));
    expect(payload.template).toBe("booking_final_confirmation");
    expect(payload.requiresBankTransferInstructions).toBe(false);
    expect(payload.text).toContain("We look forward to welcoming you!");
    expect(payload.text).not.toContain("You can look up your booking anytime");
    expect(payload.text.split("We look forward to welcoming you!")[1]).toBe("");
  });

  it.each(["pay_at_property", "credit_card", "bank_transfer", "cash"])(
    "does not expose the internal %s identifier in guest email copy",
    async (paymentMethod) => {
      const target = createTargetEmailStore();
      const input = bookingEmailInput({ kind: "final_confirmation" });
      input.booking.paymentMethod = paymentMethod;

      await enqueueBookingLifecycleEmailJob(target, input);

      const payload = JSON.parse(
        String(target.requiredCall("INSERT INTO platform.jobs").values?.[8]),
      );
      expect(payload.subject).not.toContain(paymentMethod);
      expect(payload.text).not.toContain(paymentMethod);
    },
  );

  // VAY-2195: every guest email shows stay dates as days, 24-hour times and the booking page's
  // "Pay at the hotel"; no raw YYYY-MM-DD or ISO instant is left in the text.
  it.each([
    ["final_confirmation", true, true],
    ["booking_accepted", true, true],
    ["booking_updated", true, true],
    ["request_received", true, false],
    ["booking_canceled", true, false],
    ["booking_rejected", false, false],
    ["booking_expired", false, false],
    ["reserved_pending_payment", false, false],
  ] as const)("renders the %s guest email as guests read it", async (kind, stay, details) => {
    const target = createTargetEmailStore();
    const input = bookingEmailInput({ kind, paymentDeadlineAt: "2026-09-02T10:00:00.000Z" });
    input.booking.paymentMethod =
      kind === "reserved_pending_payment" ? "bank_transfer" : "pay_at_property";
    input.booking.propertyTimeZone = "Asia/Makassar";
    await enqueueBookingLifecycleEmailJob(target, input);
    const { text } = JSON.parse(
      String(target.requiredCall("INSERT INTO platform.jobs").values?.[8]),
    ) as { text: string };
    if (stay) expect(text).toMatch(/Stay: Sat, 12 Sept? 2026 to Tue, 15 Sept? 2026/);
    if (details) expect(text).toContain("Payment method: Pay at the hotel");
    if (kind === "reserved_pending_payment")
      expect(text).toMatch(/Payment deadline: Wed, 2 Sept? 2026, 18:00 GMT\+8/);
    expect(text).not.toMatch(/\d{4}-\d{2}-\d{2}|\b(AM|PM)\b|Pay at Property/);
  });

  // VAY-2545 (decision 272, 3A and 4A): the guest's confirmation and the hotel's new-booking
  // emails name the Concierge offer's perk; other emails and other bookings don't.
  it("names a Concierge offer's perk in the guest's confirmation and the hotel's new-booking emails", async () => {
    const text = async (kind: BookingLifecycleEmailInput["kind"], perk?: unknown) => {
      const target = createTargetEmailStore();
      const input = bookingEmailInput({ kind });
      input.booking.bookingMetadata = {
        conciergeOffer: { offerId: "o-1", channel: "instagram", ...(perk ? { perk } : {}) },
      };
      await enqueueBookingLifecycleEmailJob(target, input);
      return String(
        JSON.parse(String(target.requiredCall("INSERT INTO platform.jobs").values?.[8])).text,
      );
    };
    for (const kind of ["final_confirmation", "booking_accepted"] as const)
      expect(await text(kind, "Free airport\npickup")).toContain(
        "\n\nIncluded with your offer: Free airport pickup\n\n",
      );
    for (const kind of [
      "host_new_booking",
      "host_review_required",
      "host_payment_pending",
    ] as const)
      expect(await text(kind, "Free airport pickup")).toContain(
        "\n\nConcierge offer perk: Free airport pickup (no charge)\n\n",
      );
    for (const kind of ["request_received", "booking_canceled"] as const)
      expect(await text(kind, "Free airport pickup")).not.toContain("Free airport pickup");
    for (const kind of ["final_confirmation", "host_new_booking"] as const) {
      expect(await text(kind)).not.toContain("offer");
      expect(await text(kind, "  ")).not.toContain("offer");
    }
  });

  it("falls back to UTC for a time zone the runtime doesn't know", async () => {
    const target = createTargetEmailStore();
    const input = bookingEmailInput({ paymentDeadlineAt: "2026-09-02T10:00:00.000Z" });
    input.booking.propertyTimeZone = "Asia/Bali";
    await enqueueBookingLifecycleEmailJob(target, input);
    const { text } = JSON.parse(
      String(target.requiredCall("INSERT INTO platform.jobs").values?.[8]),
    ) as { text: string };
    expect(text).toMatch(/Payment deadline: Wed, 2 Sept? 2026, 10:00 UTC/);
  });

  it("keeps readable stay dates in the hotel's emails", async () => {
    const target = createTargetEmailStore();
    await enqueueBookingLifecycleEmailJob(
      target,
      bookingEmailInput({
        kind: "host_new_booking",
        recipient: { role: "host", email: "reservations@alpenrose.test" },
      }),
    );
    const { text } = JSON.parse(
      String(target.requiredCall("INSERT INTO platform.jobs").values?.[8]),
    ) as { text: string };
    expect(text).toMatch(/Stay: Sat, 12 Sept? 2026 to Tue, 15 Sept? 2026/);
    expect(text).not.toMatch(/\d{4}-\d{2}-\d{2}/);
  });

  // VAY-2099: the hotel learns by when to answer a request (in hotel time) and the sender gets the
  // PMS booking page to link to; a confirmed booking's email is unchanged.
  it("tells the hotel by when to answer a booking request, and names its PMS page", async () => {
    const target = createTargetEmailStore();
    const input = bookingEmailInput({
      kind: "host_review_required",
      recipient: { role: "host", email: "reservations@alpenrose.test" },
    });
    input.booking.propertyTimeZone = "Asia/Makassar";
    input.booking.propertyName = "Hotel Alpenrose";
    input.booking.bookingMetadata = {
      hostResponseDeadlineAt: "2026-09-02T10:00:00.000Z",
      // A card request's payment window; the hotel's deadline wins.
      pendingExpiresAt: "2026-09-01T10:30:00.000Z",
    };
    await enqueueBookingLifecycleEmailJob(target, input);
    const payload = JSON.parse(
      String(target.requiredCall("INSERT INTO platform.jobs").values?.[8]),
    ) as { text: string; pmsBookingPath?: string };
    expect(payload.text).toMatch(
      /Accept or reject it in your PMS by Wed, 2 Sept? 2026, 18:00 GMT\+8\. If you don't answer by then, the request expires and the rooms are released\./,
    );
    expect(payload.text).toContain("\n\nProperty: Hotel Alpenrose\n\n");
    // The link names the hotel too, so a login with several hotels opens this one.
    expect(payload.pmsBookingPath).toBe(
      `/bookings/${encodeURIComponent(input.booking.guestBookingId)}?property=${input.booking.propertyId}`,
    );

    // An older target request: only the expiry the pending-booking sweep reads.
    const older = createTargetEmailStore();
    const olderInput = bookingEmailInput({
      kind: "host_review_required",
      recipient: { role: "host", email: "reservations@alpenrose.test" },
    });
    olderInput.booking.propertyTimeZone = "Asia/Makassar";
    olderInput.booking.bookingMetadata = { pendingExpiresAt: "2026-09-03T01:00:00.000Z" };
    await enqueueBookingLifecycleEmailJob(older, olderInput);
    expect(
      JSON.parse(String(older.requiredCall("INSERT INTO platform.jobs").values?.[8])).text,
    ).toMatch(/Accept or reject it in your PMS by Thu, 3 Sept? 2026, 09:00 GMT\+8\./);

    for (const bookingMetadata of [undefined, { hostResponseDeadlineAt: "not a date" }]) {
      const noDeadline = createTargetEmailStore();
      const noDeadlineInput = bookingEmailInput({
        kind: "host_review_required",
        recipient: { role: "host", email: "reservations@alpenrose.test" },
      });
      noDeadlineInput.booking.bookingMetadata = bookingMetadata;
      await enqueueBookingLifecycleEmailJob(noDeadline, noDeadlineInput);
      expect(
        JSON.parse(String(noDeadline.requiredCall("INSERT INTO platform.jobs").values?.[8])).text,
      ).toMatch(/\n\nAccept or reject it in your PMS\.$/);
    }

    const confirmed = createTargetEmailStore();
    await enqueueBookingLifecycleEmailJob(
      confirmed,
      bookingEmailInput({
        kind: "host_new_booking",
        recipient: { role: "host", email: "reservations@alpenrose.test" },
      }),
    );
    const confirmedPayload = JSON.parse(
      String(confirmed.requiredCall("INSERT INTO platform.jobs").values?.[8]),
    ) as { text: string; pmsBookingPath?: string };
    expect(confirmedPayload.text).not.toContain("Accept or reject");
    expect(confirmedPayload.text).not.toContain("Property:");
    expect(confirmedPayload.pmsBookingPath).toBeUndefined();
  });

  it("reads the hotel's time zone with the booking", async () => {
    const target = createTargetEmailStore();
    await enqueueBookingTransitionNotifications(target, {
      propertyId: "f2000000-0000-0000-0000-000000000951",
      guestBookingId: "book_bank_001",
      occurredAt: "2026-09-01T00:00:00.000Z",
      transition: { eventType: "guest_booking.confirmed", toStatus: "confirmed" },
    });
    expect(target.requiredCall('AS "hostEmail"').text).toContain(
      "FROM hotel_catalog.property_locations location",
    );
  });

  it("reuses the same customer-facing job for duplicate command retries", async () => {
    const target = createTargetEmailStore();
    const input = bookingEmailInput({
      kind: "final_confirmation",
      causationId: "finance.manual_payment.record:cmd-bank-paid-001",
    });

    const first = await enqueueBookingLifecycleEmailJob(target, input);
    const retry = await enqueueBookingLifecycleEmailJob(target, input);

    expect(first?.status).toBe("queued");
    expect(retry).toMatchObject({
      status: "idempotent_replay",
      jobId: first?.jobId,
      jobKey: first?.jobKey,
    });
    expect(
      target.calls.filter((call) => call.text.includes("INSERT INTO platform.jobs")),
    ).toHaveLength(2);
  });

  it("keeps existing guest-only callers compatible while lifecycle wiring migrates", async () => {
    const target = createTargetEmailStore();
    const input = bookingEmailInput({ kind: "final_confirmation" });
    delete input.recipient;
    delete input.transition;

    const result = await enqueueBookingLifecycleEmailJob(target, input);

    expect(result.jobKey).toBe(bookingLifecycleEmailJobKey("final_confirmation", "book_bank_001"));
    const payload = JSON.parse(
      String(target.requiredCall("INSERT INTO platform.jobs").values?.[8]),
    );
    expect(payload).toMatchObject({
      to: "guest@example.test",
      recipientRole: "guest",
      transition: {
        eventType: "guest_booking.payment_received",
        fromStatus: "pending_payment",
        toStatus: "confirmed",
      },
    });
  });

  it("resolves guest and host recipients for a confirmed lifecycle transition", async () => {
    const target = createTargetEmailStore();

    const enqueued = await enqueueBookingTransitionNotifications(target, {
      propertyId: "f2000000-0000-0000-0000-000000000951",
      guestBookingId: "book_bank_001",
      occurredAt: "2026-09-01T10:00:00.000Z",
      transition: {
        eventType: "guest_booking.payment_received",
        fromStatus: "pending_payment",
        toStatus: "confirmed",
      },
    });

    expect(enqueued).toHaveLength(2);
    const payloads = target.calls
      .filter((call) => call.text.includes("INSERT INTO platform.jobs"))
      .map((call) => JSON.parse(String(call.values?.[8])));
    expect(payloads).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ to: "guest@example.test", recipientRole: "guest" }),
        expect.objectContaining({ to: "reservations@alpenrose.test", recipientRole: "host" }),
      ]),
    );
    expect(enqueued.map((job) => job.jobKey)).toEqual(
      expect.arrayContaining([
        expect.stringContaining(":recipient:guest:final_confirmation:v1"),
        expect.stringContaining(":recipient:host:host_new_booking:v1"),
      ]),
    );
  });

  it("uses current bank-transfer pending state for request and review notifications", async () => {
    const target = createTargetEmailStore({ paymentMethod: "bank_transfer" });

    const enqueued = await enqueueBookingTransitionNotifications(target, {
      propertyId: "f2000000-0000-0000-0000-000000000951",
      guestBookingId: "book_bank_001",
      occurredAt: "2026-09-01T10:00:00.000Z",
      transition: {
        eventType: "guest_booking.created",
        fromStatus: null,
        toStatus: "pending_payment",
      },
    });

    expect(enqueued.map((job) => job.jobType)).toEqual([
      "email.booking-request-received",
      "email.booking-host-review-required",
    ]);
  });

  it("sends pricing-v2 bank-transfer and PayPal guests the instructions and tells the hotel (VAY-2139)", async () => {
    const created = async (paymentMethod: string, paymentInstructions?: object) => {
      const target = createTargetEmailStore({
        paymentMethod,
        propertyTimeZone: "Europe/Zurich",
        bookingMetadata: { targetSource: "pricing_quote_draft", paymentInstructions },
      });
      const enqueued = await enqueueBookingTransitionNotifications(target, {
        propertyId: "f2000000-0000-0000-0000-000000000951",
        guestBookingId: "book_bank_001",
        occurredAt: "2026-09-01T10:00:00.000Z",
        transition: {
          eventType: "guest_booking.created",
          fromStatus: "draft",
          toStatus: "pending_payment",
        },
        paymentDeadlineAt: "2026-09-03T10:00:00.000Z",
      });
      expect(enqueued.map((job) => job.jobType)).toEqual([
        "email.booking-reserved-pending-payment",
        "email.booking-host-payment-pending",
      ]);
      const [guest, host] = target.calls
        .filter((call) => call.text.includes("INSERT INTO platform.jobs"))
        .map((call) => JSON.parse(String(call.values?.[8])));
      // The deadline in the hotel's own time, 24-hour, with its zone (VAY-2195).
      expect(guest.text).toMatch(/Payment deadline: Thu, 3 Sept? 2026, 12:00 CEST/);
      expect(host.text).toMatch(/Payment deadline: Thu, 3 Sept? 2026, 12:00 CEST/);
      expect(guest.text).toContain("the booking expires and the room is released");
      expect(host.recipientRole).toBe("host");
      expect(host.text).toContain("mark the payment as received in your PMS");
      return { guest, host };
    };
    const bank = await created("bank_transfer");
    expect(bank.guest.text).toContain("while we wait for your bank transfer");
    expect(bank.guest.requiresBankTransferInstructions).toBe(true);
    expect(bank.host.text).toContain("will pay by bank transfer");
    const paypal = await created("paypal", { paypalEmail: "pay@alpenrose.test" });
    expect(paypal.guest.text).toContain("while we wait for your PayPal payment");
    expect(paypal.guest.text).toContain("Please send it by PayPal to pay@alpenrose.test.");
    expect(paypal.guest.requiresBankTransferInstructions).toBe(false);
    expect(paypal.host.text).toContain("will pay by PayPal");
  });

  it("tells the guest and the hotel when a pricing-v2 bank transfer or PayPal payment never arrives", async () => {
    const target = createTargetEmailStore({
      paymentMethod: "paypal",
      bookingMetadata: { targetSource: "pricing_quote_draft", acceptanceMode: "request" },
    });
    const enqueued = await enqueueBookingTransitionNotifications(target, {
      propertyId: "f2000000-0000-0000-0000-000000000951",
      guestBookingId: "book_bank_001",
      occurredAt: "2026-09-03T10:00:01.000Z",
      transition: {
        eventType: "guest_booking.expired",
        fromStatus: "pending_payment",
        toStatus: "expired",
      },
    });
    expect(enqueued.map((job) => job.jobType)).toEqual([
      "email.booking-expired",
      "email.booking-host-payment-expired",
    ]);
    const [guest, host] = target.calls
      .filter((call) => call.text.includes("INSERT INTO platform.jobs"))
      .map((call) => JSON.parse(String(call.values?.[8])));
    expect(guest.text).toContain("We didn't receive your payment by the deadline");
    expect(guest.text).toContain(
      "If you've already sent the money, please contact Hotel Alpenrose.",
    );
    expect(host.text).toContain("its payment didn't arrive by the deadline");
    // VAY-2348 D5: no late confirmation; the hotel refunds or makes a new booking.
    expect(host.text).toContain("refund it or make a new booking for them");
  });

  it("reminds a booking-page bank transfer guest once, with the bank details, and nobody else (VAY-2348)", async () => {
    const reminder = async (paymentMethod: string, targetSource = "pricing_quote_draft") => {
      const target = createTargetEmailStore({
        paymentMethod,
        propertyTimeZone: "Asia/Colombo",
        bookingMetadata: { targetSource },
      });
      const enqueued = await enqueueBookingTransitionNotifications(target, {
        propertyId: "f2000000-0000-0000-0000-000000000951",
        guestBookingId: "book_bank_001",
        occurredAt: "2026-09-02T10:00:00.000Z",
        transition: {
          eventType: "guest_booking.payment_reminder",
          fromStatus: "pending_payment",
          toStatus: "pending_payment",
        },
        paymentDeadlineAt: "2026-09-03T10:00:00.000Z",
      });
      const payloads = target.calls
        .filter((call) => call.text.includes("INSERT INTO platform.jobs"))
        .map((call) => JSON.parse(String(call.values?.[8])));
      return { enqueued, payloads };
    };
    const bank = await reminder("bank_transfer");
    expect(bank.enqueued.map((job) => job.jobType)).toEqual(["email.booking-payment-reminder"]);
    expect(bank.enqueued[0]!.jobKey).toBe(
      "email.booking-payment-reminder:booking:book_bank_001:transition:guest_booking.payment_reminder-pending_payment-pending_payment-none:recipient:guest:payment_reminder:v1",
    );
    const [guest] = bank.payloads;
    expect(guest).toMatchObject({
      to: "guest@example.test",
      recipientRole: "guest",
      requiresBankTransferInstructions: true,
      subject: expect.stringContaining("Reminder: your bank transfer is due"),
    });
    // The deadline in the hotel's own time (Colombo is UTC+5:30).
    expect(guest.text).toMatch(/Payment deadline: Thu, 3 Sept? 2026, 15:30 GMT\+5:30/);
    expect(guest.text).toContain("we haven't received your bank transfer yet");
    expect(guest.text).toContain(
      "If your transfer might arrive late, please contact Hotel Alpenrose.",
    );
    expect(guest.text).not.toContain("nothing more to do");
    // PayPal keeps its own flow (D10); bookings outside the booking page get none.
    await expect(reminder("paypal")).resolves.toMatchObject({ enqueued: [] });
    await expect(reminder("bank_transfer", "legacy_checkout")).resolves.toMatchObject({
      enqueued: [],
    });
  });

  it("waits for card authorization before notifying a future request-mode booking", async () => {
    const target = createTargetEmailStore({
      paymentMethod: "card",
      bookingMetadata: { acceptanceMode: "request" },
    });
    const input = {
      propertyId: "f2000000-0000-0000-0000-000000000951",
      guestBookingId: "book_bank_001",
      occurredAt: "2026-09-01T10:00:00.000Z",
    };

    await expect(
      enqueueBookingTransitionNotifications(target, {
        ...input,
        transition: { eventType: "guest_booking.created", fromStatus: null, toStatus: "draft" },
      }),
    ).resolves.toEqual([]);
    const enqueued = await enqueueBookingTransitionNotifications(target, {
      ...input,
      transition: {
        eventType: "guest_booking.payment_authorized",
        fromStatus: "draft",
        toStatus: "pending_payment",
      },
    });

    expect(enqueued.map((job) => job.jobType)).toEqual([
      "email.booking-request-received",
      "email.booking-host-review-required",
    ]);
  });

  it.each([
    ["guest_booking.accepted", "confirmed", "email.booking-reserved-pending-payment", null],
    ["guest_booking.rejected", "declined", "email.booking-rejected", null],
    ["guest_booking.expired", "expired", "email.booking-expired", null],
    ["guest_booking.canceled", "canceled", "email.booking-expired", "accepted_payment_expired"],
  ])(
    "maps %s to the appropriate guest lifecycle message",
    async (eventType, toStatus, jobType, reason) => {
      const target = createTargetEmailStore({ paymentMethod: "bank_transfer" });

      const enqueued = await enqueueBookingTransitionNotifications(target, {
        propertyId: "f2000000-0000-0000-0000-000000000951",
        guestBookingId: "book_bank_001",
        occurredAt: "2026-09-01T10:00:00.000Z",
        transition: { eventType, fromStatus: "pending_payment", toStatus, reason },
      });

      expect(enqueued).toHaveLength(1);
      expect(enqueued[0]?.jobType).toBe(jobType);
    },
  );

  it("tells the hotel when a request it did not answer expires", async () => {
    const target = createTargetEmailStore({
      paymentMethod: "pay_at_property",
      bookingMetadata: { acceptanceMode: "request" },
    });
    const enqueued = await enqueueBookingTransitionNotifications(target, {
      propertyId: "f2000000-0000-0000-0000-000000000951",
      guestBookingId: "book_bank_001",
      occurredAt: "2026-09-01T10:00:00.000Z",
      transition: {
        eventType: "guest_booking.expired",
        fromStatus: "pending_payment",
        toStatus: "expired",
      },
    });
    expect(enqueued.map((job) => job.jobType)).toEqual([
      "email.booking-expired",
      "email.booking-host-request-expired",
    ]);
  });

  it.each([null, "", "invalid", "guest@example.test\nother@example.test"])(
    "rejects a directly supplied invalid host recipient: %s",
    async (email) => {
      const target = createTargetEmailStore();
      const input = bookingEmailInput({ kind: "host_new_booking" });
      input.recipient = { role: "host", email };
      await expect(enqueueBookingLifecycleEmailJob(target, input)).rejects.toThrow(
        "A valid host notification recipient is required.",
      );
      expect(target.calls).toHaveLength(0);
    },
  );

  it("records a missing host recipient without queuing an undeliverable job", async () => {
    const target = createTargetEmailStore({ hostEmail: null });

    const enqueued = await enqueueBookingTransitionNotifications(target, {
      propertyId: "f2000000-0000-0000-0000-000000000951",
      guestBookingId: "book_bank_001",
      occurredAt: "2026-09-01T10:00:00.000Z",
      transition: {
        eventType: "guest_booking.created",
        fromStatus: null,
        toStatus: "confirmed",
      },
    });

    expect(enqueued).toHaveLength(1);
    expect(enqueued[0]?.jobKey).toContain(":recipient:guest:");
    const payloads = target.calls
      .filter((call) => call.text.includes("INSERT INTO platform.jobs"))
      .map((call) => JSON.parse(String(call.values?.[8])));
    expect(payloads).toHaveLength(1);
    expect(payloads[0].recipientRole).toBe("guest");
    const audit = target.requiredCall("'booking.notification.missing_recipient'");
    expect(JSON.parse(String(audit.values?.[8]))).toMatchObject({
      reason: "host_recipient_missing",
      outcome: "blocked",
      recipientRole: "host",
    });
    const recipientQuery = target.requiredCall('AS "hostEmail"').text;
    expect(recipientQuery).toContain("contact.purpose = 'operations'");
    expect(recipientQuery).toContain(
      "contact.purpose = 'general' AND contact.source_system IN ('platform', 'booking')",
    );
    expect(recipientQuery).not.toContain("contact.purpose = 'creator'");
  });

  it("records a missing guest recipient without queuing an undeliverable job (VAY-2525)", async () => {
    // A PMS booking an AI change made without a guest email, cancelled later.
    const target = createTargetEmailStore({ guestEmail: null, paymentMethod: "cash" });
    const enqueued = await enqueueBookingTransitionNotifications(target, {
      propertyId: "f2000000-0000-0000-0000-000000000951",
      guestBookingId: "book_bank_001",
      occurredAt: "2026-09-01T10:00:00.000Z",
      transition: {
        eventType: "guest_booking.created",
        fromStatus: null,
        toStatus: "confirmed",
        reason: PMS_MANUAL_BOOKING_CREATED_REASON,
      },
    });
    expect(enqueued).toEqual([]);
    expect(target.calls.some((call) => call.text.includes("INSERT INTO platform.jobs"))).toBe(
      false,
    );
    const audit = target.requiredCall("'booking.notification.missing_recipient'");
    expect(audit.values?.[0]).toContain(":recipient:guest:");
    expect(JSON.parse(String(audit.values?.[8]))).toMatchObject({
      reason: "guest_recipient_missing",
      outcome: "blocked",
      recipientRole: "guest",
      notificationType: "final_confirmation",
    });
  });

  it("sends a PMS calendar booking's guest the booking page's confirmation and the hotel nothing (VAY-2492)", async () => {
    const created = async (reason?: string, toStatus = "confirmed") => {
      const target = createTargetEmailStore({
        paymentMethod: "cash",
        accommodation: "2 × Studio",
      });
      const enqueued = await enqueueBookingTransitionNotifications(target, {
        propertyId: "f2000000-0000-0000-0000-000000000951",
        guestBookingId: "book_bank_001",
        occurredAt: "2026-09-01T10:00:00.000Z",
        transition: {
          eventType: "guest_booking.created",
          fromStatus: null,
          toStatus,
          ...(reason ? { reason } : {}),
        },
      });
      const payloads = target.calls
        .filter((call) => call.text.includes("INSERT INTO platform.jobs"))
        .map((call) => JSON.parse(String(call.values?.[8])));
      return { jobTypes: enqueued.map((job) => job.jobType), payloads, target };
    };

    const pms = await created(PMS_MANUAL_BOOKING_CREATED_REASON);
    expect(pms.jobTypes).toEqual([BOOKING_FINAL_CONFIRMATION_EMAIL_JOB_TYPE]);
    expect(pms.payloads).toEqual([
      expect.objectContaining({
        to: "guest@example.test",
        recipientRole: "guest",
        template: "booking_final_confirmation",
        subject: "Booking confirmed - B-BANK-001",
      }),
    ]);
    expect(pms.payloads[0].text).toContain("Accommodation: 2 × Studio");
    // The snapshot names a PMS booking's assigned room types when nothing else names its rooms.
    expect(pms.target.requiredCall('AS "hostEmail"').text).toMatch(
      /FROM pms\.operational_booking_assignments assignment[\s\S]*booking\.source_system = 'pms'/,
    );

    // A booking-page booking still gets one guest confirmation, and the hotel its own email.
    const page = await created();
    expect(page.jobTypes).toEqual([
      BOOKING_FINAL_CONFIRMATION_EMAIL_JOB_TYPE,
      "email.booking-host-new-booking",
    ]);
    // Same email, word for word.
    const pageGuest = page.payloads.find((payload) => payload.recipientRole === "guest");
    expect(pms.payloads[0]).toMatchObject({ subject: pageGuest.subject, text: pageGuest.text });

    expect((await created(PMS_MANUAL_BOOKING_CREATED_REASON, "pending_payment")).jobTypes).toEqual(
      [],
    );
  });
});

type QueryCall = { text: string; values?: readonly unknown[] };

function createTargetEmailStore(snapshotOverrides: Record<string, unknown> = {}): {
  calls: QueryCall[];
  query<T extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: readonly unknown[],
  ): Promise<{ rows: T[] }>;
  requiredCall(fragment: string): QueryCall;
} {
  const calls: QueryCall[] = [];
  const jobs = new Map<string, string>();
  let sequence = 0;

  return {
    calls,
    async query<T extends QueryResultRow = QueryResultRow>(
      text: string,
      values?: readonly unknown[],
    ): Promise<{ rows: T[] }> {
      calls.push({ text, values });
      if (text.includes('AS "hostEmail"')) {
        return {
          rows: [
            {
              propertyId: "f2000000-0000-0000-0000-000000000951",
              guestBookingId: "book_bank_001",
              bookingReference: "B-BANK-001",
              guestEmail: "guest@example.test",
              guestName: "Ada Guest",
              hostEmail: "reservations@alpenrose.test",
              propertyName: "Hotel Alpenrose",
              checkIn: "2026-09-12",
              checkOut: "2026-09-15",
              totalAmount: "600.00",
              balanceAmount: "200.00",
              currency: "EUR",
              paymentMethod: "card",
              bookingMetadata: {},
              ...snapshotOverrides,
            } as unknown as T,
          ],
        };
      }
      if (text.includes("INSERT INTO platform.domain_events")) {
        sequence += 1;
        return { rows: [{ eventId: `event_booking_email_${sequence}` } as unknown as T] };
      }
      if (text.includes("INSERT INTO platform.jobs")) {
        const jobKey = String(values?.[0]);
        const existingJobId = jobs.get(jobKey);
        if (existingJobId) {
          return { rows: [{ jobId: existingJobId, replay: true } as unknown as T] };
        }
        const jobId = `job_booking_email_${jobs.size + 1}`;
        jobs.set(jobKey, jobId);
        return { rows: [{ jobId, replay: false } as unknown as T] };
      }
      return { rows: [] as T[] };
    },
    requiredCall(fragment: string) {
      const call = calls.find((candidate) => candidate.text.includes(fragment));
      expect(call, fragment).toBeDefined();
      return call!;
    },
  };
}

function bookingEmailInput(
  overrides: Partial<BookingLifecycleEmailInput>,
): BookingLifecycleEmailInput {
  return {
    kind: "reserved_pending_payment",
    occurredAt: "2026-09-01T10:00:00.000Z",
    correlationId: "corr-booking-email-001",
    causationId: "booking.accept:book_bank_001",
    actor: { type: "user", userId: "f1000000-0000-0000-0000-000000000951" },
    recipient: { role: "guest", email: "guest@example.test" },
    transition: {
      eventType: "guest_booking.accepted",
      fromStatus: "pending_payment",
      toStatus: "confirmed",
    },
    booking: {
      propertyId: "f2000000-0000-0000-0000-000000000951",
      guestBookingId: "book_bank_001",
      bookingReference: "B-BANK-001",
      guestEmail: "guest@example.test",
      guestName: "Ada Guest",
      propertyName: "Hotel Alpenrose",
      checkIn: "2026-09-12",
      checkOut: "2026-09-15",
      totalAmount: "600.00",
      balanceAmount: "200.00",
      currency: "EUR",
      paymentMethod: "bank_transfer",
    },
    ...overrides,
  };
}
