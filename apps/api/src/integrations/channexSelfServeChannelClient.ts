/**
 * VAY-2657 (self-serve part 3): the Channex channel calls the API makes itself, one method per call, with
 * the key the set-up already reads Channex with. No prices, availability or rules go out here: the worker
 * keeps every one of those writes.
 *
 * Every failure is a `ChannexChannelError` with one of three kinds, so a caller never guesses:
 * - `unavailable`: Channex couldn't be read, or turned the call away before taking it. Nothing changed.
 * - `refused`: Channex took the call and said no to what it asks (4xx). Nothing changed.
 * - `unknown`: a write left and no clear answer came back (timeout, 5xx, an unreadable answer). It may have
 *   been taken: read Channex again before reporting a failure or sending it again.
 * Errors carry the call's name and HTTP status only, never the key, a body or a setting.
 *
 * `test_connection` and `mapping_details` are POSTs that only read, and `connection_link` creates nothing
 * until the owner signs in on Airbnb (docs.channex.io, Channel API and Airbnb).
 */
import type { ChannelManagerOta } from "@vayada/domain-pms-channex";

import type { SelfServeStoredChannelRoom } from "../domains/channexSelfServeChannels.js";
import type {
  BookingComMapping,
  BookingComRateDetails,
  ChannexDerivedOption,
} from "./channexBookingComMappings.js";

const ADAPTER = { booking_com: "BookingCom" } as const;
/** The rules we set on a channel: the markup, and no sales before it's live or while it's paused. */
const OUR_RULES: ReadonlySet<string> = new Set(["rate", "stop_sell"]);
const PAGE_SIZE = 100;
const PAGE_LIMIT = 5;
/** Channex reads a hotel's bookings from Booking.com while we wait. */
const BOOKINGS_TIMEOUT_MS = 120_000;

export class ChannexChannelError extends Error {
  constructor(
    readonly kind: "unavailable" | "refused" | "unknown",
    readonly call: string,
    readonly status: number | null = null,
    /** Channex refused a create because a channel for this hotel ID exists already, in any Channex account. */
    readonly inUse = false,
    /** Channex's own word for a refusal ("validation_error"), never its text, which may quote a setting. */
    readonly code: string | null = null,
  ) {
    super(`channex_${call}_${kind}${status === null ? "" : `_${status}`}`);
    this.name = "ChannexChannelError";
  }
}

/** An Airbnb listing has one price, and neither a name nor a meal for it. A neutral name, because rates are
 * placed by what their name says: the listing's title ("Villa with breakfast terrace") is the room's. */
const AIRBNB_RATE_NAME = "Airbnb price";

/** A hotel's channel as Channex has it. */
export type ChannexChannel = Readonly<{
  id: string;
  ota: ChannelManagerOta;
  /** Booking.com's hotel ID; null for Airbnb. */
  otaPropertyId: string | null;
  active: boolean;
  /** It serves other Channex properties too (one Airbnb account, several hotels). */
  shared: boolean;
  /** Ours carry our own id in it (`selfServeChannelTitle`). */
  title: string;
}>;

/** One channel with what it sends: everything go live and pause compare or change. */
export type ChannexChannelDetails = ChannexChannel &
  Readonly<{
    /** The currency the hotel trades in on the channel; Channex converts our prices to it. */
    currency: string | null;
    /** The connection settings as Channex has them. An update replaces them as a whole. */
    settings: Readonly<Record<string, unknown>>;
    ratePlans: unknown;
    /** When Channex will delete the channel for being switched off; null when it won't. */
    removalDate: string | null;
  }>;

export type ChannexSelfServeChannelClient = ReturnType<typeof createChannexSelfServeChannelClient>;

export function createChannexSelfServeChannelClient(config: {
  apiBaseUrl: string;
  apiKey: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}) {
  const request = config.fetch ?? fetch;

  const send = async (
    call: string,
    method: "GET" | "POST" | "PUT" | "DELETE",
    path: string,
    options: { body?: unknown; writes?: boolean; timeoutMs?: number } = {},
  ): Promise<Record<string, unknown>> => {
    const lost = options.writes ? "unknown" : "unavailable";
    let response: Response;
    try {
      response = await request(new URL(path, config.apiBaseUrl), {
        method,
        redirect: "error",
        signal: AbortSignal.timeout(options.timeoutMs ?? config.timeoutMs ?? 15_000),
        headers: {
          "user-api-key": config.apiKey,
          accept: "application/json",
          ...(options.body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
      });
    } catch {
      throw new ChannexChannelError(lost, call);
    }
    if (!response.ok) {
      // 401, 403 and 429: turned away before it was taken (our key, or the rate limit), which says nothing
      // about the hotel. 408 and 5xx: a write may have been taken.
      const kind = [401, 403, 429].includes(response.status)
        ? "unavailable"
        : response.status === 408 || response.status >= 500
          ? lost
          : options.writes
            ? "refused"
            : "unavailable";
      // Channex's one answer that says something about the hotel itself, checked on staging 2026-12-13.
      const answer = kind === "refused" ? await response.json().catch(() => null) : null;
      const inUse =
        response.status === 422 &&
        JSON.stringify(answer).includes("channel with the same settings already exists");
      const code = record(record(answer).errors).code;
      throw new ChannexChannelError(
        kind,
        call,
        response.status,
        inUse,
        typeof code === "string" && /^[a-z][a-z_]{0,63}$/.test(code) ? code : null,
      );
    }
    try {
      return record(await response.json());
    } catch {
      throw new ChannexChannelError(lost, call, response.status);
    }
  };

  const bookingCom = (hotelId: string) => ({
    channel: ADAPTER.booking_com,
    settings: { hotel_id: hotelId },
  });

  return {
    /** The Channex group of the hotel's property: a new channel needs one. */
    async propertyGroup(externalPropertyId: string): Promise<string> {
      const body = await send(
        "property_read",
        "GET",
        `/api/v1/properties/${encodeURIComponent(externalPropertyId)}`,
      );
      const groups = record(record(record(body.data).relationships).groups).data;
      const id = Array.isArray(groups) ? record(groups[0]).id : undefined;
      if (typeof id !== "string" || !id)
        throw new ChannexChannelError("unavailable", "property_read");
      return id;
    },

    /** The hotel's Booking.com and Airbnb channels. Every page is read, and a channel that doesn't say
     * which hotels it's for fails the read, so "none" always means none. */
    async channels(externalPropertyId: string): Promise<ChannexChannel[]> {
      const found: ChannexChannel[] = [];
      let seen = 0;
      for (let page = 1; page <= PAGE_LIMIT; page++) {
        const query = new URLSearchParams({
          "filter[property_id]": externalPropertyId,
          "pagination[page]": String(page),
          "pagination[limit]": String(PAGE_SIZE),
        });
        const body = await send("channels_read", "GET", `/api/v1/channels?${query}`);
        if (!Array.isArray(body.data))
          throw new ChannexChannelError("unavailable", "channels_read");
        for (const item of body.data.map(record)) {
          const attributes = record(item.attributes);
          if (typeof item.id !== "string" || !Array.isArray(attributes.properties))
            throw new ChannexChannelError("unavailable", "channels_read");
          const ota = otaOf(attributes.channel);
          if (!ota || !attributes.properties.includes(externalPropertyId)) continue;
          found.push({
            id: item.id,
            ota,
            otaPropertyId:
              ota === "booking_com" ? code(record(attributes.settings).hotel_id) : null,
            active: attributes.is_active === true,
            shared: attributes.properties.length > 1,
            title: typeof attributes.title === "string" ? attributes.title : "",
          });
        }
        seen += body.data.length;
        const total = record(body.meta).total;
        if (typeof total === "number" ? seen >= total : body.data.length < PAGE_SIZE) return found;
        if (!body.data.length) break;
      }
      throw new ChannexChannelError("unavailable", "channels_read");
    },

    /** Whether Booking.com lets Channex read this hotel. False gives no reason: a wrong hotel ID and a hotel
     * that hasn't chosen Channex as its connectivity provider look the same. True doesn't mean the hotel ID is
     * free: a channel for it in another Channex account doesn't show here (staging, 2026-12-13); only the
     * create says so (`inUse`). */
    async testBookingCom(hotelId: string): Promise<boolean> {
      const body = await send("test_connection", "POST", "/api/v1/channels/test_connection", {
        body: bookingCom(hotelId),
      });
      const success = record(body.data).success;
      if (typeof success !== "boolean")
        throw new ChannexChannelError("unavailable", "test_connection");
      return success;
    },

    /** The hotel's rooms and rates on Booking.com, which names no meal plan or cancellation terms. A room
     * has no guest count of its own: it's the most any of its rates takes. */
    async bookingComRooms(hotelId: string): Promise<SelfServeStoredChannelRoom[]> {
      const body = await send("mapping_details", "POST", "/api/v1/channels/mapping_details", {
        body: bookingCom(hotelId),
      });
      const rooms = record(body.data).rooms;
      const invalid = () => new ChannexChannelError("unavailable", "mapping_details");
      if (!Array.isArray(rooms)) throw invalid();
      return rooms.map(record).map((room) => {
        const externalRoomId = code(room.id);
        if (!externalRoomId || !Array.isArray(room.rates)) throw invalid();
        return {
          externalRoomId,
          name: title(room.title, externalRoomId),
          maxGuests: guests(
            room.rates
              .map(record)
              .flatMap((rate) => [
                rate.max_persons,
                ...(Array.isArray(rate.occupancies) ? rate.occupancies : []),
              ]),
          ),
          rates: room.rates.map(record).map((rate) => {
            const externalRateId = code(rate.id);
            if (!externalRateId) throw invalid();
            return {
              externalRateId,
              name: title(rate.title, externalRateId),
              mealPlan: null,
              refundable: null,
              readonly: rate.readonly === true,
            };
          }),
        };
      });
    },

    /**
     * Creates the hotel's Booking.com channel, switched off, with no rooms mapped. Channex always creates a
     * channel inactive and allows one per Booking.com hotel ID. Not safe to repeat by itself: read
     * `channels` first, and again after `unknown`.
     */
    async createBookingCom(input: {
      externalPropertyId: string;
      groupId: string;
      hotelId: string;
      title: string;
    }): Promise<string> {
      const body = await send("channel_create", "POST", "/api/v1/channels", {
        writes: true,
        body: {
          channel: {
            ...bookingCom(input.hotelId),
            title: input.title,
            group_id: input.groupId,
            properties: [input.externalPropertyId],
          },
        },
      });
      const id = record(body.data).id;
      if (typeof id !== "string" || !id) throw new ChannexChannelError("unknown", "channel_create");
      return id;
    },

    /** One channel with its settings and mappings. Null when Channex doesn't have it any more. */
    async channel(channelId: string): Promise<ChannexChannelDetails | null> {
      let body: Record<string, unknown>;
      try {
        body = await send(
          "channel_read",
          "GET",
          `/api/v1/channels/${encodeURIComponent(channelId)}`,
        );
      } catch (error) {
        if (error instanceof ChannexChannelError && error.status === 404) return null;
        throw error;
      }
      const data = record(body.data);
      const attributes = record(data.attributes);
      const ota = otaOf(attributes.channel);
      // An answer without its properties, its state or its mappings can't be compared with anything.
      if (
        data.id !== channelId ||
        !ota ||
        !Array.isArray(attributes.properties) ||
        typeof attributes.is_active !== "boolean" ||
        !Array.isArray(attributes.rate_plans)
      )
        throw new ChannexChannelError("unavailable", "channel_read");
      const settings = record(attributes.settings);
      // An update sends the settings back as a whole: without the hotel ID in them it would wipe it.
      if (ota === "booking_com" && !code(settings.hotel_id))
        throw new ChannexChannelError("unavailable", "channel_read");
      return {
        id: channelId,
        ota,
        otaPropertyId: ota === "booking_com" ? code(settings.hotel_id) : null,
        active: attributes.is_active,
        shared: attributes.properties.length > 1,
        title: typeof attributes.title === "string" ? attributes.title : "",
        currency:
          typeof attributes.currency === "string" && /^[A-Z]{3}$/.test(attributes.currency)
            ? attributes.currency
            : null,
        settings,
        ratePlans: attributes.rate_plans,
        removalDate:
          typeof attributes.expected_removal_date === "string" &&
          /^\d{4}-\d{2}-\d{2}$/.test(attributes.expected_removal_date)
            ? attributes.expected_removal_date
            : null,
      };
    },

    /** The hotel's Booking.com rates with what a mapping needs of them. */
    async bookingComRates(hotelId: string): Promise<BookingComRateDetails[]> {
      const body = await send("mapping_details", "POST", "/api/v1/channels/mapping_details", {
        body: bookingCom(hotelId),
      });
      const details = record(body.data);
      const invalid = () => new ChannexChannelError("unavailable", "mapping_details");
      if (!Array.isArray(details.rooms)) throw invalid();
      return details.rooms.map(record).flatMap((room) => {
        const externalRoomId = code(room.id);
        if (!externalRoomId || !Array.isArray(room.rates)) throw invalid();
        return room.rates.map(record).map((rate) => {
          const externalRateId = code(rate.id);
          const pricingType = rate.pricing ?? details.pricing_type;
          if (!externalRateId || typeof pricingType !== "string" || !pricingType) throw invalid();
          return {
            externalRoomId,
            externalRateId,
            pricingType,
            maxPersons: guests([rate.max_persons]),
            occupancies: (Array.isArray(rate.occupancies) ? rate.occupancies : []).filter(
              (value): value is number => Number.isInteger(value) && value > 0,
            ),
            readonly: rate.readonly === true,
          };
        });
      });
    },

    /** The rate id per guest count of one of our rates: each count has its own. */
    async rateOptions(
      ratePlanId: string,
    ): Promise<{ primaryOccupancy: number; options: { occupancy: number; ratePlanId: string }[] }> {
      const body = await send(
        "rate_read",
        "GET",
        `/api/v1/rate_plans/${encodeURIComponent(ratePlanId)}`,
      );
      const listed = record(record(body.data).attributes).options;
      const options = (Array.isArray(listed) ? listed : []).map(record);
      const primary = options.filter((option) => option.is_primary === true);
      if (
        primary.length !== 1 ||
        options.some(
          (option) => typeof option.id !== "string" || !Number.isInteger(option.occupancy),
        )
      )
        throw new ChannexChannelError("unavailable", "rate_read");
      return {
        primaryOccupancy: primary[0]!.occupancy as number,
        options: options.map((option) => ({
          occupancy: option.occupancy as number,
          ratePlanId: option.id as string,
        })),
      };
    },

    /**
     * Replaces a Booking.com channel's mappings, and its rule for "no sales" and the markup, in one call: Channex
     * applies the channel's rule only when the mappings come with it. Both replace what's there as a whole, so
     * `settings` are the ones just read. While the channel is on, Channex sends everything to the channel again.
     * Safe to repeat. After `unknown`, read the channel.
     */
    async updateBookingCom(
      channel: Pick<ChannexChannelDetails, "id" | "settings">,
      ratePlans: readonly BookingComMapping[],
      derivedOption: ChannexDerivedOption,
    ): Promise<void> {
      // Both replace what the channel has. A rule we never write (a minimum stay on the channel itself) is somebody
      // else's: stop before the call instead of dropping it unseen.
      const rules = Object.entries(record(channel.settings.derived_option));
      if (
        !code(channel.settings.hotel_id) ||
        rules.some(
          ([name, rule]) =>
            !OUR_RULES.has(name) && rule !== null && !(Array.isArray(rule) && rule.length === 0),
        )
      )
        throw new ChannexChannelError(
          "refused",
          "channel_update",
          null,
          false,
          "settings_not_ours",
        );
      await send("channel_update", "PUT", `/api/v1/channels/${encodeURIComponent(channel.id)}`, {
        writes: true,
        body: {
          channel: {
            settings: { ...channel.settings, derived_option: derivedOption },
            rate_plans: ratePlans,
          },
        },
      });
    },

    /**
     * "No sales" on the channel and on every mapping it has, everything else kept as Channex has it: a pause never
     * depends on what Booking.com's rates or ours look like now, nor on rules someone else put there. Each mapping
     * goes back as its rate id and settings. Safe to repeat. After `unknown`, read the channel.
     */
    async stopSalesBookingCom(
      channel: Pick<ChannexChannelDetails, "id" | "settings" | "ratePlans">,
    ): Promise<void> {
      // An update sends the settings back as a whole: without the hotel ID in them it would wipe it.
      if (!code(channel.settings.hotel_id))
        throw new ChannexChannelError(
          "refused",
          "channel_update",
          null,
          false,
          "settings_not_ours",
        );
      const stop = [["set", true]];
      const withStop = (settings: unknown) => ({
        ...record(settings),
        derived_option: { ...record(record(settings).derived_option), stop_sell: stop },
      });
      const plans = (Array.isArray(channel.ratePlans) ? channel.ratePlans : []).map(record);
      await send("channel_update", "PUT", `/api/v1/channels/${encodeURIComponent(channel.id)}`, {
        writes: true,
        body: {
          channel: {
            settings: withStop(channel.settings),
            rate_plans: plans.map((plan) => ({
              rate_plan_id: plan.rate_plan_id,
              settings: withStop(plan.settings),
            })),
          },
        },
      });
    },

    /** What keeps Channex from switching the channel on, as its own codes; empty when nothing does. */
    async readiness(channelId: string): Promise<string[]> {
      const body = await send(
        "channel_readiness",
        "POST",
        `/api/v1/channels/${encodeURIComponent(channelId)}/check_readiness`,
      );
      if (!Array.isArray(body.data))
        throw new ChannexChannelError("unavailable", "channel_readiness");
      return body.data.map((issue) => {
        const reason = record(issue).error_code;
        return typeof reason === "string" && /^[a-zA-Z][a-zA-Z_]{0,63}$/.test(reason)
          ? reason
          : "unknown";
      });
    },

    /** Switches the channel on: Channex sends prices, free rooms and rules, and bookings start to arrive. Safe to
     * repeat: one that's on already stays on. */
    async activate(channelId: string): Promise<void> {
      await send(
        "channel_activate",
        "POST",
        `/api/v1/channels/${encodeURIComponent(channelId)}/activate`,
        { writes: true },
      );
    },

    /**
     * Has Channex fetch the channel's upcoming bookings. For Booking.com it answers once it's done, so a clear
     * answer means that every one of them is in the hotel's booking feed. (For Airbnb it only starts.) Imported
     * bookings come without the guest's contact, taxes and card, and change no free rooms in Channex. Safe to
     * repeat: a booking we have already isn't taken twice.
     */
    async loadFutureReservations(channelId: string): Promise<void> {
      await send(
        "channel_load_bookings",
        "POST",
        `/api/v1/channels/${encodeURIComponent(channelId)}/execute/load_future_reservations`,
        { writes: true, timeoutMs: BOOKINGS_TIMEOUT_MS },
      );
    },

    /** Whether Channex still has this channel, whatever hotel it's on. Only its 404 says it's gone. */
    async channelExists(channelId: string): Promise<boolean> {
      try {
        await send("channel_read", "GET", `/api/v1/channels/${encodeURIComponent(channelId)}`);
        return true;
      } catch (error) {
        if (error instanceof ChannexChannelError && error.status === 404) return false;
        throw error;
      }
    },

    /**
     * Deletes a channel and its mappings for good. Channex refuses one that's switched on. Safe to repeat:
     * one that's already gone counts as deleted.
     */
    async deleteChannel(channelId: string): Promise<void> {
      try {
        await send(
          "channel_delete",
          "DELETE",
          `/api/v1/channels/${encodeURIComponent(channelId)}`,
          {
            writes: true,
          },
        );
      } catch (error) {
        if (!(error instanceof ChannexChannelError && error.status === 404)) throw error;
      }
    },

    /**
     * Airbnb's sign-in page for the owner; it works for two hours. When the owner signs in, Channex creates
     * the hotel's Airbnb channel, switched off, or renews the sign-in of `channelId`.
     */
    async airbnbSignInUrl(input: {
      externalPropertyId: string;
      groupId: string;
      channelId: string | null;
      title: string;
      returnUrl: string;
      token: string;
    }): Promise<string> {
      const body = await send("airbnb_link", "POST", "/api/v1/meta/airbnb/connection_link", {
        body: {
          connection_link: {
            group_id: input.groupId,
            properties: [input.externalPropertyId],
            ...(input.channelId ? { channel_id: input.channelId } : {}),
            redirect_uri: input.returnUrl,
            failure_redirect_uri: input.returnUrl,
            token: input.token,
            title: input.title,
          },
        },
      });
      const url = record(record(body.data).attributes).url;
      if (typeof url !== "string" || !URL.canParse(url) || new URL(url).protocol !== "https:")
        throw new ChannexChannelError("unavailable", "airbnb_link");
      return url;
    },

    /** Every listing of the Airbnb account behind a channel, other hotels' listings included. */
    async airbnbListings(channelId: string): Promise<SelfServeStoredChannelRoom[]> {
      const body = await send(
        "airbnb_listings",
        "GET",
        `/api/v1/channels/${encodeURIComponent(channelId)}/action/listings`,
      );
      const listings = record(
        record(body.data).listing_id_dictionary ?? body.listing_id_dictionary,
      ).values;
      if (!Array.isArray(listings)) throw new ChannexChannelError("unavailable", "airbnb_listings");
      return listings.map(record).map((listing) => {
        const id = code(listing.id);
        if (!id) throw new ChannexChannelError("unavailable", "airbnb_listings");
        return {
          externalRoomId: id,
          name: title(listing.title, id),
          maxGuests: guests(listing.occupancies),
          rates: [{ externalRateId: id, name: AIRBNB_RATE_NAME, mealPlan: null, refundable: null }],
        };
      });
    },
  };
}

function otaOf(value: unknown): ChannelManagerOta | null {
  const alias = typeof value === "string" ? value.toLowerCase().replaceAll(/[^a-z0-9]/g, "") : "";
  return alias === "bookingcom" ? "booking_com" : alias === "airbnb" ? "airbnb" : null;
}

/** A Booking.com code: Channex sends it as a number or as text. */
function code(value: unknown): string | null {
  const text =
    typeof value === "string" ? value.trim() : Number.isSafeInteger(value) ? String(value) : "";
  return text && text.length <= 100 ? text : null;
}

/** The most guests in a list of guest counts; null when it gives none we can use. */
function guests(values: unknown): number | null {
  const most = Math.max(
    0,
    ...(Array.isArray(values) ? values : []).filter((value): value is number =>
      Number.isInteger(value),
    ),
  );
  return most >= 1 && most <= 99 ? most : null;
}

function title(value: unknown, fallback: string): string {
  return (typeof value === "string" && value.trim().slice(0, 300)) || fallback;
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
