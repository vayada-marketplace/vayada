import { randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { propertyPresentationSet } from "../actions/propertyPresentationSet.js";
import { threadMarkDone } from "../actions/threadTriage.js";
import {
  BOOKING_CHANGE_ACTIONS,
  createPgChangeCaps,
  MCP_CHANGES_PER_DAY,
  MCP_CHANGES_WAITING_AT_ONCE,
  MCP_SETUP_CHANGES_PER_DAY,
} from "../changes/changeCaps.js";
import { createPgAiOperationStore, type ProposedChange } from "../executor/operationStore.js";
import { MCP_GUEST_CHANGES_PER_DAY, MCP_MONEY_CHANGES_PER_DAY } from "./mcpChangePolicy.js";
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
  const orgA = `org_${prefix}_a`;
  const orgB = `org_${prefix}_b`;
  const person = randomUUID();
  const colleague = randomUUID();
  const personWorkos = `user_${prefix}`;
  const colleagueWorkos = `user_${prefix}_2`;
  let consent = 0;
  // As WorkOS Standalone Connect issues them: our user id as `sub`, no account.
  const token = (patch: Partial<ConnectionToken> = {}): ConnectionToken => ({
    subject: person,
    workosOrgId: null,
    clientId: CLAUDE,
    consentId: `app_consent_${prefix}_${consent}`,
    ...patch,
  });
  const yes = (organizationId: string) =>
    store.approve({ organizationId, userId: person, workosUserId: personWorkos });
  /** A new AI app grant: a fresh consent id, connected through a Yes for the account. */
  const connect = async (organizationId: string, patch: Partial<ConnectionToken> = {}) => {
    consent += 1;
    await yes(organizationId);
    const result = await store.check(token(patch));
    if (!result.ok) throw new Error(`not connected: ${result.reason}`);
    return result.connection;
  };

  beforeAll(async () => {
    await admin.connect();
    for (const [id, suffix, workos] of [
      [hotelA, "a", orgA],
      [hotelB, "b", orgB],
    ] as const)
      await admin.query(
        `INSERT INTO identity.organizations (id, kind, name, slug, workos_org_id)
         VALUES ($1::uuid, 'hotel_group', $2, $2, $3)`,
        [id, `${prefix}-${suffix}`, workos],
      );
    for (const [id, email, workos] of [
      [person, `${prefix}@example.test`, personWorkos],
      [colleague, `${prefix}-2@example.test`, colleagueWorkos],
    ] as const) {
      await admin.query(`INSERT INTO identity.users (id, email) VALUES ($1, $2)`, [id, email]);
      await admin.query(
        `INSERT INTO identity.external_identities (user_id, provider, provider_user_id)
         VALUES ($1, 'workos', $2)`,
        [id, workos],
      );
    }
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
    for (const table of ["ai_connect_approvals", "ai_connections", "ai_account_settings"])
      await admin.query(`DELETE FROM platform.${table} WHERE organization_id = ANY($1::uuid[])`, [
        [hotelA, hotelB],
      ]);
    await admin.query(
      `UPDATE identity.organization_memberships SET status = 'active', pms_access_enabled = true
        WHERE organization_id = ANY($1::uuid[])`,
      [[hotelA, hotelB]],
    );
    await admin.query(
      `UPDATE identity.organizations SET status = 'active' WHERE id = ANY($1::uuid[])`,
      [[hotelA, hotelB]],
    );
    await admin.query(`UPDATE identity.users SET status = 'active' WHERE id = $1`, [person]);
  });

  afterAll(async () => {
    await admin.query(
      `DELETE FROM identity.organization_memberships WHERE user_id = ANY($1::uuid[])`,
      [[person, colleague]],
    );
    await admin.query(`DELETE FROM identity.organizations WHERE id = ANY($1::uuid[])`, [
      [hotelA, hotelB],
    ]);
    await admin.query(`DELETE FROM identity.external_identities WHERE user_id = ANY($1::uuid[])`, [
      [person, colleague],
    ]);
    await admin.query(`DELETE FROM identity.users WHERE id = ANY($1::uuid[])`, [
      [person, colleague],
    ]);
    await admin.end();
    await store.close();
  });

  it("refuses an AI app nobody said yes to on the connect page", async () => {
    consent += 1;
    expect(await store.check(token())).toEqual({ ok: false, reason: "not_connected" });
    // Another person's Yes never connects this person's app.
    await store.approve({
      organizationId: hotelA,
      userId: colleague,
      workosUserId: colleagueWorkos,
    });
    expect(await store.check(token())).toEqual({ ok: false, reason: "not_connected" });
    // A token that names another account than the Yes binds nothing; nor does an unknown person.
    await yes(hotelA);
    expect(await store.check(token({ workosOrgId: orgB }))).toEqual({
      ok: false,
      reason: "not_connected",
    });
    expect(await store.check(token({ subject: randomUUID() }))).toEqual({
      ok: false,
      reason: "not_connected",
    });
    expect(await store.check(token({ subject: `user_${prefix}_nobody` }))).toEqual({
      ok: false,
      reason: "not_connected",
    });
  });

  it("records a Yes only for an active member with PMS access, whose WorkOS user it is", async () => {
    expect(await store.preview({ organizationId: hotelA, userId: person })).toEqual({
      accountName: `${prefix}-a`,
      roleName: null,
      roleKey: "hotel_owner",
      mayConnect: true,
    });
    // Another person's WorkOS user, or a stranger to the account: no Yes.
    expect(
      await store.approve({
        organizationId: hotelA,
        userId: person,
        workosUserId: colleagueWorkos,
      }),
    ).toBeNull();
    const stranger = randomUUID();
    expect(
      await store.approve({
        organizationId: hotelB,
        userId: colleague,
        workosUserId: colleagueWorkos,
      }),
    ).toBeNull();
    expect(await store.preview({ organizationId: hotelB, userId: colleague })).toMatchObject({
      mayConnect: false,
    });
    expect(await store.preview({ organizationId: stranger, userId: person })).toBeNull();
    await admin.query(
      `UPDATE identity.organization_memberships SET pms_access_enabled = false
        WHERE organization_id = $1 AND user_id = $2`,
      [hotelB, person],
    );
    expect(
      await store.approve({ organizationId: hotelB, userId: person, workosUserId: personWorkos }),
    ).toBeNull();
    await admin.query(
      `UPDATE identity.organization_memberships SET pms_access_enabled = true
        WHERE organization_id = $1 AND user_id = $2`,
      [hotelB, person],
    );
    const yesInB = await store.approve({
      organizationId: hotelB,
      userId: person,
      workosUserId: personWorkos,
    });
    expect(yesInB).toEqual({ id: expect.any(String) });
    // WorkOS didn't complete the sign-in: the withdrawn Yes connects nothing.
    await store.withdrawApproval({ id: yesInB!.id, userId: person });
    consent += 1;
    expect(await store.check(token())).toEqual({ ok: false, reason: "not_connected" });
  });

  it("turns the connect page's Yes into one connection on the first call, used once", async () => {
    const connection = await connect(hotelA);
    expect(connection).toMatchObject({
      organizationId: hotelA,
      workosOrgId: orgA,
      userId: person,
      clientId: CLAUDE,
    });
    // Later calls find the same connection, also with a token that names its account, or names
    // the person by WorkOS user id (a WorkOS user without our external id).
    expect(await store.check(token())).toEqual({ ok: true, connection });
    expect(await store.check(token({ workosOrgId: orgA }))).toEqual({ ok: true, connection });
    expect(await store.check(token({ subject: personWorkos }))).toEqual({ ok: true, connection });
    consent += 1;
    expect(await store.check(token({ clientId: CHATGPT }))).toEqual({
      ok: false,
      reason: "not_connected",
    });
    const rows = await admin.query(
      `SELECT consumed_at IS NOT NULL AS used, connection_id::text
         FROM platform.ai_connect_approvals WHERE organization_id = $1`,
      [hotelA],
    );
    expect(rows.rows).toEqual([{ used: true, connection_id: connection.id }]);
  });

  it("makes one connection when the first calls of a grant come at once", async () => {
    consent += 1;
    await yes(hotelA);
    await yes(hotelA);
    const [first, second] = await Promise.all([store.check(token()), store.check(token())]);
    expect(first).toEqual(second);
    expect(first.ok).toBe(true);
    const counts = await admin.query<{ connections: number; open: number }>(
      `SELECT (SELECT count(*)::int FROM platform.ai_connections WHERE organization_id = $1)
                AS connections,
              (SELECT count(*)::int FROM platform.ai_connect_approvals
                WHERE organization_id = $1 AND consumed_at IS NULL AND expires_at > now()) AS open`,
      [hotelA],
    );
    // The grant used one Yes; the other, for the same account, stays open for another AI app.
    expect(counts.rows[0]).toEqual({ connections: 1, open: 1 });
  });

  it("connects AI apps whose Yeses came back to back, whichever calls first (VAY-2632)", async () => {
    // Claude Code's Yes, then Codex's, before either AI app calls: each gets a connection.
    const claude = token({ consentId: `app_consent_${prefix}_claude` });
    const codex = token({ clientId: CHATGPT, consentId: `app_consent_${prefix}_codex` });
    await yes(hotelA);
    await yes(hotelA);
    const later = await store.check(codex);
    const earlier = await store.check(claude);
    expect(later).toMatchObject({ ok: true, connection: { organizationId: hotelA } });
    expect(earlier).toMatchObject({ ok: true, connection: { organizationId: hotelA } });
    // Two more, whose first calls come at once: each takes its own Yes.
    const third = token({ consentId: `app_consent_${prefix}_third` });
    const fourth = token({ clientId: CHATGPT, consentId: `app_consent_${prefix}_fourth` });
    await yes(hotelA);
    await yes(hotelA);
    const both = await Promise.all([store.check(third), store.check(fourth)]);
    expect(both.map((result) => result.ok)).toEqual([true, true]);
    const counts = await admin.query<{ connections: number; open: number }>(
      `SELECT (SELECT count(*)::int FROM platform.ai_connections WHERE organization_id = $1)
                AS connections,
              (SELECT count(*)::int FROM platform.ai_connect_approvals
                WHERE organization_id = $1 AND consumed_at IS NULL AND expires_at > now()) AS open`,
      [hotelA],
    );
    expect(counts.rows[0]).toEqual({ connections: 4, open: 0 });
    // A Yes for another account still closes the open ones: no AI app lands in an account the
    // person didn't pick last.
    await yes(hotelA);
    await yes(hotelB);
    consent += 1;
    expect(await store.check(token())).toMatchObject({
      ok: true,
      connection: { organizationId: hotelB },
    });
    consent += 1;
    expect(await store.check(token())).toEqual({ ok: false, reason: "not_connected" });
  });

  it("never acts in an account other than the one in its row (two-account user)", async () => {
    // The Yes was for hotel B: the connection is B's.
    const inB = await connect(hotelB);
    expect(inB.organizationId).toBe(hotelB);
    // The same grant stays in B, even after a newer Yes for A; a token naming A is refused.
    await yes(hotelA);
    expect(await store.check(token())).toMatchObject({
      ok: true,
      connection: { organizationId: hotelB },
    });
    expect(await store.check(token({ workosOrgId: orgA }))).toEqual({
      ok: false,
      reason: "account_mismatch",
    });
    // A new grant takes the person's open Yes (A's); the older Yes for B was closed by it.
    await yes(hotelB);
    await yes(hotelA);
    consent += 1;
    expect(await store.check(token())).toMatchObject({
      ok: true,
      connection: { organizationId: hotelA },
    });
    consent += 1;
    expect(await store.check(token())).toEqual({ ok: false, reason: "not_connected" });
  });

  it("refuses a revoked connection, a removed member and a switched-off account on the next call", async () => {
    const revoked = await connect(hotelA);
    expect(
      await store.revoke({
        organizationId: hotelA,
        target: { connectionId: revoked.id, userId: person },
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
    expect(await store.accountSettings(hotelA)).toMatchObject({
      accountName: `${prefix}-a`,
      connectionsEnabled: false,
      updatedAt: expect.any(String),
      updatedByUserId: person,
    });
    expect(await store.check(token())).toEqual({ ok: false, reason: "switched_off" });
    await store.setConnectionsEnabled({
      organizationId: hotelA,
      enabled: true,
      actorUserId: person,
    });
    expect((await store.check(token())).ok).toBe(true);
  });

  it("refuses a suspended person, lost PMS access and a closed account, and doesn't count refused calls as use", async () => {
    const connection = await connect(hotelA);
    await admin.query(
      `UPDATE platform.ai_connections SET last_used_at = now() - interval '1 hour' WHERE id = $1`,
      [connection.id],
    );
    await admin.query(`UPDATE identity.users SET status = 'suspended' WHERE id = $1`, [person]);
    expect(await store.check(token())).toEqual({ ok: false, reason: "no_access" });
    await admin.query(`UPDATE identity.users SET status = 'active' WHERE id = $1`, [person]);
    // Losing PMS access ends AI access at once (VAY-2513 PR2).
    await admin.query(
      `UPDATE identity.organization_memberships SET pms_access_enabled = false
        WHERE organization_id = $1 AND user_id = $2`,
      [hotelA, person],
    );
    expect(await store.check(token())).toEqual({ ok: false, reason: "no_access" });
    await admin.query(
      `UPDATE identity.organization_memberships SET pms_access_enabled = true
        WHERE organization_id = $1 AND user_id = $2`,
      [hotelA, person],
    );
    await admin.query(`UPDATE identity.organizations SET status = 'archived' WHERE id = $1`, [
      hotelA,
    ]);
    expect(await store.check(token())).toEqual({ ok: false, reason: "no_access" });
    const used = await admin.query<{ stale: boolean }>(
      `SELECT last_used_at < now() - interval '30 minutes' AS stale
         FROM platform.ai_connections WHERE id = $1`,
      [connection.id],
    );
    expect(used.rows[0]?.stale).toBe(true);
  });

  it("refuses connections older than 90 days or unused for 30, and an expired Yes", async () => {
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
    await yes(hotelA);
    await admin.query(
      `UPDATE platform.ai_connect_approvals
          SET created_at = now() - interval '11 minutes', expires_at = now() - interval '1 minute'
        WHERE consumed_at IS NULL AND organization_id = $1`,
      [hotelA],
    );
    expect(await store.check(token())).toEqual({ ok: false, reason: "not_connected" });
  });

  // VAY-2633: seconds since 1970, as a token's iat; a moment before now, or a moment after.
  const iat = (offsetSeconds: number) => Math.floor(Date.now() / 1000) + offsetSeconds;

  it("never brings a removed AI app back for a token from before the Remove (VAY-2633)", async () => {
    const removed = await connect(hotelA, { issuedAt: iat(-60) });
    await store.revoke({
      organizationId: hotelA,
      target: { connectionId: removed.id },
      actorUserId: person,
      reason: "owner",
    });
    // The person gives a new Yes, meant for another AI app.
    await yes(hotelA);
    // The removed app calls with its old token, without one that names a time, and with a token
    // it refreshed after the Remove while WorkOS still holds its grant.
    for (const old of [
      token({ issuedAt: iat(-60) }),
      token({ issuedAt: null }),
      token(),
      token({ issuedAt: iat(2) }),
    ])
      expect(await store.check(old)).toEqual({ ok: false, reason: "revoked" });
    const open = await admin.query(
      `SELECT count(*)::int AS n FROM platform.ai_connect_approvals
        WHERE organization_id = $1 AND consumed_at IS NULL AND expires_at > now()`,
      [hotelA],
    );
    expect(open.rows[0]).toEqual({ n: 1 });
    // The Yes is still there for the app it was meant for.
    consent += 1;
    const other = await store.check(token({ clientId: CHATGPT, issuedAt: iat(0) }));
    expect(other).toMatchObject({ ok: true, connection: { organizationId: hotelA } });
    const row = await admin.query(
      `SELECT status, revoked_reason FROM platform.ai_connections WHERE id = $1`,
      [removed.id],
    );
    expect(row.rows[0]).toEqual({ status: "revoked", revoked_reason: "owner" });
  });

  it("lets a person who removed an AI app connect it again at once: a new sign-in, a new token (VAY-2633)", async () => {
    const connection = await connect(hotelA, { issuedAt: iat(-60) });
    await store.revoke({
      organizationId: hotelA,
      target: { connectionId: connection.id, userId: person },
      actorUserId: person,
      reason: "self",
    });
    // The Remove cleared the grant at WorkOS; should WorkOS still hand out the same consent id, the
    // app's new sign-in comes after that.
    await store.markGrantCleared!({ workosUserId: personWorkos, clientId: CLAUDE });
    await yes(hotelA);
    expect(await store.check(token({ issuedAt: iat(-60) }))).toEqual({
      ok: false,
      reason: "revoked",
    });
    const back = await store.check(token({ issuedAt: iat(2) }));
    expect(back).toEqual({ ok: true, connection: { ...connection } });
    const row = await admin.query(
      `SELECT status, revoked_reason, created_at > now() - interval '1 minute' AS fresh
         FROM platform.ai_connections WHERE id = $1`,
      [connection.id],
    );
    expect(row.rows[0]).toEqual({ status: "active", revoked_reason: null, fresh: true });
    // A live connection is never taken over by a Yes for another account.
    await yes(hotelB);
    expect(await store.check(token({ issuedAt: iat(2) }))).toMatchObject({
      ok: true,
      connection: { organizationId: hotelA },
    });
  });

  it("names the grants a Remove left with no live connection, once, for WorkOS (VAY-2633)", async () => {
    const one = await connect(hotelA, { issuedAt: iat(-60) });
    const pair = { workosUserId: personWorkos, clientId: CLAUDE };
    // The same AI app is still live for the person in hotel B: WorkOS revokes per person and app,
    // so nothing may be cleared yet.
    const other = await connect(hotelB, { issuedAt: iat(-60) });
    await store.revoke({
      organizationId: hotelA,
      target: { connectionId: one.id },
      actorUserId: person,
      reason: "owner",
    });
    expect(await store.grantsToClear!({ organizationId: hotelA, connectionId: one.id })).toEqual(
      [],
    );
    expect(await store.grantStillFree!(pair)).toBe(false);
    await store.revoke({
      organizationId: hotelB,
      target: { connectionId: other.id, userId: person },
      actorUserId: person,
      reason: "self",
    });
    expect(await store.grantsToClear!({ organizationId: hotelB, userId: person })).toEqual([pair]);
    // Only the Remove's own account and connection count.
    expect(await store.grantsToClear!({ organizationId: hotelB, connectionId: one.id })).toEqual(
      [],
    );
    expect(await store.grantStillFree!(pair)).toBe(true);
    await store.markGrantCleared!(pair);
    const marked = await admin.query(
      `SELECT count(*) FILTER (WHERE workos_revoked_at IS NOT NULL)::int AS cleared,
              count(*)::int AS revoked
         FROM platform.ai_connections
        WHERE organization_id = ANY($1::uuid[]) AND status = 'revoked'`,
      [[hotelA, hotelB]],
    );
    expect(marked.rows[0]).toEqual({ cleared: 2, revoked: 2 });
    expect(await store.grantsToClear!({ organizationId: hotelB, userId: person })).toEqual([]);
  });

  it("lets a new Yes bring back a connection that only ran out of time, for a token from after", async () => {
    const connection = await connect(hotelA, { issuedAt: iat(-60) });
    // The upkeep ends connections past their time with reason "vayada".
    await admin.query(
      `UPDATE platform.ai_connections
          SET status = 'revoked', revoked_at = now(), revoked_reason = 'vayada'
        WHERE id = $1`,
      [connection.id],
    );
    expect(await store.check(token({ issuedAt: iat(-60) }))).toEqual({
      ok: false,
      reason: "revoked",
    });
    await yes(hotelA);
    expect(await store.check(token({ issuedAt: iat(-60) }))).toEqual({
      ok: false,
      reason: "revoked",
    });
    expect(await store.check(token({ issuedAt: iat(2) }))).toEqual({
      ok: true,
      connection: { ...connection },
    });
  });

  it("keeps an offboarded connection away until its grant is gone at WorkOS (VAY-2633)", async () => {
    const connection = await connect(hotelA, { issuedAt: iat(-60) });
    await admin.query(
      `UPDATE platform.ai_connections
          SET status = 'revoked', revoked_at = now(), revoked_reason = 'offboarded'
        WHERE id = $1`,
      [connection.id],
    );
    await yes(hotelA);
    for (const issuedAt of [iat(-60), iat(2)])
      expect(await store.check(token({ issuedAt }))).toEqual({ ok: false, reason: "revoked" });
    await store.markGrantCleared!({ workosUserId: personWorkos, clientId: CLAUDE });
    expect(await store.check(token({ issuedAt: iat(2) }))).toMatchObject({ ok: true });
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

  it("lists live connections and revokes one or all within the account only", async () => {
    const mine = await connect(hotelA);
    await admin.query(
      `INSERT INTO platform.ai_connections
         (organization_id, user_id, workos_user_id, client_id, consent_id)
       VALUES ($1, $2, $3, $4, $5)`,
      [hotelA, colleague, colleagueWorkos, CHATGPT, `app_consent_${prefix}_colleague`],
    );
    const inB = await connect(hotelB);
    const idle = await connect(hotelA, { clientId: CHATGPT });
    await admin.query(
      `UPDATE platform.ai_connections SET last_used_at = now() - interval '31 days' WHERE id = $1`,
      [idle.id],
    );

    expect((await store.list({ organizationId: hotelA })).map((c) => c.appName).sort()).toEqual([
      "ChatGPT",
      "Claude",
    ]);
    // The owner's view names a colleague's app by the colleague, with their role there.
    expect(await store.list({ organizationId: hotelA })).toContainEqual(
      expect.objectContaining({
        userId: colleague,
        appName: "ChatGPT",
        personEmail: `${prefix}-2@example.test`,
        roleKey: "front_desk",
      }),
    );
    expect(await store.list({ organizationId: hotelA, userId: person })).toEqual([
      expect.objectContaining({
        id: mine.id,
        appName: "Claude",
        userId: person,
        personEmail: `${prefix}@example.test`,
        roleKey: "hotel_owner",
        roleName: null,
      }),
    ]);
    // Revoking by id in the wrong account does nothing.
    expect(
      await store.revoke({
        organizationId: hotelA,
        target: { connectionId: inB.id },
        actorUserId: person,
        reason: "owner",
      }),
    ).toBe(0);
    // An open Yes is closed by "revoke all", so it can't connect another app afterwards.
    await yes(hotelA);
    // The owner's "revoke all" ends the account's connections, not the person's other account.
    expect(
      await store.revoke({
        organizationId: hotelA,
        target: { wholeAccount: true },
        actorUserId: person,
        reason: "owner",
      }),
    ).toBe(3);
    expect(await store.list({ organizationId: hotelA })).toEqual([]);
    expect(await store.list({ organizationId: hotelB })).toHaveLength(1);
    consent += 1;
    expect(await store.check(token())).toEqual({ ok: false, reason: "not_connected" });
    const reasons = await admin.query(
      `SELECT DISTINCT revoked_reason, revoked_by_user_id::text AS by
         FROM platform.ai_connections WHERE organization_id = $1`,
      [hotelA],
    );
    expect(reasons.rows).toEqual([{ revoked_reason: "owner", by: person }]);
    await expect(
      store.revoke({
        organizationId: hotelA,
        target: {} as never,
        actorUserId: person,
        reason: "owner",
      }),
    ).rejects.toThrow("revoke needs");
  });

  it("says whether a connection may still make changes, and closes its waiting changes on Remove and owner Off (VAY-2528)", async () => {
    const property = randomUUID();
    await admin.query(
      `INSERT INTO hotel_catalog.properties (id, public_id, display_name) VALUES ($1::uuid, $2, $2)`,
      [property, `${prefix}-${property}`],
    );
    const operations = createPgAiOperationStore({ connectionString: url! });
    const ask = async (connectionId: string) =>
      (
        await operations.propose(
          {
            organizationId: hotelA,
            propertyId: property,
            userId: person,
            surface: "mcp",
            connectionId,
            client: CLAUDE,
            action: threadMarkDone,
            arguments: { propertyId: property, threadId: randomUUID(), expectedThreadVersion: 1 },
          },
          new Date(),
        )
      ).operation.id;
    const status = async (id: string) => {
      const operation = await operations.find(id);
      return [operation?.status, operation?.closeReason];
    };
    try {
      const claude = await connect(hotelA);
      const chatgpt = await connect(hotelA, { clientId: CHATGPT });
      const mine = { id: claude.id, organizationId: hotelA, userId: person };
      expect(await store.active(mine)).toBe(true);
      // Only as this person's connection, in its own account.
      expect(await store.active({ ...mine, organizationId: hotelB })).toBe(false);
      expect(await store.active({ ...mine, userId: colleague })).toBe(false);
      expect(await store.active({ ...mine, id: randomUUID() })).toBe(false);

      const [first, second, viaChatgpt] = [
        await ask(claude.id),
        await ask(claude.id),
        await ask(chatgpt.id),
      ];
      // Remove: that app's waiting changes close; the other app's wait on.
      await store.revoke({
        organizationId: hotelA,
        target: { connectionId: claude.id, userId: person },
        actorUserId: person,
        reason: "self",
      });
      expect(await store.active(mine)).toBe(false);
      expect(await status(first)).toEqual(["closed", "revoked"]);
      expect(await status(second)).toEqual(["closed", "revoked"]);
      expect(await status(viaChatgpt)).toEqual(["pending", null]);

      // The owner's Off: every AI app's waiting change in the account closes.
      const other = { id: chatgpt.id, organizationId: hotelA, userId: person };
      await store.setConnectionsEnabled({
        organizationId: hotelA,
        enabled: false,
        actorUserId: person,
      });
      expect(await store.active(other)).toBe(false);
      expect(await status(viaChatgpt)).toEqual(["closed", "revoked"]);
      await store.setConnectionsEnabled({
        organizationId: hotelA,
        enabled: true,
        actorUserId: person,
      });
      expect(await store.active(other)).toBe(true);

      // The person loses PMS access: no change counts any more.
      await admin.query(
        `UPDATE identity.organization_memberships SET pms_access_enabled = false
          WHERE organization_id = $1 AND user_id = $2`,
        [hotelA, person],
      );
      expect(await store.active(other)).toBe(false);
    } finally {
      await operations.end();
      await admin.query("DELETE FROM platform.ai_operations WHERE property_id = $1", [property]);
      await admin.query("DELETE FROM hotel_catalog.properties WHERE id = $1", [property]);
    }
  });

  it("caps one AI app's changes: 10 waiting at once, 10 a day that always ask first; a retry gets its change back (VAY-2528)", async () => {
    const property = randomUUID();
    await admin.query(
      `INSERT INTO hotel_catalog.properties (id, public_id, display_name) VALUES ($1::uuid, $2, $2)`,
      [property, `${prefix}-${property}`],
    );
    const operations = createPgAiOperationStore({ connectionString: url! });
    const pool = new pg.Pool({ connectionString: url!, max: 1 });
    const caps = createPgChangeCaps(pool);
    const change = (connectionId: string, threadId = randomUUID()): ProposedChange => ({
      organizationId: hotelA,
      propertyId: property,
      userId: person,
      surface: "mcp",
      connectionId,
      client: CLAUDE,
      action: threadMarkDone,
      arguments: { propertyId: property, threadId, expectedThreadVersion: 1 },
    });
    const later = { name: threadMarkDone.name, groupAfterUndo: "do" } as const;
    const askFirst = { name: threadMarkDone.name, groupAfterUndo: "ask" } as const;
    try {
      const claude = await connect(hotelA);
      const chatgpt = await connect(hotelA, { clientId: CHATGPT });
      const asked: ProposedChange[] = [];
      for (let index = 0; index < MCP_CHANGES_WAITING_AT_ONCE; index += 1) {
        const each = change(claude.id);
        expect(await caps(each, later, [])).toBeNull();
        await operations.propose(each, new Date());
        asked.push(each);
      }
      // The 11th waits for an answer first; asking again for one of the ten gets it back.
      expect((await caps(change(claude.id), later, []))?.message).toMatch(/still waiting/);
      expect(await caps(asked[0]!, later, [])).toBeNull();
      // Another AI app of the same person counts on its own.
      expect(await caps(change(chatgpt.id), later, [])).toBeNull();

      // Answered: none waits, and the day's count is what's left.
      await admin.query(
        `UPDATE platform.ai_operations SET status = 'closed', close_reason = 'declined',
                finished_at = now() - interval '10 minutes'
          WHERE property_id = $1`,
        [property],
      );
      expect(await caps(change(claude.id), later, [])).toBeNull();
      expect((await caps(change(claude.id), askFirst, [threadMarkDone.name]))?.message).toMatch(
        /made 10 changes of this kind/,
      );
      // VAY-2635: cards of an action that runs without a Yes, asked first after a guest-data
      // read, count as asks (10 a day), not against the 50 of changes that run at once.
      expect((await caps(change(claude.id), askFirst, [], [threadMarkDone.name]))?.message).toMatch(
        /made 10 changes of this kind/,
      );
      expect(await caps(change(claude.id), later, [], [threadMarkDone.name])).toBeNull();
      // A retry of a change that ended over 2 minutes ago is a new ask, and capped as one.
      expect(await caps(asked[0]!, askFirst, [threadMarkDone.name])).not.toBeNull();
      // Changes over 24 hours old count no more.
      await admin.query(
        `UPDATE platform.ai_operations SET created_at = now() - interval '25 hours'
          WHERE property_id = $1`,
        [property],
      );
      expect(await caps(change(claude.id), askFirst, [threadMarkDone.name])).toBeNull();

      // VAY-2642: undos and Redos are a person's presses (or undo_change), never an ask: however
      // many there are, they count toward no limit; the change itself still counts.
      const holder = { holder: "caps-test", ms: 60_000 };
      const made = await operations.propose(change(claude.id), new Date());
      const started = await operations.start(made.operation.id, holder, new Date());
      await operations.finish(
        made.operation.id,
        started!.operation.leaseOwner!,
        { status: "done", result: {} },
        new Date(),
      );
      const done = (await operations.find(made.operation.id))!;
      for (let index = 0; index < 10; index += 1) {
        const undo = await operations.startUndo(
          {
            undoes: done,
            userId: person,
            client: CLAUDE,
            action: threadMarkDone,
            arguments: done.arguments,
          },
          holder,
          new Date(),
        );
        await operations.finish(
          undo.operation.id,
          undo.operation.leaseOwner!,
          { status: "failed", errorCode: "thread_version_conflict" },
          new Date(),
        );
      }
      expect(await caps(change(claude.id), askFirst, [threadMarkDone.name])).toBeNull();
    } finally {
      await operations.end();
      await pool.end();
      await admin.query("DELETE FROM platform.ai_operations WHERE property_id = $1", [property]);
      await admin.query("DELETE FROM hotel_catalog.properties WHERE id = $1", [property]);
    }
  });

  // VAY-2725: a new hotel's setup changes have their own 100 a day per AI app, apart from the 50.
  it("caps one AI app's setup changes at 100 a day, apart from the 50 that run at once (VAY-2725)", async () => {
    const property = randomUUID();
    await admin.query(
      `INSERT INTO hotel_catalog.properties (id, public_id, display_name) VALUES ($1::uuid, $2, $2)`,
      [property, `${prefix}-${property}`],
    );
    const operations = createPgAiOperationStore({ connectionString: url! });
    const pool = new pg.Pool({ connectionString: url!, max: 1 });
    const caps = createPgChangeCaps(pool);
    const regular = (connectionId: string): ProposedChange => ({
      organizationId: hotelA,
      propertyId: property,
      userId: person,
      surface: "mcp",
      connectionId,
      client: CLAUDE,
      action: threadMarkDone,
      arguments: { propertyId: property, threadId: randomUUID(), expectedThreadVersion: 1 },
    });
    const setup = (connectionId: string): ProposedChange => ({
      ...regular(connectionId),
      action: propertyPresentationSet,
      arguments: {
        propertyId: property,
        expectedProfileRevision: 1,
        locale: "en",
        media: { coverMediaObjectId: null, galleryMediaObjectIds: [] },
        shortDescription: `A quiet villa above the rice fields, ten minutes from the beach ${randomUUID()}.`,
        amenities: { reviewed: true, keys: ["wifi"] },
      },
    });
    const later = { name: threadMarkDone.name, groupAfterUndo: "do" } as const;
    const setupAction = {
      name: propertyPresentationSet.name,
      groupAfterUndo: "do",
      setupOnly: true,
    } as const;
    const answered = () =>
      admin.query(
        `UPDATE platform.ai_operations SET status = 'closed', close_reason = 'declined',
                finished_at = now() - interval '10 minutes'
          WHERE property_id = $1`,
        [property],
      );
    try {
      const claude = await connect(hotelA);
      for (let index = 0; index < MCP_CHANGES_PER_DAY; index += 1) {
        await operations.propose(regular(claude.id), new Date());
      }
      await answered();
      // The 50 are used up; an onboarding still goes on.
      expect((await caps(regular(claude.id), later, []))?.message).toMatch(/made 50 changes/);
      expect(await caps(setup(claude.id), setupAction, [])).toBeNull();
      for (let index = 0; index < MCP_SETUP_CHANGES_PER_DAY; index += 1) {
        await operations.propose(setup(claude.id), new Date());
      }
      await answered();
      expect((await caps(setup(claude.id), setupAction, []))?.message).toMatch(
        /made 100 setup changes/,
      );
      // ... and the setup changes never counted against the 50: still exactly 50 there.
      await admin.query(
        `DELETE FROM platform.ai_operations WHERE property_id = $1 AND action = $2`,
        [property, threadMarkDone.name],
      );
      expect(await caps(regular(claude.id), later, [])).toBeNull();
    } finally {
      await operations.end();
      await pool.end();
      await admin.query("DELETE FROM platform.ai_operations WHERE property_id = $1", [property]);
      await admin.query("DELETE FROM hotel_catalog.properties WHERE id = $1", [property]);
    }
  });

  // VAY-2663 (decision 279a): MCP changes run at once, so a hotel account's AI apps together make
  // at most 3 money changes and 10 that reach guests a day; a retry of one is not another.
  it("caps a hotel account's money and guest changes from all its AI apps (VAY-2663)", async () => {
    const property = randomUUID();
    await admin.query(
      `INSERT INTO hotel_catalog.properties (id, public_id, display_name) VALUES ($1::uuid, $2, $2)`,
      [property, `${prefix}-${property}`],
    );
    const operations = createPgAiOperationStore({ connectionString: url! });
    const pool = new pg.Pool({ connectionString: url!, max: 1 });
    const caps = createPgChangeCaps(pool);
    const change = (name: string, connectionId: string): ProposedChange => ({
      organizationId: hotelA,
      propertyId: property,
      userId: person,
      surface: "mcp",
      connectionId,
      client: CLAUDE,
      action: { ...threadMarkDone, name },
      arguments: { propertyId: property, threadId: randomUUID(), expectedThreadVersion: 1 },
    });
    const kind = (name: string) => ({ name, groupAfterUndo: "do" }) as const;
    const paid = kind("booking_mark_paid");
    const send = kind("inbox_message_send");
    const note = kind("booking_note_add");
    try {
      const claude = await connect(hotelA);
      const chatgpt = await connect(hotelA, { clientId: CHATGPT });
      const made: ProposedChange[] = [];
      for (let index = 0; index < MCP_MONEY_CHANGES_PER_DAY; index += 1) {
        const each = change(paid.name, index % 2 === 0 ? claude.id : chatgpt.id);
        expect(await caps(each, paid, [])).toBeNull();
        await operations.propose(each, new Date());
        made.push(each);
      }
      // A 4th money change from either AI app is made in vayada; a retry of one of the three isn't.
      expect((await caps(change(paid.name, chatgpt.id), paid, []))?.message).toMatch(
        /AI apps made 3 changes with money on this hotel account/,
      );
      expect(await caps(made[0]!, paid, [])).toBeNull();
      // A change that stays in vayada, and one that only reaches a guest, still go.
      expect(await caps(change(note.name, claude.id), note, [])).toBeNull();
      expect(await caps(change(send.name, claude.id), send, [])).toBeNull();

      for (let index = 0; index < MCP_GUEST_CHANGES_PER_DAY; index += 1) {
        await operations.propose(
          change(send.name, index % 2 === 0 ? claude.id : chatgpt.id),
          new Date(),
        );
      }
      expect((await caps(change(send.name, claude.id), send, []))?.message).toMatch(
        /AI apps made 10 changes that reach guests on this hotel account/,
      );
      // Another hotel account counts on its own.
      const other = await connect(hotelB);
      expect(
        await caps({ ...change(send.name, other.id), organizationId: hotelB }, send, []),
      ).toBeNull();

      // A change that never ran counts no more; one over 24 hours old neither.
      await admin.query(
        `UPDATE platform.ai_operations SET status = 'closed', close_reason = 'declined',
                finished_at = now() - interval '10 minutes'
          WHERE property_id = $1 AND action = 'inbox_message_send'`,
        [property],
      );
      expect(await caps(change(send.name, claude.id), send, [])).toBeNull();
      await admin.query(
        `UPDATE platform.ai_operations SET created_at = now() - interval '25 hours'
          WHERE property_id = $1 AND action = 'booking_mark_paid'`,
        [property],
      );
      expect(await caps(change(paid.name, claude.id), paid, [])).toBeNull();
    } finally {
      await operations.end();
      await pool.end();
      await admin.query("DELETE FROM platform.ai_operations WHERE property_id = $1", [property]);
      await admin.query("DELETE FROM hotel_catalog.properties WHERE id = $1", [property]);
    }
  });

  it("caps one AI app's cancellations and date changes at 5 bookings a day; asking again for one is not another (VAY-2560)", async () => {
    const property = randomUUID();
    await admin.query(
      `INSERT INTO hotel_catalog.properties (id, public_id, display_name) VALUES ($1::uuid, $2, $2)`,
      [property, `${prefix}-${property}`],
    );
    const operations = createPgAiOperationStore({ connectionString: url! });
    const pool = new pg.Pool({ connectionString: url!, max: 1 });
    const caps = createPgChangeCaps(pool);
    const change = (
      connectionId: string,
      guestBookingId: string = randomUUID(),
    ): ProposedChange => ({
      organizationId: hotelA,
      propertyId: property,
      userId: person,
      surface: "mcp",
      connectionId,
      client: CLAUDE,
      action: threadMarkDone,
      arguments: { propertyId: property, guestBookingId, previewId: randomUUID() },
    });
    const askFirst = [...BOOKING_CHANGE_ACTIONS, threadMarkDone.name];
    const cancel = { name: "booking_cancel", groupAfterUndo: "ask" } as const;
    const dates = { name: "booking_dates_change", groupAfterUndo: "ask" } as const;
    const other = { name: threadMarkDone.name, groupAfterUndo: "ask" } as const;
    const LIMIT =
      "This AI app made 5 cancellations or date changes in the last 24 hours, the most vayada allows. Try again later, or make the change in vayada.";
    // What the store keeps as the change's action (the stand-in change above is another).
    const recordAs = (name: string, where: string) =>
      admin.query(
        `UPDATE platform.ai_operations
            SET action = $2, status = 'closed', close_reason = 'changed',
                finished_at = now() - interval '10 minutes'
          WHERE property_id = $1 AND ${where}`,
        [property, name],
      );
    try {
      const claude = await connect(hotelA);
      const chatgpt = await connect(hotelA, { clientId: CHATGPT });
      // One booking asked for four times (each ask a new preview and card): one booking.
      const again = randomUUID().toUpperCase();
      for (let index = 0; index < 4; index += 1) {
        const each = change(claude.id, index % 2 ? again : again.toLowerCase());
        expect(await caps(each, cancel, askFirst)).toBeNull();
        await operations.propose(each, new Date());
      }
      await recordAs("booking_cancel", "true");
      // Four more bookings: two cancellations, two date changes.
      for (const action of [cancel, dates, cancel, dates]) {
        const each = change(claude.id);
        expect(await caps(each, action, askFirst)).toBeNull();
        await operations.propose(each, new Date());
        await recordAs(action.name, `status = 'pending'`);
      }
      // Five bookings: a sixth of either is refused.
      for (const action of [cancel, dates]) {
        expect((await caps(change(claude.id), action, askFirst))?.message).toBe(LIMIT);
      }
      // Asking again to cancel one already counted is not another; a date change of it is.
      expect(await caps(change(claude.id, again), cancel, askFirst)).toBeNull();
      expect((await caps(change(claude.id, again), dates, askFirst))?.message).toBe(LIMIT);
      // The day's other asks still have room (8 of 10), and another AI app counts on its own.
      expect(await caps(change(claude.id), other, askFirst)).toBeNull();
      expect(await caps(change(chatgpt.id), cancel, askFirst)).toBeNull();
      // Over 24 hours old, they count no more.
      await admin.query(
        `UPDATE platform.ai_operations SET created_at = now() - interval '25 hours'
          WHERE property_id = $1`,
        [property],
      );
      expect(await caps(change(claude.id), cancel, askFirst)).toBeNull();
    } finally {
      await operations.end();
      await pool.end();
      await admin.query("DELETE FROM platform.ai_operations WHERE property_id = $1", [property]);
      await admin.query("DELETE FROM hotel_catalog.properties WHERE id = $1", [property]);
    }
  });

  it("caps Ask AI's cancellations and date changes at 5 bookings a day per hotel account (VAY-2560)", async () => {
    const property = randomUUID();
    await admin.query(
      `INSERT INTO hotel_catalog.properties (id, public_id, display_name) VALUES ($1::uuid, $2, $2)`,
      [property, `${prefix}-${property}`],
    );
    const operations = createPgAiOperationStore({ connectionString: url! });
    const pool = new pg.Pool({ connectionString: url!, max: 1 });
    const caps = createPgChangeCaps(pool);
    const change = (
      organizationId: string,
      guestBookingId: string = randomUUID(),
      userId = person,
    ): ProposedChange => ({
      organizationId,
      propertyId: property,
      userId,
      surface: "in_app",
      conversationId: randomUUID(),
      requestScope: randomUUID(),
      client: "vayada",
      action: threadMarkDone,
      arguments: { propertyId: property, guestBookingId, previewId: randomUUID() },
    });
    const askFirst = [...BOOKING_CHANGE_ACTIONS, threadMarkDone.name];
    const cancel = { name: "booking_cancel", groupAfterUndo: "ask" } as const;
    const dates = { name: "booking_dates_change", groupAfterUndo: "ask" } as const;
    const other = { name: threadMarkDone.name, groupAfterUndo: "ask" } as const;
    const LIMIT =
      "Ask AI asked for 5 cancellations or date changes on this hotel account in the last 24 hours, the most vayada allows. Try again later, or make the change in vayada.";
    const recordAs = (name: string) =>
      admin.query(
        `UPDATE platform.ai_operations
            SET action = $2, status = 'closed', close_reason = 'changed',
                finished_at = now() - interval '10 minutes'
          WHERE property_id = $1 AND status = 'pending'`,
        [property, name],
      );
    try {
      // Five bookings on one account, asked by two people in their own chats.
      const again = randomUUID();
      const someoneElse = colleague;
      for (const [action, booking, who] of [
        [cancel, again, person],
        [dates, randomUUID(), someoneElse],
        [cancel, randomUUID(), person],
        [dates, randomUUID(), someoneElse],
        [cancel, randomUUID(), person],
      ] as const) {
        const each = change(hotelA, booking, who);
        expect(await caps(each, action, askFirst)).toBeNull();
        await operations.propose(each, new Date());
        await recordAs(action.name);
      }
      expect((await caps(change(hotelA), cancel, askFirst))?.message).toBe(LIMIT);
      expect(
        (await caps(change(hotelA, randomUUID(), someoneElse), dates, askFirst))?.message,
      ).toBe(LIMIT);
      // Asking again to cancel one already counted is not another; other changes have no cap in
      // the app, and another hotel account counts on its own.
      expect(await caps(change(hotelA, again.toUpperCase()), cancel, askFirst)).toBeNull();
      expect(await caps(change(hotelA), other, askFirst)).toBeNull();
      expect(await caps(change(hotelB), cancel, askFirst)).toBeNull();
      // Over 24 hours old, they count no more.
      await admin.query(
        `UPDATE platform.ai_operations SET created_at = now() - interval '25 hours'
          WHERE property_id = $1`,
        [property],
      );
      expect(await caps(change(hotelA), cancel, askFirst)).toBeNull();
    } finally {
      await operations.end();
      await pool.end();
      await admin.query("DELETE FROM platform.ai_operations WHERE property_id = $1", [property]);
      await admin.query("DELETE FROM hotel_catalog.properties WHERE id = $1", [property]);
    }
  });

  it("keeps the owner's guest data choices, never guest text with contacts, read on every call (VAY-2529)", async () => {
    await connect(hotelA);
    const off = { finance: null, guest_names: null, guest_text: null, contact_details: null };
    expect((await store.accountSettings(hotelA))?.guestData).toEqual(off);
    expect(await store.check(token())).toMatchObject({ ok: true, connection: { guestData: [] } });
    const set = (
      kind: "finance" | "guest_names" | "guest_text" | "contact_details",
      on: boolean,
      by = person,
    ) => store.setGuestData({ organizationId: hotelA, kind, on, actorUserId: by });

    expect(await set("guest_names", true)).toBe("saved");
    const first = (await store.accountSettings(hotelA))!.guestData.guest_names;
    expect(first).toEqual({ at: expect.any(String), byUserId: person, byName: null });
    // Turning it on again keeps who turned it on first.
    expect(await set("guest_names", true, colleague)).toBe("saved");
    expect((await store.accountSettings(hotelA))!.guestData.guest_names).toEqual(first);

    expect(await set("guest_text", true)).toBe("saved");
    expect(await set("contact_details", true)).toBe("locked");
    // The database refuses it too.
    await expect(
      admin.query(
        `UPDATE platform.ai_account_settings SET contact_details_on_at = now()
          WHERE organization_id = $1`,
        [hotelA],
      ),
    ).rejects.toMatchObject({ code: "23514" });
    expect(await store.check(token())).toMatchObject({
      ok: true,
      connection: { guestData: ["guest_names", "guest_text"] },
    });

    // Off is one step, and the next call goes without it.
    expect(await set("guest_text", false)).toBe("saved");
    expect((await store.accountSettings(hotelA))!.guestData.guest_text).toBeNull();
    expect(await set("contact_details", true)).toBe("saved");
    expect(await store.check(token())).toMatchObject({
      ok: true,
      connection: { guestData: ["guest_names", "contact_details"] },
    });
    // The AI apps switch keeps its own who and when.
    expect(await store.accountSettings(hotelA)).toMatchObject({
      connectionsEnabled: true,
      updatedByUserId: null,
    });

    // An account without a settings row gets one with its first choice; AI apps stay on.
    expect(
      await store.setGuestData({
        organizationId: hotelB,
        kind: "finance",
        on: true,
        actorUserId: person,
      }),
    ).toBe("saved");
    expect(await store.accountSettings(hotelB)).toMatchObject({
      connectionsEnabled: true,
      guestData: { ...off, finance: { byUserId: person } },
    });
  });
});
