import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";

import {
  lockSelfServeChannel,
  readSelfServeChannel,
  readSelfServeChannelRooms,
  readSelfServeChannels,
  readSelfServeMatches,
  replaceSelfServeChannelRooms,
  replaceSelfServeMatches,
  selfServeMatchesDocument,
  type SelfServeStoredChannelRoom,
  type SelfServeStoredMatch,
} from "./channexSelfServeChannels.js";

const url = process.env.TEST_DATABASE_URL;
if (url && !new URL(url).pathname.endsWith("_test")) throw new Error("Test database required");

// 0584: the channel rows, the channel's rooms and the owner's matches, as the steps write them.
describe.skipIf(!url)("VAY-2657 self-serve channels store", () => {
  const db = new pg.Pool({ connectionString: url });
  afterAll(() => db.end());

  const rooms: SelfServeStoredChannelRoom[] = [
    {
      externalRoomId: "r1",
      name: "Deluxe Double Room",
      maxGuests: 2,
      rates: [
        { externalRateId: "a", name: "Standard", mealPlan: null, refundable: true },
        { externalRateId: "b", name: "Non-refundable", mealPlan: null, refundable: false },
      ],
    },
    {
      externalRoomId: "r2",
      name: "Garden Villa",
      maxGuests: 4,
      rates: [{ externalRateId: "c", name: "Breakfast", mealPlan: "breakfast", refundable: null }],
    },
    { externalRoomId: "r3", name: "Budget Single", maxGuests: 1, rates: [] },
  ];

  /** A hotel with a set-up (channels need one), a room type and one published offer target. */
  const hotel = async () => {
    const id = randomUUID();
    const user = randomUUID();
    await db.query(
      "INSERT INTO identity.users (id, email, name, status) VALUES ($1::uuid, $2, 'VAY-2657', 'active')",
      [user, `${user}@example.com`],
    );
    await db.query(
      `INSERT INTO hotel_catalog.properties(id,public_id,display_name,lifecycle_status)
       VALUES($1::uuid,$1::text,'Self-serve channels','active')`,
      [id],
    );
    await db.query(
      `INSERT INTO pms.channex_self_serve_setups(property_id, step, status, started_by, enable_job_id)
       VALUES ($1, 'create_property', 'running', $2, $3)`,
      [id, user, randomUUID()],
    );
    const roomType = randomUUID();
    await db.query("INSERT INTO pms.room_types(id,property_id,name) VALUES($1,$2,'Deluxe')", [
      roomType,
      id,
    ]);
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
    const offer = (
      await db.query<{ id: string }>(
        `INSERT INTO pms.channex_offer_targets(property_id,connection_id,room_type_id,offer_id)
         VALUES($1,$2,$3,'flexible') RETURNING id::text`,
        [id, connection, roomType],
      )
    ).rows[0]!.id;
    return { id, user, roomType, offer };
  };

  const channel = async (
    propertyId: string,
    user: string,
    values: Partial<
      Record<"phase" | "selling" | "live_since" | "ota" | "ota_property_id", unknown>
    > = {},
  ) => {
    const row = {
      ota: "booking_com",
      ota_property_id: String(100_000_000 + Math.floor(Math.random() * 899_999_999)),
      phase: "matching",
      selling: false,
      live_since: null,
      ...values,
    };
    await db.query(
      `INSERT INTO pms.channex_self_serve_channels
         (property_id, ota, phase, selling, live_since, ota_property_id, ota_property_name,
          channex_channel_id, rooms_read_at, connected_by)
       VALUES ($1, $2, $3, $4, $5, $6, 'Hotel Sunbird', $7, now(), $8)`,
      [
        propertyId,
        row.ota,
        row.phase,
        row.selling,
        row.live_since,
        row.ota_property_id,
        randomUUID(),
        user,
      ],
    );
  };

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

  const save = (
    propertyId: string,
    user: string,
    matches: SelfServeStoredMatch[],
    markupPercent = "12.5",
  ) =>
    inTransaction(async (client) => {
      expect(await lockSelfServeChannel(client, propertyId, "booking_com")).not.toBeNull();
      await replaceSelfServeMatches(client, {
        propertyId,
        ota: "booking_com",
        markupPercent,
        savedBy: user,
        matches,
      });
    });

  const phaseOf = async (propertyId: string) =>
    (
      await db.query<{ phase: string; changesPending: boolean }>(
        `SELECT phase, changes_pending AS "changesPending" FROM pms.channex_self_serve_channels
          WHERE property_id = $1 AND ota = 'booking_com'`,
        [propertyId],
      )
    ).rows[0]!;

  it("reads both channels, not connected until the hotel starts one", async () => {
    const { id, user } = await hotel();
    const channels = await readSelfServeChannels(db, id);
    expect(channels.map((item) => [item.ota, item.phase, item.selling])).toEqual([
      ["booking_com", "not_connected", false],
      ["airbnb", "not_connected", false],
    ]);
    expect(channels[0]!.rooms).toEqual({ onChannel: 0, matched: 0, notSold: 0 });
    expect(await lockSelfServeChannel(db, id, "booking_com")).toBeNull();

    await channel(id, user, { ota: "airbnb", ota_property_id: null });
    const airbnb = await readSelfServeChannel(db, id, "airbnb");
    expect(airbnb).toMatchObject({
      ota: "airbnb",
      phase: "matching",
      otaPropertyId: null,
      otaPropertyName: "Hotel Sunbird",
      markupPercent: "0",
      selling: false,
      liveSince: null,
      problem: null,
    });
    expect((await readSelfServeChannel(db, id, "booking_com")).phase).toBe("not_connected");
  });

  it("keeps the rooms in the channel's order and counts matched and not sold rooms", async () => {
    const { id, user, roomType, offer } = await hotel();
    await channel(id, user);
    await inTransaction((client) => replaceSelfServeChannelRooms(client, id, "booking_com", rooms));
    expect(await readSelfServeChannelRooms(db, id, "booking_com")).toEqual(rooms);
    expect((await readSelfServeChannel(db, id, "booking_com")).rooms).toEqual({
      onChannel: 3,
      matched: 0,
      notSold: 0,
    });

    const matches: SelfServeStoredMatch[] = [
      {
        externalRoomId: "r1",
        roomTypeId: roomType,
        confirmedGuests: null,
        rates: [
          { externalRateId: "a", offerId: offer, confirmedMeal: null },
          { externalRateId: "b", offerId: null, confirmedMeal: null },
        ],
      },
      {
        externalRoomId: "r3",
        roomTypeId: null,
        confirmedGuests: null,
        rates: [],
      },
    ];
    await save(id, user, matches);
    expect(await readSelfServeMatches(db, id, "booking_com")).toEqual(matches);
    const read = await readSelfServeChannel(db, id, "booking_com");
    expect(read.rooms).toEqual({ onChannel: 3, matched: 1, notSold: 1 });
    expect(read.markupPercent).toBe("12.5");

    // A save replaces the whole set.
    await save(id, user, [matches[1]!], "0");
    expect(await readSelfServeMatches(db, id, "booking_com")).toEqual([matches[1]]);
    expect((await readSelfServeChannel(db, id, "booking_com")).markupPercent).toBe("0");
  });

  it("drops the match of a room the channel no longer has, and the placement of a rate it lost", async () => {
    const { id, user, roomType, offer } = await hotel();
    await channel(id, user);
    await inTransaction((client) => replaceSelfServeChannelRooms(client, id, "booking_com", rooms));
    await save(id, user, [
      {
        externalRoomId: "r1",
        roomTypeId: roomType,
        confirmedGuests: null,
        rates: [
          { externalRateId: "a", offerId: offer, confirmedMeal: null },
          { externalRateId: "b", offerId: offer, confirmedMeal: null },
        ],
      },
      {
        externalRoomId: "r3",
        roomTypeId: null,
        confirmedGuests: null,
        rates: [],
      },
    ]);
    const before = (await readSelfServeChannel(db, id, "booking_com")).updatedAt;
    // Read again: r3 is gone, r1 lost rate b and was renamed, r2 moved first.
    const again: SelfServeStoredChannelRoom[] = [
      rooms[1]!,
      { ...rooms[0]!, name: "Deluxe Double", rates: [rooms[0]!.rates[0]!] },
    ];
    await inTransaction((client) => replaceSelfServeChannelRooms(client, id, "booking_com", again));
    expect(await readSelfServeChannelRooms(db, id, "booking_com")).toEqual(again);
    expect(await readSelfServeMatches(db, id, "booking_com")).toEqual([
      {
        externalRoomId: "r1",
        roomTypeId: roomType,
        confirmedGuests: null,
        rates: [{ externalRateId: "a", offerId: offer, confirmedMeal: null }],
      },
    ]);
    const after = await readSelfServeChannel(db, id, "booking_com");
    expect(after.rooms).toEqual({ onChannel: 2, matched: 1, notSold: 0 });
    expect(after.updatedAt > before).toBe(true);
  });

  it("takes a saved channel back from ready to go live, to where it stood", async () => {
    const cases = [
      { values: { phase: "ready_to_go_live" }, expected: "matching" },
      {
        values: { phase: "ready_to_go_live", selling: true, live_since: new Date() },
        expected: "live",
      },
      { values: { phase: "ready_to_go_live", live_since: new Date() }, expected: "paused" },
      // Only a passed check is taken back; other phases stay.
      { values: { phase: "matching" }, expected: "matching" },
      { values: { phase: "live", selling: true, live_since: new Date() }, expected: "live" },
    ];
    for (const { values, expected } of cases) {
      const { id, user } = await hotel();
      await channel(id, user, values);
      await inTransaction((client) =>
        replaceSelfServeChannelRooms(client, id, "booking_com", rooms),
      );
      const before = (await readSelfServeChannel(db, id, "booking_com")).updatedAt;
      await save(id, user, []);
      expect((await phaseOf(id)).phase).toBe(expected);
      expect((await readSelfServeChannel(db, id, "booking_com")).updatedAt > before).toBe(true);
    }
  });

  it("marks changes pending only on a channel that was live, against what Channex has", async () => {
    const { id, user, roomType, offer } = await hotel();
    await channel(id, user, { phase: "live", selling: true, live_since: new Date() });
    await inTransaction((client) => replaceSelfServeChannelRooms(client, id, "booking_com", rooms));
    const live: SelfServeStoredMatch[] = [
      {
        externalRoomId: "r1",
        roomTypeId: roomType,
        confirmedGuests: { channel: 4, room: 3 },
        rates: [{ externalRateId: "a", offerId: offer, confirmedMeal: null }],
      },
    ];
    // What the go live wrote to Channex.
    await db.query(
      `UPDATE pms.channex_self_serve_channels SET applied = $2::jsonb, markup_percent = 10
        WHERE property_id = $1 AND ota = 'booking_com'`,
      [id, JSON.stringify(selfServeMatchesDocument("10.00", live))],
    );
    await save(id, user, live, "10");
    expect((await phaseOf(id)).changesPending).toBe(false);
    // An unsold room, or a rate no offer fits, is never mapped in Channex: nothing pending.
    await save(
      id,
      user,
      [
        {
          ...live[0]!,
          rates: [...live[0]!.rates, { externalRateId: "b", offerId: null, confirmedMeal: null }],
        },
        {
          externalRoomId: "r3",
          roomTypeId: null,
          confirmedGuests: null,
          rates: [],
        },
      ],
      "10",
    );
    expect((await phaseOf(id)).changesPending).toBe(false);
    await save(id, user, live, "15");
    expect((await phaseOf(id)).changesPending).toBe(true);
    expect((await readSelfServeChannel(db, id, "booking_com")).changesPending).toBe(true);
    // Back to what Channex has: nothing pending.
    await save(id, user, live, "10");
    expect((await phaseOf(id)).changesPending).toBe(false);

    // Before the first go live nothing is ever pending.
    const first = await hotel();
    await channel(first.id, first.user);
    await inTransaction((client) =>
      replaceSelfServeChannelRooms(client, first.id, "booking_com", rooms),
    );
    await save(first.id, first.user, [], "20");
    expect((await phaseOf(first.id)).changesPending).toBe(false);
  });

  it("refuses rows that break the phase rules, and one Booking.com hotel on two hotels", async () => {
    const { id, user } = await hotel();
    const refused = async (values: Parameters<typeof channel>[2], pattern: RegExp) =>
      expect(channel(id, user, values)).rejects.toThrow(pattern);
    await refused({ phase: "paused", selling: true, live_since: new Date() }, /paused/);
    await refused({ phase: "live", selling: false, live_since: new Date() }, /channels_live/);
    await refused({ phase: "matching", live_since: new Date() }, /first_live/);
    await refused({ phase: "pausing", selling: true }, /channels_selling/);
    await refused({ ota_property_id: "abc" }, /hotel_id/);
    await refused({ ota: "airbnb", ota_property_id: "123" }, /hotel_id/);
    // A Booking.com row always has its hotel ID, written one way (no leading zero).
    await refused({ ota_property_id: null }, /hotel_id/);
    await refused({ ota_property_id: "07742783" }, /hotel_id/);
    await refused({ phase: "not_connected" }, /phase_check/);

    const hotelId = String(100_000_000 + Math.floor(Math.random() * 899_999_999));
    await channel(id, user, { ota_property_id: hotelId });
    const other = await hotel();
    await expect(channel(other.id, other.user, { ota_property_id: hotelId })).rejects.toThrow(
      /booking_com_hotel/,
    );
    // A channel needs the hotel's self-serve set-up.
    await expect(
      db.query(
        `INSERT INTO pms.channex_self_serve_channels(property_id, ota, phase, connected_by)
         VALUES ($1, 'airbnb', 'connecting', $2)`,
        [randomUUID(), user],
      ),
    ).rejects.toThrow(/foreign key/);
  });

  it("refuses an empty read or a room read twice, and keeps names exactly as read", async () => {
    const { id, user } = await hotel();
    await channel(id, user);
    await inTransaction((client) => replaceSelfServeChannelRooms(client, id, "booking_com", rooms));
    await expect(
      inTransaction((client) => replaceSelfServeChannelRooms(client, id, "booking_com", [])),
    ).rejects.toThrow(/empty/);
    await expect(
      inTransaction((client) =>
        replaceSelfServeChannelRooms(client, id, "booking_com", [rooms[0]!, rooms[0]!]),
      ),
    ).rejects.toThrow(/twice/);
    // The refused reads changed nothing.
    expect(await readSelfServeChannelRooms(db, id, "booking_com")).toEqual(rooms);

    const quoted: SelfServeStoredChannelRoom[] = [
      {
        externalRoomId: 'r"1\\',
        name: 'King\'s "Suite" \\ {sea}',
        maxGuests: null,
        rates: [{ externalRateId: 'a"', name: 'B&B, "flex" \\', mealPlan: null, refundable: null }],
      },
    ];
    await inTransaction((client) =>
      replaceSelfServeChannelRooms(client, id, "booking_com", quoted),
    );
    expect(await readSelfServeChannelRooms(db, id, "booking_com")).toEqual(quoted);
  });

  it("ends a confirmation when what the owner confirmed changed", async () => {
    const { id, user, roomType, offer } = await hotel();
    await channel(id, user, { phase: "live", selling: true, live_since: new Date() });
    const read = (next: SelfServeStoredChannelRoom[]) =>
      inTransaction((client) => replaceSelfServeChannelRooms(client, id, "booking_com", next));
    const counts = { channel: 4, room: 3 };
    const confirmed = async () => {
      const [match] = await readSelfServeMatches(db, id, "booking_com");
      return [match!.confirmedGuests, ...match!.rates.map((rate) => rate.confirmedMeal)];
    };
    const room: SelfServeStoredChannelRoom = {
      ...rooms[1]!,
      rates: [
        { externalRateId: "c", name: "Standard", mealPlan: null, refundable: null },
        { externalRateId: "d", name: "Saver", mealPlan: null, refundable: null },
      ],
    };
    await read([room]);
    const saved: SelfServeStoredMatch = {
      externalRoomId: room.externalRoomId,
      roomTypeId: roomType,
      confirmedGuests: { channel: 4, room: 3 },
      rates: [
        { externalRateId: "c", offerId: offer, confirmedMeal: "room_only" },
        { externalRateId: "d", offerId: offer, confirmedMeal: "breakfast" },
      ],
    };
    // Channex never sees a confirmation: it isn't a change to send.
    await db.query(
      `UPDATE pms.channex_self_serve_channels SET applied = $2::jsonb
        WHERE property_id = $1 AND ota = 'booking_com'`,
      [
        id,
        JSON.stringify(
          selfServeMatchesDocument("0", [
            { ...saved, rates: saved.rates.map((rate) => ({ ...rate, confirmedMeal: null })) },
          ]),
        ),
      ],
    );
    await save(id, user, [saved], "0");
    expect(await readSelfServeMatches(db, id, "booking_com")).toEqual([saved]);
    expect((await phaseOf(id)).changesPending).toBe(false);
    // The room renamed and its rates in another order: everything confirmed still holds.
    await read([{ ...room, name: "Villa", rates: [room.rates[1]!, room.rates[0]!] }]);
    expect(await confirmed()).toEqual([counts, "room_only", "breakfast"]);
    // Booking.com now sells it for six: the counts stay as confirmed, and no longer match.
    await read([{ ...room, maxGuests: 6 }]);
    expect(await confirmed()).toEqual([counts, "room_only", "breakfast"]);
    // One rate has a new name: only its confirmation ends.
    await read([
      {
        ...room,
        maxGuests: 6,
        rates: [{ ...room.rates[0]!, name: "Standard, breakfast included" }, room.rates[1]!],
      },
    ]);
    expect(await confirmed()).toEqual([counts, null, "breakfast"]);

    await expect(
      db.query(
        `UPDATE pms.channex_self_serve_room_matches SET confirmed_room_guests = NULL
          WHERE property_id = $1`,
        [id],
      ),
    ).rejects.toThrow(/room_matches_guests/);
    // Meals are one of the five kinds, and belong to an offer.
    const refused = (rate: Partial<SelfServeStoredMatch["rates"][number]>) =>
      save(id, user, [{ ...saved, rates: [{ ...saved.rates[0]!, ...rate }] }]);
    await expect(refused({ offerId: null })).rejects.toThrow(/rate_matches_confirmed/);
    await expect(refused({ confirmedMeal: "brunch" as never })).rejects.toThrow(/confirmed_meal/);
  });

  it("stores when the rooms were read to the millisecond, as the screens send it back", async () => {
    const { id, user } = await hotel();
    await channel(id, user);
    await inTransaction((client) => replaceSelfServeChannelRooms(client, id, "booking_com", rooms));
    const row = await lockSelfServeChannel(db, id, "booking_com");
    const micros = (
      await db.query<{ micros: number }>(
        `SELECT extract(microseconds FROM rooms_read_at)::int % 1000 AS micros
           FROM pms.channex_self_serve_channels WHERE property_id = $1 AND ota = 'booking_com'`,
        [id],
      )
    ).rows[0]!.micros;
    expect(micros).toBe(0);
    // The ISO text the screen gets back names the same instant.
    const sent = row!.roomsReadAt!.toISOString();
    expect(new Date(sent).getTime()).toBe(row!.roomsReadAt!.getTime());
  });

  it("recomputes changes pending when a new read drops a live channel's match", async () => {
    const { id, user, roomType, offer } = await hotel();
    await channel(id, user, { phase: "live", selling: true, live_since: new Date() });
    await inTransaction((client) => replaceSelfServeChannelRooms(client, id, "booking_com", rooms));
    const live: SelfServeStoredMatch[] = [
      {
        externalRoomId: "r1",
        roomTypeId: roomType,
        confirmedGuests: null,
        rates: [{ externalRateId: "a", offerId: offer, confirmedMeal: null }],
      },
      {
        externalRoomId: "r3",
        roomTypeId: null,
        confirmedGuests: null,
        rates: [],
      },
    ];
    await db.query(
      `UPDATE pms.channex_self_serve_channels SET applied = $2::jsonb
        WHERE property_id = $1 AND ota = 'booking_com'`,
      [id, JSON.stringify(selfServeMatchesDocument("0", live))],
    );
    await save(id, user, live, "0");
    expect((await phaseOf(id)).changesPending).toBe(false);
    // Booking.com no longer has r3. It was never sold there, so nothing on the channel changes.
    await inTransaction((client) =>
      replaceSelfServeChannelRooms(client, id, "booking_com", rooms.slice(0, 2)),
    );
    expect((await phaseOf(id)).changesPending).toBe(false);
    // r1 is gone too: the sold set now differs from what Channex has.
    await inTransaction((client) =>
      replaceSelfServeChannelRooms(client, id, "booking_com", rooms.slice(1, 2)),
    );
    expect((await phaseOf(id)).changesPending).toBe(true);
  });

  it("keeps an Airbnb sign-in to its hotel, with the token only as a hash", async () => {
    const { id, user } = await hotel();
    const signIn = (values: Record<string, unknown> = {}) => {
      const row = {
        token_hash: "a".repeat(64),
        channex_channel_id: null,
        completed_at: null,
        failure_code: null,
        ...values,
      };
      return db.query(
        `INSERT INTO pms.channex_self_serve_airbnb_sign_ins
           (id, property_id, started_by, token_hash, expires_at, channex_channel_id, completed_at, failure_code)
         VALUES ($1, $2, $3, $4, now() + interval '2 hours', $5, $6, $7)`,
        [
          randomUUID(),
          id,
          user,
          row.token_hash,
          row.channex_channel_id,
          row.completed_at,
          row.failure_code,
        ],
      );
    };
    const hash = (character: string) => character.repeat(64);
    await signIn({ token_hash: hash("b") });
    await expect(signIn({ token_hash: "plain-token" })).rejects.toThrow(/token_hash/);
    await expect(signIn({ token_hash: hash("b") })).rejects.toThrow(/token_hash/);
    // Completed means a channel came back, and never with a failure.
    await expect(signIn({ token_hash: hash("c"), completed_at: new Date() })).rejects.toThrow(
      /sign_ins_done/,
    );
    await expect(
      signIn({
        token_hash: hash("d"),
        completed_at: new Date(),
        channex_channel_id: randomUUID(),
        failure_code: "sign_in_failed",
      }),
    ).rejects.toThrow(/sign_ins_outcome/);
    await signIn({ token_hash: hash("e"), failure_code: "sign_in_failed" });
  });
});
