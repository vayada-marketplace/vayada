import { randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  createHotelSetupOrdinaryLoginFixture,
  type HotelSetupOrdinaryLoginFixture,
} from "../hotelSetupOrdinaryLogin.fixture.js";
import { createPgRulesSources } from "./rulesSources.js";

/** VAY-2544: what the rules-first replies read, as the ordinary API login. */
const url = process.env["TEST_DATABASE_URL"];

describe.skipIf(!url)("Concierge rules-first sources (VAY-2544)", () => {
  let admin: pg.Client;
  let fixture: HotelSetupOrdinaryLoginFixture;
  let pool: pg.Pool;
  const properties: string[] = [];

  async function property(timezone: string | null) {
    const id = randomUUID();
    properties.push(id);
    await admin.query(
      "INSERT INTO hotel_catalog.properties (id, public_id, display_name) VALUES ($1, $2, 'Rules Test')",
      [id, `vay-2544-${id}`],
    );
    if (timezone !== null)
      await admin.query(
        "INSERT INTO hotel_catalog.property_locations (property_id, timezone) VALUES ($1, $2)",
        [id, timezone],
      );
    return id;
  }

  beforeAll(async () => {
    admin = new pg.Client({ connectionString: url });
    await admin.connect();
    fixture = await createHotelSetupOrdinaryLoginFixture(admin, url!);
    pool = new pg.Pool({ connectionString: fixture.connectionString, max: 2 });
  });

  afterAll(async () => {
    await pool?.end();
    await fixture?.drop();
    if (properties.length) {
      await admin.query(
        "DELETE FROM distribution.public_hotel_bookability_profiles WHERE property_id = ANY($1::uuid[])",
        [properties],
      );
      await admin.query("DELETE FROM hotel_catalog.properties WHERE id = ANY($1::uuid[])", [
        properties,
      ]);
    }
    await admin?.end();
  });

  it("reads the hotel's today in its time zone, the offer link on its booking page, and the guest's name", async () => {
    const sources = createPgRulesSources(pool);
    const day = (timeZone: string) =>
      new Intl.DateTimeFormat("en-CA", { timeZone }).format(new Date());

    // Today in the hotel's time zone; UTC without one or with one nobody knows.
    expect(await sources.today(await property("Pacific/Kiritimati"))).toBe(
      day("Pacific/Kiritimati"),
    );
    expect(await sources.today(await property(null))).toBe(day("UTC"));
    expect(await sources.today(await property("Mars/Olympus"))).toBe(day("UTC"));

    // The offer link: only on a public booking page; its own domain first.
    const hotel = await property("Asia/Makassar");
    expect(await sources.offerUrl(hotel, "abc")).toBeNull();
    // The catalog's public profile, which the booking page's profile belongs to.
    await admin.query(
      `INSERT INTO hotel_catalog.property_public_profile_read_model
         (property_id, public_id, display_name, canonical_slug, default_locale,
          supported_locales, profile_status)
       VALUES ($1::uuid, $2, 'Rules Test', $2, 'en', ARRAY['en'], 'complete')`,
      [hotel, `vay-2544-${hotel}`],
    );
    await admin.query(
      `INSERT INTO distribution.public_hotel_bookability_profiles
         (property_id, public_id, canonical_slug, canonical_url, booking_base_url,
          custom_domain_url, timezone, default_currency, supported_currencies, profile_status,
          freshness_status, public_identity, public_setup_completeness, capabilities)
       VALUES ($1::uuid, $2, $2, $3 || '/en', $3, NULL, 'Asia/Makassar', 'USD', ARRAY['USD'],
               'public', 'fresh', jsonb_build_object('propertyId', $1::text, 'slug', $2::text),
               '{"status":"ready"}', '{"paymentMethods":["pay_at_property"]}')`,
      [hotel, `vay-2544-${hotel}`, "https://rules-test.next-booking.example"],
    );
    expect(await sources.offerUrl(hotel, "abc")).toBe(
      "https://rules-test.next-booking.example/en/offer/abc",
    );
    await admin.query(
      "UPDATE distribution.public_hotel_bookability_profiles SET custom_domain_url = 'https://book.rules-test.example/' WHERE property_id = $1",
      [hotel],
    );
    expect(await sources.offerUrl(hotel, "abc")).toBe(
      "https://book.rules-test.example/en/offer/abc",
    );
    await admin.query(
      "UPDATE distribution.public_hotel_bookability_profiles SET expires_at = now() - interval '1 minute' WHERE property_id = $1",
      [hotel],
    );
    expect(await sources.offerUrl(hotel, "abc")).toBeNull();

    // The guest's name from the conversation; none for an unknown one.
    const connection = randomUUID();
    await admin.query(
      `INSERT INTO booking.concierge_connections
         (id, property_id, channel, external_account_id, status, status_reason, ended_at)
       VALUES ($1, $2, 'instagram', $3, 'disconnected', 'hotel_disconnected', now())`,
      [connection, hotel, `19${Date.now()}`],
    );
    const { rows } = await admin.query<{ id: string }>(
      `INSERT INTO booking.concierge_conversations
         (property_id, connection_id, guest_external_id, guest_display_name)
       VALUES ($1, $2, 'guest-1', 'Anna Berger') RETURNING id`,
      [hotel, connection],
    );
    expect(await sources.guestName(rows[0]!.id)).toBe("Anna Berger");
    expect(await sources.guestName(randomUUID())).toBeNull();
  });
});
