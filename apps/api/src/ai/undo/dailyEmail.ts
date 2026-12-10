import type pg from "pg";

import { listText, undoKeptText } from "../changes/changeCard.js";
import type { AiConnectionOwnerEmailDelivery } from "../mcp/connectionUpkeep.js";
import { KNOWN_AI_APPS } from "../mcp/knownAiApps.js";
import { hotelClock, validTimeZone } from "./hotelDate.js";

export { hotelClock, validTimeZone };

/**
 * VAY-2559: the owner's daily email of AI changes (decision 262; design page "Daily email of AI
 * changes"). At 07:00 hotel time every owner of an account gets one plain-text email listing the
 * AI changes made there the day before, one line each, and what happened to them since (undone,
 * redone). It comes only on days with AI changes and has no off switch: it is the owner's safety
 * net, like the email for each new AI app.
 *
 * - Every AI change that was done, from Ask AI and from AI apps, for staff and owners alike, and
 *   first under "Please check" each change vayada can't tell went through. Left out: asks nobody
 *   answered, "no" answers, changes that failed (nothing changed), and undos themselves.
 * - Never guest data: the lines are written here from room numbers, booking numbers, block dates
 *   and the change's own arguments. No guest name, contact, note text or price is ever read.
 * - One email per account and owner and day (platform.ai_change_daily_emails, 0571), in the time
 *   zone of the account's first hotel with AI changes; a failed send is tried again.
 */
export const DAILY_EMAIL_HOUR = 7;
/** Lines under "All changes"; past it, "and 4 more". */
export const DAILY_EMAIL_MAX_LINES = 20;
const MAX_CHECK_LINES = 5;
/** Changes read for one email; more are only counted. */
const MAX_CHANGES = 100;
const MAX_ATTEMPTS = 5;
const RETRY_AFTER = "10 minutes";
const RETENTION = "90 days";

/** One AI change of the day, as the email names it. */
export type DailyChange = {
  id: string;
  propertyId: string;
  propertyName: string;
  /** "room_block_create@1" */
  action: string;
  arguments: Readonly<Record<string, unknown>>;
  /** The action's allow-listed answer (room lines with their room numbers, for a check-in). */
  result: unknown;
  /** vayada gave up on it: it can't tell whether it went through. */
  unsure: boolean;
  finishedAt: Date;
  personName: string | null;
  personEmail: string;
  surface: "mcp" | "in_app";
  client: string;
  undoneAt: Date | null;
  redoneAt: Date | null;
  /**
   * An undone price change (VAY-2641): how many of its prices stayed as a person set them since
   * (its Undo's count); null for every other change.
   */
  undoneKept?: number | null;
};

/** The records the lines name, read by id: never a guest's details. */
export type DailyFacts = {
  /** Room id (lower case) to its number. */
  rooms: ReadonlyMap<string, string>;
  /** Booking id (lower case) to its booking number. */
  bookings: ReadonlyMap<string, string>;
  /** Block id (lower case) to its room and nights (ends_on is its last night). */
  blocks: ReadonlyMap<string, { roomId: string | null; startsOn: string; endsOn: string }>;
};

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAY_MS = 86_400_000;
const ROOM_STATES: Readonly<Record<string, string>> = {
  available: "available",
  maintenance: "maintenance",
  out_of_order: "out of order",
};

const str = (value: unknown): string => (typeof value === "string" ? value : "");
const ids = (value: unknown): string[] =>
  Array.isArray(value) ? value.map(str).filter(Boolean) : [];
const plural = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;
/** Text from the database on one plain line: nothing smuggled in as a new line or a link. */
const clean = (value: string) =>
  value
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .trim()
    .slice(0, 80);

/** "2026-12-05" -> "Sat 5 Dec" (the email is about yesterday: never another year). */
export function dayText(date: string): string {
  const day = new Date(`${date}T00:00:00Z`);
  return `${WEEKDAYS[day.getUTCDay()]} ${day.getUTCDate()} ${MONTHS[day.getUTCMonth()]}`;
}

function previousDay(date: string): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) - DAY_MS).toISOString().slice(0, 10);
}

function nightCount(first: string, afterLast: string): number | null {
  const count = Math.round(
    (Date.parse(`${afterLast}T00:00:00Z`) - Date.parse(`${first}T00:00:00Z`)) / DAY_MS,
  );
  return Number.isFinite(count) && count >= 1 ? count : null;
}

/** A block's nights: ends_on is its last night. */
const blockNights = (startsOn: string, endsOn: string) =>
  nightCount(
    startsOn,
    new Date(Date.parse(`${endsOn}T00:00:00Z`) + DAY_MS).toISOString().slice(0, 10),
  );

function roomsText(numbers: readonly string[], asked: number): string {
  if (numbers.length === 0) return asked > 1 ? `${asked} rooms` : "a room";
  return numbers.length === 1 ? `room ${numbers[0]}` : `rooms ${listText(numbers)}`;
}

/**
 * The line's words: "Blocked room 12 for 3 nights", "Added a private note to booking VAY-1042".
 * Rooms by number and bookings by booking number; a record that is gone gets a plain word.
 */
export function changeTitle(change: DailyChange, facts: DailyFacts, timeZone: string): string {
  const args = change.arguments;
  const room = (id: string) => {
    const number = facts.rooms.get(id.toLowerCase());
    return number ? `room ${clean(number)}` : "a room";
  };
  const numbersOf = (roomIds: readonly string[]) =>
    [...new Set(roomIds.map((id) => facts.rooms.get(id.toLowerCase())))]
      .filter((number): number is string => !!number)
      .map(clean);
  // Booking Admin's routes call the booking bookingId (VAY-2532 E).
  const reference = facts.bookings.get(
    str(args["guestBookingId"] ?? args["bookingId"]).toLowerCase(),
  );
  const booking = reference ? `booking ${clean(reference)}` : "a booking";
  const nightsFor = (count: number | null) => (count ? ` for ${plural(count, "night")}` : "");
  /** The room of the booking's line the change was for, from the change's own answer. */
  const lineRoom = () => {
    const assignments = (change.result as { reservation?: { assignments?: unknown } } | null)
      ?.reservation?.assignments;
    const line = Array.isArray(assignments)
      ? (assignments as { assignmentId?: unknown; roomNumber?: unknown }[]).find(
          (item) =>
            str(item.assignmentId).toLowerCase() === str(args["assignmentId"]).toLowerCase(),
        )
      : undefined;
    return str(line?.roomNumber) ? `, room ${clean(str(line?.roomNumber))}` : "";
  };

  switch (change.action) {
    case "room_block_create@1": {
      const roomIds = ids(args["roomIds"]);
      return `Blocked ${roomsText(numbersOf(roomIds), roomIds.length)}${nightsFor(
        blockNights(str(args["startsOn"]), str(args["endsOn"])),
      )}`;
    }
    case "room_block_release@1": {
      const block = facts.blocks.get(str(args["blockId"]).toLowerCase());
      if (!block) return "Released a room block";
      return `Released the block on ${block.roomId ? room(block.roomId) : "a room"}${nightsFor(
        blockNights(block.startsOn, block.endsOn),
      )}`;
    }
    case "room_block_release_many@1": {
      const blockIds = ids(args["blockIds"]);
      const blocks = blockIds
        .map((id) => facts.blocks.get(id.toLowerCase()))
        .filter((block): block is NonNullable<typeof block> => !!block);
      if (blocks.length === 0) return "Released room blocks";
      const roomIds = blocks.map((block) => block.roomId).filter((id): id is string => !!id);
      return `Released the blocks on ${roomsText(numbersOf(roomIds), blockIds.length)}${nightsFor(
        blockNights(blocks[0]!.startsOn, blocks[0]!.endsOn),
      )}`;
    }
    case "room_status_set@1": {
      const target =
        ROOM_STATES[str((args["changes"] as { status?: unknown } | undefined)?.status)];
      return target
        ? `Set ${room(str(args["roomUnitId"]))} to ${target}`
        : `Changed ${room(str(args["roomUnitId"]))}`;
    }
    case "thread_mark_done@1":
      return "Marked a guest conversation as done";
    case "thread_follow_up@1": {
      const until = Date.parse(str(args["followUpAt"]));
      return Number.isNaN(until)
        ? "Set a guest conversation aside"
        : `Set a guest conversation aside until ${dayText(hotelClock(new Date(until), timeZone).date)}`;
    }
    case "thread_reopen@1":
      return "Opened a guest conversation again";
    case "inbox_reply_draft_save@1":
      return "Saved a reply draft in a guest conversation";
    case "inbox_reply_draft_discard@1":
      return "Discarded a reply draft in a guest conversation";
    case "review_reply_draft_save@1":
      return "Saved a response draft for a guest review";
    case "review_reply_draft_discard@1":
      return "Discarded a response draft for a guest review";
    case "review_reply_publish@1":
      return "Published a response to a guest review";
    case "inbox_message_send@1":
      return "Sent a message to a guest";
    case "booking_change_accept@1":
      return `Approved the change the guest asked for on ${booking}`;
    case "booking_change_decline@1":
      return `Declined the change the guest asked for on ${booking}`;
    case "booking_extras_accept@1":
      return `Accepted the extras the guest asked for on ${booking}`;
    case "booking_extras_decline@1":
      return `Declined the extras the guest asked for on ${booking}`;
    case "booking_request_reject@1":
      return `Rejected the request for ${booking}`;
    case "booking_cancel@1":
      return `Cancelled ${booking}`;
    case "booking_dates_change@1":
      return `Changed the dates of ${booking}`;
    case "booking_page_publish@1":
      // Whether it went live is the card's and change_status's to say.
      return "Asked to publish the booking page";
    case "booking_note_add@1":
      return `Added a private note to ${booking}`;
    case "booking_note_delete@1":
      return `Deleted a private note on ${booking}`;
    case "booking_room_move@1":
      return `Moved ${booking} to ${room(str(args["roomId"]))}`;
    case "booking_check_in@1":
      return `Checked in ${booking}${lineRoom()}`;
    case "booking_check_in_reverse@1":
      return `Took back the check-in of ${booking}${lineRoom()}`;
    case "booking_check_out@1":
      return `Checked out ${booking}${lineRoom()}`;
    case "booking_mark_paid@1":
      return `Marked ${booking} as paid`;
    case "booking_request_accept@1":
      return `Accepted the request for ${booking}`;
    case "booking_create@1": {
      // The guest's name is in the arguments: never read it.
      const stay = (Array.isArray(args["stays"]) ? args["stays"][0] : null) as Record<
        string,
        unknown
      > | null;
      const checkIn = str(stay?.["checkIn"]);
      const nights = nightCount(checkIn, str(stay?.["checkOut"]));
      const where = stay ? ` into ${room(str(stay["roomId"]))}` : "";
      return `Booked a guest${where}${nights ? `, ${plural(nights, "night")} from ${dayText(checkIn)}` : ""}`;
    }
    case "booking_confirmation_email_send@1":
      return `Sent the booking confirmation again for ${booking}`;
    case "promo_code_create@1": {
      const code = clean(str(args["code"]));
      return code ? `Created the promo code ${code}` : "Created a promo code";
    }
    case "prices_change@1": {
      const done = change.result as { prices?: unknown; minStay?: unknown } | null;
      const counted = (value: unknown, one: string) =>
        typeof value === "number" && value > 0 ? plural(value, one) : null;
      const what = [counted(done?.prices, "price"), counted(done?.minStay, "minimum stay")]
        .filter((part): part is string => !!part)
        .join(" and ");
      const from = str(args["from"]);
      const through = str(args["through"]);
      const day = /^\d{4}-\d{2}-\d{2}$/;
      const when =
        day.test(from) && day.test(through)
          ? from === through
            ? ` for ${dayText(from)}`
            : ` from ${dayText(from)} to ${dayText(through)}`
          : "";
      return `Changed ${what || "prices"}${when}`;
    }
    default:
      return "Made a change";
  }
}

function whoText(change: DailyChange): string {
  const person = clean(change.personName ?? "") || clean(change.personEmail);
  const app =
    change.surface === "in_app" ? "Ask AI" : (KNOWN_AI_APPS[change.client] ?? "an AI app");
  return `${person} with ${app}`;
}

/** "Undone at 09:30." / "Undone at 18:10, redone at 18:15." / "Undone on Sun 6 Dec at 06:10." */
function sinceText(change: DailyChange, day: string, timeZone: string): string {
  const at = (when: Date) => {
    const clock = hotelClock(when, timeZone);
    return clock.date === day ? `at ${clock.time}` : `on ${dayText(clock.date)} at ${clock.time}`;
  };
  if (!change.undoneAt) return "";
  if (change.redoneAt) return ` Undone ${at(change.undoneAt)}, redone ${at(change.redoneAt)}.`;
  // A price Undo leaves prices a person changed since as they are (VAY-2641): say how many.
  const kept = change.undoneKept ?? 0;
  return kept > 0
    ? ` Undone ${at(change.undoneAt)}. ${undoKeptText(kept)}.`
    : ` Undone ${at(change.undoneAt)}.`;
}

export type DailyEmailInput = {
  /** The hotel day the email is about ("2026-12-05"). */
  day: string;
  timeZone: string;
  accountName: string;
  /** The day's changes, oldest first (at most MAX_CHANGES). */
  changes: readonly DailyChange[];
  /** How many there were in all. */
  total: number;
  facts: DailyFacts;
  pmsOrigin?: string;
};

/** The email's words, as on the approved design page (plain text, English). */
export function dailyEmailText(input: DailyEmailInput): { subject: string; text: string } {
  const { day, timeZone, changes, facts } = input;
  const hotels = [...new Set(changes.map((change) => change.propertyId))];
  const place = clean(hotels.length === 1 ? changes[0]!.propertyName : input.accountName);
  const line = (change: DailyChange, tail: string) =>
    `- ${hotelClock(change.finishedAt, timeZone).time} ${changeTitle(change, facts, timeZone)}. ${whoText(change)}.${tail}`;

  const unsure = changes.filter((change) => change.unsure);
  const undone = changes.filter((change) => change.undoneAt && !change.redoneAt).length;
  const summary = [
    `On ${dayText(day)}, AI made ${plural(input.total, "change")} in ${place}.`,
    ...(undone > 0 ? [`${undone} ${undone === 1 ? "was" : "were"} undone since.`] : []),
    ...(unsure.length > 0
      ? [
          `For ${unsure.length}, vayada can't tell whether ${unsure.length === 1 ? "it" : "they"} went through.`,
        ]
      : []),
  ].join(" ");

  const more = (count: number) => (count > 0 ? [`- and ${count} more in the vayada PMS.`] : []);
  const check = unsure.length
    ? [
        "",
        "Please check",
        ...unsure
          .slice(0, MAX_CHECK_LINES)
          .map((change) =>
            line(
              change,
              " vayada can't tell whether this went through: check it in vayada before anyone tries again.",
            ),
          ),
        ...more(unsure.length - MAX_CHECK_LINES),
      ]
    : [];

  const shown = changes.slice(0, DAILY_EMAIL_MAX_LINES);
  const all = ["", "All changes"];
  for (const hotel of hotels) {
    const mine = shown.filter((change) => change.propertyId === hotel);
    if (mine.length === 0) continue;
    if (hotels.length > 1) all.push(...(all.length > 2 ? [""] : []), clean(mine[0]!.propertyName));
    for (const change of mine)
      all.push(
        line(
          change,
          `${sinceText(change, day, timeZone)}${change.unsure ? " Not sure it went through." : ""}`,
        ),
      );
  }
  all.push(...more(input.total - shown.length));

  const link = input.pmsOrigin
    ? `${input.pmsOrigin.replace(/\/+$/, "")}/settings/ai-changes`
    : null;
  const text = [
    "Hello,",
    "",
    summary,
    ...check,
    ...all,
    "",
    `Didn't expect one of these? Undo it in the vayada PMS under Settings › AI changes, within 7 days or before its nights are over${link ? ":" : "."}`,
    ...(link ? [link] : []),
    "",
    `You get this email on days when AI changed something in your account. Times are hotel time (${timeZone}).`,
    "vayada",
  ].join("\n");
  return {
    subject: `${plural(input.total, "AI change")} in ${place} on ${dayText(day)}`,
    text,
  };
}

type Queryable = Pick<pg.Pool, "query">;

export type AiChangeDailyEmailResult = { emails: number; failed: number; purged: number };

/** The job, run every few minutes on the API's own login: sends each due email once. */
export function createAiChangeDailyEmail(config: {
  pool: Queryable;
  delivery: AiConnectionOwnerEmailDelivery;
  pmsOrigin?: string;
  log?: { warn(details: object, message: string): void };
  now?: () => Date;
}): () => Promise<AiChangeDailyEmailResult> {
  const { pool } = config;
  const now = config.now ?? (() => new Date());

  /**
   * Accounts with an AI change in the last two days, and their time zone: that of the account's
   * first hotel (by when it was made), so its day never moves; without one, the first hotel with
   * AI changes.
   */
  async function accounts(at: Date) {
    return (
      await pool.query<{ organization_id: string; account_name: string; time_zone: string | null }>(
        `SELECT op.organization_id::text AS organization_id, o.name AS account_name,
                COALESCE(
                  (SELECT first_loc.timezone
                     FROM identity.organization_resource_links link
                     JOIN hotel_catalog.properties first_prop ON first_prop.id::text = link.resource_id
                     JOIN hotel_catalog.property_locations first_loc
                       ON first_loc.property_id = first_prop.id
                    WHERE link.organization_id = op.organization_id AND link.status = 'active'
                      AND link.product = 'pms' AND link.resource_type = 'pms_property'
                      AND link.relationship IN ('owner', 'operator')
                      AND NULLIF(btrim(first_loc.timezone), '') IS NOT NULL
                    ORDER BY first_prop.created_at, first_prop.id
                    LIMIT 1),
                  (array_agg(loc.timezone ORDER BY prop.created_at, prop.id)
                     FILTER (WHERE NULLIF(btrim(loc.timezone), '') IS NOT NULL))[1]
                ) AS time_zone
           FROM platform.ai_operations op
           JOIN identity.organizations o
             ON o.id = op.organization_id AND o.kind = 'hotel_group' AND o.status = 'active'
           JOIN hotel_catalog.properties prop ON prop.id = op.property_id
           LEFT JOIN hotel_catalog.property_locations loc ON loc.property_id = op.property_id
          WHERE op.created_at > $1::timestamptz - interval '3 days'
            AND op.finished_at > $1::timestamptz - interval '2 days'
            AND op.undoes_operation_id IS NULL
            AND (op.status = 'done' OR (op.status = 'failed' AND op.error_code = 'gave_up'))
          GROUP BY op.organization_id, o.name
          ORDER BY op.organization_id`,
        [at],
      )
    ).rows;
  }

  /** The account's active owners whose email for the day is still due. */
  async function ownersDue(organizationId: string, day: string, at: Date) {
    return (
      await pool.query<{ user_id: string; email: string }>(
        `SELECT ou.id::text AS user_id, ou.email
           FROM identity.organization_memberships om
           JOIN identity.users ou ON ou.id = om.user_id
          WHERE om.organization_id = $1::uuid AND om.role_key = 'hotel_owner'
            AND om.status = 'active' AND ou.status = 'active'
            AND NOT EXISTS (
              SELECT 1 FROM platform.ai_change_daily_emails e
               WHERE e.organization_id = om.organization_id AND e.user_id = ou.id
                 AND e.summary_date = $2::date
                 AND (e.status = 'sent' OR e.attempts >= ${MAX_ATTEMPTS}
                      OR e.claimed_at > $3::timestamptz - interval '${RETRY_AFTER}'))
          ORDER BY ou.id`,
        [organizationId, day, at],
      )
    ).rows;
  }

  async function changesOf(organizationId: string, day: string, timeZone: string) {
    const rows = (
      await pool.query<{
        id: string;
        property_id: string;
        property_name: string;
        action: string;
        arguments: Record<string, unknown>;
        result: unknown;
        unsure: boolean;
        finished_at: Date;
        person_name: string | null;
        person_email: string;
        surface: "mcp" | "in_app";
        client: string;
        undone_at: Date | null;
        redone_at: Date | null;
        undone_kept: unknown;
        total: string;
      }>(
        `SELECT op.id::text AS id, op.property_id::text AS property_id,
                prop.display_name AS property_name,
                op.action || '@' || op.action_version AS action, op.arguments, op.result,
                op.status = 'failed' AS unsure, op.finished_at,
                NULLIF(btrim(u.name), '') AS person_name, u.email AS person_email,
                op.surface, op.client, undo.finished_at AS undone_at, redo.finished_at AS redone_at,
                CASE WHEN undo.action = 'prices_change_undo' THEN undo.result -> 'kept' END
                  AS undone_kept,
                count(*) OVER () AS total
           FROM platform.ai_operations op
           JOIN identity.users u ON u.id = op.user_id
           JOIN hotel_catalog.properties prop ON prop.id = op.property_id
           LEFT JOIN LATERAL (
             SELECT x.id, x.finished_at, x.action, x.result FROM platform.ai_operations x
              WHERE x.undoes_operation_id = op.id AND x.status = 'done'
              ORDER BY x.created_at DESC LIMIT 1) undo ON true
           LEFT JOIN LATERAL (
             SELECT y.finished_at FROM platform.ai_operations y
              WHERE y.undoes_operation_id = undo.id AND y.status = 'done'
              ORDER BY y.created_at DESC LIMIT 1) redo ON true
          WHERE op.organization_id = $1::uuid AND op.undoes_operation_id IS NULL
            AND (op.status = 'done' OR (op.status = 'failed' AND op.error_code = 'gave_up'))
            AND op.created_at > (($2::date)::timestamp AT TIME ZONE $3) - interval '1 day'
            AND op.finished_at >= ($2::date)::timestamp AT TIME ZONE $3
            AND op.finished_at < ($2::date + 1)::timestamp AT TIME ZONE $3
          ORDER BY op.finished_at, op.id
          LIMIT ${MAX_CHANGES}`,
        [organizationId, day, timeZone],
      )
    ).rows;
    const changes: DailyChange[] = rows.map((row) => ({
      id: row.id,
      propertyId: row.property_id,
      propertyName: row.property_name,
      action: row.action,
      arguments: row.arguments,
      result: row.result,
      unsure: row.unsure,
      finishedAt: row.finished_at,
      personName: row.person_name,
      personEmail: row.person_email,
      surface: row.surface,
      client: row.client,
      undoneAt: row.undone_at,
      redoneAt: row.redone_at,
      undoneKept: typeof row.undone_kept === "number" ? row.undone_kept : null,
    }));
    return { changes, total: rows.length ? Number(rows[0]!.total) : 0 };
  }

  /** Room numbers, booking numbers and block nights by id: the only records the lines name. */
  async function factsOf(changes: readonly DailyChange[]): Promise<DailyFacts> {
    // Only records of the account's own hotels: an id another account uses never prints its number.
    const hotels = [...new Set(changes.map((change) => change.propertyId))];
    const roomIds = new Set<string>();
    const bookingIds = new Set<string>();
    const blockIds = new Set<string>();
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const add = (set: Set<string>, value: unknown) => {
      if (typeof value === "string" && uuid.test(value)) set.add(value.toLowerCase());
    };
    for (const { arguments: args } of changes) {
      ids(args["roomIds"]).forEach((id) => add(roomIds, id));
      add(roomIds, args["roomUnitId"]);
      add(roomIds, args["roomId"]);
      if (Array.isArray(args["stays"]))
        add(roomIds, (args["stays"][0] as { roomId?: unknown } | undefined)?.roomId);
      add(bookingIds, args["guestBookingId"]);
      add(bookingIds, args["bookingId"]);
      add(blockIds, args["blockId"]);
      ids(args["blockIds"]).forEach((id) => add(blockIds, id));
    }
    const blocks = new Map<string, { roomId: string | null; startsOn: string; endsOn: string }>();
    if (blockIds.size > 0) {
      const rows = await pool.query<{
        id: string;
        room_id: string | null;
        starts_on: string;
        ends_on: string;
      }>(
        `SELECT id::text, room_id::text, starts_on::text, ends_on::text
           FROM pms.room_blocks WHERE id = ANY($1::uuid[]) AND property_id = ANY($2::uuid[])`,
        [[...blockIds], hotels],
      );
      for (const row of rows.rows) {
        blocks.set(row.id, { roomId: row.room_id, startsOn: row.starts_on, endsOn: row.ends_on });
        if (row.room_id) roomIds.add(row.room_id);
      }
    }
    const rooms = new Map<string, string>();
    if (roomIds.size > 0) {
      const rows = await pool.query<{ id: string; room_number: string }>(
        `SELECT id::text, room_number FROM pms.rooms
          WHERE id = ANY($1::uuid[]) AND property_id = ANY($2::uuid[])`,
        [[...roomIds], hotels],
      );
      for (const row of rows.rows) rooms.set(row.id, row.room_number);
    }
    const bookings = new Map<string, string>();
    if (bookingIds.size > 0) {
      const rows = await pool.query<{ id: string; public_reference: string }>(
        `SELECT id::text, public_reference FROM booking.guest_bookings
          WHERE id = ANY($1::uuid[]) AND property_id = ANY($2::uuid[])`,
        [[...bookingIds], hotels],
      );
      for (const row of rows.rows) bookings.set(row.id, row.public_reference);
    }
    return { rooms, bookings, blocks };
  }

  /** Takes the owner's email for the day, unless it went out or another run has it now. */
  async function claim(
    organizationId: string,
    userId: string,
    day: string,
    count: number,
    at: Date,
  ) {
    const claimed = await pool.query(
      `INSERT INTO platform.ai_change_daily_emails AS e
         (organization_id, user_id, summary_date, change_count, status, claimed_at)
       VALUES ($1::uuid, $2::uuid, $3::date, $4, 'sending', $5::timestamptz)
       ON CONFLICT (organization_id, user_id, summary_date) DO UPDATE
          SET status = 'sending', attempts = e.attempts + 1, claimed_at = EXCLUDED.claimed_at,
              change_count = EXCLUDED.change_count
        WHERE e.status <> 'sent' AND e.attempts < ${MAX_ATTEMPTS}
          AND e.claimed_at <= EXCLUDED.claimed_at - interval '${RETRY_AFTER}'
       RETURNING 1`,
      [organizationId, userId, day, count, at],
    );
    return (claimed.rowCount ?? 0) > 0;
  }

  const settle = (organizationId: string, userId: string, day: string, sentAt: Date | null) =>
    pool.query(
      `UPDATE platform.ai_change_daily_emails
          SET status = $4, sent_at = $5::timestamptz
        WHERE organization_id = $1::uuid AND user_id = $2::uuid AND summary_date = $3::date
          AND status = 'sending'`,
      [organizationId, userId, day, sentAt ? "sent" : "failed", sentAt],
    );

  return async () => {
    const at = now();
    const result: AiChangeDailyEmailResult = { emails: 0, failed: 0, purged: 0 };
    const purged = await pool.query(
      `DELETE FROM platform.ai_change_daily_emails
        WHERE summary_date < ($1::timestamptz - interval '${RETENTION}')::date`,
      [at],
    );
    result.purged = purged.rowCount ?? 0;

    for (const account of await accounts(at)) {
      try {
        const timeZone = validTimeZone(account.time_zone);
        const clock = hotelClock(at, timeZone);
        if (clock.hour < DAILY_EMAIL_HOUR) continue;
        const day = previousDay(clock.date);
        const owners = await ownersDue(account.organization_id, day, at);
        if (owners.length === 0) continue;
        const { changes, total } = await changesOf(account.organization_id, day, timeZone);
        if (total === 0) continue;
        const { subject, text } = dailyEmailText({
          day,
          timeZone,
          accountName: account.account_name,
          changes,
          total,
          facts: await factsOf(changes),
          ...(config.pmsOrigin ? { pmsOrigin: config.pmsOrigin } : {}),
        });
        for (const owner of owners) {
          if (!(await claim(account.organization_id, owner.user_id, day, total, at))) continue;
          try {
            await config.delivery.send({
              to: owner.email,
              subject,
              text,
              // A retry after a lost answer is dropped by the provider, not sent twice.
              idempotencyKey: `ai-change-daily:${account.organization_id}:${owner.user_id}:${day}`,
              emailProduct: "platform",
            });
            await settle(account.organization_id, owner.user_id, day, at);
            result.emails += 1;
          } catch (error) {
            result.failed += 1;
            await settle(account.organization_id, owner.user_id, day, null);
            config.log?.warn(
              { err: error, organizationId: account.organization_id },
              "AI change daily email: a send failed; it is tried again",
            );
          }
        }
      } catch (error) {
        result.failed += 1;
        config.log?.warn(
          { err: error, organizationId: account.organization_id },
          "AI change daily email: an account failed",
        );
      }
    }
    return result;
  };
}
