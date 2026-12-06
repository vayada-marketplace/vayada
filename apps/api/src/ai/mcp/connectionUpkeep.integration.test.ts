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
    fixture = await createHotelSetupOrdinaryLoginFixture(admin, url!);
    runtime = new pg.Pool({ connectionString: fixture.connectionString });
    store = createPgAiConnectionStore({ connectionString: fixture.connectionString });
  });

  beforeEach(async () => {
    for (const table of ["ai_connect_approvals", "ai_connections", "ai_account_settings"])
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
      "says Yes in vayada. It sees guest names, contact details or payments only where that is turned on under Settings › Connected AI apps.",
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
