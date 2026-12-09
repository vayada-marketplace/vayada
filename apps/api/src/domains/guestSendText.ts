// VAY-2532: the text an AI change would send to a guest (a message, an email) or publish (a
// review response), checked before any card is made and again when the Yes runs it. The Inbox's
// rule for AI drafts: no email address, phone number or booking reference of another booking at
// the property; the hotel's own contact details are fine. A public review response also holds no
// link and no bank details, and no email address or phone number but the hotel's own: that is
// decided without reading any booking, so the answer never tells an AI app whether an address or
// a number belongs to a guest of the hotel (decision 206). A message an AI change sends to a guest
// is held to the same rules (the coordinator's call of 12-08): only the conversation's own booking
// references pass; a person can add anything else themselves in vayada's Inbox.
import {
  holdsOtherBookingDetails,
  phoneKeyOf,
  replyTextCandidates,
} from "./pmsInboxReplyDrafts.js";
import type { RetrySafeQueryable } from "./retrySafeWrite.js";

export type GuestSendTextRefusal =
  | "other_booking_details"
  | "public_contact"
  | "public_link_or_bank"
  | "message_contact"
  | "message_link_or_bank";

/** vayada's words to the AI (VAY-2532 design page, "Refused before any card"). */
export const GUEST_SEND_TEXT_REFUSALS: Readonly<Record<GuestSendTextRefusal, string>> = {
  other_booking_details:
    "vayada didn't ask: the text holds an email address, phone number or booking reference of another booking. Leave them out and ask again.",
  public_contact:
    "vayada didn't ask: a public review response can't hold email addresses or phone numbers other than the hotel's own. Leave them out and ask again.",
  public_link_or_bank:
    "vayada didn't ask: a public review response can't hold links or bank details. Leave them out and ask again.",
  message_contact:
    "vayada didn't ask: a message from an AI app can't hold email addresses or phone numbers other than the hotel's own. Leave them out and ask again; a person can add them in vayada's Inbox.",
  message_link_or_bank:
    "vayada didn't ask: a message from an AI app can't hold links or bank details. Leave them out and ask again; a person can add them in vayada's Inbox.",
};

export function isGuestSendTextRefusal(reason: unknown): reason is GuestSendTextRefusal {
  return typeof reason === "string" && Object.hasOwn(GUEST_SEND_TEXT_REFUSALS, reason);
}

/**
 * The text as a reader sees it: compatibility forms folded (full-width letters, ligatures) and
 * invisible format characters (zero-width spaces and joiners, direction marks) left out, so none
 * of them hides a link, an IBAN or an address from the checks.
 */
export function visibleText(text: string): string {
  return text.normalize("NFKC").replace(/\p{Cf}/gu, "");
}

// A web address: with a scheme, starting www., or a domain followed by a path.
const LINK =
  /\b(?:https?:\/\/|ftp:\/\/|www\.)\S|\b[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9-]+)*\.[a-z]{2,}\/\S/i;
// A bare domain ("ourhotel.com", "hotel.co.id"). Its ending is a country's (two letters) or a
// common one; written in one case, so "it.It" (a missing space) is not one.
const DOMAIN = /(?<![@\w.-])((?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+)([a-z]{2,24})(?![\w-])/gi;
const GENERIC_ENDINGS = new Set(
  (
    "com net org info biz io co app dev page site online website web link shop store travel " +
    "hotel hotels holiday holidays tours vacations booking guide club live life world asia eu"
  ).split(" "),
);
// The channels by name: "your Booking.com review" names the channel, it is not a link.
const CHANNEL_NAMES = new Set([
  "booking.com",
  "airbnb.com",
  "expedia.com",
  "agoda.com",
  "trip.com",
  "hotels.com",
  "tripadvisor.com",
  "vrbo.com",
  "traveloka.com",
  "tiket.com",
  "hostelworld.com",
  "google.com",
]);
const EMAIL_ADDRESS = /[^\s@]+@[^\s@]+/g;

// An IBAN: country, check digits and the account, maybe in groups of four. Its length is the
// country's (ISO 13616), so an IBAN with more words after it is still found.
const IBAN_CANDIDATE = /(?<![a-z0-9])([a-z]{2})\d{2}(?:[ -]?[a-z0-9]){10,40}/gi;
const IBAN_LENGTHS: Readonly<Record<string, number>> = Object.fromEntries(
  (
    "AD24 AE23 AL28 AT20 AZ28 BA20 BE16 BG22 BH22 BR29 BY28 CH21 CR22 CY28 CZ24 DE22 DK18 DO28 " +
    "EE20 EG29 ES24 FI18 FO18 FR27 GB22 GE22 GI23 GL18 GR27 GT28 HR21 HU28 IE22 IL23 IQ23 IS26 " +
    "IT27 JO30 KW30 KZ20 LB28 LC32 LI21 LT20 LU20 LV21 LY25 MC27 MD24 ME22 MK19 MR27 MT31 MU30 " +
    "NL18 NO15 PK24 PL28 PS29 PT25 QA29 RO24 RS22 SA24 SC31 SE24 SI19 SK24 SM27 ST25 SV28 TL23 " +
    "TN24 TR26 UA29 VA22 VG24 XK20"
  )
    .split(" ")
    .map((entry) => [entry.slice(0, 2), Number(entry.slice(2))]),
);
// Words that name bank details, in the languages hotels write in most. Not "account" or "bank"
// alone: "took it into account" and "the bank holiday" are not bank details.
const BANK_WORDS =
  /\b(?:iban|bic|swift|sort[ -]?code|routing[ -]?number|account[ -]?(?:no|number|nr)|acct|bank[ -]?(?:account|details|transfer)|konto(?:nummer)?|kontonr|blz|bankverbindung|rekening|no\.?[ -]?rek|nomor[ -]rekening|rek\.?)\b/i;
// A run of 6 or more digits (spaces or dashes inside allowed): an account number near those words.
const DIGIT_RUN = /\d(?:[ -]?\d){5,}/g;
// Dates are no phone numbers: 2026-12-05, 05.12.2026, 5/12/26.
const DATE = /\b(?:\d{4}[-./]\d{1,2}[-./]\d{1,2}|\d{1,2}[-./]\d{1,2}[-./]\d{2,4})\b/g;

/** ISO 13616's mod-97 check: an IBAN, not a random code. */
function passesMod97(compact: string): boolean {
  if (compact.length < 15 || compact.length > 34) return false;
  const rearranged = compact.slice(4) + compact.slice(0, 4);
  let remainder = 0;
  for (const char of rearranged) {
    const value = /\d/.test(char) ? char : String(char.charCodeAt(0) - 55);
    for (const digit of value) remainder = (remainder * 10 + Number(digit)) % 97;
  }
  return remainder === 1;
}

function holdsIban(text: string): boolean {
  for (const match of text.matchAll(IBAN_CANDIDATE)) {
    const compact = match[0].replace(/[ -]/g, "").toUpperCase();
    const length = IBAN_LENGTHS[match[1]!.toUpperCase()];
    if (
      length
        ? compact.length >= length && passesMod97(compact.slice(0, length))
        : passesMod97(compact)
    )
      return true;
  }
  return false;
}

function holdsDomain(text: string): boolean {
  for (const match of text.matchAll(DOMAIN)) {
    const ending = match[2]!;
    if (ending !== ending.toLowerCase() && ending !== ending.toUpperCase()) continue;
    const lower = ending.toLowerCase();
    if (lower.length !== 2 && !GENERIC_ENDINGS.has(lower)) continue;
    const host = `${match[1]}${lower}`.toLowerCase().replace(/^www\./, "");
    if (!CHANNEL_NAMES.has(host)) return true;
  }
  return false;
}

/**
 * Whether a text holds a link (a web address or a bare domain other than a channel's name)
 * or bank details (an IBAN, or an account number next to a word that names one). Email addresses
 * are left to the contact check.
 */
export function holdsLinkOrBankDetails(text: string): boolean {
  const plain = visibleText(text).replace(EMAIL_ADDRESS, " ");
  if (LINK.test(plain) || holdsDomain(plain) || holdsIban(plain)) return true;
  // An account number: 6 or more digits within 40 characters of a word that names one.
  for (const match of plain.matchAll(DIGIT_RUN)) {
    const before = plain.slice(Math.max(0, match.index - 40), match.index);
    const after = plain.slice(match.index + match[0].length, match.index + match[0].length + 40);
    if (BANK_WORDS.test(before) || BANK_WORDS.test(after)) return true;
  }
  return false;
}

/**
 * Whether a text holds an email address or a phone number that is not the hotel's own
 * (its contact details or its Inbox sender address). Reads no booking.
 */
export async function holdsNonHotelContact(
  client: RetrySafeQueryable,
  propertyId: string,
  text: string,
  /** Numbers that pass where they stand on their own (VAY-2644: the booking's OTA number). */
  ownNumbers: readonly string[] = [],
): Promise<boolean> {
  const { emails, phoneRuns } = replyTextCandidates(
    withoutOwnNumbers(text, ownNumbers).replace(DATE, " "),
  );
  if (emails.length === 0 && phoneRuns.length === 0) return false;
  const result = await client.query<{ email: string | null; phone_digits: string }>(
    `SELECT NULLIF(LOWER(BTRIM(channel.value)), '') AS email,
            regexp_replace(channel.value, '\\D', '', 'g') AS phone_digits
     FROM hotel_catalog.property_contact_channels channel
     WHERE channel.property_id = $1::uuid
     UNION ALL
     SELECT LOWER(BTRIM(COALESCE(substring(route.from_address from '<([^>]+)>'),
                                 route.from_address))),
            ''
     FROM pms.inbox_email_routes route
     WHERE route.property_id = $1::uuid`,
    [propertyId],
  );
  const hotelEmails = new Set(result.rows.map((row) => row.email).filter(Boolean));
  const hotelPhones = result.rows
    .map((row) => phoneKeyOf(row.phone_digits))
    .filter((key): key is string => key !== null);
  return (
    emails.some((email) => !hotelEmails.has(email)) ||
    phoneRuns.some((digits) => !hotelPhones.some((key) => digits.includes(key)))
  );
}

/**
 * VAY-2644: the OTA's own reservation number of the conversation's booking, as the Channex import
 * keeps it (`mapping_metadata.otaReservationCode` on the booking's active channel mappings). The
 * guest knows it and uses it with the OTA, so a message may name it; only a number written as
 * exactly that one passes, and only the conversation's own booking's. Codes that aren't all digits
 * never look like a phone number, so only all-digit ones are read.
 */
// Between a number's digit groups: a space, dot or dash, as people write long numbers.
const GROUP_GAP = "[ .\\-\\u00a0\\u2009\\u202f\\u2010-\\u2015]?";

/**
 * Blanks each own number where no digit touches it, so the phone check reads only what is left
 * around it: "5012345678 (2 adults)" leaves "(2 adults)", while "5012345678 0171 2345678" still
 * leaves a phone number. The numbers are all digits (`ownOtaReservationNumbers`).
 */
function withoutOwnNumbers(text: string, ownNumbers: readonly string[]): string {
  return ownNumbers.reduce(
    (rest, digits) =>
      rest.replace(new RegExp(`(?<!\\d)${[...digits].join(GROUP_GAP)}(?!\\d)`, "g"), " "),
    text,
  );
}

async function ownOtaReservationNumbers(
  client: RetrySafeQueryable,
  propertyId: string,
  threadId: string | null,
): Promise<string[]> {
  if (!threadId) return [];
  const result = await client.query<{ code: string | null }>(
    `SELECT DISTINCT BTRIM(mapping.mapping_metadata ->> 'otaReservationCode') AS code
     FROM pms.message_threads thread
     JOIN pms.channel_booking_mappings mapping
       ON mapping.guest_booking_id = thread.guest_booking_id
      AND mapping.property_id = thread.property_id
     WHERE thread.id = $2::uuid AND thread.property_id = $1::uuid
       AND mapping.sync_status = 'active'`,
    [propertyId, threadId],
  );
  return result.rows.map((row) => row.code ?? "").filter((code) => /^\d{7,}$/.test(code));
}

type GuestSendTexts = {
  propertyId: string;
  threadId: string | null;
  texts: readonly string[];
  public: boolean;
};

/** The refusals of a message (not public): what the Inbox's Send answers. */
export type MessageTextRefusal = Exclude<
  GuestSendTextRefusal,
  "public_contact" | "public_link_or_bank"
>;

/**
 * The refusal for a guest send's texts, or null when they may be sent: no link, no bank details,
 * no email address or phone number but the hotel's own, and no booking reference of another
 * booking. `threadId` names the conversation a message belongs to (its bookings are its own); null
 * for a public review response, for which every booking at the property counts. `public` only
 * picks the words.
 */
export async function guestSendTextRefusal(
  client: RetrySafeQueryable,
  input: GuestSendTexts & { public: false },
): Promise<MessageTextRefusal | null>;
export async function guestSendTextRefusal(
  client: RetrySafeQueryable,
  input: GuestSendTexts,
): Promise<GuestSendTextRefusal | null>;
export async function guestSendTextRefusal(
  client: RetrySafeQueryable,
  input: GuestSendTexts,
): Promise<GuestSendTextRefusal | null> {
  const texts = input.texts.map(visibleText).filter((text) => text.trim() !== "");
  if (texts.some(holdsLinkOrBankDetails))
    return input.public ? "public_link_or_bank" : "message_link_or_bank";
  // A public text names no booking's number; a message may name its own booking's OTA number.
  const ownNumbers =
    input.public || !texts.some((text) => replyTextCandidates(text).phoneRuns.length > 0)
      ? []
      : await ownOtaReservationNumbers(client, input.propertyId, input.threadId);
  for (const text of texts)
    if (await holdsNonHotelContact(client, input.propertyId, text, ownNumbers))
      return input.public ? "public_contact" : "message_contact";
  for (const text of texts) {
    if (
      await holdsOtherBookingDetails(client, {
        propertyId: input.propertyId,
        threadId: input.threadId,
        text,
      })
    )
      return "other_booking_details";
  }
  return null;
}
