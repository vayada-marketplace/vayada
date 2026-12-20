// VAY-2729 (migration 0590): the Airbnb listing a new hotel is set up from; one listing, one hotel.
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  createPgPropertyListingSourceRepository,
  type ListingSourceScope,
} from "./propertyListingSource.js";

const TEST_DATABASE_URL = process.env["TEST_DATABASE_URL"];
const USER = "72972972-0000-4000-8000-000000000001";
const ORG_A = "72972972-0000-4000-8000-000000000002";
const ORG_B = "72972972-0000-4000-8000-000000000003";
const PROPERTY_A = "72972972-0000-4000-8000-000000000004";
const PROPERTY_B = "72972972-0000-4000-8000-000000000005";
const STRANGER = "72972972-0000-4000-8000-000000000006";
const PROPERTIES = [PROPERTY_A, PROPERTY_B];
const ORGS = [ORG_A, ORG_B];

const scope = (
  propertyId = PROPERTY_A,
  organizationId = ORG_A,
  extra: Partial<ListingSourceScope> = {},
): ListingSourceScope => ({ organizationId, propertyId, actorUserId: USER, ...extra });

describe.skipIf(!TEST_DATABASE_URL)("PostgreSQL property listing source (VAY-2729)", () => {
  const admin = new pg.Client({ connectionString: TEST_DATABASE_URL });
  const pool = new pg.Pool({ connectionString: TEST_DATABASE_URL, max: 4 });
  const repository = createPgPropertyListingSourceRepository(pool);

  beforeAll(async () => {
    const name = new URL(TEST_DATABASE_URL!).pathname.replace(/^\//, "");
    if (!/(^|[_-])test([_-]|$)/i.test(name)) throw new Error(`Refusing database "${name}"`);
    await admin.connect();
  });

  beforeEach(async () => {
    await cleanup();
    await seed();
  });

  afterAll(async () => {
    await cleanup();
    await pool.end();
    await admin.end();
  });

  it("records a listing, replays it, and changes it only from the revision read", async () => {
    await expect(repository.read(scope())).resolves.toEqual({ revision: 0, listing: null });
    await expect(
      repository.change(scope(), { expectedRevision: 0, listingId: "111" }),
    ).resolves.toEqual({
      ok: true,
      revision: 1,
      replayed: false,
      listingId: "111",
      previousListingId: null,
    });
    // A retry of the same change gets it back.
    await expect(
      repository.change(scope(), { expectedRevision: 0, listingId: "111" }),
    ).resolves.toMatchObject({ ok: true, revision: 1, replayed: true });
    // Anything else from a revision read before is refused.
    await expect(
      repository.change(scope(), { expectedRevision: 0, listingId: "222" }),
    ).resolves.toEqual({ ok: false, code: "revision_conflict" });
    await expect(
      repository.change(scope(), { expectedRevision: 1, listingId: "222" }),
    ).resolves.toMatchObject({ ok: true, revision: 2, listingId: "222", previousListingId: "111" });
    await expect(repository.read(scope())).resolves.toEqual({
      revision: 2,
      listing: { provider: "airbnb", listingId: "222", url: "https://www.airbnb.com/rooms/222" },
    });
    // Undo's restore clears it; the listing is free again.
    await expect(
      repository.change(scope(), { expectedRevision: 2, listingId: null }),
    ).resolves.toMatchObject({ ok: true, revision: 3, listingId: null, previousListingId: "222" });
    await expect(repository.read(scope())).resolves.toEqual({ revision: 3, listing: null });
  });

  it("refuses a listing another account's hotel was set up from", async () => {
    await repository.change(scope(), { expectedRevision: 0, listingId: "111" });
    await expect(
      repository.change(scope(PROPERTY_B, ORG_B), { expectedRevision: 0, listingId: "111" }),
    ).resolves.toEqual({ ok: false, code: "listing_already_used" });
    await expect(repository.read(scope(PROPERTY_B, ORG_B))).resolves.toEqual({
      revision: 0,
      listing: null,
    });
    // Undo's restore can't put another hotel's listing on this one either.
    await expect(
      repository.change(scope(PROPERTY_B, ORG_B), { expectedRevision: 0, listingId: "111" }),
    ).resolves.toEqual({ ok: false, code: "listing_already_used" });
    // Once taken back, it may set up the other hotel.
    await repository.change(scope(), { expectedRevision: 1, listingId: null });
    await expect(
      repository.change(scope(PROPERTY_B, ORG_B), { expectedRevision: 0, listingId: "111" }),
    ).resolves.toMatchObject({ ok: true, listingId: "111" });
  });

  it("lets two hotels race for one listing and records it for one", async () => {
    const results = await Promise.all([
      repository.change(scope(), { expectedRevision: 0, listingId: "333" }),
      repository.change(scope(PROPERTY_B, ORG_B), { expectedRevision: 0, listingId: "333" }),
    ]);
    expect(results.filter((each) => each.ok)).toHaveLength(1);
    expect(results.filter((each) => !each.ok)).toEqual([
      { ok: false, code: "listing_already_used" },
    ]);
    const rows = await admin.query(
      `SELECT count(*)::int AS n FROM hotel_catalog.property_listing_sources WHERE listing_id = '333'`,
    );
    expect(rows.rows[0].n).toBe(1);
  });

  it("serves only the account's own property, and an AI request only where its limits allow", async () => {
    await expect(repository.read(scope(PROPERTY_A, ORG_B))).resolves.toBeNull();
    await expect(
      repository.change(scope(PROPERTY_A, ORG_B), { expectedRevision: 0, listingId: "111" }),
    ).resolves.toEqual({ ok: false, code: "property_not_found" });
    await expect(repository.read({ ...scope(), actorUserId: STRANGER })).resolves.toBeNull();
    for (const authorityNarrowing of [
      { access: "read", propertyIds: [PROPERTY_A] },
      { access: "change", propertyIds: [PROPERTY_B] },
    ] as const) {
      await expect(
        repository.change(scope(PROPERTY_A, ORG_A, { authorityNarrowing }), {
          expectedRevision: 0,
          listingId: "111",
        }),
      ).resolves.toEqual({ ok: false, code: "property_not_found" });
    }
    await expect(
      repository.change(
        scope(PROPERTY_A, ORG_A, {
          authorityNarrowing: { access: "change", propertyIds: [PROPERTY_A] },
        }),
        { expectedRevision: 0, listingId: "111" },
      ),
    ).resolves.toMatchObject({ ok: true, revision: 1 });
  });

  // VAY-2723: the AI connect page's "this is my own listing" tick.
  it("keeps who ticked the hotel's listing as their own, and when: the first tick", async () => {
    const first = await repository.confirmOwnListing(scope());
    expect(first).toEqual({ confirmedByUserId: USER, confirmedAt: expect.any(String) });
    await expect(repository.confirmOwnListing(scope())).resolves.toEqual(first);
    await expect(repository.confirmOwnListing(scope(PROPERTY_A, ORG_B))).resolves.toBeNull();
    await expect(
      repository.confirmOwnListing({ ...scope(PROPERTY_B, ORG_B), actorUserId: STRANGER }),
    ).resolves.toBeNull();
    const rows = await admin.query(
      `SELECT property_id::text AS "propertyId" FROM hotel_catalog.property_own_listing_confirmations
       WHERE property_id = ANY($1::uuid[])`,
      [PROPERTIES],
    );
    expect(rows.rows).toEqual([{ propertyId: PROPERTY_A }]);
  });

  async function seed() {
    await admin.query(
      `INSERT INTO identity.users (id, email, name, status) VALUES
         ($1::uuid, 'listing-source@example.test', 'Listing Owner', 'active'),
         ($2::uuid, 'listing-stranger@example.test', 'Stranger', 'active')`,
      [USER, STRANGER],
    );
    for (const [index, org] of ORGS.entries()) {
      const property = PROPERTIES[index]!;
      await admin.query(
        `INSERT INTO identity.organizations (id, kind, name, slug, status)
         VALUES ($1::uuid, 'hotel_group', $2, $3, 'active')`,
        [org, `Listing Group ${index}`, `listing-group-${index}`],
      );
      await admin.query(
        `INSERT INTO identity.organization_memberships (
           organization_id, user_id, status, role_key, access_origin, workos_role_slugs
         ) VALUES ($1::uuid, $2::uuid, 'active', 'hotel_owner', 'agency', ARRAY['hotel_owner'])`,
        [org, USER],
      );
      await admin.query(
        `INSERT INTO hotel_catalog.properties (id, public_id, display_name, default_locale, supported_locales)
         VALUES ($1::uuid, $2, $3, 'en', ARRAY['en'])`,
        [property, `listing-public-${index}`, `Listing Hotel ${index}`],
      );
      await admin.query(
        `INSERT INTO identity.organization_resource_links (
           organization_id, product, resource_type, resource_id, relationship, status
         ) VALUES ($1::uuid, 'hotel_catalog', 'property', $2, 'owner', 'active')`,
        [org, property],
      );
    }
  }

  async function cleanup() {
    await admin.query("BEGIN");
    try {
      await admin.query("SET LOCAL session_replication_role = replica");
      await admin.query(
        "DELETE FROM hotel_catalog.property_listing_sources WHERE property_id = ANY($1::uuid[])",
        [PROPERTIES],
      );
      await admin.query(
        "DELETE FROM hotel_catalog.property_own_listing_confirmations WHERE property_id = ANY($1::uuid[])",
        [PROPERTIES],
      );
      await admin.query(
        "DELETE FROM identity.organization_resource_links WHERE organization_id = ANY($1::uuid[])",
        [ORGS],
      );
      await admin.query(
        "DELETE FROM identity.organization_memberships WHERE organization_id = ANY($1::uuid[])",
        [ORGS],
      );
      await admin.query("DELETE FROM hotel_catalog.properties WHERE id = ANY($1::uuid[])", [
        PROPERTIES,
      ]);
      await admin.query("DELETE FROM identity.organizations WHERE id = ANY($1::uuid[])", [ORGS]);
      await admin.query("DELETE FROM identity.users WHERE id = ANY($1::uuid[])", [
        [USER, STRANGER],
      ]);
      await admin.query("COMMIT");
    } catch (error) {
      await admin.query("ROLLBACK");
      throw error;
    }
  }
});
