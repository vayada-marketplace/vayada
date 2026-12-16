/**
 * VAY-2652 (self-serve channel manager): what the PMS Channel manager's six self-serve screens read and
 * send. The API and pms-web both build on these types; docs/channex-self-serve-channels.md lists the
 * routes, who may call them and what each code means.
 *
 * Screens: 1 ready check, 2 set-up progress (part 2, live), 3 connect, 4 match, 5 check and go live,
 * 6 live with pause (parts 3 and 4). Everyone who reads the Channel manager page reads every step;
 * only the account owner acts.
 */
import type { ChannelManagerOta } from "./channelManagerView.js";

export const SELF_SERVE_CONTRACT_VERSION = "pms-channex-self-serve.v1" as const;

// ---------------------------------------------------------------------------------------------
// Screen 1: the ready check. GET /properties/:propertyId/channel-manager/self-serve
// ---------------------------------------------------------------------------------------------

/** Why this hotel can't set up the channel manager itself (no saving or editing fixes these). */
export type SelfServeRefusal =
  | "channex_connected"
  | "channex_binding_retained"
  | "imported_hotel"
  | "channex_enable_pending"
  | "hotel_not_active"
  | "reserved_test_property";

/** Why the published prices can't go to Channex. Saving prices again fixes every one but
 * `unavailable` (the publication couldn't be read just now: try again). */
export type SelfServePriceGap =
  | "not_published"
  | "placeholder"
  | "rooms_changed"
  | "terms_changed"
  | "payments_changed"
  | "unavailable";

/** What the hotel changes in a room's prices so that Channex can sell it (VAY-2670). */
export type SelfServePriceUnsupportedReason =
  /** "Children under" is below 18: Channex would sell the older children as adults. */
  | "adult_age_under_18"
  /** Children have a price per night; Channex can't take it. */
  | "priced_children"
  /** Children stay free, but an offer charges for their meals; Channex can't take that either. */
  | "priced_child_meals";

export type SelfServeReadiness = Readonly<{
  refusal: SelfServeRefusal | null;
  checks: Readonly<{
    rooms: Readonly<{
      ok: boolean;
      roomTypes: number;
      rooms: number;
      /** Active room types without a sellable room: they are left out of Channex, not refused. */
      withoutRooms: readonly string[];
    }>;
    prices: Readonly<{
      ok: boolean;
      gaps: readonly SelfServePriceGap[];
      /** Room types (names) with sellable rooms but no published price. */
      withoutPrice: readonly string[];
      /** Active room types (names) with a published offer Channex can't take (e.g. priced children). */
      unsupported: readonly string[];
      /** The same rooms with what to change in each; no reasons when it's something else. A room type the
       * hotel removed isn't here: `rooms_changed` covers it. */
      unsupportedRooms: readonly Readonly<{
        roomTypeId: string;
        name: string;
        reasons: readonly SelfServePriceUnsupportedReason[];
      }>[];
    }>;
    calendar: Readonly<{
      ok: boolean;
      /** The last night that must be open: the hotel's today plus 365. */
      through: string | null;
      problem: "not_open" | "auto_open_off" | "unavailable" | null;
    }>;
    timeZoneAndCurrency: Readonly<{
      ok: boolean;
      timeZone: string | null;
      currency: string | null;
      problem: "time_zone_missing" | "currency_missing" | null;
    }>;
  }>;
  /** No refusal and every check green. */
  ready: boolean;
}>;

/** The ready check's response. Hotels outside the pilot read `available: false` and nothing else. */
export type SelfServeReadyCheckResponse =
  | Readonly<{ available: false; owner: boolean; canStart: false }>
  | (Readonly<{ available: true; owner: boolean; canStart: boolean }> & SelfServeReadiness);

// ---------------------------------------------------------------------------------------------
// Screen 2: set-up progress. GET …/self-serve/setup; POST …/self-serve/start and …/setup/retry
// ---------------------------------------------------------------------------------------------

export const SELF_SERVE_SETUP_STEPS = [
  "create_property",
  "convert_claim",
  "create_room_types",
  "create_rates",
  "open_sales",
  "send",
  "ready",
] as const;
export type SelfServeSetupStep = (typeof SELF_SERVE_SETUP_STEPS)[number];

/** Why a step stopped. The status screen words each one; Retry runs that step again (not `revoked`). */
export type SelfServeSetupFailure =
  | "channex_property_failed"
  | "channex_property_missing"
  | "channex_currency_mismatch"
  | "claim_guard_missing"
  | "claim_changed"
  | "room_types_failed"
  | "room_types_incomplete"
  | "rates_failed"
  | "sales_not_opened"
  | "send_failed"
  | "step_timed_out"
  /** vayada support switched the hotel's channel manager off again (the pilot's rollback). */
  | "revoked";

export type SelfServeCount = Readonly<{ done: number; total: number }>;
export type SelfServeSetupProgress = Readonly<{
  roomTypes?: SelfServeCount;
  rates?: SelfServeCount;
  nights?: SelfServeCount;
}>;

export type SelfServeSetup = Readonly<{
  propertyId: string;
  step: SelfServeSetupStep;
  status: "running" | "stopped" | "done";
  failureCode: SelfServeSetupFailure | null;
  attempt: number;
  stepStartedAt: string;
  salesOpenedAt: string | null;
  createdAt: string;
  updatedAt: string;
  /** The set-up's last counts (stored; reading the status checks nothing). */
  progress: SelfServeSetupProgress;
}>;

/** GET …/self-serve/setup: `setup` is null before Start. */
export type SelfServeSetupResponse = Readonly<{ setup: SelfServeSetup | null }>;

/** 409 codes of Start (`POST …/self-serve/start`). */
export type SelfServeStartRefusal =
  | "not_ready"
  | "setup_exists"
  | "channex_binding_exists"
  | "channex_historical_binding_required"
  | "command_refused";

/** 409 codes of Retry (`POST …/self-serve/setup/retry`). */
export type SelfServeRetryRefusal =
  | "setup_missing"
  | "not_stopped"
  /** vayada support switched it off (the pilot's rollback): Retry can't start it again. */
  | "revoked"
  | "command_refused";

// ---------------------------------------------------------------------------------------------
// Screens 3–6 (parts 3 and 4): one channel at a time, Booking.com or Airbnb.
// Routes under /properties/:propertyId/channel-manager/self-serve/channels; `:ota` is a
// ChannelManagerOta ("booking_com" | "airbnb").
// ---------------------------------------------------------------------------------------------

/**
 * Where a channel stands. A channel exists in Channex from `matching` on and sells nothing there until `live`:
 * it's switched off, and from go live on it's switched on with "no sales" until the full send is in. `paused`
 * stays switched on with "no sales" on the channel and every mapping (bookings already made keep arriving).
 * A live channel whose changes are checked again leaves `live` until they are live too, and keeps
 * selling meanwhile: `SelfServeChannel.selling` says whether it sells, the phase doesn't.
 *
 * - `not_connected`: nothing yet (screen 3).
 * - `connecting`: Booking.com's channel is being created, or Airbnb's sign-in hasn't come back yet.
 * - `matching`: connected, switched off; the rooms aren't all matched yet (screen 4).
 * - `checking`: the go-live check runs, or a step of it failed (`problem`, only a channel that never went
 *   live). A check that finished with blockers goes back to where the channel stood: `matching`, `live` or
 *   `paused`; so does a failed one of a channel that was live.
 * - `ready_to_go_live`: the last check passed and no match or markup changed since (screen 5, button
 *   enabled). Saving matches or markup goes back to `matching`, `live` or `paused`.
 * - `going_live`: the channel is switched on with "no sales", its bookings imported, the prices checked, and
 *   then "no sales" is taken off (on a channel that sells: its new mappings go out).
 * - `live`: selling, nothing running (screen 6).
 * - `pausing`: "no sales" is being put on the channel; it still sells until Channex shows it (screen 6).
 * - `paused`: "no sales" after it was live (screen 6; going live again goes through screen 5).
 */
export type SelfServeChannelPhase =
  | "not_connected"
  | "connecting"
  | "matching"
  | "checking"
  | "ready_to_go_live"
  | "going_live"
  | "live"
  | "pausing"
  | "paused";

/** A step that stopped. The screen words each one; `POST …/channels/:ota/retry` runs it again. */
export type SelfServeChannelProblem =
  | "channel_create_failed"
  | "listings_read_failed"
  | "matches_write_failed"
  | "bookings_import_failed"
  | "availability_check_failed"
  /** The prices couldn't be worked out or read, for a reason that publishing them doesn't fix. */
  | "prices_check_failed"
  | "send_failed"
  | "activation_failed"
  | "pause_failed"
  | "step_timed_out";

export type SelfServeChannel = Readonly<{
  ota: ChannelManagerOta;
  phase: SelfServeChannelPhase;
  /** Booking.com's hotel ID; null for Airbnb and before connecting. */
  otaPropertyId: string | null;
  /** The hotel's name on Booking.com, or the Airbnb account's name, as the channel returned it. */
  otaPropertyName: string | null;
  /** Booking.com rooms or Airbnb listings: on the channel, matched to a vayada room, marked "Don't sell". */
  rooms: Readonly<{ onChannel: number; matched: number; notSold: number }>;
  /** The channel's one markup over vayada's published price, in percent ("0", "15", "12.5"). */
  markupPercent: string;
  /** Saved matches that differ from what the live channel uses; they apply at the next go live. */
  changesPending: boolean;
  problem: SelfServeChannelProblem | null;
  /**
   * Channex sells on the channel, as Channex last confirmed it: switched on, without "no sales". In any phase:
   * true while a live channel's changes are checked and go live, and until a pause is confirmed. The owner can
   * pause it whenever this is true.
   */
  selling: boolean;
  /**
   * Whether the owner can pause now (screen 6's Pause): the channel sells, or a go live has sent its mappings
   * without "no sales", so Booking.com may sell whatever Channex answered (`selling` turns true only once Channex
   * shows them). The API always sends it; absent only in answers from before it, where it reads as `selling`.
   */
  pausable?: boolean;
  /** When the channel was last switched on. Kept after a pause; going live with changes on a channel that
   * already sells doesn't move it. */
  liveSince: string | null;
  /** When this connection was started; null while `not_connected`. It stays the same until the connection is
   * removed, so it tells one connection of a channel from the next. */
  connectedAt: string | null;
  /** Why this channel can't be connected right now, whatever the owner does; null when it can. Only while
   * `not_connected`: the card shows it instead of the connect button. */
  connectRefusal: SelfServeConnectClosed | null;
  /** Why the last connect was taken back. Only while `not_connected`; null after a removal, or when nothing
   * was tried yet. */
  connectFailed: SelfServeConnectFailure | null;
  /** Moves on every change of phase, problem, matches or markup, and when the channel goes back to
   * `not_connected`: the screens keep the newest answer. */
  updatedAt: string;
}>;

/** Airbnb is switched off for every hotel (VAY-2657): signing in with an account that another hotel of ours
 * uses might add this hotel to that one's live channel. Until that's tested, no sign-in starts. */
export type SelfServeConnectClosed = "airbnb_not_available_yet";

/** A connect that ended without a channel. The first three are also `SelfServeConnectRefusal`s. */
export type SelfServeConnectFailure =
  | "hotel_id_in_use"
  | "channel_not_ours"
  | "channex_refused"
  /** Every Airbnb sign-in ran out (2 hours) without coming back. */
  | "sign_in_expired";

/** The 202 answer of connect, Airbnb's complete, go live, pause and retry. */
export type SelfServeChannelResponse = Readonly<{ channel: SelfServeChannel }>;

/** GET …/channels: always both channels, `not_connected` when nothing was done yet. */
export type SelfServeChannelsResponse = Readonly<{
  owner: boolean;
  channels: readonly SelfServeChannel[];
}>;

// Screen 3: connect -------------------------------------------------------------------------------

/** POST …/channels/booking_com/check, body `{ hotelId }`: reads Booking.com through Channex, changes nothing. */
export type SelfServeBookingComCheckResponse = Readonly<{
  hotelId: string;
  /** null when the channel doesn't give one (Booking.com doesn't): show the hotel ID. */
  hotelName: string | null;
  /** The first rooms' names on the channel (at most 5), so the owner sees it's the right hotel. */
  roomNames: readonly string[];
  rooms: number;
  rates: number;
}>;

/** 409 codes of the Booking.com check and connect. */
export type SelfServeConnectRefusal =
  /** Not a Booking.com hotel ID (digits only). */
  | "hotel_id_invalid"
  /** Booking.com doesn't let Channex read this hotel. It gives no reason: the hotel ID is wrong, or the hotel
   * hasn't chosen Channex as its connectivity provider yet. The screen names both. (A hotel connected to
   * Channex elsewhere passes: that one is `hotel_id_in_use`.) */
  | "provider_not_selected"
  /** The hotel ID is already connected to another Channex hotel, maybe in someone else's Channex account. */
  | "hotel_id_in_use"
  /** The hotel has a channel in Channex that self-serve didn't make. It's never taken over or removed: only
   * vayada support can sort it out. */
  | "channel_not_ours"
  /** Channex answered, and refused to create the channel for another reason. Nothing was created. */
  | "channex_refused"
  /** The hotel has no rooms on the channel, so there's nothing to match. */
  | "no_rooms"
  /** This channel is already connected here. */
  | "channel_exists"
  /** The set-up (screen 2) hasn't finished. */
  | "setup_not_ready";

/** POST …/channels/airbnb/sign-in: Airbnb's sign-in link (it works for 2 hours) and where it comes back. */
export type SelfServeAirbnbSignInResponse = Readonly<{
  url: string;
  expiresAt: string;
  /** Airbnb returns to pms-web /channel-manager/airbnb-return/:attemptId (that tab), which calls
   * complete and then shows the Channel manager page. The first tab polls GET …/channels meanwhile. */
  attemptId: string;
}>;

/**
 * 409 codes of POST …/channels/airbnb/sign-in/:attemptId/complete. An attempt belongs to the hotel that
 * started it: an unknown attempt, or one started for another hotel, answers 404
 * `SelfServeAirbnbSignInNotFound`. Completing the same attempt again after it succeeded answers 202 with the
 * channel (a reload of the return page is harmless).
 */
export type SelfServeAirbnbSignInRefusal =
  | "sign_in_failed"
  | "sign_in_expired"
  | "no_listings"
  /** This Airbnb account is already connected for another hotel: Channex allows one connection per account. */
  | "account_in_use"
  | "channel_exists"
  /** The hotel has an Airbnb channel in Channex that self-serve didn't make. */
  | "channel_not_ours"
  | "setup_not_ready"
  /** Starting and completing a sign-in; `SelfServeChannel.connectRefusal` says it before. */
  | SelfServeConnectClosed;

/**
 * Body of the Airbnb complete: the `token` from the return address. Only a finished sign-in has it, so a
 * cancelled one answers `sign_in_failed` (also when an earlier sign-in left its channel behind).
 */
export type SelfServeAirbnbComplete = Readonly<{ token: string | null }>;

/** 404 code of the Airbnb complete: no such attempt for this hotel. */
export type SelfServeAirbnbSignInNotFound = "sign_in_not_found";

// Screen 4: match -------------------------------------------------------------------------------

/** A Booking.com room or an Airbnb listing, with its rates (an Airbnb listing has one). */
export type SelfServeChannelRoom = Readonly<{
  externalRoomId: string;
  name: string;
  /** The most guests the channel sells it for; null when the channel doesn't say. */
  maxGuests: number | null;
  rates: readonly Readonly<{
    externalRateId: string;
    name: string;
    says: SelfServeRateSays;
    /** VAY-2712: Booking.com derives the rate from another of its rates, so it follows that rate's prices. GET
     * matching always sends it; false for Airbnb. */
    readonly?: boolean;
    /** VAY-2712: Channex keeps the rate mapped with "no sales", so Booking.com doesn't sell it: it was mapped by an
     * earlier send and the saved matches place it on no offer (the next send keeps it closed). GET matching always
     * sends it; false for Airbnb. */
    closedOnChannel?: boolean;
  }>[];
}>;

/**
 * What a channel rate states, from the channel's own fields or else the rate's name, as the API read it.
 * null: it states nothing. "unclear": it states something the API can't read, or states two things, so the
 * rate isn't sold rather than sold at a guess.
 */
export type SelfServeRateSays = Readonly<{
  meal: SelfServeOfferNameKey["meal"] | "unclear" | null;
  /** False when the name has words the API doesn't know. They may name a meal, or one more, also where
   * `meal` is null ("Petit déjeuner inclus"), so the owner confirms. */
  mealSure: boolean;
  cancellation: NonNullable<SelfServeOfferNameKey["cancellation"]> | "unclear" | null;
}>;

/**
 * How the PMS words an offer, the same as Rooms & Rates: `pricingOfferNameKeys` in @vayada/domain-booking
 * (its `PricingOfferNameKey`). Copied here so this package keeps no dependencies; the shapes must stay equal.
 */
export type SelfServeOfferNameKey = Readonly<{
  meal: "room_only" | "breakfast" | "half_board" | "full_board" | "all_inclusive";
  cancellation: "free" | "non_refundable" | "partial_refund" | null;
  days: number | null;
  /** 2, 3, … for a later offer of the same room with the same name; null for the first. */
  number: number | null;
}>;

/**
 * A vayada room type the channel can sell, with all of its published offers in the room's order (the only
 * prices a rate maps to). At least one has a rate in Channex.
 */
export type SelfServeVayadaRoom = Readonly<{
  roomTypeId: string;
  name: string;
  maxGuests: number | null;
  offers: readonly Readonly<{
    /** The published offer's target id (ChannelManagerRoom.targetId); null while Channex has no rate for
     * it, so a channel rate that belongs to it can't be sold yet. */
    offerId: string | null;
    /** English, for logs and support; the screens word `nameKey`. */
    name: string;
    nameKey: SelfServeOfferNameKey;
    mealPlan: string | null;
    maxGuests: number | null;
  }>[];
}>;

export type SelfServeRoomMatch = Readonly<{
  externalRoomId: string;
  /**
   * The owner has saved a choice for this room (a vayada room or "Don't sell"). False until a save names
   * it; the screen shows an undecided room as "Choose a room".
   */
  decided: boolean;
  /**
   * The vayada room it sells. null with `decided` = "Don't sell this room"; null without = not chosen
   * yet. Before the first save it may hold a suggestion by name (`suggested`).
   */
  roomTypeId: string | null;
  /**
   * Each of the channel room's rates and the published offer it sells at, as `selfServePlaceRates` places
   * them (the owner doesn't pick rates). null = not sold. Empty while `roomTypeId` is null.
   */
  rates: readonly Readonly<{ externalRateId: string; offerId: string | null }>[];
  /**
   * The hotel's offers or the channel's rates changed since the save, so saving again would place this
   * room's rates differently. The matching isn't `complete` until then.
   */
  outdated: boolean;
  /** `roomTypeId` is proposed by name and not yet saved (only while not `decided`). */
  suggested: boolean;
  /** `selfServeGuestWarning(channel room, chosen vayada room)`. */
  guestWarning: boolean;
  guestWarningConfirmed: boolean;
  /** Some of its rates sell at an offer with fewer meals than another, and don't say what they include
   * (`selfServePlaceRates(…).mealAssumed`): the owner confirms they include no more. */
  mealWarning: boolean;
  mealWarningConfirmed: boolean;
}>;

/** GET …/channels/:ota/matching. `matches` has one entry per channel room, in the channel's order. */
export type SelfServeMatching = Readonly<{
  ota: ChannelManagerOta;
  markupPercent: string;
  channelRooms: readonly SelfServeChannelRoom[];
  vayadaRooms: readonly SelfServeVayadaRoom[];
  matches: readonly SelfServeRoomMatch[];
  /** Every channel room is decided: matched (with at least one rate placed, none `outdated`) or marked
   * "Don't sell", and every guest and meal warning is confirmed. Continue is enabled. */
  complete: boolean;
  /** When the channel's rooms were last read from Booking.com or Airbnb. The update sends it back. */
  roomsReadAt: string;
}>;

/**
 * PUT …/channels/:ota/matching: always the whole set (Channex replaces a channel's mappings as a whole).
 * Saved matches go to Channex only when the go-live check starts (the channel is still off then);
 * on a live channel they wait for the next go live (`changesPending`).
 */
export type SelfServeMatchingUpdate = Readonly<{
  markupPercent: string;
  /** `SelfServeMatching.roomsReadAt` as the screen read it: the channel's rooms were read again since
   * when it differs (`channel_rooms_changed`). */
  roomsReadAt: string;
  rooms: readonly Readonly<{
    externalRoomId: string;
    roomTypeId: string | null;
    /** Required when the room has a guest warning: both guest counts, as the owner saw and confirmed them. */
    confirmGuests?: Readonly<{ channel: number; room: number }>;
    /** Required when the room has a meal warning: each rate it's about, with the offer it sells at and that
     * offer's meals, as the owner saw and confirmed them. */
    confirmMeals?: readonly Readonly<{
      externalRateId: string;
      offerId: string;
      meal: SelfServeOfferNameKey["meal"];
    }>[];
  }>[];
}>;

/** 409 codes of the matching update. */
export type SelfServeMatchingRefusal =
  /** The channel isn't connected yet (also GET …/matching's 409). */
  | "not_connected"
  /** A channel room is missing from the set, or the set names a room the channel doesn't have. */
  | "matches_incomplete"
  /** No published offer of the chosen room fits any of the channel room's rates. */
  | "no_rate_placed"
  /** The chosen room isn't an active room type with published prices. */
  | "room_not_sellable"
  | "guest_warning_unconfirmed"
  /** A rate that doesn't say what meals it includes needs the owner's word that it includes no more, for
   * the offer it sells at now (also when the hotel's offers changed since the owner confirmed). */
  | "meals_unconfirmed"
  /** Not a number from 0 to 100 with at most two decimals. */
  | "markup_invalid"
  /** The channel's rooms changed on Booking.com or Airbnb since they were read: read matching again. */
  | "channel_rooms_changed"
  /** A go-live check or go live runs right now. */
  | "channel_busy";

/**
 * 409 codes of POST …/channels/:ota/matching/refresh: reads the channel's rooms and rates again and answers the
 * new `SelfServeMatching` (200). `roomsReadAt` moves every time, so a save made on the older answer is
 * `channel_rooms_changed`. When the channel can't be read (503 `channex_unavailable`), nothing changes. A
 * passed check no longer holds afterwards, as after a save.
 */
export type SelfServeRoomsRefreshRefusal = "not_connected" | "channel_busy";

/**
 * The 409 body of the matching update. The codes about rooms (`matches_incomplete`, `no_rate_placed`,
 * `room_not_sellable`, `guest_warning_unconfirmed`, `meals_unconfirmed`) name the channel rooms they refuse, so the screen can mark
 * those rows.
 */
export type SelfServeMatchingRefusalBody = Readonly<{
  code: SelfServeMatchingRefusal;
  externalRoomIds?: readonly string[];
}>;

/**
 * Whether a match needs the owner's guest-count confirmation: the channel sells the room for more guests
 * than the chosen vayada room takes. A count either side doesn't give can't be compared, so it never warns;
 * "Don't sell" (no vayada room) never warns. The API and the screens use this one rule.
 */
export function selfServeGuestWarning(
  channelRoom: Readonly<{ maxGuests: number | null }>,
  vayadaRoom: Readonly<{ maxGuests: number | null }> | null,
): boolean {
  return (
    vayadaRoom !== null &&
    channelRoom.maxGuests !== null &&
    vayadaRoom.maxGuests !== null &&
    channelRoom.maxGuests > vayadaRoom.maxGuests
  );
}

/** From the fewest meals to the most. */
const SELF_SERVE_MEALS: readonly SelfServeOfferNameKey["meal"][] = [
  "room_only",
  "breakfast",
  "half_board",
  "full_board",
  "all_inclusive",
];
type SelfServeOffer = SelfServeVayadaRoom["offers"][number];
const mealRank = (offer: SelfServeOffer) => SELF_SERVE_MEALS.indexOf(offer.nameKey.meal);
const onlyOffer = (says: SelfServeRateSays, offer: SelfServeOffer) => {
  const stated =
    says.meal === "unclear"
      ? SELF_SERVE_MEALS.length - 1
      : says.meal === null
        ? 0
        : SELF_SERVE_MEALS.indexOf(says.meal);
  return stated > mealRank(offer) ? null : offer;
};

/** The cancellation terms an offer may have for a rate that states these, best first. A refundable rate
 * never goes to a non-refundable offer (the cheaper price), and a non-refundable rate goes nowhere else. */
const FITTING_TERMS = {
  free: ["free", "partial_refund"],
  partial_refund: ["partial_refund", "free"],
  non_refundable: ["non_refundable"],
} as const;

/**
 * Where each rate of a channel room sells when it's matched to this vayada room. The API saves this, and
 * screen 4 shows it before the save.
 * - A room with one published offer sells every rate at it, except one that states more meals than it has
 *   (or meals that can't be read): that would give them away.
 * - Otherwise the rate needs an offer with the meals and the cancellation terms it states. One that states
 *   no terms takes the offer that refunds most, and a non-refundable one only where the room has no other.
 * - One that states no meals takes the fitting offer with the fewest.
 * - `mealAssumed`: the owner has to confirm that the rate includes no more meals than the offer, because it
 *   states none and another offer of the room has more, or because its name isn't fully known (except at
 *   an all-inclusive offer: there is no more).
 * - Several offers left alike: the first, in the room's order.
 * `offer` is null when none fits. An offer without an `offerId` isn't in Channex yet: not sold either.
 */
export function selfServePlaceRates(
  channelRoom: Pick<SelfServeChannelRoom, "rates">,
  vayadaRoom: Pick<SelfServeVayadaRoom, "offers">,
): { externalRateId: string; offer: SelfServeOffer | null; mealAssumed: boolean }[] {
  const { offers } = vayadaRoom;
  return channelRoom.rates.map(({ externalRateId, says }) => {
    const offer = offers.length === 1 ? onlyOffer(says, offers[0]!) : fittingOffer(says, offers);
    return {
      externalRateId,
      offer,
      mealAssumed:
        offer !== null &&
        offer.offerId !== null &&
        offer.nameKey.meal !== "all_inclusive" &&
        (!says.mealSure ||
          (says.meal === null && offers.some((other) => mealRank(other) > mealRank(offer)))),
    };
  });
}

function fittingOffer(
  says: SelfServeRateSays,
  offers: readonly SelfServeOffer[],
): SelfServeOffer | null {
  if (says.meal === "unclear" || says.cancellation === "unclear") return null;
  const allFixed = offers.every((offer) => offer.nameKey.cancellation === "non_refundable");
  const terms: readonly SelfServeOfferNameKey["cancellation"][] = says.cancellation
    ? FITTING_TERMS[says.cancellation]
    : allFixed
      ? ["non_refundable"]
      : ["free", "partial_refund", null];
  for (const cancellation of terms) {
    const fitting = offers.filter(
      (offer) =>
        offer.nameKey.cancellation === cancellation &&
        (says.meal === null || offer.nameKey.meal === says.meal),
    );
    if (fitting.length)
      return fitting.reduce((best, offer) => (mealRank(offer) < mealRank(best) ? offer : best));
  }
  return null;
}

// Screen 5: check and go live -------------------------------------------------------------------

/** Why going live is blocked. */
export type SelfServeGoLiveBlocker =
  | "matches_incomplete"
  /** An upcoming booking from the channel couldn't be placed in a room. */
  | "booking_not_placed"
  /** Channex doesn't hold the PMS's free rooms for every night of the next 12 months. */
  | "availability_mismatch"
  | "prices_not_published"
  /** A matched offer changed since its rate was made (its meals, guests or currency), so Channex would keep
   * selling it at the old price. */
  | "offer_changed"
  /** A price that would go out is below what Booking.com accepts (about 5 EUR). */
  | "price_below_minimum"
  | "check_failed"
  /** The owner paused the channel before the check finished. */
  | "check_stopped";

/** Why an upcoming channel booking couldn't be placed (the alert codes the Channel manager already words). */
export type SelfServeBookingNotPlaced = Readonly<{
  /** The Channel manager problem card for it (GET …/channex/alerts), when one was raised. */
  alertId: string | null;
  /** The channel's booking reference. */
  reference: string;
  checkIn: string;
  checkOut: string;
  reason: "operational_inventory_unavailable" | "room_not_matched" | "booking_not_imported";
}>;

/**
 * POST …/channels/:ota/go-live-check starts it (202); GET …/channels/:ota/go-live-check reads the last
 * one; the screen polls it while `running`. Before the
 * first go live it writes the matches to Channex (channel still off), imports the channel's upcoming
 * bookings and reads back 12 months of free rooms. While the channel sells, its bookings already arrive,
 * so `bookings.status` is `skipped`. A paused channel imports them like the first go live: bookings made
 * on the channel while it was off may not have reached the PMS. A new check tries the bookings again
 * that the last one couldn't place.
 *
 * When a step fails, the check reads `done` with the blocker `check_failed`; steps it never reached stay
 * `pending`. A channel that never went live stays `checking` with its `problem`, and Retry runs every step of the
 * same `checkId` again, so prices or matches that changed meanwhile are seen. One that was live goes back to `live`
 * or `paused`, and is checked again from there.
 * A pause during the check ends it: `done` with the blocker `check_stopped`.
 */
export type SelfServeGoLiveCheck = Readonly<{
  checkId: string;
  status: "running" | "done";
  startedAt: string;
  finishedAt: string | null;
  bookings: Readonly<{
    status: "pending" | "ok" | "blocked" | "skipped";
    imported: number;
    notPlaced: readonly SelfServeBookingNotPlaced[];
  }>;
  availability: Readonly<{
    status: "pending" | "ok" | "mismatch";
    /** Nights read back so far, of the 12 months checked. */
    nights: SelfServeCount;
    /** The last night checked. */
    through: string | null;
    mismatchedNights: number;
  }>;
  rooms: Readonly<{ onChannel: number; matched: number; notSold: number }>;
  /** One night's price as it will go out: the published price and the channel's markup. */
  priceExample: Readonly<{
    roomTypeName: string;
    date: string;
    /** The guests the price is for: 2 adults, or the room's most when that's fewer. */
    adults: number;
    currency: string;
    price: string;
    channelPrice: string;
    /** False when the markup doesn't come out even: Channex adds it, and doesn't say how it rounds, so the last
     * digit may differ. The screen says "about". It says nothing about `channelCurrency`. */
    channelPriceExact: boolean;
    /** The currency the hotel trades in on the channel; null when Channex doesn't say. When it isn't
     * `currency`, Channex converts `channelPrice` on its way out, and guests see the converted one. */
    channelCurrency: string | null;
    markupPercent: string;
  }> | null;
  /** With `price_below_minimum`: the lowest price that would go out, markup included. */
  priceBelowMinimum: SelfServeLowestPrice | null;
  /** The lowest price that would go out, when there was no exchange rate to compare it with Booking.com's
   * minimum. It doesn't block going live: the screen asks the owner to check it. Null when it was compared. */
  lowestPriceUnchecked: SelfServeLowestPrice | null;
  /** With `prices_not_published`: the vayada rooms with a matched offer that has no price to send. Empty when
   * the hotel has no published prices at all. */
  roomsWithoutPrice: readonly string[];
  /** With `offer_changed`: the vayada rooms with a matched offer that changed. */
  roomsWithChangedOffer: readonly string[];
  canGoLive: boolean;
  blockers: readonly SelfServeGoLiveBlocker[];
}>;

/** One night's price as it would go out, in the hotel's pricing currency, the markup included. */
export type SelfServeLowestPrice = Readonly<{
  roomTypeName: string;
  date: string;
  adults: number;
  price: string;
  currency: string;
}>;

/** 409 codes of POST …/channels/:ota/go-live-check. */
export type SelfServeGoLiveCheckRefusal =
  | "not_connected"
  | "matches_incomplete"
  /** Every room on the channel is on "Don't sell": there is nothing to go live with. */
  | "nothing_to_sell"
  | "channel_busy";

/** GET …/channels/:ota/go-live-check: `check` is null before the first one. */
export type SelfServeGoLiveCheckResponse = Readonly<{ check: SelfServeGoLiveCheck | null }>;

/** POST …/channels/:ota/go-live, body `{ checkId, confirmReplace: true }` (202). 409 codes: */
export type SelfServeGoLiveRefusal =
  | "confirmation_required"
  /** No finished check, or the check found blockers. */
  | "check_required"
  /** Matches, prices or rooms changed since the check: run it again. The refusal also takes the phase
   * back from `ready_to_go_live` (to `matching`, `live` or `paused`); read the channels again. */
  | "check_outdated"
  | "channel_busy";

// Removing a connection before the first go live -------------------------------------------------

/**
 * Body of POST …/channels/:ota/remove (200 with the channel `not_connected` again): what the owner confirmed,
 * the channel, its Booking.com hotel ID (null for Airbnb) and its `connectedAt`, so a confirmation left open in
 * another tab never removes a newer connection. For a wrong hotel or account, only while the
 * channel never went live. It deletes the switched-off channel that self-serve created in Channex, and the
 * matches; the one thing self-serve ever deletes there.
 */
export type SelfServeRemove = Readonly<{
  ota: ChannelManagerOta;
  otaPropertyId: string | null;
  connectedAt: string;
}>;

/** 409 codes of the remove. 503 `channex_unavailable`: it's not removed, try again. */
export type SelfServeRemoveRefusal =
  | "not_connected"
  /** What was confirmed isn't what is connected now: read the channels again and ask again. */
  | "confirmation_required"
  /** It has been live: pause it instead. */
  | "was_live"
  /** Someone made this channel in Channex by hand, or changed it there: vayada support looks at it. */
  | "contact_support"
  /** A check, or another step of this channel, runs right now. */
  | "channel_busy";

// Screen 6: live and pause ----------------------------------------------------------------------

/** 409 codes of POST …/channels/:ota/pause (202 with the phase `pausing`; puts "no sales" on the channel and
 * every mapping in Channex, nothing is deleted). Allowed whenever the channel is `selling` (else `not_live`), also
 * while a check runs, which it ends, and when a go live or a pause stopped with a `problem`; also once a go live
 * sent its mappings without "no sales", whatever Channex answered (Booking.com may sell from then on); a go live of a
 * channel that sells is overtaken. `channel_busy` only while a pause runs. There is no Resume: a paused channel
 * goes live again through the screen 5 check. */
export type SelfServePauseRefusal = "not_live" | "channel_busy";

/** 409 codes of POST …/channels/:ota/retry (202; runs the stopped step again). A go live whose check no longer
 * holds (prices, matches or rates changed since) goes back to `matching`, `live` or `paused` instead, to be
 * checked again; not once its mappings without "no sales" went out. */
export type SelfServeChannelRetryRefusal = "nothing_to_retry" | "channel_busy";

/** Codes every self-serve route can answer with, besides its own. Until parts 3 and 4 are live the
 * channel routes, and each step until it's built, answer 404 `self_serve_unavailable`: treat any 404 as
 * "not available", like the ready check's. */
export type SelfServeRouteError =
  /** 400 */
  | "invalid_property"
  | "invalid_body"
  /** 404: self-serve is switched off in this environment. */
  | "self_serve_unavailable"
  /** 409: the hotel isn't in the pilot. */
  | "not_in_pilot"
  /** 503: Channex couldn't be reached just now; nothing changed. */
  | "channex_unavailable";
