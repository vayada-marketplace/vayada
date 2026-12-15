import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";

import {
  lockSelfServeChannel,
  replaceSelfServeChannelRooms,
  replaceSelfServeMatches,
  type SelfServeStoredMatch,
} from "./channexSelfServeChannels.js";
import { readSelfServePriceExample } from "./channexSelfServePriceExample.js";

const url = process.env.TEST_DATABASE_URL;
if (url && !new URL(url).pathname.endsWith("_test")) throw new Error("Test database required");

// 20:00 UTC on 1 March is already 2 March in Makassar (UTC+8), the hotel's time zone.
const now = new Date("2027-03-01T20:00:00.000Z");

// Screen 5's price example and the lowest price, from the hotel's published prices (VAY-2657).
describe.skipIf(!url)("VAY-2657 self-serve price example", () => {
  const db = new pg.Pool({ connectionString: url });
  afterAll(() => db.end());

  type Offer = Readonly<{
    id: string;
    amountsMinor: readonly string[];
    /** One night with its own price. */
    cheap?: Readonly<{ date: string; amountsMinor: readonly string[] }>;
    stopSellOn?: string;
    /** No price on any night. */
    unpriced?: true;
  }>;

  /**
   * A hotel with two rooms priced by guests, each offer with an active Channex rate. Booking.com is
   * connected with "Villa" first and "Deluxe" second, as the channel orders them.
   */
  const hotel = async (offers: Readonly<{ deluxe: readonly Offer[]; villa: readonly Offer[] }>) => {
    const id = randomUUID();
    const user = randomUUID();
    const rooms = { deluxe: randomUUID(), villa: randomUUID() };
    const external = randomUUID();
    const targets: Record<string, string> = {};
    const rules = {
      minArrivalNights: 1,
      maxStayNights: null,
      closedToArrival: false,
      closedToDeparture: false,
      stopSell: false,
    };
    const client = await db.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        "INSERT INTO identity.users (id, email, name, status) VALUES ($1::uuid, $2, 'VAY-2657', 'active')",
        [user, `${user}@example.com`],
      );
      await client.query(
        `INSERT INTO hotel_catalog.properties(id,public_id,display_name,lifecycle_status)
         VALUES($1::uuid,$1::text,'Self-serve price','active')`,
        [id],
      );
      await client.query(
        "INSERT INTO hotel_catalog.property_locations(property_id,timezone) VALUES($1::uuid,'Asia/Makassar')",
        [id],
      );
      for (const [key, name] of [
        ["deluxe", "Deluxe Room"],
        ["villa", "Garden Villa"],
      ] as const)
        await client.query("INSERT INTO pms.room_types(id,property_id,name) VALUES($1,$2,$3)", [
          rooms[key],
          id,
          name,
        ]);
      await client.query(
        `INSERT INTO pms.channel_binding_claims(property_id,provider,external_property_id,claim_state,claim_source)
         VALUES($1,'channex',$2,'active','enable')`,
        [id, external],
      );
      const connection = (
        await client.query<{ id: string }>(
          `INSERT INTO pms.channel_connections(property_id,provider,connection_status,external_property_id)
           VALUES($1,'channex','connected',$2) RETURNING id::text`,
          [id, external],
        )
      ).rows[0]!.id;
      await client.query("INSERT INTO pms.pricing_v2_heads(property_id) VALUES($1)", [id]);
      await client.query(
        `INSERT INTO pms.pricing_v2_revisions(property_id,revision,room_count,currency,source_revisions,
           owner_references,request_id,request_hash,actor_user_id)
         VALUES($1,1,2,'IDR','{"room":"fixture"}','{"finance":"fixture"}',$2,$3,$4)`,
        [id, randomUUID(), "a".repeat(64), user],
      );
      for (const key of ["deluxe", "villa"] as const) {
        const room = rooms[key];
        const adults = offers[key][0]!.amountsMinor.length;
        const termsOf = new Map(offers[key].map((offer) => [offer.id, randomUUID() as string]));
        await client.query(
          `INSERT INTO pms.pricing_v2_rooms(property_id,revision,room_type_id,currency,configuration)
           VALUES($1,1,$2,'IDR',$3)`,
          [
            id,
            room,
            JSON.stringify({
              version: "pricing.v2",
              propertyId: id,
              roomTypeId: room,
              revision: 1,
              currency: "IDR",
              capacity: { total: adults, adults, children: 0 },
              children: {
                adultFromAge: 18,
                bands: [
                  { fromAge: 0, throughAge: 17, nightlyMinor: "0", countsTowardCapacity: true },
                ],
              },
              offers: offers[key].map((offer) => ({
                id: offer.id,
                termsRevision: termsOf.get(offer.id),
                meal: { kind: "room_only", charge: { kind: "room", amountMinor: "0" } },
                price: {
                  kind: "independent",
                  calendar: {
                    base: offer.unpriced
                      ? null
                      : { mode: "occupancy", amountsMinor: offer.amountsMinor },
                    months: [],
                    seasons: [],
                    weekdays: [],
                    dates: offer.cheap
                      ? [
                          {
                            date: offer.cheap.date,
                            price: { mode: "occupancy", amountsMinor: offer.cheap.amountsMinor },
                          },
                        ]
                      : [],
                  },
                },
                restrictions: {
                  kind: "own",
                  rules,
                  seasons: [],
                  dates: offer.stopSellOn
                    ? [{ date: offer.stopSellOn, rules: { ...rules, stopSell: true } }]
                    : [],
                },
              })),
            }),
          ],
        );
        for (const offer of offers[key]) {
          const revision = termsOf.get(offer.id)!;
          await client.query(
            `INSERT INTO booking.pricing_v2_offer_terms
               (property_id,room_type_id,offer_id,revision,terms,request_id,request_hash,actor_user_id)
             VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
            [
              id,
              room,
              offer.id,
              revision,
              JSON.stringify({
                roomTypeId: room,
                offerId: offer.id,
                revision,
                cancellation: { kind: "non_refundable" },
                payment: { kind: "full" },
              }),
              randomUUID(),
              "0".repeat(64),
              user,
            ],
          );
          await client.query(
            `INSERT INTO booking.pricing_v2_offer_term_heads(property_id,room_type_id,offer_id,revision)
             VALUES($1,$2,$3,$4)`,
            [id, room, offer.id, revision],
          );
          const target = (
            await client.query<{ id: string }>(
              `INSERT INTO pms.channex_offer_targets(property_id,connection_id,room_type_id,offer_id)
               VALUES($1,$2,$3,$4) RETURNING id::text`,
              [id, connection, room, offer.id],
            )
          ).rows[0]!.id;
          const intent = (
            await client.query<{ id: string }>(
              `INSERT INTO pms.channex_offer_target_intents(target_id,operation_key,proposal)
               VALUES($1,$2,$3) RETURNING id::text`,
              [target, `vay2657-${offer.id}`, JSON.stringify({ offerId: offer.id })],
            )
          ).rows[0]!.id;
          await client.query(
            `INSERT INTO pms.channex_offer_target_versions(target_id,version,intent_id,binding_generation,
               external_property_id,external_room_type_id,external_rate_plan_id,configuration,readback_evidence)
             SELECT $1,1,$2,binding_generation,external_property_id,$3,$4,$5,'{"verified":true}'
             FROM pms.channel_connections WHERE id=$6`,
            [
              target,
              intent,
              `cx-room-${room}`,
              `cx-rate-${offer.id}`,
              JSON.stringify({
                meal_type: "room_only",
                options: Array.from({ length: adults }, (_, index) => ({
                  occupancy: index + 1,
                  is_primary: index + 1 === adults,
                })),
              }),
              connection,
            ],
          );
          await client.query("UPDATE pms.channex_offer_targets SET active_version=1 WHERE id=$1", [
            target,
          ]);
          targets[offer.id] = target;
        }
      }
      await client.query("UPDATE pms.pricing_v2_heads SET revision=1 WHERE property_id=$1", [id]);
      await client.query(
        `INSERT INTO pms.channex_self_serve_setups(property_id, step, status, started_by, enable_job_id)
         VALUES ($1, 'create_property', 'running', $2, $3)`,
        [id, user, randomUUID()],
      );
      await client.query(
        `INSERT INTO pms.channex_self_serve_channels
           (property_id, ota, phase, ota_property_id, ota_property_name, channex_channel_id,
            rooms_read_at, connected_by)
         VALUES ($1, 'booking_com', 'matching', $2, 'Hotel Sunbird', $3, now(), $4)`,
        [id, String(Math.floor(Math.random() * 1e9)), randomUUID(), user],
      );
      await lockSelfServeChannel(client, id, "booking_com");
      const rate = (externalRateId: string) => ({
        externalRateId,
        name: externalRateId,
        mealPlan: null,
        refundable: null,
      });
      await replaceSelfServeChannelRooms(client, id, "booking_com", [
        { externalRoomId: "r2", name: "Villa", maxGuests: 4, rates: [rate("v1"), rate("v2")] },
        { externalRoomId: "r1", name: "Deluxe", maxGuests: 2, rates: [rate("d1")] },
      ]);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
    const save = async (
      rooms_: Readonly<Record<"r1" | "r2", Readonly<Record<string, string | null>> | null>>,
      markupPercent = "15",
    ) => {
      const matches: SelfServeStoredMatch[] = (["r1", "r2"] as const).map((externalRoomId) => ({
        externalRoomId,
        roomTypeId: rooms_[externalRoomId]
          ? externalRoomId === "r1"
            ? rooms.deluxe
            : rooms.villa
          : null,
        confirmedGuests: null,
        rates: Object.entries(rooms_[externalRoomId] ?? {}).map(([externalRateId, offerId]) => ({
          externalRateId,
          offerId: offerId && targets[offerId]!,
          confirmedMeal: null,
        })),
      }));
      const saver = await db.connect();
      try {
        await saver.query("BEGIN");
        await lockSelfServeChannel(saver, id, "booking_com");
        await replaceSelfServeMatches(saver, {
          propertyId: id,
          ota: "booking_com",
          markupPercent,
          savedBy: user,
          matches,
        });
        await saver.query("COMMIT");
      } finally {
        saver.release();
      }
    };
    /** Free rooms per night, from 2 March (the hotel's today) on. */
    const nights = async (room: keyof typeof rooms, from: string, free: readonly number[]) => {
      for (const [index, count] of free.entries())
        await db.query(
          `INSERT INTO pms.inventory_days(property_id,room_type_id,stay_date,total_count,available_count)
           VALUES($1,$2,$3::date + $4::int,2,$5)`,
          [id, rooms[room], from, index, count],
        );
    };
    return {
      id,
      targets,
      save,
      nights,
      read: () => readSelfServePriceExample(db, { propertyId: id, ota: "booking_com", now }),
    };
  };

  const villa: Offer = {
    id: "villa",
    amountsMinor: ["250000000", "260000000", "270000000"],
    stopSellOn: "2027-03-04",
  };
  const flex: Offer = {
    id: "flex",
    amountsMinor: ["150000000", "160000000"],
    cheap: { date: "2027-05-01", amountsMinor: ["5000000", "6000000"] },
  };

  it("shows the first matched room's first bookable night, and the lowest price that would go out", async () => {
    const made = await hotel({ deluxe: [flex], villa: [villa] });
    await made.save({ r1: { d1: "flex" }, r2: { v1: "villa", v2: null } });
    // Villa: today free, tomorrow full, 4 March closed for sale, 5 March free.
    await made.nights("villa", "2027-03-02", [2, 0, 2, 1]);
    await made.nights("deluxe", "2027-03-02", [2, 2, 2, 2]);
    expect(await made.read()).toEqual({
      example: {
        roomTypeName: "Garden Villa",
        date: "2027-03-05",
        currency: "IDR",
        adults: 2,
        price: "2600000",
        channelPrice: "2990000",
        channelPriceExact: true,
        markupPercent: "15",
      },
      lowest: {
        price: "57500",
        currency: "IDR",
        date: "2027-05-01",
        roomTypeName: "Deluxe Room",
        adults: 1,
      },
      skipped: [],
    });
  });

  it("leaves out rooms that aren't sold and rates on no offer", async () => {
    const made = await hotel({ deluxe: [flex], villa: [villa] });
    await made.save({ r1: { d1: "flex" }, r2: null }, "12.5");
    await made.nights("villa", "2027-03-02", [2, 2]);
    await made.nights("deluxe", "2027-03-02", [2, 2]);
    expect((await made.read()).example).toMatchObject({
      roomTypeName: "Deluxe Room",
      date: "2027-03-03",
      price: "1600000",
      channelPrice: "1800000",
      markupPercent: "12.5",
    });
    await made.save({ r1: null, r2: { v1: null, v2: null } });
    expect(await made.read()).toEqual({ example: null, lowest: null, skipped: [] });
  });

  it("has no example without a free room, but still the lowest price", async () => {
    const made = await hotel({ deluxe: [flex], villa: [villa] });
    await made.save({ r1: { d1: "flex" }, r2: { v1: "villa", v2: null } });
    expect(await made.read()).toMatchObject({ example: null, lowest: { price: "57500" } });
  });

  it("names an offer whose prices can't be worked out, and goes on with the others", async () => {
    const made = await hotel({ deluxe: [flex], villa: [villa] });
    await made.save({ r1: { d1: "flex" }, r2: { v1: "villa", v2: null } });
    await made.nights("villa", "2027-03-02", [2, 2]);
    await made.nights("deluxe", "2027-03-02", [2, 2]);
    // The villa's terms were saved again, and its prices aren't published with them yet.
    const revision = randomUUID();
    await db.query(
      `INSERT INTO booking.pricing_v2_offer_terms
         (property_id,room_type_id,offer_id,revision,terms,request_id,request_hash,actor_user_id)
       SELECT property_id,room_type_id,offer_id,$2::uuid,jsonb_set(terms,'{revision}',to_jsonb($2::text)),
         gen_random_uuid(),request_hash,actor_user_id
       FROM booking.pricing_v2_offer_terms WHERE property_id=$1 AND offer_id='villa'`,
      [made.id, revision],
    );
    await db.query(
      "UPDATE booking.pricing_v2_offer_term_heads SET revision=$2 WHERE property_id=$1 AND offer_id='villa'",
      [made.id, revision],
    );
    expect(await made.read()).toMatchObject({
      example: { roomTypeName: "Deluxe Room" },
      skipped: [
        { offerTargetId: made.targets.villa, roomTypeName: "Garden Villa", reason: "stale" },
      ],
    });
  });

  it("names an offer without a single priced night", async () => {
    const made = await hotel({ deluxe: [flex], villa: [{ ...villa, unpriced: true }] });
    await made.save({ r1: { d1: "flex" }, r2: { v1: "villa", v2: null } });
    expect((await made.read()).skipped).toEqual([
      {
        offerTargetId: made.targets.villa,
        roomTypeName: "Garden Villa",
        reason: "no_priced_night",
      },
    ]);
  });

  it("has no answer for a hotel without a channel or published prices", async () => {
    expect(
      await readSelfServePriceExample(db, { propertyId: randomUUID(), ota: "airbnb", now }),
    ).toEqual({ example: null, lowest: null, skipped: [] });
  });
});
