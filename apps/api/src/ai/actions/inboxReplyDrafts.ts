// A reply an AI app saves as a draft in a guest conversation (VAY-2527, decision 250). It waits in
// the Inbox reply box, marked "AI draft", until a person sends it: nothing reaches the guest until
// a person presses Send. So it is saved without a Yes, also after the app read the guest's
// messages (the coordinator's call of 12-07; the in-app design asked first then), and Undo
// discards it. Drafts are the only change that runs without a Yes; VAY-2635 gates any other.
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

const shared = {
  version: 1,
  pathParams: { threadId: z.uuid() },
  idempotency: { in: "header" },
  authoritySites: [],
  permission: "pms.inbox.reply",
  alsoNeeds: ["pms.inbox.read"],
  contractVersion: "native-guest-inbox.v2",
  reviewedBy: "VAY-2527",
} as const;

/** The conversation as the draft's read found it: only one of the property's, by id. */
const conversationOf = (answer: unknown, input: Readonly<Record<string, unknown>>) => {
  const parsed = conversation.safeParse(answer);
  return parsed.success && sameRecordId(parsed.data.thread.id, input.threadId) ? parsed.data : null;
};

export const inboxReplyDraftSave = defineChangeAction({
  name: "inbox_reply_draft_save",
  ...shared,
  description:
    "Saves a reply to a guest conversation (threadId from inbox_threads_list) as a draft in " +
    "vayada's Inbox reply box, marked AI draft. It is saved at once, without a Yes, because " +
    "nothing reaches the guest: a person reads the draft in vayada and presses Send. One draft " +
    "per conversation: vayada never writes over one that waits. Read the conversation " +
    "(inbox_thread_get) right before saving, so the draft answers its latest message. Write only " +
    "what the person asked " +
    "for or what vayada's reads say; never put another guest's email, phone number or booking " +
    "reference in it (vayada refuses to send that). undo_change discards the draft.",
  route: "POST /api/pms/properties/:propertyId/messaging/threads/:threadId/reply-draft",
  body: z.strictObject({
    text: z.string().min(1).max(5000).regex(/\S/, "write the reply's text"),
    // The conversation's version as vayada read it when the AI asked.
    expectedThreadVersion: z.number().int().min(1),
  }),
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
      if (found.replyDraft)
        return {
          code: "invalid_input",
          message:
            "A draft already waits in this conversation. vayada never writes over it: a person sends or discards it first.",
        };
      if (found.thread.channel === "instagram" || found.thread.replyRoute.state !== "ready")
        return {
          code: "invalid_input",
          message:
            "This conversation can't be answered from vayada's Inbox right now, so a draft would wait for nothing.",
        };
      return null;
    },
  },
  group: "do",
  draft: true,
  groupAfterUndo: "do",
  output: z.object({
    propertyId: z.string(),
    threadId: z.string(),
    draftId: z.string(),
    createdAt: z.string(),
  }),
  surfaces: ["mcp"],
});

/** Undo of a saved draft: no AI asks for it (no surface). */
export const inboxReplyDraftDiscard = defineChangeAction({
  name: "inbox_reply_draft_discard",
  ...shared,
  description:
    "Discards the reply draft waiting in a guest conversation. Only Undo discards a draft this way.",
  route: "POST /api/pms/properties/:propertyId/messaging/threads/:threadId/reply-draft/discard",
  // Exactly the draft that waits: one sent or discarded meanwhile is not there.
  body: z.strictObject({ draftId: z.uuid() }),
  preconditions: ["draftId"],
  currentState: {
    route: "GET /api/pms/properties/:propertyId/messaging/threads/:threadId",
    query: { messageLimit: 1 },
    pick(answer, input) {
      const found = conversationOf(answer, input);
      return found?.replyDraft ? { draftId: found.replyDraft.id.toLowerCase() } : null;
    },
  },
  group: "ask",
  // Undo's own inverse: it runs at once as part of an Undo, never asked for by an AI.
  groupAfterUndo: "do",
  output: z.object({
    propertyId: z.string(),
    threadId: z.string(),
    draftId: z.string(),
    discarded: z.boolean(),
  }),
  surfaces: [],
});
