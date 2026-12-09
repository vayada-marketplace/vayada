import { createHmac, timingSafeEqual } from "node:crypto";

import { z } from "zod";

import type {
  ChannelEvent,
  ConciergeChannelAdapter,
  OutboundMessage,
  SendResult,
} from "./channel.js";
import { MetaGraphError, type MetaGraph } from "./metaGraph.js";

/**
 * Instagram messages through Meta's Facebook-login path (VAY-2540). Webhooks are signed with the
 * app secret (X-Hub-Signature-256); sends go through the Page that carries the Instagram account,
 * with the Page token. Only the events Concierge understands become channel events: guest text and
 * attachments, button taps, messages the hotel's own account sent (echoes) and unsent messages.
 * Reactions, reads and anything unknown are dropped.
 */

const id = z.string().regex(/^[0-9]{1,32}$/);
const messaging = z.object({
  sender: z.object({ id }),
  recipient: z.object({ id }),
  timestamp: z.number().int().positive(),
  message: z
    .object({
      mid: z.string().min(1).max(256),
      text: z.string().max(4096).optional(),
      attachments: z.array(z.unknown()).optional(),
      is_echo: z.boolean().optional(),
      is_deleted: z.boolean().optional(),
      is_unsupported: z.boolean().optional(),
      quick_reply: z.object({ payload: z.string().max(1000) }).optional(),
    })
    .optional(),
  postback: z
    .object({ mid: z.string().min(1).max(256), payload: z.string().max(1000).optional() })
    .optional(),
});
const payload = z.object({
  object: z.literal("instagram"),
  entry: z.array(z.object({ id, messaging: z.array(z.unknown()).optional() })),
});

/** PostgreSQL text can't hold NUL characters; a guest's message is kept without them. */
const clean = (text: string | undefined) =>
  text === undefined ? null : text.replaceAll("\u0000", "");

/** Meta's error codes for a send, mapped to what the core can act on. */
function sendFailure(error: unknown): Extract<SendResult, { ok: false }>["reason"] {
  if (!(error instanceof MetaGraphError)) return "failed";
  // Outside the 24-hour window after the guest's last message.
  if (error.code === 10 && error.subcode === 2534022) return "window_closed";
  if (error.code === 190) return "connection_lost";
  if (error.code === 4 || error.code === 613 || error.code === 80001 || error.subcode === 2534040)
    return "rate_limited";
  return "failed";
}

function body(message: OutboundMessage): Record<string, unknown> {
  if (message.kind === "typing") return { sender_action: "typing_on" };
  if (message.kind === "text")
    return {
      messaging_type: "RESPONSE",
      message: {
        text: message.text,
        ...(message.quickReplies?.length
          ? {
              quick_replies: message.quickReplies.slice(0, 13).map((reply) => ({
                content_type: "text",
                title: reply.title.slice(0, 20),
                payload: reply.payload,
              })),
            }
          : {}),
      },
    };
  return {
    messaging_type: "RESPONSE",
    message: {
      attachment: {
        type: "template",
        payload: {
          template_type: "generic",
          elements: message.cards.slice(0, 10).map((card) => ({
            title: card.title.slice(0, 80),
            subtitle: card.subtitle.slice(0, 80),
            ...(card.imageUrl ? { image_url: card.imageUrl } : {}),
            default_action: { type: "web_url", url: card.url },
            buttons: [{ type: "web_url", url: card.url, title: card.buttonLabel.slice(0, 20) }],
          })),
        },
      },
    },
  };
}

export function createInstagramChannel(options: {
  appSecret: string;
  graph: Pick<MetaGraph, "call">;
}): ConciergeChannelAdapter {
  return {
    channel: "instagram",

    verifySignature(rawBody, headers) {
      const header = headers["x-hub-signature-256"];
      if (typeof header !== "string" || !header.startsWith("sha256=")) return false;
      const given = Buffer.from(header.slice("sha256=".length), "hex");
      const expected = createHmac("sha256", options.appSecret).update(rawBody).digest();
      return given.length === expected.length && timingSafeEqual(given, expected);
    },

    parseEvents(rawBody) {
      let parsed: z.infer<typeof payload>;
      try {
        parsed = payload.parse(JSON.parse(rawBody.toString("utf8")));
      } catch {
        return [];
      }
      const events: ChannelEvent[] = [];
      for (const entry of parsed.entry)
        for (const raw of entry.messaging ?? []) {
          const item = messaging.safeParse(raw);
          if (!item.success) continue;
          const { sender, recipient, timestamp, message, postback } = item.data;
          const occurredAt = new Date(timestamp);
          if (message?.is_deleted) {
            // Unsent by the guest, or by the hotel's account: its text leaves the Inbox.
            if (sender.id !== entry.id && recipient.id !== entry.id) continue;
            events.push({
              channel: "instagram",
              kind: "message_unsent",
              externalAccountId: entry.id,
              guestExternalId: sender.id === entry.id ? recipient.id : sender.id,
              occurredAt,
              messageId: message.mid,
            });
          } else if (message) {
            if (message.is_echo) {
              // The hotel's own account sent it: Concierge, or someone in the Instagram app.
              if (sender.id !== entry.id) continue;
              events.push({
                channel: "instagram",
                kind: "team_reply",
                externalAccountId: entry.id,
                guestExternalId: recipient.id,
                occurredAt,
                messageId: message.mid,
                text: clean(message.text),
              });
              continue;
            }
            if (recipient.id !== entry.id) continue;
            events.push({
              channel: "instagram",
              kind: "guest_message",
              externalAccountId: entry.id,
              guestExternalId: sender.id,
              occurredAt,
              messageId: message.mid,
              text: clean(message.text),
              hasAttachment:
                (message.attachments?.length ?? 0) > 0 || message.is_unsupported === true,
              quickReply: message.quick_reply?.payload ?? null,
            });
          } else if (postback?.payload && recipient.id === entry.id) {
            events.push({
              channel: "instagram",
              kind: "button_tap",
              externalAccountId: entry.id,
              guestExternalId: sender.id,
              occurredAt,
              messageId: postback.mid,
              payload: postback.payload,
            });
          }
        }
      return events;
    },

    async send(account, guestExternalId, message) {
      if (!account.externalPageId) return { ok: false, reason: "connection_lost" };
      try {
        const answer = await options.graph.call("POST", `/${account.externalPageId}/messages`, {
          token: account.accessToken,
          json: { recipient: { id: guestExternalId }, ...body(message) },
        });
        const messageId = z.object({ message_id: z.string().max(256) }).safeParse(answer);
        return { ok: true, messageId: messageId.success ? messageId.data.message_id : null };
      } catch (error) {
        return { ok: false, reason: sendFailure(error) };
      }
    },

    async readGuestProfile(account, guestExternalId) {
      try {
        const profile = z
          .object({ name: z.string().max(200).optional(), username: z.string().max(64).optional() })
          .parse(
            await options.graph.call("GET", `/${id.parse(guestExternalId)}`, {
              token: account.accessToken,
              query: { fields: "name,username" },
            }),
          );
        return { name: profile.name || null, username: profile.username || null };
      } catch {
        return null;
      }
    },
  };
}
