import { describe, expect, it, vi } from "vitest";

import {
  RESERVED_TEST_CHANNEX_IDS,
  TEST_HOTEL_IDS,
  createPricingPublicationFreshnessAlert,
  pricingFreshnessResults,
  readChannexOfferSyncProblems,
  summarizePricingPublicationFreshness,
} from "./pricingPublicationFreshness.js";

describe("readChannexOfferSyncProblems", () => {
  it("reads skipped offers and failed price syncs, leaving out our own test hotels (VAY-2694)", async () => {
    // The production test hotel bound to the staging Channex sandbox, the other reserved pair, and
    // the sandbox property itself (migration 0432).
    expect(RESERVED_TEST_CHANNEX_IDS).toEqual([
      "17621565-40b5-4ebc-8727-3a301ac947a2",
      "46906724-72cb-4acf-a2eb-b740a3bdbcf7",
      "65f6b2fc-c783-4963-9d6b-a85f82319769",
      "8f4c1e47-3de1-4150-8bde-ad031a013842",
    ]);
    const rows = [{ propertyId: "h-1", reasons: "invalid_state: x", failed: true }];
    const query = vi.fn(async (_sql: string, _values?: unknown[]) => ({ rows }));
    const release = vi.fn();
    await expect(
      readChannexOfferSyncProblems({ connect: async () => ({ query, release }) } as never),
    ).resolves.toEqual(rows);
    expect(query.mock.calls.map(([sql]) => sql).slice(0, 2)).toEqual([
      "BEGIN READ ONLY",
      "SET LOCAL statement_timeout = '5s'",
    ]);
    expect(query.mock.calls.at(-1)?.[0]).toBe("COMMIT");
    expect(release).toHaveBeenCalledTimes(1);
    const [sql, values] = query.mock.calls[2]!;
    expect(sql).toContain("status.status = 'failed'");
    expect(sql).toContain("status.last_error_code = 'offer_targets_skipped'");
    // A new rate's upload, or a live rate's meals being changed (VAY-2675), is not a problem when that's all.
    const transient = new RegExp(/last_error_message !~\s*'([^']+)'/.exec(sql)![1]!);
    const skipped = (reasons: string) => `2 offer target(s) not delivered: ${reasons}`;
    expect(transient.test(skipped("initial_ari_uploading"))).toBe(true);
    expect(transient.test(skipped("offer_meals_updating"))).toBe(true);
    expect(transient.test(skipped("initial_ari_uploading, offer_meals_updating"))).toBe(true);
    expect(transient.test(skipped("offer_closed_meals_changed, offer_meals_updating"))).toBe(false);
    expect(transient.test(skipped("offer_update_failed_refused"))).toBe(false);
    expect(transient.test(skipped("initial_ari_uploading, provider_rejected"))).toBe(false);
    expect(sql).toContain("NOT (status.property_id::text = ANY($1::text[]))");
    expect(sql).toContain("NOT (coalesce(connection.external_property_id, '') = ANY($1::text[]))");
    expect(values).toEqual([[...TEST_HOTEL_IDS]]);
  });
});

describe("summarizePricingPublicationFreshness", () => {
  it("counts stale and unreadable publications as problems, lock timeouts only as counts", () => {
    expect(
      summarizePricingPublicationFreshness([
        { propertyId: "a", revision: 3, stale: [] },
        { propertyId: "b", revision: 1, stale: ["finance"] },
        { propertyId: "c", error: "lock_timeout" },
        { propertyId: "d", error: "unreadable" },
      ]),
    ).toEqual({
      checked: 4,
      stale: 1,
      unreadable: 1,
      lockTimeouts: 1,
      problems: 2,
      staleProperties: [{ propertyId: "b", revision: 1, stale: ["finance"] }],
      unreadableProperties: [{ propertyId: "d", error: "unreadable" }],
      channexOffers: 0,
      channexOfferProperties: [],
      channexFailed: 0,
      channexFailedProperties: [],
    });
  });

  it("counts a hotel whose offers don't reach Booking.com and Airbnb as published (VAY-2694)", () => {
    const offers = [
      {
        propertyId: "e",
        reasons: "1 offer target(s) not delivered: offer_closed_meals_changed",
        failed: false,
      },
    ];
    const failed = { propertyId: "f", reasons: "invalid_state: unavailable", failed: true };
    expect(summarizePricingPublicationFreshness([], [...offers, failed])).toMatchObject({
      problems: 2,
      channexOffers: 1,
      channexOfferProperties: offers,
      channexFailed: 1,
      channexFailedProperties: [failed],
    });
  });

  it("reports no problems for current or absent publications", () => {
    expect(summarizePricingPublicationFreshness([])).toMatchObject({ checked: 0, problems: 0 });
    expect(
      summarizePricingPublicationFreshness([
        { propertyId: "a", revision: 2, stale: [] },
        { propertyId: "b", error: "lock_timeout" },
      ]),
    ).toMatchObject({ checked: 2, lockTimeouts: 1, problems: 0 });
  });

  it("caps the listed properties so the log line stays small", () => {
    const report = Array.from({ length: 25 }, (_, index) => ({
      propertyId: String(index),
      revision: 1,
      stale: ["room" as const],
    }));
    const summary = summarizePricingPublicationFreshness(report);
    expect(summary).toMatchObject({ stale: 25, problems: 25 });
    expect(summary.staleProperties).toHaveLength(20);
  });
});

describe("pricingFreshnessResults", () => {
  it("gives each checked hotel one entry per kind of problem, fine ones included", () => {
    const results = pricingFreshnessResults(
      [
        { propertyId: "p-1", revision: 4, stale: ["finance", "terms"] },
        { propertyId: "p-2", error: "unreadable" },
        { propertyId: "p-3", revision: 1, stale: [] },
        { propertyId: "p-4", error: "lock_timeout" },
      ],
      [
        {
          propertyId: "p-3",
          reasons: "1 offer target(s) not delivered: offer_closed_meals_changed",
          failed: false,
        },
        { propertyId: "h-9", reasons: "invalid_state: x", failed: true },
      ],
      ["p-3", "h-8"],
      new Map([["p-1", "Villa Tiga"]]),
    );
    expect(results.map(({ key, name, ok, problem }) => ({ key, name, ok, problem }))).toEqual([
      {
        key: "p-1:price_list",
        name: "Villa Tiga",
        ok: false,
        problem: 'published prices need "Save prices" (changed: finance, terms)',
      },
      {
        key: "p-2:price_list",
        name: "p-2",
        ok: false,
        problem: "the published price list can't be read",
      },
      { key: "p-3:price_list", name: "p-3", ok: true, problem: undefined },
      {
        key: "p-3:channex_offers",
        name: "p-3",
        ok: false,
        problem:
          "offers not sold as published on Booking.com and Airbnb: 1 offer target(s) not delivered: offer_closed_meals_changed",
      },
      { key: "p-3:channex_failed", name: "p-3", ok: true, problem: undefined },
      { key: "h-8:channex_offers", name: "h-8", ok: true, problem: undefined },
      { key: "h-8:channex_failed", name: "h-8", ok: true, problem: undefined },
      { key: "h-9:channex_offers", name: "h-9", ok: true, problem: undefined },
      {
        key: "h-9:channex_failed",
        name: "h-9",
        ok: false,
        problem: "price sync to Channex failed for good, not retried by itself: invalid_state: x",
      },
    ]);
  });
});

describe("createPricingPublicationFreshnessAlert", () => {
  const names = new Map([["p-1", "Villa Tiga"]]);
  const stale = pricingFreshnessResults(
    [{ propertyId: "p-1", revision: 4, stale: ["finance"] }],
    [],
    [],
    names,
  );
  const fine = pricingFreshnessResults(
    [{ propertyId: "p-1", revision: 5, stale: [] }],
    [],
    [],
    names,
  );
  const channex = (failed: boolean) =>
    pricingFreshnessResults(
      [],
      failed
        ? [{ propertyId: "h-1", reasons: "invalid_state: x", failed: true }]
        : [
            {
              propertyId: "h-1",
              reasons: "1 offer target(s) not delivered: offer_closed_meals_changed",
              failed: false,
            },
          ],
      ["h-1"],
      new Map(),
    );

  function setup() {
    let now = new Date("2026-12-18T08:00:00.000Z");
    const send = vi.fn(
      async (_input: { to: string; subject: string; text: string; idempotencyKey: string }) => {},
    );
    const store = {
      load: vi.fn(async () => new Map<string, { broken: boolean; at: number }>()),
      save: vi.fn(async () => {}),
    };
    const alert = createPricingPublicationFreshnessAlert({
      to: "ops@example.test",
      delivery: { send },
      store,
      now: () => now,
    });
    return { alert, send, store, advance: (ms: number) => (now = new Date(now.getTime() + ms)) };
  }

  it("emails once when a problem starts, with what to do, and once when it's fixed", async () => {
    const { alert, send, store, advance } = setup();
    await expect(alert(stale)).resolves.toBe(true);
    const first = send.mock.calls[0]![0];
    expect(first).toMatchObject({
      to: "ops@example.test",
      subject: "Vayada: 1 pricing problem(s)",
      idempotencyKey: expect.stringMatching(/^pricing-freshness:[0-9a-f]{32}$/),
    });
    expect(first.text).toContain(
      '- Villa Tiga (p-1): published prices need "Save prices" (changed: finance)',
    );
    expect(first.text).toContain('presses "Save prices"');
    expect(first.text).not.toContain("offer_closed_");
    expect(store.save).toHaveBeenCalledWith([
      {
        key: "p-1:price_list",
        name: "Villa Tiga",
        broken: true,
        at: Date.parse("2026-12-18T08:00:00.000Z"),
      },
    ]);
    for (let hour = 0; hour < 5; hour++) {
      advance(60 * 60 * 1000);
      await expect(alert(stale)).resolves.toBe(false);
    }
    advance(60 * 60 * 1000);
    await expect(alert(fine)).resolves.toBe(true);
    expect(send.mock.calls[1]![0].subject).toBe("Vayada: 1 pricing problem(s) fixed");
    expect(send.mock.calls[1]![0].text).toContain(
      "- Villa Tiga (p-1): the published price list is current again",
    );
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("explains offer reasons, emails a worse problem at the same hotel, and its fix", async () => {
    const { alert, send, advance } = setup();
    await alert(channex(false));
    expect(send.mock.calls[0]![0].text).toContain("offer_closed_...: the rate is closed");
    expect(send.mock.calls[0]![0].text).not.toContain('presses "Save prices"');
    advance(60 * 60 * 1000);
    await expect(alert(channex(true))).resolves.toBe(true);
    expect(send.mock.calls[1]![0].text).toContain(
      "- h-1 (h-1): price sync to Channex failed for good",
    );
    expect(send.mock.calls[1]![0].text).toContain(
      "- h-1 (h-1): offers are sold as published again",
    );
    advance(60 * 60 * 1000);
    await expect(alert(pricingFreshnessResults([], [], ["h-1"], new Map()))).resolves.toBe(true);
    expect(send.mock.calls[2]![0].subject).toBe("Vayada: 1 pricing problem(s) fixed");
  });

  it("sends nothing without problems, and retries a failed send", async () => {
    const { alert, send, advance } = setup();
    await expect(alert(fine)).resolves.toBe(false);
    send.mockRejectedValueOnce(new Error("Booking email provider returned HTTP 500."));
    await expect(alert(stale)).rejects.toThrow("HTTP 500");
    advance(60 * 60 * 1000);
    await expect(alert(stale)).resolves.toBe(true);
  });
});
