import { describe, expect, it, vi } from "vitest";

import {
  BOOKING_EMAIL_SEND_TIMEOUT_MS,
  createResendBookingEmailDelivery,
  runBookingEmailDeliveryJobs,
} from "./bookingEmailDelivery.js";

/** A provider that never answers unless the request's own signal aborts it. */
function hangingFetch() {
  const signals: (AbortSignal | null | undefined)[] = [];
  const request = vi.fn(
    (_url: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        signals.push(init?.signal);
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
      }),
  );
  return { request: request as unknown as typeof fetch, signals };
}

describe("booking email delivery", () => {
  it.each([undefined, "booking", "unknown"])(
    "delivers a job with persisted product %s",
    async (emailProduct) => {
      const queries: string[] = [];
      const pool = {
        query: vi.fn(async (text: string) => {
          queries.push(text);
          if (text.includes("RETURNING job.id::text AS id")) {
            return {
              rows: [
                {
                  id: "11111111-1111-4111-8111-111111111111",
                  jobKey: "email.booking:booking-1:v1",
                  attemptsCount: 1,
                  workerId: "worker-1",
                  payload: {
                    ...(emailProduct ? { emailProduct } : {}),
                    to: "guest@example.test",
                    subject: "Booking accepted",
                    text: "Your bank transfer instructions are attached.",
                  },
                },
              ],
            };
          }
          if (text.includes("RETURNING id::text AS id")) return { rows: [{ id: "audit-1" }] };
          return { rows: [] };
        }),
      };
      const send = vi.fn(async () => undefined);

      await expect(
        runBookingEmailDeliveryJobs(
          "postgres://unused",
          { send },
          {
            pool: {
              ...pool,
              connect: async () => ({ query: pool.query, release: vi.fn() }),
            } as never,
            limit: 1,
            workerId: "worker-1",
          },
        ),
      ).resolves.toEqual({ processed: 1, failed: 0 });

      expect(send).toHaveBeenCalledWith({
        ...(emailProduct === "booking" ? { emailProduct } : {}),
        to: "guest@example.test",
        subject: "Booking accepted",
        text: "Your bank transfer instructions are attached.",
        idempotencyKey: "email.booking:booking-1:v1",
      });
      expect(queries.some((sql) => sql.includes("INSERT INTO platform.job_attempts"))).toBe(true);
      expect(queries.some((sql) => sql.includes("status = 'succeeded'"))).toBe(true);
      expect(queries.some((sql) => sql.includes("INSERT INTO platform.product_audit_events"))).toBe(
        true,
      );
    },
  );

  // VAY-2099: a booking request's hotel email links to the booking in the PMS, when the PMS origin
  // is known and the job names a well-formed booking page: with its hotel, or without one for jobs
  // queued before the link named it.
  const bookingPath = "/bookings/3f2b6c1e-0000-4000-8000-000000000001";
  const withHotel = `${bookingPath}?property=93000000-0000-4000-8000-000000000001`;
  it.each([
    ["https://next-pms.vayada.com", withHotel, true],
    ["https://next-pms.vayada.com", bookingPath, true],
    [undefined, withHotel, false],
    ["https://next-pms.vayada.com", "https://elsewhere.example/bookings/x", false],
    ["https://next-pms.vayada.com", `${withHotel}&next=https://elsewhere.example`, false],
    ["https://next-pms.vayada.com", `${bookingPath}?returnTo=//elsewhere.example`, false],
    ["https://next-pms.vayada.com", undefined, false],
  ])("links a request to the PMS (origin %s, path %s)", async (origin, path, linked) => {
    const pool = {
      query: vi.fn(async (text: string) => {
        if (text.includes("RETURNING job.id::text AS id"))
          return {
            rows: [
              {
                id: "33333333-3333-4333-8333-333333333333",
                jobKey: "email.booking-host-review-required:booking-1:v1",
                attemptsCount: 1,
                workerId: "worker-1",
                payload: {
                  emailProduct: "booking",
                  to: "hotel@example.test",
                  subject: "Booking request requires review - VAY-1",
                  text: "A new booking request requires review.",
                  notificationType: "host_review_required",
                  ...(path ? { pmsBookingPath: path } : {}),
                },
              },
            ],
          };
        if (text.includes("FOR SHARE OF booking"))
          return { rows: [{ unverified: false, due: true }] };
        if (text.includes("RETURNING id::text AS id")) return { rows: [{ id: "audit-1" }] };
        return { rows: [] };
      }),
    };
    const send = vi.fn(async () => undefined);
    await expect(
      runBookingEmailDeliveryJobs(
        "postgres://unused",
        { send },
        {
          pool: {
            ...pool,
            connect: async () => ({ query: pool.query, release: vi.fn() }),
          } as never,
          limit: 1,
          workerId: "worker-1",
          ...(origin ? { pmsWebOrigin: origin } : {}),
        },
      ),
    ).resolves.toEqual({ processed: 1, failed: 0 });
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        text: linked
          ? `A new booking request requires review.\n\nOpen the request in your PMS: https://next-pms.vayada.com${path}`
          : "A new booking request requires review.",
      }),
    );
  });

  // VAY-2348: a reminder for a booking that was paid or released meanwhile is not sent and not retried.
  it.each([
    ["before the bank details are read", false, false],
    ["while it is being sent", true, false],
  ])("cancels a payment reminder no longer due %s", async (_when, dueFirst, dueWhenSending) => {
    const queries: string[] = [];
    const pool = {
      query: vi.fn(async (text: string) => {
        queries.push(text);
        if (text.includes("RETURNING job.id::text AS id"))
          return {
            rows: [
              {
                id: "22222222-2222-4222-8222-222222222222",
                jobKey: "email.booking-payment-reminder:booking-1:v1",
                attemptsCount: 1,
                workerId: "worker-1",
                payload: {
                  to: "guest@example.test",
                  subject: "Reminder: your bank transfer is due - B-1",
                  text: "We haven't received your bank transfer yet.",
                  notificationType: "payment_reminder",
                  requiresBankTransferInstructions: true,
                  paymentDeadlineAt: "2026-10-27T13:30:00.000Z",
                },
              },
            ],
          };
        if (text.includes("FOR SHARE OF booking"))
          return { rows: [{ unverified: false, due: dueWhenSending }] };
        if (text.includes("AS due")) return { rows: [{ due: dueFirst }] };
        if (text.includes("RETURNING id::text AS id")) return { rows: [{ id: "audit-1" }] };
        return { rows: [] };
      }),
    };
    const send = vi.fn(async () => undefined);
    const email = vi.fn(async () => "IBAN: DE89370400440532013000");
    await expect(
      runBookingEmailDeliveryJobs(
        "postgres://unused",
        { send },
        {
          pool: {
            ...pool,
            connect: async () => ({ query: pool.query, release: vi.fn() }),
          } as never,
          limit: 1,
          workerId: "worker-1",
          bankTransfers: { email } as never,
        },
      ),
    ).resolves.toEqual({ processed: 1, failed: 0 });
    expect(send).not.toHaveBeenCalled();
    expect(email).toHaveBeenCalledTimes(dueFirst ? 1 : 0);
    expect(queries.some((sql) => sql.includes("SET status = 'canceled'"))).toBe(true);
    expect(queries.some((sql) => sql.includes("'booking.notification.delivery_skipped'"))).toBe(
      true,
    );
    expect(queries.some((sql) => sql.includes("status = 'succeeded'"))).toBe(false);
  });

  // VAY-2707: the bank details are labelled in the language recorded with the job.
  it.each([
    ["de", "Angaben für die Überweisung:", "Kontoinhaber"],
    [undefined, "Bank transfer instructions:", "Account holder"],
  ])("adds the bank details in the guest's language (%s)", async (language, title, holder) => {
    const pool = {
      query: vi.fn(async (text: string) => {
        if (text.includes("RETURNING job.id::text AS id"))
          return {
            rows: [
              {
                id: "33333333-3333-4333-8333-333333333333",
                jobKey: "email.booking-reserved-pending-payment:booking-1:v1",
                attemptsCount: 1,
                workerId: "worker-1",
                payload: {
                  to: "guest@example.test",
                  subject: "S",
                  text: "Body",
                  notificationType: "reserved_pending_payment",
                  requiresBankTransferInstructions: true,
                  ...(language ? { guestLanguage: language } : {}),
                },
              },
            ],
          };
        if (text.includes("FOR SHARE OF booking"))
          return { rows: [{ unverified: false, due: true }] };
        if (text.includes("RETURNING id::text AS id")) return { rows: [{ id: "audit-1" }] };
        return { rows: [{ id: "33333333-3333-4333-8333-333333333333" }] };
      }),
    };
    const send = vi.fn(async () => undefined);
    const email = vi.fn(async () => "DETAILS");
    await runBookingEmailDeliveryJobs(
      "postgres://unused",
      { send },
      {
        pool: { ...pool, connect: async () => ({ query: pool.query, release: vi.fn() }) } as never,
        limit: 1,
        workerId: "worker-1",
        bankTransfers: { email } as never,
      },
    );
    expect(email).toHaveBeenCalledWith(
      expect.objectContaining({ labels: expect.objectContaining({ accountHolder: holder }) }),
    );
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ text: `Body\n\n${title}\nDETAILS` }),
    );
  });

  it("retries or dead-letters provider failures", async () => {
    const queries: string[] = [];
    const queryValues: (readonly unknown[])[] = [];
    const pool = {
      query: vi.fn(async (text: string, values?: readonly unknown[]) => {
        queries.push(text);
        queryValues.push(values ?? []);
        if (text.includes("RETURNING job.id::text AS id")) {
          return {
            rows: [
              {
                id: "11111111-1111-4111-8111-111111111111",
                jobKey: "email.booking:booking-1:v1",
                attemptsCount: 3,
                workerId: "worker-1",
                payload: { to: "guest@example.test", subject: "Booking", text: "Instructions" },
              },
            ],
          };
        }
        if (text.includes("RETURNING id::text AS id")) return { rows: [{ id: "audit-1" }] };
        return { rows: [] };
      }),
    };

    await expect(
      runBookingEmailDeliveryJobs(
        "postgres://unused",
        {
          send: vi.fn(async () =>
            Promise.reject(new Error("provider unavailable for guest@example.test")),
          ),
        },
        {
          pool: {
            ...pool,
            connect: async () => ({ query: pool.query, release: vi.fn() }),
          } as never,
          limit: 1,
          workerId: "worker-1",
        },
      ),
    ).resolves.toEqual({ processed: 0, failed: 1 });

    expect(queries.some((sql) => sql.includes("dead_lettered"))).toBe(true);
    expect(queries.some((sql) => sql.includes("INSERT INTO platform.dead_letter_events"))).toBe(
      true,
    );
    expect(queries.some((sql) => sql.includes("INSERT INTO platform.product_audit_events"))).toBe(
      true,
    );
    expect(queryValues.flat()).toContain("Booking email delivery failed.");
    expect(queryValues.flat()).not.toContain("provider unavailable for guest@example.test");
    const failureUpdate = queries.find((sql) => sql.includes("delivery_failed"));
    expect(failureUpdate).toContain("worker_id = $6");
    expect(failureUpdate).toContain("locked_by = $6");
    expect(
      queries.every(
        (sql) =>
          !/UPDATE booking\.guest_bookings|INSERT INTO booking\.guest_bookings|DELETE FROM booking\.guest_bookings/.test(
            sql,
          ),
      ),
    ).toBe(true);
    expect(queries.every((sql) => !sql.includes("pms-reservation-handoff"))).toBe(true);
  });

  it("records a missing recipient as a retryable audited failure", async () => {
    const queries: string[] = [];
    const pool = {
      query: vi.fn(async (text: string) => {
        queries.push(text);
        if (text.includes("RETURNING job.id::text AS id")) {
          return {
            rows: [
              {
                id: "11111111-1111-4111-8111-111111111111",
                jobKey: "email.booking:booking-1:recipient:host:v1",
                attemptsCount: 1,
                workerId: "worker-1",
                payload: { to: null, subject: "New booking", text: "Booking details" },
              },
            ],
          };
        }
        if (text.includes("RETURNING id::text AS id")) return { rows: [{ id: "audit-1" }] };
        return { rows: [] };
      }),
    };
    const send = vi.fn(async () => undefined);

    await expect(
      runBookingEmailDeliveryJobs(
        "postgres://unused",
        { send },
        {
          pool: {
            ...pool,
            connect: async () => ({ query: pool.query, release: vi.fn() }),
          } as never,
          limit: 1,
          workerId: "worker-1",
        },
      ),
    ).resolves.toEqual({ processed: 0, failed: 1 });

    expect(send).not.toHaveBeenCalled();
    expect(queries.some((sql) => sql.includes("booking.notification.delivery_failed"))).toBe(true);
  });

  it("does not let a stale worker overwrite a reclaimed job", async () => {
    const calls: Array<{ text: string; values?: readonly unknown[] }> = [];
    const pool = {
      query: vi.fn(async (text: string, values?: readonly unknown[]) => {
        calls.push({ text, values });
        if (text.includes("RETURNING job.id::text AS id")) {
          return {
            rows: [
              {
                id: "11111111-1111-4111-8111-111111111111",
                jobKey: "email.booking:booking-1:v1",
                attemptsCount: 2,
                workerId: "worker-old",
                payload: { to: "guest@example.test", subject: "Booking", text: "Details" },
              },
            ],
          };
        }
        return { rows: [] };
      }),
    };

    await expect(
      runBookingEmailDeliveryJobs(
        "postgres://unused",
        { send: vi.fn(async () => undefined) },
        {
          pool: {
            ...pool,
            connect: async () => ({ query: pool.query, release: vi.fn() }),
          } as never,
          limit: 1,
          workerId: "worker-old",
        },
      ),
    ).resolves.toEqual({ processed: 0, failed: 0 });

    expect(calls.some((call) => call.text.includes("status = 'timed_out'"))).toBe(true);
    const finish = calls.find((call) => call.text.includes("delivery_succeeded"));
    expect(finish?.text).toContain("worker_id = $5");
    expect(finish?.text).toContain("locked_by = $5");
    expect(finish?.text).toContain("attempts_count = $2");
    expect(finish?.values?.[4]).toBe("worker-old");
  });

  it.each([undefined, "booking"] as const)(
    "preserves the provider body for product %s",
    async (emailProduct) => {
      const request = vi.fn(async () => new Response("{}", { status: 200 }));
      const delivery = createResendBookingEmailDelivery({
        apiKey: "re_test",
        from: "Vayada <booking@example.test>",
        fetch: request,
      });

      await delivery.send({
        ...(emailProduct ? { emailProduct } : {}),
        to: "guest@example.test",
        subject: "Booking confirmed",
        text: "Your booking is confirmed.",
        idempotencyKey: "booking-email-1",
      });

      expect(request).toHaveBeenCalledWith(
        "https://api.resend.com/emails",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({
            from: "Vayada <booking@example.test>",
            to: ["guest@example.test"],
            subject: "Booking confirmed",
            text: "Your booking is confirmed.",
            ...(emailProduct ? { tags: [{ name: "vayada_product", value: "booking" }] } : {}),
          }),
          headers: expect.objectContaining({
            Authorization: "Bearer re_test",
            "Idempotency-Key": "booking-email-1",
          }),
        }),
      );
    },
  );

  it("gives up on a Resend call that hangs, within the send timeout (VAY-2297)", async () => {
    const { request, signals } = hangingFetch();
    const delivery = createResendBookingEmailDelivery({
      apiKey: "re_test",
      from: "Vayada <booking@example.test>",
      fetch: request,
      timeoutMs: 20,
    });

    await expect(
      delivery.send({
        to: "guest@example.test",
        subject: "Booking confirmed",
        text: "Your booking is confirmed.",
        idempotencyKey: "booking-email-1",
      }),
    ).rejects.toMatchObject({ name: "TimeoutError" });
    expect(signals).toHaveLength(1);
    expect(signals[0]).toBeInstanceOf(AbortSignal);
    expect(signals[0]?.aborted).toBe(true);
  });

  it("caps every production send at 30 s with the request's own signal", async () => {
    const request = vi.fn<typeof fetch>(async () => new Response("{}", { status: 200 }));
    const delivery = createResendBookingEmailDelivery({
      apiKey: "re_test",
      from: "Vayada <booking@example.test>",
      fetch: request,
    });

    await delivery.send({
      to: "guest@example.test",
      subject: "Booking confirmed",
      text: "Your booking is confirmed.",
      idempotencyKey: "booking-email-1",
    });

    expect(BOOKING_EMAIL_SEND_TIMEOUT_MS).toBe(30_000);
    const init = request.mock.calls[0]?.[1];
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(init?.signal?.aborted).toBe(false);
  });

  it("releases the booking row and retries the job when the send hangs (VAY-2297)", async () => {
    const queries: string[] = [];
    const pool = {
      query: vi.fn(async (text: string) => {
        queries.push(text);
        if (text.includes("RETURNING job.id::text AS id")) {
          return {
            rows: [
              {
                id: "11111111-1111-4111-8111-111111111111",
                jobKey: "email.booking:booking-1:v1",
                attemptsCount: 1,
                workerId: "worker-1",
                payload: { to: "guest@example.test", subject: "Booking", text: "Instructions" },
              },
            ],
          };
        }
        if (text.includes("FOR SHARE OF booking"))
          return { rows: [{ unverified: false, due: true }] };
        if (text.includes("RETURNING id::text AS id")) return { rows: [{ id: "audit-1" }] };
        return { rows: [] };
      }),
    };
    const release = vi.fn();
    const { request } = hangingFetch();
    const delivery = createResendBookingEmailDelivery({
      apiKey: "re_test",
      from: "Vayada <booking@example.test>",
      fetch: request,
      timeoutMs: 20,
    });

    await expect(
      runBookingEmailDeliveryJobs("postgres://unused", delivery, {
        pool: { ...pool, connect: async () => ({ query: pool.query, release }) } as never,
        limit: 1,
        workerId: "worker-1",
      }),
    ).resolves.toEqual({ processed: 0, failed: 1 });

    const begin = queries.indexOf("BEGIN");
    expect(begin).toBeGreaterThanOrEqual(0);
    expect(queries.indexOf("ROLLBACK")).toBeGreaterThan(begin);
    expect(queries).not.toContain("COMMIT");
    expect(release).toHaveBeenCalledTimes(1);
    expect(queries.some((sql) => sql.includes("delivery_failed"))).toBe(true);
    expect(queries.some((sql) => sql.includes("delivery_succeeded"))).toBe(false);
  });
});
