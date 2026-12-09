import { randomBytes, randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { clientAddressHash, createPgIdentityPrivacyRepository } from "./routes/identityPrivacy.js";

const url = process.env["TEST_DATABASE_URL"];

// VAY-2430: consent records and privacy requests keep a keyed hash of the address, never the address.
describe.skipIf(!url)("identity privacy: where a request came from", () => {
  const pool = new pg.Pool({ connectionString: url });
  const repository = createPgIdentityPrivacyRepository({
    connectionString: url ?? "disabled",
    pool,
  });
  const userId = randomUUID();
  const address = "203.0.113.9";
  const hash = clientAddressHash(address, "test-privacy-client-address-key-0123456789abcdef");

  beforeAll(async () => {
    if (!/(test|verify)/i.test(new URL(url!).pathname))
      throw new Error("Refusing non-test database");
    await pool.query(
      `INSERT INTO identity.users (id, email, name, status) VALUES ($1::uuid, $2, 'VAY-2430', 'active')`,
      [userId, `vay-2430-${userId}@example.test`],
    );
  });
  afterAll(async () => {
    await pool.query("DELETE FROM identity.consent_history WHERE user_id = $1::uuid", [userId]);
    await pool.query("DELETE FROM identity.gdpr_requests WHERE user_id = $1::uuid", [userId]);
    await pool.query("DELETE FROM identity.user_consent_status WHERE user_id = $1::uuid", [userId]);
    await pool.query("DELETE FROM identity.users WHERE id = $1::uuid", [userId]);
    await pool.end();
  });

  it("stores the hash in consent history and GDPR requests, and no IP address", async () => {
    await repository.updateMarketingConsent({
      userId,
      marketingConsent: true,
      clientAddressHash: hash,
      userAgent: "vitest",
    });
    await repository.createGdprExportRequest({
      userId,
      clientAddressHash: hash,
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      downloadToken: randomBytes(32).toString("base64url"),
    });
    await repository.createGdprDeletionRequest({
      userId,
      clientAddressHash: hash,
      scheduledDeletionAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
    });
    expect(
      await repository.cancelGdprDeletionRequest({
        userId,
        clientAddressHash: hash,
        userAgent: "vitest",
      }),
    ).toBe(true);

    const history = (
      await pool.query<{ consent_type: string; metadata: Record<string, unknown> }>(
        "SELECT consent_type, metadata FROM identity.consent_history WHERE user_id = $1::uuid ORDER BY created_at, id",
        [userId],
      )
    ).rows;
    expect(history.map((row) => row.consent_type)).toEqual([
      "marketing",
      "deletion_request",
      "deletion_cancelled",
    ]);
    for (const row of history) {
      expect(row.metadata["clientAddressHash"]).toBe(hash);
      expect(row.metadata).not.toHaveProperty("ipAddress");
      expect(JSON.stringify(row.metadata)).not.toContain(address);
    }
    const requests = (
      await pool.query<{ request_type: string; ip_address: string | null }>(
        "SELECT request_type, ip_address FROM identity.gdpr_requests WHERE user_id = $1::uuid ORDER BY requested_at, id",
        [userId],
      )
    ).rows;
    expect(requests.map((row) => row.request_type).sort()).toEqual(["deletion", "export"]);
    for (const row of requests) expect(row.ip_address).toBe(hash);
  });

  it("stores nothing when there is no hash", async () => {
    await repository.updateMarketingConsent({
      userId,
      marketingConsent: false,
      clientAddressHash: null,
      userAgent: "vitest",
    });
    const latest = (
      await pool.query<{ metadata: Record<string, unknown> }>(
        "SELECT metadata FROM identity.consent_history WHERE user_id = $1::uuid AND consent_given = false AND consent_type = 'marketing'",
        [userId],
      )
    ).rows;
    expect(latest).toHaveLength(1);
    expect(latest[0]!.metadata["clientAddressHash"]).toBeNull();
  });
});
