import { describe, expect, it, vi } from "vitest";

import type { GuestProfile } from "./channel.js";
import { createGuestNamer } from "./guestNames.js";
import type { ActiveConnection } from "./store.js";

// VAY-2714: reading missing usernames before a privacy search.
const chat = (id: string, threadId: string | null = `t-${id}`) => ({
  id,
  propertyId: "p1",
  guestId: `g-${id}`,
  threadId,
  channel: "instagram" as const,
  accountId: "acct",
});
const CONNECTION = { id: "k1" } as ActiveConnection;

function setup(
  rows: ReturnType<typeof chat>[],
  read: (guestId: string) => Promise<GuestProfile | null>,
  options: { connection?: ActiveConnection | null; budgetMs?: number } = {},
) {
  const named: string[] = [];
  const threads: string[] = [];
  const log = { warn: vi.fn() };
  const namer = createGuestNamer({
    pool: { query: vi.fn(async () => ({ rows })) } as never,
    store: {
      findActiveConnection: async () =>
        options.connection === undefined ? CONNECTION : options.connection,
      nameGuest: async (_c, guestId) => void named.push(guestId),
    },
    inbox: { nameGuest: async (_p, threadId) => void threads.push(threadId) },
    readProfile: vi.fn(async (_c, guestId) => read(guestId)),
    log,
    limits: { budgetMs: options.budgetMs ?? 1_000, atOnce: 2 },
  });
  return { namer, named, threads, log };
}

describe("Reading missing usernames before a privacy search (VAY-2714)", () => {
  it("stores the username on the chat and its Inbox thread, also without a thread", async () => {
    const { namer, named, threads } = setup([chat("a"), chat("b", null)], async (id) => ({
      name: null,
      username: `user_${id}`,
    }));
    expect(await namer()).toBe(2);
    expect(named).toEqual(["g-a", "g-b"]);
    expect(threads).toEqual(["t-a"]);
  });

  it("skips a chat without a connection, without a username, or whose read fails, and logs no guest details", async () => {
    const { namer, named, log } = setup([chat("a"), chat("b")], async (id) => {
      if (id === "g-b") throw Object.assign(new Error("guest g-b gone"), { code: 100 });
      return { name: "Only a name", username: null };
    });
    expect(await namer()).toBe(0);
    expect(named).toEqual([]);
    expect(log.warn).toHaveBeenCalledWith(
      { errorName: "Error", errorCode: 100 },
      "Concierge could not read a guest's username for a privacy search",
    );
    expect(JSON.stringify(log.warn.mock.calls)).not.toContain("g-b");

    const none = setup([chat("a")], async () => ({ name: "A", username: "a" }), {
      connection: null,
    });
    expect(await none.namer()).toBe(0);
  });

  it("doesn't ask again soon for a chat Meta gave no username for", async () => {
    const reads: string[] = [];
    const { namer } = setup([chat("a"), chat("b")], async (id) => {
      reads.push(id);
      return id === "g-a" ? null : { name: null, username: "b" };
    });
    await namer();
    reads.length = 0;
    await namer();
    expect(reads).toEqual(["g-b"]);
  });

  it("gives up waiting after the time limit, so the search goes on", async () => {
    const { namer } = setup([chat("a")], () => new Promise(() => {}), { budgetMs: 30 });
    const started = Date.now();
    expect(await namer()).toBe(0);
    expect(Date.now() - started).toBeLessThan(500);
  });
});
