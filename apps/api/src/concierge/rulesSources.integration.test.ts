import { randomUUID } from "node:crypto";

import { buildBookingPublicContent } from "@vayada/domain-distribution/booking-publication";
import { PUBLIC_BOOKABILITY_FIXTURES } from "@vayada/domain-distribution/fixtures";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  createHotelSetupOrdinaryLoginFixture,
  type HotelSetupOrdinaryLoginFixture,
} from "../hotelSetupOrdinaryLogin.fixture.js";
import { createActiveBookingPublicationProfileRepository } from "../routes/activeBookingPublicationProfile.js";
import { createPgRulesSources } from "./rulesSources.js";

/** VAY-2544: what the rules-first replies read, as the ordinary API login. */
const url = process.env["TEST_DATABASE_URL"];

describe.skipIf(!url)("Concierge rules-first sources (VAY-2544)", () => {
  let admin: pg.Client;
  let fixture: HotelSetupOrdinaryLoginFixture;
  let pool: pg.Pool;
  let sources: ReturnType<typeof createPgRulesSources>;
  const properties: string[] = [];
  const userId = randomUUID();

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

  const address = (id: string) => `rules-test-${id}`;
  const addSlug = (id: string, status = "active") =>
    admin.query(
      `INSERT INTO hotel_catalog.property_slugs (property_id, slug, purpose, status)
       VALUES ($1::uuid, $2, 'canonical', $3)`,
      [id, address(id), status],
    );

  /** A live page as setup publishes it in production: no legacy bookability profile (VAY-2554). */
  async function publish(id: string, customDomainUrl: string | null) {
    await addSlug(id);
    const revision = randomUUID();
    await admin.query(
      `INSERT INTO distribution.public_booking_content_revisions
         (id, property_id, revision_number, readiness_contract_version, source_manifest,
          source_manifest_hash, readiness_hash, readiness_product, readiness_status,
          public_content, built_by_user_id)
       VALUES ($1::uuid, $2::uuid, 1, 'onboarding-product-readiness.v1', $3::jsonb, $4, $5,
               'booking', 'ready', $6::jsonb, $7::uuid)`,
      [
        revision,
        id,
        JSON.stringify({
          contractVersion: "onboarding-source-manifest.v1",
          propertyId: id,
          sources: [{ owner: "hotel_catalog", entityId: id, revision: "1" }],
        }),
        SOURCE_HASH,
        READINESS_HASH,
        JSON.stringify(publicContent(id, address(id), customDomainUrl)),
        userId,
      ],
    );
    await admin.query(
      `INSERT INTO distribution.active_public_booking_revision
         (property_id, content_revision_id, activated_by_user_id)
       VALUES ($1::uuid, $2::uuid, $3::uuid)`,
      [id, revision, userId],
    );
  }

  beforeAll(async () => {
    admin = new pg.Client({ connectionString: url });
    await admin.connect();
    fixture = await createHotelSetupOrdinaryLoginFixture(admin, url!);
    pool = new pg.Pool({ connectionString: fixture.connectionString, max: 2 });
    // The public site's lookup as production runs it (PUBLIC_HOTEL_PROFILE_SOURCE=active_publication).
    sources = createPgRulesSources(
      pool,
      createActiveBookingPublicationProfileRepository({
        connectionString: fixture.connectionString,
        pool,
      }),
    );
    await admin.query(
      "INSERT INTO identity.users (id, email, name, status) VALUES ($1, $2, 'Rules Test', 'active')",
      [userId, `rules-${userId}@example.test`],
    );
  });

  afterAll(async () => {
    await pool?.end();
    await fixture?.drop();
    if (properties.length) {
      await admin.query(
        "DELETE FROM distribution.active_public_booking_revision WHERE property_id = ANY($1::uuid[])",
        [properties],
      );
      // Append-only, so its rows go only with the guard off for this transaction.
      await admin.query("BEGIN");
      await admin.query("SET LOCAL session_replication_role = replica");
      await admin.query(
        "DELETE FROM distribution.public_booking_content_revisions WHERE property_id = ANY($1::uuid[])",
        [properties],
      );
      await admin.query("COMMIT");
      await admin.query(
        "DELETE FROM distribution.public_hotel_bookability_profiles WHERE property_id = ANY($1::uuid[])",
        [properties],
      );
      await admin.query("DELETE FROM hotel_catalog.properties WHERE id = ANY($1::uuid[])", [
        properties,
      ]);
    }
    await admin?.query("DELETE FROM identity.users WHERE id = $1", [userId]);
    await admin?.end();
  });

  it("finds the live page of a hotel published in setup, on its own domain first (VAY-2554)", async () => {
    const hotel = await property("Asia/Makassar");
    await publish(hotel, null);
    expect(await sources.bookingPage(hotel)).toBe(`https://${address(hotel)}.next-booking.example`);

    const domain = `book-${randomUUID()}.example`;
    const ownDomain = await property("Asia/Makassar");
    await publish(ownDomain, `https://${domain}`);
    // The site hides a page whose own domain isn't verified (any more).
    expect(await sources.bookingPage(ownDomain)).toBeNull();
    await admin.query(
      `INSERT INTO hotel_catalog.property_domains
         (property_id, hostname, verification_status, canonical_when_verified, verified_at)
       VALUES ($1::uuid, $2, 'verified', TRUE, now())`,
      [ownDomain, domain],
    );
    expect(await sources.bookingPage(ownDomain)).toBe(`https://${domain}`);

    // A changed address whose page isn't republished yet: live at the former one (VAY-2295).
    const moved = await property("Asia/Makassar");
    await publish(moved, null);
    await admin.query(
      `UPDATE hotel_catalog.property_slugs SET status = 'retired' WHERE property_id = $1::uuid`,
      [moved],
    );
    await admin.query(
      `WITH next AS (
         INSERT INTO hotel_catalog.property_slugs (property_id, slug, purpose, status)
         VALUES ($1::uuid, $2, 'canonical', 'active') RETURNING id)
       UPDATE hotel_catalog.property_slugs former
          SET purpose = 'redirect', status = 'redirected', redirects_to_id = next.id
         FROM next WHERE former.property_id = $1::uuid`,
      [moved, `moved-${moved}`],
    );
    expect(await sources.bookingPage(moved)).toBe(`https://${address(moved)}.next-booking.example`);

    // Not live: an address without a page, and a page taken offline.
    const unpublished = await property("Asia/Makassar");
    await addSlug(unpublished);
    expect(await sources.bookingPage(unpublished)).toBeNull();
    await admin.query(
      "DELETE FROM distribution.active_public_booking_revision WHERE property_id = $1",
      [hotel],
    );
    expect(await sources.bookingPage(hotel)).toBeNull();
  });

  it("reads the hotel's today in its time zone, a legacy booking page, and the guest's name", async () => {
    const day = (timeZone: string) =>
      new Intl.DateTimeFormat("en-CA", { timeZone }).format(new Date());

    // Today in the hotel's time zone; UTC without one or with one nobody knows.
    expect(await sources.today(await property("Pacific/Kiritimati"))).toBe(
      day("Pacific/Kiritimati"),
    );
    expect(await sources.today(await property(null))).toBe(day("UTC"));
    expect(await sources.today(await property("Mars/Olympus"))).toBe(day("UTC"));

    // A hotel that never published in setup: its page from before, while that is public.
    const hotel = await property("Asia/Makassar");
    await admin.query(
      `INSERT INTO hotel_catalog.property_slugs (property_id, slug, purpose, status)
       VALUES ($1::uuid, $2, 'canonical', 'active')`,
      [hotel, `vay-2544-${hotel}`],
    );
    expect(await sources.bookingPage(hotel)).toBeNull();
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
    expect(await sources.bookingPage(hotel)).toBe("https://rules-test.next-booking.example");
    await admin.query(
      "UPDATE distribution.public_hotel_bookability_profiles SET custom_domain_url = 'https://book.rules-test.example/' WHERE property_id = $1",
      [hotel],
    );
    expect(await sources.bookingPage(hotel)).toBe("https://book.rules-test.example");
    await admin.query(
      "UPDATE distribution.public_hotel_bookability_profiles SET expires_at = now() - interval '1 minute' WHERE property_id = $1",
      [hotel],
    );
    expect(await sources.bookingPage(hotel)).toBeNull();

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

const SOURCE_HASH = `sha256:${"1".repeat(64)}` as const;
const READINESS_HASH = `sha256:${"2".repeat(64)}` as const;

function publicContent(propertyId: string, slug: string, customDomainUrl: string | null) {
  // As setup publishes them: with its own domain, that domain is the page's booking address too.
  const profile = structuredClone(
    PUBLIC_BOOKABILITY_FIXTURES.find(
      ({ caseId }) => caseId === (customDomainUrl ? "custom_domain" : "bookable"),
    )!.profile,
  );
  const base = customDomainUrl ?? `https://${slug}.next-booking.example`;
  Object.assign(profile.hotel, {
    propertyId,
    slug,
    bookingBaseUrl: base,
    canonicalUrl: `${base}/en`,
    customDomainUrl,
  });
  const built = buildBookingPublicContent({
    sourceManifestHash: SOURCE_HASH,
    readinessHash: READINESS_HASH,
    profile,
    rooms: [
      {
        roomTypeId: "room-1",
        name: "Room",
        description: "A room.",
        category: null,
        occupancy: { maxGuests: 2, maxAdults: 2, maxChildren: 0 },
        beds: [{ type: "double", quantity: 1 }],
        bedrooms: 1,
        bathrooms: 1,
        bathroomType: "private",
        size: null,
        images: [{ url: "https://cdn.example/room.jpg" }],
        amenities: ["wifi"],
        rates: [
          {
            ratePlanId: "rate-1",
            currency: "EUR",
            baseNightlyAmount: "100.00",
            refundable: true,
            paymentTiming: "pay_at_property",
          },
        ],
      },
    ],
    calendar: {
      sourceRevision: "calendar-1",
      materializedRevision: "calendar-1",
      currentLocalDate: "2026-06-06",
      coverageFrom: "2026-06-06",
      coverageThrough: "2027-06-06",
      materializedThrough: "2027-06-06",
      expectedDayCount: 366,
      materializedDayCount: 366,
      gapCount: 0,
      roomTypeIds: ["room-1"],
      observedAt: profile.generatedAt,
    },
    finance: {
      defaultCurrency: "EUR",
      supportedCurrencies: ["EUR"],
      onlinePayment: true,
      payAtProperty: true,
      readyPaymentMethods: ["card", "pay_at_property"],
    },
  });
  if (!built) throw new Error("Expected valid Booking public content");
  return built.publicContent;
}
