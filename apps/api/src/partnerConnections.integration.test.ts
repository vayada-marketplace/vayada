import { randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";

import { createFakeVerifier, createPgIdentityRepository } from "@vayada/backend-auth";
import {
  createPgEntitlementRepository,
  createPgPropertyAccessRepository,
  createPgRolePermissionRepository,
} from "@vayada/backend-authorization";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildApp } from "./app.js";
import {
  createPgPartnerConnectionsRepository,
  pkceChallenge,
  sha256Hex,
  type PartnerConnectionsRepository,
} from "./domains/partnerConnections.js";
import { deriveWebhookSigningSecret } from "./domains/partnerWebhooks.js";
import {
  createHotelSetupOrdinaryLoginFixture,
  type HotelSetupOrdinaryLoginFixture,
} from "./hotelSetupOrdinaryLogin.fixture.js";
import {
  PartnerAppRegistrationRefusal,
  PartnerRegistrationIncomplete,
  registerPartnerApp,
  registerPartnerAppIntoSecretStore,
} from "./platform/partnerAppRegistration.js";
import { copyPartnerSecretToKeychain } from "./platform/partnerSecretToKeychain.js";
import { setPartnerWebhook } from "./platform/partnerWebhookAddress.js";

/**
 * VAY-2436: a hotel connects a partner app once and the app gets tokens for that hotel only; a
 * Disconnect or the app's revoke stops them. Identity, roles, property scope and the partner tables
 * are real PostgreSQL; the partner tables are written by the ordinary API login, as in production.
 */
const url = process.env["TEST_DATABASE_URL"];
const readyMadeRoles = new URL(
  "../../../packages/backend-migration/fixtures/ready-made-team-roles.sql",
  import.meta.url,
);
const REDIRECT = "https://partner.example/vayada/callback";
const organizationId = randomUUID();
const otherOrganizationId = randomUUID();
const [alpina, seeblick, otherHotel] = [randomUUID(), randomUUID(), randomUUID()];
/** The public site's lookup, by address: which hotel's page it shows there (VAY-2689). */
const livePages = new Map<
  string,
  { propertyId: string; customDomainUrl: string | null; bookingBaseUrl: string | null }
>();
const publicSite = {
  findProfileBySlug: async (slug: string) =>
    (livePages.has(slug) ? { hotel: livePages.get(slug) } : null) as never,
};
const people = {
  owner: {
    userId: randomUUID(),
    roleKey: "hotel_owner",
    teamRole: "Account admin",
    org: organizationId,
  },
  frontDesk: {
    userId: randomUUID(),
    roleKey: "front_desk",
    teamRole: "Front desk",
    org: organizationId,
  },
  otherOwner: {
    userId: randomUUID(),
    roleKey: "hotel_owner",
    teamRole: null,
    org: otherOrganizationId,
  },
} as const;
type Person = keyof typeof people;
const bearer = (person: Person) => ({ authorization: `Bearer workos-${person}` });
const verifier = randomBytes(32).toString("base64url");
const challenge = pkceChallenge(verifier);

describe.skipIf(!url)("partner apps and the hotel's one-time approval (VAY-2436)", () => {
  let admin: pg.Client;
  let fixture: HotelSetupOrdinaryLoginFixture;
  let pool: pg.Pool;
  let repository: PartnerConnectionsRepository;
  let app: ReturnType<typeof buildApp>;
  let clientId: string;
  let basic: string;

  const authorizeQuery = (overrides: Record<string, string | undefined> = {}) => {
    const values: Record<string, string | undefined> = {
      response_type: "code",
      client_id: clientId,
      redirect_uri: REDIRECT,
      scope: "promo_codes bookings",
      state: "state-123",
      code_challenge: challenge,
      code_challenge_method: "S256",
      ...overrides,
    };
    return Object.fromEntries(Object.entries(values).filter(([, v]) => v !== undefined)) as Record<
      string,
      string
    >;
  };

  async function approve(propertyId: string, person: Person = "owner") {
    return app.inject({
      method: "POST",
      url: "/api/booking/partner-authorizations",
      headers: bearer(person),
      payload: { authorization: authorizeQuery(), decision: "allow", propertyId },
    });
  }

  const codeOf = (redirectTo: string) => {
    const target = new URL(redirectTo);
    expect(target.origin + target.pathname).toBe(REDIRECT);
    expect(target.searchParams.get("state")).toBe("state-123");
    return target.searchParams.get("code")!;
  };

  const token = (fields: Record<string, string>, authorization = basic) =>
    app.inject({
      method: "POST",
      url: "/partner/oauth/token",
      headers: { authorization, "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams(fields).toString(),
    });

  const exchange = (code: string, codeVerifier = verifier) =>
    token({
      grant_type: "authorization_code",
      code,
      redirect_uri: REDIRECT,
      code_verifier: codeVerifier,
    });

  async function connect(propertyId = alpina) {
    const approved = await approve(propertyId);
    expect(approved.statusCode).toBe(200);
    const response = await exchange(codeOf(approved.json().redirectTo));
    expect(response.statusCode).toBe(200);
    return response.json() as { access_token: string; refresh_token: string; scope: string };
  }

  const hotel = (accessToken: string) =>
    app.inject({
      method: "GET",
      url: "/partner/v1/hotel",
      headers: { authorization: `Bearer ${accessToken}` },
    });

  beforeAll(async () => {
    const endpoint = new URL(url!);
    if (
      !["127.0.0.1", "localhost"].includes(endpoint.hostname) ||
      !/(^|[_-])test([_-]|$)/i.test(endpoint.pathname.slice(1))
    )
      throw new Error("Local test DB required");
    admin = new pg.Client({ connectionString: url });
    await admin.connect();
    for (const [id, name] of [
      [organizationId, "VAY-2436 account"],
      [otherOrganizationId, "VAY-2436 other account"],
    ])
      await admin.query(
        `INSERT INTO identity.organizations (id, kind, name, slug, workos_org_id)
         VALUES ($1::uuid, 'hotel_group', $2, $1::text, 'wk-org-' || $1::text)`,
        [id, name],
      );
    await admin.query(await readFile(readyMadeRoles, "utf8"), [[organizationId]]);
    for (const [id, name, org] of [
      [alpina, "Hotel Alpina", organizationId],
      [seeblick, "Seeblick", organizationId],
      [otherHotel, "Other Hotel", otherOrganizationId],
    ] as const) {
      await admin.query(
        `INSERT INTO hotel_catalog.properties (id, public_id, display_name) VALUES ($1::uuid, $1::text, $2)`,
        [id, name],
      );
      await admin.query(
        `INSERT INTO identity.organization_resource_links
           (organization_id, product, resource_type, resource_id, relationship)
         VALUES ($1::uuid, 'hotel_catalog', 'property', $2::text, 'owner'),
                ($1::uuid, 'booking', 'booking_hotel', $2::text, 'owner')`,
        [org, id],
      );
    }
    for (const org of [organizationId, otherOrganizationId])
      await admin.query(
        `INSERT INTO identity.product_entitlements (organization_id, product, entitlement_key, status)
         VALUES ($1, 'booking', 'booking-engine', 'active')`,
        [org],
      );
    await admin.query(
      "INSERT INTO pms.room_types (id, property_id, name, active) VALUES ($1, $2, 'Junior Suite', true), ($3, $2, 'Old Room', false)",
      [randomUUID(), alpina, randomUUID()],
    );
    for (const [person, { userId, roleKey, teamRole, org }] of Object.entries(people)) {
      await admin.query(`INSERT INTO identity.users (id, email, name) VALUES ($1, $2, $3)`, [
        userId,
        `${userId}@example.test`,
        person === "owner" ? "Anna Keller" : person,
      ]);
      await admin.query(
        `INSERT INTO identity.external_identities (user_id, provider, provider_user_id)
         VALUES ($1, 'workos', $2)`,
        [userId, `wk-user-${userId}`],
      );
      await admin.query(
        `INSERT INTO identity.organization_memberships
           (organization_id, user_id, status, role_key, access_origin, property_access_mode, role_definition_id)
         VALUES ($1::uuid, $2::uuid, 'active', $3, 'agency', 'all',
                 (SELECT id FROM identity.organization_roles WHERE organization_id = $1::uuid AND name = $4))`,
        [org, userId, roleKey, teamRole],
      );
    }

    fixture = await createHotelSetupOrdinaryLoginFixture(admin, url!);
    pool = new pg.Pool({ connectionString: fixture.connectionString, max: 3 });
    repository = createPgPartnerConnectionsRepository({ pool, publicSite });
    const registered = await registerPartnerApp(pool, {
      name: "Partner Test App",
      redirectUris: [REDIRECT],
      scopes: ["promo_codes", "bookings"],
      webhookUrl: "https://partner.example/vayada/webhooks",
      contactEmail: null,
      termsVersion: "partner-contract-2026-10-31",
    });
    clientId = registered.clientId;
    basic = `Basic ${Buffer.from(`${clientId}:${registered.clientSecret}`).toString("base64")}`;

    const sessions = new Map(
      Object.entries(people).map(([person, { userId, org }]) => [
        `workos-${person}`,
        {
          workosUserId: `wk-user-${userId}`,
          workosOrgId: `wk-org-${org}`,
          sessionId: `session-${person}`,
          expiresAt: Math.floor(Date.now() / 1000) + 3600,
        },
      ]),
    );
    const propertyAccessRepository = createPgPropertyAccessRepository({ connectionString: url! });
    app = buildApp({
      logger: false,
      auth: {
        verifier: createFakeVerifier(sessions),
        repository: createPgIdentityRepository({ connectionString: url! }),
        rolePermissionRepository: createPgRolePermissionRepository({ connectionString: url! }),
        entitlementRepository: createPgEntitlementRepository({ connectionString: url! }),
        propertyAccessRepository,
      },
      partnerConnections: { repository, propertyAccessRepository },
    });
    await app.ready();
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await pool?.end();
    await fixture?.drop();
    await admin?.end();
  });

  it("shows the approval page only for a registered app and return address, with the hotels this person may connect", async () => {
    const page = (query: Record<string, string>, person: Person = "owner") =>
      app.inject({
        method: "GET",
        url: `/api/booking/partner-authorizations?${new URLSearchParams(query)}`,
        headers: bearer(person),
      });

    const owner = await page(authorizeQuery());
    expect(owner.statusCode).toBe(200);
    expect(owner.json()).toEqual({
      app: { name: "Partner Test App" },
      scopes: ["promo_codes", "bookings"],
      properties: [
        { propertyId: alpina, name: "Hotel Alpina", promoCodesEnabled: true },
        { propertyId: seeblick, name: "Seeblick", promoCodesEnabled: true },
      ],
    });
    // Front desk can't manage promo codes, so it may connect nothing.
    expect((await page(authorizeQuery(), "frontDesk")).json().properties).toEqual([]);

    // Never sent back to an address that isn't registered.
    expect((await page(authorizeQuery({ client_id: "partner_unknown" }))).json()).toEqual({
      code: "invalid_client",
    });
    expect(
      (await page(authorizeQuery({ redirect_uri: "https://evil.example/callback" }))).json(),
    ).toEqual({ code: "invalid_redirect_uri" });
    // Other mistakes go back to the app, the OAuth way.
    for (const [overrides, error] of [
      [{ code_challenge_method: "plain" }, "invalid_request"],
      [{ code_challenge: undefined }, "invalid_request"],
      [{ scope: "promo_codes guests" }, "invalid_scope"],
      [{ response_type: "token" }, "unsupported_response_type"],
    ] as const) {
      const response = await page(authorizeQuery(overrides));
      expect(response.statusCode).toBe(400);
      const target = new URL(response.json().redirectTo);
      expect(target.searchParams.get("error")).toBe(error);
      expect(target.searchParams.get("state")).toBe("state-123");
    }
    expect(
      (await app.inject({ method: "GET", url: "/api/booking/partner-authorizations" })).statusCode,
    ).toBe(401);
  });

  it("lets only someone who manages the hotel's promo codes allow it, and sends Cancel back as access_denied", async () => {
    expect((await approve(alpina, "frontDesk")).statusCode).toBe(403);
    expect((await approve(otherHotel, "owner")).statusCode).toBe(403);
    expect((await approve(alpina, "otherOwner")).statusCode).toBe(403);

    const denied = await app.inject({
      method: "POST",
      url: "/api/booking/partner-authorizations",
      headers: bearer("frontDesk"),
      payload: { authorization: authorizeQuery(), decision: "deny" },
    });
    expect(denied.statusCode).toBe(200);
    const target = new URL(denied.json().redirectTo);
    expect(target.searchParams.get("error")).toBe("access_denied");
    expect(target.searchParams.get("code")).toBeNull();
  });

  it("swaps a code once, with the right secret, return address and PKCE verifier, for tokens that work for that hotel only", async () => {
    const code = codeOf((await approve(alpina)).json().redirectTo);

    const swapped = await exchange(code);
    expect(swapped.statusCode).toBe(200);
    const tokens = swapped.json();
    expect(tokens).toMatchObject({
      token_type: "Bearer",
      expires_in: 3600,
      scope: "promo_codes bookings",
      hotel: { hotelId: alpina, name: "Hotel Alpina" },
    });
    expect(tokens.access_token).toMatch(/^vyp_at_/);
    expect(tokens.refresh_token).toMatch(/^vyp_rt_/);
    expect(swapped.headers["cache-control"]).toBe("no-store");

    const read = await hotel(tokens.access_token);
    expect(read.statusCode).toBe(200);
    expect(read.json()).toEqual({
      hotelId: alpina,
      name: "Hotel Alpina",
      currency: null,
      bookingPageUrl: null,
      promoCodesEnabled: true,
      rooms: [{ roomId: expect.any(String), name: "Junior Suite" }],
    });

    // The same code again: refused, and what the first swap got stops working (RFC 6749 4.1.2).
    expect((await exchange(code)).json()).toEqual({ error: "invalid_grant" });
    expect((await hotel(tokens.access_token)).statusCode).toBe(401);
    expect(
      (await token({ grant_type: "refresh_token", refresh_token: tokens.refresh_token })).json(),
    ).toEqual({ error: "invalid_grant" });
  });

  it("gives the booking page address as the public site serves it, own domain first (VAY-2689)", async () => {
    const tokens = (await exchange(codeOf((await approve(alpina)).json().redirectTo))).json();
    const bookingPageUrl = async () =>
      (await hotel(tokens.access_token)).json().bookingPageUrl as string | null;

    // No address, then an address the site doesn't show (not published, or another hotel's page).
    expect(await bookingPageUrl()).toBeNull();
    const slug = `alpina-${randomUUID()}`;
    await admin.query(
      `INSERT INTO hotel_catalog.property_slugs (property_id, slug, purpose, status)
       VALUES ($1::uuid, $2, 'canonical', 'active')`,
      [alpina, slug],
    );
    expect(await bookingPageUrl()).toBeNull();
    livePages.set(slug, {
      propertyId: otherHotel,
      customDomainUrl: null,
      bookingBaseUrl: "https://other.next-booking.example",
    });
    expect(await bookingPageUrl()).toBeNull();

    // Published in setup: the site's page, and the hotel's own domain once it has one.
    livePages.set(slug, {
      propertyId: alpina,
      customDomainUrl: null,
      bookingBaseUrl: "https://alpina.next-booking.example/en",
    });
    expect(await bookingPageUrl()).toBe("https://alpina.next-booking.example");
    livePages.set(slug, {
      propertyId: alpina,
      customDomainUrl: "https://book.alpina.example/",
      bookingBaseUrl: "https://alpina.next-booking.example",
    });
    expect(await bookingPageUrl()).toBe("https://book.alpina.example");

    // Taken offline: none again.
    livePages.delete(slug);
    expect(await bookingPageUrl()).toBeNull();
  });

  it("refuses a wrong client secret, verifier, return address, form or grant type", async () => {
    const code = codeOf((await approve(alpina)).json().redirectTo);
    const wrongClient = await token(
      { grant_type: "authorization_code", code, redirect_uri: REDIRECT, code_verifier: verifier },
      `Basic ${Buffer.from(`${clientId}:vyp_cs_wrong`).toString("base64")}`,
    );
    expect(wrongClient.statusCode).toBe(401);
    expect(wrongClient.json()).toEqual({ error: "invalid_client" });
    expect(wrongClient.headers["www-authenticate"]).toContain("Basic");

    expect((await exchange(code, randomBytes(32).toString("base64url"))).json()).toEqual({
      error: "invalid_grant",
    });
    expect(
      (
        await token({
          grant_type: "authorization_code",
          code,
          redirect_uri: "https://partner.example/other",
          code_verifier: verifier,
        })
      ).json(),
    ).toEqual({ error: "invalid_grant" });
    const json = await app.inject({
      method: "POST",
      url: "/partner/oauth/token",
      headers: { authorization: basic },
      payload: { grant_type: "authorization_code", code },
    });
    expect(json.statusCode).toBe(400);
    expect(json.json()).toEqual({ error: "invalid_request" });
    expect((await token({ grant_type: "client_credentials" })).json()).toEqual({
      error: "unsupported_grant_type",
    });
    // The code still works after refused attempts, once.
    expect((await exchange(code)).statusCode).toBe(200);
  });

  it("rotates refresh tokens, and a refresh token used twice stops its whole family", async () => {
    const first = await connect();
    const refreshed = await token({
      grant_type: "refresh_token",
      refresh_token: first.refresh_token,
    });
    expect(refreshed.statusCode).toBe(200);
    const second = refreshed.json();
    expect(second.refresh_token).not.toBe(first.refresh_token);
    expect((await hotel(second.access_token)).statusCode).toBe(200);

    const narrowed = await token({
      grant_type: "refresh_token",
      refresh_token: second.refresh_token,
      scope: "bookings",
    });
    expect(narrowed.json().scope).toBe("bookings");
    const third = narrowed.json();
    // Only that access token was narrowed: the refresh token keeps both scopes (RFC 6749 6).
    const widened = await token({
      grant_type: "refresh_token",
      refresh_token: third.refresh_token,
      scope: "promo_codes",
    });
    expect(widened.json().scope).toBe("promo_codes");
    const fourth = widened.json();
    expect(
      (
        await token({
          grant_type: "refresh_token",
          refresh_token: fourth.refresh_token,
          scope: "guests",
        })
      ).json(),
    ).toEqual({ error: "invalid_scope" });

    // The first refresh token comes back: everything from that approval stops.
    expect(
      (await token({ grant_type: "refresh_token", refresh_token: first.refresh_token })).json(),
    ).toEqual({ error: "invalid_grant" });
    expect((await hotel(fourth.access_token)).statusCode).toBe(401);
    expect(
      (await token({ grant_type: "refresh_token", refresh_token: fourth.refresh_token })).json(),
    ).toEqual({ error: "invalid_grant" });
  });

  it("keeps WorkOS tokens and partner tokens apart: neither works on the other's routes", async () => {
    const tokens = await connect();
    const workosAtPartner = await app.inject({
      method: "GET",
      url: "/partner/v1/hotel",
      headers: bearer("owner"),
    });
    expect(workosAtPartner.statusCode).toBe(401);
    expect(workosAtPartner.json()).toEqual({
      error: { code: "unauthenticated", message: "A valid access token is required." },
    });
    const partnerAtApi = await app.inject({
      method: "GET",
      url: `/api/booking/properties/${alpina}/partner-connections`,
      headers: { authorization: `Bearer ${tokens.access_token}` },
    });
    expect(partnerAtApi.statusCode).toBe(401);
    const refreshAsAccess = await hotel(tokens.refresh_token);
    expect(refreshAsAccess.statusCode).toBe(401);
    const unknown = await app.inject({
      method: "GET",
      url: "/partner/v1/unknown",
      headers: { authorization: `Bearer ${tokens.access_token}` },
    });
    expect(unknown.statusCode).toBe(404);
    expect(unknown.json().error.code).toBe("not_found");
  });

  it("lists the hotel's connected apps and Disconnect stops every token at once", async () => {
    const tokens = await connect();
    const list = await app.inject({
      method: "GET",
      url: `/api/booking/properties/${alpina}/partner-connections`,
      headers: bearer("owner"),
    });
    expect(list.statusCode).toBe(200);
    const { connections, canManage } = list.json();
    expect(canManage).toBe(true);
    // Re-approving keeps one connection per app and hotel.
    expect(connections).toEqual([
      {
        connectionId: expect.any(String),
        appName: "Partner Test App",
        scopes: ["promo_codes", "bookings"],
        approvedAt: expect.any(String),
        approvedByName: "Anna Keller",
      },
    ]);
    expect(
      (
        await app.inject({
          method: "GET",
          url: `/api/booking/properties/${alpina}/partner-connections`,
          headers: bearer("otherOwner"),
        })
      ).statusCode,
    ).toBe(403);
    const disconnect = (person: Person) =>
      app.inject({
        method: "DELETE",
        url: `/api/booking/properties/${alpina}/partner-connections/${connections[0].connectionId}`,
        headers: bearer(person),
      });
    expect((await disconnect("frontDesk")).statusCode).toBe(403);
    expect((await disconnect("owner")).statusCode).toBe(204);
    expect((await disconnect("owner")).statusCode).toBe(404);

    expect((await hotel(tokens.access_token)).statusCode).toBe(401);
    expect(
      (await token({ grant_type: "refresh_token", refresh_token: tokens.refresh_token })).json(),
    ).toEqual({ error: "invalid_grant" });
    const after = await app.inject({
      method: "GET",
      url: `/api/booking/properties/${alpina}/partner-connections`,
      headers: bearer("owner"),
    });
    expect(after.json().connections).toEqual([]);
    const row = await admin.query(
      `SELECT status, revocation_reason, revoked_by_user_id::text AS "revokedBy"
       FROM distribution.partner_connections WHERE id = $1`,
      [connections[0].connectionId],
    );
    expect(row.rows[0]).toEqual({
      status: "revoked",
      revocation_reason: "hotel_disconnected",
      revokedBy: people.owner.userId,
    });
  });

  it("lets the app disconnect itself with its revoke call, which answers 200 even for unknown tokens", async () => {
    const tokens = await connect(seeblick);
    const revoke = (value: string, authorization = basic) =>
      app.inject({
        method: "POST",
        url: "/partner/oauth/revoke",
        headers: { authorization, "content-type": "application/x-www-form-urlencoded" },
        payload: new URLSearchParams({ token: value }).toString(),
      });
    expect((await revoke(tokens.refresh_token, "Basic bm9wZTpub3Bl")).statusCode).toBe(401);
    expect((await hotel(tokens.access_token)).statusCode).toBe(200);
    expect((await revoke("vyp_rt_unknown")).statusCode).toBe(200);
    expect((await revoke(tokens.refresh_token)).statusCode).toBe(200);
    expect((await hotel(tokens.access_token)).statusCode).toBe(401);
    const row = await admin.query(
      `SELECT status, revocation_reason FROM distribution.partner_connections
       WHERE property_id = $1 ORDER BY created_at DESC LIMIT 1`,
      [seeblick],
    );
    expect(row.rows[0]).toEqual({ status: "revoked", revocation_reason: "partner_revoked" });
  });

  it("lets a code expire after five minutes and an access token after an hour", async () => {
    const approved = await approve(alpina);
    const code = codeOf(approved.json().redirectTo);
    const app0 = (await repository.findApp(clientId))!;
    const later = createPgPartnerConnectionsRepository({
      pool,
      publicSite,
      now: () => new Date(Date.now() + 301_000),
    });
    expect(
      await later.exchangeCode({ app: app0, code, redirectUri: REDIRECT, codeVerifier: verifier }),
    ).toEqual({ error: "invalid_grant" });

    const grant = await repository.exchangeCode({
      app: app0,
      code,
      redirectUri: REDIRECT,
      codeVerifier: verifier,
    });
    if ("error" in grant) throw new Error("expected tokens");
    expect(await repository.authenticateAccessToken(grant.accessToken)).toMatchObject({
      propertyId: alpina,
      scopes: ["promo_codes", "bookings"],
    });
    const nextHour = createPgPartnerConnectionsRepository({
      pool,
      publicSite,
      now: () => new Date(Date.now() + 3_601_000),
    });
    expect(await nextHour.authenticateAccessToken(grant.accessToken)).toBeNull();

    // Only hashes are stored.
    const stored = await admin.query(
      `SELECT count(*)::int AS n FROM distribution.partner_tokens WHERE token_hash = $1 OR token_hash = $2`,
      [grant.accessToken, grant.refreshToken],
    );
    expect(stored.rows[0].n).toBe(0);
  });

  it("saves an app only once the secret store holds its credentials (VAY-2441)", async () => {
    const registration = {
      name: "Creator Links test",
      redirectUris: [
        "http://localhost:3000/admin/connect/vayada",
        "http://localhost:3000/hotel/connect/vayada",
      ],
      scopes: ["promo_codes", "bookings"] as ("promo_codes" | "bookings")[],
      webhookUrl: null,
      contactEmail: null,
      termsVersion: "partner-contract-2026-10-31",
    };
    const secrets = new Map<string, string>();
    const saved = await registerPartnerAppIntoSecretStore(
      pool,
      registration,
      "partner-apps/test/creator-links-test",
      async (name, value) => {
        secrets.set(name, value);
      },
      null,
    );
    expect(Object.keys(saved).sort()).toEqual(["appId", "clientId"]);
    const credentials = JSON.parse(secrets.get("partner-apps/test/creator-links-test")!);
    expect(Object.keys(credentials).sort()).toEqual(["clientId", "clientSecret"]);
    expect(credentials.clientId).toBe(saved.clientId);
    const row = await admin.query(
      `SELECT credential_hash_ref, redirect_uris FROM distribution.external_api_clients
       WHERE public_client_id = $1`,
      [saved.clientId],
    );
    expect(row.rows[0]).toEqual({
      credential_hash_ref: `sha256:${sha256Hex(credentials.clientSecret)}`,
      redirect_uris: registration.redirectUris,
    });

    // Storing fails (a timeout, say): nothing is saved, and the error names the secret and client
    // id so a secret that did get stored is never handed over.
    let failedClientId = "";
    const failure = await registerPartnerAppIntoSecretStore(
      pool,
      registration,
      "partner-apps/test/timed-out",
      async (_name, value) => {
        failedClientId = JSON.parse(value).clientId;
        throw Object.assign(new Error("timed out"), { name: "TimeoutError" });
      },
      null,
    ).then(
      () => null,
      (caught: unknown) => caught,
    );
    expect(failure).toBeInstanceOf(PartnerRegistrationIncomplete);
    expect(failure).toMatchObject({
      secretName: "partner-apps/test/timed-out",
      clientId: failedClientId,
      appSaved: "no",
    });
    expect((failure as Error).message).not.toContain("vyp_cs_");

    // The name is taken: refused, nothing saved.
    let refusedClientId = "";
    await expect(
      registerPartnerAppIntoSecretStore(
        pool,
        registration,
        "partner-apps/test/taken",
        async (_name, value) => {
          refusedClientId = JSON.parse(value).clientId;
          throw new PartnerAppRegistrationRefusal("partner-apps/test/taken already exists");
        },
        null,
      ),
    ).rejects.toBeInstanceOf(PartnerAppRegistrationRefusal);

    const none = await admin.query(
      `SELECT count(*)::int AS n FROM distribution.external_api_clients
       WHERE public_client_id = ANY($1::text[])`,
      [[failedClientId, refusedClientId]],
    );
    expect(failedClientId).toMatch(/^partner_[0-9a-f]{24}$/);
    expect(refusedClientId).toMatch(/^partner_[0-9a-f]{24}$/);
    expect(none.rows[0].n).toBe(0);
  });

  it("hands an app with a webhook address its webhook signing secret too (VAY-2438)", async () => {
    const registration = {
      name: "Webhook partner",
      redirectUris: ["https://partner.example/callback"],
      scopes: ["promo_codes", "bookings"] as ("promo_codes" | "bookings")[],
      webhookUrl: "https://partner.example/webhooks/vayada",
      contactEmail: null,
      termsVersion: "partner-contract-2026-10-31",
    };
    const signingKey = randomBytes(32);
    const secrets = new Map<string, string>();
    const store = async (name: string, value: string) => {
      secrets.set(name, value);
    };
    const saved = await registerPartnerAppIntoSecretStore(
      pool,
      registration,
      "partner-apps/test/webhook-partner",
      store,
      signingKey,
    );
    const text = secrets.get("partner-apps/test/webhook-partner")!;
    const credentials = JSON.parse(text);
    // The secret the delivery job signs with: version 1, the new app's webhook_secret_version.
    expect(credentials).toMatchObject({
      clientId: saved.clientId,
      webhookSigningSecret: deriveWebhookSigningSecret(signingKey, saved.clientId, 1),
    });
    // The Mac command takes it as it is stored.
    const keychain = new Map<string, string>();
    await copyPartnerSecretToKeychain({
      secretName: "partner-apps/test/webhook-partner",
      source: { read: async () => text, delete: async () => undefined },
      keychain: {
        write: async (account, value) => {
          keychain.set(account, value);
        },
        read: async (account) => keychain.get(account) ?? null,
      },
    });
    expect(keychain.get("VAYADA_WEBHOOK_SECRET")).toBe(credentials.webhookSigningSecret);

    // Without the signing key there would be no secret to hand over: refused, nothing saved.
    const before = await admin.query(
      `SELECT count(*)::int AS n FROM distribution.external_api_clients`,
    );
    await expect(
      registerPartnerAppIntoSecretStore(
        pool,
        registration,
        "partner-apps/test/no-key",
        store,
        null,
      ),
    ).rejects.toThrow("--webhook-url needs PARTNER_WEBHOOK_SIGNING_KEY");
    const after = await admin.query(
      `SELECT count(*)::int AS n FROM distribution.external_api_clients`,
    );
    expect(after.rows[0].n).toBe(before.rows[0].n);
    expect(secrets.has("partner-apps/test/no-key")).toBe(false);
  });

  it("sets a registered app's webhook address with a new signing secret, and clears it (VAY-2441)", async () => {
    const registered = await registerPartnerApp(pool, {
      name: "Later webhook partner",
      redirectUris: ["https://partner.example/callback"],
      scopes: ["promo_codes", "bookings"],
      webhookUrl: null,
      contactEmail: null,
      termsVersion: "partner-contract-2026-10-31",
    });
    const signingKey = randomBytes(32);
    const secrets = new Map<string, string>();
    const store = async (name: string, value: string) => {
      secrets.set(name, value);
    };
    const appRow = async () =>
      (
        await admin.query(
          `SELECT webhook_url AS "webhookUrl", webhook_secret_version AS "version"
           FROM distribution.external_api_clients WHERE public_client_id = $1`,
          [registered.clientId],
        )
      ).rows[0];
    const url = "https://tunnel.example/webhooks/vayada";

    // Set: the address and the next secret version, whose secret only the store holds.
    expect(
      await setPartnerWebhook(
        pool,
        { clientId: registered.clientId, webhookUrl: url },
        "partner-apps/test/later-webhook",
        store,
        signingKey,
      ),
    ).toEqual({ appId: registered.appId, webhookSecretVersion: 2 });
    expect(await appRow()).toEqual({ webhookUrl: url, version: 2 });
    const text = secrets.get("partner-apps/test/later-webhook")!;
    expect(JSON.parse(text)).toEqual({
      clientId: registered.clientId,
      webhookSigningSecret: deriveWebhookSigningSecret(signingKey, registered.clientId, 2),
    });

    // The Mac command hands over the webhook secret alone; the client secret stays as it was.
    const keychain = new Map([
      ["VAYADA_CLIENT_ID", registered.clientId],
      ["VAYADA_CLIENT_SECRET", registered.clientSecret],
    ]);
    const handed = await copyPartnerSecretToKeychain({
      secretName: "partner-apps/test/later-webhook",
      source: { read: async () => text, delete: async () => undefined },
      keychain: {
        write: async (account, value) => {
          keychain.set(account, value);
        },
        read: async (account) => keychain.get(account) ?? null,
      },
    });
    expect(handed).toEqual({
      clientId: registered.clientId,
      stored: ["VAYADA_CLIENT_ID", "VAYADA_WEBHOOK_SECRET"],
      replaced: [],
      leftOver: ["VAYADA_CLIENT_SECRET"],
    });
    expect(keychain.get("VAYADA_CLIENT_SECRET")).toBe(registered.clientSecret);
    expect(keychain.get("VAYADA_WEBHOOK_SECRET")).toBe(
      deriveWebhookSigningSecret(signingKey, registered.clientId, 2),
    );

    // The store fails: nothing changes. An unknown app: refused, nothing stored.
    await expect(
      setPartnerWebhook(
        pool,
        { clientId: registered.clientId, webhookUrl: "https://other.example/hook" },
        "partner-apps/test/failed",
        async () => {
          throw new Error("timeout");
        },
        signingKey,
      ),
    ).rejects.toBeInstanceOf(PartnerRegistrationIncomplete);
    expect(await appRow()).toEqual({ webhookUrl: url, version: 2 });
    await expect(
      setPartnerWebhook(
        pool,
        { clientId: "partner_000000000000000000000000", webhookUrl: url },
        "partner-apps/test/unknown",
        store,
        signingKey,
      ),
    ).rejects.toThrow("No active partner app has that client id");
    expect(secrets.has("partner-apps/test/unknown")).toBe(false);

    // Without the signing key: refused before anything is written.
    await expect(
      setPartnerWebhook(
        pool,
        { clientId: registered.clientId, webhookUrl: url },
        "partner-apps/test/no-key",
        store,
        null,
      ),
    ).rejects.toThrow("PARTNER_WEBHOOK_SIGNING_KEY");

    // Clear: no address, the version kept, nothing handed over.
    await setPartnerWebhook(
      pool,
      { clientId: registered.clientId, webhookUrl: null },
      null,
      store,
      null,
    );
    expect(await appRow()).toEqual({ webhookUrl: null, version: 2 });
    expect([...secrets.keys()]).toEqual(["partner-apps/test/later-webhook"]);
  });
});
