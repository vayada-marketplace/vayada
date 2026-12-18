import { describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";
import {
  createDeliveryCheckAlert,
  deliveryCheckResults,
  readDeliveryProblems,
  type DeliveryProblems,
} from "./deliveryCheck.js";
import type { MonitoringAlertStore } from "./monitoringAlert.js";

const HOTEL = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";

const fine: DeliveryProblems = {
  channexHotels: [HOTEL, OTHER],
  names: new Map([[HOTEL, "Tiga"]]),
  stuckSyncs: new Map(),
  unconfirmedNights: new Map(),
  lateEmails: { count: 0 },
  failedEmails: 0,
};

const memoryStore = (): MonitoringAlertStore & { saved: unknown[] } => {
  const saved: unknown[] = [];
  return {
    saved,
    load: async () => new Map(),
    save: async (entries) => void saved.push(...entries),
  };
};

describe("deliveryCheckResults", () => {
  it("lists every Channex hotel per kind and both booking-email entries, fine ones included", () => {
    const results = deliveryCheckResults(fine);
    expect(results.map((result) => result.key)).toEqual([
      `${HOTEL}:sync_stuck`,
      `${HOTEL}:nights_unconfirmed`,
      `${OTHER}:sync_stuck`,
      `${OTHER}:nights_unconfirmed`,
      "booking_emails:late",
      "booking_emails:failed",
    ]);
    expect(results.every((result) => result.ok)).toBe(true);
    expect(results[0]?.name).toBe(`Tiga (${HOTEL})`);
    expect(results[2]?.name).toBe(`Hotel (${OTHER})`);
  });

  it("marks each problem on its own entry", () => {
    const since = new Date("2026-12-18T10:00:00Z");
    const results = deliveryCheckResults({
      ...fine,
      stuckSyncs: new Map([[HOTEL, { count: 2, since }]]),
      unconfirmedNights: new Map([[OTHER, 14]]),
      lateEmails: { count: 3, since },
      failedEmails: 1,
    });
    const failing = results.filter((result) => !result.ok);
    expect(failing.map((result) => [result.key, result.count])).toEqual([
      [`${HOTEL}:sync_stuck`, 2],
      [`${OTHER}:nights_unconfirmed`, 14],
      ["booking_emails:late", 3],
      ["booking_emails:failed", 1],
    ]);
  });
});

describe("createDeliveryCheckAlert", () => {
  it("emails once when a problem starts and once when it's fixed", async () => {
    const send = vi.fn(async (_input: { subject: string; text: string }) => undefined);
    let now = new Date("2026-12-18T10:00:00Z");
    const store = memoryStore();
    const alert = createDeliveryCheckAlert({
      to: "alerts@example.test",
      delivery: { send },
      store,
      now: () => now,
    });

    expect(await alert(deliveryCheckResults(fine))).toBe(false);
    const broken = {
      ...fine,
      stuckSyncs: new Map([[HOTEL, { count: 1, since: new Date("2026-12-18T08:30:00Z") }]]),
      failedEmails: 2,
    };
    expect(await alert(deliveryCheckResults(broken))).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
    const first = send.mock.calls[0]?.[0] as unknown as { subject: string; text: string };
    expect(first.subject).toBe("Vayada: 2 delivery problem(s)");
    expect(first.text).toContain(
      `Tiga (${HOTEL}): 1 price sync(s) waiting over an hour for the Channex worker (oldest since 2026-12-18T08:30Z)`,
    );
    expect(first.text).toContain("Booking emails: 2 failed for good in the last 24 hours");

    now = new Date("2026-12-18T10:15:00Z");
    expect(await alert(deliveryCheckResults(broken))).toBe(false);

    now = new Date("2026-12-18T11:15:00Z");
    expect(await alert(deliveryCheckResults(fine))).toBe(true);
    const second = send.mock.calls[1]?.[0] as unknown as { subject: string; text: string };
    expect(second.subject).toBe("Vayada: 2 delivery problem(s) fixed");
    expect(second.text).toContain(`Tiga (${HOTEL}): no price sync waits over an hour any more.`);
    expect(store.saved).toHaveLength(4);
  });
});

describe("readDeliveryProblems", () => {
  it("reads in one read-only transaction and maps the rows", async () => {
    const since = new Date("2026-12-18T09:00:00Z");
    const query = vi.fn(async (sql: string, _params?: unknown[]) => {
      if (sql.includes("FROM pms.channel_connections connection\n         LEFT JOIN"))
        return {
          rows: [
            { id: HOTEL, name: "Tiga" },
            { id: OTHER, name: null },
          ],
        };
      if (sql.includes("interval '1 hour')\n            OR"))
        return { rows: [{ propertyId: HOTEL, count: 1, since }] };
      if (sql.includes("generate_series(0, 364)"))
        return { rows: [{ propertyId: OTHER, nights: 5 }] };
      if (sql.includes("interval '30 minutes'")) return { rows: [{ count: 0, since: null }] };
      if (sql.includes("dead_lettered")) return { rows: [{ count: 2 }] };
      return { rows: [] };
    });
    const release = vi.fn();
    const pool = { connect: async () => ({ query, release }) } as unknown as Pool;

    const problems = await readDeliveryProblems(pool);

    expect(query.mock.calls[0]?.[0]).toBe("BEGIN READ ONLY");
    expect(query.mock.calls.at(-1)?.[0]).toBe("COMMIT");
    expect(release).toHaveBeenCalled();
    expect(problems.channexHotels).toEqual([HOTEL, OTHER]);
    expect([...problems.names]).toEqual([[HOTEL, "Tiga"]]);
    expect(problems.stuckSyncs.get(HOTEL)).toEqual({ count: 1, since });
    expect(problems.unconfirmedNights.get(OTHER)).toBe(5);
    expect(problems.lateEmails).toEqual({ count: 0, since: undefined });
    expect(problems.failedEmails).toBe(2);
  });

  it("rolls back and releases the connection when a read fails", async () => {
    const query = vi.fn(async (sql: string) => {
      if (sql.includes("platform.jobs"))
        throw new Error("canceling statement due to statement timeout");
      return { rows: [] };
    });
    const release = vi.fn();
    const pool = { connect: async () => ({ query, release }) } as unknown as Pool;

    await expect(readDeliveryProblems(pool)).rejects.toThrow("statement timeout");
    expect(query.mock.calls.at(-1)?.[0]).toBe("ROLLBACK");
    expect(release).toHaveBeenCalled();
  });
});
