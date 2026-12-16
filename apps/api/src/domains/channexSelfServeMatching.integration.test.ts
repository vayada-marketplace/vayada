import { randomUUID } from "node:crypto";
import type { RequestContext } from "@vayada/backend-auth";
import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";

import {
  lockSelfServeChannel,
  readSelfServeChannel,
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
import { createChannexSelfServeCheck } from "./channexSelfServeCheck.js";
import { createChannexSelfServeGoLive } from "./channexSelfServeGoLive.js";
import type { SelfServePauseStopped } from "./channexSelfServePauseAlert.js";
import { createChannexSelfServeRemove } from "./channexSelfServeRemove.js";
import { bookingComChannelRef, selfServeChannelTitle } from "./channexSelfServeLease.js";
import {
  ChannexChannelError,
  type ChannexChannelDetails,
  type ChannexSelfServeChannelClient,
} from "../integrations/channexSelfServeChannelClient.js";
import { createChannexSelfServeChannelsPort } from "./channexSelfServeChannelsPort.js";

const url = process.env.TEST_DATABASE_URL;
if (url && !new URL(url).pathname.endsWith("_test")) throw new Error("Test database required");

type Offer = Readonly<{
  id: string;
  meal: "room_only" | "breakfast" | "half_board";
  terms: "free" | "partial_refund" | "non_refundable";
  /** False: Channex has no rate for it yet. */
  rate?: false;
  /** Switched off in Rooms & Rates (VAY-2285). */
  sale?: "not_sold";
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
    /** Each offer's terms as published (the price send checks them). */
    terms: Readonly<Record<string, string>> = {},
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
      ...(offer.sale ? { sale: offer.sale } : {}),
      termsRevision: terms[offer.id] ?? "terms-test",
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
    // An offer published before keeps its terms; a new one gets its own.
    const termsOf = (made as { terms?: Record<string, string> }).terms ?? {};
    for (const { offers: roomOffers } of priced)
      for (const offer of roomOffers) termsOf[offer.id] ??= randomUUID();
    (made as { terms?: Record<string, string> }).terms = termsOf;
    // The pricing revision is checked when it commits: it and its rooms go in together.
    const client = await db.connect();
    try {
      await client.query("BEGIN");
      if (revision === 1)
        await client.query("INSERT INTO pms.pricing_v2_heads(property_id) VALUES($1)", [id]);
      await client.query(
        `INSERT INTO pms.pricing_v2_revisions(property_id,revision,room_count,currency,source_revisions,
             owner_references,request_id,request_hash,actor_user_id)
           VALUES($1,$6,$2,'IDR','{"room":"fixture"}','{"finance":"fixture"}',$3,$4,$5)`,
        [id, priced.length, randomUUID(), "a".repeat(64), user, revision],
      );
      for (const { room, guests, offers: roomOffers } of priced) {
        await client.query(
          `INSERT INTO pms.pricing_v2_rooms(property_id,revision,room_type_id,currency,configuration)
             VALUES($1,$4,$2,'IDR',$3)`,
          [
            id,
            room,
            JSON.stringify(configuration(id, room, guests, roomOffers, revision, termsOf)),
            revision,
          ],
        );
        for (const offer of roomOffers) {
          // An offer published before keeps its terms and its Channex rate.
          if (offers[offer.id]) continue;
          const termsRevision = termsOf[offer.id]!;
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
              // As the send plans it (planChannexOfferConfiguration): the go-live check compares them.
              JSON.stringify({
                sell_mode: "per_person",
                rate_mode: "manual",
                parent_rate_plan_id: null,
                inherit_rate: false,
                currency: "IDR",
                meal_type: offer.meal,
                options: Array.from({ length: guests }, (_, index) => ({
                  occupancy: index + 1,
                  is_primary: index + 1 === guests,
                })),
                stop_sell: Array<boolean>(7).fill(true),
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
   * Villa: one offer for 4), and an unpriced room. `done`: its self-serve set-up finished (the go-live check's
   * runner needs it), in Makassar.
   */
  const hotel = async (setup: "running" | "done" = "running") => {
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
    const claim = (
      await db.query<{ id: string }>(
        `INSERT INTO pms.channel_binding_claims(property_id,provider,external_property_id,claim_state,claim_source)
         VALUES($1,'channex',$2,'active',$3) RETURNING id::text`,
        [id, external, setup === "done" ? "self_serve" : "enable"],
      )
    ).rows[0]!.id;
    if (setup === "done") {
      await db.query(
        `INSERT INTO pms.channex_self_serve_setups(property_id, step, status, started_by,
           enable_job_id, provision_job_id, claim_id, sales_opened_at)
         VALUES ($1, 'ready', 'done', $2, gen_random_uuid(), gen_random_uuid(), $3, now())`,
        [id, user, claim],
      );
      await db.query(
        "INSERT INTO hotel_catalog.property_locations(property_id,timezone) VALUES($1::uuid,'Asia/Makassar')",
        [id],
      );
    } else
      await db.query(
        `INSERT INTO pms.channex_self_serve_setups(property_id, step, status, started_by, enable_job_id)
         VALUES ($1, 'create_property', 'running', $2, $3)`,
        [id, user, randomUUID()],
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
    const made = { id, user, connection, external, rooms, offers };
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
        readonly: false,
        closedOnChannel: false,
      },
      {
        externalRateId: "b",
        name: "Breakfast, non-refundable",
        says: { meal: "breakfast", mealSure: true, cancellation: "non_refundable" },
        readonly: false,
        closedOnChannel: false,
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
      expect(await at.check()).toMatchObject({ status: "done", blockers: ["matches_incomplete"] });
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
  it("never places a rate on an offer switched off in Rooms & Rates (VAY-2698)", async () => {
    const at = await hotel();
    await connect(at.id, at.user);
    await publish(
      at,
      [
        {
          room: at.rooms.deluxe,
          guests: 2,
          offers: [
            { id: "flex", meal: "room_only", terms: "free", sale: "not_sold" },
            { id: "bb", meal: "breakfast", terms: "non_refundable" },
          ],
        },
        {
          room: at.rooms.villa,
          guests: 4,
          offers: [{ id: "villa", meal: "room_only", terms: "free" }],
        },
      ],
      2,
    );
    const body = await read(at.id);
    const deluxe = body.vayadaRooms.find((room) => room.roomTypeId === at.rooms.deluxe)!;
    expect(deluxe.offers.map((offer) => offer.offerId)).toEqual([null, at.offers.bb]);
  });

  // VAY-2658: the runner moves a check step by step against a Channex that answers as staging did.
  describe("the go-live check runner", () => {
    // The database's clock: a check's time limit runs from when the database started it.
    const now = new Date();
    const later = (minutes: number) => new Date(now.getTime() + minutes * 60_000);
    // The year the check compares, from the hotel's date in Makassar.
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Makassar" }).format(now);
    const nights = Array.from({ length: 365 }, (_, day) =>
      new Date(Date.parse(`${today}T00:00:00Z`) + day * 86_400_000).toISOString().slice(0, 10),
    );

    /** Booking.com connected and matched (15% markup), the rooms' free rooms for the year, and a fake Channex. */
    const ready = async () => {
      const at = await hotel("done");
      await connect(at.id, at.user);
      await matching.save(owner(at.user), at.id, "booking_com", {
        markupPercent: "15",
        roomsReadAt: (await read(at.id)).roomsReadAt,
        rooms: [
          { externalRoomId: "r1", roomTypeId: at.rooms.deluxe, confirmMeals: standard(at.offers) },
          {
            externalRoomId: "r2",
            roomTypeId: at.rooms.villa,
            confirmGuests: { channel: 6, room: 4 },
          },
          { externalRoomId: "r3", roomTypeId: null },
        ],
      });
      for (const room of [at.rooms.deluxe, at.rooms.villa])
        await db.query(
          `INSERT INTO pms.channel_room_type_mappings(property_id,connection_id,room_type_id,external_room_type_id,status)
           VALUES($1,$2,$3,$4,'active')`,
          [at.id, at.connection, room, `cx-room-${room}`],
        );
      // The calendar's own records (idempotency, events) aren't this test's: its free rooms go in without them.
      const fixture = await db.connect();
      try {
        await fixture.query("BEGIN; SET LOCAL session_replication_role = replica");
        await fixture.query(
          `WITH revision AS (INSERT INTO pms.operating_calendar_revisions (organization_id,property_id,calendar_revision,
             contract_version,property_profile_revision,property_time_zone,schedule_mode,recurring_period_count,
             room_binding_count,default_minimum_stay_nights,idempotency_key_id,domain_event_id,outbox_event_id,
             created_by_user_id,created_at,updated_at)
           VALUES (gen_random_uuid(),$1,1,'pms-operating-calendar.v1',1,'Asia/Makassar','year_round',0,2,1,
             gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),now(),now())
           RETURNING property_id,calendar_revision),
         binding AS (INSERT INTO pms.operating_calendar_room_bindings (property_id,calendar_revision,room_type_id,
             source_room_facts_revision,source_room_units_revision,physical_capacity_count,starting_sellable_limit_count)
           SELECT property_id,calendar_revision,room_type_id,1,1,capacity,capacity
             FROM revision CROSS JOIN (VALUES ($2::uuid,2),($3::uuid,1)) room_type(room_type_id,capacity))
         INSERT INTO pms.inventory_days
           (property_id,room_type_id,stay_date,total_count,available_count,calendar_revision,
            inventory_revision,generated_sellable_limit_count,effective_sellable_limit_count,
            generated_source_revision,channel_source_revision,manual_source_revision,
            block_source_revision,booking_source_revision)
         SELECT $1::uuid,room_type_id,day,capacity,capacity,1,1,capacity,capacity,1,0,0,0,0
           FROM (VALUES ($2::uuid,2),($3::uuid,1)) room_type(room_type_id,capacity)
           CROSS JOIN generate_series($4::date - 30, $4::date + 400, '1 day') day`,
          [at.id, at.rooms.deluxe, at.rooms.villa, today],
        );
        await fixture.query("COMMIT");
      } finally {
        fixture.release();
      }
      const { hotelId, channelId } = (
        await db.query<{ hotelId: string; channelId: string }>(
          `SELECT ota_property_id AS "hotelId", channex_channel_id::text AS "channelId"
             FROM pms.channex_self_serve_channels WHERE property_id = $1`,
          [at.id],
        )
      ).rows[0]!;

      // Channex as staging answered it (2026-12-13/14): a PUT replaces the mappings and the channel's rule.
      const state = {
        active: false,
        settings: { hotel_id: hotelId, derived_option: {} } as Record<string, unknown>,
        ratePlans: [] as unknown[],
        puts: 0,
        loads: 0,
        /** The next PUT: refused, taken without an answer, lost before Channex took it, or answered but not kept. */
        put: "ok" as "ok" | "refused" | "taken_unanswered" | "lost" | "not_kept",
        /** Booking.com names no guest counts for the villa's rate. */
        guestsUnknown: false,
        /** The hotels whose unplaced bookings were imported again. */
        recovered: [] as string[],
        /** The freshness read fails. */
        freshnessFails: false,
        deleted: false,
        /** What Channex has against switching the channel on. */
        readiness: [] as string[],
        activations: 0,
        /** Booking.com reads of the hotel's rates; the villa's rate gone from Booking.com. */
        ratesReads: 0,
        villaRateGone: false,
        pauses: 0,
        /** What a PUT answered but not kept would have set (Channex may still apply it later). */
        notKept: null as { ratePlans: unknown[]; derivedOption: unknown } | null,
        /** The staff emails of stopped pauses (VAY-2712). */
        alerts: [] as SelfServePauseStopped[],
        rooms: channelRooms,
        /** Free rooms Channex shows, per room and night. */
        free: { deluxe: 2, villa: 1 },
      };
      const channex = {
        channel: async (id: string): Promise<ChannexChannelDetails | null> =>
          id !== channelId
            ? null
            : {
                id,
                ota: "booking_com",
                otaPropertyId: hotelId,
                active: state.active,
                shared: false,
                title: selfServeChannelTitle(
                  "Self-serve matching",
                  bookingComChannelRef(at.id, hotelId),
                ),
                currency: "EUR",
                settings: state.settings,
                ratePlans: state.ratePlans,
                removalDate: null,
              },
        bookingComRooms: async () => state.rooms,
        bookingComRates: async () => {
          state.ratesReads += 1;
          return [
            ["r1", "a", 2],
            ["r1", "b", 2],
            ...(state.villaRateGone ? [] : [["r2", "c", 6]]),
          ].map(([externalRoomId, externalRateId, guests]) => ({
            externalRoomId: externalRoomId as string,
            externalRateId: externalRateId as string,
            pricingType: "OBP",
            maxPersons: guests as number,
            occupancies:
              state.guestsUnknown && externalRateId === "c"
                ? []
                : Array.from({ length: guests as number }, (_, index) => index + 1),
            readonly: false,
          }));
        },
        // "No sales" on the channel and every mapping it has, the rest kept (Channex's PUT replaces both).
        stopSalesBookingCom: async () => {
          state.pauses += 1;
          const put = state.put;
          state.put = "ok";
          if (put === "refused")
            throw new ChannexChannelError(
              "refused",
              "channel_update",
              null,
              false,
              "validation_error",
            );
          if (put === "lost") throw new ChannexChannelError("unknown", "channel_update", 504);
          const stop = [["set", true]];
          state.settings = {
            ...state.settings,
            derived_option: { ...(state.settings.derived_option as object), stop_sell: stop },
          };
          state.ratePlans = (state.ratePlans as { settings: { derived_option: object } }[]).map(
            (plan) => ({
              ...plan,
              settings: {
                ...plan.settings,
                derived_option: { ...plan.settings.derived_option, stop_sell: stop },
              },
            }),
          );
          if (put === "taken_unanswered")
            throw new ChannexChannelError("unknown", "channel_update", 504);
        },
        rateOptions: async (ratePlanId: string) => {
          const guests = ratePlanId === "cx-rate-villa" ? 4 : 2;
          return {
            primaryOccupancy: guests,
            options: Array.from({ length: guests }, (_, index) => ({
              occupancy: index + 1,
              ratePlanId: `${ratePlanId}-${index + 1}`,
            })),
          };
        },
        updateBookingCom: async (
          _channel: unknown,
          ratePlans: readonly unknown[],
          derivedOption: unknown,
        ) => {
          state.puts += 1;
          const put = state.put;
          state.put = "ok";
          if (put === "refused")
            throw new ChannexChannelError(
              "refused",
              "channel_update",
              null,
              false,
              "settings_not_ours",
            );
          if (put === "lost") throw new ChannexChannelError("unknown", "channel_update", 504);
          if (put === "not_kept") {
            state.notKept = { ratePlans: [...ratePlans], derivedOption };
            return;
          }
          state.ratePlans = [...ratePlans];
          state.settings = { ...state.settings, derived_option: derivedOption };
          if (put === "taken_unanswered")
            throw new ChannexChannelError("unknown", "channel_update", 504);
        },
        loadFutureReservations: async () => {
          state.loads += 1;
        },
        readiness: async () => state.readiness,
        activate: async () => {
          state.activations += 1;
          state.active = true;
        },
        // What "Remove this connection" asks.
        channels: async () => [
          {
            id: channelId,
            ota: "booking_com" as const,
            otaPropertyId: hotelId,
            active: state.active,
            shared: false,
            title: selfServeChannelTitle(
              "Self-serve matching",
              bookingComChannelRef(at.id, hotelId),
            ),
          },
        ],
        channelExists: async () => !state.deleted,
        deleteChannel: async () => {
          state.deleted = true;
        },
      };
      const freshness = { stale: [] as ("room" | "terms" | "finance")[] };
      const check = createChannexSelfServeCheck({
        pool: db,
        channex,
        channexGet: async (path) => {
          if (path === `/api/v1/properties/${at.external}`)
            return {
              data: {
                type: "property",
                id: at.external,
                attributes: { timezone: "Asia/Makassar", settings: {} },
              },
            };
          if (!path.startsWith("/api/v1/availability?")) throw new Error(`unexpected ${path}`);
          const free = (count: number) => Object.fromEntries(nights.map((night) => [night, count]));
          return {
            data: {
              [`cx-room-${at.rooms.deluxe}`]: free(state.free.deluxe),
              [`cx-room-${at.rooms.villa}`]: free(state.free.villa),
            },
          };
        },
        // 1 IDR in EUR.
        toEur: async () => 0.00006,
        freshness: async (propertyId) => {
          if (state.freshnessFails) throw new Error("connection terminated");
          return { propertyId, revision: 1, ...freshness };
        },
        pilotIds: () => [at.id],
        recoverBookings: async (_context, propertyId) => {
          state.recovered.push(propertyId);
        },
      });
      const pulled = () =>
        db.query(
          `INSERT INTO platform.jobs(job_key,queue_name,job_type,status,tenant_scope,property_id,
             resource_product,resource_type,resource_id,payload,job_metadata,created_at,run_after,finished_at)
           VALUES($1,'pms.channex.webhooks','channex.pull-booking-feed','succeeded','property',$2,'pms',
             'channel_booking',$3,$4,'{"truncated":false}',clock_timestamp(),'infinity',
             clock_timestamp() + interval '20 seconds')`,
          [
            randomUUID(),
            at.id,
            randomUUID(),
            { propertyId: at.id, providerPropertyId: at.external },
          ],
        );
      const channel = async () =>
        (
          await db.query<{
            phase: string;
            problem: string | null;
            applied: unknown;
            changesPending: boolean;
          }>(
            `SELECT phase, problem, applied, changes_pending AS "changesPending"
               FROM pms.channex_self_serve_channels WHERE property_id = $1`,
            [at.id],
          )
        ).rows[0]!;
      const audited = async () =>
        (
          await db.query<{ action: string }>(
            `SELECT action FROM platform.product_audit_events
              WHERE property_id = $1 AND action LIKE 'pms.channex.self_serve.go_live_check%'
              ORDER BY occurred_at, audit_key`,
            [at.id],
          )
        ).rows.map((row) => row.action.replace("pms.channex.self_serve.", ""));
      const start = async () => {
        const answer = await check.start(owner(at.user), at.id, "booking_com");
        if (answer.status !== 202) throw new Error(JSON.stringify(answer.body));
        return answer;
      };
      const going = createChannexSelfServeGoLive({
        pool: db,
        channex,
        pilotIds: () => [at.id],
        pauseStopped: async (stopped) => {
          state.alerts.push(stopped);
        },
      });
      /** The check passes: every step, with the bookings' feed read. */
      const pass = async () => {
        const started = await check.start(owner(at.user), at.id, "booking_com");
        if (started.status !== 202) throw new Error("check refused");
        for (let turn = 0; turn < 3; turn += 1) {
          if ((await check.advance(at.id, "booking_com", new Date())) === "done") break;
          await pulled();
        }
        const { body } = await check.read(at.id, "booking_com");
        if (!("check" in body) || !body.check?.canGoLive)
          throw new Error(`check didn't pass: ${JSON.stringify(body)}`);
        return body.check.checkId;
      };
      /** The set-up opened the hotel's rates (open_sales). */
      const openRates = () =>
        db.query(
          `UPDATE pms.channex_offer_targets SET sales_state = 'open', sales_state_changed_at = clock_timestamp()
            WHERE property_id = $1`,
          [at.id],
        );
      const result = async () => {
        const { body } = await check.read(at.id, "booking_com");
        if (!("check" in body)) throw new Error(body.code);
        return body;
      };
      return {
        ...at,
        state,
        channex,
        check,
        going,
        pass,
        openRates,
        freshness,
        pulled,
        channel,
        audited,
        start,
        result,
      };
    };

    it("goes through every step with sales stopped in Channex, and gets ready to go live", async () => {
      const at = await ready();
      await at.start();
      // Rooms read again, the matches sent and held, the bookings asked for: then it waits for a whole feed read.
      expect(await at.check.advance(at.id, "booking_com", now)).toBe("waiting");
      expect(at.state).toMatchObject({ puts: 1, loads: 1, active: false });
      // The bookings an earlier check couldn't place are imported again first.
      expect(at.state.recovered).toEqual([at.id]);
      // Every mapping and the channel itself say "no sales", with the markup.
      const rule = { rate: [["increase_by_percent", "15"]], stop_sell: [["set", true]] };
      expect(at.state.settings.derived_option).toEqual(rule);
      expect(at.state.ratePlans).toHaveLength(8);
      for (const mapping of at.state.ratePlans as { settings: { derived_option: unknown } }[])
        expect(mapping.settings.derived_option).toEqual(rule);
      expect(await at.channel()).toMatchObject({
        phase: "checking",
        problem: null,
        changesPending: false,
        applied: {
          markupPercent: "15",
          rooms: [
            {
              externalRoomId: "r1",
              rates: [
                { externalRateId: "a", offerId: at.offers.flex },
                { externalRateId: "b", offerId: at.offers.bb },
              ],
            },
            { externalRoomId: "r2", rates: [{ externalRateId: "c", offerId: at.offers.villa }] },
          ],
        },
      });
      expect(await at.check.advance(at.id, "booking_com", now)).toBe("waiting");
      // A whole read of the feed after Channex's answer: the bookings are in.
      await at.pulled();
      expect(await at.check.advance(at.id, "booking_com", now)).toBe("done");
      const { check } = await at.result();
      expect(check).toMatchObject({
        status: "done",
        canGoLive: true,
        blockers: [],
        rooms: { onChannel: 3, matched: 2, notSold: 1 },
        bookings: { status: "ok", imported: 0, notPlaced: [] },
        availability: {
          status: "ok",
          nights: { done: 730, total: 730 },
          through: nights[364],
          mismatchedNights: 0,
        },
        priceExample: { markupPercent: "15", channelCurrency: "EUR" },
        priceBelowMinimum: null,
        roomsWithoutPrice: [],
        roomsWithChangedOffer: [],
      });
      expect(check).not.toHaveProperty("matchesHeld");
      expect(await at.channel()).toMatchObject({ phase: "ready_to_go_live", problem: null });
      expect(at.state).toMatchObject({ puts: 1, loads: 1, active: false });
      expect(await at.audited()).toEqual([
        "go_live_check_started",
        "go_live_check_matches_sent",
        "go_live_check_matches_held",
        "go_live_check_done",
      ]);
      // Nothing is left to move.
      expect(await at.check.running()).toEqual([]);
      expect(await at.check.advance(at.id, "booking_com", now)).toBe("idle");
    });

    it("sends nothing to a channel that sells, and leaves its bookings to arrive", async () => {
      const at = await ready();
      await db.query(
        "UPDATE pms.channex_self_serve_channels SET phase = 'live', selling = true, live_since = now() WHERE property_id = $1",
        [at.id],
      );
      // A booking in Channex that the feed hasn't brought here yet: fewer free rooms there is fine for a while.
      at.state.free.villa = 0;
      await at.start();
      expect(await at.check.advance(at.id, "booking_com", now)).toBe("done");
      expect(at.state).toMatchObject({ puts: 0, loads: 0, recovered: [] });
      expect((await at.result()).check).toMatchObject({
        canGoLive: true,
        bookings: { status: "skipped", imported: 0, notPlaced: [] },
        availability: { status: "ok", mismatchedNights: 0 },
      });
      expect((await at.channel()).phase).toBe("ready_to_go_live");
      // More free rooms there than here could sell a room twice: that blocks, and the channel stays live.
      at.state.free.deluxe = 3;
      await at.start();
      expect(await at.check.advance(at.id, "booking_com", now)).toBe("done");
      expect((await at.result()).check).toMatchObject({
        blockers: ["availability_mismatch"],
        availability: { status: "mismatch", mismatchedNights: 365 },
      });
      expect((await at.channel()).phase).toBe("live");
    });

    it("counts a lost answer only once Channex shows the matches, and sends again otherwise", async () => {
      const at = await ready();
      await at.start();
      // Taken, but the answer was lost: the read-back shows it, so it counts.
      at.state.put = "taken_unanswered";
      expect(await at.check.advance(at.id, "booking_com", now)).toBe("waiting");
      expect(at.state.puts).toBe(1);
      expect((await at.channel()).applied).not.toBeNull();

      const other = await ready();
      await other.start();
      // Lost before Channex took it: the next turn sends it again.
      other.state.put = "lost";
      expect(await other.check.advance(other.id, "booking_com", now)).toBe("waiting");
      expect(other.state).toMatchObject({ puts: 1, loads: 0 });
      expect((await other.channel()).applied).toBeNull();
      expect(await other.check.advance(other.id, "booking_com", later(1))).toBe("waiting");
      expect(other.state).toMatchObject({ puts: 2, loads: 1 });
      expect((await other.channel()).applied).not.toBeNull();
    });

    it("stops with the step's problem when Channex refuses, and Retry runs the check again", async () => {
      const at = await ready();
      await at.start();
      at.state.put = "refused";
      expect(await at.check.advance(at.id, "booking_com", now)).toBe("done");
      expect(await at.channel()).toMatchObject({
        phase: "checking",
        problem: "matches_write_failed",
        applied: null,
      });
      expect((await at.result()).check).toMatchObject({
        status: "done",
        canGoLive: false,
        blockers: ["check_failed"],
      });
      expect(await at.check.running()).toEqual([]);
      // Retry imports again what an earlier check couldn't place: once, for the check that runs again.
      at.state.recovered = [];
      const retried = await at.check.retry(owner(at.user), at.id, "booking_com");
      expect(retried).toMatchObject({
        status: 202,
        body: { channel: { phase: "checking", problem: null } },
      });
      expect(await at.check.retry(owner(at.user), at.id, "booking_com")).toEqual({
        status: 409,
        body: { code: "nothing_to_retry" },
      });
      expect(at.state.recovered).toEqual([at.id]);
      expect(await at.check.advance(at.id, "booking_com", now)).toBe("waiting");
      await at.pulled();
      expect(await at.check.advance(at.id, "booking_com", now)).toBe("done");
      expect((await at.channel()).phase).toBe("ready_to_go_live");
      // The refused send was noted before it went out.
      expect(await at.audited()).toEqual([
        "go_live_check_started",
        "go_live_check_matches_sent",
        "go_live_check_stopped",
        "go_live_check_retried",
        "go_live_check_matches_sent",
        "go_live_check_matches_held",
        "go_live_check_done",
      ]);
    });

    it("waits for the booking feed only as long as the check may take", async () => {
      const at = await ready();
      await at.start();
      expect(await at.check.advance(at.id, "booking_com", now)).toBe("waiting");
      expect(await at.check.advance(at.id, "booking_com", later(29))).toBe("waiting");
      expect(await at.check.advance(at.id, "booking_com", later(31))).toBe("done");
      expect(await at.channel()).toMatchObject({ phase: "checking", problem: "step_timed_out" });
    });

    it("ends with blockers for wrong free rooms and a changed offer, and the channel goes back", async () => {
      const at = await ready();
      await at.start();
      at.state.free.villa = 0;
      // The villa's offer has breakfast now; its rate in Channex still says room only.
      await publish(
        at,
        [
          {
            room: at.rooms.deluxe,
            guests: 2,
            offers: [
              { id: "flex", meal: "room_only", terms: "free" },
              { id: "bb", meal: "breakfast", terms: "non_refundable" },
            ],
          },
          {
            room: at.rooms.villa,
            guests: 4,
            offers: [{ id: "villa", meal: "breakfast", terms: "free" }],
          },
        ],
        2,
      );
      expect(await at.check.advance(at.id, "booking_com", now)).toBe("waiting");
      await at.pulled();
      expect(await at.check.advance(at.id, "booking_com", now)).toBe("done");
      expect((await at.result()).check).toMatchObject({
        canGoLive: false,
        blockers: ["availability_mismatch", "offer_changed"],
        availability: { status: "mismatch", mismatchedNights: 365 },
        roomsWithChangedOffer: ["Garden Villa"],
      });
      expect(await at.channel()).toMatchObject({ phase: "matching", problem: null });
    });

    it("ends the check when the channel's rooms no longer fit the matches", async () => {
      const at = await ready();
      await at.start();
      // Booking.com dropped the villa's rate: its room has nothing placed any more.
      at.state.rooms = channelRooms.map((room) =>
        room.externalRoomId === "r2" ? { ...room, rates: [] } : room,
      );
      expect(await at.check.advance(at.id, "booking_com", now)).toBe("done");
      expect((await at.result()).check).toMatchObject({ blockers: ["matches_incomplete"] });
      expect(await at.channel()).toMatchObject({ phase: "matching", problem: null });
      expect(at.state.puts).toBe(0);
    });

    it("checks a paused channel like the first go live, keeping it on with no sales", async () => {
      const at = await ready();
      // Paused: still on in Channex, "no sales" on the channel and every mapping.
      await db.query(
        "UPDATE pms.channex_self_serve_channels SET phase = 'paused', selling = false, live_since = now() WHERE property_id = $1",
        [at.id],
      );
      at.state.active = true;
      await at.start();
      expect(await at.check.advance(at.id, "booking_com", now)).toBe("waiting");
      expect(at.state).toMatchObject({ puts: 1, loads: 1, active: true });
      expect(at.state.settings.derived_option).toMatchObject({ stop_sell: [["set", true]] });
      await at.pulled();
      expect(await at.check.advance(at.id, "booking_com", now)).toBe("done");
      expect((await at.result()).check).toMatchObject({
        canGoLive: true,
        bookings: { status: "ok" },
      });
      expect((await at.channel()).phase).toBe("ready_to_go_live");

      // A channel that never went live but is on in Channex: someone switched it on there.
      const other = await ready();
      other.state.active = true;
      await other.start();
      expect(await other.check.advance(other.id, "booking_com", now)).toBe("done");
      expect(await other.channel()).toMatchObject({
        phase: "checking",
        problem: "matches_write_failed",
      });
      expect(other.state.puts).toBe(0);
    });

    it("lets the owner remove a connection whose check stopped, when it never went live", async () => {
      const at = await ready();
      await at.start();
      at.state.put = "refused";
      expect(await at.check.advance(at.id, "booking_com", now)).toBe("done");
      expect((await at.channel()).problem).toBe("matches_write_failed");
      const remove = createChannexSelfServeRemove({ pool: db, channex: at.channex });
      const { rows } = await db.query<{ connectedAt: Date; hotelId: string }>(
        `SELECT created_at AS "connectedAt", ota_property_id AS "hotelId"
           FROM pms.channex_self_serve_channels WHERE property_id = $1`,
        [at.id],
      );
      const answer = await remove(owner(at.user), at.id, "booking_com", {
        ota: "booking_com",
        otaPropertyId: rows[0]!.hotelId,
        connectedAt: rows[0]!.connectedAt.toISOString(),
      });
      expect(answer).toMatchObject({ status: 200, body: { channel: { phase: "not_connected" } } });
      expect(at.state.deleted).toBe(true);
      expect(await at.result()).toEqual({ check: null });
      // A check that runs can't be removed from under it; nor can a refused start retry imports.
      const other = await ready();
      await other.start();
      const running = (
        await db.query<{ connectedAt: Date; hotelId: string }>(
          `SELECT created_at AS "connectedAt", ota_property_id AS "hotelId"
             FROM pms.channex_self_serve_channels WHERE property_id = $1`,
          [other.id],
        )
      ).rows[0]!;
      expect(
        await createChannexSelfServeRemove({ pool: db, channex: other.channex })(
          owner(other.user),
          other.id,
          "booking_com",
          {
            ota: "booking_com",
            otaPropertyId: running.hotelId,
            connectedAt: running.connectedAt.toISOString(),
          },
        ),
      ).toEqual({ status: 409, body: { code: "channel_busy" } });
      expect(other.state.deleted).toBe(false);
      expect(await other.check.start(owner(other.user), other.id, "booking_com")).toEqual({
        status: 409,
        body: { code: "channel_busy" },
      });
      expect(other.state.recovered).toEqual([other.id]);
    });

    it("sends the channel back to matching when Channex can't map what was matched", async () => {
      const at = await ready();
      at.state.guestsUnknown = true;
      await at.start();
      expect(await at.check.advance(at.id, "booking_com", now)).toBe("done");
      expect((await at.result()).check).toMatchObject({ blockers: ["matches_incomplete"] });
      expect(await at.channel()).toMatchObject({ phase: "matching", problem: null, applied: null });
      expect(at.state.puts).toBe(0);
    });

    it("sends again while Channex doesn't show the matches, until the check's time is up", async () => {
      const at = await ready();
      await at.start();
      at.state.put = "not_kept";
      expect(await at.check.advance(at.id, "booking_com", now)).toBe("waiting");
      at.state.put = "not_kept";
      expect(await at.check.advance(at.id, "booking_com", later(31))).toBe("done");
      expect(at.state.puts).toBe(2);
      expect(await at.channel()).toMatchObject({
        phase: "checking",
        problem: "matches_write_failed",
        applied: null,
      });
    });

    it("stops after its time also when its own reads keep failing", async () => {
      const at = await ready();
      await db.query(
        "UPDATE pms.channex_self_serve_channels SET phase = 'live', selling = true, live_since = now() WHERE property_id = $1",
        [at.id],
      );
      await at.start();
      at.state.freshnessFails = true;
      await expect(at.check.advance(at.id, "booking_com", now)).rejects.toThrow(
        "connection terminated",
      );
      expect((await at.channel()).problem).toBeNull();
      expect(await at.check.advance(at.id, "booking_com", later(31))).toBe("done");
      // It was live: back to live, where it can be paused or checked again.
      expect(await at.channel()).toMatchObject({ phase: "live", problem: null });
      expect((await at.result()).check).toMatchObject({
        status: "done",
        blockers: ["check_failed"],
      });
    });

    describe("go live and pause", () => {
      const mappingRules = (ratePlans: unknown[]) =>
        new Set(
          (ratePlans as { settings: { derived_option: unknown } }[]).map((mapping) =>
            JSON.stringify(mapping.settings.derived_option),
          ),
        );
      const markup = { rate: [["increase_by_percent", "15"]] };
      const closed = { ...markup, stop_sell: [["set", true]] };
      const liveSince = async (propertyId: string) =>
        (
          await db.query<{ selling: boolean; liveSince: Date | null }>(
            `SELECT selling, live_since AS "liveSince" FROM pms.channex_self_serve_channels
              WHERE property_id = $1`,
            [propertyId],
          )
        ).rows[0]!;

      it("goes live in its one order: on with no sales, bookings, prices in, then no sales off", async () => {
        const at = await ready();
        const checkId = await at.pass();
        expect(await at.going.goLive(owner(at.user), at.id, "booking_com", checkId)).toMatchObject({
          status: 202,
          body: { channel: { phase: "going_live", selling: false, pausable: false } },
        });
        // Switched on with no sales anywhere, the bookings asked for again: then the feed.
        expect(await at.going.advance(at.id, "booking_com", now)).toBe("waiting");
        expect(at.state).toMatchObject({ active: true, activations: 1, loads: 2, puts: 1 });
        expect(at.state.settings.derived_option).toEqual(closed);
        expect(mappingRules(at.state.ratePlans)).toEqual(new Set([JSON.stringify(closed)]));
        await at.pulled();
        // The rates aren't open yet: nothing sells, it waits.
        expect(await at.going.advance(at.id, "booking_com", now)).toBe("waiting");
        expect((await at.channel()).phase).toBe("going_live");
        expect((await readSelfServeChannel(db, at.id, "booking_com")).pausable).toBe(false);
        await at.openRates();
        expect(await at.going.advance(at.id, "booking_com", now)).toBe("done");
        expect(await readSelfServeChannel(db, at.id, "booking_com")).toMatchObject({
          phase: "live",
          selling: true,
          pausable: true,
        });
        expect(at.state.settings.derived_option).toEqual(markup);
        expect(mappingRules(at.state.ratePlans)).toEqual(new Set([JSON.stringify(markup)]));
        expect(at.state.ratePlans).toHaveLength(8);
        const live = await liveSince(at.id);
        expect(live.selling).toBe(true);
        expect(live.liveSince).not.toBeNull();
        expect(await at.channel()).toMatchObject({
          phase: "live",
          problem: null,
          changesPending: false,
          applied: { markupPercent: "15" },
        });
        const actions = (
          await db.query<{ action: string }>(
            `SELECT action FROM platform.product_audit_events
              WHERE property_id = $1 AND action IN ('pms.channex.self_serve.go_live_started',
                'pms.channex.self_serve.channel_switched_on', 'pms.channex.self_serve.channel_live')
              ORDER BY occurred_at`,
            [at.id],
          )
        ).rows.map((row) => row.action.replace("pms.channex.self_serve.", ""));
        expect(actions).toEqual(["go_live_started", "channel_switched_on", "channel_live"]);
        expect(await at.going.running()).toEqual([]);

        // Pause: no sales on the channel and every mapping, the channel stays on.
        expect(await at.going.pause(owner(at.user), at.id, "booking_com")).toMatchObject({
          status: 202,
          body: { channel: { phase: "pausing", selling: true } },
        });
        // No sales at once; "paused" once the go live's open send (just now) can't land any more.
        expect(await at.going.advance(at.id, "booking_com", now)).toBe("waiting");
        expect(at.state.settings.derived_option).toEqual(closed);
        expect(await at.going.advance(at.id, "booking_com", later(3))).toBe("done");
        expect(at.state.settings.derived_option).toEqual(closed);
        expect(mappingRules(at.state.ratePlans)).toEqual(new Set([JSON.stringify(closed)]));
        expect(at.state).toMatchObject({ active: true, activations: 1 });
        expect(await at.channel()).toMatchObject({ phase: "paused", problem: null });
        expect(await at.going.pause(owner(at.user), at.id, "booking_com")).toEqual({
          status: 409,
          body: { code: "not_live" },
        });

        // Live again from paused: the check, then go live, which doesn't switch it on twice.
        const again = await at.pass();
        await at.going.goLive(owner(at.user), at.id, "booking_com", again);
        expect(await at.going.advance(at.id, "booking_com", now)).toBe("waiting");
        await at.pulled();
        expect(await at.going.advance(at.id, "booking_com", now)).toBe("done");
        expect(at.state).toMatchObject({ activations: 1 });
        expect(at.state.settings.derived_option).toEqual(markup);
        expect((await at.channel()).phase).toBe("live");
      });

      /** Goes live up to the moment the open mappings go out, then lets the test decide. */
      const toTheOpenSend = async (at: Awaited<ReturnType<typeof ready>>) => {
        await at.openRates();
        await at.going.goLive(owner(at.user), at.id, "booking_com", await at.pass());
        expect(await at.going.advance(at.id, "booking_com", now)).toBe("waiting");
        await at.pulled();
      };

      it("pauses with what Channex has, also when Booking.com's rates changed since", async () => {
        const at = await ready();
        await toTheOpenSend(at);
        expect(await at.going.advance(at.id, "booking_com", now)).toBe("done");
        expect((await at.channel()).phase).toBe("live");
        // The hotel deleted the villa's rate on Booking.com: its mappings couldn't be planned again.
        at.state.villaRateGone = true;
        const reads = at.state.ratesReads;
        await at.going.pause(owner(at.user), at.id, "booking_com");
        expect(await at.going.advance(at.id, "booking_com", later(3))).toBe("done");
        expect(at.state.ratesReads).toBe(reads);
        expect(await at.channel()).toMatchObject({ phase: "paused", problem: null });
        expect(at.state.settings.derived_option).toEqual(closed);
        expect(at.state.ratePlans).toHaveLength(8);
        expect(mappingRules(at.state.ratePlans)).toEqual(new Set([JSON.stringify(closed)]));
      });

      it("lets the owner pause once the open mappings went out, even without Channex's answer", async () => {
        const at = await ready();
        await toTheOpenSend(at);
        // The open send's answer is lost, and Channex doesn't show it (yet): Booking.com may sell or not.
        at.state.put = "lost";
        expect(await at.going.advance(at.id, "booking_com", now)).toBe("waiting");
        expect(await at.channel()).toMatchObject({ phase: "going_live", problem: null });
        // The screens show Pause by `pausable`: true now, though Channex hasn't shown it selling.
        expect(await readSelfServeChannel(db, at.id, "booking_com")).toMatchObject({
          phase: "going_live",
          selling: false,
          pausable: true,
        });
        expect(await at.going.pause(owner(at.user), at.id, "booking_com")).toMatchObject({
          status: 202,
          body: { channel: { phase: "pausing", pausable: false } },
        });
        // No sales at once; "paused" only once the lost send can't land any more.
        expect(await at.going.advance(at.id, "booking_com", now)).toBe("waiting");
        expect(at.state.settings.derived_option).toEqual(closed);
        expect((await at.channel()).phase).toBe("pausing");
        expect(await at.going.advance(at.id, "booking_com", later(3))).toBe("done");
        expect(await at.channel()).toMatchObject({ phase: "paused", problem: null });
        // It counts as having been live: it may have sold.
        expect((await liveSince(at.id)).liveSince).not.toBeNull();
        expect(at.state.settings.derived_option).toEqual(closed);
      });

      it("lets the owner pause a channel that sells while its go live with changes waits", async () => {
        const at = await ready();
        await toTheOpenSend(at);
        expect(await at.going.advance(at.id, "booking_com", now)).toBe("done");
        await matching.save(owner(at.user), at.id, "booking_com", {
          markupPercent: "20",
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
        await at.going.goLive(owner(at.user), at.id, "booking_com", await at.pass());
        // A rate closed by a new version: the go live waits, and Booking.com sells on the old mappings meanwhile.
        await db.query(
          "UPDATE pms.channex_offer_targets SET sales_state = 'closed' WHERE id = $1",
          [at.offers.villa],
        );
        expect(await at.going.advance(at.id, "booking_com", now)).toBe("waiting");
        expect(await readSelfServeChannel(db, at.id, "booking_com")).toMatchObject({
          phase: "going_live",
          selling: true,
          pausable: true,
        });
        expect(await at.going.pause(owner(at.user), at.id, "booking_com")).toMatchObject({
          status: 202,
          body: { channel: { phase: "pausing" } },
        });
        expect(await at.going.advance(at.id, "booking_com", now)).toBe("done");
        expect(await at.channel()).toMatchObject({ phase: "paused", problem: null });
        expect(at.state.settings.derived_option).toEqual(closed);
        // The go live it overtook sends nothing more.
        await at.openRates();
        expect(await at.going.advance(at.id, "booking_com", now)).toBe("idle");
        expect(at.state.settings.derived_option).toEqual(closed);
      });

      it("leaves a first go live that stopped for a new check, or sends it back when its check no longer holds", async () => {
        const at = await ready();
        await at.going.goLive(owner(at.user), at.id, "booking_com", await at.pass());
        // The rates stay closed (a new version, say): it waits, then stops.
        expect(await at.going.advance(at.id, "booking_com", now)).toBe("waiting");
        await at.pulled();
        expect(await at.going.advance(at.id, "booking_com", now)).toBe("waiting");
        expect(await at.going.advance(at.id, "booking_com", later(31))).toBe("done");
        expect(await at.channel()).toMatchObject({
          phase: "going_live",
          problem: "step_timed_out",
        });
        expect(at.state.active).toBe(true);
        // Nothing sells: a new check may start, with the channel on in Channex under "no sales".
        await at.openRates();
        const again = await at.pass();
        expect((await at.channel()).phase).toBe("ready_to_go_live");
        expect(at.state.settings.derived_option).toEqual(closed);

        // Another go live stops at Channex's readiness; prices change meanwhile: Retry sends it back.
        const other = await ready();
        await other.going.goLive(owner(other.user), other.id, "booking_com", await other.pass());
        other.state.readiness = ["provider_not_accepted"];
        expect(await other.going.advance(other.id, "booking_com", now)).toBe("done");
        await publish(
          other,
          [
            {
              room: other.rooms.deluxe,
              guests: 2,
              offers: [
                { id: "flex", meal: "room_only", terms: "free" },
                { id: "bb", meal: "breakfast", terms: "non_refundable" },
              ],
            },
            {
              room: other.rooms.villa,
              guests: 4,
              offers: [{ id: "villa", meal: "room_only", terms: "free" }],
            },
          ],
          2,
        );
        expect(await other.going.retry(owner(other.user), other.id, "booking_com")).toMatchObject({
          status: 202,
          body: { channel: { phase: "matching", problem: null } },
        });
        expect(other.state.activations).toBe(0);
        expect(again).toBeTruthy();
      });

      it("refuses an old or unknown check, and a pause of a channel that doesn't sell", async () => {
        const at = await ready();
        const checkId = await at.pass();
        expect(await at.going.goLive(owner(at.user), at.id, "booking_com", randomUUID())).toEqual({
          status: 409,
          body: { code: "check_required" },
        });
        expect(await at.going.pause(owner(at.user), at.id, "booking_com")).toEqual({
          status: 409,
          body: { code: "not_live" },
        });
        // Prices published since the check: it no longer holds, and the phase goes back.
        await publish(
          at,
          [
            {
              room: at.rooms.deluxe,
              guests: 2,
              offers: [
                { id: "flex", meal: "room_only", terms: "free" },
                { id: "bb", meal: "breakfast", terms: "non_refundable" },
              ],
            },
            {
              room: at.rooms.villa,
              guests: 4,
              offers: [{ id: "villa", meal: "room_only", terms: "free" }],
            },
          ],
          2,
        );
        expect(await at.going.goLive(owner(at.user), at.id, "booking_com", checkId)).toEqual({
          status: 409,
          body: { code: "check_outdated" },
        });
        expect((await at.channel()).phase).toBe("matching");
        expect(at.state.activations).toBe(0);
      });

      it("stops while Channex has something against switching on, and Retry goes on", async () => {
        const at = await ready();
        const checkId = await at.pass();
        await at.going.goLive(owner(at.user), at.id, "booking_com", checkId);
        at.state.readiness = ["provider_not_accepted"];
        expect(await at.going.advance(at.id, "booking_com", now)).toBe("done");
        expect(await at.channel()).toMatchObject({
          phase: "going_live",
          problem: "activation_failed",
        });
        expect(at.state).toMatchObject({ active: false, activations: 0 });
        // Nothing sells, so there is nothing to pause.
        expect(await at.going.pause(owner(at.user), at.id, "booking_com")).toEqual({
          status: 409,
          body: { code: "not_live" },
        });
        at.state.readiness = [];
        // Retry as the routes offer it: whichever step stopped.
        const wired = createChannexSelfServeChannelsPort({
          pool: db,
          pilotIds: () => [at.id],
          pmsWebOrigin: "https://pms.test",
          channex: at.channex as unknown as ChannexSelfServeChannelClient,
          channexGet: async () => {
            throw new Error("not read here");
          },
          toEur: async () => null,
          freshness: async () => null,
        });
        expect(await wired.port.retry!(owner(at.user), at.id, "booking_com")).toMatchObject({
          status: 202,
          body: { channel: { phase: "going_live", problem: null } },
        });
        expect(await at.going.advance(at.id, "booking_com", now)).toBe("waiting");
        expect(at.state).toMatchObject({ active: true, activations: 1 });
      });

      it("goes live with changes on a channel that sells: no switch-on, no import, the new set out", async () => {
        const at = await ready();
        await at.openRates();
        await at.going.goLive(owner(at.user), at.id, "booking_com", await at.pass());
        await at.going.advance(at.id, "booking_com", now);
        await at.pulled();
        expect(await at.going.advance(at.id, "booking_com", now)).toBe("done");
        const since = (await liveSince(at.id)).liveSince!;
        const loads = at.state.loads;
        await matching.save(owner(at.user), at.id, "booking_com", {
          markupPercent: "20",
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
        expect(await at.channel()).toMatchObject({ phase: "live", changesPending: true });
        await at.going.goLive(owner(at.user), at.id, "booking_com", await at.pass());
        expect(await at.going.advance(at.id, "booking_com", now)).toBe("done");
        expect(at.state).toMatchObject({ loads, activations: 1 });
        expect(at.state.settings.derived_option).toEqual({ rate: [["increase_by_percent", "20"]] });
        expect(await at.channel()).toMatchObject({
          phase: "live",
          changesPending: false,
          applied: { markupPercent: "20" },
        });
        expect((await liveSince(at.id)).liveSince!.toISOString()).toBe(since.toISOString());
      });

      it("keeps a rate dropped by a go live with changes mapped with no sales, and says so in matching (VAY-2712)", async () => {
        const at = await ready();
        await at.openRates();
        await at.going.goLive(owner(at.user), at.id, "booking_com", await at.pass());
        await at.going.advance(at.id, "booking_com", now);
        await at.pulled();
        expect(await at.going.advance(at.id, "booking_com", now)).toBe("done");
        const villa = (ratePlans: unknown[]) =>
          (ratePlans as { settings: { room_type_code: string; derived_option: unknown } }[]).filter(
            (mapping) => mapping.settings.room_type_code === "r2",
          );
        expect(villa(at.state.ratePlans)).toHaveLength(4);
        const closedOnChannel = async () =>
          (await read(at.id)).channelRooms.flatMap((room) =>
            room.rates.flatMap((rate) =>
              rate.closedOnChannel ? [`${room.externalRoomId}/${rate.externalRateId}`] : [],
            ),
          );
        expect(await closedOnChannel()).toEqual([]);
        expect((await read(at.id)).channelRooms[0]!.rates[0]).toMatchObject({ readonly: false });

        // The owner stops selling the villa on Booking.com: its rate is dropped from the matches.
        const saved = async (villaRoom: string | null) => {
          const answer = await matching.save(owner(at.user), at.id, "booking_com", {
            markupPercent: "15",
            roomsReadAt: (await read(at.id)).roomsReadAt,
            rooms: [
              {
                externalRoomId: "r1",
                roomTypeId: at.rooms.deluxe,
                confirmMeals: standard(at.offers),
              },
              villaRoom
                ? {
                    externalRoomId: "r2",
                    roomTypeId: villaRoom,
                    confirmGuests: { channel: 6, room: 4 },
                  }
                : { externalRoomId: "r2", roomTypeId: null },
              { externalRoomId: "r3", roomTypeId: null },
            ],
          });
          if (answer.status !== 200) throw new Error(JSON.stringify(answer.body));
        };
        await saved(null);
        // Before the send: the next one keeps it closed, so the extranet note leaves it out.
        expect(await closedOnChannel()).toEqual(["r2/c"]);
        await at.going.goLive(owner(at.user), at.id, "booking_com", await at.pass());
        expect(await at.going.advance(at.id, "booking_com", now)).toBe("done");
        // Still mapped, every guest count with no sales and without the markup; the deluxe rates sell.
        expect(villa(at.state.ratePlans)).toHaveLength(4);
        expect(mappingRules(villa(at.state.ratePlans))).toEqual(
          new Set([JSON.stringify({ stop_sell: [["set", true]] })]),
        );
        expect(
          mappingRules(
            (at.state.ratePlans as { settings: { room_type_code: string } }[]).filter(
              (mapping) => mapping.settings.room_type_code === "r1",
            ),
          ),
        ).toEqual(new Set([JSON.stringify(markup)]));
        expect(at.state.settings.derived_option).toEqual(markup);
        const row = (
          await db.query<{ closed: unknown }>(
            `SELECT closed_on_channel AS closed FROM pms.channex_self_serve_channels WHERE property_id = $1`,
            [at.id],
          )
        ).rows[0]!;
        expect(row.closed).toEqual([{ externalRoomId: "r2", externalRateId: "c" }]);
        expect(await at.channel()).toMatchObject({ phase: "live", changesPending: false });
        expect(await closedOnChannel()).toEqual(["r2/c"]);

        // Selling the villa again maps it as planned, with the markup and no closed rate left.
        await saved(at.rooms.villa);
        expect(await closedOnChannel()).toEqual([]);
        await at.going.goLive(owner(at.user), at.id, "booking_com", await at.pass());
        expect(await at.going.advance(at.id, "booking_com", now)).toBe("done");
        expect(mappingRules(villa(at.state.ratePlans))).toEqual(new Set([JSON.stringify(markup)]));
        expect(
          (
            await db.query<{ closed: unknown }>(
              `SELECT closed_on_channel AS closed FROM pms.channex_self_serve_channels WHERE property_id = $1`,
              [at.id],
            )
          ).rows[0]!.closed,
        ).toEqual([]);
      });

      it("keeps a dropped rate closed in the check of a channel that doesn't sell (VAY-2712)", async () => {
        const at = await ready();
        await at.pass();
        expect(at.state.ratePlans).toHaveLength(8);
        await matching.save(owner(at.user), at.id, "booking_com", {
          markupPercent: "15",
          roomsReadAt: (await read(at.id)).roomsReadAt,
          rooms: [
            {
              externalRoomId: "r1",
              roomTypeId: at.rooms.deluxe,
              confirmMeals: standard(at.offers),
            },
            { externalRoomId: "r2", roomTypeId: null },
            { externalRoomId: "r3", roomTypeId: null },
          ],
        });
        await at.pass();
        // Every mapping has no sales before go live; the villa's rate stays mapped, without the markup.
        expect(at.state.ratePlans).toHaveLength(8);
        const villa = (
          at.state.ratePlans as { settings: { room_type_code: string; derived_option: unknown } }[]
        )
          .filter((mapping) => mapping.settings.room_type_code === "r2")
          .map((mapping) => mapping.settings.derived_option);
        expect(new Set(villa.map((rules) => JSON.stringify(rules)))).toEqual(
          new Set([JSON.stringify({ stop_sell: [["set", true]] })]),
        );
        expect(
          (
            await db.query<{ closed: unknown }>(
              `SELECT closed_on_channel AS closed FROM pms.channex_self_serve_channels WHERE property_id = $1`,
              [at.id],
            )
          ).rows[0]!.closed,
        ).toEqual([{ externalRoomId: "r2", externalRateId: "c" }]);
      });

      it("retries a go live whose open send went out without closing first (VAY-2712)", async () => {
        const at = await ready();
        await toTheOpenSend(at);
        // Channex answers the open send but doesn't show it, until the go live's time is up.
        at.state.put = "not_kept";
        expect(await at.going.advance(at.id, "booking_com", now)).toBe("waiting");
        at.state.put = "not_kept";
        expect(await at.going.advance(at.id, "booking_com", later(31))).toBe("done");
        expect(await at.channel()).toMatchObject({ phase: "going_live", problem: "send_failed" });
        // A go live that stops is no pause: staff aren't emailed.
        expect(at.state.alerts).toEqual([]);
        // Channex applied it late: Booking.com sells.
        at.state.ratePlans = at.state.notKept!.ratePlans;
        at.state.settings = {
          ...at.state.settings,
          derived_option: at.state.notKept!.derivedOption,
        };
        const puts = at.state.puts;
        expect((await at.going.retry(owner(at.user), at.id, "booking_com")).status).toBe(202);
        expect(await at.going.advance(at.id, "booking_com", now)).toBe("done");
        // Nothing closed it again on the way: Channex already shows the open set.
        expect(at.state.puts).toBe(puts);
        expect(at.state.settings.derived_option).toEqual(markup);
        expect(await at.channel()).toMatchObject({ phase: "live", problem: null });
      });

      it("emails staff once when a pause stops, with the hotel, the problem and the reason (VAY-2712)", async () => {
        const at = await ready();
        await toTheOpenSend(at);
        expect(await at.going.advance(at.id, "booking_com", now)).toBe("done");
        await at.going.pause(owner(at.user), at.id, "booking_com");
        at.state.put = "refused";
        expect(await at.going.advance(at.id, "booking_com", later(3))).toBe("done");
        expect(await at.channel()).toMatchObject({ phase: "pausing", problem: "pause_failed" });
        const started = (
          await db.query<{ startedAt: Date; hotelId: string }>(
            `SELECT phase_started_at AS "startedAt", ota_property_id AS "hotelId"
               FROM pms.channex_self_serve_channels WHERE property_id = $1`,
            [at.id],
          )
        ).rows[0]!;
        expect(at.state.alerts).toEqual([
          {
            propertyId: at.id,
            ota: "booking_com",
            hotelId: started.hotelId,
            problem: "pause_failed",
            reason: "validation_error",
            startedAt: started.startedAt,
          },
        ]);
        // A stopped pause isn't moved on, so nothing more is sent; Retry pauses.
        expect(await at.going.advance(at.id, "booking_com", later(4))).toBe("idle");
        expect(at.state.alerts).toHaveLength(1);
        await at.going.retry(owner(at.user), at.id, "booking_com");
        expect(await at.going.advance(at.id, "booking_com", later(5))).toBe("done");
        expect(await at.channel()).toMatchObject({ phase: "paused", problem: null });
        expect(at.state.alerts).toHaveLength(1);
      });

      it("ends a running check when the owner pauses, and a paused channel's failed check goes back to paused", async () => {
        const at = await ready();
        await at.openRates();
        await at.going.goLive(owner(at.user), at.id, "booking_com", await at.pass());
        await at.going.advance(at.id, "booking_com", now);
        await at.pulled();
        await at.going.advance(at.id, "booking_com", now);
        expect((await at.channel()).phase).toBe("live");
        // A check of the live channel runs; the owner pauses.
        await at.start();
        expect(await at.going.pause(owner(at.user), at.id, "booking_com")).toMatchObject({
          status: 202,
          body: { channel: { phase: "pausing" } },
        });
        expect((await at.result()).check).toMatchObject({
          status: "done",
          blockers: ["check_stopped"],
        });
        expect(await at.check.advance(at.id, "booking_com", now)).toBe("idle");
        expect(await at.going.advance(at.id, "booking_com", now)).toBe("done");
        expect(await at.channel()).toMatchObject({ phase: "paused", problem: null });
        // A check of the paused channel that Channex refuses: back to paused, not stuck in checking.
        await at.start();
        at.state.put = "refused";
        expect(await at.check.advance(at.id, "booking_com", now)).toBe("done");
        expect(await at.channel()).toMatchObject({ phase: "paused", problem: null });
        expect((await at.result()).check).toMatchObject({ blockers: ["check_failed"] });
      });
    });

    it("has no check for Airbnb yet", async () => {
      const at = await ready();
      expect(await at.check.start(owner(at.user), at.id, "airbnb")).toEqual({
        status: 404,
        body: { code: "self_serve_unavailable" },
      });
    });
  });
});
