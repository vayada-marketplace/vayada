import { randomUUID } from "node:crypto";
import type { RequestContext } from "@vayada/backend-auth";
import pg from "pg";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import {
  ChannexChannelError,
  type ChannexChannel,
  type ChannexSelfServeChannelClient,
} from "../integrations/channexSelfServeChannelClient.js";
import { readSelfServeChannel, readSelfServeChannelRooms } from "./channexSelfServeChannels.js";
import { createChannexSelfServeChannelsPort } from "./channexSelfServeChannelsPort.js";
import { createChannexSelfServeConnect } from "./channexSelfServeConnect.js";
import { bookingComChannelRef, selfServeChannelTitle } from "./channexSelfServeLease.js";
import { createChannexSelfServeRemove } from "./channexSelfServeRemove.js";

const url = process.env.TEST_DATABASE_URL;
if (url && !new URL(url).pathname.endsWith("_test")) throw new Error("Test database required");

const ROOMS = [
  {
    externalRoomId: "r1",
    name: "Double Room",
    maxGuests: 2,
    rates: [{ externalRateId: "a", name: "Standard", mealPlan: null, refundable: null }],
  },
];

describe.skipIf(!url)("VAY-2657 self-serve connect", () => {
  const db = new pg.Pool({ connectionString: url });
  afterAll(() => db.end());

  // Channex, as far as connect sees it: the channels it holds, and how its next answers go wrong. As the
  // real one, it allows one channel per Booking.com hotel ID, and its test fails for an ID in use.
  type Held = ChannexChannel & { property: string; hidden?: boolean; elsewhere?: boolean };
  type Create = "ok" | "lost_after" | "lost_before" | "refused" | "unavailable" | "crash";
  let held: Held[] = [];
  let creates = 0;
  let onCreate: Create = "ok";
  let hideNew = false;
  let readsDown = false;
  let downAfterCreate = false;
  let allowed = true;
  let rooms = ROOMS;
  let duringRead: (() => Promise<unknown>) | null = null;
  let titles: string[] = [];
  let links: { channelId: string | null; returnUrl: string; token: string; title: string }[] = [];
  beforeEach(() => {
    held = [];
    creates = 0;
    onCreate = "ok";
    hideNew = false;
    readsDown = false;
    downAfterCreate = false;
    duringDelete = null;
    allowed = true;
    rooms = ROOMS;
    duringRead = null;
    titles = [];
    links = [];
  });
  const reading = <T>(value: T) => {
    if (readsDown) throw new ChannexChannelError("unavailable", "read", 503);
    return value;
  };
  const readRooms = async () => {
    const during = duringRead;
    duringRead = null;
    await during?.();
    return reading(rooms);
  };
  const inUse = (hotelId: string) => held.some((channel) => channel.otaPropertyId === hotelId);
  const pilot: string[] = [];
  let onDelete: "ok" | "lost_after" | "lost_before" | "refused" = "ok";
  let duringDelete: (() => Promise<unknown>) | null = null;
  let deletes: string[] = [];
  beforeEach(() => {
    onDelete = "ok";
    deletes = [];
  });
  const channex = {
    propertyGroup: async () => reading("group"),
    channels: async (property: string) =>
      reading(held.filter((channel) => channel.property === property && !channel.hidden)),
    // As on staging: the test passes for an ID that another Channex account holds.
    testBookingCom: async (hotelId: string) =>
      reading(
        allowed && !held.some((channel) => channel.otaPropertyId === hotelId && !channel.elsewhere),
      ),
    bookingComRooms: readRooms,
    airbnbListings: readRooms,
    airbnbSignInUrl: async (
      input: Parameters<ChannexSelfServeChannelClient["airbnbSignInUrl"]>[0],
    ) => {
      links.push(input);
      return reading("https://www.airbnb.com/oauth2/auth");
    },
    createBookingCom: async ({
      externalPropertyId,
      hotelId,
      title,
    }: Parameters<ChannexSelfServeChannelClient["createBookingCom"]>[0]) => {
      creates++;
      readsDown ||= downAfterCreate;
      titles.push(title);
      // Wide enough that a second press would overlap it.
      await new Promise((resolve) => setTimeout(resolve, 50));
      if (inUse(hotelId)) throw new ChannexChannelError("refused", "channel_create", 422, true);
      if (onCreate === "refused") throw new ChannexChannelError("refused", "channel_create", 422);
      if (onCreate === "unavailable")
        throw new ChannexChannelError("unavailable", "channel_create", 403);
      if (onCreate === "lost_before") throw new ChannexChannelError("unknown", "channel_create");
      const id = randomUUID();
      held.push({
        id,
        ota: "booking_com",
        otaPropertyId: hotelId,
        active: false,
        shared: false,
        title,
        property: externalPropertyId,
        hidden: hideNew,
      });
      if (onCreate === "lost_after") throw new ChannexChannelError("unknown", "channel_create");
      // The process dies between Channex's answer and our commit.
      if (onCreate === "crash") throw new Error("process died");
      return id;
    },
    channelExists: async (id: string) => reading(held.some((channel) => channel.id === id)),
    deleteChannel: async (id: string) => {
      deletes.push(id);
      const during = duringDelete;
      duringDelete = null;
      await during?.();
      if (onDelete === "refused") throw new ChannexChannelError("refused", "channel_delete", 422);
      if (onDelete === "lost_before") throw new ChannexChannelError("unknown", "channel_delete");
      held = held.filter((channel) => channel.id !== id);
      if (onDelete === "lost_after") throw new ChannexChannelError("unknown", "channel_delete");
    },
  } satisfies Partial<ChannexSelfServeChannelClient>;
  const connect = createChannexSelfServeConnect({
    pool: db,
    pilotIds: () => pilot,
    pmsWebOrigin: "https://pms.test",
    channex,
    // Airbnb is closed for every hotel (VAY-2657); its flow stays tested.
    closed: {},
  });
  const remove = createChannexSelfServeRemove({ pool: db, channex });

  /** A hotel whose set-up is done, on its own Channex property. */
  const hotel = async (status: "done" | "running" = "done") => {
    const id = randomUUID();
    const user = randomUUID();
    const external = randomUUID();
    await db.query(
      "INSERT INTO identity.users (id, email, name, status) VALUES ($1::uuid, $2, 'VAY-2657', 'active')",
      [user, `${user}@example.com`],
    );
    await db.query(
      `INSERT INTO hotel_catalog.properties(id,public_id,display_name,lifecycle_status)
       VALUES($1::uuid,$1::text,'Hotel Sunbird','active')`,
      [id],
    );
    const claim = (
      await db.query<{ id: string }>(
        `INSERT INTO pms.channel_binding_claims(property_id,provider,external_property_id,claim_state,claim_source)
         VALUES($1,'channex',$2,'active','self_serve') RETURNING id::text`,
        [id, external],
      )
    ).rows[0]!.id;
    await db.query(
      `INSERT INTO pms.channel_connections(property_id,provider,connection_status,external_property_id)
       VALUES($1,'channex','connected',$2)`,
      [id, external],
    );
    await db.query(
      status === "done"
        ? `INSERT INTO pms.channex_self_serve_setups(property_id, step, status, started_by,
             enable_job_id, provision_job_id, claim_id, sales_opened_at)
           VALUES ($1, 'ready', 'done', $2, gen_random_uuid(), gen_random_uuid(), $3, now())`
        : `INSERT INTO pms.channex_self_serve_setups(property_id, step, status, started_by,
             enable_job_id, provision_job_id, claim_id)
           VALUES ($1, 'create_rates', 'running', $2, gen_random_uuid(), gen_random_uuid(), $3)`,
      [id, user, claim],
    );
    pilot.push(id);
    const context = { actor: { internalUserId: user } } as RequestContext;
    return { id, user, external, context };
  };
  /** The title self-serve gives the hotel's Booking.com channel. */
  const ourTitle = (property: string, hotelId: string) =>
    selfServeChannelTitle("Hotel Sunbird", bookingComChannelRef(property, hotelId));
  const hotelNumber = () => String(100_000_000 + Math.floor(Math.random() * 899_999_999));
  const channelOf = (id: string) => readSelfServeChannel(db, id, "booking_com");
  const later = (minutes: number) => new Date(Date.now() + minutes * 60_000);
  const audits = async (id: string) =>
    (
      await db.query<{ action: string; actor: string; payload: unknown }>(
        `SELECT action, actor_type AS actor, redacted_payload AS payload
           FROM platform.product_audit_events
          WHERE property_id = $1 AND action LIKE 'pms.channex.self_serve.channel%' ORDER BY occurred_at`,
        [id],
      )
    ).rows;

  it("checks a hotel ID without writing anything", async () => {
    const { id, context } = await hotel();
    const check = (hotelId: string, property = id) =>
      connect.bookingComCheck(context, property, hotelId);
    expect(await check("7742783")).toEqual({
      status: 200,
      body: {
        hotelId: "7742783",
        hotelName: null,
        roomNames: ["Double Room"],
        rooms: 1,
        rates: 1,
      },
    });
    for (const wrong of ["", "abc", "07742783", "77 42"])
      expect(await check(wrong)).toEqual({ status: 409, body: { code: "hotel_id_invalid" } });
    allowed = false;
    expect(await check("7742783")).toEqual({
      status: 409,
      body: { code: "provider_not_selected" },
    });
    readsDown = true;
    expect(await check("7742783")).toEqual({ status: 503, body: { code: "channex_unavailable" } });
    expect(await check("7742783", (await hotel("running")).id)).toEqual({
      status: 409,
      body: { code: "setup_not_ready" },
    });
    rooms = [];
    allowed = true;
    readsDown = false;
    expect(await check("7742783")).toEqual({ status: 409, body: { code: "no_rooms" } });
    expect((await channelOf(id)).phase).toBe("not_connected");
    expect(creates).toBe(0);
    // Every check is audited with who asked and what came out.
    const checks = (await audits(id)).filter((row) => row.action.endsWith("channel_checked"));
    expect(checks.map((row) => [row.actor, (row.payload as { result: string }).result])).toEqual([
      ["user", "ok"],
      ...Array.from({ length: 4 }, () => ["user", "hotel_id_invalid"]),
      ["user", "provider_not_selected"],
      ["user", "channex_unavailable"],
      ["user", "no_rooms"],
    ]);
  });

  it("connects in one press: one channel in Channex, switched off, its rooms ready to match", async () => {
    const { id, external, context } = await hotel();
    const hotelId = hotelNumber();
    const answer = await connect.bookingComConnect(context, id, hotelId);
    expect(answer).toMatchObject({
      status: 202,
      body: {
        channel: {
          phase: "matching",
          otaPropertyId: hotelId,
          selling: false,
          problem: null,
          rooms: { onChannel: 1, matched: 0, notSold: 0 },
        },
      },
    });
    expect(held).toMatchObject([{ otaPropertyId: hotelId, active: false, property: external }]);
    // Our own id is in the channel's title: only what carries it was made by us.
    const ref = (
      await db.query<{ ref: string }>(
        "SELECT create_ref::text AS ref FROM pms.channex_self_serve_channels WHERE property_id = $1",
        [id],
      )
    ).rows[0]!.ref;
    expect(titles).toEqual([`Hotel Sunbird (vayada ${ref})`]);
    expect(await readSelfServeChannelRooms(db, id, "booking_com")).toEqual(ROOMS);
    expect((await audits(id)).map((row) => [row.action.split(".").pop(), row.actor])).toEqual([
      ["channel_checked", "user"],
      ["channel_connect_started", "user"],
      ["channel_create_sent", "system"],
      ["channel_created", "system"],
      ["channel_connected", "system"],
    ]);
    expect(await connect.bookingComConnect(context, id, hotelNumber())).toEqual({
      status: 409,
      body: { code: "channel_exists" },
    });
    // The same Booking.com hotel on another vayada hotel.
    const other = await hotel();
    expect(await connect.bookingComConnect(other.context, other.id, hotelId)).toEqual({
      status: 409,
      body: { code: "hotel_id_in_use" },
    });
    expect(creates).toBe(1);
  });

  it("creates one channel when the owner presses twice at once", async () => {
    const { id, context } = await hotel();
    const hotelId = hotelNumber();
    const answers = await Promise.all([
      connect.bookingComConnect(context, id, hotelId),
      connect.bookingComConnect(context, id, hotelId),
    ]);
    expect(answers.map((item) => item.status).sort()).toEqual([202, 409]);
    expect([creates, held.length]).toEqual([1, 1]);
  });

  it("takes the channel Channex made when the create's answer was lost", async () => {
    const { id, context } = await hotel();
    onCreate = "lost_after";
    const answer = await connect.bookingComConnect(context, id, hotelNumber());
    expect(answer).toMatchObject({ status: 202, body: { channel: { phase: "connecting" } } });
    expect(await connect.running()).toContain(id);
    expect(await connect.advance(id, "booking_com")).toBe("moved");
    expect(await connect.advance(id, "booking_com")).toBe("moved");
    expect((await channelOf(id)).phase).toBe("matching");
    expect([creates, held.length]).toEqual([1, 1]);
    expect((await audits(id)).map((row) => row.action.split(".").pop())).toContain(
      "channel_adopted",
    );
  });

  it("creates again only a minute after a create Channex never took", async () => {
    const { id, context } = await hotel();
    onCreate = "lost_before";
    await connect.bookingComConnect(context, id, hotelNumber());
    onCreate = "ok";
    expect(await connect.advance(id, "booking_com")).toBe("waiting");
    expect(creates).toBe(1);
    expect(await connect.advance(id, "booking_com", later(2))).toBe("moved");
    expect([creates, held.length]).toEqual([2, 1]);
    // Both creates carry the same id.
    expect(new Set(titles).size).toBe(1);
  });

  it("takes the row back when nothing of ours is in Channex, so another hotel ID can be entered", async () => {
    const { id, context } = await hotel();
    onCreate = "lost_before";
    await connect.bookingComConnect(context, id, hotelNumber());
    // The next create is refused while the hotel ID is free: the lost one never arrived either.
    onCreate = "refused";
    const before = Date.now();
    expect(await connect.advance(id, "booking_com", later(2))).toBe("channex_refused");
    // The runner took it back, so nobody heard the answer: the list says why, and that it's news.
    const back = await channelOf(id);
    expect(back).toMatchObject({ phase: "not_connected", connectFailed: "channex_refused" });
    expect(Date.parse(back.updatedAt)).toBeGreaterThan(before - 1_000);
    onCreate = "ok";
    expect((await connect.bookingComConnect(context, id, hotelNumber())).status).toBe(202);
  });

  it("says a hotel ID is in use when another Channex account holds it, though the check passed", async () => {
    const { id, context } = await hotel();
    const hotelId = hotelNumber();
    held.push({
      id: randomUUID(),
      ota: "booking_com",
      otaPropertyId: hotelId,
      active: true,
      shared: false,
      title: "Another provider",
      property: "another-account",
      elsewhere: true,
    });
    expect(await connect.bookingComCheck(context, id, hotelId)).toMatchObject({ status: 200 });
    expect(await connect.bookingComConnect(context, id, hotelId)).toEqual({
      status: 409,
      body: { code: "hotel_id_in_use" },
    });
    expect((await channelOf(id)).phase).toBe("not_connected");
    expect([creates, held.length]).toEqual([1, 1]);
  });

  it("says a hotel ID is in use when someone else connected it right after the check", async () => {
    const { id, context } = await hotel();
    const hotelId = hotelNumber();
    duringRead = async () => {
      held.push({
        id: randomUUID(),
        ota: "booking_com",
        otaPropertyId: hotelId,
        active: true,
        shared: false,
        title: "By hand",
        property: "another-hotel",
      });
    };
    expect(await connect.bookingComConnect(context, id, hotelId)).toEqual({
      status: 409,
      body: { code: "hotel_id_in_use" },
    });
    expect((await channelOf(id)).phase).toBe("not_connected");
  });

  it("takes its own channel after the process died right after the create", async () => {
    const { id, context } = await hotel();
    const hotelId = hotelNumber();
    onCreate = "crash";
    await expect(connect.bookingComConnect(context, id, hotelId)).rejects.toThrow("process died");
    onCreate = "ok";
    // The dead step still has the row; once its lease ran out, the channel is found and kept.
    expect(await connect.advance(id, "booking_com")).toBe("idle");
    expect(await connect.advance(id, "booking_com", later(4))).toBe("moved");
    expect(await connect.advance(id, "booking_com", later(4))).toBe("moved");
    expect(await channelOf(id)).toMatchObject({ phase: "matching", otaPropertyId: hotelId });
    expect([creates, held.length]).toEqual([1, 1]);
  });

  it("never calls its own channel someone else's, however late Channex shows it", async () => {
    const { id, context } = await hotel();
    onCreate = "lost_after";
    hideNew = true;
    await connect.bookingComConnect(context, id, hotelNumber());
    onCreate = "ok";
    // Channex refuses the second create, because the first one did go through.
    expect(await connect.advance(id, "booking_com", later(2))).toBe("waiting");
    expect((await channelOf(id)).problem).toBeNull();
    expect(creates).toBe(2);
    // Still in use after the step's whole time, and nothing of ours to see: the owner isn't stuck with it.
    expect(await connect.advance(id, "booking_com", later(20))).toBe("hotel_id_in_use");
    expect(await channelOf(id)).toMatchObject({
      phase: "not_connected",
      connectFailed: "hotel_id_in_use",
    });
    // It was ours after all, and shows now: the same hotel ID finds it, and it keeps its own id.
    held[0]!.hidden = false;
    const hotelId = held[0]!.otaPropertyId!;
    expect(await connect.bookingComConnect(context, id, hotelId)).toMatchObject({
      status: 202,
      body: { channel: { phase: "matching", connectFailed: null } },
    });
    expect([creates, held.length]).toEqual([3, 1]);
    expect(held[0]!.title).toBe(ourTitle(id, hotelId));
  });

  it("clears away our own leftover for another hotel ID, so it never blocks the right one", async () => {
    const { id, context } = await hotel();
    const wrong = hotelNumber();
    const right = hotelNumber();
    onCreate = "lost_after";
    hideNew = true;
    await connect.bookingComConnect(context, id, wrong);
    onCreate = "ok";
    expect(await connect.advance(id, "booking_com", later(20))).toBe("hotel_id_in_use");
    // It shows after all, when nothing of ours points to it any more.
    held[0]!.hidden = false;
    const leftover = held[0]!.id;
    hideNew = false;
    expect(await connect.bookingComCheck(context, id, right)).toMatchObject({ status: 200 });
    expect(deletes).toEqual([]);
    // Without a clear answer nothing is created beside it; the next turn reads Channex again.
    onDelete = "lost_before";
    const before = creates;
    expect(await connect.bookingComConnect(context, id, right)).toMatchObject({
      status: 202,
      body: { channel: { phase: "connecting", problem: null } },
    });
    expect(creates).toBe(before);
    onDelete = "ok";
    expect(await connect.advance(id, "booking_com")).toBe("moved");
    expect(deletes).toEqual([leftover, leftover]);
    expect(held).toMatchObject([{ otaPropertyId: right, title: ourTitle(id, right) }]);
  });

  it("frees the owner when the answer was lost and someone else holds the hotel ID", async () => {
    const { id, context } = await hotel();
    const hotelId = hotelNumber();
    onCreate = "lost_before";
    await connect.bookingComConnect(context, id, hotelId);
    onCreate = "ok";
    held.push({
      id: randomUUID(),
      ota: "booking_com",
      otaPropertyId: hotelId,
      active: true,
      shared: false,
      title: "Someone else's",
      property: "another-account",
      elsewhere: true,
    });
    expect(await connect.advance(id, "booking_com", later(2))).toBe("waiting");
    expect(await connect.advance(id, "booking_com", later(16))).toBe("hotel_id_in_use");
    const back = await channelOf(id);
    expect(back).toMatchObject({ phase: "not_connected", connectFailed: "hotel_id_in_use" });
    // Another hotel ID connects, and the old reason is gone.
    expect(await connect.bookingComConnect(context, id, hotelNumber())).toMatchObject({
      status: 202,
      body: { channel: { phase: "matching", connectFailed: null } },
    });
  });

  it("keeps no create on record that Channex refused, also when the next read fails", async () => {
    const { id, context } = await hotel();
    const hotelId = hotelNumber();
    held.push({
      id: randomUUID(),
      ota: "booking_com",
      otaPropertyId: hotelId,
      active: true,
      shared: false,
      title: "Someone else's",
      property: "another-account",
      elsewhere: true,
    });
    downAfterCreate = true;
    expect(await connect.bookingComConnect(context, id, hotelId)).toMatchObject({
      status: 202,
      body: { channel: { phase: "connecting", problem: null } },
    });
    readsDown = downAfterCreate = false;
    expect(await connect.advance(id, "booking_com")).toBe("hotel_id_in_use");
  });

  it("stops when Channex never answers a create, and Retry goes on", async () => {
    const { id, context } = await hotel();
    onCreate = "lost_before";
    await connect.bookingComConnect(context, id, hotelNumber());
    expect(await connect.advance(id, "booking_com", later(16))).toBe("stopped");
    expect((await channelOf(id)).problem).toBe("channel_create_failed");
    onCreate = "ok";
    await connect.retryConnecting(context, id, "booking_com");
    expect(await connect.advance(id, "booking_com", later(2))).toBe("moved");
    expect(held.length).toBe(1);
  });

  it("connects a hotel whose channel an earlier try left in Channex", async () => {
    const { id, external, context } = await hotel();
    const hotelId = hotelNumber();
    held.push({
      id: randomUUID(),
      ota: "booking_com",
      otaPropertyId: hotelId,
      active: false,
      shared: false,
      title: ourTitle(id, hotelId),
      property: external,
    });
    // Booking.com's test fails for an ID in use, our own channel's too.
    expect(await connect.bookingComCheck(context, id, hotelId)).toMatchObject({ status: 200 });
    expect(await connect.bookingComConnect(context, id, hotelId)).toMatchObject({
      status: 202,
      body: { channel: { phase: "matching" } },
    });
    expect([creates, held.length]).toEqual([0, 1]);
  });

  it("gives the row back when Channex refuses a first create, and says whose fault it is", async () => {
    const { id, context } = await hotel();
    onCreate = "refused";
    // The hotel ID is still free: it's our request Channex didn't like.
    expect(await connect.bookingComConnect(context, id, hotelNumber())).toEqual({
      status: 409,
      body: { code: "channex_refused" },
    });
    expect((await channelOf(id)).phase).toBe("not_connected");
    onCreate = "ok";
    expect(await connect.bookingComConnect(context, id, hotelNumber())).toMatchObject({
      status: 202,
      body: { channel: { phase: "matching" } },
    });
  });

  it("holds no database connection while Channex answers, and loses to a newer step", async () => {
    const { id, context } = await hotel();
    const inUseNow: number[] = [];
    const watch = async () => {
      inUseNow.push(db.totalCount - db.idleCount);
    };
    // The check's own read first, then the step's.
    duringRead = async () => {
      await watch();
      duringRead = watch;
    };
    await connect.bookingComConnect(context, id, hotelNumber());
    expect((await channelOf(id)).phase).toBe("matching");
    expect(inUseNow).toEqual([0, 0]);
    // A refresh whose lease ran out while Booking.com answered writes nothing over the newer state.
    const before = await readSelfServeChannelRooms(db, id, "booking_com");
    duringRead = () =>
      db.query(
        `UPDATE pms.channex_self_serve_channels SET lease_id = gen_random_uuid()
          WHERE property_id = $1 AND ota = 'booking_com'`,
        [id],
      );
    rooms = [{ ...ROOMS[0]!, name: "Renamed" }];
    expect(await connect.refreshRooms(context, id, "booking_com")).toEqual({
      status: 409,
      body: { code: "channel_busy" },
    });
    expect(await readSelfServeChannelRooms(db, id, "booking_com")).toEqual(before);
  });

  it("stops with a problem on rooms it can't store, instead of trying forever", async () => {
    for (const unusable of [
      [ROOMS[0]!, ROOMS[0]!],
      [{ ...ROOMS[0]!, rates: [ROOMS[0]!.rates[0]!, ROOMS[0]!.rates[0]!] }],
      Array.from({ length: 1_001 }, (_, index) => ({ ...ROOMS[0]!, externalRoomId: `r${index}` })),
      [
        {
          ...ROOMS[0]!,
          rates: Array.from({ length: 200 }, (_, index) => ({
            ...ROOMS[0]!.rates[0]!,
            externalRateId: `a${index}`,
          })),
        },
      ],
    ]) {
      const { id, context } = await hotel();
      rooms = unusable;
      await connect.bookingComConnect(context, id, hotelNumber());
      expect(await channelOf(id)).toMatchObject({
        phase: "connecting",
        problem: "listings_read_failed",
      });
    }
  });

  it("doesn't blame the hotel ID when Channex turns our key away", async () => {
    const { id, context } = await hotel();
    onCreate = "unavailable";
    expect(await connect.bookingComConnect(context, id, hotelNumber())).toMatchObject({
      status: 202,
      body: { channel: { phase: "connecting", problem: null } },
    });
    expect(await connect.advance(id, "booking_com", later(16))).toBe("stopped");
    expect((await channelOf(id)).problem).toBe("channel_create_failed");
    expect(await connect.running()).not.toContain(id);
    // Retry runs the same step again.
    onCreate = "ok";
    expect(await connect.retryConnecting(context, id, "booking_com")).toMatchObject({
      status: 202,
      body: { channel: { phase: "connecting", problem: null } },
    });
    expect(await connect.advance(id, "booking_com")).toBe("moved");
    expect(held.length).toBe(1);
    expect(await connect.retryConnecting(context, id, "booking_com")).toEqual({
      status: 409,
      body: { code: "nothing_to_retry" },
    });
  });

  it("never takes over a channel made in Channex by hand, nor creates one beside it", async () => {
    const hotelId = hotelNumber();
    for (const byHand of [
      { title: "Hotel Sunbird" },
      { title: `Hotel Sunbird (vayada ${randomUUID()})` },
      // Our title for another hotel ID than the channel's.
      { otaPropertyId: hotelNumber() },
      { active: true },
      { shared: true },
    ]) {
      const { id, external, context } = await hotel();
      const channel = {
        id: randomUUID(),
        ota: "booking_com" as const,
        otaPropertyId: hotelId,
        active: false,
        shared: false,
        title: ourTitle(id, hotelId),
        property: external,
        ...byHand,
      };
      held = [channel];
      // Refused before anything is written, so the owner isn't left with a row that can only stop.
      expect(await connect.bookingComConnect(context, id, hotelId)).toEqual({
        status: 409,
        body: { code: "channel_not_ours" },
      });
      expect((await channelOf(id)).phase).toBe("not_connected");
      // Made by hand while ours was on its way: the row goes back, and that one is left alone.
      held = [];
      onCreate = "lost_before";
      await connect.bookingComConnect(context, id, hotelId);
      onCreate = "ok";
      held = [channel];
      expect(await connect.advance(id, "booking_com", later(2))).toBe("channel_not_ours");
      expect(await channelOf(id)).toMatchObject({
        phase: "not_connected",
        connectFailed: "channel_not_ours",
      });
      expect(held).toEqual([channel]);
    }
  });

  // Channex creates the channel when the owner signs in on Airbnb.
  const signedIn = (property: string, values: Partial<Held> = {}) => {
    const id = randomUUID();
    held.push({
      id,
      title: links.at(-1)?.title ?? "By hand",
      ota: "airbnb",
      otaPropertyId: null,
      active: false,
      shared: false,
      property,
      ...values,
    });
    return id;
  };
  const airbnbOf = (id: string) => readSelfServeChannel(db, id, "airbnb");
  const signIn = async (owner: Awaited<ReturnType<typeof hotel>>) => {
    const answer = await connect.airbnbSignIn(owner.context, owner.id);
    if (answer.status !== 200) throw new Error(JSON.stringify(answer.body));
    return { ...answer.body, token: links.at(-1)!.token };
  };
  type SignIn = Awaited<ReturnType<typeof signIn>>;
  const complete = (
    owner: Awaited<ReturnType<typeof hotel>>,
    from: Pick<SignIn, "attemptId"> & { token: string | null },
  ) => connect.airbnbComplete(owner.context, owner.id, from.attemptId, from.token);
  const refused = (code: string) => ({ status: 409, body: { code } });

  it("connects Airbnb when the owner comes back signed in, and again on a reload", async () => {
    const owner = await hotel();
    const started = await signIn(owner);
    expect(started.url).toBe("https://www.airbnb.com/oauth2/auth");
    expect(Date.parse(started.expiresAt) - Date.now()).toBeGreaterThan(119 * 60_000);
    expect(links[0]).toMatchObject({
      channelId: null,
      returnUrl: `https://pms.test/channel-manager/airbnb-return/${started.attemptId}`,
      title: `Hotel Sunbird (vayada ${started.attemptId})`,
    });
    // The first tab waits meanwhile.
    expect((await airbnbOf(owner.id)).phase).toBe("connecting");
    const channelId = signedIn(owner.external);
    const both = await Promise.all([complete(owner, started), complete(owner, started)]);
    for (const answer of [...both, await complete(owner, started)])
      expect(answer).toMatchObject({
        status: 202,
        body: { channel: { phase: "matching", selling: false, rooms: { onChannel: 1 } } },
      });
    expect(await readSelfServeChannelRooms(db, owner.id, "airbnb")).toEqual(ROOMS);
    expect(await connect.airbnbSignIn(owner.context, owner.id)).toEqual(refused("channel_exists"));
    // Only a hash of the token is kept, and neither it nor the sign-in page is audited.
    const stored = JSON.stringify([
      await audits(owner.id),
      (
        await db.query(
          "SELECT * FROM pms.channex_self_serve_airbnb_sign_ins WHERE property_id = $1",
          [owner.id],
        )
      ).rows,
    ]);
    expect(stored).toContain(channelId);
    expect(stored).not.toContain(started.token);
    expect(stored).not.toContain("oauth2");
  });

  it("finishes two sign-ins of the same owner, and shows a channel that comes a moment later", async () => {
    const owner = await hotel();
    const [one, two] = [await signIn(owner), await signIn(owner)];
    expect((await complete(owner, one)).status).toBe(503);
    signedIn(owner.external);
    expect((await complete(owner, one)).status).toBe(202);
    expect((await complete(owner, two)).status).toBe(202);
    // Both stay finished, also once the channel is live.
    await db.query(
      `UPDATE pms.channex_self_serve_channels SET phase = 'live', selling = true, live_since = now()
        WHERE property_id = $1 AND ota = 'airbnb'`,
      [owner.id],
    );
    held = held.map((channel) => ({ ...channel, active: true }));
    for (const attempt of [one, two])
      expect(await complete(owner, attempt)).toMatchObject({
        status: 202,
        body: { channel: { phase: "live" } },
      });
  });

  it("answers a return that isn't a finished sign-in, and never takes another hotel's", async () => {
    const owner = await hotel();
    const other = await hotel();
    const started = await signIn(owner);
    const missing = { status: 404, body: { code: "sign_in_not_found" } };
    expect(await complete(other, started)).toEqual(missing);
    expect(await complete(owner, { ...started, attemptId: randomUUID() })).toEqual(missing);
    // Cancelled on Airbnb: no token, also when an earlier sign-in left its channel behind.
    signedIn(owner.external);
    for (const token of [null, "guess"])
      expect(await complete(owner, { ...started, token })).toEqual(refused("sign_in_failed"));
    expect((await airbnbOf(owner.id)).phase).toBe("connecting");
    readsDown = true;
    expect(await complete(owner, started)).toEqual({
      status: 503,
      body: { code: "channex_unavailable" },
    });
    readsDown = false;
    rooms = [];
    expect(await complete(owner, started)).toEqual(refused("no_listings"));
    // Signing in again renews the channel that's there.
    await signIn(owner);
    expect(links.at(-1)!.channelId).toBe(held[0]!.id);
    await db.query(
      "UPDATE pms.channex_self_serve_airbnb_sign_ins SET expires_at = now() WHERE id = $1",
      [started.attemptId],
    );
    expect(await complete(owner, { ...started, token: null })).toEqual(refused("sign_in_expired"));
  });

  it("refuses an Airbnb account that another hotel already uses, whatever Channex did with it", async () => {
    const first = await hotel();
    const signed = await signIn(first);
    const channelId = signedIn(first.external);
    expect((await complete(first, signed)).status).toBe(202);
    // Channex kept the account with the first hotel only. For a moment it may just be late.
    const second = await hotel();
    const back = await signIn(second);
    expect(await complete(second, back)).toEqual({
      status: 503,
      body: { code: "channex_unavailable" },
    });
    await db.query(
      `UPDATE pms.channex_self_serve_airbnb_sign_ins
          SET returned_at = returned_at - interval '3 minutes' WHERE id = $1`,
      [back.attemptId],
    );
    expect(await complete(second, back)).toEqual(refused("account_in_use"));
    // Channex added the second hotel to the same channel.
    signedIn(second.external, { id: channelId, shared: true });
    expect(await connect.airbnbSignIn(second.context, second.id)).toEqual(
      refused("account_in_use"),
    );
    // The same channel without saying it's shared: our own row knows.
    const third = await hotel();
    const started = await signIn(third);
    signedIn(third.external, { id: channelId });
    expect(await complete(third, started)).toEqual(refused("account_in_use"));
    expect((await airbnbOf(first.id)).phase).toBe("matching");
    for (const hotelId of [second.id, third.id])
      expect((await airbnbOf(hotelId)).phase).toBe("connecting");
  });

  it("never takes over, or renews, an Airbnb channel made in Channex by hand", async () => {
    const owner = await hotel();
    const started = await signIn(owner);
    signedIn(owner.external, { title: "By hand" });
    expect(await complete(owner, started)).toEqual(refused("channel_not_ours"));
    const before = links.length;
    expect(await connect.airbnbSignIn(owner.context, owner.id)).toEqual(
      refused("channel_not_ours"),
    );
    expect(links.length).toBe(before);
  });

  it("shows Airbnb as not connected again once every sign-in ran out", async () => {
    const owner = await hotel();
    await signIn(owner);
    expect(await connect.advance(owner.id, "airbnb")).toBe("waiting");
    expect(await connect.running()).toContain(owner.id);
    expect(await connect.advance(owner.id, "airbnb", later(121))).toBe("sign_in_expired");
    expect(await airbnbOf(owner.id)).toMatchObject({
      phase: "not_connected",
      connectFailed: "sign_in_expired",
    });
    // The owner did sign in, just very late: the return still connects it.
    const late = await signIn(owner);
    await connect.advance(owner.id, "airbnb", later(121));
    signedIn(owner.external);
    expect(await complete(owner, late)).toMatchObject({
      status: 202,
      body: { channel: { phase: "matching" } },
    });
  });

  it("is wired as server.ts offers it: every built step answers, and the runner finishes a connect", async () => {
    const wired = createChannexSelfServeChannelsPort({
      pool: db,
      pilotIds: () => pilot,
      pmsWebOrigin: "https://pms.test",
      channex: channex as unknown as ChannexSelfServeChannelClient,
      channexGet: async () => {
        throw new Error("not read here");
      },
      toEur: async () => null,
      freshness: async () => null,
    });
    expect(Object.keys(wired.port).sort()).toEqual([
      "airbnbComplete",
      "airbnbSignIn",
      "bookingComCheck",
      "bookingComConnect",
      "goLive",
      "goLiveCheck",
      "list",
      "matching",
      "pause",
      "refreshRooms",
      "remove",
      "retry",
    ]);
    const owner = await hotel();
    // Airbnb is closed, on the card and at the sign-in: no link, and nothing written.
    expect(await wired.port.airbnbSignIn!(owner.context, owner.id)).toEqual(
      refused("airbnb_not_available_yet"),
    );
    expect(
      await wired.port.airbnbComplete!(owner.context, owner.id, randomUUID(), "token"),
    ).toEqual(refused("airbnb_not_available_yet"));
    expect(links).toEqual([]);
    const [bookingCom, airbnb] = await wired.port.list(owner.id);
    expect(bookingCom).toMatchObject({
      phase: "not_connected",
      connectRefusal: null,
      connectFailed: null,
    });
    expect(airbnb).toMatchObject({
      phase: "not_connected",
      connectRefusal: "airbnb_not_available_yet",
    });
    // The create's answer was lost: the runner finds the hotel, takes the channel and reads its rooms.
    onCreate = "lost_after";
    await wired.port.bookingComConnect!(owner.context, owner.id, hotelNumber());
    expect(await wired.connecting.running()).toContain(owner.id);
    await wired.connecting.advance(owner.id);
    await wired.connecting.advance(owner.id);
    const connected = await channelOf(owner.id);
    expect(connected.phase).toBe("matching");
    expect((await wired.port.matching!.read(owner.id, "booking_com")).status).toBe(200);
    // A removal isn't a failure, and it's newer than everything before it.
    expect(
      await wired.port.remove!(owner.context, owner.id, "booking_com", {
        ota: "booking_com",
        otaPropertyId: connected.otaPropertyId,
        connectedAt: connected.connectedAt!,
      }),
    ).toMatchObject({
      status: 200,
      body: { channel: { phase: "not_connected", connectFailed: null, connectRefusal: null } },
    });
    expect((await channelOf(owner.id)).updatedAt > connected.updatedAt).toBe(true);
  });

  it("reads the rooms again, and leaves everything as it was when it can't", async () => {
    const { id, context } = await hotel();
    const refresh = () => connect.refreshRooms(context, id, "booking_com");
    expect(await refresh()).toEqual({ status: 409, body: { code: "not_connected" } });
    await connect.bookingComConnect(context, id, hotelNumber());
    rooms = [
      { ...ROOMS[0]!, rates: [{ ...ROOMS[0]!.rates[0]!, name: "Standard with breakfast" }] },
    ];
    const before = (await channelOf(id)).updatedAt;
    expect(await refresh()).toEqual({ status: 200 });
    expect(await readSelfServeChannelRooms(db, id, "booking_com")).toEqual(rooms);
    expect((await channelOf(id)).updatedAt > before).toBe(true);
    const kept = rooms;
    readsDown = true;
    expect(await refresh()).toEqual({ status: 503, body: { code: "channex_unavailable" } });
    readsDown = false;
    rooms = [];
    expect(await refresh()).toEqual({ status: 503, body: { code: "channex_unavailable" } });
    expect(await readSelfServeChannelRooms(db, id, "booking_com")).toEqual(kept);
    // A passed check no longer holds; a running one isn't disturbed.
    rooms = ROOMS;
    const phase = (value: string) =>
      db.query("UPDATE pms.channex_self_serve_channels SET phase = $2 WHERE property_id = $1", [
        id,
        value,
      ]);
    await phase("ready_to_go_live");
    expect(await refresh()).toEqual({ status: 200 });
    expect((await channelOf(id)).phase).toBe("matching");
    await phase("checking");
    expect(await refresh()).toEqual({ status: 409, body: { code: "channel_busy" } });
    await phase("matching");
    // Support took the hotel's set-up back: the channel isn't read any more.
    await db.query(
      "UPDATE pms.channel_connections SET connection_status = 'disconnected' WHERE property_id = $1",
      [id],
    );
    expect(await refresh()).toEqual({ status: 409, body: { code: "not_connected" } });
  });

  describe("removing a connection before the first go live", () => {
    const connected = async () => {
      const owner = await hotel();
      const hotelId = hotelNumber();
      await connect.bookingComConnect(owner.context, owner.id, hotelId);
      const channel = held.find((item) => item.otaPropertyId === hotelId)!;
      const confirm = {
        ota: "booking_com" as const,
        otaPropertyId: hotelId,
        connectedAt: (await channelOf(owner.id)).connectedAt!,
      };
      return {
        ...owner,
        hotelId,
        channel,
        confirm,
        remove: (confirmed: Parameters<typeof remove>[3] = confirm) =>
          remove(owner.context, owner.id, "booking_com", confirmed),
      };
    };
    const set = (id: string, values: string) =>
      db.query(`UPDATE pms.channex_self_serve_channels SET ${values} WHERE property_id = $1`, [id]);

    it("deletes the channel it created and the matches, and the right hotel can be connected", async () => {
      const wrong = await connected();
      await db.query(
        `INSERT INTO pms.channex_self_serve_room_matches(property_id, ota, external_room_id, saved_by)
         VALUES ($1, 'booking_com', 'r1', $2)`,
        [wrong.id, wrong.user],
      );
      expect(await wrong.remove()).toMatchObject({
        status: 200,
        body: { channel: { phase: "not_connected", otaPropertyId: null } },
      });
      expect([deletes, held]).toEqual([[wrong.channel.id], []]);
      for (const table of ["channels", "channel_rooms", "room_matches"])
        expect(
          (
            await db.query(`SELECT 1 FROM pms.channex_self_serve_${table} WHERE property_id = $1`, [
              wrong.id,
            ])
          ).rowCount,
        ).toBe(0);
      const trail = (await audits(wrong.id)).slice(-2);
      expect(trail.map((row) => [row.action.split(".").pop(), row.actor, row.payload])).toEqual([
        [
          "channel_remove_sent",
          "user",
          { ota: "booking_com", channelId: wrong.channel.id, otaPropertyId: wrong.hotelId },
        ],
        [
          "channel_removed",
          "user",
          { ota: "booking_com", channelId: wrong.channel.id, otaPropertyId: wrong.hotelId },
        ],
      ]);
      expect(await wrong.remove()).toEqual(refused("not_connected"));
      expect(await connect.bookingComConnect(wrong.context, wrong.id, hotelNumber())).toMatchObject(
        { status: 202, body: { channel: { phase: "matching" } } },
      );
    });

    it("removes only what the owner confirmed, and nothing that ever sold", async () => {
      const owner = await connected();
      for (const other of [
        { ...owner.confirm, otaPropertyId: hotelNumber() },
        { ...owner.confirm, otaPropertyId: null },
        { ...owner.confirm, ota: "airbnb" as const },
        { ...owner.confirm, connectedAt: new Date(0).toISOString() },
      ])
        expect(await owner.remove(other)).toEqual(refused("confirmation_required"));
      await set(owner.id, "phase = 'checking'");
      expect(await owner.remove()).toEqual(refused("channel_busy"));
      for (const live of [
        "phase = 'live', selling = true, live_since = now()",
        "phase = 'paused', selling = false, live_since = now()",
        "phase = 'ready_to_go_live', selling = false, live_since = now()",
      ]) {
        await set(owner.id, live);
        expect(await owner.remove()).toEqual(refused("was_live"));
      }
      expect([deletes, held.length]).toEqual([[], 1]);
    });

    it("never deletes a channel that isn't ours, shared, switched on or another hotel's", async () => {
      for (const changed of [
        { title: "Hotel Sunbird" },
        { title: `Hotel Sunbird (vayada ${randomUUID()})` },
        { title: "(vayada x)" },
        { active: true },
        { shared: true },
        { otaPropertyId: "1" },
      ]) {
        const owner = await connected();
        held = held.map((item) => (item.id === owner.channel.id ? { ...item, ...changed } : item));
        expect(await owner.remove()).toEqual(refused("contact_support"));
        expect((await channelOf(owner.id)).phase).toBe("matching");
      }
      expect(deletes).toEqual([]);
    });

    it("tells the owner only what Channex confirms after a lost or refused delete", async () => {
      const notYet = { status: 503, body: { code: "channex_unavailable" } };
      const owner = await connected();
      for (const outcome of ["lost_before", "refused"] as const) {
        onDelete = outcome;
        expect(await owner.remove()).toEqual(notYet);
        expect((await channelOf(owner.id)).phase).toBe("matching");
      }
      readsDown = true;
      expect(await owner.remove()).toEqual(notYet);
      readsDown = false;
      // Deleted, though the answer got lost: reading Channex again shows it's gone.
      onDelete = "lost_after";
      expect((await owner.remove()).status).toBe(200);
      expect((await channelOf(owner.id)).phase).toBe("not_connected");
      // Already gone in Channex (it removes switched-off channels after a month): our row goes too.
      const gone = await connected();
      held = [];
      deletes = [];
      expect((await gone.remove()).status).toBe(200);
      expect(deletes).toEqual([]);
    });

    it("keeps the row of a channel that's no longer on this hotel but still exists", async () => {
      const owner = await connected();
      held = held.map((item) =>
        item.id === owner.channel.id ? { ...item, property: "elsewhere" } : item,
      );
      expect(await owner.remove()).toEqual(refused("contact_support"));
      expect((await channelOf(owner.id)).phase).toBe("matching");
      expect(deletes).toEqual([]);
    });

    it("removes once from two tabs at once, and finishes what a lost lease left", async () => {
      const twice = await connected();
      const answers = await Promise.all([twice.remove(), twice.remove()]);
      expect(answers.map((answer) => answer.status).sort()).toEqual([200, 409]);
      expect(deletes).toEqual([twice.channel.id]);
      // Another step took the row while Channex deleted: nothing is written over it.
      const owner = await connected();
      duringDelete = () =>
        set(owner.id, "lease_id = gen_random_uuid(), lease_until = clock_timestamp()");
      expect(await owner.remove()).toEqual(refused("channel_busy"));
      expect((await channelOf(owner.id)).phase).toBe("matching");
      expect((await owner.remove()).status).toBe(200);
      expect((await channelOf(owner.id)).phase).toBe("not_connected");
      expect(held.some((item) => item.id === owner.channel.id)).toBe(false);
    });

    it("waits while a create without an answer may still show up, then removes that channel", async () => {
      const owner = await hotel();
      const hotelId = hotelNumber();
      onCreate = "lost_after";
      hideNew = true;
      await connect.bookingComConnect(owner.context, owner.id, hotelId);
      const { connectedAt } = await channelOf(owner.id);
      const take = () =>
        remove(owner.context, owner.id, "booking_com", {
          ota: "booking_com",
          otaPropertyId: hotelId,
          connectedAt: connectedAt!,
        });
      expect(await take()).toEqual({ status: 503, body: { code: "channex_unavailable" } });
      held[0]!.hidden = false;
      expect((await take()).status).toBe(200);
      expect(held).toEqual([]);
    });

    it("removes a connect that hangs, whatever else of ours is in Channex", async () => {
      const owner = await hotel();
      const wrong = hotelNumber();
      onCreate = "lost_after";
      hideNew = true;
      await connect.bookingComConnect(owner.context, owner.id, wrong);
      onCreate = "ok";
      await connect.advance(owner.id, "booking_com", later(20));
      held[0]!.hidden = false;
      // Our leftover can't be deleted just now, so connecting the right hotel ID hangs.
      onDelete = "lost_before";
      const right = hotelNumber();
      await connect.bookingComConnect(owner.context, owner.id, right);
      const { connectedAt } = await channelOf(owner.id);
      const leftover = held[0]!.id;
      expect(
        await remove(owner.context, owner.id, "booking_com", {
          ota: "booking_com",
          otaPropertyId: right,
          connectedAt: connectedAt!,
        }),
      ).toMatchObject({ status: 200, body: { channel: { phase: "not_connected" } } });
      // The leftover isn't this connection's: it stays until the next connect.
      expect(held.map((item) => item.id)).toEqual([leftover]);
    });

    it("removes an Airbnb account, also one a later sign-in renewed, and an open sign-in", async () => {
      const owner = await hotel();
      const shown = async () => ({
        ota: "airbnb" as const,
        otaPropertyId: null,
        connectedAt: (await airbnbOf(owner.id)).connectedAt!,
      });
      const take = async () => remove(owner.context, owner.id, "airbnb", await shown());
      // Nothing in Channex yet: only our row goes.
      const open = await signIn(owner);
      expect((await take()).status).toBe(200);
      // Its link is dead: signing in on it doesn't bring the removed account back.
      signedIn(owner.external);
      expect(await complete(owner, open)).toEqual(refused("sign_in_expired"));
      held = [];
      // The first sign-in made the channel, a second one finished it: the title has the first one's id.
      const first = await signIn(owner);
      const channelId = signedIn(owner.external);
      expect((await complete(owner, await signIn(owner))).status).toBe(202);
      expect(held[0]!.title).toContain(first.attemptId);
      // The confirmation stays open in one tab; another tab removes the account and connects the right one.
      const stale = await shown();
      expect((await take()).status).toBe(200);
      expect([deletes, held]).toEqual([[channelId], []]);
      const right = await signIn(owner);
      signedIn(owner.external);
      expect((await complete(owner, right)).status).toBe(202);
      expect(await remove(owner.context, owner.id, "airbnb", stale)).toEqual(
        refused("confirmation_required"),
      );
      expect([deletes.length, held.length]).toEqual([1, 1]);
      expect((await take()).status).toBe(200);
      expect((await airbnbOf(owner.id)).phase).toBe("not_connected");
    });
  });
});
