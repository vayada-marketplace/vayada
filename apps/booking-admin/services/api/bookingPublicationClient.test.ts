import { describe, expect, it, vi } from "vitest";
import { LOAD_JOIN_WINDOW_MS, shareInFlightLoads } from "./bookingPublicationClient";

// VAY-2660: the Live pill and the dashboard card ask for the review together; one request serves both.
const propertyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const otherPropertyId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const review = (id: string) => ({
  contractVersion: "booking-publication-review.v1",
  propertyId: id,
  publishedUrl: null,
  publicSite: "waiting_for_switch",
  activeContentRevisionId: null,
  latestOperation: null,
  recoveredOperation: null,
});

function setup(now?: () => number) {
  let release!: () => void;
  let fail = false;
  const held = { promise: Promise.resolve() };
  // The review client's load, after its own checks: the wrapper is what is tested here.
  const get = vi.fn(async (id: string) => {
    await held.promise;
    if (fail) throw new Error("network down");
    return review(id);
  });
  const hold = () => {
    held.promise = new Promise<void>((resolve) => (release = resolve));
  };
  const publish = vi.fn(async () => ({ operationId: "op", status: "pending" }));
  const api = shareInFlightLoads({ load: get, publish } as never, now);
  return { api, get, publish, hold, release: () => release(), failNext: () => (fail = true) };
}

describe("shareInFlightLoads", () => {
  it("answers loads of a property that arrive together with one request", async () => {
    const { api, get, hold, release } = setup();
    hold();
    const first = api.load(propertyId);
    const second = api.load(propertyId);
    release();
    const [a, b] = await Promise.all([first, second]);
    expect(get).toHaveBeenCalledTimes(1);
    expect(b).toBe(a);
    expect(a.propertyId).toBe(propertyId);
    // Settled: the next load asks again.
    await api.load(propertyId);
    expect(get).toHaveBeenCalledTimes(2);
  });

  it("gives every sharing load the error, and the next load asks again", async () => {
    const { api, get, hold, release, failNext } = setup();
    hold();
    failNext();
    const first = api.load(propertyId);
    const second = api.load(propertyId);
    release();
    await expect(first).rejects.toThrow("network down");
    await expect(second).rejects.toThrow("network down");
    expect(get).toHaveBeenCalledTimes(1);
    await expect(api.load(propertyId)).rejects.toThrow("network down");
    expect(get).toHaveBeenCalledTimes(2);
  });

  it("keeps properties apart, and a load with a recovery key or options is its own", async () => {
    const { api, get, hold, release } = setup();
    hold();
    const loads = [
      api.load(propertyId),
      api.load(otherPropertyId),
      api.load(propertyId, "publish-attempt-1"),
      api.load(propertyId, undefined, { signal: new AbortController().signal }),
    ];
    release();
    await Promise.all(loads);
    expect(get).toHaveBeenCalledTimes(4);
  });

  it("shares only with a load that started within the window", async () => {
    let clock = 1_000;
    const { api, get, hold, release } = setup(() => clock);
    hold();
    const first = api.load(propertyId);
    clock += LOAD_JOIN_WINDOW_MS;
    const joined = api.load(propertyId);
    clock += 1;
    const late = api.load(propertyId);
    expect(joined).toBe(first);
    expect(late).not.toBe(first);
    release();
    await Promise.all([first, late]);
    expect(get).toHaveBeenCalledTimes(2);
  });

  it("after a publish, a load never shares one that began before it", async () => {
    const { api, get, hold, release } = setup();
    hold();
    const before = api.load(propertyId);
    await api.publish({ propertyId } as never);
    const after = api.load(propertyId);
    expect(after).not.toBe(before);
    release();
    await Promise.all([before, after]);
    expect(get).toHaveBeenCalledTimes(2);
  });
});
