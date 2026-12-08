import { randomBytes, randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  createHotelSetupOrdinaryLoginFixture,
  type HotelSetupOrdinaryLoginFixture,
} from "../hotelSetupOrdinaryLogin.fixture.js";
import {
  confirmationText,
  createBookingConfirmations,
  createPgBookingConfirmationStore,
} from "./bookingConfirmations.js";
import { createConciergeCore } from "./core.js";
import { createFakeChannel, type FakeChannel } from "./fakeChannel.fixture.js";
import { conciergeGuestData, type Hotel } from "./guestData.fixture.js";
import { createPgConciergeStore } from "./store.js";
import { ANONYMOUS_CONVERSATION } from "../jobs/conciergeRetention.js";

/**
 * VAY-2549 on real PostgreSQL, run by the ordinary API login: a confirmed booking from an offer
 * marks the chat booked and, with the fake sender, thanks the guest once while the window is open.
 */
const url = process.env["TEST_DATABASE_URL"];
const GARDEN = "44444444-4444-4444-8444-444444444444";
const HOUR = 60 * 60 * 1000;

describe.skipIf(!url)("Concierge booking confirmations (VAY-2549)", () => {
  let admin: pg.Client;
  let fixture: HotelSetupOrdinaryLoginFixture;
  let pool: pg.Pool;
  let data: ReturnType<typeof conciergeGuestData>;
  let live: Hotel;
  let off: Hotel;
  let fake: FakeChannel;
  let recorded: string[];
  let confirmations: ReturnType<typeof createBookingConfirmations>;
  let store: ReturnType<typeof createPgBookingConfirmationStore>;
  let guests = 0;
  // Only this file's offers are run: other suites' offers may share the database.
  const mine = new Set<string>();

  /** A chat whose guest last wrote `ago` ms back, its offer, and a booking from it. */
  const bookedOffer = async (
    h: Hotel,
    options: { ago?: number; status?: string; perk?: string; stay?: [string, string] } = {},
  ) => {
    const guest = `95000000000000${String(++guests).padStart(2, "0")}`;
    const chat = await data.conversation(
      h,
      guest,
      new Date(Date.now() - (options.ago ?? HOUR)),
      "mara.guest",
    );
    const offerId = await data.offer(chat, new Date());
    mine.add(offerId);
    const booking = await storeBooking(
      h,
      offerId,
      options.status ?? "confirmed",
      options.perk,
      options.stay,
    );
    return { guest, chat, offerId, ...booking };
  };
  const storeBooking = async (
    h: Hotel,
    offerId: string,
    status: string,
    perk?: string,
    [checkIn, checkOut] = ["2027-03-05", "2027-03-08"],
  ) => {
    const bookingId = randomUUID();
    const reference = `VAY-${randomBytes(16).toString("hex").toUpperCase()}`;
    await admin.query(
      `INSERT INTO booking.guest_bookings(id, property_id, public_reference, booking_channel,
         direct_booking_source, lifecycle_status, check_in, check_out, currency, total_amount,
         room_count, adults, children, booking_metadata)
       VALUES ($1, $2, $3, 'direct', 'booking_engine', $4, $6, $7, 'EUR', 900, 1, 2, 0, $5)`,
      [
        bookingId,
        h.propertyId,
        reference,
        status,
        {
          pricingSelections: [{ roomTypeId: GARDEN }],
          conciergeOffer: { offerId, channel: "instagram", ...(perk ? { perk } : {}) },
        },
        checkIn,
        checkOut,
      ],
    );
    await admin.query("UPDATE booking.concierge_offers SET booking_id = $2 WHERE id = $1", [
      offerId,
      bookingId,
    ]);
    return { bookingId, reference };
  };
  const chatRow = async (id: string) =>
    (
      await admin.query<{
        status: string;
        booking_id: string | null;
        status_reason: string | null;
      }>(
        "SELECT status, booking_id, status_reason FROM booking.concierge_conversations WHERE id = $1",
        [id],
      )
    ).rows[0]!;
  const sentTo = (guest: string) => fake.sent.filter((one) => one.guestExternalId === guest);
  const run = () => confirmations.run();

  beforeAll(async () => {
    admin = new pg.Client({ connectionString: url });
    await admin.connect();
    data = conciergeGuestData(admin);
    fixture = await createHotelSetupOrdinaryLoginFixture(admin, url!);
    pool = new pg.Pool({ connectionString: fixture.connectionString, max: 3 });
    live = await data.hotel();
    off = await data.hotel();
    await admin.query(
      "INSERT INTO booking.concierge_settings (property_id, live, went_live_at) VALUES ($1, true, now())",
      [live.propertyId],
    );
    fake = createFakeChannel();
    recorded = [];
    const conciergeStore = createPgConciergeStore(pool);
    const core = createConciergeCore({
      store: conciergeStore,
      channels: [fake],
      openToken: async () => "test-token",
      responder: { respond: async () => null },
      async onSent(sent) {
        recorded.push(sent.guestExternalId);
      },
    });
    store = createPgBookingConfirmationStore(pool);
    confirmations = createBookingConfirmations({
      confirmations: {
        due: async () => (await store.due(10_000)).filter((due) => mine.has(due.offerId)),
        markBooked: store.markBooked,
      },
      store: conciergeStore,
      send: core.send,
    });
  });

  afterAll(async () => {
    await admin
      ?.query("DELETE FROM booking.guest_bookings WHERE property_id = ANY($1::uuid[])", [
        [live?.propertyId, off?.propertyId],
      ])
      .catch(() => {});
    await pool?.end();
    await fixture?.drop();
    await data?.cleanup();
    await admin?.end();
  });

  it("a confirmed booking gives one thank-you and a booked chat, once", async () => {
    const one = await bookedOffer(live, { perk: "Free airport pickup" });
    await run();
    expect(sentTo(one.guest).map((sent) => sent.message)).toEqual([
      {
        kind: "text",
        text: confirmationText("en", {
          firstName: "Mara",
          roomName: "Garden villa",
          checkIn: "2027-03-05",
          checkOut: "2027-03-08",
          reference: one.reference,
          perk: "Free airport pickup",
        }),
      },
    ]);
    expect(await chatRow(one.chat)).toEqual({
      status: "booked",
      booking_id: one.bookingId,
      status_reason: null,
    });
    // Recorded as Concierge's: in the Inbox, and its echo isn't taken for the team writing.
    expect(recorded.filter((guest) => guest === one.guest)).toHaveLength(1);
    const { rows } = await admin.query(
      "SELECT sent_by FROM booking.concierge_message_ids WHERE connection_id = $1",
      [live.connectionId],
    );
    expect(rows).toEqual([{ sent_by: "concierge" }]);

    await run();
    expect(sentTo(one.guest)).toHaveLength(1);
  });

  it("outside the 24-hour window nothing is sent, but the chat is still marked booked", async () => {
    const late = await bookedOffer(live, { ago: 25 * HOUR });
    await run();
    expect(sentTo(late.guest)).toEqual([]);
    expect(await chatRow(late.chat)).toMatchObject({
      status: "booked",
      booking_id: late.bookingId,
    });
  });

  it("with Concierge switched off nothing is sent, and the chat is marked booked", async () => {
    const quiet = await bookedOffer(off);
    await run();
    expect(sentTo(quiet.guest)).toEqual([]);
    expect(await chatRow(quiet.chat)).toMatchObject({ status: "booked" });
  });

  it("waits while the booking waits for payment, and confirms once it is confirmed", async () => {
    const unpaid = await bookedOffer(live, { status: "pending_payment" });
    await run();
    expect(sentTo(unpaid.guest)).toEqual([]);
    expect(await chatRow(unpaid.chat)).toMatchObject({ status: "offer_sent", booking_id: null });
    await admin.query(
      "UPDATE booking.guest_bookings SET lifecycle_status = 'confirmed' WHERE id = $1",
      [unpaid.bookingId],
    );
    await run();
    expect(sentTo(unpaid.guest)).toHaveLength(1);
  });

  it("a stay already over when Concierge sees it marks the chat booked and sends nothing", async () => {
    const over = await bookedOffer(live, { status: "completed" });
    await run();
    expect(sentTo(over.guest)).toEqual([]);
    expect(await chatRow(over.chat)).toMatchObject({
      status: "booked",
      booking_id: over.bookingId,
    });
  });

  it("a stay past its check-out date gets no thank-you, even when the guest just wrote", async () => {
    const past = await bookedOffer(live, { stay: ["2026-11-01", "2026-11-04"] });
    await run();
    expect(sentTo(past.guest)).toEqual([]);
    expect(await chatRow(past.chat)).toMatchObject({
      status: "booked",
      booking_id: past.bookingId,
    });
  });

  it("an anonymous chat is never linked to the booking, and making a chat anonymous drops the link", async () => {
    const erased = await bookedOffer(live);
    await admin.query(
      `UPDATE booking.concierge_conversations c SET ${ANONYMOUS_CONVERSATION} WHERE c.id = $2`,
      [new Date(), erased.chat],
    );
    await run();
    expect(sentTo(erased.guest)).toEqual([]);
    expect(await chatRow(erased.chat)).toMatchObject({ status: "booked", booking_id: null });

    const booked = await bookedOffer(live);
    await run();
    await admin.query(
      `UPDATE booking.concierge_conversations c SET ${ANONYMOUS_CONVERSATION} WHERE c.id = $2`,
      [new Date(), booked.chat],
    );
    expect(await chatRow(booked.chat)).toMatchObject({ status: "booked", booking_id: null });
  });

  it("a new booking of an offer freed by a cancelled one gets its own confirmation", async () => {
    const first = await bookedOffer(live);
    await run();
    await admin.query(
      "UPDATE booking.guest_bookings SET lifecycle_status = 'canceled' WHERE id = $1",
      [first.bookingId],
    );
    const second = await storeBooking(live, first.offerId, "confirmed");
    await run();
    expect(sentTo(first.guest)).toHaveLength(2);
    expect(sentTo(first.guest)[1]!.message).toMatchObject({
      text: expect.stringContaining(second.reference),
    });
    expect(await chatRow(first.chat)).toMatchObject({ booking_id: second.bookingId });
  });

  it("two tasks at once mark the booking once", async () => {
    const both = await bookedOffer(live);
    const marked = await Promise.all([
      store.markBooked(both.offerId, both.bookingId),
      store.markBooked(both.offerId, both.bookingId),
    ]);
    expect(marked.filter(Boolean)).toHaveLength(1);
    expect(await store.markBooked(both.offerId, both.bookingId)).toBeNull();
  });

  it("when Instagram refuses the message, the chat stays booked and notes the failed send", async () => {
    // Only this file's offers are run, and the earlier ones are handled: the next send is this one.
    const refused = await bookedOffer(live);
    fake.failNextSend({ ok: false, reason: "window_closed" });
    await run();
    expect(sentTo(refused.guest)).toEqual([]);
    expect(await chatRow(refused.chat)).toEqual({
      status: "booked",
      booking_id: refused.bookingId,
      status_reason: "send_failed",
    });
  });
});
