import { randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  createHotelSetupOrdinaryLoginFixture,
  type HotelSetupOrdinaryLoginFixture,
} from "../hotelSetupOrdinaryLogin.fixture.js";
import { conciergeGuestData } from "./guestData.fixture.js";
import {
  createPgConciergeGuestDeletion,
  type ConciergeGuestDeletion,
  type GuestDeletionAudit,
} from "./guestDeletion.js";
import { createGuestNamer } from "./guestNames.js";
import { createPgConciergeInbox } from "./inbox.js";
import { createPgConciergeStore, type ActiveConnection } from "./store.js";

/**
 * VAY-2553 (decision 255): staff delete a guest's chat on request, on real PostgreSQL, run by the
 * ordinary API login as in production.
 */
const url = process.env["TEST_DATABASE_URL"];
const HOUR = 60 * 60 * 1000;
const ago = (hours: number) => new Date(Date.now() - hours * HOUR);

describe.skipIf(!url)("Concierge guest chat deletion (VAY-2553)", () => {
  let admin: pg.Client;
  let fixture: HotelSetupOrdinaryLoginFixture;
  let pool: pg.Pool;
  let deletion: ConciergeGuestDeletion;
  let data: ReturnType<typeof conciergeGuestData>;
  let audit: GuestDeletionAudit;

  beforeAll(async () => {
    admin = new pg.Client({ connectionString: url });
    await admin.connect();
    data = conciergeGuestData(admin);
    fixture = await createHotelSetupOrdinaryLoginFixture(admin, url!);
    pool = new pg.Pool({ connectionString: fixture.connectionString, max: 2 });
    deletion = createPgConciergeGuestDeletion({ connectionString: "", pool });
    const { rows } = await admin.query<{ id: string }>(
      "INSERT INTO identity.users (email, name, status) VALUES ($1, 'Privacy staff', 'active') RETURNING id",
      [`vay-2553-${randomUUID()}@example.test`],
    );
    audit = {
      actorUserId: rows[0]!.id,
      actorOrganizationId: randomUUID(),
      requestId: `req-${randomUUID()}`,
      correlationId: `corr-${randomUUID()}`,
      requestedAt: new Date().toISOString(),
    };
  });

  afterAll(async () => {
    await pool?.end();
    await fixture?.drop();
    await data?.cleanup();
    if (audit) await admin.query("DELETE FROM identity.users WHERE id = $1", [audit.actorUserId]);
    await admin?.end();
  });

  it("finds a guest's chats by Instagram username and deletes one, logged, and nothing else", async () => {
    const {
      hotel,
      thread,
      message,
      conversation,
      offer,
      seen,
      assist,
      messages,
      threadRow,
      conversationRow,
      seenIds,
      everything,
      unique,
    } = data;
    const username = unique("mara").replace(/-/g, "_");
    const h = await hotel();
    const elsewhere = await hotel(); // the same guest wrote to another hotel too
    const guest = await thread(h.propertyId, `${h.account}:9200000000000001`, ago(2));
    await message(h.propertyId, guest, "mid.a", ago(3));
    await message(h.propertyId, guest, "mid.b", ago(2));
    const other = await thread(h.propertyId, `${h.account}:9200000000000002`, ago(2));
    await message(h.propertyId, other, "mid.other", ago(2));
    const theirs = await thread(
      elsewhere.propertyId,
      `${elsewhere.account}:9200000000000001`,
      ago(2),
    );
    await message(elsewhere.propertyId, theirs, "mid.a", ago(2));
    await seen(h.connectionId, "mid.a", ago(3));
    await seen(h.connectionId, "mid.b", ago(2));
    await seen(h.connectionId, "mid.other", ago(2));
    await seen(elsewhere.connectionId, "mid.a", ago(2));
    const asked = await conversation(h, "9200000000000001", ago(2), username);
    const untouched = await conversation(h, "9200000000000002", ago(2), unique("someone_else"));
    const theirsConversation = await conversation(elsewhere, "9200000000000001", ago(1), username);
    // VAY-2543: the chat's offer holds the guest's dates and party.
    await offer(asked, ago(2));
    const otherOffer = await offer(untouched, ago(2));
    await offer(theirsConversation, ago(1));
    const translation = await assist(h.propertyId, guest);
    const note = async (threadId: string) =>
      admin.query(
        `INSERT INTO pms.message_internal_notes
           (property_id, thread_id, author_membership_id, author_display_name, body)
         VALUES ($1, $2, $3, 'Front desk', 'Mara asked about the pool')`,
        [h.propertyId, threadId, randomUUID()],
      );
    await note(guest);
    await note(other);
    const notes = async (threadId: string) =>
      (
        await admin.query("SELECT 1 FROM pms.message_internal_notes WHERE thread_id = $1", [
          threadId,
        ])
      ).rowCount;
    const ota = await thread(h.propertyId, unique("channex"), ago(2), "channex", "ota");
    await message(h.propertyId, ota, "ota.1", ago(2));

    // Both hotels' chats with that username, newest first.
    const found = (await deletion.find(username)).chats;
    expect(found).toEqual([
      expect.objectContaining({
        conversationId: theirsConversation,
        propertyId: elsewhere.propertyId,
        messages: 1,
      }),
      {
        conversationId: asked,
        propertyId: h.propertyId,
        hotelName: "Concierge test villas",
        hotelAccount: null,
        guestUsername: username,
        guestName: "Mara Guest",
        status: "offer_sent",
        lastGuestMessageAt: expect.any(Date),
        messages: 2,
      },
    ]);
    const elsewhereBefore = await everything(elsewhere);

    await expect(deletion.erase(randomUUID(), audit)).resolves.toBeNull();
    await expect(deletion.erase(asked, audit)).resolves.toEqual({ propertyId: h.propertyId });
    await expect(deletion.erase(asked, audit)).resolves.toBeNull(); // anonymous already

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
      anonymised_at: expect.any(Date),
    });
    const { rows: translations } = await admin.query(
      "SELECT assisted_text, purged_at FROM pms.message_assistance_results WHERE id = $1",
      [translation],
    );
    expect(translations).toEqual([{ assisted_text: null, purged_at: expect.any(Date) }]);
    expect(await seenIds(h.connectionId)).toEqual(["mid.other"]);
    expect([await notes(guest), await notes(other)]).toEqual([0, 1]);
    expect((await messages(other))[0]!.body).toBe("Free 5-8 Dec for 2?");
    expect((await messages(ota))[0]!.body).toBe("Free 5-8 Dec for 2?");
    expect(await conversationRow(untouched)).toMatchObject({ anonymised_at: null });
    expect((await everything(h)).offers).toEqual([otherOffer]);
    expect(await everything(elsewhere)).toEqual(elsewhereBefore);
    expect((await deletion.find(username)).chats.map((chat) => chat.conversationId)).toEqual([
      theirsConversation,
    ]);

    // One log entry per deletion: who, which hotel and chat, when; no guest details.
    const { rows: logged } = await admin.query(
      `SELECT product, action, property_id, actor_user_id, target_resource_id, correlation_id,
              causation_id, redacted_payload, private_payload
         FROM platform.product_audit_events WHERE actor_user_id = $1 AND property_id = $2`,
      [audit.actorUserId, h.propertyId],
    );
    expect(logged).toEqual([
      {
        product: "booking",
        action: "platform.concierge.guest_chat.delete",
        property_id: h.propertyId,
        actor_user_id: audit.actorUserId,
        target_resource_id: asked,
        correlation_id: audit.correlationId,
        causation_id: audit.requestId,
        redacted_payload: { inboxThreadId: guest },
        private_payload: {},
      },
    ]);
    expect(JSON.stringify(logged)).not.toContain(username);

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

  it("deletes a conversation that has no Inbox thread", async () => {
    const h = await data.hotel();
    const username = data.unique("no_thread").replace(/-/g, "_");
    const lonely = await data.conversation(h, "9300000000000001", ago(1), username);

    await expect(deletion.erase(lonely, audit)).resolves.toEqual({ propertyId: h.propertyId });

    expect(await data.conversationRow(lonely)).toMatchObject({
      guest_external_id: `anonymised:${lonely}`,
      anonymised_at: expect.any(Date),
    });
    expect((await deletion.find(username)).chats).toEqual([]);
  });

  it("reads missing usernames from Meta before searching, and counts the chats still without one (VAY-2714)", async () => {
    const h = await data.hotel();
    const username = data.unique("unnamed").replace(/-/g, "_");
    const guestId = `95${Date.now()}`.slice(0, 16);
    const silentId = `96${Date.now()}`.slice(0, 16);
    // A chat whose name read was skipped, and one whose read keeps failing; both newest.
    // Newest of all, so the reads reach them even with other suites' chats in the database.
    const soon = new Date(Date.now() + 24 * HOUR);
    const unnamed = await data.conversation(h, guestId, soon, null);
    const silent = await data.conversation(h, silentId, soon, null);
    const threadId = await data.thread(h.propertyId, `${h.account}:${guestId}`, soon);
    await admin.query(
      "UPDATE booking.concierge_conversations SET inbox_thread_id = $2 WHERE id = $1",
      [unnamed, threadId],
    );
    await admin.query("UPDATE pms.message_threads SET guest_display_name = NULL WHERE id = $1", [
      threadId,
    ]);
    const reads: string[] = [];
    const naming = createPgConciergeGuestDeletion({
      connectionString: "",
      pool,
      nameMissingGuests: createGuestNamer({
        pool,
        store: createPgConciergeStore(pool),
        inbox: createPgConciergeInbox(pool),
        async readProfile(_connection, id) {
          reads.push(id);
          return id === guestId ? { name: "Mara Guest", username } : null;
        },
      }),
    });

    // Without the read the search can't see it, and says some chats have no username.
    const before = await deletion.find(username);
    expect(before.chats).toEqual([]);
    expect(before.unnamed).toBeGreaterThanOrEqual(2);

    const after = await naming.find(username);
    expect(reads).toEqual(expect.arrayContaining([guestId, silentId]));
    expect(after.chats).toEqual([
      expect.objectContaining({ conversationId: unnamed, guestUsername: username }),
    ]);
    expect(after.unnamed).toBeGreaterThanOrEqual(1);
    const { rows } = await admin.query<{ guest_display_name: string | null }>(
      "SELECT guest_display_name FROM pms.message_threads WHERE id = $1",
      [threadId],
    );
    expect(rows[0]!.guest_display_name).toBe("Mara Guest");
    // The chat Meta gives no username for isn't asked again on the next search.
    reads.length = 0;
    await naming.find(username);
    expect(reads).not.toContain(silentId);
    expect(await data.conversationRow(silent)).toMatchObject({ anonymised_at: null });
  });
});
