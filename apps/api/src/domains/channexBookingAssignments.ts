import type { PoolClient } from "pg";
import {
  isRegisteredChannexRatePlan,
  resolveChannexOfferRatePlan,
  type ChannexOfferLink,
} from "./channexOfferRateResolution.js";
import { resolveStagingCatalogReference } from "./channexStagingCatalogReference.js";
import {
  PmsOccupiedInventoryInvariantError,
  reconcilePmsOccupiedInventory,
} from "./pmsOccupiedInventory.js";
import { reconcilePmsLinkedInventory } from "./pmsLinkedInventoryReconciler.js";
import { enqueuePmsLinkedInventorySideEffects } from "./pmsLinkedInventorySideEffects.js";
import { enqueueHostInventoryChanges } from "./pmsHostInventoryEffects.js";
import {
  assignFirstFreeRoomUnits,
  findAvailableRoomForAssignment,
  isRoomFreeForAssignmentStay,
  lockRoomTypesForUnitAssignment,
} from "./pmsRoomUnitAssignment.js";

export type ChannexRoomStay = {
  externalRoomTypeId: string;
  /** The rate plan id the booking room names (an occupancy option or derived plan: its own id). */
  externalRatePlanId: string;
  /** VAY-2108: the room's meta.parent_rate_plan_id (UUIDs only), the plan behind that option. */
  externalParentRatePlanId?: string;
  checkIn: string;
  checkOut: string;
  adults: number;
  children: number;
};
type Stay = ChannexRoomStay & {
  roomTypeId: string;
  ratePlanId: string | null;
  stagingCatalogReferenceId?: string;
  channexOffer?: ChannexOfferLink;
};
type Assignment = Stay & {
  id: string;
  position: number;
  roomId: string | null;
  untouched: boolean;
  cancelable: boolean;
  providerStay: ChannexRoomStay | null;
  channexOfferTargetId: string | null;
};
/** VAY-2108 W1d: why an OTA room landed on nights the hotel does not sell. */
export type ChannexInventoryWarning = {
  position: number;
  roomTypeId: string;
  warning: "closed" | "linked_stop_sell";
};
/** VAY-2665: a room the hotel chose (by hand or with the rearrangement) that the OTA change's new
 * stay no longer fits: the booking moved to another free room of its type. */
export type ChannexRoomChange = {
  position: number;
  roomTypeId: string;
  previousRoomId: string;
};
export class ChannexAssignmentConflict extends Error {}
/** VAY-2665: a hotel-chosen room the changed stay no longer fits, and no other room of its type is
 * free for the whole new stay. Retried like any capacity refusal, then dead-lettered with an alert. */
export class ChannexRoomUnavailable extends PmsOccupiedInventoryInvariantError {}
const conflict = () => new ChannexAssignmentConflict("operational_assignment_conflict");

/** Caller holds the property inventory lock and booking/connection locks. */
export async function persistChannexAssignments(
  client: PoolClient,
  input: {
    propertyId: string;
    connectionId: string;
    bookingId: string;
    providerBookingId: string;
    revisionId: string;
    channel: string;
    canceled: boolean;
    rooms: readonly ChannexRoomStay[];
    repair?: boolean;
    stagingCatalogBindingGeneration?: string;
    bootstrapHash?: string;
    /** Filled with the rooms saved on closed or linked stop-sell nights. */
    inventoryWarnings?: ChannexInventoryWarning[];
    /** VAY-2665: filled with the hotel-chosen rooms the new stay no longer fits. */
    roomChanges?: ChannexRoomChange[];
  },
) {
  const { propertyId, bookingId } = input;
  const existing = (
    await client.query<Assignment>(
      `SELECT id::text,position,room_type_id::text AS "roomTypeId",rate_plan_id::text AS "ratePlanId",
       room_id::text AS "roomId",check_in::text AS "checkIn",check_out::text AS "checkOut",adults,children,
       assignment_payload->'channexStay' AS "providerStay",
       assignment_payload->'channexOffer'->>'targetId' AS "channexOfferTargetId",
       (source='channel' AND assignment_payload->>'version'=assignment_payload->>'channexRevision'
         AND ((assignment_status='pending' AND room_id IS NULL)
           OR (assignment_status='assigned' AND room_id IS NOT NULL
             AND assignment_payload @> '{"autoAssigned":true}'::jsonb))) AS untouched,
       (source='channel' AND assignment_status IN ('pending','assigned')
         AND COALESCE(assignment_payload->>'operationalStatus','confirmed')='confirmed') AS cancelable
     FROM pms.operational_booking_assignments
     WHERE property_id=$1::uuid AND guest_booking_id=$2::uuid
       AND NOT (source='channel' AND assignment_status='released'
         AND assignment_payload @> '{"channexAlterationReleased":true}'::jsonb)
       ORDER BY position FOR UPDATE`,
      [propertyId, bookingId],
    )
  ).rows;
  if (input.repair && existing.length) {
    if (
      existing.length !== input.rooms.length ||
      existing.some(
        (row, i) => row.position !== i + 1 || !sameStay(row.providerStay, input.rooms[i]!),
      )
    )
      throw conflict();
    return false;
  }
  const spans: { roomTypeId: string; checkIn: string; checkOut: string }[] = [...existing];
  const movedPositions: number[] = [];
  if (input.canceled) {
    if (existing.some((row) => !row.cancelable)) throw conflict();
    await client.query(
      `UPDATE pms.operational_booking_assignments SET assignment_status='canceled',room_id=NULL,assigned_at=NULL,
        assignment_payload=assignment_payload||jsonb_build_object('version',$3::text,'operationalStatus','canceled'),updated_at=now()
       WHERE property_id=$1::uuid AND guest_booking_id=$2::uuid AND assignment_status<>'released'`,
      [propertyId, bookingId, input.revisionId],
    );
  } else {
    const stays: Stay[] = [];
    const priorOfferTargetIds = existing.flatMap((row) =>
      row.channexOfferTargetId ? [row.channexOfferTargetId] : [],
    );
    for (const room of input.rooms) {
      let mapped: {
        roomTypeId: string;
        ratePlanId: string | null;
        stagingCatalogReferenceId?: string;
        channexOffer?: ChannexOfferLink;
      }[] = (
        await client.query<{ roomTypeId: string; ratePlanId: string }>(
          `SELECT r.id::text AS "roomTypeId",rate.id::text AS "ratePlanId"
         FROM pms.channel_room_type_mappings rm
         JOIN pms.channel_rate_plan_mappings pm ON pm.connection_id=rm.connection_id
           AND pm.property_id=rm.property_id AND pm.room_type_id=rm.room_type_id
           AND pm.external_room_type_id=rm.external_room_type_id
         JOIN pms.room_types r ON r.id=rm.room_type_id AND r.property_id=rm.property_id
         JOIN pms.rate_plans rate ON rate.id=pm.rate_plan_id AND rate.property_id=r.property_id AND rate.room_type_id=r.id
         WHERE rm.property_id=$1::uuid AND rm.connection_id=$2::uuid
           AND rm.external_room_type_id=$3 AND pm.external_rate_plan_id=$4
           AND rm.status='active' AND pm.status='active' AND r.active AND rate.active
           AND NOT EXISTS(SELECT 1 FROM pms.room_type_closures c WHERE c.property_id=r.property_id AND c.room_type_id=r.id)
         FOR SHARE OF rm,pm,r,rate`,
          [propertyId, input.connectionId, room.externalRoomTypeId, room.externalRatePlanId],
        )
      ).rows;
      if (
        (input.bootstrapHash || (mapped.length === 0 && input.repair)) &&
        input.stagingCatalogBindingGeneration
      )
        mapped = await resolveStagingCatalogReference(client, {
          ...input,
          ...room,
          bindingGeneration: input.stagingCatalogBindingGeneration,
        });
      // VAY-2108: a plan with no legacy mapping may be one our published offers own.
      // The staging import and repair keep their own catalog evidence.
      if (mapped.length === 0 && !input.bootstrapHash && !input.repair) {
        const offerScope = {
          propertyId,
          connectionId: input.connectionId,
          externalRoomTypeId: room.externalRoomTypeId,
          priorTargetIds: priorOfferTargetIds,
        };
        mapped = await resolveChannexOfferRatePlan(client, {
          ...offerScope,
          externalRatePlanId: room.externalRatePlanId,
        });
        // Our offer plans sell per person: Channex books a non-primary occupancy option (or a
        // plan derived from ours) under its own id and names our plan in
        // meta.parent_rate_plan_id. Only this offer path reads the parent, only for a booked id
        // the registry does not hold (a known plan that fails above stays refused), and the
        // parent must pass every check of the resolver. The link keeps the booked id, as
        // channexStay does, so the read model still names the offer.
        const parent = room.externalParentRatePlanId;
        if (
          mapped.length === 0 &&
          parent &&
          parent !== room.externalRatePlanId &&
          !(await isRegisteredChannexRatePlan(client, input.connectionId, room.externalRatePlanId))
        )
          mapped = (
            await resolveChannexOfferRatePlan(client, { ...offerScope, externalRatePlanId: parent })
          ).map((row) => ({
            ...row,
            channexOffer: { ...row.channexOffer, externalRatePlanId: room.externalRatePlanId },
          }));
      }
      if (mapped.length !== 1)
        throw new ChannexAssignmentConflict("operational_mapping_unavailable");
      stays.push({ ...room, ...mapped[0]! });
    }
    const changed =
      existing.length !== stays.length ||
      existing.some(
        (row, i) =>
          row.position !== i + 1 ||
          !sameStay(row.providerStay, stays[i]!) ||
          (row.untouched &&
            (row.roomTypeId !== stays[i]?.roomTypeId || row.ratePlanId !== stays[i]?.ratePlanId)),
      );
    if (!changed) return false;
    // VAY-2665: a room the hotel chose (moved by hand or by the rearrangement, whose version then
    // no longer names the Channex revision) is still the OTA's booking: its nights, rooms and guests
    // follow the OTA's change, and only the chosen room stays the hotel's when it still fits (below).
    // A row past those states (checked in or out, released, not the channel's) still refuses.
    if (existing.some((row) => !row.untouched && !row.cancelable)) throw conflict();
    // A room the hotel moved to another room type (an upgrade) while the OTA kept the guest's room
    // type stays refused, as before: the change would undo the hotel's choice of type.
    if (
      existing.some((row) => {
        const stay = stays[row.position - 1];
        return (
          !row.untouched &&
          stay !== undefined &&
          row.roomTypeId !== stay.roomTypeId &&
          row.providerStay?.externalRoomTypeId === stay.externalRoomTypeId
        );
      })
    )
      throw conflict();
    // VAY-2108 W1d: the OTA already sold these nights, so a closed or linked stop-sell night no
    // longer refuses the booking (VAY-1981 did). The room is saved with a marker and the caller
    // raises a PMS alert. Physical capacity is still enforced by the occupied-inventory reconcile.
    const warnings: (ChannexInventoryWarning["warning"] | undefined)[] = [];
    for (const [index, stay] of stays.entries()) {
      const closed = (
        await client.query<{ closed: boolean }>(
          `SELECT bool_or(status='closed') AS closed FROM pms.inventory_days
           WHERE property_id=$1::uuid AND room_type_id=$2::uuid
             AND stay_date >= $3::date AND stay_date < $4::date AND (status='closed' OR linked_stop_sell)`,
          [propertyId, stay.roomTypeId, stay.checkIn, stay.checkOut],
        )
      ).rows[0]?.closed;
      if (closed === null || closed === undefined) continue;
      warnings[index] = closed ? "closed" : "linked_stop_sell";
      input.inventoryWarnings?.push({
        position: index + 1,
        roomTypeId: stay.roomTypeId,
        warning: warnings[index]!,
      });
    }
    // VAY-2361 lock order: unit locks before the rows below key-share their room types.
    await lockRoomTypesForUnitAssignment(client, propertyId, [
      ...existing.map((row) => row.roomTypeId),
      ...stays.map((stay) => stay.roomTypeId),
    ]);
    await client.query(
      "DELETE FROM pms.operational_booking_assignments WHERE property_id=$1::uuid AND guest_booking_id=$2::uuid AND position>$3 AND assignment_status<>'released'",
      [propertyId, bookingId, stays.length],
    );
    for (const [index, stay] of stays.entries()) {
      // VAY-2368 (D1): an auto-assigned unit of the same room type stays on the row for now;
      // assignChannexRoomUnits drops it below when it no longer fits the altered stay.
      const prior = existing.find((row) => row.position === index + 1);
      let keepUnit = Boolean(
        prior && prior.untouched && prior.roomId && prior.roomTypeId === stay.roomTypeId,
      );
      // VAY-2665: the hotel's chosen room stays when the OTA left this room's stay as it was, or
      // when the room is of the stay's type and no other booking or room block holds it on the new
      // nights. Closed nights and type-wide capacity are not the room's: the closed-night alert and
      // the occupied-inventory reconcile below handle them. Otherwise the row turns pending,
      // assignChannexRoomUnits gives it a free room of its type and the caller raises an alert; with
      // no room of its type free for the whole stay, the change is refused below.
      const chosenRoomId = prior && !prior.untouched ? prior.roomId : null;
      const hotelChosen = chosenRoomId !== null;
      if (prior && chosenRoomId) {
        keepUnit =
          prior.roomTypeId === stay.roomTypeId &&
          (sameStay(prior.providerStay, stay) ||
            (await roomFitsStay(client, {
              propertyId,
              roomId: chosenRoomId,
              roomTypeId: stay.roomTypeId,
              assignmentId: prior.id,
              checkIn: stay.checkIn,
              checkOut: stay.checkOut,
            })));
        if (!keepUnit) {
          movedPositions.push(index + 1);
          input.roomChanges?.push({
            position: index + 1,
            roomTypeId: stay.roomTypeId,
            previousRoomId: chosenRoomId,
          });
        }
      }
      const payload = {
        contractVersion: "channex-operational-assignment.v1",
        channexStay: input.rooms[index],
        channexRevision: input.revisionId,
        ...(stay.channexOffer ? { channexOffer: stay.channexOffer } : {}),
        ...(stay.stagingCatalogReferenceId
          ? { stagingCatalogReferenceId: stay.stagingCatalogReferenceId }
          : {}),
        ...(warnings[index] ? { inventoryWarning: warnings[index] } : {}),
        version: input.revisionId,
      };
      await client.query(
        `INSERT INTO pms.operational_booking_assignments(property_id,guest_booking_id,room_type_id,rate_plan_id,
          position,assignment_status,channel,source,assignment_payload,stay_evidence_kind,check_in,check_out,adults,children,external_reservation_id)
         VALUES($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5,'pending',$6,'channel',$7::jsonb,'exact',$8::date,$9::date,$10,$11,$12)
         ON CONFLICT(guest_booking_id,position) DO UPDATE SET room_type_id=EXCLUDED.room_type_id,rate_plan_id=EXCLUDED.rate_plan_id,
          assignment_payload=((pms.operational_booking_assignments.assignment_payload-'channexAlterationReleased'-'channexOffer'-'inventoryWarning')
            -CASE WHEN $13::boolean AND NOT $14::boolean THEN ARRAY[]::text[] ELSE ARRAY['autoAssigned'] END)||EXCLUDED.assignment_payload,
          assignment_status=CASE WHEN $13::boolean THEN 'assigned' ELSE 'pending' END,
          room_id=CASE WHEN $13::boolean THEN pms.operational_booking_assignments.room_id ELSE NULL END,
          assigned_at=CASE WHEN $13::boolean THEN pms.operational_booking_assignments.assigned_at ELSE NULL END,
          check_in=EXCLUDED.check_in,check_out=EXCLUDED.check_out,adults=EXCLUDED.adults,children=EXCLUDED.children,updated_at=now()`,
        [
          propertyId,
          bookingId,
          stay.roomTypeId,
          stay.ratePlanId,
          index + 1,
          input.channel,
          payload,
          stay.checkIn,
          stay.checkOut,
          stay.adults,
          stay.children,
          input.providerBookingId,
          keepUnit,
          // VAY-2665: a kept hotel-chosen room stays the hotel's (never marked auto-assigned).
          hotelChosen,
        ],
      );
    }
    spans.push(...stays);
  }
  const now = new Date();
  await reconcilePmsOccupiedInventory(client, propertyId, spans, now.toISOString());
  const linked = await reconcilePmsLinkedInventory(client, propertyId, now.toISOString());
  await enqueuePmsLinkedInventorySideEffects(
    client,
    {
      propertyId,
      operation: "channex_booking",
      commandId: input.revisionId,
      keyHash: input.revisionId,
      acceptedAt: now.toISOString(),
      audit: { requestId: input.revisionId },
    },
    linked,
  );
  await enqueueHostInventoryChanges(
    client,
    {
      propertyId,
      previewId: `channex:${bookingId}:${input.revisionId}`,
      fingerprint: input.revisionId,
      occurredAt: now,
    },
    spans,
  );
  if (!input.canceled) await assignChannexRoomUnits(client, propertyId, bookingId);
  if (movedPositions.length) {
    // The Assign button's rule above also counts a closed night or the type's sale limit as "not
    // free", but the OTA already sold those nights (VAY-2108 W1d): a moved room still without one
    // takes the first room of its type, in the calendar's order, that no booking or block holds.
    const unplaced = (
      await client.query<{
        id: string;
        position: number;
        roomTypeId: string;
        checkIn: string;
        checkOut: string;
      }>(
        `SELECT id::text,position,room_type_id::text AS "roomTypeId",check_in::text AS "checkIn",check_out::text AS "checkOut"
         FROM pms.operational_booking_assignments
         WHERE property_id=$1::uuid AND guest_booking_id=$2::uuid AND position=ANY($3::int[])
           AND assignment_status='pending' AND room_id IS NULL
         ORDER BY position FOR UPDATE`,
        [propertyId, bookingId, movedPositions],
      )
    ).rows;
    const roomless: number[] = [];
    for (const row of unplaced) {
      const rooms = (
        await client.query<{ roomId: string }>(
          `SELECT id::text AS "roomId" FROM pms.rooms
           WHERE property_id=$1::uuid AND room_type_id=$2::uuid AND status='available'
             AND operational_label_status='verified' AND room_number IS NOT NULL
           ORDER BY sort_order ASC, room_number ASC, id ASC`,
          [propertyId, row.roomTypeId],
        )
      ).rows;
      let placed = false;
      for (const { roomId } of rooms) {
        if (
          !(await roomFitsStay(client, {
            propertyId,
            roomId,
            roomTypeId: row.roomTypeId,
            assignmentId: row.id,
            checkIn: row.checkIn,
            checkOut: row.checkOut,
          }))
        )
          continue;
        await client.query(
          `UPDATE pms.operational_booking_assignments
           SET room_id=$1::uuid,assignment_status='assigned',assigned_at=COALESCE(assigned_at,now()),
             assignment_payload=COALESCE(assignment_payload,'{}'::jsonb)||$4::jsonb,updated_at=now()
           WHERE id=$2::uuid AND property_id=$3::uuid AND assignment_status='pending' AND room_id IS NULL`,
          [roomId, row.id, propertyId, JSON.stringify(AUTO_ASSIGNED_PAYLOAD)],
        );
        placed = true;
        break;
      }
      if (!placed) roomless.push(row.position);
    }
    if (roomless.length)
      throw new ChannexRoomUnavailable(
        `No room of its type is free for the whole changed stay (room ${roomless.join(", ")})`,
      );
  }
  return true;
}

/** VAY-2665: the room can take the changed stay: still an available, verified room of the stay's
 * type, with no other booking's room or a room block on it during the new nights. Closed nights and
 * the type's capacity are not the room's (see the callers). */
async function roomFitsStay(
  client: PoolClient,
  stay: Readonly<{
    propertyId: string;
    roomId: string;
    roomTypeId: string;
    assignmentId: string;
    checkIn: string;
    checkOut: string;
  }>,
): Promise<boolean> {
  const room = await findAvailableRoomForAssignment(client, stay.propertyId, stay.roomId);
  if (room === null || room.roomTypeId !== stay.roomTypeId) return false;
  const taken = await client.query(
    `SELECT 1 FROM pms.operational_booking_assignments other
       JOIN booking.guest_bookings booking ON booking.id=other.guest_booking_id AND booking.property_id=other.property_id
     WHERE other.property_id=$1::uuid AND other.room_id=$2::uuid AND other.id<>$3::uuid
       AND other.assignment_status IN ('assigned','checked_in','in_house')
       AND daterange(COALESCE(other.check_in,booking.check_in),COALESCE(other.check_out,booking.check_out),'[)')
         && daterange($4::date,$5::date,'[)')
     UNION ALL
     SELECT 1 FROM pms.room_blocks block
     WHERE block.property_id=$1::uuid AND block.room_id=$2::uuid AND block.status='active'
       AND daterange(block.starts_on,block.ends_on+1,'[)') && daterange($4::date,$5::date,'[)')
     LIMIT 1`,
    [stay.propertyId, stay.roomId, stay.assignmentId, stay.checkIn, stay.checkOut],
  );
  return taken.rows.length === 0;
}

const AUTO_ASSIGNED_PAYLOAD = { autoAssigned: true } as const;

/**
 * VAY-2368: an OTA room names a room type, never a unit. Once the booking or alteration is saved,
 * drop an auto-assigned unit that no longer fits the stay, then give every pending room the first
 * free unit of its type by the Assign button's rule (the VAY-2361 helper). A unit the host chose
 * (by hand or with the rearrangement) is never touched here: VAY-2665 keeps it above when the new
 * stay still fits it, and otherwise turns its row pending first (with an alert), so this gives it
 * a free unit; the caller refuses the change when it found none. Runs in its own savepoint, so a
 * failure only leaves rooms unassigned and never stops a booking the hotel never moved.
 */
async function assignChannexRoomUnits(client: PoolClient, propertyId: string, bookingId: string) {
  await client.query("SAVEPOINT channex_room_unit_auto_assign");
  try {
    await releaseUnfitAutoAssignedUnits(client, propertyId, bookingId);
    await assignFirstFreeRoomUnits(
      client,
      { propertyId, guestBookingId: bookingId },
      { payload: AUTO_ASSIGNED_PAYLOAD },
    );
  } catch {
    await client.query("ROLLBACK TO SAVEPOINT channex_room_unit_auto_assign");
  }
  await client.query("RELEASE SAVEPOINT channex_room_unit_auto_assign");
}

async function releaseUnfitAutoAssignedUnits(
  client: PoolClient,
  propertyId: string,
  bookingId: string,
) {
  const kept = (
    await client.query<{
      assignmentId: string;
      roomId: string;
      roomTypeId: string;
      checkIn: string;
      checkOut: string;
    }>(
      `SELECT id::text AS "assignmentId",room_id::text AS "roomId",room_type_id::text AS "roomTypeId",
         check_in::text AS "checkIn",check_out::text AS "checkOut"
       FROM pms.operational_booking_assignments
       WHERE property_id=$1::uuid AND guest_booking_id=$2::uuid AND source='channel'
         AND assignment_status='assigned' AND room_id IS NOT NULL
         AND assignment_payload @> '{"autoAssigned":true}'::jsonb
         AND assignment_payload->>'version'=assignment_payload->>'channexRevision'
         AND check_in IS NOT NULL AND check_out IS NOT NULL
       ORDER BY position FOR UPDATE`,
      [propertyId, bookingId],
    )
  ).rows;
  if (kept.length === 0) return;
  await lockRoomTypesForUnitAssignment(
    client,
    propertyId,
    kept.map(({ roomTypeId }) => roomTypeId),
  );
  for (const row of kept) {
    const room = await findAvailableRoomForAssignment(client, propertyId, row.roomId);
    const fits =
      room !== null &&
      room.roomTypeId === row.roomTypeId &&
      (await isRoomFreeForAssignmentStay(client, {
        propertyId,
        roomId: row.roomId,
        roomTypeId: row.roomTypeId,
        assignmentId: row.assignmentId,
        assignmentRoomTypeId: row.roomTypeId,
        checkIn: row.checkIn,
        checkOut: row.checkOut,
      }));
    if (fits) continue;
    await client.query(
      `UPDATE pms.operational_booking_assignments
       SET room_id=NULL,assignment_status='pending',assigned_at=NULL,
           assignment_payload=assignment_payload-'autoAssigned',updated_at=now()
       WHERE id=$1::uuid AND property_id=$2::uuid AND assignment_status='assigned'`,
      [row.assignmentId, propertyId],
    );
  }
}

/**
 * Compares the booked rate plan id, never externalParentRatePlanId: an occupancy option belongs
 * to one plan, so the booked id already decides the parent. Stays saved before intake read the
 * parent have none, so comparing it would rewrite them (or refuse a repair or a touched room).
 */
function sameStay(a: ChannexRoomStay | null, b: ChannexRoomStay): boolean {
  return Boolean(
    a &&
    b &&
    a.externalRoomTypeId === b.externalRoomTypeId &&
    a.externalRatePlanId === b.externalRatePlanId &&
    a.checkIn === b.checkIn &&
    a.checkOut === b.checkOut &&
    a.adults === b.adults &&
    a.children === b.children,
  );
}
