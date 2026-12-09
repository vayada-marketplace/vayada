import { describe, expect, it } from "vitest";

import { BookingEmailProviderError } from "../jobs/bookingEmailDelivery.js";

import {
  connectionEmail,
  createHotelAlerts,
  handoverEmail,
  recipients,
  type ConnectionAlert,
  type HandoverAlert,
  type HotelAlertStore,
} from "./hotelAlerts.js";

/** VAY-2552 part 2: Concierge's emails to the hotel, texts from the design page. */
const ADMIN = "https://next-booking-admin.vayada.com";
const handover: HandoverAlert = {
  id: "c1",
  handedOverAt: new Date("2026-12-08T09:00:00.123Z"),
  reason: "templates_only",
  guestUsername: "lukas.travels",
  guestName: "Lukas Berger",
  hotelName: "Kalani Villas",
  hotelEmail: "reservations@kalanivillas.test",
  emailOn: true,
  request: null,
};
const lost: ConnectionAlert = {
  id: "k1",
  kind: "lost",
  reason: "token_invalid",
  // 18:02 in Bali.
  at: new Date("2026-11-24T10:02:00Z"),
  username: "kalanivillas",
  hotelName: "Kalani Villas",
  timeZone: "Asia/Makassar",
  hotelEmail: "reservations@kalanivillas.test",
  connectorEmail: "owner@kalanivillas.test",
};

describe("Concierge's hotel emails (VAY-2552)", () => {
  it("tells the team about a handover, with the guest, the reason and the chat in Instagram", () => {
    expect(handoverEmail(handover)).toEqual({
      subject: "Instagram chat for your team: @lukas.travels",
      text: [
        "Hello,",
        "",
        "Concierge handed an Instagram chat to your team at Kalani Villas.",
        "",
        "Guest: Lukas Berger (@lukas.travels)",
        "Why: Concierge sends one first reply for now. Your team answers from there.",
        "",
        "Please answer the guest in Instagram:",
        "https://ig.me/m/lukas.travels",
        "",
        'You get this email because "Email me when a chat is handed over" is on, on the Concierge page in Booking Admin.',
        "vayada",
      ].join("\n"),
    });
    expect(handoverEmail({ ...handover, reason: "limit_offers" }).text).toContain(
      "Why: Concierge sent 3 offers in this chat, the most per chat.",
    );
    // Every reason VAY-2544's replies hand over with has its line.
    for (const reason of [
      "not_a_request",
      "unclear",
      "declined_nearest",
      "after_offer",
      "group",
      "nothing_free",
      "no_fit",
      "not_bookable",
      "no_booking_page",
      "search_failed",
      "nothing_priced",
      "full_no_questions_left",
      "asked_for_person",
    ])
      expect(handoverEmail({ ...handover, reason }).text, reason).toMatch(/\nWhy: \S/);
    expect(handoverEmail({ ...handover, reason: "asked_for_person" }).text).toContain(
      "Why: The guest asked for a person.",
    );
    // A limit's handover doesn't show the request before the guest's last message.
    expect(
      handoverEmail({
        ...handover,
        reason: "limit_offers",
        request: { stay: { checkIn: "2027-01-02", checkOut: "2027-01-06" }, adults: 2 },
      }).text,
    ).not.toContain("Asked about");
    // VAY-2544's reasons, and what the guest asked about (the design page's line).
    expect(
      handoverEmail({
        ...handover,
        reason: "nothing_free",
        request: { stay: { checkIn: "2027-01-02", checkOut: "2027-01-06" }, adults: 2 },
      }).text,
    ).toContain(
      "Why: Nothing is free within 60 days of the guest's dates.\nAsked about: 2–6 Jan · 2 adults\n\nPlease answer",
    );

    // Only a name, an unknown reason, and a name that tries to add a line.
    const bare = handoverEmail({
      ...handover,
      guestUsername: null,
      guestName: "Anna\r\nBcc:\u2028\u202esomeone",
      reason: "later_reason",
    });
    expect(bare.subject).toBe("Instagram chat for your team: Anna Bcc: someone");
    expect(bare.text).toContain(
      "Guest: Anna Bcc: someone\n\nPlease answer the guest in Instagram.\n",
    );
    expect(bare.text).not.toContain("Why:");
    // Neither a name nor a username: the design's words for the guest.
    const nobody = handoverEmail({ ...handover, guestUsername: null, guestName: null });
    expect(nobody.subject).toBe("Instagram chat for your team");
    expect(nobody.text).toContain("Guest: a guest on Instagram\nWhy: ");
    expect(bare.text).not.toContain("ig.me");
  });

  it("says when Instagram stopped, in the hotel's time, and why when Meta's 90 days ran out", () => {
    expect(connectionEmail(lost, ADMIN)).toEqual({
      subject: "Concierge is paused: Instagram is not connected",
      text: [
        "Hello,",
        "",
        "Since 24 Nov, 18:02, Instagram no longer gives Concierge access to the messages of @kalanivillas (Kalani Villas), for example after a password change or when access was removed.",
        "",
        "Concierge is paused: new DMs get no automatic reply until you reconnect. Your team still sees and answers every message in Instagram.",
        "",
        "Reconnect Instagram in Booking Admin:",
        `${ADMIN}/concierge`,
        "",
        "vayada",
      ].join("\n"),
    });
    expect(connectionEmail({ ...lost, reason: "data_access_expired" }, ADMIN).text).toContain(
      "(Kalani Villas), because Meta asks for a new Facebook login every 90 days.",
    );
    // A broken time zone falls back to UTC.
    expect(connectionEmail({ ...lost, timeZone: "Bali/Nowhere" }, ADMIN).text).toContain(
      "Since 24 Nov, 10:02,",
    );
  });

  it("asks to reconnect by the day Meta's data access ends", () => {
    const reminder = connectionEmail(
      { ...lost, kind: "reconnect", reason: null, at: new Date("2027-02-12T03:00:00Z") },
      ADMIN,
    );
    expect(reminder).toEqual({
      subject: "Reconnect Instagram by 12 Feb to keep Concierge answering",
      text: [
        "Hello,",
        "",
        "Meta asks for a new Facebook login every 90 days, so that Concierge keeps access to the messages of @kalanivillas (Kalani Villas). The next one is due by 12 Feb.",
        "",
        "Please reconnect Instagram by 12 Feb. It takes a minute: open Concierge in Booking Admin, choose Reconnect and log in with Facebook as before.",
        `${ADMIN}/concierge`,
        "",
        "If you don't, Instagram can stop Concierge's access from 12 Feb. Concierge then pauses and new DMs get no automatic reply.",
        "",
        "vayada",
      ].join("\n"),
    });
  });

  it("sends the connection emails also to the person who connected, once per address", () => {
    expect(recipients(" a@hotel.test ", "b@hotel.test")).toEqual([
      { key: "hotel", to: "a@hotel.test" },
      { key: "connector", to: "b@hotel.test" },
    ]);
    expect(recipients("A@hotel.test", "a@hotel.test")).toEqual([
      { key: "hotel", to: "A@hotel.test" },
    ]);
    expect(recipients(null, "b@hotel.test")).toEqual([{ key: "connector", to: "b@hotel.test" }]);
    expect(recipients(null, null)).toEqual([]);
  });

  it("sends each email once and marks it only when every recipient got it", async () => {
    const marked: string[] = [];
    const sent: { to: string; subject: string; idempotencyKey: string }[] = [];
    let handovers = [
      handover,
      { ...handover, id: "c2", hotelEmail: null },
      // The hotel turned these emails off: done without one.
      { ...handover, id: "c3", emailOn: false },
    ];
    let connections = [lost];
    const store: HotelAlertStore = {
      async handovers(propertyIds, limit) {
        expect([propertyIds, limit]).toEqual([["hotel-1"], 20]);
        return handovers;
      },
      async connections() {
        return connections;
      },
      async markHandover(alert) {
        marked.push(`handover ${alert.id}`);
      },
      async markLostEmailSent(alert) {
        marked.push(`lost email ${alert.id}`);
      },
      async markConnection(alert) {
        marked.push(`${alert.kind} ${alert.id}`);
      },
    };
    let down = "owner@kalanivillas.test";
    const alerts = createHotelAlerts({
      store,
      delivery: {
        async send(input) {
          if (input.to === down) throw new Error("Booking email provider returned HTTP 503.");
          expect(input.emailProduct).toBe("platform");
          sent.push({ to: input.to, subject: input.subject, idempotencyKey: input.idempotencyKey });
        },
      },
      bookingAdminOrigin: ADMIN,
      propertyIds: ["hotel-1"],
    });

    expect(await alerts.run()).toEqual({
      emailed: 2,
      failed: 1,
      unaddressed: 1,
      failure: "Booking email provider returned HTTP 503.",
    });
    expect(sent).toEqual([
      {
        to: "reservations@kalanivillas.test",
        subject: "Instagram chat for your team: @lukas.travels",
        idempotencyKey: `concierge-handover:c1:${handover.handedOverAt.getTime()}:hotel`,
      },
      {
        to: "reservations@kalanivillas.test",
        subject: "Concierge is paused: Instagram is not connected",
        idempotencyKey: `concierge-lost:k1:${lost.at.getTime()}:hotel`,
      },
    ]);
    // No address for c2: nothing to send, done. The lost email waits for the person who connected.
    // The hotel's copy went out: the page may say "We also sent you an email."
    expect(marked).toEqual(["handover c1", "handover c2", "handover c3", "lost email k1"]);

    // The next run: the hotel's email again (the provider drops the repeat), now the person's too.
    handovers = [];
    down = "";
    sent.length = 0;
    expect(await alerts.run()).toEqual({ emailed: 2, failed: 0, unaddressed: 0 });
    expect(sent.map((email) => email.idempotencyKey)).toEqual([
      `concierge-lost:k1:${lost.at.getTime()}:hotel`,
      `concierge-lost:k1:${lost.at.getTime()}:connector`,
    ]);
    expect(marked).toEqual([
      "handover c1",
      "handover c2",
      "handover c3",
      "lost email k1",
      "lost email k1",
      "lost k1",
    ]);

    // Closing: nothing more is sent.
    connections = [lost];
    sent.length = 0;
    expect(await alerts.run(20, () => true)).toEqual({ emailed: 0, failed: 0, unaddressed: 0 });
    expect(sent).toEqual([]);
  });

  it("takes the provider's 409 as sent and a refusal as final; only a down provider is tried again", async () => {
    const marked: string[] = [];
    const answers: Record<string, number> = {
      "a@hotel.test": 409,
      "b@hotel.test": 422,
      "c@hotel.test": 429,
    };
    const store: HotelAlertStore = {
      handovers: async () => [
        { ...handover, id: "sent-before", hotelEmail: "a@hotel.test" },
        { ...handover, id: "bad-address", hotelEmail: "b@hotel.test" },
        { ...handover, id: "too-many", hotelEmail: "c@hotel.test" },
      ],
      connections: async () => [
        { ...lost, id: "lost-sent-before", hotelEmail: "a@hotel.test", connectorEmail: null },
        { ...lost, id: "lost-bad-address", hotelEmail: "b@hotel.test", connectorEmail: null },
        { ...lost, id: "lost-unaddressed", hotelEmail: null, connectorEmail: null },
      ],
      async markHandover(alert) {
        marked.push(alert.id);
      },
      async markLostEmailSent(alert) {
        marked.push(`email went out: ${alert.id}`);
      },
      async markConnection(alert) {
        marked.push(alert.id);
      },
    };
    const alerts = createHotelAlerts({
      store,
      delivery: {
        async send(input) {
          throw new BookingEmailProviderError(answers[input.to]!);
        },
      },
      bookingAdminOrigin: ADMIN,
      propertyIds: ["hotel-1"],
    });

    expect(await alerts.run()).toEqual({
      emailed: 0,
      failed: 3,
      unaddressed: 1,
      failure: "Booking email provider returned HTTP 422.",
    });
    // A 409 means it went out before; a refusal or nobody to send to means no email went out.
    expect(marked).toEqual([
      "sent-before",
      "bad-address",
      "email went out: lost-sent-before",
      "lost-sent-before",
      "lost-bad-address",
      "lost-unaddressed",
    ]);
  });
});
