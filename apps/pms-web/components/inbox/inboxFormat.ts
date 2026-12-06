import type { InboxChannel, InboxReplyRoute, InboxThread } from "@/services/messaging";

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

export function formatInboxTime(value: string, now = new Date()): string {
  const date = new Date(value);
  const difference = now.getTime() - date.getTime();
  if (!Number.isFinite(difference)) return "";
  const minutes = Math.max(0, Math.floor(difference / 60_000));
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  if (hours < 24 * 7) return `${Math.floor(hours / 24)}d`;
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export function formatInboxDate(value: string): string {
  return new Date(value).toLocaleDateString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
  });
}

export function formatInboxDateTime(value: string): string {
  return new Date(value).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** "11 Dec": the day Concierge may answer an Instagram chat again. */
export function formatInboxDay(value: string): string {
  return new Date(value).toLocaleDateString(undefined, { month: "short", day: "numeric" });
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
