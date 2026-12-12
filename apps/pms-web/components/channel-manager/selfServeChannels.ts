import type { SelfServeChannel } from "@/services/channelManager/selfServe";

/** VAY-2659: GET …/self-serve/channels, as the page keeps it. */
export type Channels = { owner: boolean; channels: readonly SelfServeChannel[] };

/** The newer of two answers about one channel: a read that left before a press must not undo it. */
function fresher(incoming: SelfServeChannel, current: SelfServeChannel | undefined) {
  if (!current) return incoming;
  const next = Date.parse(incoming.updatedAt);
  const now = Date.parse(current.updatedAt);
  return Number.isNaN(next) || Number.isNaN(now) || next >= now ? incoming : current;
}

/** A fresh read of both channels over what the page shows; per channel, the newer answer wins. */
export function mergeChannels(current: Channels | null, incoming: Channels): Channels {
  if (!current) return incoming;
  return {
    owner: incoming.owner,
    channels: incoming.channels.map((channel) =>
      fresher(
        channel,
        current.channels.find((item) => item.ota === channel.ota),
      ),
    ),
  };
}

/** One channel as a press answered it (connect, Airbnb's complete, retry). */
export function putChannel(current: Channels, channel: SelfServeChannel): Channels {
  return current.channels.some((item) => item.ota === channel.ota)
    ? {
        ...current,
        channels: current.channels.map((item) =>
          item.ota === channel.ota ? fresher(channel, item) : item,
        ),
      }
    : { ...current, channels: [...current.channels, channel] };
}

/** Whether the page reads the channels again by itself: one is connecting, going live or pausing, and no
 * step of it stopped (a stopped step waits for Retry; reading again changes nothing). */
export function channelsMoving(channels: Channels | null): boolean {
  return Boolean(
    channels?.channels.some(
      (channel) =>
        (channel.phase === "connecting" ||
          channel.phase === "going_live" ||
          channel.phase === "pausing") &&
        !channel.problem,
    ),
  );
}
