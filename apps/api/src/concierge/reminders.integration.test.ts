import { randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { LiveStaySearch, LiveStaySearchResult } from "../domains/liveStaySearch.js";
import {
  createHotelSetupOrdinaryLoginFixture,
  type HotelSetupOrdinaryLoginFixture,
} from "../hotelSetupOrdinaryLogin.fixture.js";
import { createPgConciergeConnections } from "./connections.js";
import { createConciergeCore } from "./core.js";
import { createFakeChannel, type FakeChannel } from "./fakeChannel.fixture.js";
import { conciergeGuestData, type Hotel } from "./guestData.fixture.js";
import { claimConciergeOffer } from "./offerBooking.js";
import { createPgConciergeOffers, type ConciergeOffers } from "./offers.js";
import { createPgReminderStore, createReminders, type ReminderStore } from "./reminders.js";
import { createPgConciergeStore } from "./store.js";

/**
 * VAY-2550 on real PostgreSQL, run by the ordinary API login: reminders 3 and 20 hours after the
 * guest's last message, never from 23 hours, at most once each, and none in any case that ends
 * them. The live stay search is a fake that finds the offered room free.
 */
const url = process.env["TEST_DATABASE_URL"];
const GARDEN = "44444444-4444-4444-8444-444444444444";
const PAGE = "https://book.villas.example";
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

describe.skipIf(!url)("Concierge offer reminders (VAY-2550)", () => {
  let admin: pg.Client;
  let fixture: HotelSetupOrdinaryLoginFixture;
  let pool: pg.Pool;
  let data: ReturnType<typeof conciergeGuestData>;
  let live: Hotel;
  let paused: Hotel;
  let disconnected: Hotel;
  // The fakes below: no room free, no live booking page.
  let full: Hotel;
  let pageless: Hotel;
  let crowded: Hotel;
  let fake: FakeChannel;
  let recorded: string[];
  let offers: ConciergeOffers;
  let store: ReminderStore;
  let reminders: ReturnType<typeof createReminders>;
  let guests = 0;
  // Only this file's offers are run: other suites' offers may share the database.
  const mine = new Set<string>();

  const freeSearch = async (input: LiveStaySearch) =>
    ({
      status: "available",
      rooms: [
        {
          roomTypeId: input.roomTypeId,
          name: "Garden villa",
          status: input.propertyId === full.propertyId ? "unavailable" : "available",
          roomsLeft: 2,
          rates: [
            {
              publicOfferKey: "pricing-offer.v2:garden",
              rateId: "flex",
              totalMinor: "90000",
              currency: "EUR",
              freeCancellationUntil: null,
            },
          ].filter(() => input.propertyId !== full.propertyId),
        },
      ],
    }) as unknown as LiveStaySearchResult;

  /** A chat whose guest last wrote `ago` ms back and got an offer a minute later. */
  const quietOffer = async (h: Hotel, ago: number, offerAfter = MINUTE) => {
    const guest = `96000000000000${String(++guests).padStart(2, "0")}`;
    const last = new Date(Date.now() - ago);
    const chat = await data.conversation(h, guest, last, "mara.guest");
    const offerId = await data.offer(chat, new Date(last.getTime() + offerAfter));
    mine.add(offerId);
    return { guest, chat, offerId };
  };
  const offerRow = async (id: string) =>
    (
      await admin.query<{
        reminder_1_at: Date | null;
        reminder_2_at: Date | null;
        reminder_token_hash: string | null;
      }>(
        "SELECT reminder_1_at, reminder_2_at, reminder_token_hash FROM booking.concierge_offers WHERE id = $1",
        [id],
      )
    ).rows[0]!;
  const chatRow = async (id: string) =>
    (
      await admin.query<{
        status: string;
        version: number;
        replies_on_day: number;
        updated_at: Date;
      }>(
        "SELECT status, version, replies_on_day, updated_at FROM booking.concierge_conversations WHERE id = $1",
        [id],
      )
    ).rows[0]!;
  /** Moves a chat and its offer `by` ms into the past. */
  const age = async (chat: string, by: number) => {
    await admin.query(
      `UPDATE booking.concierge_conversations
          SET last_guest_message_at = last_guest_message_at - $2 * interval '1 millisecond'
        WHERE id = $1`,
      [chat, by],
    );
    await admin.query(
      `UPDATE booking.concierge_offers
          SET created_at = created_at - $2 * interval '1 millisecond',
              expires_at = expires_at - $2 * interval '1 millisecond'
        WHERE conversation_id = $1`,
      [chat, by],
    );
  };
  const sentTo = (guest: string) =>
    fake.sent.filter((one) => one.guestExternalId === guest).map((one) => one.message);
  const run = () => reminders.run(10_000);

  beforeAll(async () => {
    admin = new pg.Client({ connectionString: url });
    await admin.connect();
    data = conciergeGuestData(admin);
    fixture = await createHotelSetupOrdinaryLoginFixture(admin, url!);
    pool = new pg.Pool({ connectionString: fixture.connectionString, max: 4 });
    live = await data.hotel();
    paused = await data.hotel();
    disconnected = await data.hotel();
    full = await data.hotel();
    pageless = await data.hotel();
    crowded = await data.hotel();
    await admin.query(
      `INSERT INTO booking.concierge_settings (property_id, live, went_live_at)
       VALUES ($1, true, now()), ($2, false, now()), ($3, true, now()), ($4, true, now()),
              ($5, true, now()), ($6, true, now())`,
      [
        live.propertyId,
        paused.propertyId,
        disconnected.propertyId,
        full.propertyId,
        pageless.propertyId,
        crowded.propertyId,
      ],
    );
    await admin.query(
      `UPDATE booking.concierge_connections
          SET status = 'disconnected', status_reason = 'hotel_disconnected', ended_at = now(),
              token_ciphertext = NULL, token_key_arn = NULL
        WHERE id = $1`,
      [disconnected.connectionId],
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
    offers = createPgConciergeOffers(pool);
    const pgStore = createPgReminderStore(pool);
    store = {
      ...pgStore,
      due: async (limit) => (await pgStore.due(limit)).filter((due) => mine.has(due.offerId)),
    };
    reminders = createReminders({
      reminders: store,
      offers,
      store: conciergeStore,
      search: freeSearch,
      bookingPage: async (propertyId) => (propertyId === pageless.propertyId ? null : PAGE),
      send: core.send,
    });
  });

  afterAll(async () => {
    await pool?.end();
    await fixture?.drop();
    await data?.cleanup();
    await admin?.end();
  });

  it("sends reminder 1 from 3 hours after the guest's last message, once, as a reply", async () => {
    const early = await quietOffer(live, 3 * HOUR - 2 * MINUTE);
    const due = await quietOffer(live, 3 * HOUR + MINUTE);
    // Its Inbox thread holds the guest's message from before the offer.
    const thread = await data.thread(
      live.propertyId,
      `${live.account}:${due.guest}`,
      new Date(Date.now() - 3 * HOUR - MINUTE),
    );
    await data.message(
      live.propertyId,
      thread,
      data.unique("mid"),
      new Date(Date.now() - 3 * HOUR - MINUTE),
    );
    const before = await chatRow(due.chat);
    await run();
    expect(sentTo(early.guest)).toEqual([]);
    expect(await offerRow(early.offerId)).toMatchObject({ reminder_1_at: null });
    expect(sentTo(due.guest)).toEqual([
      { kind: "text", text: "Hi Mara, Garden villa is still free for 5–8 Mar." },
    ]);
    // It counts as a reply; the version stays, so a guest message being answered still is.
    const after = await chatRow(due.chat);
    expect(after).toMatchObject({
      status: "offer_sent",
      version: before.version,
      replies_on_day: 1,
    });
    expect(after.updated_at.getTime()).toBeGreaterThan(before.updated_at.getTime());
    // Recorded as Concierge's: in the Inbox, and its echo isn't taken for the team writing.
    expect(recorded.filter((guest) => guest === due.guest)).toHaveLength(1);
    const { rows } = await admin.query(
      "SELECT sent_by FROM booking.concierge_message_ids WHERE connection_id = $1",
      [live.connectionId],
    );
    expect(rows).toEqual([{ sent_by: "concierge" }]);

    await run();
    expect(sentTo(due.guest)).toHaveLength(1);
    // The early one is due once 3 hours have passed.
    await age(early.chat, 3 * MINUTE);
    await run();
    expect(sentTo(early.guest)).toHaveLength(1);
  });

  it("sends reminder 2 from 20 hours, with the card and a second link that opens and books the offer", async () => {
    const one = await quietOffer(live, 3 * HOUR + MINUTE);
    await run();
    expect(sentTo(one.guest)).toHaveLength(1);
    await age(one.chat, 17 * HOUR);
    await run();
    await run();
    const [, text, cards] = sentTo(one.guest);
    expect(sentTo(one.guest)).toHaveLength(3);
    expect(text).toEqual({
      kind: "text",
      text: "Hi Mara, your offer for Garden villa on 5–8 Mar is still open. Here it is again:",
    });
    expect(cards).toMatchObject({
      kind: "offer_cards",
      cards: [
        {
          title: "Garden villa · 5–8 Mar",
          subtitle: "3 nights · 2 adults · €900 total",
          buttonLabel: "View & book offer",
        },
      ],
    });
    const link = cards?.kind === "offer_cards" ? cards.cards[0]!.url : "";
    expect(link.startsWith(`${PAGE}/en/offer/`)).toBe(true);
    const token = decodeURIComponent(link.slice(`${PAGE}/en/offer/`.length));

    // The second link is the same offer: the page reads it, it counts as opened, it books.
    expect(await offers.read(token)).toMatchObject({
      id: one.offerId,
      propertyId: live.propertyId,
    });
    expect(await offers.markOpened(token, live.propertyId)).toBe(true);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      expect(
        await claimConciergeOffer(client, token, {
          id: randomUUID(),
          propertyId: live.propertyId,
          checkIn: "2027-03-05",
          checkOut: "2027-03-08",
          rooms: [{ roomTypeId: GARDEN, rateId: "flex" }],
          quotedAt: new Date().toISOString(),
        }),
      ).toMatchObject({ offerId: one.offerId, channel: "instagram" });
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
    expect(await chatRow(one.chat)).toMatchObject({ replies_on_day: 2 });
  });

  it("a reminder 1 not sent by 19 hours gives way to reminder 2; nothing from 23 hours", async () => {
    const gap = await quietOffer(live, 19 * HOUR + MINUTE);
    const late = await quietOffer(live, 20 * HOUR + MINUTE);
    const over = await quietOffer(live, 23 * HOUR + MINUTE);
    await run();
    expect(sentTo(gap.guest)).toEqual([]);
    expect(await offerRow(gap.offerId)).toMatchObject({ reminder_1_at: null, reminder_2_at: null });
    expect(sentTo(late.guest)).toHaveLength(2);
    expect(await offerRow(late.offerId)).toMatchObject({ reminder_1_at: null });
    expect((await offerRow(late.offerId)).reminder_2_at).not.toBeNull();
    expect(sentTo(over.guest)).toEqual([]);
    expect(await offerRow(over.offerId)).toEqual({
      reminder_1_at: null,
      reminder_2_at: null,
      reminder_token_hash: null,
    });
  });

  it("sends none when the guest wrote again, booked, or the team has the chat", async () => {
    const wroteAgain = await quietOffer(live, 3 * HOUR + MINUTE, -MINUTE);
    const booked = await quietOffer(live, 3 * HOUR + MINUTE);
    await admin.query("UPDATE booking.concierge_offers SET booking_id = $2 WHERE id = $1", [
      booked.offerId,
      randomUUID(),
    ]);
    const handedOver = await quietOffer(live, 3 * HOUR + MINUTE);
    await admin.query(
      "UPDATE booking.concierge_conversations SET status = 'handed_over' WHERE id = $1",
      [handedOver.chat],
    );
    const takenOver = await quietOffer(live, 3 * HOUR + MINUTE);
    await admin.query(
      "UPDATE booking.concierge_conversations SET team_active_until = now() + interval '7 days' WHERE id = $1",
      [takenOver.chat],
    );
    // The Inbox has a guest message after the offer that Concierge's own record missed.
    const inboxOnly = await quietOffer(live, 3 * HOUR + MINUTE);
    const thread = await data.thread(
      live.propertyId,
      `${live.account}:${inboxOnly.guest}`,
      new Date(Date.now() - HOUR),
    );
    await data.message(live.propertyId, thread, data.unique("mid"), new Date(Date.now() - HOUR));
    // The offer's own messages didn't all go out: the guest may never have seen it.
    const unsent = await quietOffer(live, 3 * HOUR + MINUTE);
    await admin.query(
      "UPDATE booking.concierge_conversations SET status_reason = 'send_failed' WHERE id = $1",
      [unsent.chat],
    );
    const ended = [wroteAgain, booked, handedOver, takenOver, inboxOnly, unsent];
    await run();
    for (const one of ended) {
      expect(sentTo(one.guest)).toEqual([]);
      expect(await offerRow(one.offerId)).toMatchObject({ reminder_1_at: null });
    }
  });

  it("sends none for a replaced or expired offer, or with Concierge paused or disconnected", async () => {
    const replaced = await quietOffer(live, 3 * HOUR + MINUTE);
    await admin.query("UPDATE booking.concierge_offers SET replaced_at = now() WHERE id = $1", [
      replaced.offerId,
    ]);
    const expired = await quietOffer(live, 3 * HOUR + MINUTE);
    await admin.query(
      "UPDATE booking.concierge_offers SET expires_at = now() - interval '1 minute' WHERE id = $1",
      [expired.offerId],
    );
    const off = await quietOffer(paused, 3 * HOUR + MINUTE);
    const gone = await quietOffer(disconnected, 3 * HOUR + MINUTE);
    await run();
    for (const one of [replaced, expired, off, gone]) {
      expect(sentTo(one.guest)).toEqual([]);
      expect(await offerRow(one.offerId)).toMatchObject({ reminder_1_at: null });
    }
    // Switched on again, the pause ended the reminders of older offers: guest messages that came
    // meanwhile weren't read. Offers made since get theirs.
    await age(off.chat, 2 * HOUR);
    const connections = createPgConciergeConnections(pool, {} as never);
    expect(await connections.setLive(paused.propertyId, true, null)).toBe(true);
    await run();
    expect(sentTo(off.guest)).toEqual([]);
    await admin.query(
      "UPDATE booking.concierge_settings SET live_since = now() - interval '4 hours' WHERE property_id = $1",
      [paused.propertyId],
    );
    const since = await quietOffer(paused, 3 * HOUR + MINUTE);
    await run();
    expect(sentTo(off.guest)).toEqual([]);
    expect(sentTo(since.guest)).toHaveLength(1);
  });

  it("no room free, no live booking page, or the hotel over its day: handled, nothing sent", async () => {
    const soldOut = await quietOffer(full, 3 * HOUR + MINUTE);
    const noPage = await quietOffer(pageless, 3 * HOUR + MINUTE);
    const busyHotel = await quietOffer(crowded, 3 * HOUR + MINUTE);
    const other = await data.conversation(crowded, "9600000000009999", new Date());
    await admin.query(
      `UPDATE booking.concierge_conversations
          SET replies_day = (now() AT TIME ZONE 'UTC')::date, replies_on_day = 500
        WHERE id = $1`,
      [other],
    );
    await run();
    for (const one of [soldOut, noPage, busyHotel]) {
      expect(sentTo(one.guest)).toEqual([]);
      expect((await offerRow(one.offerId)).reminder_1_at).not.toBeNull();
      expect(await chatRow(one.chat)).toMatchObject({ status: "offer_sent", replies_on_day: 0 });
    }
  });

  it("over the guest's daily limit it is handled quietly: nothing sent, no handover", async () => {
    const busy = await quietOffer(live, 3 * HOUR + MINUTE);
    await admin.query(
      `UPDATE booking.concierge_conversations
          SET replies_day = (now() AT TIME ZONE 'UTC')::date, replies_on_day = 20
        WHERE id = $1`,
      [busy.chat],
    );
    await run();
    expect(sentTo(busy.guest)).toEqual([]);
    expect((await offerRow(busy.offerId)).reminder_1_at).not.toBeNull();
    expect(await chatRow(busy.chat)).toMatchObject({ status: "offer_sent", replies_on_day: 20 });
  });

  it("two tasks at once send a reminder once; a guest who writes after the claim stops it", async () => {
    const one = await quietOffer(live, 3 * HOUR + MINUTE);
    await Promise.all([run(), run()]);
    expect(sentTo(one.guest)).toHaveLength(1);

    const racing = await quietOffer(live, 3 * HOUR + MINUTE);
    expect(await store.claim({ offerId: racing.offerId, stage: 1 }, null)).toMatchObject({
      conversationId: racing.chat,
      guestExternalId: racing.guest,
      repliesToday: 0,
    });
    await admin.query(
      "UPDATE booking.concierge_conversations SET last_guest_message_at = now() WHERE id = $1",
      [racing.chat],
    );
    expect(await store.countReply(racing.offerId)).toBe(false);
    expect(await chatRow(racing.chat)).toMatchObject({ replies_on_day: 0 });
  });
});
