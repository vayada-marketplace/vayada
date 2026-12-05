import type { ConciergeResponder } from "./core.js";

/**
 * Concierge's first answers, from fixed texts on the approved boards (VAY-2546, first slice;
 * decision 6: App Review with template replies, no AI). The first message in a chat gets the
 * automated-assistant line (EU AI Act Art. 50, Meta policy) and a short holding reply, and the
 * chat goes to the team. Understanding dates and sending offers come later (VAY-2542, VAY-2544).
 */
export function firstReply(hotelName: string | null): string | null {
  const name = hotelName?.trim();
  // Without the hotel's name Concierge sends nothing.
  if (!name) return null;
  return (
    `Hi! I'm the automated booking assistant of ${name}. ` +
    "Thanks for your message! Our team will reply here in this chat as soon as they can."
  );
}

export function createTemplateResponder(deps: {
  /** The hotel's name as guests know it, or null when it has none. */
  hotelName(propertyId: string): Promise<string | null>;
}): ConciergeResponder {
  return {
    async respond({ conversation, event }) {
      // One answer per chat; after it, the team has the chat.
      if (conversation.status !== "new" || event.kind !== "guest_message") return null;
      const text = firstReply(await deps.hotelName(conversation.propertyId));
      if (!text) return null;
      return {
        messages: [{ kind: "text", text }],
        update: {
          status: "handed_over",
          statusReason: "templates_only",
          questionsAsked: conversation.questionsAsked,
          request: conversation.request,
        },
      };
    },
  };
}
