import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { readPlanFeeHotels } from "./planFeeCheck.js";
import { TEST_HOTEL_IDS } from "./pricingPublicationFreshness.js";

const url = process.env.TEST_DATABASE_URL;
if (url && !new URL(url).pathname.endsWith("_test")) throw new Error("Test database required");

type Hotel = {
  id?: string;
  provider?: "stripe" | "vayada";
  card?: boolean;
  plan?: "commission" | "fixed";
  subscription?: string;
  billingStatus?: string;
};
const hotels: Record<string, Hotel> = {
  commissionStripe: { plan: "commission" },
  commissionVayada: { provider: "vayada", plan: "commission" },
  commissionEnded: { plan: "commission", subscription: "canceled" },
  fixed: { plan: "fixed", subscription: "active" },
  // The webhook that activates Fixed never came: the fee isn't charged, so it isn't reported.
  commissionPaysFixed: { plan: "commission", subscription: "active" },
  suspended: { plan: "commission", billingStatus: "suspended" },
  noPlan: {},
  cardOff: { plan: "commission", card: false },
  testHotel: { id: "103a5fe7-05a4-4bf2-8a75-67a9ceaf9f21", plan: "commission" },
};
const ids = Object.fromEntries(
  Object.entries(hotels).map(([name, hotel]) => [name, hotel.id ?? randomUUID()]),
);

describe.skipIf(!url)("plan fee check reads (VAY-2748)", () => {
  const pool = new pg.Pool({ connectionString: url, max: 2 });
  const organizationId = randomUUID();

  const clear = async () => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL session_replication_role = replica");
      for (const table of [
        "finance.billing_entitlements",
        "finance.payment_settings",
        "finance.payment_provider_accounts",
        "pms.property_pricing_settings",
      ])
        await client.query(`DELETE FROM ${table} WHERE property_id = ANY($1::uuid[])`, [
          Object.values(ids),
        ]);
      await client.query("DELETE FROM hotel_catalog.properties WHERE id = ANY($1::uuid[])", [
        Object.values(ids),
      ]);
      await client.query("DELETE FROM identity.organizations WHERE id = $1", [organizationId]);
      await client.query("COMMIT");
    } finally {
      client.release();
    }
  };

  beforeAll(async () => {
    await clear();
    await pool.query(
      `INSERT INTO identity.organizations (id, kind, name, slug, status)
       VALUES ($1::uuid, 'hotel_group', 'VAY-2748', $2, 'active')`,
      [organizationId, `vay-2748-${organizationId}`],
    );
    for (const [name, hotel] of Object.entries(hotels)) {
      const id = ids[name]!;
      const provider = hotel.provider ?? "stripe";
      await pool.query(
        "INSERT INTO hotel_catalog.properties(id,public_id,display_name) VALUES ($1::uuid,$1::text,$2)",
        [id, name],
      );
      await pool.query(
        `INSERT INTO pms.property_pricing_settings (property_id, currency, pricing_currency_revision)
         VALUES ($1::uuid, 'EUR', 1)`,
        [id],
      );
      const account = await pool.query<{ id: string }>(
        `INSERT INTO finance.payment_provider_accounts (property_id, account_scope, provider,
           provider_account_id, status, onboarding_status, charges_enabled, payouts_enabled,
           default_currency, capabilities, account_metadata, card_capability_revision)
         VALUES ($1::uuid,'property',$2,$3,'active','completed',TRUE,TRUE,'EUR',
           ARRAY['card_payments'],$4::jsonb,3) RETURNING id::text`,
        [
          id,
          provider,
          provider === "vayada" ? `vayada:${id}` : `acct_${randomUUID().replaceAll("-", "")}`,
          provider === "vayada" ? "{}" : '{"detailsSubmitted":true,"cardPaymentsStatus":"active"}',
        ],
      );
      await pool.query(
        `INSERT INTO finance.payment_settings (property_id, provider_account_id, payments_enabled,
           accepted_methods, default_currency, payment_readiness_contract_version,
           payment_methods_revision, source_pricing_currency_revision)
         VALUES ($1::uuid, $2::uuid, TRUE, $3::text[], 'EUR', 'finance-payment-readiness.v1', 1, 1)`,
        [id, account.rows[0]!.id, hotel.card === false ? ["pay_at_property"] : ["card"]],
      );
      if (hotel.plan)
        await pool.query(
          `INSERT INTO finance.billing_entitlements (organization_id, property_id, product,
             entitlement_key, billing_status, plan_key, provider_subscription_status)
           VALUES ($1::uuid, $2::uuid, 'booking', 'direct-booking-finance', $3, $4, $5)`,
          [
            organizationId,
            id,
            hotel.billingStatus ?? "active",
            hotel.plan,
            hotel.subscription ?? null,
          ],
        );
    }
  });
  afterAll(async () => {
    await clear();
    await pool.end();
  });

  it("lists the hotels that can take cards and which of them are charged the plan fee", async () => {
    expect(TEST_HOTEL_IDS as readonly string[]).toContain(hotels.testHotel!.id);
    const found = (await readPlanFeeHotels(pool)).filter(({ propertyId }) =>
      Object.values(ids).includes(propertyId),
    );
    expect(found).toEqual(
      [
        ["commissionEnded", true],
        ["commissionPaysFixed", false],
        ["commissionStripe", true],
        ["commissionVayada", true],
        ["fixed", false],
        ["noPlan", false],
        ["suspended", false],
      ].map(([name, chargesPlanFee]) => ({
        propertyId: ids[name as string],
        name,
        provider: name === "commissionVayada" ? "vayada" : "stripe",
        chargesPlanFee,
      })),
    );
  });
});
