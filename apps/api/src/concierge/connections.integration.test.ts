import { randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  createHotelSetupOrdinaryLoginFixture,
  type HotelSetupOrdinaryLoginFixture,
} from "../hotelSetupOrdinaryLogin.fixture.js";
import { createPgConciergeConnections, type ConnectInput } from "./connections.js";

/** VAY-2539: connecting, reconnecting and ending Instagram connections, as the ordinary API login. */
const url = process.env["TEST_DATABASE_URL"];
const KEY = "arn:aws:kms:eu-west-1:269416271598:key/test";
const RUN = String(Date.now());
let seq = 0;
const accountId = () => `1785${RUN}${String(++seq).padStart(4, "0")}`;

describe.skipIf(!url)("Concierge connections (VAY-2539)", () => {
  let admin: pg.Client;
  let fixture: HotelSetupOrdinaryLoginFixture;
  let pool: pg.Pool;
  const properties: string[] = [];
  /** Records each seal's scope; the "ciphertext" names it, so tests can see what a row was sealed for. */
  const sealed: { propertyId: string; connectionId: string; revision: number }[] = [];
  const codec = {
    async seal(scope: (typeof sealed)[number]) {
      sealed.push(scope);
      return { ciphertext: Buffer.from(JSON.stringify(scope).padEnd(64)), keyArn: KEY };
    },
  };

  async function newProperty() {
    const id = randomUUID();
    properties.push(id);
    await admin.query(
      "INSERT INTO hotel_catalog.properties (id, public_id, display_name) VALUES ($1::uuid, $2, 'Concierge connect test')",
      [id, `vay-2539-${id}`],
    );
    return id;
  }
  const input = (propertyId: string, account = accountId()): ConnectInput => ({
    propertyId,
    account: { id: account, username: "vayada.testvillas", name: "Test Villas" },
    pageId: "100000000000001",
    externalUserId: "900000000000001",
    actorUserId: null,
    pageToken: "EAAG-page-token-for-tests-only",
  });
  const row = async (propertyId: string, account: string) =>
    (
      await admin.query(
        `SELECT id, status, status_reason AS "statusReason", token_revision AS "tokenRevision",
                token_ciphertext IS NOT NULL AS "hasToken"
           FROM booking.concierge_connections WHERE property_id = $1 AND external_account_id = $2`,
        [propertyId, account],
      )
    ).rows[0];

  beforeAll(async () => {
    admin = new pg.Client({ connectionString: url });
    await admin.connect();
    fixture = await createHotelSetupOrdinaryLoginFixture(admin, url!);
    pool = new pg.Pool({ connectionString: fixture.connectionString, max: 4 });
  });

  afterAll(async () => {
    await pool?.end();
    await fixture?.drop();
    if (properties.length)
      await admin.query("DELETE FROM hotel_catalog.properties WHERE id = ANY($1::uuid[])", [
        properties,
      ]);
    await admin?.end();
  });

  it("reconnecting the same account keeps the connection and seals the token for a new revision", async () => {
    const connections = createPgConciergeConnections(pool, codec);
    const property = await newProperty();
    const first = input(property);

    const connected = await connections.connect(first);
    const before = await row(property, first.account.id);
    expect(connected).toEqual({
      status: "connected",
      connection: { id: before.id, tokenRevision: 1 },
    });
    expect(await connections.connect(first)).toMatchObject({ status: "connected" });
    const after = await row(property, first.account.id);

    expect(after).toMatchObject({ id: before.id, status: "active", tokenRevision: 2 });
    expect(sealed.slice(-2)).toEqual([
      { propertyId: property, connectionId: before.id, revision: 1 },
      { propertyId: property, connectionId: before.id, revision: 2 },
    ]);
    expect(await connections.summary(property)).toMatchObject({
      status: "active",
      username: "vayada.testvillas",
    });
  });

  it("connecting another account replaces the hotel's current one; another hotel's account is refused", async () => {
    const connections = createPgConciergeConnections(pool, codec);
    const property = await newProperty();
    const old = input(property);
    await connections.connect(old);

    expect(await connections.connect(input(property))).toMatchObject({ status: "connected" });
    expect(await row(property, old.account.id)).toMatchObject({
      status: "disconnected",
      statusReason: "replaced",
      hasToken: false,
    });

    const other = await newProperty();
    expect(await connections.connect(input(other, old.account.id))).toMatchObject({
      status: "connected",
    });
    const third = await newProperty();
    expect(await connections.connect(input(third, old.account.id))).toEqual({
      status: "connected_elsewhere",
    });
    expect(
      await connections.connectedElsewhere(third, [old.account.id, "17841499999999999"]),
    ).toEqual(new Set([old.account.id]));
    expect(await connections.connectedElsewhere(other, [old.account.id])).toEqual(new Set());
  });

  it("turns on only while connected; any ended connection turns it off again (VAY-2551)", async () => {
    const connections = createPgConciergeConnections(pool, codec);
    const property = await newProperty();
    const person = `9${RUN}1`;
    const settings = async () =>
      (
        await admin.query(
          `SELECT live, went_live_at AS "wentLiveAt", updated_by_user_id AS "updatedBy"
             FROM booking.concierge_settings WHERE property_id = $1`,
          [property],
        )
      ).rows[0];

    expect(await connections.isLive(property)).toBe(false);
    expect(await connections.setLive(property, true, null)).toBe(false);
    expect(await settings()).toBeUndefined();
    expect(await connections.setLive(property, false, null)).toBe(true);
    expect(await settings()).toEqual({ live: false, wentLiveAt: null, updatedBy: null });

    const first = { ...input(property), externalUserId: person };
    await connections.connect(first);
    const actor = randomUUID();
    expect(await connections.setLive(property, true, actor)).toBe(true);
    const { wentLiveAt } = await settings();
    expect(wentLiveAt).toBeInstanceOf(Date);
    expect(await connections.isLive(property)).toBe(true);
    // VAY-2550: each time it goes on is `live_since`; on again while on keeps it.
    const liveSince = async () =>
      (
        await admin.query<{ liveSince: Date | null }>(
          `SELECT live_since AS "liveSince" FROM booking.concierge_settings WHERE property_id = $1`,
          [property],
        )
      ).rows[0]!.liveSince;
    const firstOn = await liveSince();
    expect(firstOn).toEqual(wentLiveAt);
    expect(await connections.setLive(property, true, actor)).toBe(true);
    expect(await liveSince()).toEqual(firstOn);

    // Disconnecting turns it off; reconnecting doesn't turn it on; going live again keeps the
    // first go-live time.
    await connections.end(
      (await connections.activeForProperty(property))!,
      "disconnected",
      "hotel_disconnected",
    );
    expect(await connections.isLive(property)).toBe(false);
    await connections.connect(first);
    expect(await connections.isLive(property)).toBe(false);
    expect(await connections.setLive(property, true, actor)).toBe(true);
    expect(await settings()).toEqual({ live: true, wentLiveAt, updatedBy: actor });
    const { rows: moved } = await admin.query(
      "SELECT live_since > went_live_at AS moved FROM booking.concierge_settings WHERE property_id = $1",
      [property],
    );
    expect(moved).toEqual([{ moved: true }]);

    // So do connecting another account and Meta's app removal.
    await connections.connect({ ...input(property), externalUserId: person });
    expect(await connections.isLive(property)).toBe(false);
    expect(await connections.setLive(property, true, actor)).toBe(true);
    expect(await connections.revokeForUser(person)).toBe(1);
    expect(await connections.isLive(property)).toBe(false);
  });

  it("ends a connection only at the revision it was read at, and Meta's app removal ends a person's connections", async () => {
    const connections = createPgConciergeConnections(pool, codec);
    const property = await newProperty();
    const first = input(property);
    await connections.connect(first);
    const active = (await connections.activeForProperty(property))!;

    await connections.connect(first);
    expect(await connections.end(active, "disconnected", "hotel_disconnected")).toBe(false);
    const current = (await connections.activeForProperty(property))!;
    expect(await connections.end(current, "disconnected", "hotel_disconnected")).toBe(true);
    expect(await connections.activeForProperty(property)).toBeNull();

    const second = await newProperty();
    await connections.connect({ ...input(second), externalUserId: "900000000000777" });
    expect(await connections.revokeForUser("900000000000777")).toBe(1);
    expect(await connections.summary(second)).toMatchObject({
      status: "revoked",
      statusReason: "app_removed",
    });
  });

  describe("token checks (VAY-2552)", () => {
    const HOUR = 60 * 60 * 1000;
    const checks = async (propertyId: string) =>
      (
        await admin.query(
          `SELECT token_checked_at AS "checkedAt", data_access_expires_at AS "expiresAt",
                  lost_emailed_at AS "lostEmailedAt", reconnect_emailed_at AS "reconnectEmailedAt"
             FROM booking.concierge_connections
            WHERE property_id = $1 ORDER BY updated_at DESC LIMIT 1`,
          [propertyId],
        )
      ).rows[0];

    it("claims each listed hotel's connection once a day on the caller's clock, and an hour after a failed check", async () => {
      const connections = createPgConciergeConnections(pool, codec);
      const property = await newProperty();
      const unlisted = await newProperty();
      await connections.connect(input(property));
      await connections.connect(input(unlisted));
      const day0 = new Date("2027-01-10T08:00:00Z");
      const claim = (now: Date) => connections.claimTokenChecks(5, now, [property]);

      // Two tasks at once: one gets it, with its sealed token.
      const [a, b] = await Promise.all([claim(day0), claim(day0)]);
      const claimed = [...a, ...b];
      expect(claimed).toHaveLength(1);
      expect(claimed[0]).toMatchObject({ propertyId: property, tokenRevision: 1 });
      expect(claimed[0]!.token.keyArn).toBe(KEY);
      expect(await checks(unlisted)).toMatchObject({ checkedAt: null });

      expect(await claim(new Date(day0.getTime() + 23 * HOUR))).toEqual([]);
      const next = await claim(new Date(day0.getTime() + 24 * HOUR));
      expect(next).toHaveLength(1);

      // Meta didn't answer: due again an hour later, not a day.
      const failedAt = new Date(day0.getTime() + 24 * HOUR);
      await connections.retryTokenCheck(next[0]!, failedAt);
      expect(await claim(new Date(failedAt.getTime() + 59 * 60 * 1000))).toEqual([]);
      expect(await claim(new Date(failedAt.getTime() + HOUR))).toHaveLength(1);
    });

    it("records Meta's end of data access at the read revision; a later date makes the reminder due again", async () => {
      const connections = createPgConciergeConnections(pool, codec);
      const property = await newProperty();
      const first = input(property);
      await connections.connect(first);
      const [held] = await connections.claimTokenChecks(5, new Date(), [property]);
      const ends = new Date("2027-03-01T00:00:00Z");

      await connections.recordTokenCheck(held!, ends);
      expect(await checks(property)).toMatchObject({ expiresAt: ends });
      await admin.query(
        "UPDATE booking.concierge_connections SET reconnect_emailed_at = now() WHERE property_id = $1",
        [property],
      );
      await connections.recordTokenCheck(held!, ends);
      expect((await checks(property)).reconnectEmailedAt).toBeInstanceOf(Date);
      // An answer without a date keeps the known date and the reminder.
      await connections.recordTokenCheck(held!, null);
      expect(await checks(property)).toMatchObject({ expiresAt: ends });
      expect((await checks(property)).reconnectEmailedAt).toBeInstanceOf(Date);
      const renewed = new Date("2027-05-30T00:00:00Z");
      await connections.recordTokenCheck(held!, renewed);
      expect(await checks(property)).toMatchObject({
        expiresAt: renewed,
        reconnectEmailedAt: null,
      });

      // A reconnect in between: the old check changes nothing.
      await connections.connect(first);
      await connections.recordTokenCheck(held!, renewed);
      expect(await checks(property)).toMatchObject({ expiresAt: null });
    });

    it("a lost token ends the connection and pauses Concierge; past the data access end, that is the reason", async () => {
      const connections = createPgConciergeConnections(pool, codec);
      const property = await newProperty();
      const first = input(property);
      await connections.connect(first);
      expect(await connections.setLive(property, true, null)).toBe(true);
      const held = (await connections.activeForProperty(property))!;

      // A reconnect since the read: nothing ends.
      await connections.connect(first);
      expect(await connections.lose(held, new Date())).toBe(false);
      const current = (await connections.activeForProperty(property))!;
      expect(await connections.lose(current, new Date())).toBe(true);
      expect(await row(property, first.account.id)).toMatchObject({
        status: "revoked",
        statusReason: "token_invalid",
        hasToken: false,
      });
      expect(await connections.isLive(property)).toBe(false);

      // Connecting again clears Meta's dates and the alerts of the old login.
      await admin.query(
        `UPDATE booking.concierge_connections
            SET token_checked_at = now(), data_access_expires_at = now() + interval '3 days',
                lost_emailed_at = now(), reconnect_emailed_at = now()
          WHERE property_id = $1`,
        [property],
      );
      await connections.connect(first);
      expect(await checks(property)).toEqual({
        checkedAt: null,
        expiresAt: null,
        lostEmailedAt: null,
        reconnectEmailedAt: null,
      });

      const again = (await connections.activeForProperty(property))!;
      const ends = new Date("2027-02-01T00:00:00Z");
      await connections.recordTokenCheck(again, ends);
      expect(await connections.lose(again, new Date(ends.getTime() + 1000))).toBe(true);
      expect(await row(property, first.account.id)).toMatchObject({
        status: "revoked",
        statusReason: "data_access_expired",
      });
    });
  });

  it("reconnecting the account Meta ended turns Concierge back on, unless the hotel chose otherwise (VAY-2552 pick 1A)", async () => {
    const connections = createPgConciergeConnections(pool, codec);
    const property = await newProperty();
    const first = input(property);
    const note = async () =>
      (
        await admin.query(
          "SELECT settings ->> 'resumeAccountId' AS note FROM booking.concierge_settings WHERE property_id = $1",
          [property],
        )
      ).rows[0]?.note ?? null;
    const lose = async () =>
      connections.lose((await connections.activeForProperty(property))!, new Date());
    // As the connect route does: connect, subscribe the Page, then resume.
    const reconnect = async (connect: ConnectInput) => {
      const outcome = await connections.connect(connect);
      if (outcome.status !== "connected") throw new Error(outcome.status);
      return connections.resumeAfterReconnect(outcome.connection);
    };

    // Live, Meta ends it, the same account comes back: live again.
    await connections.connect(first);
    await connections.setLive(property, true, null);
    expect(await lose()).toBe(true);
    expect(await connections.isLive(property)).toBe(false);
    expect(await note()).toBe(first.account.id);
    // Subscribing the Page failed on the first try: the note stays for the next.
    const failed = await connections.connect(first);
    if (failed.status !== "connected") throw new Error(failed.status);
    await connections.abandon(failed.connection);
    expect(await note()).toBe(first.account.id);
    expect(await connections.summary(property)).toMatchObject({
      statusReason: "reconnect_failed",
      reconnectFailed: true,
    });
    // A resume for a connection reconnected since changes nothing.
    expect(await connections.resumeAfterReconnect(failed.connection)).toBe(false);
    const beforeResume = new Date();
    expect(await reconnect(first)).toBe(true);
    expect(await connections.isLive(property)).toBe(true);
    expect(await note()).toBeNull();
    // VAY-2550: back on after the outage, so older offers get no reminders.
    const { rows: resumed } = await admin.query<{ liveSince: Date }>(
      `SELECT live_since AS "liveSince" FROM booking.concierge_settings WHERE property_id = $1`,
      [property],
    );
    expect(resumed[0]!.liveSince.getTime()).toBeGreaterThanOrEqual(beforeResume.getTime() - 1000);

    // The hotel turned it off meanwhile: it stays off.
    await lose();
    await connections.setLive(property, false, null);
    expect(await note()).toBeNull();
    expect(await reconnect(first)).toBe(false);
    expect(await connections.isLive(property)).toBe(false);

    // Off when Meta ended it: nothing to turn back on.
    expect(await lose()).toBe(true);
    expect(await note()).toBeNull();
    expect(await reconnect(first)).toBe(false);
    expect(await connections.isLive(property)).toBe(false);

    // Another account connected instead: off, and the note is gone.
    await connections.setLive(property, true, null);
    await lose();
    expect(await reconnect(input(property))).toBe(false);
    expect(await connections.isLive(property)).toBe(false);
    expect(await note()).toBeNull();

    // The app removed in Facebook counts as Meta's end too.
    await connections.setLive(property, true, null);
    const other = await newProperty();
    const shared = { ...input(other), externalUserId: "900000000000777" };
    await connections.connect(shared);
    await connections.setLive(other, true, null);
    expect(await connections.revokeForUser("900000000000777")).toBe(1);
    expect(await connections.isLive(other)).toBe(false);
    expect(await reconnect(shared)).toBe(true);
    expect(await connections.isLive(other)).toBe(true);
    expect(await connections.isLive(property)).toBe(true);
  });

  it("a reconnect that didn't finish while live keeps Concierge to turn back on; other failed connects are just not connected (VAY-2552)", async () => {
    const connections = createPgConciergeConnections(pool, codec);
    const property = await newProperty();
    const first = input(property);
    const reason = async () => (await connections.summary(property))?.statusReason;
    const tryAgain = async (connect: ConnectInput) => {
      const outcome = await connections.connect(connect);
      if (outcome.status !== "connected") throw new Error(outcome.status);
      return outcome.connection;
    };

    // Live, the hotel reconnects early (the 90-day reminder) and Meta doesn't subscribe the Page:
    // paused and not connected, and the retry turns it back on.
    await connections.connect(first);
    await connections.setLive(property, true, null);
    await connections.abandon(await tryAgain(first));
    expect(await reason()).toBe("reconnect_failed");
    expect(await connections.isLive(property)).toBe(false);
    expect(await connections.resumeAfterReconnect(await tryAgain(first))).toBe(true);
    expect(await connections.isLive(property)).toBe(true);

    // Switching to another account that fails: not a reconnect (pick 1A keeps another account off).
    await connections.abandon(await tryAgain(input(property)));
    expect(await reason()).toBe("subscribe_failed");
    expect(await connections.isLive(property)).toBe(false);

    // After the hotel's own disconnect, a failed connect is just not connected.
    await connections.connect(first);
    await connections.end(
      (await connections.activeForProperty(property))!,
      "disconnected",
      "hotel_disconnected",
    );
    await connections.abandon(await tryAgain(first));
    expect(await reason()).toBe("subscribe_failed");
    expect((await connections.summary(property))?.reconnectFailed).toBe(false);
  });

  it("keeps the handover email setting beside the switch, on until the hotel turns it off (VAY-2552)", async () => {
    const connections = createPgConciergeConnections(pool, codec);
    const property = await newProperty();
    const first = input(property);
    // No settings yet: on.
    expect(await connections.handoverEmail(property)).toBe(true);
    await connections.setHandoverEmail(property, false, null);
    expect(await connections.handoverEmail(property)).toBe(false);
    // Setting it doesn't turn Concierge on.
    expect(await connections.isLive(property)).toBe(false);

    // The switch, a lost connection and a reconnect keep it.
    await connections.connect(first);
    await connections.setLive(property, true, null);
    await connections.lose((await connections.activeForProperty(property))!, new Date());
    // Saving the setting keeps the note to turn Concierge back on.
    await connections.setHandoverEmail(property, false, null);
    const back = await connections.connect(first);
    if (back.status !== "connected") throw new Error(back.status);
    expect(await connections.resumeAfterReconnect(back.connection)).toBe(true);
    expect(await connections.handoverEmail(property)).toBe(false);
    await connections.setHandoverEmail(property, true, null);
    expect(await connections.handoverEmail(property)).toBe(true);
    expect(await connections.isLive(property)).toBe(true);

    // The page reads when Meta's data access ends.
    const ends = new Date("2027-03-01T00:00:00Z");
    const [held] = await connections.claimTokenChecks(5, new Date(), [property]);
    await connections.recordTokenCheck(held!, ends);
    expect(await connections.summary(property)).toMatchObject({
      status: "active",
      dataAccessExpiresAt: ends,
      timeZone: null,
    });
    await admin.query(
      "INSERT INTO hotel_catalog.property_locations (property_id, timezone) VALUES ($1, 'Asia/Makassar')",
      [property],
    );
    expect((await connections.summary(property))?.timeZone).toBe("Asia/Makassar");
  });
});
