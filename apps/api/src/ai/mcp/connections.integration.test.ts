import { randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createPgAiConnectionStore, type ConnectionToken } from "./connections.js";

const url = process.env["TEST_DATABASE_URL"];
const CLAUDE = "https://claude.ai/oauth/mcp-oauth-client-metadata";
const CHATGPT = "https://chatgpt.com/oauth/client.json";

describe.skipIf(!url)("AI connections on PostgreSQL (VAY-2513)", () => {
  const admin = new pg.Client({ connectionString: url });
  const store = createPgAiConnectionStore({ connectionString: url ?? "postgresql://disabled" });
  const prefix = `t2513-${randomUUID().slice(0, 8)}`;
  // One person in two hotel accounts, and a colleague in the first.
  const hotelA = randomUUID();
  const hotelB = randomUUID();
  const person = randomUUID();
  const colleague = randomUUID();
  const personWorkos = `user_${prefix}`;
  const colleagueWorkos = `user_${prefix}_2`;
  let consent = 0;
  const token = (patch: Partial<ConnectionToken> = {}): ConnectionToken => ({
    workosUserId: personWorkos,
    workosOrgId: null,
    clientId: CLAUDE,
    consentId: `app_consent_${prefix}_${consent}`,
    ...patch,
  });
  /** A new AI app grant: a fresh consent id, connected through an approval for the account. */
  const connect = async (organizationId: string, patch: Partial<ConnectionToken> = {}) => {
    consent += 1;
    await store.approve({ organizationId, userId: person, workosUserId: personWorkos });
    const result = await store.check(token(patch));
    if (!result.ok) throw new Error(`not connected: ${result.reason}`);
    return result.connection;
  };

  beforeAll(async () => {
    await admin.connect();
    for (const [id, suffix] of [
      [hotelA, "a"],
      [hotelB, "b"],
    ] as const)
      await admin.query(
        `INSERT INTO identity.organizations (id, kind, name, slug, workos_org_id)
         VALUES ($1::uuid, 'hotel_group', $2, $2, $3)`,
        [id, `${prefix}-${suffix}`, `org_${prefix}_${suffix}`],
      );
    for (const [id, email] of [
      [person, `${prefix}@example.test`],
      [colleague, `${prefix}-2@example.test`],
    ] as const)
      await admin.query(`INSERT INTO identity.users (id, email) VALUES ($1, $2)`, [id, email]);
    for (const [org, user, role] of [
      [hotelA, person, "hotel_owner"],
      [hotelB, person, "front_desk"],
      [hotelA, colleague, "front_desk"],
    ] as const)
      await admin.query(
        `INSERT INTO identity.organization_memberships
           (organization_id, user_id, status, role_key, access_origin, property_access_mode)
         VALUES ($1, $2, 'active', $3, 'agency', 'all')`,
        [org, user, role],
      );
  });

  beforeEach(async () => {
    await admin.query(
      `DELETE FROM platform.ai_connect_approvals WHERE organization_id IN ($1, $2)`,
      [hotelA, hotelB],
    );
    await admin.query(`DELETE FROM platform.ai_connections WHERE organization_id IN ($1, $2)`, [
      hotelA,
      hotelB,
    ]);
    await admin.query(
      `DELETE FROM platform.ai_account_settings WHERE organization_id IN ($1, $2)`,
      [hotelA, hotelB],
    );
    await admin.query(
      `UPDATE identity.organization_memberships SET status = 'active'
        WHERE organization_id IN ($1, $2)`,
      [hotelA, hotelB],
    );
  });

  afterAll(async () => {
    await admin.query(`DELETE FROM identity.organization_memberships WHERE user_id IN ($1, $2)`, [
      person,
      colleague,
    ]);
    await admin.query(`DELETE FROM identity.organizations WHERE id IN ($1, $2)`, [hotelA, hotelB]);
    await admin.query(`DELETE FROM identity.users WHERE id IN ($1, $2)`, [person, colleague]);
    await admin.end();
    await store.close();
  });

  it("refuses an AI app nobody said yes to on the connect page", async () => {
    consent += 1;
    expect(await store.check(token())).toEqual({ ok: false, reason: "not_connected" });
    // Another person's yes never connects this person's app.
    await store.approve({
      organizationId: hotelA,
      userId: colleague,
      workosUserId: colleagueWorkos,
    });
    expect(await store.check(token())).toEqual({ ok: false, reason: "not_connected" });
  });

  it("turns the connect page's yes into one connection on the first call, used once", async () => {
    const connection = await connect(hotelA);
    expect(connection).toMatchObject({
      organizationId: hotelA,
      workosOrgId: `org_${prefix}_a`,
      userId: person,
      clientId: CLAUDE,
    });
    // Later calls find the same connection; the yes is spent.
    expect(await store.check(token())).toEqual({ ok: true, connection });
    consent += 1;
    expect(await store.check(token({ clientId: CHATGPT }))).toEqual({
      ok: false,
      reason: "not_connected",
    });
    const rows = await admin.query(
      `SELECT consumed_at IS NOT NULL AS used, connection_id::text FROM platform.ai_connect_approvals
        WHERE organization_id = $1`,
      [hotelA],
    );
    expect(rows.rows).toEqual([{ used: true, connection_id: connection.id }]);
  });

  it("never acts in an account other than the one in its row (two-account user)", async () => {
    // The yes was for hotel B; the token names no account: the connection is B's.
    const inB = await connect(hotelB);
    expect(inB.organizationId).toBe(hotelB);
    // The same grant's token naming hotel A is refused, never moved to A.
    expect(await store.check(token({ workosOrgId: `org_${prefix}_a` }))).toEqual({
      ok: false,
      reason: "account_mismatch",
    });
    expect(await store.check(token({ workosOrgId: `org_${prefix}_b` }))).toMatchObject({
      ok: true,
      connection: { organizationId: hotelB },
    });
    // A yes for A is not used by a token that names B.
    consent += 1;
    await store.approve({ organizationId: hotelA, userId: person, workosUserId: personWorkos });
    expect(await store.check(token({ workosOrgId: `org_${prefix}_b` }))).toEqual({
      ok: false,
      reason: "not_connected",
    });
  });

  it("refuses a revoked connection, a removed member and a switched-off account on the next call", async () => {
    const revoked = await connect(hotelA);
    expect(
      await store.revoke({
        organizationId: hotelA,
        connectionId: revoked.id,
        userId: person,
        actorUserId: person,
        reason: "self",
      }),
    ).toBe(1);
    expect(await store.check(token())).toEqual({ ok: false, reason: "revoked" });

    await connect(hotelB);
    await admin.query(
      `UPDATE identity.organization_memberships SET status = 'inactive'
        WHERE organization_id = $1 AND user_id = $2`,
      [hotelB, person],
    );
    expect(await store.check(token())).toEqual({ ok: false, reason: "no_access" });

    await connect(hotelA);
    await store.setConnectionsEnabled({
      organizationId: hotelA,
      enabled: false,
      actorUserId: person,
    });
    expect(await store.connectionsEnabled(hotelA)).toBe(false);
    expect(await store.check(token())).toEqual({ ok: false, reason: "switched_off" });
    await store.setConnectionsEnabled({
      organizationId: hotelA,
      enabled: true,
      actorUserId: person,
    });
    expect((await store.check(token())).ok).toBe(true);
  });

  it("refuses connections older than 90 days or unused for 30, and an expired yes", async () => {
    const old = await connect(hotelA);
    await admin.query(
      `UPDATE platform.ai_connections SET created_at = now() - interval '91 days',
              last_used_at = now() WHERE id = $1`,
      [old.id],
    );
    expect(await store.check(token())).toEqual({ ok: false, reason: "expired" });

    const idle = await connect(hotelA);
    await admin.query(
      `UPDATE platform.ai_connections SET last_used_at = now() - interval '31 days' WHERE id = $1`,
      [idle.id],
    );
    expect(await store.check(token())).toEqual({ ok: false, reason: "expired" });

    consent += 1;
    await store.approve({ organizationId: hotelA, userId: person, workosUserId: personWorkos });
    await admin.query(
      `UPDATE platform.ai_connect_approvals
          SET created_at = now() - interval '11 minutes', expires_at = now() - interval '1 minute'
        WHERE consumed_at IS NULL AND organization_id = $1`,
      [hotelA],
    );
    expect(await store.check(token())).toEqual({ ok: false, reason: "not_connected" });
  });

  it("notes when a connection was last used, at most every few minutes", async () => {
    const connection = await connect(hotelA);
    await admin.query(
      `UPDATE platform.ai_connections SET last_used_at = now() - interval '1 hour' WHERE id = $1`,
      [connection.id],
    );
    await store.check(token());
    const after = await admin.query<{ fresh: boolean }>(
      `SELECT last_used_at > now() - interval '1 minute' AS fresh
         FROM platform.ai_connections WHERE id = $1`,
      [connection.id],
    );
    expect(after.rows[0]?.fresh).toBe(true);
  });

  it("lists, revokes and revokes all within the account only", async () => {
    const mine = await connect(hotelA);
    await admin.query(
      `INSERT INTO platform.ai_connections
         (organization_id, user_id, workos_user_id, client_id, consent_id)
       VALUES ($1, $2, $3, $4, $5)`,
      [hotelA, colleague, colleagueWorkos, CHATGPT, `app_consent_${prefix}_colleague`],
    );
    const inB = await connect(hotelB);

    expect((await store.list({ organizationId: hotelA })).map((c) => c.appName).sort()).toEqual([
      "ChatGPT",
      "Claude",
    ]);
    expect(await store.list({ organizationId: hotelA, userId: person })).toEqual([
      expect.objectContaining({ id: mine.id, appName: "Claude", userId: person }),
    ]);
    // Revoking by id in the wrong account does nothing.
    expect(
      await store.revoke({
        organizationId: hotelA,
        connectionId: inB.id,
        actorUserId: person,
        reason: "owner",
      }),
    ).toBe(0);
    // The owner's "revoke all" ends the account's connections, not the person's other account.
    expect(
      await store.revoke({ organizationId: hotelA, actorUserId: person, reason: "owner" }),
    ).toBe(2);
    expect(await store.list({ organizationId: hotelA })).toEqual([]);
    expect(await store.list({ organizationId: hotelB })).toHaveLength(1);
    const reasons = await admin.query(
      `SELECT DISTINCT revoked_reason, revoked_by_user_id::text AS by
         FROM platform.ai_connections WHERE organization_id = $1`,
      [hotelA],
    );
    expect(reasons.rows).toEqual([{ revoked_reason: "owner", by: person }]);
  });
});
