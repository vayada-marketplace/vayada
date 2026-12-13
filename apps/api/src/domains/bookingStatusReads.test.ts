import type { Pool, PoolConfig } from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";

import { BOOKING_STATUS_CHECKS, createBookingStatusReads } from "./bookingStatusReads.js";

/** Stands in for `pg.Pool`: records each client's statements and how many are out at once. */
function fakeReads(answer: (text: string) => unknown = () => ({ rows: [] })) {
  const seen = { configs: [] as PoolConfig[], statements: [] as string[], out: 0, peak: 0 };
  const PoolClass = class {
    constructor(config: PoolConfig) {
      seen.configs.push(config);
    }
    on() {}
    async end() {}
    async connect() {
      seen.out += 1;
      seen.peak = Math.max(seen.peak, seen.out);
      return {
        query: async (config: string | { text: string }) => {
          const text = typeof config === "string" ? config : config.text;
          seen.statements.push(text.startsWith("BEGIN") ? "BEGIN" : text.trim());
          if (text.startsWith("BEGIN")) expect(text).toContain("REPEATABLE READ READ ONLY");
          const result = await answer(text);
          // The read-only BEGIN is several statements, so pg answers with one result for each.
          return text.startsWith("BEGIN") ? [result] : result;
        },
        release: () => {
          seen.out -= 1;
        },
      };
    }
  } as unknown as new (config: PoolConfig) => Pool;
  return { reads: createBookingStatusReads("postgresql://unused", PoolClass), seen };
}

describe("createBookingStatusReads (VAY-2662)", () => {
  afterEach(() => vi.useRealTimers());

  it("runs at most two checks at once, on connections of their own", async () => {
    // A check past the limit waits up to 3 s: a paused test run must not use that up.
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    const { reads, seen } = fakeReads();
    await Promise.all(
      Array.from({ length: 12 }, () =>
        reads.check(async (pool) => {
          await Promise.all([pool.query("SELECT 1"), pool.query("SELECT 2")]);
        }),
      ),
    );
    expect(BOOKING_STATUS_CHECKS).toBe(2);
    expect(seen).toMatchObject({ peak: 2, out: 0 });
    // Guests' prices read as "vayada-display-prices": another name is another pool in the runtime.
    expect(seen.configs).toEqual([
      expect.objectContaining({ application_name: "vayada-booking-status" }),
    ]);
  });

  it("puts the owners' own transactions in one read-only one, without their locks", async () => {
    const { reads, seen } = fakeReads();
    await reads.check(async (pool) => {
      const outer = await pool.connect();
      await outer.query("BEGIN");
      const inner = await pool.connect();
      await inner.query("BEGIN ISOLATION LEVEL READ COMMITTED");
      await inner.query("SELECT pg_advisory_xact_lock(hashtext($1))", ["a"]);
      await inner.query("SELECT plan FROM plans WHERE id = $1 FOR SHARE", ["a"]);
      await inner.query("COMMIT");
      inner.release();
      await outer.query("SELECT 1");
      await outer.query("ROLLBACK");
      outer.release();
    });
    expect(seen.statements).toEqual([
      "BEGIN",
      "SELECT plan FROM plans WHERE id = $1",
      "SELECT 1",
      "ROLLBACK",
    ]);
    expect(seen).toMatchObject({ peak: 1, out: 0 });
  });

  it("fails only the read that failed, and gives the connection back", async () => {
    const { reads, seen } = fakeReads((text) => {
      if (text.includes("broken")) throw new Error("read failed");
      return { rows: [] };
    });
    await reads.check(async (pool) => {
      // Two owners at once: the second one's read is not refused for the first one's error.
      const [broken, other] = await Promise.allSettled([
        pool.query("SELECT broken"),
        pool.query("SELECT 1"),
      ]);
      expect(broken).toMatchObject({ reason: new Error("read failed") });
      expect(other.status).toBe("fulfilled");
    });
    expect(seen.statements).toEqual([
      "BEGIN",
      "SELECT broken",
      "ROLLBACK",
      "BEGIN",
      "SELECT 1",
      "ROLLBACK",
    ]);
    expect(seen.out).toBe(0);
  });

  it("refuses a read left over from a check that has ended", async () => {
    const { reads, seen } = fakeReads();
    const left = await reads.check(async (pool) => pool);
    await expect(left.query("SELECT 1")).rejects.toThrow("has ended");
    expect(seen.statements).toEqual([]);
  });

  it("still runs a check that gets no connection, with every read failing at once", async () => {
    const PoolClass = class {
      on() {}
      async connect() {
        throw new Error("no connection");
      }
    } as unknown as new (config: PoolConfig) => Pool;
    const reads = createBookingStatusReads("postgresql://unused", PoolClass);
    const answer = await reads.check((pool) =>
      pool.query("SELECT 1").then(
        () => "read",
        (error: Error) => error.message,
      ),
    );
    expect(answer).toBe("no connection");
  });
});
