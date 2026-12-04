// The conditional private-note delete on PostgreSQL (VAY-2559): with expectedEditedAt, a note is
// deleted only as it was then, so an AI change's Undo never deletes a note a person edited since,
// even one edited back to the same words. A delete without it works as before.
import { randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { PmsOperationsReadRepository } from "./pmsOperationsReadModel.js";
import { createTargetPmsOperationsCommandRepository } from "./pmsOperationsCommandRepository.js";

const DATABASE_URL = process.env["TEST_DATABASE_URL"];
const PREFIX = `vay2559-${randomUUID().slice(0, 8)}`;
const property = randomUUID();
const booking = randomUUID();
const user = randomUUID();

describe.skipIf(!DATABASE_URL)("PostgreSQL conditional private-note delete (VAY-2559)", () => {
  const pool = new pg.Pool({ connectionString: DATABASE_URL ?? "postgresql://disabled", max: 2 });
  let clock = Date.parse("2026-12-04T09:00:00.000Z");
  const repository = createTargetPmsOperationsCommandRepository({
    connectionString: DATABASE_URL ?? "postgresql://disabled",
    pool,
    // Every command a little later, as people's edits are.
    now: () => new Date((clock += 1_000)),
    readRepository: {} as unknown as PmsOperationsReadRepository,
  });
  const command = () => ({
    propertyId: property,
    guestBookingId: booking,
    commandId: randomUUID(),
    idempotencyKey: `${PREFIX}-${randomUUID()}`,
    actorUserId: user,
  });
  const add = async (body: string) => {
    const result = await repository.createPrivateNote({
      ...command(),
      body,
      authorDisplayName: "Front desk",
    });
    if (!result.ok) throw new Error(result.code);
    return result.note;
  };
  const edit = async (noteId: string, body: string) => {
    const result = await repository.updatePrivateNote({
      ...command(),
      noteId,
      body,
      editorDisplayName: "Front desk",
    });
    if (!result.ok) throw new Error(result.code);
    return result.note;
  };
  const remove = (noteId: string, expected?: { expectedEditedAt: string | null }) =>
    repository.deletePrivateNote({ ...command(), noteId, ...expected });
  const exists = async (noteId: string) =>
    (await pool.query(`SELECT 1 FROM pms.booking_notes_private WHERE id = $1`, [noteId]))
      .rowCount === 1;

  beforeAll(async () => {
    if (!/(^|[_-])test([_-]|$)/i.test(new URL(DATABASE_URL!).pathname)) {
      throw new Error("Test database required");
    }
    await pool.query(
      `INSERT INTO hotel_catalog.properties (id, public_id, display_name) VALUES ($1, $2, $2)`,
      [property, PREFIX],
    );
    await pool.query(`INSERT INTO identity.users (id, email) VALUES ($1, $2)`, [
      user,
      `${PREFIX}@example.test`,
    ]);
    await pool.query(
      `INSERT INTO booking.guest_bookings
         (id, property_id, public_reference, source_system, source_booking_id, lifecycle_status,
          check_in, check_out, adults, currency, total_amount, balance_amount, booking_metadata,
          booking_channel, direct_booking_source)
       VALUES ($1, $2, $3, 'pms', $3, 'confirmed', '2027-08-15', '2027-08-19', 2, 'EUR', 600,
               600, '{}'::jsonb, 'direct', 'walk_in')`,
      [booking, property, PREFIX],
    );
  });

  afterAll(async () => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL session_replication_role = replica");
      for (const table of [
        "pms.booking_notes_private",
        "platform.idempotency_keys",
        "platform.product_audit_events",
      ])
        await client.query(`DELETE FROM ${table} WHERE property_id = $1`, [property]);
      await client.query(`DELETE FROM booking.guest_bookings WHERE id = $1`, [booking]);
      await client.query(`DELETE FROM identity.users WHERE id = $1`, [user]);
      await client.query(`DELETE FROM hotel_catalog.properties WHERE id = $1`, [property]);
      await client.query("COMMIT");
    } finally {
      client.release();
    }
    await repository.close?.();
    await pool.end();
  });

  it("deletes a never-edited note as it was added", async () => {
    const note = await add("Late arrival");
    expect(note.auditMetadata.editedAt).toBeNull();
    await expect(remove(note.noteId, { expectedEditedAt: null })).resolves.toMatchObject({
      ok: true,
      noteId: note.noteId,
    });
    expect(await exists(note.noteId)).toBe(false);
  });

  it("keeps a note a person edited since, even back to the same words", async () => {
    const note = await add("Late arrival");
    await edit(note.noteId, "Late arrival, around 23:00");
    await edit(note.noteId, "Late arrival");
    const refused = await remove(note.noteId, { expectedEditedAt: null });
    expect(refused).toEqual({
      ok: false,
      statusCode: 409,
      code: "note_changed",
      message: "The note was edited since. Nothing was deleted.",
    });
    expect(await exists(note.noteId)).toBe(true);
    // Its own key was not used up: nothing was written for the refused delete.
    const deletes = await pool.query(
      `SELECT count(*)::int AS n FROM platform.product_audit_events
        WHERE property_id = $1 AND target_resource_id = $2 AND action = 'pms.private_note.deleted'`,
      [property, note.noteId],
    );
    expect(deletes.rows[0].n).toBe(0);
  });

  it("deletes an edited note only at the edit it names", async () => {
    const note = await add("Late arrival");
    const edited = await edit(note.noteId, "Late arrival, around 23:00");
    const editedAt = edited.auditMetadata.editedAt as string;
    expect(editedAt).toMatch(/\.\d{3}Z$/);
    await expect(
      remove(note.noteId, { expectedEditedAt: new Date(Date.parse(editedAt) - 1).toISOString() }),
    ).resolves.toMatchObject({ ok: false, code: "note_changed" });
    await expect(remove(note.noteId, { expectedEditedAt: editedAt })).resolves.toMatchObject({
      ok: true,
    });
    expect(await exists(note.noteId)).toBe(false);
  });

  it("deletes as before without it, and answers a missing note as missing", async () => {
    const note = await add("Late arrival");
    await edit(note.noteId, "Edited");
    await expect(remove(note.noteId)).resolves.toMatchObject({ ok: true });
    await expect(remove(randomUUID(), { expectedEditedAt: null })).resolves.toMatchObject({
      ok: false,
      statusCode: 404,
      code: "note_not_found",
    });
  });
});
