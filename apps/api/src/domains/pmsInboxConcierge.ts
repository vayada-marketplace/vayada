import { TEAM_TAKEOVER } from "../concierge/store.js";
import type { PmsInboxConciergePort } from "./pmsInbox.js";
import type { PmsInboxReadPool } from "./pmsInboxReadModel.js";

// The same change as a team reply in the Instagram app (concierge/store.ts RECORD_TEAM_REPLY):
// the quiet period starts now, and the version moves on, so a reply Concierge is still preparing
// is not sent. The thread names the hotel account and the guest ('<account>:<guest>'); a chat made
// anonymous matches no connection. The thread lock waits for a deletion or anonymisation running
// now, so the guest's id isn't written back after it (Postgres re-checks the renamed thread).
const TAKE_OVER = `
  WITH chat AS (
    SELECT connection.id AS connection_id, connection.property_id,
           split_part(thread.source_thread_id, ':', 2) AS guest_external_id
      FROM pms.message_threads thread
      JOIN booking.concierge_connections connection
        ON connection.property_id = thread.property_id AND connection.channel = 'instagram'
       AND connection.external_account_id = split_part(thread.source_thread_id, ':', 1)
       AND connection.status = 'active'
     WHERE thread.property_id = $1::uuid AND thread.id = $2::uuid
       AND thread.source = 'meta' AND thread.delivery_channel = 'instagram'
       AND split_part(thread.source_thread_id, ':', 2) <> ''
       FOR SHARE OF thread)
  INSERT INTO booking.concierge_conversations
    (property_id, connection_id, guest_external_id, team_active_until)
  SELECT property_id, connection_id, guest_external_id, now() + $3::interval FROM chat
  ON CONFLICT (connection_id, guest_external_id) DO UPDATE
     SET team_active_until = GREATEST(
           booking.concierge_conversations.team_active_until, EXCLUDED.team_active_until),
         version = booking.concierge_conversations.version + 1,
         updated_at = now()
  RETURNING team_active_until AS "teamActiveUntil"`;

export function createPgPmsInboxConciergePort(config: {
  pool: PmsInboxReadPool;
}): PmsInboxConciergePort {
  return {
    async takeOver({ propertyId, threadId }) {
      const { rows } = await config.pool.query<{ teamActiveUntil: Date }>(TAKE_OVER, [
        propertyId,
        threadId,
        TEAM_TAKEOVER,
      ]);
      const row = rows[0];
      return row ? { teamActiveUntil: new Date(row.teamActiveUntil).toISOString() } : null;
    },
  };
}
