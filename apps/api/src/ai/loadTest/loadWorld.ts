// The load test's world (VAY-2510 PR2): synthetic hotel accounts on a test database, never real
// data. Each account has one property, one person with every right the traffic needs, two room
// types with a year of inventory, bookings over two years, and prices published through the real
// pricing flow (terms, draft, charges confirmed, publish), the same writes a hotel makes, and MCP
// connections of an AI app for the person, as a connect page's Yes leaves them.
import { randomUUID } from "node:crypto";

import type { PermissionKey, RequestContext } from "@vayada/backend-auth";
import type { ReplacementOfferTerms } from "@vayada/domain-booking";
import type pg from "pg";

import { createBookingPricingOfferTermsStore } from "../../domains/bookingPricingOfferTerms.js";
import type { McpTokenClaims } from "../mcp/mcpToken.js";
import { replacementChargeFingerprint } from "../../domains/replacementChargeDeclarations.js";
import { createReplacementPricingCommands } from "../../domains/replacementPricingCommands.js";

/**
 * Refuses any database but a local one whose name ends in `_test`: the load test writes rows that
 * stay. A `host` or `hostaddr` parameter would send the connection elsewhere than the URL's host.
 */
export function assertLocalTestDatabase(url: string) {
  const endpoint = new URL(url);
  const redirected = [...endpoint.searchParams.keys()].some((key) =>
    ["host", "hostaddr", "service"].includes(key.toLowerCase()),
  );
  if (
    !["127.0.0.1", "localhost"].includes(endpoint.hostname) ||
    !endpoint.pathname.endsWith("_test") ||
    redirected
  ) {
    throw new Error("The load test runs only against a local database named *_test");
  }
}

/** The AI app of the load test's MCP connections: a known one, as production's rows have. */
export const LOAD_AI_APP = "https://claude.ai/oauth/mcp-oauth-client-metadata";
/** MCP connections per hotel's person (the S3 hotel uses up to 7). */
export const LOAD_CONNECTIONS_PER_HOTEL = 8;

/** The bearer token of a hotel person's n-th MCP connection. */
export const loadMcpToken = (hotel: LoadHotel, n: number) => `${hotel.userId}:${n}`;

/** The test's token check: the claims a WorkOS token of that connection would carry. */
export async function verifyLoadMcpToken(token: string): Promise<McpTokenClaims> {
  const [userId, n] = token.split(":");
  if (!userId || !n) throw new Error("not a load test token");
  return {
    subject: userId,
    workosOrgId: null,
    consentId: `load-${userId}-${n}`,
    clientId: LOAD_AI_APP,
    expiresAt: Math.floor(Date.now() / 1000) + 3600,
  };
}

/** Everything the normal pages and the AI reads of the load test need. */
export const LOAD_PERMISSIONS: readonly PermissionKey[] = [
  "pms.reservation.read",
  "pms.calendar.read",
  "pms.room_status.read",
  "pms.rooms_rates.read",
  "pms.rooms_rates.manage",
  "pms.inbox.read",
  "pms.channel_manager.read",
  "booking.analytics.read",
];

export type LoadHotel = {
  organizationId: string;
  workosOrgId: string;
  propertyId: string;
  userId: string;
  workosUserId: string;
  membershipId: string;
  roleKey: string;
  roomTypeIds: string[];
  /** The fake verifier's bearer token for this person. */
  token: string;
  /** The person's own context, as the pricing commands get it from the route. */
  context: RequestContext;
};

const ROOMS_PER_TYPE = 12;
const DAY_MS = 86_400_000;
const day = (base: string, offset: number) =>
  new Date(Date.parse(`${base}T00:00:00Z`) + offset * DAY_MS).toISOString().slice(0, 10);

/** Inventory from `from` for `days` days: operating calendar revision, bindings, inventory days. */
async function seedInventory(
  admin: pg.Pool,
  propertyId: string,
  roomTypeIds: readonly string[],
  from: string,
  days: number,
) {
  const client = await admin.connect();
  try {
    await client.query("BEGIN; SET LOCAL session_replication_role = replica");
    await client.query(
      `INSERT INTO pms.operating_calendar_revisions
        (organization_id,property_id,calendar_revision,contract_version,property_profile_revision,
         property_time_zone,schedule_mode,recurring_period_count,room_binding_count,
         default_minimum_stay_nights,idempotency_key_id,domain_event_id,outbox_event_id,
         created_by_user_id,created_at,updated_at)
       VALUES (gen_random_uuid(),$1,1,'pms-operating-calendar.v1',1,'Europe/Athens','year_round',0,
         $2,1,gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),now(),now())`,
      [propertyId, roomTypeIds.length],
    );
    for (const roomTypeId of roomTypeIds) {
      await client.query(
        `INSERT INTO pms.operating_calendar_room_bindings(property_id,calendar_revision,room_type_id,
           source_room_facts_revision,source_room_units_revision,physical_capacity_count,
           starting_sellable_limit_count)
         VALUES ($1,1,$2,1,1,$3,$3)`,
        [propertyId, roomTypeId, ROOMS_PER_TYPE],
      );
    }
    // Keep the inventory triggers while the days go in, as the Channex fixtures do.
    await client.query("SET LOCAL session_replication_role = origin");
    for (const roomTypeId of roomTypeIds) {
      await client.query(
        `INSERT INTO pms.inventory_days(property_id,room_type_id,stay_date,total_count,available_count,
           calendar_revision,effective_sellable_limit_count,inventory_revision,
           generated_sellable_limit_count,generated_source_revision,channel_source_revision,
           manual_source_revision,block_source_revision,booking_source_revision)
         SELECT $1,$2,day,$3,$3,1,$3,1,$3,1,0,0,0,0
           FROM generate_series($4::date, $4::date + $5::int, '1 day') day`,
        [propertyId, roomTypeId, ROOMS_PER_TYPE, from, days],
      );
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

/** Bookings over two years, last year included, so "against last year" has data. */
async function seedBookings(admin: pg.Pool, propertyId: string, count: number, from: string) {
  // The channels and direct sources the bookings table accepts (migration 0079).
  const channels = [
    ["direct", "booking_engine"],
    ["booking_com", null],
    ["airbnb", null],
    ["direct", "email"],
  ] as const;
  const statuses = ["confirmed", "confirmed", "confirmed", "canceled", "pending_payment"];
  for (let i = 0; i < count; i += 1) {
    const id = randomUUID();
    const checkIn = day(from, (i * 7) % 730);
    const [channel, source] = channels[i % channels.length]!;
    await admin.query(
      `INSERT INTO booking.guest_bookings(id,property_id,public_reference,booking_channel,
         direct_booking_source,lifecycle_status,check_in,check_out,currency,total_amount,room_count,
         adults,children,booking_metadata,created_at)
       VALUES ($1::uuid,$2,$3,$4,$5,$6,$7::date,$7::date + $8::int,'EUR',$9,1,2,0,$10,
         $7::date - 30)`,
      [
        id,
        propertyId,
        `LOAD-${id.slice(0, 8).toUpperCase()}`,
        channel,
        source,
        statuses[i % statuses.length],
        checkIn,
        1 + (i % 4),
        100 + (i % 7) * 25,
        { channel },
      ],
    );
  }
}

const restrictions = {
  kind: "own",
  rules: {
    minArrivalNights: 1,
    maxStayNights: null,
    closedToArrival: false,
    closedToDeparture: false,
    stopSell: false,
  },
  seasons: [
    {
      from: "07-01",
      through: "08-31",
      rules: {
        minArrivalNights: 3,
        maxStayNights: null,
        closedToArrival: false,
        closedToDeparture: false,
        stopSell: false,
      },
    },
  ],
  dates: [],
};

/** Publishes a price revision the way the Prices tab does: prepare, draft, confirm, publish. */
export async function publishPrices(
  pool: pg.Pool,
  hotel: LoadHotel,
  terms: readonly ReplacementOfferTerms[],
  baseRevision: number,
  nightlyMinor: string,
): Promise<number> {
  const commands = createReplacementPricingCommands(pool, hotel.context);
  const proposed = {
    currency: "EUR",
    rooms: hotel.roomTypeIds.map((roomTypeId) => ({
      version: "pricing.v2",
      propertyId: hotel.propertyId,
      roomTypeId,
      revision: baseRevision + 1,
      currency: "EUR",
      capacity: { total: 2, adults: 2, children: 0 },
      children: {
        adultFromAge: 12,
        bands: [{ fromAge: 0, throughAge: 11, nightlyMinor: "0", countsTowardCapacity: true }],
      },
      offers: terms
        .filter((t) => t.roomTypeId === roomTypeId)
        .map((t) => ({
          id: t.offerId,
          termsRevision: t.revision,
          meal: { kind: "room_only", charge: { kind: "room", amountMinor: "0" } },
          price: {
            kind: "independent",
            calendar: {
              base: { mode: "flat", amountMinor: nightlyMinor },
              months: [],
              seasons: [],
              weekdays: [],
              dates: [],
            },
          },
          restrictions,
        })),
    })),
  };
  const prepared = await commands.prepare(hotel.propertyId, proposed);
  const draftId = randomUUID();
  const draft = { draftId, expectedDraftRevision: 0, baseRevision, ...prepared };
  await commands.saveDraft(hotel.propertyId, draft);
  const charges = await commands.confirmCharges(hotel.propertyId, {
    draftId,
    expectedDraftRevision: 1,
    claimedFingerprint: replacementChargeFingerprint(
      hotel.propertyId,
      prepared.snapshot,
      prepared.effectiveSources ?? prepared.sources,
    )!,
    declaration: "all_mandatory_charges_included",
    requestId: randomUUID(),
  });
  const snapshot = {
    ...prepared.snapshot,
    ownerReferences: { ...prepared.snapshot.ownerReferences, charges: charges.id },
  };
  await commands.saveDraft(hotel.propertyId, { ...draft, expectedDraftRevision: 1, snapshot });
  const published = await commands.publish(hotel.propertyId, {
    requestId: randomUUID(),
    expectedRevision: baseRevision,
    sources: prepared.sources,
    ...(prepared.effectiveSources ? { effectiveSources: prepared.effectiveSources } : {}),
    snapshot,
    draft: { id: draftId, revision: 2 },
  });
  return published.revision;
}

export type LoadWorld = {
  hotels: LoadHotel[];
  /** Each hotel's saved rate terms, for publishing new prices during the test. */
  terms: Map<string, ReplacementOfferTerms[]>;
};

/** Seeds `hotels` synthetic accounts with `bookings` bookings each. */
export async function seedLoadWorld(
  admin: pg.Pool,
  options: { hotels: number; bookings: number; today: string },
): Promise<LoadWorld> {
  const hotels: LoadHotel[] = [];
  const terms = new Map<string, ReplacementOfferTerms[]>();
  const roleKey = `load_test_${randomUUID().slice(0, 8)}`;
  for (const permission of LOAD_PERMISSIONS) {
    await admin.query(
      `INSERT INTO identity.role_permission_grants (organization_kind,role_key,permission_key)
       VALUES ('hotel_group',$1,$2)`,
      [roleKey, permission],
    );
  }
  for (let n = 0; n < options.hotels; n += 1) {
    const organizationId = randomUUID();
    const propertyId = randomUUID();
    const userId = randomUUID();
    const membershipId = randomUUID();
    const workosOrgId = `wk-load-${organizationId}`;
    const workosUserId = `wk-load-user-${userId}`;
    const roomTypeIds = [randomUUID(), randomUUID()];
    await admin.query(
      `INSERT INTO identity.organizations (id,kind,name,slug,workos_org_id)
       VALUES ($1::uuid,'hotel_group',$2,$1::text,$3)`,
      [organizationId, `Load test hotel ${n + 1}`, workosOrgId],
    );
    await admin.query("INSERT INTO identity.users (id,email,status) VALUES ($1,$2,'active')", [
      userId,
      `${userId}@example.test`,
    ]);
    await admin.query(
      "INSERT INTO identity.external_identities (user_id,provider,provider_user_id) VALUES ($1,'workos',$2)",
      [userId, workosUserId],
    );
    await admin.query(
      `INSERT INTO identity.organization_memberships
         (id,organization_id,user_id,status,role_key,access_origin,property_access_mode)
       VALUES ($1,$2,$3,'active',$4,'agency','all')`,
      [membershipId, organizationId, userId, roleKey],
    );
    await admin.query(
      `INSERT INTO hotel_catalog.properties (id,public_id,display_name)
       VALUES ($1::uuid,$1::text,$2)`,
      [propertyId, `Load test hotel ${n + 1}`],
    );
    // The dashboard counts page views in the property's own time zone.
    await admin.query(
      `INSERT INTO hotel_catalog.property_locations (property_id,country_code,city,timezone)
       VALUES ($1::uuid,'GR','Athens','Europe/Athens')`,
      [propertyId],
    );
    await admin.query(
      `INSERT INTO identity.organization_resource_links
         (organization_id,product,resource_type,resource_id,relationship)
       VALUES ($1::uuid,'hotel_catalog','property',$2::text,'owner'),
              ($1::uuid,'pms','pms_property',$2::text,'owner'),
              ($1::uuid,'booking','booking_hotel',$2::text,'owner')`,
      [organizationId, propertyId],
    );
    await admin.query(
      `INSERT INTO identity.product_entitlements (organization_id,product,entitlement_key,status)
       VALUES ($1,'pms','property-management','active'),($1,'booking','booking-engine','active')`,
      [organizationId],
    );
    for (const [index, roomTypeId] of roomTypeIds.entries()) {
      await admin.query("INSERT INTO pms.room_types (id,property_id,name) VALUES ($1,$2,$3)", [
        roomTypeId,
        propertyId,
        index === 0 ? "Double" : "Suite",
      ]);
    }
    await admin.query(
      `INSERT INTO finance.payment_settings(property_id,payments_enabled,accepted_methods,default_currency)
       VALUES ($1,true,ARRAY['pay_at_property'],'EUR')`,
      [propertyId],
    );
    await seedInventory(admin, propertyId, roomTypeIds, day(options.today, -400), 800);
    await seedBookings(admin, propertyId, options.bookings, day(options.today, -400));

    const hotel: LoadHotel = {
      organizationId,
      workosOrgId,
      propertyId,
      userId,
      workosUserId,
      membershipId,
      roleKey,
      roomTypeIds,
      token: `load-token-${n}`,
      context: {
        actor: {
          internalUserId: userId,
          email: `${userId}@example.test`,
          status: "active",
          providerIdentity: { provider: "workos", providerUserId: workosUserId },
        },
        selectedOrganization: { organizationId, kind: "hotel_group", status: "active" },
        membership: {
          membershipId,
          roleKey,
          status: "active",
          permissions: [...LOAD_PERMISSIONS],
          workosRoleSlugs: [],
        },
        linkedResources: [
          {
            product: "pms",
            resourceType: "pms_property",
            resourceId: propertyId,
            relationship: "owner",
            status: "active",
          },
        ],
        entitlements: [{ product: "pms", key: "property-management", status: "active" }],
        locale: "en",
        currency: "EUR",
        audit: { requestId: randomUUID(), source: "web", receivedAt: new Date().toISOString() },
      } as RequestContext,
    };
    const store = createBookingPricingOfferTermsStore(admin);
    const saved: ReplacementOfferTerms[] = [];
    for (const roomTypeId of roomTypeIds) {
      saved.push(
        await store.save(
          hotel.context,
          { actorUserId: userId, organizationId, propertyId },
          {
            requestId: randomUUID(),
            expectedRevision: null,
            terms: {
              roomTypeId,
              offerId: "flex",
              cancellation: { kind: "non_refundable" },
              payment: { kind: "full" },
            },
          },
        ),
      );
    }
    terms.set(propertyId, saved);
    await publishPrices(admin, hotel, saved, 0, "12000");
    // The person's MCP connections, as the connect page's Yes and the first call leave them.
    for (let c = 0; c < LOAD_CONNECTIONS_PER_HOTEL; c += 1) {
      await admin.query(
        `INSERT INTO platform.ai_connections
           (organization_id,user_id,workos_user_id,client_id,consent_id)
         VALUES ($1,$2,$3,$4,$5)`,
        [organizationId, userId, workosUserId, LOAD_AI_APP, `load-${userId}-${c}`],
      );
    }
    hotels.push(hotel);
  }
  return { hotels, terms };
}
