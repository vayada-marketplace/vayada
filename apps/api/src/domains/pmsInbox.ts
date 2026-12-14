import type { AuthorityNarrowing } from "@vayada/backend-auth";

import type { MessageTextRefusal } from "./guestSendText.js";

export const NATIVE_GUEST_INBOX_CONTRACT_VERSION = "native-guest-inbox.v2" as const;

export type PmsInboxReplyRoute =
  | { state: "ready"; channel: "ota" | "email"; providerChannel: string | null; reasonCode: null }
  | {
      state: "held";
      channel: null;
      providerChannel: string | null;
      reasonCode:
        | "channel_connection_inactive"
        | "provider_conversation_unavailable"
        | "ota_replies_disabled"
        // VAY-2496: Instagram guests are answered by Concierge or in the Instagram app.
        | "reply_in_instagram"
        | "guest_email_unavailable"
        | "approved_sender_unavailable"
        | "email_policy_disallowed";
    };

/** VAY-2605: under the claimed Channex scope only hotels on the reply list answer Booking.com and
 * Airbnb guests from the Inbox; unset (outside that scope), every connected hotel may. */
export function pmsInboxOtaRepliesAllowed(
  otaReplyPropertyIds: readonly string[] | undefined,
  propertyId: string,
): boolean {
  return (
    otaReplyPropertyIds === undefined || otaReplyPropertyIds.includes(propertyId.toLowerCase())
  );
}

export type PmsInboxEmailReplyRoute =
  | { state: "ready"; channel: "email"; providerChannel: null; reasonCode: null }
  | {
      state: "held";
      channel: null;
      providerChannel: null;
      reasonCode:
        | "guest_email_unavailable"
        | "approved_sender_unavailable"
        | "email_policy_disallowed";
    };

export type PmsInboxEmailReplyRouteReadPort = {
  resolveReplyRoutes(input: {
    propertyId: string;
    threads: readonly { threadId: string; guestEmail: string | null }[];
  }): Promise<
    readonly {
      propertyId: string;
      threadId: string;
      route: PmsInboxEmailReplyRoute;
    }[]
  >;
};

export type PmsInboxConversationContext =
  | {
      state: "linked";
      bookingId: string;
      reference: string;
      stay: {
        checkIn: string;
        checkOut: string;
        nights: number;
        adults: number;
        children: number;
        roomCount: number;
        roomName: string | null;
        roomNumber: string | null;
        status: string;
      };
    }
  | {
      state: "inquiry";
      bookingId: null;
      sourceReference: string;
      arrivalDate: string | null;
      departureDate: string | null;
      adults: number | null;
      children: number | null;
    }
  | { state: "unlinked"; bookingId: null; sourceReference: string | null };

export type PmsInboxDirectBooking = {
  propertyId: string;
  guestBookingId: string;
  bookingReference: string;
  source: "direct_booking";
  status: "confirmed" | "canceled" | "completed" | "no_show";
  primaryGuest: { displayName: string };
  stay: { checkIn: string; checkOut: string };
};

export type PmsInboxThreadSummary = {
  id: string;
  version: number;
  attentionState: "needs_attention" | "follow_up" | "done";
  followUpAt: string | null;
  assignedTo: null | { membershipId: string; displayName: string };
  channel: "ota" | "email" | "instagram";
  providerChannel: string | null;
  guest: { displayName: string | null; email?: string; phone?: string };
  conversationContext: PmsInboxConversationContext;
  unreadCount: number;
  activityAt: string;
  /**
   * VAY-2650: `direction` says who wrote the newest message, the guest (inbound) or the hotel
   * (outbound); `undelivered`: it is the hotel's reply and it was held or failed, so the guest
   * didn't get it.
   */
  lastMessage: {
    preview: string | null;
    at: string | null;
    hasAttachments: boolean;
    direction: "inbound" | "outbound" | null;
    undelivered: boolean;
  };
  /** VAY-2650: an AI app's draft reply waits in this conversation (VAY-2527). */
  replyDraftWaiting: boolean;
  replyRoute: PmsInboxReplyRoute;
  /** VAY-2496: who answers an Instagram chat (decision 257); null on other channels. */
  concierge: PmsInboxConciergeState | null;
};

/**
 * `concierge`: Concierge answers this chat. `team`: the hotel's team took it over (Take over, or a
 * reply in the Instagram app) and Concierge stays quiet until `teamActiveUntil`. `off`: Concierge
 * doesn't answer (switched off, disconnected, or the chat was made anonymous).
 * `guestUsername` is guest contact data: only for staff who may read guest contacts. `checkGuest`
 * (VAY-2692): Concierge asked for dates, and the guest's first message may come from a guest who is
 * already staying, so the team should look.
 */
export type PmsInboxConciergeState = {
  answering: "concierge" | "team" | "off";
  teamActiveUntil: string | null;
  guestUsername: string | null;
  accountUsername: string | null;
  checkGuest: boolean;
};

/** VAY-2496: the Inbox's "Take over" on a Concierge chat (decision 257). */
export type PmsInboxConciergePort = {
  /**
   * The team takes the chat: Concierge stays quiet in it for 7 days, as after a team reply in the
   * Instagram app. Null when the thread isn't a Concierge chat at this property.
   */
  takeOver(input: { propertyId: string; threadId: string }): Promise<{
    teamActiveUntil: string;
  } | null>;
};

export type PmsInboxAttachment =
  | {
      id: string;
      availability: "available";
      mediaId: string;
      filename: string;
      contentType: string;
      size: number;
      accessPath: `/api/media/${string}`;
    }
  | {
      id: string;
      availability: "unavailable";
      mediaId: string | null;
      filename: string | null;
      contentType: string | null;
      size: number | null;
      accessPath: null;
    };

export type PmsInboxMessage = {
  id: string;
  direction: "inbound" | "outbound";
  sender: {
    type: "guest" | "property_user" | "channel" | "system" | "concierge";
    name: string | null;
  };
  text: string | null;
  occurredAt: string;
  readAt: string | null;
  attachments: PmsInboxAttachment[];
  delivery: null | {
    state: "queued" | "retrying" | "sent" | "held" | "failed";
    channel: "ota" | "email" | "instagram" | null;
    reasonCode: string | null;
    providerAcknowledgedAt: string | null;
    /** Where the hotel's message was written (VAY-2650). "vayada": sent from vayada. "channel":
     * the channel import brought it in after the hotel's channel connection existed and it is
     * no echo of a vayada send, so the hotel sent it in the channel's own tools (an automatic
     * message, the extranet). "unknown": history copied from the old system or imported from
     * before the connection, where an old vayada reply and a channel message look alike. */
    origin: PmsInboxMessageOrigin;
  };
};

export type PmsInboxMessageOrigin = "vayada" | "channel" | "unknown";

export type PmsInboxTimelineItem =
  | { kind: "message"; message: PmsInboxMessage }
  | {
      kind: "internal_note";
      note: {
        id: string;
        author: { membershipId: string; displayName: string };
        text: string;
        occurredAt: string;
      };
    };

export type PmsInboxReadError = {
  code: "invalid_cursor" | "thread_not_found";
  message: string;
};
export type PmsInboxPortResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: PmsInboxReadError };

export type PmsInboxReadPort = {
  listThreads(input: {
    propertyId: string;
    actorMembershipId: string;
    canReadGuestContact: boolean;
    attentionState?: "needs_attention" | "follow_up" | "done";
    unread?: boolean;
    channel?: "ota" | "email" | "instagram";
    assignee?: string;
    search?: string;
    limit: number;
    cursor?: string;
  }): Promise<
    PmsInboxPortResult<{
      propertyId: string;
      items: readonly { propertyId: string; thread: PmsInboxThreadSummary }[];
      nextCursor: string | null;
    }>
  >;
  getThread(input: {
    propertyId: string;
    threadId: string;
    canReadGuestContact: boolean;
    messageLimit: number;
    before?: string;
  }): Promise<
    PmsInboxPortResult<{
      propertyId: string;
      thread: PmsInboxThreadSummary;
      availableProviderActions: readonly PmsInboxProviderAction[];
      providerActions?: readonly PmsInboxProviderActionOutcome[];
      inquiryPreapproval?: {
        listingId: string;
        arrivalDate: string;
        departureDate: string;
        adults: number;
        children: number;
        currency: string;
      } | null;
      timeline: readonly { propertyId: string; threadId: string; item: PmsInboxTimelineItem }[];
      previousCursor: string | null;
    }>
  >;
  unreadCount(propertyId: string): Promise<{
    propertyId: string;
    threadCount: number;
    messageCount: number;
    /** VAY-2650: the Inbox tabs' counts, the whole property's (filters don't apply). */
    attentionCounts: { needsAttention: number; followUp: number };
  }>;
  listDirectBookings?(propertyId: string): Promise<{
    propertyId: string;
    items: readonly PmsInboxDirectBooking[];
  }>;
  close?(): Promise<void>;
};

export type PmsInboxStartDirectEmailError = {
  code: "validation_failed" | "direct_email_not_allowed" | "idempotency_conflict";
  message: string;
};

export type PmsInboxStartDirectEmailPort = {
  start(input: {
    propertyId: string;
    bookingId: string;
    organizationId: string;
    actorUserId: string;
    actorMembershipId: string;
    idempotencyKey: string;
    audit: { requestId: string; correlationId: string; requestedAt: string };
  }): Promise<
    | {
        ok: true;
        value: {
          propertyId: string;
          bookingId: string;
          created: boolean;
          thread: {
            id: string;
            source: "manual";
            sourceThreadId: string;
            attentionState: "needs_attention" | "follow_up" | "done";
            channel: "email";
            version: number;
            activityAt: string;
            replyRoute: PmsInboxEmailReplyRoute;
          };
        };
      }
    | { ok: false; error: PmsInboxStartDirectEmailError }
  >;
  close?(): Promise<void>;
};

/** VAY-2605: the Booking.com or Airbnb conversation of one booking, for the booking page's
 * "Message guest" button. */
export type PmsInboxBookingConversationThread = {
  id: string;
  attentionState: "needs_attention" | "follow_up" | "done";
  unreadCount: number;
};

export type PmsInboxBookingConversation = {
  propertyId: string;
  bookingId: string;
  providerChannel: "booking.com" | "airbnb";
  /** No conversation yet, and staff may write the first message through Channex. */
  canStart: boolean;
  thread: PmsInboxBookingConversationThread | null;
};

export type PmsInboxBookingConversationPort = {
  /** Null unless the booking is a Booking.com or Airbnb booking of this hotel. */
  find(input: {
    propertyId: string;
    bookingId: string;
  }): Promise<PmsInboxBookingConversation | null>;
  /** Opens the booking's conversation: the existing one, or a new empty one whose first staff
   * message goes out through the Channex booking (it takes the Channex thread id once Channex
   * reports the message). Sends nothing itself. */
  start(input: {
    propertyId: string;
    bookingId: string;
    organizationId: string;
    actorUserId: string;
    actorMembershipId: string;
    audit: { requestId: string; correlationId: string; requestedAt: string };
  }): Promise<
    | {
        ok: true;
        value: {
          propertyId: string;
          bookingId: string;
          created: boolean;
          thread: PmsInboxBookingConversationThread;
        };
      }
    | { ok: false; error: { code: "ota_conversation_not_allowed"; message: string } }
  >;
  close?(): Promise<void>;
};

/** VAY-2605: a conversation started from a booking before Channex has a thread for it holds this
 * placeholder as its source thread id until the webhook import adopts the real Channex thread. */
export const PMS_INBOX_CHANNEX_BOOKING_THREAD_PREFIX = "booking:";

export type PmsInboxMarkReadPort = {
  markRead(input: {
    propertyId: string;
    threadId: string;
    organizationId: string;
    actorUserId: string;
    actorMembershipId: string;
    idempotencyKey: string;
    readThroughMessageId: string;
    audit: { requestId: string; correlationId: string; requestedAt: string };
  }): Promise<
    | {
        ok: true;
        value: {
          propertyId: string;
          threadId: string;
          readThroughMessageId: string;
          unreadCount: number;
        };
      }
    | {
        ok: false;
        error: {
          code: "validation_failed" | "thread_not_found" | "idempotency_conflict";
          message: string;
        };
      }
  >;
  close?(): Promise<void>;
};

export type PmsInboxTriageAction = "done" | "follow_up" | "reopen";

export type PmsInboxTriagePort = {
  transition(input: {
    propertyId: string;
    threadId: string;
    organizationId: string;
    actorUserId: string;
    actorMembershipId: string;
    action: PmsInboxTriageAction;
    idempotencyKey: string;
    expectedThreadVersion: number;
    followUpAt: string | null;
    audit: { requestId: string; correlationId: string; requestedAt: string };
    /** An AI request's limits, checked again inside the transaction; null for a person (VAY-2522). */
    narrowing: AuthorityNarrowing | null;
  }): Promise<
    | {
        ok: true;
        value: {
          propertyId: string;
          threadId: string;
          attentionState: "needs_attention" | "follow_up" | "done";
          followUpAt: string | null;
          threadVersion: number;
        };
      }
    | {
        ok: false;
        error: {
          code:
            | "validation_failed"
            | "thread_not_found"
            | "thread_version_conflict"
            | "idempotency_conflict";
          message: string;
          currentVersion?: number;
        };
      }
  >;
  close?(): Promise<void>;
};

export type PmsInboxStaffCommandError = {
  code:
    | "validation_failed"
    | "thread_not_found"
    | "thread_version_conflict"
    | "idempotency_conflict";
  message: string;
  currentVersion?: number;
};

export type PmsInboxStaffCommandPort = {
  assign(input: {
    propertyId: string;
    threadId: string;
    organizationId: string;
    actorUserId: string;
    actorMembershipId: string;
    idempotencyKey: string;
    expectedThreadVersion: number;
    assigneeMembershipId: string | null;
    audit: { requestId: string; correlationId: string; requestedAt: string };
  }): Promise<
    | {
        ok: true;
        value: {
          propertyId: string;
          threadId: string;
          assignedTo: null | { membershipId: string; displayName: string };
          threadVersion: number;
        };
      }
    | { ok: false; error: PmsInboxStaffCommandError }
  >;
  addNote(input: {
    propertyId: string;
    threadId: string;
    organizationId: string;
    actorUserId: string;
    actorMembershipId: string;
    idempotencyKey: string;
    expectedThreadVersion: number;
    text: string;
    audit: { requestId: string; correlationId: string; requestedAt: string };
  }): Promise<
    | {
        ok: true;
        value: {
          propertyId: string;
          threadId: string;
          note: Extract<PmsInboxTimelineItem, { kind: "internal_note" }>["note"];
          threadVersion: number;
        };
      }
    | { ok: false; error: PmsInboxStaffCommandError }
  >;
  close?(): Promise<void>;
};

export type PmsInboxQuickReply = {
  propertyId: string;
  id: string;
  name: string;
  text: string;
  approvedVariables: readonly string[];
  version: number;
  createdAt: string;
  updatedAt: string;
};

export type PmsInboxQuickReplyError = {
  code:
    | "validation_failed"
    | "quick_reply_not_found"
    | "quick_reply_version_conflict"
    | "quick_reply_name_conflict"
    | "thread_not_found"
    | "idempotency_conflict";
  message: string;
  currentVersion?: number;
};

type PmsInboxQuickReplyActor = {
  propertyId: string;
  organizationId: string;
  actorUserId: string;
  actorMembershipId: string;
  audit: { requestId: string; correlationId: string; requestedAt: string };
};

type PmsInboxQuickReplyMutation = PmsInboxQuickReplyActor & { idempotencyKey: string };

export type PmsInboxQuickReplyPort = {
  list(input: { propertyId: string }): Promise<readonly PmsInboxQuickReply[]>;
  create(
    input: PmsInboxQuickReplyMutation & {
      name: string;
      text: string;
      approvedVariables: readonly string[];
    },
  ): Promise<
    | { ok: true; value: { propertyId: string; quickReply: PmsInboxQuickReply } }
    | { ok: false; error: PmsInboxQuickReplyError }
  >;
  update(
    input: PmsInboxQuickReplyMutation & {
      quickReplyId: string;
      expectedVersion: number;
      name: string;
      text: string;
      approvedVariables: readonly string[];
    },
  ): Promise<
    | { ok: true; value: { propertyId: string; quickReply: PmsInboxQuickReply } }
    | { ok: false; error: PmsInboxQuickReplyError }
  >;
  archive(
    input: PmsInboxQuickReplyMutation & {
      quickReplyId: string;
      expectedVersion: number;
    },
  ): Promise<
    | {
        ok: true;
        value: {
          propertyId: string;
          quickReplyId: string;
          version: number;
          archivedAt: string;
        };
      }
    | { ok: false; error: PmsInboxQuickReplyError }
  >;
  preview(input: PmsInboxQuickReplyMutation & { quickReplyId: string; threadId: string }): Promise<
    | {
        ok: true;
        value: {
          propertyId: string;
          quickReplyId: string;
          threadId: string;
          renderedText: string;
          unresolvedVariables: readonly string[];
          composerUseAllowed: boolean;
        };
      }
    | { ok: false; error: PmsInboxQuickReplyError }
  >;
  close?(): Promise<void>;
};

export type PmsInboxAssistanceKind =
  | "translate_message"
  | "translate_draft"
  | "summarize"
  | "draft_reply";

export type PmsInboxAssistanceRequest =
  | {
      kind: "translate_message" | "translate_draft";
      sourceText: string;
      targetLanguage: string;
    }
  | { kind: "summarize" | "draft_reply"; throughMessageId: string };

export type PmsInboxAssistanceError = {
  code:
    | "validation_failed"
    | "thread_not_found"
    | "idempotency_conflict"
    | "assistance_unavailable";
  message: string;
};

export type PmsInboxAssistancePort = {
  assist(
    input: PmsInboxAssistanceRequest & {
      propertyId: string;
      threadId: string;
      organizationId: string;
      actorUserId: string;
      actorMembershipId: string;
      idempotencyKey: string;
      audit: { requestId: string; correlationId: string; requestedAt: string };
    },
  ): Promise<
    | {
        ok: true;
        value: {
          propertyId: string;
          threadId: string;
          kind: PmsInboxAssistanceKind;
          assistedText: string;
          attribution: "ai_assisted";
          reviewRequired: true;
          basedThroughMessageId: string | null;
        };
      }
    | { ok: false; error: PmsInboxAssistanceError }
  >;
  close?(): Promise<void>;
};

export type PmsInboxProviderActionError = {
  code:
    | "thread_version_conflict"
    | "validation_failed"
    | "thread_not_found"
    | "provider_action_unavailable"
    | "idempotency_conflict";
  message: string;
};

export type PmsInboxProviderAction =
  | "booking_com_no_reply_needed"
  | "channex_close"
  | "airbnb_preapprove";
export type PmsInboxProviderActionOutcome = {
  action: PmsInboxProviderAction;
  state: "pending" | "retrying" | "confirmed" | "held" | "failed";
  reason: string | null;
  threadVersion: number | null;
};

export type PmsInboxProviderActionPort = {
  noReplyNeeded(input: {
    propertyId: string;
    threadId: string;
    expectedVersion: number;
    action?: PmsInboxProviderAction;
    organizationId: string;
    actorUserId: string;
    actorMembershipId: string;
    idempotencyKey: string;
    audit: { requestId: string; correlationId: string; requestedAt: string };
  }): Promise<
    | {
        ok: true;
        value: {
          propertyId: string;
          threadId: string;
          action: PmsInboxProviderAction;
          jobId: string;
          acceptedAt: string;
          attentionStateChanged: false;
        };
      }
    | { ok: false; error: PmsInboxProviderActionError }
  >;
  close?(): Promise<void>;
};

export type PmsInboxReplyError = {
  code:
    | "validation_failed"
    | "thread_not_found"
    | "thread_version_conflict"
    | "idempotency_conflict"
    | "attachment_too_large"
    | "unsupported_attachment_type"
    /** VAY-2527: an AI draft waits here, and the reply names another booking's guest. */
    | "other_booking_details"
    /** VAY-2532: an AI request that doesn't run a change someone said Yes to (or its limits). */
    | "delegation_refused"
    /** VAY-2532: an AI change never sends past a draft that waits for a person. */
    | "ai_draft_waiting"
    /** VAY-2532: an AI change's message the Inbox would hold instead of sending. */
    | "reply_not_possible"
    /** VAY-2532: an AI change's text breaks a guest-send rule (domains/guestSendText.ts). */
    | Exclude<MessageTextRefusal, "other_booking_details">;
  message: string;
  currentVersion?: number;
};

export type PmsInboxReplyPort = {
  reply(input: {
    propertyId: string;
    threadId: string;
    organizationId: string;
    actorUserId: string;
    actorMembershipId: string;
    idempotencyKey: string;
    expectedThreadVersion: number;
    text: string | null;
    attachmentMediaIds: readonly string[];
    audit: {
      requestId: string;
      correlationId: string;
      requestedAt: string;
    };
    /** An AI request's limits (VAY-2532), held inside the transaction; null for a person. */
    narrowing?: AuthorityNarrowing | null;
    /**
     * VAY-2532: the AI change (inbox_message_send) this request runs, which a person said Yes to;
     * null for a person. Its text is checked again, and it never sends past a waiting draft.
     */
    aiOperationId?: string | null;
  }): Promise<
    | {
        ok: true;
        value: {
          propertyId: string;
          threadId: string;
          messageId: string;
          threadVersion: number;
          delivery: NonNullable<PmsInboxMessage["delivery"]>;
          acceptedAt: string;
        };
      }
    | { ok: false; error: PmsInboxReplyError }
  >;
  close?(): Promise<void>;
};
