import { describe, expect, it, vi } from "vitest";

import {
  RESERVED_TEST_CHANNEX_IDS,
  createPricingPublicationFreshnessAlert,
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
    expect(values).toEqual([[...RESERVED_TEST_CHANNEX_IDS]]);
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

describe("createPricingPublicationFreshnessAlert", () => {
  const stale = summarizePricingPublicationFreshness([
    { propertyId: "p-1", revision: 4, stale: ["finance", "terms"] },
    { propertyId: "p-2", error: "unreadable" },
  ]);

  function setup(start = "2026-10-10T08:00:00.000Z") {
    let now = new Date(start);
    const send = vi.fn<
      (input: {
        to: string;
        subject: string;
        text: string;
        idempotencyKey: string;
      }) => Promise<void>
    >(async () => {});
    const alert = createPricingPublicationFreshnessAlert({
      to: "ops@example.test",
      delivery: { send },
      now: () => now,
    });
    return { alert, send, advance: (ms: number) => (now = new Date(now.getTime() + ms)) };
  }

  it("emails the findings and what to do", async () => {
    const { alert, send } = setup();
    await expect(alert(stale)).resolves.toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "ops@example.test",
        subject: 'Vayada: 2 published price list(s) need "Save prices"',
        idempotencyKey: expect.stringMatching(
          /^pricing-publication-freshness:2026-10-10:[0-9a-f]{32}$/,
        ),
        emailProduct: "platform",
      }),
    );
    const { text } = send.mock.calls[0]![0];
    expect(text).toContain("- p-1: finance, terms");
    expect(text).toContain("Unreadable (property id):\n- p-2");
    expect(text).toContain('presses "Save prices"');
    expect(text).toContain("every save reaches its booking page by itself");
    expect(text).not.toContain("Publish reviewed changes");
  });

  it("sends nothing without problems", async () => {
    const { alert, send } = setup();
    await expect(
      alert(summarizePricingPublicationFreshness([{ propertyId: "a", error: "lock_timeout" }])),
    ).resolves.toBe(false);
    expect(send).not.toHaveBeenCalled();
  });

  it("sends at most once a day while the problem lasts", async () => {
    const { alert, send, advance } = setup();
    await alert(stale);
    advance(23 * 60 * 60 * 1000);
    await expect(alert(stale)).resolves.toBe(false);
    advance(60 * 60 * 1000);
    await expect(alert(stale)).resolves.toBe(true);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("uses the same idempotency key for the same findings on the same day", async () => {
    const first = setup("2026-10-10T01:00:00.000Z");
    const second = setup("2026-10-10T22:00:00.000Z");
    await first.alert(stale);
    await second.alert(stale);
    expect(second.send.mock.calls[0]![0].idempotencyKey).toBe(
      first.send.mock.calls[0]![0].idempotencyKey,
    );
  });

  it("retries on the next run after a failed send", async () => {
    const { alert, send, advance } = setup();
    send.mockRejectedValueOnce(new Error("Booking email provider returned HTTP 500."));
    await expect(alert(stale)).rejects.toThrow("HTTP 500");
    advance(60 * 60 * 1000);
    await expect(alert(stale)).resolves.toBe(true);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("names a closed offer, and speaks up the same day for a hotel the last email didn't name (VAY-2694)", async () => {
    const { alert, send } = setup();
    const closed = (propertyId: string, reason = "offer_closed_meals_changed") => ({
      propertyId,
      reasons: `1 offer target(s) not delivered: ${reason}`,
      failed: false,
    });
    await expect(alert(summarizePricingPublicationFreshness([], [closed("h-1")]))).resolves.toBe(
      true,
    );
    const first = send.mock.calls[0]![0];
    expect(first.subject).toContain("offers not sold as published on Booking.com and Airbnb");
    expect(first.text).toContain(
      "found 1 hotel(s) whose offers don't reach Booking.com and Airbnb",
    );
    expect(first.text).toContain(
      "- h-1: 1 offer target(s) not delivered: offer_closed_meals_changed",
    );
    expect(first.text).not.toContain("Save prices");
    // The same finding waits a day; another hotel doesn't.
    await expect(alert(summarizePricingPublicationFreshness([], [closed("h-1")]))).resolves.toBe(
      false,
    );
    await expect(
      alert(summarizePricingPublicationFreshness([], [closed("h-1"), closed("h-2")])),
    ).resolves.toBe(true);
    expect(send).toHaveBeenCalledTimes(2);
    // The day's emails add up: h-2 alone was named today already, and so was h-1's reason, whatever
    // the count. A new reason at h-1 is news.
    await expect(alert(summarizePricingPublicationFreshness([], [closed("h-2")]))).resolves.toBe(
      false,
    );
    await expect(
      alert(
        summarizePricingPublicationFreshness(
          [],
          [
            {
              ...closed("h-1"),
              reasons: "2 offer target(s) not delivered: offer_closed_meals_changed",
            },
          ],
        ),
      ),
    ).resolves.toBe(false);
    await expect(
      alert(
        summarizePricingPublicationFreshness([], [closed("h-1", "offer_more_guests_not_sold")]),
      ),
    ).resolves.toBe(true);
    expect(send.mock.calls[2]![0].text).toContain(
      "offer_more_guests_not_sold: the rate sells only the guest counts it has.",
    );
    expect(send).toHaveBeenCalledTimes(3);
  });

  it("names a hotel whose price sync failed for good (VAY-2694)", async () => {
    const { alert, send } = setup();
    await expect(
      alert(
        summarizePricingPublicationFreshness(
          [],
          [
            {
              propertyId: "h-9",
              reasons: "invalid_state: Published Channex offer creation is unavailable.",
              failed: true,
            },
          ],
        ),
      ),
    ).resolves.toBe(true);
    const { subject, text } = send.mock.calls[0]![0];
    expect(subject).toBe("Vayada: 1 pricing problem(s), a price sync to Channex failed for good");
    expect(text).toContain("found 1 hotel(s) whose offers don't reach Booking.com and Airbnb");
    expect(text).toContain(
      "Price sync to Channex failed for good (property id: error). It isn't retried by itself:\n- h-9: invalid_state: Published Channex offer creation is unavailable.",
    );
    expect(text).not.toContain("Offers not sold as published");
  });
});
