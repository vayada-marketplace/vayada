import type { BankTransferBookingOperations } from "../domains/financeBankTransferBooking.js";
import pg, { type QueryResultRow } from "pg";

import { isBookingPageLanguage } from "@vayada/locale-constants";
import { BOOKING_EMAIL_QUEUE, BOOKING_LIFECYCLE_EMAIL_JOB_TYPES } from "./bookingEmails.js";
import { GUEST_EMAIL_TEXTS } from "./bookingEmailTexts.js";

export type BookingEmailDelivery = {
  send(input: {
    to: string;
    subject: string;
    text: string;
    idempotencyKey: string;
    /** Resend tag `vayada_product`: the webhook acknowledges these events without Inbox matching. */
    emailProduct?: "booking" | "platform";
    /** VAY-2286: contact-form notifications are answered straight to the visitor. */
    replyTo?: string;
  }): Promise<void>;
};

type BookingEmailJob = {
  id: string;
  jobKey: string;
  attemptsCount: number;
  workerId: string;
  payload: Record<string, unknown>;
};

/** VAY-2348: a payment reminder is sent only while its booking still waits for that payment. */
const REMINDER_DUE = `booking.lifecycle_status = 'pending_payment' AND booking.payment_status = 'unpaid'
  AND booking.booking_metadata->>'pendingExpiresAt' IS NOT DISTINCT FROM job.payload->>'paymentDeadlineAt'`;

type BookingEmailPool = {
  query<T extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: readonly unknown[],
  ): Promise<{ rows: T[] }>;
  connect(): Promise<Pick<pg.PoolClient, "query" | "release">>;
  end?(): Promise<void>;
};

/** VAY-2297: the worker holds the booking row FOR SHARE while Resend answers. A hung call must
 * give up before a 60 s idle-in-transaction limit cuts the connection; the job then retries with
 * the same Idempotency-Key, so Resend never sends the email twice. */
export const BOOKING_EMAIL_SEND_TIMEOUT_MS = 30_000;

/** The provider refused a send; `status` is its HTTP status (VAY-2552: Concierge's hotel emails). */
export class BookingEmailProviderError extends Error {
  constructor(readonly status: number) {
    super(`Booking email provider returned HTTP ${status}.`);
    this.name = "BookingEmailProviderError";
  }
}

export function createResendBookingEmailDelivery(config: {
  apiKey: string;
  from: string;
  fetch?: typeof fetch;
  /** Tests only: production keeps BOOKING_EMAIL_SEND_TIMEOUT_MS. */
  timeoutMs?: number;
}): BookingEmailDelivery {
  const request = config.fetch ?? fetch;
  const timeoutMs = config.timeoutMs ?? BOOKING_EMAIL_SEND_TIMEOUT_MS;
  return {
    async send(input) {
      const response = await request("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${config.apiKey}`,
          "Content-Type": "application/json",
          "Idempotency-Key": input.idempotencyKey,
        },
        signal: AbortSignal.timeout(timeoutMs),
        body: JSON.stringify({
          from: config.from,
          to: [input.to],
          subject: input.subject,
          text: input.text,
          ...(input.replyTo ? { reply_to: input.replyTo } : {}),
          ...(input.emailProduct
            ? { tags: [{ name: "vayada_product", value: input.emailProduct }] }
            : {}),
        }),
      });
      if (!response.ok) throw new BookingEmailProviderError(response.status);
    },
  };
}

export async function runBookingEmailDeliveryJobs(
  connectionString: string,
  delivery: BookingEmailDelivery,
  options: {
    workerId?: string;
    limit?: number;
    pool?: BookingEmailPool;
    bankTransfers?: BankTransferBookingOperations;
    /** VAY-2099: PMS web origin (AUTH_PMS_WEB_ORIGIN): a request's hotel email links to it. */
    pmsWebOrigin?: string;
  } = {},
): Promise<{ processed: number; failed: number }> {
  const ownsPool = !options.pool;
  const pool = options.pool ?? new pg.Pool({ connectionString, max: 2 });
  let processed = 0;
  let failed = 0;
  try {
    for (let index = 0; index < (options.limit ?? 25); index += 1) {
      const job = await claimBookingEmailJob(
        pool,
        options.workerId ?? `booking-email:${process.pid}`,
      );
      if (!job) break;
      const startedAt = Date.now();
      const reminder = job.payload["notificationType"] === "payment_reminder";
      try {
        const input = emailInput(job);
        // Paid, released or moved on since it was queued: nothing to remind about.
        if (reminder && !(await reminderDue(pool, job.id))) {
          if (await cancelBookingEmailJob(pool, job, startedAt)) processed += 1;
          continue;
        }
        if (job.payload["requiresBankTransferInstructions"] === true) {
          // VAY-2707: labelled in the guest's language, as recorded when the email was queued.
          const language = job.payload["guestLanguage"];
          const texts = GUEST_EMAIL_TEXTS[isBookingPageLanguage(language) ? language : "en"];
          const instructions = await options.bankTransfers?.email({
            jobId: job.id,
            workerId: job.workerId,
            attempt: job.attemptsCount,
            labels: { ...texts.bank, line: texts.line },
          });
          if (!instructions) throw new Error("Bank transfer instructions unavailable.");
          input.text += `\n\n${texts.line(texts.bank.title, "").trimEnd()}\n${instructions}`;
        }
        const pmsLink = pmsBookingLink(options.pmsWebOrigin, job.payload["pmsBookingPath"]);
        if (pmsLink) input.text += `\n\nOpen the request in your PMS: ${pmsLink}`;
        const client = await pool.connect();
        let due = true;
        try {
          await client.query("BEGIN");
          // Fence the money decision against imports until the external send completes, and a
          // reminder against the payment being recorded meanwhile.
          const booking = await client.query<{ unverified: boolean; due: boolean }>(
            `SELECT booking.booking_metadata->>'airbnbMoneyStatus'='unverified' AS unverified,
               ${REMINDER_DUE} AS due
             FROM platform.jobs job JOIN booking.guest_bookings booking
               ON booking.id::text=job.resource_id AND booking.property_id=job.property_id
             WHERE job.id=$1::uuid FOR SHARE OF booking`,
            [job.id],
          );
          if (booking.rows[0]?.unverified) throw new Error("booking_amount_unverified");
          due = !reminder || booking.rows[0]?.due === true;
          if (due) await delivery.send(input);
          await client.query("COMMIT");
        } catch (error) {
          await client.query("ROLLBACK");
          throw error;
        } finally {
          client.release();
        }
        const done = due
          ? await finishBookingEmailJob(pool, job, startedAt)
          : await cancelBookingEmailJob(pool, job, startedAt);
        if (done) processed += 1;
      } catch {
        if (await failBookingEmailJob(pool, job, startedAt)) failed += 1;
      }
    }
    return { processed, failed };
  } finally {
    if (ownsPool) await pool.end?.();
  }
}

async function claimBookingEmailJob(
  pool: BookingEmailPool,
  workerId: string,
): Promise<BookingEmailJob | null> {
  const result = await pool.query<BookingEmailJob>(
    `UPDATE platform.jobs job
     SET status = 'running',
         attempts_count = attempts_count + 1,
         locked_at = now(),
         locked_by = $3,
         updated_at = now()
     WHERE job.id = (
       SELECT id
       FROM platform.jobs
       WHERE queue_name = $1
         AND job_type = ANY($2::text[])
         AND (
           status = 'pending'
           OR (status = 'running' AND locked_at < now() - interval '5 minutes')
         )
         AND run_after <= now()
         AND attempts_count < max_attempts
       ORDER BY priority DESC, created_at
       FOR UPDATE SKIP LOCKED
       LIMIT 1
     )
     RETURNING job.id::text AS id,
       job.job_key AS "jobKey",
       job.attempts_count AS "attemptsCount",
       job.locked_by AS "workerId",
       job.payload`,
    [BOOKING_EMAIL_QUEUE, BOOKING_LIFECYCLE_EMAIL_JOB_TYPES, workerId],
  );
  const job = result.rows[0] ?? null;
  if (job) {
    await pool.query(
      `UPDATE platform.job_attempts
       SET status = 'timed_out', finished_at = now(),
           duration_ms = GREATEST(
             0,
             floor(extract(epoch FROM (now() - started_at)) * 1000)
           )::integer,
           error_type = 'worker_timeout', error_message = 'Worker lease expired.'
       WHERE job_id = $1::uuid
         AND attempt_number < $2
         AND status = 'running'`,
      [job.id, job.attemptsCount],
    );
    await pool.query(
      `INSERT INTO platform.job_attempts (
         job_id, attempt_number, status, worker_id, started_at
       )
       VALUES ($1::uuid, $2, 'running', $3, now())
       ON CONFLICT (job_id, attempt_number) DO NOTHING`,
      [job.id, job.attemptsCount, workerId],
    );
  }
  return job;
}

/** VAY-2099: `${origin}/bookings/<id>?property=<id>` for a job that names its PMS booking page
 * (jobs queued before the hotel was added have no `?property=`); nothing without an origin (local
 * runs) or a well-formed path. */
function pmsBookingLink(origin: string | undefined, path: unknown): string | null {
  if (
    !origin ||
    typeof path !== "string" ||
    !/^\/bookings\/[A-Za-z0-9_-]+(\?property=[A-Za-z0-9_-]+)?$/.test(path)
  )
    return null;
  try {
    return new URL(path, origin).toString();
  } catch {
    return null;
  }
}

function emailInput(job: BookingEmailJob): Parameters<BookingEmailDelivery["send"]>[0] {
  const to = requiredText(job.payload["to"], "recipient");
  const subject = requiredText(job.payload["subject"], "subject");
  const text = requiredText(job.payload["text"], "body");
  // Persisted at enqueue time: retries of older jobs must keep their original provider body.
  return {
    to,
    subject,
    text,
    idempotencyKey: job.jobKey,
    ...(job.payload["emailProduct"] === "booking" ? { emailProduct: "booking" as const } : {}),
  };
}

async function finishBookingEmailJob(
  pool: BookingEmailPool,
  job: BookingEmailJob,
  startedAt: number,
): Promise<boolean> {
  const result = await pool.query<{ id: string }>(
    `WITH completed_attempt AS (
       UPDATE platform.job_attempts
       SET status = 'succeeded', finished_at = now(), duration_ms = $3
       WHERE job_id = $1::uuid AND attempt_number = $2
         AND status = 'running'
         AND worker_id = $5
       RETURNING id
     ), completed_job AS (
       UPDATE platform.jobs
       SET status = 'succeeded', finished_at = now(), locked_at = NULL, locked_by = NULL,
           updated_at = now()
       WHERE id = $1::uuid
         AND status = 'running'
         AND locked_by = $5
         AND attempts_count = $2
         AND EXISTS (SELECT 1 FROM completed_attempt)
       RETURNING *
     )
     INSERT INTO platform.product_audit_events (
       audit_key, product, action, action_version, occurred_at,
       tenant_scope, property_id, actor_type, actor_user_id,
       target_resource_product, target_resource_type, target_resource_id,
       job_id, correlation_id, redacted_payload, private_payload,
       audit_metadata, retention_class, privacy_scope
     )
     SELECT
       $4, 'booking', CASE WHEN job.payload ? 'resentByUserId'
         THEN 'booking.confirmation.resent' ELSE 'booking.notification.delivery_succeeded' END, 1, now(),
       job.tenant_scope, job.property_id,
       CASE WHEN job.payload ? 'resentByUserId' THEN 'user' ELSE 'system' END,
       (job.payload ->> 'resentByUserId')::uuid,
       job.resource_product, job.resource_type, job.resource_id,
       job.id, job.correlation_id,
       jsonb_build_object('outcome', 'succeeded', 'attemptNumber', $2::integer,
         'description', CASE WHEN job.payload ? 'resentByUserId' THEN 'Confirmation email resent by staff' END),
       '{}'::jsonb,
       jsonb_build_object('jobType', job.job_type, 'queueName', job.queue_name),
       'guest_pii', 'confidential'
     FROM completed_job job
     CROSS JOIN completed_attempt
     ON CONFLICT (product, audit_key) DO NOTHING
     RETURNING id::text AS id`,
    [
      job.id,
      job.attemptsCount,
      Date.now() - startedAt,
      deliveryAuditKey(job, "succeeded"),
      job.workerId,
    ],
  );
  return result.rows.length > 0;
}

async function failBookingEmailJob(
  pool: BookingEmailPool,
  job: BookingEmailJob,
  startedAt: number,
): Promise<boolean> {
  const message = "Booking email delivery failed.";
  const result = await pool.query<{ id: string }>(
    `WITH failed_attempt AS (
       UPDATE platform.job_attempts
       SET status = 'failed', finished_at = now(), duration_ms = $3,
           error_type = 'delivery_error', error_message = $4,
           retry_after = now() + interval '30 seconds'
       WHERE job_id = $1::uuid AND attempt_number = $2
         AND status = 'running'
         AND worker_id = $6
       RETURNING id
     ), failed_job AS (
       UPDATE platform.jobs
       SET status = CASE WHEN attempts_count >= max_attempts THEN 'dead_lettered' ELSE 'pending' END,
           run_after = now() + interval '30 seconds',
           finished_at = CASE WHEN attempts_count >= max_attempts THEN now() ELSE NULL END,
           locked_at = NULL, locked_by = NULL, updated_at = now(),
           job_metadata = COALESCE(job_metadata, '{}'::jsonb)
             || jsonb_build_object('lastError', $4::text)
       WHERE id = $1::uuid
         AND status = 'running'
         AND locked_by = $6
         AND attempts_count = $2
         AND EXISTS (SELECT 1 FROM failed_attempt)
       RETURNING *
     ), dead_letter AS (
       INSERT INTO platform.dead_letter_events (
         source_kind, job_id, job_attempt_id, tenant_scope, property_id,
         resource_product, resource_type, resource_id, correlation_id,
         idempotency_key_hash, reason_code, failure_summary, failure_payload
       )
       SELECT
         'job', job.id, attempt.id, job.tenant_scope, job.property_id,
         job.resource_product, job.resource_type, job.resource_id, job.correlation_id,
         job.idempotency_key_hash, 'booking_email_delivery_exhausted', $4,
         jsonb_build_object('attemptNumber', $2, 'jobType', job.job_type)
       FROM failed_job job
       CROSS JOIN failed_attempt attempt
       WHERE job.status = 'dead_lettered'
       RETURNING id
     )
     INSERT INTO platform.product_audit_events (
       audit_key, product, action, action_version, occurred_at,
       tenant_scope, property_id, actor_type,
       target_resource_product, target_resource_type, target_resource_id,
       job_id, correlation_id, redacted_payload, private_payload,
       audit_metadata, retention_class, privacy_scope
     )
     SELECT
       $5, 'booking', 'booking.notification.delivery_failed', 1, now(),
       job.tenant_scope, job.property_id, 'system',
       job.resource_product, job.resource_type, job.resource_id,
       job.id, job.correlation_id,
       jsonb_build_object('outcome', 'failed', 'attemptNumber', $2::integer),
       jsonb_build_object('error', $4::text),
       jsonb_build_object(
         'jobType', job.job_type,
         'queueName', job.queue_name,
         'deadLettered', job.status = 'dead_lettered'
       ),
       'guest_pii', 'confidential'
     FROM failed_job job
     ON CONFLICT (product, audit_key) DO NOTHING
     RETURNING id::text AS id`,
    [
      job.id,
      job.attemptsCount,
      Date.now() - startedAt,
      message,
      deliveryAuditKey(job, "failed"),
      job.workerId,
    ],
  );
  return result.rows.length > 0;
}

async function reminderDue(pool: BookingEmailPool, jobId: string): Promise<boolean> {
  const result = await pool.query<{ due: boolean }>(
    `SELECT ${REMINDER_DUE} AS due
     FROM platform.jobs job JOIN booking.guest_bookings booking
       ON booking.id::text=job.resource_id AND booking.property_id=job.property_id
     WHERE job.id=$1::uuid`,
    [jobId],
  );
  return result.rows[0]?.due === true;
}

/** A job that is no longer worth sending ends canceled, audited as skipped; nothing is retried. */
async function cancelBookingEmailJob(
  pool: BookingEmailPool,
  job: BookingEmailJob,
  startedAt: number,
): Promise<boolean> {
  const result = await pool.query<{ id: string }>(
    `WITH canceled_attempt AS (
       UPDATE platform.job_attempts
       SET status = 'canceled', finished_at = now(), duration_ms = $3,
           error_type = 'not_due', error_message = 'Payment reminder no longer due.'
       WHERE job_id = $1::uuid AND attempt_number = $2
         AND status = 'running'
         AND worker_id = $5
       RETURNING id
     ), canceled_job AS (
       UPDATE platform.jobs
       SET status = 'canceled', finished_at = now(), locked_at = NULL, locked_by = NULL,
           updated_at = now()
       WHERE id = $1::uuid
         AND status = 'running'
         AND locked_by = $5
         AND attempts_count = $2
         AND EXISTS (SELECT 1 FROM canceled_attempt)
       RETURNING *
     )
     INSERT INTO platform.product_audit_events (
       audit_key, product, action, action_version, occurred_at,
       tenant_scope, property_id, actor_type,
       target_resource_product, target_resource_type, target_resource_id,
       job_id, correlation_id, redacted_payload, private_payload,
       audit_metadata, retention_class, privacy_scope
     )
     SELECT
       $4, 'booking', 'booking.notification.delivery_skipped', 1, now(),
       job.tenant_scope, job.property_id, 'system',
       job.resource_product, job.resource_type, job.resource_id,
       job.id, job.correlation_id,
       jsonb_build_object('outcome', 'skipped', 'reason', 'payment_no_longer_due',
         'attemptNumber', $2::integer),
       '{}'::jsonb,
       jsonb_build_object('jobType', job.job_type, 'queueName', job.queue_name),
       'guest_pii', 'confidential'
     FROM canceled_job job
     CROSS JOIN canceled_attempt
     ON CONFLICT (product, audit_key) DO NOTHING
     RETURNING id::text AS id`,
    [
      job.id,
      job.attemptsCount,
      Date.now() - startedAt,
      deliveryAuditKey(job, "skipped"),
      job.workerId,
    ],
  );
  return result.rows.length > 0;
}

function deliveryAuditKey(job: BookingEmailJob, outcome: "succeeded" | "failed" | "skipped") {
  return `booking.email.delivery:${job.id}:attempt:${job.attemptsCount}:${outcome}`;
}

function requiredText(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`Booking email ${label} is missing.`);
  }
  return value.trim();
}
