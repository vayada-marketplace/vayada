import { describe, expect, it } from "vitest";
import en from "../../../messages/en.json";
import {
  parseHostNotificationFeed,
  type HostNotification,
  type HostNotificationFeed,
} from "@/services/api/bookingNotificationsClient";
import {
  badgeLabel,
  groupNotifications,
  itemsForTab,
  notificationActionLabel,
  notificationRow,
  relativeTime,
  syncAlertText,
} from "@vayada/product-onboarding/notificationRows";
import { withMarks, withoutItem } from "@vayada/product-onboarding/useHostNotifications";

// VAY-2349: what the bell's rows say, with the English catalog.
const messages = en as Record<string, string>;
const t = (key: string, params?: Record<string, string | number>) =>
  Object.entries(params ?? {}).reduce(
    (text, [name, value]) => text.split(`{${name}}`).join(String(value)),
    messages[key] ?? key,
  );
const now = new Date("2026-10-25T12:00:00Z");
// Intl puts thin spaces around a range's dash; the assertions use plain ones.
const plain = <T extends { detail: string; meta: string }>(row: T) => ({
  ...row,
  detail: row.detail.replace(/[\u2009\u202f]/g, " "),
  meta: row.meta.replace(/[\u2009\u202f]/g, " "),
});
const context = { t, locale: "en", timeZone: "Europe/Berlin", now };

const booking = {
  id: "b0000000-0000-4000-8000-000000000001",
  reference: "VAY-ABC123",
  guestName: "Sarah Miller",
  guestEmail: null,
  roomName: "Deluxe Garden Room",
  roomCount: 1,
  checkIn: "2027-02-13",
  checkOut: "2027-02-18",
  adults: 2,
  children: 0,
  totalAmount: "600.00",
  currency: "EUR",
  paymentStatus: "unpaid",
  awaiting: null,
  cancelledBy: null,
  cancelReason: null,
  change: null,
} satisfies HostNotification["booking"];

function item(overrides: Partial<HostNotification>): HostNotification {
  return {
    key: "booking-event:e0000001-0000-4000-8000-000000000000",
    kind: "booking_new",
    category: "bookings",
    occurredAt: "2026-10-25T11:48:00Z",
    read: false,
    done: false,
    booking,
    ...overrides,
  };
}

function feed(overrides: Partial<HostNotificationFeed> = {}): HostNotificationFeed {
  return {
    generatedAt: "2026-10-25T12:00:00Z",
    timeZone: "Europe/Berlin",
    items: [],
    syncAlert: null,
    unread: { all: 0, bookings: 0, needsAction: 0, updates: 0 },
    badge: "none",
    canOpenPmsBookings: false,
    ...overrides,
  };
}

describe("notification rows (VAY-2349)", () => {
  it("describes a new booking like the design", () => {
    expect(plain(notificationRow(item({}), context))).toEqual({
      key: "booking-event:e0000001-0000-4000-8000-000000000000",
      read: false,
      tone: "new",
      title: "New booking",
      amount: "€600",
      amountTone: "green",
      detail: "Sarah Miller · Deluxe Garden Room",
      meta: "Feb 13 – 18 · 5 nights · 2 adults · 12 min ago",
      action: { kind: "view_booking", reference: "VAY-ABC123", bookingId: booking.id },
    });
  });

  it("describes changes, cancellations and missed payments", () => {
    expect(
      plain(
        notificationRow(
          item({
            kind: "booking_modified",
            occurredAt: "2026-10-25T07:00:00Z",
            booking: {
              ...booking,
              checkIn: "2027-02-20",
              checkOut: "2027-02-23",
              change: { kind: "dates", previousTotal: "240.00", newTotal: "360.00" },
            },
          }),
          context,
        ),
      ),
    ).toMatchObject({
      title: "Booking modified",
      amount: null,
      detail: "Sarah Miller · dates changed to Feb 20 – 23",
      meta: "Deluxe Garden Room · now €360 · 5 h ago",
    });
    expect(
      plain(
        notificationRow(
          item({
            kind: "booking_cancelled",
            occurredAt: "2026-10-24T16:40:00Z",
            booking: { ...booking, cancelledBy: "guest" },
          }),
          context,
        ),
      ),
    ).toMatchObject({
      title: "Booking cancelled",
      amount: "€600",
      amountTone: "grey",
      detail: "Sarah Miller · Deluxe Garden Room · cancelled by the guest",
      meta: "Feb 13 – 18 · no payment taken · yesterday 6:40 PM",
      action: null,
    });
    const missed = item({ kind: "payment_not_received", category: "needs_action" });
    expect(notificationRow(missed, context)).toMatchObject({
      title: "Payment not received",
      amountTone: "red",
      detail: "Sarah Miller · Deluxe Garden Room · bank transfer missed the deadline",
      // Without the guest's email (hidden until accepted), the row offers the booking instead.
      action: { kind: "view_booking", reference: "VAY-ABC123", bookingId: booking.id },
    });
    expect(
      notificationRow(
        { ...missed, booking: { ...booking, guestEmail: "sarah@example.com" } },
        context,
      ).action,
    ).toEqual({ kind: "contact_guest", email: "sarah@example.com" });
  });

  it("describes promo codes and new team members", () => {
    const promo = { id: "p1", code: "SUMMER25", validUntil: "2026-10-31", uses: 14, maxUses: 100 };
    expect(
      notificationRow(
        item({ kind: "promo_ending", category: "needs_action", booking: undefined, promo }),
        context,
      ),
    ).toMatchObject({
      title: "Promo code expires soon",
      detail: "SUMMER25 · used 14 times · ends Oct 31",
      action: { kind: "edit_promo", promoId: "p1", label: "extend" },
    });
    expect(
      notificationRow(
        item({
          kind: "promo_limit_reached",
          category: "needs_action",
          booking: undefined,
          promo: { ...promo, code: "WELCOME10", uses: 50, maxUses: 50 },
        }),
        context,
      ),
    ).toMatchObject({ detail: "WELCOME10 · 50 / 50 uses", action: { label: "raiseLimit" } });
    expect(
      notificationRow(
        item({
          kind: "team_member_joined",
          category: "updates",
          booking: undefined,
          member: { name: "Anna Keller", role: "front_desk" },
        }),
        context,
      ).detail,
    ).toBe("Anna Keller joined as Front desk");
    expect(
      notificationRow(
        item({
          kind: "team_member_joined",
          category: "updates",
          booking: undefined,
          member: { name: null, role: "Reservations" },
        }),
        context,
      ).detail,
    ).toBe("A team member joined as Reservations");
  });

  it("describes Concierge's alerts like the design (VAY-2552)", () => {
    const concierge: NonNullable<HostNotification["concierge"]> = {
      username: "lukas.travels",
      guestName: "Lukas Berger",
      reason: "templates_only",
      accessEndsAt: null,
    };
    const handover = (details: Partial<typeof concierge> = {}) =>
      plain(
        notificationRow(
          item({
            key: "concierge-handover:d1:1",
            kind: "concierge_handover",
            category: "needs_action",
            occurredAt: "2026-10-25T11:55:00Z",
            booking: undefined,
            concierge: { ...concierge, ...details },
          }),
          context,
        ),
      );
    expect(handover()).toEqual({
      key: "concierge-handover:d1:1",
      read: false,
      tone: "concierge",
      title: "Chat handed to your team",
      amount: null,
      amountTone: "default",
      detail: "Lukas Berger (@lukas.travels) · first reply sent",
      meta: "5 min ago",
      action: { kind: "open_instagram", username: "lukas.travels" },
    });
    expect(handover().action && notificationActionLabel(handover().action!, t)).toBe(
      "Open in Instagram",
    );
    expect(handover({ reason: "limit_offers" }).detail).toBe(
      "Lukas Berger (@lukas.travels) · 3 offers sent",
    );
    expect(handover({ reason: "limit_guest_day" }).detail).toBe(
      "Lukas Berger (@lukas.travels) · 20 replies today",
    );
    expect(handover({ reason: "limit_hotel_day" }).detail).toBe(
      "Lukas Berger (@lukas.travels) · hotel's daily limit reached",
    );
    // Every reason VAY-2544's replies hand over with has its words.
    for (const reason of [
      "not_a_request",
      "unclear",
      "declined_nearest",
      "after_offer",
      "group",
      "nothing_free",
      "no_fit",
      "not_bookable",
      "no_booking_page",
      "search_failed",
      "nothing_priced",
      "full_no_questions_left",
      "asked_for_person",
    ])
      expect(handover({ reason }).detail, reason).toMatch(
        /^Lukas Berger \(@lukas\.travels\) · [a-z]/,
      );
    // Everyone together while the children aren't known.
    expect(
      handover({
        askedAbout: {
          checkIn: null,
          checkOut: null,
          month: null,
          nights: null,
          adults: null,
          children: null,
          guests: 5,
        },
      }).meta,
    ).toBe("5 guests · 5 min ago");
    // VAY-2544's reasons, and what the guest asked about in the meta (the design page's line).
    expect(handover({ reason: "nothing_free" }).detail).toBe(
      "Lukas Berger (@lukas.travels) · nothing free in 60 days",
    );
    expect(handover({ reason: "after_offer" }).detail).toBe(
      "Lukas Berger (@lukas.travels) · message after the offer",
    );
    expect(handover({ reason: "asked_for_person" }).detail).toBe(
      "Lukas Berger (@lukas.travels) · guest asked for a person",
    );
    expect(
      handover({
        askedAbout: {
          checkIn: "2027-01-02",
          checkOut: "2027-01-06",
          month: null,
          nights: null,
          adults: 2,
          children: 1,
        },
      }).meta,
    ).toBe("Jan 2 – 6 · 2 adults · 1 child · 5 min ago");
    expect(
      handover({
        askedAbout: {
          checkIn: null,
          checkOut: null,
          month: "2027-03",
          nights: 7,
          adults: null,
          children: null,
        },
      }).meta,
    ).toBe("7 nights · March · 5 min ago");
    // A reason this version doesn't know says nothing; a name alone or a username alone is the guest.
    expect(handover({ reason: "some_new_reason", guestName: null }).detail).toBe("@lukas.travels");
    expect(handover({ username: null }).detail).toBe("Lukas Berger · first reply sent");
    // Without a username there's no chat to open; a username Instagram wouldn't give isn't linked.
    expect(handover({ username: null, guestName: null })).toMatchObject({
      detail: "A guest on Instagram · first reply sent",
      action: null,
    });
    expect(handover({ username: "a/b" }).action).toBeNull();

    const lost = plain(
      notificationRow(
        item({
          key: "concierge-lost:c1:1",
          kind: "concierge_connection_lost",
          category: "needs_action",
          occurredAt: "2026-10-25T10:02:00Z",
          booking: undefined,
          concierge: {
            username: "kalanivillas",
            guestName: null,
            reason: "token_invalid",
            accessEndsAt: null,
          },
        }),
        context,
      ),
    );
    expect(lost).toMatchObject({
      tone: "connection",
      title: "Concierge paused: Instagram not connected",
      detail: "@kalanivillas · since Oct 25, 11:02 AM",
      meta: "1 h ago",
      action: { kind: "open_concierge", label: "reconnectInstagram" },
    });
    expect(notificationActionLabel(lost.action!, t)).toBe("Reconnect Instagram");

    const reconnect = notificationRow(
      item({
        key: "concierge-reconnect:c1:2",
        kind: "concierge_reconnect",
        category: "needs_action",
        occurredAt: "2026-10-22T09:00:00Z",
        booking: undefined,
        concierge: {
          username: "kalanivillas",
          guestName: null,
          reason: null,
          accessEndsAt: "2026-11-05T09:00:00Z",
        },
      }),
      context,
    );
    expect(reconnect).toMatchObject({
      tone: "reconnect",
      title: "Reconnect Instagram by Nov 5",
      detail: "@kalanivillas · Meta asks for a new Facebook login every 90 days",
      action: { kind: "open_concierge", label: "reconnect" },
    });
    expect(notificationActionLabel(reconnect.action!, t)).toBe("Reconnect");

    // From the API: Concierge's items come with their details, or are skipped.
    const parsed = parseHostNotificationFeed({
      ...feed(),
      items: [
        item({ key: "a:1", kind: "concierge_handover", booking: undefined, concierge }),
        item({ key: "b:1", kind: "concierge_handover", booking: undefined }),
        item({
          key: "c:1",
          kind: "concierge_reconnect",
          booking: undefined,
          concierge: { ...concierge, accessEndsAt: "soon" },
        }),
        { ...item({ key: "d:1", booking: undefined }), kind: "concierge_handover", concierge: [] },
        item({
          key: "e:1",
          kind: "concierge_handover",
          booking: undefined,
          concierge: { ...concierge, askedAbout: { checkIn: "soon" } as never },
        }),
        item({
          key: "f:1",
          kind: "concierge_handover",
          booking: undefined,
          concierge: {
            ...concierge,
            askedAbout: {
              checkIn: "2027-01-32",
              checkOut: "2027-02-02",
              month: null,
              nights: null,
              adults: 2,
              children: null,
            },
          },
        }),
      ],
    });
    expect(parsed?.items.map((entry) => entry.key)).toEqual(["a:1"]);
  });

  it("groups by the property's calendar and says when", () => {
    const items = [
      item({ key: "a", occurredAt: "2026-10-25T09:00:00Z" }),
      item({ key: "b", occurredAt: "2026-10-24T21:30:00Z" }), // 23:30 in Berlin: yesterday
      item({ key: "c", occurredAt: "2026-10-21T10:00:00Z" }),
      item({ key: "d", occurredAt: "2026-10-01T10:00:00Z" }),
    ];
    expect(
      groupNotifications(items, "Europe/Berlin", now).map(({ group, items: grouped }) => [
        group,
        grouped.map((entry) => entry.key),
      ]),
    ).toEqual([
      ["today", ["a"]],
      ["yesterday", ["b"]],
      ["thisWeek", ["c"]],
      ["earlier", ["d"]],
    ]);
    expect(relativeTime("2026-10-25T11:59:40Z", "Europe/Berlin", now, t, "en")).toBe("just now");
    expect(relativeTime("2026-10-21T10:00:00Z", "Europe/Berlin", now, t, "en")).toBe(
      "Wed 12:00 PM",
    );
    expect(relativeTime("2026-10-01T10:00:00Z", "Europe/Berlin", now, t, "en")).toBe("Oct 1");
  });

  it("filters tabs, shows 9+ and words the sync card", () => {
    const missed = item({ key: "m", kind: "payment_not_received", category: "needs_action" });
    expect(itemsForTab([item({}), missed], "needs_action")).toEqual([missed]);
    expect([badgeLabel(3), badgeLabel(9), badgeLabel(12)]).toEqual(["3", "9", "9+"]);
    const alert = {
      key: "channel-sync:c:ari.1",
      read: false,
      domains: ["ari" as const],
      failedAt: "2026-10-25T11:50:00Z",
      // Berlin is back on UTC+1 from 25 October 2026.
      lastSuccessAt: "2026-10-25T11:20:00Z",
      canRetry: true,
      canViewDetails: true,
    };
    expect(syncAlertText(alert, context)).toBe(
      "Availability hasn't updated since 12:20 PM. Guests may book rooms that are already taken on other channels.",
    );
    expect(syncAlertText({ ...alert, lastSuccessAt: null }, context)).toMatch(
      /^Availability hasn't reached/,
    );
  });

  it("applies read marks to the rows, the counts and the badge", () => {
    const missed = item({ key: "m", kind: "payment_not_received", category: "needs_action" });
    const current = feed({
      items: [item({}), missed],
      syncAlert: null,
      unread: { all: 3, bookings: 2, needsAction: 1, updates: 0 },
      badge: "red",
    });
    const one = withMarks(current, new Map([["m", "read"]]));
    expect(one.unread).toEqual({ all: 2, bookings: 2, needsAction: 0, updates: 0 });
    expect(one.badge).toBe("blue");
    // A missed payment beyond the 50 rows made it red: red until the next read.
    const hidden = withMarks(
      feed({ ...current, items: [item({})] }),
      new Map([[item({}).key, "read"]]),
    );
    expect(hidden.badge).toBe("red");
    const all = withMarks(current, { readBefore: current.generatedAt });
    expect(all.unread).toEqual({ all: 0, bookings: 0, needsAction: 0, updates: 0 });
    expect(all.items.every((entry) => entry.read)).toBe(true);
    expect(all.badge).toBe("none");
    // Mark all is what the person saw: a booking that came in since stays unread (and still toasts).
    const late = item({ key: "late", occurredAt: "2026-10-25T12:05:00Z" });
    const since = withMarks(feed({ ...current, items: [late, ...current.items] }), {
      readBefore: current.generatedAt,
    });
    expect(since.items[0]!.read).toBe(false);
    expect(since.items.slice(1).every((entry) => entry.read)).toBe(true);
    expect(since.unread).toEqual({ all: 1, bookings: 1, needsAction: 0, updates: 0 });
    expect(since.badge).toBe("blue");
  });

  it("marks rows unread and done at once, and done leaves Needs action (VAY-2591)", () => {
    const missed = item({ key: "m", kind: "payment_not_received", category: "needs_action" });
    const booked = item({ key: "b", read: true });
    const current = feed({
      items: [missed, booked],
      unread: { all: 1, bookings: 0, needsAction: 1, updates: 0 },
      badge: "red",
    });
    // Done: read and done, no longer red, and out of the Needs action tab but still in All.
    const done = withMarks(current, new Map([["m", "done"]]));
    expect(done.items[0]).toMatchObject({ read: true, done: true });
    expect(done.unread).toEqual({ all: 0, bookings: 0, needsAction: 0, updates: 0 });
    expect(done.badge).toBe("none");
    expect(itemsForTab(done.items, "needs_action")).toEqual([]);
    expect(itemsForTab(done.items, "all").map((entry) => entry.key)).toEqual(["m", "b"]);
    // Done only applies to items that need action: a booking just reads as read.
    expect(withMarks(current, new Map([["b", "done"]])).items[1]).toMatchObject({ done: false });
    // Unread: a read row counts again; on a done item it is the undo, back in Needs action and red.
    const unread = withMarks(current, new Map([["b", "unread"]]));
    expect(unread.items[1]!.read).toBe(false);
    expect(unread.unread).toEqual({ all: 2, bookings: 1, needsAction: 1, updates: 0 });
    const undone = withMarks(done, new Map([["m", "unread"]]));
    expect(undone.items[0]).toMatchObject({ read: false, done: false });
    expect(undone.unread.needsAction).toBe(1);
    expect(undone.badge).toBe("red");
    expect(itemsForTab(undone.items, "needs_action").map((entry) => entry.key)).toEqual(["m"]);
  });

  it("keeps the badge red while a read sync error is still failing", () => {
    const syncAlert = {
      key: "channel-sync:c:ari.1",
      read: false,
      domains: ["ari" as const],
      failedAt: "2026-10-25T11:50:00Z",
      lastSuccessAt: null,
      canRetry: true,
      canViewDetails: true,
    };
    const failing = feed({
      items: [item({})],
      syncAlert,
      unread: { all: 2, bookings: 1, needsAction: 1, updates: 0 },
      badge: "red",
    });
    const read = withMarks(failing, new Map([[syncAlert.key, "read"]]));
    expect(read.syncAlert?.read).toBe(true);
    expect(read.unread).toEqual({ all: 1, bookings: 1, needsAction: 0, updates: 0 });
    expect(read.badge).toBe("red");
    const all = withMarks(failing, { readBefore: failing.generatedAt });
    expect(all.unread.all).toBe(0);
    expect(all.badge).toBe("red");
  });

  it("shows cents only when an amount has them", () => {
    const row = (totalAmount: string) =>
      notificationRow(item({ booking: { ...booking, totalAmount } }), context).amount;
    expect([row("600.00"), row("360.5"), row("1234.56")]).toEqual(["€600", "€360.50", "€1,234.56"]);
  });

  it("parses the API's feed and skips kinds it doesn't know", () => {
    const parsed = parseHostNotificationFeed({
      ...feed({ items: [item({})], unread: { all: 1, bookings: 1, needsAction: 0, updates: 0 } }),
      items: [item({}), { ...item({}), kind: "new_feature" }],
    });
    expect(parsed?.items).toHaveLength(1);
    expect(parseHostNotificationFeed({ items: [] })).toBeNull();
    // VAY-2480: View booking opens PMS only when the API says so; an older API leaves it off.
    const withoutFlag: Record<string, unknown> = { ...feed() };
    delete withoutFlag.canOpenPmsBookings;
    expect(parseHostNotificationFeed(withoutFlag)?.canOpenPmsBookings).toBe(false);
    expect(
      parseHostNotificationFeed({ ...feed(), canOpenPmsBookings: "yes" })?.canOpenPmsBookings,
    ).toBe(false);
    expect(parseHostNotificationFeed(feed({ canOpenPmsBookings: true }))?.canOpenPmsBookings).toBe(
      true,
    );
    // A time zone this browser doesn't know, a bad currency or date: the feed still shows, safely.
    const odd = parseHostNotificationFeed({
      ...feed({ items: [item({})] }),
      timeZone: "Foo/Bar",
      items: [
        item({}),
        item({ key: "x", booking: { ...booking, currency: "euro" } }),
        item({ key: "y", booking: { ...booking, checkIn: "13 Feb" } }),
      ],
    });
    expect(odd?.timeZone).toBe("UTC");
    // VAY-2591: done comes from the API; one from before it says nothing, which is not done.
    const legacy: Record<string, unknown> = { ...item({}) };
    delete legacy.done;
    expect(parseHostNotificationFeed({ ...feed(), items: [legacy] })?.items[0]?.done).toBe(false);
    expect(
      parseHostNotificationFeed({ ...feed(), items: [item({ done: true })] })?.items[0]?.done,
    ).toBe(true);
    expect(odd?.items.map((entry) => entry.key)).toEqual([item({}).key]);
  });

  it("words a live rate closed on Booking.com and Airbnb like the design (VAY-2697)", () => {
    const closed = (reasons: string[], canViewDetails = true) =>
      item({
        key: "rate-closed:c1:" + reasons.join("."),
        kind: "channel_rate_closed",
        category: "needs_action",
        booking: undefined,
        closedRates: { reasons, canViewDetails },
      } as Partial<HostNotification>);
    expect(notificationRow(closed(["meals"]), context)).toEqual({
      key: "rate-closed:c1:meals",
      read: false,
      tone: "rateClosed",
      title: "Rate closed on Booking.com and Airbnb",
      amount: null,
      amountTone: "default",
      detail:
        "The meals of an offer changed, so its rate on Booking.com and Airbnb is closed on every night. Change the meals back, or ask vayada to update the rate.",
      meta: "12 min ago",
      action: { kind: "open_channel_manager" },
    });
    expect(notificationActionLabel({ kind: "open_channel_manager" }, t)).toBe("View details");
    for (const reason of ["currency", "guests", "failed"])
      expect(notificationRow(closed([reason]), context).detail).toBe(
        messages[`notifications.rateClosed.${reason}`],
      );
    const several = notificationRow(closed(["meals", "guests"], false), context);
    expect(several).toMatchObject({
      title: "Rates closed on Booking.com and Airbnb",
      detail: messages["notifications.rateClosed.several"],
      action: null,
    });
    // The feed keeps it only with its details and known reasons.
    const parsed = parseHostNotificationFeed({
      ...feed(),
      items: [
        closed(["meals"]),
        { ...closed(["meals"]), key: "a", closedRates: undefined },
        {
          ...closed(["meals"]),
          key: "b",
          closedRates: { reasons: ["paint"], canViewDetails: true },
        },
        { ...closed(["meals"]), key: "c", closedRates: { reasons: [], canViewDetails: true } },
      ],
    });
    expect(parsed?.items.map((entry) => entry.key)).toEqual(["rate-closed:c1:meals"]);
  });

  describe("channel problems (VAY-2744)", () => {
    const problem = (
      overrides: Partial<NonNullable<HostNotification["channelProblem"]>> = {},
      read = false,
    ) =>
      item({
        key: "channel-problem:a0000000-0000-4000-8000-000000000001",
        kind: "channel_problem",
        category: "needs_action",
        occurredAt: "2026-10-25T11:00:00Z",
        read,
        booking: undefined,
        channelProblem: {
          id: "a0000000-0000-4000-8000-000000000001",
          eventType: "booking_not_imported",
          channel: "BookingCom",
          roomTypeName: "3BR Villa",
          dateFrom: "2026-12-31",
          dateTo: "2027-01-01",
          reference: "6202996231",
          errorType: "operational_inventory_unavailable",
          firstOccurredAt: "2026-10-25T11:00:00Z",
          canSolve: true,
          ...overrides,
        },
      });

    it("words an open problem with Open calendar and Mark as solved, asking first when a booking wasn't added", () => {
      expect(plain(notificationRow(problem(), context))).toEqual({
        key: "channel-problem:a0000000-0000-4000-8000-000000000001",
        read: false,
        tone: "channelProblem",
        title: "A booking from Booking.com couldn't be added",
        amount: null,
        amountTone: "default",
        detail: "3BR Villa · Dec 31, 2026 – Jan 1, 2027 · reference 6202996231",
        meta: "1 h ago",
        action: { kind: "open_calendar" },
        solve: { alertId: "a0000000-0000-4000-8000-000000000001", ask: "doubleBooking" },
      });
      expect(notificationActionLabel({ kind: "open_calendar" }, t)).toBe("Open calendar");
      // Not a double booking: a plainer question, and nothing on the calendar to look at.
      expect(
        notificationRow(problem({ errorType: "operational_mapping_unavailable" }), context),
      ).toMatchObject({
        action: { kind: "open_channel_manager" },
        solve: { ask: "notAdded" },
      });
      // Other problems are solved in one click; staff without Retry import see no button.
      expect(
        notificationRow(
          problem({ eventType: "booking_room_changed", channel: null, errorType: null }),
          context,
        ),
      ).toMatchObject({
        title: "Booking.com or Airbnb changed a booking, and it moved to another room",
        action: { kind: "open_calendar" },
        solve: { ask: null },
      });
      expect(
        notificationRow(
          problem({
            eventType: "sync_error",
            channel: "AirBNB",
            roomTypeName: null,
            dateFrom: null,
            dateTo: null,
            reference: null,
            canSolve: false,
          }),
          context,
        ),
      ).toMatchObject({
        title: "Airbnb didn't accept an update",
        detail: "See the Channel manager for details.",
        action: { kind: "open_channel_manager" },
        solve: null,
      });
      for (const key of [
        "ask.doubleBooking",
        "ask.notAdded",
        "yesSolved",
        "notYet",
        "markSolved",
        "solved",
        "undo",
      ])
        expect(messages[`notifications.channelProblem.${key}`]).toBeTruthy();
    });

    it("keeps the feed's problems only with their details", () => {
      const parsed = parseHostNotificationFeed({
        ...feed(),
        items: [
          problem(),
          { ...problem(), key: "a", channelProblem: undefined },
          { ...problem(), key: "b", channelProblem: { ...problem().channelProblem!, id: "x" } },
          {
            ...problem(),
            key: "c",
            channelProblem: { ...problem().channelProblem!, dateFrom: "2027-02-30" },
          },
        ],
      });
      expect(parsed?.items.map((entry) => entry.key)).toEqual([
        "channel-problem:a0000000-0000-4000-8000-000000000001",
      ]);
    });

    it("counts an open problem red until it is solved, read or not", () => {
      const open = feed({
        items: [problem(), item({ key: "m", read: false })],
        unread: { all: 2, bookings: 1, needsAction: 1, updates: 0 },
        badge: "red",
      });
      const read = withMarks(open, new Map([[open.items[0]!.key, "read"]]));
      expect(read.items[0]!.read).toBe(true);
      expect(read).toMatchObject({ unread: { all: 2, needsAction: 1 }, badge: "red" });
      const all = withMarks(open, { readBefore: open.generatedAt });
      expect(all).toMatchObject({ unread: { all: 1, bookings: 0, needsAction: 1 }, badge: "red" });
      const solved = withoutItem(all, open.items[0]!.key);
      expect(solved.items.map((entry) => entry.key)).toEqual(["m"]);
      expect(solved).toMatchObject({ unread: { all: 0, needsAction: 0 }, badge: "none" });
      expect(withoutItem(read, open.items[0]!.key)).toMatchObject({
        unread: { all: 1, bookings: 1, needsAction: 0 },
        badge: "blue",
      });
    });
  });
});
