import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { conciergeGuestData } from "../concierge/guestData.fixture.js";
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
const ago = (days: number) => new Date(Date.now() - days * DAY);

describe.skipIf(!url)("Concierge retention (VAY-2553)", () => {
  let admin: pg.Client;
  let fixture: HotelSetupOrdinaryLoginFixture;
  let pool: pg.Pool;
  let retention: ConciergeRetentionStore;
  let data: ReturnType<typeof conciergeGuestData>;

  beforeAll(async () => {
    admin = new pg.Client({ connectionString: url });
    await admin.connect();
    data = conciergeGuestData(admin);
    fixture = await createHotelSetupOrdinaryLoginFixture(admin, url!);
    pool = new pg.Pool({ connectionString: fixture.connectionString, max: 2 });
    retention = createPgConciergeRetentionStore({ connectionString: "", pool });
  });

  afterAll(async () => {
    await pool?.end();
    await fixture?.drop();
    await data?.cleanup();
    await admin?.end();
  });

  it("removes Instagram text after 90 days and makes conversations anonymous after 12 months (offers with them), on time and only on Instagram", async () => {
    const {
      hotel,
      thread,
      message,
      conversation,
      offer,
      seen,
      messages,
      threadRow,
      conversationRow,
      seenIds,
      everything,
      unique,
    } = data;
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
      await thread(h.propertyId, unique("channex"), ago(400), "channex", "ota"),
      await thread(h.propertyId, unique("meta-email"), ago(400), "meta", "email"),
      await thread(h.propertyId, unique("channex-ig"), ago(400), "channex", "instagram"),
    ];
    for (const [i, id] of others.entries()) await message(h.propertyId, id, `other.${i}`, ago(400));
    await seen(h.connectionId, "mid.91", ago(91));
    await seen(h.connectionId, "mid.89", ago(89));
    const stale = await conversation(h, "9100000000000002", ago(370));
    const recent = await conversation(h, "9100000000000001", ago(300));
    // VAY-2543: an offer goes with its conversation's guest details, or 12 months after it was made.
    await offer(stale, ago(300));
    await offer(recent, ago(366));
    const active = await conversation(h, "9100000000000004", ago(5));
    const kept = await offer(active, ago(5));
    const before = await everything(h);
    expect(before.offers).toHaveLength(3);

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
    expect(after.offers).toEqual([kept]);
    // The Concierge page's numbers count conversations by status: anonymising keeps them.
    expect(after.conversations.map((row) => row.status)).toEqual(
      before.conversations.map((row) => row.status),
    );
    const notInstagram = (rows: { id?: string; thread_id?: string }[]) =>
      rows.filter((row) => others.includes(row.thread_id ?? row.id!));
    expect(notInstagram(after.threads)).toEqual(notInstagram(before.threads));
    expect(notInstagram(after.messages)).toEqual(notInstagram(before.messages));
  });
});
