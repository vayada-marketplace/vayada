import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  IdempotencyKeyConflictError,
  retrySafeLogOf,
  type RetryKeySpec,
  type WriteContext,
} from "./domains/retrySafeWrite.js";
import { createHotelSetupOrdinaryLoginFixture } from "./hotelSetupOrdinaryLogin.fixture.js";
import {
  createPgTargetBookingAddonItemsRepository,
  type CreateBookingAddonItemBody,
} from "./routes/bookingAddonItems.js";
import {
  createPgTargetBookingPromoCodesRepository,
  type CreateBookingPromoCodeBody,
} from "./routes/bookingPromoCodes.js";

const url = process.env.TEST_DATABASE_URL;

/**
 * VAY-2523: promo code and add-on writes are safe to repeat. A repeat with the same
 * Idempotency-Key gets the first result and changes nothing; every write leaves one audit row
 * with the actor and the correlation id. Runs on the ordinary API login.
 */
describe.skipIf(!url)("Retry-safe promo code and add-on writes (VAY-2523)", () => {
  const admin = new pg.Client({ connectionString: url });
  let fixture: Awaited<ReturnType<typeof createHotelSetupOrdinaryLoginFixture>>;
  let pool: pg.Pool;
  const propertyId = randomUUID();
  const actorUserId = randomUUID();
  const promo: CreateBookingPromoCodeBody = {
    code: "RETRY10",
    discountType: "percentage",
    discountValue: "10",
    minBookingValue: null,
    applicableRoomIds: null,
    validFrom: null,
    validUntil: "2027-03-01",
    stayDateFrom: null,
    stayDateUntil: null,
    isActive: false,
    maxUses: 20,
  };
  const transfer: CreateBookingAddonItemBody = {
    name: "Airport Transfer",
    description: "",
    price: "50.00",
    currency: "",
    category: "transport",
    imageMediaObjectId: null,
    duration: null,
    pricingModel: "per_stay",
    publicVisible: true,
    status: "active",
    sortOrder: 0,
    ownershipKind: "property",
    partnerCommissionRate: null,
  };

  function write(key: string | null, correlationId = `call-${randomUUID()}`): WriteContext {
    return {
      idempotencyKey: key,
      actorUserId,
      requestId: randomUUID(),
      correlationId,
      source: "agent",
    };
  }

  async function count(sql: string, values: unknown[] = [propertyId]): Promise<number> {
    const result = await admin.query<{ n: string }>(sql, values);
    return Number(result.rows[0]?.n ?? 0);
  }

  const audits = (action: string) =>
    count(
      `SELECT count(*)::text AS n FROM platform.product_audit_events
       WHERE property_id = $1::uuid AND action = $2`,
      [propertyId, action],
    );

  beforeAll(async () => {
    const endpoint = new URL(url!);
    if (
      !["127.0.0.1", "localhost"].includes(endpoint.hostname) ||
      !/(^|[_-])test([_-]|$)/i.test(endpoint.pathname.slice(1))
    )
      throw new Error("Local test DB required");
    await admin.connect();
    fixture = await createHotelSetupOrdinaryLoginFixture(admin, url!);
    pool = new pg.Pool({ connectionString: fixture.connectionString, max: 4 });
    await admin.query(
      "INSERT INTO hotel_catalog.properties(id,public_id,display_name) VALUES($1::uuid,$2,'VAY-2523')",
      [propertyId, `vay2523-${propertyId.slice(0, 8)}`],
    );
    await admin.query(
      "INSERT INTO pms.property_pricing_settings(property_id,currency) VALUES($1::uuid,'EUR')",
      [propertyId],
    );
    await admin.query(
      `INSERT INTO identity.users (id, email, name, status)
       VALUES ($1::uuid, $2, 'VAY-2523', 'active')`,
      [actorUserId, `vay2523-${actorUserId.slice(0, 8)}@example.test`],
    );
  });

  afterAll(async () => {
    await pool?.end();
    await admin.query("BEGIN");
    await admin.query("SET LOCAL session_replication_role = replica");
    for (const table of [
      "platform.product_audit_events",
      "platform.idempotency_keys",
      "booking.addon_definitions",
      "booking.promo_definitions",
      "pms.property_pricing_settings",
    ])
      await admin.query(`DELETE FROM ${table} WHERE property_id=$1::uuid`, [propertyId]);
    await admin.query("DELETE FROM hotel_catalog.properties WHERE id=$1::uuid", [propertyId]);
    await admin.query("DELETE FROM identity.users WHERE id=$1::uuid", [actorUserId]);
    await admin.query("COMMIT");
    await fixture?.drop();
    await admin.end();
  });

  it("creates a promo code once for a repeated key, with one audit row", async () => {
    const promos = createPgTargetBookingPromoCodesRepository({
      connectionString: fixture.connectionString,
      pool,
    });
    const first = write("promo-create-1", "call-promo-1");
    const created = await promos.createPromoCodeByHotelId(propertyId, promo, first);
    const repeated = await promos.createPromoCodeByHotelId(propertyId, promo, {
      ...first,
      requestId: randomUUID(),
    });

    expect(repeated).toEqual(created);
    expect(
      await count(
        "SELECT count(*)::text AS n FROM booking.promo_definitions WHERE property_id=$1::uuid",
      ),
    ).toBe(1);
    const audit = await admin.query(
      `SELECT actor_type, actor_user_id::text AS actor, correlation_id, target_resource_id,
              idempotency_key_id IS NOT NULL AS keyed, audit_metadata ->> 'source' AS source
       FROM platform.product_audit_events
       WHERE property_id = $1::uuid AND action = 'booking.promo_code.create'`,
      [propertyId],
    );
    expect(audit.rows).toEqual([
      {
        actor_type: "user",
        actor: actorUserId,
        correlation_id: "call-promo-1",
        target_resource_id: created?.promoCodeId,
        keyed: true,
        source: "agent",
      },
    ]);
  });

  it("refuses the same key for another request and changes nothing", async () => {
    const promos = createPgTargetBookingPromoCodesRepository({
      connectionString: fixture.connectionString,
      pool,
    });
    await expect(
      promos.createPromoCodeByHotelId(
        propertyId,
        { ...promo, code: "OTHER" },
        write("promo-create-1"),
      ),
    ).rejects.toBeInstanceOf(IdempotencyKeyConflictError);
    expect(
      await count(
        "SELECT count(*)::text AS n FROM booking.promo_definitions WHERE property_id=$1::uuid",
      ),
    ).toBe(1);
  });

  it("keeps no key for a write that failed, so a retry can run", async () => {
    const promos = createPgTargetBookingPromoCodesRepository({
      connectionString: fixture.connectionString,
      pool,
    });
    // The code exists already: the write fails and its key is not kept.
    await expect(
      promos.createPromoCodeByHotelId(propertyId, promo, write("promo-create-2")),
    ).rejects.toThrow();
    await expect(
      promos.createPromoCodeByHotelId(
        propertyId,
        { ...promo, code: "RETRY15" },
        write("promo-create-2"),
      ),
    ).resolves.toMatchObject({ code: "RETRY15" });
  });

  it("updates and retires a promo code once for a repeated key", async () => {
    const promos = createPgTargetBookingPromoCodesRepository({
      connectionString: fixture.connectionString,
      pool,
    });
    const code = (await promos.listPromoCodesByHotelId(propertyId))!.find(
      (row) => row.code === "RETRY10",
    )!;
    const update = write("promo-update-1");
    const updated = await promos.updatePromoCodeByHotelId(
      propertyId,
      code.promoCodeId,
      { maxUses: 5 },
      update,
    );
    const repeated = await promos.updatePromoCodeByHotelId(
      propertyId,
      code.promoCodeId,
      { maxUses: 5 },
      update,
    );
    expect(repeated).toEqual(updated);
    expect(updated).toMatchObject({ maxUses: 5 });
    expect(await audits("booking.promo_code.update")).toBe(1);

    const retire = write("promo-retire-1");
    await expect(
      promos.retirePromoCodeByHotelId(propertyId, code.promoCodeId, retire),
    ).resolves.toBe(true);
    await expect(
      promos.retirePromoCodeByHotelId(propertyId, code.promoCodeId, retire),
    ).resolves.toBe(true);
    // Without the key, a second retire finds nothing, as before.
    await expect(
      promos.retirePromoCodeByHotelId(propertyId, code.promoCodeId, write(null)),
    ).resolves.toBe(false);
    expect(await audits("booking.promo_code.retire")).toBe(1);
  });

  it("makes one add-on when the same key arrives twice at once", async () => {
    const addons = createPgTargetBookingAddonItemsRepository({
      connectionString: fixture.connectionString,
      pool,
    });
    const same = write("addon-create-1");
    const [a, b] = await Promise.all([
      addons.createAddonItemByHotelId(propertyId, transfer, same),
      addons.createAddonItemByHotelId(propertyId, transfer, { ...same, requestId: randomUUID() }),
    ]);
    expect(a).toMatchObject({ outcome: "created" });
    expect(b).toEqual(a);
    expect(
      await count(
        `SELECT count(*)::text AS n FROM booking.addon_definitions
         WHERE property_id=$1::uuid AND status <> 'retired'`,
      ),
    ).toBe(1);
    expect(await audits("booking.addon_item.create")).toBe(1);
    expect(
      await count(
        `SELECT count(*)::text AS n FROM platform.idempotency_keys
         WHERE property_id=$1::uuid AND operation='booking.addon_item.create' AND status='completed'`,
      ),
    ).toBe(1);
  });

  it("keeps a section save's response on its key and audits each save (settings, custom domain)", async () => {
    const log = retrySafeLogOf(pool);
    const spec: RetryKeySpec = {
      product: "booking",
      operation: "booking.settings.guest_form",
      write: write("settings-1", "call-settings-1"),
      request: { phoneRequired: true },
      propertyId,
    };
    const change = {
      value: { phoneRequired: true },
      status: 200,
      resource: { type: "booking_settings", id: propertyId },
      auditPayload: { fields: { phoneRequired: true } },
    };
    await expect(log.findReplay(spec)).resolves.toBeNull();
    await log.record(spec, change);
    await expect(
      log.findReplay({ ...spec, write: { ...spec.write, requestId: randomUUID() } }),
    ).resolves.toEqual({ stored: { phoneRequired: true } });
    await expect(
      log.findReplay({ ...spec, request: { phoneRequired: false } }),
    ).rejects.toBeInstanceOf(IdempotencyKeyConflictError);

    // A second copy of the same save, recorded meanwhile, adds its audit row and keeps one key.
    await log.record({ ...spec, write: { ...spec.write, requestId: randomUUID() } }, change);
    await log.record({ ...spec, write: write(null) }, change);
    expect(
      await count(
        `SELECT count(*)::text AS n FROM platform.idempotency_keys
         WHERE property_id=$1::uuid AND operation='booking.settings.guest_form' AND status='completed'`,
      ),
    ).toBe(1);
    expect(await audits("booking.settings.guest_form")).toBe(3);
    const audit = await admin.query(
      `SELECT actor_user_id::text AS actor, correlation_id, target_resource_type
       FROM platform.product_audit_events
       WHERE property_id = $1::uuid AND action = 'booking.settings.guest_form'
         AND idempotency_key_id IS NOT NULL`,
      [propertyId],
    );
    expect(audit.rows).toEqual([
      {
        actor: actorUserId,
        correlation_id: "call-settings-1",
        target_resource_type: "booking_settings",
      },
    ]);
  });

  it("updates an add-on once for a repeated key and audits writes without a key", async () => {
    const addons = createPgTargetBookingAddonItemsRepository({
      connectionString: fixture.connectionString,
      pool,
    });
    const item = (await addons.listAddonItemsByHotelId(propertyId))!.addonItems[0]!;
    const update = write("addon-update-1");
    const first = await addons.updateAddonItemByHotelId(
      propertyId,
      item.addonItemId,
      { price: "55.00" },
      update,
    );
    const second = await addons.updateAddonItemByHotelId(
      propertyId,
      item.addonItemId,
      { price: "55.00" },
      update,
    );
    expect(second).toEqual(first);
    expect(first).toMatchObject({ price: "55.00" });

    // Without a key each request writes, and each leaves its own audit row.
    await addons.updateAddonItemByHotelId(
      propertyId,
      item.addonItemId,
      { price: "60.00" },
      write(null),
    );
    expect(await audits("booking.addon_item.update")).toBe(2);
    await expect(
      addons.retireAddonItemByHotelId(propertyId, item.addonItemId, write("addon-retire-1")),
    ).resolves.toBe(true);
    expect(await audits("booking.addon_item.retire")).toBe(1);
  });

  it("marks a code an AI change made with who said yes; a person's own code has no mark (VAY-2527)", async () => {
    const promos = createPgTargetBookingPromoCodesRepository({
      connectionString: fixture.connectionString,
      pool,
    });
    const byAi = await promos.createPromoCodeByHotelId(
      propertyId,
      { ...promo, code: "AIMADE15" },
      write(null),
    );
    const byHand = await promos.createPromoCodeByHotelId(
      propertyId,
      { ...promo, code: "HANDMADE" },
      { ...write(null), source: "user" },
    );
    expect(byAi?.madeByAi).toEqual({ approvedBy: "VAY-2523" });
    expect(byHand).not.toHaveProperty("madeByAi");
    const stored = await admin.query(
      `SELECT code, metadata FROM booking.promo_definitions
       WHERE property_id = $1::uuid AND code = ANY($2::text[]) ORDER BY code`,
      [propertyId, ["AIMADE15", "HANDMADE"]],
    );
    expect(stored.rows).toEqual([
      { code: "AIMADE15", metadata: { madeByAi: { approvedByUserId: actorUserId } } },
      { code: "HANDMADE", metadata: {} },
    ]);
    // The list names who said yes, on the ordinary API login.
    const listed = await promos.listPromoCodesByHotelId(propertyId);
    expect(listed?.find((code) => code.code === "AIMADE15")?.madeByAi).toEqual({
      approvedBy: "VAY-2523",
    });
    expect(listed?.find((code) => code.code === "HANDMADE")).not.toHaveProperty("madeByAi");
  });
});
