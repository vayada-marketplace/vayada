import { externalBookingChanges } from "../integrations/externalBookingChanges.js";
import { externallyManagedChangeFixture } from "../integrations/externalBookingChanges.testFixture.js";
import type { QueryResultRow } from "pg";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  bookingHotelChangeDecisionFingerprint,
  createTargetBookingWebCheckoutAdapter,
  type BookingHotelChangeDecisionContext,
  type BookingWebCheckoutCommandContext,
} from "./bookingWebPublic.js";
import type { DirectBookingInventoryReservationPort } from "../platform/inventoryReservation.js";

const propertyId = "8ca5702b-d292-4d68-84ff-34f66cc2e268";
const bookingId = "25828d66-3104-413d-ac75-4fd4926db9ad";
const changeId = "31c26768-bf64-4202-a41d-613621f6a8b7";
const inventoryReceiptId = "41c26768-bf64-4202-a41d-613621f6a8b7";

class LifecyclePool {
  calls: Array<{ text: string; values?: readonly unknown[] }> = [];
  offerAvailable = true;
  promotionSettings: unknown;
  offerStayDates = ["2026-08-15", "2026-08-16"];
  booking = {
    guestBookingId: bookingId,
    propertyId,
    publicReference: "B-CHANGE-1",
    lifecycleStatus: "confirmed",
    paymentStatus: "unpaid",
    checkIn: "2026-08-10",
    checkOut: "2026-08-12",
    adults: 2,
    children: 0,
    roomCount: 1,
    currency: "EUR",
    totalAmount: "200.00",
    balanceAmount: "200.00",
    bookingMetadata: {
      paymentMethod: "pay_at_property",
      selectedOffer: {
        publicOfferKey: "room-deluxe:flex",
        roomTypeId: "6e14c338-b483-471f-95bc-47a3bc322910",
        rateType: "flexible",
        addonPurchases: [] as Record<string, unknown>[],
      },
      inventoryReservation: {
        contractVersion: "pms.inventory-reservation.v1",
        owner: "pms",
        source: "booking_engine",
        quoteSessionId: "change-lifecycle-original-quote",
        propertyId,
        roomTypeId: "6e14c338-b483-471f-95bc-47a3bc322910",
        publicOfferKey: "room-deluxe:flex",
        checkIn: "2026-08-10",
        checkOut: "2026-08-12",
        roomCount: 1,
      },
    },
    createdAt: "2026-07-20T10:00:00.000Z",
  };
  changeRequest: Record<string, unknown> | null = null;
  /** VAY-2532 E: whether the AI change is the running card a person said Yes to. */
  askedFirst = true;
  /** VAY-2532 E3/E4: a guest's extras request, and who answered it with which reason. */
  extras: { id: string; status: string; actor: string | null; note: string | null } | null = null;
  extrasRow() {
    return {
      id: this.extras!.id,
      status: this.extras!.status,
      changes: {
        version: "booking-extras-request.v1",
        items: [],
        totalMinor: "3000",
        currency: "EUR",
      },
      note: this.extras!.note,
      decidedAt: this.extras!.status === "pending" ? null : "2026-07-22T11:00:00.000Z",
      createdAt: "2026-07-22T10:00:00.000Z",
    };
  }
  decisionIdempotency: {
    requestFingerprintHash: string;
    status: "in_progress" | "completed";
    idempotencyMetadata: Record<string, unknown>;
  } | null = null;

  async query<T extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: readonly unknown[],
  ): Promise<{ rows: T[] }> {
    this.calls.push({ text, values });
    if (["BEGIN", "COMMIT", "ROLLBACK"].includes(text)) return { rows: [] };
    if (text.includes("FROM platform.ai_operations")) {
      return { rows: [{ found: this.askedFirst } as unknown as T] };
    }
    if (this.extras && text.includes("UPDATE booking.booking_change_requests r")) {
      if (this.extras.status !== "pending" || values?.[2] !== this.extras.id) return { rows: [] };
      this.extras = {
        ...this.extras,
        status: String(values[3]),
        actor: String(values[4]),
        note: (values[5] as string | null) ?? null,
      };
      return { rows: [this.extrasRow() as unknown as T] };
    }
    if (this.extras && text.includes("r.request_type='addon_change'")) {
      return { rows: [this.extrasRow() as unknown as T] };
    }
    if (this.extras && text.includes("decision_actor_user_id = $2::uuid")) {
      const same = this.extras.actor === values?.[1] && this.extras.note === values?.[2];
      return { rows: [{ same } as unknown as T] };
    }
    // The Airbnb alteration path's own read of the request (VAY-2532 E).
    if (text.includes("FROM booking.booking_change_requests change JOIN")) {
      return { rows: this.changeRequest ? [this.changeRequest as unknown as T] : [] };
    }
    if (text.includes("FROM hotel_catalog.property_slugs")) {
      return {
        rows: [
          {
            propertyId,
            displayName: "Lifecycle Hotel",
            defaultLocale: "en",
            timezone: "Europe/Berlin",
          } as unknown as T,
        ],
      };
    }
    if (text.includes("FROM hotel_catalog.properties p\n"))
      return { rows: [{ promotionSettings: this.promotionSettings } as unknown as T] };
    if (text.includes("FROM hotel_catalog.properties property")) {
      return {
        rows: [
          {
            propertyId,
            displayName: "Lifecycle Hotel",
            defaultLocale: "en",
            timezone: "Europe/Berlin",
          } as unknown as T,
        ],
      };
    }
    if (
      text.includes("UPDATE booking.booking_change_requests change_request") &&
      !text.includes("WITH accepted AS")
    ) {
      this.changeRequest = {
        ...this.changeRequest!,
        status: "declined",
        decisionNote: values?.[3] ?? null,
        decidedAt: values?.[4],
      };
      return { rows: [this.changeRequest as unknown as T] };
    }
    if (
      text.includes("FROM booking.guest_bookings b") ||
      text.includes("FROM booking.guest_bookings booking")
    ) {
      if (text.includes("booking.booking_change_requests change_request")) {
        if (values?.[2] && String(values[2]) !== String(this.changeRequest?.id)) {
          return { rows: [] };
        }
        return { rows: this.changeRequest ? [this.changeRequest as unknown as T] : [] };
      }
      return { rows: [{ ...this.booking } as unknown as T] };
    }
    if (text.includes("INSERT INTO platform.idempotency_keys")) {
      if (values?.[0] === "booking.change-request.decision") {
        if (this.decisionIdempotency) return { rows: [] };
        this.decisionIdempotency = {
          requestFingerprintHash: String(values[2]),
          status: "in_progress",
          idempotencyMetadata: JSON.parse(String(values[6])),
        };
      }
      return {
        rows: [{ id: "62c51ce4-c642-4727-b914-ec9f56297ea7" } as unknown as T],
      };
    }
    if (
      text.includes("FROM platform.idempotency_keys") &&
      values?.[0] === "booking.change-request.decision"
    ) {
      return {
        rows: this.decisionIdempotency ? [this.decisionIdempotency as unknown as T] : [],
      };
    }
    if (
      text.includes("UPDATE platform.idempotency_keys") &&
      values?.[0] === "booking.change-request.decision"
    ) {
      if (
        !this.decisionIdempotency ||
        this.decisionIdempotency.status !== "in_progress" ||
        this.decisionIdempotency.requestFingerprintHash !== values?.[3]
      ) {
        return { rows: [] };
      }
      this.decisionIdempotency = {
        requestFingerprintHash: this.decisionIdempotency.requestFingerprintHash,
        status: "completed",
        idempotencyMetadata: JSON.parse(String(values[8])),
      };
      return {
        rows: [{ id: "62c51ce4-c642-4727-b914-ec9f56297ea7" } as unknown as T],
      };
    }
    if (text.includes("SELECT id") && text.includes("FOR UPDATE")) {
      return { rows: [{ id: bookingId } as unknown as T] };
    }
    if (
      text.includes("FROM booking.booking_change_requests") &&
      text.includes("status = 'pending'")
    ) {
      return {
        rows: this.changeRequest?.status === "pending" ? [this.changeRequest as unknown as T] : [],
      };
    }
    if (text.includes("FROM booking.booking_change_requests change_request")) {
      return { rows: this.changeRequest ? [this.changeRequest as unknown as T] : [] };
    }
    if (text.includes("FROM distribution.public_room_offer_snapshots offer")) {
      if (!this.offerAvailable) return { rows: [] };
      return {
        rows: [
          {
            publicOfferKey: "room-deluxe:flex",
            roomTypeId: "6e14c338-b483-471f-95bc-47a3bc322910",
            ratePlanId: "c427384a-89c4-4bd7-a953-45fa216851f6",
            roomSummary: { name: "Deluxe Room" },
            rateSummary: { name: "Flexible", rateType: "flexible" },
            occupancy: { maxAdults: 2, maxChildren: 0 },
            publicPolicy: {},
            paymentOptions: ["pay_at_property"],
            availableRooms: 1,
            nightlyRoomAmounts: this.offerStayDates.map((stayDate) => ({
              stayDate,
              grossRoomAmount: "150.00",
            })),
            roomTotal: "300.00",
            taxesAndFees: "20.00",
            discounts: "10.00",
            currency: "EUR",
            generatedAt: "2026-07-22T10:00:00.000Z",
            sourceFreshness: { pms: { status: "fresh" } },
            profileCapabilities: { payAtProperty: true },
          } as unknown as T,
        ],
      };
    }
    if (text.includes("INSERT INTO booking.booking_change_requests")) {
      this.changeRequest = {
        id: changeId,
        guestBookingId: bookingId,
        status: "pending",
        requestedChanges: JSON.parse(String(values?.[1])),
        decisionNote: null,
        decidedAt: null,
        createdAt: "2026-07-22T10:00:00.000Z",
      };
      return { rows: [this.changeRequest as unknown as T] };
    }
    if (text.includes("WITH accepted AS")) {
      this.booking = {
        ...this.booking,
        checkIn: String(values?.[4]),
        checkOut: String(values?.[5]),
        totalAmount: String(values?.[6]),
        balanceAmount: String(values?.[6]),
        bookingMetadata: JSON.parse(String(values?.[7])),
      };
      this.changeRequest = { ...this.changeRequest!, status: "accepted", decidedAt: values?.[3] };
      return { rows: [{ ...this.booking } as unknown as T] };
    }
    if (
      text.includes("FROM booking.booking_change_requests") &&
      text.includes("WHERE id = $1::uuid")
    ) {
      return { rows: this.changeRequest ? [this.changeRequest as unknown as T] : [] };
    }
    return { rows: [] };
  }

  async connect() {
    return { query: this.query.bind(this), release() {} };
  }

  async end() {}
}

function command(operation: string, suffix: string): BookingWebCheckoutCommandContext {
  return {
    operation,
    requestId: `request-${suffix}`,
    correlationId: `correlation-${suffix}`,
    idempotencyKey: `idempotency-${suffix}`,
    fingerprint: suffix.repeat(64).slice(0, 64),
    occurredAt: new Date("2026-07-22T10:00:00.000Z"),
  };
}

function decisionCommand(input: {
  bookingId: string;
  changeRequestId: string;
  decision: "accept" | "decline";
  note: string | null;
  idempotencyKey: string;
  requestId: string;
  occurredAt?: Date;
}): Omit<BookingHotelChangeDecisionContext, "actorUserId"> {
  return {
    requestId: input.requestId,
    correlationId: `${input.requestId}-correlation`,
    idempotencyKey: input.idempotencyKey,
    fingerprint: bookingHotelChangeDecisionFingerprint({
      propertyId,
      bookingId: input.bookingId,
      changeRequestId: input.changeRequestId,
      decision: input.decision,
      note: input.note,
    }),
    occurredAt: input.occurredAt ?? new Date("2026-07-22T11:00:00.000Z"),
  };
}

function inventoryPort() {
  const state = { reserves: 0, releases: 0 };
  const port: DirectBookingInventoryReservationPort = {
    async reserve() {
      state.reserves += 1;
      return {
        contractVersion: "pms-inventory-reservation-lifecycle.v1",
        owner: "pms",
        receiptId: inventoryReceiptId,
      };
    },
    async release() {
      state.releases += 1;
    },
  };
  return { port, state };
}

describe("target booking date-change lifecycle", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-07-22T10:00:00.000Z"));
  });
  afterEach(() => vi.useRealTimers());

  it.each(["accept", "decline"] as const)(
    "blocks direct %s of provider alterations",
    async (decision) => {
      const pool = new LifecyclePool();
      const inventory = inventoryPort();
      pool.changeRequest = {
        id: changeId,
        guestBookingId: bookingId,
        status: "pending",
        requestedChanges: structuredClone(externallyManagedChangeFixture),
        decisionNote: null,
        decidedAt: null,
        createdAt: "2026-07-22T10:00:00.000Z",
      };
      const adapter = createTargetBookingWebCheckoutAdapter({
        externalChanges: externalBookingChanges,
        connectionString: "postgres://unused",
        pool: pool as never,
        inventoryReservationPort: inventory.port,
      });
      const context = {
        ...decisionCommand({
          bookingId,
          changeRequestId: changeId,
          decision,
          note: null,
          idempotencyKey: `provider-${decision}`,
          requestId: `provider-${decision}`,
        }),
        actorUserId: "6fdb0d6a-aafb-44ee-83b0-2b070c33d46e",
      };
      await expect(
        decision === "accept"
          ? adapter.acceptChangeRequest(propertyId, bookingId, changeId, context)
          : adapter.declineChangeRequest(propertyId, bookingId, changeId, null, context),
      ).rejects.toMatchObject({
        statusCode: 409,
        message: "Airbnb change requests require a provider decision.",
      });
      expect(pool.changeRequest.status).toBe("pending");
      expect(inventory.state).toEqual({ releases: 0, reserves: 0 });
    },
  );
  it("checks an AI change's decline reason again at the Yes (VAY-2532 E)", async () => {
    const ai = {
      operationId: "aeaeaeae-0000-4000-8000-0000000000aa",
      organizationId: "aeaeaeae-0000-4000-8000-0000000000bb",
    };
    const decline = (note: string, aiChange: typeof ai | null, askedFirst = true) => {
      const pool = new LifecyclePool();
      pool.askedFirst = askedFirst;
      pool.changeRequest = {
        id: changeId,
        guestBookingId: bookingId,
        status: "pending",
        requestedChanges: {
          requestedCheckIn: "2026-08-15",
          requestedCheckOut: "2026-08-17",
          newTotal: 310,
          currency: "EUR",
        },
        decisionNote: null,
        decidedAt: null,
        createdAt: "2026-07-22T10:00:00.000Z",
      };
      const adapter = createTargetBookingWebCheckoutAdapter({
        externalChanges: externalBookingChanges,
        connectionString: "postgres://unused",
        pool: pool as never,
        inventoryReservationPort: inventoryPort().port,
      });
      const context = {
        ...decisionCommand({
          bookingId,
          changeRequestId: changeId,
          decision: "decline",
          note,
          idempotencyKey: "ai-decline",
          requestId: "ai-decline",
        }),
        actorUserId: "6fdb0d6a-aafb-44ee-83b0-2b070c33d46e",
        aiChange,
      };
      return {
        pool,
        result: adapter.declineChangeRequest(propertyId, bookingId, changeId, note, context),
      };
    };
    const linked = decline("Book other dates at https://example.test/offer", ai);
    await expect(linked.result).rejects.toMatchObject({
      statusCode: 422,
      code: "message_link_or_bank",
    });
    expect(linked.pool.changeRequest).toMatchObject({ status: "pending" });
    const plain = decline("We are fully booked that night.", ai);
    await expect(plain.result).resolves.toMatchObject({
      status: "declined",
      declineReason: "We are fully booked that night.",
    });
    // The asked-first check names the card's change, this request, hotel account and person.
    const asked = plain.pool.calls.find((call) => call.text.includes("platform.ai_operations"));
    expect(asked?.values).toEqual([
      ai.operationId,
      "booking_change_decline",
      ai.organizationId,
      propertyId,
      "6fdb0d6a-aafb-44ee-83b0-2b070c33d46e",
      "changeRequestId",
      changeId,
    ]);
    // Not the card a person said Yes to: nothing is decided.
    const unasked = decline("We are fully booked that night.", ai, false);
    await expect(unasked.result).rejects.toMatchObject({
      statusCode: 403,
      code: "delegation_refused",
    });
    expect(unasked.pool.changeRequest).toMatchObject({ status: "pending" });
    // A person's own reason is theirs, as before.
    const person = decline("Book other dates at https://example.test/offer", null);
    await expect(person.result).resolves.toMatchObject({ status: "declined" });
  });

  it("checks an AI change's answer to a guest's extras: the asked card, the reason, its own answer (VAY-2532 E3/E4)", async () => {
    const extrasId = "51c26768-bf64-4202-a41d-613621f6a8b7";
    const actorUserId = "6fdb0d6a-aafb-44ee-83b0-2b070c33d46e";
    const ai = {
      operationId: "aeaeaeae-0000-4000-8000-0000000000aa",
      organizationId: "aeaeaeae-0000-4000-8000-0000000000bb",
    };
    const LINK = "Book a taxi at https://example.test/taxi";
    const decide = (
      decision: "accept" | "decline",
      note: string | null,
      options: { askedFirst?: boolean; answered?: { actor: string; note: string | null } } = {},
    ) => {
      const pool = new LifecyclePool();
      pool.askedFirst = options.askedFirst ?? true;
      pool.extras = options.answered
        ? { id: extrasId, status: "declined", ...options.answered }
        : { id: extrasId, status: "pending", actor: null, note: null };
      const adapter = createTargetBookingWebCheckoutAdapter({
        externalChanges: externalBookingChanges,
        connectionString: "postgres://unused",
        pool: pool as never,
        inventoryReservationPort: inventoryPort().port,
      });
      const context = {
        ...decisionCommand({
          bookingId,
          changeRequestId: extrasId,
          decision,
          note,
          idempotencyKey: "ai-extras",
          requestId: "ai-extras",
        }),
        actorUserId,
        aiChange: ai,
      };
      return {
        pool,
        result: adapter.decideExtrasRequest!(
          propertyId,
          bookingId,
          extrasId,
          decision,
          note,
          context,
        ),
      };
    };
    const ran = (pool: LifecyclePool, statement: string) =>
      pool.calls.some((call) => call.text === statement);
    // Not the card a person said Yes to: nothing is decided.
    const unasked = decide("accept", null, { askedFirst: false });
    await expect(unasked.result).rejects.toMatchObject({
      statusCode: 403,
      code: "delegation_refused",
    });
    expect(ran(unasked.pool, "BEGIN")).toBe(false);
    // A reason with a link: refused, and the answer rolled back before any email.
    const linked = decide("decline", LINK);
    await expect(linked.result).rejects.toMatchObject({
      statusCode: 422,
      code: "message_link_or_bank",
    });
    expect([ran(linked.pool, "ROLLBACK"), ran(linked.pool, "COMMIT")]).toEqual([true, false]);
    // A plain reason is the answer, after the check named this card's change and request.
    const plain = decide("decline", "No driver is free that day.");
    await expect(plain.result).resolves.toMatchObject({
      id: extrasId,
      status: "declined",
      note: "No driver is free that day.",
    });
    expect(ran(plain.pool, "COMMIT")).toBe(true);
    expect(
      plain.pool.calls.find((call) => call.text.includes("platform.ai_operations"))?.values,
    ).toEqual([
      ai.operationId,
      "booking_extras_decline",
      ai.organizationId,
      propertyId,
      actorUserId,
      "requestId",
      extrasId,
    ]);
    // A retry gets its own answer back, without checking the reason again.
    const replay = decide("decline", LINK, { answered: { actor: actorUserId, note: LINK } });
    await expect(replay.result).resolves.toMatchObject({ status: "declined", note: LINK });
    // An answer given meanwhile with another reason, or by someone else, isn't this change's.
    for (const answered of [
      { actor: actorUserId, note: "We are fully booked." },
      { actor: "7fdb0d6a-aafb-44ee-83b0-2b070c33d46e", note: "No driver is free that day." },
    ]) {
      await expect(
        decide("decline", "No driver is free that day.", { answered }).result,
      ).rejects.toMatchObject({ statusCode: 409 });
    }
  });

  it.each(["accept", "decline"] as const)(
    "never lets an AI change %s a booking channel's request (VAY-2532 E)",
    async (decision) => {
      const pool = new LifecyclePool();
      pool.changeRequest = {
        id: changeId,
        guestBookingId: bookingId,
        status: "pending",
        requestedChanges: structuredClone(externallyManagedChangeFixture),
        decisionNote: null,
        decidedAt: null,
        createdAt: "2026-07-22T10:00:00.000Z",
      };
      const decide = vi.fn(async () => undefined);
      const adapter = createTargetBookingWebCheckoutAdapter({
        externalChanges: externalBookingChanges,
        airbnbAlterations: { decide },
        connectionString: "postgres://unused",
        pool: pool as never,
        inventoryReservationPort: inventoryPort().port,
      } as never);
      const context = {
        ...decisionCommand({
          bookingId,
          changeRequestId: changeId,
          decision,
          note: null,
          idempotencyKey: `ai-provider-${decision}`,
          requestId: `ai-provider-${decision}`,
        }),
        actorUserId: "6fdb0d6a-aafb-44ee-83b0-2b070c33d46e",
        aiChange: {
          operationId: "aeaeaeae-0000-4000-8000-0000000000aa",
          organizationId: "aeaeaeae-0000-4000-8000-0000000000bb",
        },
      };
      await expect(
        decision === "accept"
          ? adapter.acceptChangeRequest(propertyId, bookingId, changeId, context)
          : adapter.declineChangeRequest(propertyId, bookingId, changeId, null, context),
      ).rejects.toMatchObject({ statusCode: 409, code: "channel_change_request" });
      expect(decide).not.toHaveBeenCalled();
      expect(pool.changeRequest).toMatchObject({ status: "pending" });
      // A person's answer still goes to the channel.
      await adapter.acceptChangeRequest(propertyId, bookingId, changeId, {
        ...context,
        aiChange: null,
      });
      expect(decide).toHaveBeenCalledTimes(1);
    },
  );

  it("binds decline replay to the exact request and normalized decision note", async () => {
    const pool = new LifecyclePool();
    const inventory = inventoryPort();
    pool.changeRequest = {
      id: changeId,
      guestBookingId: bookingId,
      status: "pending",
      requestedChanges: {
        oldCheckIn: "2026-08-10",
        oldCheckOut: "2026-08-12",
        requestedCheckIn: "2026-08-15",
        requestedCheckOut: "2026-08-17",
        newTotal: 310,
        currency: "EUR",
      },
      decisionNote: null,
      decidedAt: null,
      createdAt: "2026-07-22T10:00:00.000Z",
    };
    const adapter = createTargetBookingWebCheckoutAdapter({
      externalChanges: externalBookingChanges,
      connectionString: "postgres://unused",
      pool: pool as never,
      inventoryReservationPort: inventory.port,
    });
    const context = {
      ...decisionCommand({
        bookingId,
        changeRequestId: changeId,
        decision: "decline" as const,
        note: "Dates are closed",
        idempotencyKey: "decline-idempotency",
        requestId: "decline-request",
      }),
      actorUserId: "6fdb0d6a-aafb-44ee-83b0-2b070c33d46e",
    };

    await expect(
      adapter.declineChangeRequest(propertyId, bookingId, changeId, "Dates are closed", context),
    ).resolves.toMatchObject({
      id: changeId,
      status: "declined",
      declineReason: "Dates are closed",
    });

    const laterChangeId = "27d0df4c-87b9-4a1c-9f43-e1d2314c6e59";
    pool.changeRequest = {
      id: laterChangeId,
      guestBookingId: bookingId,
      status: "pending",
      requestedChanges: {
        requestedCheckIn: "2026-08-20",
        requestedCheckOut: "2026-08-22",
        newTotal: 320,
        currency: "EUR",
      },
      decisionNote: null,
      decidedAt: null,
      createdAt: "2026-07-22T12:00:00.000Z",
    };

    await expect(
      adapter.declineChangeRequest(propertyId, bookingId, changeId, "Dates are closed", {
        ...context,
        requestId: "decline-retry-request",
        correlationId: "decline-retry-correlation",
      }),
    ).resolves.toMatchObject({ id: changeId, status: "declined" });
    expect(pool.changeRequest).toMatchObject({ id: laterChangeId, status: "pending" });

    await expect(
      adapter.declineChangeRequest(propertyId, bookingId, changeId, "Different note", {
        ...decisionCommand({
          bookingId,
          changeRequestId: changeId,
          decision: "decline",
          note: "Different note",
          idempotencyKey: "decline-idempotency",
          requestId: "decline-note-mismatch",
        }),
        actorUserId: context.actorUserId,
      }),
    ).rejects.toMatchObject({
      statusCode: 409,
      message: "Idempotency key was already used for a different request.",
    });
    expect(pool.changeRequest).toMatchObject({ id: laterChangeId, status: "pending" });
    expect(inventory.state).toEqual({ releases: 0, reserves: 0 });
  });

  it("fails closed for paid bookings before touching inventory", async () => {
    const pool = new LifecyclePool();
    const inventory = inventoryPort();
    pool.booking.paymentStatus = "paid";
    pool.changeRequest = {
      id: changeId,
      guestBookingId: bookingId,
      status: "pending",
      requestedChanges: {
        oldCheckIn: "2026-08-10",
        oldCheckOut: "2026-08-12",
        requestedCheckIn: "2026-08-15",
        requestedCheckOut: "2026-08-17",
        newTotal: 310,
        currency: "EUR",
      },
      decisionNote: null,
      decidedAt: null,
      createdAt: "2026-07-22T10:00:00.000Z",
    };
    const adapter = createTargetBookingWebCheckoutAdapter({
      externalChanges: externalBookingChanges,
      connectionString: "postgres://unused",
      pool: pool as never,
      inventoryReservationPort: inventory.port,
    });

    await expect(
      adapter.previewChangeRequest("hotel", bookingId, {
        guestEmail: "guest@example.test",
        checkIn: "2026-08-15",
        checkOut: "2026-08-17",
      }),
    ).resolves.toMatchObject({
      blocked: true,
      blockReason: "Paid bookings require a payment adjustment and cannot be changed online yet.",
    });

    await expect(
      adapter.acceptChangeRequest(propertyId, bookingId, changeId, {
        ...decisionCommand({
          bookingId,
          changeRequestId: changeId,
          decision: "accept",
          note: null,
          idempotencyKey: "paid-idempotency",
          requestId: "paid-request",
        }),
        actorUserId: "6fdb0d6a-aafb-44ee-83b0-2b070c33d46e",
      }),
    ).rejects.toMatchObject({ statusCode: 409 });
    expect(inventory.state).toEqual({ releases: 0, reserves: 0 });
  });
});
