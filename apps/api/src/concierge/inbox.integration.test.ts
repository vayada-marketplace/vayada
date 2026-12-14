import { randomBytes, randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createPgPmsInboxConciergePort } from "../domains/pmsInboxConcierge.js";
import { createPgPmsInboxReadPort } from "../domains/pmsInboxReadModel.js";
import {
  createHotelSetupOrdinaryLoginFixture,
  type HotelSetupOrdinaryLoginFixture,
} from "../hotelSetupOrdinaryLogin.fixture.js";
import { createPgConciergeInbox, type InboxMessage } from "./inbox.js";

/**
 * VAY-2540: Concierge's Instagram chats in the PMS Inbox tables, written by the ordinary API login
 * as in production; VAY-2496: the Inbox shows them and the team can take them over.
 */
const url = process.env["TEST_DATABASE_URL"];
const HOUR = 60 * 60 * 1000;
// Relative: the retention suite (jobs/conciergeRetention) runs on the same database by the real clock.
const AT = new Date(Date.now() - 3 * HOUR);

describe.skipIf(!url)("Concierge Inbox writer (VAY-2540)", () => {
  let admin: pg.Client;
  let fixture: HotelSetupOrdinaryLoginFixture;
  let pool: pg.Pool;
  const properties: string[] = [];

  async function newProperty(): Promise<string> {
    const id = randomUUID();
    properties.push(id);
    await admin.query(
      "INSERT INTO hotel_catalog.properties (id, public_id, display_name) VALUES ($1::uuid, $2, 'Concierge test villas')",
      [id, `vay-2540-${id}`],
    );
    return id;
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

  it("keeps one thread per guest with every message once, and the 24-hour reply window", async () => {
    const inbox = createPgConciergeInbox(pool);
    const propertyId = await newProperty();
    const message = (overrides: Partial<InboxMessage>): InboxMessage => ({
      propertyId,
      accountId: "17841400000000001",
      guestId: "9000000000000001",
      messageId: "m1",
      sender: "guest",
      text: "Free in May?",
      sentAt: AT,
      ...overrides,
    });

    const first = await inbox.record(message({}));
    expect(first.threadCreated).toBe(true);
    expect(await inbox.record(message({}))).toEqual({ ...first, threadCreated: false });
    await inbox.record(
      message({
        messageId: "m2",
        sender: "concierge",
        text: "Which dates?",
        sentAt: new Date(AT.getTime() + 1000),
      }),
    );
    await inbox.record(
      message({
        messageId: "m3",
        text: "",
        attachment: true,
        sentAt: new Date(AT.getTime() + 2 * HOUR),
      }),
    );
    // An older team reply that arrives late doesn't become the thread's last message.
    await inbox.record(
      message({
        messageId: "m4",
        sender: "team",
        text: "Hello!",
        sentAt: new Date(AT.getTime() + HOUR),
      }),
    );
    await inbox.nameGuest(propertyId, first.threadId, "Ana");
    await inbox.nameGuest(propertyId, first.threadId, "Someone else");

    const thread = (
      await admin.query(
        `SELECT source, source_thread_id, delivery_channel, conversation_context_state, attention_state,
                unread_count, version, guest_display_name, last_message_at, last_message_direction,
                reply_window_ends_at
           FROM pms.message_threads WHERE id = $1`,
        [first.threadId],
      )
    ).rows;
    expect(thread).toEqual([
      {
        source: "meta",
        source_thread_id: "17841400000000001:9000000000000001",
        delivery_channel: "instagram",
        conversation_context_state: "unlinked",
        attention_state: "needs_attention",
        unread_count: 2,
        version: "4",
        guest_display_name: "Ana",
        last_message_at: new Date(AT.getTime() + 2 * HOUR),
        last_message_direction: "inbound",
        reply_window_ends_at: new Date(AT.getTime() + 26 * HOUR),
      },
    ]);
    const messages = (
      await admin.query(
        `SELECT source_message_id AS id, direction, sender_type, body, delivery_state, delivery_channel,
                raw_payload, pii_retention_until::text AS keep_until,
                (sent_at + interval '90 days')::date::text AS ninety_days
           FROM pms.messages WHERE thread_id = $1 ORDER BY sent_at`,
        [first.threadId],
      )
    ).rows;
    expect(messages).toEqual([
      expect.objectContaining({
        id: "m1",
        direction: "inbound",
        sender_type: "guest",
        delivery_state: null,
      }),
      expect.objectContaining({
        id: "m2",
        direction: "outbound",
        sender_type: "concierge",
        delivery_state: "sent",
        delivery_channel: "instagram",
      }),
      expect.objectContaining({ id: "m4", direction: "outbound", sender_type: "property_user" }),
      expect.objectContaining({
        id: "m3",
        body: "",
        raw_payload: { channel: "instagram", attachment: true },
      }),
    ]);
    // Instagram text is kept 90 days (decision 17).
    expect(messages[0]!.keep_until).toBe(messages[0]!.ninety_days);
  });

  it("keeps an unsent message's place without its text, and clears the preview it showed", async () => {
    const inbox = createPgConciergeInbox(pool);
    const propertyId = await newProperty();
    const chat = { propertyId, accountId: "17841400000000001", guestId: "9000000000000003" };
    const { threadId } = await inbox.record({
      ...chat,
      messageId: "m1",
      sender: "guest",
      text: "My phone is +43 660 000",
      sentAt: AT,
    });
    await inbox.forget({ ...chat, messageId: "m1" });
    // Another guest's message with the same id stays.
    await inbox.forget({ ...chat, guestId: "9000000000000004", messageId: "m1" });

    const row = (
      await admin.query(
        `SELECT m.body, m.raw_payload, t.last_message_preview, t.version
           FROM pms.messages m JOIN pms.message_threads t ON t.id = m.thread_id
          WHERE m.thread_id = $1`,
        [threadId],
      )
    ).rows;
    expect(row).toEqual([
      {
        body: "",
        raw_payload: { channel: "instagram", unsent: true },
        last_message_preview: "",
        version: "2",
      },
    ]);
  });

  it("shows in the Inbox with who answers it, takes no reply there, and the team can take it over (VAY-2496)", async () => {
    const propertyId = await newProperty();
    // Unique per run: an account is active for one hotel at a time, across suites on this database.
    const account = `1784${Date.now()}${Math.floor(Math.random() * 1000)}`;
    const guest = "9000000000000002";
    const { rows } = await admin.query<{ id: string }>(
      `INSERT INTO booking.concierge_connections
         (property_id, channel, external_account_id, username, status, token_ciphertext, token_key_arn)
       VALUES ($1, 'instagram', $2, 'examplevillas', 'active', $3, 'arn:aws:kms:eu-west-1:000000000000:key/test')
       RETURNING id`,
      [propertyId, account, randomBytes(64)],
    );
    const connectionId = rows[0]!.id;
    await admin.query(
      "INSERT INTO booking.concierge_settings (property_id, live, went_live_at) VALUES ($1, true, now())",
      [propertyId],
    );
    await admin.query(
      `INSERT INTO booking.concierge_conversations
         (property_id, connection_id, guest_external_id, guest_username, last_guest_message_at)
       VALUES ($1, $2, $3, 'anna.weber', $4)`,
      [propertyId, connectionId, guest, AT],
    );
    const inbox = createPgConciergeInbox(pool);
    const message = (overrides: Partial<InboxMessage>): InboxMessage => ({
      propertyId,
      accountId: account,
      guestId: guest,
      messageId: "m1",
      sender: "guest",
      text: "Hi! Is the villa free 12-15 Dec?",
      sentAt: AT,
      ...overrides,
    });
    const { threadId } = await inbox.record(message({}));
    const later = (minutes: number) => new Date(AT.getTime() + minutes * 60_000);
    await inbox.record(
      message({ messageId: "m2", sender: "concierge", text: "Hi! I'm the...", sentAt: later(1) }),
    );
    await inbox.record(
      message({ messageId: "m3", sender: "team", text: "See you!", sentAt: later(2) }),
    );
    const read = createPgPmsInboxReadPort({
      connectionString: url!,
      pool,
      attachmentMediaAccessEnabled: false,
      emailReplyRoutes: { resolveReplyRoutes: async () => [] },
    });
    const list = (overrides: { canReadGuestContact?: boolean; channel?: "ota" | "instagram" }) =>
      read.listThreads({
        propertyId,
        actorMembershipId: randomUUID(),
        canReadGuestContact: true,
        limit: 20,
        ...overrides,
      });
    const concierge = (answering: string, teamActiveUntil: unknown = null) => ({
      answering,
      teamActiveUntil,
      guestUsername: "anna.weber",
      accountUsername: "examplevillas",
    });

    expect(await list({ channel: "instagram" })).toMatchObject({
      ok: true,
      value: {
        items: [
          {
            thread: {
              id: threadId,
              channel: "instagram",
              conversationContext: { state: "unlinked", sourceReference: null },
              replyRoute: { state: "held", reasonCode: "reply_in_instagram" },
              concierge: concierge("concierge"),
            },
          },
        ],
      },
    });
    expect(await list({ channel: "ota" })).toMatchObject({ ok: true, value: { items: [] } });
    expect(await list({ canReadGuestContact: false })).toMatchObject({
      ok: true,
      value: { items: [{ thread: { concierge: { guestUsername: null } } }] },
    });
    // A guest without a profile name is named by their username: contact data too.
    await admin.query(
      "UPDATE pms.message_threads SET guest_display_name = '@anna.weber' WHERE id = $1",
      [threadId],
    );
    expect(await list({ canReadGuestContact: false })).toMatchObject({
      ok: true,
      value: { items: [{ thread: { guest: { displayName: null } } }] },
    });
    expect(await list({})).toMatchObject({
      ok: true,
      value: { items: [{ thread: { guest: { displayName: "@anna.weber" } } }] },
    });
    const detail = await read.getThread({
      propertyId,
      threadId,
      canReadGuestContact: true,
      messageLimit: 20,
    });
    expect(detail.ok && detail.value.timeline.map(({ item }) => item)).toEqual([
      expect.objectContaining({
        message: expect.objectContaining({ sender: { type: "guest", name: null } }),
      }),
      expect.objectContaining({
        message: expect.objectContaining({ sender: { type: "concierge", name: null } }),
      }),
      expect.objectContaining({
        message: expect.objectContaining({
          sender: { type: "property_user", name: null },
          delivery: expect.objectContaining({ channel: "instagram" }),
        }),
      }),
    ]);
    expect(await read.unreadCount(propertyId)).toEqual({
      propertyId,
      threadCount: 1,
      messageCount: 1,
      attentionCounts: { needsAttention: 1, followUp: 0 },
    });

    // "Check guest" (VAY-2692): only while Concierge is asking after a doubtful first message.
    const mark = (status: string, reason: string | null) =>
      admin.query(
        "UPDATE booking.concierge_conversations SET status = $2, status_reason = $3 WHERE connection_id = $1",
        [connectionId, status, reason],
      );
    const marked = async () => {
      const listed = await list({});
      return listed.ok && listed.value.items[0]!.thread.concierge?.checkGuest;
    };
    expect(await marked()).toBe(false);
    await mark("asking", null);
    expect(await marked()).toBe(false);
    await mark("handed_over", "check_guest");
    expect(await marked()).toBe(false);
    await mark("asking", "check_guest");
    expect(await marked()).toBe(true);

    // Take over: Concierge stays quiet for 7 days and a reply it is still preparing is cancelled.
    const takeOver = createPgPmsInboxConciergePort({ pool });
    const versionBefore = await conversationVersion(connectionId, guest);
    const taken = await takeOver.takeOver({ propertyId, threadId });
    const inSevenDays = Date.now() + 7 * 24 * HOUR;
    expect(Math.abs(Date.parse(taken!.teamActiveUntil) - inSevenDays)).toBeLessThan(60_000);
    expect(await conversationVersion(connectionId, guest)).toBe(versionBefore + 1);
    expect(await list({})).toMatchObject({
      ok: true,
      value: { items: [{ thread: { concierge: concierge("team", taken!.teamActiveUntil) } }] },
    });
    // Their 7 days are over and nobody wrote: Concierge answers again, and the mark the team saw to
    // doesn't come back.
    await admin.query(
      "UPDATE booking.concierge_conversations SET team_active_until = now() - interval '1 minute' WHERE connection_id = $1",
      [connectionId],
    );
    expect(await list({})).toMatchObject({
      ok: true,
      value: { items: [{ thread: { concierge: { answering: "concierge", checkGuest: false } } }] },
    });
    await admin.query(
      "UPDATE booking.concierge_conversations SET team_active_until = $2 WHERE connection_id = $1",
      [connectionId, taken!.teamActiveUntil],
    );
    // Only this property's Concierge chats.
    const elsewhere = await newProperty();
    await expect(takeOver.takeOver({ propertyId: elsewhere, threadId })).resolves.toBeNull();
    await expect(takeOver.takeOver({ propertyId, threadId: randomUUID() })).resolves.toBeNull();

    // Disconnected: nobody automatic answers any more, even inside the team's quiet period, and
    // there is nothing to take over.
    await admin.query(
      `UPDATE booking.concierge_connections
          SET status = 'disconnected', status_reason = 'hotel_disconnected', ended_at = now(),
              token_ciphertext = NULL, token_key_arn = NULL
        WHERE id = $1`,
      [connectionId],
    );
    expect(await list({})).toMatchObject({
      ok: true,
      value: { items: [{ thread: { concierge: concierge("off", taken!.teamActiveUntil) } }] },
    });
    await expect(takeOver.takeOver({ propertyId, threadId })).resolves.toBeNull();
  });

  async function conversationVersion(connectionId: string, guest: string): Promise<number> {
    const { rows } = await admin.query<{ version: number }>(
      "SELECT version FROM booking.concierge_conversations WHERE connection_id = $1 AND guest_external_id = $2",
      [connectionId, guest],
    );
    return Number(rows[0]!.version);
  }
});
