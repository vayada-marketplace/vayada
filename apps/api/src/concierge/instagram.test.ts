import { createHmac } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import { createInstagramChannel } from "./instagram.js";
import { MetaGraphError } from "./metaGraph.js";

// VAY-2540: Instagram messages through the Facebook Page (Meta's Facebook-login path).
const SECRET = "0123456789abcdef0123456789abcdef";
const HOTEL = "17841400000000001";
const GUEST = "9000000000000001";
const ACCOUNT = {
  channel: "instagram" as const,
  externalAccountId: HOTEL,
  externalPageId: "100000000000001",
  accessToken: "EAAG-page-token-for-tests-only",
};

function channel(call = vi.fn(async (): Promise<unknown> => ({ message_id: "mid.sent" }))) {
  return { call, adapter: createInstagramChannel({ appSecret: SECRET, graph: { call } }) };
}

const webhook = (messaging: unknown[], entryId = HOTEL) =>
  Buffer.from(
    JSON.stringify({ object: "instagram", entry: [{ id: entryId, time: 1, messaging }] }),
  );

describe("Instagram channel (VAY-2540)", () => {
  it("reads a body only with the app secret's signature over its exact bytes", () => {
    const { adapter } = channel();
    const body = webhook([]);
    const signature = `sha256=${createHmac("sha256", SECRET).update(body).digest("hex")}`;

    expect(adapter.verifySignature(body, { "x-hub-signature-256": signature })).toBe(true);
    expect(
      adapter.verifySignature(Buffer.concat([body, Buffer.from(" ")]), {
        "x-hub-signature-256": signature,
      }),
    ).toBe(false);
    expect(adapter.verifySignature(body, { "x-hub-signature-256": "sha256=00" })).toBe(false);
    expect(adapter.verifySignature(body, {})).toBe(false);
  });

  it("turns guest messages, attachments, button taps, the hotel's own messages and unsent messages into events", () => {
    const { adapter } = channel();
    const at = 1_796_000_000_000;
    const events = adapter.parseEvents(
      webhook([
        {
          sender: { id: GUEST },
          recipient: { id: HOTEL },
          timestamp: at,
          // PostgreSQL text can't hold NUL characters.
          message: { mid: "m1", text: "Free in\u0000 May?" },
        },
        {
          sender: { id: GUEST },
          recipient: { id: HOTEL },
          timestamp: at + 1,
          message: { mid: "m2", attachments: [{ type: "image", payload: { url: "https://x" } }] },
        },
        {
          sender: { id: GUEST },
          recipient: { id: HOTEL },
          timestamp: at + 2,
          postback: { mid: "m3", title: "Book", payload: "offer:1" },
        },
        {
          sender: { id: HOTEL },
          recipient: { id: GUEST },
          timestamp: at + 3,
          message: { mid: "m4", text: "Hi from the team", is_echo: true },
        },
        // VAY-2544: a tap on a quick reply Concierge offered.
        {
          sender: { id: GUEST },
          recipient: { id: HOTEL },
          timestamp: at + 3,
          message: {
            mid: "m5",
            text: "Yes, send the offer",
            quick_reply: { payload: "concierge:send-offer" },
          },
        },
        {
          sender: { id: GUEST },
          recipient: { id: HOTEL },
          timestamp: at + 4,
          message: { mid: "m1", is_deleted: true },
        },
        // Dropped: reads, events for another account, junk.
        { sender: { id: GUEST }, recipient: { id: HOTEL }, timestamp: at + 5, read: { mid: "m1" } },
        {
          sender: { id: GUEST },
          recipient: { id: "17841499999999999" },
          timestamp: at + 6,
          message: { mid: "m6", text: "x" },
        },
        {
          sender: { id: "not-an-id" },
          recipient: { id: HOTEL },
          timestamp: at + 7,
          message: { mid: "m7", text: "x" },
        },
      ]),
    );

    const base = { channel: "instagram", externalAccountId: HOTEL, guestExternalId: GUEST };
    expect(events).toEqual([
      {
        ...base,
        kind: "guest_message",
        occurredAt: new Date(at),
        messageId: "m1",
        text: "Free in May?",
        hasAttachment: false,
        quickReply: null,
      },
      {
        ...base,
        kind: "guest_message",
        occurredAt: new Date(at + 1),
        messageId: "m2",
        text: null,
        hasAttachment: true,
        quickReply: null,
      },
      {
        ...base,
        kind: "button_tap",
        occurredAt: new Date(at + 2),
        messageId: "m3",
        payload: "offer:1",
      },
      {
        ...base,
        kind: "team_reply",
        occurredAt: new Date(at + 3),
        messageId: "m4",
        text: "Hi from the team",
      },
      {
        ...base,
        kind: "guest_message",
        occurredAt: new Date(at + 3),
        messageId: "m5",
        text: "Yes, send the offer",
        hasAttachment: false,
        quickReply: "concierge:send-offer",
      },
      { ...base, kind: "message_unsent", occurredAt: new Date(at + 4), messageId: "m1" },
    ]);
    expect(adapter.parseEvents(Buffer.from("not json"))).toEqual([]);
    expect(adapter.parseEvents(Buffer.from(JSON.stringify({ object: "page", entry: [] })))).toEqual(
      [],
    );
  });

  it("sends text and offer cards through the Page, with Meta's message id back", async () => {
    const { adapter, call } = channel();

    expect(await adapter.send(ACCOUNT, GUEST, { kind: "text", text: "Which dates?" })).toEqual({
      ok: true,
      messageId: "mid.sent",
    });
    await adapter.send(ACCOUNT, GUEST, {
      kind: "offer_cards",
      cards: [
        {
          title: "Villa Five, 12-15 May",
          subtitle: "3 nights, 2 guests, EUR 540",
          imageUrl: null,
          url: "https://book.example/offer/abc",
          buttonLabel: "Book now",
        },
      ],
    });

    expect(call).toHaveBeenNthCalledWith(1, "POST", "/100000000000001/messages", {
      token: ACCOUNT.accessToken,
      json: {
        recipient: { id: GUEST },
        messaging_type: "RESPONSE",
        message: { text: "Which dates?" },
      },
    });
    // VAY-2544: quick replies under a text, titles cut to Instagram's 20 characters.
    await adapter.send(ACCOUNT, GUEST, {
      kind: "text",
      text: "Shall I send you an offer?",
      quickReplies: [{ title: "Yes, send the offer, please", payload: "concierge:send-offer" }],
    });
    expect((call.mock.calls.at(-1) as unknown[])[2]).toMatchObject({
      json: {
        message: {
          text: "Shall I send you an offer?",
          quick_replies: [
            {
              content_type: "text",
              title: "Yes, send the offer,",
              payload: "concierge:send-offer",
            },
          ],
        },
      },
    });
    expect((call.mock.calls[1] as unknown[])[2]).toMatchObject({
      json: {
        message: {
          attachment: {
            type: "template",
            payload: {
              template_type: "generic",
              elements: [
                {
                  title: "Villa Five, 12-15 May",
                  default_action: { type: "web_url", url: "https://book.example/offer/abc" },
                  buttons: [
                    { type: "web_url", url: "https://book.example/offer/abc", title: "Book now" },
                  ],
                },
              ],
            },
          },
        },
      },
    });
  });

  it.each([
    [new MetaGraphError(400, 10, 2534022), "window_closed"],
    [new MetaGraphError(400, 190, null), "connection_lost"],
    [new MetaGraphError(400, 613, null), "rate_limited"],
    [new MetaGraphError(0, null, null), "failed"],
    [new Error("anything else"), "failed"],
  ])("maps a failed send (%s) to %s", async (error, reason) => {
    const { adapter } = channel(vi.fn(async () => Promise.reject(error)));
    expect(await adapter.send(ACCOUNT, GUEST, { kind: "typing" })).toEqual({ ok: false, reason });
  });

  it("reads the guest's name, and nothing when Meta won't say", async () => {
    const { adapter, call } = channel(
      vi.fn(async (): Promise<unknown> => ({ name: "Ana", username: "ana.travels" })),
    );
    expect(await adapter.readGuestProfile(ACCOUNT, GUEST)).toEqual({
      name: "Ana",
      username: "ana.travels",
    });
    expect(call).toHaveBeenCalledWith("GET", `/${GUEST}`, {
      token: ACCOUNT.accessToken,
      query: { fields: "name,username" },
    });
    call.mockRejectedValueOnce(new MetaGraphError(400, 100, null));
    expect(await adapter.readGuestProfile(ACCOUNT, GUEST)).toBeNull();
  });
});
