import type { LinkedResource, PermissionKey, ProductEntitlement } from "@vayada/backend-auth";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  actorUserId,
  now,
  organizationId,
  otherPropertyId,
  propertyId,
} from "./bookingGuestPolicyTestFixtures.js";
import type {
  BookingHostNotificationsRepository,
  HostNotificationFeed,
} from "./domains/bookingHostNotifications.js";
import { registerBookingHostNotificationRoutes } from "./routes/bookingHostNotifications.js";

// VAY-2349: Booking Admin's notifications bell.
const feed: HostNotificationFeed = {
  generatedAt: "2026-10-25T12:00:00.000Z",
  timeZone: "Europe/Berlin",
  items: [],
  syncAlert: null,
  unread: { all: 0, bookings: 0, needsAction: 0, updates: 0 },
  badge: "none",
  canOpenPmsBookings: false,
};
const key = "booking-event:e0000001-0000-4000-8000-000000000000";

describe("Booking Admin notification routes", () => {
  let app: FastifyInstance | null = null;
  afterEach(async () => {
    await app?.close();
    app = null;
  });
  const url = `/properties/${propertyId}/notifications`;
  const headers = { authorization: "Bearer valid-token" };

  it("reads the property's feed for the signed-in person, with what they may see", async () => {
    const repository = repositoryFake();
    app = await routeApp(repository, {
      permissions: [
        "booking.reservation.read",
        "booking.promos.read",
        "pms.operations.manage",
        "pms.operations.read",
        "pms.reservation.read",
      ],
      pms: true,
      syncRetryDomains: ["ari"],
    });

    const read = await app.inject({ method: "GET", url, headers });
    expect(read.statusCode).toBe(200);
    expect(read.headers["cache-control"]).toBe("private, no-store");
    expect(read.json()).toEqual(feed);
    expect(repository.read).toHaveBeenCalledWith(propertyId, {
      userId: actorUserId,
      organizationId,
      canReadPromos: true,
      canReadGuestContact: false,
      retrySyncDomains: ["ari"],
      canOpenChannelManager: true,
      // VAY-2744: Retry import's people (here the price sync's) mark channel problems as solved.
      canSolveChannelProblems: true,
      canOpenPmsBookings: true,
      conciergeHandovers: false,
      conciergeConnection: false,
      channelProblems: false,
    });
    // VAY-2744: a bell that shows channel problems asks for them.
    await app.inject({ method: "GET", url: `${url}?channelProblems=1`, headers });
    expect(repository.read).toHaveBeenLastCalledWith(
      propertyId,
      expect.objectContaining({ channelProblems: true, canSolveChannelProblems: true }),
    );
    await app.close();

    // Retry sync and opening bookings in PMS need the PMS permission and the PMS product for this property.
    app = await routeApp(repository, {
      permissions: [
        "booking.reservation.read",
        "pms.guest_contact.read",
        "pms.operations.manage",
        "pms.reservation.read",
      ],
      syncRetryDomains: ["ari"],
    });
    expect((await app.inject({ method: "GET", url, headers })).statusCode).toBe(200);
    expect(repository.read).toHaveBeenLastCalledWith(propertyId, {
      userId: actorUserId,
      organizationId,
      canReadPromos: false,
      canReadGuestContact: true,
      retrySyncDomains: [],
      canOpenChannelManager: false,
      canSolveChannelProblems: false,
      canOpenPmsBookings: false,
      conciergeHandovers: false,
      conciergeConnection: false,
      channelProblems: false,
    });
    await app.close();

    // VAY-2480: PMS for this property, but not its bookings.
    app = await routeApp(repository, {
      permissions: ["booking.reservation.read", "pms.operations.read"],
      pms: true,
    });
    expect((await app.inject({ method: "GET", url, headers })).statusCode).toBe(200);
    expect(repository.read).toHaveBeenLastCalledWith(
      propertyId,
      expect.objectContaining({ canOpenChannelManager: true, canOpenPmsBookings: false }),
    );
  });

  it("lets a Hotel Admin retry the price sync and open the Channel manager, never the booking sync (VAY-2625)", async () => {
    const repository = repositoryFake();
    app = await routeApp(repository, {
      permissions: ["pms.reservation.read", "pms.rooms_rates.manage", "pms.channel_manager.read"],
      pms: true,
      syncRetryDomains: ["ari", "booking"],
    });
    expect((await app.inject({ method: "GET", url, headers })).statusCode).toBe(200);
    expect(repository.read).toHaveBeenLastCalledWith(
      propertyId,
      expect.objectContaining({ retrySyncDomains: ["ari"], canOpenChannelManager: true }),
    );
    await app.close();

    // Without Rooms & Rates: no Retry sync, and without the Channel manager permission no "View details".
    app = await routeApp(repository, {
      permissions: ["pms.reservation.read", "pms.rooms_rates.read"],
      pms: true,
      syncRetryDomains: ["ari", "booking"],
    });
    expect((await app.inject({ method: "GET", url, headers })).statusCode).toBe(200);
    expect(repository.read).toHaveBeenLastCalledWith(
      propertyId,
      expect.objectContaining({ retrySyncDomains: [], canOpenChannelManager: false }),
    );
    await app.close();

    // The owner keeps both syncs.
    app = await routeApp(repository, {
      permissions: ["booking.reservation.read", "pms.operations.manage", "pms.reservation.read"],
      pms: true,
      syncRetryDomains: ["ari", "booking"],
    });
    expect((await app.inject({ method: "GET", url, headers })).statusCode).toBe(200);
    expect(repository.read).toHaveBeenLastCalledWith(
      propertyId,
      expect.objectContaining({ retrySyncDomains: ["ari", "booking"] }),
    );
  });

  it("opens the bell to a Hotel Admin who may read the property's PMS bookings (VAY-2614)", async () => {
    const repository = repositoryFake();
    const hotelAdmin = [
      "booking.settings.read",
      "booking.design.read",
      "pms.reservation.read",
      "pms.guest_contact.read",
    ];
    app = await routeApp(repository, { permissions: hotelAdmin, pms: true });
    expect((await app.inject({ method: "GET", url, headers })).statusCode).toBe(200);
    expect(repository.read).toHaveBeenLastCalledWith(propertyId, {
      userId: actorUserId,
      organizationId,
      canReadPromos: false,
      canReadGuestContact: true,
      retrySyncDomains: [],
      canOpenChannelManager: false,
      canSolveChannelProblems: false,
      canOpenPmsBookings: true,
      conciergeHandovers: false,
      conciergeConnection: false,
      channelProblems: false,
    });
    expect(
      (
        await app.inject({
          method: "POST",
          url: `${url}/read`,
          headers,
          payload: { keys: [key] },
        })
      ).statusCode,
    ).toBe(204);
    for (const [path, payload] of [
      ["done", { keys: [key] }],
      ["unread", { keys: [key] }],
      ["read-all", { before: feed.generatedAt }],
    ] as const)
      expect(
        (await app.inject({ method: "POST", url: `${url}/${path}`, headers, payload })).statusCode,
      ).toBe(204);
    expect(repository.markDone).toHaveBeenCalledWith(
      propertyId,
      expect.objectContaining({ userId: actorUserId }),
      [key],
    );
    await app.close();

    // Without PMS for this property, PMS bookings access doesn't open the bell.
    repository.read.mockClear();
    app = await routeApp(repository, { permissions: hotelAdmin });
    expect((await app.inject({ method: "GET", url, headers })).statusCode).toBe(403);
    expect(repository.read).not.toHaveBeenCalled();
  });

  it("lists Concierge's alerts on its hotels only, for whom may act on them (VAY-2552)", async () => {
    const repository = repositoryFake();
    const flags = () => {
      const viewer = repository.read.mock.lastCall![1];
      return [viewer.conciergeHandovers, viewer.conciergeConnection];
    };
    const owner = [
      "booking.reservation.read",
      "booking.settings.manage",
      "pms.inbox.read",
      "pms.inbox.reply",
    ];
    const concierge = new Set([propertyId.toUpperCase()]);
    app = await routeApp(repository, { permissions: owner, pms: true, concierge });
    expect((await app.inject({ method: "GET", url, headers })).statusCode).toBe(200);
    expect(flags()).toEqual([true, true]);
    await app.close();

    // Staff who read the Inbox see the handovers; reconnecting needs the Concierge page's permissions.
    app = await routeApp(repository, {
      permissions: ["pms.reservation.read", "pms.inbox.read", "pms.inbox.reply"],
      pms: true,
      concierge,
    });
    expect((await app.inject({ method: "GET", url, headers })).statusCode).toBe(200);
    expect(flags()).toEqual([true, false]);
    await app.close();

    // Without the PMS for this hotel there's no Inbox.
    app = await routeApp(repository, { permissions: owner, concierge });
    expect((await app.inject({ method: "GET", url, headers })).statusCode).toBe(200);
    expect(flags()).toEqual([false, false]);
    await app.close();

    // Another hotel, or Concierge off.
    app = await routeApp(repository, {
      permissions: owner,
      pms: true,
      concierge: new Set([otherPropertyId]),
    });
    expect((await app.inject({ method: "GET", url, headers })).statusCode).toBe(200);
    expect(flags()).toEqual([false, false]);
    await app.close();
    app = await routeApp(repository, { permissions: owner, pms: true });
    expect((await app.inject({ method: "GET", url, headers })).statusCode).toBe(200);
    expect(flags()).toEqual([false, false]);
  });

  it("marks notifications read, one by one or all at once", async () => {
    const repository = repositoryFake();
    app = await routeApp(repository);

    const one = await app.inject({
      method: "POST",
      url: `${url}/read`,
      headers,
      payload: { keys: [key] },
    });
    expect(one.statusCode).toBe(204);
    expect(repository.markRead).toHaveBeenCalledWith(propertyId, actorUserId, [key]);

    const all = await app.inject({
      method: "POST",
      url: `${url}/read-all`,
      headers,
      payload: { before: "2026-10-25T12:00:00.000Z", syncAlertKey: "channel-sync:c:ari.1" },
    });
    expect(all.statusCode).toBe(204);
    expect(repository.markAllRead).toHaveBeenCalledWith(
      propertyId,
      expect.objectContaining({ userId: actorUserId, organizationId }),
      { before: new Date("2026-10-25T12:00:00.000Z"), syncAlertKey: "channel-sync:c:ari.1" },
    );
    for (const payload of [{}, { before: "yesterday" }, { before: feed.generatedAt, extra: 1 }])
      expect(
        (await app.inject({ method: "POST", url: `${url}/read-all`, headers, payload })).statusCode,
      ).toBe(400);

    repository.markRead.mockClear();
    for (const payload of [
      {},
      { keys: [] },
      { keys: ["not a key"] },
      { keys: [key], propertyId },
      { keys: Array.from({ length: 101 }, () => key) },
    ])
      expect(
        (await app.inject({ method: "POST", url: `${url}/read`, headers, payload })).statusCode,
      ).toBe(400);
    expect(repository.markRead).not.toHaveBeenCalled();
  });

  it("marks a notification unread, or done for the whole team (VAY-2591)", async () => {
    const repository = repositoryFake();
    app = await routeApp(repository);

    const unread = await app.inject({
      method: "POST",
      url: `${url}/unread`,
      headers,
      payload: { keys: [key] },
    });
    expect(unread.statusCode).toBe(204);
    expect(repository.markUnread).toHaveBeenCalledWith(
      propertyId,
      expect.objectContaining({ userId: actorUserId, organizationId }),
      [key],
    );

    const done = await app.inject({
      method: "POST",
      url: `${url}/done`,
      headers,
      payload: { keys: [key] },
    });
    expect(done.statusCode).toBe(204);
    expect(done.headers["cache-control"]).toBe("no-store");
    // The person's view decides what they may mark done (their promo permission, for one).
    expect(repository.markDone).toHaveBeenCalledWith(
      propertyId,
      expect.objectContaining({ userId: actorUserId, organizationId, canReadPromos: false }),
      [key],
    );

    // Nothing that needs action under those keys now: a booking, a team update, the sync card, an old item.
    repository.markDone.mockResolvedValueOnce([]);
    const nothing = await app.inject({
      method: "POST",
      url: `${url}/done`,
      headers,
      payload: { keys: ["team-joined:m1"] },
    });
    expect(nothing.statusCode).toBe(404);
    expect(nothing.json()).toEqual({ code: "notification_not_found" });

    repository.markUnread.mockClear();
    repository.markDone.mockClear();
    for (const path of ["unread", "done"])
      for (const payload of [
        {},
        { keys: [] },
        { keys: ["not a key"] },
        { keys: [key], propertyId },
        { keys: Array.from({ length: 101 }, () => key) },
      ]) {
        const response = await app.inject({
          method: "POST",
          url: `${url}/${path}`,
          headers,
          payload,
        });
        expect(response.statusCode).toBe(400);
        expect(response.json()).toEqual({ code: "invalid_notification_keys" });
      }
    expect(repository.markUnread).not.toHaveBeenCalled();
    expect(repository.markDone).not.toHaveBeenCalled();

    repository.markUnread.mockRejectedValueOnce(new Error("database down"));
    repository.markDone.mockRejectedValueOnce(new Error("database down"));
    for (const path of ["unread", "done"])
      expect(
        (
          await app.inject({
            method: "POST",
            url: `${url}/${path}`,
            headers,
            payload: { keys: [key] },
          })
        ).statusCode,
      ).toBe(503);
  });

  it("answers 404 for a missing property and 503 when the database fails", async () => {
    const repository = repositoryFake();
    app = await routeApp(repository);
    repository.read.mockResolvedValueOnce(null);
    expect((await app.inject({ method: "GET", url, headers })).statusCode).toBe(404);
    repository.read.mockRejectedValueOnce(new Error("database down"));
    const failed = await app.inject({ method: "GET", url, headers });
    expect(failed.statusCode).toBe(503);
    expect(failed.json()).toEqual({ code: "notifications_unavailable" });
    repository.markAllRead.mockRejectedValueOnce(new Error("database down"));
    expect(
      (
        await app.inject({
          method: "POST",
          url: `${url}/read-all`,
          headers,
          payload: { before: feed.generatedAt },
        })
      ).statusCode,
    ).toBe(503);
  });

  it("needs a signed-in member who may read the property's reservations", async () => {
    const repository = repositoryFake();
    app = await routeApp(repository);
    expect((await app.inject({ method: "GET", url })).statusCode).toBe(401);
    expect(
      (await app.inject({ method: "GET", url: "/properties/not-a-uuid/notifications", headers }))
        .statusCode,
    ).toBe(400);
    await app.close();

    app = await routeApp(repository, { permissions: ["booking.settings.read"] });
    expect((await app.inject({ method: "GET", url, headers })).statusCode).toBe(403);
    expect(
      (
        await app.inject({
          method: "POST",
          url: `${url}/read`,
          headers,
          payload: { keys: [key] },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: "POST",
          url: `${url}/read-all`,
          headers,
          payload: { before: feed.generatedAt },
        })
      ).statusCode,
    ).toBe(403);
    for (const path of ["unread", "done"]) {
      expect(
        (
          await app.inject({
            method: "POST",
            url: `${url}/${path}`,
            headers,
            payload: { keys: [key] },
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (await app.inject({ method: "POST", url: `${url}/${path}`, payload: { keys: [key] } }))
          .statusCode,
      ).toBe(401);
    }
    expect(repository.read).not.toHaveBeenCalled();
    expect(repository.markRead).not.toHaveBeenCalled();
    expect(repository.markUnread).not.toHaveBeenCalled();
    expect(repository.markDone).not.toHaveBeenCalled();
    expect(repository.markAllRead).not.toHaveBeenCalled();
  });

  it("refuses a property the member isn't assigned to", async () => {
    const repository = repositoryFake();
    app = await routeApp(repository, { assignedPropertyIds: [otherPropertyId] });
    expect((await app.inject({ method: "GET", url, headers })).statusCode).toBe(403);
    expect(
      (
        await app.inject({
          method: "POST",
          url: `${url}/done`,
          headers,
          payload: { keys: [key] },
        })
      ).statusCode,
    ).toBe(403);
    expect(repository.read).not.toHaveBeenCalled();
    expect(repository.markDone).not.toHaveBeenCalled();
  });
});

function repositoryFake() {
  return {
    read: vi.fn<BookingHostNotificationsRepository["read"]>(async () => feed),
    markRead: vi.fn<BookingHostNotificationsRepository["markRead"]>(async () => {}),
    markUnread: vi.fn<BookingHostNotificationsRepository["markUnread"]>(async () => {}),
    markDone: vi.fn<BookingHostNotificationsRepository["markDone"]>(
      async (_property, _viewer, keys) => [...keys],
    ),
    markAllRead: vi.fn<BookingHostNotificationsRepository["markAllRead"]>(async () => {}),
  };
}

async function routeApp(
  repository: BookingHostNotificationsRepository,
  options: {
    permissions?: readonly string[];
    pms?: boolean;
    syncRetryDomains?: ("ari" | "booking")[];
    assignedPropertyIds?: string[];
    concierge?: ReadonlySet<string>;
  } = {},
) {
  const permissions = (options.permissions ?? ["booking.reservation.read"]) as PermissionKey[];
  const app = Fastify({ logger: false });
  app.decorateRequest("authContext", null);
  app.addHook("onRequest", async (request) => {
    if (request.headers.authorization !== "Bearer valid-token") return;
    request.authContext = {
      actor: {
        internalUserId: actorUserId,
        providerIdentity: { provider: "workos", providerUserId: "user_staff" },
        email: "staff@example.com",
        status: "active",
      },
      selectedOrganization: { organizationId, kind: "hotel_group", status: "active" },
      membership: {
        membershipId: "723e4567-e89b-42d3-a456-426614174000",
        status: "active",
        roleKey: "hotel_manager",
        workosRoleSlugs: ["hotel_admin"],
        permissions,
      },
      linkedResources: links(options.pms === true),
      entitlements: entitlements(options.pms === true),
      locale: "en",
      currency: "EUR",
      audit: {
        requestId: "request-1",
        correlationId: "correlation-1",
        source: "api",
        receivedAt: now,
      },
    };
  });
  await app.register(registerBookingHostNotificationRoutes, {
    repository,
    syncRetryDomains: options.syncRetryDomains ?? [],
    ...(options.concierge ? { conciergePropertyIds: options.concierge } : {}),
    propertyAccessRepository: {
      findMembershipPropertyScope: vi.fn(async () =>
        options.assignedPropertyIds
          ? {
              mode: "assigned" as const,
              roleKey: "front_desk",
              accessOrigin: "agency" as const,
              assignedPropertyIds: options.assignedPropertyIds,
            }
          : {
              mode: "all" as const,
              roleKey: "hotel_manager",
              accessOrigin: "agency" as const,
              assignedPropertyIds: [],
            },
      ),
    },
  });
  return app;
}

function entitlements(pms: boolean): ProductEntitlement[] {
  return [
    {
      product: "booking",
      key: "booking-engine",
      status: "active",
      resource: { product: "booking", resourceType: "booking_hotel", resourceId: propertyId },
    },
    ...(pms
      ? [
          {
            product: "pms",
            key: "property-management",
            status: "active",
            resource: { product: "pms", resourceType: "pms_property", resourceId: propertyId },
          } satisfies ProductEntitlement,
        ]
      : []),
  ];
}

function links(pms: boolean): LinkedResource[] {
  return [
    {
      product: "hotel_catalog",
      resourceType: "property",
      resourceId: propertyId,
      relationship: "owner",
      status: "active",
    },
    {
      product: "booking",
      resourceType: "booking_hotel",
      resourceId: propertyId,
      relationship: "owner",
      status: "active",
    },
    ...(pms
      ? [
          {
            product: "pms",
            resourceType: "pms_property",
            resourceId: propertyId,
            relationship: "owner",
            status: "active",
          } satisfies LinkedResource,
        ]
      : []),
  ];
}
