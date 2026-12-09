import { pmsOperationsClient, pmsOperationsRequestOptions } from "../api/pmsOperationsClient";
import {
  getPmsPropertyProfile,
  propertyEndpoint,
  resolveSelectedPmsPropertyId,
} from "../api/pmsPropertyClient";
import { pmsManualBookingClient } from "../api/pmsManualBookingClient";
import { BookingAddon } from "../bookings";
import { orderRoomsByRoomType } from "../../lib/roomOrdering";
import type { BookedNight } from "../../lib/bookings/nightlyPrices";

// prettier-ignore
type ManualAddonApi = { addOns: Array<{ addonItemId: string; name: string; description: string; price: string; currency: string; category: string; pricingModel: "per_stay" | "per_night" | "per_guest" | "per_guest_night"; maxGuests: number | null; maxQuantity: number; }> };

export interface CalendarRoomType {
  id: string;
  name: string;
  category: string;
  totalRooms: number;
  baseRate: number;
  maxOccupancy: number;
  /** Null until the hotel publishes prices or sets a legacy rate; the server then prices custom rates. */
  currency: string | null;
  ratePlans: Array<{
    id: string;
    name: string;
    rateType: "flexible" | "non_refundable" | "package" | "manual";
    baseRate: number;
    /** The offer's meal plan and cancellation terms, which name it like the Prices tab does (VAY-2411). */
    mealPlan?: string | null;
    cancellation?: Record<string, unknown> | null;
  }>;
  seasons: {
    name?: string;
    tier?: string;
    from: string;
    to: string;
    rate?: string | number;
    minStay?: number;
    maxStay?: number | string | null;
  }[];
}

export interface CalendarRoom {
  id: string;
  roomTypeId: string;
  roomTypeName: string;
  roomNumber: string;
  floor: string;
  status: string;
  baseRate: number;
  /** The currency of `baseRate`; null for a room type without a legacy rate (VAY-2068). */
  currency: string | null;
  maxOccupancy: number;
  size: number;
  /** The room type's published Flexible offer with its own price: what "target base" moves charge. */
  flexibleRatePlanId?: string | null;
}

export interface CalendarBooking {
  id: string;
  roomTypeId: string;
  roomName: string;
  guestFirstName: string;
  guestLastName: string;
  checkIn: string;
  checkOut: string;
  /** awaiting_payment: a booking-page bank transfer or PayPal booking, rooms held (VAY-2348). */
  status: "pending" | "confirmed" | "checked_in" | "in_house" | "awaiting_payment";
  /** awaiting_payment only: when the hold is released unless the payment is marked received. */
  paymentDeadlineAt?: string | null;
  /** awaiting_payment only: "bank_transfer" or "paypal". */
  paymentMethod?: string | null;
  roomId: string | null;
  roomNumber: string | null;
  channel: string;
  bookingReference: string;
  // VAY-403: a multi-room booking returns one entry per assigned room,
  // all sharing id + bookingReference. numberOfRooms is the booked
  // quantity; roomPosition is 0 for the primary room, 1..N-1 for extras.
  numberOfRooms: number;
  roomPosition: number;
  assignmentId: string | null;
  /** The reservation's total as recorded (VAY-2411); null when the amount is unverified or missing. */
  bookingValue?: PmsOperationsMoney | null;
  /** Nights of the whole reservation, which the booking value covers (a moved stay's bar shows fewer). */
  stayNights?: number;
  /** VAY-2576: each night's booked room price, all rooms added up (the booking's currency); null when any night
   * of any booked room has none. */
  bookedNights?: BookedNight[] | null;
}

export interface CalendarBlock {
  id: string;
  version: string;
  roomTypeId: string;
  roomId: string | null;
  roomNumber: string | null;
  startDate: string;
  endDate: string;
  blockedCount: number;
  reason: string;
  createdAt: string;
  kind: "manual" | "linked_booking" | "linked_manual_block";
  sourceRoomTypeId: string | null;
  sourceRoomTypeName: string | null;
  sourceSummary: string | null;
  protected: boolean;
}

export interface CalendarData {
  roomTypes: CalendarRoomType[];
  rooms: CalendarRoom[];
  roomOrderVersion: string;
  bookings: CalendarBooking[];
  blocks: CalendarBlock[];
}

export interface CalendarInventoryDay {
  stayDate: string;
  roomTypeId: string;
  totalCount: number;
  assignedCount: number;
  occupiedCount: number;
  blockedCount: number;
  availableCount: number;
  assignmentRefs: string[];
  status: "open" | "closed" | "limited";
  /** The active blocks on this night; a linked block mirrors a booking or block of a linked type. */
  blocks?: { kind: "manual" | "linked_booking" | "linked_manual_block"; blockedCount: number }[];
}

export interface CreateRoomBlockPayload {
  roomTypeId: string;
  roomIds: string[];
  startDate: string;
  endDate: string;
  reason: string;
}

export interface UpdateRoomBlockPayload {
  startDate?: string;
  endDate?: string;
  reason?: string;
}

export type PmsOperationsMoney = {
  amountDecimal: string;
  currency: string;
};

type PmsOperationsRoomType = {
  roomTypeId: string;
  name: string;
  category: string | null;
  occupancyLimits: Record<string, number>;
  attributes: Record<string, unknown>;
  /** Room types from the room-facts flow carry neither amount nor currency. A user who may read the
   * Calendar but not Rooms & Rates gets room types without their rate and rate plans (VAY-2618). */
  baseRate?: { amountDecimal: string | null; currency: string | null };
  roomCount: number;
  ratePlans?: Array<{
    ratePlanId: string;
    pricingContractVersion?: string | null;
    name: string;
    rateType: "flexible" | "non_refundable" | "package" | "manual";
    baseRate: PmsOperationsMoney;
    active: boolean;
    mealPlan?: string | null;
    cancellationPolicySnapshot?: Record<string, unknown> | null;
  }>;
};

type PmsOperationsRoom = {
  roomId: string;
  roomTypeId: string;
  roomNumber: string;
  floor: string | null;
  status: "available" | "maintenance" | "out_of_order" | "retired";
};

type PmsOperationsRoomBlock = {
  blockId: string;
  version: string;
  roomTypeId: string;
  roomId: string | null;
  startsOn: string;
  endsOn: string;
  blockedCount: number;
  reason: string;
  status: "active" | "released" | "expired";
  kind?: "manual" | "linked_booking" | "linked_manual_block";
  sourceRoomTypeId?: string | null;
  sourceRoomTypeName?: string | null;
  sourceSummary?: string | null;
  protected?: boolean;
};

type PmsRoomBlockCommandResponse = {
  contractVersion: "pms-operations.v1";
  propertyId: string;
  items: PmsOperationsRoomBlock[];
};

type PmsRoomOrderCommandResponse = {
  contractVersion: "pms-operations.v1";
  propertyId: string;
  orderedRoomIds: string[];
  orderVersion: string;
};

type PmsOperationalReservation = {
  guestBookingId: string;
  bookingReference: string;
  status: string;
  source: "direct_booking" | "channel" | "manual" | "migration";
  stay: { checkIn: string; checkOut: string };
  primaryGuest: { displayName: string };
  hostResponseDeadlineAt?: string | null;
  awaitingHotelPaymentConfirmation?: boolean;
  payment?: { method: string | null };
  /** The booked room types, for rooms not assigned yet. */
  roomLines?: Array<{ roomTypeId: string; roomName: string; roomCount: number }>;
  pricing?: { totalAmount: PmsOperationsMoney; amountStatus?: "recorded" | "unverified" };
  assignments: Array<{
    assignmentId?: string | null;
    roomTypeId: string;
    roomId: string | null;
    roomNumber: string | null;
    position: number;
    channel: string;
    stay?: { checkIn: string; checkOut: string };
    /** The room's booked price for each night (VAY-2576); `applied` is null when none was recorded. */
    nightly?: Array<{ serviceDate: string; applied: PmsOperationsMoney | null }>;
  }>;
  roomCount?: number;
};

type PmsOperationsListResponse<T> = {
  contractVersion: "pms-operations.v1";
  propertyId: string;
  items: T[];
  sourceFreshness: Record<string, string | number | boolean | null>;
};

type PmsRoomsResponse = PmsOperationsListResponse<PmsOperationsRoom> & {
  orderVersion: string;
};

type PmsOperationsReservationListResponse = PmsOperationsListResponse<PmsOperationalReservation> & {
  pagination: {
    total: number;
    limit: number;
    offset: number;
  };
};

type PmsOperationsCalendarResponse = {
  contractVersion: "pms-operations.v1";
  propertyId: string;
  days: CalendarInventoryDay[];
  sourceFreshness: Record<string, string | number | boolean | null>;
};

export const calendarService = {
  getCalendarData: (start: string, end: string) =>
    pmsOperationsCalendarReadService.getCalendarData(start, end),

  getInventoryDays: async (start: string, end: string): Promise<CalendarInventoryDay[]> => {
    const propertyId = await resolveSelectedPmsPropertyId("loading inventory days");
    const query = `?from=${encodeURIComponent(start)}&to=${encodeURIComponent(end)}`;
    const response = await pmsOperationsClient.get<PmsOperationsCalendarResponse>(
      `${propertyEndpoint(propertyId, "calendar")}${query}`,
      pmsOperationsRequestOptions,
    );
    return response.days;
  },

  getManualBookingCapabilities: pmsManualBookingClient.capabilities,

  getPropertyCountry: async (): Promise<string> => (await getPmsPropertyProfile()).country,

  previewManualBooking: pmsManualBookingClient.preview,

  createManualBooking: pmsManualBookingClient.create,

  createRoomBlock: async (data: CreateRoomBlockPayload): Promise<CalendarBlock[]> => {
    const propertyId = await resolveSelectedPmsPropertyId("creating room block");
    const command = roomBlockCommandEnvelope();
    const response = await pmsOperationsClient.post<PmsRoomBlockCommandResponse>(
      propertyEndpoint(propertyId, "room-blocks"),
      {
        ...command,
        roomTypeId: data.roomTypeId,
        roomIds: data.roomIds,
        startsOn: data.startDate,
        endsOn: addDaysDateOnly(data.endDate, -1),
        reason: data.reason,
      },
      pmsOperationsRequestOptions,
    );
    return response.items.map((item) => toCalendarBlock(item, null));
  },

  updateRoomBlock: async (
    blockId: string,
    expectedVersion: string,
    data: UpdateRoomBlockPayload,
  ): Promise<CalendarBlock> => {
    const propertyId = await resolveSelectedPmsPropertyId("updating room block");
    const response = await pmsOperationsClient.patch<PmsRoomBlockCommandResponse>(
      propertyEndpoint(propertyId, `room-blocks/${blockId}`),
      {
        ...roomBlockCommandEnvelope(),
        expectedVersion,
        ...(data.startDate ? { startsOn: data.startDate } : {}),
        ...(data.endDate ? { endsOn: addDaysDateOnly(data.endDate, -1) } : {}),
        ...(data.reason !== undefined ? { reason: data.reason } : {}),
      },
      pmsOperationsRequestOptions,
    );
    return toCalendarBlock(response.items[0]!, null);
  },

  deleteRoomBlock: async (blockId: string, expectedVersion: string): Promise<void> => {
    const propertyId = await resolveSelectedPmsPropertyId("deleting room block");
    await pmsOperationsClient.delete<PmsRoomBlockCommandResponse>(
      propertyEndpoint(propertyId, `room-blocks/${blockId}`),
      {
        ...pmsOperationsRequestOptions,
        body: JSON.stringify({ ...roomBlockCommandEnvelope(), expectedVersion }),
      },
    );
  },

  listAvailableAddons: async (_roomId: string): Promise<BookingAddon[]> => {
    const propertyId = await resolveSelectedPmsPropertyId("loading booking add-ons");
    const response = await pmsOperationsClient.get<ManualAddonApi>(
      propertyEndpoint(propertyId, "manual-bookings/addons"),
      pmsOperationsRequestOptions,
    );
    return response.addOns.map((addon) => ({
      id: addon.addonItemId,
      name: addon.name,
      description: addon.description,
      price: Number(addon.price),
      currency: addon.currency,
      category: addon.category,
      perPerson: addon.pricingModel === "per_guest" || addon.pricingModel === "per_guest_night",
      perNight: addon.pricingModel === "per_night" || addon.pricingModel === "per_guest_night",
      maxGuests: addon.maxGuests,
      maxQuantity: addon.maxQuantity,
    }));
  },

  reorderRooms: async (orderedRoomIds: string[], expectedVersion: string): Promise<string> => {
    const propertyId = await resolveSelectedPmsPropertyId("reordering rooms");
    const commandId = globalThis.crypto.randomUUID();
    const response = await pmsOperationsClient.patch<PmsRoomOrderCommandResponse>(
      propertyEndpoint(propertyId, "rooms/reorder"),
      {
        commandId,
        idempotencyKey: `pms-room-reorder:${commandId}`,
        expectedVersion,
        orderedRoomIds,
      },
      pmsOperationsRequestOptions,
    );
    return response.orderVersion;
  },
};

const pmsOperationsCalendarReadService = {
  getCalendarData: async (start: string, end: string): Promise<CalendarData> => {
    const propertyId = await resolveSelectedPmsPropertyId("loading calendar");
    const query = `?from=${encodeURIComponent(start)}&to=${encodeURIComponent(end)}`;
    const [roomTypes, rooms, blocks, reservations] = await Promise.all([
      pmsOperationsClient.get<PmsOperationsListResponse<PmsOperationsRoomType>>(
        propertyEndpoint(propertyId, "room-types"),
        pmsOperationsRequestOptions,
      ),
      pmsOperationsClient.get<PmsRoomsResponse>(
        propertyEndpoint(propertyId, "rooms"),
        pmsOperationsRequestOptions,
      ),
      pmsOperationsClient.get<PmsOperationsListResponse<PmsOperationsRoomBlock>>(
        `${propertyEndpoint(propertyId, "room-blocks")}${query}`,
        pmsOperationsRequestOptions,
      ),
      listCalendarReservations(propertyId, start, end),
    ]);
    return expandProtectedLinkedBlocks(
      toCalendarData(roomTypes.items, rooms.items, blocks.items, reservations, {
        start,
        end,
        roomOrderVersion: rooms.orderVersion,
      }),
    );
  },
};

async function listCalendarReservations(
  propertyId: string,
  start: string,
  end: string,
): Promise<PmsOperationalReservation[]> {
  const limit = 500;
  let offset = 0;
  const reservations: PmsOperationalReservation[] = [];

  while (true) {
    const response = await pmsOperationsClient.get<PmsOperationsReservationListResponse>(
      `${propertyEndpoint(propertyId, "reservations")}?stayFrom=${encodeURIComponent(
        start,
      )}&stayTo=${encodeURIComponent(end)}&limit=${limit}&offset=${offset}`,
      pmsOperationsRequestOptions,
    );
    reservations.push(...response.items);
    if (reservations.length >= response.pagination.total || response.items.length < limit) {
      return reservations;
    }
    offset += response.items.length;
  }
}

function toCalendarData(
  roomTypes: PmsOperationsRoomType[],
  rooms: PmsOperationsRoom[],
  blocks: PmsOperationsRoomBlock[],
  reservations: PmsOperationalReservation[],
  range: { start: string; end: string; roomOrderVersion: string },
): CalendarData {
  const roomTypesById = new Map(roomTypes.map((roomType) => [roomType.roomTypeId, roomType]));
  const roomsById = new Map(rooms.map((room) => [room.roomId, room]));

  return {
    roomTypes: roomTypes.map((roomType) => {
      // Manual bookings price only the published pricing-v2 offers (VAY-1422 slice A).
      const published = (roomType.ratePlans ?? []).filter(
        (plan) => plan.active && plan.pricingContractVersion === "pricing.v2",
      );
      return {
        id: roomType.roomTypeId,
        name: roomType.name,
        category: roomType.category ?? "",
        totalRooms: roomType.roomCount,
        baseRate: moneyAmount(roomType.baseRate),
        maxOccupancy: maxOccupancy(roomType),
        // Room types from the room-facts flow carry no currency; the publication does. With
        // neither, custom rates are sent without one and the server prices them (VAY-2065).
        currency: published[0]?.baseRate.currency ?? roomType.baseRate?.currency ?? null,
        ratePlans: published.map((plan) => ({
          id: plan.ratePlanId,
          name: plan.name,
          rateType: plan.rateType,
          baseRate: moneyAmount(plan.baseRate),
          mealPlan: plan.mealPlan ?? null,
          cancellation: plan.cancellationPolicySnapshot ?? null,
        })),
        seasons: [],
      };
    }),
    rooms: orderRoomsByRoomType(
      rooms,
      roomTypes.map((roomType) => roomType.roomTypeId),
    )
      .filter((room) => room.status !== "retired")
      .map((room) => ({
        id: room.roomId,
        roomTypeId: room.roomTypeId,
        roomTypeName: roomTypesById.get(room.roomTypeId)?.name ?? "",
        roomNumber: room.roomNumber,
        floor: room.floor ?? "",
        status: room.status,
        baseRate: moneyAmount(roomTypesById.get(room.roomTypeId)?.baseRate),
        // The currency labels `baseRate`, so both come from the legacy rate. A room type from
        // the room-facts flow has neither, and the calendar must not invent one (VAY-2068).
        // No hotel-currency fallback is needed: the database stores amount and currency as a
        // pair (chk_pms_room_types_price_currency_pair), and once the hotel has a pricing
        // currency every room-type currency must equal it (migration 0050).
        currency: roomTypesById.get(room.roomTypeId)?.baseRate?.currency ?? null,
        maxOccupancy: maxOccupancy(roomTypesById.get(room.roomTypeId)),
        size: numericAttribute(roomTypesById.get(room.roomTypeId)?.attributes?.size),
        flexibleRatePlanId:
          roomTypesById
            .get(room.roomTypeId)
            ?.ratePlans?.find(
              (plan) =>
                plan.active &&
                plan.pricingContractVersion === "pricing.v2" &&
                plan.rateType === "flexible" &&
                moneyAmount(plan.baseRate) > 0,
            )?.ratePlanId ?? null,
      })),
    roomOrderVersion: range.roomOrderVersion,
    bookings: reservations.flatMap((reservation) =>
      calendarBookingsForReservation(reservation, roomTypesById, range),
    ),
    blocks: blocks
      .filter((block) => block.status === "active")
      .map((block) =>
        toCalendarBlock(
          block,
          block.roomId ? (roomsById.get(block.roomId)?.roomNumber ?? null) : null,
        ),
      ),
  };
}

function calendarBookingsForReservation(
  reservation: PmsOperationalReservation,
  roomTypesById: Map<string, PmsOperationsRoomType>,
  range: { start: string; end: string },
): CalendarBooking[] {
  // VAY-2348: a booking waiting for its bank transfer holds its rooms before any room is assigned,
  // so it is drawn (unassigned, one bar per room) instead of leaving the held rooms looking free.
  const awaiting =
    reservation.status === "pending_payment" &&
    reservation.awaitingHotelPaymentConfirmation === true;
  const status = awaiting ? "awaiting_payment" : toCalendarStatus(reservation.status);
  if (!status) return [];

  const numberOfRooms = Math.max(reservation.roomCount ?? reservation.assignments.length, 1);
  const assignments =
    reservation.assignments.length > 0
      ? reservation.assignments
      : Array.from({ length: awaiting ? numberOfRooms : 1 }, () => null);
  // Held rooms with no room assigned yet show their booked room type.
  const bookedRooms = (reservation.roomLines ?? []).flatMap((line) =>
    Array.from({ length: line.roomCount }, () => line),
  );
  const [guestFirstName, guestLastName] = splitGuestName(reservation.primaryGuest.displayName);
  const bookingValue =
    reservation.pricing && reservation.pricing.amountStatus !== "unverified"
      ? reservation.pricing.totalAmount
      : null;
  const stayNights = daysBetweenDateOnly(reservation.stay.checkIn, reservation.stay.checkOut);
  const bookedNights = bookingValue ? bookedNightsOf(reservation, stayNights) : null;
  return assignments
    .map((assignment, index): CalendarBooking | null => {
      const stay = assignment?.stay ?? (numberOfRooms === 1 || awaiting ? reservation.stay : null);
      if (!stay) return null;
      const roomType = assignment ? roomTypesById.get(assignment.roomTypeId) : undefined;
      const booked = !assignment && awaiting ? bookedRooms[index] : undefined;
      return {
        id: reservation.guestBookingId,
        roomTypeId: assignment?.roomTypeId ?? booked?.roomTypeId ?? "",
        roomName: roomType?.name ?? booked?.roomName ?? "",
        guestFirstName,
        guestLastName,
        checkIn: stay.checkIn,
        checkOut: stay.checkOut,
        status,
        ...(awaiting && {
          paymentDeadlineAt: reservation.hostResponseDeadlineAt ?? null,
          paymentMethod: reservation.payment?.method ?? null,
        }),
        roomId: assignment?.roomId ?? null,
        roomNumber: assignment?.roomNumber ?? null,
        channel:
          reservation.source === "manual"
            ? "manual"
            : (assignment?.channel ?? reservationSource(reservation.source)),
        bookingReference: reservation.bookingReference,
        numberOfRooms,
        roomPosition: assignment ? Math.max(assignment.position - 1, 0) : index,
        assignmentId: assignment?.assignmentId ?? null,
        bookingValue,
        stayNights,
        bookedNights,
      };
    })
    .filter(
      (booking): booking is CalendarBooking =>
        booking !== null && booking.checkIn < range.end && booking.checkOut > range.start,
    );
}

/** VAY-2576: the reservation's booked room price for each night, all its rooms added up; null unless every booked
 * room has a price for every night of its stay and those stays cover the reservation's nights. Rooms an OTA change
 * removed sit above the room count and don't count. */
function bookedNightsOf(
  reservation: PmsOperationalReservation,
  stayNights: number,
): BookedNight[] | null {
  const rooms = reservation.assignments.filter(
    (assignment) => reservation.roomCount == null || assignment.position <= reservation.roomCount,
  );
  if (!rooms.length || rooms.length !== (reservation.roomCount ?? rooms.length)) return null;
  const byDate = new Map<string, number>();
  for (const room of rooms) {
    const stay = room.stay ?? reservation.stay;
    const nights = daysBetweenDateOnly(stay.checkIn, stay.checkOut);
    if (!(nights > 0)) return null;
    const prices = new Map(
      (room.nightly ?? []).map((night) => [
        night.serviceDate,
        Number(night.applied?.amountDecimal),
      ]),
    );
    for (let night = 0; night < nights; night++) {
      const date = addDaysDateOnly(stay.checkIn, night);
      const amount = prices.get(date);
      if (amount === undefined || !Number.isFinite(amount)) return null;
      byDate.set(date, (byDate.get(date) ?? 0) + amount);
    }
  }
  if (byDate.size !== stayNights) return null;
  return Array.from(byDate, ([date, amount]) => ({ date, amount })).sort((a, b) =>
    a.date.localeCompare(b.date),
  );
}

function daysBetweenDateOnly(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

function splitGuestName(displayName: string): [string, string] {
  const parts = displayName.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return ["", ""];
  const [firstName, ...rest] = parts;
  return [firstName, rest.join(" ")];
}

function moneyAmount(money: { amountDecimal: string | null } | undefined): number {
  const amount = Number.parseFloat(money?.amountDecimal ?? "0");
  return Number.isFinite(amount) ? amount : 0;
}

function maxOccupancy(roomType: PmsOperationsRoomType | undefined): number {
  if (!roomType) return 0;
  const total = roomType.occupancyLimits.total;
  if (typeof total === "number") return total;
  return Object.values(roomType.occupancyLimits).reduce((sum, value) => sum + value, 0);
}

function numericAttribute(value: unknown): number {
  if (typeof value === "number") return Number.isFinite(value) && value > 0 ? value : 0;
  if (!value || typeof value !== "object") return 0;
  const attribute = value as { value?: unknown; unit?: unknown };
  return attribute.unit === "sqm" &&
    typeof attribute.value === "number" &&
    Number.isFinite(attribute.value) &&
    attribute.value > 0
    ? attribute.value
    : 0;
}

function reservationSource(source: PmsOperationalReservation["source"]): string {
  return source === "direct_booking" ? "direct" : source;
}

function toCalendarStatus(status: string): CalendarBooking["status"] | null {
  switch (status) {
    case "pending":
    case "confirmed":
    case "checked_in":
    case "in_house":
      return status;
    default:
      return null;
  }
}

function addDaysDateOnly(date: string, days: number): string {
  const parsed = Date.parse(`${date}T00:00:00.000Z`);
  if (!Number.isFinite(parsed)) return date;
  return new Date(parsed + days * 86_400_000).toISOString().slice(0, 10);
}

function roomBlockCommandEnvelope(): { commandId: string; idempotencyKey: string } {
  const commandId = globalThis.crypto.randomUUID();
  return { commandId, idempotencyKey: `pms-room-block:${commandId}` };
}

function toCalendarBlock(block: PmsOperationsRoomBlock, roomNumber: string | null): CalendarBlock {
  return {
    id: block.blockId,
    version: block.version,
    roomTypeId: block.roomTypeId,
    roomId: block.roomId,
    roomNumber,
    startDate: block.startsOn,
    endDate: addDaysDateOnly(block.endsOn, 1),
    blockedCount: block.blockedCount,
    reason: block.reason,
    createdAt: `${block.startsOn}T00:00:00.000Z`,
    kind: block.kind ?? "manual",
    sourceRoomTypeId: block.sourceRoomTypeId ?? null,
    sourceRoomTypeName: block.sourceRoomTypeName ?? null,
    sourceSummary: block.sourceSummary ?? null,
    protected: block.protected ?? block.kind?.startsWith("linked_") ?? false,
  };
}

function expandProtectedLinkedBlocks(data: CalendarData): CalendarData {
  const roomTypeById = new Map(data.roomTypes.map((roomType) => [roomType.id, roomType]));
  const blocks = data.blocks.map((block) =>
    block.protected && !block.roomId
      ? {
          ...block,
          blockedCount: Math.max(
            block.blockedCount,
            roomTypeById.get(block.roomTypeId)?.totalRooms ?? 0,
          ),
        }
      : block,
  );
  return { ...data, blocks };
}
