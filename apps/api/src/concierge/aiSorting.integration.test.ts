import { randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  createHotelSetupOrdinaryLoginFixture,
  type HotelSetupOrdinaryLoginFixture,
} from "../hotelSetupOrdinaryLogin.fixture.js";
import { createPgAiSortingSources } from "./aiSorting.js";

/** VAY-2695: whose AI budget pays for a sort, and the hotel's sorts today, as the ordinary API login. */
const url = process.env["TEST_DATABASE_URL"];

describe.skipIf(!url)("Concierge's AI sorting sources (VAY-2695)", () => {
  let admin: pg.Client;
  let fixture: HotelSetupOrdinaryLoginFixture;
  let pool: pg.Pool;
  let sources: ReturnType<typeof createPgAiSortingSources>;
  const properties: string[] = [];
  const accounts: string[] = [];

  async function property() {
    const id = randomUUID();
    properties.push(id);
    await admin.query(
      "INSERT INTO hotel_catalog.properties (id, public_id, display_name) VALUES ($1, $2, 'Sorting Test')",
      [id, `vay-2695-${id}`],
    );
    return id;
  }

  async function account(status = "active") {
    const id = randomUUID();
    accounts.push(id);
    await admin.query(
      `INSERT INTO identity.organizations (id, kind, name, slug, status)
       VALUES ($1::uuid, 'hotel_group', 'Sorting hotel', $1::text, $2)`,
      [id, status],
    );
    return id;
  }

  const link = (
    organizationId: string,
    propertyId: string,
    relationship = "owner",
    status = "active",
  ) =>
    admin.query(
      `INSERT INTO identity.organization_resource_links
         (organization_id, product, resource_type, resource_id, relationship, status)
       VALUES ($1::uuid, 'hotel_catalog', 'property', $2, $3, $4)`,
      [organizationId, propertyId, relationship, status],
    );

  async function sorted(
    organizationId: string,
    propertyId: string,
    reservedAt: string,
    overrides: { task?: string; surface?: string } = {},
  ) {
    await admin.query(
      `INSERT INTO platform.ai_usage_ledger
         (organization_id, property_id, surface, task, request_id, provider, region, model,
          price_table_version, budget_month, reserved_micro_usd, reserved_at, hold_until)
       VALUES ($1::uuid, $2::uuid, $3, $4, $5, 'bedrock', 'eu-west-1',
               'eu.anthropic.claude-haiku-4-5-20251001-v1:0', '2026-12-15',
               date_trunc('month', $6::timestamptz AT TIME ZONE 'UTC')::date, 1000,
               $6::timestamptz, $6::timestamptz + interval '20 seconds')`,
      [
        organizationId,
        propertyId,
        overrides.surface ?? "concierge",
        overrides.task ?? "concierge_understand",
        `concierge-sort:${randomUUID()}`,
        reservedAt,
      ],
    );
  }

  beforeAll(async () => {
    admin = new pg.Client({ connectionString: url });
    await admin.connect();
    fixture = await createHotelSetupOrdinaryLoginFixture(admin, url!);
    pool = new pg.Pool({ connectionString: fixture.connectionString, max: 2 });
    sources = createPgAiSortingSources(pool);
  });

  afterAll(async () => {
    await pool?.end();
    await fixture?.drop();
    if (accounts.length) {
      await admin.query(
        "DELETE FROM platform.ai_usage_ledger WHERE organization_id = ANY($1::uuid[])",
        [accounts],
      );
      await admin.query(
        "DELETE FROM identity.organization_resource_links WHERE organization_id = ANY($1::uuid[])",
        [accounts],
      );
      await admin.query("DELETE FROM identity.organizations WHERE id = ANY($1::uuid[])", [
        accounts,
      ]);
    }
    if (properties.length)
      await admin.query("DELETE FROM hotel_catalog.properties WHERE id = ANY($1::uuid[])", [
        properties,
      ]);
    await admin?.end();
  });

  it("finds the hotel's one active owner account, and none when that isn't clear", async () => {
    const hotel = await property();
    const owner = await account();
    await link(owner, hotel);
    // An operator or an archived owner doesn't pay.
    await link(await account(), hotel, "operator");
    await link(await account(), hotel, "owner", "archived");
    expect(await sources.accountOf(hotel)).toBe(owner);
    expect(await sources.accountOf(hotel.toUpperCase())).toBe(owner);

    // Two owners: unclear, so no AI.
    const shared = await property();
    await link(await account(), shared);
    await link(await account(), shared);
    expect(await sources.accountOf(shared)).toBeNull();

    // An owner account that isn't active, or none at all.
    const suspended = await property();
    await link(await account("suspended"), suspended);
    expect(await sources.accountOf(suspended)).toBeNull();
    expect(await sources.accountOf(await property())).toBeNull();
  });

  it("counts the hotel's sorts since the start of its UTC day, whatever became of them", async () => {
    const hotel = await property();
    const other = await property();
    const owner = await account();
    await link(owner, hotel);
    await sorted(owner, hotel, "2026-12-15T00:00:00Z");
    await sorted(owner, hotel, "2026-12-15T21:59:00Z");
    // Not today, not this hotel, not a sort.
    await sorted(owner, hotel, "2026-12-14T23:59:59Z");
    await sorted(owner, other, "2026-12-15T10:00:00Z");
    await sorted(owner, hotel, "2026-12-15T10:00:00Z", {
      task: "inbox_translate",
      surface: "inbox",
    });

    expect(await sources.sortsSince(owner, hotel, new Date("2026-12-15T00:00:00Z"))).toBe(2);
    expect(await sources.sortsSince(owner, other, new Date("2026-12-15T00:00:00Z"))).toBe(1);
    expect(await sources.sortsSince(owner, hotel, new Date("2026-12-16T00:00:00Z"))).toBe(0);
    // The first day of a month counts that month's calls only.
    await sorted(owner, hotel, "2027-01-01T08:00:00Z");
    expect(await sources.sortsSince(owner, hotel, new Date("2027-01-01T00:00:00Z"))).toBe(1);
  });
});
