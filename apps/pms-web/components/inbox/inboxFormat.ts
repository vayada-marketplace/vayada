import type {
  InboxChannel,
  InboxMessage,
  InboxReplyRoute,
  InboxThread,
} from "@/services/messaging";

export function inboxGuestName(thread: Pick<InboxThread, "guest">): string {
  return thread.guest.displayName?.trim() || "Unknown guest";
}

export type InboxSourceBadge = { label: string; letter: string; className: string };

type InboxChannelEntry = {
  /** The channel filter's option label (translation key). */
  filterLabelKey: string;
  /** The badge a conversation on this channel shows. */
  badge: InboxSourceBadge;
  /** OTA only: the badge per provider, keyed by the lowercased provider name without underscores. */
  providers?: Readonly<Record<string, InboxSourceBadge>>;
};

const BOOKING_COM: InboxSourceBadge = {
  label: "Booking.com",
  letter: "B",
  className: "bg-[#003580]",
};

/** Every Inbox channel in one place: its filter option and its conversations' badge. A new channel
 * (Concierge's Instagram, VAY-2496) adds one entry here and its value to InboxChannel. */
export const INBOX_CHANNELS = {
  ota: {
    filterLabelKey: "inbox.channelOta",
    badge: { label: "OTA", letter: "O", className: "bg-gray-500" },
    providers: {
      "booking.com": BOOKING_COM,
      bookingcom: BOOKING_COM,
      airbnb: { label: "Airbnb", letter: "A", className: "bg-rose-500" },
    },
  },
  email: {
    filterLabelKey: "inbox.channelEmail",
    badge: { label: "Email", letter: "E", className: "bg-emerald-600" },
  },
  instagram: {
    filterLabelKey: "inbox.channelInstagram",
    badge: { label: "Instagram", letter: "I", className: "bg-[#E1306C]" },
  },
} as const satisfies Record<InboxChannel, InboxChannelEntry>;

export function inboxChannelFilterValue(value: string | null): InboxChannel | "" {
  return value !== null && Object.hasOwn(INBOX_CHANNELS, value) ? (value as InboxChannel) : "";
}

export function inboxSourceBadge(
  thread: Pick<InboxThread, "channel" | "providerChannel">,
): InboxSourceBadge {
  const entry: InboxChannelEntry | undefined = Object.hasOwn(INBOX_CHANNELS, thread.channel)
    ? INBOX_CHANNELS[thread.channel]
    : undefined;
  const provider = thread.providerChannel?.trim();
  if (entry && (!entry.providers || !provider)) return entry.badge;
  const known = provider && entry?.providers?.[provider.toLowerCase().replaceAll("_", "")];
  if (known) return known;
  // An OTA provider (or a channel) this map does not know yet: its own name, on the neutral badge.
  const label = provider || thread.channel || "OTA";
  return { label, letter: label.charAt(0), className: "bg-gray-500" };
}

export function inboxSourceLabel(thread: Pick<InboxThread, "channel" | "providerChannel">): string {
  return inboxSourceBadge(thread).label;
}

export function inboxContextLabel(
  thread: Pick<InboxThread, "conversationContext"> & Partial<Pick<InboxThread, "concierge">>,
): string {
  // An Instagram chat is named by the guest's username, when the reader may see it.
  if (thread.concierge)
    return thread.concierge.guestUsername ? `@${thread.concierge.guestUsername}` : "Direct message";
  const context = thread.conversationContext;
  if (context.state === "linked") return context.reference;
  if (context.state === "inquiry") return `Inquiry · ${context.sourceReference}`;
  return context.sourceReference
    ? `Unlinked · ${context.sourceReference}`
    : "Unlinked conversation";
}

export function inboxPreview(thread: Pick<InboxThread, "lastMessage">): string {
  if (!thread.lastMessage.at) return "No messages yet";
  if (thread.lastMessage.preview?.trim()) return thread.lastMessage.preview.trim();
  return thread.lastMessage.hasAttachments ? "Attachment" : "Message unavailable";
}

export function inboxRouteLabel(route: InboxReplyRoute): string {
  if (route.state === "ready") {
    return route.channel === "email"
      ? "Replying by email"
      : `Replying through ${providerLabel(route.providerChannel)}`;
  }
  return `Reply unavailable · ${heldRouteReason(route.reasonCode)}`;
}

export function heldRouteReason(
  reason: Extract<InboxReplyRoute, { state: "held" }>["reasonCode"],
): string {
  switch (reason) {
    case "channel_connection_inactive":
      return "channel connection is inactive";
    case "provider_conversation_unavailable":
      return "provider conversation is unavailable";
    case "ota_replies_disabled":
      return "answer in Booking.com or Airbnb for now";
    case "reply_in_instagram":
      return "reply to the guest in Instagram";
    case "guest_email_unavailable":
      return "guest email is unavailable";
    case "approved_sender_unavailable":
      return "approved sender is unavailable";
    case "email_policy_disallowed":
      return "email policy does not allow this reply";
  }
}

/**
 * VAY-2650: the Intl locale for the PMS language, so dates follow the PMS and not the browser.
 * VAY-2745: English reads month first, "Sat, Dec 5" and stays "Dec 5 – 12", as Channel Manager,
 * Calendar and Reservations show them.
 */
export function inboxDateLocale(language?: string): string | undefined {
  if (!language) return undefined;
  return language === "en" ? "en-US" : language;
}

export function formatInboxTime(value: string, now = new Date(), language?: string): string {
  const date = new Date(value);
  const difference = now.getTime() - date.getTime();
  if (!Number.isFinite(difference)) return "";
  const minutes = Math.max(0, Math.floor(difference / 60_000));
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  if (hours < 24 * 7) return `${Math.floor(hours / 24)}d`;
  return date.toLocaleDateString(inboxDateLocale(language), { month: "short", day: "numeric" });
}

/** How long the guest has waited, in its largest whole unit: 20 minutes, 5 hours, 3 days (VAY-2650). */
export function inboxWait(
  value: string,
  now = new Date(),
): { count: number; unit: "minutes" | "hours" | "days" } | null {
  const minutes = Math.floor((now.getTime() - new Date(value).getTime()) / 60_000);
  if (!Number.isFinite(minutes)) return null;
  if (minutes < 60) return { count: Math.max(1, minutes), unit: "minutes" };
  const hours = Math.floor(minutes / 60);
  return hours < 24
    ? { count: hours, unit: "hours" }
    : { count: Math.floor(hours / 24), unit: "days" };
}

/** "Sat, Dec 12"; in `timeZone` when given (the hotel's), else in the browser's. */
export function formatInboxDate(value: string, language?: string, timeZone?: string): string {
  return new Date(value).toLocaleDateString(inboxDateLocale(language), {
    weekday: "short",
    month: "short",
    day: "numeric",
    ...(timeZone ? { timeZone } : {}),
  });
}

export function formatInboxDateTime(value: string, language?: string): string {
  return new Date(value).toLocaleString(inboxDateLocale(language), {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    // The 24-hour clock, as the rest of the hotel's day, also in month-first English.
    hourCycle: "h23",
  });
}

/** "Dec 11": the day Concierge may answer an Instagram chat again. */
export function formatInboxDay(value: string, language?: string): string {
  return new Date(value).toLocaleDateString(inboxDateLocale(language), {
    month: "short",
    day: "numeric",
  });
}

/** A stay's dates, which are calendar days: "Dec 6 – 9", or with weekdays "Sun, Dec 6 – Wed, Dec 9". */
export function formatInboxStayDates(
  checkIn: string,
  checkOut: string,
  language?: string,
  withWeekday = false,
): string {
  const start = new Date(`${checkIn}T00:00:00Z`);
  const end = new Date(`${checkOut}T00:00:00Z`);
  if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()))
    return `${checkIn} – ${checkOut}`;
  const format = new Intl.DateTimeFormat(inboxDateLocale(language), {
    ...(withWeekday ? { weekday: "short" as const } : {}),
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });
  // Across New Year, Intl adds both years ("28 Dec 2026 – 2 Jan 2027"); the row has no room for them.
  return start.getUTCFullYear() === end.getUTCFullYear()
    ? format.formatRange(start, end)
    : `${format.format(start)}\u2009–\u2009${format.format(end)}`;
}

/** One calendar day of a stay ("2026-12-09"), whatever the browser's zone: "Wed, Dec 9". */
export function formatInboxCalendarDay(day: string, language?: string, withWeekday = true): string {
  const date = new Date(`${day}T00:00:00Z`);
  if (!Number.isFinite(date.getTime())) return day;
  return date.toLocaleDateString(inboxDateLocale(language), {
    ...(withWeekday ? { weekday: "short" as const } : {}),
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });
}

/**
 * VAY-2650 (pick B1): a long message the hotel sent outside vayada, in the channel's own tools.
 * Booking.com's automatic messages arrive this way; the API says so with delivery.origin "channel"
 * (only for messages imported after vayada held the hotel's connection, so an old vayada reply never
 * folds). The conversation shows them folded to one line.
 */
export function inboxFoldsMessage(
  message: Pick<InboxMessage, "direction" | "delivery" | "sender" | "text">,
  channel: InboxChannel,
): boolean {
  if (
    channel !== "ota" ||
    message.direction !== "outbound" ||
    message.delivery?.origin !== "channel"
  )
    return false;
  if (message.sender.type === "concierge" || !message.text) return false;
  const text = message.text.trim();
  return text.split("\n").length > 4 || text.length > 320;
}

/** The list row's stay instead of the booking number: "6–9 Dec · Studio 1" (VAY-2650). */
export function inboxStayLabel(
  thread: Pick<InboxThread, "conversationContext"> & Partial<Pick<InboxThread, "concierge">>,
  language?: string,
  inquiryLabel = "Inquiry",
): string {
  if (thread.concierge) return inboxContextLabel(thread);
  const context = thread.conversationContext;
  if (context.state === "linked") {
    return [
      formatInboxStayDates(context.stay.checkIn, context.stay.checkOut, language),
      context.stay.roomName,
    ]
      .filter(Boolean)
      .join(" · ");
  }
  if (context.state === "inquiry" && context.arrivalDate && context.departureDate)
    return `${inquiryLabel} · ${formatInboxStayDates(context.arrivalDate, context.departureDate, language)}`;
  return inboxContextLabel(thread);
}

/** "2026-12-11": the property's calendar day now, for stay dates. */
export function propertyToday(timeZone: string, now = new Date()): string {
  const parts = dateTimeParts(now, timeZone);
  return parts
    ? `${pad(parts.year, 4)}-${pad(parts.month)}-${pad(parts.day)}`
    : now.toISOString().slice(0, 10);
}

/** The next calendar day of "2026-12-11". */
export function nextDay(day: string): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

/** A thank-you word in the languages guests write to Bali and European hotels in. */
const THANK_YOU =
  /\b(thanks?|thank you|thx|dank(e|en)?|merci|grazie|gracias|terima kasih|makasih|obrigad[oa]|bedankt)\b/i;

/**
 * VAY-2650: the one status chip a list row shows, most urgent first: an AI draft waits, the guest
 * waits for an answer, the guest only said thanks after the stay (pick C1, a hint: staff still mark
 * it done), or the hotel answered last. A Snoozed conversation shows until when; Done shows none.
 */
export type InboxRowStatus =
  | { kind: "ai_draft" }
  | { kind: "unanswered"; since: string | null }
  | { kind: "no_reply_needed" }
  | { kind: "waiting_on_guest" }
  | { kind: "snoozed"; until: string };

export function inboxRowStatus(
  thread: Pick<
    InboxThread,
    "attentionState" | "followUpAt" | "lastMessage" | "replyDraftWaiting" | "conversationContext"
  >,
  today: string,
): InboxRowStatus | null {
  if (thread.attentionState === "done") return null;
  if (thread.attentionState === "follow_up")
    return thread.followUpAt ? { kind: "snoozed", until: thread.followUpAt } : null;
  if (thread.replyDraftWaiting) return { kind: "ai_draft" };
  const { direction, undelivered, at, preview } = thread.lastMessage;
  if (direction === "inbound") {
    if (isClosingThanks(preview) && stayEnded(thread.conversationContext, today))
      return { kind: "no_reply_needed" };
    return { kind: "unanswered", since: at };
  }
  // The hotel's reply that was held or failed: the guest is still waiting.
  if (direction === "outbound")
    return undelivered ? { kind: "unanswered", since: null } : { kind: "waiting_on_guest" };
  return null;
}

/** A short thank-you that asks nothing: "Thanks! Could you send the invoice?" still waits for an answer. */
function isClosingThanks(text: string | null): boolean {
  const trimmed = text?.trim() ?? "";
  return (
    trimmed.length > 0 &&
    trimmed.length <= 120 &&
    !/[?？¿]/.test(trimmed) &&
    THANK_YOU.test(trimmed)
  );
}

function stayEnded(context: InboxThread["conversationContext"], today: string): boolean {
  return context.state === "linked" && context.stay.checkOut <= today;
}

/** The stay's state in the conversation header: "Arrives tomorrow", "In house", "Checked out". */
export type InboxStayStatus =
  | "inquiry"
  | "cancelled"
  | "no_show"
  | "arrives_today"
  | "arrives_tomorrow"
  | "in_house"
  | "checked_out"
  | "upcoming"
  | null;

export function inboxStayStatus(
  context: InboxThread["conversationContext"],
  today: string,
): InboxStayStatus {
  if (context.state === "inquiry") return "inquiry";
  if (context.state !== "linked") return null;
  const { status, checkIn, checkOut } = context.stay;
  if (["canceled", "cancelled", "declined", "expired"].includes(status)) return "cancelled";
  if (status === "no_show") return "no_show";
  if (checkOut <= today) return "checked_out";
  if (checkIn <= today) return checkIn === today ? "arrives_today" : "in_house";
  return checkIn === nextDay(today) ? "arrives_tomorrow" : "upcoming";
}

/** The hotel's Instagram messages: "Open in Instagram" without the guest's username. */
export const INSTAGRAM_INBOX_URL = "https://www.instagram.com/direct/inbox/";

/** The guest's Instagram profile ("Open in Instagram", decision 14). */
export function instagramProfileUrl(username: string): string {
  return `https://www.instagram.com/${encodeURIComponent(username)}/`;
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatPropertyDateTimeInput(date: Date, timeZone: string): string | null {
  const parts = dateTimeParts(date, timeZone);
  if (!parts) return null;
  return `${pad(parts.year, 4)}-${pad(parts.month)}-${pad(parts.day)}T${pad(parts.hour)}:${pad(parts.minute)}`;
}

export function propertyLocalDateTimeToIso(value: string, timeZone: string): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value);
  if (!match) return null;
  const [, year, month, day, hour, minute] = match.map(Number);
  const wallTime = Date.UTC(year!, month! - 1, day!, hour!, minute!);
  if (!Number.isFinite(wallTime)) return null;

  let instant = wallTime;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const parts = dateTimeParts(new Date(instant), timeZone);
    if (!parts) return null;
    const representedWallTime = Date.UTC(
      parts.year,
      parts.month - 1,
      parts.day,
      parts.hour,
      parts.minute,
    );
    const corrected = wallTime - (representedWallTime - instant);
    if (corrected === instant) break;
    instant = corrected;
  }

  const date = new Date(instant);
  return formatPropertyDateTimeInput(date, timeZone) === value ? date.toISOString() : null;
}

function dateTimeParts(date: Date, timeZone: string) {
  try {
    const values = Object.fromEntries(
      new Intl.DateTimeFormat("en-CA", {
        timeZone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      })
        .formatToParts(date)
        .filter(({ type }) => type !== "literal")
        .map(({ type, value }) => [type, Number(value)]),
    );
    if ([values.year, values.month, values.day, values.hour, values.minute].some(Number.isNaN)) {
      return null;
    }
    return values as Record<"year" | "month" | "day" | "hour" | "minute", number>;
  } catch {
    return null;
  }
}

function pad(value: number, length = 2): string {
  return String(value).padStart(length, "0");
}

function providerLabel(providerChannel: string | null): string {
  return inboxSourceLabel({ channel: "ota", providerChannel });
}

/**
 * VAY-2745: the Inbox's line under the title, "7 need a reply · 2 unread". `unread` counts unread
 * conversations (the menu's Inbox badge); that part is left out at 0.
 */
export function inboxSubtitle(
  needsReply: number,
  unread: number | null,
  t: (key: string, params?: Record<string, string | number>) => string,
): string {
  const parts = [
    needsReply === 0
      ? t("inbox.subtitleNoneNeedsReply")
      : t(needsReply === 1 ? "inbox.subtitleNeedsReply" : "inbox.subtitleNeedsReplyPlural", {
          count: needsReply,
        }),
  ];
  if (unread) parts.push(t("inbox.subtitleUnread", { count: unread }));
  return parts.join(" · ");
}
