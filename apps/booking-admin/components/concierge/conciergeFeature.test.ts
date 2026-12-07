import { afterEach, describe, expect, it, vi } from "vitest";

import { readConciergeConnection } from "@/services/api/conciergeConnectClient";
import { readConciergeFeature, shareConciergeState } from "./conciergeFeature";

vi.mock("@/services/api/conciergeConnectClient", () => ({ readConciergeConnection: vi.fn() }));
const read = vi.mocked(readConciergeConnection);

const live = {
  connection: {
    status: "active" as const,
    statusReason: null,
    username: "villa_test",
    displayName: null,
    connectedAt: "2026-11-20T09:00:00.000Z",
    endedAt: null,
  },
  live: true,
  firstReply: null,
};

afterEach(() => {
  read.mockReset();
  vi.unstubAllGlobals();
});

describe("readConciergeFeature (VAY-2547)", () => {
  it("reads once per hotel for the menu and Feature Hub together", async () => {
    read.mockResolvedValue(live);
    const [menu, hub] = [readConciergeFeature("hotel-a"), readConciergeFeature("hotel-a")];
    expect(await menu).toEqual({ kind: "live", username: "villa_test" });
    expect(await hub).toEqual({ kind: "live", username: "villa_test" });
    expect(await readConciergeFeature("hotel-a")).toEqual({ kind: "live", username: "villa_test" });
    expect(read).toHaveBeenCalledTimes(1);

    await readConciergeFeature("hotel-b");
    expect(read).toHaveBeenLastCalledWith("hotel-b");
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("shows nothing to a hotel the API refuses, without asking again", async () => {
    read.mockRejectedValue(new Error("concierge_not_available"));
    expect(await readConciergeFeature("hotel-c")).toBeNull();
    expect(await readConciergeFeature("hotel-c")).toBeNull();
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("takes what the Concierge page read or changed, and tells the menu", async () => {
    const events = new EventTarget();
    vi.stubGlobal("window", events);
    const told = vi.fn();
    events.addEventListener("booking-admin:concierge-changed", told);
    read.mockResolvedValue(live);
    await readConciergeFeature("hotel-d");

    shareConciergeState("hotel-d", { ...live, live: false });
    expect(told).toHaveBeenCalledOnce();
    expect(await readConciergeFeature("hotel-d")).toEqual({ kind: "off", username: "villa_test" });
    expect(read).toHaveBeenCalledTimes(1);
  });
});
