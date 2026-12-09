/**
 * Concierge's channel boundary (VAY-2537). The core never knows which messaging app a message came
 * from: each channel (Instagram first, WhatsApp later) is an adapter that checks and reads its own
 * webhooks, turns them into the neutral events below, and sends the neutral messages below.
 */

export type ConciergeChannel = "instagram";

/** What the core needs to know about a connected account to send for it. */
export type ChannelAccount = {
  channel: ConciergeChannel;
  /** The hotel's account at the channel, e.g. its Instagram account id. */
  externalAccountId: string;
  /** Decrypted only for the send; never logged or stored outside the encrypted column. */
  accessToken: string;
  /** Meta's Facebook-login path sends through the Page that carries the Instagram account. */
  externalPageId: string | null;
};

type EventBase = {
  channel: ConciergeChannel;
  externalAccountId: string;
  /** The guest's id at the channel, scoped to the hotel's account (Instagram's IGSID). */
  guestExternalId: string;
  occurredAt: Date;
};

/** Guest text is untrusted data, never an instruction (ai/guestText labels it before any model sees it). */
export type ChannelEvent =
  | (EventBase & {
      kind: "guest_message";
      messageId: string;
      text: string | null;
      /** Photos, voice notes, stickers, story replies: Concierge never answers these on its own. */
      hasAttachment: boolean;
      /** VAY-2544: the payload of a quick reply Concierge offered, when the guest tapped one. */
      quickReply?: string | null;
    })
  /** A tap on a button Concierge sent; `payload` is what Concierge put on the button. */
  | (EventBase & { kind: "button_tap"; messageId: string; payload: string })
  /**
   * A message the hotel's own account sent that Concierge did not send: someone from the team
   * answered in the messaging app. Concierge then steps back in this chat.
   */
  | (EventBase & { kind: "team_reply"; messageId: string; text: string | null })
  /** A message in the chat was unsent (by the guest or the hotel's account): its text leaves the Inbox. */
  | (EventBase & { kind: "message_unsent"; messageId: string });

export type OfferCard = {
  /** Up to 80 characters (Instagram's limit). */
  title: string;
  subtitle: string;
  imageUrl: string | null;
  /** HTTPS link to the offer page; the card's button and the card itself open it. */
  url: string;
  buttonLabel: string;
};

/** A button under a text that answers with its title (Instagram: up to 13, title up to 20). */
export type QuickReply = { title: string; payload: string };

export type OutboundMessage =
  | { kind: "text"; text: string; quickReplies?: readonly QuickReply[] }
  /** Up to 10 cards; the first is Concierge's pick. Sent as one carousel after the text. */
  | { kind: "offer_cards"; cards: readonly OfferCard[] }
  | { kind: "typing" };

export type SendResult =
  | { ok: true; messageId: string | null }
  /**
   * "window_closed": the channel no longer allows a message to this guest (Instagram: 24 hours
   * after the guest's last message). "connection_lost": the token was revoked or expired.
   * "rate_limited" and "failed" may be retried later.
   */
  | { ok: false; reason: "window_closed" | "connection_lost" | "rate_limited" | "failed" };

export type GuestProfile = { name: string | null; username: string | null };

export interface ConciergeChannelAdapter {
  readonly channel: ConciergeChannel;
  /** True only when the raw body carries the channel's valid signature. Checked before parsing. */
  verifySignature(rawBody: Buffer, headers: Readonly<Record<string, unknown>>): boolean;
  /** Events this core understands; anything else in the payload is dropped. */
  parseEvents(rawBody: Buffer): ChannelEvent[];
  send(
    account: ChannelAccount,
    guestExternalId: string,
    message: OutboundMessage,
  ): Promise<SendResult>;
  readGuestProfile(account: ChannelAccount, guestExternalId: string): Promise<GuestProfile | null>;
}
