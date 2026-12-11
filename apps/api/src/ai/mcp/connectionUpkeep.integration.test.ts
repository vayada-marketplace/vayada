import { randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createHotelSetupOrdinaryLoginFixture,
  type HotelSetupOrdinaryLoginFixture,
} from "../../hotelSetupOrdinaryLogin.fixture.js";
import {
  createAiConnectionUpkeep,
  type AiConnectionOwnerEmailDelivery,
} from "./connectionUpkeep.js";
import { createPgAiConnectionStore, type AiConnectionStore } from "./connections.js";

const url = process.env["TEST_DATABASE_URL"];
const CLAUDE = "https://claude.ai/oauth/mcp-oauth-client-metadata";
const CHATGPT = "https://chatgpt.com/oauth/client.json";
const CLAUDE_CODE = "https://claude.ai/oauth/claude-code-client-metadata";

type Person = { id: string; workos: string; email: string };

// VAY-2513: the upkeep and the store run as `vayada_next_api_runtime` does in production, through
// the test login that mirrors its grants; the seed runs as the database owner.
describe.skipIf(!url)("AI connection upkeep on PostgreSQL (VAY-2513)", () => {
  const admin = new pg.Pool({ connectionString: url ?? "postgresql://disabled" });
  const prefix = `t2513u-${randomUUID().slice(0, 8)}`;
  const hotelA = randomUUID();
  const hotelB = randomUUID();
  const orgA = `org_${prefix}_a`;
  const orgB = `org_${prefix}_b`;
  const person = (name: string): Person => ({
    id: randomUUID(),
    workos: `user_${prefix}_${name}`,
    email: `${prefix}-${name}@example.test`,
  });
  const owner = person("owner");
  const owner2 = person("owner2");
  const formerOwner = person("former");
  const staff = [1, 2, 3, 4].map((n) => person(`staff${n}`));
  const staffB = person("staffb");
  const everyone = [owner, owner2, formerOwner, ...staff, staffB];
  const properties = [1, 2, 3, 4, 5].map(() => randomUUID());
  let fixture: HotelSetupOrdinaryLoginFixture;
  let runtime: pg.Pool;
  let store: AiConnectionStore & { close(): Promise<void> };
  let consent = 0;

  /** Says Yes for the person in the account, then makes the AI app's first call. */
  const connect = async (who: Person, organizationId: string, clientId = CLAUDE) => {
    consent += 1;
    // As WorkOS Standalone Connect issues them: our user id as `sub`, no account.
    const token = {
      subject: who.id,
      workosOrgId: null,
      clientId,
      consentId: `app_consent_${prefix}_${consent}`,
    };
    await store.approve({ organizationId, userId: who.id, workosUserId: who.workos });
    const result = await store.check(token);
    if (!result.ok) throw new Error(`not connected: ${result.reason}`);
    return { ...result.connection, token };
  };
  const statusOf = async (id: string) =>
    (
      await admin.query<{ status: string; revoked_reason: string | null; workos: boolean }>(
        `SELECT status, revoked_reason, workos_revoked_at IS NOT NULL AS workos
           FROM platform.ai_connections WHERE id = $1`,
        [id],
      )
    ).rows[0];

  beforeAll(async () => {
    for (const [id, suffix, workos] of [
      [hotelA, "a", orgA],
      [hotelB, "b", orgB],
    ] as const)
      await admin.query(
        `INSERT INTO identity.organizations (id, kind, name, slug, workos_org_id)
         VALUES ($1::uuid, 'hotel_group', $2, $2, $3)`,
        [id, `Hotel ${prefix} ${suffix}`, workos],
      );
    for (const who of everyone) {
      await admin.query(`INSERT INTO identity.users (id, email, name) VALUES ($1, $2, $3)`, [
        who.id,
        who.email,
        who === owner ? "Olivia Owner" : null,
      ]);
      await admin.query(
        `INSERT INTO identity.external_identities (user_id, provider, provider_user_id)
         VALUES ($1, 'workos', $2)`,
        [who.id, who.workos],
      );
    }
    for (const [org, who, role, status] of [
      [hotelA, owner, "hotel_owner", "active"],
      [hotelA, owner2, "hotel_owner", "active"],
      [hotelA, formerOwner, "hotel_owner", "inactive"],
      ...staff.map((who) => [hotelA, who, "front_desk", "active"] as const),
      [hotelB, staffB, "front_desk", "active"],
    ] as const)
      await admin.query(
        `INSERT INTO identity.organization_memberships
           (organization_id, user_id, status, role_key, access_origin, property_access_mode)
         VALUES ($1, $2, $3, $4, 'agency', 'all')`,
        [org, who.id, status, role],
      );
    for (const property of properties)
      await admin.query(
        `INSERT INTO hotel_catalog.properties (id, public_id, display_name) VALUES ($1::uuid, $2, $2)`,
        [property, `${prefix}-${property}`],
      );
    fixture = await createHotelSetupOrdinaryLoginFixture(admin, url!);
    runtime = new pg.Pool({ connectionString: fixture.connectionString });
    store = createPgAiConnectionStore({ connectionString: fixture.connectionString });
  });

  beforeEach(async () => {
    for (const table of [
      "ai_tool_calls",
      "ai_read_alerts",
      "ai_connect_approvals",
      "ai_connections",
      "ai_account_settings",
    ])
      await admin.query(`DELETE FROM platform.${table} WHERE organization_id = ANY($1::uuid[])`, [
        [hotelA, hotelB],
      ]);
    await admin.query(
      `UPDATE identity.organization_memberships
          SET status = CASE WHEN user_id = $2 THEN 'inactive' ELSE 'active' END,
              pms_access_enabled = true
        WHERE organization_id = ANY($1::uuid[])`,
      [[hotelA, hotelB], formerOwner.id],
    );
    await admin.query(
      `UPDATE identity.organizations SET status = 'active' WHERE id = ANY($1::uuid[])`,
      [[hotelA, hotelB]],
    );
    await admin.query(`UPDATE identity.users SET status = 'active' WHERE id = ANY($1::uuid[])`, [
      everyone.map((who) => who.id),
    ]);
  });

  afterAll(async () => {
    try {
      await store?.close();
      await runtime?.end();
      if (fixture) await fixture.drop();
      if (url) {
        await admin.query(
          `DELETE FROM platform.ai_tool_calls WHERE organization_id = ANY($1::uuid[])`,
          [[hotelA, hotelB]],
        );
        await admin.query(`DELETE FROM hotel_catalog.properties WHERE id = ANY($1::uuid[])`, [
          properties,
        ]);
        await admin.query(
          `DELETE FROM identity.organization_memberships WHERE organization_id = ANY($1::uuid[])`,
          [[hotelA, hotelB]],
        );
        await admin.query(`DELETE FROM identity.organizations WHERE id = ANY($1::uuid[])`, [
          [hotelA, hotelB],
        ]);
        const ids = everyone.map((who) => who.id);
        await admin.query(
          `DELETE FROM identity.external_identities WHERE user_id = ANY($1::uuid[])`,
          [ids],
        );
        await admin.query(`DELETE FROM identity.users WHERE id = ANY($1::uuid[])`, [ids]);
      }
    } finally {
      await admin.end();
    }
  });

  it("revokes for good the connections of people who left, lost PMS access or were suspended, and of closed accounts", async () => {
    const left = await connect(staff[0]!, hotelA);
    const suspended = await connect(staff[1]!, hotelA);
    const noPms = await connect(staff[2]!, hotelA);
    const kept = await connect(staff[3]!, hotelA);
    const expired = await connect(staff[3]!, hotelA, CHATGPT);
    const closed = await connect(staffB, hotelB);
    await admin.query(
      `UPDATE platform.ai_connections SET created_at = now() - interval '91 days' WHERE id = $1`,
      [expired.id],
    );
    await admin.query(
      `UPDATE identity.organization_memberships SET status = 'inactive'
        WHERE organization_id = $1 AND user_id = $2`,
      [hotelA, staff[0]!.id],
    );
    await admin.query(`UPDATE identity.users SET status = 'suspended' WHERE id = $1`, [
      staff[1]!.id,
    ]);
    await admin.query(
      `UPDATE identity.organization_memberships SET pms_access_enabled = false
        WHERE organization_id = $1 AND user_id = $2`,
      [hotelA, staff[2]!.id],
    );
    await admin.query(`UPDATE identity.organizations SET status = 'archived' WHERE id = $1`, [
      hotelB,
    ]);
    // Refused at once by the per-call check, before any sweep.
    expect(await store.check(noPms.token)).toEqual({ ok: false, reason: "no_access" });

    const result = await createAiConnectionUpkeep({ pool: runtime })();
    // Other suites in the same database may leave rows; these five are the ones that count.
    expect(result.offboarded).toBeGreaterThanOrEqual(5);
    expect(result.failed).toEqual([]);
    for (const gone of [left, suspended, noPms, closed])
      expect(await statusOf(gone.id)).toMatchObject({
        status: "revoked",
        revoked_reason: "offboarded",
      });
    expect(await statusOf(kept.id)).toMatchObject({ status: "active" });
    // Past 90 days: ended by vayada, so its WorkOS grant gets cleared too.
    expect(await statusOf(expired.id)).toMatchObject({
      status: "revoked",
      revoked_reason: "vayada",
    });

    // Re-added: the old AI app stays refused; only a new Yes on the connect page brings it back.
    await admin.query(
      `UPDATE identity.organization_memberships SET status = 'active'
        WHERE organization_id = $1 AND user_id = $2`,
      [hotelA, staff[0]!.id],
    );
    expect(await store.check(left.token)).toEqual({ ok: false, reason: "revoked" });
  });

  it("deletes the WorkOS grant once the person has no live connection left for that app", async () => {
    const revoke = vi.fn(async () => undefined);
    const upkeep = createAiConnectionUpkeep({ pool: runtime, revoker: { revoke } });
    const first = await connect(staff[3]!, hotelA);
    const second = await connect(staff[3]!, hotelA);
    const otherApp = await connect(staff[3]!, hotelA, CHATGPT);
    const revokeOne = (id: string) =>
      store.revoke({
        organizationId: hotelA,
        target: { connectionId: id },
        actorUserId: owner.id,
        reason: "owner",
      });

    await revokeOne(first.id);
    expect((await upkeep()).workosCleared).toBe(0);
    expect(revoke).not.toHaveBeenCalled();

    await revokeOne(second.id);
    // A Yes on the connect page that WorkOS hasn't turned into a grant yet holds the clean-up.
    await store.approve({
      organizationId: hotelA,
      userId: staff[3]!.id,
      workosUserId: staff[3]!.workos,
    });
    expect((await upkeep()).workosCleared).toBe(0);
    expect(revoke).not.toHaveBeenCalled();
    await admin.query(
      `UPDATE platform.ai_connect_approvals SET expires_at = now()
        WHERE workos_user_id = $1 AND consumed_at IS NULL`,
      [staff[3]!.workos],
    );
    expect(await upkeep()).toMatchObject({ workosCleared: 1, failed: [] });
    expect(revoke).toHaveBeenCalledTimes(1);
    expect(revoke).toHaveBeenCalledWith({ workosUserId: staff[3]!.workos, clientId: CLAUDE });
    expect(await statusOf(first.id)).toMatchObject({ workos: true });
    expect(await statusOf(second.id)).toMatchObject({ workos: true });
    expect(await statusOf(otherApp.id)).toMatchObject({ status: "active", workos: false });
    expect((await upkeep()).workosCleared).toBe(0);
    expect(revoke).toHaveBeenCalledTimes(1);

    // WorkOS failing: nothing is marked, the step is reported, the next run tries again.
    await revokeOne(otherApp.id);
    const failing = createAiConnectionUpkeep({
      pool: runtime,
      revoker: { revoke: vi.fn(async () => Promise.reject(new Error("HTTP 500"))) },
    });
    expect((await failing()).failed).toEqual(["workos_cleanup"]);
    expect(await statusOf(otherApp.id)).toMatchObject({ workos: false });
    expect((await upkeep()).workosCleared).toBe(1);
  });

  it("emails each active owner once per new connection, never staff or former owners", async () => {
    const sends: Parameters<AiConnectionOwnerEmailDelivery["send"]>[0][] = [];
    const delivery = {
      send: vi.fn(async (input: (typeof sends)[number]) => void sends.push(input)),
    };
    const upkeep = createAiConnectionUpkeep({
      pool: runtime,
      delivery,
      pmsOrigin: "https://pms.vayada.test",
    });
    await connect(staff[3]!, hotelA, CHATGPT);

    expect(await upkeep()).toMatchObject({ ownerEmails: 2, failed: [] });
    expect(sends.map((send) => send.to).sort()).toEqual([owner.email, owner2.email].sort());
    expect(sends[0]).toMatchObject({
      subject: `New AI app connected to Hotel ${prefix} a`,
      emailProduct: "platform",
    });
    expect(sends[0]!.text).toContain(`${staff[3]!.email} connected ChatGPT to Hotel ${prefix} a`);
    expect(sends[0]!.text).toContain("https://pms.vayada.test");
    expect(sends[0]!.text).toContain(
      "at once; most can be undone under Settings › AI changes. It sees guest names, contact details or payments only where that is turned on under Settings › Connected AI apps.",
    );
    expect(new Set(sends.map((send) => send.idempotencyKey)).size).toBe(2);
    expect((await upkeep()).ownerEmails).toBe(0);

    // A failed send leaves the connection's email due; the next run sends it.
    await connect(staff[3]!, hotelA);
    const failing = createAiConnectionUpkeep({
      pool: runtime,
      delivery: { send: vi.fn(async () => Promise.reject(new Error("provider down"))) },
    });
    expect((await failing()).failed).toEqual(["owner_email"]);
    sends.length = 0;
    expect((await upkeep()).ownerEmails).toBe(2);

    // Revoked again before the email went out: nobody is told, and it isn't tried again.
    const quick = await connect(staff[3]!, hotelA, CHATGPT);
    await store.revoke({
      organizationId: hotelA,
      target: { connectionId: quick.id },
      actorUserId: owner.id,
      reason: "owner",
    });
    sends.length = 0;
    expect((await upkeep()).ownerEmails).toBe(0);
    expect(sends).toEqual([]);

    // A connection made over a day ago is not announced late.
    await connect(staff[3]!, hotelA, CHATGPT);
    await admin.query(
      `UPDATE platform.ai_connect_approvals SET consumed_at = now() - interval '25 hours'
        WHERE organization_id = $1 AND owner_notified_at IS NULL`,
      [hotelA],
    );
    expect((await upkeep()).ownerEmails).toBe(0);
  });

  // VAY-2634: alerts on AI apps reading unusually much guest data.
  it("alerts the owners once when an AI app reads unusually much guest data, never for normal use", async () => {
    const sends: Parameters<AiConnectionOwnerEmailDelivery["send"]>[0][] = [];
    // The read alert emails only, not the new-connection ones.
    const delivery = {
      send: vi.fn(async (input: (typeof sends)[number]) => {
        if (input.idempotencyKey.startsWith("ai-read-alert:")) sends.push(input);
      }),
    };
    const warnings: { details: object; message: string }[] = [];
    const log = {
      warn: (details: object, message: string) => void warnings.push({ details, message }),
    };
    const upkeep = createAiConnectionUpkeep({
      pool: runtime,
      delivery,
      pmsOrigin: "https://pms.vayada.test",
      log,
    });
    const alerts = async () =>
      (
        await admin.query<{ kind: string; connection_id: string | null; reads: number }>(
          `SELECT kind, connection_id::text, reads, properties, guest_data_kinds, user_id::text,
                  emailed_at IS NOT NULL AS emailed
             FROM platform.ai_read_alerts WHERE organization_id = $1 ORDER BY created_at, kind`,
          [hotelA],
        )
      ).rows;
    /** `count` sensitive reads by the AI app, `ago` back. */
    const reads = (
      who: Person,
      connectionId: string,
      count: number,
      options: {
        property?: string;
        kinds?: string[];
        ago?: string;
        surface?: string;
        outcome?: string;
      } = {},
    ) =>
      admin.query(
        `INSERT INTO platform.ai_tool_calls
           (occurred_at, organization_id, property_id, user_id, surface, client, connection_id,
            action, action_group, outcome, latency_ms, sensitive, request_id, guest_data_kinds)
         SELECT now() - $1::interval, $2::uuid, $3::uuid, $4::uuid, $5, 'claude', $6::uuid,
                'pms.inbox.read', 'R2', $9, 1, true, 'req-' || g, $7::text[]
           FROM generate_series(1, $8::int) g`,
        [
          options.ago ?? "1 minute",
          hotelA,
          options.property ?? null,
          who.id,
          options.surface ?? "mcp",
          connectionId,
          options.kinds ?? ["guest_names"],
          count,
          options.outcome ?? "ok",
        ],
      );

    // Normal use: 100 reads in 10 minutes; older or refused reads, and vayada's own assistant, don't
    // count.
    const app = await connect(staff[0]!, hotelA);
    await reads(staff[0]!, app.id, 100);
    await reads(staff[0]!, app.id, 150, { ago: "11 minutes" });
    await reads(staff[0]!, app.id, 150, { outcome: "refused" });
    await reads(staff[0]!, app.id, 150, { surface: "in_app" });
    expect(await upkeep()).toMatchObject({ readAlerts: 0, readAlertEmails: 0, failed: [] });
    expect(warnings).toEqual([]);

    // The 101st read in 10 minutes is a burst: one WARN line, even from two API tasks at once, and
    // one email to each active owner.
    await reads(staff[0]!, app.id, 1, { kinds: ["guest_text", "guest_names"] });
    const quiet = createAiConnectionUpkeep({ pool: runtime, log });
    const both = await Promise.all([quiet(), quiet()]);
    expect(both.map((run) => run.readAlerts).sort()).toEqual([0, 1]);
    expect(both.flatMap((run) => run.failed)).toEqual([]);
    expect(await upkeep()).toMatchObject({ readAlerts: 0, readAlertEmails: 2, failed: [] });
    expect(await alerts()).toEqual([
      expect.objectContaining({
        kind: "burst",
        connection_id: app.id,
        reads: 101,
        properties: 0,
        guest_data_kinds: ["guest_names", "guest_text"],
        emailed: true,
      }),
    ]);
    // Ids, counts and kinds only.
    expect(warnings).toEqual([
      {
        message: "AI app read unusually much guest data",
        details: {
          alert: "burst",
          alertId: expect.any(String),
          organizationId: hotelA,
          userId: staff[0]!.id,
          connectionId: app.id,
          reads: 101,
          properties: 0,
          kinds: ["guest_names", "guest_text"],
        },
      },
    ]);
    expect(sends.map((send) => send.to).sort()).toEqual([owner.email, owner2.email].sort());
    expect(sends[0]).toMatchObject({
      subject: `An AI app read a lot of guest data in Hotel ${prefix} a`,
      emailProduct: "platform",
    });
    expect(sends[0]!.text).toContain(
      `Claude, connected by ${staff[0]!.email}, read guest data 101 times in 10 minutes.`,
    );
    expect(sends[0]!.text).toContain("It read: guest names, guest-written text.");
    expect(sends[0]!.text).toContain("https://pms.vayada.test/settings/ai-apps");
    expect(new Set(sends.map((send) => send.idempotencyKey)).size).toBe(2);

    // Once per window: more reads don't alert again.
    await reads(staff[0]!, app.id, 50);
    expect(await upkeep()).toMatchObject({ readAlerts: 0, readAlertEmails: 0 });

    // One person across their AI apps: 140 reads is fine, 210 is a burst (no app over 100).
    sends.length = 0;
    warnings.length = 0;
    const apps = [
      await connect(owner, hotelA),
      await connect(owner, hotelA, CHATGPT),
      await connect(owner, hotelA, CLAUDE_CODE),
    ];
    await reads(owner, apps[0]!.id, 70);
    await reads(owner, apps[1]!.id, 70, { kinds: ["finance"] });
    expect(await upkeep()).toMatchObject({ readAlerts: 0 });
    await reads(owner, apps[2]!.id, 70);
    expect(await upkeep()).toMatchObject({ readAlerts: 1, readAlertEmails: 2 });
    expect((await alerts()).at(-1)).toMatchObject({
      kind: "person_burst",
      connection_id: null,
      user_id: owner.id,
      reads: 210,
      guest_data_kinds: ["finance", "guest_names"],
    });
    expect(sends[0]!.text).toContain(
      `The AI apps of Olivia Owner (${owner.email}) read guest data 210 times in 10 minutes.`,
    );
    expect(sends[0]!.text).toContain("It read: finance figures, guest names.");

    // One app alone over 200: its own alert, not a second one about its person.
    sends.length = 0;
    const busy = await connect(staff[2]!, hotelA);
    await reads(staff[2]!, busy.id, 201);
    expect(await upkeep()).toMatchObject({ readAlerts: 1, readAlertEmails: 2 });
    expect((await alerts()).at(-1)).toMatchObject({
      kind: "burst",
      connection_id: busy.id,
      reads: 201,
    });

    // Guest data at 5 properties within an hour; an email that fails is sent on the next run.
    sends.length = 0;
    const spread = await connect(staff[1]!, hotelA, CHATGPT);
    for (const property of properties.slice(0, 4))
      await reads(staff[1]!, spread.id, 1, { property, ago: "40 minutes" });
    expect(await upkeep()).toMatchObject({ readAlerts: 0 });
    await reads(staff[1]!, spread.id, 1, { property: properties[4]! });
    const failing = createAiConnectionUpkeep({
      pool: runtime,
      delivery: { send: vi.fn(async () => Promise.reject(new Error("provider down"))) },
    });
    expect(await failing()).toMatchObject({ readAlerts: 1 });
    expect((await failing()).failed).toContain("read_alert_email");
    expect(await upkeep()).toMatchObject({ readAlerts: 0, readAlertEmails: 2, failed: [] });
    expect((await alerts()).at(-1)).toMatchObject({
      kind: "spread",
      connection_id: spread.id,
      reads: 5,
      properties: 5,
      emailed: true,
    });
    expect(sends[0]!.text).toContain(
      `ChatGPT, connected by ${staff[1]!.email}, read guest data at 5 properties within an hour (5 times).`,
    );
  });

  it("deletes approvals after 30 days and revoked connections after 2 years, once cleared at WorkOS", async () => {
    const insertApproval = (createdAgo: string) =>
      admin.query<{ id: string }>(
        `INSERT INTO platform.ai_connect_approvals
           (organization_id, user_id, workos_user_id, created_at, expires_at)
         VALUES ($1, $2, $3, now() - $4::interval, now() - $4::interval + interval '10 minutes')
         RETURNING id::text`,
        [hotelA, owner.id, owner.workos, createdAgo],
      );
    const oldApproval = (await insertApproval("31 days")).rows[0]!.id;
    const recentApproval = (await insertApproval("29 days")).rows[0]!.id;
    const insertRevoked = (revokedAgo: string, cleared: boolean, clientId = CLAUDE) =>
      admin.query<{ id: string }>(
        `INSERT INTO platform.ai_connections
           (organization_id, user_id, workos_user_id, client_id, consent_id, status, created_at,
            last_used_at, revoked_at, revoked_reason, workos_revoked_at)
         VALUES ($1, $2, $3, $4, $5, 'revoked', now() - $6::interval - interval '1 day',
                 now() - $6::interval, now() - $6::interval, 'self',
                 CASE WHEN $7 THEN now() - $6::interval END)
         RETURNING id::text`,
        [hotelA, owner.id, owner.workos, clientId, `consent_${randomUUID()}`, revokedAgo, cleared],
      );
    const oldCleared = (await insertRevoked("3 years", true)).rows[0]!.id;
    const oldPending = (await insertRevoked("3 years", false, CHATGPT)).rows[0]!.id;
    const recent = (await insertRevoked("1 year", true)).rows[0]!.id;

    const result = await createAiConnectionUpkeep({ pool: runtime })();
    expect(result).toMatchObject({ purgedApprovals: 1, purgedConnections: 1, failed: [] });
    const approvals = await admin.query<{ id: string }>(
      `SELECT id::text FROM platform.ai_connect_approvals WHERE id = ANY($1::uuid[])`,
      [[oldApproval, recentApproval]],
    );
    expect(approvals.rows.map((row) => row.id)).toEqual([recentApproval]);
    expect(await statusOf(oldCleared)).toBeUndefined();
    expect(await statusOf(oldPending)).toBeDefined();
    expect(await statusOf(recent)).toBeDefined();
  });
});
