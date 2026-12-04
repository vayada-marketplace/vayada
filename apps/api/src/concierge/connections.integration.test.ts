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
});
