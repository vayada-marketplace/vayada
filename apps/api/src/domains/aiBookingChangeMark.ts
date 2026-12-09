// VAY-2560: one rule for "Made by AI · <name> said yes" on a booking. The AI changes that answer a
// guest's change or extras request or record a payment record a guest-hidden
// `guest_booking.ai_change` event, in the same transaction as the change; Booking Detail lists it
// with the person who said Yes. (An accepted change request also writes its own public
// `change_accepted` event; the mark sits beside it.) Booking actions' cancel, decline and date
// change put the same mark in the payload of the status event they write.
//
// Nothing reads this event to decide anything: it has no from or to status, is not public, and is
// in no notification list. Every reader of booking.booking_status_events was checked for that
// (VAY-2560 follow-up PR body); the admin dashboard's "responded at" leaves it out by name.

/** The event type of an AI change's mark on a booking. */
export const AI_BOOKING_CHANGE_EVENT = "guest_booking.ai_change";

type Queryable = {
  query(text: string, values?: unknown[]): Promise<unknown>;
};

export type AiBookingChangeMark = {
  guestBookingId: string;
  /** The change's name, e.g. "booking_mark_paid". */
  action: string;
  operationId: string;
  /** The person who said Yes: the one the AI change runs as. */
  approvedByUserId: string;
  occurredAt: Date | string;
};

/** Records that an AI change a person said Yes to altered this booking. Call it in the change's
 * own transaction, once the change is made. */
export async function recordAiBookingChange(
  client: Queryable,
  mark: AiBookingChangeMark,
): Promise<void> {
  await client.query(
    `INSERT INTO booking.booking_status_events
       (guest_booking_id, event_type, from_status, to_status, actor_type, actor_user_id,
        public_visible, public_message, event_payload, occurred_at)
     VALUES ($1::uuid, $2, NULL, NULL, 'property_user', $3::uuid, false, NULL, $4::jsonb,
             $5::timestamptz)`,
    [
      mark.guestBookingId,
      AI_BOOKING_CHANGE_EVENT,
      mark.approvedByUserId,
      JSON.stringify({
        action: mark.action,
        madeByAi: { operationId: mark.operationId, approvedByUserId: mark.approvedByUserId },
      }),
      new Date(mark.occurredAt).toISOString(),
    ],
  );
}
