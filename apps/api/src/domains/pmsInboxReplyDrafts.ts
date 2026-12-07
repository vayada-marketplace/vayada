// VAY-2527 (decision 250): a reply an AI app saved as a draft in a guest conversation. It waits in
// the Inbox reply box, marked "AI draft", until a person sends it, discards it, or Undo removes
// it; nothing reaches the guest until a person presses Send. One draft per conversation, and
// vayada never writes over one that waits. Only an AI change saves one (people's own drafts stay
// in their browser); the person, or Undo as the person, discards it.
//
// While a draft waits, a reply sent in that conversation is checked first: one that holds an
// email, phone number or booking reference of another booking at the property is not sent
// (holdsOtherBookingDetails, called by the reply command inside its transaction). A sent reply
// removes the draft.
import {
  runRetrySafeWrite,
  type RetrySafePool,
  type RetrySafeQueryable,
  type WriteContext,
} from "./retrySafeWrite.js";

export type PmsInboxReplyDraft = {
  id: string;
  text: string;
  createdAt: string;
  /** The newest guest message when it was saved; null when the guest had written nothing. */
  basedThroughMessageId: string | null;
  /** An AI app saved it, for this person. */
  madeByAi: { forUserId: string; forName: string | null };
};

export type PmsInboxReplyDraftError = {
  code:
    | "thread_not_found"
    | "thread_version_conflict"
    /** A draft already waits in this conversation: vayada never writes over it. */
    | "reply_draft_exists"
    /** This conversation can't take a reply here (e.g. Instagram is answered in Instagram). */
    | "reply_not_possible"
    /** Sent, discarded or undone already. */
    | "reply_draft_not_found";
  message: string;
  currentVersion?: number;
};

export type PmsInboxReplyDraftResult<T> =
  | { ok: true; value: T; replayed: boolean }
  | { ok: false; error: PmsInboxReplyDraftError };

export type SavedReplyDraft = {
  propertyId: string;
  threadId: string;
  draftId: string;
  createdAt: string;
};

export type DiscardedReplyDraft = {
  propertyId: string;
  threadId: string;
  draftId: string;
  discarded: true;
};

export type PmsInboxReplyDraftPort = {
  /** The draft waiting in a conversation, or null. */
  find(propertyId: string, threadId: string): Promise<PmsInboxReplyDraft | null>;
  /** An AI change saves a draft: the conversation's version must be the one it read. */
  save(input: {
    propertyId: string;
    threadId: string;
    text: string;
    expectedThreadVersion: number;
    madeForUserId: string;
    aiOperationId: string;
    write: WriteContext;
  }): Promise<PmsInboxReplyDraftResult<SavedReplyDraft>>;
  /** A person (or Undo, as the person) discards exactly this draft. */
  discard(input: {
    propertyId: string;
    threadId: string;
    draftId: string;
    write: WriteContext;
  }): Promise<PmsInboxReplyDraftResult<DiscardedReplyDraft>>;
  close?(): Promise<void>;
};

const THREAD_NOT_FOUND: PmsInboxReplyDraftError = {
  code: "thread_not_found",
  message: "PMS Inbox conversation was not found.",
};

type DraftRow = {
  id: string;
  text: string;
  createdAt: Date | string;
  basedThroughMessageId: string | null;
  forUserId: string;
  forName: string | null;
};

const iso = (value: Date | string) => new Date(value).toISOString();

export function createPgPmsInboxReplyDraftPort(pool: RetrySafePool): PmsInboxReplyDraftPort {
  /** The conversation's property, or null when it is not this property's. */
  const threadOf = (propertyId: string, threadId: string) => async (client: RetrySafeQueryable) => {
    const found = await client.query<{ propertyId: string }>(
      `SELECT property_id::text AS "propertyId" FROM pms.message_threads
       WHERE id = $1::uuid AND property_id = $2::uuid`,
      [threadId, propertyId],
    );
    return found.rows[0]?.propertyId ?? null;
  };

  return {
    async find(propertyId, threadId) {
      const result = await pool.query<DraftRow>(
        `SELECT draft.id::text, draft.body AS text, draft.created_at AS "createdAt",
                draft.based_through_message_id::text AS "basedThroughMessageId",
                draft.made_for_user_id::text AS "forUserId",
                NULLIF(BTRIM(person.name), '') AS "forName"
         FROM pms.inbox_reply_drafts draft
         LEFT JOIN identity.users person ON person.id = draft.made_for_user_id
         WHERE draft.property_id = $1::uuid AND draft.thread_id = $2::uuid`,
        [propertyId, threadId],
      );
      const row = result.rows[0];
      if (!row) return null;
      return {
        id: row.id,
        text: row.text,
        createdAt: iso(row.createdAt),
        basedThroughMessageId: row.basedThroughMessageId,
        madeByAi: { forUserId: row.forUserId, forName: row.forName },
      };
    },

    async save(input) {
      let refusal: PmsInboxReplyDraftError = THREAD_NOT_FOUND;
      const outcome = await runRetrySafeWrite<SavedReplyDraft>(pool, {
        product: "pms",
        operation: "pms.inbox.reply_draft.save",
        write: input.write,
        request: {
          threadId: input.threadId,
          text: input.text,
          expectedThreadVersion: input.expectedThreadVersion,
        },
        resolvePropertyId: threadOf(input.propertyId, input.threadId),
        async run(client, propertyId) {
          const thread = await client.query<{ version: string; deliveryChannel: string }>(
            `SELECT version::text, delivery_channel AS "deliveryChannel"
             FROM pms.message_threads
             WHERE id = $1::uuid AND property_id = $2::uuid
             FOR UPDATE`,
            [input.threadId, propertyId],
          );
          const row = thread.rows[0];
          if (!row) return null;
          const version = Number(row.version);
          if (version !== input.expectedThreadVersion) {
            refusal = {
              code: "thread_version_conflict",
              message: "PMS Inbox conversation changed. Reload it and try again.",
              currentVersion: version,
            };
            return null;
          }
          // The reply command's own rule (VAY-2540): Instagram is answered in Instagram.
          if (row.deliveryChannel !== "ota" && row.deliveryChannel !== "email") {
            refusal = {
              code: "reply_not_possible",
              message: "This conversation can't be answered from the vayada Inbox.",
            };
            return null;
          }
          const waiting = await client.query<{ id: string }>(
            `SELECT id::text FROM pms.inbox_reply_drafts
             WHERE thread_id = $1::uuid AND property_id = $2::uuid`,
            [input.threadId, propertyId],
          );
          if (waiting.rows[0]) {
            refusal = {
              code: "reply_draft_exists",
              message:
                "A draft already waits in this conversation. vayada never writes over it: a person sends or discards it first.",
            };
            return null;
          }
          const inserted = await client.query<{ id: string; createdAt: Date | string }>(
            `INSERT INTO pms.inbox_reply_drafts (
               property_id, thread_id, body, based_through_message_id, made_for_user_id,
               ai_operation_id
             )
             SELECT $1::uuid, $2::uuid, $3, (
                      SELECT message.id FROM pms.messages message
                      WHERE message.thread_id = $2::uuid AND message.property_id = $1::uuid
                        AND message.direction = 'inbound'
                      ORDER BY message.sent_at DESC, message.id DESC
                      LIMIT 1
                    ), $4::uuid, $5::uuid
             RETURNING id::text, created_at AS "createdAt"`,
            [propertyId, input.threadId, input.text, input.madeForUserId, input.aiOperationId],
          );
          const draft = inserted.rows[0]!;
          return {
            value: {
              propertyId,
              threadId: input.threadId,
              draftId: draft.id,
              createdAt: iso(draft.createdAt),
            },
            status: 201,
            resource: { type: "pms.inbox_reply_draft", id: draft.id },
            // Ids only: the draft's text stays out of the audit row.
            auditPayload: { threadId: input.threadId, aiOperationId: input.aiOperationId },
          };
        },
      });
      return outcome.kind === "changed"
        ? { ok: true, value: outcome.value, replayed: outcome.replayed }
        : { ok: false, error: refusal };
    },

    async discard(input) {
      let refusal: PmsInboxReplyDraftError = THREAD_NOT_FOUND;
      const outcome = await runRetrySafeWrite<DiscardedReplyDraft>(pool, {
        product: "pms",
        operation: "pms.inbox.reply_draft.discard",
        write: input.write,
        request: { threadId: input.threadId, draftId: input.draftId },
        resolvePropertyId: threadOf(input.propertyId, input.threadId),
        async run(client, propertyId) {
          const deleted = await client.query<{ id: string }>(
            `DELETE FROM pms.inbox_reply_drafts
             WHERE id = $1::uuid AND thread_id = $2::uuid AND property_id = $3::uuid
             RETURNING id::text`,
            [input.draftId, input.threadId, propertyId],
          );
          if (!deleted.rows[0]) {
            refusal = {
              code: "reply_draft_not_found",
              message: "This draft was sent or discarded already.",
            };
            return null;
          }
          return {
            value: {
              propertyId,
              threadId: input.threadId,
              draftId: input.draftId,
              discarded: true,
            },
            status: 200,
            resource: { type: "pms.inbox_reply_draft", id: input.draftId },
            auditPayload: { threadId: input.threadId },
          };
        },
      });
      return outcome.kind === "changed"
        ? { ok: true, value: outcome.value, replayed: outcome.replayed }
        : { ok: false, error: refusal };
    },
  };
}

/** The draft waiting in a conversation, locked for the reply that is being sent; null if none. */
export async function lockWaitingReplyDraft(
  client: RetrySafeQueryable,
  propertyId: string,
  threadId: string,
): Promise<string | null> {
  const result = await client.query<{ id: string }>(
    `SELECT id::text FROM pms.inbox_reply_drafts
     WHERE property_id = $1::uuid AND thread_id = $2::uuid
     FOR UPDATE`,
    [propertyId, threadId],
  );
  return result.rows[0]?.id ?? null;
}

/** A sent reply removes the draft that waited. */
export async function removeReplyDraft(client: RetrySafeQueryable, draftId: string): Promise<void> {
  await client.query(`DELETE FROM pms.inbox_reply_drafts WHERE id = $1::uuid`, [draftId]);
}

/** What in a reply could name another booking: emails, phone numbers and booking references. */
export type ReplyTextCandidates = {
  /** Lower case. */
  emails: string[];
  /**
   * The digits of each phone-like run (7 or more). A booking's phone matches when its key (last 9
   * digits, or all 7-8) is inside a run, so a number written with a country code, without one,
   * or run on into the next number ("0171 1234567 (2 guests)") still matches.
   */
  phoneRuns: string[];
  /** Upper case: "VAY-…", "PMS-…", "CHX-…" and the like. */
  references: string[];
};

const EMAIL = /[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9-]+)+/gi;
// Digits that stand on their own (not inside a word, a code or an id), on one line. Separators
// include the no-break and thin spaces and the Unicode dashes a phone number is often written with.
const PHONE = /(?<![0-9a-z])\+?\d[\d \t().\-/\u00a0\u2009\u202f\u2010-\u2015]{5,}\d(?![0-9a-z])/gi;
const REFERENCE = /\b[a-z]{2,5}-[0-9a-z]{4,40}\b/gi;

/** A booking's phone number as the check compares it: its last 9 digits, or whole when shorter. */
export function phoneKeyOf(digits: string): string | null {
  if (digits.length >= 9) return digits.slice(-9);
  if (digits.length >= 7) return digits;
  return null;
}

export function replyTextCandidates(text: string): ReplyTextCandidates {
  const unique = (values: Iterable<string>) => Array.from(new Set(values));
  const emails = unique(Array.from(text.matchAll(EMAIL), (match) => match[0].toLowerCase()));
  // An email's or a reference's own digits are not a phone number.
  const withoutEmails = text.replace(EMAIL, " ");
  const references = unique(
    Array.from(withoutEmails.matchAll(REFERENCE), (match) => match[0].toUpperCase()),
  );
  const phoneRuns = unique(
    Array.from(withoutEmails.replace(REFERENCE, " ").matchAll(PHONE), (match) =>
      match[0].replace(/\D/g, ""),
    ).filter((digits) => digits.length >= 7),
  );
  return { emails, phoneRuns, references };
}

/**
 * Whether a reply holds an email, phone number or booking reference of another booking at the
 * property than the conversation's own. The conversation's own bookings are the one it is linked
 * to and any the same guest made (by the conversation's guest email); a detail one of them also
 * has is theirs. The hotel's own contact details and sender address are never another guest's.
 * Masked OTA contacts ("****") never match. Runs inside the reply's transaction.
 *
 * With no conversation (threadId null: a public review response) no booking is its own, so the
 * details of every booking at the property count.
 */
export async function holdsOtherBookingDetails(
  client: RetrySafeQueryable,
  input: { propertyId: string; threadId: string | null; text: string },
): Promise<boolean> {
  const candidates = replyTextCandidates(input.text);
  if (
    candidates.emails.length === 0 &&
    candidates.phoneRuns.length === 0 &&
    candidates.references.length === 0
  )
    return false;
  const result = await client.query<{ found: boolean }>(
    `WITH conversation AS (
       SELECT thread.guest_booking_id, NULLIF(LOWER(BTRIM(thread.guest_email)), '') AS guest_email
       FROM pms.message_threads thread
       WHERE thread.id = $2::uuid AND thread.property_id = $1::uuid
     ),
     contacts AS (
       SELECT guest_booking.id AS booking_id,
              UPPER(guest_booking.public_reference) AS reference,
              NULLIF(LOWER(BTRIM(booking_guest.email)), '') AS email,
              regexp_replace(COALESCE(booking_guest.phone, ''), '\\D', '', 'g') AS phone_digits
       FROM booking.guest_bookings guest_booking
       LEFT JOIN booking.booking_guests booking_guest
         ON booking_guest.guest_booking_id = guest_booking.id
       WHERE guest_booking.property_id = $1::uuid
     ),
     own_bookings AS (
       SELECT guest_booking_id AS booking_id FROM conversation WHERE guest_booking_id IS NOT NULL
       UNION
       SELECT contacts.booking_id FROM contacts JOIN conversation
         ON contacts.email = conversation.guest_email
     ),
     keyed AS (
       SELECT booking_id, reference, email,
              CASE WHEN length(phone_digits) >= 9 THEN right(phone_digits, 9)
                   WHEN length(phone_digits) >= 7 THEN phone_digits
              END AS phone_key,
              booking_id IN (SELECT booking_id FROM own_bookings) AS own
       FROM contacts
     ),
     hotel AS (
       SELECT NULLIF(LOWER(BTRIM(channel.value)), '') AS email,
              regexp_replace(channel.value, '\\D', '', 'g') AS phone_digits
       FROM hotel_catalog.property_contact_channels channel
       WHERE channel.property_id = $1::uuid
       UNION ALL
       SELECT LOWER(BTRIM(COALESCE(substring(route.from_address from '<([^>]+)>'),
                                   route.from_address))),
              ''
       FROM pms.inbox_email_routes route
       WHERE route.property_id = $1::uuid
     ),
     hotel_keys AS (
       SELECT email,
              CASE WHEN length(phone_digits) >= 9 THEN right(phone_digits, 9)
                   WHEN length(phone_digits) >= 7 THEN phone_digits
              END AS phone_key
       FROM hotel
     )
     SELECT EXISTS (
         SELECT 1 FROM keyed other
         WHERE NOT other.own AND other.email = ANY($3::text[])
           AND other.email IS DISTINCT FROM (SELECT guest_email FROM conversation)
           AND NOT EXISTS (SELECT 1 FROM keyed mine WHERE mine.own AND mine.email = other.email)
           AND NOT EXISTS (SELECT 1 FROM hotel_keys WHERE hotel_keys.email = other.email)
       ) OR EXISTS (
         SELECT 1 FROM keyed other CROSS JOIN unnest($4::text[]) AS run(digits)
         WHERE NOT other.own AND other.phone_key IS NOT NULL
           AND strpos(run.digits, other.phone_key) > 0
           AND NOT EXISTS (
             SELECT 1 FROM keyed mine WHERE mine.own AND mine.phone_key = other.phone_key
           )
           AND NOT EXISTS (
             SELECT 1 FROM hotel_keys WHERE hotel_keys.phone_key = other.phone_key
           )
       ) OR EXISTS (
         SELECT 1 FROM keyed other
         WHERE NOT other.own AND other.reference = ANY($5::text[])
       ) AS found`,
    [
      input.propertyId,
      input.threadId,
      candidates.emails,
      candidates.phoneRuns,
      candidates.references,
    ],
  );
  return result.rows[0]?.found === true;
}
