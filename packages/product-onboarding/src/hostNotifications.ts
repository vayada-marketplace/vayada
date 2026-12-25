/** GET /api/booking/properties/:id/notifications (VAY-2349): the bell's feed for the selected property, the
 * last 30 days, newest first; plus the person's read marks. */
export type HostNotificationKind =
  | "booking_new"
  | "booking_modified"
  | "booking_cancelled"
  | "payment_not_received"
  | "promo_ending"
  | "promo_limit_reached"
  | "team_member_joined"
  | "concierge_handover"
  | "concierge_connection_lost"
  | "concierge_reconnect"
  | "channel_rate_closed"
  | "channel_problem";

export type HostNotificationCategory = "bookings" | "needs_action" | "updates";

export type HostNotificationBooking = {
  id: string;
  reference: string;
  guestName: string;
  guestEmail: string | null;
  roomName: string;
  roomCount: number;
  checkIn: string;
  checkOut: string;
  adults: number;
  children: number;
  totalAmount: string | null;
  currency: string;
  paymentStatus: string;
  awaiting: "payment" | "acceptance" | null;
  cancelledBy: "guest" | "hotel" | "system" | null;
  cancelReason: "request_expired" | "payment_not_completed" | null;
  change: {
    kind: "dates";
    previousTotal: string | null;
    newTotal: string | null;
  } | null;
};

/** Concierge's alerts (VAY-2552): a chat handed to the team, Instagram no longer connected, or Meta's
 * 90-day data access ending soon. */
export type HostNotificationConcierge = {
  /** The guest's Instagram username (handover), or the hotel's account (connection). */
  username: string | null;
  guestName: string | null;
  /** Why Concierge handed the chat over, or why the connection ended. */
  reason: string | null;
  /** When Meta's data access ends (reconnect only). */
  accessEndsAt: string | null;
  /** What the guest asked about, as Concierge read it (handover only); absent from an older API. */
  askedAbout?: {
    checkIn: string | null;
    checkOut: string | null;
    month: string | null;
    nights: number | null;
    adults: number | null;
    children: number | null;
    /** Everyone together while the children aren't known; absent from an older API. */
    guests?: number | null;
  } | null;
};

/** An open problem from PMS → Channel manager (VAY-2744): a booking that couldn't be added, one on closed
 * nights, a channel that refused an update… It stays until someone solves it, a retry fixes it or its stay is
 * over. */
export type HostNotificationChannelProblem = {
  id: string;
  eventType: string;
  /** The OTA as Channex names it ("BookingCom", "AirBNB"), when known. */
  channel: string | null;
  roomTypeName: string | null;
  dateFrom: string | null;
  dateTo: string | null;
  /** The OTA's own reservation code. */
  reference: string | null;
  errorType: string | null;
  firstOccurredAt: string;
  /** Whether the person may mark it as solved (whoever may Retry import). */
  canSolve: boolean;
};

export type HostNotification = {
  key: string;
  kind: HostNotificationKind;
  category: HostNotificationCategory;
  occurredAt: string;
  read: boolean;
  /** Someone on the property's team marked it done (VAY-2591); a done item is read. False from an API
   * before that. */
  done: boolean;
  booking?: HostNotificationBooking;
  promo?: { id: string; code: string; validUntil: string | null; uses: number; maxUses: number };
  /** The new member's name, or null when their account has none. */
  member?: { name: string | null; role: string };
  concierge?: HostNotificationConcierge;
  /** A live rate on Booking.com and Airbnb closed because its offer changed (VAY-2697). */
  closedRates?: {
    reasons: ("meals" | "currency" | "guests" | "failed")[];
    canViewDetails: boolean;
  };
  channelProblem?: HostNotificationChannelProblem;
};

export type HostNotificationSyncAlert = {
  key: string;
  read: boolean;
  domains: ("ari" | "booking")[];
  failedAt: string;
  lastSuccessAt: string | null;
  canRetry: boolean;
  /** Whether the person may open PMS → Channel manager ("View details"). */
  canViewDetails: boolean;
};

export type HostNotificationFeed = {
  /** When the API read the feed; "Mark all read" sends it back. */
  generatedAt: string;
  timeZone: string;
  items: HostNotification[];
  syncAlert: HostNotificationSyncAlert | null;
  unread: { all: number; bookings: number; needsAction: number; updates: number };
  badge: "none" | "blue" | "red";
  /** Whether "View booking" opens the booking's page in PMS (VAY-2480); otherwise it opens Reservations
   * here. */
  canOpenPmsBookings: boolean;
};

/** The app's API client: Booking Admin's or PMS's (VAY-2591), with their session and CSRF handling. */
export type HostNotificationsHttp = {
  get<T>(endpoint: string, options?: RequestInit): Promise<T>;
  post<T>(endpoint: string, data?: unknown, options?: RequestInit): Promise<T>;
};

const KINDS = new Set<string>([
  "booking_new",
  "booking_modified",
  "booking_cancelled",
  "payment_not_received",
  "promo_ending",
  "promo_limit_reached",
  "team_member_joined",
  "concierge_handover",
  "concierge_connection_lost",
  "concierge_reconnect",
  "channel_rate_closed",
  "channel_problem",
]);
const CLOSED_RATE_REASONS = new Set<string>(["meals", "currency", "guests", "failed"]);
const CATEGORIES = new Set<string>(["bookings", "needs_action", "updates"]);
const record = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);
const count = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;
const uuid = (v: unknown): v is string =>
  typeof v === "string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const day = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);
const text = (v: unknown): v is string | null => v === null || typeof v === "string";
// A real calendar day, so formatting it can't throw (not "2027-01-32").
const realDay = (v: unknown) =>
  day(v) &&
  !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) &&
  new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;
const asked = (v: unknown) =>
  record(v) &&
  (v.checkIn === null || realDay(v.checkIn)) &&
  (v.checkOut === null || realDay(v.checkOut)) &&
  (v.month === null || (typeof v.month === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(v.month))) &&
  [v.nights, v.adults, v.children].every((n) => n === null || count(n)) &&
  (v.guests === undefined || v.guests === null || count(v.guests));

/** Whether the bell can read a property's notifications: Booking Admin's selected id must be the
 * property's UUID. */
export function isNotificationPropertyId(propertyId: string | undefined): propertyId is string {
  return uuid(propertyId);
}

/** A time zone this browser knows, else UTC: Intl throws on one it doesn't. */
function knownTimeZone(timeZone: string): string {
  try {
    new Intl.DateTimeFormat("en", { timeZone });
    return timeZone;
  } catch {
    return "UTC";
  }
}

function path(propertyId: string, suffix = ""): string {
  if (!uuid(propertyId)) throw new Error("Choose a property before opening notifications.");
  return `/api/booking/properties/${propertyId.toLowerCase()}/notifications${suffix}`;
}

const CHANNEL_PROBLEMS = "?channelProblems=1";

/** VAY-2744: a channel problem was solved or brought back on this page (bell, dashboard or Channel manager):
 * the others read theirs again, so it clears in all three at once. */
export const CHANNEL_PROBLEMS_CHANGED = "vayada:channel-problems-changed";
export function announceChannelProblemsChanged(): void {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(CHANNEL_PROBLEMS_CHANGED));
}

function alertPath(propertyId: string, alertId: string, action: "solve" | "unsolve"): string {
  if (!uuid(propertyId) || !uuid(alertId)) throw new Error("This problem can't be changed here.");
  return `/api/pms/properties/${propertyId.toLowerCase()}/channex/alerts/${alertId.toLowerCase()}/${action}`;
}

function item(v: unknown): v is HostNotification {
  return (
    record(v) &&
    typeof v.key === "string" &&
    KINDS.has(v.kind as string) &&
    CATEGORIES.has(v.category as string) &&
    typeof v.occurredAt === "string" &&
    !Number.isNaN(Date.parse(v.occurredAt)) &&
    typeof v.read === "boolean" &&
    (v.done === undefined || typeof v.done === "boolean") &&
    (v.booking === undefined ||
      (record(v.booking) &&
        typeof v.booking.reference === "string" &&
        day(v.booking.checkIn) &&
        day(v.booking.checkOut) &&
        typeof v.booking.currency === "string" &&
        /^[A-Z]{3}$/.test(v.booking.currency))) &&
    (v.promo === undefined ||
      (record(v.promo) &&
        typeof v.promo.code === "string" &&
        (v.promo.validUntil === null || day(v.promo.validUntil)))) &&
    (v.member === undefined ||
      (record(v.member) && (v.member.name === null || typeof v.member.name === "string"))) &&
    (v.concierge === undefined ||
      (record(v.concierge) &&
        text(v.concierge.username) &&
        text(v.concierge.guestName) &&
        text(v.concierge.reason) &&
        (v.concierge.accessEndsAt === null ||
          (typeof v.concierge.accessEndsAt === "string" &&
            !Number.isNaN(Date.parse(v.concierge.accessEndsAt)))) &&
        (v.concierge.askedAbout === undefined ||
          v.concierge.askedAbout === null ||
          asked(v.concierge.askedAbout)))) &&
    (v.closedRates === undefined ||
      (record(v.closedRates) &&
        Array.isArray(v.closedRates.reasons) &&
        v.closedRates.reasons.length > 0 &&
        v.closedRates.reasons.every((reason) => CLOSED_RATE_REASONS.has(reason as string)) &&
        typeof v.closedRates.canViewDetails === "boolean")) &&
    (v.channelProblem === undefined ||
      (record(v.channelProblem) &&
        uuid(v.channelProblem.id) &&
        typeof v.channelProblem.eventType === "string" &&
        text(v.channelProblem.channel) &&
        text(v.channelProblem.roomTypeName) &&
        (v.channelProblem.dateFrom === null || realDay(v.channelProblem.dateFrom)) &&
        (v.channelProblem.dateTo === null || realDay(v.channelProblem.dateTo)) &&
        text(v.channelProblem.reference) &&
        text(v.channelProblem.errorType) &&
        typeof v.channelProblem.canSolve === "boolean")) &&
    // Concierge's, closed rates' and channel problems' items come with their details.
    (!String(v.kind).startsWith("concierge_") || v.concierge !== undefined) &&
    (v.kind !== "channel_rate_closed" || v.closedRates !== undefined) &&
    (v.kind !== "channel_problem" || v.channelProblem !== undefined)
  );
}

export function parseHostNotificationFeed(v: unknown): HostNotificationFeed | null {
  if (
    !record(v) ||
    typeof v.generatedAt !== "string" ||
    typeof v.timeZone !== "string" ||
    !Array.isArray(v.items)
  )
    return null;
  const unread = v.unread;
  if (
    !record(unread) ||
    !count(unread.all) ||
    !count(unread.bookings) ||
    !count(unread.needsAction) ||
    !count(unread.updates) ||
    !["none", "blue", "red"].includes(v.badge as string)
  )
    return null;
  const alert = v.syncAlert;
  if (
    alert !== null &&
    !(
      record(alert) &&
      typeof alert.key === "string" &&
      typeof alert.read === "boolean" &&
      Array.isArray(alert.domains) &&
      typeof alert.failedAt === "string" &&
      (alert.lastSuccessAt === null || typeof alert.lastSuccessAt === "string") &&
      typeof alert.canRetry === "boolean"
    )
  )
    return null;
  // A kind this version doesn't know (from a newer API), or a row it can't show, is skipped.
  const items = v.items.filter(item).map((entry) => ({ ...entry, done: entry.done === true }));
  return {
    ...(v as HostNotificationFeed),
    timeZone: knownTimeZone(v.timeZone),
    items,
    syncAlert: alert
      ? { ...(alert as HostNotificationSyncAlert), canViewDetails: alert.canViewDetails === true }
      : null,
    canOpenPmsBookings: v.canOpenPmsBookings === true,
  };
}

export function createHostNotificationsClient(http: HostNotificationsHttp) {
  return {
    async load(propertyId: string, signal?: AbortSignal): Promise<HostNotificationFeed> {
      const feed = parseHostNotificationFeed(
        // VAY-2744: this bell shows channel problems (an older one isn't sent them).
        await http.get<unknown>(path(propertyId, CHANNEL_PROBLEMS), { signal, cache: "no-store" }),
      );
      if (!feed) throw new Error("Notifications could not be loaded.");
      return feed;
    },
    // keepalive: a mark made right before a page change still reaches the API.
    async markRead(propertyId: string, keys: string[]): Promise<void> {
      await http.post(path(propertyId, "/read"), { keys }, { keepalive: true });
    },
    /** Removes the person's read marks; on a done item it also undoes "Mark as done" for the team. */
    async markUnread(propertyId: string, keys: string[]): Promise<void> {
      await http.post(path(propertyId, "/unread"), { keys }, { keepalive: true });
    },
    /** "Mark as done", for the property's whole team (needs-action items only). */
    async markDone(propertyId: string, keys: string[]): Promise<void> {
      await http.post(path(propertyId, "/done"), { keys }, { keepalive: true });
    },
    /** Marks what the person saw: items up to the feed's generatedAt, and the sync card it showed. */
    async markAllRead(
      propertyId: string,
      seen: { before: string; syncAlertKey: string | null },
    ): Promise<void> {
      await http.post(path(propertyId, `/read-all${CHANNEL_PROBLEMS}`), seen, { keepalive: true });
    },
    /** VAY-2744: "Mark as solved" on a channel problem, for the whole team; the same as on PMS → Channel
     * manager. A booking that couldn't be added needs the hotel's answer first (`confirmed`). It only removes
     * the message: never the booking, the calendar or anything on Booking.com or Airbnb. */
    async solveChannelProblem(propertyId: string, alertId: string, confirmed: boolean) {
      await http.post(alertPath(propertyId, alertId, "solve"), { round: 0, confirmed });
    },
    /** Undo of "Mark as solved", for a few minutes after it. */
    async unsolveChannelProblem(propertyId: string, alertId: string) {
      await http.post(alertPath(propertyId, alertId, "unsolve"), { round: 0 });
    },
    /** "Retry sync": the same command as PMS → Channel manager → Sync now, once per failing sync.
     * Returns the operations to follow. */
    async retrySync(propertyId: string, domains: ("ari" | "booking")[]): Promise<string[]> {
      if (!uuid(propertyId)) throw new Error("Choose a property before retrying the sync.");
      const operations: string[] = [];
      for (const domain of domains) {
        const id = crypto.randomUUID();
        const operation = await http.post<unknown>(
          `/api/pms/properties/${propertyId.toLowerCase()}/channex/commands`,
          {
            commandId: id,
            idempotencyKey: id,
            operationType: domain === "ari" ? "sync_ari" : "sync_bookings",
          },
        );
        if (!record(operation) || typeof operation.operationId !== "string")
          throw new Error("The sync could not be started.");
        operations.push(operation.operationId);
      }
      return operations;
    },
    /** Where a sync operation stands: done, failed, or still running. */
    async syncOperationStatus(
      propertyId: string,
      operationId: string,
    ): Promise<"succeeded" | "failed" | "running"> {
      if (!uuid(propertyId)) throw new Error("Choose a property before checking the sync.");
      const operation = await http.get<unknown>(
        `/api/pms/properties/${propertyId.toLowerCase()}/channex/operations/${encodeURIComponent(operationId)}`,
        { cache: "no-store" },
      );
      const status = record(operation) ? operation.status : null;
      if (status === "succeeded") return "succeeded";
      if (status === "failed" || status === "dead_lettered") return "failed";
      return "running";
    },
  };
}

/** The feed and marks API, Retry sync included, as each app builds it from its own client. */
export type HostNotificationsClient = ReturnType<typeof createHostNotificationsClient>;
