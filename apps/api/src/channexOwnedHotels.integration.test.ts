import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CHANNEX_OWNED_HOTELS_SQL, createChannexOwnedHotels } from "./channexOwnedHotels.js";

const URL = process.env["TEST_DATABASE_URL"];
if (URL && !/(^|[_-])(test|verify)([_-]|$)/i.test(new globalThis.URL(URL).pathname))
  throw new Error("Refusing non-test database");

// One hotel per case: handover, self-serve (degraded), enable (Airbnb import), a released claim,
// a disconnected binding, a reserved external id, and a claim on another binding.
const hotels = {
  handover: [
    "26540000-0000-4000-8000-000000000001",
    "chx-2654-handover",
    "handover",
    "active",
    "connected",
  ],
  selfServe: [
    "26540000-0000-4000-8000-000000000002",
    "chx-2654-self",
    "self_serve",
    "active",
    "degraded",
  ],
  enable: [
    "26540000-0000-4000-8000-000000000003",
    "chx-2654-enable",
    "enable",
    "active",
    "connected",
  ],
  released: [
    "26540000-0000-4000-8000-000000000004",
    "chx-2654-released",
    "handover",
    "released",
    "connected",
  ],
  disconnected: [
    "26540000-0000-4000-8000-000000000005",
    "chx-2654-off",
    "self_serve",
    "active",
    "disconnected",
  ],
  reserved: [
    "26540000-0000-4000-8000-000000000006",
    "chx-2654-reserved",
    "self_serve",
    "active",
    "connected",
  ],
  // The claim names another Channex property than the connection does.
  otherBinding: [
    "26540000-0000-4000-8000-000000000007",
    "chx-2654-claimed",
    "handover",
    "active",
    "connected",
  ],
} as const;
const ids = Object.values(hotels).map(([id]) => id);

describe.skipIf(!URL)("Channex owned hotels from claims (VAY-2654, PostgreSQL)", () => {
  const db = new pg.Pool({ connectionString: URL ?? "postgresql://disabled", max: 2 });

  beforeAll(async () => {
    await cleanup();
    const client = await db.connect();
    try {
      await client.query("BEGIN");
      // Fixtures only: the binding triggers would refuse a released or disconnected row this way.
      await client.query("SET LOCAL session_replication_role = replica");
      for (const [name, [id, external, source, state, status]] of Object.entries(hotels)) {
        await client.query(
          "INSERT INTO hotel_catalog.properties(id,public_id,display_name) VALUES($1,$2,$3)",
          [id, `vay-2654-${name.toLowerCase()}`, `VAY-2654 ${name}`],
        );
        await client.query(
          `INSERT INTO pms.channel_binding_claims(property_id,provider,external_property_id,claim_state,claim_source)
           VALUES($1,'channex',$2,$3,$4)`,
          [id, external, state, source],
        );
        await client.query(
          `INSERT INTO pms.channel_connections(property_id,provider,connection_status,external_property_id)
           VALUES($1,'channex',$2,$3)`,
          [id, status, name === "otherBinding" ? "chx-2654-connected" : external],
        );
      }
      await client.query("COMMIT");
    } finally {
      client.release();
    }
  });
  afterAll(async () => {
    await cleanup();
    await db.end();
  });

  it("owns only active self-serve and handover claims on a live binding, never enable or reserved ids", async () => {
    const rows = (
      await db.query<{ id: string }>(CHANNEX_OWNED_HOTELS_SQL, [
        ["handover", "self_serve"],
        ["chx-2654-reserved"],
      ])
    ).rows.map((row) => row.id);
    const mine = rows.filter((id) => ids.includes(id as (typeof ids)[number]));
    expect(mine).toEqual([hotels.handover[0], hotels.selfServe[0]]);
  });

  it("adds them to the list in claims mode", async () => {
    const owned = createChannexOwnedHotels({
      mode: "claims",
      list: ["29f39aae-0000-4000-8000-000000000001"],
      excludedIds: ["chx-2654-reserved"],
      connectionString: URL!,
      refreshMs: 3_600_000,
    });
    try {
      await owned.refresh();
      expect(owned.ids()).toEqual(
        expect.arrayContaining([
          "29f39aae-0000-4000-8000-000000000001",
          hotels.handover[0],
          hotels.selfServe[0],
        ]),
      );
      for (const excluded of [
        hotels.enable,
        hotels.released,
        hotels.disconnected,
        hotels.reserved,
        hotels.otherBinding,
      ])
        expect(owned.ids()).not.toContain(excluded[0]);
    } finally {
      await owned.close();
    }
  });

  async function cleanup() {
    const client = await db.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL session_replication_role = replica");
      await client.query(
        "DELETE FROM pms.channel_connections WHERE property_id = ANY($1::uuid[])",
        [ids],
      );
      await client.query(
        "DELETE FROM pms.channel_binding_claims WHERE property_id = ANY($1::uuid[])",
        [ids],
      );
      await client.query("DELETE FROM hotel_catalog.properties WHERE id = ANY($1::uuid[])", [ids]);
      await client.query("COMMIT");
    } finally {
      client.release();
    }
  }
});
