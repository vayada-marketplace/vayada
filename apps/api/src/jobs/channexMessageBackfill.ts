import { createHash, randomUUID } from "node:crypto";
import pg from "pg";

import {
  ChannexMessageFailure,
  fetchChannexThreadMetadata,
  mergeThreadMetadata,
  parseChannexApiMessage,
  persistChannexMessage,
  type Message,
} from "./channexMessages.js";

// VAY-2605 (decision 264): one-off import of the older Booking.com and Airbnb conversations of
// current and upcoming stays into the PMS Inbox. Channex is only read. Each message goes through the
// webhook import's own projection in history mode: a new conversation starts done, and no message
// changes a conversation's unread count or attention state. Nothing is sent to a guest.
// The plan is read-only; the apply re-plans and refuses unless the plan SHA-256 is the same.

const PAGE_LIMIT = 100;
const MAX_PAGES = 50;
const APPROVAL_REF = /^[A-Za-z0-9][A-Za-z0-9._:-]{1,63}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export class ChannexMessageBackfillRefusal extends Error {
  constructor(
    readonly code: string,
    readonly ref?: string,
  ) {
    super(code);
  }
}

export type ChannexMessageBackfillArgs = {
  approvalRef: string;
  departingFrom: string;
  propertyIds: string[];
  applyPlanSha256: string | null;
};

export function parseChannexMessageBackfillArgs(
  argv: readonly string[],
): ChannexMessageBackfillArgs {
  let approvalRef: string | null = null;
  let departingFrom: string | null = null;
  let applyPlanSha256: string | null = null;
  const propertyIds: string[] = [];
  for (let index = 0; index < argv.length; index += 2) {
    const flag = argv[index];
    const value = argv[index + 1];
    if (value === undefined) throw new ChannexMessageBackfillRefusal("arguments_invalid");
    if (flag === "--approval-ref" && approvalRef === null && APPROVAL_REF.test(value))
      approvalRef = value;
    else if (flag === "--departing-from" && departingFrom === null && validDate(value))
      departingFrom = value;
    else if (flag === "--property-id" && UUID.test(value) && !propertyIds.includes(value))
      propertyIds.push(value);
    else if (flag === "--apply" && applyPlanSha256 === null && SHA256.test(value))
      applyPlanSha256 = value;
    else throw new ChannexMessageBackfillRefusal("arguments_invalid");
  }
  if (!approvalRef || !departingFrom || propertyIds.length === 0 || propertyIds.length > 10)
    throw new ChannexMessageBackfillRefusal("arguments_invalid");
  return { approvalRef, departingFrom, propertyIds: propertyIds.sort(), applyPlanSha256 };
}

export type ChannexMessageBackfillSource = {
  apiBaseUrl: string;
  apiKey: string;
  fetch?: typeof fetch;
  /** Pause between Channex reads, to stay well inside Channex's rate limit. */
  pauseMs?: number;
};

type PlannedThread = {
  propertyId: string;
  providerPropertyId: string;
  threadId: string;
  inInbox: boolean;
  linkedToPmsBooking: boolean;
  messages: Message[];
};

type PropertySummary = {
  propertyId: string;
  bookingsDepartingFrom: number;
  threadsSelected: number;
  threadsInInbox: number;
  threadsToCreate: number;
  threadsLinkedToPmsBooking: number;
  messagesToInsert: number;
  inbound: number;
  outbound: number;
  messagesAlreadyInInbox: number;
  attachmentOnlySkipped: number;
  attachmentsNotCopied: number;
  unsupportedSkipped: number;
};

export type ChannexMessageBackfillPlan = {
  planSha256: string;
  departingFrom: string;
  threads: PlannedThread[];
  properties: PropertySummary[];
};

export async function planChannexMessageBackfill(input: {
  pool: pg.Pool;
  source: ChannexMessageBackfillSource;
  propertyIds: readonly string[];
  departingFrom: string;
}): Promise<ChannexMessageBackfillPlan> {
  const reader = channexReader(input.source);
  const threads: PlannedThread[] = [];
  const properties: PropertySummary[] = [];
  for (const propertyId of [...input.propertyIds].sort()) {
    const connection = await readOnly(input.pool, (client) =>
      client.query<{ id: string; providerPropertyId: string }>(
        `SELECT id::text, external_property_id AS "providerPropertyId"
         FROM pms.channel_connections
         WHERE property_id = $1::uuid AND provider = 'channex'
           AND connection_status IN ('connected', 'degraded') AND messaging_app_installed
         ORDER BY id LIMIT 2`,
        [propertyId],
      ),
    );
    if (connection.rows.length !== 1 || !connection.rows[0]!.providerPropertyId)
      throw new ChannexMessageBackfillRefusal("connection_not_ready", propertyId.slice(-8));
    const { id: connectionId, providerPropertyId } = connection.rows[0]!;

    const bookings = new Set<string>();
    for (const booking of await reader.list("bookings", {
      "filter[property_id]": providerPropertyId,
      "filter[departure_date][gte]": input.departingFrom,
    })) {
      const attributes = record(booking["attributes"]);
      const departure = text(attributes["departure_date"]);
      if (!departure || departure < input.departingFrom)
        throw new ChannexMessageBackfillRefusal("channex_booking_filter_ignored");
      if (text(attributes["status"]) !== "cancelled" && text(booking["id"]))
        bookings.add(text(booking["id"])!);
    }

    const selected: { threadId: string; bookingId: string }[] = [];
    for (const thread of await reader.list("message_threads", {
      "filter[property_id]": providerPropertyId,
    })) {
      const threadId = text(thread["id"]);
      const bookingId = text(
        record(record(record(thread["relationships"])["booking"])["data"])["id"],
      );
      if (threadId && bookingId && bookings.has(bookingId)) selected.push({ threadId, bookingId });
    }
    selected.sort((left, right) => left.threadId.localeCompare(right.threadId));

    const summary: PropertySummary = {
      propertyId,
      bookingsDepartingFrom: bookings.size,
      threadsSelected: selected.length,
      threadsInInbox: 0,
      threadsToCreate: 0,
      threadsLinkedToPmsBooking: 0,
      messagesToInsert: 0,
      inbound: 0,
      outbound: 0,
      messagesAlreadyInInbox: 0,
      attachmentOnlySkipped: 0,
      attachmentsNotCopied: 0,
      unsupportedSkipped: 0,
    };
    for (const { threadId, bookingId } of selected) {
      let metadata;
      try {
        metadata = await fetchChannexThreadMetadata(threadId, providerPropertyId, {
          apiBaseUrl: input.source.apiBaseUrl,
          apiKey: input.source.apiKey,
          ownsMutation: () => true,
          ...(input.source.fetch ? { fetch: input.source.fetch } : {}),
        });
      } catch (error) {
        throw new ChannexMessageBackfillRefusal(
          error instanceof ChannexMessageFailure ? error.code : "channex_read_failed",
          threadId.slice(-8),
        );
      }
      await reader.pause();
      const parsed: Message[] = [];
      for (const resource of await reader.list(
        `message_threads/${encodeURIComponent(threadId)}/messages`,
        {},
      )) {
        const attributes = record(resource["attributes"]);
        const attachments = Array.isArray(attributes["attachments"])
          ? attributes["attachments"]
          : [];
        // The one-off task has no media access, so attachment files are not copied: a message
        // that is only an attachment is left out, and a text with attachments keeps its text.
        if (attachments.length && !(text(attributes["message"]) ?? "")) {
          summary.attachmentOnlySkipped += 1;
          continue;
        }
        if (attachments.length) summary.attachmentsNotCopied += attachments.length;
        let message: Message;
        try {
          message = parseChannexApiMessage(
            { ...resource, attributes: { ...attributes, attachments: [] } },
            input.source.apiBaseUrl,
          );
        } catch (error) {
          if (!(error instanceof ChannexMessageFailure)) throw error;
          summary.unsupportedSkipped += 1;
          continue;
        }
        if (message.threadId !== threadId)
          throw new ChannexMessageBackfillRefusal("message_thread_mismatch", threadId.slice(-8));
        parsed.push(mergeThreadMetadata(message, metadata));
      }

      const known = await readOnly(input.pool, async (client) => {
        const thread = await client.query<{ id: string }>(
          `SELECT id::text FROM pms.message_threads
           WHERE property_id = $1::uuid AND source = 'channex' AND source_thread_id = $2`,
          [propertyId, threadId],
        );
        const messages = thread.rows[0]
          ? await client.query<{ sourceMessageId: string }>(
              `SELECT source_message_id AS "sourceMessageId" FROM pms.messages
               WHERE property_id = $1::uuid AND thread_id = $2::uuid`,
              [propertyId, thread.rows[0].id],
            )
          : { rows: [] };
        const mapping = await client.query(
          `SELECT 1 FROM pms.channel_booking_mappings
           WHERE property_id = $1::uuid AND connection_id = $2::uuid
             AND external_booking_id = $3 AND sync_status = 'active'
           LIMIT 1`,
          [propertyId, connectionId, bookingId],
        );
        return {
          inInbox: Boolean(thread.rows[0]),
          messageIds: new Set(messages.rows.map((row) => row.sourceMessageId)),
          linked: Boolean(mapping.rowCount),
        };
      });
      const messages = parsed
        .filter((message) => !known.messageIds.has(message.sourceMessageId))
        .sort(
          (left, right) =>
            left.sentAt.localeCompare(right.sentAt) ||
            left.sourceMessageId.localeCompare(right.sourceMessageId),
        );
      summary.messagesAlreadyInInbox += parsed.length - messages.length;
      if (known.inInbox) summary.threadsInInbox += 1;
      if (known.linked) summary.threadsLinkedToPmsBooking += 1;
      if (!messages.length) continue;
      if (!known.inInbox) summary.threadsToCreate += 1;
      summary.messagesToInsert += messages.length;
      summary.inbound += messages.filter((message) => message.direction === "inbound").length;
      summary.outbound += messages.filter((message) => message.direction === "outbound").length;
      threads.push({
        propertyId,
        providerPropertyId,
        threadId,
        inInbox: known.inInbox,
        linkedToPmsBooking: known.linked,
        messages,
      });
    }
    properties.push(summary);
  }
  // The SHA covers what the apply writes: which messages go into which conversation.
  const planSha256 = sha256(
    JSON.stringify({
      departingFrom: input.departingFrom,
      threads: threads.map((thread) => ({
        propertyId: thread.propertyId,
        providerPropertyId: thread.providerPropertyId,
        threadId: thread.threadId,
        messages: thread.messages.map((message) => message.sourceMessageId),
      })),
    }),
  );
  return { planSha256, departingFrom: input.departingFrom, threads, properties };
}

export function summarizeChannexMessageBackfillPlan(plan: ChannexMessageBackfillPlan) {
  const total = (key: keyof Omit<PropertySummary, "propertyId">) =>
    plan.properties.reduce((sum, property) => sum + property[key], 0);
  return {
    departingFrom: plan.departingFrom,
    properties: plan.properties,
    totals: {
      threadsSelected: total("threadsSelected"),
      threadsInInbox: total("threadsInInbox"),
      threadsToCreate: total("threadsToCreate"),
      threadsLinkedToPmsBooking: total("threadsLinkedToPmsBooking"),
      messagesToInsert: total("messagesToInsert"),
      inbound: total("inbound"),
      outbound: total("outbound"),
      messagesAlreadyInInbox: total("messagesAlreadyInInbox"),
      attachmentOnlySkipped: total("attachmentOnlySkipped"),
      attachmentsNotCopied: total("attachmentsNotCopied"),
      unsupportedSkipped: total("unsupportedSkipped"),
    },
  };
}

export type ChannexMessageBackfillProgress = {
  thread: string;
  inserted: number;
  duplicates: number;
};

export type ChannexMessageBackfillResult = {
  threadsCreated: number;
  threadsExtended: number;
  messagesInserted: number;
  duplicates: number;
};

export async function applyChannexMessageBackfill(input: {
  pool: pg.Pool;
  source: ChannexMessageBackfillSource;
  propertyIds: readonly string[];
  departingFrom: string;
  planSha256: string;
  onProgress?: (progress: ChannexMessageBackfillProgress) => void;
}): Promise<ChannexMessageBackfillResult> {
  const plan = await planChannexMessageBackfill(input);
  if (plan.planSha256 !== input.planSha256) throw new ChannexMessageBackfillRefusal("plan_changed");
  const runId = randomUUID();
  const result: ChannexMessageBackfillResult = {
    threadsCreated: 0,
    threadsExtended: 0,
    messagesInserted: 0,
    duplicates: 0,
  };
  for (const thread of plan.threads) {
    let inserted = 0;
    let duplicates = 0;
    for (const message of thread.messages) {
      const projection = await persistChannexMessage(
        input.pool,
        {
          propertyId: thread.propertyId,
          providerPropertyId: thread.providerPropertyId,
          correlationId: `vay-2605-backfill:${runId}`,
          causationId: runId,
          history: true,
        },
        message,
      );
      if (projection.outcome === "inserted") inserted += 1;
      else duplicates += 1;
    }
    if (inserted && thread.inInbox) result.threadsExtended += 1;
    else if (inserted) result.threadsCreated += 1;
    result.messagesInserted += inserted;
    result.duplicates += duplicates;
    input.onProgress?.({ thread: thread.threadId.slice(-8), inserted, duplicates });
  }
  return result;
}

function channexReader(source: ChannexMessageBackfillSource) {
  const request = source.fetch ?? fetch;
  const pauseMs = source.pauseMs ?? 0;
  const pause = () =>
    pauseMs > 0 ? new Promise<void>((resolve) => setTimeout(resolve, pauseMs)) : Promise.resolve();
  async function get(path: string, params: Record<string, string>) {
    const url = new URL(`/api/v1/${path}`, `${source.apiBaseUrl}/`);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    for (let attempt = 0; ; attempt += 1) {
      await pause();
      let response: Response;
      try {
        response = await request(url, {
          headers: { "user-api-key": source.apiKey, accept: "application/json" },
          redirect: "error",
          signal: AbortSignal.timeout(30_000),
        });
      } catch {
        throw new ChannexMessageBackfillRefusal("channex_unavailable");
      }
      if (response.status === 429 && attempt < 3) {
        await new Promise<void>((resolve) => setTimeout(resolve, pauseMs * 40 * (attempt + 1)));
        continue;
      }
      if (!response.ok)
        throw new ChannexMessageBackfillRefusal("channex_read_failed", String(response.status));
      return record(await response.json());
    }
  }
  return {
    pause,
    async list(path: string, params: Record<string, string>) {
      const items: Record<string, unknown>[] = [];
      for (let page = 1; page <= MAX_PAGES; page += 1) {
        const body = await get(path, {
          ...params,
          "pagination[page]": String(page),
          "pagination[limit]": String(PAGE_LIMIT),
        });
        const data = Array.isArray(body["data"]) ? body["data"].map(record) : [];
        items.push(...data);
        if (data.length < PAGE_LIMIT) return items;
      }
      throw new ChannexMessageBackfillRefusal("channex_too_many_pages", path.split("/")[0]);
    },
  };
}

async function readOnly<T>(pool: pg.Pool, read: (client: pg.PoolClient) => Promise<T>) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN TRANSACTION READ ONLY");
    return await read(client);
  } finally {
    await client.query("ROLLBACK").catch(() => undefined);
    client.release();
  }
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function validDate(value: string): boolean {
  if (!DATE.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}
