// VAY-2532 card C: an AI app asks to send a message to a guest in a conversation of vayada's
// Inbox. A message can't be taken back, so it always asks first: vayada's card shows the guest,
// the channel and the exact text, and only a person's Yes there sends it, through the same Send a
// person uses (which takes no other AI call: the reply command checks the operation inside its
// transaction). The recipient is always the conversation's own guest. The text is checked before
// any card is made and again when the Yes runs it: no link, no bank details, no email address or
// phone number but the hotel's own, no booking reference but the conversation's own (the
// coordinator's call of 12-08).
import { z } from "zod";

import { defineChangeAction, sameRecordId, type ChangeRefusal } from "./defineChangeAction.js";

const conversation = z.object({
  thread: z.object({
    id: z.string(),
    version: z.number(),
    channel: z.string(),
    replyRoute: z.object({ state: z.string() }),
  }),
  replyDraft: z.object({ id: z.string() }).nullable().optional(),
});

/** The conversation as the read found it: only one of the property's, by id. */
const conversationOf = (answer: unknown, input: Readonly<Record<string, unknown>>) => {
  const parsed = conversation.safeParse(answer);
  return parsed.success && sameRecordId(parsed.data.thread.id, input.threadId) ? parsed.data : null;
};

export const inboxMessageSend = defineChangeAction({
  name: "inbox_message_send",
  version: 1,
  description:
    "Asks the person to send a message to the guest of a conversation (threadId from " +
    "inbox_threads_list) by its channel: email, Booking.com or Airbnb. vayada shows them a card " +
    "with the guest, the channel and your exact text; nothing is sent until they say yes there, " +
    "and a sent message can't be taken back. Read the conversation (inbox_thread_get) right " +
    "before asking, so the message answers its latest one. Write only what the person asked for. " +
    "vayada refuses a text with a link, bank details, an email address or phone number other " +
    "than the hotel's own, or a booking reference other than the conversation's own; a person " +
    "can add those in vayada's Inbox. Instagram conversations, and one where a draft waits, " +
    "can't be sent to this way. To leave a draft for a person to edit instead, use " +
    "inbox_reply_draft_save.",
  route: "POST /api/pms/properties/:propertyId/messaging/threads/:threadId/messages",
  pathParams: { threadId: z.uuid() },
  body: z.strictObject({
    text: z
      .string()
      .min(1)
      .max(5000)
      .regex(/\S/, "write the message's text")
      // Only line breaks and tabs: a card shows the text exactly as the guest gets it.
      .regex(/^[^\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]*$/, "leave out control characters"),
    // The conversation's version as vayada read it when the AI asked.
    expectedThreadVersion: z.number().int().min(1),
  }),
  // The reply command keeps one answer per key: a retry with the same key and text answers how
  // the first one stands, and never sends twice.
  idempotency: { in: "header" },
  preconditions: ["expectedThreadVersion"],
  currentState: {
    route: "GET /api/pms/properties/:propertyId/messaging/threads/:threadId",
    query: { messageLimit: 1 },
    pick(answer, input) {
      const found = conversationOf(answer, input);
      return found ? { expectedThreadVersion: found.thread.version } : null;
    },
    refusal(answer, input): ChangeRefusal | null {
      const found = conversationOf(answer, input);
      if (!found) return null;
      if (found.thread.channel === "instagram" || found.thread.replyRoute.state !== "ready")
        return {
          code: "invalid_input",
          message:
            "vayada didn't ask: this conversation can't be answered from vayada's Inbox right now.",
        };
      if (found.replyDraft)
        return {
          code: "invalid_input",
          message:
            "vayada didn't ask: a draft waits in this conversation for a person to send or discard.",
        };
      return null;
    },
  },
  // The reply command holds the AI request to its limits (VAY-2532).
  authoritySites: ["pms_inbox_reply_scope"],
  // Sent to the guest at once: no Undo, so always a Yes first.
  group: "ask",
  groupAfterUndo: "ask",
  guestText: { fields: ["text"], threadParam: "threadId" },
  permission: "pms.inbox.reply",
  alsoNeeds: ["pms.inbox.read"],
  output: z.object({}),
  surfaces: ["mcp"],
  contractVersion: "native-guest-inbox.v2",
  reviewedBy: "VAY-2532",
});
