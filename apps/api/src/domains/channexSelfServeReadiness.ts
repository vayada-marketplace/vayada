/**
 * VAY-2656 (self-serve part 2, screen 1): whether a hotel may start connecting Booking.com and Airbnb
 * by itself. Read only. The checks are the ones the set-up depends on, read the way the set-up reads
 * them, so a green check cannot be refused later by the same rule:
 * - rooms: at least one active, unclosed room type with a sellable room (the room types Channex gets);
 * - prices: a current, real published price for every such room type. Offer creation inside the
 *   full sync refuses a publication whose sources moved or that names a room no longer active
 *   (`owner_unavailable` on Tiga and Aether), and the first run's placeholder price never sells;
 * - calendar: inventory ready for the hotel's today and the next 365 nights (the full sync's window
 *   and launch-readiness call), and auto-open rolling, so it stays open;
 * - time zone and currency: the location's time zone (Channex's) and the pricing currency (the
 *   set-up creates the Channex property in it).
 * A hotel that already has any Channex claim or id, came from another PMS, isn't live, or is a
 * reserved test identity is refused: those stay with vayada's handover.
 */
import type { Pool } from "pg";
import {
  PMS_INVENTORY_HORIZON_MAX_DAYS,
  type PmsCalendarAutoOpenSettingsPort,
  type PmsInventoryLaunchReadinessReadPort,
} from "@vayada/domain-pms";
import { channexPropertyLocalDate } from "./channexInitialAriDate.js";
import { isFirstRunPlaceholderPricingRequestId } from "./hotelFirstRunPricing.js";
import type { PricingPublicationFreshness } from "./pricingPublicationFreshness.js";

export type ChannexSelfServeRefusal =
  | "channex_connected"
  | "channex_binding_retained"
  | "imported_hotel"
  | "hotel_not_active"
  | "reserved_test_property";

/** Why the published prices can't go to Channex. Saving prices again fixes every one but
 * `unavailable` (the publication couldn't be read just now: try again). */
export type ChannexSelfServePriceGap =
  | "not_published"
  | "placeholder"
  | "rooms_changed"
  | "terms_changed"
  | "payments_changed"
  | "unavailable";

export type ChannexSelfServeReadiness = Readonly<{
  refusal: ChannexSelfServeRefusal | null;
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
      gaps: readonly ChannexSelfServePriceGap[];
      /** Room types (names) with sellable rooms but no published price. */
      withoutPrice: readonly string[];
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

export type ChannexSelfServeReadinessReader = {
  read(propertyId: string): Promise<ChannexSelfServeReadiness | null>;
};

type HotelRow = {
  lifecycleStatus: string;
  timeZone: string | null;
  claimState: string | null;
  channexId: boolean;
  imported: boolean;
  pricingCurrency: string | null;
  publishedRequestId: string | null;
};
type RoomRow = { roomTypeId: string; name: string; rooms: number };
type PublishedRoomRow = { roomTypeId: string; active: boolean };

const STALE_GAPS = {
  room: "rooms_changed",
  terms: "terms_changed",
  finance: "payments_changed",
} as const satisfies Record<string, ChannexSelfServePriceGap>;

export function createChannexSelfServeReadinessReader(dependencies: {
  pool: Pick<Pool, "query">;
  inventory: PmsInventoryLaunchReadinessReadPort;
  /** The publication's source check (pricingPublicationFreshness.ts); null without a publication. */
  freshness(propertyId: string): Promise<PricingPublicationFreshness | null>;
  autoOpen: Pick<PmsCalendarAutoOpenSettingsPort, "find">;
  /** Property ids this runtime never connects (reserved test identities outside staging). */
  excludedIds: readonly string[];
  now?: () => Date;
}): ChannexSelfServeReadinessReader {
  const now = dependencies.now ?? (() => new Date());
  return {
    async read(propertyId) {
      const hotel = (
        await dependencies.pool.query<HotelRow>(
          `SELECT property.lifecycle_status AS "lifecycleStatus", location.timezone AS "timeZone",
             (SELECT claim.claim_state FROM pms.channel_binding_claims claim
               WHERE claim.property_id = property.id AND claim.provider = 'channex') AS "claimState",
             EXISTS (SELECT 1 FROM pms.channel_connections connection
               WHERE connection.property_id = property.id AND connection.provider = 'channex'
                 AND connection.external_property_id IS NOT NULL) AS "channexId",
             EXISTS (SELECT 1 FROM hotel_catalog.property_source_links link
               WHERE link.property_id = property.id AND link.source_system <> 'platform') AS imported,
             (SELECT settings.currency FROM pms.property_pricing_settings settings
               WHERE settings.property_id = property.id) AS "pricingCurrency",
             (SELECT revision.request_id FROM pms.pricing_v2_heads head
               JOIN pms.pricing_v2_revisions revision
                 ON revision.property_id = head.property_id AND revision.revision = head.revision
               WHERE head.property_id = property.id AND head.revision > 0) AS "publishedRequestId"
           FROM hotel_catalog.properties property
           LEFT JOIN hotel_catalog.property_locations location ON location.property_id = property.id
           WHERE property.id = $1::uuid`,
          [propertyId],
        )
      ).rows[0];
      if (!hotel) return null;
      const refusal: ChannexSelfServeRefusal | null =
        hotel.claimState === "active" || hotel.channexId
          ? "channex_connected"
          : hotel.claimState !== null
            ? "channex_binding_retained"
            : hotel.imported
              ? "imported_hotel"
              : dependencies.excludedIds.includes(propertyId.toLowerCase())
                ? "reserved_test_property"
                : hotel.lifecycleStatus !== "active"
                  ? "hotel_not_active"
                  : null;

      // The room types provisioning sends (channexManagementPlans.ts provisioningPlan).
      const roomRows = (
        await dependencies.pool.query<RoomRow>(
          `SELECT room.id::text AS "roomTypeId", room.name,
             CASE WHEN EXISTS (SELECT 1 FROM pms.room_type_closures closure
                 WHERE closure.property_id = room.property_id AND closure.room_type_id = room.id)
               THEN 0 ELSE count(unit.id)::integer END AS rooms
           FROM pms.room_types room
           LEFT JOIN pms.rooms unit ON unit.room_type_id = room.id AND unit.status <> 'retired'
           WHERE room.property_id = $1::uuid AND room.active
           GROUP BY room.id ORDER BY room.sort_order, room.name`,
          [propertyId],
        )
      ).rows;
      const sellable = roomRows.filter((room) => room.rooms > 0);
      const rooms = {
        ok: sellable.length > 0,
        roomTypes: sellable.length,
        rooms: sellable.reduce((sum, room) => sum + room.rooms, 0),
        withoutRooms: roomRows.filter((room) => room.rooms === 0).map((room) => room.name),
      };

      // Every room of the current publication (each has at least one offer), and whether it is
      // still an active room type: offer creation locks every published room as active.
      const published = (
        await dependencies.pool.query<PublishedRoomRow>(
          `SELECT room.room_type_id::text AS "roomTypeId", COALESCE(type.active, false) AS active
           FROM pms.pricing_v2_heads head
           JOIN pms.pricing_v2_rooms room
             ON room.property_id = head.property_id AND room.revision = head.revision
           LEFT JOIN pms.room_types type
             ON type.id = room.room_type_id AND type.property_id = head.property_id
           WHERE head.property_id = $1::uuid AND head.revision > 0`,
          [propertyId],
        )
      ).rows;
      const gaps = new Set<ChannexSelfServePriceGap>();
      if (hotel.publishedRequestId === null) gaps.add("not_published");
      else {
        if (isFirstRunPlaceholderPricingRequestId(hotel.publishedRequestId))
          gaps.add("placeholder");
        if (published.some((room) => !room.active)) gaps.add("rooms_changed");
        // Only a readable report with no moved source counts as current.
        const report = await dependencies.freshness(propertyId);
        if (!report || "error" in report) gaps.add("unavailable");
        else for (const source of report.stale) gaps.add(STALE_GAPS[source]);
      }
      const publishedIds = new Set(published.map((room) => room.roomTypeId));
      const withoutPrice = sellable
        .filter((room) => !publishedIds.has(room.roomTypeId))
        .map((room) => room.name);
      const prices = {
        ok: gaps.size === 0 && withoutPrice.length === 0,
        gaps: [...gaps],
        withoutPrice,
      };

      const autoOpen = await dependencies.autoOpen.find(propertyId);
      const localToday = channexPropertyLocalDate(hotel.timeZone, now());
      const through = localToday ? addDays(localToday, PMS_INVENTORY_HORIZON_MAX_DAYS - 1) : null;
      const inventory =
        localToday && through
          ? await dependencies.inventory.getInventoryLaunchReadiness({
              propertyId,
              requiredCoverage: { from: localToday, through },
            })
          : null;
      const calendarProblem: ChannexSelfServeReadiness["checks"]["calendar"]["problem"] = !inventory
        ? "unavailable"
        : !inventory.ready
          ? "not_open"
          : !autoOpen?.enabled || autoOpen.mode !== "rolling"
            ? "auto_open_off"
            : null;
      const calendar = { ok: calendarProblem === null, through, problem: calendarProblem };

      // A room type's own currency, where it has one, always equals the pricing currency (the
      // database refuses anything else); room types made in the PMS have none.
      const currency = hotel.pricingCurrency;
      const zoneProblem: ChannexSelfServeReadiness["checks"]["timeZoneAndCurrency"]["problem"] =
        !hotel.timeZone ? "time_zone_missing" : !currency ? "currency_missing" : null;
      const timeZoneAndCurrency = {
        ok: zoneProblem === null,
        timeZone: hotel.timeZone,
        currency,
        problem: zoneProblem,
      };

      const checks = { rooms, prices, calendar, timeZoneAndCurrency };
      return {
        refusal,
        checks,
        ready: refusal === null && Object.values(checks).every((check) => check.ok),
      };
    },
  };
}

function addDays(date: string, days: number) {
  const value = new Date(`${date}T00:00:00.000Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}
