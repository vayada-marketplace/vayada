// Deleting a private staff note, only if nobody edited it since (VAY-2559). Only Undo makes this
// change: it is the inverse of booking_note_add, and no AI is ever offered it (no surface).
import { z } from "zod";

import { defineChangeAction, sameRecordId } from "./defineChangeAction.js";

const notes = z.object({
  items: z.array(
    z.object({
      noteId: z.string(),
      auditMetadata: z.object({ editedAt: z.string().nullable() }),
    }),
  ),
});

export const bookingNoteDelete = defineChangeAction({
  name: "booking_note_delete",
  version: 1,
  description:
    "Deletes one private staff note of a booking, only if nobody edited it since. Only Undo " +
    "deletes a note this way.",
  route: "DELETE /api/pms/properties/:propertyId/reservations/:guestBookingId/notes/:noteId",
  pathParams: { guestBookingId: z.uuid(), noteId: z.uuid() },
  // When it was last edited (null: never): the route deletes the note only as it was then.
  body: z.strictObject({ expectedEditedAt: z.iso.datetime({ precision: 3 }).nullable() }),
  idempotency: { in: "body", fields: ["commandId", "idempotencyKey"] },
  preconditions: ["expectedEditedAt"],
  currentState: {
    route: "GET /api/pms/properties/:propertyId/reservations/:guestBookingId/notes",
    pick(answer, input) {
      const note = notes
        .parse(answer)
        .items.find((item) => sameRecordId(item.noteId, input.noteId));
      return note ? { expectedEditedAt: note.auditMetadata.editedAt } : null;
    },
  },
  authoritySites: [],
  group: "ask",
  // Undo's own inverse: it runs at once as part of an Undo, never asked for by an AI.
  groupAfterUndo: "do",
  permission: "pms.reservation.update",
  output: z.object({ propertyId: z.string(), guestBookingId: z.string(), noteId: z.string() }),
  surfaces: [],
  contractVersion: "pms-operations.v1",
  reviewedBy: "VAY-2559",
});
