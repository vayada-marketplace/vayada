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
const JOB = "33333333-3333-4333-8333-333333333333";
const OTHER_JOB = "44444444-4444-4444-8444-444444444444";
const MESSAGE = "55555555-5555-4555-8555-555555555555";

const fine: DeliveryProblems = {
  channexHotels: [HOTEL, OTHER],
  names: new Map([[HOTEL, "Tiga"]]),
  stuckSyncs: new Map(),
  sends: new Map(),
  skipping: new Set(),
  unconfirmedNights: new Map(),
  drift: new Map(),
  offers: new Map(),
  lateEmails: { count: 0 },
  failedEmails: [],
  feed: new Map(),
  failedJobs: [],
  lateReplies: { count: 0 },
  failedReplies: [],
  selfServe: [],
  unread: {
    sync: false,
    sends: false,
    nights: false,
    late: false,
    drift: false,
    offers: false,
    feed: false,
    jobs: false,
    replies: false,
    selfServe: false,
  },
};

const allUnread = {
  sync: true,
  sends: true,
  nights: true,
  late: true,
  drift: true,
  offers: true,
  feed: true,
  jobs: true,
  replies: true,
  selfServe: true,
};

const memoryStore = (): MonitoringAlertStore & { saved: unknown[] } => {
  const saved: unknown[] = [];
  return {
    saved,
    load: async () => new Map(),
    save: async (entries) => void saved.push(...entries),
  };
};

const keys = (problems: DeliveryProblems) =>
  deliveryCheckResults(problems).map((result) => result.key);

describe("deliveryCheckResults", () => {
  it("lists every served hotel per kind and the late-email entry, fine ones included", () => {
    expect(keys(fine)).toEqual([
      `${HOTEL}:sync_stuck`,
      `${HOTEL}:send_stuck`,
      `${HOTEL}:nights_unconfirmed`,
      `${HOTEL}:offers_closed`,
      `${HOTEL}:offer_create_stuck`,
      `${HOTEL}:drift_more`,
      `${HOTEL}:drift_fewer`,
      `${OTHER}:sync_stuck`,
      `${OTHER}:send_stuck`,
      `${OTHER}:nights_unconfirmed`,
      `${OTHER}:offers_closed`,
      `${OTHER}:offer_create_stuck`,
      `${OTHER}:drift_more`,
      `${OTHER}:drift_fewer`,
      "booking_emails:late",
      "inbox_replies:late",
    ]);
    const results = deliveryCheckResults(fine);
    expect(results.every((result) => result.ok)).toBe(true);
    expect(results[0]?.name).toBe(`Tiga (${HOTEL})`);
    expect(results[7]?.name).toBe(`Hotel (${OTHER})`);
  });

  it("marks each problem on its own entry, and each failed email on its own", () => {
    const since = new Date("2026-12-18T10:00:00Z");
    const results = deliveryCheckResults({
      ...fine,
      stuckSyncs: new Map([[HOTEL, { count: 2, since }]]),
      sends: new Map([[HOTEL, { busy: true, stuck: 1, since }]]),
      unconfirmedNights: new Map([[OTHER, 14]]),
      drift: new Map([[`${OTHER}:more`, { nights: 4, first: "2027-01-02", since }]]),
      offers: new Map([[OTHER, { closed: 2, closedSince: since, stuck: 1, stuckSince: since }]]),
      lateEmails: { count: 3, since },
      failedEmails: [{ id: JOB, type: "booking.final_confirmation", at: since }],
    });
    expect(results.filter((r) => !r.ok).map((r) => [r.key, r.count])).toEqual([
      [`${HOTEL}:sync_stuck`, 2],
      [`${HOTEL}:send_stuck`, 1],
      [`${OTHER}:nights_unconfirmed`, 14],
      [`${OTHER}:offers_closed`, 2],
      [`${OTHER}:offer_create_stuck`, 1],
      [`${OTHER}:drift_more`, 4],
      ["booking_emails:late", 3],
      [`booking_email:${JOB}:failed`, 1],
    ]);
  });

  it("leaves out nights of a hotel with a send under way or skipped offers, and parts it couldn't read", () => {
    const now = new Date();
    const busy = keys({
      ...fine,
      sends: new Map([[HOTEL, { busy: true, stuck: 0, since: null }]]),
      skipping: new Set([OTHER]),
      unconfirmedNights: new Map([[OTHER, 3]]),
    });
    expect(busy).not.toContain(`${HOTEL}:nights_unconfirmed`);
    expect(busy).not.toContain(`${OTHER}:nights_unconfirmed`);
    expect(busy).toContain(`${HOTEL}:send_stuck`);

    const unread = keys({
      ...fine,
      lateEmails: { count: 0, since: now },
      unread: allUnread,
    });
    expect(unread).toEqual([]);
  });

  it("checks the feed of hotels whose pulls run, each failed job and reply once, and every self-serve channel", () => {
    const since = new Date("2026-12-29T08:00:00Z");
    const results = deliveryCheckResults({
      ...fine,
      feed: new Map([
        [HOTEL, { stale: true, lastPulled: since }],
        [OTHER, { stale: false, lastPulled: since }],
      ]),
      failedJobs: [
        { id: JOB, type: "channex.ingest-message", at: since, hotel: null },
        { id: OTHER_JOB, type: "channex.ingest-booking", at: since, hotel: `Tiga (${HOTEL})` },
      ],
      lateReplies: { count: 2, since },
      failedReplies: [
        {
          id: MESSAGE,
          state: "held",
          reason: "ota_replies_disabled",
          at: since,
          hotel: `Tiga (${HOTEL})`,
        },
      ],
      selfServe: [
        {
          propertyId: OTHER,
          hotel: `Hotel (${OTHER})`,
          ota: "booking_com",
          phase: "going_live",
          stuck: true,
          since,
        },
        {
          propertyId: OTHER,
          hotel: `Hotel (${OTHER})`,
          ota: "airbnb",
          phase: "live",
          stuck: false,
          since,
        },
      ],
    });
    expect(results.map((r) => [r.key, r.ok])).toEqual(
      expect.arrayContaining([
        [`${HOTEL}:feed_stale`, false],
        [`${OTHER}:feed_stale`, true],
        [`channex_job:${JOB}:failed`, false],
        [`channex_job:${OTHER_JOB}:failed`, false],
        ["inbox_replies:late", false],
        [`inbox_reply:${MESSAGE}:held`, false],
        [`self_serve:${OTHER}:booking_com`, false],
        [`self_serve:${OTHER}:airbnb`, true],
      ]),
    );
    expect(results.find((r) => r.kind === "jobs_failed")?.name).toBe(
      `No hotel: Channex job channex.ingest-message (job ${JOB})`,
    );
    // A hotel without pulls (not owned by the target yet) has no feed entry.
    expect(
      keys({ ...fine, feed: new Map([[OTHER, { stale: false, lastPulled: null }]]) }),
    ).not.toContain(`${HOTEL}:feed_stale`);
  });
});

describe("createDeliveryCheckAlert", () => {
  it("emails once when a problem starts and once when it's fixed; a failed email once, never fixed", async () => {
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
    const failed = { id: JOB, type: "booking.final_confirmation", at: now };
    const broken = {
      ...fine,
      stuckSyncs: new Map([[HOTEL, { count: 1, since: new Date("2026-12-18T08:30:00Z") }]]),
      failedEmails: [failed],
    };
    expect(await alert(deliveryCheckResults(broken))).toBe(true);
    const first = send.mock.calls[0]?.[0];
    expect(first?.subject).toBe("Vayada: 2 delivery problem(s)");
    expect(first?.text).toContain(
      `Tiga (${HOTEL}): 1 price sync(s) waiting over an hour for the Channex worker (oldest since 2026-12-18T08:30Z)`,
    );
    expect(first?.text).toContain(
      `Booking email booking.final_confirmation (job ${JOB}): failed for good at 2026-12-18T10:00Z`,
    );

    now = new Date("2026-12-18T10:15:00Z");
    expect(await alert(deliveryCheckResults(broken))).toBe(false);

    now = new Date("2026-12-18T11:15:00Z");
    expect(await alert(deliveryCheckResults({ ...fine, failedEmails: [failed] }))).toBe(true);
    const second = send.mock.calls[1]?.[0];
    expect(second?.subject).toBe("Vayada: 1 delivery problem(s) fixed");
    expect(second?.text).toContain(`Tiga (${HOTEL}): no price sync waits over an hour any more.`);
    expect(second?.text).not.toContain("Booking email");

    // The laptop checks' kinds: a failed reply emails once with its state and reason.
    now = new Date("2026-12-18T12:30:00Z");
    const reply = {
      id: MESSAGE,
      state: "failed",
      reason: "retry_exhausted",
      at: now,
      hotel: `Tiga (${HOTEL})`,
    };
    expect(
      await alert(
        deliveryCheckResults({
          ...fine,
          failedEmails: [failed],
          failedReplies: [reply],
          feed: new Map([[HOTEL, { stale: true, lastPulled: null }]]),
        }),
      ),
    ).toBe(true);
    const third = send.mock.calls[2]?.[0];
    expect(third?.subject).toBe("Vayada: 2 delivery problem(s)");
    expect(third?.text).toContain(
      `Tiga (${HOTEL}): Inbox reply (message ${MESSAGE}): failed, retry_exhausted (written 2026-12-18T12:30Z).`,
    );
    expect(third?.text).toContain(
      `Tiga (${HOTEL}): no booking-feed pull from Channex has succeeded for over an hour (last never).`,
    );
    now = new Date("2026-12-18T13:45:00Z");
    expect(
      await alert(
        deliveryCheckResults({
          ...fine,
          failedEmails: [failed],
          failedReplies: [reply],
          feed: new Map([[HOTEL, { stale: false, lastPulled: now }]]),
        }),
      ),
    ).toBe(true);
    expect(send.mock.calls[3]?.[0]?.text).toContain(
      `Tiga (${HOTEL}): booking-feed pulls succeed again.`,
    );
    expect(send.mock.calls[3]?.[0]?.text).not.toContain("Inbox reply");

    // Out of the 24-hour window: nothing more for that email.
    now = new Date("2026-12-19T11:15:00Z");
    expect(await alert(deliveryCheckResults(fine))).toBe(false);
    expect(store.saved).toHaveLength(6);
  });
});

describe("readDeliveryProblems", () => {
  const poolFor = (query: (sql: string) => Promise<{ rows: unknown[] }>) => {
    const release = vi.fn();
    const calls: string[] = [];
    const pool = {
      connect: async () => ({
        query: async (sql: string) => {
          calls.push(sql);
          return query(sql);
        },
        release,
      }),
    } as unknown as Pool;
    return { pool, release, calls };
  };

  it("reads each part in its own read-only transaction and maps the rows", async () => {
    const since = new Date("2026-12-18T09:00:00Z");
    const { pool, release, calls } = poolFor(async (sql) => {
      if (sql.includes("FROM hotel_catalog.properties property"))
        return {
          rows: [
            { id: HOTEL, name: "Tiga" },
            { id: OTHER, name: null },
          ],
        };
      if (sql.includes("GROUP BY property_id"))
        return { rows: [{ propertyId: HOTEL, count: 1, since }] };
      if (sql.includes("UNION ALL"))
        return { rows: [{ propertyId: OTHER, stuck: 0, since: null }] };
      if (sql.includes("offer_targets_skipped")) return { rows: [{ propertyId: OTHER }] };
      if (sql.includes("current_offers"))
        return {
          rows: [{ propertyId: HOTEL, closed: 1, closedSince: since, stuck: 0, stuckSince: null }],
        };
      if (sql.includes("availability_drift"))
        return {
          rows: [{ propertyId: HOTEL, direction: "more", nights: 3, first: "2027-01-02", since }],
        };
      if (sql.includes("generate_series(0, 364)"))
        return { rows: [{ propertyId: HOTEL, nights: 5 }] };
      if (sql.includes("interval '30 minutes'")) return { rows: [{ count: 0, since: null }] };
      if (sql.includes("'pms.channex.webhooks', 'pms.channex.management'"))
        return {
          rows: [
            {
              id: OTHER_JOB,
              type: "channex.ingest-message",
              at: since,
              propertyId: null,
              name: null,
            },
          ],
        };
      if (sql.includes("bool_or"))
        return { rows: [{ propertyId: HOTEL, stale: true, lastPulled: since }] };
      if (sql.includes("delivery_state IN ('queued', 'retrying')"))
        return { rows: [{ count: 1, since }] };
      if (sql.includes("delivery_state IN ('held', 'failed')"))
        return {
          rows: [
            {
              id: MESSAGE,
              state: "held",
              reason: null,
              at: since,
              propertyId: HOTEL,
              name: "Tiga",
            },
          ],
        };
      if (sql.includes("channex_self_serve_channels"))
        return {
          rows: [
            {
              propertyId: OTHER,
              ota: "booking_com",
              phase: "pausing",
              stuck: false,
              since,
              name: null,
            },
          ],
        };
      if (sql.includes("dead_lettered"))
        return { rows: [{ id: JOB, type: "booking.final_confirmation", at: since }] };
      return { rows: [] };
    });

    const problems = await readDeliveryProblems(pool);

    expect(calls.filter((sql) => sql === "BEGIN READ ONLY")).toHaveLength(14);
    expect(calls.filter((sql) => sql === "COMMIT")).toHaveLength(14);
    expect(release).toHaveBeenCalledTimes(14);
    expect(problems.channexHotels).toEqual([HOTEL, OTHER]);
    expect([...problems.names]).toEqual([[HOTEL, "Tiga"]]);
    expect(problems.stuckSyncs.get(HOTEL)).toEqual({ count: 1, since });
    expect(problems.sends.get(OTHER)).toEqual({ busy: true, stuck: 0, since: null });
    expect([...problems.skipping]).toEqual([OTHER]);
    expect(problems.unconfirmedNights.get(HOTEL)).toBe(5);
    expect(problems.lateEmails).toEqual({ count: 0, since: undefined });
    expect(problems.failedEmails).toEqual([
      { id: JOB, type: "booking.final_confirmation", at: since },
    ]);
    expect(problems.drift.get(`${HOTEL}:more`)).toEqual({ nights: 3, first: "2027-01-02", since });
    expect(problems.offers.get(HOTEL)).toEqual({
      closed: 1,
      closedSince: since,
      stuck: 0,
      stuckSince: null,
    });
    expect(problems.feed.get(HOTEL)).toEqual({ stale: true, lastPulled: since });
    expect(problems.failedJobs).toEqual([
      { id: OTHER_JOB, type: "channex.ingest-message", at: since, hotel: null },
    ]);
    expect(problems.lateReplies).toEqual({ count: 1, since });
    expect(problems.failedReplies).toEqual([
      { id: MESSAGE, state: "held", reason: null, at: since, hotel: `Tiga (${HOTEL})` },
    ]);
    expect(problems.selfServe).toEqual([
      {
        propertyId: OTHER,
        hotel: `Hotel (${OTHER})`,
        ota: "booking_com",
        phase: "pausing",
        stuck: false,
        since,
      },
    ]);
    expect(problems.unread).toEqual(fine.unread);
  });

  it("keeps the booking-email reads when the Channex reads fail, and marks those parts unread", async () => {
    const errors: string[] = [];
    const { pool, calls } = poolFor(async (sql) => {
      if (sql.includes("FROM hotel_catalog.properties property"))
        throw new Error("invalid time zone");
      if (sql.includes("interval '30 minutes'")) return { rows: [{ count: 2, since: null }] };
      return { rows: [] };
    });

    const problems = await readDeliveryProblems(pool, (part) => errors.push(part));

    expect(errors).toEqual(["hotels"]);
    expect(calls).toContain("ROLLBACK");
    expect(problems.lateEmails.count).toBe(2);
    expect(problems.unread).toEqual({
      ...allUnread,
      late: false,
      jobs: false,
      replies: false,
      selfServe: false,
    });
    expect(keys(problems)).toEqual(["booking_emails:late", "inbox_replies:late"]);
  });
});
