import { describe, expect, it } from "vitest";

import type { ChannelEvent } from "./channel.js";
import { createConciergeCore, type ConciergeCoreDeps, type ConciergeResponder } from "./core.js";
import { createFakeChannel } from "./fakeChannel.fixture.js";
import type {
  ActiveConnection,
  ConciergeStore,
  ConversationState,
  MessageSender,
} from "./store.js";

const NOW = new Date("2026-12-04T10:00:00Z");
const DAY = 24 * 60 * 60 * 1000;
const CONNECTION: ActiveConnection = {
  id: "11111111-1111-4111-8111-111111111111",
  propertyId: "22222222-2222-4222-8222-222222222222",
  channel: "instagram",
  externalAccountId: "17841400000000001",
  externalPageId: "100000000000001",
  tokenRevision: 1,
  token: { ciphertext: Buffer.alloc(32), keyArn: "arn:aws:kms:eu-west-1:269416271598:key/test" },
};

/** The store's rules (versions, GREATEST times, the claim's rechecks) without a database. */
function memoryStore(live = true) {
  const conversations = new Map<string, ConversationState>();
  const messageIds = new Map<string, MessageSender>();
  const state = { live, tokenRevision: CONNECTION.tokenRevision };
  const latest = (a: Date | null, b: Date) => (a && a > b ? a : b);
  const current = (guest: string): ConversationState =>
    conversations.get(guest) ?? {
      id: `conversation-${guest}`,
      propertyId: CONNECTION.propertyId,
      connectionId: CONNECTION.id,
      guestExternalId: guest,
      status: "new",
      statusReason: null,
      questionsAsked: 0,
      request: null,
      lastGuestMessageAt: null,
      teamActiveUntil: null,
      version: 1,
    };
  const save = (next: ConversationState) => (conversations.set(next.guestExternalId, next), next);
  const store: ConciergeStore & {
    conversations: typeof conversations;
    messageIds: typeof messageIds;
    state: typeof state;
  } = {
    conversations,
    messageIds,
    state,
    findActiveConnection: async (channel, account) =>
      channel === CONNECTION.channel && account === CONNECTION.externalAccountId
        ? CONNECTION
        : null,
    claimMessage: async (_connection, id, sentBy) => {
      const seen = messageIds.get(id);
      if (seen) return { isNew: false, sentBy: seen };
      messageIds.set(id, sentBy);
      return { isNew: true, sentBy };
    },
    isLive: async () => state.live,
    recordGuestMessage: async (_connection, guest, at) => {
      const was = current(guest);
      return save({ ...was, lastGuestMessageAt: latest(was.lastGuestMessageAt, at) });
    },
    recordTeamReply: async (_connection, guest, at) => {
      const was = current(guest);
      return save({
        ...was,
        teamActiveUntil: latest(was.teamActiveUntil, new Date(at.getTime() + 7 * DAY)),
        version: was.version + 1,
      });
    },
    updateConversation: async (id, version, tokenRevision, update) => {
      const was = [...conversations.values()].find((conversation) => conversation.id === id);
      if (!was || was.version !== version || !state.live || tokenRevision !== state.tokenRevision)
        return false;
      save({
        ...was,
        ...update,
        version: version + 1,
        teamActiveUntil:
          update.status === "handed_over"
            ? latest(was.teamActiveUntil, new Date(NOW.getTime() + 7 * DAY))
            : was.teamActiveUntil,
      });
      return true;
    },
    noteSendFailed: async (id) => {
      const was = [...conversations.values()].find((conversation) => conversation.id === id)!;
      save({ ...was, statusReason: "send_failed", version: was.version + 1 });
    },
    nameGuest: async () => {},
    needsGuestName: async () => false,
  };
  return store;
}

const askDates: ConciergeResponder = {
  respond: async ({ conversation }) => ({
    messages: [{ kind: "text", text: "Hi! Which dates exactly, and how many guests?" }],
    update: {
      status: "asking",
      statusReason: null,
      questionsAsked: conversation.questionsAsked + 1,
      request: null,
    },
  }),
};

const base = {
  channel: "instagram" as const,
  externalAccountId: CONNECTION.externalAccountId,
  guestExternalId: "9000000000000001",
  occurredAt: NOW,
};
const guestMessage = (text: string | null, id = "e1"): ChannelEvent => ({
  ...base,
  kind: "guest_message",
  messageId: `m-${id}`,
  text,
  hasAttachment: text === null,
});

function setup(options: { live?: boolean; responder?: ConciergeResponder } = {}) {
  const store = memoryStore(options.live);
  const channel = createFakeChannel();
  const sentForInbox: Parameters<NonNullable<ConciergeCoreDeps["onSent"]>>[0][] = [];
  const core = createConciergeCore({
    store,
    channels: [channel],
    openToken: async () => "page-token-for-tests-only",
    responder: options.responder ?? askDates,
    onSent: async (sent) => void sentForInbox.push(sent),
    now: () => NOW,
  });
  return { store, channel, core, sentForInbox };
}

describe("Concierge core (VAY-2537)", () => {
  it("answers a guest through the fake channel and records the conversation", async () => {
    const { store, channel, core, sentForInbox } = setup();

    const outcome = await core.handle(guestMessage("Is Villa Five free in December?"));

    expect(outcome).toEqual({
      outcome: "replied",
      conversationId: "conversation-9000000000000001",
    });
    expect(channel.sent).toHaveLength(1);
    expect(channel.sent[0]).toMatchObject({
      guestExternalId: base.guestExternalId,
      message: { kind: "text", text: "Hi! Which dates exactly, and how many guests?" },
      account: {
        externalPageId: CONNECTION.externalPageId,
        accessToken: "page-token-for-tests-only",
      },
    });
    // What was sent goes to the Inbox under the id Meta gave it.
    expect(sentForInbox).toEqual([
      {
        connection: CONNECTION,
        guestExternalId: base.guestExternalId,
        messageId: "fake-mid-1",
        message: { kind: "text", text: "Hi! Which dates exactly, and how many guests?" },
        at: NOW,
      },
    ]);
    expect(store.conversations.get(base.guestExternalId)).toMatchObject({
      status: "asking",
      questionsAsked: 1,
      lastGuestMessageAt: NOW,
    });
  });

  it("stays silent for an account no hotel connected, and while Concierge is switched off", async () => {
    const unknown = setup();
    expect(
      await unknown.core.handle({ ...guestMessage("Hi"), externalAccountId: "17841499999999999" }),
    ).toEqual({ outcome: "silent", reason: "unknown_account" });

    const off = setup({ live: false });
    expect(await off.core.handle(guestMessage("Hi"))).toEqual({
      outcome: "silent",
      reason: "not_live",
    });
    expect(off.channel.sent).toHaveLength(0);
  });

  it("steps back for 7 days once the team writes in the chat", async () => {
    const { channel, core } = setup();

    expect(
      await core.handle({
        ...base,
        kind: "team_reply",
        messageId: "m-t1",
        text: "Hello!",
      }),
    ).toMatchObject({ outcome: "team_took_over" });
    expect(await core.handle(guestMessage("And for 3 people?", "e2"))).toEqual({
      outcome: "silent",
      reason: "team_active",
    });
    expect(channel.sent).toHaveLength(0);
  });

  it("sends a handover line once and is then quiet in that chat", async () => {
    const { channel, core } = setup({
      responder: {
        respond: async () => ({
          messages: [
            { kind: "text", text: "A colleague from our team will get back to you here shortly." },
          ],
          update: {
            status: "handed_over",
            statusReason: "guest_asked_for_person",
            questionsAsked: 0,
            request: null,
          },
        }),
      },
    });

    expect(await core.handle(guestMessage("Can I talk to a person?"))).toMatchObject({
      outcome: "replied",
    });
    expect(await core.handle(guestMessage("Hello?", "e2"))).toEqual({
      outcome: "silent",
      reason: "team_active",
    });
    expect(channel.sent).toHaveLength(1);
  });

  it("never answers photos or voice notes on its own, nor when the responder has nothing to say", async () => {
    expect(await setup().core.handle(guestMessage(null))).toEqual({
      outcome: "silent",
      reason: "no_text",
    });
    const quiet = setup({ responder: { respond: async () => null } });
    expect(await quiet.core.handle(guestMessage("Love your photos!"))).toEqual({
      outcome: "silent",
      reason: "not_answered",
    });
  });

  it("answers a message Meta delivers twice only once, and ignores the echo of its own reply", async () => {
    const { channel, core } = setup();

    expect(await core.handle(guestMessage("Free 5-8 Dec for 2?"))).toMatchObject({
      outcome: "replied",
    });
    expect(await core.handle(guestMessage("Free 5-8 Dec for 2?"))).toEqual({
      outcome: "silent",
      reason: "duplicate",
    });
    const echo = await core.handle({
      ...base,
      kind: "team_reply",
      messageId: "fake-mid-1",
      text: "Hi! Which dates exactly, and how many guests?",
    });
    expect(echo).toEqual({ outcome: "silent", reason: "own_echo" });
    expect(await core.handle(guestMessage("5-8 Dec, 2 adults", "e2"))).toMatchObject({
      outcome: "replied",
    });
    expect(channel.sent).toHaveLength(2);
  });

  it("keeps preparing its answer when the guest adds a sticker meanwhile", async () => {
    const { store, channel, core } = setup({
      responder: {
        respond: async (input) => {
          await core.handle(guestMessage(null, "sticker"));
          return askDates.respond(input);
        },
      },
    });

    expect(await core.handle(guestMessage("Free 5-8 Dec for 2?"))).toMatchObject({
      outcome: "replied",
    });
    expect(channel.sent).toHaveLength(1);
    expect(store.conversations.get(base.guestExternalId)?.status).toBe("asking");
  });

  it("sends nothing when the team writes, the hotel switches off or reconnects while it prepares", async () => {
    for (const interrupt of [
      (store: ReturnType<typeof memoryStore>) =>
        store.recordTeamReply(CONNECTION, base.guestExternalId, NOW),
      (store: ReturnType<typeof memoryStore>) => (store.state.live = false),
      (store: ReturnType<typeof memoryStore>) => (store.state.tokenRevision += 1),
    ]) {
      const holder: { store?: ReturnType<typeof memoryStore> } = {};
      const { store, channel, core } = setup({
        responder: {
          respond: async (input) => {
            await interrupt(holder.store!);
            return askDates.respond(input);
          },
        },
      });
      holder.store = store;

      expect(await core.handle(guestMessage("Hi"))).toEqual({
        outcome: "silent",
        reason: "superseded",
      });
      expect(channel.sent).toHaveLength(0);
    }
  });

  it("doesn't answer an older message that arrives after a newer one", async () => {
    const { channel, core } = setup();
    expect(await core.handle(guestMessage("5-8 Dec, 2 adults", "e2"))).toMatchObject({
      outcome: "replied",
    });

    const late = { ...guestMessage("Hi", "e1"), occurredAt: new Date(NOW.getTime() - 60_000) };
    expect(await core.handle(late)).toEqual({ outcome: "silent", reason: "superseded" });
    expect(channel.sent).toHaveLength(1);
  });

  it("reports a send the channel refused or that threw, and marks the conversation", async () => {
    const { store, channel, core } = setup();
    channel.failNextSend({ ok: false, reason: "window_closed" });

    expect(await core.handle(guestMessage("Hi"))).toMatchObject({
      outcome: "send_failed",
      reason: "window_closed",
    });
    expect(store.conversations.get(base.guestExternalId)?.statusReason).toBe("send_failed");

    const throwing = setup();
    throwing.channel.send = async () => {
      throw new Error("https://graph.facebook.com/?access_token=secret");
    };
    expect(await throwing.core.handle(guestMessage("Hi"))).toMatchObject({
      outcome: "send_failed",
      reason: "failed",
    });

    const noToken = setup();
    const core2 = createConciergeCore({
      store: noToken.store,
      channels: [noToken.channel],
      openToken: async () => {
        throw new Error("KMS throttled");
      },
      responder: askDates,
      now: () => NOW,
    });
    expect(await core2.handle(guestMessage("Hi"))).toMatchObject({ outcome: "send_failed" });
    expect(noToken.store.conversations.get(base.guestExternalId)?.status).toBe("new");
  });
});
