import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { MCP_GUEST_TEXT_GUARD_MS } from "../mcp/mcpChangePolicy.js";
import { createPgGuestDataReads, createPgGuestTextReads } from "./guestDataReads.js";
import { GUEST_DATA_ASK_FIRST_MS } from "./proposeChange.js";

// VAY-2635: a connection (or chat) counts as having read guest data when the action log has a
// sensitive read by the same person on it within the last 24 hours.
const URL = process.env["TEST_DATABASE_URL"];
const ORG = "26350000-0000-4000-8000-000000000001";
const PERSON = "26350000-0000-4000-8000-000000000002";
const OTHER_PERSON = "26350000-0000-4000-8000-000000000003";
const CONNECTION = "26350000-0000-4000-8000-000000000004";
const OTHER_CONNECTION = "26350000-0000-4000-8000-000000000005";
const CHAT = "26350000-0000-4000-8000-000000000006";

describe.skipIf(!URL)("guest data reads (PostgreSQL)", () => {
  const admin = new pg.Client({
    connectionString: URL ?? "postgresql://integration-test-disabled",
  });
  const pool = new pg.Pool({
    connectionString: URL ?? "postgresql://integration-test-disabled",
    max: 2,
  });
  const read = createPgGuestDataReads(pool);
  const since = () => new Date(Date.now() - GUEST_DATA_ASK_FIRST_MS);
  const mcp = (over: Partial<Parameters<typeof read>[0]> = {}) =>
    read({
      organizationId: ORG,
      userId: PERSON,
      surface: "mcp",
      connectionId: CONNECTION,
      conversationId: null,
      since: since(),
      ...over,
    });
  const logged = (row: {
    userId?: string;
    surface?: "mcp" | "in_app";
    connectionId?: string | null;
    conversationId?: string | null;
    sensitive: boolean;
    hoursAgo: number;
    kinds?: string[];
  }) =>
    admin.query(
      `INSERT INTO platform.ai_tool_calls
         (occurred_at, organization_id, user_id, surface, client, connection_id, conversation_id,
          action, action_group, outcome, latency_ms, sensitive, request_id, guest_data_kinds)
       VALUES (now() - make_interval(hours => $1), $2, $3, $4, 'test_app', $5, $6,
               'bookings_get', 'R1', 'ok', 5, $7, 'request-1', $8::text[])`,
      [
        row.hoursAgo,
        ORG,
        row.userId ?? PERSON,
        row.surface ?? "mcp",
        row.connectionId === undefined ? CONNECTION : row.connectionId,
        row.conversationId ?? null,
        row.sensitive,
        row.kinds ?? [],
      ],
    );

  beforeAll(async () => {
    if (!/(^|[_-])(test|verify)([_-]|$)/i.test(new globalThis.URL(URL!).pathname))
      throw new Error("Refusing to run guest data read tests outside a test database");
    await admin.connect();
    await admin.query(
      `INSERT INTO identity.organizations (id, kind, name, slug)
       VALUES ($1::uuid, 'hotel_group', 'VAY-2635', 'vay-2635-test')`,
      [ORG],
    );
    for (const [id, email] of [
      [PERSON, "vay2635@example.test"],
      [OTHER_PERSON, "vay2635-2@example.test"],
    ])
      await admin.query(`INSERT INTO identity.users (id, email) VALUES ($1, $2)`, [id, email]);
  });
  beforeEach(async () => {
    await admin.query(`DELETE FROM platform.ai_tool_calls WHERE organization_id = $1`, [ORG]);
  });
  afterAll(async () => {
    await admin.query(`DELETE FROM platform.ai_tool_calls WHERE organization_id = $1`, [ORG]);
    await admin.query(`DELETE FROM identity.users WHERE id = ANY($1::uuid[])`, [
      [PERSON, OTHER_PERSON],
    ]);
    await admin.query(`DELETE FROM identity.organizations WHERE id = $1`, [ORG]);
    await pool.end();
    await admin.end();
  });

  it("marks the person's connection after a sensitive read within 24 hours", async () => {
    expect(await mcp()).toBe(false);
    await logged({ sensitive: true, hoursAgo: 23 });
    expect(await mcp()).toBe(true);
  });

  it("leaves another connection, another person and a read without guest data unmarked", async () => {
    await logged({ sensitive: true, hoursAgo: 1, connectionId: OTHER_CONNECTION });
    await logged({ sensitive: true, hoursAgo: 1, userId: OTHER_PERSON });
    await logged({ sensitive: false, hoursAgo: 1 });
    expect(await mcp()).toBe(false);
    expect(await mcp({ connectionId: OTHER_CONNECTION })).toBe(true);
    expect(await mcp({ userId: OTHER_PERSON })).toBe(true);
  });

  it("lets the mark lapse after 24 hours", async () => {
    await logged({ sensitive: true, hoursAgo: 25 });
    expect(await mcp()).toBe(false);
  });

  it("marks an in-app chat by its conversation, and counts a change with no channel as read", async () => {
    await logged({
      sensitive: true,
      hoursAgo: 1,
      surface: "in_app",
      connectionId: null,
      conversationId: CHAT,
    });
    expect(await mcp({ surface: "in_app", connectionId: null, conversationId: CHAT })).toBe(true);
    // The MCP connection is a different channel: unmarked.
    expect(await mcp()).toBe(false);
    expect(await mcp({ connectionId: null })).toBe(true);
  });

  // VAY-2663: the MCP guard counts only guest-written text that reached the AI app.
  it("marks a connection for the guard only after guest-written text reached it", async () => {
    const guard = createPgGuestTextReads(pool);
    const text = (over: Partial<Parameters<typeof guard>[0]> = {}) =>
      guard({
        organizationId: ORG,
        userId: PERSON,
        surface: "mcp",
        connectionId: CONNECTION,
        conversationId: null,
        since: new Date(Date.now() - MCP_GUEST_TEXT_GUARD_MS),
        ...over,
      });
    await logged({ sensitive: true, hoursAgo: 1, kinds: ["guest_names", "finance"] });
    await logged({ sensitive: true, hoursAgo: 25, kinds: ["guest_text"] });
    await logged({
      sensitive: true,
      hoursAgo: 1,
      connectionId: OTHER_CONNECTION,
      kinds: ["guest_text"],
    });
    await logged({ sensitive: true, hoursAgo: 1, userId: OTHER_PERSON, kinds: ["guest_text"] });
    expect(await text()).toBe(false);
    expect(await text({ connectionId: OTHER_CONNECTION })).toBe(true);
    expect(await text({ userId: OTHER_PERSON })).toBe(true);
    await logged({ sensitive: true, hoursAgo: 23, kinds: ["guest_names", "guest_text"] });
    expect(await text()).toBe(true);
    // A change with no channel refuses.
    expect(await text({ connectionId: null })).toBe(true);
  });
});
