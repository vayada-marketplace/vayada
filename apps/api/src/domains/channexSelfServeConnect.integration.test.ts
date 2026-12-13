import { randomUUID } from "node:crypto";
import type { RequestContext } from "@vayada/backend-auth";
import pg from "pg";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import {
  ChannexChannelError,
  type ChannexChannel,
} from "../integrations/channexSelfServeChannelClient.js";
import { readSelfServeChannel, readSelfServeChannelRooms } from "./channexSelfServeChannels.js";
import { createChannexSelfServeConnect } from "./channexSelfServeConnect.js";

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

describe.skipIf(!url)("VAY-2657 self-serve connect, Booking.com", () => {
  const db = new pg.Pool({ connectionString: url });
  afterAll(() => db.end());

  // Channex, as far as connect sees it: the channels it holds, and how its next answers go wrong.
  let held: (ChannexChannel & { property: string })[] = [];
  let creates = 0;
  let onCreate: "ok" | "lost_after" | "lost_before" | "refused" | "unavailable" = "ok";
  let readsDown = false;
  let allowed = true;
  beforeEach(() => {
    held = [];
    creates = 0;
    onCreate = "ok";
    readsDown = false;
    allowed = true;
  });
  const reading = <T>(value: T) => {
    if (readsDown) throw new ChannexChannelError("unavailable", "read", 503);
    return value;
  };
  const pilot: string[] = [];
  const connect = createChannexSelfServeConnect({
    pool: db,
    pilotIds: () => pilot,
    channex: {
      propertyGroup: async () => reading("group"),
      channels: async (property) =>
        reading(held.filter((channel) => channel.property === property)),
      testBookingCom: async () => reading(allowed),
      bookingComRooms: async () => reading(ROOMS),
      createBookingCom: async ({ externalPropertyId, hotelId }) => {
        creates++;
        // Wide enough that a second press would overlap it.
        await new Promise((resolve) => setTimeout(resolve, 50));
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
          property: externalPropertyId,
        });
        if (onCreate === "lost_after") throw new ChannexChannelError("unknown", "channel_create");
        return id;
      },
    },
  });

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
      body: { hotelId: "7742783", hotelName: null, rooms: 1, rates: 1 },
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
    expect((await channelOf(id)).phase).toBe("not_connected");
    expect(creates).toBe(0);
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
    expect(await readSelfServeChannelRooms(db, id, "booking_com")).toEqual(ROOMS);
    expect((await audits(id)).map((row) => [row.action.split(".").pop(), row.actor])).toEqual([
      ["channel_connect_started", "user"],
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
  });

  it("lets the owner try another hotel ID when Channex refuses this one", async () => {
    const { id, context } = await hotel();
    onCreate = "refused";
    expect(await connect.bookingComConnect(context, id, hotelNumber())).toEqual({
      status: 409,
      body: { code: "hotel_id_in_use" },
    });
    expect((await channelOf(id)).phase).toBe("not_connected");
    onCreate = "ok";
    expect(await connect.bookingComConnect(context, id, hotelNumber())).toMatchObject({
      status: 202,
      body: { channel: { phase: "matching" } },
    });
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

  it("stops, and never takes over, a channel someone already switched on in Channex", async () => {
    const { id, external, context } = await hotel();
    const hotelId = hotelNumber();
    held.push({
      id: randomUUID(),
      ota: "booking_com",
      otaPropertyId: hotelId,
      active: true,
      property: external,
    });
    expect(await connect.bookingComConnect(context, id, hotelId)).toMatchObject({
      status: 202,
      body: { channel: { phase: "connecting", problem: "channel_create_failed" } },
    });
    expect([creates, held.length]).toEqual([0, 1]);
  });
});
