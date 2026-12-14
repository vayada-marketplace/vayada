import { randomBytes, randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  createHotelSetupOrdinaryLoginFixture,
  type HotelSetupOrdinaryLoginFixture,
} from "../hotelSetupOrdinaryLogin.fixture.js";
import { createConciergeCore } from "./core.js";
import { createFakeChannel } from "./fakeChannel.fixture.js";
import { createRulesResponder, RULES_TEXTS } from "./rulesResponder.js";
import { createPgConciergeStore, readHotelName, type ActiveConnection } from "./store.js";

/**
 * VAY-2537: Concierge's tables (0565) on real PostgreSQL, written by the ordinary API login as in
 * production.
 */
const url = process.env["TEST_DATABASE_URL"];
const KEY = "arn:aws:kms:eu-west-1:269416271598:key/test";
const DAY = 24 * 60 * 60 * 1000;
// Strings, not numbers: Instagram ids are past JavaScript's safe integer range.
const RUN = String(Date.now());
const NO_COUNT = { reply: false, offers: 0 };
let accountSeq = 0;

describe.skipIf(!url)("Concierge store (VAY-2537)", () => {
  let admin: pg.Client;
  let fixture: HotelSetupOrdinaryLoginFixture;
  let pool: pg.Pool;
  const properties: string[] = [];

  async function newProperty(): Promise<string> {
    const id = randomUUID();
    properties.push(id);
    await admin.query(
      "INSERT INTO hotel_catalog.properties (id, public_id, display_name) VALUES ($1::uuid, $2, 'Concierge test villas')",
      [id, `vay-2537-${id}`],
    );
    return id;
  }

  async function goLive(propertyId: string) {
    await pool.query(
      "INSERT INTO booking.concierge_settings (property_id, live, went_live_at) VALUES ($1, true, now())",
      [propertyId],
    );
  }

  async function connect(
    propertyId: string,
    account = `1784${RUN}${String(++accountSeq).padStart(4, "0")}`,
  ) {
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO booking.concierge_connections
         (property_id, channel, external_account_id, external_page_id, status, token_ciphertext, token_key_arn)
       VALUES ($1, 'instagram', $2, '100000000000001', 'active', $3, $4) RETURNING id`,
      [propertyId, account, randomBytes(64), KEY],
    );
    const store = createPgConciergeStore(pool);
    return {
      store,
      account,
      connection: (await store.findActiveConnection("instagram", account))!,
      id: rows[0]!.id,
    };
  }

  beforeAll(async () => {
    admin = new pg.Client({ connectionString: url });
    await admin.connect();
    fixture = await createHotelSetupOrdinaryLoginFixture(admin, url!);
    pool = new pg.Pool({ connectionString: fixture.connectionString, max: 4 });
  });

  afterAll(async () => {
    await pool?.end();
    await fixture?.drop();
    if (properties.length) {
      await admin.query("DELETE FROM pms.message_threads WHERE property_id = ANY($1::uuid[])", [
        properties,
      ]);
      await admin.query("DELETE FROM hotel_catalog.properties WHERE id = ANY($1::uuid[])", [
        properties,
      ]);
    }
    await admin?.end();
  });

  it("finds an active connection with its sealed token, and nothing once it ended", async () => {
    const property = await newProperty();
    const { store, account, connection, id } = await connect(property);

    expect(connection).toMatchObject<Partial<ActiveConnection>>({
      id,
      propertyId: property,
      externalPageId: "100000000000001",
      tokenRevision: 1,
    });
    expect(connection.token.keyArn).toBe(KEY);
    expect(connection.token.ciphertext.length).toBe(64);

    await admin.query(
      `UPDATE booking.concierge_connections
          SET status = 'revoked', status_reason = 'app_removed', token_ciphertext = NULL,
              token_key_arn = NULL, ended_at = now()
        WHERE id = $1`,
      [id],
    );
    expect(await store.findActiveConnection("instagram", account)).toBeNull();
  });

  it("keeps a token only on an active connection, and an account active for one hotel only", async () => {
    const property = await newProperty();
    const { account, id } = await connect(property);

    await expect(
      admin.query(
        `UPDATE booking.concierge_connections
            SET status = 'disconnected', status_reason = 'replaced', ended_at = now()
          WHERE id = $1`,
        [id],
      ),
    ).rejects.toThrow(/chk_booking_concierge_connections_token/);
    await expect(connect(await newProperty(), account)).rejects.toThrow(
      /uq_booking_concierge_connections_account_active/,
    );
    await expect(connect(property)).rejects.toThrow(
      /uq_booking_concierge_connections_property_active/,
    );
  });

  it("is live only after setup finished and while the hotel's switch is on", async () => {
    const property = await newProperty();
    const store = createPgConciergeStore(pool);

    expect(await store.isLive(property)).toBe(false);
    await expect(
      pool.query("INSERT INTO booking.concierge_settings (property_id, live) VALUES ($1, true)", [
        property,
      ]),
    ).rejects.toThrow(/chk_booking_concierge_settings_live/);
    await pool.query(
      "INSERT INTO booking.concierge_settings (property_id, live, went_live_at) VALUES ($1, true, now())",
      [property],
    );
    expect(await store.isLive(property)).toBe(true);
    // The first reply names the hotel (VAY-2546).
    expect(await readHotelName(pool, property)).toBe("Concierge test villas");
    expect(await readHotelName(pool, randomUUID())).toBeNull();
  });

  it("keeps one conversation per guest, and a late retry never moves the last message back", async () => {
    const { store, connection } = await connect(await newProperty());
    const at = new Date(); // never due for the retention suite on the same database

    const first = await store.recordGuestMessage(connection, "9000000000000001", at);
    const second = await store.recordGuestMessage(
      connection,
      "9000000000000001",
      new Date(at.getTime() - 60_000),
    );

    expect(second.id).toBe(first.id);
    // A guest message alone doesn't move the version (only a claimed turn or a team reply does).
    expect(second.version).toBe(first.version);
    expect(second.lastGuestMessageAt).toEqual(at);
    expect(first).toMatchObject({
      status: "new",
      questionsAsked: 0,
      request: null,
      teamActiveUntil: null,
    });
  });

  it("keeps the guest's first Instagram name and username, before or after their message", async () => {
    const { store, connection } = await connect(await newProperty());
    const names = async (guest: string) =>
      (
        await admin.query<{ username: string | null; name: string | null; version: number }>(
          `SELECT guest_username AS username, guest_display_name AS name, version
             FROM booking.concierge_conversations WHERE connection_id = $1 AND guest_external_id = $2`,
          [connection.id, guest],
        )
      ).rows[0];

    // The profile can arrive before Concierge records the message, or after.
    expect(await store.needsGuestName(connection, "9000000000000004")).toBe(true);
    await store.nameGuest(connection, "9000000000000004", { name: "Ana", username: "ana.travels" });
    expect(await store.needsGuestName(connection, "9000000000000004")).toBe(false);
    const later = await store.recordGuestMessage(connection, "9000000000000004", new Date());
    const before = await store.recordGuestMessage(connection, "9000000000000005", new Date());
    expect(await store.needsGuestName(connection, "9000000000000005")).toBe(true);
    await store.nameGuest(connection, "9000000000000005", { name: null, username: "bo_b" });
    await store.nameGuest(connection, "9000000000000005", { name: "Bob", username: "renamed" });

    expect(await names("9000000000000004")).toEqual({
      username: "ana.travels",
      name: "Ana",
      version: later.version,
    });
    // The first name read stays; a missing one is filled in. The version doesn't move, so a reply
    // Concierge is preparing goes out.
    expect(await names("9000000000000005")).toEqual({
      username: "bo_b",
      name: "Bob",
      version: before.version,
    });
  });

  it("gives the team 7 quiet days after a team reply or a handover", async () => {
    const property = await newProperty();
    const { store, connection } = await connect(property);
    await goLive(property);
    const at = new Date();

    const taken = await store.recordTeamReply(connection, "9000000000000002", at);
    expect(taken.teamActiveUntil).toEqual(new Date(at.getTime() + 7 * DAY));
    // An older team reply arriving late never shortens the quiet period.
    const late = await store.recordTeamReply(
      connection,
      "9000000000000002",
      new Date(at.getTime() - DAY),
    );
    expect(late.teamActiveUntil).toEqual(taken.teamActiveUntil);

    const guest = await store.recordGuestMessage(connection, "9000000000000003", at);
    expect(
      await store.updateConversation(
        guest.id,
        guest.version,
        connection.tokenRevision,
        {
          status: "handed_over",
          statusReason: "group_too_large",
          questionsAsked: 1,
          request: { adults: 8 },
        },
        NO_COUNT,
      ),
    ).toBe(true);
    const { rows } = await admin.query<{ until: Date; request: unknown; status: string }>(
      "SELECT team_active_until AS until, request, status FROM booking.concierge_conversations WHERE id = $1",
      [guest.id],
    );
    expect(rows[0]).toMatchObject({ status: "handed_over", request: { adults: 8 } });
    expect(rows[0]!.until.getTime()).toBeGreaterThan(Date.now() + 6 * DAY);
  });

  it("starts a chat fresh with the guest's first message after the team's 7 days (VAY-2690)", async () => {
    const property = await newProperty();
    const { store, connection } = await connect(property);
    await goLive(property);
    const guest = "9000000000000021";
    const at = (days: number) => new Date(Date.now() + days * DAY);
    const handOver = async (id: string, version: number) =>
      expect(
        await store.updateConversation(
          id,
          version,
          connection.tokenRevision,
          {
            status: "handed_over",
            statusReason: "limit_offers",
            questionsAsked: 3,
            request: { adults: 2 },
          },
          { reply: true, offers: 3 },
        ),
      ).toBe(true);
    const first = await store.recordGuestMessage(connection, guest, at(0));
    await handOver(first.id, first.version);
    const old = { status: "handed_over", questionsAsked: 3, offersSent: 3, request: { adults: 2 } };

    // Within the 7 days nothing changes.
    const during = await store.recordGuestMessage(connection, guest, at(6));
    expect(during).toMatchObject(old);

    // The hotel answered on day 5: the team has the chat for 7 days from then.
    const answered = await store.recordTeamReply(connection, guest, at(5));
    expect(await store.recordGuestMessage(connection, guest, at(11))).toMatchObject({
      ...old,
      version: answered.version,
    });

    // Paused: nobody would answer, so it stays the team's (and in the hotel's alerts).
    const setLive = (live: boolean) =>
      pool.query("UPDATE booking.concierge_settings SET live = $2 WHERE property_id = $1", [
        property,
        live,
      ]);
    await setLive(false);
    expect(await store.recordGuestMessage(connection, guest, at(12.01))).toMatchObject(old);
    await setLive(true);

    const fresh = await store.recordGuestMessage(connection, guest, at(12.02));
    expect(fresh).toMatchObject({
      id: first.id,
      status: "new",
      statusReason: null,
      questionsAsked: 0,
      offersSent: 0,
      request: null,
      teamActiveUntil: null,
      // A reply prepared for the old chat isn't sent.
      version: answered.version + 1,
    });

    // Only once: the new chat goes on like any other.
    expect(
      await store.updateConversation(
        fresh.id,
        fresh.version,
        connection.tokenRevision,
        { status: "asking", statusReason: null, questionsAsked: 1, request: { adults: 3 } },
        { reply: true, offers: 0 },
      ),
    ).toBe(true);
    expect(await store.recordGuestMessage(connection, guest, at(13))).toMatchObject({
      status: "asking",
      questionsAsked: 1,
      request: { adults: 3 },
      version: fresh.version + 1,
    });
  });

  it("keeps a booked chat booked after the team's 7 days", async () => {
    const property = await newProperty();
    const { store, connection } = await connect(property);
    await goLive(property);
    const guest = "9000000000000022";
    const chat = await store.recordTeamReply(connection, guest, new Date(Date.now() - 8 * DAY));
    await admin.query(
      "UPDATE booking.concierge_conversations SET status = 'booked' WHERE id = $1",
      [chat.id],
    );
    expect(await store.recordGuestMessage(connection, guest, new Date())).toMatchObject({
      status: "booked",
      version: chat.version,
    });
  });

  it("greets and answers again after the 7 days, and stays quiet before (VAY-2690)", async () => {
    const property = await newProperty();
    const { store, connection } = await connect(property);
    await goLive(property);
    const channel = createFakeChannel();
    let now = new Date();
    const core = createConciergeCore({
      store,
      channels: [channel],
      openToken: async () => "page-token",
      now: () => now,
      responder: createRulesResponder({
        hotelName: async () => "Test Villas",
        today: async () => now.toISOString().slice(0, 10),
        search: async () => {
          throw new Error("not searched without dates");
        },
        offers: { create: async () => null },
        bookingPage: async () => "https://test-villas.example",
        guestName: async () => null,
      }),
    });
    const write = async (days: number, text: string) => {
      now = new Date(Date.now() + days * DAY);
      const before = channel.sent.length;
      const outcome = await core.handle({
        channel: "instagram",
        kind: "guest_message",
        externalAccountId: connection.externalAccountId,
        guestExternalId: "9000000000000023",
        messageId: `vay-2690-${days}-${property}`,
        occurredAt: now,
        text,
        hasAttachment: false,
        quickReply: null,
      });
      const sent = channel.sent
        .slice(before)
        .flatMap(({ message }) => (message.kind === "text" ? [message.text] : []));
      return { outcome: outcome.outcome, sent };
    };
    const greeting = RULES_TEXTS.greeting("Test Villas");

    expect(await write(0, "Is breakfast included?")).toEqual({
      outcome: "replied",
      sent: [`${greeting}\n${RULES_TEXTS.holding}`],
    });
    expect(await write(6, "Do you have a room free?")).toEqual({ outcome: "silent", sent: [] });
    expect(await write(8, "Do you have a room free?")).toEqual({
      outcome: "replied",
      sent: [`${greeting}\n${RULES_TEXTS.askBoth}`],
    });
  });

  it("times each handover once, for the hotel's alert, and never the team's own take-over (VAY-2552)", async () => {
    const property = await newProperty();
    const { store, connection } = await connect(property);
    await goLive(property);
    const guest = await store.recordGuestMessage(connection, "9000000000000004", new Date());
    let version = guest.version;
    const move = async (status: "asking" | "handed_over", statusReason: string | null = null) => {
      const update = { status, statusReason, questionsAsked: 0, request: null };
      expect(
        await store.updateConversation(
          guest.id,
          version,
          connection.tokenRevision,
          update,
          NO_COUNT,
        ),
      ).toBe(true);
      version += 1;
    };
    const read = async () =>
      (
        await admin.query<{ at: Date | null; emailed: Date | null }>(
          `SELECT handed_over_at AS at, handover_emailed_at AS emailed
             FROM booking.concierge_conversations WHERE id = $1`,
          [guest.id],
        )
      ).rows[0]!;

    await move("asking");
    expect(await read()).toEqual({ at: null, emailed: null });
    await move("handed_over", "templates_only");
    const first = await read();
    expect(first.at).toBeInstanceOf(Date);
    expect(first.emailed).toBeNull();

    // Emailed; a further update of the handed-over chat is no new handover.
    await admin.query(
      "UPDATE booking.concierge_conversations SET handover_emailed_at = now() WHERE id = $1",
      [guest.id],
    );
    await move("handed_over", "limit_guest_day");
    const again = await read();
    expect(again.at).toEqual(first.at);
    expect(again.emailed).toBeInstanceOf(Date);

    // Back with Concierge, then handed over again: a new handover, due for its own email.
    await move("asking");
    await move("handed_over", "limit_offers");
    const second = await read();
    expect(second.at!.getTime()).toBeGreaterThan(first.at!.getTime());
    expect(second.emailed).toBeNull();

    // The team writing first starts its quiet days, but hands nothing over.
    const team = await store.recordTeamReply(connection, "9000000000000005", new Date());
    const { rows } = await admin.query(
      "SELECT handed_over_at FROM booking.concierge_conversations WHERE id = $1",
      [team.id],
    );
    expect(rows[0]).toEqual({ handed_over_at: null });
  });

  it("refuses a turn after the conversation moved on, the switch went off or the account was reconnected", async () => {
    const property = await newProperty();
    const { store, connection, id } = await connect(property);
    await goLive(property);
    const turn = {
      status: "asking",
      statusReason: null,
      questionsAsked: 1,
      request: null,
    } as const;

    const read = await store.recordGuestMessage(connection, "9000000000000004", new Date());
    await store.recordTeamReply(connection, "9000000000000004", new Date());
    expect(await store.updateConversation(read.id, read.version, 1, turn, NO_COUNT)).toBe(false);

    const fresh = await store.recordGuestMessage(connection, "9000000000000005", new Date());
    const setLive = (live: boolean) =>
      pool.query("UPDATE booking.concierge_settings SET live = $2 WHERE property_id = $1", [
        property,
        live,
      ]);
    await setLive(false);
    expect(await store.updateConversation(fresh.id, fresh.version, 1, turn, NO_COUNT)).toBe(false);
    await setLive(true);
    await pool.query("UPDATE booking.concierge_connections SET token_revision = 2 WHERE id = $1", [
      id,
    ]);
    expect(await store.updateConversation(fresh.id, fresh.version, 1, turn, NO_COUNT)).toBe(false);
    expect(await store.updateConversation(fresh.id, fresh.version, 2, turn, NO_COUNT)).toBe(true);

    await store.noteSendFailed(fresh.id);
    const { rows } = await pool.query<{ reason: string; version: number }>(
      "SELECT status_reason AS reason, version FROM booking.concierge_conversations WHERE id = $1",
      [fresh.id],
    );
    expect(rows[0]).toEqual({ reason: "send_failed", version: fresh.version + 2 });
    // The "Check guest" mark stays through a failed send (VAY-2692).
    await pool.query(
      "UPDATE booking.concierge_conversations SET status_reason = 'check_guest' WHERE id = $1",
      [fresh.id],
    );
    await store.noteSendFailed(fresh.id);
    const marked = await pool.query<{ reason: string }>(
      "SELECT status_reason AS reason FROM booking.concierge_conversations WHERE id = $1",
      [fresh.id],
    );
    expect(marked.rows[0]).toEqual({ reason: "check_guest" });
  });

  it("counts Concierge's replies per day and its offers, per chat and for the hotel (VAY-2546)", async () => {
    const property = await newProperty();
    const { store, connection } = await connect(property);
    await goLive(property);
    const turn = {
      status: "asking",
      statusReason: null,
      questionsAsked: 1,
      request: null,
    } as const;
    const claim = async (guest: string, count: { reply: boolean; offers: number }) => {
      const chat = await store.recordGuestMessage(connection, guest, new Date());
      expect(
        await store.updateConversation(
          chat.id,
          chat.version,
          connection.tokenRevision,
          turn,
          count,
        ),
      ).toBe(true);
      return store.recordGuestMessage(connection, guest, new Date());
    };

    expect(await claim("9000000000000011", { reply: true, offers: 1 })).toMatchObject({
      repliesToday: 1,
      offersSent: 1,
    });
    expect(await claim("9000000000000011", { reply: true, offers: 0 })).toMatchObject({
      repliesToday: 2,
      offersSent: 1,
    });
    // A handover that sends nothing doesn't count.
    const chat = await claim("9000000000000011", NO_COUNT);
    expect(chat).toMatchObject({ repliesToday: 2, offersSent: 1 });
    await claim("9000000000000012", { reply: true, offers: 0 });
    expect(await store.hotelRepliesToday(property)).toBe(3);

    // Yesterday's replies don't count today; the next reply starts the day at 1. Offers stay.
    await admin.query(
      "UPDATE booking.concierge_conversations SET replies_day = replies_day - 1 WHERE id = $1",
      [chat.id],
    );
    expect(
      await store.recordGuestMessage(connection, "9000000000000011", new Date()),
    ).toMatchObject({ repliesToday: 0, offersSent: 1 });
    expect(await store.hotelRepliesToday(property)).toBe(1);
    expect(await claim("9000000000000011", { reply: true, offers: 0 })).toMatchObject({
      repliesToday: 1,
      offersSent: 1,
    });
    expect(await store.hotelRepliesToday(property)).toBe(2);
    // Another hotel's chats are its own.
    expect(await store.hotelRepliesToday(await newProperty())).toBe(0);
  });

  it("records each message id once per connection, with who sent it", async () => {
    const { store, connection } = await connect(await newProperty());

    expect(await store.claimMessage(connection.id, "mid.1", "guest")).toEqual({
      isNew: true,
      sentBy: "guest",
    });
    expect(await store.claimMessage(connection.id, "mid.1", "guest")).toEqual({
      isNew: false,
      sentBy: "guest",
    });
    await store.claimMessage(connection.id, "mid.2", "concierge");
    expect(await store.claimMessage(connection.id, "mid.2", "team")).toEqual({
      isNew: false,
      sentBy: "concierge",
    });
  });

  it("lets the PMS Inbox hold an Instagram thread with Concierge's own replies", async () => {
    const property = await newProperty();
    const { store, connection } = await connect(property);
    const { rows: threads } = await pool.query<{ id: string }>(
      `INSERT INTO pms.message_threads
         (property_id, source, source_thread_id, delivery_channel, conversation_context_state,
          reply_window_ends_at)
       VALUES ($1, 'meta', $2, 'instagram', 'inquiry', now() + interval '24 hours')
       RETURNING id`,
      [property, `instagram:${connection.externalAccountId}:9000000000000006`],
    );
    await pool.query(
      `INSERT INTO pms.messages
         (property_id, thread_id, source_message_id, direction, sender_type, body, sent_at,
          delivery_channel)
       VALUES ($1, $2, 'mid.guest', 'inbound', 'guest', 'Free 5-8 Dec?', now(), NULL),
              ($1, $2, 'mid.concierge', 'outbound', 'concierge', 'Hi! For how many guests?', now(),
               'instagram')`,
      [property, threads[0]!.id],
    );
    const conversation = await store.recordGuestMessage(connection, "9000000000000006", new Date());
    await pool.query(
      "UPDATE booking.concierge_conversations SET inbox_thread_id = $2 WHERE id = $1",
      [conversation.id, threads[0]!.id],
    );

    await expect(
      pool.query(
        `INSERT INTO pms.message_threads
           (property_id, source, source_thread_id, delivery_channel, conversation_context_state)
         VALUES ($1, 'meta', 'x', 'whatsapp', 'inquiry')`,
        [property],
      ),
    ).rejects.toThrow(/chk_pms_message_threads_delivery_channel/);
  });
});
