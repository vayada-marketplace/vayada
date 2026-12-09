import { randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  createHotelSetupOrdinaryLoginFixture,
  type HotelSetupOrdinaryLoginFixture,
} from "../hotelSetupOrdinaryLogin.fixture.js";
import { createPgConciergeConnections } from "./connections.js";
import { createPgHotelAlertStore } from "./hotelAlerts.js";

/** VAY-2552 part 2: which hotel emails are due, as the ordinary API login. */
const url = process.env["TEST_DATABASE_URL"];
const KEY = "arn:aws:kms:eu-west-1:269416271598:key/test";
const RUN = String(Date.now());
let seq = 0;
const DAY = 24 * 60 * 60 * 1000;

describe.skipIf(!url)("Concierge hotel emails (VAY-2552)", () => {
  let admin: pg.Client;
  let fixture: HotelSetupOrdinaryLoginFixture;
  let pool: pg.Pool;
  const properties: string[] = [];
  const organizations: string[] = [];
  const users: string[] = [];
  const codec = {
    async seal() {
      return { ciphertext: Buffer.from("sealed-token-for-tests".padEnd(64)), keyArn: KEY };
    },
  };

  /** A hotel with a booking address, a time zone, a team member who connected Instagram. */
  async function hotel(options: { wentLive?: boolean } = {}) {
    const property = randomUUID();
    const organization = randomUUID();
    const user = randomUUID();
    properties.push(property);
    organizations.push(organization);
    users.push(user);
    await admin.query(
      `INSERT INTO hotel_catalog.properties (id, public_id, display_name)
       VALUES ($1::uuid, $2, 'Kalani Villas Test')`,
      [property, `vay-2552-${property}`],
    );
    await admin.query(
      `INSERT INTO hotel_catalog.property_contact_channels
         (property_id, channel_type, value, purpose, is_public, source_system)
       VALUES ($1, 'email', 'reservations@kalani.test', 'operations', FALSE, 'platform'),
              ($1, 'email', 'guests@kalani.test', 'guest', TRUE, 'platform')`,
      [property],
    );
    await admin.query(
      "INSERT INTO hotel_catalog.property_locations (property_id, timezone) VALUES ($1, 'Asia/Makassar')",
      [property],
    );
    await admin.query(
      `INSERT INTO identity.organizations (id, kind, name, slug, status)
       VALUES ($1::uuid, 'hotel_group', 'Kalani Villas Test', $2, 'active')`,
      [organization, `vay-2552-${organization}`],
    );
    await admin.query(
      `INSERT INTO identity.organization_resource_links
         (organization_id, product, resource_type, resource_id, relationship, status)
       VALUES ($1, 'hotel_catalog', 'property', $2, 'owner', 'active')`,
      [organization, property],
    );
    await admin.query(
      `INSERT INTO identity.users (id, email, name, status)
       VALUES ($1::uuid, $2, 'VAY-2552', 'active')`,
      [user, `owner-${user}@kalani.test`],
    );
    await admin.query(
      `INSERT INTO identity.organization_memberships
         (id, organization_id, user_id, status, role_key, access_origin, property_access_mode)
       VALUES ($1::uuid, $2::uuid, $3::uuid, 'active', 'hotel_owner', 'agency', 'all')`,
      [randomUUID(), organization, user],
    );
    const connections = createPgConciergeConnections(pool, codec);
    const account = `1785${RUN}${String(++seq).padStart(4, "0")}`;
    await connections.connect({
      propertyId: property,
      account: { id: account, username: "kalanivillas", name: "Kalani Villas" },
      pageId: "100000000000001",
      externalUserId: "900000000000001",
      actorUserId: user,
      pageToken: "EAAG-page-token-for-tests-only",
    });
    if (options.wentLive !== false) await connections.setLive(property, true, user);
    const connection = (await connections.activeForProperty(property))!;
    return { property, organization, user, account, connection, connections };
  }

  async function handedOver(property: string, connectionId: string, at: string) {
    const { rows } = await admin.query<{ id: string }>(
      `INSERT INTO booking.concierge_conversations
         (property_id, connection_id, guest_external_id, guest_username, guest_display_name,
          status, status_reason, handed_over_at)
       VALUES ($1, $2, $3, 'lukas.travels', 'Lukas Berger', 'handed_over', 'templates_only',
               now() - $4::interval)
       RETURNING id`,
      [property, connectionId, `guest-${++seq}`, at],
    );
    return rows[0]!.id;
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
    if (properties.length)
      await admin.query("DELETE FROM hotel_catalog.properties WHERE id = ANY($1::uuid[])", [
        properties,
      ]);
    if (organizations.length) {
      await admin.query(
        "DELETE FROM identity.organization_memberships WHERE organization_id = ANY($1::uuid[])",
        [organizations],
      );
      await admin.query(
        "DELETE FROM identity.organization_resource_links WHERE organization_id = ANY($1::uuid[])",
        [organizations],
      );
      await admin.query("DELETE FROM identity.organizations WHERE id = ANY($1::uuid[])", [
        organizations,
      ]);
      await admin.query("DELETE FROM identity.users WHERE id = ANY($1::uuid[])", [users]);
    }
    await admin?.end();
  });

  it("a handover of the last day is due once, with the hotel's booking address", async () => {
    const store = createPgHotelAlertStore(pool);
    const live = await hotel();
    const notLive = await hotel({ wentLive: false });
    const chat = await handedOver(live.property, live.connection.id, "5 minutes");
    await handedOver(live.property, live.connection.id, "25 hours");
    // Just now: a minute for the guest's name first.
    await handedOver(live.property, live.connection.id, "10 seconds");
    await handedOver(notLive.property, notLive.connection.id, "5 minutes");
    // A chat made anonymous (deletion request) is never emailed about.
    await admin.query(
      `UPDATE booking.concierge_conversations
          SET anonymised_at = now(), guest_username = NULL, guest_display_name = NULL
        WHERE id = $1`,
      [await handedOver(live.property, live.connection.id, "1 minute")],
    );

    const [due, ...others] = await store.handovers([live.property, notLive.property], 10);
    expect(others).toEqual([]);
    expect(due).toMatchObject({
      id: chat,
      reason: "templates_only",
      guestUsername: "lukas.travels",
      guestName: "Lukas Berger",
      hotelName: "Kalani Villas Test",
      hotelEmail: "reservations@kalani.test",
      emailOn: true,
    });
    expect(await store.handovers([notLive.property], 10)).toEqual([]);
    // "Email me when a chat is handed over" turned off.
    await live.connections.setHandoverEmail(live.property, false, null);
    expect((await store.handovers([live.property], 10))[0]).toMatchObject({
      id: chat,
      emailOn: false,
    });
    await live.connections.setHandoverEmail(live.property, true, null);

    // Marked only for the handover it was read at.
    await store.markHandover({ ...due!, handedOverAt: new Date(due!.handedOverAt.getTime() - 1) });
    expect(await store.handovers([live.property], 10)).toHaveLength(1);
    await store.markHandover(due!);
    expect(await store.handovers([live.property], 10)).toEqual([]);
  });

  it("tells the Concierge page when the lost email went out, and of a reconnect that didn't finish", async () => {
    const store = createPgHotelAlertStore(pool);
    const live = await hotel();
    expect(await live.connections.lose(live.connection, new Date())).toBe(true);
    const [due] = await store.connections([live.property], 10);
    expect(await live.connections.summary(live.property)).toMatchObject({
      status: "revoked",
      lostEmailSent: false,
      reconnectFailed: false,
    });
    // Another end of the connection doesn't count; this one does.
    await store.markLostEmailSent({ ...due!, at: new Date(due!.at.getTime() - 1) });
    expect((await live.connections.summary(live.property))?.lostEmailSent).toBe(false);
    await store.markLostEmailSent(due!);
    expect((await live.connections.summary(live.property))?.lostEmailSent).toBe(true);
    // The switch keeps the note to turn Concierge back on next to it.
    expect(
      (
        await admin.query(
          "SELECT settings ? 'resumeAccountId' AS note FROM booking.concierge_settings WHERE property_id = $1",
          [live.property],
        )
      ).rows[0]?.note,
    ).toBe(true);

    // The reconnect's Page subscribe failed: still not connected, and no email about that.
    const retry = await live.connections.connect({
      propertyId: live.property,
      account: { id: live.account, username: "kalanivillas", name: "Kalani Villas" },
      pageId: "100000000000001",
      externalUserId: "900000000000001",
      actorUserId: live.user,
      pageToken: "EAAG-page-token-for-tests-only",
    });
    if (retry.status !== "connected") throw new Error(retry.status);
    await live.connections.abandon(retry.connection);
    expect(await live.connections.summary(live.property)).toMatchObject({
      status: "disconnected",
      statusReason: "reconnect_failed",
      lostEmailSent: false,
      reconnectFailed: true,
    });
    expect(await store.connections([live.property], 10)).toEqual([]);

    // A first connect that fails at a hotel that never went live is just not connected.
    const fresh = await hotel({ wentLive: false });
    await fresh.connections.abandon(fresh.connection);
    expect(await fresh.connections.summary(fresh.property)).toMatchObject({
      statusReason: "subscribe_failed",
      reconnectFailed: false,
    });
  });

  it("a lost connection is due once, to the hotel and the person who connected while on the team", async () => {
    const store = createPgHotelAlertStore(pool);
    const lost = await hotel();
    const ended = new Date();
    expect(await lost.connections.lose(lost.connection, ended)).toBe(true);

    const [due, ...others] = await store.connections([lost.property], 10);
    expect(others).toEqual([]);
    expect(due).toMatchObject({
      id: lost.connection.id,
      kind: "lost",
      reason: "token_invalid",
      username: "kalanivillas",
      hotelName: "Kalani Villas Test",
      timeZone: "Asia/Makassar",
      hotelEmail: "reservations@kalani.test",
      connectorEmail: `owner-${lost.user}@kalani.test`,
    });

    // Only for the group's other hotels: not this hotel's team, until assigned to it.
    await admin.query(
      "UPDATE identity.organization_memberships SET property_access_mode = 'assigned' WHERE user_id = $1",
      [lost.user],
    );
    expect((await store.connections([lost.property], 10))[0]).toMatchObject({
      connectorEmail: null,
    });
    await admin.query(
      `INSERT INTO identity.membership_property_assignments (membership_id, property_id)
       SELECT id, $2 FROM identity.organization_memberships WHERE user_id = $1`,
      [lost.user, lost.property],
    );
    expect((await store.connections([lost.property], 10))[0]).toMatchObject({
      connectorEmail: `owner-${lost.user}@kalani.test`,
    });

    // Left the team: only the hotel's address.
    await admin.query(
      "UPDATE identity.organization_memberships SET status = 'inactive' WHERE user_id = $1",
      [lost.user],
    );
    expect((await store.connections([lost.property], 10))[0]).toMatchObject({
      connectorEmail: null,
    });

    await store.markConnection({ ...due!, at: new Date(due!.at.getTime() - 1) });
    expect(await store.connections([lost.property], 10)).toHaveLength(1);
    await store.markConnection(due!);
    expect(await store.connections([lost.property], 10)).toEqual([]);

    // The hotel disconnecting in Booking Admin is no news to it.
    const disconnected = await hotel();
    await disconnected.connections.end(disconnected.connection, "disconnected", "by_hotel");
    expect(await store.connections([disconnected.property], 10)).toEqual([]);

    // Another account connected since: nothing to tell.
    const replaced = await hotel();
    await replaced.connections.lose(replaced.connection, new Date());
    await replaced.connections.connect({
      propertyId: replaced.property,
      account: { id: `1786${RUN}${++seq}`, username: "kalani.new", name: null },
      pageId: "100000000000002",
      externalUserId: "900000000000001",
      actorUserId: replaced.user,
      pageToken: "EAAG-page-token-for-tests-only",
    });
    expect(await store.connections([replaced.property], 10)).toEqual([]);
  });

  it("the reminder to reconnect is due 14 days before Meta's data access ends, once per end date", async () => {
    const store = createPgHotelAlertStore(pool);
    const soon = await hotel();
    await soon.connections.recordTokenCheck(soon.connection, new Date(Date.now() + 20 * DAY));
    expect(await store.connections([soon.property], 10)).toEqual([]);

    const ends = new Date(Math.floor((Date.now() + 10 * DAY) / 1000) * 1000);
    await soon.connections.recordTokenCheck(soon.connection, ends);
    const [due] = await store.connections([soon.property], 10);
    expect(due).toMatchObject({
      id: soon.connection.id,
      kind: "reconnect",
      reason: null,
      at: ends,
      connectorEmail: `owner-${soon.user}@kalani.test`,
    });
    await store.markConnection(due!);
    expect(await store.connections([soon.property], 10)).toEqual([]);

    // Meta renewed it, and it comes close again: due for the new date.
    const renewed = new Date(ends.getTime() + DAY);
    await soon.connections.recordTokenCheck(soon.connection, renewed);
    expect(await store.connections([soon.property], 10)).toMatchObject([{ at: renewed }]);
  });
});
