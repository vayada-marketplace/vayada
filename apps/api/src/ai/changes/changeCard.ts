// The Yes/No card of an AI change (VAY-2524), written by vayada from the stored change and what
// the person can see now, never by the model: what changes, on which records, and what else
// happens. The person's Yes binds to this text (its digest), so a card that would read differently
// now (a renamed room, a block that is gone) is never answered with an old Yes; nor is a change
// whose record moved past the version vayada read when the AI asked (proposeChange.ts).
import { createHash } from "node:crypto";

import { BOOKING_DESIGN_FONT_PAIRINGS } from "@vayada/domain-booking";
import { HOTEL_CATALOG_AMENITIES } from "@vayada/domain-hotels";
import { pricingCurrencyScale } from "@vayada/domain-pms";
import { ROOM_AMENITY_NAMES, type RoomAmenityKey } from "@vayada/locale-constants";

import { aiPriceRefusal, aiPriceRequestBreaches } from "../../domains/aiPriceLimits.js";
import { CONFIRMATION_RESEND_STATUSES } from "../../domains/pmsConfirmationEmails.js";
import {
  aiPromoLimitBreaches,
  aiPromoRefusal,
  promoDayText,
  utcDay,
} from "../../domains/aiPromoLimits.js";
import {
  parsePricingBulkChangeRequest,
  planPricingBulkChange,
  PRICING_BULK_CHANGE_MAX_NIGHTS,
  pricingBulkChangeNights,
  pricingBulkChangePlanSha256,
  type PricingBulkChangeKept,
  type PricingBulkChangeKeptReason,
  type PricingBulkChangePlan,
} from "../../domains/pricingBulkChange.js";
import { BOOKING_CREATE_MAX_NIGHTS } from "../actions/bookingCreate.js";
import {
  markPaidNeedsOwner,
  markPaidProblem,
  type MarkPaidState,
} from "../actions/bookingMarkPaid.js";
import { requestAcceptProblem, type RequestAcceptState } from "../actions/bookingRequestAccept.js";
import { CLOSED_ROOM_LINE_STATUSES, LIVE_BOOKING_STATUSES } from "../actions/bookingRoomLines.js";
import { pricesChangeRequest, type PricesChangeBasis } from "../actions/pricesChange.js";
import { canonicalJson } from "../executor/operationStore.js";

export type ChangeCard = {
  /** "Block room 12 for 3 nights?" */
  question: string;
  /** "Blocked room 12 for 3 nights": the card's title once it ran. */
  doneTitle: string;
  /** "Yes, block room 12" */
  yesLabel: string;
  details: readonly { label: string; value: string }[];
  /** What else happens, outside the record itself. */
  effects: readonly string[];
  /** A bulk price change's every price, while it waits for the answer (VAY-2526). */
  priceTable?: ChangeCardPriceTable;
  /**
   * After it ran, what it started is still finishing (a booking page publish going live, VAY-2532
   * F): the card reads differently soon, so whoever shows it reads it again.
   */
  settling?: true;
};

/** Cards written from what their run left (`CardInput.result`): rewritten after the Yes runs. */
export const CARDS_FROM_RESULT: ReadonlySet<string> = new Set(["booking_page_publish@1"]);

/** One price of a bulk price change: before and after, or why it stays as it is (and its price). */
export type ChangeCardPriceCell =
  | Readonly<{ fromMinor: string; toMinor: string }>
  | Readonly<{ kept: Exclude<PricingBulkChangeKeptReason, "passed">; priceMinor: string }>;

/**
 * Every price a bulk price change names, per room type and night (VAY-2526 design page §2;
 * decision 257: a table of every price). Data, not words: the app writes the nights and amounts
 * in the person's language. It is part of the card, so the Yes binds to every price in it. Nights
 * that have passed are left out (the card's "Left as they are" names them).
 */
export type ChangeCardPriceTable = Readonly<{
  currency: string;
  /** Minor units per currency unit, as 10^scale (EUR: 2). */
  scale: number;
  rooms: readonly Readonly<{
    name: string;
    /** The rates' names: the table's columns. */
    rates: readonly string[];
    rows: readonly Readonly<{
      date: string;
      /** In `rates` order; null where the rate has no price that night. */
      cells: readonly (ChangeCardPriceCell | null)[];
    }>[];
  }>[];
}>;

/** The records a card names, read as the person who answers (their own rights). */
/** The booking page's publication as the person reads it (VAY-2532 F). */
export type CardPublication = {
  /** The property's public name; null while it has none. */
  propertyName: string | null;
  /** The version live now; null before the first publish. */
  activeContentRevisionId: string | null;
  /** When the live version was published, when the review says (its latest publication made it). */
  liveSince: string | null;
  /** A publication is running now. */
  inProgress: boolean;
  /** The setup's checks: ready to publish, and what a Publish binds to. */
  readiness: {
    ready: boolean;
    evaluatedAt: string;
    sourceManifestHash: string | null;
    readinessHash: string | null;
  };
};
/** One publication's status (VAY-2532 F): live once it succeeded. */
export type CardPublicationOperation = {
  status: "pending" | "succeeded" | "failed" | "unknown";
  completedAt: string | null;
  failureCode: string | null;
};
export type CardReader = {
  rooms(propertyId: string): Promise<readonly CardRoom[]>;
  roomTypeNames(propertyId: string): Promise<ReadonlyMap<string, string>>;
  /** Null when the block is gone. */
  roomBlock(propertyId: string, blockId: string): Promise<CardRoomBlock | null>;
  /** The booking page's publication (VAY-2532 F); a reader without it can't write that card. */
  bookingPublication?(propertyId: string): Promise<CardPublication>;
  /** One publication's status, null when it isn't the property's (VAY-2532 F). */
  publicationOperation?(
    propertyId: string,
    operationId: string,
  ): Promise<CardPublicationOperation | null>;
  /** Other room types that share rooms with this one (linked inventory). */
  linkedRoomTypeIds(propertyId: string, roomTypeId: string): Promise<readonly string[]>;
  /** Null when the conversation is gone. */
  thread(propertyId: string, threadId: string): Promise<CardThread | null>;
  /** One guest review (VAY-2527); a reader without it can't write the review draft cards. */
  review?(propertyId: string, reviewId: string): Promise<CardReview | null>;
  /** Null when the booking is gone. */
  booking(propertyId: string, guestBookingId: string): Promise<CardBooking | null>;
  /**
   * The booking's latest date change request (VAY-2532 E), null when it has none; a reader without
   * it can't write the change request cards.
   */
  changeRequest?(propertyId: string, bookingId: string): Promise<CardChangeRequest | null>;
  /**
   * The booking's extras requests, answered or not (VAY-2532 E3/E4); a reader without it can't
   * write the extras cards.
   */
  extrasRequests?(propertyId: string, bookingId: string): Promise<readonly CardExtrasRequest[]>;
  /**
   * A booking action's preview the person made (VAY-2532 D2), until it expires: null after, or
   * when it is someone else's. A reader without it can't write the booking request cards.
   */
  hostActionPreview?(
    propertyId: string,
    guestBookingId: string,
    previewId: string,
  ): Promise<CardHostActionPreview | null>;
  /**
   * The booking card's reads (VAY-2525); a reader without them can't write that card. The name of
   * an active published rate plan of the room type, null when it is none.
   */
  ratePlanName?(propertyId: string, roomTypeId: string, ratePlanId: string): Promise<string | null>;
  /**
   * The price the booking form previews for one room and the price publication it comes from;
   * null when it can't be booked as asked.
   */
  bookingTotal?(propertyId: string, stay: CardBookingStay): Promise<CardBookingPrice | null>;
  /** Whether the property moves future bookings between rooms by itself (Auto-rearrange rooms). */
  autoRearrange?(propertyId: string): Promise<boolean>;
  /**
   * The price card's read (VAY-2526): the published prices a bulk price change is planned from,
   * null when none are published.
   */
  pricesChangeBasis?(propertyId: string): Promise<PricesChangeBasis | null>;
};
export type CardBookingStay = {
  roomId: string;
  checkIn: string;
  checkOut: string;
  adults: number;
  ratePlanId: string;
};
export type CardMoney = { amountDecimal: string; currency: string };
export type CardBookingPrice = CardMoney & { pricingRevision: number | null };
export type CardThread = {
  version: number;
  guestName: string | null;
  channel: "ota" | "email" | "instagram";
  providerChannel: string | null;
  lastMessageAt: string | null;
  /** A reply draft waits for a person (VAY-2532: an AI app's message never goes past it). */
  draftWaiting?: boolean;
  /** Whether the Inbox can answer the conversation now (VAY-2532: else a message isn't sent). */
  replyReady?: boolean;
};
export type CardReview = {
  guestName: string | null;
  channel: string | null;
  rating: string | null;
  reviewedAt: string | null;
  /** The review's text (VAY-2532: the publish card shows it, shortened). */
  body?: string | null;
  /** It has a response, or one from vayada is being sent or was sent. */
  answered?: boolean;
};
export type CardRoom = {
  roomId: string;
  roomTypeId: string;
  roomNumber: string;
  status: string;
  /** The room type's rooms revision, when the read gives it. */
  roomUnitsRevision: number | null;
};
export type CardRoomBlock = {
  version: string;
  roomTypeId: string;
  roomId: string | null;
  startsOn: string;
  endsOn: string;
  blockedCount: number;
  status: string;
};
export type CardBooking = {
  guestName: string;
  /**
   * The address vayada's booking emails go to (the booker's, else the primary guest's), when the
   * person may read guest contacts; null when there is none or they may not.
   */
  guestEmail?: string | null;
  /** Whether the read hid the guest's contact from the person ("Hidden until you accept"). */
  guestEmailHidden?: boolean;
  reference: string;
  /** The booking's own status, e.g. "confirmed" or "expired". */
  status: string;
  checkIn: string;
  checkOut: string;
  rooms: readonly CardBookingRoom[];
  /** The booking's add-on lines: an add-on on several days has one selection per day. */
  addOns: readonly CardBookingAddOn[];
  /** Whether the booking has the guest's email address, though hidden from the person (E3/E4). */
  guestHasEmail?: boolean;
  /** Its amounts and payment (VAY-2532 B2), when the read gives them. */
  payment?: CardBookingPayment;
  /** The room type the guest booked, by name (VAY-2532 D1), when the read gives it. */
  roomName?: string;
};
/** A booking's total, what is left to pay, and how and whether it is paid. */
export type CardBookingPayment = {
  total: CardMoney;
  balance: CardMoney;
  /** The booking's own payment method, e.g. "pay_at_property" or "bank_transfer". */
  method: string | null;
  /** e.g. "unpaid", "partially_paid" or "paid". */
  status: string;
  /** An Airbnb amount not verified yet: it can't be marked paid. */
  amountUnverified: boolean;
  /** A booking-page bank transfer or PayPal payment waits for the hotel to confirm it. */
  awaitingConfirmation: boolean;
  /** When the hotel's answer to a request is due (VAY-2532 D1); null when nothing waits. */
  deadline?: string | null;
  /** The card amount held for a request (VAY-2532 D1): what accepting it captures. */
  cardHold?: CardMoney | null;
};
/** A guest's date change request from vayada's booking page (VAY-2532 E). */
export type CardChangeRequest = {
  id: string;
  /** "pending" while it waits for an answer, then "approved", "declined" or "cancelled". */
  status: string;
  /** From a booking channel (an Airbnb alteration): only a person answers it. */
  fromChannel: boolean;
  requestedCheckIn: string;
  requestedCheckOut: string;
  oldAddonIds: readonly string[];
  requestedAddonIds: readonly string[];
  requestedAddonNames: readonly string[];
  /** What the stay costs more at the new dates (less when negative), in currency units. */
  priceDifference: number;
  currency: string;
};
/** A guest's extras request from their booking page (VAY-2360 part 3; VAY-2532 E3/E4). */
export type CardExtrasRequest = {
  id: string;
  /** "pending" while it waits for an answer, then "accepted", "declined", "canceled" or "expired". */
  status: string;
  extras: readonly {
    name: string;
    pricingModel: string;
    unitMinor: string;
    currency: string;
    /** What a per guest and a per night price counts, as the PMS booking shows it. */
    guests: number;
    nights: number;
  }[];
  /** What the hotel charges at check-in for all of them, in minor units. */
  totalMinor: string;
  currency: string;
};
/** What applying a booking action's preview does, as Preview impact showed it (VAY-2532 D2). */
export type CardHostActionPreview = {
  action: string;
  /** For the hotel's team only. */
  reason: string;
  /** What the guest's email says, as it is sent; null for none. */
  guestMessage: string | null;
  /** A cancel's "property" (the hotel cancels, no fee) or "guest_request" (VAY-2560); else null. */
  cancellationKind: string | null;
  /** "no_payment_received", "authorization_void" (a card hold released) or "card_refund". */
  payment: string;
  /** "release": the nights are free again. */
  inventory: string;
  /** The booking's currency. */
  currency: string;
  /** The stay after the action (a date change's new dates; else the booking's own). */
  stay: { checkIn: string; checkOut: string };
  /** The booking's total before and after the action, in currency units ("1545000.00"). */
  total: { before: string; after: string };
  /**
   * The cancellation deadlines (property-local dates) before and after a date change, one line
   * per room type when they differ; "non_refundable" has none. Null when the preview has none.
   */
  terms:
    | readonly {
        roomName: string | null;
        /** How many rooms of that type the line covers ("2 × Deluxe Double"). */
        roomCount?: number | null;
        type: string;
        before: string | null;
        after: string | null;
      }[]
    | null;
  /** The hotel's time zone, which the deadlines are days of. */
  timezone?: string | null;
  /** What was paid by card online and what goes back to the card, in minor units. */
  cardRefund: { paidMinor: string; refundMinor: string; currency: string } | null;
  /** A guest's cancel under the booked terms: the fee they keep of the total, in minor units. */
  cancellationOutcome: {
    daysBeforeCheckIn: number;
    totalMinor: string;
    retainedMinor: string;
  } | null;
  expiresAt: string;
};
/** One add-on line of a booking. */
export type CardBookingAddOn = { selectionId: string; addonId: string; name: string };
/** One room of a booking (an assignment). */
/**
 * A room's cancellation terms as it was booked (VAY-2560), which a guest's cancellation follows:
 * free until `days` before check-in, or a refund percent per notice step (most notice first wins).
 */
export type CardBookedTerms =
  | { kind: "non_refundable" }
  | { kind: "free"; days: number }
  | { kind: "partial"; tiers: readonly { days: number; percent: number }[] };
export type CardBookingRoom = {
  assignmentId: string;
  roomTypeId: string;
  roomId: string | null;
  roomNumber: string | null;
  status: string;
  /** The room line's version, when the read gives it. */
  version: string | null;
  /** The room's own nights, when they differ from the booking's or are known exactly. */
  stay: { checkIn: string; checkOut: string } | null;
  /** Its booked cancellation terms; null when the booking doesn't record them. */
  terms?: CardBookedTerms | null;
};

/** A record the change names is gone, or no longer what the change was asked for. */
export class CardTargetMissingError extends Error {
  constructor() {
    super("A record this change names is gone");
    this.name = "CardTargetMissingError";
  }
}

/** The person can't read a record the card names, or the read failed. */
export class CardReadError extends Error {
  constructor(readonly reason: "not_allowed" | "unavailable") {
    super(`The card's records could not be read (${reason})`);
    this.name = "CardReadError";
  }
}

type CardInput = {
  propertyId: string;
  arguments: Record<string, unknown>;
  reader: CardReader;
  /** For the year: shown only when it is not this year. */
  now: Date;
  /**
   * The change still waits for its answer: a record that no longer is what it was asked for (a
   * block released meanwhile, a version past the one vayada read when the AI asked) makes it
   * "changed". After the answer the card is only its title.
   */
  waiting: boolean;
  /** After it ran: what its route answered, as the change's allow-list keeps it (VAY-2532 F). */
  result?: unknown;
};
type CardWriter = (input: CardInput) => Promise<ChangeCard>;

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAY_MS = 86_400_000;
const ROOM_STATES: Readonly<Record<string, string>> = {
  available: "available",
  maintenance: "maintenance",
  out_of_order: "out of order",
  retired: "retired",
};
const CHANNELS = "If channels are connected, they get the new availability.";
const GUEST_NOT_TOLD = "The guest is not told.";
/** The room lines of a booking that can still change room: not yet in the house. */
const MOVABLE_ROOM_LINES = new Set(["pending", "assigned"]);
/** Check-in takes a room line that has its room; check-out one checked in (VAY-2631). */
const CHECK_IN_ROOM_LINES = new Set(["assigned"]);
const CHECK_OUT_ROOM_LINES = new Set(["checked_in", "in_house"]);
/** Undo takes back a check-in only while its line is still checked in (VAY-2559). */
const CHECKED_IN_ROOM_LINES = new Set(["checked_in"]);
const LINKED = "Linked room types share these rooms, so their availability changes too.";
const LINKED_MAYBE = "If linked room types share these rooms, their availability changes too.";
const PROVIDERS: Readonly<Record<string, string>> = {
  airbnb: "Airbnb",
  booking: "Booking.com",
  booking_com: "Booking.com",
  "booking.com": "Booking.com",
  bookingcom: "Booking.com",
  expedia: "Expedia",
};

const str = (value: unknown): string => (typeof value === "string" ? value : "");
const dayOf = (date: string) => new Date(`${date}T00:00:00Z`);
const plural = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;

/** "a", "a and b", "a, b and c"; past `max` items, "and 3 more". */
export function listText(items: readonly string[], max = 5): string {
  const shown =
    items.length > max ? [...items.slice(0, max - 1), `${items.length - max + 1} more`] : items;
  if (shown.length <= 1) return shown.join("");
  return `${shown.slice(0, -1).join(", ")} and ${shown[shown.length - 1]}`;
}

/** After a price Undo (VAY-2641): "2 that a person changed since stay as they set them", or "1 … stays as they set it". */
export const undoKeptText = (kept: number): string =>
  kept === 1
    ? "1 that a person changed since stays as they set it"
    : `${kept} that a person changed since stay as they set them`;

/** The first and last night and how many, however long the range. */
function nightSpan(startsOn: string, endsOn: string): { first: Date; last: Date; count: number } {
  const first = dayOf(startsOn);
  const last = dayOf(endsOn);
  if (Number.isNaN(first.getTime()) || Number.isNaN(last.getTime()) || last < first) {
    throw new CardTargetMissingError();
  }
  return { first, last, count: Math.round((last.getTime() - first.getTime()) / DAY_MS) + 1 };
}

function dayText(day: Date, now: Date, withMonth: boolean): string {
  const base = `${WEEKDAYS[day.getUTCDay()]} ${day.getUTCDate()}`;
  if (!withMonth) return base;
  const year = day.getUTCFullYear() === now.getUTCFullYear() ? "" : ` ${day.getUTCFullYear()}`;
  return `${base} ${MONTHS[day.getUTCMonth()]}${year}`;
}

/** "Sat 12, Sun 13 and Mon 14 Dec"; more than a week: "Sat 12 Dec to Fri 1 Jan 2027". */
export function nightsText(startsOn: string, endsOn: string, now: Date): string {
  const { first, last, count } = nightSpan(startsOn, endsOn);
  if (count > 7) return `${dayText(first, now, true)} to ${dayText(last, now, true)}`;
  const nights = Array.from({ length: count }, (_, n) => new Date(first.getTime() + n * DAY_MS));
  // The month (and year) after the last night of each month.
  return listText(
    nights.map((night, index) => {
      const next = nights[index + 1];
      return dayText(night, now, !next || next.getUTCMonth() !== night.getUTCMonth());
    }),
    7,
  );
}

/** "Mon 14 Dec, 09:00 UTC" */
export function dateTimeText(iso: string, now: Date): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) throw new CardTargetMissingError();
  const time = `${String(at.getUTCHours()).padStart(2, "0")}:${String(at.getUTCMinutes()).padStart(2, "0")}`;
  return `${dayText(at, now, true)}, ${time} UTC`;
}

/**
 * The record moved past the version the change keeps (read when the AI asked): only while it
 * waits, since running it moves the record on.
 */
const movedSince = (input: CardInput, current: unknown, precondition: string) =>
  input.waiting && current !== input.arguments[precondition];

/** Ids as the database compares them: UUIDs in any case are one record. */
const sameId = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** A room type's name, by id in any case. */
async function typeNameOf(input: CardInput, roomTypeId: string): Promise<string> {
  for (const [id, name] of await input.reader.roomTypeNames(input.propertyId)) {
    if (sameId(id, roomTypeId)) return name;
  }
  throw new CardTargetMissingError();
}

/**
 * The rooms of one room type a change names, in the order asked and each once (proposeChange stores
 * ids in lower case, and the route blocks a room once however often it is named); any missing one
 * is a change.
 */
async function roomsOfType(
  input: CardInput,
  roomTypeId: string,
  roomIds: readonly string[],
): Promise<{ numbers: string[]; typeName: string; rooms: CardRoom[] }> {
  const [rooms, typeName] = await Promise.all([
    input.reader.rooms(input.propertyId),
    typeNameOf(input, roomTypeId),
  ]);
  const found: CardRoom[] = [];
  for (const roomId of roomIds) {
    const room = rooms.find((candidate) => sameId(candidate.roomId, roomId));
    if (!room || !sameId(room.roomTypeId, roomTypeId)) throw new CardTargetMissingError();
    if (!found.includes(room)) found.push(room);
  }
  if (found.length === 0) throw new CardTargetMissingError();
  return { numbers: found.map((room) => room.roomNumber), typeName, rooms: found };
}

const roomsText = (numbers: readonly string[]) =>
  numbers.length === 1 ? `room ${numbers[0]}` : `rooms ${listText(numbers)}`;

/**
 * Room types that share rooms with this one see the change too (linked inventory). Only a line of
 * what else happens: a person who can't read the groups, or a type whose name can't be read, gets
 * the same line without names, never a card they can't answer. A failed read still fails (it
 * would change the card's text between two looks).
 */
async function linkedEffect(input: CardInput, roomTypeId: string): Promise<string[]> {
  let linked: readonly string[];
  try {
    linked = await input.reader.linkedRoomTypeIds(input.propertyId, roomTypeId);
  } catch (error) {
    if (error instanceof CardReadError && error.reason === "not_allowed") return [LINKED_MAYBE];
    throw error;
  }
  if (linked.length === 0) return [];
  const names: string[] = [];
  for (const id of linked) {
    try {
      names.push(await typeNameOf(input, id));
    } catch (error) {
      if (!(error instanceof CardTargetMissingError)) throw error;
      return [LINKED];
    }
  }
  return [`${LINKED.slice(0, -1)}: ${listText(names)}.`];
}

const roomBlockCreate: CardWriter = async (input) => {
  const roomIds = Array.isArray(input.arguments.roomIds) ? input.arguments.roomIds.map(str) : [];
  const startsOn = str(input.arguments.startsOn);
  const endsOn = str(input.arguments.endsOn);
  const roomTypeId = str(input.arguments.roomTypeId);
  const { numbers, typeName } = await roomsOfType(input, roomTypeId, roomIds);
  const rooms = roomsText(numbers);
  const nights = plural(nightSpan(startsOn, endsOn).count, "night");
  const reason = str(input.arguments.reason).trim();
  return {
    question: `Block ${rooms} for ${nights}?`,
    doneTitle: `Blocked ${rooms} for ${nights}`,
    yesLabel: numbers.length === 1 ? `Yes, block ${rooms}` : `Yes, block ${numbers.length} rooms`,
    details: [
      {
        label: numbers.length === 1 ? "Room" : "Rooms",
        value: `${listText(numbers)} · ${typeName}`,
      },
      { label: "Nights", value: nightsText(startsOn, endsOn, input.now) },
      ...(reason ? [{ label: "Reason", value: reason }] : []),
    ],
    effects: [
      `Guests can't book ${rooms} on these nights.`,
      ...(await linkedEffect(input, roomTypeId)),
      CHANNELS,
    ],
  };
};

const roomBlockRelease: CardWriter = async (input) => {
  const block = await input.reader.roomBlock(input.propertyId, str(input.arguments.blockId));
  // Released or expired meanwhile: there is nothing left to release; edited meanwhile: not the
  // block the AI asked about.
  if (!block || (input.waiting && block.status !== "active")) throw new CardTargetMissingError();
  if (movedSince(input, block.version, "expectedVersion")) throw new CardTargetMissingError();
  let rooms: string;
  let roomsValue: string;
  if (block.roomId) {
    const { numbers, typeName } = await roomsOfType(input, block.roomTypeId, [block.roomId]);
    rooms = roomsText(numbers);
    roomsValue = `${numbers[0]} · ${typeName}`;
  } else {
    rooms = `${plural(block.blockedCount, "room")} of ${await typeNameOf(input, block.roomTypeId)}`;
    roomsValue = rooms;
  }
  const nights = plural(nightSpan(block.startsOn, block.endsOn).count, "night");
  return {
    question: `Release the block on ${rooms} for ${nights}?`,
    doneTitle: `Released the block on ${rooms} for ${nights}`,
    yesLabel: "Yes, release the block",
    details: [
      { label: block.roomId ? "Room" : "Rooms", value: roomsValue },
      { label: "Nights", value: nightsText(block.startsOn, block.endsOn, input.now) },
    ],
    effects: [
      `Guests can book ${rooms} on these nights again.`,
      ...(await linkedEffect(input, block.roomTypeId)),
      CHANNELS,
    ],
  };
};

/** Undo of a block made on several rooms (VAY-2559): their blocks, released together. */
/**
 * The Undo of a bulk price change (VAY-2641): only Undo runs it, so its card is never asked; its
 * words say what it does wherever an undo is named.
 */
const pricesChangeUndo: CardWriter = async () => ({
  question: "Put back the prices an AI price change set?",
  doneTitle: "Put back the prices an AI price change set",
  yesLabel: "Yes, put them back",
  details: [],
  effects: ["A price someone changed since stays as they set it."],
});

const roomBlockReleaseMany: CardWriter = async (input) => {
  const ids = Array.isArray(input.arguments.blockIds) ? input.arguments.blockIds.map(str) : [];
  const versions = Array.isArray(input.arguments.expectedVersions)
    ? input.arguments.expectedVersions
    : [];
  if (ids.length === 0) throw new CardTargetMissingError();
  const blocks = await Promise.all(ids.map((id) => input.reader.roomBlock(input.propertyId, id)));
  const roomTypeId = blocks[0]?.roomTypeId ?? "";
  const roomIds: string[] = [];
  for (const [index, block] of blocks.entries()) {
    // Each one still as the change keeps it while it waits; a block of a room, of one room type.
    if (!block?.roomId || !sameId(block.roomTypeId, roomTypeId)) throw new CardTargetMissingError();
    if (input.waiting && (block.status !== "active" || block.version !== versions[index])) {
      throw new CardTargetMissingError();
    }
    roomIds.push(block.roomId);
  }
  const { numbers, typeName } = await roomsOfType(input, roomTypeId, roomIds);
  const rooms = roomsText(numbers);
  const startsOn = blocks.map((block) => block!.startsOn).sort()[0]!;
  const endsOn = blocks
    .map((block) => block!.endsOn)
    .sort()
    .at(-1)!;
  const nights = plural(nightSpan(startsOn, endsOn).count, "night");
  return {
    question: `Release the blocks on ${rooms} for ${nights}?`,
    doneTitle: `Released the blocks on ${rooms} for ${nights}`,
    yesLabel: "Yes, release the blocks",
    details: [
      { label: "Rooms", value: `${listText(numbers)} · ${typeName}` },
      { label: "Nights", value: nightsText(startsOn, endsOn, input.now) },
    ],
    effects: [
      `Guests can book ${rooms} on these nights again.`,
      "Only if nobody changed any of these blocks since.",
      ...(await linkedEffect(input, roomTypeId)),
      CHANNELS,
    ],
  };
};

const roomStatusSet: CardWriter = async (input) => {
  const { numbers, typeName, rooms } = await roomsOfType(input, str(input.arguments.roomTypeId), [
    str(input.arguments.roomUnitId),
  ]);
  const changes = (input.arguments.changes ?? {}) as { status?: unknown };
  const target = ROOM_STATES[str(changes.status)];
  const current = ROOM_STATES[rooms[0]!.status] ?? rooms[0]!.status;
  if (!target) throw new CardTargetMissingError();
  if (movedSince(input, rooms[0]!.roomUnitsRevision, "expectedRevision")) {
    throw new CardTargetMissingError();
  }
  const room = `room ${numbers[0]}`;
  return {
    question: `Set ${room} to ${target}?`,
    doneTitle: `Set ${room} to ${target}`,
    yesLabel: `Yes, set it to ${target}`,
    details: [
      { label: "Room", value: `${numbers[0]} · ${typeName}` },
      { label: "Now", value: current },
      { label: "New", value: target },
    ],
    effects: [
      target === "available"
        ? `Guests can be given ${room} again.`
        : `Guests can't be given ${room} while it is ${target}.`,
      "Bookings and prices don't change.",
    ],
  };
};

/** VAY-2725: a new hotel's summary and amenities, from what the change carries (no read). */
const propertyPresentationSet: CardWriter = async (input) => {
  const summary = str(input.arguments.shortDescription).trim();
  const amenities = (input.arguments.amenities ?? {}) as { keys?: unknown };
  const keys = Array.isArray(amenities.keys) ? amenities.keys.map(String) : [];
  if (!summary) throw new CardTargetMissingError();
  const names = keys.map(
    (key) => HOTEL_CATALOG_AMENITIES[key as keyof typeof HOTEL_CATALOG_AMENITIES] ?? key,
  );
  return {
    question: "Save the hotel's summary and amenities?",
    doneTitle: "Saved the hotel's summary and amenities",
    yesLabel: "Yes, save them",
    details: [
      { label: "Summary", value: summary.length > 160 ? `${summary.slice(0, 157)}...` : summary },
      { label: "Amenities", value: names.length ? listText(names) : "none" },
    ],
    effects: [
      "Guests see them once the booking page is published.",
      "Photos, rooms and prices don't change.",
    ],
  };
};

/** VAY-2727: a new hotel's room type: its name from the change, or from the hotel's list. */
async function roomTypeNameOf(input: CardInput): Promise<string> {
  const id = str(input.arguments.roomTypeId).toLowerCase();
  for (const [candidate, name] of await input.reader.roomTypeNames(input.propertyId)) {
    if (candidate.toLowerCase() === id) return name;
  }
  throw new CardTargetMissingError();
}

function roomFactsDetails(facts: unknown): ChangeCard["details"] {
  const value = (facts ?? {}) as {
    occupancy?: { maxGuests?: unknown };
    beds?: { type?: unknown; quantity?: unknown }[];
    bedrooms?: unknown;
  };
  const beds = Array.isArray(value.beds)
    ? value.beds.map((bed) => `${Number(bed.quantity)} ${str(bed.type).replace("_", " ")}`)
    : [];
  return [
    { label: "Guests", value: `up to ${Number(value.occupancy?.maxGuests)}` },
    { label: "Beds", value: beds.length ? listText(beds) : "none" },
    ...(typeof value.bedrooms === "number"
      ? [{ label: "Bedrooms", value: String(value.bedrooms) }]
      : []),
  ];
}

const roomTypeCreate: CardWriter = async (input) => {
  const facts = (input.arguments.facts ?? {}) as { name?: unknown };
  const name = str(facts.name).trim();
  if (!name) throw new CardTargetMissingError();
  return {
    question: `Add the room type "${name}"?`,
    doneTitle: `Added the room type "${name}"`,
    yesLabel: "Yes, add it",
    details: roomFactsDetails(input.arguments.facts),
    effects: [
      "Guests see it once the booking page is published.",
      "Its number of rooms and prices are set separately.",
    ],
  };
};

const roomTypeUpdate: CardWriter = async (input) => {
  const name = await roomTypeNameOf(input);
  return {
    question: `Change the room type "${name}"?`,
    doneTitle: `Changed the room type "${name}"`,
    yesLabel: "Yes, change it",
    details: roomFactsDetails(input.arguments.facts),
    effects: ["Guests see it once the booking page is published."],
  };
};

const roomCountSet: CardWriter = async (input) => {
  const name = await roomTypeNameOf(input);
  const count = Number(input.arguments.targetActiveUnitCount);
  if (!Number.isInteger(count) || count < 1) throw new CardTargetMissingError();
  const rooms = plural(count, "room");
  return {
    question: `Set "${name}" to ${rooms}?`,
    doneTitle: `Set "${name}" to ${rooms}`,
    yesLabel: "Yes, set it",
    details: [],
    effects: ["Guests can book up to that many at once."],
  };
};

/** VAY-2727: a room type's amenities, by their names guests see. */
const roomAmenityNames = (input: CardInput) => {
  const keys = Array.isArray(input.arguments.amenities)
    ? input.arguments.amenities.map(String)
    : [];
  const names = keys.map((key) => ROOM_AMENITY_NAMES[key as RoomAmenityKey] ?? key);
  return names.length ? listText(names) : "none";
};
const roomAmenitiesSet: CardWriter = async (input) => {
  const name = await roomTypeNameOf(input);
  return {
    question: `Set the amenities of "${name}"?`,
    doneTitle: `Set the amenities of "${name}"`,
    yesLabel: "Yes, set them",
    details: [{ label: "Amenities", value: roomAmenityNames(input) }],
    effects: ["They replace the room's list. Guests see them once the booking page is published."],
  };
};
const roomPhotosImport: CardWriter = async (input) => {
  const name = await roomTypeNameOf(input);
  const urls = Array.isArray(input.arguments.urls) ? input.arguments.urls : [];
  if (urls.length === 0) throw new CardTargetMissingError();
  const photos = plural(urls.length, "photo");
  return {
    question: `Add ${photos} to "${name}"?`,
    doneTitle: `Added ${photos} to "${name}"`,
    yesLabel: urls.length === 1 ? "Yes, add it" : "Yes, add them",
    details: [],
    effects: [
      "vayada downloads them from the hotel's listing. They follow the room's own photos.",
      "Guests see them once the booking page is published.",
    ],
  };
};
const roomMediaRestore: CardWriter = async (input) => {
  const name = await roomTypeNameOf(input);
  return {
    question: `Put the photos of "${name}" back as they were?`,
    doneTitle: `Put the photos of "${name}" back`,
    yesLabel: "Yes, put them back",
    details: [],
    effects: ["Only while nobody changed them since."],
  };
};
const pricesSetInitial: CardWriter = async (input) => {
  const name = await roomTypeNameOf(input);
  const price = str(input.arguments.pricePerNight);
  const days = Number(input.arguments.freeCancellationDays);
  if (!price || !Number.isInteger(days)) throw new CardTargetMissingError();
  // After it ran, the answer names the hotel's currency.
  const answered = input.result as { currency?: unknown } | undefined;
  const currency = typeof answered?.currency === "string" ? ` ${answered.currency}` : "";
  return {
    question: `Set the price of "${name}"?`,
    doneTitle: `Set the price of "${name}"`,
    yesLabel: "Yes, set it",
    details: [
      { label: "Price a night", value: `${price}${currency}` },
      { label: "Free cancellation", value: `Until ${plural(days, "day")} before arrival` },
      { label: "Payment", value: "At the hotel" },
    ],
    effects: [
      "The price includes all mandatory taxes and fees, as the person confirmed.",
      "Guests see it once the booking page is published.",
    ],
  };
};
/** A font pairing's fonts, from the booking design's own list (one name when both are one). */
const bookingFonts = (key: string): string | null => {
  const pairing = (BOOKING_DESIGN_FONT_PAIRINGS as Readonly<Record<string, unknown>>)[key] as
    | { headingFamily: string; bodyFamily: string }
    | undefined;
  if (!pairing || !Object.hasOwn(BOOKING_DESIGN_FONT_PAIRINGS, key)) return null;
  const name = (family: string) => family.split(",")[0]!.replace(/'/g, "").trim();
  const [heading, body] = [name(pairing.headingFamily), name(pairing.bodyFamily)];
  return heading === body ? heading : `${heading} and ${body}`;
};
const bookingDesignSet: CardWriter = async (input) => {
  const color = str(input.arguments.primaryColor);
  const fonts = bookingFonts(str(input.arguments.fontPairing));
  if (!color || !fonts) throw new CardTargetMissingError();
  return {
    question: "Set the booking page design?",
    doneTitle: "Set the booking page design",
    yesLabel: "Yes, set it",
    details: [
      { label: "Colour", value: color },
      { label: "Fonts", value: fonts },
    ],
    effects: ["Guests see it once the booking page is published."],
  };
};
const calendarOpen: CardWriter = async () => ({
  question: "Open the calendar all year?",
  doneTitle: "Opened the calendar",
  yesLabel: "Yes, open it",
  details: [
    { label: "Open", value: "All year, the next 365 days" },
    { label: "Minimum stay", value: "1 night" },
  ],
  effects: ["Guests can book these days once the booking page is published."],
});
const listingSourceSet: CardWriter = async (input) => {
  const url = str(input.arguments.listingUrl);
  if (!url) throw new CardTargetMissingError();
  return {
    question: "Record the Airbnb listing this hotel is set up from?",
    doneTitle: "Recorded the Airbnb listing",
    yesLabel: "Yes, record it",
    details: [{ label: "Listing", value: url }],
    effects: ["A listing sets up one hotel in vayada, so it can't set up another one."],
  };
};
/** Undo of a recorded listing: no AI asks for it. */
const listingSourceRestore: CardWriter = async (input) => {
  const id = input.arguments.listingId;
  return {
    question:
      typeof id === "string"
        ? "Put back the Airbnb listing recorded before?"
        : "Take back the recorded Airbnb listing?",
    doneTitle:
      typeof id === "string" ? "Put back the listing recorded before" : "Took back the listing",
    yesLabel: "Yes, do it",
    details: typeof id === "string" ? [{ label: "Listing", value: `airbnb.com/rooms/${id}` }] : [],
    effects: ["Only while nobody changed it since."],
  };
};
/** Undo of an added room type: no AI asks for it. */
const roomTypeSetupDelete: CardWriter = async (input) => {
  const name = await roomTypeNameOf(input);
  return {
    question: `Delete the room type "${name}" the AI added?`,
    doneTitle: `Deleted the room type "${name}"`,
    yesLabel: "Yes, delete it",
    details: [],
    effects: ["Only while nothing uses it and nobody changed it since."],
  };
};

/** VAY-2726: a new hotel's photos from its listing's photo addresses (no read). */
const propertyPhotosImport: CardWriter = async (input) => {
  const urls = Array.isArray(input.arguments.urls) ? input.arguments.urls.map(str) : [];
  if (urls.length === 0) throw new CardTargetMissingError();
  const cover = typeof input.arguments.coverUrl === "string";
  const gallery = urls.length - (cover ? 1 : 0);
  const what = [
    ...(gallery ? [`${gallery} photo${gallery === 1 ? "" : "s"} to the gallery`] : []),
    ...(cover ? ["a cover photo"] : []),
  ];
  return {
    question: `Add ${listText(what)}?`,
    doneTitle: `Added ${listText(what)}`,
    yesLabel: "Yes, add them",
    details: [{ label: "From", value: "The hotel's own listing photos" }],
    effects: [
      "vayada downloads them from the listing; if one can't be used, none is added.",
      "Guests see them once the booking page is published.",
    ],
  };
};

/** Its Undo: no AI asks for it. */
const propertyMediaPresentationRestore: CardWriter = async () => ({
  question: "Put the cover and gallery back as they were before the AI's photos?",
  doneTitle: "Put the cover and gallery back as they were",
  yesLabel: "Yes, put them back",
  details: [],
  effects: ["Photos added in vayada since stay: then nothing is put back."],
});

/** The changes in a guest conversation: sorting it, a draft, a message (VAY-2532). */
function threadWriter(
  write: (
    who: string,
    input: CardInput,
    thread: CardThread,
  ) => Omit<ChangeCard, "details" | "effects"> & {
    details?: ChangeCard["details"];
    effect: string;
    /** Instead of "The guest is not told."; null for none (a message tells the guest). */
    lastEffect?: string | null;
  },
  /** A change that names the conversation's version (a draft's discard names the draft). */
  versioned = true,
): CardWriter {
  return async (input) => {
    const thread = await input.reader.thread(input.propertyId, str(input.arguments.threadId));
    if (!thread || (versioned && movedSince(input, thread.version, "expectedThreadVersion"))) {
      throw new CardTargetMissingError();
    }
    const who = thread.guestName
      ? `the conversation with ${thread.guestName}`
      : "a guest conversation";
    const {
      effect,
      lastEffect = GUEST_NOT_TOLD,
      details = [],
      ...text
    } = write(who, input, thread);
    // Which conversation: a guest can write on two channels, and names can be missing.
    const channel =
      thread.channel === "email"
        ? "Email"
        : thread.channel === "instagram"
          ? "Instagram"
          : (PROVIDERS[thread.providerChannel?.trim().toLowerCase() ?? ""] ?? "Booking channel");
    return {
      ...text,
      details: [
        { label: "Guest", value: thread.guestName ?? "Name not known" },
        { label: "Channel", value: channel },
        ...(thread.lastMessageAt
          ? [{ label: "Last message", value: dateTimeText(thread.lastMessageAt, input.now) }]
          : []),
        ...details,
      ],
      effects: lastEffect === null ? [effect] : [effect, lastEffect],
    };
  };
}

const threadMarkDone = threadWriter((who) => ({
  question: `Mark ${who} as done?`,
  doneTitle: `Marked ${who} as done`,
  yesLabel: "Yes, mark it done",
  effect: "It leaves the list of conversations that need an answer.",
}));

const threadFollowUp = threadWriter((who, input) => {
  const until = dateTimeText(str(input.arguments.followUpAt), input.now);
  return {
    question: `Set ${who} aside until ${until}?`,
    doneTitle: `Set ${who} aside until ${until}`,
    yesLabel: "Yes, set it aside",
    details: [{ label: "Until", value: until }],
    effect: "Then it is back in the list of conversations that need an answer.",
  };
});

const threadReopen = threadWriter((who) => ({
  question: `Open ${who} again?`,
  doneTitle: `Opened ${who} again`,
  yesLabel: "Yes, open it again",
  effect: "It is back in the list of conversations that need an answer.",
}));

/** VAY-2527 (decision 250): saved without a Yes; the card shows in the list of AI changes. */
const inboxReplyDraftSave = threadWriter((who, input) => ({
  question: `Save a reply draft in ${who}?`,
  doneTitle: `Saved a reply draft in ${who}`,
  yesLabel: "Yes, save the draft",
  details: [{ label: "Draft", value: str(input.arguments.text).trim() }],
  effect: "Nobody has sent it: a person reads it in the Inbox and presses Send.",
}));

/**
 * VAY-2532 card C: a message to the conversation's own guest, sent only after the Yes. While the
 * card waits, a draft saved in the conversation closes it (an AI app's message never goes past a
 * draft that waits for a person), and so does a conversation the Inbox can no longer answer; the
 * conversation's version closes it when the guest writes.
 */
const inboxMessageSend = threadWriter((_who, input, thread) => {
  if (input.waiting && (thread.draftWaiting || thread.replyReady === false))
    throw new CardTargetMissingError();
  const guest = thread.guestName ?? "the guest";
  const provider =
    PROVIDERS[thread.providerChannel?.trim().toLowerCase() ?? ""] ?? "The booking channel";
  return {
    question: `Send this message to ${guest}?`,
    doneTitle: `Sent a message to ${guest}`,
    yesLabel: "Yes, send it",
    details: [{ label: "Message", value: str(input.arguments.text).trim() }],
    effect:
      thread.channel === "email"
        ? `It reaches ${guest} by email at once. It can't be taken back.`
        : `${provider} passes it on to ${guest} at once. It can't be taken back.`,
    lastEffect: null,
  };
});

/** Undo of a saved draft: no AI asks for it. */
const inboxReplyDraftDiscard = threadWriter(
  (who) => ({
    question: `Discard the reply draft in ${who}?`,
    doneTitle: `Discarded the reply draft in ${who}`,
    yesLabel: "Yes, discard it",
    effect: "Nobody had sent it.",
  }),
  false,
);

/**
 * The booking and the room line a change names. While the change waits, a line in another state
 * (checked in, out, cancelled meanwhile) or a booking that ended is not what the AI asked about;
 * with `onlyRoom`, neither is a booking that has more rooms (the PMS checks those in and out all
 * at once).
 */
async function bookingRoomLine(
  input: CardInput,
  statuses: ReadonlySet<string>,
  onlyRoom = false,
): Promise<{ booking: CardBooking; line: CardBookingRoom }> {
  const booking = await input.reader.booking(input.propertyId, str(input.arguments.guestBookingId));
  const line = booking?.rooms.find((room) =>
    sameId(room.assignmentId, str(input.arguments.assignmentId)),
  );
  if (!booking || !line) throw new CardTargetMissingError();
  const alone = booking.rooms.every(
    (room) => room === line || CLOSED_ROOM_LINE_STATUSES.includes(room.status),
  );
  if (
    input.waiting &&
    (!statuses.has(line.status) ||
      !LIVE_BOOKING_STATUSES.includes(booking.status) ||
      (onlyRoom && !alone))
  ) {
    throw new CardTargetMissingError();
  }
  if (movedSince(input, line.version, "expectedVersion")) throw new CardTargetMissingError();
  return { booking, line };
}

/**
 * A day after today wherever the hotel is (the card knows no time zone): its date is past
 * today's date at UTC+14.
 */
const laterThanToday = (date: string, now: Date) =>
  date > new Date(now.getTime() + 14 * 3_600_000).toISOString().slice(0, 10);

/** "room 12" and its room type, for a room line that has its room. */
async function lineRoom(input: CardInput, line: CardBookingRoom) {
  if (!line.roomId || !line.roomNumber) throw new CardTargetMissingError();
  return { room: `room ${line.roomNumber}`, type: await typeNameOf(input, line.roomTypeId) };
}

/**
 * The booking's add-ons as the PMS check-out lists them (VAY-2409): an add-on on several days is
 * one, with one selection per day; an older booking's selection naming several add-ons is one.
 */
function bookingExtras(addOns: readonly CardBookingAddOn[]) {
  const selections = new Map<string, { addonId: string; names: string[] }>();
  for (const { selectionId, addonId, name } of addOns) {
    const selection = selections.get(selectionId.toLowerCase());
    if (!selection) selections.set(selectionId.toLowerCase(), { addonId, names: [name.trim()] });
    else if (!selection.names.includes(name.trim())) selection.names.push(name.trim());
  }
  const extras = new Map<string, { name: string; selectionIds: string[] }>();
  for (const [selectionId, { addonId, names }] of selections) {
    const name = names.join(" + ");
    const key = JSON.stringify([addonId, name]);
    const extra = extras.get(key);
    if (extra) extra.selectionIds.push(selectionId);
    else extras.set(key, { name, selectionIds: [selectionId] });
  }
  return [...extras.values()];
}

/** "Breakfast and Airport transfer", or "None". */
const addOnsText = (extras: readonly { name: string }[]) =>
  extras.length
    ? listText(
        extras.map((extra) => extra.name),
        10,
      )
    : "None";

/**
 * "Anna Keller's booking" and "VAY-1042 · 3 nights from Sat 12 Dec": the nights of the room the
 * change is for when it has its own, else the booking's.
 */
function bookingText(
  booking: CardBooking,
  now: Date,
  line?: CardBookingRoom,
): { whose: string; value: string } {
  const whose = booking.guestName.trim()
    ? `${booking.guestName.trim()}'s booking`
    : `booking ${booking.reference}`;
  const stay = line?.stay ?? booking;
  const checkIn = dayOf(stay.checkIn);
  const nights = Math.round((dayOf(stay.checkOut).getTime() - checkIn.getTime()) / DAY_MS);
  if (Number.isNaN(nights)) throw new CardTargetMissingError();
  const from = `${nights >= 1 ? `${plural(nights, "night")} from` : "from"} ${dayText(checkIn, now, true)}`;
  return { whose, value: `${booking.reference} · ${from}` };
}

/** Whose booking a note is on, and its line on the card. */
async function noteBooking(input: CardInput) {
  const booking = await input.reader.booking(input.propertyId, str(input.arguments.guestBookingId));
  if (!booking) throw new CardTargetMissingError();
  const { whose, value } = bookingText(booking, input.now);
  return { whose, detail: { label: "Booking", value } };
}

const bookingNoteAdd: CardWriter = async (input) => {
  const { whose, detail } = await noteBooking(input);
  return {
    question: `Add a private note to ${whose}?`,
    doneTitle: `Added a private note to ${whose}`,
    yesLabel: "Yes, add the note",
    details: [detail, { label: "Note", value: str(input.arguments.body).trim() }],
    effects: ["Only your team sees the note; the guest never does."],
  };
};

/** How the hotel took the money, as the desk's Mark as paid names it. */
const PAID_BY: Readonly<Record<string, string>> = {
  cash: "Cash",
  manual_card: "Card at the desk",
  bank_transfer: "Bank transfer",
  other: "Other",
};

/**
 * VAY-2532 B2: a payment recorded on a booking, as Mark as paid does, for the balance the change
 * read when the AI asked (its preconditions): the route records nothing once it changed. Without
 * a method the booking's own is recorded, as the PMS's booking page does. Only a bank transfer or
 * PayPal booking's guest gets an email; a pay-at-hotel stay and a card deposit's rest get none.
 */
const bookingMarkPaid: CardWriter = async (input) => {
  const booking = await input.reader.booking(input.propertyId, str(input.arguments.guestBookingId));
  const payment = booking?.payment;
  if (!booking || !payment) throw new CardTargetMissingError();
  const amount: CardMoney = {
    amountDecimal: str(input.arguments.expectedBalanceAmount),
    currency: str(input.arguments.expectedCurrency),
  };
  const settlement = input.arguments.settlementMethod;
  const paidBy =
    settlement === undefined
      ? payment.method === "paypal"
        ? "PayPal"
        : payment.method === "bank_transfer"
          ? "Bank transfer"
          : "At the hotel"
      : PAID_BY[str(settlement)];
  if (!paidBy) throw new CardTargetMissingError();
  const state: MarkPaidState = {
    bookingStatus: booking.status,
    method: payment.method,
    paymentStatus: payment.status,
    balanceDecimal: payment.balance.amountDecimal,
    amountUnverified: payment.amountUnverified,
    awaitingConfirmation: payment.awaitingConfirmation,
  };
  // While it waits, it asks only while the route would still record that same balance.
  if (
    input.waiting &&
    (markPaidProblem(state) !== null ||
      payment.balance.amountDecimal !== amount.amountDecimal ||
      payment.balance.currency !== amount.currency)
  )
    throw new CardTargetMissingError();
  const { whose, value } = bookingText(booking, input.now);
  const whole =
    payment.total.amountDecimal === amount.amountDecimal &&
    payment.total.currency === amount.currency;
  const guest = booking.guestName.trim() || "The guest";
  return {
    question: `Mark ${whose} as paid?`,
    doneTitle: `Marked ${whose} as paid`,
    yesLabel: "Yes, mark it paid",
    details: [
      { label: "Booking", value },
      whole
        ? { label: "Total", value: moneyText(amount) }
        : {
            label: "Left to pay",
            value: `${moneyText(amount)} of ${moneyText(payment.total)}`,
          },
      { label: "Paid by", value: paidBy },
    ],
    effects: [
      "No money moves: vayada only records the payment.",
      payment.method === "bank_transfer" || payment.method === "paypal"
        ? `${guest} gets the final confirmation email.`
        : "No email goes to the guest.",
      ...(input.waiting && markPaidNeedsOwner(state, str(settlement))
        ? ["Only the account owner can confirm this payment."]
        : []),
    ],
  };
};

/**
 * VAY-2532 D1: a booking request accepted, as Accept in the PMS does, for the amount the change
 * read when the AI asked (its preconditions): a card request's held amount, which accepting
 * charges through Stripe, else the booking's total. The route accepts nothing once it changed.
 */
const bookingRequestAccept: CardWriter = async (input) => {
  const booking = await input.reader.booking(input.propertyId, str(input.arguments.guestBookingId));
  const payment = booking?.payment;
  if (!booking || !payment) throw new CardTargetMissingError();
  const amount: CardMoney = {
    amountDecimal: str(input.arguments.expectedAmount),
    currency: str(input.arguments.expectedCurrency),
  };
  const card = payment.method === "card";
  const state: RequestAcceptState = {
    bookingStatus: booking.status,
    method: payment.method,
    paymentStatus: payment.status,
    deadline: payment.deadline ?? null,
    amountUnverified: payment.amountUnverified,
    awaitingConfirmation: payment.awaitingConfirmation,
    cardHold: payment.cardHold ?? null,
  };
  const charged = card ? payment.cardHold : payment.total;
  // While it waits, it asks only while the route would still accept for that same amount.
  if (
    input.waiting &&
    (requestAcceptProblem(state, input.now) !== null ||
      !charged ||
      charged.amountDecimal !== amount.amountDecimal ||
      charged.currency !== amount.currency)
  )
    throw new CardTargetMissingError();
  const { whose, value } = bookingText(booking, input.now);
  const guest = booking.guestName.trim();
  const theGuest = guest || "The guest";
  const request = guest ? `${whose} request` : `the request for ${whose}`;
  const bankTransfer = payment.method === "bank_transfer";
  return {
    question: `Accept ${request}?`,
    doneTitle: `Accepted ${request}`,
    yesLabel: card ? `Yes, accept and charge ${acceptMoneyText(amount)}` : "Yes, accept it",
    details: [
      { label: "Booking", value },
      ...(booking.roomName?.trim() ? [{ label: "Room", value: booking.roomName.trim() }] : []),
      { label: "Total", value: acceptMoneyText(payment.total) },
      {
        label: "Payment",
        value: card
          ? `Card, held when ${guest || "the guest"} asked`
          : bankTransfer
            ? "Bank transfer"
            : "At the hotel",
      },
    ],
    effects: card
      ? [
          `vayada charges ${acceptMoneyText(amount)} to ${guest ? `${guest}'s` : "the guest's"} card ` +
            "through Stripe: the amount held when they asked.",
          // A deposit request (VAY-2205): only the deposit was held.
          ...restAfter(amount, payment.total),
          `${theGuest} gets an email that the booking is confirmed.`,
        ]
      : bankTransfer
        ? [`${theGuest} gets your bank details and has 24 hours to pay.`]
        : [
            `Nothing is charged now: ${guest || "the guest"} pays at the hotel.`,
            `${theGuest} gets an email that the booking is confirmed.`,
          ],
  };
};

/**
 * D1's amounts as the PMS booking page shows a request's total next to Accept: whole units without
 * decimals ("IDR 1,545,000"), but cents kept when there are any, so a charge is never rounded
 * ("EUR 320.50").
 */
function acceptMoneyText({ amountDecimal, currency }: CardMoney): string {
  const amount = Number(amountDecimal);
  if (!Number.isFinite(amount) || pricingCurrencyScale(currency) === null)
    throw new CardTargetMissingError();
  const digits = Number.isInteger(amount) ? 0 : 2;
  const value = new Intl.NumberFormat("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(amount);
  return `${currency} ${value}`;
}

/** "The rest, EUR 420.00, is left to pay.": what a charge leaves of the total; none when nothing. */
function restAfter(charged: CardMoney, total: CardMoney): string[] {
  const cents = (value: string) => {
    const match = /^(\d+)\.(\d{2})$/.exec(value);
    return match ? BigInt(match[1]!) * 100n + BigInt(match[2]!) : null;
  };
  const paid = cents(charged.amountDecimal);
  const all = cents(total.amountDecimal);
  if (paid === null || all === null || charged.currency !== total.currency || all <= paid)
    return [];
  const rest = all - paid;
  const amountDecimal = `${rest / 100n}.${String(rest % 100n).padStart(2, "0")}`;
  return [
    `The rest, ${acceptMoneyText({ amountDecimal, currency: total.currency })}, is left to pay.`,
  ];
}

/** Undo of an added note (VAY-2559): no AI asks for it. */
const bookingNoteDelete: CardWriter = async (input) => {
  const { whose, detail } = await noteBooking(input);
  return {
    question: `Delete the private note on ${whose}?`,
    doneTitle: `Deleted the private note on ${whose}`,
    yesLabel: "Yes, delete the note",
    details: [detail],
    effects: ["Only if nobody edited the note since."],
  };
};

/** The guest stays in a room of the room type: their price and rate plan don't change. */
const bookingRoomMove: CardWriter = async (input) => {
  const { booking, line } = await bookingRoomLine(input, MOVABLE_ROOM_LINES);
  const roomId = str(input.arguments.roomId);
  // The route gives a booking only a room of its own room type, and never the room it has.
  const { numbers, typeName } = await roomsOfType(input, line.roomTypeId, [roomId]);
  if (input.waiting && line.roomId && sameId(line.roomId, roomId)) {
    throw new CardTargetMissingError();
  }
  // A room the booking has but the card can't name is not one it can describe.
  if (line.roomId && !line.roomNumber) throw new CardTargetMissingError();
  const { whose, value } = bookingText(booking, input.now, line);
  const to = `room ${numbers[0]}`;
  // After the answer the line may already be in the new room: the card names no old room then.
  const from = input.waiting && line.roomId ? `room ${line.roomNumber}` : null;
  // The room type sells as many rooms as before; only room types sharing these rooms change.
  const linked = await linkedEffect(input, line.roomTypeId);
  if (!input.waiting) {
    return {
      question: `Move ${whose} to ${to}?`,
      doneTitle: `Moved ${whose} to ${to}`,
      yesLabel: `Yes, move to ${to}`,
      details: [
        { label: "Booking", value },
        { label: "Room", value: `${numbers[0]} · ${typeName}` },
      ],
      effects: ["The price and the rate plan stay the same.", GUEST_NOT_TOLD],
    };
  }
  return {
    question: from ? `Move ${whose} from ${from} to ${to}?` : `Put ${whose} in ${to}?`,
    doneTitle: from ? `Moved ${whose} from ${from} to ${to}` : `Put ${whose} in ${to}`,
    yesLabel: from ? `Yes, move to ${to}` : `Yes, put it in ${to}`,
    details: [
      { label: "Booking", value },
      { label: "Room type", value: typeName },
      { label: "Now", value: from ? `Room ${line.roomNumber}` : "No room yet" },
      { label: "New", value: `Room ${numbers[0]}` },
    ],
    effects: [
      ...(from ? [`Room ${line.roomNumber} is free for these nights again.`] : []),
      "The price and the rate plan stay the same.",
      GUEST_NOT_TOLD,
      ...(linked.length ? [...linked, CHANNELS] : []),
    ],
  };
};

/**
 * VAY-2532 B1: the booking confirmation again, to the address on the booking, with vayada's own
 * text. The card names the address when the person may read guest contacts.
 */
const bookingConfirmationEmailSend: CardWriter = async (input) => {
  const booking = await input.reader.booking(input.propertyId, str(input.arguments.guestBookingId));
  if (!booking) throw new CardTargetMissingError();
  const address = booking.guestEmail?.trim() || null;
  // While it waits, a card asks only what the route can do: a booking it sends for (a no-show is
  // the route's to decide), with an address when the person may see that there is none.
  if (
    input.waiting &&
    ((!CONFIRMATION_RESEND_STATUSES.includes(booking.status) && booking.status !== "no_show") ||
      (!address && booking.guestEmailHidden !== true))
  )
    throw new CardTargetMissingError();
  const { value } = bookingText(booking, input.now);
  const guest = booking.guestName.trim() || `the guest of booking ${booking.reference}`;
  return {
    question: `Send ${guest} the booking confirmation again?`,
    doneTitle: `Sent ${guest} the booking confirmation again`,
    yesLabel: "Yes, send it",
    details: [
      { label: "Booking", value },
      { label: "To", value: address ?? "The email address on the booking" },
      { label: "Email", value: "The booking confirmation vayada sends. Nothing is added to it." },
    ],
    effects: [
      "It goes only to the email address on the booking.",
      "Nothing on the booking changes.",
    ],
  };
};

/** The hotel's check-in checklist stays as it is: the AI can't see the guest or their papers. */
const bookingCheckIn: CardWriter = async (input) => {
  const { booking, line } = await bookingRoomLine(input, CHECK_IN_ROOM_LINES, true);
  const { room, type } = await lineRoom(input, line);
  const { whose, value } = bookingText(booking, input.now, line);
  const checkIn = (line.stay ?? booking).checkIn;
  const arrival = dayText(dayOf(checkIn), input.now, true);
  return {
    question: `Check in ${whose}, ${room}?`,
    doneTitle: `Checked in ${whose}, ${room}`,
    yesLabel: "Yes, check in",
    details: [
      { label: "Booking", value },
      { label: "Room", value: `${line.roomNumber} · ${type}` },
      { label: "Arrival", value: arrival },
    ],
    effects: [
      ...(input.waiting && laterThanToday(checkIn, input.now)
        ? [`The guest arrives on ${arrival}, not today.`]
        : []),
      "The check-in checklist is not ticked.",
    ],
  };
};

/** Undo of a check-in (VAY-2559): no AI asks for it. */
const bookingCheckInReverse: CardWriter = async (input) => {
  const { booking, line } = await bookingRoomLine(input, CHECKED_IN_ROOM_LINES, true);
  const { room, type } = await lineRoom(input, line);
  const { whose, value } = bookingText(booking, input.now, line);
  return {
    question: `Take back the check-in of ${whose}, ${room}?`,
    doneTitle: `Took back the check-in of ${whose}, ${room}`,
    yesLabel: "Yes, take back the check-in",
    details: [
      { label: "Booking", value },
      { label: "Room", value: `${line.roomNumber} · ${type}` },
    ],
    effects: [
      "The booking is back to not checked in, and its check-in record is deleted.",
      "Only if nobody changed the booking since.",
    ],
  };
};

/** The check-out records which add-ons the guest got, for good. */
const bookingCheckOut: CardWriter = async (input) => {
  const { booking, line } = await bookingRoomLine(input, CHECK_OUT_ROOM_LINES, true);
  const { room, type } = await lineRoom(input, line);
  const { whose, value } = bookingText(booking, input.now, line);
  const checkOut = (line.stay ?? booking).checkOut;
  const departure = dayText(dayOf(checkOut), input.now, true);
  const extras = bookingExtras(booking.addOns);
  const ids = Array.isArray(input.arguments.fulfilledAddonSelectionIds)
    ? input.arguments.fulfilledAddonSelectionIds.map((id) => str(id).toLowerCase())
    : [];
  const named = new Set(ids);
  // Each add-on named once, one of the booking's, with all its days or none: the card can't show
  // an add-on delivered on some days only.
  const delivered = extras.filter((extra) => extra.selectionIds.some((id) => named.has(id)));
  if (
    named.size !== ids.length ||
    delivered.some((extra) => !extra.selectionIds.every((id) => named.has(id))) ||
    delivered.reduce((count, extra) => count + extra.selectionIds.length, 0) !== named.size
  ) {
    throw new CardTargetMissingError();
  }
  const missing = extras.filter((extra) => !delivered.includes(extra));
  const recordsAddOns = extras.length > 0;
  return {
    question: `Check out ${whose}, ${room}?`,
    doneTitle: `Checked out ${whose}, ${room}`,
    yesLabel: "Yes, check out",
    details: [
      { label: "Booking", value },
      { label: "Room", value: `${line.roomNumber} · ${type}` },
      { label: "Departure", value: departure },
      ...(recordsAddOns
        ? [
            { label: "Add-ons delivered", value: addOnsText(delivered) },
            { label: "Not delivered", value: addOnsText(missing) },
          ]
        : []),
    ],
    effects: [
      ...(input.waiting && laterThanToday(checkOut, input.now)
        ? [`The guest leaves on ${departure}, not today.`]
        : []),
      ...(recordsAddOns
        ? ["The add-ons are recorded as delivered or not. This can't be changed later."]
        : []),
      "No inspection is recorded, and open charges stay open.",
      "vayada can't undo a check-out.",
    ],
  };
};

/** How the guest asked, as the PMS booking form names it. */
const SOURCE_TEXT: Readonly<Record<string, string>> = {
  call: "Call",
  email: "Email",
  whatsapp: "WhatsApp",
  walk_in: "Walk-in",
  social_media: "Social media",
  other: "Other",
};
/** How the guest will pay. */
const PAYMENT_TEXT: Readonly<Record<string, string>> = {
  pay_at_property: "pay at the hotel",
  bank_transfer: "bank transfer",
  manual_card: "manual card",
  cash: "cash",
  other: "other",
};
const REARRANGE =
  "Auto-rearrange rooms is on: vayada may move this booking or other future ones of this room " +
  "type to another room.";
const REARRANGE_MAYBE =
  "If Auto-rearrange rooms is on, vayada may move this booking or other future ones of this " +
  "room type to another room.";

/** "EUR 360.00", "IDR 500,000": in the currency's decimals as vayada prices it, grouped. */
function moneyText({ amountDecimal, currency }: CardMoney): string {
  const amount = Number(amountDecimal);
  const digits = pricingCurrencyScale(currency);
  if (!Number.isFinite(amount) || digits === null) throw new CardTargetMissingError();
  const value = new Intl.NumberFormat("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(amount);
  return `${currency} ${value}`;
}

/** "2 nights, Sat 12 to Mon 14 Dec"; across months "Wed 30 Dec to Sat 2 Jan 2027". */
function stayText(checkIn: string, checkOut: string, now: Date): string {
  const { nights, range } = stayRange(checkIn, checkOut, now);
  return `${plural(nights, "night")}, ${range}`;
}

/** "Sat 12 to Mon 14 Dec", and how many nights. */
function stayRange(checkIn: string, checkOut: string, now: Date) {
  const from = dayOf(checkIn);
  const to = dayOf(checkOut);
  const nights = Math.round((to.getTime() - from.getTime()) / DAY_MS);
  if (!(nights >= 1)) throw new CardTargetMissingError();
  const sameMonth =
    from.getUTCMonth() === to.getUTCMonth() && from.getUTCFullYear() === to.getUTCFullYear();
  return { nights, range: `${dayText(from, now, !sameMonth)} to ${dayText(to, now, true)}` };
}

/**
 * The guest's change request a card answers (VAY-2532 E) and their booking. While the change waits,
 * the request is still the one vayada read when the AI asked, and still waits for an answer.
 */
async function changeRequestOf(input: CardInput) {
  const read = input.reader.changeRequest;
  if (!read) throw new CardTargetMissingError();
  const bookingId = str(input.arguments.bookingId);
  const [booking, request] = await Promise.all([
    input.reader.booking(input.propertyId, bookingId),
    read(input.propertyId, bookingId),
  ]);
  if (!booking) throw new CardTargetMissingError();
  // The read gives the booking's latest request: once answered, the guest may have asked again.
  const ours = request && sameId(request.id, str(input.arguments.changeRequestId)) ? request : null;
  if (input.waiting && (!ours || ours.status !== "pending" || ours.fromChannel)) {
    throw new CardTargetMissingError();
  }
  const name = booking.guestName.trim();
  // Asked extras that differ from the booked ones: the change moves them too.
  const sorted = (ids: readonly string[]) => [...ids].sort().join();
  const extras =
    !ours || sorted(ours.oldAddonIds) === sorted(ours.requestedAddonIds)
      ? []
      : [
          {
            label: "Extras",
            value: ours.requestedAddonNames.length ? listText(ours.requestedAddonNames) : "None",
          },
        ];
  return {
    booking,
    /** Null only after the answer, when the guest has asked again since. */
    request: ours,
    extras,
    whose: name ? `${name}'s` : "the guest's",
    guest: name || "The guest",
  };
}

/** "No change", "+IDR 515,000, added to the pay-at-property balance". */
function priceDifferenceText({ priceDifference, currency }: CardChangeRequest): string {
  if (priceDifference === 0) return "No change";
  const amount = moneyText({ amountDecimal: String(Math.abs(priceDifference)), currency });
  return priceDifference > 0
    ? `+${amount}, added to the pay-at-property balance`
    : `-${amount}, taken off the pay-at-property balance`;
}

/** Approve change on the PMS booking: only an unpaid pay-at-property stay can be moved. */
const bookingChangeAccept: CardWriter = async (input) => {
  const { booking, request, extras, whose, guest } = await changeRequestOf(input);
  const asked = request
    ? stayRange(request.requestedCheckIn, request.requestedCheckOut, input.now)
    : null;
  return {
    question: `Move ${whose} stay to the dates they asked for?`,
    doneTitle: `Moved ${whose} stay to ${asked?.range ?? "the dates they asked for"}`,
    yesLabel: "Yes, approve the change",
    details: [
      { label: "Booking", value: booking.reference },
      ...(request && asked
        ? [
            { label: "Now", value: stayText(booking.checkIn, booking.checkOut, input.now) },
            { label: "New", value: `${plural(asked.nights, "night")}, ${asked.range}` },
            ...extras,
            { label: "Price", value: priceDifferenceText(request) },
          ]
        : []),
    ],
    effects: [
      "The old nights are free again.",
      `${guest} sees the new dates on their booking page.`,
    ],
  };
};

/** Decline change on the PMS booking: the booking stays as it is. */
const bookingChangeDecline: CardWriter = async (input) => {
  const { booking, request, extras, whose, guest } = await changeRequestOf(input);
  const reason = str(input.arguments.reason).trim();
  return {
    question: `Decline ${whose} change request?`,
    doneTitle: `Declined ${whose} change request`,
    yesLabel: "Yes, decline it",
    details: [
      { label: "Booking", value: bookingText(booking, input.now).value },
      ...(request
        ? [
            {
              label: "Asked for",
              value: stayText(request.requestedCheckIn, request.requestedCheckOut, input.now),
            },
          ]
        : []),
      ...extras,
      ...(reason ? [{ label: "Reason", value: reason }] : []),
    ],
    effects: [
      "The booking stays as it is.",
      `${guest} sees the answer${reason ? " and the reason" : ""} on their booking page.`,
    ],
  };
};

/** An extra's price as the PMS booking shows it: per stay, night, guest, or guest and night. */
const EXTRA_PRICING: Readonly<Record<string, string>> = {
  per_stay: "per stay",
  per_night: "per night",
  per_guest: "per guest",
  per_guest_night: "per guest per night",
};

/** The booking and the extras request the change answers. */
async function extrasRequestOf(input: CardInput) {
  const read = input.reader.extrasRequests;
  if (!read) throw new CardTargetMissingError();
  const bookingId = str(input.arguments.bookingId);
  const [booking, requests] = await Promise.all([
    input.reader.booking(input.propertyId, bookingId),
    read(input.propertyId, bookingId),
  ]);
  const request = requests.find((item) => sameId(item.id, str(input.arguments.requestId)));
  if (!booking || !request) throw new CardTargetMissingError();
  // A cancelled stay's request lapses: the route answers it no more.
  if (
    input.waiting &&
    (request.status !== "pending" || !LIVE_BOOKING_STATUSES.includes(booking.status))
  ) {
    throw new CardTargetMissingError();
  }
  const name = booking.guestName.trim();
  const lines = request.extras.map((extra) => {
    const price = minorMoneyText(BigInt(extra.unitMinor), extra.currency);
    const per = Object.hasOwn(EXTRA_PRICING, extra.pricingModel)
      ? ` ${EXTRA_PRICING[extra.pricingModel]}`
      : "";
    // The counts the price is for, as on the PMS booking: "· 2 guests · 3 nights".
    const guests = /guest/.test(extra.pricingModel) ? [plural(extra.guests, "guest")] : [];
    const nights = /night/.test(extra.pricingModel) ? [plural(extra.nights, "night")] : [];
    return [
      `${extra.name.replace(/\s+/g, " ").trim()} · ${price}${per}`,
      ...guests,
      ...nights,
    ].join(" · ");
  });
  return {
    booking,
    request,
    extras: { label: "Extras", value: lines.join("\n") },
    guest: name || "the guest",
    Guest: name || "The guest",
  };
}

/** Accept extras on the PMS booking: the booking's total stays, the hotel charges at check-in. */
const bookingExtrasAccept: CardWriter = async (input) => {
  const { booking, request, extras, guest, Guest } = await extrasRequestOf(input);
  const total = minorMoneyText(BigInt(request.totalMinor), request.currency);
  return {
    question: `Accept the extras ${guest} asked for?`,
    doneTitle: `Accepted the extras ${guest} asked for`,
    yesLabel: "Yes, accept the extras",
    details: [
      { label: "Booking", value: bookingText(booking, input.now).value },
      extras,
      { label: "To charge", value: `${total} at check-in` },
    ],
    effects: [
      booking.guestHasEmail === false
        ? "No email goes to the guest: the booking has no email address."
        : `${Guest} gets an email.`,
      "The booking total doesn't change: charge the extras at check-in.",
    ],
  };
};

/** Decline extras on the PMS booking: the guest gets an email, with the reason. */
const bookingExtrasDecline: CardWriter = async (input) => {
  const { booking, extras, guest, Guest } = await extrasRequestOf(input);
  const reason = str(input.arguments.reason).trim();
  return {
    question: `Decline the extras ${guest} asked for?`,
    doneTitle: `Declined the extras ${guest} asked for`,
    yesLabel: "Yes, decline them",
    details: [
      { label: "Booking", value: bookingText(booking, input.now).value },
      extras,
      ...(reason ? [{ label: "Reason", value: reason }] : []),
    ],
    effects: [
      booking.guestHasEmail === false
        ? "No email goes to the guest: the booking has no email address."
        : `${Guest} gets an email${reason ? " with the reason" : ""}.`,
    ],
  };
};

/**
 * Reject request in Booking actions (VAY-2532 D2). The card shows the preview vayada made when the
 * AI asked, as Preview impact shows it to a person, and the Yes applies exactly that preview: it is
 * refused once the booking or what rejecting it does changed. While the card waits, a preview that
 * is gone closes it as changed; after the answer only the booking is read.
 */
const bookingRequestReject: CardWriter = async (input) => {
  const bookingId = str(input.arguments.guestBookingId);
  const booking = await input.reader.booking(input.propertyId, bookingId);
  if (!booking) throw new CardTargetMissingError();
  const name = booking.guestName.trim();
  const request = name ? `${name}'s booking request` : `booking request ${booking.reference}`;
  const base = {
    question: `Reject ${request}?`,
    doneTitle: `Rejected ${request}`,
    yesLabel: "Yes, reject it",
  };
  const bookingRow = { label: "Booking", value: bookingText(booking, input.now).value };
  if (!input.waiting) return { ...base, details: [bookingRow], effects: [] };
  // Answered, cancelled or expired meanwhile: the Yes would only find the preview stale.
  if (booking.status !== "pending_payment") throw new CardTargetMissingError();

  const read = input.reader.hostActionPreview;
  if (!read) throw new CardReadError("unavailable");
  const preview = await read.call(
    input.reader,
    input.propertyId,
    bookingId,
    str(input.arguments.previewId),
  );
  if (!preview || preview.action !== "reject") throw new CardTargetMissingError();
  const card = name ? `${name}'s card` : "the guest's card";
  const Guest = name || "The guest";
  const payment =
    preview.payment === "authorization_void"
      ? `The hold on ${card} is released. Nothing is charged.`
      : preview.payment === "card_refund" && preview.cardRefund
        ? `${minorMoneyText(BigInt(preview.cardRefund.refundMinor), preview.cardRefund.currency)} ` +
          `goes back to ${card}. Stripe keeps its fee.`
        : preview.payment === "no_payment_received"
          ? "Nothing was paid, so no money moves."
          : null;
  // A payment the card can't name: what the Yes does is not what it would show.
  if (!payment) throw new CardTargetMissingError();
  return {
    ...base,
    details: [
      bookingRow,
      { label: "Reason", value: preview.reason },
      { label: "Message", value: preview.guestMessage ?? "No message" },
    ],
    effects: [
      payment,
      ...(preview.inventory === "release" ? ["The nights are free again."] : []),
      booking.guestHasEmail === false
        ? "No email goes to the guest: the booking has no email address."
        : `${Guest} gets an email that the request was declined` +
          `${preview.guestMessage ? ", with the message above" : ""}.`,
      "Only your team sees the reason; the guest never does.",
    ],
  };
};

/** vayada's words for why a publication didn't go live (BOOKING_PUBLICATION_FAILURE_CODES). */
const PUBLICATION_FAILURES: Readonly<Record<string, string>> = {
  source_content_changed: "The setup changed while it was being published.",
  projection_failed: "vayada couldn't build the new version of the page.",
  external_result_unconfirmed: "vayada couldn't confirm that the new version went online.",
};

/**
 * Publish the booking page (VAY-2532 F). While it waits, the card shows the setup's checks and what
 * is live now, and closes once the setup or the live version is no longer what vayada checked when
 * the AI asked (the Publish refuses it then). Afterwards it reads the publication this Yes started,
 * so it never says "published" before the page is live.
 */
const bookingPagePublish: CardWriter = async (input) => {
  const read = input.reader.bookingPublication;
  if (!read) throw new CardReadError("unavailable");
  const page = await read.call(input.reader, input.propertyId);
  const hotel = page.propertyName?.trim() || "this hotel";
  // Never "published" unless the publication says so: only after the run is that known.
  const base = {
    question: `Publish the booking page of ${hotel}?`,
    doneTitle: `Asked vayada to publish the booking page of ${hotel}`,
    yesLabel: "Yes, publish it",
  };
  const hotelRow = { label: "Hotel", value: hotel };
  if (!input.waiting) {
    const operationId = str(record(input.result).operationId);
    const status = input.reader.publicationOperation;
    const ran =
      operationId && status ? await status.call(input.reader, input.propertyId, operationId) : null;
    // Not known whether it is live: say only what vayada did.
    if (!ran) return { ...base, details: [hotelRow], effects: [] };
    if (ran.status === "succeeded")
      return {
        ...base,
        doneTitle: `Published the booking page of ${hotel}`,
        details: [
          hotelRow,
          {
            label: "Live",
            value: ran.completedAt ? `Since ${dateTimeText(ran.completedAt, input.now)}` : "Yes",
          },
        ],
        effects: [],
      };
    if (ran.status === "failed")
      return {
        ...base,
        doneTitle: `The booking page of ${hotel} wasn't published`,
        details: [
          hotelRow,
          {
            label: "Why",
            value: PUBLICATION_FAILURES[ran.failureCode ?? ""] ?? "vayada couldn't publish it.",
          },
        ],
        effects: ["Nothing changed for guests. Publish it again in vayada."],
      };
    if (ran.status === "unknown")
      return {
        ...base,
        details: [
          hotelRow,
          {
            label: "Status",
            value: "vayada can't confirm yet whether it is live. Check it in vayada.",
          },
        ],
        effects: [],
      };
    return {
      ...base,
      doneTitle: `Publishing the booking page of ${hotel}`,
      details: [hotelRow, { label: "Status", value: "Publishing: live within a minute" }],
      effects: [],
      settling: true,
    };
  }
  // The Publish binds to what vayada checked when the AI asked: anything else is "changed since".
  const { readiness } = page;
  if (
    page.inProgress ||
    !readiness.ready ||
    readiness.sourceManifestHash !== input.arguments.expectedSourceManifestHash ||
    readiness.readinessHash !== input.arguments.expectedReadinessHash ||
    (page.activeContentRevisionId?.toLowerCase() ?? null) !==
      (input.arguments.expectedActiveContentRevisionId ?? null)
  ) {
    throw new CardTargetMissingError();
  }
  const live = page.activeContentRevisionId !== null;
  return {
    ...base,
    details: [
      hotelRow,
      // No time: the checks run on every read, and the card must read the same at the Yes.
      { label: "Checks", value: "Ready: every setup check passed" },
      {
        label: "Live now",
        value: !live
          ? "Not published yet"
          : page.liveSince
            ? `Published ${dateTimeText(page.liveSince, input.now)}`
            : "Published",
      },
    ],
    effects: live
      ? [
          "Guests see the new version within a minute and can book from it.",
          "The version live now is replaced.",
          "vayada can't undo a publish. To change it again, edit the setup and publish again.",
        ]
      : [
          "The booking page goes online within a minute: guests can find it and book.",
          "vayada can't undo a publish.",
        ],
  };
};

/**
 * Cancel booking in Booking actions (VAY-2560), as booking_request_reject: the card shows the
 * preview vayada made when the AI asked, and the Yes applies exactly it. Who asked decides the
 * money: the hotel cancels with no fee, a guest's request follows the booked terms.
 */
/**
 * Booked terms in the booking page's words: "Free cancellation until Fri 4 Dec, then 50% back
 * until Tue 8 Dec, then no refund". Each date is the last day its step still applies, as the
 * cancel counts them from the booking's check-in.
 */
function bookedTermsText(terms: CardBookedTerms, checkIn: string, now: Date): string {
  const lastDay = (days: number) =>
    dayText(new Date(dayOf(checkIn).getTime() - days * DAY_MS), now, true);
  if (terms.kind === "non_refundable") return "Non-refundable";
  if (terms.kind === "free")
    return `Free cancellation until ${lastDay(terms.days)}, then no refund`;
  const steps = terms.tiers
    .filter((tier) => tier.percent > 0)
    .sort((a, b) => b.days - a.days)
    .map((tier, index) => {
      const what =
        tier.percent < 100
          ? `${tier.percent}% back`
          : index === 0
            ? "Free cancellation"
            : "Full refund";
      return `${what} until ${lastDay(tier.days)}`;
    });
  return steps.length === 0 ? "Non-refundable" : [...steps, "no refund"].join(", then ");
}

/** The booking's terms, one line per room type when they differ. */
function bookedTermsRow(booking: CardBooking, names: ReadonlyMap<string, string>, now: Date) {
  const lines = booking.rooms.map((room) => ({
    room: names.get(room.roomTypeId) ?? "Room",
    text: room.terms
      ? bookedTermsText(room.terms, booking.checkIn, now)
      : "Not recorded on this booking",
  }));
  const texts = [...new Set(lines.map((line) => line.text))];
  const value =
    texts.length <= 1
      ? (texts[0] ?? "Not recorded on this booking")
      : [...new Set(lines.map((line) => `${line.room}: ${line.text}`))].join("\n");
  return { label: "Terms", value };
}

const bookingCancel: CardWriter = async (input) => {
  const bookingId = str(input.arguments.guestBookingId);
  const booking = await input.reader.booking(input.propertyId, bookingId);
  if (!booking) throw new CardTargetMissingError();
  const { whose } = bookingText(booking, input.now);
  const name = booking.guestName.trim();
  const atRequest = input.arguments.cancellationKind === "guest_request";
  const base = {
    question: `Cancel ${whose}${atRequest ? (name ? " at their request" : " at the guest's request") : ""}?`,
    doneTitle: `Cancelled ${whose}`,
    yesLabel: "Yes, cancel it",
  };
  const bookingRow = { label: "Booking", value: bookingText(booking, input.now).value };
  if (!input.waiting) return { ...base, details: [bookingRow], effects: [] };
  // Cancelled, checked in or otherwise moved on meanwhile: the Yes would find the preview stale.
  if (booking.status !== "confirmed") throw new CardTargetMissingError();

  const read = input.reader.hostActionPreview;
  if (!read) throw new CardReadError("unavailable");
  const preview = await read.call(
    input.reader,
    input.propertyId,
    bookingId,
    str(input.arguments.previewId),
  );
  if (
    !preview ||
    preview.action !== "cancel" ||
    (preview.cancellationKind ?? "property") !== (atRequest ? "guest_request" : "property") ||
    // A guest's request always has what the booked terms keep; the hotel's cancel never does.
    atRequest !== (preview.cancellationOutcome !== null)
  ) {
    throw new CardTargetMissingError();
  }
  const card = name ? `${name}'s card` : "the guest's card";
  const Guest = name || "The guest";
  const money = (minor: string) => minorMoneyText(BigInt(minor), preview.currency);
  const outcome = preview.cancellationOutcome;
  const fee = outcome
    ? {
        label: "Fee",
        value:
          `${money(outcome.retainedMinor)} of ${money(outcome.totalMinor)} ` +
          `(${plural(outcome.daysBeforeCheckIn, "day")} before check-in)`,
      }
    : null;
  const refund = preview.cardRefund;
  let payment: { label: string; value: string }[];
  let moves: string;
  let unpaidFee: string[] = [];
  if (preview.payment === "card_refund" && refund) {
    const back = BigInt(refund.refundMinor);
    // A card deposit below what the terms keep: the rest of the fee is recorded, never charged.
    const rest = outcome ? BigInt(outcome.retainedMinor) - BigInt(refund.paidMinor) : 0n;
    if (rest > 0n) {
      unpaidFee = [
        `The rest of the fee, ${money(rest.toString())}, is recorded on the booking, not ` +
          "charged automatically.",
      ];
    }
    payment = [
      { label: "Paid", value: `${money(refund.paidMinor)} by card online` },
      {
        label: "Refund",
        value: back > 0n ? `${money(refund.refundMinor)} back to the card` : "Nothing",
      },
    ];
    moves =
      back > 0n
        ? `vayada asks Stripe to refund ${money(refund.refundMinor)} to ${card} right after ` +
          "your Yes. Stripe keeps its processing fee."
        : "Nothing goes back to the card: the booked terms keep what was paid.";
    if (back > 0n) {
      base.yesLabel = `Yes, cancel and refund ${money(refund.refundMinor)}`;
    }
  } else if (preview.payment === "no_payment_received") {
    payment = [{ label: "Payment", value: "Nothing paid yet" }];
    moves = outcome
      ? `Nothing is charged: the fee is recorded on the booking, not charged automatically.`
      : "Nothing is charged or refunded: no payment was received.";
  } else {
    // A payment the card can't name: what the Yes does is not what it would show.
    throw new CardTargetMissingError();
  }
  const roomTypes = [...new Set(booking.rooms.map((room) => room.roomTypeId))];
  const roomNames = await Promise.all(roomTypes.map((id) => typeNameOf(input, id)));
  const names = new Map(roomTypes.map((id, index) => [id, roomNames[index]!]));
  return {
    ...base,
    details: [
      bookingRow,
      ...(roomNames.length > 0 ? [{ label: "Room", value: roomNames.join(", ") }] : []),
      {
        label: "Asked by",
        value: atRequest
          ? `${name || "The guest"}: the booked cancellation terms apply`
          : "The hotel: no cancellation fee",
      },
      // The terms the guest's cancellation follows (the hotel's own cancel has no fee).
      ...(atRequest ? [bookedTermsRow(booking, names, input.now)] : []),
      ...(fee ? [fee] : []),
      ...payment,
      { label: "Reason", value: preview.reason },
      { label: "Message", value: preview.guestMessage ?? "No message" },
    ],
    effects: [
      moves,
      ...unpaidFee,
      booking.guestHasEmail === false
        ? "No email goes to the guest: the booking has no email address."
        : `${Guest} gets an email that the booking was cancelled` +
          `${preview.guestMessage ? ", with the message above" : ""}.`,
      ...(preview.inventory === "release" ? ["The nights are free again."] : []),
      "Only your team sees the reason; the guest never does.",
      "vayada can't undo a cancellation.",
    ],
  };
};

/** The hotel's date today (YYYY-MM-DD) in its time zone; UTC's when the zone is unknown. */
function hotelToday(now: Date, timezone: string | null): string {
  try {
    if (timezone)
      return new Intl.DateTimeFormat("en-CA", {
        timeZone: timezone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).format(now);
  } catch {
    // An unknown zone: UTC's date below.
  }
  return now.toISOString().slice(0, 10);
}

/** "Fri 19 – Mon 22 Feb": a stay's dates, the month once when it is the same. */
function dashRange(checkIn: string, checkOut: string, now: Date): string {
  const from = dayOf(checkIn);
  const to = dayOf(checkOut);
  if (!(to.getTime() > from.getTime())) throw new CardTargetMissingError();
  const sameMonth =
    from.getUTCMonth() === to.getUTCMonth() && from.getUTCFullYear() === to.getUTCFullYear();
  return `${dayText(from, now, !sameMonth)} – ${dayText(to, now, true)}`;
}

/**
 * Edit stay dates in Booking actions (VAY-2560), as booking_cancel: the card shows the preview
 * vayada made when the AI asked (the new dates, total and terms), and the Yes applies exactly it.
 */
const bookingDatesChange: CardWriter = async (input) => {
  const bookingId = str(input.arguments.guestBookingId);
  const booking = await input.reader.booking(input.propertyId, bookingId);
  if (!booking) throw new CardTargetMissingError();
  const name = booking.guestName.trim();
  const stay = name ? `${name}'s stay` : `the stay of booking ${booking.reference}`;
  const checkIn = str(input.arguments.checkIn);
  const checkOut = str(input.arguments.checkOut);
  const range = dashRange(checkIn, checkOut, input.now);
  const base = {
    question: `Move ${stay} to ${range}?`,
    doneTitle: `Moved ${stay} to ${range}`,
    yesLabel: "Yes, change the dates",
  };
  const bookingRow = { label: "Booking", value: bookingText(booking, input.now).value };
  if (!input.waiting) return { ...base, details: [bookingRow], effects: [] };
  // Cancelled, checked in or otherwise moved on meanwhile: the Yes would find the preview stale.
  if (booking.status !== "confirmed") throw new CardTargetMissingError();

  const read = input.reader.hostActionPreview;
  if (!read) throw new CardReadError("unavailable");
  const preview = await read.call(
    input.reader,
    input.propertyId,
    bookingId,
    str(input.arguments.previewId),
  );
  if (
    !preview ||
    preview.action !== "edit_dates" ||
    preview.stay.checkIn !== checkIn ||
    preview.stay.checkOut !== checkOut ||
    preview.inventory !== "replace" ||
    // Only an unpaid pay-at-hotel booking moves: a payment is not what the card would say.
    preview.payment !== "no_payment_received"
  ) {
    throw new CardTargetMissingError();
  }
  const Guest = name || "The guest";
  const money = (amountDecimal: string) => moneyText({ amountDecimal, currency: preview.currency });
  const roomTypes = [...new Set(booking.rooms.map((room) => room.roomTypeId))];
  const roomNames = await Promise.all(roomTypes.map((id) => typeNameOf(input, id)));
  // Each deadline is the last free day, as the booking page says it ("until Sat 5 Dec"). One
  // that is already behind the hotel's today leaves the new stay no free cancellation.
  const today = hotelToday(input.now, preview.timezone ?? null);
  const deadline = (date: string | null) => (date ? dayText(dayOf(date), input.now, true) : "?");
  const newDeadline = (date: string | null) =>
    date && date < today ? `already past (${deadline(date)})` : deadline(date);
  const terms = (preview.terms ?? []).map((line) => {
    const words =
      line.type === "non_refundable"
        ? "Non-refundable"
        : `Free cancellation until ${deadline(line.before)} → ${newDeadline(line.after)}`;
    const rooms = line.roomCount ? `${line.roomCount} × ${line.roomName}` : line.roomName;
    return rooms ? `${rooms}: ${words}` : words;
  });
  return {
    ...base,
    details: [
      bookingRow,
      { label: "Now", value: stayText(booking.checkIn, booking.checkOut, input.now) },
      { label: "New", value: stayText(checkIn, checkOut, input.now) },
      ...(roomNames.length > 0
        ? [{ label: "Room", value: `${roomNames.join(", ")}, booked again for the new dates` }]
        : []),
      {
        label: "Total",
        value: `${money(preview.total.before)} → ${money(preview.total.after)}`,
      },
      { label: "Payment", value: "Pay at the hotel, nothing paid yet" },
      ...(terms.length > 0 ? [{ label: "Terms", value: terms.join("\n") }] : []),
      { label: "Reason", value: preview.reason },
      { label: "Message", value: preview.guestMessage ?? "No message" },
    ],
    effects: [
      booking.guestHasEmail === false
        ? "No email goes to the guest: the booking has no email address."
        : `${Guest} gets an email with the new dates` +
          `${preview.guestMessage ? " and the message above" : ""}.`,
      "The rooms are freed for the old nights and booked for the new ones. Room numbers are " +
        "cleared: assign them again.",
      `No payment is taken: ${name || "the guest"} pays ${money(preview.total.after)} at the hotel.`,
      "Only your team sees the reason; the guest never does.",
      "vayada can't undo a date change. To go back, ask for another one.",
    ],
  };
};

const record = (value: unknown): Readonly<Record<string, unknown>> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

/**
 * A guest's booking of one room at a published rate plan's price (VAY-2525, decision 258). While
 * it waits, the card shows the price the booking form previews now: a Yes after the price changed
 * no longer matches the card, so it isn't made.
 */
const bookingCreate: CardWriter = async (input) => {
  const stays = Array.isArray(input.arguments.stays) ? input.arguments.stays : [];
  const stay = record(stays[0]);
  const guest = record(input.arguments.guest);
  const roomId = str(stay.roomId);
  const checkIn = str(stay.checkIn);
  const checkOut = str(stay.checkOut);
  const ratePlanId = str(stay.ratePlanId);
  const adults = stay.adults;
  const guestName = `${str(guest.firstName).trim()} ${str(guest.lastName).trim()}`.trim();
  if (stays.length !== 1 || typeof adults !== "number" || !Number.isInteger(adults) || adults < 1) {
    throw new CardTargetMissingError();
  }
  if (!guestName) throw new CardTargetMissingError();
  const room = (await input.reader.rooms(input.propertyId)).find((candidate) =>
    sameId(candidate.roomId, roomId),
  );
  if (!room) throw new CardTargetMissingError();
  const typeName = await typeNameOf(input, room.roomTypeId);
  const nights = Math.round((dayOf(checkOut).getTime() - dayOf(checkIn).getTime()) / DAY_MS);
  if (!(nights >= 1)) throw new CardTargetMissingError();
  const what = `${guestName} into room ${room.roomNumber}, ${plural(nights, "night")} from ${dayText(dayOf(checkIn), input.now, true)}`;
  const email = typeof guest.email === "string" && guest.email.trim() ? guest.email.trim() : null;
  const head = [
    { label: "Guest", value: `${guestName} · ${plural(adults, "adult")}` },
    { label: "Email", value: email ?? "None" },
    { label: "Stay", value: stayText(checkIn, checkOut, input.now) },
    { label: "Room", value: `${room.roomNumber} · ${typeName}` },
  ];
  const base = { question: `Book ${what}?`, doneTitle: `Booked ${what}`, yesLabel: "Yes, book it" };
  // After the answer the room is the booking's own: the form can't price it again.
  if (!input.waiting) return { ...base, details: head, effects: [] };

  const { ratePlanName, bookingTotal, autoRearrange } = input.reader;
  if (!ratePlanName || !bookingTotal || !autoRearrange) throw new CardReadError("unavailable");
  const [planName, total] = await Promise.all([
    ratePlanName.call(input.reader, input.propertyId, room.roomTypeId, ratePlanId),
    bookingTotal.call(input.reader, input.propertyId, {
      roomId: room.roomId,
      checkIn,
      checkOut,
      adults,
      ratePlanId,
    }),
  ]);
  if (!planName || !total) throw new CardTargetMissingError();
  // Priced from a newer publication than the one read when the AI asked: the route would refuse
  // the Yes, so the question is closed as changed.
  if (total.pricingRevision !== input.arguments.expectedPricingRevision) {
    throw new CardTargetMissingError();
  }
  let rearrange: boolean | null;
  try {
    rearrange = await autoRearrange.call(input.reader, input.propertyId);
  } catch (error) {
    if (!(error instanceof CardReadError && error.reason === "not_allowed")) throw error;
    rearrange = null;
  }
  const linked = await linkedEffect(input, room.roomTypeId);
  const payment = record(input.arguments.payment);
  const method = str(payment.expectedMethod);
  const source = str(input.arguments.directSource);
  return {
    ...base,
    details: [
      ...head,
      { label: "Rate plan", value: planName },
      { label: "Total", value: moneyText(total) },
      { label: "Payment", value: `Unpaid · ${PAYMENT_TEXT[method] ?? method}` },
      { label: "Source", value: SOURCE_TEXT[source] ?? source },
    ],
    effects: [
      email
        ? `vayada emails the booking confirmation to ${email}.`
        : "The guest gets no email: the booking has no email address.",
      `Room ${room.roomNumber} is taken for these nights. ${CHANNELS}`,
      ...linked,
      ...(rearrange === true ? [REARRANGE] : rearrange === null ? [REARRANGE_MAYBE] : []),
      "Nothing is charged: the booking is unpaid.",
      "The total is today's price. If it changes before you answer, nothing is booked.",
      "vayada can't undo a booking.",
    ],
  };
};

/** "15" for "15.00": the percentage as the person would write it. */
const percentText = (value: unknown) => String(Number(str(value)));

/** A promo code made by AI (VAY-2527): it always starts switched off. */
const promoCodeCreate: CardWriter = async (input) => {
  const args = input.arguments;
  const code = str(args.code);
  const roomTypeIds = Array.isArray(args.applicableRoomIds) ? args.applicableRoomIds.map(str) : [];
  const rooms =
    roomTypeIds.length === 0
      ? "All rooms"
      : listText(await Promise.all(roomTypeIds.map((id) => typeNameOf(input, id))));
  const validFrom = str(args.validFrom);
  const validUntil = str(args.validUntil);
  if (!validUntil) throw new CardTargetMissingError();
  const valid = validFrom
    ? `${promoDayText(validFrom)} to ${promoDayText(validUntil)}`
    : `Until ${promoDayText(validUntil)}`;
  const stayFrom = str(args.stayDateFrom);
  const stayUntil = str(args.stayDateUntil);
  const stays =
    stayFrom && stayUntil
      ? `${promoDayText(stayFrom)} to ${promoDayText(stayUntil)}`
      : stayFrom
        ? `From ${promoDayText(stayFrom)}`
        : stayUntil
          ? `Until ${promoDayText(stayUntil)}`
          : "Any dates";
  return {
    question: `Create the promo code ${code}?`,
    doneTitle: `Created the promo code ${code}`,
    yesLabel: "Yes, create the code",
    details: [
      { label: "Code", value: code },
      { label: "Discount", value: `${percentText(args.discountValue)}% off` },
      { label: "Valid", value: valid },
      { label: "Uses", value: `${plural(Number(args.maxUses), "booking")} at most` },
      { label: "Rooms", value: rooms },
      { label: "Stays", value: stays },
    ],
    effects: [
      "The code starts switched off. Guests can use it only after someone turns it on in " +
        "Booking Admin › Promos.",
      "Guests aren't told anything.",
    ],
  };
};

/** "EUR 161.00" from minor units, in the currency's decimals. */
function minorMoneyText(minor: bigint, currency: string): string {
  const scale = pricingCurrencyScale(currency);
  if (scale === null) throw new CardTargetMissingError();
  const magnitude = minor < 0n ? -minor : minor;
  const unit = 10n ** BigInt(scale);
  const decimal =
    scale === 0
      ? magnitude.toString()
      : `${magnitude / unit}.${(magnitude % unit).toString().padStart(scale, "0")}`;
  return moneyText({ amountDecimal: `${minor < 0n ? "-" : ""}${decimal}`, currency });
}

const MINUS = "−";
const WEEKDAYS_FROM_MONDAY = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
/** "rounded to whole euros"; other currencies by their code. */
const WHOLE_UNITS: Readonly<Record<string, string>> = {
  EUR: "euros",
  USD: "dollars",
  GBP: "pounds",
  CHF: "francs",
  IDR: "rupiah",
};
const KEPT_TEXT: Readonly<Record<PricingBulkChangeKeptReason, string>> = {
  passed: "the night has passed",
  closed: "closed",
  own_price: "own price, set by hand or by an earlier change",
  guest_pricing: "priced per guest, changed only in Rooms & Rates",
  same_price: "the price stays the same",
};
// Word for word the confirmation staff give with Save prices (pricing.editor.saveDeclaration).
const CHARGES_STATEMENT =
  "By saving, you confirm these prices include all mandatory taxes and fees.";
const OWN_PRICES =
  "Each new price becomes its night's own price, so a later price change for these nights " +
  "leaves it as it is.";

type PriceCell = {
  roomTypeId: string;
  offerId: string;
  date: string;
  fromMinor: string;
  toMinor: string;
};
const priceCells = (value: unknown): PriceCell[] =>
  Array.isArray(value) ? value.map((cell) => record(cell) as PriceCell) : [];

/** The nights left as they are, per room type and reason: "Pool Villa, Thu 24 Dec: closed (2 prices)". */
function keptText(
  kept: readonly PricingBulkChangeKept[],
  names: ReadonlyMap<string, string>,
  now: Date,
): string {
  const groups = new Map<
    string,
    { name: string; reason: PricingBulkChangeKeptReason; dates: Set<string>; count: number }
  >();
  for (const cell of kept) {
    const key = `${cell.roomTypeId.toLowerCase()}|${cell.reason}`;
    const group = groups.get(key) ?? {
      name: names.get(cell.roomTypeId.toLowerCase()) ?? "",
      reason: cell.reason,
      dates: new Set<string>(),
      count: 0,
    };
    group.dates.add(cell.date);
    group.count += 1;
    groups.set(key, group);
  }
  return [...groups.values()]
    .map((group) => {
      const days = [...group.dates].sort().map((date) => dayText(dayOf(date), now, true));
      return `${group.name}, ${listText(days, 4)}: ${KEPT_TEXT[group.reason]} (${plural(group.count, "price")})`;
    })
    .join("; ");
}

/**
 * Many prices changed at once (VAY-2526, design page §1 and §7). While it waits, vayada plans the
 * change again from the prices published now: anything other than the prices and minimum stays
 * the change keeps (a price saved meanwhile, a night that passed) closes the question as changed.
 */
const pricesChange: CardWriter = async (input) => {
  const args = input.arguments;
  const request = parsePricingBulkChangeRequest(pricesChangeRequest(args));
  if (!request) throw new CardTargetMissingError();
  // VAY-2641: the plan's fingerprint and counts; a change asked before it keeps every price.
  const kept = Array.isArray(args.prices) ? priceCells(args.prices) : null;
  const priceCount = kept ? kept.length : Number(args.priceCount ?? 0);
  const minStayCount = Array.isArray(args.minStay)
    ? args.minStay.length
    : Number(args.minStayCount ?? 0);
  const read = input.reader.pricesChangeBasis;
  if (!read) throw new CardReadError("unavailable");
  const basis = await read.call(input.reader, input.propertyId);
  if (!basis) throw new CardTargetMissingError();
  const currency = basis.currency;

  const range = nightsText(request.from, request.through, input.now);
  const nightCount = pricingBulkChangeNights(request).length;
  const days = request.weekdays
    ? `only ${listText(
        [...request.weekdays].sort().map((day) => WEEKDAYS_FROM_MONDAY[day]!),
        7,
      )}`
    : "every day";
  const change = request.change;
  const delta = change.kind === "percent" ? BigInt(change.basisPoints) : BigInt(change.deltaMinor);
  const magnitude =
    change.kind === "percent"
      ? `${Math.abs(change.basisPoints) / 100}%`
      : minorMoneyText(delta < 0n ? -delta : delta, currency);
  const rounding =
    request.rounding === "whole"
      ? `, rounded to whole ${WHOLE_UNITS[currency] ?? `${currency} units`}`
      : "";
  const stay =
    request.minStayNights !== undefined
      ? [
          {
            label: "Min stay",
            value: `${plural(request.minStayNights, "night")} for arrivals on these dates`,
          },
        ]
      : [];
  const oneRoom =
    request.roomTypeIds?.length === 1 ? await typeNameOf(input, request.roomTypeIds[0]!) : null;

  // Only a minimum stay changes (no price moves, or none of them changes).
  const base =
    priceCount === 0
      ? {
          question: `Set a minimum stay of ${plural(request.minStayNights ?? 0, "night")} for ${range}?`,
          doneTitle: `Set a minimum stay of ${plural(request.minStayNights ?? 0, "night")} for ${range}`,
          yesLabel: "Yes, set the minimum stay",
        }
      : {
          question: `${delta > 0n ? "Raise" : "Lower"} ${oneRoom ?? "prices"} ${change.kind === "amount" ? "by " : ""}${magnitude} for ${range}?`,
          doneTitle: `${delta > 0n ? "Raised" : "Lowered"} ${priceCount} ${oneRoom ? `${oneRoom} ` : ""}${priceCount === 1 ? "price" : "prices"} by ${magnitude} for ${range}`,
          yesLabel: `Yes, change ${plural(priceCount, "price")}`,
        };
  const changeRow =
    priceCount === 0
      ? []
      : [{ label: "Change", value: `${delta > 0n ? "+" : MINUS}${magnitude}${rounding}` }];
  const nightsRow = {
    label: "Nights",
    value: `${range}, ${days} (${plural(nightCount, "night")})`,
  };
  if (!input.waiting) return { ...base, details: [nightsRow, ...changeRow, ...stay], effects: [] };

  // The prices published now must still give exactly what the change keeps.
  if (movedSince(input, basis.revision, "expectedRevision")) throw new CardTargetMissingError();
  const planned = planPricingBulkChange(basis.rooms, request, basis.today);
  if (
    !planned.ok ||
    planned.plan.prices.length !== priceCount ||
    planned.plan.minStay.length !== minStayCount ||
    (kept
      ? canonicalJson(planned.plan.prices) !== canonicalJson(args.prices) ||
        canonicalJson(planned.plan.minStay) !== canonicalJson(args.minStay)
      : pricingBulkChangePlanSha256(planned.plan) !== args.planSha256) ||
    (basis.charges === "statement") !== args.chargesStatement
  ) {
    throw new CardTargetMissingError();
  }
  const plan = planned.plan;
  // Every price, as planned again: the same as the person's Yes publishes.
  const prices: readonly PriceCell[] = plan.prices;

  const names = new Map<string, string>();
  for (const room of basis.rooms) {
    names.set(room.roomTypeId.toLowerCase(), await typeNameOf(input, room.roomTypeId));
  }
  const rooms = request.roomTypeIds
    ? listText(request.roomTypeIds.map((id) => names.get(id.toLowerCase()) ?? ""))
    : `All: ${listText([...names.values()])}`;
  const rateNames: string[] = [];
  let unnamed = 0;
  const { ratePlanName } = input.reader;
  if (prices.length > 0 && !ratePlanName) throw new CardReadError("unavailable");
  const rateNameReads = new Map<string, Promise<string | null>>();
  const rateNameOf = (roomTypeId: string, offerId: string) => {
    const key = `${roomTypeId.toLowerCase()}|${offerId}`;
    if (!rateNameReads.has(key)) {
      rateNameReads.set(
        key,
        ratePlanName!.call(input.reader, input.propertyId, roomTypeId, offerId),
      );
    }
    return rateNameReads.get(key)!;
  };
  const seen = new Set<string>();
  for (const cell of prices) {
    const key = `${cell.roomTypeId.toLowerCase()}|${cell.offerId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const name = await rateNameOf(cell.roomTypeId, cell.offerId);
    if (!name) unnamed += 1;
    else if (!rateNames.includes(name)) rateNames.push(name);
  }
  if (unnamed > 0) rateNames.push(plural(unnamed, "other rate"));

  const from = prices.map((cell) => BigInt(cell.fromMinor));
  const to = prices.map((cell) => BigInt(cell.toMinor));
  const lowest = (values: bigint[]) => values.reduce((a, b) => (b < a ? b : a));
  const highest = (values: bigint[]) => values.reduce((a, b) => (b > a ? b : a));
  const average = (values: bigint[]) => {
    const sum = values.reduce((a, b) => a + b, 0n);
    const count = BigInt(values.length);
    return (sum * 2n + count) / (2n * count);
  };
  const summary =
    prices.length === 0
      ? []
      : [
          ["Lowest", lowest],
          ["Average", average],
          ["Highest", highest],
        ].map(([label, of]) => {
          const pick = of as (values: bigint[]) => bigint;
          return {
            label: label as string,
            value: `${minorMoneyText(pick(to), currency)} (was ${minorMoneyText(pick(from), currency)})`,
          };
        });
  const counts = [
    prices.length > 0 ? `${plural(prices.length, "price")} change` : null,
    minStayCount > 0 ? `${plural(minStayCount, "minimum stay")} change` : null,
    plan.kept.length > 0 ? `${plan.kept.length} stay as they are` : null,
  ].filter((part): part is string => part !== null);

  return {
    ...base,
    details: [
      { label: request.roomTypeIds?.length === 1 ? "Room" : "Rooms", value: rooms },
      ...(rateNames.length > 0 ? [{ label: "Rates", value: listText(rateNames) }] : []),
      nightsRow,
      ...changeRow,
      ...stay,
      { label: "Prices", value: counts.join(" · ") },
      ...summary,
      ...(plan.kept.length > 0
        ? [{ label: "Left as they are", value: keptText(plan.kept, names, input.now) }]
        : []),
    ],
    effects: [
      ...(prices.length > 0
        ? [
            "If channels are connected, they get the new prices.",
            "Guests who already booked keep the price they booked.",
            OWN_PRICES,
          ]
        : [
            "If channels are connected, they get the new minimum stay.",
            "Bookings already made stay as they are.",
          ]),
      ...(args.chargesStatement === true ? [CHARGES_STATEMENT] : []),
      // VAY-2641: Undo only, for 7 days; prices have no Redo.
      prices.length > 0
        ? "Undo puts back the prices this change set, for 7 days. Prices have no Redo."
        : "Undo puts back the minimum stays this change set, for 7 days. They have no Redo.",
    ],
    ...(prices.length > 0
      ? {
          priceTable: await priceTableOf(
            basis,
            plan,
            pricingBulkChangeNights(request),
            names,
            rateNameOf,
          ),
        }
      : {}),
  };
};

/**
 * The card's table: per room type with a price on these nights, a column per rate and a row per
 * night that has not passed. Room types, rates and nights in the prices' own order.
 */
async function priceTableOf(
  basis: PricesChangeBasis,
  plan: PricingBulkChangePlan,
  nights: readonly string[],
  names: ReadonlyMap<string, string>,
  rateNameOf: (roomTypeId: string, offerId: string) => Promise<string | null>,
): Promise<ChangeCardPriceTable> {
  const cells = new Map<string, ChangeCardPriceCell>();
  const key = (roomTypeId: string, offerId: string, date: string) =>
    `${roomTypeId.toLowerCase()}|${offerId}|${date}`;
  for (const cell of plan.prices) {
    cells.set(key(cell.roomTypeId, cell.offerId, cell.date), {
      fromMinor: cell.fromMinor,
      toMinor: cell.toMinor,
    });
  }
  for (const cell of plan.kept) {
    if (cell.reason === "passed") continue;
    cells.set(key(cell.roomTypeId, cell.offerId, cell.date), {
      kept: cell.reason,
      priceMinor: cell.priceMinor,
    });
  }
  const rooms: ChangeCardPriceTable["rooms"][number][] = [];
  for (const room of basis.rooms) {
    const offers = room.offers.filter((offer) =>
      nights.some((date) => cells.has(key(room.roomTypeId, offer.id, date))),
    );
    if (offers.length === 0) continue;
    const rates: string[] = [];
    for (const offer of offers) {
      rates.push((await rateNameOf(room.roomTypeId, offer.id)) ?? "Other rate");
    }
    const rows = nights
      .map((date) => ({
        date,
        cells: offers.map((offer) => cells.get(key(room.roomTypeId, offer.id, date)) ?? null),
      }))
      .filter((row) => row.cells.some((cell) => cell !== null));
    rooms.push({ name: names.get(room.roomTypeId.toLowerCase()) ?? "", rates, rows });
  }
  return { currency: basis.currency, scale: pricingCurrencyScale(basis.currency) ?? 2, rooms };
}

/** A guest review's response draft (VAY-2527): which review, and what is in the draft. */
function reviewWriter(
  write: (
    who: string,
    input: CardInput,
    review: CardReview,
  ) => Omit<ChangeCard, "details" | "effects"> & {
    details?: ChangeCard["details"];
    effect: string;
    /** Instead of "The guest is not told." (VAY-2532: a published response is public). */
    lastEffect?: string;
  },
): CardWriter {
  return async (input) => {
    const review = await input.reader.review?.(input.propertyId, str(input.arguments.reviewId));
    if (!review) throw new CardTargetMissingError();
    const who = review.guestName ? `the review by ${review.guestName}` : "a guest review";
    const {
      effect,
      lastEffect = GUEST_NOT_TOLD,
      details = [],
      ...text
    } = write(who, input, review);
    return {
      ...text,
      details: [
        { label: "Guest", value: review.guestName ?? "Name not known" },
        {
          label: "Channel",
          value: PROVIDERS[review.channel?.trim().toLowerCase() ?? ""] ?? "Booking channel",
        },
        ...(review.rating ? [{ label: "Rating", value: review.rating }] : []),
        ...details,
      ],
      effects: [effect, lastEffect],
    };
  };
}

/** VAY-2532: the review as the AI app reads it in a list, so the person can check the response fits. */
const REVIEW_PREVIEW_LENGTH = 300;
const reviewPreview = (body: string | null | undefined): string | null => {
  const text = body?.trim();
  if (!text) return null;
  return text.length > REVIEW_PREVIEW_LENGTH
    ? `${text.slice(0, REVIEW_PREVIEW_LENGTH).trimEnd()} …`
    : text;
};

/**
 * VAY-2532 card A: publish a response, only after the Yes. A review that has a response by now,
 * or one being sent, takes no other: the card is no longer what was asked.
 */
const reviewReplyPublish = reviewWriter((who, input, review) => {
  if (input.waiting && review.answered) throw new CardTargetMissingError();
  const channel = PROVIDERS[review.channel?.trim().toLowerCase() ?? ""];
  const preview = reviewPreview(review.body);
  return {
    question: `Publish this response to ${who}?`,
    doneTitle: `Published a response to ${who}`,
    yesLabel: "Yes, publish it",
    details: [
      ...(preview ? [{ label: "Review", value: preview }] : []),
      { label: "Response", value: str(input.arguments.text).trim() },
    ],
    effect: channel
      ? `Anyone can read it on ${channel}, under the review.`
      : "Anyone can read it on the channel, under the review.",
    lastEffect: "vayada can't change or take it back once it is published.",
  };
});

/** VAY-2527 (decision 250): saved without a Yes; the card shows in the list of AI changes. */
const reviewReplyDraftSave = reviewWriter((who, input) => ({
  question: `Save a response draft for ${who}?`,
  doneTitle: `Saved a response draft for ${who}`,
  yesLabel: "Yes, save the draft",
  details: [{ label: "Draft", value: str(input.arguments.text).trim() }],
  effect: "Nothing is published: a person reads it in Reviews and presses Submit response.",
}));

/** Undo of a saved response draft: no AI asks for it. */
const reviewReplyDraftDiscard = reviewWriter((who) => ({
  question: `Discard the response draft for ${who}?`,
  doneTitle: `Discarded the response draft for ${who}`,
  yesLabel: "Yes, discard it",
  effect: "Nothing had been published.",
}));

/** One writer per change action (name@version); a change without one is never asked. */
export const CARD_WRITERS: Readonly<Record<string, CardWriter>> = {
  "room_block_create@1": roomBlockCreate,
  "room_block_release@1": roomBlockRelease,
  "room_block_release_many@1": roomBlockReleaseMany,
  "prices_change_undo@1": pricesChangeUndo,
  "room_status_set@1": roomStatusSet,
  "property_presentation_set@1": propertyPresentationSet,
  "property_photos_import@1": propertyPhotosImport,
  "room_type_create@1": roomTypeCreate,
  "room_type_update@1": roomTypeUpdate,
  "room_count_set@1": roomCountSet,
  "room_type_setup_delete@1": roomTypeSetupDelete,
  "room_amenities_set@1": roomAmenitiesSet,
  "room_photos_import@1": roomPhotosImport,
  "room_media_restore@1": roomMediaRestore,
  "prices_set_initial@1": pricesSetInitial,
  "listing_source_set@1": listingSourceSet,
  "booking_design_set@1": bookingDesignSet,
  "calendar_open@1": calendarOpen,
  "listing_source_restore@1": listingSourceRestore,
  "property_media_presentation_restore@1": propertyMediaPresentationRestore,
  "thread_mark_done@1": threadMarkDone,
  "thread_follow_up@1": threadFollowUp,
  "thread_reopen@1": threadReopen,
  "inbox_reply_draft_save@1": inboxReplyDraftSave,
  "inbox_reply_draft_discard@1": inboxReplyDraftDiscard,
  "inbox_message_send@1": inboxMessageSend,
  "booking_change_accept@1": bookingChangeAccept,
  "booking_change_decline@1": bookingChangeDecline,
  "booking_extras_accept@1": bookingExtrasAccept,
  "booking_extras_decline@1": bookingExtrasDecline,
  "booking_request_reject@1": bookingRequestReject,
  "booking_cancel@1": bookingCancel,
  "booking_dates_change@1": bookingDatesChange,
  "booking_page_publish@1": bookingPagePublish,
  "review_reply_draft_save@1": reviewReplyDraftSave,
  "review_reply_draft_discard@1": reviewReplyDraftDiscard,
  "review_reply_publish@1": reviewReplyPublish,
  "booking_note_add@1": bookingNoteAdd,
  "booking_note_delete@1": bookingNoteDelete,
  "booking_room_move@1": bookingRoomMove,
  "booking_check_in@1": bookingCheckIn,
  "booking_check_in_reverse@1": bookingCheckInReverse,
  "booking_check_out@1": bookingCheckOut,
  "booking_create@1": bookingCreate,
  "promo_code_create@1": promoCodeCreate,
  "booking_confirmation_email_send@1": bookingConfirmationEmailSend,
  "prices_change@1": pricesChange,
  "booking_mark_paid@1": bookingMarkPaid,
  "booking_request_accept@1": bookingRequestAccept,
};

/**
 * What a card could never show, checked when the AI asks (proposeChange), so it is refused as
 * invalid input instead of later as "changed". Paths only, never values.
 */
export function changeArgumentProblem(
  actionKey: string,
  args: Readonly<Record<string, unknown>>,
): string | null {
  if (actionKey === "room_block_create@1" && str(args.endsOn) < str(args.startsOn)) {
    return "endsOn: must not be before startsOn";
  }
  if (actionKey === "booking_create@1" && Array.isArray(args.stays)) {
    const stay = record(args.stays[0]);
    const nights = Math.round(
      (dayOf(str(stay.checkOut)).getTime() - dayOf(str(stay.checkIn)).getTime()) / DAY_MS,
    );
    if (!(nights >= 1)) return "stays[0].checkOut: must be after checkIn";
    if (nights > BOOKING_CREATE_MAX_NIGHTS) {
      return `stays[0].checkOut: at most ${BOOKING_CREATE_MAX_NIGHTS} nights`;
    }
  }
  if (actionKey === "booking_dates_change@1" && !(str(args.checkOut) > str(args.checkIn))) {
    return "checkOut: must be after checkIn";
  }
  if (actionKey === "promo_code_create@1") {
    if (args.validFrom && args.validUntil && str(args.validUntil) < str(args.validFrom)) {
      return "validUntil: must not be before validFrom";
    }
    if (
      args.stayDateFrom &&
      args.stayDateUntil &&
      str(args.stayDateUntil) < str(args.stayDateFrom)
    ) {
      return "stayDateUntil: must not be before stayDateFrom";
    }
  }
  if (actionKey === "prices_change@1") {
    if (str(args.through) < str(args.from)) return "through: must not be before from";
    const nights =
      Math.round((dayOf(str(args.through)).getTime() - dayOf(str(args.from)).getTime()) / DAY_MS) +
      1;
    if (nights > PRICING_BULK_CHANGE_MAX_NIGHTS) {
      return `through: at most ${PRICING_BULK_CHANGE_MAX_NIGHTS} nights from from`;
    }
    const ids = Array.isArray(args.roomTypeIds)
      ? args.roomTypeIds.map((id) => str(id).toLowerCase())
      : [];
    if (new Set(ids).size !== ids.length) return "roomTypeIds: a room type is named twice";
    const days = Array.isArray(args.weekdays) ? args.weekdays : [];
    if (new Set(days).size !== days.length) return "weekdays: a day is named twice";
    if (!parsePricingBulkChangeRequest(pricesChangeRequest(args)))
      return "input: not a price change";
    // Rounding alone would move prices both ways under a card that says "Raise" or "Lower".
    const change = args.change as { kind?: unknown; basisPoints?: unknown; deltaMinor?: unknown };
    const zero = change.kind === "percent" ? change.basisPoints === 0 : change.deltaMinor === "0";
    if (zero && args.rounding === "whole") {
      return "rounding: a change of 0 (a minimum stay alone) takes rounding none";
    }
  }
  if (actionKey === "booking_check_out@1" && Array.isArray(args.fulfilledAddonSelectionIds)) {
    const ids = args.fulfilledAddonSelectionIds.map((id) => str(id).toLowerCase());
    if (new Set(ids).size !== ids.length) {
      return "fulfilledAddonSelectionIds: an add-on is named twice";
    }
  }
  return null;
}

/**
 * vayada's words when a change goes past a limit AI changes keep (VAY-2527: a promo code's), and
 * each limit it goes past, or null. No card is made; a person can make it by hand.
 */
export function changeLimitProblem(
  actionKey: string,
  args: Readonly<Record<string, unknown>>,
  now: Date,
): { message: string; limits: string[] } | null {
  if (actionKey === "prices_change@1") {
    // What the request alone goes past; the rest needs the prices (prices_change@1's read).
    const limits = aiPriceRequestBreaches(args, now);
    return limits.length > 0 ? { message: aiPriceRefusal(limits), limits } : null;
  }
  if (actionKey !== "promo_code_create@1") return null;
  const limits = aiPromoLimitBreaches(args, utcDay(now));
  return limits.length > 0 ? { message: aiPromoRefusal(limits), limits } : null;
}

/**
 * The card of a change as it reads now. Throws CardTargetMissingError when a record it names is
 * gone, CardReadError when the person can't read one (or the read failed).
 */
export async function writeChangeCard(actionKey: string, input: CardInput): Promise<ChangeCard> {
  const writer = Object.hasOwn(CARD_WRITERS, actionKey) ? CARD_WRITERS[actionKey] : undefined;
  if (!writer) throw new CardTargetMissingError();
  return writer(input);
}

/** What the person's Yes binds to: this operation, its route preview and the card's text. */
export function cardSha256(
  operation: { id: string; previewSha256: string | null },
  card: ChangeCard,
): string {
  return createHash("sha256")
    .update(canonicalJson({ id: operation.id, preview: operation.previewSha256, card }))
    .digest("hex");
}
