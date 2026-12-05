import type pg from "pg";
import { describe, expect, it, vi } from "vitest";

import {
  CONCIERGE_ANONYMISE_AFTER,
  CONCIERGE_TEXT_RETENTION,
  createPgConciergeRetentionStore,
  startConciergeRetentionWorker,
  type ConciergeRetentionBatch,
  type ConciergeRetentionStore,
} from "./conciergeRetention.js";

const empty: ConciergeRetentionBatch = {
  messages: 0,
  previews: 0,
  messageIds: 0,
  conversations: 0,
  threads: 0,
};

function recordingPool(n = 1) {
  const calls: Array<{ text: string; values?: readonly unknown[] }> = [];
  const query = async (text: string, values?: readonly unknown[]) => {
    calls.push({ text, values });
    return { rows: [{ n }], rowCount: 1 };
  };
  const pool = {
    query,
    async connect() {
      return { query, release() {} };
    },
    async end() {},
  } as unknown as pg.Pool;
  return { calls, pool };
}

describe("Concierge retention (VAY-2553)", () => {
  it("keeps the privacy page's periods and touches the Inbox only through Instagram threads", async () => {
    const { calls, pool } = recordingPool(2);
    const store = createPgConciergeRetentionStore({ connectionString: "postgres://target", pool });

    await expect(
      store.purgeExpiredBatch(new Date("2026-12-05T00:00:00.000Z"), 10),
    ).resolves.toEqual({ messages: 2, previews: 2, messageIds: 2, conversations: 2, threads: 2 });
    await expect(store.purgeExpiredBatch(new Date(), 0)).rejects.toThrow("positive integer");
    await expect(store.eraseThread("p", "t")).resolves.toBe(true);
    // The erase locks the thread first, then changes everything in the same transaction.
    expect(calls.slice(5).map((call) => call.text.trim().split(/\s+/)[0])).toEqual([
      "BEGIN",
      "SELECT",
      "WITH",
      "COMMIT",
    ]);

    expect([CONCIERGE_TEXT_RETENTION, CONCIERGE_ANONYMISE_AFTER]).toEqual(["90 days", "12 months"]);
    expect(calls.slice(0, 5).map((call) => call.values)).toEqual([
      ["2026-12-05T00:00:00.000Z", 10, "90 days"],
      ["2026-12-05T00:00:00.000Z", 10, "90 days"],
      ["2026-12-05T00:00:00.000Z", 10, "90 days"],
      ["2026-12-05T00:00:00.000Z", 10, "12 months"],
      ["2026-12-05T00:00:00.000Z", 10, "12 months"],
    ]);
    for (const { text } of calls)
      if (/pms\.message/.test(text))
        expect(text).toContain("t.source = 'meta' AND t.delivery_channel = 'instagram'");
    // Rows stay (counts, delivery history); only text and guest details go.
    expect(calls.map((call) => call.text).join("\n")).not.toMatch(/DELETE FROM pms\./);
  });

  it("drains while any kind fills its batch, then logs the totals once", async () => {
    const batches: ConciergeRetentionBatch[] = [
      { ...empty, messages: 2, threads: 1 },
      { ...empty, conversations: 2 },
      { ...empty, messageIds: 1 },
    ];
    const store: ConciergeRetentionStore = {
      purgeExpiredBatch: vi.fn(async () => batches.shift() ?? empty),
      eraseThread: vi.fn(async () => true),
      close: vi.fn(async () => {}),
    };
    const logger = { info: vi.fn(), error: vi.fn() };
    const worker = startConciergeRetentionWorker({ store, enabled: false, batchSize: 2, logger });

    await worker.runNow();
    await worker.close();

    expect(store.purgeExpiredBatch).toHaveBeenCalledTimes(3);
    expect(logger.info).toHaveBeenCalledOnce();
    expect(logger.info).toHaveBeenCalledWith(
      { messages: 2, previews: 0, messageIds: 1, conversations: 2, threads: 1 },
      expect.any(String),
    );
    expect(store.close).toHaveBeenCalledOnce();
  });

  it("logs a failed run and stays quiet when nothing expired", async () => {
    const store: ConciergeRetentionStore = {
      purgeExpiredBatch: vi
        .fn()
        .mockRejectedValueOnce(new Error("database down"))
        .mockResolvedValue(empty),
      eraseThread: vi.fn(async () => false),
      close: vi.fn(async () => {}),
    };
    const logger = { info: vi.fn(), error: vi.fn() };
    const worker = startConciergeRetentionWorker({ store, enabled: false, logger });

    await worker.runNow();
    await worker.runNow();
    await worker.close();

    expect(logger.error).toHaveBeenCalledOnce();
    expect(logger.info).not.toHaveBeenCalled();
  });
});
