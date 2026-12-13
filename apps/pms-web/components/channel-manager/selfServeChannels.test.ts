import { describe, expect, it } from "vitest";

import type { SelfServeChannel } from "@/services/channelManager/selfServe";

import { channelsMoving, mergeChannels, putChannel } from "./selfServeChannels";

const channel = (overrides: Partial<SelfServeChannel> = {}): SelfServeChannel => ({
  ota: "booking_com",
  phase: "not_connected",
  otaPropertyId: null,
  otaPropertyName: null,
  rooms: { onChannel: 0, matched: 0, notSold: 0 },
  markupPercent: "0",
  changesPending: false,
  problem: null,
  selling: false,
  liveSince: null,
  connectedAt: null,
  connectRefusal: null,
  connectFailed: null,
  updatedAt: "2026-12-12T10:00:00.000Z",
  ...overrides,
});
const airbnb = (overrides: Partial<SelfServeChannel> = {}) =>
  channel({ ota: "airbnb", ...overrides });

describe("self-serve channels as the page keeps them (VAY-2659)", () => {
  it("keeps a press's answer when a read that left before it lands later", () => {
    const pressed = channel({ phase: "connecting", updatedAt: "2026-12-12T10:00:05.000Z" });
    const shown = { owner: true, channels: [pressed, airbnb()] };
    const late = {
      owner: true,
      channels: [
        channel({ phase: "connecting", problem: "channel_create_failed" }),
        airbnb({ phase: "connecting", updatedAt: "2026-12-12T10:00:06.000Z" }),
      ],
    };
    const merged = mergeChannels(shown, late);
    expect(merged.channels[0]).toBe(pressed);
    expect(merged.channels[1].phase).toBe("connecting");
  });

  it("takes a read that is as new or newer", () => {
    const shown = { owner: true, channels: [channel(), airbnb()] };
    const next = channel({ phase: "matching", updatedAt: "2026-12-12T10:00:09.000Z" });
    expect(mergeChannels(shown, { owner: false, channels: [next, airbnb()] })).toEqual({
      owner: false,
      channels: [next, airbnb()],
    });
    expect(mergeChannels(null, shown)).toBe(shown);
  });

  it("puts a press's channel in place, unless the page already shows a newer one", () => {
    const shown = { owner: true, channels: [channel({ updatedAt: "2026-12-12T10:00:09.000Z" })] };
    expect(putChannel(shown, channel({ phase: "connecting" })).channels[0].phase).toBe(
      "not_connected",
    );
    const after = putChannel(shown, airbnb({ phase: "connecting" }));
    expect(after.channels.map((item) => item.ota)).toEqual(["booking_com", "airbnb"]);
  });

  it("reads again by itself only while a channel moves without a stopped step", () => {
    const of = (...channels: SelfServeChannel[]) => ({ owner: true, channels });
    expect(channelsMoving(null)).toBe(false);
    expect(channelsMoving(of(channel(), airbnb({ phase: "matching" })))).toBe(false);
    expect(channelsMoving(of(channel({ phase: "connecting" }), airbnb()))).toBe(true);
    expect(channelsMoving(of(channel(), airbnb({ phase: "going_live" })))).toBe(true);
    expect(channelsMoving(of(channel({ phase: "pausing", selling: true }), airbnb()))).toBe(true);
    expect(
      channelsMoving(
        of(channel({ phase: "connecting", problem: "channel_create_failed" }), airbnb()),
      ),
    ).toBe(false);
  });
});
