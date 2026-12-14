import { describe, expect, it } from "vitest";

import type { OutboundMessage } from "./channel.js";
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
  // otherChatsToday: replies the hotel's other chats sent today.
  const state = { live, tokenRevision: CONNECTION.tokenRevision, otherChatsToday: 0 };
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
      repliesToday: 0,
      offersSent: 0,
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
    hotelRepliesToday: async () =>
      state.otherChatsToday +
      [...conversations.values()].reduce((sum, chat) => sum + chat.repliesToday, 0),
    recordGuestMessage: async (_connection, guest, at) => {
      const was = current(guest);
      const fresh =
        state.live &&
        was.status !== "booked" &&
        was.teamActiveUntil !== null &&
        at > was.teamActiveUntil;
      return save({
        ...was,
        lastGuestMessageAt: latest(was.lastGuestMessageAt, at),
        ...(fresh && {
          status: "new",
          statusReason: null,
          questionsAsked: 0,
          request: null,
          offersSent: 0,
          teamActiveUntil: null,
          version: was.version + 1,
        }),
      });
    },
    recordTeamReply: async (_connection, guest, at) => {
      const was = current(guest);
      return save({
        ...was,
        teamActiveUntil: latest(was.teamActiveUntil, new Date(at.getTime() + 7 * DAY)),
        version: was.version + 1,
      });
    },
    updateConversation: async (id, version, tokenRevision, update, count) => {
      const was = [...conversations.values()].find((conversation) => conversation.id === id);
      if (!was || was.version !== version || !state.live || tokenRevision !== state.tokenRevision)
        return false;
      save({
        ...was,
        ...update,
        repliesToday: was.repliesToday + (count.reply ? 1 : 0),
        offersSent: was.offersSent + count.offers,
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

  it("prepares a turn's messages only once it is claimed, and sends nothing when that fails (VAY-2544)", async () => {
    const order: string[] = [];
    // The store the turn runs against, to read the conversation as it is when prepared.
    const current: { store?: ReturnType<typeof setup>["store"] } = {};
    const offerTurn = (prepared: () => Promise<OutboundMessage[] | null>): ConciergeResponder => ({
      respond: async ({ conversation }) => ({
        messages: [
          { kind: "text", text: "placeholder" },
          { kind: "offer_cards", cards: [] },
        ],
        update: {
          status: "offer_sent",
          statusReason: null,
          questionsAsked: conversation.questionsAsked,
          request: null,
        },
        async prepare() {
          const now = current.store?.conversations.get(base.guestExternalId);
          order.push(`read at version ${conversation.version}, prepared at ${now?.version}`);
          return prepared();
        },
      }),
    });
    const sent = setup({
      responder: offerTurn(async () => [{ kind: "text", text: "Good news: here's your offer." }]),
    });
    current.store = sent.store;
    expect(await sent.core.handle(guestMessage("12 to 15 December, 2 adults"))).toMatchObject({
      outcome: "replied",
    });
    // Claimed first (the version moved on), then prepared; what it prepared is what went out.
    expect(order).toEqual(["read at version 1, prepared at 2"]);
    expect(sent.channel.sent.map((entry) => entry.message)).toEqual([
      { kind: "text", text: "Good news: here's your offer." },
    ]);
    // The claim counted the offer.
    expect(sent.store.conversations.get(base.guestExternalId)).toMatchObject({
      status: "offer_sent",
      offersSent: 1,
    });

    for (const prepared of [async () => null, async () => Promise.reject(new Error("db down"))]) {
      const failed = setup({ responder: offerTurn(prepared) });
      expect(await failed.core.handle(guestMessage("12 to 15 December, 2 adults"))).toMatchObject({
        outcome: "send_failed",
        reason: "failed",
      });
      expect(failed.channel.sent).toEqual([]);
      expect(failed.store.conversations.get(base.guestExternalId)?.statusReason).toBe(
        "send_failed",
      );
    }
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

  it("answers again after the team's quiet period, counted from when the guest wrote (VAY-2690)", async () => {
    const { channel, core, store } = setup();
    await store.recordTeamReply(
      CONNECTION,
      base.guestExternalId,
      new Date(NOW.getTime() - 7 * DAY),
    );

    // Written a second before the end, delivered after it: still the team's.
    expect(
      await core.handle({
        ...guestMessage("Free 5-8 Dec for 2?"),
        occurredAt: new Date(NOW.getTime() - 1000),
      }),
    ).toEqual({ outcome: "silent", reason: "team_active" });
    expect(
      await core.handle({
        ...guestMessage("Hello? Free 5-8 Dec for 2?", "e2"),
        occurredAt: new Date(NOW.getTime() + 1000),
      }),
    ).toMatchObject({ outcome: "replied" });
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

  it("ends the connection at once when Meta refuses its token, on a reply or any other send (VAY-2552)", async () => {
    const lost: string[] = [];
    const { store, channel } = setup();
    const core = createConciergeCore({
      store,
      channels: [channel],
      openToken: async () => "page-token-for-tests-only",
      responder: askDates,
      now: () => NOW,
      connectionLost: async (connection) => void lost.push(connection.id),
    });
    channel.failNextSend({ ok: false, reason: "connection_lost" });
    expect(await core.handle(guestMessage("Hi"))).toMatchObject({
      outcome: "send_failed",
      reason: "connection_lost",
    });
    expect(lost).toEqual([CONNECTION.id]);

    const chat = store.conversations.get(base.guestExternalId)!;
    const thanks = { kind: "text", text: "Thank you!" } as const;
    channel.failNextSend({ ok: false, reason: "connection_lost" });
    expect(await core.send(CONNECTION, base.guestExternalId, chat.id, [thanks])).toBe(
      "connection_lost",
    );
    expect(lost).toHaveLength(2);

    // Any other refusal leaves the connection alone.
    channel.failNextSend({ ok: false, reason: "window_closed" });
    await core.send(CONNECTION, base.guestExternalId, chat.id, [thanks]);
    channel.failNextSend({ ok: false, reason: "rate_limited" });
    await core.send(CONNECTION, base.guestExternalId, chat.id, [thanks]);
    expect(lost).toHaveLength(2);
  });
});

describe("Concierge limits (VAY-2546, decision 256)", () => {
  // A reply with an offer each time, and how often Concierge asked for one.
  function offering() {
    const calls = { count: 0 };
    const responder: ConciergeResponder = {
      respond: async ({ conversation }) => {
        calls.count++;
        return {
          messages: [
            { kind: "typing" },
            { kind: "text", text: "Here is Villa Five for your dates:" },
            {
              kind: "offer_cards",
              cards: [
                {
                  title: "Villa Five",
                  subtitle: "12-15 Dec",
                  imageUrl: null,
                  url: "https://example.com/offer",
                  buttonLabel: "View offer",
                },
              ],
            },
          ],
          update: {
            status: "offer_sent",
            statusReason: null,
            questionsAsked: conversation.questionsAsked,
            request: { adults: 2 },
          },
        };
      },
    };
    return { calls, responder };
  }

  it("counts each reply and offer, and after 3 offers hands the chat to the team without preparing a 4th", async () => {
    const { calls, responder } = offering();
    const { store, channel, core } = setup({ responder });
    for (const id of ["e1", "e2", "e3"])
      expect(await core.handle(guestMessage("Other dates?", id))).toMatchObject({
        outcome: "replied",
      });
    expect(store.conversations.get(base.guestExternalId)).toMatchObject({
      repliesToday: 3,
      offersSent: 3,
    });
    const sent = channel.sent.length;

    expect(await core.handle(guestMessage("And in January?", "e4"))).toEqual({
      outcome: "handed_over",
      conversationId: "conversation-9000000000000001",
      reason: "limit_offers",
    });
    expect(calls.count).toBe(3);
    expect(channel.sent).toHaveLength(sent);
    expect(store.conversations.get(base.guestExternalId)).toMatchObject({
      status: "handed_over",
      statusReason: "limit_offers",
      request: { adults: 2 },
      teamActiveUntil: new Date(NOW.getTime() + 7 * DAY),
      repliesToday: 3,
    });
    // The team has the chat now.
    expect(await core.handle(guestMessage("Hello?", "e5"))).toEqual({
      outcome: "silent",
      reason: "team_active",
    });
  });

  it("hands the chat over after 20 replies to the guest today", async () => {
    const { calls, responder } = offering();
    const { store, channel, core } = setup({ responder });
    await core.handle(guestMessage("Hi", "e1"));
    const chat = store.conversations.get(base.guestExternalId)!;
    store.conversations.set(base.guestExternalId, { ...chat, repliesToday: 19, offersSent: 0 });
    expect(await core.handle(guestMessage("And now?", "e2"))).toMatchObject({
      outcome: "replied",
    });

    expect(await core.handle(guestMessage("And now?", "e3"))).toMatchObject({
      outcome: "handed_over",
      reason: "limit_guest_day",
    });
    expect(calls.count).toBe(2);
    expect(channel.sent).toHaveLength(6);
  });

  it("hands the chat over once the hotel's chats got 500 replies today", async () => {
    const { calls, responder } = offering();
    const { store, channel, core } = setup({ responder });
    store.state.otherChatsToday = 499;
    expect(await core.handle(guestMessage("Hi", "e1"))).toMatchObject({ outcome: "replied" });

    // This chat's own reply made it 500.
    const other = { ...guestMessage("Hi", "e2"), guestExternalId: "9000000000000002" };
    expect(await core.handle(other)).toMatchObject({
      outcome: "handed_over",
      reason: "limit_hotel_day",
    });
    expect(calls.count).toBe(1);
    expect(channel.sent).toHaveLength(3);
    expect(store.conversations.get("9000000000000002")).toMatchObject({
      status: "handed_over",
      statusReason: "limit_hotel_day",
      repliesToday: 0,
    });
  });

  it("hands over instead of sending a turn that would pass 3 offers", async () => {
    const { calls, responder } = offering();
    const twoOffers: ConciergeResponder = {
      respond: async (input) => {
        const turn = (await responder.respond(input))!;
        return { ...turn, messages: [...turn.messages, turn.messages[2]!] };
      },
    };
    const { store, channel, core } = setup({ responder: twoOffers });
    await core.handle(guestMessage("Hi", "e1"));
    expect(store.conversations.get(base.guestExternalId)).toMatchObject({ offersSent: 2 });
    const sent = channel.sent.length;

    expect(await core.handle(guestMessage("Other dates?", "e2"))).toMatchObject({
      outcome: "handed_over",
      reason: "limit_offers",
    });
    expect(calls.count).toBe(2);
    expect(channel.sent).toHaveLength(sent);
    expect(store.conversations.get(base.guestExternalId)).toMatchObject({ offersSent: 2 });
  });

  it("leaves a chat it is done with as it is, and sends nothing when the handover can't be claimed", async () => {
    const { store, channel, core } = setup();
    store.state.otherChatsToday = 500;
    const done = {
      ...(await store.recordGuestMessage(CONNECTION, base.guestExternalId, NOW)),
      status: "booked" as const,
      statusReason: null,
    };
    store.conversations.set(base.guestExternalId, done);
    expect(await core.handle(guestMessage("Thanks!"))).toEqual({
      outcome: "silent",
      reason: "over_limit",
    });
    expect(store.conversations.get(base.guestExternalId)).toEqual(done);

    // The hotel reconnected meanwhile: the handover's claim is refused.
    store.state.tokenRevision = 2;
    const other = { ...guestMessage("Hi", "e2"), guestExternalId: "9000000000000002" };
    expect(await core.handle(other)).toEqual({ outcome: "silent", reason: "superseded" });
    expect(store.conversations.get("9000000000000002")).toMatchObject({ status: "new" });
    expect(channel.sent).toHaveLength(0);
  });

  it("doesn't count a turn that only shows typing as a reply", async () => {
    const { store, core } = setup({
      responder: {
        respond: async () => ({
          messages: [{ kind: "typing" }],
          update: { status: "asking", statusReason: null, questionsAsked: 0, request: null },
        }),
      },
    });
    await core.handle(guestMessage("Hi"));
    expect(store.conversations.get(base.guestExternalId)).toMatchObject({
      repliesToday: 0,
      offersSent: 0,
    });
  });

  it("sends a message that answers no guest message, and notes when it can't (VAY-2549)", async () => {
    const { store, channel, core, sentForInbox } = setup();
    await core.handle(guestMessage("Is Villa Five free?"));
    const chat = store.conversations.get(base.guestExternalId)!;
    const thanks = { kind: "text", text: "Thank you!" } as const;

    expect(await core.send(CONNECTION, base.guestExternalId, chat.id, [thanks])).toBeNull();
    expect(channel.sent.at(-1)).toMatchObject({ message: thanks });
    // Recorded as Concierge's: its echo isn't the team, and it goes to the Inbox.
    expect(store.messageIds.get("fake-mid-2")).toBe("concierge");
    expect(sentForInbox.at(-1)).toMatchObject({ messageId: "fake-mid-2", message: thanks });

    channel.failNextSend({ ok: false, reason: "window_closed" });
    expect(await core.send(CONNECTION, base.guestExternalId, chat.id, [thanks])).toBe(
      "window_closed",
    );
    expect(store.conversations.get(base.guestExternalId)).toMatchObject({
      statusReason: "send_failed",
    });

    // The token can't be opened: nothing is sent.
    const locked = createConciergeCore({
      store,
      channels: [channel],
      openToken: async () => {
        throw new Error("kms down");
      },
      responder: askDates,
    });
    const before = channel.sent.length;
    expect(await locked.send(CONNECTION, base.guestExternalId, chat.id, [thanks])).toBe("failed");
    expect(channel.sent).toHaveLength(before);
  });
});
