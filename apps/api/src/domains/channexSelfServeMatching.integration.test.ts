import { randomUUID } from "node:crypto";
import type { RequestContext } from "@vayada/backend-auth";
import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";

import {
  lockSelfServeChannel,
  replaceSelfServeChannelRooms,
  type SelfServeStoredChannelRoom,
} from "./channexSelfServeChannels.js";
import {
  confirmSelfServeCheck,
  finishSelfServeCheck,
  readSelfServeCheck,
  rebaseSelfServeCheck,
  resumeSelfServeCheck,
  saveSelfServeCheckStep,
  startSelfServeCheck,
  type SelfServeCheckRun,
} from "./channexSelfServeGoLiveCheck.js";
import {
  createChannexSelfServeMatching,
  selfServeMatchesReady,
} from "./channexSelfServeMatching.js";

const url = process.env.TEST_DATABASE_URL;
if (url && !new URL(url).pathname.endsWith("_test")) throw new Error("Test database required");

type Offer = Readonly<{
  id: string;
  meal: "room_only" | "breakfast" | "half_board";
  terms: "free" | "partial_refund" | "non_refundable";
  /** False: Channex has no rate for it yet. */
  rate?: false;
}>;
type Priced = readonly Readonly<{ room: string; guests: number; offers: readonly Offer[] }>[];

// Screen 4: GET/PUT …/channels/:ota/matching on the hotel's published offers (VAY-2657).
describe.skipIf(!url)("VAY-2657 self-serve matching", () => {
  const db = new pg.Pool({ connectionString: url });
  const matching = createChannexSelfServeMatching({ pool: db });
  afterAll(() => db.end());

  const channelRooms: SelfServeStoredChannelRoom[] = [
    {
      externalRoomId: "r1",
      name: "Deluxe Double Room",
      maxGuests: 2,
      rates: [
        { externalRateId: "a", name: "Standard", mealPlan: null, refundable: true },
        {
          externalRateId: "b",
          name: "Breakfast, non-refundable",
          mealPlan: null,
          refundable: null,
        },
      ],
    },
    {
      externalRoomId: "r2",
      name: "Garden Villa",
      maxGuests: 6,
      rates: [{ externalRateId: "c", name: "Villa rate", mealPlan: null, refundable: null }],
    },
    { externalRoomId: "r3", name: "Budget Single", maxGuests: 1, rates: [] },
  ];

  const configuration = (
    propertyId: string,
    roomTypeId: string,
    guests: number,
    offers: readonly Offer[],
    revision: number,
  ) => ({
    version: "pricing.v2",
    propertyId,
    roomTypeId,
    revision,
    currency: "IDR",
    capacity: { total: guests, adults: guests, children: 0 },
    children: {
      adultFromAge: 18,
      bands: [{ fromAge: 0, throughAge: 17, nightlyMinor: "0", countsTowardCapacity: true }],
    },
    offers: offers.map((offer) => ({
      id: offer.id,
      termsRevision: "terms-test",
      meal: { kind: offer.meal, charge: { kind: "room", amountMinor: "0" } },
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
    })),
  });

  /** Publishes a pricing revision; each new offer gets its terms and (unless `rate: false`) a Channex rate. */
  const publish = async (
    made: Readonly<{
      id: string;
      user: string;
      connection: string;
      offers: Record<string, string>;
    }>,
    priced: Priced,
    revision = 1,
  ) => {
    const { id, user, connection, offers } = made;
    // The pricing revision is checked when it commits: it and its rooms go in together.
    const client = await db.connect();
    try {
      await client.query("BEGIN");
      if (revision === 1)
        await client.query("INSERT INTO pms.pricing_v2_heads(property_id) VALUES($1)", [id]);
      await client.query(
        `INSERT INTO pms.pricing_v2_revisions(property_id,revision,room_count,currency,source_revisions,
             owner_references,request_id,request_hash,actor_user_id)
           VALUES($1,$6,$2,'IDR','{}','{"finance":"fixture"}',$3,$4,$5)`,
        [id, priced.length, randomUUID(), "a".repeat(64), user, revision],
      );
      for (const { room, guests, offers: roomOffers } of priced) {
        await client.query(
          `INSERT INTO pms.pricing_v2_rooms(property_id,revision,room_type_id,currency,configuration)
             VALUES($1,$4,$2,'IDR',$3)`,
          [
            id,
            room,
            JSON.stringify(configuration(id, room, guests, roomOffers, revision)),
            revision,
          ],
        );
        for (const offer of roomOffers) {
          // An offer published before keeps its terms and its Channex rate.
          if (offers[offer.id]) continue;
          const termsRevision = randomUUID();
          const terms = {
            roomTypeId: room,
            offerId: offer.id,
            revision: termsRevision,
            cancellation:
              offer.terms !== "non_refundable"
                ? {
                    kind: "flexible",
                    terms: {
                      type: "free_until_days_before_arrival",
                      freeCancellationDeadlineDays: 7,
                      afterDeadlinePenalty: "full_booking_amount",
                      noShowPenalty: "full_booking_amount",
                      ...(offer.terms === "partial_refund"
                        ? {
                            flexibleCancellationType: "partial_refund",
                            partialRefundTiers: [{ minDaysBeforeCheckIn: 14, refundPercent: 50 }],
                          }
                        : {}),
                    },
                  }
                : { kind: "non_refundable" },
            payment: { kind: "full" },
          };
          await client.query(
            `INSERT INTO booking.pricing_v2_offer_terms
                 (property_id,room_type_id,offer_id,revision,terms,request_id,request_hash,actor_user_id)
               VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
            [
              id,
              room,
              offer.id,
              termsRevision,
              JSON.stringify(terms),
              randomUUID(),
              "0".repeat(64),
              user,
            ],
          );
          await client.query(
            `INSERT INTO booking.pricing_v2_offer_term_heads(property_id,room_type_id,offer_id,revision)
               VALUES($1,$2,$3,$4)`,
            [id, room, offer.id, termsRevision],
          );
          if (offer.rate === false) continue;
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
                meal_type: offer.meal,
                options: Array.from({ length: guests }, (_, index) => ({
                  occupancy: index + 1,
                  is_primary: index + 1 === guests,
                })),
              }),
              connection,
            ],
          );
          await client.query("UPDATE pms.channex_offer_targets SET active_version=1 WHERE id=$1", [
            target,
          ]);
          offers[offer.id] = target;
        }
      }
      await client.query("UPDATE pms.pricing_v2_heads SET revision=$2 WHERE property_id=$1", [
        id,
        revision,
      ]);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  };

  /**
   * A hotel after set-up: a Channex connection, two priced rooms whose published offers have an active
   * Channex rate (Deluxe Double: room only with free cancellation, and breakfast non-refundable; Garden
   * Villa: one offer for 4), and an unpriced room.
   */
  const hotel = async () => {
    const id = randomUUID();
    const user = randomUUID();
    await db.query(
      "INSERT INTO identity.users (id, email, name, status) VALUES ($1::uuid, $2, 'VAY-2657', 'active')",
      [user, `${user}@example.com`],
    );
    await db.query(
      `INSERT INTO hotel_catalog.properties(id,public_id,display_name,lifecycle_status)
       VALUES($1::uuid,$1::text,'Self-serve matching','active')`,
      [id],
    );
    await db.query(
      `INSERT INTO pms.channex_self_serve_setups(property_id, step, status, started_by, enable_job_id)
       VALUES ($1, 'create_property', 'running', $2, $3)`,
      [id, user, randomUUID()],
    );
    const rooms = { deluxe: randomUUID(), villa: randomUUID(), budget: randomUUID() };
    for (const [key, name, order] of [
      ["deluxe", "Deluxe Double", 0],
      ["villa", "Garden Villa", 1],
      ["budget", "Budget Room", 2],
    ] as const)
      await db.query(
        "INSERT INTO pms.room_types(id,property_id,name,sort_order) VALUES($1,$2,$3,$4)",
        [rooms[key], id, name, order],
      );
    const external = randomUUID();
    await db.query(
      `INSERT INTO pms.channel_binding_claims(property_id,provider,external_property_id,claim_state,claim_source)
       VALUES($1,'channex',$2,'active','enable')`,
      [id, external],
    );
    const connection = (
      await db.query<{ id: string }>(
        `INSERT INTO pms.channel_connections(property_id,provider,connection_status,external_property_id)
         VALUES($1,'channex','connected',$2) RETURNING id::text`,
        [id, external],
      )
    ).rows[0]!.id;
    const priced: Priced = [
      {
        room: rooms.deluxe,
        guests: 2,
        offers: [
          { id: "flex", meal: "room_only", terms: "free" },
          { id: "bb", meal: "breakfast", terms: "non_refundable" },
        ],
      },
      { room: rooms.villa, guests: 4, offers: [{ id: "villa", meal: "room_only", terms: "free" }] },
    ];
    const offers: Record<string, string> = {};
    const made = { id, user, connection, rooms, offers };
    await publish(made, priced);
    return made;
  };

  /** Booking.com connected with the three rooms above, in `phase`. */
  const connect = async (propertyId: string, user: string, phase = "matching") => {
    await db.query(
      `INSERT INTO pms.channex_self_serve_channels
         (property_id, ota, phase, ota_property_id, ota_property_name, channex_channel_id,
          rooms_read_at, connected_by)
       VALUES ($1, 'booking_com', $2, $3, 'Hotel Sunbird', $4, now(), $5)`,
      [propertyId, phase, String(Math.floor(Math.random() * 1e9)), randomUUID(), user],
    );
    const client = await db.connect();
    try {
      await client.query("BEGIN");
      await lockSelfServeChannel(client, propertyId, "booking_com");
      await replaceSelfServeChannelRooms(client, propertyId, "booking_com", channelRooms);
      await client.query("COMMIT");
    } finally {
      client.release();
    }
  };

  /** The owner's word on r1's "Standard" rate: no breakfast, at the room-only offer. */
  const standard = (offers: Record<string, string>) => [
    { externalRateId: "a", offerId: offers.flex!, meal: "room_only" as const },
  ];
  const owner = (user: string) =>
    ({ actor: { internalUserId: user } }) as unknown as RequestContext;
  const read = async (propertyId: string) => {
    const answer = await matching.read(propertyId, "booking_com");
    if ("code" in answer.body) throw new Error(`matching read refused: ${answer.body.code}`);
    return answer.body;
  };
  const matchRows = async (propertyId: string) =>
    (
      await db.query<{ count: number }>(
        "SELECT count(*)::int AS count FROM pms.channex_self_serve_room_matches WHERE property_id=$1",
        [propertyId],
      )
    ).rows[0]!.count;

  it("answers not_connected before the channel's rooms are read", async () => {
    const { id, user } = await hotel();
    expect(await matching.read(id, "booking_com")).toEqual({
      status: 409,
      body: { code: "not_connected" },
    });
    await db.query(
      `INSERT INTO pms.channex_self_serve_channels
         (property_id, ota, phase, ota_property_id, connected_by)
       VALUES ($1, 'airbnb', 'connecting', NULL, $2)`,
      [id, user],
    );
    expect(await matching.read(id, "airbnb")).toEqual({
      status: 409,
      body: { code: "not_connected" },
    });
    expect(
      await matching.save(owner(user), id, "airbnb", {
        markupPercent: "0",
        roomsReadAt: new Date().toISOString(),
        rooms: [],
      }),
    ).toEqual({ status: 409, body: { code: "not_connected" } });
  });

  it("reads the hotel's sellable rooms with their offers, and suggests rooms by name", async () => {
    const { id, user, rooms, offers } = await hotel();
    await connect(id, user);
    const body = await read(id);
    expect(body.markupPercent).toBe("0");
    expect(body.channelRooms.map((room) => room.name)).toEqual([
      "Deluxe Double Room",
      "Garden Villa",
      "Budget Single",
    ]);
    // The channel's own meal and refund flags stay inside the API.
    expect(body.channelRooms[0]!.rates).toEqual([
      {
        externalRateId: "a",
        name: "Standard",
        says: { meal: null, mealSure: true, cancellation: "free" },
      },
      {
        externalRateId: "b",
        name: "Breakfast, non-refundable",
        says: { meal: "breakfast", mealSure: true, cancellation: "non_refundable" },
      },
    ]);
    // Priced rooms only, in the hotel's order; the unpriced Budget Room can't be sold.
    expect(body.vayadaRooms).toEqual([
      {
        roomTypeId: rooms.deluxe,
        name: "Deluxe Double",
        maxGuests: 2,
        offers: [
          {
            offerId: offers.flex,
            name: "Room only, free cancellation",
            nameKey: { meal: "room_only", cancellation: "free", days: 7, number: null },
            mealPlan: "room_only",
            maxGuests: 2,
          },
          {
            offerId: offers.bb,
            name: "Breakfast included, non-refundable",
            nameKey: {
              meal: "breakfast",
              cancellation: "non_refundable",
              days: null,
              number: null,
            },
            mealPlan: "breakfast",
            maxGuests: 2,
          },
        ],
      },
      {
        roomTypeId: rooms.villa,
        name: "Garden Villa",
        maxGuests: 4,
        offers: [expect.objectContaining({ offerId: offers.villa, mealPlan: "room_only" })],
      },
    ]);
    expect(body.matches).toEqual([
      {
        externalRoomId: "r1",
        decided: false,
        roomTypeId: rooms.deluxe,
        rates: [
          { externalRateId: "a", offerId: offers.flex },
          { externalRateId: "b", offerId: offers.bb },
        ],
        outdated: false,
        suggested: true,
        guestWarning: false,
        guestWarningConfirmed: false,
        // "Standard" doesn't say what it includes, and the room has a breakfast offer too.
        mealWarning: true,
        mealWarningConfirmed: false,
      },
      {
        externalRoomId: "r2",
        decided: false,
        roomTypeId: rooms.villa,
        rates: [{ externalRateId: "c", offerId: offers.villa }],
        outdated: false,
        suggested: true,
        // Booking.com sells it for 6, the villa takes 4.
        guestWarning: true,
        guestWarningConfirmed: false,
        mealWarning: false,
        mealWarningConfirmed: false,
      },
      {
        externalRoomId: "r3",
        decided: false,
        roomTypeId: null,
        rates: [],
        outdated: false,
        suggested: false,
        guestWarning: false,
        guestWarningConfirmed: false,
        mealWarning: false,
        mealWarningConfirmed: false,
      },
    ]);
    expect(body.complete).toBe(false);
    const stored = await db.query<{ roomsReadAt: Date }>(
      `SELECT rooms_read_at AS "roomsReadAt" FROM pms.channex_self_serve_channels
        WHERE property_id=$1 AND ota='booking_com'`,
      [id],
    );
    expect(body.roomsReadAt).toBe(stored.rows[0]!.roomsReadAt.toISOString());
  });

  it("refuses a save in the contract's order, naming the rooms, and writes nothing", async () => {
    const { id, user, rooms } = await hotel();
    await connect(id, user);
    const { roomsReadAt } = await read(id);
    const save = (
      set: {
        externalRoomId: string;
        roomTypeId: string | null;
        confirmGuests?: { channel: number; room: number };
        confirmMeals?: {
          externalRateId: string;
          offerId: string;
          meal: "room_only" | "breakfast";
        }[];
      }[],
      extra: Partial<{ markupPercent: string; roomsReadAt: string }> = {},
    ) =>
      matching.save(owner(user), id, "booking_com", {
        markupPercent: "10",
        roomsReadAt,
        rooms: set,
        ...extra,
      });
    const all = (r2: string | null, r3: string | null, confirm?: boolean) => [
      { externalRoomId: "r1", roomTypeId: rooms.deluxe, confirmMeals: [] },
      {
        externalRoomId: "r2",
        roomTypeId: r2,
        confirmGuests: confirm ? { channel: 6, room: 4 } : undefined,
      },
      { externalRoomId: "r3", roomTypeId: r3 },
    ];

    await db.query(
      "UPDATE pms.channex_self_serve_channels SET phase='checking' WHERE property_id=$1",
      [id],
    );
    expect(await save(all(null, null))).toEqual({ status: 409, body: { code: "channel_busy" } });
    await db.query(
      "UPDATE pms.channex_self_serve_channels SET phase='matching' WHERE property_id=$1",
      [id],
    );
    expect(await save(all(null, null), { markupPercent: "12.345" })).toEqual({
      status: 409,
      body: { code: "markup_invalid" },
    });
    expect(await save(all(null, null), { roomsReadAt: "2026-01-01T00:00:00.000Z" })).toEqual({
      status: 409,
      body: { code: "channel_rooms_changed" },
    });
    expect(await save(all(null, null).slice(0, 2))).toEqual({
      status: 409,
      body: { code: "matches_incomplete", externalRoomIds: ["r3"] },
    });
    expect(await save(all(null, rooms.budget))).toEqual({
      status: 409,
      body: { code: "room_not_sellable", externalRoomIds: ["r3"] },
    });
    expect(await save(all(null, rooms.deluxe))).toEqual({
      status: 409,
      body: { code: "no_rate_placed", externalRoomIds: ["r3"] },
    });
    expect(await save(all(rooms.villa, null))).toEqual({
      status: 409,
      body: { code: "guest_warning_unconfirmed", externalRoomIds: ["r2"] },
    });
    expect(await save(all(rooms.villa, null, true))).toEqual({
      status: 409,
      body: { code: "meals_unconfirmed", externalRoomIds: ["r1"] },
    });
    expect(await matchRows(id)).toBe(0);
  });

  it("saves the whole set, takes a passed check back, audits, and reads back what it saved", async () => {
    const { id, user, rooms, offers } = await hotel();
    await connect(id, user, "ready_to_go_live");
    const { roomsReadAt } = await read(id);
    const answer = await matching.save(owner(user), id, "booking_com", {
      markupPercent: "12.5",
      roomsReadAt,
      rooms: [
        { externalRoomId: "r1", roomTypeId: rooms.deluxe, confirmMeals: standard(offers) },
        { externalRoomId: "r2", roomTypeId: rooms.villa, confirmGuests: { channel: 6, room: 4 } },
        { externalRoomId: "r3", roomTypeId: null },
      ],
    });
    expect(answer.status).toBe(200);
    const body = answer.body as Awaited<ReturnType<typeof read>>;
    expect(body.markupPercent).toBe("12.5");
    expect(body.complete).toBe(true);
    expect(
      body.matches.map((match) => [match.externalRoomId, match.decided, match.suggested]),
    ).toEqual([
      ["r1", true, false],
      ["r2", true, false],
      ["r3", true, false],
    ]);
    expect(body.matches[0]).toMatchObject({ mealWarning: true, mealWarningConfirmed: true });
    expect(body.matches[1]).toMatchObject({ guestWarning: true, guestWarningConfirmed: true });
    expect(body.matches[0]!.rates).toEqual([
      { externalRateId: "a", offerId: offers.flex },
      { externalRateId: "b", offerId: offers.bb },
    ]);
    expect(await read(id)).toEqual(body);

    const channel = await db.query<{ phase: string; markup: string }>(
      `SELECT phase, markup_percent::text AS markup FROM pms.channex_self_serve_channels
        WHERE property_id=$1 AND ota='booking_com'`,
      [id],
    );
    // A passed check no longer holds once the matches change.
    expect(channel.rows[0]).toEqual({ phase: "matching", markup: "12.50" });
    const audit = await db.query<{ actor: string; payload: Record<string, unknown> }>(
      `SELECT actor_user_id::text AS actor, redacted_payload AS payload FROM platform.product_audit_events
        WHERE property_id=$1 AND action='pms.channex.self_serve.matches_saved'`,
      [id],
    );
    expect(audit.rows).toEqual([
      {
        actor: user,
        payload: {
          ota: "booking_com",
          markupPercent: "12.5",
          rooms: 3,
          matched: 2,
          notSold: 1,
          // a: confirmed; b and c: sold as they are.
          ratesSold: 2,
          ratesConfirmed: 1,
          ratesNotSold: 0,
          ratesUnreadable: 0,
          // What the owner said includes no breakfast, and the offer it sells at.
          confirmedMeals: [
            {
              externalRoomId: "r1",
              externalRateId: "a",
              offerId: offers.flex,
              confirmedMeal: "room_only",
            },
          ],
        },
      },
    ]);
  });

  it("doesn't sell a rate whose own offer has no Channex rate, and keeps partial refunds apart", async () => {
    const made = await hotel();
    const { id, user, rooms, offers } = made;
    await publish(
      made,
      [
        {
          room: rooms.deluxe,
          guests: 2,
          // The first publication's breakfast offer is gone; Channex has no rate for the new one yet.
          offers: [
            { id: "flex", meal: "room_only", terms: "free" },
            { id: "bb2", meal: "breakfast", terms: "non_refundable", rate: false },
          ],
        },
        {
          room: rooms.villa,
          guests: 4,
          offers: [
            { id: "villapart", meal: "room_only", terms: "partial_refund" },
            { id: "villa", meal: "room_only", terms: "free" },
          ],
        },
      ],
      2,
    );
    await connect(id, user);
    const body = await read(id);
    expect(
      body.vayadaRooms.map((room) => room.offers.map((offer) => [offer.offerId, offer.name])),
    ).toEqual([
      [
        [offers.flex, "Room only, free cancellation"],
        [null, "Breakfast included, non-refundable"],
      ],
      [
        [offers.villapart, "Room only, partial refund"],
        [offers.villa, "Room only, free cancellation"],
      ],
    ]);
    // Not sold at the room's only offer Channex has, which is another price.
    expect(body.matches[0]!.rates).toEqual([
      { externalRateId: "a", offerId: offers.flex },
      { externalRateId: "b", offerId: null },
    ]);
    expect(body.matches[1]!.rates).toEqual([{ externalRateId: "c", offerId: offers.villa }]);
  });

  it("ties the meals confirmation to the offer and its meals, and the guest one to the counts", async () => {
    const made = await hotel();
    const { id, user, rooms, offers } = made;
    await connect(id, user);
    const { roomsReadAt } = await read(id);
    const save = (meal?: "room_only" | "breakfast") =>
      matching.save(owner(user), id, "booking_com", {
        markupPercent: "0",
        roomsReadAt,
        rooms: [
          { externalRoomId: "r1", roomTypeId: null },
          {
            externalRoomId: "r2",
            roomTypeId: rooms.villa,
            confirmGuests: { channel: 6, room: 4 },
            confirmMeals: meal && [{ externalRateId: "c", offerId: offers.villa!, meal }],
          },
          { externalRoomId: "r3", roomTypeId: null },
        ],
      });
    const villa = (revision: number, guests: number, published: readonly Offer[]) =>
      publish(made, [{ room: rooms.villa, guests, offers: published }], revision);
    const refused = {
      status: 409,
      body: { code: "meals_unconfirmed", externalRoomIds: ["r2"] },
    };
    const now = async () => {
      const body = await read(id);
      const { outdated, mealWarning, mealWarningConfirmed, guestWarningConfirmed } =
        body.matches[1]!;
      return { outdated, mealWarning, mealWarningConfirmed, guestWarningConfirmed };
    };

    // One offer: nothing to ask.
    expect((await save()).body).toMatchObject({ complete: true });

    // The hotel adds an offer with more meals: the rate's placement stands, but now it has to be asked.
    const halfBoard: Offer = { id: "villahb", meal: "half_board", terms: "free" };
    await villa(2, 4, [{ id: "villa", meal: "breakfast", terms: "free" }, halfBoard]);
    expect(await now()).toEqual({
      outdated: false,
      mealWarning: true,
      mealWarningConfirmed: false,
      guestWarningConfirmed: true,
    });
    expect(await selfServeMatchesReady(db, id, "booking_com")).toBe("matches_incomplete");
    expect(await save()).toEqual(refused);
    expect((await save("breakfast")).body).toMatchObject({ complete: true });

    // The same offer loses its breakfast in place: the old answer was about another price.
    await villa(3, 4, [{ id: "villa", meal: "room_only", terms: "free" }, halfBoard]);
    expect(await now()).toMatchObject({ outdated: false, mealWarningConfirmed: false });
    expect((await read(id)).complete).toBe(false);
    expect(await save("breakfast")).toEqual(refused);
    expect((await save("room_only")).body).toMatchObject({ complete: true });

    // The villa takes fewer guests than the owner confirmed.
    await villa(4, 3, [{ id: "villa", meal: "room_only", terms: "free" }, halfBoard]);
    expect(await now()).toMatchObject({ guestWarningConfirmed: false, mealWarningConfirmed: true });
    expect((await read(id)).complete).toBe(false);
  });

  it("has nothing to sell on rates of an earlier connection", async () => {
    const { id, user, connection } = await hotel();
    await db.query(
      "UPDATE pms.channel_connections SET binding_generation = gen_random_uuid() WHERE id=$1",
      [connection],
    );
    await connect(id, user);
    expect((await read(id)).vayadaRooms).toEqual([]);
  });

  it("calls a placement outdated once the hotel's offers change, until the owner saves again", async () => {
    const made = await hotel();
    const { id, user, rooms, offers } = made;
    await connect(id, user);
    const complete = async () => (await selfServeMatchesReady(db, id, "booking_com")) === "ready";
    expect(await complete()).toBe(false);
    const { roomsReadAt } = await read(id);
    const save = () =>
      matching.save(owner(user), id, "booking_com", {
        markupPercent: "0",
        roomsReadAt,
        rooms: [
          { externalRoomId: "r1", roomTypeId: rooms.deluxe, confirmMeals: standard(offers) },
          { externalRoomId: "r2", roomTypeId: rooms.villa, confirmGuests: { channel: 6, room: 4 } },
          { externalRoomId: "r3", roomTypeId: null },
        ],
      });
    expect((await save()).status).toBe(200);
    // The offers' sales are still closed here: going live opens them, matching doesn't wait for it.
    expect(await complete()).toBe(true);

    const villa = {
      room: rooms.villa,
      guests: 4,
      offers: [{ id: "villa", meal: "room_only", terms: "free" }],
    } as const;
    const deluxe = (breakfast: string) =>
      ({
        room: rooms.deluxe,
        guests: 2,
        offers: [
          { id: "flex", meal: "room_only", terms: "free" },
          { id: breakfast, meal: "breakfast", terms: "non_refundable" },
        ],
      }) as const;
    // The breakfast option replaced by a new one: the saved placement names an offer that's gone.
    await publish(made, [deluxe("bb2"), villa], 2);
    const moved = await read(id);
    expect(moved.matches.map((match) => match.outdated)).toEqual([true, false, false]);
    expect(moved.matches[0]).toMatchObject({
      decided: true,
      // The "Standard" rate still sells at the same offer, so the owner's word on it stands.
      mealWarningConfirmed: true,
      rates: [
        { externalRateId: "a", offerId: offers.flex },
        { externalRateId: "b", offerId: null },
      ],
    });
    expect(moved.complete).toBe(false);
    expect(await complete()).toBe(false);

    const again = await save();
    expect(again.body).toMatchObject({ complete: true });
    expect((await read(id)).matches[0]).toMatchObject({
      outdated: false,
      rates: [
        { externalRateId: "a", offerId: offers.flex },
        { externalRateId: "b", offerId: offers.bb2 },
      ],
    });
  });

  // VAY-2658: the check works on exactly these saved matches, so its store is tested where they are made.
  describe("the go-live check as stored", () => {
    const allFine = {
      rooms: { onChannel: 3, matched: 2, notSold: 1 },
      bookings: { status: "ok", imported: 4, notPlaced: [] },
      availability: {
        status: "ok",
        nights: { done: 366, total: 366 },
        through: "2027-12-20",
        mismatchedNights: 0,
      },
      priceExample: null,
      priceBelowMinimum: null,
      lowestPriceUnchecked: null,
      roomsWithoutPrice: [],
      roomsWithChangedOffer: [],
    } as const;
    const made = async () => {
      const at = await hotel();
      await connect(at.id, at.user);
      const save = async (markupPercent = "0") =>
        matching.save(owner(at.user), at.id, "booking_com", {
          markupPercent,
          roomsReadAt: (await read(at.id)).roomsReadAt,
          rooms: [
            {
              externalRoomId: "r1",
              roomTypeId: at.rooms.deluxe,
              confirmMeals: standard(at.offers),
            },
            {
              externalRoomId: "r2",
              roomTypeId: at.rooms.villa,
              confirmGuests: { channel: 6, room: 4 },
            },
            { externalRoomId: "r3", roomTypeId: null },
          ],
        });
      const inTransaction = async <T>(work: (client: pg.PoolClient) => Promise<T>) => {
        const client = await db.connect();
        try {
          await client.query("BEGIN");
          const result = await work(client);
          await client.query("COMMIT");
          return result;
        } catch (error) {
          await client.query("ROLLBACK");
          throw error;
        } finally {
          client.release();
        }
      };
      const key = { propertyId: at.id, ota: "booking_com" as const };
      return {
        ...at,
        save,
        start: () =>
          inTransaction((client) => startSelfServeCheck(client, { ...key, startedBy: at.user })),
        finish: async (
          blockers: Parameters<typeof finishSelfServeCheck>[1]["blockers"],
          problem?: "bookings_import_failed",
        ) => {
          const { rows } = await db.query<{ checkId: string; run: string }>(
            `SELECT id::text AS "checkId", started_at::text AS run
               FROM pms.channex_self_serve_go_live_checks WHERE property_id = $1
              ORDER BY started_at DESC LIMIT 1`,
            [at.id],
          );
          return inTransaction((client) =>
            finishSelfServeCheck(client, { ...key, ...rows[0]!, blockers, problem }),
          );
        },
        /** Every step finds nothing wrong, then the check ends. */
        pass: async (run: SelfServeCheckRun) => {
          await saveSelfServeCheckStep(db, run, allFine);
          return inTransaction((client) =>
            finishSelfServeCheck(client, { ...key, ...run, blockers: [] }),
          );
        },
        resume: () => inTransaction((client) => resumeSelfServeCheck(client, at.id, "booking_com")),
        rebase: (run: SelfServeCheckRun) =>
          inTransaction(async (client) =>
            rebaseSelfServeCheck(
              client,
              (await lockSelfServeChannel(client, at.id, "booking_com"))!,
              run,
            ),
          ),
        confirm: (checkId: string) =>
          inTransaction(async (client) =>
            confirmSelfServeCheck(
              client,
              (await lockSelfServeChannel(client, at.id, "booking_com"))!,
              checkId,
            ),
          ),
        check: () => readSelfServeCheck(db, at.id, "booking_com"),
        channel: async () => {
          const { rows } = await db.query<{ phase: string; problem: string | null }>(
            "SELECT phase, problem FROM pms.channex_self_serve_channels WHERE property_id = $1",
            [at.id],
          );
          return rows[0]!;
        },
        set: (values: string) =>
          db.query(`UPDATE pms.channex_self_serve_channels SET ${values} WHERE property_id = $1`, [
            at.id,
          ]),
      };
    };

    it("starts only on a whole set of matches, once at a time, and gets ready without blockers", async () => {
      const at = await made();
      expect(await at.check()).toBeNull();
      expect(await at.start()).toEqual({ ok: false, code: "matches_incomplete" });
      await at.save();
      const started = await at.start();
      if (!started.ok) throw new Error(started.code);
      const { checkId } = started.check;
      const run = { checkId, run: started.run };
      expect(started.check).toMatchObject({
        status: "running",
        finishedAt: null,
        canGoLive: false,
        blockers: [],
        bookings: { status: "pending", imported: 0, notPlaced: [] },
        priceExample: null,
        priceBelowMinimum: null,
        lowestPriceUnchecked: null,
        roomsWithoutPrice: [],
        roomsWithChangedOffer: [],
      });
      expect(await at.channel()).toEqual({ phase: "checking", problem: null });
      expect(await at.start()).toEqual({ ok: false, code: "channel_busy" });
      expect((await at.save()).body).toEqual({ code: "channel_busy" });
      // Each step adds its own part, and a check with a part missing can't pass.
      const { rooms, bookings, availability, ...prices } = allFine;
      const { roomsWithChangedOffer, ...mostPrices } = prices;
      for (const found of [{ rooms }, { bookings }, { availability }, mostPrices]) {
        expect(await saveSelfServeCheckStep(db, run, found)).toBe(true);
        await expect(at.finish([])).rejects.toThrow("self_serve_check_incomplete");
        expect((await at.channel()).phase).toBe("checking");
      }
      expect(await saveSelfServeCheckStep(db, run, { roomsWithChangedOffer })).toBe(true);
      expect(await at.finish([])).toBe(true);
      expect(await at.check()).toMatchObject({
        checkId,
        status: "done",
        canGoLive: true,
        rooms,
        bookings,
      });
      expect((await at.channel()).phase).toBe("ready_to_go_live");
      expect(await at.confirm(checkId)).toBe("ok");
      expect(await at.confirm(randomUUID())).toBe("check_required");
      // Nothing writes into a check that's done, and it ends once.
      expect(await saveSelfServeCheckStep(db, run, { rooms })).toBe(false);
      expect(await at.finish([])).toBe(false);
    });

    it("goes back to where the channel stood when something blocks it", async () => {
      const at = await made();
      await at.save();
      for (const [before, values] of [
        ["matching", "selling = false, live_since = NULL"],
        ["paused", "selling = false, live_since = now()"],
        ["live", "selling = true, live_since = now()"],
      ] as const) {
        await at.set(`phase = '${before}', ${values}`);
        const started = await at.start();
        if (!started.ok) throw new Error(started.code);
        await at.finish(["booking_not_placed"]);
        expect(await at.channel()).toEqual({ phase: before, problem: null });
        expect(await at.check()).toMatchObject({
          canGoLive: false,
          blockers: ["booking_not_placed"],
        });
        expect(await at.confirm(started.check.checkId)).toBe("check_required");
      }
    });

    it("lets a step of an earlier check end or change nothing of a newer one", async () => {
      const at = await made();
      await at.save();
      const first = await at.start();
      if (!first.ok) throw new Error(first.code);
      // A pause ends the first check while one of its steps still waits for Channex; then the owner checks again.
      await at.finish(["check_stopped"]);
      const second = await at.start();
      if (!second.ok) throw new Error(second.code);
      const late = { checkId: first.check.checkId, run: first.run };
      expect(await at.rebase(late)).toBe(false);
      expect(await at.pass(late)).toBe(false);
      expect(await at.check()).toMatchObject({
        checkId: second.check.checkId,
        status: "running",
        rooms: { onChannel: 0 },
      });
      expect((await at.channel()).phase).toBe("checking");
      // Retry runs the same check again: what its first run still sends is over too.
      await at.finish([], "bookings_import_failed");
      const again = await at.resume();
      if (!again.ok) throw new Error(again.code);
      expect(again.check.checkId).toBe(second.check.checkId);
      const firstRun = { checkId: second.check.checkId, run: second.run };
      expect(await at.rebase(firstRun)).toBe(false);
      expect(await at.pass(firstRun)).toBe(false);
      expect(await at.check()).toMatchObject({ status: "running", rooms: { onChannel: 0 } });
      expect(await at.pass({ checkId: again.check.checkId, run: again.run })).toBe(true);
    });

    it("doesn't start when every room is on Don't sell", async () => {
      const at = await made();
      await matching.save(owner(at.user), at.id, "booking_com", {
        markupPercent: "0",
        roomsReadAt: (await read(at.id)).roomsReadAt,
        rooms: ["r1", "r2", "r3"].map((externalRoomId) => ({ externalRoomId, roomTypeId: null })),
      });
      expect((await read(at.id)).complete).toBe(true);
      expect(await at.start()).toEqual({ ok: false, code: "nothing_to_sell" });
      // Retry asks again, and lets the owner match.
      await at.save();
      expect((await at.start()).ok).toBe(true);
      await at.finish([], "bookings_import_failed");
      await db.query("DELETE FROM pms.channex_self_serve_rate_matches WHERE property_id = $1", [
        at.id,
      ]);
      await db.query(
        "UPDATE pms.channex_self_serve_room_matches SET room_type_id = NULL WHERE property_id = $1",
        [at.id],
      );
      expect(await at.resume()).toEqual({ ok: false, code: "nothing_to_sell" });
      expect(await at.channel()).toEqual({ phase: "matching", problem: null });
    });

    it("keeps a failed step for Retry, which runs the same check again", async () => {
      const at = await made();
      await at.save();
      const started = await at.start();
      if (!started.ok) throw new Error(started.code);
      expect(await at.resume()).toEqual({ ok: false, code: "nothing_to_retry" });
      await saveSelfServeCheckStep(
        db,
        { checkId: started.check.checkId, run: started.run },
        { rooms: allFine.rooms },
      );
      await at.finish([], "bookings_import_failed");
      expect(await at.channel()).toEqual({
        phase: "checking",
        problem: "bookings_import_failed",
      });
      expect(await at.check()).toMatchObject({ status: "done", blockers: ["check_failed"] });
      // What it found before is gone: every step runs again.
      expect(await at.resume()).toMatchObject({
        ok: true,
        check: {
          checkId: started.check.checkId,
          status: "running",
          blockers: [],
          rooms: { onChannel: 0 },
        },
      });
      expect(await at.channel()).toEqual({ phase: "checking", problem: null });
      // The hotel's offers changed while it stood there: matching comes first again.
      await at.finish([], "bookings_import_failed");
      await publish(
        at,
        [
          {
            room: at.rooms.deluxe!,
            guests: 2,
            offers: [{ id: "new", meal: "breakfast", terms: "free" }],
          },
          {
            room: at.rooms.villa!,
            guests: 4,
            offers: [{ id: "villa", meal: "room_only", terms: "free" }],
          },
        ],
        2,
      );
      expect(await at.resume()).toEqual({ ok: false, code: "matches_incomplete" });
      expect(await at.channel()).toEqual({ phase: "matching", problem: null });
    });

    it("no longer holds once prices, markup or the channel's rooms changed", async () => {
      const at = await made();
      await at.save();
      const ready = async () => {
        const started = await at.start();
        if (!started.ok) throw new Error(started.code);
        await at.pass({ checkId: started.check.checkId, run: started.run });
        return started.check.checkId;
      };
      const same = [
        {
          room: at.rooms.deluxe!,
          guests: 2,
          offers: [
            { id: "flex", meal: "room_only", terms: "free" },
            { id: "bb", meal: "breakfast", terms: "non_refundable" },
          ],
        },
        {
          room: at.rooms.villa!,
          guests: 4,
          offers: [{ id: "villa", meal: "room_only", terms: "free" }],
        },
      ] as const;
      // Prices published again: the owner's check saw other ones.
      const first = await ready();
      await publish(at, same, 2);
      expect(await at.confirm(first)).toBe("check_outdated");
      expect((await at.channel()).phase).toBe("matching");
      // A save takes the phase back by itself.
      const second = await ready();
      expect((await at.save("15")).status).toBe(200);
      expect((await at.channel()).phase).toBe("matching");
      expect(await at.confirm(second)).toBe("check_outdated");
      // The check's own read of the rooms is part of it, so it doesn't outdate itself.
      const started = await at.start();
      if (!started.ok) throw new Error(started.code);
      await replaceSelfServeChannelRooms(db, at.id, "booking_com", channelRooms);
      const run = { checkId: started.check.checkId, run: started.run };
      expect(await at.rebase(run)).toBe(true);
      await at.pass(run);
      expect(await at.confirm(started.check.checkId)).toBe("ok");
      // A Retry is about what the hotel has at that moment: prices published since the first run don't outdate it.
      const failed = await at.start();
      if (!failed.ok) throw new Error(failed.code);
      await at.finish([], "bookings_import_failed");
      await publish(at, same, 3);
      const retried = await at.resume();
      if (!retried.ok) throw new Error(retried.code);
      await at.pass({ checkId: retried.check.checkId, run: retried.run });
      expect(await at.confirm(retried.check.checkId)).toBe("ok");
      // Read again later, by the owner: it does.
      await replaceSelfServeChannelRooms(db, at.id, "booking_com", channelRooms);
      expect(await at.confirm(retried.check.checkId)).toBe("check_outdated");
    });
  });

  it("treats a match to a deleted room type as undecided, and suggests again", async () => {
    const { id, user, rooms, offers } = await hotel();
    await connect(id, user);
    const { roomsReadAt } = await read(id);
    await matching.save(owner(user), id, "booking_com", {
      markupPercent: "0",
      roomsReadAt,
      rooms: [
        { externalRoomId: "r1", roomTypeId: rooms.deluxe, confirmMeals: standard(offers) },
        { externalRoomId: "r2", roomTypeId: rooms.villa, confirmGuests: { channel: 6, room: 4 } },
        { externalRoomId: "r3", roomTypeId: null },
      ],
    });
    // What a deleted room type leaves behind: the match names a room type the hotel no longer has.
    await db.query(
      `UPDATE pms.channex_self_serve_room_matches SET room_type_id = gen_random_uuid()
        WHERE property_id=$1 AND external_room_id='r2'`,
      [id],
    );
    const body = await read(id);
    expect(body.matches[1]).toMatchObject({
      externalRoomId: "r2",
      decided: false,
      roomTypeId: rooms.villa,
      suggested: true,
    });
    expect(body.matches[2]).toMatchObject({
      externalRoomId: "r3",
      decided: true,
      roomTypeId: null,
    });
    expect(body.complete).toBe(false);
  });

  it("shows a saved room that can't be sold any more, and the set as not complete", async () => {
    const { id, user, rooms, offers } = await hotel();
    await connect(id, user);
    const { roomsReadAt } = await read(id);
    await matching.save(owner(user), id, "booking_com", {
      markupPercent: "0",
      roomsReadAt,
      rooms: [
        { externalRoomId: "r1", roomTypeId: rooms.deluxe, confirmMeals: standard(offers) },
        { externalRoomId: "r2", roomTypeId: rooms.villa, confirmGuests: { channel: 6, room: 4 } },
        { externalRoomId: "r3", roomTypeId: null },
      ],
    });
    await db.query("UPDATE pms.room_types SET active=false WHERE id=$1", [rooms.villa]);
    const body = await read(id);
    expect(body.vayadaRooms.map((room) => room.roomTypeId)).toEqual([rooms.deluxe]);
    expect(body.matches[1]).toEqual({
      externalRoomId: "r2",
      decided: true,
      roomTypeId: rooms.villa,
      rates: [{ externalRateId: "c", offerId: null }],
      outdated: false,
      suggested: false,
      guestWarning: false,
      guestWarningConfirmed: false,
      mealWarning: false,
      mealWarningConfirmed: false,
    });
    expect(body.complete).toBe(false);
  });
});
