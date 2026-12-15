import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { createChannexSelfServeReadinessReader } from "./channexSelfServeReadiness.js";
import type { PricingPublicationFreshness } from "./pricingPublicationFreshness.js";

const url = process.env.TEST_DATABASE_URL;
if (url && !new URL(url).pathname.endsWith("_test")) throw new Error("Test database required");

// 2026-12-11 20:00Z is 2026-12-12 in Bali (UTC+8): the window starts on the hotel's today.
const NOW = new Date("2026-12-11T20:00:00.000Z");

describe.skipIf(!url)("VAY-2656 self-serve ready check", () => {
  const db = new pg.Pool({ connectionString: url });
  const actor = randomUUID();
  const ready = randomUUID(),
    gaps = randomUUID(),
    unpublished = randomUUID(),
    placeholder = randomUUID(),
    retired = randomUUID(),
    connected = randomUUID(),
    retained = randomUUID(),
    imported = randomUUID(),
    provisioning = randomUUID(),
    reserved = randomUUID();
  const suite = randomUUID(),
    villa = randomUUID(),
    closed = randomUUID(),
    empty = randomUUID();

  const hotel = async (
    id: string,
    lifecycle = "active",
    timeZone: string | null = "Asia/Makassar",
    currency: string | null = "IDR",
  ) => {
    await db.query(
      `INSERT INTO hotel_catalog.properties(id,public_id,display_name,lifecycle_status)
       VALUES($1::uuid,$1::text,'Self-serve',$2)`,
      [id, lifecycle],
    );
    if (timeZone)
      await db.query(
        "INSERT INTO hotel_catalog.property_locations(property_id,timezone) VALUES($1::uuid,$2)",
        [id, timeZone],
      );
    if (currency)
      await db.query(
        "INSERT INTO pms.property_pricing_settings(property_id,currency) VALUES($1::uuid,$2)",
        [id, currency],
      );
  };
  // Room types made in the PMS (room facts, /setup) carry no currency of their own.
  const roomType = async (
    propertyId: string,
    name: string,
    units: number,
    options: { id?: string; currency?: string | null; sortOrder?: number; active?: boolean } = {},
  ) => {
    const id = options.id ?? randomUUID();
    await db.query(
      // An older room type names its currency together with a base rate (or neither).
      `INSERT INTO pms.room_types(id,property_id,name,currency,base_rate_amount,sort_order,active)
       VALUES($1,$2,$3,$4::text,CASE WHEN $4::text IS NULL THEN NULL ELSE 100 END,$5,$6)`,
      [
        id,
        propertyId,
        name,
        options.currency ?? null,
        options.sortOrder ?? 0,
        options.active ?? true,
      ],
    );
    for (let unit = 1; unit <= units; unit += 1)
      await db.query(
        `INSERT INTO pms.rooms(property_id,room_type_id,room_number,status)
         VALUES($1,$2,$3,'available')`,
        [propertyId, id, `${name} ${unit}`],
      );
    return id;
  };
  // A synthetic storage fixture of a published pricing revision (not a publication command).
  const publish = async (
    propertyId: string,
    roomTypeIds: string[],
    requestId = randomUUID(),
    children?: Children,
  ) => {
    const client = await db.connect();
    try {
      await client.query("BEGIN");
      await client.query("INSERT INTO pms.pricing_v2_heads(property_id) VALUES($1)", [propertyId]);
      await client.query(
        `INSERT INTO pms.pricing_v2_revisions(property_id,revision,room_count,currency,source_revisions,
           owner_references,request_id,request_hash,actor_user_id)
         VALUES($1,1,$2,'IDR','{}','{"finance":"fixture"}',$3,$4,$5)`,
        [propertyId, roomTypeIds.length, requestId, "a".repeat(64), actor],
      );
      for (const roomTypeId of roomTypeIds)
        await client.query(
          `INSERT INTO pms.pricing_v2_rooms(property_id,revision,room_type_id,currency,configuration)
           VALUES($1,1,$2,'IDR',$3)`,
          [propertyId, roomTypeId, JSON.stringify(publishedRoom(propertyId, roomTypeId, children))],
        );
      await client.query("UPDATE pms.pricing_v2_heads SET revision=1 WHERE property_id=$1", [
        propertyId,
      ]);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  };

  // Ports the reader shares with the set-up; their own tests cover them.
  const inventory = { getInventoryLaunchReadiness: vi.fn() };
  const freshness = vi.fn<(id: string) => Promise<PricingPublicationFreshness | null>>();
  const autoOpen = { find: vi.fn() };
  const reader = createChannexSelfServeReadinessReader({
    pool: db,
    inventory: inventory as never,
    freshness,
    autoOpen: autoOpen as never,
    excludedIds: [reserved],
    now: () => NOW,
  });
  const green = () => {
    inventory.getInventoryLaunchReadiness.mockResolvedValue({ ready: true, blockers: [] });
    freshness.mockImplementation(async (propertyId) => ({ propertyId, revision: 1, stale: [] }));
    autoOpen.find.mockResolvedValue({ enabled: true, mode: "rolling", rollingMonths: 12 });
  };

  beforeAll(async () => {
    await db.query("INSERT INTO identity.users(id,email,name) VALUES($1,$2,'Self-serve tester')", [
      actor,
      `vay2656-${actor}@example.test`,
    ]);
    await hotel(ready);
    await roomType(ready, "Garden Suite", 2, { id: suite, sortOrder: 1 });
    // An older room type naming the pricing currency is fine too.
    await roomType(ready, "Pool Villa", 3, { id: villa, sortOrder: 2, currency: "IDR" });
    // An active room type with no sellable room, and a closed one: left out of Channex.
    await roomType(ready, "Loft", 0, { id: empty, sortOrder: 3 });
    await roomType(ready, "Old Wing", 1, { id: closed, sortOrder: 4 });
    await db.query(
      `INSERT INTO pms.room_type_closures(property_id,room_type_id,command_id,request_fingerprint,
         expected_room_facts_revision,expected_room_units_revision,previous_calendar_revision,
         closed_calendar_revision,cutoff_date,accepted_at,actor_user_id)
       VALUES($1,$2,gen_random_uuid(),repeat('a',64),1,1,1,2,'2026-09-12',now(),$3)`,
      [ready, closed, actor],
    );
    await publish(ready, [suite, villa]);

    await hotel(gaps);
    await publish(gaps, [await roomType(gaps, "Suite", 1)]);
    await roomType(gaps, "Bungalow", 1);
    await hotel(unpublished);
    await roomType(unpublished, "Suite", 1);
    await hotel(placeholder);
    await publish(
      placeholder,
      [await roomType(placeholder, "Suite", 1)],
      `first-run:v1:pricing_placeholder_publish:${placeholder}`,
    );
    // A room deactivated after the prices were published: offer creation would refuse it.
    await hotel(retired);
    await publish(retired, [
      await roomType(retired, "Suite", 1),
      await roomType(retired, "Closed Suite", 1, { active: false }),
    ]);

    for (const id of [connected, retained, imported, reserved]) await hotel(id);
    await hotel(provisioning, "provisioning");
    await db.query(
      `INSERT INTO pms.channel_binding_claims(property_id,provider,external_property_id,claim_state,claim_source)
       VALUES($1,'channex',$2,'active','handover'),($3,'channex',$4,'historical','migration')`,
      [connected, randomUUID(), retained, randomUUID()],
    );
    await db.query(
      `INSERT INTO hotel_catalog.property_source_links(property_id,source_system,source_table,source_id,relationship)
       VALUES($1::uuid,'pms','hotels',$1::text,'canonical_input')`,
      [imported],
    );
  });
  afterAll(async () => {
    await db.end();
  });

  it("is ready when every check is green, and leaves rooms without a sellable unit out", async () => {
    green();
    expect(await reader.read(ready)).toEqual({
      refusal: null,
      checks: {
        rooms: { ok: true, roomTypes: 2, rooms: 5, withoutRooms: ["Loft", "Old Wing"] },
        prices: { ok: true, gaps: [], withoutPrice: [], unsupported: [], unsupportedRooms: [] },
        calendar: { ok: true, through: "2027-12-12", problem: null },
        timeZoneAndCurrency: {
          ok: true,
          timeZone: "Asia/Makassar",
          currency: "IDR",
          problem: null,
        },
      },
      ready: true,
    });
    // The full sync's window: the hotel's today and the next 365 nights.
    expect(inventory.getInventoryLaunchReadiness).toHaveBeenCalledWith({
      propertyId: ready,
      requiredCoverage: { from: "2026-12-12", through: "2027-12-12" },
    });
  });

  it("names the rooms without a price, and why the published prices can't go to Channex", async () => {
    green();
    const prices = async (id: string) => (await reader.read(id))?.checks.prices;
    expect(await prices(gaps)).toEqual({
      ok: false,
      gaps: [],
      withoutPrice: ["Bungalow"],
      unsupported: [],
      unsupportedRooms: [],
    });
    expect(await prices(unpublished)).toEqual({
      ok: false,
      gaps: ["not_published"],
      withoutPrice: ["Suite"],
      unsupported: [],
      unsupportedRooms: [],
    });
    expect(await prices(placeholder)).toMatchObject({ ok: false, gaps: ["placeholder"] });
    expect(await prices(retired)).toMatchObject({ ok: false, gaps: ["rooms_changed"] });
    // An offer Channex can't take would never get its rate: what to change, per room.
    const refused = async (children: Children, active = true) => {
      const id = randomUUID();
      await hotel(id);
      const suite = await roomType(id, "Family Suite", 1, { active });
      await publish(id, [suite], randomUUID(), children);
      const { unsupported, unsupportedRooms } = (await prices(id))!;
      return { suite, unsupported, unsupportedRooms };
    };
    for (const [children, reasons] of [
      [{ nightly: "10000000" }, ["priced_children"]],
      // The pilot hotel's case: free children, but adults from 12.
      [{ adultFromAge: 12 }, ["adult_age_under_18"]],
      // Only its second offer is refused.
      [{ breakfast: "5000000" }, ["priced_child_meals"]],
      [
        { adultFromAge: 12, nightly: "10000000", breakfast: "5000000" },
        ["adult_age_under_18", "priced_children", "priced_child_meals"],
      ],
    ] as const) {
      const { suite, ...found } = await refused(children);
      expect(found).toEqual({
        unsupported: ["Family Suite"],
        unsupportedRooms: [{ roomTypeId: suite, name: "Family Suite", reasons }],
      });
    }
    expect(await refused({ breakfast: "0" })).toMatchObject({ unsupportedRooms: [] });
    // VAY-2698: switched off in the PMS, that offer gets no rate, so it can't block the set-up.
    expect(await refused({ breakfast: "5000000", breakfastOff: true })).toMatchObject({
      unsupported: [],
      unsupportedRooms: [],
    });
    // A removed room has no prices to change: "save your prices again" (`rooms_changed`) is the advice.
    expect(await refused({ adultFromAge: 12 }, false)).toMatchObject({
      unsupported: [],
      unsupportedRooms: [],
    });
    // Moved sources, and a publication that can't be read just now, are never current.
    freshness.mockResolvedValue({ propertyId: ready, revision: 1, stale: ["room", "finance"] });
    expect(await prices(ready)).toMatchObject({
      ok: false,
      gaps: ["rooms_changed", "payments_changed"],
    });
    for (const unreadable of [{ propertyId: ready, error: "lock_timeout" as const }, null]) {
      freshness.mockResolvedValue(unreadable);
      expect(await prices(ready)).toMatchObject({ ok: false, gaps: ["unavailable"] });
    }
  });

  it("needs the calendar open for 365 nights and auto-open rolling", async () => {
    green();
    inventory.getInventoryLaunchReadiness.mockResolvedValue({
      ready: false,
      blockers: ["coverage_gap"],
    });
    expect((await reader.read(ready))?.checks.calendar.problem).toBe("not_open");
    inventory.getInventoryLaunchReadiness.mockResolvedValue(null);
    expect((await reader.read(ready))?.checks.calendar.problem).toBe("unavailable");
    green();
    autoOpen.find.mockResolvedValue({ enabled: true, mode: "fixed", rollingMonths: null });
    expect((await reader.read(ready))?.checks.calendar).toMatchObject({
      ok: false,
      problem: "auto_open_off",
    });
    autoOpen.find.mockResolvedValue({ enabled: false, mode: "rolling", rollingMonths: 12 });
    expect((await reader.read(ready))?.ready).toBe(false);
  });

  it("needs a pricing currency and a time zone", async () => {
    green();
    const noCurrency = randomUUID();
    await hotel(noCurrency, "active", "Asia/Makassar", null);
    expect((await reader.read(noCurrency))?.checks.timeZoneAndCurrency.problem).toBe(
      "currency_missing",
    );
    const noZone = randomUUID();
    await hotel(noZone, "active", null);
    const result = await reader.read(noZone);
    expect(result?.checks.timeZoneAndCurrency.problem).toBe("time_zone_missing");
    // Without a time zone there is no hotel today, so the calendar can't be checked either.
    expect(result?.checks.calendar).toEqual({ ok: false, through: null, problem: "unavailable" });
  });

  it("refuses hotels that stay with vayada's handover, and reads nothing for a missing one", async () => {
    green();
    const refusal = async (id: string) => (await reader.read(id))?.refusal;
    expect(await refusal(connected)).toBe("channex_connected");
    expect(await refusal(retained)).toBe("channex_binding_retained");
    expect(await refusal(imported)).toBe("imported_hotel");
    expect(await refusal(reserved)).toBe("reserved_test_property");
    expect(await refusal(provisioning)).toBe("hotel_not_active");
    // A Channex enable still queued (Booking Admin's Airbnb import) would race the set-up's own.
    const pending = randomUUID();
    await hotel(pending);
    await db.query(
      `INSERT INTO platform.jobs(id,job_key,queue_name,job_type,tenant_scope,property_id,resource_product,
         resource_type,resource_id,payload)
       VALUES(gen_random_uuid(),$2,'pms.channex.management','channex.enable','property',$1::uuid,'pms',
         'channex_connection',$1::text,'{"operationType":"enable"}')`,
      [pending, `vay2656-enable-${pending}`],
    );
    try {
      expect(await refusal(pending)).toBe("channex_enable_pending");
    } finally {
      await db.query(
        "UPDATE platform.jobs SET status='canceled',finished_at=now() WHERE property_id=$1",
        [pending],
      );
    }
    expect((await reader.read(connected))?.ready).toBe(false);
    expect(await reader.read(randomUUID())).toBeNull();
  });
});

/** A room that takes a child: the age adults start at, the child's price per night, and on a second offer
 * the child's breakfast; `breakfastOff`: that offer is switched off in the PMS (VAY-2698). */
type Children = Readonly<{
  adultFromAge?: number;
  nightly?: string;
  breakfast?: string;
  breakfastOff?: boolean;
}>;

function publishedRoom(propertyId: string, roomTypeId: string, children?: Children) {
  const adultFromAge = children?.adultFromAge ?? 18;
  const room = {
    version: "pricing.v2",
    propertyId,
    roomTypeId,
    revision: 1,
    currency: "IDR",
    capacity: { total: 3, adults: 2, children: children ? 1 : 0 },
    children: {
      adultFromAge,
      bands: [
        {
          fromAge: 0,
          throughAge: adultFromAge - 1,
          nightlyMinor: children?.nightly ?? "0",
          countsTowardCapacity: true,
        },
      ],
    },
    offers: [
      {
        id: "flex",
        termsRevision: "terms-test",
        meal: { kind: "room_only", charge: { kind: "room", amountMinor: "0" } },
        price: {
          kind: "independent",
          calendar: {
            base: { mode: "flat", amountMinor: "50000000" },
            months: [],
            seasons: [],
            weekdays: [],
            dates: [],
          },
        },
        restrictions: {
          kind: "own",
          rules: {
            minArrivalNights: 1,
            maxStayNights: null,
            closedToArrival: false,
            closedToDeparture: false,
            stopSell: false,
          },
          seasons: [],
          dates: [],
        },
      },
    ],
  };
  if (!children?.breakfast) return room;
  const meal = {
    kind: "breakfast",
    charge: {
      kind: "person",
      adultMinor: "10000000",
      childBandAmountsMinor: [children.breakfast],
    },
  };
  const sale = children.breakfastOff ? { sale: "not_sold" } : {};
  return { ...room, offers: [...room.offers, { ...room.offers[0]!, id: "bb", meal, ...sale }] };
}
