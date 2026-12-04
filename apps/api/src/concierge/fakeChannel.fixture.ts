import type {
  ChannelAccount,
  ChannelEvent,
  ConciergeChannelAdapter,
  GuestProfile,
  OutboundMessage,
  SendResult,
} from "./channel.js";

/**
 * A channel for tests (VAY-2537): webhooks are JSON arrays of ChannelEvent with the header
 * `x-fake-signature: valid`, and every send is recorded instead of leaving the process.
 */
export type FakeChannel = ConciergeChannelAdapter & {
  sent: { account: ChannelAccount; guestExternalId: string; message: OutboundMessage }[];
  profiles: Map<string, GuestProfile>;
  /** The next send answers this instead of succeeding. */
  failNextSend(result: Extract<SendResult, { ok: false }>): void;
};

export function createFakeChannel(): FakeChannel {
  const sent: FakeChannel["sent"] = [];
  const profiles = new Map<string, GuestProfile>();
  let nextFailure: Extract<SendResult, { ok: false }> | null = null;
  let sequence = 0;
  return {
    channel: "instagram",
    sent,
    profiles,
    failNextSend(result) {
      nextFailure = result;
    },
    verifySignature: (_rawBody, headers) => headers["x-fake-signature"] === "valid",
    parseEvents(rawBody) {
      const events = JSON.parse(rawBody.toString("utf8")) as (ChannelEvent & {
        occurredAt: string;
      })[];
      return events.map(
        (event) => ({ ...event, occurredAt: new Date(event.occurredAt) }) as ChannelEvent,
      );
    },
    async send(account, guestExternalId, message) {
      if (nextFailure) {
        const failure = nextFailure;
        nextFailure = null;
        return failure;
      }
      sent.push({ account, guestExternalId, message });
      sequence += 1;
      return { ok: true, messageId: message.kind === "typing" ? null : `fake-mid-${sequence}` };
    },
    async readGuestProfile(_account, guestExternalId) {
      return profiles.get(guestExternalId) ?? null;
    },
  };
}
