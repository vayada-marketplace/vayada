import type { RequestContext } from "@vayada/backend-auth";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";

import type { PmsInboxReplyError, PmsInboxReplyPort } from "./domains/pmsInbox.js";
import type {
  PmsInboxReplyDraftError,
  PmsInboxReplyDraftPort,
} from "./domains/pmsInboxReplyDrafts.js";
import { IdempotencyKeyConflictError } from "./domains/retrySafeWrite.js";
import {
  registerPmsOperationsRoutes,
  type PmsOperationsReadRepository,
} from "./routes/pmsOperations.js";

// VAY-2527 (decision 250): only an AI change saves a reply draft; a person or Undo discards it; only
// a person sends a reply. VAY-2532: and the AI change a person said Yes to (the reply command checks
// the operation inside its transaction).
const propertyId = "25270000-0000-4000-8000-000000000001";
const threadId = "25270000-0000-4000-8000-000000000002";
const organizationId = "25270000-0000-4000-8000-000000000003";
const actorId = "25270000-0000-4000-8000-000000000004";
const draftId = "25270000-0000-4000-8000-000000000005";
const operationId = "25270000-0000-4000-8000-000000000006";
const base = `/properties/${propertyId}/messaging/threads/${threadId}`;

type Delegation = { access: "read" | "change"; toolCallId: string } | undefined;

type Calls = { save: unknown[]; discard: unknown[]; reply: unknown[] };
let app: FastifyInstance | null = null;
let calls: Calls = { save: [], discard: [], reply: [] };
afterEach(async () => {
  await app?.close();
  app = null;
});

async function testApp(
  delegation: Delegation,
  saveRefusal?: PmsInboxReplyDraftError | "key",
  replyRefusal?: PmsInboxReplyError,
) {
  calls = { save: [], discard: [], reply: [] };
  const instance = Fastify({ logger: false });
  instance.decorateRequest("authContext", null);
  instance.addHook("onRequest", async (request) => {
    request.authContext = {
      actor: { internalUserId: actorId, status: "active" },
      selectedOrganization: { organizationId, kind: "hotel_group", status: "active" },
      membership: {
        membershipId: "25270000-0000-4000-8000-000000000007",
        roleKey: "hotel_owner",
        status: "active",
        permissions: ["pms.inbox.read", "pms.inbox.reply"],
        propertyAccess: {
          mode: "all",
          roleKey: "hotel_owner",
          accessOrigin: "agency",
          assignedPropertyIds: [],
        },
      },
      entitlements: [
        {
          product: "pms",
          key: "property-management",
          status: "active",
          resource: { product: "pms", resourceType: "pms_property", resourceId: propertyId },
        },
      ],
      linkedResources: [
        ["pms", "pms_property"],
        ["hotel_catalog", "property"],
      ].map(([product, resourceType]) => ({
        product,
        resourceType,
        resourceId: propertyId,
        relationship: "owner",
        status: "active",
      })),
      audit: {
        requestId: "request-1",
        correlationId: `op_${operationId}`,
        source: delegation ? "agent" : "api",
        receivedAt: "2026-12-07T10:00:00.000Z",
      },
      ...(delegation ? { delegation: { channel: "mcp", ...delegation } } : {}),
    } as unknown as RequestContext;
  });
  const draftPort: PmsInboxReplyDraftPort = {
    async find() {
      return null;
    },
    async save(input) {
      calls.save.push(input);
      if (saveRefusal === "key") throw new IdempotencyKeyConflictError();
      if (saveRefusal) return { ok: false, error: saveRefusal };
      return {
        ok: true,
        replayed: false,
        value: {
          propertyId: input.propertyId,
          threadId: input.threadId,
          draftId,
          createdAt: "2026-12-07T10:00:00.000Z",
        },
      };
    },
    async discard(input) {
      calls.discard.push(input);
      return {
        ok: true,
        replayed: false,
        value: {
          propertyId: input.propertyId,
          threadId: input.threadId,
          draftId: input.draftId,
          discarded: true,
        },
      };
    },
  };
  const replyPort: PmsInboxReplyPort = {
    async reply(input) {
      calls.reply.push(input);
      if (replyRefusal) return { ok: false, error: replyRefusal };
      return {
        ok: true,
        value: {
          propertyId: input.propertyId,
          threadId: input.threadId,
          messageId: "25270000-0000-4000-8000-000000000008",
          threadVersion: input.expectedThreadVersion + 1,
          delivery: {
            state: "queued",
            channel: "email",
            reasonCode: null,
            providerAcknowledgedAt: null,
            origin: "vayada",
          },
          acceptedAt: "2026-12-07T10:00:00.000Z",
        },
      };
    },
  };
  await instance.register(registerPmsOperationsRoutes, {
    repository: {} as PmsOperationsReadRepository,
    inboxReplyDraftPort: draftPort,
    inboxReplyPort: replyPort,
    propertyAccessRepository: {
      async findMembershipPropertyScope() {
        return null;
      },
    },
  });
  return instance;
}

const change: Delegation = { access: "change", toolCallId: `op_${operationId}` };
const post = (url: string, payload: unknown, key = "key-1") =>
  app!.inject({
    method: "POST",
    url,
    headers: { "idempotency-key": key },
    payload: payload as never,
  });

describe("AI reply draft routes (VAY-2527)", () => {
  it("lets the AI change save a draft for the person it acts for, once per key", async () => {
    app = await testApp(change);
    const saved = await post(`${base}/reply-draft`, {
      text: "  Your pickup is booked.  ",
      expectedThreadVersion: 4,
    });
    expect(saved.statusCode).toBe(201);
    expect(saved.json()).toMatchObject({
      contractVersion: "native-guest-inbox.v2",
      propertyId,
      threadId,
      draftId,
      replayed: false,
    });
    expect(calls.save).toEqual([
      expect.objectContaining({
        propertyId,
        threadId,
        text: "Your pickup is booked.",
        expectedThreadVersion: 4,
        madeForUserId: actorId,
        aiOperationId: operationId,
        write: expect.objectContaining({ idempotencyKey: "key-1", source: "agent" }),
      }),
    ]);
  });

  it("refuses a save from anyone but the AI change", async () => {
    for (const delegation of [
      undefined,
      { access: "read", toolCallId: `op_${operationId}` },
      { access: "change", toolCallId: "call-1" },
    ] as const) {
      app = await testApp(delegation);
      const refused = await post(`${base}/reply-draft`, { text: "Hi", expectedThreadVersion: 4 });
      expect(refused.statusCode).toBe(403);
      expect(refused.json()).toMatchObject({ code: "ai_changes_only" });
      expect(calls.save).toEqual([]);
      await app.close();
      app = null;
    }
  });

  it("maps the store's refusals and a reused key", async () => {
    for (const [refusal, statusCode, code] of [
      [
        { code: "thread_version_conflict", message: "Changed.", currentVersion: 5 },
        409,
        "thread_version_conflict",
      ],
      [{ code: "reply_draft_exists", message: "Waits." }, 409, "reply_draft_exists"],
      [{ code: "reply_not_possible", message: "Instagram." }, 409, "reply_not_possible"],
      [{ code: "thread_not_found", message: "Gone." }, 404, "thread_not_found"],
      ["key", 409, "idempotency_conflict"],
    ] as const) {
      app = await testApp(change, refusal);
      const response = await post(`${base}/reply-draft`, { text: "Hi", expectedThreadVersion: 4 });
      expect(response.statusCode).toBe(statusCode);
      expect(response.json()).toMatchObject({ code });
      if (code === "thread_version_conflict")
        expect(response.json()).toMatchObject({ details: { currentVersion: 5 } });
      await app.close();
      app = null;
    }
  });

  it("lets a person or the AI change's Undo discard, not an AI read", async () => {
    for (const [delegation, statusCode] of [
      [undefined, 200],
      [change, 200],
      [{ access: "read", toolCallId: "call-1" }, 403],
    ] as const) {
      app = await testApp(delegation);
      const response = await post(`${base}/reply-draft/discard`, { draftId });
      expect(response.statusCode).toBe(statusCode);
      expect(calls.discard).toHaveLength(statusCode === 200 ? 1 : 0);
      await app.close();
      app = null;
    }
  });

  const message = { expectedThreadVersion: 4, text: "Hello", attachmentMediaIds: [] };

  it("lets only a person, or an AI change's run, send a reply", async () => {
    for (const delegation of [
      { access: "read", toolCallId: "call-1" },
      { access: "read", toolCallId: `op_${operationId}` },
      { access: "change", toolCallId: "call-1" },
    ] as const) {
      app = await testApp(delegation);
      const response = await post(`${base}/messages`, message);
      expect(response.statusCode).toBe(403);
      expect(response.json()).toMatchObject({ code: "delegation_refused" });
      expect(calls.reply).toEqual([]);
      await app.close();
      app = null;
    }
  });

  it("hands an AI change's run to the reply command with its operation and limits (VAY-2532)", async () => {
    app = await testApp(change);
    const sent = await post(`${base}/messages`, message);
    expect(sent.statusCode, sent.body).toBe(202);
    expect(calls.reply).toEqual([
      expect.objectContaining({
        propertyId,
        threadId,
        text: "Hello",
        aiOperationId: operationId,
        narrowing: { access: "change", propertyIds: [propertyId] },
      }),
    ]);
    await app.close();
    // A person's reply carries neither.
    app = await testApp(undefined);
    expect((await post(`${base}/messages`, message)).statusCode).toBe(202);
    expect(calls.reply).toEqual([
      expect.objectContaining({ aiOperationId: null, narrowing: null }),
    ]);
  });

  it("answers the reply command's refusals of an AI change (VAY-2532)", async () => {
    for (const [code, statusCode, category] of [
      ["delegation_refused", 403, "authorization"],
      ["ai_draft_waiting", 409, "conflict"],
      ["message_contact", 422, "validation"],
      ["message_link_or_bank", 422, "validation"],
      ["other_booking_details", 422, "validation"],
    ] as const) {
      app = await testApp(change, undefined, { code, message: "Not sent." });
      const response = await post(`${base}/messages`, message);
      expect(response.statusCode).toBe(statusCode);
      expect(response.json()).toMatchObject({ code, category, message: "Not sent." });
      await app.close();
      app = null;
    }
  });
});
