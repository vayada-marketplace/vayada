import { randomBytes, randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createPgConciergeInbox } from "../concierge/inbox.js";
import { createPgConciergeStore, type ActiveConnection } from "../concierge/store.js";
import {
  createHotelSetupOrdinaryLoginFixture,
  type HotelSetupOrdinaryLoginFixture,
} from "../hotelSetupOrdinaryLogin.fixture.js";
import {
  createPgConciergeRetentionStore,
  type ConciergeRetentionStore,
} from "./conciergeRetention.js";

/**
 * VAY-2553 on real PostgreSQL, run by the ordinary API login as in production. Rows are dated in
 * the past against the real clock, so other suites' fresh rows in the same database are never due.
 */
const url = process.env["TEST_DATABASE_URL"];
const DAY = 24 * 60 * 60 * 1000;
const RUN = String(Date.now());
let seq = 0;
const ago = (days: number) => new Date(Date.now() - days * DAY);

describe.skipIf(!url)("Concierge retention (VAY-2553)", () => {
  let admin: pg.Client;
  let fixture: HotelSetupOrdinaryLoginFixture;
  let pool: pg.Pool;
  let retention: ConciergeRetentionStore;
  const properties: string[] = [];

  async function hotel() {
    const propertyId = randomUUID();
    properties.push(propertyId);
    await admin.query(
      "INSERT INTO hotel_catalog.properties (id, public_id, display_name) VALUES ($1::uuid, $2, 'Concierge retention villas')",
      [propertyId, `vay-2553-${propertyId}`],
    );
    const account = `1784${RUN}${String(++seq).padStart(4, "0")}`;
    const { rows } = await admin.query<{ id: string }>(
      `INSERT INTO booking.concierge_connections
         (property_id, channel, external_account_id, status, token_ciphertext, token_key_arn)
       VALUES ($1, 'instagram', $2, 'active', $3, 'arn:aws:kms:eu-west-1:269416271598:key/test')
       RETURNING id`,
      [propertyId, account, randomBytes(32)],
    );
    return { propertyId, account, connectionId: rows[0]!.id };
  }

  async function thread(
    propertyId: string,
    sourceThreadId: string,
    lastMessageAt: Date,
    source = "meta",
    channel = "instagram",
  ) {
    const { rows } = await admin.query<{ id: string }>(
      `INSERT INTO pms.message_threads
         (property_id, source, source_thread_id, delivery_channel, conversation_context_state,
          last_message_at, last_message_preview, guest_display_name, created_at)
       VALUES ($1, $2, $3, $4, 'unlinked', $5, 'Free 5-8 Dec?', 'Mara Guest', $5)
       RETURNING id`,
      [propertyId, source, sourceThreadId, channel, lastMessageAt],
    );
    return rows[0]!.id;
  }

  async function message(propertyId: string, threadId: string, mid: string, sentAt: Date) {
    const { rows } = await admin.query<{ id: string }>(
      `INSERT INTO pms.messages (property_id, thread_id, source_message_id, direction, sender_type, body, sent_at)
       VALUES ($1, $2, $3, 'inbound', 'guest', 'Free 5-8 Dec for 2?', $4) RETURNING id`,
      [propertyId, threadId, mid, sentAt],
    );
    return rows[0]!.id;
  }

  async function conversation(h: Awaited<ReturnType<typeof hotel>>, guest: string, last: Date) {
    const { rows } = await admin.query<{ id: string }>(
      `INSERT INTO booking.concierge_conversations
         (property_id, connection_id, guest_external_id, status, request, last_guest_message_at, created_at)
       VALUES ($1, $2, $3, 'offer_sent', '{"adults": 2}', $4, $4) RETURNING id`,
      [h.propertyId, h.connectionId, guest, last],
    );
    return rows[0]!.id;
  }

  async function seen(connectionId: string, mid: string, at: Date) {
    await admin.query(
      "INSERT INTO booking.concierge_message_ids (connection_id, message_id, sent_by, seen_at) VALUES ($1, $2, 'guest', $3)",
      [connectionId, mid, at],
    );
  }

  // An Inbox translation kept for 30 more days; foreign keys off as in aiActivity.integration.test.ts.
  async function assist(propertyId: string, threadId: string) {
    await admin.query("BEGIN");
    await admin.query("SET LOCAL session_replication_role = replica");
    const { rows } = await admin.query<{ id: string }>(
      `INSERT INTO pms.message_assistance_results
         (property_id, thread_id, idempotency_key_id, kind, assisted_text, created_at, pii_retention_until)
       VALUES ($1, $2, $3, 'translate_message', 'Libre del 5 al 8?', now(), now() + interval '30 days')
       RETURNING id`,
      [propertyId, threadId, randomUUID()],
    );
    await admin.query("COMMIT");
    return rows[0]!.id;
  }

  const messages = async (threadId: string) =>
    (
      await admin.query<{ id: string; source_message_id: string; body: string }>(
        "SELECT id, source_message_id, body FROM pms.messages WHERE thread_id = $1 ORDER BY sent_at",
        [threadId],
      )
    ).rows;
  const threadRow = async (id: string) =>
    (
      await admin.query<{
        source_thread_id: string;
        guest_display_name: string | null;
        last_message_preview: string | null;
      }>(
        "SELECT source_thread_id, guest_display_name, last_message_preview FROM pms.message_threads WHERE id = $1",
        [id],
      )
    ).rows[0]!;
  const conversationRow = async (id: string) =>
    (
      await admin.query<{
        guest_external_id: string;
        status: string;
        request: unknown;
        anonymised_at: Date | null;
      }>(
        "SELECT guest_external_id, status, request, anonymised_at FROM booking.concierge_conversations WHERE id = $1",
        [id],
      )
    ).rows[0]!;
  const seenIds = async (connectionId: string) =>
    (
      await admin.query<{ message_id: string }>(
        "SELECT message_id FROM booking.concierge_message_ids WHERE connection_id = $1 ORDER BY message_id",
        [connectionId],
      )
    ).rows.map((row) => row.message_id);
  // Everything a run may change at one hotel.
  const everything = async (h: Awaited<ReturnType<typeof hotel>>) => ({
    threads: (
      await admin.query(
        "SELECT id, source_thread_id, guest_display_name, last_message_preview FROM pms.message_threads WHERE property_id = $1 ORDER BY id",
        [h.propertyId],
      )
    ).rows,
    messages: (
      await admin.query(
        "SELECT id, thread_id, source_message_id, body FROM pms.messages WHERE property_id = $1 ORDER BY id",
        [h.propertyId],
      )
    ).rows,
    conversations: (
      await admin.query(
        "SELECT id, guest_external_id, status, request, anonymised_at FROM booking.concierge_conversations WHERE property_id = $1 ORDER BY id",
        [h.propertyId],
      )
    ).rows,
    seen: await seenIds(h.connectionId),
  });

  beforeAll(async () => {
    admin = new pg.Client({ connectionString: url });
    await admin.connect();
    fixture = await createHotelSetupOrdinaryLoginFixture(admin, url!);
    pool = new pg.Pool({ connectionString: fixture.connectionString, max: 2 });
    retention = createPgConciergeRetentionStore({ connectionString: "", pool });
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

  it("removes Instagram text after 90 days and makes conversations anonymous after 12 months, on time and only on Instagram", async () => {
    const h = await hotel();
    const old = await thread(h.propertyId, `${h.account}:9100000000000001`, ago(91));
    await message(h.propertyId, old, "mid.91", ago(91));
    const fresh = await thread(h.propertyId, `${h.account}:9100000000000003`, ago(89));
    await message(h.propertyId, fresh, "mid.89", ago(89));
    const quiet = await thread(h.propertyId, `${h.account}:9100000000000002`, ago(370));
    const quietMessage = await message(h.propertyId, quiet, "mid.370", ago(370));
    // Its text went long ago with the 90-day rule; only the 12-month rule is left for it.
    await admin.query("UPDATE pms.messages SET body = '' WHERE id = $1", [quietMessage]);
    await admin.query("UPDATE pms.message_threads SET last_message_preview = '' WHERE id = $1", [
      quiet,
    ]);
    // Only source 'meta' with channel 'instagram' is Concierge's, however old the rest is.
    const others = [
      await thread(h.propertyId, `channex-${RUN}-${seq}`, ago(400), "channex", "ota"),
      await thread(h.propertyId, `meta-email-${RUN}-${seq}`, ago(400), "meta", "email"),
      await thread(h.propertyId, `channex-ig-${RUN}-${seq}`, ago(400), "channex", "instagram"),
    ];
    for (const [i, id] of others.entries()) await message(h.propertyId, id, `other.${i}`, ago(400));
    await seen(h.connectionId, "mid.91", ago(91));
    await seen(h.connectionId, "mid.89", ago(89));
    const stale = await conversation(h, "9100000000000002", ago(370));
    const recent = await conversation(h, "9100000000000001", ago(300));
    const before = await everything(h);

    // Fake clock ten days back: the 91-day text is 81 days old then, the 370-day thread and
    // conversation 360 days. Nothing is due yet.
    await retention.purgeExpiredBatch(ago(10), 500);
    expect(await everything(h)).toEqual(before);

    await retention.purgeExpiredBatch(new Date(), 500);
    await retention.purgeExpiredBatch(new Date(), 500); // a second run changes nothing more

    expect((await messages(old))[0]!.body).toBe("");
    expect(await threadRow(old)).toEqual({
      source_thread_id: `${h.account}:9100000000000001`,
      guest_display_name: "Mara Guest",
      last_message_preview: "",
    });
    expect((await messages(fresh))[0]!.body).toBe("Free 5-8 Dec for 2?");
    expect((await threadRow(fresh)).last_message_preview).toBe("Free 5-8 Dec?");
    expect(await seenIds(h.connectionId)).toEqual(["mid.89"]);
    expect(await threadRow(quiet)).toEqual({
      source_thread_id: `anonymised:${quiet}`,
      guest_display_name: null,
      last_message_preview: "",
    });
    expect(await messages(quiet)).toEqual([
      { id: quietMessage, source_message_id: `anonymised:${quietMessage}`, body: "" },
    ]);
    expect(await conversationRow(stale)).toMatchObject({
      guest_external_id: `anonymised:${stale}`,
      status: "offer_sent",
      request: null,
      anonymised_at: expect.any(Date),
    });
    expect(await conversationRow(recent)).toMatchObject({
      guest_external_id: "9100000000000001",
      anonymised_at: null,
    });
    const after = await everything(h);
    // The Concierge page's numbers count conversations by status: anonymising keeps them.
    expect(after.conversations.map((row) => row.status)).toEqual(
      before.conversations.map((row) => row.status),
    );
    const notInstagram = (rows: { id?: string; thread_id?: string }[]) =>
      rows.filter((row) => others.includes(row.thread_id ?? row.id!));
    expect(notInstagram(after.threads)).toEqual(notInstagram(before.threads));
    expect(notInstagram(after.messages)).toEqual(notInstagram(before.messages));
  });

  it("a guest's deletion request removes their messages, ids and details at once, and nothing else", async () => {
    const h = await hotel();
    const elsewhere = await hotel(); // the same guest wrote to another hotel too
    const guest = await thread(h.propertyId, `${h.account}:9200000000000001`, ago(1));
    await message(h.propertyId, guest, "mid.a", ago(2));
    await message(h.propertyId, guest, "mid.b", ago(1));
    const other = await thread(h.propertyId, `${h.account}:9200000000000002`, ago(1));
    await message(h.propertyId, other, "mid.other", ago(1));
    const theirs = await thread(
      elsewhere.propertyId,
      `${elsewhere.account}:9200000000000001`,
      ago(1),
    );
    await message(elsewhere.propertyId, theirs, "mid.a", ago(1));
    await seen(h.connectionId, "mid.a", ago(2));
    await seen(h.connectionId, "mid.b", ago(1));
    await seen(h.connectionId, "mid.other", ago(1));
    await seen(elsewhere.connectionId, "mid.a", ago(1));
    // No inbox_thread_id: the conversation is found by the thread's '<account>:<guest>' name.
    const asked = await conversation(h, "9200000000000001", ago(1));
    const untouched = await conversation(h, "9200000000000002", ago(1));
    await conversation(elsewhere, "9200000000000001", ago(1));
    const translation = await assist(h.propertyId, guest);
    const ota = await thread(h.propertyId, `channex-${RUN}-${seq}-b`, ago(1), "channex", "ota");
    await message(h.propertyId, ota, "ota.1", ago(1));
    const elsewhereBefore = await everything(elsewhere);

    await expect(retention.eraseThread(h.propertyId, ota)).resolves.toBe(false);
    await expect(retention.eraseThread(randomUUID(), guest)).resolves.toBe(false);
    expect((await messages(ota))[0]!.body).toBe("Free 5-8 Dec for 2?");
    expect((await messages(guest))[0]!.body).toBe("Free 5-8 Dec for 2?");

    await expect(retention.eraseThread(h.propertyId, guest)).resolves.toBe(true);
    await expect(retention.eraseThread(h.propertyId, guest)).resolves.toBe(false); // already anonymous

    const erased = await messages(guest);
    expect(erased).toHaveLength(2);
    expect(erased).toEqual(
      erased.map(({ id }) => ({ id, source_message_id: `anonymised:${id}`, body: "" })),
    );
    expect(await threadRow(guest)).toEqual({
      source_thread_id: `anonymised:${guest}`,
      guest_display_name: null,
      last_message_preview: "",
    });
    expect(await conversationRow(asked)).toMatchObject({
      guest_external_id: `anonymised:${asked}`,
      status: "offer_sent",
      request: null,
    });
    const { rows: translations } = await admin.query(
      "SELECT assisted_text, purged_at FROM pms.message_assistance_results WHERE id = $1",
      [translation],
    );
    expect(translations).toEqual([{ assisted_text: null, purged_at: expect.any(Date) }]);
    expect(await seenIds(h.connectionId)).toEqual(["mid.other"]);
    expect((await messages(other))[0]!.body).toBe("Free 5-8 Dec for 2?");
    expect(await conversationRow(untouched)).toMatchObject({
      guest_external_id: "9200000000000002",
      anonymised_at: null,
    });
    expect(await everything(elsewhere)).toEqual(elsewhereBefore);

    // The guest writes again: a new thread and conversation, no clash with the anonymous ones.
    const again = await createPgConciergeInbox(pool).record({
      propertyId: h.propertyId,
      accountId: h.account,
      guestId: "9200000000000001",
      messageId: "mid.c",
      sender: "guest",
      text: "Still free?",
      sentAt: new Date(),
    });
    expect(again.threadCreated).toBe(true);
    expect(again.threadId).not.toBe(guest);
    const conversationAgain = await createPgConciergeStore(pool).recordGuestMessage(
      { id: h.connectionId, propertyId: h.propertyId } as ActiveConnection,
      "9200000000000001",
      new Date(),
    );
    expect(conversationAgain.id).not.toBe(asked);
  });
});
