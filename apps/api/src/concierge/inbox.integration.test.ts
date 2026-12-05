import { randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createPgPmsInboxReadPort } from "../domains/pmsInboxReadModel.js";
import {
  createHotelSetupOrdinaryLoginFixture,
  type HotelSetupOrdinaryLoginFixture,
} from "../hotelSetupOrdinaryLogin.fixture.js";
import { createPgConciergeInbox, type InboxMessage } from "./inbox.js";

/**
 * VAY-2540: Concierge's Instagram chats in the PMS Inbox tables, written by the ordinary API login
 * as in production, and kept out of the Inbox's reads until it can show them.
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

  it("stays out of the Inbox's list, thread and unread count until the Inbox can show it", async () => {
    const propertyId = await newProperty();
    const { threadId } = await createPgConciergeInbox(pool).record({
      propertyId,
      accountId: "17841400000000001",
      guestId: "9000000000000002",
      messageId: "m1",
      sender: "guest",
      text: "Hi",
      sentAt: AT,
    });
    const read = createPgPmsInboxReadPort({
      connectionString: url!,
      pool,
      attachmentMediaAccessEnabled: false,
      emailReplyRoutes: { resolveReplyRoutes: async () => [] },
    });

    expect(
      await read.listThreads({
        propertyId,
        actorMembershipId: randomUUID(),
        canReadGuestContact: true,
        limit: 20,
      }),
    ).toMatchObject({ ok: true, value: { items: [] } });
    expect(
      await read.getThread({ propertyId, threadId, canReadGuestContact: true, messageLimit: 20 }),
    ).toMatchObject({ ok: false, error: { code: "thread_not_found" } });
    expect(await read.unreadCount(propertyId)).toEqual({
      propertyId,
      threadCount: 0,
      messageCount: 0,
    });
  });
});
