import { describe, expect, it } from "vitest";

import type { ChannelEvent } from "./channel.js";
import type { ConversationState } from "./store.js";
import { createTemplateResponder } from "./templates.js";

// VAY-2546 (first slice): Concierge's fixed first answer, for App Review without AI.
const NEW: ConversationState = {
  id: "conversation-1",
  propertyId: "22222222-2222-4222-8222-222222222222",
  connectionId: "11111111-1111-4111-8111-111111111111",
  guestExternalId: "9000000000000001",
  status: "new",
  statusReason: null,
  questionsAsked: 0,
  request: null,
  lastGuestMessageAt: new Date("2026-12-04T10:00:00Z"),
  teamActiveUntil: null,
  repliesToday: 0,
  offersSent: 0,
  version: 1,
};
const base = {
  channel: "instagram" as const,
  externalAccountId: "17841400000000001",
  guestExternalId: NEW.guestExternalId,
  occurredAt: new Date("2026-12-04T10:00:00Z"),
};
const message: Extract<ChannelEvent, { kind: "guest_message" }> = {
  ...base,
  kind: "guest_message",
  messageId: "m1",
  text: "Is Villa Five free in December?",
  hasAttachment: false,
};

describe("Concierge template replies (VAY-2546)", () => {
  it("answers a chat's first message with the automated-assistant line, then hands it to the team", async () => {
    const asked: string[] = [];
    const responder = createTemplateResponder({
      hotelName: async (propertyId) => (asked.push(propertyId), "  Aether Hilltop Villas "),
    });

    expect(await responder.respond({ conversation: NEW, event: message })).toEqual({
      messages: [
        {
          kind: "text",
          text:
            "Hi! I'm the automated booking assistant of Aether Hilltop Villas. " +
            "Thanks for your message! Our team will reply here in this chat as soon as they can.",
        },
      ],
      update: {
        status: "handed_over",
        statusReason: "templates_only",
        questionsAsked: 0,
        request: null,
      },
    });
    expect(asked).toEqual([NEW.propertyId]);
  });

  it("says nothing after the first answer, to button taps, or for a hotel without a name", async () => {
    const named = createTemplateResponder({ hotelName: async () => "Aether Hilltop Villas" });
    for (const status of ["asking", "handed_over", "expired"] as const)
      expect(await named.respond({ conversation: { ...NEW, status }, event: message })).toBeNull();
    expect(
      await named.respond({
        conversation: NEW,
        event: { ...base, kind: "button_tap", messageId: "m2", payload: "offer:1" },
      }),
    ).toBeNull();
    const unnamed = createTemplateResponder({ hotelName: async () => " " });
    expect(await unnamed.respond({ conversation: NEW, event: message })).toBeNull();
  });
});
