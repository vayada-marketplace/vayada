import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { createChannexManagementProvider } from "../integrations/channexManagement.js";
import { describe, expect, it, vi } from "vitest";

import {
  channexManagementFailureIsRetryable,
  runPmsChannexManagementWorkerOnce,
  type ChannexManagementJob,
  type ChannexManagementProvider,
  type ChannexManagementWorkerStore,
} from "./pmsChannexManagementWorker.js";

const now = new Date("2026-08-13T10:00:00.000Z");

describe("PMS Channex management worker", () => {
  it("continues a retained published rate creation", async () => {
    const claimed = { ...job(), input: { ...job().input, operationType: "sync_ari" as const } };
    const harness = store(claimed);
    const progress = {
      ok: false as const,
      code: "offer_create_retained" as const,
      attemptId: "saved-rate",
    };
    expect(
      await runPmsChannexManagementWorkerOnce({
        store: harness.port,
        provider: { execute: async () => progress },
        workerId: "worker-1",
        now,
      }),
    ).toMatchObject({ outcome: "continued" });
    expect(harness.continueUpload).toHaveBeenCalledWith(claimed, progress, {
      workerId: "worker-1",
      now,
    });
  });
  it("continues retained uploads even at the retry limit without reporting success or failure", async () => {
    const claimed = {
      ...job(),
      attemptNumber: 5,
      input: { ...job().input, operationType: "sync_ari" as const },
    };
    const harness = store(claimed);
    const progress = {
      ok: false as const,
      code: "initial_upload_retained" as const,
      attemptId: "saved-upload",
    };
    expect(
      await runPmsChannexManagementWorkerOnce({
        store: harness.port,
        provider: { execute: async () => progress },
        workerId: "worker-1",
        now,
      }),
    ).toMatchObject({ outcome: "continued" });
    expect(harness.continueUpload).toHaveBeenCalledWith(claimed, progress, {
      workerId: "worker-1",
      now,
    });
    expect(harness.succeed).not.toHaveBeenCalled();
    expect(harness.fail).not.toHaveBeenCalled();
  });

  it("continues a retained room-availability upload through the same bounded worker path", async () => {
    const claimed = {
      ...job(),
      input: { ...job().input, operationType: "sync_ari" as const },
    };
    const harness = store(claimed);
    const progress = {
      ok: false as const,
      code: "availability_upload_retained" as const,
      attemptId: "saved-availability",
    };
    await expect(
      runPmsChannexManagementWorkerOnce({
        store: harness.port,
        provider: { execute: async () => progress },
        workerId: "worker-1",
        now,
      }),
    ).resolves.toMatchObject({ outcome: "continued" });
    expect(harness.continueUpload).toHaveBeenCalledWith(claimed, progress, {
      workerId: "worker-1",
      now,
    });
    expect(harness.succeed).not.toHaveBeenCalled();
    expect(harness.fail).not.toHaveBeenCalled();
  });

  it("claims provider work and persists success", async () => {
    const harness = store(job());
    const execute = vi.fn<ChannexManagementProvider["execute"]>(async (_job, input) => {
      await input?.onProgress?.();
      return { ok: true as const, providerRequestId: "req-1" };
    });
    const provider = { execute };

    await expect(
      runPmsChannexManagementWorkerOnce({
        store: harness.port,
        provider,
        workerId: "worker-1",
        now,
      }),
    ).resolves.toEqual({ outcome: "succeeded", jobId: "job-1", operationType: "enable" });
    expect(execute).toHaveBeenCalledWith(
      job(),
      expect.objectContaining({ onProgress: expect.any(Function), workerId: "worker-1" }),
    );
    expect(harness.heartbeat).toHaveBeenCalledWith(job(), { workerId: "worker-1" });
    expect(harness.succeed).toHaveBeenCalledWith(
      job(),
      { ok: true, providerRequestId: "req-1" },
      { workerId: "worker-1", now },
    );
  });

  it.each([
    [301, false],
    [302, false],
    [303, false],
    [307, false],
    [308, false],
    [307, true],
  ] as const)(
    "does not follow or retry a property-creation HTTP %s redirect (stalled body: %s)",
    async (status, stalledBody) => {
      const requests: string[] = [];
      const server = createServer((request, response) => {
        requests.push(`${request.method} ${request.url}`);
        response.writeHead(status, {
          location: "/redirect-target",
          ...(stalledBody ? { "content-length": "100" } : {}),
        });
        if (stalledBody) {
          response.flushHeaders();
          response.write("partial");
        } else response.end();
      });
      await new Promise<void>((resolve) => server.listen(0, "localhost", resolve));
      try {
        const harness = store(job());
        harness.fail.mockResolvedValue("dead_lettered");
        const provider = createChannexManagementProvider({
          apiBaseUrl: `http://localhost:${(server.address() as AddressInfo).port}`,
          apiKey: "synthetic-test-key",
          plans: {
            plan: async () => ({
              requests: [{ method: "POST", path: "/api/v1/properties", body: {} }],
            }),
          },
        });
        const result = await runPmsChannexManagementWorkerOnce({
          store: harness.port,
          provider,
          workerId: "worker-1",
          now,
        });
        expect(result.outcome).toBe("dead_lettered");
        expect(harness.fail).toHaveBeenCalledWith(
          job(),
          expect.objectContaining({ code: "provider_rejected", statusCode: status }),
          expect.objectContaining({ retryable: false, retryAt: null }),
        );
        expect(harness.succeed).not.toHaveBeenCalled();
        expect(requests).toEqual(["POST /api/v1/properties"]);
      } finally {
        server.closeAllConnections();
        await new Promise<void>((resolve, reject) =>
          server.close((error) => (error ? reject(error) : resolve())),
        );
      }
    },
  );

  it("uses bounded exponential retry for timeouts, 429s, and 5xx failures", async () => {
    for (const failure of [
      { ok: false as const, code: "timeout" as const, message: "timed out" },
      { ok: false as const, code: "rate_limited" as const, message: "slow down", statusCode: 429 },
      { ok: false as const, code: "provider_rejected" as const, message: "bad", statusCode: 503 },
    ]) {
      const harness = store(job());
      harness.fail.mockResolvedValue("retry_scheduled");
      const result = await runPmsChannexManagementWorkerOnce({
        store: harness.port,
        provider: { execute: vi.fn().mockResolvedValue(failure) },
        workerId: "worker-1",
        now,
      });
      expect(result.outcome).toBe("retry_scheduled");
      expect(harness.fail).toHaveBeenCalledWith(
        job(),
        failure,
        expect.objectContaining({ retryable: true, retryAt: new Date(now.getTime() + 1_000) }),
      );
    }
  });

  // VAY-2108: an unanswered Channex upload settles within 10 s; one later turn releases it.
  it("waits at least the failure's own retry time, never less than the backoff", async () => {
    for (const [attemptNumber, retryAfterMs, wait] of [
      [1, 11_000, 11_000],
      [6, 11_000, 32_000],
    ] as const) {
      const claimed = { ...job(), attemptNumber, maxAttempts: 7 };
      const failure = {
        ok: false as const,
        code: "provider_unavailable" as const,
        message: "Saved Channex uploads still require reconciliation.",
        retryAfterMs,
      };
      const harness = store(claimed);
      harness.fail.mockResolvedValue("retry_scheduled");
      await runPmsChannexManagementWorkerOnce({
        store: harness.port,
        provider: { execute: vi.fn().mockResolvedValue(failure) },
        workerId: "worker-1",
        now,
      });
      expect(harness.fail).toHaveBeenCalledWith(
        claimed,
        failure,
        expect.objectContaining({ retryable: true, retryAt: new Date(now.getTime() + wait) }),
      );
    }
  });

  // VAY-2626: on 2026-12-01 a Channex read failing for about two minutes used up Tiga's five tries
  // (1-8 s apart) and dead-lettered its sync. A failed read now waits about a minute.
  it("rides out a few minutes of failing Channex reads instead of dead-lettering the sync (VAY-2626)", async () => {
    const outageEnds = now.getTime() + 200_000;
    let clock = now.getTime(),
      reads = 0;
    const provider = createChannexManagementProvider({
      apiBaseUrl: "https://staging.channex.io",
      apiKey: "synthetic",
      plans: { plan: async () => ({ requests: [] }) },
      canSyncAri: true,
      fetch: vi.fn<typeof fetch>(async () => {
        reads += 1;
        if (clock >= outageEnds) return Response.json({ data: {} });
        return reads === 2
          ? new Response("slow down", { status: 429, headers: { "retry-after": "120" } })
          : new Response("unavailable", { status: 503 });
      }),
      reconcileClosedUploads: async () => ({
        kind: "pending_uploads_reconciled" as const,
        count: 0,
      }),
      dispatchClosedUpload: async () => ({ kind: "no_closed_upload" as const }),
      // The last send's task is read back before the next night: the read that failed at Tiga.
      reconcileRoomAvailability: (async (
        _lease: unknown,
        get: (path: string, signal: AbortSignal) => Promise<unknown>,
      ) => {
        await get(
          "/api/v1/tasks/6f1c3a5e-2b7d-4c1e-9a3f-0d2e4b6c8a10",
          new AbortController().signal,
        );
        return { kind: "pending_availability_reconciled" as const, count: 1 };
      }) as never,
      prepareRoomAvailability: (async () => ({
        kind: "room_availability_current" as const,
        from: "2026-08-13",
        through: "2026-08-13",
        roomCount: 1,
        dayCount: 1,
      })) as never,
    });
    let claimed: ChannexManagementJob = {
      ...job(),
      input: { ...job().input, operationType: "sync_ari" },
    };
    const outcomes: string[] = [],
      waits: number[] = [],
      statuses: unknown[] = [];
    for (let run = 0; run < claimed.maxAttempts; run += 1) {
      const harness = store(claimed);
      harness.fail.mockImplementation(async (_job, _failure, options) =>
        options.retryAt ? "retry_scheduled" : "dead_lettered",
      );
      const result = await runPmsChannexManagementWorkerOnce({
        store: harness.port,
        provider,
        workerId: "worker-1",
        now: new Date(clock),
      });
      outcomes.push(result.outcome);
      if (result.outcome !== "retry_scheduled") break;
      const [, failure, options] = harness.fail.mock.calls[0]!;
      statuses.push(failure.statusCode);
      waits.push(options.retryAt!.getTime() - clock);
      clock = options.retryAt!.getTime();
      claimed = { ...claimed, attemptNumber: claimed.attemptNumber + 1 };
    }
    expect(outcomes).toEqual([
      "retry_scheduled",
      "retry_scheduled",
      "retry_scheduled",
      "succeeded",
    ]);
    expect(waits).toEqual([60_000, 120_000, 60_000]);
    expect(statuses).toEqual([503, 429, 503]);
  });

  // VAY-2622: a Channex task still running is not a failed try, even on the job's last one.
  it("gives the try back for work still in progress at Channex and retries in a minute", async () => {
    const claimed = { ...job(), attemptNumber: 5, maxAttempts: 5 };
    const failure = {
      ok: false as const,
      code: "provider_unavailable" as const,
      message:
        "Channex availability reconciliation or upload unavailable (channex_task_not_finished).",
      retryAfterMs: 60_000,
      inProgress: true,
    };
    const harness = store(claimed);
    harness.fail.mockResolvedValue("retry_scheduled");
    const result = await runPmsChannexManagementWorkerOnce({
      store: harness.port,
      provider: { execute: vi.fn().mockResolvedValue(failure) },
      workerId: "worker-1",
      now,
    });
    expect(result.outcome).toBe("retry_scheduled");
    expect(harness.fail).toHaveBeenCalledWith(
      claimed,
      failure,
      expect.objectContaining({
        retryable: true,
        retryAt: new Date(now.getTime() + 60_000),
        creditAttempt: true,
      }),
    );
    // Without the marker the last try still dead-letters.
    const spent = store(claimed);
    spent.fail.mockResolvedValue("dead_lettered");
    await runPmsChannexManagementWorkerOnce({
      store: spent.port,
      provider: { execute: vi.fn().mockResolvedValue({ ...failure, inProgress: undefined }) },
      workerId: "worker-1",
      now,
    });
    expect(spent.fail).toHaveBeenCalledWith(
      claimed,
      expect.anything(),
      expect.not.objectContaining({ creditAttempt: true }),
    );
    expect(spent.fail.mock.calls[0]![2]).toMatchObject({ retryAt: null });
  });

  it("dead-letters non-retryable rejection and exhausted transient work", async () => {
    for (const [claimed, failure] of [
      [job(), { ok: false, code: "invalid_state", message: "not connected" }],
      [
        { ...job(), attemptNumber: 5 },
        { ok: false, code: "provider_unavailable", message: "offline" },
      ],
    ] as const) {
      const harness = store(claimed);
      harness.fail.mockResolvedValue("dead_lettered");
      const result = await runPmsChannexManagementWorkerOnce({
        store: harness.port,
        provider: { execute: vi.fn().mockResolvedValue(failure) },
        workerId: "worker-1",
        now,
      });
      expect(harness.fail).toHaveBeenCalledWith(
        claimed,
        failure,
        expect.objectContaining({ retryAt: null }),
      );
      // VAY-2622: the dead-letter log line names the hotel and the real reason.
      expect(result).toMatchObject({
        outcome: "dead_lettered",
        errorCode: failure.code,
        propertyId: "property-1",
        errorMessage: failure.message,
      });
    }
  });

  it("treats thrown transport errors as retryable and reports idle queues", async () => {
    let harness = store(job());
    harness.fail.mockResolvedValue("retry_scheduled");
    await runPmsChannexManagementWorkerOnce({
      store: harness.port,
      provider: { execute: vi.fn().mockRejectedValue(new Error("socket closed")) },
      workerId: "worker-1",
      now,
    });
    expect(harness.fail).toHaveBeenCalledWith(
      job(),
      { ok: false, code: "provider_unavailable", message: "socket closed" },
      expect.objectContaining({ retryable: true }),
    );

    harness = store(null);
    await expect(
      runPmsChannexManagementWorkerOnce({
        store: harness.port,
        provider: { execute: vi.fn() },
        workerId: "worker-1",
        now,
      }),
    ).resolves.toEqual({ outcome: "idle" });
  });

  it("does not retry provider or payload rejections without a 5xx status", () => {
    expect(
      channexManagementFailureIsRetryable({
        ok: false,
        code: "provider_rejected",
        message: "denied",
        statusCode: 422,
      }),
    ).toBe(false);
    expect(
      channexManagementFailureIsRetryable({
        ok: false,
        code: "invalid_payload",
        message: "invalid",
      }),
    ).toBe(false);
  });

  it("schedules retries from provider completion time", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    try {
      const harness = store(job());
      harness.fail.mockResolvedValue("retry_scheduled");
      await runPmsChannexManagementWorkerOnce({
        store: harness.port,
        provider: {
          execute: vi.fn(async () => {
            vi.setSystemTime(new Date(now.getTime() + 30_000));
            return { ok: false, code: "timeout", message: "timed out" } as const;
          }),
        },
        workerId: "worker-1",
      });

      expect(harness.fail).toHaveBeenCalledWith(
        job(),
        expect.objectContaining({ code: "timeout" }),
        expect.objectContaining({
          now: new Date(now.getTime() + 30_000),
          retryAt: new Date(now.getTime() + 31_000),
        }),
      );
    } finally {
      vi.useRealTimers();
    }
  });
});

function job(): ChannexManagementJob {
  return {
    jobId: "job-1",
    propertyId: "property-1",
    correlationId: "correlation-1",
    attemptNumber: 1,
    maxAttempts: 5,
    input: { commandId: "command-1", idempotencyKey: "key-1", operationType: "enable" },
  };
}

function store(claimed: ChannexManagementJob | null) {
  const succeed = vi.fn<ChannexManagementWorkerStore["succeed"]>();
  const fail = vi.fn<ChannexManagementWorkerStore["fail"]>();
  const continueUpload = vi.fn<ChannexManagementWorkerStore["continueUpload"]>();
  const heartbeat = vi.fn<ChannexManagementWorkerStore["heartbeat"]>();
  return {
    succeed,
    fail,
    heartbeat,
    continueUpload,
    port: { claim: vi.fn().mockResolvedValue(claimed), heartbeat, succeed, fail, continueUpload },
  };
}
