import type {
  HostNotification,
  HostNotificationChannelProblem,
  HostNotificationFeed,
} from "./hostNotifications";

export type Translate = (key: string, params?: Record<string, string | number>) => string;

export type NotificationTab = "all" | "bookings" | "needs_action" | "updates";
export const NOTIFICATION_TABS: NotificationTab[] = ["all", "bookings", "needs_action", "updates"];
/** By day; the Needs action tab lists one "To do" group (VAY-2591). */
export type NotificationGroup = "today" | "yesterday" | "thisWeek" | "earlier" | "todo";

export type NotificationAction =
  | { kind: "view_booking"; reference: string; bookingId: string }
  | { kind: "contact_guest"; email: string }
  | { kind: "edit_promo"; promoId: string; label: "extend" | "raiseLimit" }
  /** The guest's chat in the hotel's Instagram (VAY-2552). */
  | { kind: "open_instagram"; username: string }
  /** Booking Admin's Concierge page, where Instagram is reconnected. */
  | { kind: "open_concierge"; label: "reconnectInstagram" | "reconnect" }
  /** PMS → Channel manager (VAY-2697). */
  | { kind: "open_channel_manager" }
  /** PMS → Calendar (VAY-2744: where a channel problem's nights are). */
  | { kind: "open_calendar" };

export type NotificationRow = {
  key: string;
  read: boolean;
  tone:
    | "new"
    | "modified"
    | "cancelled"
    | "payment"
    | "promo"
    | "team"
    | "concierge"
    | "connection"
    | "reconnect"
    | "rateClosed"
    | "channelProblem";
  title: string;
  amount: string | null;
  amountTone: "green" | "red" | "grey" | "default";
  detail: string;
  meta: string;
  action: NotificationAction | null;
  /** VAY-2744: a channel problem the person may mark as solved; `ask` when the hotel answers first (a
   * booking that couldn't be added: that guest isn't in the PMS). */
  solve?: { alertId: string; ask: "doubleBooking" | "notAdded" | null } | null;
};

/** Counts above 9 show "9+". */
export function badgeLabel(count: number): string {
  return count > 9 ? "9+" : String(count);
}

export function unreadForTab(feed: HostNotificationFeed, tab: NotificationTab): number {
  if (tab === "all") return feed.unread.all;
  if (tab === "bookings") return feed.unread.bookings;
  if (tab === "needs_action") return feed.unread.needsAction;
  return feed.unread.updates;
}

/** A done item leaves Needs action and stays in All, as read (VAY-2591). */
export function itemsForTab(items: HostNotification[], tab: NotificationTab): HostNotification[] {
  if (tab === "all") return items;
  return items.filter((item) => item.category === tab && !(tab === "needs_action" && item.done));
}

/** The calendar day of an instant in the property's time zone, as yyyy-mm-dd. */
function dayIn(instant: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(instant);
}

function daysBetween(fromDay: string, toDay: string): number {
  return Math.round(
    (Date.parse(`${toDay}T00:00:00Z`) - Date.parse(`${fromDay}T00:00:00Z`)) / 86_400_000,
  );
}

/** How many property-calendar days ago an instant was (0 = today). */
export function daysAgo(iso: string, timeZone: string, now: Date): number {
  return daysBetween(dayIn(new Date(iso), timeZone), dayIn(now, timeZone));
}

/** Today, Yesterday, Earlier this week (the last 7 days), then Earlier; in the property's time zone. */
export function groupNotifications(
  items: HostNotification[],
  timeZone: string,
  now: Date,
): { group: NotificationGroup; items: HostNotification[] }[] {
  const groups: { group: NotificationGroup; items: HostNotification[] }[] = [];
  for (const item of items) {
    const days = daysAgo(item.occurredAt, timeZone, now);
    const group: NotificationGroup =
      days <= 0 ? "today" : days === 1 ? "yesterday" : days < 7 ? "thisWeek" : "earlier";
    const last = groups[groups.length - 1];
    if (last?.group === group) last.items.push(item);
    else groups.push({ group, items: [item] });
  }
  return groups;
}

/** "just now", "12 min ago", "5 h ago", "yesterday 18:40", "Mon 10:12", "12 Oct". */
export function relativeTime(
  iso: string,
  timeZone: string,
  now: Date,
  t: Translate,
  locale: string,
): string {
  const at = new Date(iso);
  const minutes = Math.floor((now.getTime() - at.getTime()) / 60_000);
  const days = daysAgo(iso, timeZone, now);
  const time = new Intl.DateTimeFormat(locale, {
    timeZone,
    hour: "numeric",
    minute: "2-digit",
  }).format(at);
  if (minutes < 1) return t("notifications.time.justNow");
  if (minutes < 60) return t("notifications.time.minutesAgo", { count: minutes });
  if (days <= 0) return t("notifications.time.hoursAgo", { count: Math.floor(minutes / 60) });
  if (days === 1) return t("notifications.time.yesterdayAt", { time });
  if (days < 7)
    return `${new Intl.DateTimeFormat(locale, { timeZone, weekday: "short" }).format(at)} ${time}`;
  return new Intl.DateTimeFormat(locale, { timeZone, day: "numeric", month: "short" }).format(at);
}

/** A stay's dates, e.g. "Feb 13 – 18" (the locale decides the order). */
export function stayDates(checkIn: string, checkOut: string, locale: string): string {
  const format = new Intl.DateTimeFormat(locale, {
    timeZone: "UTC",
    day: "numeric",
    month: "short",
  });
  return format.formatRange(new Date(`${checkIn}T00:00:00Z`), new Date(`${checkOut}T00:00:00Z`));
}

function nights(checkIn: string, checkOut: string): number {
  return daysBetween(checkIn, checkOut);
}

function money(amount: string | null, currency: string, locale: string): string | null {
  if (amount === null || !Number.isFinite(Number(amount))) return null;
  const value = Number(amount);
  // Whole amounts without cents; others with both digits ("€360.50", not "€360.5").
  const digits = Number.isInteger(value) ? 0 : 2;
  try {
    return new Intl.NumberFormat(locale || "en", {
      style: "currency",
      currency,
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    }).format(value);
  } catch {
    return `${currency} ${value.toFixed(digits)}`;
  }
}

function plural(t: Translate, key: string, count: number): string {
  return t(count === 1 ? `${key}.one` : `${key}.other`, { count });
}

/** The label of a row's own button. */
export function notificationActionLabel(action: NotificationAction, t: Translate): string {
  switch (action.kind) {
    case "contact_guest":
      return t("notifications.action.contactGuest");
    case "edit_promo":
      return action.label === "extend"
        ? t("notifications.action.extend")
        : t("notifications.action.raiseLimit");
    case "open_instagram":
      return t("notifications.action.openInstagram");
    case "open_channel_manager":
      return t("notifications.sync.viewDetails");
    case "open_calendar":
      return t("notifications.channelProblem.openCalendar");
    case "open_concierge":
      return action.label === "reconnect"
        ? t("notifications.action.reconnect")
        : t("notifications.action.reconnectInstagram");
    default:
      return t("notifications.action.viewBooking");
  }
}

// Concierge's limits (apps/api/src/concierge/core.ts, CONCIERGE_LIMITS), named when one ends a chat.
const CONCIERGE_OFFERS_PER_CHAT = 3;
const CONCIERGE_REPLIES_PER_GUEST_DAY = 20;

/** Why Concierge handed a chat to the team, in a few words; null for a reason this version doesn't know. */
function handoverReason(reason: string | null, t: Translate): string | null {
  switch (reason) {
    case "templates_only":
      return t("notifications.concierge.why.firstReply");
    case "limit_offers":
      return t("notifications.concierge.why.offers", { count: CONCIERGE_OFFERS_PER_CHAT });
    case "limit_guest_day":
      return t("notifications.concierge.why.guestDay", { count: CONCIERGE_REPLIES_PER_GUEST_DAY });
    case "limit_hotel_day":
      return t("notifications.concierge.why.hotelDay");
    // VAY-2544's rules-first replies.
    case "not_a_request":
      return t("notifications.concierge.why.notARequest");
    case "unclear":
      return t("notifications.concierge.why.unclear");
    case "declined_nearest":
      return t("notifications.concierge.why.declinedNearest");
    case "after_offer":
      return t("notifications.concierge.why.afterOffer");
    case "group":
      return t("notifications.concierge.why.group");
    case "nothing_free":
      return t("notifications.concierge.why.nothingFree");
    case "no_fit":
      return t("notifications.concierge.why.noFit");
    case "not_bookable":
      return t("notifications.concierge.why.notBookable");
    case "no_booking_page":
      return t("notifications.concierge.why.noBookingPage");
    case "search_failed":
      return t("notifications.concierge.why.searchFailed");
    case "nothing_priced":
      return t("notifications.concierge.why.nothingPriced");
    case "full_no_questions_left":
      return t("notifications.concierge.why.fullNoQuestionsLeft");
    case "asked_for_person":
      return t("notifications.concierge.why.askedForPerson");
    default:
      return null;
  }
}

// What Instagram allows in a username, so it can go into the chat's link.
const INSTAGRAM_USERNAME = /^[A-Za-z0-9._]{1,64}$/;

/** The dates and guests a guest asked about ("2–6 Jan", "7 nights · March", "2 adults, 1 child"). */
function askedAboutParts(
  asked: NonNullable<HostNotification["concierge"]>["askedAbout"] | null,
  t: Translate,
  locale: string,
): string[] {
  if (!asked) return [];
  const parts: string[] = [];
  if (asked.checkIn && asked.checkOut) parts.push(stayDates(asked.checkIn, asked.checkOut, locale));
  else if (asked.month && asked.nights)
    parts.push(
      plural(t, "notifications.nights", asked.nights),
      new Intl.DateTimeFormat(locale, { timeZone: "UTC", month: "long" }).format(
        new Date(`${asked.month}-01T00:00:00Z`),
      ),
    );
  if (asked.adults) {
    const guests = [plural(t, "notifications.adults", asked.adults)];
    if (asked.children) guests.push(plural(t, "notifications.children", asked.children));
    parts.push(guests.join(" · "));
  } else if (asked.guests) parts.push(plural(t, "notifications.guests", asked.guests));
  return parts;
}

/** Concierge's rows (VAY-2552): a chat handed to the team, Instagram not connected, reconnect by a date. */
function conciergeRow(
  item: HostNotification,
  base: Pick<NotificationRow, "key" | "read">,
  when: string,
  context: { t: Translate; locale: string; timeZone: string },
): NotificationRow {
  const { t, locale, timeZone } = context;
  const concierge = item.concierge!;
  const handle = concierge.username ? `@${concierge.username}` : null;
  const plain = { amount: null, amountTone: "default" as const, meta: when };
  if (item.kind === "concierge_handover") {
    const name = concierge.guestName;
    const guest =
      name && handle
        ? `${name} (${handle})`
        : (name ?? handle ?? t("notifications.concierge.guest"));
    return {
      ...base,
      ...plain,
      tone: "concierge",
      title: t("notifications.kind.conciergeHandover"),
      detail: [guest, handoverReason(concierge.reason, t)].filter(Boolean).join(" · "),
      // "2–6 Jan · 2 adults · 5 min ago": what the guest asked about, as the design page shows.
      meta: [...askedAboutParts(concierge.askedAbout ?? null, t, locale), when].join(" · "),
      action:
        concierge.username && INSTAGRAM_USERNAME.test(concierge.username)
          ? { kind: "open_instagram", username: concierge.username }
          : null,
    };
  }
  if (item.kind === "concierge_connection_lost") {
    const since = new Intl.DateTimeFormat(locale, {
      timeZone,
      day: "numeric",
      month: "short",
      hour: "numeric",
      minute: "2-digit",
    }).format(new Date(item.occurredAt));
    return {
      ...base,
      ...plain,
      tone: "connection",
      title: t("notifications.kind.conciergeLost"),
      detail: [handle, t("notifications.concierge.since", { date: since })]
        .filter(Boolean)
        .join(" · "),
      action: { kind: "open_concierge", label: "reconnectInstagram" },
    };
  }
  const ends = concierge.accessEndsAt
    ? new Intl.DateTimeFormat(locale, { timeZone, day: "numeric", month: "short" }).format(
        new Date(concierge.accessEndsAt),
      )
    : "";
  return {
    ...base,
    ...plain,
    tone: "reconnect",
    title: t("notifications.kind.conciergeReconnect", { date: ends }),
    detail: [handle, t("notifications.concierge.every90Days")].filter(Boolean).join(" · "),
    action: { kind: "open_concierge", label: "reconnect" },
  };
}

const ROLE_KEYS = new Set(["hotel_manager", "front_desk", "housekeeping", "hotel_custom"]);

/** What a notification's row says, in the person's language. */
export function notificationRow(
  item: HostNotification,
  context: { t: Translate; locale: string; timeZone: string; now: Date },
): NotificationRow {
  const { t, locale, timeZone, now } = context;
  const when = relativeTime(item.occurredAt, timeZone, now, t, locale);
  const base = { key: item.key, read: item.read };
  if (item.concierge) return conciergeRow(item, base, when, context);
  if (item.channelProblem) return channelProblemRow(item.channelProblem, base, when, locale, t);
  if (item.closedRates) {
    // VAY-2697: one reason has its own words; several share one line.
    const { reasons, canViewDetails } = item.closedRates;
    const one = reasons.length === 1;
    return {
      ...base,
      tone: "rateClosed",
      title: t(one ? "notifications.rateClosed.title" : "notifications.rateClosed.titleSeveral"),
      amount: null,
      amountTone: "default",
      detail: t(`notifications.rateClosed.${one ? reasons[0] : "several"}`),
      meta: when,
      action: canViewDetails ? { kind: "open_channel_manager" } : null,
    };
  }
  const booking = item.booking;
  if (booking) {
    const who = [booking.guestName || t("notifications.guest"), booking.roomName]
      .filter(Boolean)
      .join(" · ");
    const dates = stayDates(booking.checkIn, booking.checkOut, locale);
    const total = money(booking.totalAmount, booking.currency, locale);
    const view: NotificationAction = {
      kind: "view_booking",
      reference: booking.reference,
      bookingId: booking.id,
    };
    if (item.kind === "booking_new") {
      const guests = [plural(t, "notifications.adults", booking.adults)];
      if (booking.children > 0) guests.push(plural(t, "notifications.children", booking.children));
      const rooms =
        booking.roomCount > 1 ? [plural(t, "notifications.rooms", booking.roomCount)] : [];
      const awaiting = booking.awaiting
        ? [
            t(
              booking.awaiting === "payment"
                ? "notifications.awaitingPayment"
                : "notifications.awaitingAnswer",
            ),
          ]
        : [];
      return {
        ...base,
        tone: "new",
        title: t("notifications.kind.bookingNew"),
        amount: total,
        amountTone: "green",
        detail: who,
        meta: [
          dates,
          plural(t, "notifications.nights", nights(booking.checkIn, booking.checkOut)),
          ...rooms,
          ...guests,
          ...awaiting,
          when,
        ].join(" · "),
        action: view,
      };
    }
    if (item.kind === "booking_modified") {
      const change = t("notifications.datesChanged", { dates });
      const newTotal = money(
        booking.change?.newTotal ?? booking.totalAmount,
        booking.currency,
        locale,
      );
      return {
        ...base,
        tone: "modified",
        title: t("notifications.kind.bookingModified"),
        amount: null,
        amountTone: "default",
        detail: [booking.guestName || t("notifications.guest"), change].join(" · "),
        meta: [
          booking.roomName,
          newTotal ? t("notifications.nowTotal", { amount: newTotal }) : null,
          when,
        ]
          .filter(Boolean)
          .join(" · "),
        action: view,
      };
    }
    if (item.kind === "booking_cancelled") {
      const by =
        booking.cancelReason === "request_expired"
          ? t("notifications.requestExpired")
          : booking.cancelReason === "payment_not_completed"
            ? t("notifications.paymentNotCompleted")
            : t(
                booking.cancelledBy === "guest"
                  ? "notifications.cancelledByGuest"
                  : booking.cancelledBy === "hotel"
                    ? "notifications.cancelledByHotel"
                    : "notifications.cancelledAutomatically",
              );
      return {
        ...base,
        tone: "cancelled",
        title: t("notifications.kind.bookingCancelled"),
        amount: total,
        amountTone: "grey",
        detail: [who, by].join(" · "),
        meta: [
          dates,
          booking.paymentStatus === "unpaid" ? t("notifications.noPaymentTaken") : null,
          when,
        ]
          .filter(Boolean)
          .join(" · "),
        action: null,
      };
    }
    // Payment not received: a bank transfer that missed its deadline.
    return {
      ...base,
      tone: "payment",
      title: t("notifications.kind.paymentNotReceived"),
      amount: total,
      amountTone: "red",
      detail: [who, t("notifications.transferMissed")].join(" · "),
      meta: [dates, t("notifications.bookingCancelled"), when].join(" · "),
      action: booking.guestEmail ? { kind: "contact_guest", email: booking.guestEmail } : view,
    };
  }
  if (item.promo) {
    const { promo } = item;
    if (item.kind === "promo_ending") {
      const ends = promo.validUntil
        ? new Intl.DateTimeFormat(locale, {
            timeZone: "UTC",
            day: "numeric",
            month: "short",
          }).format(new Date(`${promo.validUntil}T00:00:00Z`))
        : "";
      return {
        ...base,
        tone: "promo",
        title: t("notifications.kind.promoEnding"),
        amount: null,
        amountTone: "default",
        detail: [
          promo.code,
          plural(t, "notifications.usedTimes", promo.uses),
          t("notifications.endsOn", { date: ends }),
        ].join(" · "),
        meta: when,
        action: { kind: "edit_promo", promoId: promo.id, label: "extend" },
      };
    }
    return {
      ...base,
      tone: "promo",
      title: t("notifications.kind.promoLimit"),
      amount: null,
      amountTone: "default",
      detail: [
        promo.code,
        t("notifications.usesOfLimit", { uses: promo.uses, limit: promo.maxUses }),
      ].join(" · "),
      meta: when,
      action: { kind: "edit_promo", promoId: promo.id, label: "raiseLimit" },
    };
  }
  const member = item.member ?? { name: null, role: "" };
  const role = ROLE_KEYS.has(member.role) ? t(`notifications.role.${member.role}`) : member.role;
  return {
    ...base,
    tone: "team",
    title: t("notifications.kind.teamJoined"),
    amount: null,
    amountTone: "default",
    detail: t("notifications.joinedAs", {
      name: member.name ?? t("notifications.memberFallback"),
      role,
    }),
    meta: when,
    action: null,
  };
}

/** The pinned card's text: what stopped updating and since when. */
export function syncAlertText(
  alert: NonNullable<HostNotificationFeed["syncAlert"]>,
  context: { t: Translate; locale: string; timeZone: string; now: Date },
): string {
  const { t, locale, timeZone, now } = context;
  const availability = alert.domains.includes("ari");
  if (!alert.lastSuccessAt)
    return t(
      availability ? "notifications.sync.availabilityNever" : "notifications.sync.bookingsNever",
    );
  const since = new Date(alert.lastSuccessAt);
  const time = new Intl.DateTimeFormat(locale, {
    timeZone,
    hour: "numeric",
    minute: "2-digit",
  }).format(since);
  const when =
    daysAgo(alert.lastSuccessAt, timeZone, now) <= 0
      ? time
      : new Intl.DateTimeFormat(locale, {
          timeZone,
          day: "numeric",
          month: "short",
          hour: "numeric",
          minute: "2-digit",
        }).format(since);
  return t(
    availability ? "notifications.sync.availabilitySince" : "notifications.sync.bookingsSince",
    {
      time: when,
    },
  );
}

/** VAY-2744: what each kind of channel problem is called in the bell (PMS → Channel manager says more). */
function channelProblemKind(problem: HostNotificationChannelProblem): string {
  switch (problem.eventType) {
    case "booking_not_imported":
      return "notAdded";
    case "booking_on_closed_night":
      return "closedNights";
    case "booking_room_changed":
      return "roomChanged";
    case "booking_cancel_unlinked":
      return "cancelledUnlinked";
    case "availability_drift":
      return "availability";
    case "booking_unmapped_room":
    case "booking_unmapped_rate":
      return "unmatched";
    case "non_acked_booking":
      return "confirming";
    case "rate_error":
    case "sync_error":
    case "sync_warning":
      return "updateRefused";
    case "disconnected_channel":
      return "disconnected";
    default:
      return "other";
  }
}

/** Problems about nights in the calendar: Open calendar (as on the Channel manager page); else View details. */
const CALENDAR_PROBLEMS = new Set([
  "booking_on_closed_night",
  "booking_room_changed",
  "booking_cancel_unlinked",
  "availability_drift",
]);
const CALENDAR_NOT_ADDED = new Set(["operational_inventory_unavailable", "inventory_not_open"]);

function otaName(code: string | null, t: Translate): string {
  const alias = (code ?? "").toLowerCase().replaceAll(/[^a-z0-9]/g, "");
  if (alias === "bookingcom") return "Booking.com";
  if (alias === "airbnb") return "Airbnb";
  if (alias === "expedia") return "Expedia";
  return t("notifications.channelProblem.theChannel");
}

function channelProblemRow(
  problem: HostNotificationChannelProblem,
  base: Pick<NotificationRow, "key" | "read">,
  when: string,
  locale: string,
  t: Translate,
): NotificationRow {
  const notAdded = problem.eventType === "booking_not_imported";
  const calendar =
    CALENDAR_PROBLEMS.has(problem.eventType) ||
    (notAdded && CALENDAR_NOT_ADDED.has(problem.errorType ?? ""));
  const stay =
    problem.dateFrom && problem.dateTo ? stayDates(problem.dateFrom, problem.dateTo, locale) : null;
  const detail = [
    problem.roomTypeName,
    stay,
    problem.reference
      ? t("notifications.channelProblem.reference", { reference: problem.reference })
      : null,
  ].filter(Boolean);
  return {
    ...base,
    tone: "channelProblem",
    title: t(`notifications.channelProblem.${channelProblemKind(problem)}`, {
      channel: otaName(problem.channel, t),
    }),
    amount: null,
    amountTone: "default",
    detail: detail.length ? detail.join(" · ") : t("notifications.channelProblem.noDetails"),
    meta: when,
    action: calendar ? { kind: "open_calendar" } : { kind: "open_channel_manager" },
    solve: problem.canSolve
      ? {
          alertId: problem.id,
          ask: !notAdded
            ? null
            : problem.errorType === "operational_inventory_unavailable"
              ? "doubleBooking"
              : "notAdded",
        }
      : null,
  };
}
