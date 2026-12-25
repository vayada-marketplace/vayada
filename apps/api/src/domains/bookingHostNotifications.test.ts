import { describe, expect, it } from "vitest";

import {
  readAllKeys,
  buildHostNotificationFeed,
  closedRateReasons,
  doneableKeys,
  isHostNotificationKey,
  type BookingEventRow,
  type HostNotificationSources,
  type HostNotificationViewer,
} from "./bookingHostNotifications.js";

// VAY-2349: the Booking Admin bell's feed, built from the source rows.
const viewer: HostNotificationViewer = {
  userId: "50000000-0000-4000-8000-000000000005",
  organizationId: "10000000-0000-4000-8000-000000000001",
  canReadPromos: true,
  canReadGuestContact: true,
  retrySyncDomains: ["ari", "booking"],
  canOpenChannelManager: true,
  canOpenPmsBookings: true,
};

let eventNumber = 0;
function event(overrides: Partial<BookingEventRow> = {}): BookingEventRow {
  eventNumber += 1;
  return {
    eventId: `e${String(eventNumber).padStart(7, "0")}-0000-4000-8000-000000000000`,
    eventType: "guest_booking.created",
    lifecycleStatus: "confirmed",
    actorType: "guest",
    occurredAt: new Date("2026-10-25T09:00:00Z"),
    payload: {},
    bookingId: `b${String(eventNumber).padStart(7, "0")}-0000-4000-8000-000000000001`,
    reference: "VAY-ABC123",
    paymentStatus: "unpaid",
    cancellationReason: null,
    paymentMethod: "pay_at_property",
    hadHostDeadline: false,
    checkIn: "2027-02-13",
    checkOut: "2027-02-18",
    adults: 2,
    children: 0,
    roomCount: 1,
    totalAmount: "600.00",
    currency: "EUR",
    firstName: "Sarah",
    lastName: "Miller",
    email: "sarah@example.com",
    contactAccepted: false,
    roomName: "Deluxe Garden Room",
    ...overrides,
  };
}

function sources(overrides: Partial<HostNotificationSources> = {}): HostNotificationSources {
  return {
    timeZone: "Europe/Berlin",
    bookingEvents: [],
    syncStatuses: [],
    promos: [],
    members: [],
    readKeys: new Set(),
    doneKeys: new Set(),
    guestContactAlways: false,
    ...overrides,
  };
}

describe("Booking Admin notifications feed (VAY-2349)", () => {
  it("lists new, modified and cancelled bookings under Bookings with the booking's details", () => {
    const created = event();
    const moved = event({
      eventType: "guest_booking.host_dates_updated",
      actorType: "property_user",
      occurredAt: new Date("2026-10-25T10:00:00Z"),
      payload: { oldTotal: "240.00", newTotal: "360.00" },
    });
    const withdrawn = event({
      eventType: "guest_booking.withdrawn",
      occurredAt: new Date("2026-10-24T18:40:00Z"),
    });
    const feed = buildHostNotificationFeed(
      sources({ bookingEvents: [created, moved, withdrawn] }),
      viewer,
    );

    expect(feed.items.map((item) => [item.kind, item.category])).toEqual([
      ["booking_modified", "bookings"],
      ["booking_new", "bookings"],
      ["booking_cancelled", "bookings"],
    ]);
    expect(feed.items[0]!.booking).toMatchObject({
      change: { kind: "dates", previousTotal: "240.00", newTotal: "360.00" },
    });
    expect(feed.items[1]).toMatchObject({
      key: `booking-event:${created.eventId}`,
      occurredAt: "2026-10-25T09:00:00.000Z",
      read: false,
      booking: {
        reference: "VAY-ABC123",
        guestName: "Sarah Miller",
        guestEmail: null,
        roomName: "Deluxe Garden Room",
        checkIn: "2027-02-13",
        checkOut: "2027-02-18",
        totalAmount: "600.00",
        currency: "EUR",
        awaiting: null,
      },
    });
    expect(feed.items[2]!.booking).toMatchObject({ cancelledBy: "guest", cancelReason: null });
    expect(feed.unread).toEqual({ all: 3, bookings: 3, needsAction: 0, updates: 0 });
    expect(feed.badge).toBe("blue");
  });

  it("says what a new booking still waits for", () => {
    const feed = buildHostNotificationFeed(
      sources({
        bookingEvents: [
          event({
            bookingId: "b0000000-0000-4000-8000-000000000011",
            lifecycleStatus: "pending_payment",
            paymentMethod: "bank_transfer",
          }),
          event({
            bookingId: "b0000000-0000-4000-8000-000000000012",
            lifecycleStatus: "pending_payment",
            hadHostDeadline: true,
          }),
          // Accepted since: no longer waiting, whatever the event said then.
          event({ bookingId: "b0000000-0000-4000-8000-000000000013", hadHostDeadline: true }),
        ],
      }),
      viewer,
    );
    expect(feed.items.map((item) => item.booking!.awaiting)).toEqual([
      "payment",
      "acceptance",
      null,
    ]);
  });

  it("turns a missed bank transfer into a red Needs action item, and nothing else", () => {
    const missed = event({
      eventType: "guest_booking.expired",
      actorType: "system",
      lifecycleStatus: "expired",
      paymentMethod: "bank_transfer",
      cancellationReason: "pending_booking_expired",
    });
    const acceptedUnpaid = event({
      eventType: "guest_booking.canceled",
      actorType: "system",
      lifecycleStatus: "canceled",
      paymentMethod: "bank_transfer",
      cancellationReason: "accepted_payment_expired",
      contactAccepted: true,
    });
    // A request the hotel never answered also expires with pending_booking_expired.
    const unanswered = event({
      eventType: "guest_booking.expired",
      actorType: "system",
      lifecycleStatus: "expired",
      paymentMethod: "bank_transfer",
      cancellationReason: "pending_booking_expired",
      hadHostDeadline: true,
    });
    const feed = buildHostNotificationFeed(
      sources({ bookingEvents: [missed, acceptedUnpaid, unanswered] }),
      viewer,
    );
    const byKey = new Map(feed.items.map((item) => [item.key, item]));

    expect(byKey.get(`booking-event:${missed.eventId}`)).toMatchObject({
      kind: "payment_not_received",
      category: "needs_action",
      booking: { guestEmail: null },
    });
    // The guest's email shows only once the property may see it (accepted booking or fixed plan).
    expect(byKey.get(`booking-event:${acceptedUnpaid.eventId}`)).toMatchObject({
      kind: "payment_not_received",
      booking: { guestEmail: "sarah@example.com" },
    });
    expect(byKey.get(`booking-event:${unanswered.eventId}`)).toMatchObject({
      kind: "booking_cancelled",
      booking: { cancelledBy: "system", cancelReason: "request_expired" },
    });
    expect(feed.unread.needsAction).toBe(2);
    expect(feed.badge).toBe("red");

    const fixedPlan = buildHostNotificationFeed(
      sources({ bookingEvents: [missed], guestContactAlways: true }),
      viewer,
    );
    expect(fixedPlan.items[0]!.booking!.guestEmail).toBe("sarah@example.com");
    const noContact = buildHostNotificationFeed(
      sources({ bookingEvents: [acceptedUnpaid], guestContactAlways: true }),
      { ...viewer, canReadGuestContact: false },
    );
    expect(noContact.items[0]!.booking!.guestEmail).toBeNull();
  });

  it("marks needs-action items done for the whole team: done is read, and no longer red (VAY-2591)", () => {
    const missed = event({
      eventType: "guest_booking.expired",
      actorType: "system",
      lifecycleStatus: "expired",
      paymentMethod: "bank_transfer",
      cancellationReason: "pending_booking_expired",
    });
    const created = event();
    const missedKey = `booking-event:${missed.eventId}`;
    const createdKey = `booking-event:${created.eventId}`;
    const failing = {
      connectionId: "c0000000-0000-4000-8000-000000000001",
      domain: "ari" as const,
      lastAttemptAt: new Date("2026-10-25T11:00:00Z"),
      lastSuccessAt: null,
    };
    const promo = {
      id: "p0000000-0000-4000-8000-000000000001",
      code: "WELCOME10",
      validUntil: null,
      uses: 50,
      maxUses: 50,
      endingSince: null,
      limitReachedAt: new Date("2026-10-24T10:00:00Z"),
    };
    const promoKey = `promo-limit:${promo.id}:50`;
    const base = sources({ bookingEvents: [missed, created], promos: [promo] });
    const before = buildHostNotificationFeed(base, viewer);
    expect(before.items.every((item) => item.done === false)).toBe(true);
    expect(before.badge).toBe("red");

    // Only needs-action items can be done: never a booking, a team update or the sync card.
    const syncKey = buildHostNotificationFeed(sources({ syncStatuses: [failing] }), viewer)
      .syncAlert!.key;
    expect(
      doneableKeys(base, viewer, [missedKey, promoKey, createdKey, syncKey, "promo-limit:gone:1"]),
    ).toEqual([missedKey, promoKey]);
    // Promo codes stay out for people who may not read them.
    expect(doneableKeys(base, { ...viewer, canReadPromos: false }, [promoKey])).toEqual([]);

    const done = buildHostNotificationFeed(
      { ...base, doneKeys: new Set([missedKey, createdKey]) },
      viewer,
    );
    const byKey = new Map(done.items.map((item) => [item.key, item]));
    expect(byKey.get(missedKey)).toMatchObject({ done: true, read: true });
    // A done mark on something that doesn't need action changes nothing.
    expect(byKey.get(createdKey)).toMatchObject({ done: false, read: false });
    expect(done.unread).toEqual({ all: 2, bookings: 1, needsAction: 1, updates: 0 });
    expect(done.badge).toBe("blue");
    // Done items have their own 50 rows: 50 newer done items never push out one that still needs action.
    const many = Array.from({ length: 51 }, (_, index) =>
      event({
        eventType: "guest_booking.expired",
        actorType: "system",
        lifecycleStatus: "expired",
        paymentMethod: "bank_transfer",
        cancellationReason: "pending_booking_expired",
        occurredAt: new Date(Date.UTC(2026, 9, 25, 9, index)),
      }),
    );
    const open = many[0]!;
    const crowded = buildHostNotificationFeed(
      sources({
        bookingEvents: many,
        doneKeys: new Set(many.slice(1).map((row) => `booking-event:${row.eventId}`)),
      }),
      viewer,
    );
    expect(crowded.items.filter((item) => !item.done).map((item) => item.key)).toEqual([
      `booking-event:${open.eventId}`,
    ]);
    expect(crowded.items.filter((item) => item.done)).toHaveLength(50);
    // "Mark all read" leaves done items alone: they are read already.
    expect(
      readAllKeys({ ...base, doneKeys: new Set([missedKey]) }, viewer, {
        before: new Date("2026-10-26T00:00:00Z"),
        syncAlertKey: null,
      }),
    ).not.toContain(missedKey);
  });

  it("pins a failing channel sync until it recovers, as one item per failure episode", () => {
    const failing = {
      connectionId: "c0000000-0000-4000-8000-000000000001",
      domain: "ari" as const,
      lastAttemptAt: new Date("2026-10-25T14:50:00Z"),
      lastSuccessAt: new Date("2026-10-25T14:20:00Z"),
    };
    const feed = buildHostNotificationFeed(sources({ syncStatuses: [failing] }), viewer);
    expect(feed.syncAlert).toEqual({
      key: `channel-sync:${failing.connectionId}:ari.${failing.lastSuccessAt.getTime()}`,
      read: false,
      domains: ["ari"],
      failedAt: "2026-10-25T14:50:00.000Z",
      lastSuccessAt: "2026-10-25T14:20:00.000Z",
      canRetry: true,
      canViewDetails: true,
    });
    expect(feed.unread).toEqual({ all: 1, bookings: 0, needsAction: 1, updates: 0 });
    expect(feed.badge).toBe("red");

    const read = buildHostNotificationFeed(
      sources({ syncStatuses: [failing], readKeys: new Set([feed.syncAlert!.key]) }),
      { ...viewer, retrySyncDomains: [] },
    );
    expect(read.syncAlert).toMatchObject({ read: true, canRetry: false });
    expect(read.unread.all).toBe(0);
    // Read but still failing: the badge stays red until the sync recovers.
    expect(read.badge).toBe("red");
    expect(buildHostNotificationFeed(sources(), viewer).badge).toBe("none");

    // A later failure, after another success, is a new item.
    const again = buildHostNotificationFeed(
      sources({
        syncStatuses: [
          { ...failing, lastSuccessAt: new Date("2026-10-26T08:00:00Z") },
          { ...failing, domain: "booking", lastSuccessAt: null },
        ],
        readKeys: new Set([feed.syncAlert!.key]),
      }),
      viewer,
    );
    expect(again.syncAlert).toMatchObject({ read: false, domains: ["ari", "booking"] });
    expect(again.syncAlert!.lastSuccessAt).toBeNull();
    expect(again.syncAlert!.key).not.toBe(feed.syncAlert!.key);
  });

  it("lists ending and used-up promo codes only for people who may read promo codes", () => {
    const promos = [
      {
        id: "p0000000-0000-4000-8000-000000000001",
        code: "SUMMER25",
        validUntil: "2026-10-31",
        uses: 14,
        maxUses: 100,
        endingSince: new Date("2026-10-24T07:00:00Z"),
        limitReachedAt: null,
      },
      {
        id: "p0000000-0000-4000-8000-000000000002",
        code: "WELCOME10",
        validUntil: null,
        uses: 50,
        maxUses: 50,
        endingSince: null,
        limitReachedAt: new Date("2026-10-20T10:12:00Z"),
      },
    ];
    const feed = buildHostNotificationFeed(sources({ promos }), viewer);
    expect(feed.items).toEqual([
      expect.objectContaining({
        key: "promo-ending:p0000000-0000-4000-8000-000000000001:2026-10-31",
        kind: "promo_ending",
        category: "needs_action",
        promo: {
          id: promos[0]!.id,
          code: "SUMMER25",
          validUntil: "2026-10-31",
          uses: 14,
          maxUses: 100,
        },
      }),
      expect.objectContaining({
        key: "promo-limit:p0000000-0000-4000-8000-000000000002:50",
        kind: "promo_limit_reached",
      }),
    ]);
    expect(feed.badge).toBe("blue");

    const noPromos = { ...viewer, canReadPromos: false };
    expect(buildHostNotificationFeed(sources({ promos }), noPromos).items).toEqual([]);
    expect(
      readAllKeys(sources({ promos }), noPromos, { before: new Date(), syncAlertKey: null }),
    ).toEqual([]);
  });

  it("lists team members who joined under Updates", () => {
    const feed = buildHostNotificationFeed(
      sources({
        members: [
          {
            membershipId: "m0000000-0000-4000-8000-000000000001",
            joinedAt: new Date("2026-10-21T16:05:00Z"),
            name: "Anna Keller",
            role: "Front desk",
          },
        ],
      }),
      viewer,
    );
    expect(feed.items).toEqual([
      {
        key: "team-joined:m0000000-0000-4000-8000-000000000001",
        kind: "team_member_joined",
        category: "updates",
        occurredAt: "2026-10-21T16:05:00.000Z",
        read: false,
        done: false,
        member: { name: "Anna Keller", role: "Front desk" },
      },
    ]);
    expect(feed.unread.updates).toBe(1);
  });

  it("shows the newest 50 of each tab's kind, and counts every unread item of the 30 days", () => {
    const events = Array.from({ length: 60 }, (_, index) =>
      event({ occurredAt: new Date(Date.UTC(2026, 9, 25, 9, index)) }),
    );
    const members = [
      {
        membershipId: "m0000000-0000-4000-8000-000000000001",
        joinedAt: new Date("2026-10-01T10:00:00Z"),
        name: null,
        role: "front_desk",
      },
    ];
    const readKeys = new Set([`booking-event:${events[0]!.eventId}`]);
    const feed = buildHostNotificationFeed(
      sources({ bookingEvents: events, members, readKeys }),
      viewer,
      new Date("2026-10-25T12:00:00Z"),
    );
    // The older team member still shows under Updates, behind 50 newer bookings.
    expect(feed.items).toHaveLength(51);
    expect(feed.items.filter((item) => item.category === "bookings")).toHaveLength(50);
    expect(feed.items[0]!.occurredAt).toBe("2026-10-25T09:59:00.000Z");
    expect(feed.items.at(-1)!.member).toEqual({ name: null, role: "front_desk" });
    expect(feed.unread).toEqual({ all: 60, bookings: 59, needsAction: 0, updates: 1 });
    expect(feed.generatedAt).toBe("2026-10-25T12:00:00.000Z");
  });

  it("marks all as the person saw them: earlier items and the sync card they were shown", () => {
    const earlier = event({ occurredAt: new Date("2026-10-25T09:00:00Z") });
    const later = event({ occurredAt: new Date("2026-10-25T09:05:00Z") });
    const failing = {
      connectionId: "c0000000-0000-4000-8000-000000000001",
      domain: "ari" as const,
      lastAttemptAt: new Date("2026-10-25T08:50:00Z"),
      lastSuccessAt: null,
    };
    const all = sources({ bookingEvents: [earlier, later], syncStatuses: [failing] });
    const alertKey = buildHostNotificationFeed(all, viewer).syncAlert!.key;
    expect(
      readAllKeys(all, viewer, {
        before: new Date("2026-10-25T09:01:00Z"),
        syncAlertKey: alertKey,
      }),
    ).toEqual([`booking-event:${earlier.eventId}`, alertKey]);
    // A sync card that changed since (another failure) stays unread.
    expect(
      readAllKeys(all, viewer, {
        before: new Date("2026-10-25T09:10:00Z"),
        syncAlertKey: "channel-sync:other",
      }),
    ).toEqual([`booking-event:${later.eventId}`, `booking-event:${earlier.eventId}`]);
  });

  it("lists a card booking once it is authorised or paid, never the checkout before it", () => {
    const card = { paymentMethod: "card" };
    const requested = "b0000000-0000-4000-8000-0000000000c1";
    const instant = "b0000000-0000-4000-8000-0000000000c2";
    const abandoned = "b0000000-0000-4000-8000-0000000000c3";
    const at = (minute: number) => new Date(Date.UTC(2026, 9, 25, 9, minute));
    const feed = buildHostNotificationFeed(
      sources({
        bookingEvents: [
          event({ ...card, bookingId: requested, occurredAt: at(0) }),
          event({
            ...card,
            bookingId: requested,
            eventType: "guest_booking.payment_authorized",
            actorType: "system",
            lifecycleStatus: "pending_payment",
            paymentStatus: "authorized",
            hadHostDeadline: true,
            occurredAt: at(1),
          }),
          event({ ...card, bookingId: instant, occurredAt: at(2) }),
          event({
            ...card,
            bookingId: instant,
            eventType: "guest_booking.payment_received",
            actorType: "system",
            paymentStatus: "paid",
            occurredAt: at(3),
          }),
          // Never paid: its checkout and its expiry stay out.
          event({ ...card, bookingId: abandoned, occurredAt: at(4) }),
          event({
            ...card,
            bookingId: abandoned,
            eventType: "guest_booking.expired",
            actorType: "system",
            lifecycleStatus: "expired",
            cancellationReason: "pending_booking_expired",
            occurredAt: at(34),
          }),
          // A bank transfer marked received by the hotel isn't a new booking.
          event({
            eventType: "guest_booking.payment_received",
            actorType: "property_user",
            paymentMethod: "bank_transfer",
            occurredAt: at(40),
          }),
        ],
      }),
      viewer,
    );
    expect(feed.items.map((item) => [item.kind, item.booking!.id, item.booking!.awaiting])).toEqual(
      [
        ["booking_new", instant, null],
        ["booking_new", requested, "acceptance"],
      ],
    );
  });

  it("offers Retry sync only for syncs the person can rerun", () => {
    const rows = [
      {
        connectionId: "c0000000-0000-4000-8000-000000000001",
        domain: "ari" as const,
        lastAttemptAt: new Date("2026-10-25T14:50:00Z"),
        lastSuccessAt: null,
      },
      {
        connectionId: "c0000000-0000-4000-8000-000000000001",
        domain: "booking" as const,
        lastAttemptAt: new Date("2026-10-25T14:50:00Z"),
        lastSuccessAt: null,
      },
    ];
    const retry = (domains: ("ari" | "booking")[]) =>
      buildHostNotificationFeed(sources({ syncStatuses: rows }), {
        ...viewer,
        retrySyncDomains: domains,
      }).syncAlert!.canRetry;
    expect(retry(["ari", "booking"])).toBe(true);
    expect(retry(["ari"])).toBe(false);
    expect(retry([])).toBe(false);
  });

  it("says whether View booking may open the booking in PMS (VAY-2480)", () => {
    expect(buildHostNotificationFeed(sources(), viewer).canOpenPmsBookings).toBe(true);
    expect(
      buildHostNotificationFeed(sources(), { ...viewer, canOpenPmsBookings: false })
        .canOpenPmsBookings,
    ).toBe(false);
  });

  it("lists Concierge's alerts under Needs action, each for whom may act on it (VAY-2552)", () => {
    const handedOverAt = new Date("2026-10-25T11:00:00Z");
    const endedAt = new Date("2026-10-25T08:00:00Z");
    const accessEndsAt = new Date("2026-11-05T09:00:00Z");
    const all = sources({
      conciergeHandovers: [
        {
          conversationId: "d0000000-0000-4000-8000-000000000001",
          handedOverAt,
          reason: "templates_only",
          guestUsername: "lukas.travels",
          // A name that tries to turn the line around keeps to one plain line.
          guestName: "Lukas\u202eBerger\n",
          // What Concierge read (VAY-2544).
          request: { stay: { checkIn: "2027-01-02", checkOut: "2027-01-06" }, adults: 2 },
        },
      ],
      conciergeConnections: [
        {
          connectionId: "c0000000-0000-4000-8000-000000000009",
          kind: "lost",
          occurredAt: endedAt,
          username: "kalanivillas",
          reason: "data_access_expired",
          accessEndsAt: null,
        },
        {
          connectionId: "c0000000-0000-4000-8000-000000000008",
          kind: "reconnect",
          occurredAt: new Date("2026-10-22T09:00:00Z"),
          username: "kalanivillas",
          reason: null,
          accessEndsAt,
        },
      ],
    });
    const concierge = { ...viewer, conciergeHandovers: true, conciergeConnection: true };
    const feed = buildHostNotificationFeed(all, concierge);
    expect(feed.items.map((item) => [item.key, item.kind, item.category, item.read])).toEqual([
      [
        `concierge-handover:d0000000-0000-4000-8000-000000000001:${handedOverAt.getTime()}`,
        "concierge_handover",
        "needs_action",
        false,
      ],
      [
        `concierge-lost:c0000000-0000-4000-8000-000000000009:${endedAt.getTime()}`,
        "concierge_connection_lost",
        "needs_action",
        false,
      ],
      [
        `concierge-reconnect:c0000000-0000-4000-8000-000000000008:${accessEndsAt.getTime()}`,
        "concierge_reconnect",
        "needs_action",
        false,
      ],
    ]);
    for (const item of feed.items) expect(isHostNotificationKey(item.key)).toBe(true);
    expect(feed.items.map((item) => item.concierge)).toEqual([
      {
        username: "lukas.travels",
        guestName: "Lukas Berger",
        reason: "templates_only",
        accessEndsAt: null,
        askedAbout: {
          checkIn: "2027-01-02",
          checkOut: "2027-01-06",
          month: null,
          nights: null,
          adults: 2,
          children: null,
          guests: null,
        },
      },
      {
        username: "kalanivillas",
        guestName: null,
        reason: "data_access_expired",
        accessEndsAt: null,
        askedAbout: null,
      },
      {
        username: "kalanivillas",
        guestName: null,
        reason: null,
        accessEndsAt: accessEndsAt.toISOString(),
        askedAbout: null,
      },
    ]);
    expect(feed.unread).toEqual({ all: 3, bookings: 0, needsAction: 3, updates: 0 });
    expect(feed.badge).toBe("blue");

    // Done for the team; each needs action, so each can be marked done.
    const keys = feed.items.map((item) => item.key);
    expect(doneableKeys(all, concierge, keys)).toEqual(keys);
    const done = buildHostNotificationFeed({ ...all, doneKeys: new Set(keys) }, concierge);
    expect(done.items.every((item) => item.done && item.read)).toBe(true);

    // Without guest contact access the guest's username stays hidden, as in the PMS Inbox; the hotel's
    // own account still shows.
    const noContact = buildHostNotificationFeed(all, { ...concierge, canReadGuestContact: false });
    expect(noContact.items.map((item) => item.concierge?.username)).toEqual([
      null,
      "kalanivillas",
      "kalanivillas",
    ]);
    expect(noContact.items[0]?.concierge?.guestName).toBe("Lukas Berger");

    // Without the permissions they need, they aren't listed.
    expect(buildHostNotificationFeed(all, viewer).items).toEqual([]);
    expect(
      buildHostNotificationFeed(all, { ...viewer, conciergeHandovers: true }).items.map(
        (item) => item.kind,
      ),
    ).toEqual(["concierge_handover"]);
    expect(
      buildHostNotificationFeed(all, { ...viewer, conciergeConnection: true }).items.map(
        (item) => item.kind,
      ),
    ).toEqual(["concierge_connection_lost", "concierge_reconnect"]);
  });

  it("never lets Concierge's handovers push a missed payment out of Needs action (VAY-2552)", () => {
    const missed = event({
      eventType: "guest_booking.expired",
      actorType: "system",
      lifecycleStatus: "expired",
      cancellationReason: "accepted_payment_expired",
      paymentMethod: "bank_transfer",
      occurredAt: new Date("2026-10-15T09:00:00Z"),
    });
    const conciergeHandovers = Array.from({ length: 60 }, (_, index) => ({
      conversationId: `d0000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
      handedOverAt: new Date(Date.UTC(2026, 9, 20, index)),
      reason: "templates_only",
      guestUsername: null,
      guestName: null,
      request: null,
    }));
    const feed = buildHostNotificationFeed(
      sources({ bookingEvents: [missed], conciergeHandovers }),
      { ...viewer, conciergeHandovers: true },
    );
    expect(feed.items.filter((item) => item.kind === "concierge_handover")).toHaveLength(50);
    expect(feed.items.at(-1)?.kind).toBe("payment_not_received");
    expect(feed.unread.needsAction).toBe(61);
    expect(feed.badge).toBe("red");
  });

  it("accepts only well-formed keys", () => {
    for (const key of [
      "booking-event:e0000001-0000-4000-8000-000000000000",
      "promo-ending:p0000000-0000-4000-8000-000000000001:2026-10-31",
      "channel-sync:c0000000-0000-4000-8000-000000000001:ari.1792893600000:booking.never",
    ])
      expect(isHostNotificationKey(key)).toBe(true);
    for (const key of [
      "",
      "booking-event:",
      "Booking:1",
      "booking-event:a b",
      42,
      null,
      "x:" + "a".repeat(201),
    ])
      expect(isHostNotificationKey(key)).toBe(false);
  });

  describe("a live rate closed on Booking.com and Airbnb (VAY-2697)", () => {
    it("reads only the reasons that close a rate, each once, in a fixed order", () => {
      expect(
        closedRateReasons(
          "5 offer target(s) not delivered: offer_update_failed_rate_rejected, offer_closed_fewer_guests, offer_more_guests_not_sold, offer_closed_meals_changed, offer_closed_meals_changed",
        ),
      ).toEqual(["meals", "guests", "failed"]);
      expect(
        closedRateReasons("1 offer target(s) not delivered: offer_closed_currency_changed"),
      ).toEqual(["currency"]);
      for (const message of [
        null,
        "",
        "2 offer target(s) not delivered: offer_more_guests_not_sold, offer_meals_updating",
        "1 offer target(s) not delivered: initial_ari_uploading",
      ])
        expect(closedRateReasons(message), String(message)).toEqual([]);
    });

    it("is one To do item per connection, keyed by its reasons, done for the team", () => {
      const row = {
        connectionId: "c0000000-0000-4000-8000-000000000001",
        message:
          "2 offer target(s) not delivered: offer_closed_meals_changed, offer_meals_updating",
        reportedAt: new Date("2026-10-25T09:00:00Z"),
      };
      const feed = buildHostNotificationFeed(sources({ closedRates: [row] }), viewer);
      expect(feed.items).toEqual([
        {
          key: `rate-closed:${row.connectionId}:meals`,
          kind: "channel_rate_closed",
          category: "needs_action",
          occurredAt: "2026-10-25T09:00:00.000Z",
          read: false,
          done: false,
          closedRates: { reasons: ["meals"], canViewDetails: viewer.canOpenChannelManager },
        },
      ]);
      expect(feed.unread.needsAction).toBe(1);
      expect(feed.badge).toBe("blue");
      const done = buildHostNotificationFeed(
        sources({ closedRates: [row], doneKeys: new Set([feed.items[0]!.key]) }),
        viewer,
      );
      expect(done.items[0]).toMatchObject({ done: true, read: true });
      expect(
        buildHostNotificationFeed(
          sources({
            closedRates: [
              { ...row, message: "1 offer target(s) not delivered: offer_more_guests_not_sold" },
            ],
          }),
          viewer,
        ).items,
      ).toEqual([]);
    });
  });
});

// VAY-2744: the Channel manager page's open problems, in both bells, for those who may open the page.
describe("channel problems in the bell", () => {
  const problem = {
    id: "a0000000-0000-4000-8000-000000000001",
    eventType: "booking_not_imported",
    channel: "BookingCom",
    roomTypeName: "3BR Villa",
    dateFrom: "2026-12-31",
    dateTo: "2027-01-01",
    reference: "BDC-1",
    errorType: "operational_inventory_unavailable",
    // Older than the bell's 30 days: an open problem still shows.
    firstOccurredAt: "2026-09-30T10:00:00.000Z",
    acknowledgedAt: null,
    recoveryRound: 0,
    recoveryRunning: false,
  };
  const key = `channel-problem:${problem.id}`;
  const asking = { ...viewer, channelProblems: true };

  it("lists every open problem under Needs action, red and counted until it is solved, read or not", () => {
    const feed = buildHostNotificationFeed(sources({ channelProblems: [problem] }), {
      ...viewer,
      canSolveChannelProblems: true,
      channelProblems: true,
    });
    expect(feed.items).toEqual([
      {
        key,
        kind: "channel_problem",
        category: "needs_action",
        occurredAt: problem.firstOccurredAt,
        read: false,
        done: false,
        channelProblem: { ...problem, canSolve: true },
      },
    ]);
    expect(isHostNotificationKey(key)).toBe(true);
    expect(feed.unread).toEqual({ all: 1, bookings: 0, needsAction: 1, updates: 0 });
    expect(feed.badge).toBe("red");
    const read = buildHostNotificationFeed(
      sources({ channelProblems: [problem], readKeys: new Set([key]) }),
      asking,
    );
    expect(read.items[0]).toMatchObject({ read: true, channelProblem: { canSolve: false } });
    expect(read.unread.all).toBe(1);
    expect(read.badge).toBe("red");
    // Solved (no longer among the open problems): no item and no badge from it.
    expect(buildHostNotificationFeed(sources({ channelProblems: [] }), asking).badge).toBe("none");
    // A bell from before VAY-2744 doesn't ask: it couldn't show them, so no red badge either.
    expect(
      buildHostNotificationFeed(sources({ channelProblems: [problem] }), viewer),
    ).toMatchObject({
      items: [],
      badge: "none",
    });
  });

  it("shows nothing to those who may not open the Channel manager", () => {
    const feed = buildHostNotificationFeed(sources({ channelProblems: [problem] }), {
      ...viewer,
      canOpenChannelManager: false,
      canSolveChannelProblems: true,
      channelProblems: true,
    });
    expect(feed.items).toEqual([]);
    expect(feed.badge).toBe("none");
  });

  it("is never Mark as done, and has its own list room, counting every open problem", () => {
    expect(doneableKeys(sources({ channelProblems: [problem] }), asking, [key])).toEqual([]);
    const many = Array.from({ length: 60 }, (_, index) => ({
      ...problem,
      id: `a0000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    }));
    const feed = buildHostNotificationFeed(sources({ channelProblems: many }), asking);
    expect(feed.items.filter((item) => item.kind === "channel_problem")).toHaveLength(50);
    expect(feed.unread.needsAction).toBe(60);
  });
});
