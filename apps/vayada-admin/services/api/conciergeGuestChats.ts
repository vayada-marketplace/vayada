import { apiClient } from "./client";

/**
 * VAY-2553 (decision 255, layout A of decision 259): vayada staff delete a guest's Concierge chat
 * when the guest asks by email. One search across every hotel by Instagram username
 * (POST, so the username stays out of request logs), then delete one chat. Searching needs
 * vayada staff access; deleting needs platform admin access, as for AI budgets.
 */
export type GuestChat = {
  conversationId: string;
  propertyId: string;
  hotelName: string | null;
  /** The hotel's Instagram account the guest wrote to. */
  hotelAccount: string | null;
  guestUsername: string;
  guestName: string | null;
  status: string;
  lastGuestMessageAt: string | null;
  /** Messages in the chat's Inbox thread; 0 when it has none. */
  messages: number;
};

const BASE = "/api/platform/admin/concierge/guest-chats";

export const guestChatsService = {
  search: (username: string) =>
    // unnamed: open chats with no username yet, which no search can find (VAY-2714).
    apiClient.post<{ chats: GuestChat[]; unnamed: number }>(`${BASE}/search`, { username }),
  delete: (conversationId: string) =>
    apiClient.post<{ deleted: true; propertyId: string }>(
      `${BASE}/${encodeURIComponent(conversationId)}/delete`,
    ),
};

/** The username as the server compares it ("@Mara.Travels " → "mara.travels"), or null when it
 * isn't one: letters, digits, dots and underscores, up to 30. */
export function instagramUsername(input: string): string | null {
  const username = input.trim().replace(/^@/, "").toLowerCase();
  return /^[a-z0-9._]{1,30}$/.test(username) ? username : null;
}

export const hotelLabel = (chat: GuestChat) => chat.hotelName?.trim() || "Unnamed hotel";

/** "Mara T. · @mara.travels", or the username alone. */
export function guestLabel(chat: GuestChat): string {
  const name = chat.guestName?.trim();
  return name ? `${name} · @${chat.guestUsername}` : `@${chat.guestUsername}`;
}

/** "3 Dec 2026" (UTC). */
export function dayLabel(at: string | null): string {
  return at
    ? new Date(at).toLocaleDateString("en-GB", {
        day: "numeric",
        month: "short",
        year: "numeric",
        timeZone: "UTC",
      })
    : "—";
}

/** The first line of what the delete dialog says goes. */
export function messagesGone(messages: number): string {
  if (messages === 1) return "the text of its 1 message";
  if (messages > 1) return `the text of all ${messages} messages and replies`;
  return "the text of its messages and replies";
}
