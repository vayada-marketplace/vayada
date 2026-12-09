import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createHotelSetupOrdinaryLoginFixture } from "../hotelSetupOrdinaryLogin.fixture.js";
import { guestSendTextRefusal } from "./guestSendText.js";

// VAY-2644: a message may name its own booking's OTA reservation number, as the Channex import
// keeps it (mapping_metadata.otaReservationCode); every other digit run stays a phone number.
const URL = process.env["TEST_DATABASE_URL"];
const PROPERTY = "26440000-0000-4000-8000-000000000001";
const ORGANIZATION = "26440000-0000-4000-8000-000000000002";
const CONNECTION = "26440000-0000-4000-8000-000000000003";
const OWN = "26440000-0000-4000-8000-000000000011";
const OTHER = "26440000-0000-4000-8000-000000000012";
const NO_CODE = "26440000-0000-4000-8000-000000000013";
const BOOKINGS = [OWN, OTHER, NO_CODE];
const OWN_THREAD = "26440000-0000-4000-8000-000000000021";
const NO_CODE_THREAD = "26440000-0000-4000-8000-000000000022";
const UNLINKED_THREAD = "26440000-0000-4000-8000-000000000023";
const OTHER_PROPERTY = "26440000-0000-4000-8000-000000000031";

if (URL && !/(^|[_-])(test|verify)([_-]|$)/i.test(new globalThis.URL(URL).pathname))
  throw new Error("Refusing non-test database");

describe.skipIf(!URL)("guest text: the booking's own OTA reservation number (PostgreSQL)", () => {
  const admin = new pg.Pool({ connectionString: URL ?? "postgresql://disabled", max: 2 });
  let runtime: Awaited<ReturnType<typeof createHotelSetupOrdinaryLoginFixture>>;
  let pool: pg.Pool;
  const message = (threadId: string, text: string) =>
    guestSendTextRefusal(pool, { propertyId: PROPERTY, threadId, texts: [text], public: false });

  beforeAll(async () => {
    runtime = await createHotelSetupOrdinaryLoginFixture(admin, URL!);
    pool = new pg.Pool({ connectionString: runtime.connectionString, max: 2 });
  });
  beforeEach(async () => {
    await cleanup();
    await seed();
  });
  afterAll(async () => {
    await cleanup();
    await pool?.end();
    await runtime?.drop();
    await admin.end();
  });

  it("lets the conversation's own booking's number through, read as the runtime login", async () => {
    await expect(
      message(OWN_THREAD, "Your reservation 5012345678 is confirmed."),
    ).resolves.toBeNull();
    await expect(
      message(OWN_THREAD, "Reservation 5012 345 678, see you soon."),
    ).resolves.toBeNull();
    await expect(
      message(OWN_THREAD, "Reservation 5012345678 (2 adults, 20–23 December) is confirmed."),
    ).resolves.toBeNull();
  });

  it("refuses any other digit run: another booking's number, a superseded one, a phone", async () => {
    await expect(message(OWN_THREAD, "Reservation 5099999999.")).resolves.toBe("message_contact");
    await expect(message(OWN_THREAD, "Reservation 5011111111.")).resolves.toBe("message_contact");
    await expect(message(OWN_THREAD, "Reservation 5012345678; call 0171 2345678.")).resolves.toBe(
      "message_contact",
    );
  });

  it("refuses the number when the conversation's booking has none stored", async () => {
    await expect(message(NO_CODE_THREAD, "Reservation 5012345678.")).resolves.toBe(
      "message_contact",
    );
  });

  it("refuses the number in a conversation not linked to a booking", async () => {
    await expect(message(UNLINKED_THREAD, "Reservation 5012345678.")).resolves.toBe(
      "message_contact",
    );
  });

  it("reads no number of a conversation at another property", async () => {
    await expect(
      guestSendTextRefusal(pool, {
        propertyId: OTHER_PROPERTY,
        threadId: OWN_THREAD,
        texts: ["Reservation 5012345678."],
        public: false,
      }),
    ).resolves.toBe("message_contact");
  });

  async function seed(): Promise<void> {
    await admin.query(
      `INSERT INTO identity.organizations (id, kind, name, slug, status)
       VALUES ($1::uuid, 'hotel_group', 'VAY-2644 OTA number', 'vay-2644-ota-number', 'active')`,
      [ORGANIZATION],
    );
    await admin.query(
      `INSERT INTO hotel_catalog.properties (id, public_id, display_name)
       VALUES ($1::uuid, 'vay-2644-ota-number', 'OTA Number Hotel')`,
      [PROPERTY],
    );
    await admin.query(
      `INSERT INTO pms.channel_binding_claims
         (property_id, provider, external_property_id, claim_state, claim_source)
       VALUES ($1::uuid, 'channex', 'chx-vay-2644', 'active', 'repair')`,
      [PROPERTY],
    );
    await admin.query(
      `INSERT INTO pms.channel_connections
         (id, property_id, provider, connection_status, external_property_id, capabilities)
       VALUES ($1::uuid, $2::uuid, 'channex', 'connected', 'chx-vay-2644', ARRAY['message'])`,
      [CONNECTION, PROPERTY],
    );
    await admin.query(
      `INSERT INTO booking.guest_bookings
         (id, property_id, public_reference, source_system, source_booking_id, lifecycle_status,
          check_in, check_out, currency, booking_channel)
       VALUES ($1::uuid, $4::uuid, 'OTA-OWN', 'pms', 'ota-own', 'confirmed',
               '2026-12-20', '2026-12-23', 'EUR', 'booking_com'),
              ($2::uuid, $4::uuid, 'OTA-OTHER', 'pms', 'ota-other', 'confirmed',
               '2026-12-20', '2026-12-23', 'EUR', 'booking_com'),
              ($3::uuid, $4::uuid, 'OTA-NOCODE', 'pms', 'ota-nocode', 'confirmed',
               '2026-12-20', '2026-12-23', 'EUR', 'booking_com')`,
      [OWN, OTHER, NO_CODE, PROPERTY],
    );
    await admin.query(
      `INSERT INTO pms.channel_booking_mappings
         (property_id, connection_id, guest_booking_id, external_booking_id, channel,
          channel_room_index, sync_status, mapping_metadata)
       VALUES ($1::uuid, $2::uuid, $3::uuid, 'chx-own', 'channex', 0, 'active',
               '{"otaReservationCode":"5012345678"}'::jsonb),
              ($1::uuid, $2::uuid, $3::uuid, 'chx-own-old', 'channex', 0, 'superseded',
               '{"otaReservationCode":"5011111111"}'::jsonb),
              ($1::uuid, $2::uuid, $4::uuid, 'chx-other', 'channex', 0, 'active',
               '{"otaReservationCode":"5099999999"}'::jsonb),
              ($1::uuid, $2::uuid, $5::uuid, 'chx-nocode', 'channex', 0, 'active', '{}'::jsonb)`,
      [PROPERTY, CONNECTION, OWN, OTHER, NO_CODE],
    );
    await admin.query(
      `INSERT INTO pms.message_threads
         (id, property_id, guest_booking_id, source, source_thread_id, provider_channel,
          attention_state, delivery_channel, conversation_context_state, version)
       VALUES ($1::uuid, $3::uuid, $4::uuid, 'channex', 'chx-thread-own', 'booking.com',
               'needs_attention', 'ota', 'linked', 1),
              ($2::uuid, $3::uuid, $5::uuid, 'channex', 'chx-thread-nocode', 'booking.com',
               'needs_attention', 'ota', 'linked', 1),
              ($6::uuid, $3::uuid, NULL, 'channex', 'chx-thread-unlinked', 'booking.com',
               'needs_attention', 'ota', 'unlinked', 1)`,
      [OWN_THREAD, NO_CODE_THREAD, PROPERTY, OWN, NO_CODE, UNLINKED_THREAD],
    );
  }

  async function cleanup(): Promise<void> {
    const client = await admin.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL session_replication_role = replica");
      for (const statement of [
        "DELETE FROM pms.message_threads WHERE property_id = $1::uuid",
        "DELETE FROM pms.channel_booking_mappings WHERE property_id = $1::uuid",
        "DELETE FROM pms.channel_connections WHERE property_id = $1::uuid",
        "DELETE FROM pms.channel_binding_claims WHERE property_id = $1::uuid",
      ])
        await client.query(statement, [PROPERTY]);
      await client.query("DELETE FROM booking.guest_bookings WHERE id = ANY($1::uuid[])", [
        BOOKINGS,
      ]);
      await client.query("DELETE FROM hotel_catalog.properties WHERE id = $1::uuid", [PROPERTY]);
      await client.query("DELETE FROM identity.organizations WHERE id = $1::uuid", [ORGANIZATION]);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
});
