import { describe, expect, it, vi } from "vitest";

import { createMonitoringAlertStore } from "./monitoringAlert.js";

describe("createMonitoringAlertStore", () => {
  it("loads the newest email per key and records each email under the check's actions", async () => {
    const query = vi.fn(async (_sql: string, _values?: unknown[]) => ({
      rows: [
        {
          id: "p-1",
          action: "platform.monitoring.pricing_freshness.broken",
          at: new Date("2026-12-18T08:00:00Z"),
        },
      ],
    }));
    const store = createMonitoringAlertStore({ query } as never, {
      check: "pricing_freshness",
      resourceType: "property",
    });
    await expect(store.load()).resolves.toEqual(
      new Map([["p-1", { broken: true, at: Date.parse("2026-12-18T08:00:00Z") }]]),
    );
    expect(query.mock.calls[0]![1]).toEqual([
      "platform.monitoring.pricing_freshness.broken",
      "platform.monitoring.pricing_freshness.fixed",
    ]);
    const at = Date.parse("2026-12-18T09:00:00Z");
    await store.save([{ key: "p-1", name: "Villa Tiga", broken: false, at }]);
    expect(query.mock.calls[1]![1]).toEqual([
      "pricing-freshness:p-1:fixed:2026-12-18T09:00:00.000Z",
      "platform.monitoring.pricing_freshness.fixed",
      new Date(at),
      "property",
      "p-1",
      '{"name":"Villa Tiga"}',
    ]);
  });
});
