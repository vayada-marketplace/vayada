import { randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  createHotelSetupOrdinaryLoginFixture,
  type HotelSetupOrdinaryLoginFixture,
} from "../../hotelSetupOrdinaryLogin.fixture.js";
import { createPgAiActionLog } from "../actionLog/actionLog.js";
import { createPgConversationStore } from "../assistant/conversationStore.js";
import { requestContract } from "../assistant/requestContract.js";
import { createPgDailyCallCount } from "./aiCallLimits.js";
import { createPgAiSwitchAdmin, createPgAiSwitches } from "./aiSwitches.js";
import { createPgTurnsSince } from "./turnLimit.js";

/**
 * VAY-2510: staff's AI switches (migration 0559), the day's AI calls from the action log and the
 * person's questions today, on real PostgreSQL with the ordinary API login as in production.
 */
const url = process.env["TEST_DATABASE_URL"];
const DAY = 24 * 60 * 60 * 1000;

describe.skipIf(!url)("AI switches and the day's counts on PostgreSQL (VAY-2510)", () => {
  let admin: pg.Client;
  let fixture: HotelSetupOrdinaryLoginFixture;
  let pool: pg.Pool;
  const testHotel = randomUUID();
  const otherHotel = randomUUID();
  const creator = randomUUID();
  const staff = randomUUID();
  const user = randomUUID();
  const property = randomUUID();
  let everyAccountBefore: { surface: string; state: string; reason: string }[] = [];

  const audit = () => {
    const requestId = randomUUID();
    return {
      actorUserId: staff,
      requestId,
      correlationId: requestId,
      requestedAt: new Date().toISOString(),
    };
  };

  beforeAll(async () => {
    admin = new pg.Client({ connectionString: url });
    await admin.connect();
    for (const [id, kind] of [
      [testHotel, "hotel_group"],
      [otherHotel, "hotel_group"],
      [creator, "creator_workspace"],
    ] as const)
      await admin.query(
        `INSERT INTO identity.organizations (id, kind, name, slug, workos_org_id)
         VALUES ($1::uuid, $2, 'VAY-2510 account', $1::text, 'wk-org-' || $1::text)`,
        [id, kind],
      );
    for (const id of [staff, user])
      await admin.query(
        "INSERT INTO identity.users (id, email, name, status) VALUES ($1::uuid, $2, 'VAY-2510', 'active')",
        [id, `vay2510-${id}@example.test`],
      );
    await admin.query(
      "INSERT INTO hotel_catalog.properties (id, public_id, display_name) VALUES ($1::uuid, $2, 'Hotel Alpenrose')",
      [property, `vay-2510-${property}`],
    );
    const { rows } = await admin.query<{ surface: string; state: string; reason: string }>(
      "SELECT surface, state, reason FROM platform.ai_switches WHERE organization_id IS NULL",
    );
    everyAccountBefore = rows;
    fixture = await createHotelSetupOrdinaryLoginFixture(admin, url!);
    pool = new pg.Pool({ connectionString: fixture.connectionString, max: 4 });
  });

  afterAll(async () => {
    await pool?.end();
    await fixture?.drop();
    if (!admin) return;
    for (const row of everyAccountBefore)
      await admin.query(
        `UPDATE platform.ai_switches SET state = $2, reason = $3, updated_by_user_id = NULL
          WHERE organization_id IS NULL AND surface = $1`,
        [row.surface, row.state, row.reason],
      );
    await admin.query(
      "UPDATE platform.ai_switches SET updated_by_user_id = NULL WHERE updated_by_user_id = $1::uuid",
      [staff],
    );
    // The audit table is append-only; only a replica session may clear test rows.
    await admin.query("BEGIN");
    await admin.query("SET LOCAL session_replication_role = replica");
    await admin.query("DELETE FROM platform.product_audit_events WHERE actor_user_id = $1::uuid", [
      staff,
    ]);
    await admin.query("DELETE FROM platform.ai_tool_calls WHERE user_id = $1::uuid", [user]);
    await admin.query("COMMIT");
    await admin.query("DELETE FROM platform.ai_conversations WHERE user_id = $1::uuid", [user]);
    await admin.query("DELETE FROM hotel_catalog.properties WHERE id = $1::uuid", [property]);
    await admin.query("DELETE FROM identity.organizations WHERE id = ANY($1::uuid[])", [
      [testHotel, otherHotel, creator],
    ]);
    await admin.query("DELETE FROM identity.users WHERE id = ANY($1::uuid[])", [[staff, user]]);
    await admin.end();
  });

  it("starts with every AI on, the in-app assistant on, AI apps off and AI changes off (0559, 0563)", () => {
    expect(Object.fromEntries(everyAccountBefore.map((row) => [row.surface, row.state]))).toEqual({
      all: "on",
      in_app: "on",
      mcp: "off",
      changes: "off",
    });
  });

  it("lets staff open AI apps for listed test accounts only, and records every change", async () => {
    const switches = createPgAiSwitches({ pool });
    const staffPage = createPgAiSwitchAdmin({ pool, switches });
    expect(await switches.isOn("mcp", testHotel)).toBe(false);

    await staffPage.set({
      surface: "mcp",
      organizationId: null,
      state: "listed",
      reason: "Test week 14-18 Dec",
      audit: audit(),
    });
    const listed = await staffPage.set({
      surface: "mcp",
      organizationId: testHotel,
      state: "listed",
      reason: "Our test hotel",
      audit: audit(),
    });
    expect(listed).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          surface: "mcp",
          organizationId: testHotel,
          state: "listed",
          accountName: "VAY-2510 account",
          reason: "Our test hotel",
        }),
      ]),
    );
    expect(await switches.isOn("mcp", testHotel)).toBe(true);
    expect(await switches.isOn("mcp", otherHotel)).toBe(false);
    expect(await switches.isOn("in_app", otherHotel)).toBe(true);

    // One account off for all AI, then its switch removed again.
    await staffPage.set({
      surface: "all",
      organizationId: testHotel,
      state: "off",
      reason: "Owner asked",
      audit: audit(),
    });
    expect(await switches.isOn("mcp", testHotel)).toBe(false);
    expect(await switches.isOn("in_app", testHotel)).toBe(false);
    await staffPage.set({
      surface: "all",
      organizationId: testHotel,
      state: null,
      reason: "Back on",
      audit: audit(),
    });
    expect(await switches.isOn("in_app", testHotel)).toBe(true);

    const { rows } = await admin.query<{
      organization_id: string | null;
      tenant_scope: string;
      redacted_payload: unknown;
      private_payload: unknown;
    }>(
      `SELECT organization_id::text, tenant_scope, redacted_payload, private_payload
         FROM platform.product_audit_events
        WHERE action = 'platform.ai.switch.set' AND actor_user_id = $1::uuid
        ORDER BY recorded_at, id`,
      [staff],
    );
    expect(rows).toHaveLength(4);
    expect(rows[0]).toMatchObject({
      organization_id: null,
      tenant_scope: "platform",
      redacted_payload: { surface: "mcp", from: "off", to: "listed" },
      private_payload: { reason: "Test week 14-18 Dec" },
    });
    expect(rows[3]).toMatchObject({
      organization_id: testHotel,
      redacted_payload: { surface: "all", from: "off", to: null },
    });
  });

  it("refuses a state a switch can't take, and an account that is not a hotel's", async () => {
    const staffPage = createPgAiSwitchAdmin({ pool });
    const change = { reason: "x", audit: audit() };
    expect(
      await staffPage.set({ ...change, surface: "mcp", organizationId: null, state: null }),
    ).toBe("invalid");
    expect(
      await staffPage.set({ ...change, surface: "mcp", organizationId: testHotel, state: "on" }),
    ).toBe("invalid");
    expect(
      await staffPage.set({ ...change, surface: "mcp", organizationId: creator, state: "off" }),
    ).toBe("unknown_account");
  });

  it("counts a connection's calls today from the action log", async () => {
    const log = createPgAiActionLog({ connectionString: "", pool });
    const connectionId = randomUUID();
    const today = new Date();
    const dayStart = new Date(today.getTime() - (today.getTime() % DAY));
    const entry = (occurredAt: Date, surface: "mcp" | "in_app", connection: string | null) =>
      log.record({
        occurredAt,
        organizationId: testHotel,
        userId: user,
        surface,
        client: "test_app",
        connectionId: connection,
        action: "rooms_list",
        group: "R1",
        outcome: "ok",
        latencyMs: 5,
        requestId: randomUUID(),
      });
    await entry(today, "mcp", connectionId);
    await entry(today, "mcp", connectionId);
    await entry(new Date(dayStart.getTime() - 60_000), "mcp", connectionId); // yesterday
    await entry(today, "mcp", randomUUID()); // another connection
    await entry(today, "in_app", null);
    const count = createPgDailyCallCount(pool);
    const caller = { organizationId: testHotel, userId: user };
    expect(await count({ ...caller, surface: "mcp", connectionId }, dayStart)).toBe(2);
    expect(await count({ ...caller, surface: "in_app", connectionId: null }, dayStart)).toBe(1);
  });

  it("counts a person's questions today across their chats", async () => {
    const store = createPgConversationStore({ pool });
    const contract = requestContract({
      route: { provider: "bedrock", region: "eu-west-1", model: "eu.anthropic.claude-sonnet-5-5" },
      systemPrompt: "You are vayada's assistant.",
      tools: [],
    });
    const owner = {
      organizationId: testHotel,
      propertyId: property,
      userId: user,
      app: "pms" as const,
    };
    for (const text of ["Arrivals today?", "Rooms out of order?"]) {
      const started = await store.startTurn({
        owner,
        contract,
        message: { role: "user", content: text },
      });
      if (started.status !== "started") throw new Error(started.status);
      await store.endTurn(started.turnId, { status: "done" });
    }
    const now = Date.now();
    const turnsSince = createPgTurnsSince(pool);
    expect(await turnsSince(user, new Date(now - (now % DAY)))).toBe(2);
    expect(await turnsSince(user, new Date(now + 60_000))).toBe(0);
    expect(await turnsSince(staff, new Date(now - (now % DAY)))).toBe(0);
  });

  // Last: its audit rows stay out of the audit count above.
  it("opens AI changes only where staff list the account for changes too (VAY-2528)", async () => {
    const switches = createPgAiSwitches({ pool });
    const staffPage = createPgAiSwitchAdmin({ pool, switches });
    const set = (
      surface: "mcp" | "changes",
      organizationId: string | null,
      state: "on" | "off" | "listed" | null,
    ) => staffPage.set({ surface, organizationId, state, reason: "VAY-2528", audit: audit() });
    await set("mcp", null, "on");
    expect(await switches.isOn("mcp", testHotel)).toBe(true);
    expect(await switches.changesState("mcp", testHotel)).toBe("off");
    await set("changes", null, "listed");
    await set("changes", testHotel, "listed");
    expect(await switches.changesState("mcp", testHotel)).toBe("on");
    expect(await switches.changesState("mcp", otherHotel)).toBe("off");
    // Reading stays as it was for the account that isn't listed for changes.
    expect(await switches.isOn("mcp", otherHotel)).toBe(true);
    await set("changes", testHotel, null);
    expect(await switches.changesState("mcp", testHotel)).toBe("off");
  });
});
