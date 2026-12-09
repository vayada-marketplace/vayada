// How many changes one AI app may ask for (VAY-2528; plan 3.7, decision rows 39 and 51; decision
// 245): per connection, 50 a day of the changes that will run at once once Undo exists, 10 a day of
// those that will always ask first, and at most 10 waiting for an answer at once. A retry of a
// change that is still live (or just ended) is never refused: it gets that change back.
//
// VAY-2560: cancellations and date changes can each move money, so on top of those an AI app may
// ask for at most 5 of them together a day, counted by booking: asking again for the same booking
// (each ask makes a new preview, so a new card) is not another one. Ask AI in the app has the same
// 5 a day, counted per hotel account (its organization), and no other cap.
//
// The counts are read before the change is recorded, so two asks at the same moment can both pass
// the last place: the caps are a brake on a runaway or phished AI app, not an exact quota.
import type pg from "pg";

import type { ChangeAction } from "../actions/defineChangeAction.js";
import {
  operationBusinessKey,
  UNSCOPED_RETRY_JOIN_MS,
  type ProposedChange,
} from "../executor/operationStore.js";

export const MCP_CHANGES_PER_DAY = 50;
export const MCP_ASK_FIRST_CHANGES_PER_DAY = 10;
export const MCP_CHANGES_WAITING_AT_ONCE = 10;
export const MCP_BOOKING_CHANGES_PER_DAY = 5;
export const IN_APP_BOOKING_CHANGES_PER_DAY = 5;
/** The changes counted together against MCP_BOOKING_CHANGES_PER_DAY (VAY-2560). */
export const BOOKING_CHANGE_ACTIONS: readonly string[] = ["booking_cancel", "booking_dates_change"];

export type ChangeCapRefusal = { message: string };

/** null when the AI app may ask for this change now, else why not. */
export type ChangeCaps = (
  change: ProposedChange,
  action: Pick<ChangeAction, "name" | "groupAfterUndo">,
  askFirstActions: readonly string[],
  /** Actions that run without a Yes: their cards that asked first (VAY-2635) count as asks. */
  doActions?: readonly string[],
) => Promise<ChangeCapRefusal | null>;

type Counts = {
  same_day: number;
  ask_first: number;
  bookings: number;
  same_booking: boolean;
  waiting: number;
  joins: boolean;
};

// The person's recent changes (the user index), narrowed to this connection. Undos and Redos are a
// person's own presses in vayada (or undo_change), never an ask: they count toward no limit.
const COUNTS = `
  SELECT count(*) FILTER (WHERE NOT (action = ANY($3::text[])
                                     OR (action = ANY($6::text[]) AND action_group = 'ask')))::int
           AS same_day,
         count(*) FILTER (WHERE action = ANY($3::text[])
                            OR (action = ANY($6::text[]) AND action_group = 'ask'))::int
           AS ask_first,
         count(DISTINCT action || ':' || lower(arguments->>'guestBookingId'))
           FILTER (WHERE action = ANY($7::text[]))::int AS bookings,
         COALESCE(bool_or(action = $8 AND lower(arguments->>'guestBookingId') = lower($9)), false)
           AS same_booking,
         count(*) FILTER (WHERE status = 'pending' AND expires_at > now())::int AS waiting,
         COALESCE(bool_or(business_key = $4 AND (status IN ('pending', 'running')
           OR finished_at > now() - make_interval(secs => $5))), false) AS joins
    FROM platform.ai_operations
   WHERE user_id = $1::uuid AND connection_id = $2::uuid AND surface = 'mcp'
     AND undoes_operation_id IS NULL
     AND created_at > now() - interval '1 day'`;

// Ask AI's cancellations and date changes on one hotel account (VAY-2560), by booking as above.
const IN_APP_BOOKING_COUNTS = `
  SELECT count(DISTINCT action || ':' || lower(arguments->>'guestBookingId'))::int AS bookings,
         COALESCE(bool_or(action = $3 AND lower(arguments->>'guestBookingId') = lower($4)), false)
           AS same_booking,
         COALESCE(bool_or(business_key = $5 AND (status IN ('pending', 'running')
           OR finished_at > now() - make_interval(secs => $6))), false) AS joins
    FROM platform.ai_operations
   WHERE organization_id = $1::uuid AND surface = 'in_app' AND action = ANY($2::text[])
     AND undoes_operation_id IS NULL
     AND created_at > now() - interval '1 day'`;

export function createPgChangeCaps(pool: Pick<pg.Pool, "query">): ChangeCaps {
  return async (change, action, askFirstActions, doActions = []) => {
    if (change.surface === "in_app") {
      if (!BOOKING_CHANGE_ACTIONS.includes(action.name)) return null;
      const { rows } = await pool.query<Pick<Counts, "bookings" | "same_booking" | "joins">>(
        IN_APP_BOOKING_COUNTS,
        [
          change.organizationId,
          BOOKING_CHANGE_ACTIONS,
          action.name,
          typeof change.arguments.guestBookingId === "string"
            ? change.arguments.guestBookingId
            : null,
          operationBusinessKey(change),
          UNSCOPED_RETRY_JOIN_MS / 1000,
        ],
      );
      const counts = rows[0];
      if (!counts || counts.joins || counts.same_booking) return null;
      return counts.bookings >= IN_APP_BOOKING_CHANGES_PER_DAY
        ? {
            message: `Ask AI asked for ${IN_APP_BOOKING_CHANGES_PER_DAY} cancellations or date changes on this hotel account in the last 24 hours, the most vayada allows. Try again later, or make the change in vayada.`,
          }
        : null;
    }
    if (change.surface !== "mcp" || !change.connectionId) return null;
    const { rows } = await pool.query<Counts>(COUNTS, [
      change.userId,
      change.connectionId,
      askFirstActions,
      operationBusinessKey(change),
      UNSCOPED_RETRY_JOIN_MS / 1000,
      doActions,
      BOOKING_CHANGE_ACTIONS,
      action.name,
      typeof change.arguments.guestBookingId === "string" ? change.arguments.guestBookingId : null,
    ]);
    const counts = rows[0] ?? {
      same_day: 0,
      ask_first: 0,
      bookings: 0,
      same_booking: false,
      waiting: 0,
      joins: false,
    };
    if (counts.joins) return null;
    if (counts.waiting >= MCP_CHANGES_WAITING_AT_ONCE) {
      return {
        message: `${MCP_CHANGES_WAITING_AT_ONCE} changes from this AI app are still waiting for an answer in vayada. Answer them there, or wait until they expire, then ask again.`,
      };
    }
    const askFirst = action.groupAfterUndo === "ask";
    const used = askFirst ? counts.ask_first : counts.same_day;
    const cap = askFirst ? MCP_ASK_FIRST_CHANGES_PER_DAY : MCP_CHANGES_PER_DAY;
    if (used >= cap) {
      return {
        message: `This AI app asked for ${cap} changes of this kind in the last 24 hours, the most vayada allows. Try again later, or make the change in vayada.`,
      };
    }
    if (
      BOOKING_CHANGE_ACTIONS.includes(action.name) &&
      !counts.same_booking &&
      counts.bookings >= MCP_BOOKING_CHANGES_PER_DAY
    ) {
      return {
        message: `This AI app asked for ${MCP_BOOKING_CHANGES_PER_DAY} cancellations or date changes in the last 24 hours, the most vayada allows. Try again later, or make the change in vayada.`,
      };
    }
    return null;
  };
}
