// VAY-2663 (decision 279a, 2026-12-11): every change an AI app asks for over MCP runs at once from
// the chat, with no Yes page. What stays between a chat and the hotel's data:
//
// - one guard: for 24 hours after this AI app read guest-written text, changes that move money or
//   reach a guest (or the public) are refused with "do this in vayada", so a guest's message can't
//   steer the AI app into a refund, a cancellation or a message;
// - money: the amount is bound to the run (the AI app names the amount vayada told it), a ceiling
//   per change, and a cap per day for the account;
// - guest-facing changes: a cap per day for the account;
// - the caps every AI app already had (changeCaps.ts), Undo (7 days) and the owner's daily email.
//
// The numbers are kept small on purpose and named here, so they can be shown and changed in one place.
import { aiFirstPriceBreach } from "../../domains/aiPriceLimits.js";
import { absoluteAmount, compareAmounts, type AiMoney } from "../money.js";

/** What a change reaches beyond the hotel's own records. */
export type McpChangeReach = Readonly<{
  /** Moves or records money: a card charge or refund, a payment, a stay's price. */
  money?: true;
  /** Reaches a guest or the public: an email or message, a public response, the booking page,
   * a promo code guests use, published prices. */
  guests?: true;
  /** Reaches the booking channels through Channex (availability, prices, channel bookings). */
  channels?: true;
  /**
   * VAY-2728 (coordinator 2026-12-20): sets a never-published hotel's first price. The AI app
   * names the price back (confirmAmount) like money, under the first-price ceiling
   * (AI_FIRST_PRICE_CEILING, 1,000 EUR a night), not MCP_MONEY_CEILING; no money moves, so it
   * isn't counted in the money cap and needs no payment amounts. Only prices_set_initial, which
   * is setup-only (refused once the booking page is live; registry test).
   */
  price?: true;
}>;

/**
 * Every change on MCP and what it reaches (registry test: exactly the change actions on MCP). An
 * empty entry stays inside vayada: notes, room states, Inbox states, check-in and drafts.
 */
export const MCP_CHANGE_REACH: Readonly<Record<string, McpChangeReach>> = {
  booking_note_add: {},
  room_block_create: { channels: true },
  room_block_release: { channels: true },
  room_status_set: {},
  thread_mark_done: {},
  thread_follow_up: {},
  thread_reopen: {},
  booking_room_move: {},
  booking_check_in: {},
  booking_check_out: {},
  booking_create: { guests: true, channels: true },
  promo_code_create: { guests: true },
  prices_change: { guests: true, channels: true },
  booking_confirmation_email_send: { guests: true },
  booking_mark_paid: { money: true },
  booking_request_accept: { money: true, guests: true },
  inbox_reply_draft_save: {},
  review_reply_draft_save: {},
  review_reply_publish: { guests: true },
  inbox_message_send: { guests: true },
  booking_change_accept: { guests: true, channels: true },
  booking_change_decline: { guests: true, channels: true },
  booking_extras_accept: { guests: true },
  booking_extras_decline: { guests: true },
  booking_request_reject: { guests: true },
  booking_cancel: { money: true, guests: true, channels: true },
  booking_dates_change: { money: true, guests: true, channels: true },
  booking_page_publish: { guests: true },
  // VAY-2725: setup text of a hotel whose booking page was never published: nobody sees it yet.
  property_presentation_set: {},
  // VAY-2726: photos of the same never-published hotel; vayada downloads them from Airbnb's host.
  property_photos_import: {},
  // VAY-2727: rooms of the same never-published hotel.
  room_type_create: {},
  room_type_update: {},
  room_count_set: {},
  room_amenities_set: {},
  room_photos_import: {},
  // VAY-2728: the first price of a room type of the same never-published hotel.
  prices_set_initial: { price: true },
  // VAY-2729: which Airbnb listing the same never-published hotel is set up from.
  listing_source_set: {},
  // VAY-2729: the same never-published hotel's booking page design.
  booking_design_set: {},
  calendar_open: {},
};

/** The only changes with the "price" mark (VAY-2728; registry test). */
export const MCP_PRICE_ACTIONS: readonly string[] = ["prices_set_initial"];

/** Whether a price stays within the AI's first-price ceiling (false for a currency not listed). */
export function withinFirstPriceCeiling(money: AiMoney): boolean {
  return (
    /^\d{1,15}(\.\d{1,6})?$/.test(money.amountDecimal) &&
    aiFirstPriceBreach(money.amountDecimal, money.currency) === null
  );
}

export const reachOf = (action: string): McpChangeReach => MCP_CHANGE_REACH[action] ?? {};

/** MCP's openWorldHint: the change reaches past vayada (guests, the public, channels, money). */
export const reachesOutside = (action: string): boolean => {
  const reach = reachOf(action);
  return Boolean(reach.money || reach.guests || reach.channels);
};

/** How long after reading guest-written text money and guest-facing changes are refused. */
export const MCP_GUEST_TEXT_GUARD_MS = 24 * 60 * 60_000;
/** Changes that move money, per hotel account and 24 hours, over every AI app. */
export const MCP_MONEY_CHANGES_PER_DAY = 3;
/** Changes that reach a guest or the public, per hotel account and 24 hours, over every AI app. */
export const MCP_GUEST_CHANGES_PER_DAY = 10;

/** One cap a hotel account's MCP changes share: the actions it counts, its number, its words. */
export type McpAccountCap = Readonly<{ actions: readonly string[]; max: number; message: string }>;

const actionsReaching = (kind: keyof McpChangeReach) =>
  Object.keys(MCP_CHANGE_REACH).filter((name) => MCP_CHANGE_REACH[name]![kind] === true);

const MONEY_CAP: McpAccountCap = {
  actions: actionsReaching("money"),
  max: MCP_MONEY_CHANGES_PER_DAY,
  message: `AI apps made ${MCP_MONEY_CHANGES_PER_DAY} changes with money on this hotel account in the last 24 hours, the most vayada allows from a chat. Make it in vayada, or try again later.`,
};
const GUEST_CAP: McpAccountCap = {
  actions: actionsReaching("guests"),
  max: MCP_GUEST_CHANGES_PER_DAY,
  message: `AI apps made ${MCP_GUEST_CHANGES_PER_DAY} changes that reach guests on this hotel account in the last 24 hours, the most vayada allows from a chat. Make it in vayada, or try again later.`,
};

/**
 * The account caps an MCP change counts against (none for one that stays inside vayada). The
 * store checks them when it records the change, under a lock per account (operationStore.ts), so
 * parallel calls can't pass the last place together and only a real retry is let through.
 */
export function mcpAccountCapsOf(action: string): readonly McpAccountCap[] {
  const reach = reachOf(action);
  return [...(reach.money ? [MONEY_CAP] : []), ...(reach.guests ? [GUEST_CAP] : [])];
}

/**
 * The most one change may move over MCP, in the booking's currency (about 500 euros). A currency
 * not listed has no ceiling here, so its money changes are made in vayada.
 */
export const MCP_MONEY_CEILING: Readonly<Record<string, string>> = {
  EUR: "500",
  USD: "550",
  GBP: "430",
  CHF: "480",
  AUD: "850",
  NZD: "950",
  CAD: "750",
  SGD: "750",
  IDR: "9000000",
  THB: "19000",
  MYR: "2500",
  JPY: "85000",
};

/** Whether a change of this size stays within MCP's ceiling (false for a currency not listed). */
export function withinMoneyCeiling(money: AiMoney): boolean {
  const ceiling = MCP_MONEY_CEILING[money.currency];
  const size = absoluteAmount(money.amountDecimal);
  return Boolean(ceiling) && size !== null && compareAmounts(size, ceiling!) <= 0;
}
