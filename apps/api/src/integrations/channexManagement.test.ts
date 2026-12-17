import { coversAlertScope } from "./channexManagementPlans.js";
import { describe, expect, it, vi } from "vitest";

import type { ChannexManagementJob } from "../jobs/pmsChannexManagementWorker.js";
import { ChannexMealSyncError } from "./channexMealSync.js";
import {
  CHANNEX_READ_RETRY_MS,
  CHANNEX_TASK_PENDING_LIMIT_MS,
  CHANNEX_TASK_PENDING_RETRY_MS,
  ChannexAriMappingMissingError,
  channexRateLimitWaitMs,
  channexRequests,
  createChannexManagementProvider,
} from "./channexManagement.js";
import {
  ChannexAriTaskPendingError,
  ChannexReadUnavailableError,
  channexRetryAfterMs,
} from "./channexAriTaskReadback.js";

describe("Channex management provider", () => {
  it("sends one retained published rate creation before the ordinary ARI plan", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(201, { data: {} }));
    const unused = async (): Promise<never> => {
      throw new Error("ARI must wait for creation");
    };
    const provider = createChannexManagementProvider({
      apiBaseUrl: "https://staging.channex.io",
      apiKey: "test",
      fetch: fetcher,
      plans: {
        plan: async () => {
          throw new Error("ARI plan must wait for rate creation");
        },
      },
      reconcileClosedUploads: unused,
      dispatchClosedUpload: unused,
      reconcileRoomAvailability: unused,
      prepareRoomAvailability: unused,
      advancePublishedOffers: async (_lease, ports) => {
        await ports.create(
          { method: "POST", path: "/api/v1/rate_plans", body: { rate_plan: {} } },
          new AbortController().signal,
        );
        return { kind: "retained", attemptId: "saved-rate" };
      },
    });
    expect(await provider.execute(job("sync_ari"), { workerId: "worker" })).toEqual({
      ok: false,
      code: "offer_create_retained",
      attemptId: "saved-rate",
    });
    expect(fetcher).toHaveBeenCalledWith(
      new URL("/api/v1/rate_plans", "https://staging.channex.io"),
      expect.objectContaining({ method: "POST" }),
    );
  });
  it("lets the rate step change one rate's meals and nothing else (VAY-2675)", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(200, { data: {} }));
    const unused = async (): Promise<never> => {
      throw new Error("ARI must wait for the rate step");
    };
    const rate = "/api/v1/rate_plans/0c1f4a52-6f0e-4d6b-9a37-3d2a8f1e5b70";
    const tried: string[] = [];
    const provider = createChannexManagementProvider({
      apiBaseUrl: "https://staging.channex.io",
      apiKey: "test",
      fetch: fetcher,
      plans: { plan: unused },
      reconcileClosedUploads: unused,
      dispatchClosedUpload: unused,
      reconcileRoomAvailability: unused,
      prepareRoomAvailability: unused,
      advancePublishedOffers: async (_lease, ports) => {
        const signal = new AbortController().signal;
        for (const [path, body] of [
          [rate, { rate_plan: { meal_type: "breakfast", currency: "EUR" } }],
          [rate, { rate_plan: { options: [] } }],
          [rate, { rate_plan: { meal_type: "breakfast" }, room_type: { title: "x" } }],
          [rate, { rate_plan: { meal_type: 1 } }],
          [rate, { rate_plan: { meal_type: "Breakfast & more" } }],
          ["/api/v1/rate_plans/not-a-rate", { rate_plan: { meal_type: "breakfast" } }],
          ["/api/v1/room_types/0c1f4a52-6f0e-4d6b-9a37-3d2a8f1e5b70", { rate_plan: {} }],
        ] as const)
          await ports.update!({ method: "PUT", path, body }, signal).then(
            () => tried.push(`sent ${path}`),
            (error: Error) => tried.push(error.message),
          );
        await ports.update!(
          { method: "PUT", path: rate, body: { rate_plan: { meal_type: "breakfast" } } },
          signal,
        );
        return { kind: "retained", attemptId: "meals" };
      },
    });
    await provider.execute(job("sync_ari"), { workerId: "worker" });
    expect(tried).toEqual(Array(7).fill("Invalid Channex rate update scope."));
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledWith(
      new URL(rate, "https://staging.channex.io"),
      expect.objectContaining({
        method: "PUT",
        body: JSON.stringify({ rate_plan: { meal_type: "breakfast" } }),
      }),
    );
  });
  it("retries a turn whose meals step waited on its lease or a busy delivery (VAY-2675)", async () => {
    const unused = async (): Promise<never> => {
      throw new Error("ARI must wait for the rate step");
    };
    const waiting = (reason: string) =>
      createChannexManagementProvider({
        apiBaseUrl: "https://staging.channex.io",
        apiKey: "test",
        fetch: vi.fn<typeof fetch>(),
        plans: { plan: unused },
        reconcileClosedUploads: unused,
        dispatchClosedUpload: unused,
        reconcileRoomAvailability: unused,
        prepareRoomAvailability: unused,
        advancePublishedOffers: async () => ({ kind: "unavailable", reason }),
      }).execute(job("sync_ari"), { workerId: "worker" });
    for (const reason of ["lease_unavailable", "delivery_contention", "meals_update_unavailable"])
      expect(await waiting(reason)).toMatchObject({ ok: false, code: "provider_unavailable" });
    // A meals change still open comes back in a minute, without using up a try.
    expect(await waiting("meals_update_pending")).toMatchObject({
      ok: false,
      code: "provider_unavailable",
      retryAfterMs: 60_000,
      inProgress: true,
    });
    expect(await waiting("connection_unavailable")).toMatchObject({
      ok: false,
      code: "invalid_state",
    });
  });
  it("retries when a removed or changed new rate waits for its uploads to settle (VAY-2699)", async () => {
    const unused = async (): Promise<never> => {
      throw new Error("ARI must wait for the rate step");
    };
    expect(
      await createChannexManagementProvider({
        apiBaseUrl: "https://staging.channex.io",
        apiKey: "test",
        fetch: vi.fn<typeof fetch>(),
        plans: { plan: unused },
        reconcileClosedUploads: unused,
        dispatchClosedUpload: unused,
        reconcileRoomAvailability: unused,
        prepareRoomAvailability: unused,
        advancePublishedOffers: async () => ({
          kind: "unavailable",
          reason: "ari_send_settling",
          retryAfterMs: 12_000,
        }),
      }).execute(job("sync_ari"), { workerId: "worker" }),
    ).toMatchObject({
      ok: false,
      code: "provider_unavailable",
      retryAfterMs: 12_000,
      inProgress: true,
    });
  });
  it("keeps the database's cause when rate creation throws (VAY-2656)", async () => {
    const unused = async (): Promise<never> => {
      throw new Error("ARI must wait for creation");
    };
    const failing = (code: string) =>
      failingWith(
        Object.assign(new Error("permission denied for table bank_transfer_destinations"), {
          code,
        }),
      );
    const failingWith = (error: Error) =>
      createChannexManagementProvider({
        apiBaseUrl: "https://staging.channex.io",
        apiKey: "test",
        fetch: vi.fn<typeof fetch>(),
        plans: { plan: unused },
        reconcileClosedUploads: unused,
        dispatchClosedUpload: unused,
        reconcileRoomAvailability: unused,
        prepareRoomAvailability: unused,
        advancePublishedOffers: async () => {
          throw error;
        },
      });
    // A refused privilege never passes on a retry: the job fails at once, naming the SQLSTATE.
    expect(await failing("42501").execute(job("sync_ari"), { workerId: "worker" })).toEqual({
      ok: false,
      code: "invalid_state",
      message:
        "Channex offer creation refused (SQLSTATE 42501): permission denied for table bank_transfer_destinations",
    });
    // A serialization failure may pass on the next try.
    expect(await failing("40001").execute(job("sync_ari"), { workerId: "worker" })).toEqual({
      ok: false,
      code: "provider_unavailable",
      message: "Channex offer creation unavailable (SQLSTATE 40001).",
    });
    // VAY-2656: our own check of Channex's answer, and a failed read, name themselves.
    const stopped = (error: Error) =>
      failingWith(error).execute(job("sync_ari"), { workerId: "worker" });
    expect(await stopped(new ChannexMealSyncError("Channex room mismatch"))).toEqual({
      ok: false,
      code: "provider_unavailable",
      message: "Channex offer creation unavailable: Channex room mismatch.",
    });
    expect(await stopped(new ChannexReadUnavailableError("http_status", 503))).toMatchObject({
      message: expect.stringMatching(/^Channex offer creation unavailable: .*503/),
    });
    // Any other error's text may quote values: it stays out.
    expect(await stopped(new Error("guest Jane"))).toMatchObject({
      message: "Channex offer creation unavailable.",
    });
    // A broken socket's code is five letters too, but it is no SQLSTATE.
    expect(await failing("EPIPE").execute(job("sync_ari"), { workerId: "worker" })).toEqual({
      ok: false,
      code: "provider_unavailable",
      message: "Channex offer creation unavailable.",
    });
  });
  it("refuses rate creation without the complete ARI continuation bundle", async () => {
    const advance = vi.fn(async () => ({ kind: "offer_creates_current" as const }));
    const provider = createChannexManagementProvider({
      apiBaseUrl: "https://staging.channex.io",
      apiKey: "test",
      plans: { plan: async () => ({ requests: [] }) },
      advancePublishedOffers: advance,
    });
    expect(await provider.execute(job("sync_ari"), { workerId: "worker" })).toMatchObject({
      ok: false,
      code: "invalid_state",
    });
    expect(advance).not.toHaveBeenCalled();
  });
  it("continues a saved published offer only from its retained creation receipt", async () => {
    const bootstrap = vi.fn().mockResolvedValue({
      kind: "creation_retained" as const,
      attemptId: "attempt-1",
    });
    const provider = createChannexManagementProvider({
      apiBaseUrl: "https://staging.channex.io",
      apiKey: "synthetic",
      plans: { plan: async () => ({ requests: [] }) },
      bootstrapPublishedOffer: bootstrap,
      canSyncAri: true,
      reconcileClosedUploads: vi.fn(),
      dispatchClosedUpload: vi.fn(),
      reconcileRoomAvailability: vi.fn(),
      prepareRoomAvailability: vi.fn(),
      activatePublishedOffers: vi.fn(),
    });
    const saved = {
      ...job("provision"),
      input: {
        ...job("provision").input,
        publishedOffer: {
          roomTypeId: "room-1",
          offerId: "breakfast",
          publicationRevision: 1,
          primaryOccupancy: 2,
        },
      },
    };
    await expect(provider.execute(saved, { workerId: "worker" })).resolves.toEqual({
      ok: false,
      code: "offer_creation_retained",
      attemptId: "attempt-1",
    });
    expect(bootstrap).toHaveBeenCalledWith(
      saved,
      "worker",
      expect.objectContaining({ get: expect.any(Function), create: expect.any(Function) }),
    );
  });

  it("does not create a published rate without the complete delivery bundle", async () => {
    const bootstrap = vi.fn();
    const plan = vi.fn();
    const provider = createChannexManagementProvider({
      apiBaseUrl: "https://staging.channex.io",
      apiKey: "synthetic",
      plans: { plan },
      bootstrapPublishedOffer: bootstrap,
      canSyncAri: true,
    });
    const saved = {
      ...job("provision"),
      input: {
        ...job("provision").input,
        publishedOffer: {
          roomTypeId: "room-1",
          offerId: "breakfast",
          publicationRevision: 1,
          primaryOccupancy: 2,
        },
      },
    };
    await expect(provider.execute(saved, { workerId: "worker" })).resolves.toMatchObject({
      ok: false,
      code: "invalid_state",
    });
    expect(bootstrap).not.toHaveBeenCalled();
    expect(plan).not.toHaveBeenCalled();
  });

  it.each([
    [new ChannexAriMappingMissingError(), "mapping_missing"],
    [new Error("Missing property binding"), "invalid_state"],
  ])("classifies planning failures inside the property lock", async (error, code) => {
    let locked = false;
    const fetcher = vi.fn<typeof fetch>();
    const provider = createChannexManagementProvider({
      apiBaseUrl: "https://staging.channex.io",
      apiKey: "test",
      fetch: fetcher,
      plans: {
        plan: async () => {
          throw new Error("Unlocked plan must not run");
        },
        withPropertyLock: async (_job, work) => {
          locked = true;
          try {
            return await work(async () => {
              expect(locked).toBe(true);
              throw error;
            });
          } finally {
            locked = false;
          }
        },
      },
    });
    expect(await provider.execute(job("sync_ari"))).toMatchObject({ ok: false, code });
    expect(locked).toBe(false);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("executes a prepared action with provider authentication", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(204));
    const onProgress = vi.fn();
    const provider = createChannexManagementProvider({
      apiBaseUrl: "https://staging.channex.io",
      apiKey: "secret",
      plans: { plan: async () => ({ requests: [channexRequests.availability([])] }) },
      fetch: fetcher,
    });

    await expect(provider.execute(job("sync_ari"), { onProgress })).resolves.toMatchObject({
      ok: true,
    });
    expect(onProgress).toHaveBeenCalledOnce();
    expect(fetcher).toHaveBeenCalledWith(
      "https://staging.channex.io/api/v1/availability",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({
          "user-api-key": "secret",
        }),
      }),
    );
  });

  it.each([
    [429, "rate_limited"],
    [503, "provider_unavailable"],
    [422, "invalid_payload"],
    [403, "provider_rejected"],
  ] as const)("classifies HTTP %s as %s", async (status, code) => {
    const provider = createChannexManagementProvider({
      apiBaseUrl: "https://staging.channex.io",
      apiKey: "secret",
      plans: { plan: async () => ({ requests: [channexRequests.availability([])] }) },
      fetch: vi
        .fn<typeof fetch>()
        .mockResolvedValue(response(status, { errors: { detail: "no" } })),
    });
    await expect(provider.execute(job("sync_ari"))).resolves.toMatchObject({
      ok: false,
      code,
      statusCode: status,
    });
  });

  it("reports a partially rejected ARI response even with HTTP success", async () => {
    const provider = createChannexManagementProvider({
      apiBaseUrl: "https://staging.channex.io",
      apiKey: "test",
      plans: { plan: async () => ({ requests: [channexRequests.restrictions([])] }) },
      fetch: vi
        .fn<typeof fetch>()
        .mockResolvedValue(
          response(200, { data: [], warnings: [{ warning: { max_stay: ["invalid"] } }] }),
        ),
    });
    expect(await provider.execute(job("sync_ari"))).toMatchObject({
      ok: false,
      code: "provider_rejected",
    });
  });

  it("hands pulled booking revisions to the existing intake owner", async () => {
    const handoff = vi.fn();
    const provider = createChannexManagementProvider({
      apiBaseUrl: "https://staging.channex.io",
      apiKey: "secret",
      plans: {
        plan: async () => ({
          requests: [channexRequests.bookingRevisionFeed("external-1")],
          bookingRevisionHandoff: handoff,
        }),
      },
      fetch: vi
        .fn<typeof fetch>()
        .mockResolvedValue(response(200, { data: [{ id: "revision-1" }] })),
    });
    await provider.execute(job("sync_bookings"));
    expect(handoff).toHaveBeenCalledWith([{ id: "revision-1" }]);
  });

  it("captures provider IDs while provisioning rooms before their rates", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(response(200, { data: { id: "external-room" } }))
      .mockResolvedValueOnce(response(200, { data: { id: "external-rate" } }));
    const provider = createChannexManagementProvider({
      apiBaseUrl: "https://staging.channex.io",
      apiKey: "secret",
      plans: {
        plan: async () => ({
          externalPropertyId: "external-property",
          requests: [
            channexRequests.createRoomType({
              roomTypeId: "room-1",
              roomTypeName: "Deluxe",
              roomType: { property_id: "external-property", title: "Deluxe" },
            }),
            channexRequests.createRatePlan({
              roomTypeId: "room-1",
              ratePlanId: "rate-1",
              ratePlanName: "Flexible",
              channel: "direct",
              sellMode: "per_room",
              markupPercent: 0,
              ratePlan: { property_id: "external-property", title: "Flexible" },
            }),
          ],
        }),
      },
      fetch: fetcher,
    });

    await expect(provider.execute(job("provision"))).resolves.toMatchObject({
      ok: true,
      roomTypeMappings: [{ roomTypeId: "room-1", externalRoomTypeId: "external-room" }],
      ratePlanMappings: [
        {
          ratePlanId: "rate-1",
          externalRoomTypeId: "external-room",
          externalRatePlanId: "external-rate",
        },
      ],
    });
    expect(JSON.parse(String(fetcher.mock.calls[1]?.[1]?.body))).toMatchObject({
      rate_plan: { room_type_id: "external-room" },
    });
  });

  it("captures a new rate for an already-mapped target room", async () => {
    const provider = createChannexManagementProvider({
      apiBaseUrl: "https://staging.channex.io",
      apiKey: "secret",
      plans: {
        plan: async () => ({
          requests: [
            channexRequests.createRatePlan({
              roomTypeId: "room-1",
              ratePlanId: "rate-1",
              ratePlanName: "Flexible",
              channel: "airbnb",
              sellMode: "per_room",
              markupPercent: 10,
              externalRoomTypeId: "external-room",
              ratePlan: { property_id: "external-property", title: "Flexible - Airbnb" },
            }),
          ],
        }),
      },
      fetch: vi
        .fn<typeof fetch>()
        .mockResolvedValue(response(200, { data: { id: "external-rate" } })),
    });
    await expect(provider.execute(job("provision"))).resolves.toMatchObject({
      ok: true,
      ratePlanMappings: [
        {
          externalRoomTypeId: "external-room",
          externalRatePlanId: "external-rate",
        },
      ],
    });
  });

  it("normalizes connected channels for the target read model", async () => {
    const provider = createChannexManagementProvider({
      apiBaseUrl: "https://staging.channex.io",
      apiKey: "secret",
      plans: {
        plan: async () => ({
          requests: [channexRequests.listChannels("external-property")],
        }),
      },
      fetch: vi.fn<typeof fetch>().mockResolvedValue(
        response(200, {
          data: [
            {
              id: "channel-1",
              attributes: { application: "BookingCom", title: "Booking.com", is_active: true },
            },
          ],
        }),
      ),
    });
    await expect(provider.execute(job("provision"))).resolves.toMatchObject({
      ok: true,
      channels: [
        { key: "booking_com", application: "BookingCom", title: "Booking.com", isActive: true },
      ],
    });
  });

  it.each([
    [
      { booking_amount_settings: "Payout Amount", cohost_payout_calculations: true },
      "Payout Amount",
      true,
    ],
    [
      { booking_amount_settings: "Total Paid Amount", cohost_payout_calculations: false },
      "Total Paid Amount",
      false,
    ],
    [{}, null, null],
    [{ booking_amount_settings: "unknown", cohost_payout_calculations: "false" }, null, null],
    [null, null, null],
  ])(
    "retains only explicit Airbnb financial settings (%j)",
    async (settings, bookingAmountMode, deductCoHostPayout) => {
      const id = "82000000-0000-4000-8000-000000000001";
      const provider = createChannexManagementProvider({
        apiBaseUrl: "https://staging.channex.io",
        apiKey: "secret",
        plans: {
          plan: async () => ({ requests: [channexRequests.listChannels("external-property")] }),
        },
        fetch: vi.fn<typeof fetch>().mockResolvedValue(
          response(200, {
            data: [
              {
                id,
                attributes: {
                  channel: "Airbnb",
                  application: "obsolete",
                  title: "Airbnb",
                  is_active: true,
                  settings: settings && { ...settings, access_token: "PRIVATE PROVIDER TOKEN" },
                },
              },
            ],
          }),
        ),
      });
      const result = await provider.execute(job("provision"));
      expect(result).toMatchObject({
        ok: true,
        channels: [
          {
            key: "airbnb",
            application: "Airbnb",
            airbnbAmountSettings: { channelId: id, bookingAmountMode, deductCoHostPayout },
          },
        ],
      });
      expect(JSON.stringify(result)).not.toContain("PRIVATE PROVIDER TOKEN");
    },
  );

  it("reconciles provider state and checkpoints it before skipping duplicate creates", async () => {
    const checkpoint = vi.fn();
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        response(200, { data: [{ id: "external-property", attributes: { title: "Hotel" } }] }),
      );
    const provider = createChannexManagementProvider({
      apiBaseUrl: "https://staging.channex.io",
      apiKey: "secret",
      plans: {
        plan: async () => ({
          requests: [
            channexRequests.findProperty("Hotel"),
            channexRequests.createProperty({ title: "Hotel" }),
          ],
          checkpoint,
        }),
      },
      fetch: fetcher,
    });

    await expect(provider.execute(job("enable"))).resolves.toMatchObject({
      ok: true,
      externalPropertyId: "external-property",
      connectionStatus: "connected",
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(checkpoint).toHaveBeenCalledWith(
      expect.objectContaining({ externalPropertyId: "external-property" }),
    );
  });

  it("checks messaging installation before applying the per-property add-on", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      response(200, {
        data: [{ id: "app-1", attributes: { application_code: "channex_messages" } }],
      }),
    );
    const provider = createChannexManagementProvider({
      apiBaseUrl: "https://staging.channex.io",
      apiKey: "secret",
      plans: {
        plan: async () => ({
          requests: [
            channexRequests.listInstalledApplications("property-1"),
            channexRequests.installMessaging("property-1"),
          ],
        }),
      },
      fetch: fetcher,
    });
    await expect(provider.execute(job("install_messaging"))).resolves.toMatchObject({
      ok: true,
      messagingAppInstalled: true,
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("does not send a request when target planning fails", async () => {
    const fetcher = vi.fn<typeof fetch>();
    const provider = createChannexManagementProvider({
      apiBaseUrl: "https://staging.channex.io",
      apiKey: "secret",
      plans: {
        plan: async () => {
          throw new Error("missing mapping");
        },
      },
      fetch: fetcher,
    });
    await expect(provider.execute(job("provision"))).resolves.toMatchObject({
      ok: false,
      code: "invalid_state",
      message: "missing mapping",
    });
    expect(fetcher).not.toHaveBeenCalled();
  });
});

function job(operationType: ChannexManagementJob["input"]["operationType"]): ChannexManagementJob {
  return {
    jobId: "job-1",
    propertyId: "property-1",
    correlationId: null,
    attemptNumber: 1,
    maxAttempts: 5,
    input: { commandId: "command-1", idempotencyKey: "key-1", operationType },
  };
}

function response(status: number, body?: unknown): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "x-request-id": "request-1" },
  });
}

describe("alert recovery provider evidence", () => {
  it.each(["warning", "mismatch", "verified"])(
    "requires warning-free acceptance and readback: %s",
    async (outcome) => {
      const fetcher = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(
          Response.json({ meta: { warnings: outcome === "warning" ? ["rejected"] : [] } }),
        )
        .mockResolvedValueOnce(
          Response.json({ data: { room: { "2026-09-10": outcome === "mismatch" ? 1 : 3 } } }),
        );
      const provider = createChannexManagementProvider({
        apiBaseUrl: "https://staging.channex.io",
        apiKey: "synthetic",
        fetch: fetcher,
        plans: {
          plan: async () => ({
            verifyRecovery: true,
            requests: [
              channexRequests.availability([
                {
                  property_id: "property",
                  room_type_id: "room",
                  date_from: "2026-09-10",
                  date_to: "2026-09-10",
                  availability: 3,
                },
              ]),
            ],
          }),
        },
      });
      expect(await provider.execute(job("sync_ari"))).toMatchObject(
        outcome === "verified"
          ? { ok: true, alertRecoveryVerified: true }
          : { ok: false, code: outcome === "warning" ? "invalid_payload" : "provider_unavailable" },
      );
    },
  );
  it.each([false, true])(
    "requires provider-confirmed reconnection before sync (%s)",
    async (active) => {
      const handoff = vi.fn();
      const fetcher = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(
          Response.json({ data: { id: "channel", properties: ["property"], is_active: active } }),
        )
        .mockResolvedValueOnce(Response.json({ data: [] }));
      const provider = createChannexManagementProvider({
        apiBaseUrl: "https://staging.channex.io",
        apiKey: "synthetic",
        fetch: fetcher,
        plans: {
          plan: async () => ({
            verifyRecovery: true,
            recoveryChannelId: "channel",
            externalPropertyId: "property",
            requests: [channexRequests.bookingRevisionFeed("property")],
            bookingRevisionHandoff: handoff,
          }),
        },
      });
      expect(await provider.execute(job("sync_bookings"))).toMatchObject(
        active ? { ok: true, alertRecoveryVerified: true } : { ok: false, code: "invalid_state" },
      );
      expect(handoff).toHaveBeenCalledTimes(active ? 1 : 0);
    },
  );
  it("does not verify a booking feed handoff with unfinished ingestion", async () => {
    const provider = createChannexManagementProvider({
      apiBaseUrl: "https://staging.channex.io",
      apiKey: "synthetic",
      fetch: vi.fn<typeof fetch>().mockResolvedValue(Response.json({ data: [{ id: "revision" }] })),
      plans: {
        plan: async () => ({
          verifyRecovery: true,
          requests: [channexRequests.bookingRevisionFeed("property")],
          bookingRevisionHandoff: async () => {
            throw new Error("Revision processing pending");
          },
        }),
      },
    });
    expect(await provider.execute(job("sync_bookings"))).toMatchObject({
      ok: false,
      code: "provider_unavailable",
    });
  });
});

it("refuses to verify empty successful responses or incident scope outside submitted dates", async () => {
  const plan = {
    verifyRecovery: true,
    requests: [
      channexRequests.availability([
        {
          property_id: "property",
          room_type_id: "room",
          date_from: "2026-09-10",
          date_to: "2026-09-10",
          availability: 3,
        },
      ]),
    ],
  };
  const provider = createChannexManagementProvider({
    apiBaseUrl: "https://staging.channex.io",
    apiKey: "synthetic",
    fetch: vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 204 })),
    plans: { plan: async () => plan },
  });
  expect(await provider.execute(job("sync_ari"))).toMatchObject({
    ok: false,
    code: "provider_unavailable",
  });
  expect(
    coversAlertScope(plan, { roomTypeId: "room", dateFrom: "2026-09-10", dateTo: "2026-09-10" }),
  ).toBe(true);
  expect(
    coversAlertScope(plan, { roomTypeId: "room", dateFrom: "2026-09-10", dateTo: "2026-09-11" }),
  ).toBe(false);
  expect(
    coversAlertScope(plan, { roomTypeId: "other", dateFrom: "2026-09-10", dateTo: "2026-09-10" }),
  ).toBe(false);
  expect(coversAlertScope(plan, {})).toBe(false);
});

describe("recovery after canonical stay-rule synchronization", () => {
  it.each([false, true])("verifies stay restrictions as well as price (%s)", async (matches) => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ meta: { warnings: [] } }))
      .mockResolvedValueOnce(
        Response.json({
          data: {
            rate: {
              "2026-09-10": {
                rate: "120.00",
                min_stay_arrival: matches ? 3 : 1,
                stop_sell: false,
              },
            },
          },
        }),
      );
    const provider = createChannexManagementProvider({
      apiBaseUrl: "https://staging.channex.io",
      apiKey: "synthetic",
      fetch: fetcher,
      plans: {
        plan: async () => ({
          verifyRecovery: true,
          requests: [
            channexRequests.restrictions([
              {
                property_id: "property",
                rate_plan_id: "rate",
                date_from: "2026-09-10",
                date_to: "2026-09-10",
                rate: 120,
                min_stay_arrival: 3,
                stop_sell: false,
              },
            ]),
          ],
        }),
      },
    });
    expect(await provider.execute(job("sync_ari"))).toMatchObject(
      matches
        ? { ok: true, alertRecoveryVerified: true }
        : { ok: false, code: "provider_unavailable" },
    );
    expect(
      new URL(String(fetcher.mock.calls[1]![0])).searchParams.get("filter[restrictions]"),
    ).toBe("rate,min_stay_arrival,stop_sell");
  });
});

describe("closed upload worker completion", () => {
  it.each([
    "capability",
    "lease",
    "held",
    "retry",
    "settling",
    "contended",
    "capped",
    "foreign",
    "oversized",
  ])("stops %s completion before the outgoing plan", async (mode) => {
    const plan = vi.fn(async () => ({ requests: [] }));
    const fetcher = vi.fn<typeof fetch>(
      async () => new Response(JSON.stringify({ padding: "x".repeat(65536) })),
    );
    const reconcile = vi.fn(async (_lease, get) => {
      if (mode === "foreign" || mode === "oversized")
        await get(
          mode === "foreign" ? "https://example.test/api/v1/tasks/id" : "/api/v1/tasks/id",
          new AbortController().signal,
        );
      // VAY-2108: an unanswered upload whose send may still land is retried when it settles,
      // not stopped; a night Channex keeps failing stops the job.
      if (mode === "settling")
        return { kind: "unavailable" as const, reason: "ari_send_settling", retryAfterMs: 7_250 };
      return {
        kind: "unavailable" as const,
        reason:
          mode === "retry"
            ? "reconciliation_batch_pending"
            : mode === "contended"
              ? "ari_release_contention"
              : mode === "capped"
                ? "ari_release_limit"
                : "ari_receipt_history_unavailable",
      };
    });
    const provider = createChannexManagementProvider({
      apiBaseUrl: "https://staging.channex.io",
      apiKey: "synthetic",
      plans: { plan },
      canSyncAri: mode !== "capability",
      fetch: fetcher,
      reconcileClosedUploads: reconcile,
      dispatchClosedUpload: async () => ({ kind: "no_closed_upload" as const }),
      reconcileRoomAvailability: async () => ({
        kind: "pending_availability_reconciled" as const,
        count: 0,
      }),
      prepareRoomAvailability: async () => ({
        kind: "unavailable" as const,
        reason: "room_availability_coverage_unavailable",
      }),
    });
    const result = await provider.execute(
      job("sync_ari"),
      mode === "lease" ? {} : { workerId: "worker" },
    );
    expect(result).toMatchObject({
      ok: false,
      code: ["retry", "settling", "contended", "foreign", "oversized"].includes(mode)
        ? "provider_unavailable"
        : "invalid_state",
    });
    expect((result as { retryAfterMs?: number }).retryAfterMs).toBe(
      mode === "settling" ? 7_250 : undefined,
    );
    expect(plan).not.toHaveBeenCalled();
    if (["capability", "lease"].includes(mode)) expect(reconcile).not.toHaveBeenCalled();
    if (mode !== "oversized") expect(fetcher).not.toHaveBeenCalled();
  });
  it.each([
    ["availability_dispatch_stale", "provider_unavailable"],
    ["dispatch_already_used", "invalid_state"],
  ] as const)(
    "retries a room-night whose final check stopped it before the POST (%s, VAY-2108)",
    async (reason, code) => {
      const fetcher = vi.fn<typeof fetch>();
      const dispatch = vi.fn(async () => ({ kind: "unavailable" as const, reason }));
      const provider = createChannexManagementProvider({
        apiBaseUrl: "https://staging.channex.io",
        apiKey: "synthetic",
        plans: { plan: async () => ({ requests: [] }) },
        canSyncAri: true,
        fetch: fetcher,
        reconcileClosedUploads: async () => ({
          kind: "pending_uploads_reconciled" as const,
          count: 0,
        }),
        dispatchClosedUpload: async () => ({ kind: "no_closed_upload" as const }),
        reconcileRoomAvailability: async () => ({
          kind: "pending_availability_reconciled" as const,
          count: 0,
        }),
        prepareRoomAvailability: (async () => ({
          kind: "prepared" as const,
          roomTypeId: "room-1",
          date: "2027-06-08",
          dispatch,
        })) as never,
      });
      const result = await provider.execute(job("sync_ari"), { workerId: "worker" });
      expect(result).toMatchObject({ ok: false, code });
      expect(dispatch).toHaveBeenCalledOnce();
      expect(fetcher).not.toHaveBeenCalled();
    },
  );
  describe("a Channex task still running (VAY-2622)", () => {
    // Channex writes UTC without a zone and with microseconds.
    const receivedAgo = (ms: number) =>
      `${new Date(Date.now() - ms).toISOString().slice(0, -1)}123`;
    const run = (thrown: { upload?: unknown; availability?: unknown }) =>
      createChannexManagementProvider({
        apiBaseUrl: "https://staging.channex.io",
        apiKey: "synthetic",
        plans: { plan: async () => ({ requests: [] }) },
        canSyncAri: true,
        fetch: vi.fn<typeof fetch>(),
        reconcileClosedUploads: (async () => {
          if (thrown.upload) throw thrown.upload;
          return { kind: "pending_uploads_reconciled" as const, count: 0 };
        }) as never,
        dispatchClosedUpload: async () => ({ kind: "no_closed_upload" as const }),
        reconcileRoomAvailability: (async () => {
          throw thrown.availability;
        }) as never,
        prepareRoomAvailability: vi.fn() as never,
      }).execute(job("sync_ari"), { workerId: "worker" });
    const stopped = (reason: string) => ({
      ok: false,
      code: "provider_unavailable",
      message: `Channex availability reconciliation or upload unavailable (${reason}).`,
    });

    it("gives the try back while the task is young, and retries in a minute", async () => {
      expect(
        await run({ availability: new ChannexAriTaskPendingError(receivedAgo(30_000)) }),
      ).toEqual({
        ...stopped("channex_task_not_finished"),
        retryAfterMs: CHANNEX_TASK_PENDING_RETRY_MS,
        inProgress: true,
      });
      // The first upload of a new rate plan waits the same way.
      expect(await run({ upload: new ChannexAriTaskPendingError(receivedAgo(30_000)) })).toEqual({
        ok: false,
        code: "provider_unavailable",
        message: "Channex completion read unavailable.",
        retryAfterMs: CHANNEX_TASK_PENDING_RETRY_MS,
        inProgress: true,
      });
    });

    it("spends tries again once the task is older than the limit or its age is unknown", async () => {
      for (const receivedAt of [receivedAgo(CHANNEX_TASK_PENDING_LIMIT_MS + 60_000), null])
        expect(await run({ availability: new ChannexAriTaskPendingError(receivedAt) })).toEqual({
          ...stopped("channex_task_not_finished"),
          retryAfterMs: CHANNEX_TASK_PENDING_RETRY_MS,
        });
    });

    it("names any other reason with fixed codes only", async () => {
      expect(
        await run({
          availability: Object.assign(new Error("availability_readback_mismatch"), {
            observedCount: 1,
          }),
        }),
      ).toEqual(stopped("availability_readback_mismatch; Channex shows 1"));
      expect(
        await run({
          availability: Object.assign(new Error('duplicate key value violates "secret_index"'), {
            code: "23505",
          }),
        }),
      ).toEqual(stopped("unclassified; SQLSTATE 23505"));
    });
  });
  // VAY-2626: on 2026-12-01 a Channex read that kept failing used up Tiga's five tries 1-8 s apart.
  describe("a failed Channex read (VAY-2626)", () => {
    const TASK = "6f1c3a5e-2b7d-4c1e-9a3f-0d2e4b6c8a10";
    const read = (answer: () => Promise<Response>, where: "availability" | "upload" | "offers") =>
      createChannexManagementProvider({
        apiBaseUrl: "https://staging.channex.io",
        apiKey: "synthetic",
        plans: { plan: async () => ({ requests: [] }) },
        canSyncAri: true,
        fetch: vi.fn<typeof fetch>(answer),
        // Each step reads the last send's task back, as the real ones do.
        reconcileClosedUploads: (async (
          _lease: unknown,
          get: (path: string, signal: AbortSignal) => Promise<unknown>,
        ) => {
          if (where === "upload") await get(`/api/v1/tasks/${TASK}`, new AbortController().signal);
          return { kind: "pending_uploads_reconciled" as const, count: 0 };
        }) as never,
        dispatchClosedUpload: async () => ({ kind: "no_closed_upload" as const }),
        reconcileRoomAvailability: (async (
          _lease: unknown,
          get: (path: string, signal: AbortSignal) => Promise<unknown>,
        ) => {
          if (where === "availability")
            await get(`/api/v1/tasks/${TASK}`, new AbortController().signal);
          return { kind: "pending_availability_reconciled" as const, count: 0 };
        }) as never,
        prepareRoomAvailability: (async () => ({
          kind: "room_availability_current" as const,
          from: "2027-06-08",
          through: "2027-06-08",
          roomCount: 1,
          dayCount: 1,
        })) as never,
        activatePublishedOffers: async () => ({ kind: "all_targets_active" as const }),
        reconcileOfferDeliveries: async (
          _lease: unknown,
          get: (path: string, signal: AbortSignal) => Promise<unknown>,
        ) => {
          try {
            await get(`/api/v1/tasks/${TASK}`, new AbortController().signal);
          } catch (error) {
            if (error instanceof ChannexReadUnavailableError)
              return {
                kind: "unavailable" as const,
                reason: "delivery_task_observation_unavailable",
                readFailure: error,
              };
            throw error;
          }
          return { kind: "pending_deliveries_reconciled" as const, count: 0 };
        },
        prepareOfferDelivery: async () => ({ kind: "offer_ari_current" as const, skipped: [] }),
      } as never).execute(job("sync_ari"), { workerId: "worker" });
    const status =
      (code: number, headers: Record<string, string> = {}) =>
      async () =>
        new Response("busy", { status: code, headers });

    it("waits a minute and keeps the HTTP status, wherever the sync reads", async () => {
      expect(await read(status(503), "availability")).toEqual({
        ok: false,
        code: "provider_unavailable",
        message:
          "Channex availability reconciliation or upload unavailable (channex_read_http_status; HTTP 503).",
        retryAfterMs: CHANNEX_READ_RETRY_MS,
        statusCode: 503,
      });
      expect(await read(status(502), "upload")).toEqual({
        ok: false,
        code: "provider_unavailable",
        message: "Channex completion read unavailable (HTTP 502).",
        retryAfterMs: CHANNEX_READ_RETRY_MS,
        statusCode: 502,
      });
      expect(await read(status(500), "offers")).toMatchObject({
        ok: false,
        code: "provider_unavailable",
        message:
          "Saved Channex offer deliveries still require reconciliation (delivery_task_observation_unavailable; channex_read_http_status; HTTP 500).",
        retryAfterMs: CHANNEX_READ_RETRY_MS,
        statusCode: 500,
      });
    });

    it("waits longer when Channex's Retry-After asks, never shorter, at most 15 minutes", async () => {
      for (const [header, wait] of [
        ["120", 120_000],
        ["7200", 15 * 60_000],
        // A short or zero Retry-After must not bring the 1-8 s retries back.
        ["45", CHANNEX_READ_RETRY_MS],
        ["0", CHANNEX_READ_RETRY_MS],
      ] as const)
        expect(await read(status(429, { "retry-after": header }), "availability")).toMatchObject({
          retryAfterMs: wait,
          statusCode: 429,
        });
      expect(
        channexRetryAfterMs("Wed, 01 Dec 2026 18:03:00 GMT", Date.parse("2026-12-01T18:02:00Z")),
      ).toBe(60_000);
      // Date.parse would read these as dates in the past.
      for (const unreadable of ["soon", "-5", "1.5", "3600, 10"])
        expect(channexRetryAfterMs(unreadable)).toBeNull();
    });

    it("waits out a 429 on an availability batch for at least a minute, at most 15 (VAY-2565)", () => {
      for (const [header, wait] of [
        ["120", 120_000],
        ["7200", 15 * 60_000],
        ["45", CHANNEX_READ_RETRY_MS],
        ["0", CHANNEX_READ_RETRY_MS],
        [null, CHANNEX_READ_RETRY_MS],
        ["soon", CHANNEX_READ_RETRY_MS],
      ] as const)
        expect(channexRateLimitWaitMs(header)).toBe(wait);
      vi.useFakeTimers({ now: Date.parse("2026-12-01T18:00:00Z") });
      try {
        expect(channexRateLimitWaitMs("Wed, 01 Dec 2026 18:05:00 GMT")).toBe(300_000);
      } finally {
        vi.useRealTimers();
      }
    });

    it("waits a minute when no answer, no answer in time or no readable answer came", async () => {
      const stopped = (reason: string) => ({
        ok: false,
        code: "provider_unavailable",
        message: `Channex availability reconciliation or upload unavailable (${reason}).`,
        retryAfterMs: CHANNEX_READ_RETRY_MS,
      });
      expect(
        await read(async () => {
          throw new TypeError("fetch failed");
        }, "availability"),
      ).toEqual(stopped("channex_read_no_answer"));
      expect(
        await read(async () => new Response("<html>busy</html>", { status: 200 }), "availability"),
      ).toEqual(stopped("channex_read_unreadable"));
      // The reads' 15 s limit (boundedProviderCall) throws the same error.
      expect(
        await createChannexManagementProvider({
          apiBaseUrl: "https://staging.channex.io",
          apiKey: "synthetic",
          plans: { plan: async () => ({ requests: [] }) },
          canSyncAri: true,
          fetch: vi.fn<typeof fetch>(),
          reconcileClosedUploads: async () => ({
            kind: "pending_uploads_reconciled" as const,
            count: 0,
          }),
          dispatchClosedUpload: async () => ({ kind: "no_closed_upload" as const }),
          reconcileRoomAvailability: (async () => {
            throw new ChannexReadUnavailableError(
              "timeout",
              null,
              null,
              "Channex availability reconciliation deadline",
            );
          }) as never,
          prepareRoomAvailability: vi.fn() as never,
        }).execute(job("sync_ari"), { workerId: "worker" }),
      ).toEqual(stopped("channex_read_timeout"));
    });
  });
  describe("paced availability turn (VAY-2108)", () => {
    function pacedProvider(
      steps: ReadonlyArray<"send" | "stale" | "current" | "throw">,
      options: {
        maxSends?: number;
        turnBudgetMs?: number;
        reconcile?: "ok" | "settling" | "throw";
        stopping?: () => boolean;
      } = {},
    ) {
      let clock = 0,
        step = 0,
        reconciles = 0;
      const sleeps: number[] = [];
      const sent: string[] = [];
      const activate = vi.fn(async () => ({ kind: "no_targets" as const }));
      const provider = createChannexManagementProvider({
        apiBaseUrl: "https://staging.channex.io",
        apiKey: "synthetic",
        plans: { plan: async () => ({ requests: [] }) },
        canSyncAri: true,
        fetch: vi.fn<typeof fetch>(),
        availabilityPacing: {
          settleMs: 3_000,
          spacingMs: 6_100,
          maxSends: options.maxSends ?? 25,
          turnBudgetMs: options.turnBudgetMs ?? 180_000,
          stopping: options.stopping ?? (() => false),
          now: () => clock,
          sleep: async (ms) => {
            sleeps.push(ms);
            clock += ms;
          },
        },
        reconcileClosedUploads: async () => ({
          kind: "pending_uploads_reconciled" as const,
          count: 0,
        }),
        dispatchClosedUpload: async () => ({ kind: "no_closed_upload" as const }),
        reconcileRoomAvailability: (async () => {
          clock += 1_000;
          reconciles++;
          if (reconciles > 1 && options.reconcile === "throw") throw new Error("task unfinished");
          if (reconciles > 1 && options.reconcile === "settling")
            return { kind: "unavailable" as const, reason: "availability_send_settling" };
          return { kind: "pending_availability_reconciled" as const, count: 0 };
        }) as never,
        prepareRoomAvailability: (async () => {
          clock += 500;
          const now = steps[step++] ?? "current";
          if (now === "throw") throw new Error("selection failed");
          if (now === "current")
            return {
              kind: "room_availability_current" as const,
              from: "2026-11-19",
              through: "2027-11-19",
              roomCount: 4,
              dayCount: 366,
            };
          return {
            kind: "prepared" as const,
            roomTypeId: "room-1",
            date: `night-${step}`,
            dispatch: async () => {
              clock += 1_500;
              if (now === "stale")
                return { kind: "unavailable" as const, reason: "availability_dispatch_stale" };
              sent.push(`attempt-${step}`);
              return { kind: "retained" as const, attemptId: `attempt-${step}` };
            },
          };
        }) as never,
        activatePublishedOffers: activate as never,
      });
      const run = () => provider.execute(job("sync_ari"), { workerId: "worker" });
      return { run, sleeps, sent, activate, reconciles: () => reconciles };
    }

    it("sends several nights in one turn, spaced for Channex, then activates", async () => {
      const turn = pacedProvider(["send", "send", "send"]);
      expect(await turn.run()).toEqual({ ok: true });
      expect(turn.sent).toEqual(["attempt-1", "attempt-2", "attempt-3"]);
      // After each send: 3 s settle, 1 s reconcile, then 6.1 s since the send returned before the
      // next claim (3 s + 1 s = 4 s, so 2.1 s more). The last wait precedes the final prepare.
      expect(turn.sleeps).toEqual([3_000, 2_100, 3_000, 2_100, 3_000, 2_100]);
      expect(turn.reconciles()).toBe(4);
      expect(turn.activate).toHaveBeenCalledOnce();
    });
    it("ends the turn as a continuation at the send limit", async () => {
      const turn = pacedProvider(["send", "send", "send"], { maxSends: 2 });
      expect(await turn.run()).toEqual({
        ok: false,
        code: "availability_upload_retained",
        attemptId: "attempt-2",
      });
      expect(turn.sent).toEqual(["attempt-1", "attempt-2"]);
      // The limit is checked once the last send is reconciled: the next turn starts clean.
      expect(turn.reconciles()).toBe(3);
    });
    it("ends the turn before its next send once the process is stopping", async () => {
      // Checked only after a send is reconciled, before the next night is claimed.
      const turn = pacedProvider(["send", "send"], { stopping: () => true });
      expect(await turn.run()).toEqual({
        ok: false,
        code: "availability_upload_retained",
        attemptId: "attempt-1",
      });
      expect(turn.sent).toEqual(["attempt-1"]);
    });
    it("keeps one send per turn without pacing, reconciled by the next attempt", async () => {
      const turn = pacedProvider(["send", "send"], { maxSends: 1 });
      expect(await turn.run()).toEqual({
        ok: false,
        code: "availability_upload_retained",
        attemptId: "attempt-1",
      });
      expect(turn.reconciles()).toBe(1);
      expect(turn.sleeps).toEqual([]);
    });
    it("ends the turn as a continuation once its time budget is used", async () => {
      // The second send is reconciled at 15.1 s, past a 9 s budget, before a third claim.
      const turn = pacedProvider(["send", "send", "send"], { turnBudgetMs: 9_000 });
      expect(await turn.run()).toEqual({
        ok: false,
        code: "availability_upload_retained",
        attemptId: "attempt-2",
      });
    });
    it.each([
      ["a send still settling", { reconcile: "settling" as const }, ["send", "send"]],
      ["a reconcile error", { reconcile: "throw" as const }, ["send", "send"]],
      ["a stopped final check", {}, ["send", "stale"]],
      ["a selection error", {}, ["send", "throw"]],
    ] as const)(
      "after a send, %s ends the turn as a continuation, never a failure",
      async (_name, options, steps) => {
        const turn = pacedProvider(steps, options);
        expect(await turn.run()).toEqual({
          ok: false,
          code: "availability_upload_retained",
          attemptId: "attempt-1",
        });
        expect(turn.activate).not.toHaveBeenCalled();
      },
    );
  });
  describe("free rooms before a new rate (VAY-2684)", () => {
    type Room = "send" | "current" | "fails" | "not ready";
    /** One sync turn; `log` is every step in order, `sent` only what goes to Channex. */
    function turn(options: {
      first: boolean;
      /** What each free-room selection finds (then: current). */
      rooms?: readonly Room[];
      /** Closed nights still to send. */
      nights?: number;
      /** Rates with all their closed nights, waiting for activation. */
      waiting?: number;
      /** The counts each small read sees (then: the last one). */
      counts?: readonly string[];
      creates?: "refused";
      uploads?: "stuck";
      onNight?: (night: number) => void;
      /** How the settling of sent free rooms ends, once (then: settled). */
      settles?: string[];
      activation?: "a room was taken" | "throws";
      /** VAY-2685: the hotel has live rates; what each look at their prices finds (then: current). */
      prices?: Array<"send" | "task pending" | "refused" | "rate limited">;
      /** The hotel has no published prices (and so no live rates). */
      unpublished?: boolean;
      published?: () => string;
      stopping?: () => boolean;
      spacingMs?: number;
      turnBudgetMs?: number;
    }) {
      let clock = 0,
        night = 0,
        limited = false;
      const rooms = [...(options.rooms ?? [])],
        counts = [...(options.counts ?? ["same"])];
      const log: string[] = [],
        times: number[] = [],
        nightTimes: number[] = [];
      const pacing = {
        settleMs: 0,
        spacingMs: options.spacingMs ?? 0,
        maxSends: 15,
        turnBudgetMs: options.turnBudgetMs ?? 120_000,
        stopping: options.stopping ?? (() => false),
        now: () => clock,
        sleep: async (ms: number) => void (clock += ms),
      };
      const provider = createChannexManagementProvider({
        apiBaseUrl: "https://staging.channex.io",
        apiKey: "synthetic",
        plans: { plan: async () => ({ requests: [] }) },
        canSyncAri: true,
        fetch: vi.fn<typeof fetch>(async () =>
          limited
            ? new Response("{}", { status: 429, headers: { "retry-after": "90" } })
            : Response.json({}),
        ),
        availabilityPacing: pacing,
        uploadPacing: pacing,
        freeRoomsFirst: async () =>
          options.first
            ? {
                rooms: async () => {
                  log.push("check");
                  return counts.length > 1 ? counts.shift()! : counts[0]!;
                },
                prices: async () => options.published?.() ?? "revision 1",
              }
            : null,
        advancePublishedOffers: (async () => {
          log.push("create rates");
          return options.creates
            ? { kind: "unavailable" as const, reason: "owner_unavailable" }
            : { kind: "offer_creates_current" as const };
        }) as never,
        reconcileClosedUploads: (async () => {
          log.push("settle nights");
          return options.uploads
            ? { kind: "unavailable" as const, reason: "ari_release_limit" }
            : { kind: "pending_uploads_reconciled" as const, count: 0 };
        }) as never,
        dispatchClosedUpload: (async (
          _lease: unknown,
          ports: { post(request: unknown, signal: AbortSignal): Promise<Response> },
        ) => {
          if (night >= (options.nights ?? 0))
            return { kind: "no_closed_upload" as const, waiting: options.waiting ?? 0 };
          night += 1;
          log.push(`SEND closed night ${night}`);
          nightTimes.push(clock);
          await ports.post(
            { method: "POST", path: "/api/v1/restrictions", body: {} },
            new AbortController().signal,
          );
          options.onNight?.(night);
          return { kind: "retained" as const, attemptId: `night-${night}` };
        }) as never,
        reconcileRoomAvailability: (async () => {
          const reason = log.at(-1) === "SEND free rooms" ? options.settles?.shift() : undefined;
          return reason
            ? { kind: "unavailable" as const, reason }
            : { kind: "pending_availability_reconciled" as const, count: 0 };
        }) as never,
        prepareRoomAvailability: (async () => {
          log.push("scan rooms");
          const found = rooms.shift() ?? "current";
          if (found === "fails")
            return {
              kind: "unavailable" as const,
              reason: "room_availability_mapping_unavailable",
            };
          if (found === "not ready")
            return {
              kind: "unavailable" as const,
              reason: "room_availability_coverage_unavailable",
            };
          if (found === "current")
            return { kind: "room_availability_current" as const, from: "2026-12-14" };
          return {
            kind: "prepared" as const,
            dispatch: async () => {
              log.push("SEND free rooms");
              times.push(clock);
              return { kind: "retained" as const, attemptId: "rooms" };
            },
          };
        }) as never,
        ...(options.prices
          ? {
              reconcileOfferDeliveries: (async () => {
                if (options.prices![0] !== "task pending")
                  return { kind: "pending_deliveries_reconciled" as const, count: 0 };
                options.prices!.shift();
                return {
                  kind: "unavailable" as const,
                  reason: "delivery_task_pending",
                  receivedAt: new Date().toISOString().replace("Z", "000"),
                };
              }) as never,
              prepareOfferDelivery: (async (
                _lease: unknown,
                how?: { whileUploading?: boolean },
              ) => {
                log.push(
                  how?.whileUploading ? "look at live prices" : "look at live prices (strict)",
                );
                if (options.unpublished)
                  return { kind: "unavailable" as const, reason: "publication_missing" };
                const found = options.prices!.shift();
                if (found === "refused")
                  return { kind: "unavailable" as const, reason: "owner_unavailable" };
                if (!found)
                  return {
                    kind: "offer_ari_current" as const,
                    targetCount: 1,
                    skipped: [{ targetId: "old", reason: "active_offer_configuration_changed" }],
                  };
                return {
                  kind: "prepared" as const,
                  deliveryId: "prices",
                  targetId: "live",
                  dispatch: async (
                    post: (request: unknown, signal: AbortSignal) => Promise<Response>,
                  ) => {
                    log.push("SEND live prices");
                    limited = found === "rate limited";
                    await post(
                      { method: "POST", path: "/api/v1/restrictions", body: {} },
                      new AbortController().signal,
                    );
                    return limited
                      ? {
                          kind: "delivery_failed" as const,
                          deliveryId: "prices",
                          reason: "provider_unavailable",
                        }
                      : { kind: "retained" as const, deliveryId: "prices" };
                  },
                };
              }) as never,
            }
          : {}),
        activatePublishedOffers: (async () => {
          log.push("activate");
          if (options.prices && !options.activation && !options.unpublished)
            return { kind: "all_targets_active" as const, count: 1 };
          if (options.activation === "throws") throw new Error("connection lost");
          return options.activation
            ? { kind: "unavailable" as const, reason: "room_availability_coverage_unavailable" }
            : { kind: "no_targets" as const };
        }) as never,
      });
      return {
        log,
        rooms,
        counts,
        times,
        nightTimes,
        elapsed: () => clock,
        sent: () => log.filter((step) => step.startsWith("SEND")),
        run: () => provider.execute(job("sync_ari"), { workerId: "worker" }),
      };
    }

    it("keeps today's order for a hotel that isn't switched on", async () => {
      const sync = turn({ first: false, rooms: ["send"], nights: 2 });
      expect(await sync.run()).toMatchObject({ code: "initial_upload_retained" });
      expect(sync.log).toEqual([
        "create rates",
        "settle nights",
        "SEND closed night 1",
        "settle nights",
        "SEND closed night 2",
        "settle nights",
      ]);
    });

    it("sends the same in a sync without a new rate, with one scan, switched on or off", async () => {
      const off = turn({ first: false, rooms: ["send", "send"] }),
        on = turn({ first: true, rooms: ["send", "send"] });
      expect(await off.run()).toEqual({ ok: true });
      expect(await on.run()).toEqual({ ok: true });
      expect(on.sent()).toEqual(off.sent());
      const scans = (log: string[]) => log.filter((step) => step === "scan rooms").length;
      expect(scans(on.log)).toBe(scans(off.log));
      expect(on.log.at(-1)).toBe("activate");
    });

    it("sends free rooms before it creates or closes anything of a new rate", async () => {
      const sync = turn({ first: true, rooms: ["send"], nights: 1 });
      expect(await sync.run()).toMatchObject({ code: "initial_upload_retained" });
      expect(sync.log.filter((step) => step !== "check")).toEqual([
        "scan rooms",
        "SEND free rooms",
        "scan rooms",
        "create rates",
        "settle nights",
        "SEND closed night 1",
        "settle nights",
      ]);
    });

    it.each([
      ["a rate that can't be created", { creates: "refused" as const }, "offer creation"],
      ["a closed night that is stuck", { uploads: "stuck" as const }, "uploads still require"],
    ])("free rooms go out despite %s, and the sync still names it", async (_, stuck, reason) => {
      const sync = turn({ first: true, rooms: ["send"], ...stuck });
      const ended = await sync.run();
      expect(ended).toMatchObject({ ok: false });
      expect(JSON.stringify(ended)).toContain(reason);
      expect(sync.sent()).toEqual(["SEND free rooms"]);
    });

    it("sends a room taken during the upload before the next closed night", async () => {
      const sync = turn({
        first: true,
        nights: 3,
        counts: ["two free"],
        onNight: (night) => {
          if (night !== 2) return;
          sync.counts.splice(0, 1, "one free");
          sync.rooms.push("send");
        },
      });
      expect(await sync.run()).toMatchObject({ code: "initial_upload_retained" });
      expect(sync.sent()).toEqual([
        "SEND closed night 1",
        "SEND closed night 2",
        "SEND free rooms",
        "SEND closed night 3",
      ]);
      // The first pass, and one after the change: not one per closed night.
      expect(sync.log.filter((step) => step === "scan rooms")).toHaveLength(3);
    });

    it("ends the turn as a continuation when free rooms can't go out in the middle of an upload", async () => {
      const sync = turn({
        first: true,
        nights: 3,
        onNight: () => {
          sync.counts.splice(0, 1, "changed");
          sync.rooms.push("fails");
        },
      });
      expect(await sync.run()).toEqual({
        ok: false,
        code: "initial_upload_retained",
        attemptId: "night-1",
      });
      // The next turn starts with free rooms and reports the failure itself.
      expect(sync.sent()).toEqual(["SEND closed night 1"]);
    });

    it("checks free rooms afresh right before a waiting rate is activated", async () => {
      // A room is taken after the first pass: the counts would say so only to a fresh look.
      const sync = turn({ first: true, waiting: 1, rooms: ["current", "send"] });
      expect(await sync.run()).toEqual({ ok: true });
      expect(sync.log.filter((step) => step !== "check")).toEqual([
        "scan rooms",
        "create rates",
        "settle nights",
        "scan rooms",
        "SEND free rooms",
        "scan rooms",
        "activate",
      ]);
    });

    it("goes on with the new rate while a calendar being saved isn't prepared yet", async () => {
      const sync = turn({ first: true, rooms: ["not ready"], nights: 2 });
      expect(await sync.run()).toMatchObject({ code: "initial_upload_retained" });
      expect(sync.sent()).toEqual(["SEND closed night 1", "SEND closed night 2"]);
      // Without anything to upload a hotel that stays unprepared ends as before.
      const stays = { rooms: ["not ready", "not ready"] as const };
      expect(await turn({ first: true, ...stays }).run()).toEqual(
        await turn({ first: false, ...stays }).run(),
      );
    });

    it("starts the closed nights while a calendar is saved right after the first pass", async () => {
      const sync = turn({
        first: true,
        rooms: ["current", "not ready", "not ready"],
        counts: ["two free", "one free"],
        nights: 1,
      });
      expect(await sync.run()).toMatchObject({ code: "initial_upload_retained" });
      expect(sync.sent()).toEqual(["SEND closed night 1"]);
    });

    it("tries again when a calendar is saved right before a waiting rate opens", async () => {
      const saved = { waiting: 1, rooms: ["current", "not ready"] as const };
      expect(await turn({ first: true, ...saved }).run()).toMatchObject({
        ok: false,
        code: "provider_unavailable",
        retryAfterMs: 30_000,
      });
      // Also when the first pass already met it.
      expect(
        await turn({ first: true, waiting: 1, rooms: ["not ready", "not ready"] }).run(),
      ).toMatchObject({ code: "provider_unavailable" });
      // The old order keeps its own outcome.
      expect(await turn({ first: false, waiting: 1, rooms: ["not ready"] }).run()).toMatchObject({
        code: "invalid_state",
      });
    });

    it("tries again when a room is taken between the fresh pass and activation", async () => {
      const on = turn({ first: true, waiting: 1, activation: "a room was taken" }),
        off = turn({ first: false, waiting: 1, activation: "a room was taken" });
      expect(await on.run()).toMatchObject({ ok: false, code: "provider_unavailable" });
      expect(await off.run()).toMatchObject({ ok: false, code: "invalid_state" });
    });

    it.each([true, false])(
      "ends as a continuation when activation fails after free rooms went out (first: %s)",
      async (first) => {
        const sync = turn({ first, rooms: ["send"], activation: "throws" });
        expect(await sync.run()).toEqual({
          ok: false,
          code: "availability_upload_retained",
          attemptId: "rooms",
        });
      },
    );

    it("ends on a batch Channex refuses in the middle of an upload, without sending it again", async () => {
      const sync = turn({
        first: true,
        nights: 3,
        settles: ["availability_batch_refused"],
        onNight: () => {
          sync.counts.splice(0, 1, "changed");
          sync.rooms.push("send", "send");
        },
      });
      expect(await sync.run()).toMatchObject({ ok: false, code: "provider_rejected" });
      expect(sync.sent()).toEqual(["SEND closed night 1", "SEND free rooms"]);
    });

    it("claims no closed night when the process starts stopping during a free-room pass", async () => {
      let stopping = false;
      const sync = turn({
        first: true,
        nights: 3,
        stopping: () => stopping,
        onNight: () => {
          sync.counts.splice(0, 1, "changed");
          Object.defineProperty(sync.rooms, "shift", {
            value: () => {
              stopping = true;
              return "current";
            },
          });
        },
      });
      expect(await sync.run()).toMatchObject({ code: "initial_upload_retained" });
      expect(sync.sent()).toEqual(["SEND closed night 1"]);
    });

    it("keeps Channex's spacing and one time budget across passes and uploads", async () => {
      const sync = turn({
        first: true,
        rooms: ["send"],
        nights: 9,
        spacingMs: 8_000,
        turnBudgetMs: 30_000,
        onNight: (night) => {
          if (night !== 1) return;
          sync.counts.splice(0, 1, "changed");
          sync.rooms.push("send");
        },
      });
      expect(await sync.run()).toMatchObject({ code: "initial_upload_retained" });
      expect(sync.times[1]! - sync.times[0]!).toBeGreaterThanOrEqual(8_000);
      // 30 seconds for all of it: the two free-room sends and at most four closed nights.
      expect(sync.sent().length).toBeLessThanOrEqual(6);
    });

    describe("and prices and stop-sells of live rates (VAY-2685)", () => {
      it("sends the same in a sync without a new rate, with one look, switched on or off", async () => {
        const ends = [];
        for (const first of [false, true]) {
          const sync = turn({ first, rooms: ["send"], prices: ["send"] });
          const turns = [await sync.run(), await sync.run()];
          ends.push({
            turns,
            sent: sync.sent(),
            looks: sync.log.filter((step) => step.startsWith("look at live prices")).length,
          });
        }
        expect(ends[1]).toEqual(ends[0]);
        expect(ends[0]).toMatchObject({
          turns: [
            { code: "offer_delivery_retained" },
            { ok: true, skippedOfferTargets: [{ targetId: "old" }] },
          ],
          sent: ["SEND free rooms", "SEND live prices"],
          looks: 2,
        });
      });

      it("sends what changed on live rates before it creates or closes anything of a new rate", async () => {
        const sync = turn({ first: true, rooms: ["send"], prices: ["send"], nights: 1 });
        expect(await sync.run()).toMatchObject({ code: "offer_delivery_retained" });
        expect(sync.sent()).toEqual(["SEND free rooms", "SEND live prices"]);
        expect(sync.log).not.toContain("create rates");
        expect(await sync.run()).toMatchObject({ code: "initial_upload_retained" });
        expect(sync.sent()).toHaveLength(3);
      });

      it.each([
        ["a rate that can't be created", { creates: "refused" as const }],
        ["a closed night that is stuck", { uploads: "stuck" as const }],
      ])("live prices go out despite %s", async (_, stuck) => {
        const sync = turn({ first: true, prices: ["send"], ...stuck });
        expect(await sync.run()).toMatchObject({ code: "offer_delivery_retained" });
        expect(await sync.run()).toMatchObject({ ok: false });
        expect(sync.sent()).toEqual(["SEND live prices"]);
      });

      it("sends a stop-sell made during the upload before the next closed night", async () => {
        let published = "revision 1";
        const prices: Array<"send"> = [];
        const sync = turn({
          first: true,
          nights: 3,
          prices,
          published: () => published,
          onNight: (night) => {
            if (night !== 2) return;
            published = "revision 2";
            prices.push("send");
          },
        });
        expect(await sync.run()).toMatchObject({ code: "offer_delivery_retained" });
        expect(await sync.run()).toMatchObject({ code: "initial_upload_retained" });
        expect(sync.sent()).toEqual([
          "SEND closed night 1",
          "SEND closed night 2",
          "SEND live prices",
          "SEND closed night 3",
        ]);
      });

      it("names a refused batch although a calendar was being saved earlier in the turn", async () => {
        const sync = turn({
          first: true,
          waiting: 1,
          prices: [],
          rooms: ["not ready", "send", "send"],
          settles: ["availability_batch_refused"],
        });
        expect(await sync.run()).toMatchObject({ ok: false, code: "provider_rejected" });
      });

      it("is lenient about a live rate being rebuilt only before the upload, strict after activation", async () => {
        const sync = turn({ first: true, prices: [], waiting: 1 });
        expect(await sync.run()).toMatchObject({ ok: true });
        expect(sync.log.filter((step) => step.startsWith("look at live prices"))).toEqual([
          "look at live prices",
          "look at live prices (strict)",
        ]);
      });

      it("waits out a 429 on a live price and gives the try back", async () => {
        const sync = turn({ first: true, prices: ["rate limited"], nights: 1 });
        expect(await sync.run()).toMatchObject({
          ok: false,
          code: "provider_unavailable",
          retryAfterMs: 90_000,
          inProgress: true,
        });
        // A hotel that isn't switched on keeps today's quick retries.
        const off = turn({ first: false, prices: ["rate limited"] });
        const ended = await off.run();
        expect(ended).toMatchObject({ ok: false, code: "provider_unavailable" });
        expect(ended).not.toHaveProperty("inProgress");
      });

      it("never reports a sync as done while a rate is still being closed", async () => {
        const sync = turn({ first: true, prices: [], nights: 1 });
        expect(await sync.run()).toEqual({
          ok: false,
          code: "initial_upload_retained",
          attemptId: "night-1",
        });
      });

      it("gives the try back while Channex still works on an earlier price", async () => {
        const sync = turn({ first: true, prices: ["task pending"], nights: 1 });
        expect(await sync.run()).toMatchObject({
          ok: false,
          code: "provider_unavailable",
          inProgress: true,
        });
      });

      it("keeps a 429's wait also in the middle of an upload", async () => {
        let published = "revision 1";
        const prices: Array<"rate limited"> = [];
        const sync = turn({
          first: true,
          nights: 3,
          prices,
          published: () => published,
          onNight: () => {
            published = "revision 2";
            prices.push("rate limited");
          },
        });
        expect(await sync.run()).toMatchObject({
          ok: false,
          inProgress: true,
          retryAfterMs: 90_000,
        });
        expect(sync.sent()).toEqual(["SEND closed night 1", "SEND live prices"]);
      });

      it("doesn't wait for Channex's limit when no closed night is due", async () => {
        const sync = turn({ first: true, prices: Array(8).fill("send"), nights: 0 });
        for (let send = 0; send < 8; send += 1)
          expect(await sync.run()).toMatchObject({ code: "offer_delivery_retained" });
        expect(await sync.run()).toMatchObject({ ok: true });
        expect(sync.elapsed()).toBe(0);
      });

      it("goes on as before for a hotel without published prices", async () => {
        const on = turn({ first: true, prices: [], unpublished: true });
        const off = turn({ first: false, prices: [], unpublished: true });
        expect(await on.run()).toEqual(await off.run());
      });

      it("looks afresh when a rate was just activated", async () => {
        const sync = turn({ first: true, prices: [], waiting: 1 });
        expect(await sync.run()).toMatchObject({ ok: true });
        expect(sync.log.filter((step) => step.startsWith("look at live prices"))).toHaveLength(2);
      });

      it("lets closed nights wait for Channex's limit, so that a live price finds room", async () => {
        const sync = turn({ first: true, prices: [], nights: 12, spacingMs: 1_000 });
        await sync.run();
        const sentAt = sync.nightTimes;
        expect(sentAt.length).toBeGreaterThan(8);
        for (const at of sentAt)
          expect(
            sentAt.filter((other) => other > at - 60_000 && other <= at).length,
          ).toBeLessThanOrEqual(8);
        // A hotel that isn't switched on keeps its pace.
        const off = turn({ first: false, prices: [], nights: 12, spacingMs: 1_000 });
        await off.run();
        expect(off.nightTimes[8]! - off.nightTimes[0]!).toBe(8_000);
      });
    });

    it("sends nothing first for a provisioning job", async () => {
      const first = vi.fn(async () => null);
      const provider = createChannexManagementProvider({
        apiBaseUrl: "https://staging.channex.io",
        apiKey: "synthetic",
        plans: { plan: async () => ({ requests: [] }) },
        freeRoomsFirst: first,
        reconcileRoomAvailability: vi.fn() as never,
        prepareRoomAvailability: vi.fn() as never,
      });
      await provider.execute(job("provision"), { workerId: "worker" }).catch(() => undefined);
      expect(first).not.toHaveBeenCalled();
    });
  });

  describe("paced initial upload turn (VAY-2108)", () => {
    function pacedUploads(
      steps: ReadonlyArray<"send" | "none" | "refused" | "removed" | "throw">,
      options: {
        maxSends?: number;
        turnBudgetMs?: number;
        reconcile?: "ok" | "settling" | "throw";
        stopping?: () => boolean;
        paced?: false;
        heartbeat?: () => Promise<void>;
      } = {},
    ) {
      let clock = 0,
        step = 0,
        reconciles = 0;
      const sleeps: number[] = [];
      const sent: string[] = [];
      const prepareRoomAvailability = vi.fn(async () => ({
        kind: "room_availability_current" as const,
        from: "2026-11-20",
        through: "2027-11-20",
        roomCount: 5,
        dayCount: 366,
      }));
      const provider = createChannexManagementProvider({
        apiBaseUrl: "https://staging.channex.io",
        apiKey: "synthetic",
        plans: { plan: async () => ({ requests: [] }) },
        canSyncAri: true,
        fetch: vi.fn<typeof fetch>(),
        ...(options.paced === false
          ? {}
          : {
              uploadPacing: {
                settleMs: 3_000,
                spacingMs: 6_100,
                maxSends: options.maxSends ?? 25,
                turnBudgetMs: options.turnBudgetMs ?? 180_000,
                stopping: options.stopping ?? (() => false),
                now: () => clock,
                sleep: async (ms: number) => {
                  sleeps.push(ms);
                  clock += ms;
                },
              },
            }),
        reconcileClosedUploads: (async () => {
          clock += 1_000;
          reconciles++;
          if (reconciles > 1 && options.reconcile === "throw") throw new Error("task unfinished");
          if (reconciles > 1 && options.reconcile === "settling")
            return {
              kind: "unavailable" as const,
              reason: "ari_send_settling",
              retryAfterMs: 5_000,
            };
          return { kind: "pending_uploads_reconciled" as const, count: 0 };
        }) as never,
        dispatchClosedUpload: (async () => {
          clock += 1_500;
          const now = steps[step++] ?? "none";
          if (now === "throw") throw new Error("upload failed");
          if (now === "none") return { kind: "no_closed_upload" as const };
          if (now === "refused")
            return { kind: "unavailable" as const, reason: "lease_unavailable" };
          if (now === "removed")
            return { kind: "unavailable" as const, reason: "selection_unavailable" };
          sent.push(`upload-${step}`);
          return { kind: "retained" as const, attemptId: `upload-${step}` };
        }) as never,
        reconcileRoomAvailability: async () => ({
          kind: "pending_availability_reconciled" as const,
          count: 0,
        }),
        prepareRoomAvailability: prepareRoomAvailability as never,
        activatePublishedOffers: (async () => ({ kind: "no_targets" as const })) as never,
      });
      const run = () =>
        provider.execute(job("sync_ari"), {
          workerId: "worker",
          ...(options.heartbeat ? { onProgress: options.heartbeat } : {}),
        });
      return { run, sleeps, sent, prepareRoomAvailability, reconciles: () => reconciles };
    }
    const retained = (attemptId: string) => ({
      ok: false,
      code: "initial_upload_retained",
      attemptId,
    });

    it("sends several plan nights in one turn, each reconciled once, spaced for Channex", async () => {
      const turn = pacedUploads(["send", "send", "send", "send"], { maxSends: 3 });
      expect(await turn.run()).toEqual(retained("upload-3"));
      expect(turn.sent).toEqual(["upload-1", "upload-2", "upload-3"]);
      // After each send: 3 s settle, 1 s reconcile, then 6.1 s from the send before the next claim
      // (2.1 s more). The limit is checked once the third send is reconciled, so no wait follows.
      expect(turn.sleeps).toEqual([3_000, 2_100, 3_000, 2_100, 3_000]);
      // The turn's first reconcile, then one per send: each send reconciled exactly once.
      expect(turn.reconciles()).toBe(4);
      expect(turn.prepareRoomAvailability).not.toHaveBeenCalled();
    });
    it("leaves availability to the next turn once every plan night is sent", async () => {
      const turn = pacedUploads(["send", "none"]);
      expect(await turn.run()).toEqual(retained("upload-1"));
      expect(turn.reconciles()).toBe(2);
      expect(turn.prepareRoomAvailability).not.toHaveBeenCalled();
      // The next turn finds nothing to upload and continues with room availability as before.
      expect(await turn.run()).toEqual({ ok: true });
      expect(turn.prepareRoomAvailability).toHaveBeenCalledOnce();
    });
    it("keeps one upload per turn without pacing, reconciled by the next attempt", async () => {
      for (const options of [{ maxSends: 1 }, { paced: false as const }]) {
        const turn = pacedUploads(["send", "send"], options);
        expect(await turn.run()).toEqual(retained("upload-1"));
        expect(turn.sent).toEqual(["upload-1"]);
        expect(turn.reconciles()).toBe(1);
        expect(turn.sleeps).toEqual([]);
      }
    });
    it("ends the turn before its next upload once the process is stopping", async () => {
      const turn = pacedUploads(["send", "send"], { stopping: () => true });
      expect(await turn.run()).toEqual(retained("upload-1"));
      expect(turn.sent).toEqual(["upload-1"]);
      expect(turn.reconciles()).toBe(2);
    });
    it("claims nothing more when the stop starts during the spacing wait", async () => {
      // Not stopping when the limits are checked, stopping once the spacing wait is over.
      let checks = 0;
      const turn = pacedUploads(["send", "send"], { stopping: () => ++checks > 1 });
      expect(await turn.run()).toEqual(retained("upload-1"));
      expect(turn.sent).toEqual(["upload-1"]);
      expect(checks).toBe(2);
    });
    it("ends the turn as a continuation when the heartbeat fails after an upload", async () => {
      const turn = pacedUploads(["send", "send"], {
        heartbeat: async () => {
          throw new Error("lease heartbeat unavailable");
        },
      });
      expect(await turn.run()).toEqual(retained("upload-1"));
      expect(turn.sent).toEqual(["upload-1"]);
    });
    it("ends the turn once its time budget is used", async () => {
      // The second upload is reconciled at 14.1 s, past a 9 s budget, before a third claim.
      const turn = pacedUploads(["send", "send", "send"], { turnBudgetMs: 9_000 });
      expect(await turn.run()).toEqual(retained("upload-2"));
      expect(turn.sent).toEqual(["upload-1", "upload-2"]);
    });
    it.each([
      ["an upload still settling", { reconcile: "settling" as const }, ["send", "send"]],
      ["a reconcile error", { reconcile: "throw" as const }, ["send", "send"]],
      ["a refused next upload", {}, ["send", "refused"]],
      ["an upload error", {}, ["send", "throw"]],
    ] as const)(
      "after an upload, %s ends the turn as a continuation, never a failure",
      async (_name, options, steps) => {
        const turn = pacedUploads(steps, options);
        expect(await turn.run()).toEqual(retained("upload-1"));
        expect(turn.prepareRoomAvailability).not.toHaveBeenCalled();
      },
    );
    it.each([
      [
        "refused",
        "invalid_state",
        "Initial Channex preparation does not complete full sync (lease_unavailable).",
      ],
      ["throw", "provider_unavailable", "Initial Channex upload unavailable."],
      // VAY-2715: its offer was deleted meanwhile: the next turn retires it (VAY-2699), so it's a retry.
      [
        "removed",
        "provider_unavailable",
        "Initial Channex preparation does not complete full sync (selection_unavailable).",
      ],
    ] as const)("keeps the failure for a first upload that is %s", async (first, code, message) => {
      const turn = pacedUploads([first]);
      expect(await turn.run()).toEqual({ ok: false, code, message });
      expect(turn.sleeps).toEqual([]);
    });
  });
  it("does not run pricing completion for booking synchronization", async () => {
    const reconcile = vi.fn();
    const provider = createChannexManagementProvider({
      apiBaseUrl: "https://staging.channex.io",
      apiKey: "synthetic",
      plans: { plan: async () => ({ requests: [] }) },
      reconcileClosedUploads: reconcile,
    });
    await provider.execute(job("sync_bookings"));
    expect(reconcile).not.toHaveBeenCalled();
  });
});
