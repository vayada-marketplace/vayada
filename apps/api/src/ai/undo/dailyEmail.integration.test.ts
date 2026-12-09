import { createHash, randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  createHotelSetupOrdinaryLoginFixture,
  type HotelSetupOrdinaryLoginFixture,
} from "../../hotelSetupOrdinaryLogin.fixture.js";
import type { AiConnectionOwnerEmailDelivery } from "../mcp/connectionUpkeep.js";
import { createAiChangeDailyEmail } from "./dailyEmail.js";

const url = process.env["TEST_DATABASE_URL"];
const CLAUDE = "https://claude.ai/oauth/mcp-oauth-client-metadata";
const CHATGPT = "https://chatgpt.com/oauth/client.json";
/** Sun 6 Dec 2026, 07:30 in Berlin (UTC+1): the email about Sat 5 Dec is due. */
const DUE = new Date("2026-12-06T06:30:00Z");
const berlin = (day: string, time: string) => new Date(`2026-12-${day}T${time}:00+01:00`);
const minutes = (at: Date, count: number) => new Date(at.getTime() + count * 60_000);

type Sent = Parameters<AiConnectionOwnerEmailDelivery["send"]>[0];

// VAY-2559: the job runs as `vayada_next_api_runtime` does in production, through the test login
// that mirrors its grants (it reads rooms, booking numbers and blocks); the seed runs as the owner.
describe.skipIf(!url)("The owner's daily email of AI changes on PostgreSQL (VAY-2559)", () => {
  const admin = new pg.Pool({ connectionString: url ?? "postgresql://disabled" });
  const tag = randomUUID().slice(0, 8);
  const org = randomUUID();
  const otherOrg = randomUUID();
  const hotel = randomUUID();
  const otherHotel = randomUUID();
  // The other account's first hotel (made earlier, no AI changes): its time zone is the account's.
  const firstHotel = randomUUID();
  const roomType = randomUUID();
  const room7 = randomUUID();
  const room12 = randomUUID();
  const booking = randomUUID();
  const block = randomUUID();
  const reference = `TEST-${tag}`;
  const person = (name: string, fullName: string | null) => ({
    id: randomUUID(),
    email: `${tag}-${name}@example.test`,
    name: fullName,
  });
  const owner = person("owner", "Olivia Owner");
  const owner2 = person("owner2", null);
  const formerOwner = person("former", "Fiona Former");
  const staff = person("staff", "Sam Staff");
  const otherOwner = person("other", "Otto Other");
  const everyone = [owner, owner2, formerOwner, staff, otherOwner];
  let fixture: HotelSetupOrdinaryLoginFixture;
  let runtime: pg.Pool;
  let sent: Sent[];
  let failFor: Set<string>;
  const delivery: AiConnectionOwnerEmailDelivery = {
    async send(input) {
      if (failFor.has(input.to)) throw new Error("provider down");
      sent.push(input);
    },
  };
  const job = (at: Date) =>
    createAiChangeDailyEmail({
      pool: runtime,
      delivery,
      pmsOrigin: "https://pms.vayada.test",
      now: () => at,
    })();

  /** One AI change row, as the executor leaves it. */
  async function change(input: {
    action: string;
    args: Record<string, unknown>;
    at: Date;
    by?: { id: string };
    surface?: "mcp" | "in_app";
    client?: string;
    status?: "done" | "failed" | "closed";
    errorCode?: string;
    undoes?: string;
    organizationId?: string;
    propertyId?: string;
    /** A done change's answer (default `{ ok: true }`). */
    result?: unknown;
  }): Promise<string> {
    const id = randomUUID();
    const surface = input.surface ?? "mcp";
    const status = input.status ?? "done";
    await admin.query(
      `INSERT INTO platform.ai_operations
         (id, organization_id, property_id, user_id, surface, connection_id, conversation_id,
          client, action, action_version, action_group, business_key, arguments, status,
          close_reason, error_code, result, started_at, finished_at, created_at,
          undoes_operation_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 1, $10, $11, $12::jsonb, $13, $14, $15, $16,
               $17, $18, $19, $20)`,
      [
        id,
        input.organizationId ?? org,
        input.propertyId ?? hotel,
        (input.by ?? staff).id,
        surface,
        surface === "mcp" ? randomUUID() : null,
        surface === "in_app" ? randomUUID() : null,
        input.client ?? (surface === "mcp" ? CLAUDE : "in_app_assistant"),
        input.action,
        input.undoes ? "do" : "ask",
        createHash("sha256").update(id).digest("hex"),
        JSON.stringify({ propertyId: input.propertyId ?? hotel, ...input.args }),
        status,
        status === "closed" ? "declined" : null,
        status === "failed" ? (input.errorCode ?? "gave_up") : null,
        status === "done" ? JSON.stringify(input.result ?? { ok: true }) : null,
        status === "closed" ? null : minutes(input.at, -1),
        input.at,
        minutes(input.at, -2),
        input.undoes ?? null,
      ],
    );
    return id;
  }

  beforeAll(async () => {
    for (const [id, name] of [
      [org, `Alpenrose ${tag}`],
      [otherOrg, `Other ${tag}`],
    ] as const)
      await admin.query(
        `INSERT INTO identity.organizations (id, kind, name, slug, status)
         VALUES ($1::uuid, 'hotel_group', $2, $2, 'active')`,
        [id, name],
      );
    for (const who of everyone)
      await admin.query(`INSERT INTO identity.users (id, email, name) VALUES ($1, $2, $3)`, [
        who.id,
        who.email,
        who.name,
      ]);
    for (const [orgId, who, role, status] of [
      [org, owner, "hotel_owner", "active"],
      [org, owner2, "hotel_owner", "active"],
      [org, formerOwner, "hotel_owner", "inactive"],
      [org, staff, "front_desk", "active"],
      [otherOrg, otherOwner, "hotel_owner", "active"],
    ] as const)
      await admin.query(
        `INSERT INTO identity.organization_memberships
           (organization_id, user_id, status, role_key, access_origin, property_access_mode)
         VALUES ($1, $2, $3, $4, 'agency', 'all')`,
        [orgId, who.id, status, role],
      );
    for (const [id, name] of [
      [hotel, `Alpenrose Munich ${tag}`],
      [otherHotel, `Other hotel ${tag}`],
    ] as const)
      await admin.query(
        `INSERT INTO hotel_catalog.properties (id, public_id, display_name)
         VALUES ($1::uuid, $1::text, $2)`,
        [id, name],
      );
    await admin.query(
      `INSERT INTO hotel_catalog.properties (id, public_id, display_name, created_at)
       VALUES ($1::uuid, $1::text, $2, '2026-01-01T00:00:00Z')`,
      [firstHotel, `First hotel ${tag}`],
    );
    await admin.query(
      `INSERT INTO hotel_catalog.property_locations (property_id, timezone)
       VALUES ($1, 'Europe/Berlin'), ($2, 'Asia/Makassar'), ($3, 'Asia/Tokyo')`,
      [hotel, otherHotel, firstHotel],
    );
    await admin.query(
      `INSERT INTO identity.organization_resource_links
         (organization_id, product, resource_type, resource_id, relationship)
       VALUES ($1, 'pms', 'pms_property', $2, 'owner'), ($1, 'pms', 'pms_property', $3, 'owner')`,
      [otherOrg, firstHotel, otherHotel],
    );
    await admin.query(
      `INSERT INTO pms.room_types (
         id, property_id, name, description, occupancy_limits, room_attributes, active
       ) VALUES ($1, $2, 'Deluxe', '', '{"total":2,"adults":2,"children":0}'::jsonb,
         '{"beds":[{"type":"queen","quantity":1}],"bedrooms":1,"bathrooms":1,
           "bathroomType":"private","size":{"value":20,"unit":"sqm"}}'::jsonb, TRUE)`,
      [roomType, hotel],
    );
    for (const [id, number] of [
      [room7, "7"],
      [room12, "12"],
    ] as const)
      await admin.query(
        `INSERT INTO pms.rooms
           (id, property_id, room_type_id, room_number, status, operational_label_status)
         VALUES ($1, $2, $3, $4, 'available', 'verified')`,
        [id, hotel, roomType, number],
      );
    await admin.query(
      `INSERT INTO booking.guest_bookings
         (id, property_id, public_reference, source_system, source_booking_id, lifecycle_status,
          check_in, check_out, adults, currency, total_amount, balance_amount, booking_metadata,
          booking_channel, direct_booking_source)
       VALUES ($1, $2, $3, 'pms', $3, 'confirmed', '2026-12-05', '2026-12-07', 2, 'EUR', 300,
               300, '{}'::jsonb, 'direct', 'walk_in')`,
      [booking, hotel, reference],
    );
    await admin.query(
      `INSERT INTO booking.booking_guests (guest_booking_id, guest_role, first_name, last_name, email)
       VALUES ($1, 'booker', 'Maria', 'Keller', 'maria@example.test')`,
      [booking],
    );
    await admin.query(
      `INSERT INTO pms.room_blocks (id, property_id, room_type_id, room_id, starts_on, ends_on, reason)
       VALUES ($1, $2, $3, $4, '2026-12-12', '2026-12-13', 'Painting')`,
      [block, hotel, roomType, room12],
    );

    // Sat 5 Dec in Berlin, as on the design page.
    const status = await change({
      action: "room_status_set",
      args: { roomTypeId: roomType, roomUnitId: room7, changes: { status: "available" } },
      at: berlin("05", "09:12"),
      client: CHATGPT,
    });
    await change({
      action: "room_status_set",
      args: { roomTypeId: roomType, roomUnitId: room7, changes: { status: "maintenance" } },
      at: berlin("05", "09:30"),
      by: owner,
      surface: "in_app",
      undoes: status,
    });
    // A price change, undone; 2 of its prices a person changed since stayed (VAY-2641).
    const prices = await change({
      action: "prices_change",
      args: { from: "2026-12-12", through: "2026-12-16" },
      at: berlin("05", "11:00"),
      result: { revision: 4, replayed: false, prices: 10, minStay: 0 },
    });
    await change({
      action: "prices_change_undo",
      args: { baseRevision: 3, changeRevision: 4, chargesStatement: false },
      at: berlin("05", "11:20"),
      by: owner,
      surface: "in_app",
      undoes: prices,
      result: { revision: 5, replayed: false, restored: 8, kept: 2, keptCells: [] },
    });
    await change({
      action: "room_block_create",
      args: {
        roomTypeId: roomType,
        roomIds: [room12],
        startsOn: "2026-12-12",
        endsOn: "2026-12-14",
      },
      at: berlin("05", "14:05"),
      by: owner,
      surface: "in_app",
    });
    await change({
      action: "booking_note_add",
      args: { guestBookingId: booking, body: "Maria Keller is allergic to nuts" },
      at: berlin("05", "16:20"),
      surface: "in_app",
    });
    await change({
      action: "booking_check_in",
      args: { guestBookingId: booking, assignmentId: randomUUID(), expectedVersion: "v1" },
      at: berlin("05", "17:30"),
      status: "failed",
    });
    const release = await change({
      action: "room_block_release",
      args: { blockId: block, expectedVersion: "v1" },
      at: berlin("05", "18:02"),
    });
    const undo = await change({
      action: "room_block_create",
      args: {
        roomTypeId: roomType,
        roomIds: [room12],
        startsOn: "2026-12-12",
        endsOn: "2026-12-13",
      },
      at: berlin("05", "18:10"),
      undoes: release,
    });
    await change({
      action: "room_block_release",
      args: { blockId: randomUUID(), expectedVersion: "v2" },
      at: berlin("05", "18:15"),
      undoes: undo,
    });
    // Not in the email: a "no", a change that failed, and changes of other days and accounts.
    await change({
      action: "thread_mark_done",
      args: { threadId: randomUUID() },
      at: berlin("05", "10:00"),
      status: "closed",
    });
    await change({
      action: "thread_reopen",
      args: { threadId: randomUUID() },
      at: berlin("05", "10:05"),
      status: "failed",
      errorCode: "route_failed",
    });
    await change({
      action: "thread_reopen",
      args: { threadId: randomUUID() },
      at: berlin("04", "23:30"),
    });
    await change({
      action: "thread_reopen",
      args: { threadId: randomUUID() },
      at: berlin("06", "00:30"),
    });
    // The other account's change names a room of this account's hotel: its number never shows.
    await change({
      action: "room_status_set",
      args: { roomTypeId: roomType, roomUnitId: room12, changes: { status: "maintenance" } },
      at: berlin("05", "12:00"),
      by: otherOwner,
      organizationId: otherOrg,
      propertyId: otherHotel,
    });

    fixture = await createHotelSetupOrdinaryLoginFixture(admin, url!);
    runtime = new pg.Pool({ connectionString: fixture.connectionString });
  });

  beforeEach(() => {
    sent = [];
    failFor = new Set();
  });

  afterAll(async () => {
    try {
      await runtime?.end();
      if (fixture) await fixture.drop();
      if (url) {
        const orgs = [org, otherOrg];
        await admin.query(
          `DELETE FROM platform.ai_change_daily_emails WHERE organization_id = ANY($1::uuid[])`,
          [orgs],
        );
        await admin.query(
          `DELETE FROM platform.ai_operations WHERE organization_id = ANY($1::uuid[]) AND undoes_operation_id IS NOT NULL`,
          [orgs],
        );
        await admin.query(
          `DELETE FROM platform.ai_operations WHERE organization_id = ANY($1::uuid[])`,
          [orgs],
        );
        await admin.query(`DELETE FROM pms.room_blocks WHERE id = $1`, [block]);
        await admin.query(`DELETE FROM booking.booking_guests WHERE guest_booking_id = $1`, [
          booking,
        ]);
        await admin.query(`DELETE FROM booking.guest_bookings WHERE id = $1`, [booking]);
        await admin.query(`DELETE FROM pms.rooms WHERE id = ANY($1::uuid[])`, [[room7, room12]]);
        await admin.query(`DELETE FROM pms.room_types WHERE id = $1`, [roomType]);
        await admin.query(
          `DELETE FROM identity.organization_resource_links WHERE organization_id = ANY($1::uuid[])`,
          [orgs],
        );
        await admin.query(
          `DELETE FROM hotel_catalog.property_locations WHERE property_id = ANY($1::uuid[])`,
          [[hotel, otherHotel, firstHotel]],
        );
        await admin.query(`DELETE FROM hotel_catalog.properties WHERE id = ANY($1::uuid[])`, [
          [hotel, otherHotel, firstHotel],
        ]);
        await admin.query(
          `DELETE FROM identity.organization_memberships WHERE organization_id = ANY($1::uuid[])`,
          [orgs],
        );
        await admin.query(`DELETE FROM identity.organizations WHERE id = ANY($1::uuid[])`, [orgs]);
        await admin.query(`DELETE FROM identity.users WHERE id = ANY($1::uuid[])`, [
          everyone.map((who) => who.id),
        ]);
      }
    } finally {
      await admin.end();
    }
  });

  const mine = () => sent.filter((email) => email.to !== otherOwner.email);
  const rows = async () =>
    (
      await admin.query<{
        user_id: string;
        status: string;
        attempts: number;
        change_count: number;
      }>(
        `SELECT user_id::text, status, attempts, change_count FROM platform.ai_change_daily_emails
          WHERE organization_id = $1 ORDER BY user_id`,
        [org],
      )
    ).rows;

  it("emails at 07:00 in each account's own hotel time, and deletes rows after 90 days", async () => {
    await admin.query(
      `INSERT INTO platform.ai_change_daily_emails
         (organization_id, user_id, summary_date, change_count, status, sent_at)
       VALUES ($1, $2, '2026-08-01', 1, 'sent', now())`,
      [otherOrg, otherOwner.id],
    );
    // 05:50 UTC on Sun 6 Dec: 06:50 in Berlin (not yet), 14:50 in Tokyo (UTC+9, due): the other
    // account's day is its first hotel's, not that of the hotel its AI change was in (Makassar).
    const result = await job(new Date("2026-12-06T05:50:00Z"));
    expect(result).toMatchObject({ emails: 1, failed: 0 });
    expect(result.purged).toBeGreaterThanOrEqual(1);
    expect(mine()).toEqual([]);
    expect(await rows()).toEqual([]);
    const theirs = sent.filter((email) => email.to === otherOwner.email);
    expect(theirs.map((email) => email.subject)).toEqual([
      `1 AI change in Other hotel ${tag} on Sat 5 Dec`,
    ]);
    // Its change at 12:00 Berlin was at 20:00 in Tokyo; the room of the other account stays nameless.
    expect(theirs[0]!.text).toContain("- 20:00 Set a room to maintenance. Otto Other with Claude.");
    expect(theirs[0]!.text).not.toContain("room 12");
    expect(theirs[0]!.text).toContain("Times are hotel time (Asia/Tokyo).");
  });

  it("emails every active owner once at 07:00 about the day before, with no guest data", async () => {
    failFor = new Set([owner2.email]);
    const first = await job(DUE);
    expect(first.failed).toBe(1);
    expect(mine().map((email) => email.to)).toEqual([owner.email]);
    const email = mine()[0]!;
    expect(email).toMatchObject({
      subject: `6 AI changes in Alpenrose Munich ${tag} on Sat 5 Dec`,
      idempotencyKey: `ai-change-daily:${org}:${owner.id}:2026-12-05`,
      emailProduct: "platform",
    });
    expect(email.text).toBe(
      [
        "Hello,",
        "",
        `On Sat 5 Dec, AI made 6 changes in Alpenrose Munich ${tag}. 2 were undone since. For 1, vayada can't tell whether it went through.`,
        "",
        "Please check",
        `- 17:30 Checked in booking ${reference}. Sam Staff with Claude. vayada can't tell whether this went through: check it in vayada before anyone tries again.`,
        "",
        "All changes",
        "- 09:12 Set room 7 to available. Sam Staff with ChatGPT. Undone at 09:30.",
        "- 11:00 Changed 10 prices from Sat 12 Dec to Wed 16 Dec. Sam Staff with Claude. Undone at 11:20. 2 that a person changed since stay as they set them.",
        "- 14:05 Blocked room 12 for 3 nights. Olivia Owner with Ask AI.",
        `- 16:20 Added a private note to booking ${reference}. Sam Staff with Ask AI.`,
        `- 17:30 Checked in booking ${reference}. Sam Staff with Claude. Not sure it went through.`,
        "- 18:02 Released the block on room 12 for 2 nights. Sam Staff with Claude. Undone at 18:10, redone at 18:15.",
        "",
        "Didn't expect one of these? Undo it in the vayada PMS under Settings › AI changes, within 7 days or before its nights are over:",
        "https://pms.vayada.test/settings/ai-changes",
        "",
        "You get this email on days when AI changed something in your account. Times are hotel time (Europe/Berlin).",
        "vayada",
      ].join("\n"),
    );
    expect(email.text).not.toMatch(/Maria|Keller|allergic|nuts/);
    // The other account's owner hears about their own day only.
    expect(sent.filter((e) => e.to === otherOwner.email).map((e) => e.subject)).toEqual([]);

    // A minute later: nothing twice, and the failed send waits before it is tried again.
    sent = [];
    failFor = new Set();
    expect(await job(minutes(DUE, 1))).toMatchObject({ emails: 0, failed: 0 });
    expect(mine()).toEqual([]);
    expect((await job(minutes(DUE, 11))).emails).toBe(1);
    expect(mine().map((e) => e.to)).toEqual([owner2.email]);
    expect(mine()[0]!.text).toContain("All changes\n- 09:12 Set room 7 to available.");
    const settled = await rows();
    expect(settled).toHaveLength(2);
    expect(settled.every((row) => row.status === "sent" && row.change_count === 6)).toBe(true);
    expect(settled.find((row) => row.user_id === owner2.id)?.attempts).toBe(2);

    sent = [];
    expect((await job(minutes(DUE, 60))).emails).toBe(0);
    expect(mine()).toEqual([]);
  });

  it("gives up on an owner after five failed sends", async () => {
    await admin.query(`DELETE FROM platform.ai_change_daily_emails WHERE organization_id = $1`, [
      org,
    ]);
    failFor = new Set([owner.email]);
    for (let n = 0; n < 7; n++) await job(minutes(DUE, n * 11));
    const row = (await rows()).find((r) => r.user_id === owner.id);
    expect(row).toMatchObject({ status: "failed", attempts: 5 });
  });
});
