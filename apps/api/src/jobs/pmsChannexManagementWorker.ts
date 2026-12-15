import type {
  ChannexConnectedChannel,
  ChannexManagementOperationType,
  ChannexRatePlanMapping,
  ChannexRoomTypeMapping,
} from "@vayada/domain-pms-channex";

import type { PmsChannexManagementCommandInput } from "../domains/pmsChannexManagementCommands.js";

export type ChannexManagementJob = {
  jobId: string;
  propertyId: string;
  correlationId: string | null;
  attemptNumber: number;
  maxAttempts: number;
  input: PmsChannexManagementCommandInput;
};

export type ChannexManagementProviderSuccess = {
  ok: true;
  alertRecoveryVerified?: boolean;
  /** VAY-2108 D3: active offer targets left out of this delivery run, with the reason. */
  skippedOfferTargets?: readonly { targetId: string; reason: string }[];
  /** VAY-2108 D6: the job sent nothing, so the ARI sync status and timestamp stay as they are. */
  ariStatusUnchanged?: boolean;
  createdProperty?: { environment: "staging" | "production"; externalPropertyId: string };
  providerRequestId?: string;
  externalPropertyId?: string;
  connectionStatus?: "connected" | "disconnected";
  messagingAppInstalled?: boolean;
  channels?: ChannexConnectedChannel[];
  roomTypeMappings?: ChannexRoomTypeMapping[];
  ratePlanMappings?: ChannexRatePlanMapping[];
};

export type ChannexManagementProviderFailure = {
  ok: false;
  code:
    | "rate_limited"
    | "timeout"
    | "provider_unavailable"
    | "provider_rejected"
    | "mapping_missing"
    | "invalid_state"
    | "invalid_payload";
  message: string;
  statusCode?: number;
  providerRequestId?: string;
  /** Earliest retry, when the failure knows when it can pass (VAY-2108: a send settling). */
  retryAfterMs?: number;
  /** VAY-2622: still in progress at Channex (a task it has not finished); the try is given back. */
  inProgress?: boolean;
};

export type ChannexManagementProviderProgress =
  | { ok: false; code: "offer_create_retained"; attemptId: string }
  | { ok: false; code: "offer_creation_retained"; attemptId: string }
  /** VAY-2679: after a 429 on a batch the job waits retryAfterMs, as availability does. */
  | { ok: false; code: "initial_upload_retained"; attemptId: string; retryAfterMs?: number }
  | { ok: false; code: "availability_upload_retained"; attemptId: string }
  /** VAY-2565: the turn's last send was a batch (attemptId is its delivery); after a 429 the job
   * waits retryAfterMs (Channex's Retry-After) instead of a second. */
  | { ok: false; code: "availability_batch_retained"; attemptId: string; retryAfterMs?: number }
  | { ok: false; code: "offer_delivery_retained"; attemptId: string };

export type ChannexManagementProvider = {
  execute(
    job: ChannexManagementJob,
    input?: { onProgress?: () => Promise<void>; workerId?: string },
  ): Promise<
    | ChannexManagementProviderSuccess
    | ChannexManagementProviderFailure
    | ChannexManagementProviderProgress
  >;
};

export type ChannexManagementWorkerStore = {
  claim(input: { workerId: string; now: Date }): Promise<ChannexManagementJob | null>;
  heartbeat(job: ChannexManagementJob, input: { workerId: string }): Promise<void>;
  succeed(
    job: ChannexManagementJob,
    result: ChannexManagementProviderSuccess,
    input: { workerId: string; now: Date },
  ): Promise<void>;
  fail(
    job: ChannexManagementJob,
    failure: ChannexManagementProviderFailure,
    input: {
      workerId: string;
      now: Date;
      retryable: boolean;
      retryAt: Date | null;
      /** VAY-2622: give the try back (max_attempts + 1), as a continuation does. */
      creditAttempt?: boolean;
    },
  ): Promise<"retry_scheduled" | "dead_lettered">;
  continueUpload(
    job: ChannexManagementJob,
    progress: ChannexManagementProviderProgress,
    input: { workerId: string; now: Date },
  ): Promise<void>;
  close?(): Promise<void>;
};

export type ChannexManagementWorkerResult =
  | { outcome: "idle" }
  | { outcome: "continued"; jobId: string; operationType: ChannexManagementOperationType }
  | { outcome: "succeeded"; jobId: string; operationType: ChannexManagementOperationType }
  | {
      outcome: "retry_scheduled" | "dead_lettered";
      jobId: string;
      operationType: ChannexManagementOperationType;
      errorCode: string;
      /** VAY-2622: the hotel and the real reason, so a dead-letter log line names both. */
      propertyId: string;
      errorMessage: string;
    };

export async function runPmsChannexManagementWorkerOnce(input: {
  store: ChannexManagementWorkerStore;
  provider: ChannexManagementProvider;
  workerId: string;
  now?: Date;
}): Promise<ChannexManagementWorkerResult> {
  const clock = input.now ? () => input.now! : () => new Date();
  const now = clock();
  const job = await input.store.claim({ workerId: input.workerId, now });
  if (!job) return { outcome: "idle" };

  let result:
    | ChannexManagementProviderSuccess
    | ChannexManagementProviderFailure
    | ChannexManagementProviderProgress;
  try {
    result = await input.provider.execute(job, {
      workerId: input.workerId,
      onProgress: () => input.store.heartbeat(job, { workerId: input.workerId }),
    });
  } catch (error) {
    result = {
      ok: false,
      code: "provider_unavailable",
      message: safeMessage(error),
    };
  }
  if (result.ok) {
    await input.store.succeed(job, result, { workerId: input.workerId, now: clock() });
    return { outcome: "succeeded", jobId: job.jobId, operationType: job.input.operationType };
  }

  if (
    result.code === "offer_create_retained" ||
    result.code === "offer_creation_retained" ||
    result.code === "initial_upload_retained" ||
    result.code === "availability_upload_retained" ||
    result.code === "availability_batch_retained" ||
    result.code === "offer_delivery_retained"
  ) {
    await input.store.continueUpload(job, result, { workerId: input.workerId, now: clock() });
    return { outcome: "continued", jobId: job.jobId, operationType: job.input.operationType };
  }

  const retryable = channexManagementFailureIsRetryable(result);
  // VAY-2622: work still in progress at Channex doesn't use up the job's tries.
  const creditAttempt = retryable && result.inProgress === true;
  const completedAt = clock();
  const retryAt =
    retryable && (job.attemptNumber < job.maxAttempts || creditAttempt)
      ? new Date(
          completedAt.getTime() +
            Math.max(retryDelayMs(job.attemptNumber), result.retryAfterMs ?? 0),
        )
      : null;
  const outcome = await input.store.fail(job, result, {
    workerId: input.workerId,
    now: completedAt,
    retryable,
    retryAt,
    ...(creditAttempt ? { creditAttempt } : {}),
  });
  return {
    outcome,
    jobId: job.jobId,
    operationType: job.input.operationType,
    errorCode: result.code,
    propertyId: job.propertyId,
    errorMessage: result.message.slice(0, 500),
  };
}

export function channexManagementFailureIsRetryable(
  failure: ChannexManagementProviderFailure,
): boolean {
  return (
    failure.code === "timeout" ||
    failure.code === "rate_limited" ||
    failure.code === "provider_unavailable" ||
    (failure.statusCode !== undefined && failure.statusCode >= 500)
  );
}

function retryDelayMs(attemptNumber: number): number {
  return Math.min(60_000, 1_000 * 2 ** Math.max(0, attemptNumber - 1));
}

function safeMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : "Channex provider request failed";
  return message.slice(0, 500);
}
