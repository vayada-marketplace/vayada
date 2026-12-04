// Releasing several room blocks at once on PostgreSQL (VAY-2559): Undo of a block made on several
// rooms. Each block only at its version, all of them or none, in one transaction: a block a person
// changed since stays, and so do the others.
import { randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { PmsRoomBlockReleaseManyCommand } from "../routes/pmsOperations.js";
import { createTargetPmsOperationsCommandRepository } from "./pmsOperationsCommandRepository.js";
import type { PmsOperationsReadRepository } from "./pmsOperationsReadModel.js";

const DATABASE_URL = process.env["TEST_DATABASE_URL"];
const acceptedAt = "2026-12-04T10:00:00.000Z";

describe.skipIf(!DATABASE_URL)("PostgreSQL release of several room blocks (VAY-2559)", () => {
  const pool = new pg.Pool({ connectionString: DATABASE_URL ?? "postgresql://disabled", max: 3 });
  const repository = createTargetPmsOperationsCommandRepository({
    connectionString: DATABASE_URL ?? "postgresql://disabled",
    pool,
    now: () => new Date(acceptedAt),
    readRepository: {} as unknown as PmsOperationsReadRepository,
  });
  let propertyId = "";
  let user = "";
  let deluxe = "";
  let suite = "";
  /** Rooms by number: 101 and 102 are Deluxe, 201 is a Suite. */
  let rooms: Record<string, string> = {};

  const block = async (room: string, roomTypeId = deluxe, revision = 1) =>
    (
      await pool.query<{ id: string }>(
        `INSERT INTO pms.room_blocks
           (property_id, room_type_id, room_id, starts_on, ends_on, reason, revision)
         VALUES ($1, $2, $3, '2026-12-12', '2026-12-14', 'Painting', $4)
         RETURNING id::text`,
        [propertyId, roomTypeId, rooms[room], revision],
      )
    ).rows[0]!.id;
  const release = (
    blockIds: string[],
    expectedVersions: string[],
    key = randomUUID(),
  ): Promise<Awaited<ReturnType<NonNullable<typeof repository.releaseRoomBlocks>>>> => {
    const command: PmsRoomBlockReleaseManyCommand = {
      propertyId,
      blockIds,
      expectedVersions,
      commandId: key,
      idempotencyKey: key,
      audit: {
        actor: { kind: "user", userId: user, organizationId: user },
        requestId: randomUUID(),
        requestedAt: acceptedAt,
        reason: "Undo of an AI change",
      },
    };
    return repository.releaseRoomBlocks!(command);
  };
  const statuses = async (ids: string[]) =>
    (
      await pool.query<{ id: string; status: string; revision: number }>(
        `SELECT id::text, status, revision FROM pms.room_blocks WHERE id = ANY($1::uuid[])
         ORDER BY array_position($1::uuid[], id)`,
        [ids],
      )
    ).rows.map((row) => `${row.status}@${row.revision}`);

  beforeAll(() => {
    if (!/(^|[_-])test([_-]|$)/i.test(new URL(DATABASE_URL!).pathname)) {
      throw new Error("Test database required");
    }
  });
  beforeEach(async () => {
    [propertyId, user, deluxe, suite] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    await pool.query(
      `INSERT INTO hotel_catalog.properties (id, public_id, display_name)
       VALUES ($1::uuid, $1::text, 'TEST ONLY VAY-2559')`,
      [propertyId],
    );
    await pool.query(`INSERT INTO identity.users (id, email) VALUES ($1, $2)`, [
      user,
      `${user}@example.test`,
    ]);
    await pool.query(
      `INSERT INTO pms.room_types (
         id, property_id, name, description, occupancy_limits, room_attributes, active
       ) SELECT id, $1::uuid, name, '', '{"total":2,"adults":2,"children":0}'::jsonb,
           '{"beds":[{"type":"queen","quantity":1}],"bedrooms":1,"bathrooms":1,
             "bathroomType":"private","size":{"value":20,"unit":"sqm"}}'::jsonb, TRUE
         FROM (VALUES ($2::uuid, 'Deluxe'), ($3::uuid, 'Suite')) AS types(id, name)`,
      [propertyId, deluxe, suite],
    );
    rooms = {};
    for (const [number, roomTypeId] of [
      ["101", deluxe],
      ["102", deluxe],
      ["201", suite],
    ] as const) {
      rooms[number] = randomUUID();
      await pool.query(
        `INSERT INTO pms.rooms (id, property_id, room_type_id, room_number, status)
         VALUES ($1, $2, $3, $4, 'available')`,
        [rooms[number], propertyId, roomTypeId, number],
      );
    }
  });
  afterAll(async () => {
    await pool.end();
  });

  it("releases every block at its version in one go, once for a repeated key", async () => {
    const a = await block("101");
    const b = await block("102", deluxe, 3);
    const key = randomUUID();
    const released = await release([b, a], ["room-block-v3", "room-block-v1"], key);
    expect(released).toMatchObject({
      ok: true,
      // In the order asked, each one version on.
      items: [
        { blockId: b, version: "room-block-v4", roomId: rooms["102"], status: "released" },
        { blockId: a, version: "room-block-v2", roomId: rooms["101"], status: "released" },
      ],
      commandMeta: { sideEffects: ["calendar_refresh", "ari_changed", "audit_event"] },
    });
    expect(await statuses([a, b])).toEqual(["released@2", "released@4"]);
    // One audit event for the one command.
    const audits = await pool.query(
      `SELECT action, redacted_payload->>'itemCount' AS "itemCount"
       FROM platform.product_audit_events WHERE property_id = $1 AND product = 'pms'`,
      [propertyId],
    );
    expect(audits.rows).toEqual([{ action: "pms.room_block_release_many", itemCount: "2" }]);
    // The same key again: the same answer, nothing released twice.
    expect(await release([b, a], ["room-block-v3", "room-block-v1"], key)).toMatchObject({
      ok: true,
      items: [{ blockId: b }, { blockId: a }],
    });
    expect(await statuses([a, b])).toEqual(["released@2", "released@4"]);
  });

  it("releases none when one of them changed since, or is gone", async () => {
    const a = await block("101");
    const b = await block("102", deluxe, 2);
    // A person moved b on after the AI made it.
    expect(await release([a, b], ["room-block-v1", "room-block-v1"])).toMatchObject({
      ok: false,
      statusCode: 409,
      code: "version_conflict",
    });
    expect(await statuses([a, b])).toEqual(["active@1", "active@2"]);
    // A person released b already.
    await pool.query(`UPDATE pms.room_blocks SET status = 'released' WHERE id = $1`, [b]);
    expect(await release([a, b], ["room-block-v1", "room-block-v2"])).toMatchObject({
      ok: false,
      statusCode: 404,
      code: "room_block_not_found",
    });
    expect(await release([a, randomUUID()], ["room-block-v1", "room-block-v1"])).toMatchObject({
      code: "room_block_not_found",
    });
    expect(await statuses([a])).toEqual(["active@1"]);
    const audits = await pool.query(
      `SELECT 1 FROM platform.product_audit_events WHERE property_id = $1`,
      [propertyId],
    );
    expect(audits.rowCount).toBe(0);
  });

  it("releases blocks of one room type only, and only this property's", async () => {
    const a = await block("101");
    const s = await block("201", suite);
    expect(await release([a, s], ["room-block-v1", "room-block-v1"])).toMatchObject({
      ok: false,
      statusCode: 409,
      code: "room_block_conflict",
    });
    expect(await statuses([a, s])).toEqual(["active@1", "active@1"]);
    const other = propertyId;
    const mine = await block("102");
    // Another property's command can't see these blocks.
    propertyId = randomUUID();
    await pool.query(
      `INSERT INTO hotel_catalog.properties (id, public_id, display_name)
       VALUES ($1::uuid, $1::text, 'TEST ONLY VAY-2559 other')`,
      [propertyId],
    );
    expect(await release([mine], ["room-block-v1"])).toMatchObject({
      code: "room_block_not_found",
    });
    propertyId = other;
    expect(await statuses([mine])).toEqual(["active@1"]);
  });
});
