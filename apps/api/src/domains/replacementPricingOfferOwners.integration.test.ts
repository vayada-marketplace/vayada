import {
  channexManagementWorkerPrivileges,
  CHANNEX_MANAGEMENT_WORKER_ROLE,
} from "../jobs/channexManagementWorkerPrivileges.js";
import { createPublicPricingOfferCatalog } from "./publicPricingOfferCatalog.js";
import { readPublicPhotoVariants } from "../platform/publicPhotoVariants.js";
import { createPublicPricingDisplayPool } from "./publicPricingDisplayPool.js";
import {
  NEXT_FREE_TRIES,
  createAgencyStayPrices,
  parseAgencyStayPricesQuery,
} from "./agencyStayPrices.js";
import { readFreeWindows } from "./agencyNextFreeDates.js";
import { createPgLiveStaySearch } from "./liveStaySearch.js";
import { DEFAULT_FULL_ARI_DAYS_AHEAD } from "../jobs/pmsChannexAriHorizon.js";
import { readLiveAccountBookingPageStays, readStaysWithPromoCode } from "./accountBookingPages.js";
import { installPostgresPoolRuntime } from "../platform/postgresRuntime.js";
import {
  activeBookingPublicationGateConfig,
  configureActiveBookingPublicationGate,
} from "./activeBookingPublicationGate.js";
import { createPublicPricingStayPrices, type StayPricesQuery } from "./publicPricingStayPrices.js";
import { lockPublicPricingAuthority } from "./publicPricingAuthority.js";
import { createTargetPmsInventoryPublicOfferProjection } from "./pmsInventoryPublicOfferProjection.js";
import { createTargetPublicBookabilityPublicationCommandPort } from "../platform/publicBookabilityPublication.js";
import { externalBookingChanges } from "../integrations/externalBookingChanges.js";
import { parsePublicBookingQuote } from "@vayada/domain-booking/replacement-pricing";
import { createReplacementBookingQuoteIssuer } from "../routes/replacementBookingQuote.js";
import Fastify from "fastify";
import {
  createTargetBookingWebCheckoutAdapter,
  registerBookingWebPublicRoutes,
} from "../routes/bookingWebPublic.js";
import { createTargetPmsInventoryReservationPort } from "./pmsInventoryReservation.js";
import { createReplacementPricingPublicationReader } from "./replacementPricingPublicationReader.js";
import { createPmsBookingPublicationSource } from "./pmsBookingPublicationSource.js";
import { pricingEvidence } from "../bookingGuestPolicyTestFixtures.js";
import { PUBLIC_BOOKABILITY_FIXTURES } from "@vayada/domain-distribution/fixtures";
import {
  buildBookingPublicContent,
  parseBookingPublicContent,
} from "@vayada/domain-distribution/booking-publication";
import { mapReplacementPublicOffers } from "./replacementPublicOfferMapping.js";
import { lockCurrentPricingPublication } from "./currentPricingPublication.js";
import { pricingLeadTimeTestZone } from "./pricingLeadTimeTestZone.js";
import { createBookingGuestChoiceStore } from "./bookingGuestChoiceStore.js";
import { lockCurrentQuoteGuestDisclosure } from "./currentQuoteGuestDisclosure.js";
import {
  bookingQuoteAcceptanceRequirements,
  parseBookingQuoteAcceptanceInput,
} from "./bookingQuoteAcceptanceInput.js";
import {
  redeemCurrentQuotePromo,
  redeemLockedCurrentQuotePromo,
} from "./currentQuotePromoRedemption.js";
import { pricingRoomRevenueProjection } from "./pricingRoomRevenueProjection.js";
import { lockCurrentQuoteRevalidation } from "./currentQuoteRevalidation.js";
import { createCurrentPricingQuoteStore } from "./currentPricingQuoteStore.js";
import { lockCurrentPricingQuote } from "./currentPricingQuote.js";
import { keepsBookedTerms, repriceFromPublication } from "./pricingStayDateChange.js";
import {
  defaultAccountBookingPageSettings,
  parsePublicPricingSelection,
  parseStoredPricingQuote,
  storedPricingQuoteStatus,
} from "@vayada/domain-booking";
import { lockPublicPricingPaymentAmounts } from "./publicPricingPaymentAmounts.js";
import { createFixedChargePolicyStore } from "./fixedChargePolicyStore.js";
import type { FixedChargePolicy } from "./replacementFixedCharges.js";
import { lockPublicPricingChargeTotals } from "./publicPricingChargeTotals.js";
import { lockPublicPricingComponents } from "./publicPricingComponents.js";
import { createPublicPricingAddonCatalog } from "./publicPricingAddonCatalog.js";
import { dispatchNextChannexClosedUpload } from "./channexNextClosedUpload.js";
import { advancePublishedChannexOfferCreates } from "./channexPublishedOfferCreate.js";
import { retireSupersededChannexOfferIntent } from "./channexSupersededOfferIntent.js";
import { lockPmsInventoryMutationScope } from "./pmsInventoryMutationLock.js";
import { runPmsChannexManagementWorkerOnce } from "../jobs/pmsChannexManagementWorker.js";
import { createPgPmsChannexManagementWorkerStore } from "../jobs/pmsChannexManagementWorkerStore.js";
import { createPgChannexAriSchedule } from "../jobs/pmsChannexAriSchedule.js";
import {
  prepareNextChannexInitialAriBatchDispatch,
  prepareNextChannexInitialAriDispatch,
} from "./replacementPricingOfferOwners.js";
import { reconcilePendingChannexUploads } from "./channexPendingUploadReconciliation.js";
import { releaseUnansweredChannexInitialAri } from "./channexInitialAriRelease.js";
import { createChannexManagementProvider } from "../integrations/channexManagement.js";
import { bootstrapPublishedChannexOffer } from "../integrations/channexPublishedOfferBootstrap.js";
import { reconcileCurrentChannexInitialAri } from "./replacementPricingOfferOwners.js";
import { readCurrentChannexStagedPrices } from "./replacementPricingOfferOwners.js";
import { readCurrentChannexAriTaskFinishes } from "./replacementPricingOfferOwners.js";
import {
  prepareChannexAriReceiptPersistence,
  prepareChannexAriTransportFailurePersistence,
} from "./channexAriReceiptStore.js";
import {
  prepareChannexInitialAriDispatch,
  claimPublishedChannexInitialAri,
} from "./replacementPricingOfferOwners.js";
import {
  readCurrentChannexStagedRestrictions,
  readCurrentChannexNightRestrictions,
} from "./replacementPricingOfferOwners.js";
import {
  retainChannexOfferConfiguration,
  prepareChannexOfferDispatch,
  recordRetainedChannexOfferCreate as recordRetained,
} from "./replacementPricingOfferOwners.js";
import {
  prepareChannexReceiptPersistence,
  prepareChannexTransportFailurePersistence,
} from "./channexCreationReceiptStore.js";
import { readChannexCreationResponse } from "../integrations/channexCreationReceipt.js";
import {
  verifyChannexOfferRoom,
  verifyChannexOfferConfiguration,
} from "../integrations/channexOfferConfiguration.js";
import { preparePublishedChannexNightPrices } from "./channexPublishedNightPrices.js";
import { createHash, randomUUID } from "node:crypto";
import type { RequestContext } from "@vayada/backend-auth";
import type { ReplacementOfferTerms } from "@vayada/domain-booking";
import pg from "pg";
import { afterAll, describe, expect, it, vi } from "vitest";
import {
  createBookingPricingOfferTermsStore,
  lockBookingPricingTermsSource,
} from "./bookingPricingOfferTerms.js";
import { lockFinanceReplacementPricingReadiness } from "./financeReplacementPricingReadiness.js";
import { lockFinanceReplacementPricingSource } from "./financeReplacementPricingSource.js";
import { lockPmsReplacementPricingRoomSource } from "./pmsReplacementPricingRoomSource.js";
import { lockReplacementPricingAuthorization } from "./replacementPricingAuthorization.js";
import {
  lockReplacementPricingOfferOwners as verify,
  readPublishedPricingForChannexJob,
  reservePublishedChannexOfferTarget,
  claimPublishedChannexOfferCreate,
  recordPublishedChannexOfferCreate as recordCreation,
  activatePublishedChannexOffers,
  readChannexOfferDesiredAri,
} from "./replacementPricingOfferOwners.js";
import {
  prepareNextChannexOfferAriDelivery,
  readChannexOfferClosedEverywhere,
  reconcilePendingChannexOfferAriDeliveries,
} from "./channexOfferAriDelivery.js";
import {
  createReplacementChargeDeclarationStore,
  replacementChargeFingerprint,
} from "./replacementChargeDeclarations.js";
import type { PricingStorageSnapshot, PricingStorageSources } from "./replacementPricingStore.js";
import { readPublishedRatePlans } from "./pmsPricingReadModel.js";
import { createReplacementPricingStore } from "./replacementPricingStore.js";
import { createReplacementPricingStorageGuard } from "./replacementPricingStorageGuard.js";
import { lockPublicPricingPublication } from "./publicPricingPublication.js";
import { lockPublicPricingRoomStay, publicPricingOfferBindings } from "./publicPricingRoomStay.js";
import { DEFAULT_ROOM_SORTING } from "./bookingRoomSorting.js";
type TermsSetup = (
  terms: Omit<ReplacementOfferTerms, "revision">,
) => Omit<ReplacementOfferTerms, "revision">;
const url = process.env["TEST_DATABASE_URL"];
// These tests take about half a second each, but on a slow CI runner PostgreSQL pauses for seconds at a time.
// Past vitest's default 5 s limit, the unfinished test keeps running and also fails the next one with a 40001.
describe.skipIf(!url)("live replacement pricing offer owners", { timeout: 20_000 }, () => {
  const pool = new pg.Pool({ connectionString: url, max: 5 });
  afterAll(() => pool.end());
  /** VAY-2458: while set, fixtures add their property to this account instead of a new one. */
  let sharedOrganization: string | null = null;
  /** Saves offer terms. Non-refundable terms that accept pay at property can no longer be written (VAY-2280); they are
   * stored as terms from before that rule are, so quotes and bookings over them are still covered. */
  async function saveTerms(
    booking: ReturnType<typeof createBookingPricingOfferTermsStore>,
    context: RequestContext,
    scope: { actorUserId: string; organizationId: string; propertyId: string },
    command: {
      requestId: string;
      expectedRevision: string | null;
      terms: Omit<ReplacementOfferTerms, "revision">;
    },
  ): Promise<ReplacementOfferTerms> {
    const t = command.terms;
    if (
      t.cancellation.kind !== "non_refundable" ||
      !t.payment.acceptedMethods?.includes("pay_at_property")
    )
      return booking.save(context, scope, command);
    const terms = { ...t, revision: randomUUID() } as ReplacementOfferTerms;
    await pool.query(
      `INSERT INTO booking.pricing_v2_offer_terms (property_id,room_type_id,offer_id,revision,terms,request_id,request_hash,actor_user_id)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
      [
        scope.propertyId,
        t.roomTypeId,
        t.offerId,
        terms.revision,
        JSON.stringify(terms),
        command.requestId,
        "0".repeat(64),
        scope.actorUserId,
      ],
    );
    await pool.query(
      `INSERT INTO booking.pricing_v2_offer_term_heads(property_id,room_type_id,offer_id,revision) VALUES($1,$2,$3,$4)
       ON CONFLICT(property_id,room_type_id,offer_id) DO UPDATE SET revision=$4`,
      [scope.propertyId, t.roomTypeId, t.offerId, terms.revision],
    );
    return terms;
  }
  async function fixture(
    configure?: (snapshot: PricingStorageSnapshot) => PricingStorageSnapshot,
    configureTerms?: TermsSetup,
    enableCard = false,
    roomTotal = 2,
    bookable = false,
    /** Children each room takes besides its `roomTotal` adults (VAY-2533). */
    roomChildren = 0,
    /** With `enableCard`: the hotel also takes bank transfer and PayPal, both ready (VAY-2656). */
    manualPayments = false,
  ) {
    if (!url || !/(^|[_-])test([_-]|$)/i.test(new URL(url).pathname.slice(1)))
      throw new Error("test database required");
    const actorUserId = randomUUID(),
      organizationId = sharedOrganization ?? randomUUID(),
      propertyId = randomUUID(),
      roomTypeId = randomUUID(),
      membershipId = randomUUID();
    const roleKey = `terms_test_${randomUUID()}`,
      scope = { actorUserId, organizationId, propertyId };
    await pool.query("INSERT INTO identity.users(id,email,name) VALUES($1,$2,'Terms test')", [
      actorUserId,
      `${actorUserId}@example.test`,
    ]);
    await pool.query(
      "INSERT INTO identity.organizations(id,kind,name,slug) VALUES($1,'hotel_group','Terms test',$2) ON CONFLICT (id) DO NOTHING",
      [organizationId, organizationId],
    );
    await pool.query(
      "INSERT INTO hotel_catalog.properties(id,public_id,display_name) VALUES($1::uuid,$1::text,'Terms test')",
      [propertyId],
    );
    await pool.query(
      `INSERT INTO pms.room_types(id,property_id,name,occupancy_limits)
       VALUES($1,$2,'Terms room',jsonb_build_object('total',$3::int+$4::int,'adults',$3::int,'children',$4::int))`,
      [roomTypeId, propertyId, roomTotal, roomChildren],
    );
    await pool.query(
      `INSERT INTO identity.organization_memberships(id,organization_id,user_id,role_key,property_access_mode,access_origin)
      VALUES($1,$2,$3,$4,'all','agency')`,
      [membershipId, organizationId, actorUserId, roleKey],
    );
    for (const permission of ["pms.rooms_rates.read", "pms.rooms_rates.manage"])
      await pool.query(
        `INSERT INTO identity.role_permission_grants
      (organization_kind,role_key,permission_key) VALUES('hotel_group',$1,$2)`,
        [roleKey, permission],
      );
    for (const [product, type] of [
      ["pms", "pms_property"],
      ["hotel_catalog", "property"],
    ])
      await pool.query(
        `INSERT INTO identity.organization_resource_links
      (organization_id,product,resource_type,resource_id,relationship) VALUES($1,$2,$3,$4,'owner')`,
        [organizationId, product, type, propertyId],
      );
    await pool.query(
      "INSERT INTO identity.product_entitlements(organization_id,product,entitlement_key) VALUES($1,'pms','property-management') ON CONFLICT DO NOTHING",
      [organizationId],
    );
    const context: RequestContext = {
      actor: {
        internalUserId: actorUserId,
        email: "terms@example.test",
        status: "active",
        providerIdentity: { provider: "workos", providerUserId: "test-user" },
      },
      selectedOrganization: { organizationId, kind: "hotel_group", status: "active" },
      membership: {
        membershipId,
        roleKey,
        status: "active",
        permissions: ["pms.rooms_rates.read", "pms.rooms_rates.manage"],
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
    };
    const booking = createBookingPricingOfferTermsStore(pool),
      secondRoomId = randomUUID();
    await pool.query(
      `INSERT INTO pms.room_types(id,property_id,name,occupancy_limits)
       VALUES($1,$2,'Second room',jsonb_build_object('total',$3::int+$4::int,'adults',$3::int,'children',$4::int))`,
      [secondRoomId, propertyId, roomTotal, roomChildren],
    );
    const termsInput: Omit<ReplacementOfferTerms, "revision"> = {
      roomTypeId,
      offerId: "flex",
      cancellation: { kind: "non_refundable" },
      payment: { kind: "full" },
    };
    const terms: ReplacementOfferTerms[] = [];
    for (const [room, offerId] of [
      [roomTypeId, "flex"],
      [roomTypeId, "other"],
      [secondRoomId, "flex"],
    ])
      terms.push(
        await saveTerms(booking, context, scope, {
          requestId: randomUUID(),
          expectedRevision: null,
          terms: configureTerms
            ? configureTerms({ ...termsInput, roomTypeId: room!, offerId: offerId! })
            : { ...termsInput, roomTypeId: room, offerId },
        }),
      );
    await pool.query(
      `INSERT INTO finance.payment_settings(property_id,payments_enabled,accepted_methods,default_currency)
      VALUES($1,true,$2,'EUR')`,
      // Cash also makes pay at property a public payment method in booking readiness.
      [propertyId, bookable ? ["pay_at_property", "cash"] : ["pay_at_property"]],
    );
    if (enableCard) {
      const accountId = randomUUID(),
        evidenceId = randomUUID();
      await pool.query(
        `INSERT INTO finance.payment_provider_accounts(id,property_id,account_scope,provider,provider_account_id,status,onboarding_status,
        charges_enabled,payouts_enabled,capabilities,card_capability_revision,account_metadata)
        VALUES($1,$2,'property','stripe',$3,'active','completed',true,true,ARRAY['card_payments'],1,'{"detailsSubmitted":true,"cardPaymentsStatus":"active"}')`,
        [accountId, propertyId, `acct_synthetic_${accountId}`],
      );
      await pool.query(
        "UPDATE finance.payment_settings SET provider_account_id=$2,accepted_methods=$3 WHERE property_id=$1",
        [
          propertyId,
          accountId,
          ["card", "pay_at_property", ...(manualPayments ? ["bank_transfer", "paypal"] : [])],
        ],
      );
      if (manualPayments) {
        await pool.query(
          `UPDATE finance.payment_settings SET deposit_policy=COALESCE(deposit_policy,'{}')||'{"paypalEmail":"hotel@example.test"}' WHERE property_id=$1`,
          [propertyId],
        );
        await pool.query(
          `INSERT INTO finance.bank_transfer_destinations(property_id,revision,ciphertext,key_arn,account_last4)
           VALUES($1,1,$2,'key','3000')`,
          [propertyId, Buffer.alloc(40)],
        );
      }
      await pool.query(
        `INSERT INTO finance.online_card_execution_evidence
        (id,property_id,provider_account_id,contract_version,test_suite,provider_capability_revision,property_readiness_revision,
         evidence_fingerprint_hash,executed_at,accepted_at,accepted_by_organization_id,accepted_by_user_id)
        SELECT $1,s.property_id,s.provider_account_id,'finance-online-card-execution-evidence.v1','onb-25a',a.card_capability_revision,
          s.online_card_readiness_revision,$2,now(),now(),$3,$4 FROM finance.payment_settings s
        JOIN finance.payment_provider_accounts a ON a.id=s.provider_account_id WHERE s.property_id=$5`,
        [
          evidenceId,
          evidenceId.replaceAll("-", "").repeat(2),
          organizationId,
          actorUserId,
          propertyId,
        ],
      );
    }
    const client = await pool.connect();
    let finance, roomSource, termsSource, financeSource;
    try {
      await client.query("BEGIN");
      expect(await lockReplacementPricingAuthorization(client, context, scope, "manage")).toBe(
        true,
      );
      roomSource = await lockPmsReplacementPricingRoomSource(client, propertyId);
      termsSource = await lockBookingPricingTermsSource(client, propertyId);
      financeSource = await lockFinanceReplacementPricingSource(client, propertyId);
      finance = await lockFinanceReplacementPricingReadiness(client, {
        propertyId,
        currency: "EUR",
        pricingRevision: 1,
        terms,
      });
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
    if (finance.kind !== "ready" || !roomSource || !termsSource || !financeSource)
      throw new Error("fixture requires owner evidence");
    let snapshot: PricingStorageSnapshot = {
      currency: "EUR",
      ownerReferences: { finance: finance.evidenceId },
      rooms: [roomTypeId, secondRoomId].map((id) => ({
        version: "pricing.v2",
        propertyId,
        roomTypeId: id,
        revision: 1,
        currency: "EUR",
        capacity: { total: 2, adults: 2, children: 0 },
        children: {
          adultFromAge: 12,
          bands: [{ fromAge: 0, throughAge: 11, nightlyMinor: "0", countsTowardCapacity: true }],
        },
        offers: terms
          .filter((t) => t.roomTypeId === id)
          .map((t) => ({
            id: t.offerId,
            termsRevision: t.revision,
            meal: { kind: "room_only", charge: { kind: "room", amountMinor: "0" } },
            price: {
              kind: "independent",
              calendar: {
                base: { mode: "flat", amountMinor: "10000" },
                months: [],
                seasons: [],
                weekdays: [],
                dates: [],
              },
            },
            restrictions: {
              kind: "own",
              rules: {
                minArrivalNights: 1,
                maxStayNights: null,
                closedToArrival: false,
                closedToDeparture: false,
                stopSell: false,
              },
              seasons: [],
              dates: [],
            },
          })),
      })),
    };
    if (configure) snapshot = configure(snapshot);
    // Source evidence is proposal-independent; ownerReferences.finance is separate readiness evidence.
    const sources = { room: roomSource, terms: termsSource, finance: financeSource },
      draftId = randomUUID();
    // Seed the draft boundary, then create evidence through the real authorized declaration writer.
    await pool.query("INSERT INTO pms.pricing_v2_heads(property_id) VALUES($1)", [propertyId]);
    await pool.query(
      `INSERT INTO pms.pricing_v2_drafts(property_id,draft_id,draft_revision,base_revision,source_revisions,snapshot,actor_user_id)
      VALUES($1,$2,1,0,$3,$4,$5)`,
      [propertyId, draftId, sources, snapshot, actorUserId],
    );
    const charges = await createReplacementChargeDeclarationStore(pool).confirm(context, scope, {
      draftId,
      expectedDraftRevision: 1,
      claimedFingerprint: replacementChargeFingerprint(propertyId, snapshot, sources)!,
      declaration: "all_mandatory_charges_included",
      requestId: randomUUID(),
    });
    const declared = {
      ...snapshot,
      ownerReferences: { ...snapshot.ownerReferences, charges: charges.id },
    };
    async function read(
      proposed: unknown = declared,
      auth: RequestContext | null = context,
      currentSources: PricingStorageSources = sources,
    ) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        return await verify(client, auth, scope, proposed, currentSources);
      } finally {
        await client.query("ROLLBACK");
        client.release();
      }
    }
    async function currentTermsSource() {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        expect(await lockReplacementPricingAuthorization(client, context, scope, "manage")).toBe(
          true,
        );
        const source = await lockBookingPricingTermsSource(client, propertyId);
        expect(await lockBookingPricingTermsSource(client, propertyId.toUpperCase())).toBe(source);
        return source!;
      } finally {
        await client.query("ROLLBACK");
        client.release();
      }
    }
    return {
      scope,
      context,
      membershipId,
      snapshot: declared,
      read,
      booking,
      terms,
      termsInput,
      finance,
      charges,
      sources,
      draftId,
      currentTermsSource,
    };
  }
  async function serviceFixture(
    total = 2,
    publishedAdults = 2,
    baseMinor = "10000",
    everyPayment = false,
  ) {
    const f = await fixture(
        (snapshot) => ({
          ...snapshot,
          rooms: snapshot.rooms.map((room) => ({
            ...room,
            capacity: { total: publishedAdults, adults: publishedAdults, children: 0 },
            offers: room.offers.map((offer) => ({
              ...offer,
              price:
                offer.price.kind === "independent"
                  ? {
                      ...offer.price,
                      calendar: {
                        ...offer.price.calendar,
                        base: { mode: "flat", amountMinor: baseMinor },
                      },
                    }
                  : offer.price,
            })),
          })),
        }),
        undefined,
        everyPayment,
        // The room capacity must precede the source evidence that the publication pins.
        total,
        false,
        0,
        everyPayment,
      ),
      propertyId = f.scope.propertyId,
      jobId = randomUUID();
    await pool.query(
      "INSERT INTO pms.channel_binding_claims(property_id,provider,external_property_id,claim_state,claim_source) VALUES($1::uuid,'channex',$1::text,'active','enable')",
      [propertyId],
    );
    await pool.query(
      "INSERT INTO pms.channel_connections(property_id,provider,external_property_id,connection_status) VALUES($1::uuid,'channex',$1::text,'connected')",
      [propertyId],
    );
    await pool.query(
      `INSERT INTO platform.jobs(id,job_key,queue_name,job_type,status,attempts_count,locked_by,locked_at,tenant_scope,property_id,resource_product,resource_type,resource_id,payload)
        VALUES($1::uuid,$1::text,'pms.channex.management','channex.sync_ari','running',1,'reader-test',clock_timestamp(),'property',$2::uuid,'pms','channex_connection',$2::text,'{"operationType":"sync_ari"}')`,
      [jobId, propertyId],
    );
    await pool.query(
      "INSERT INTO platform.job_attempts(job_id,attempt_number,worker_id) VALUES($1,1,'reader-test')",
      [jobId],
    );
    const input = { jobId, workerId: "reader-test", attemptNumber: 1 };
    async function publish(snapshot = f.snapshot, sources = f.sources) {
      const c = await pool.connect();
      try {
        await c.query("BEGIN");
        await c.query(
          `INSERT INTO pms.pricing_v2_revisions(property_id,revision,currency,source_revisions,owner_references,request_id,request_hash,actor_user_id,room_count)
            VALUES($1,1,$2,$3,$4,$5,$6,$7,$8)`,
          [
            propertyId,
            snapshot.currency,
            sources,
            snapshot.ownerReferences,
            randomUUID(),
            "a".repeat(64),
            f.scope.actorUserId,
            snapshot.rooms.length,
          ],
        );
        for (const room of snapshot.rooms)
          await c.query(
            "INSERT INTO pms.pricing_v2_rooms(property_id,revision,room_type_id,currency,configuration) VALUES($1,1,$2,$3,$4)",
            [propertyId, room.roomTypeId, room.currency, room],
          );
        await c.query("UPDATE pms.pricing_v2_heads SET revision=1 WHERE property_id=$1", [
          propertyId,
        ]);
        await c.query("COMMIT");
      } finally {
        await c.query("ROLLBACK");
        c.release();
      }
    }
    return {
      ...f,
      input,
      publish,
      serviceRead: () => readPublishedPricingForChannexJob(pool, input),
    };
  }
  async function creationFixture(baseMinor = "10000", savedOffer = false, everyPayment = false) {
    const f = await serviceFixture(2, 2, baseMinor, everyPayment);
    await f.publish();
    const roomTypeId = f.snapshot.rooms[0].roomTypeId,
      externalRoomTypeId = randomUUID();
    if (savedOffer)
      await pool.query(
        `UPDATE platform.jobs SET job_type='channex.provision',
           payload=jsonb_build_object('operationType','provision','publishedOffer',
             jsonb_build_object('roomTypeId',$2::text,'offerId','flex',
               'publicationRevision',1,'primaryOccupancy',1)) WHERE id=$1`,
        [f.input.jobId, roomTypeId],
      );
    await pool.query(
      `INSERT INTO pms.channel_room_type_mappings
      (property_id,connection_id,room_type_id,external_room_type_id)
      SELECT property_id,id,$2,$3 FROM pms.channel_connections WHERE property_id=$1`,
      [f.scope.propertyId, roomTypeId, externalRoomTypeId],
    );
    return {
      ...f,
      externalRoomTypeId,
      selection: {
        roomTypeId,
        offerId: "flex",
        operationKey: savedOffer ? f.input.jobId : "create",
        primaryOccupancy: 1,
      },
    };
  }
  function createdResponse(body: unknown) {
    const plan = (body as { rate_plan: Record<string, unknown> }).rate_plan;
    const id = randomUUID();
    const attributes: Record<string, unknown> = {
      ...plan,
      id,
      options: (plan.options as { occupancy: number; is_primary: boolean }[]).map((option) => ({
        ...option,
        derived_option: null,
      })),
    };
    return { data: { type: "rate_plan", id, attributes } };
  }
  async function recordingFixture(baseMinor = "10000", savedOffer = false) {
    const f = await creationFixture(baseMinor, savedOffer);
    const claim = await claimPublishedChannexOfferCreate(pool, f.input, f.selection);
    if (claim.kind !== "claimed") throw new Error(`claim required: ${JSON.stringify(claim)}`);
    return { ...f, claim, response: createdResponse(claim.request.body) };
  }
  async function receiptFixture(baseMinor = "10000", savedOffer = false) {
    const f = await recordingFixture(baseMinor, savedOffer);
    const connectionId = (
      await pool.query("SELECT connection_id FROM pms.channex_offer_targets WHERE id=$1", [
        f.claim.targetId,
      ])
    ).rows[0].connection_id as string;
    const correlation = {
      receiptId: randomUUID(),
      attemptId: f.claim.attemptId,
      jobAttemptId: f.claim.jobAttemptId,
      workerId: f.claim.workerId,
      propertyId: f.scope.propertyId,
      connectionId,
    };
    const response = () =>
      new Response(JSON.stringify(f.response), {
        status: 201,
        headers: { "x-request-id": "receipt-test" },
      });
    return { ...f, correlation, response };
  }
  async function transportReceipts(propertyId: string) {
    return (
      await pool.query(
        `SELECT r.outcome,r.http_status,r.provider_request_id,r.identity_evidence,r.has_warnings,a.state
       FROM pms.channex_offer_create_receipts r JOIN pms.channex_offer_create_attempts a ON a.id=r.attempt_id
       JOIN pms.channex_offer_targets t ON t.id=a.target_id WHERE t.property_id=$1`,
        [propertyId],
      )
    ).rows;
  }
  // The receipt stores retain a receipt only while its attempt is unresolved (VAY-1545), so a
  // late receipt for an identified or reconciled attempt is refused. Rows that reach the table
  // anyway are written directly, as the store would, to keep exercising the downstream holds.
  async function expectResolvedAttempt(
    attempts: "pms.channex_offer_create_attempts" | "pms.channex_offer_ari_attempts",
    correlation: Parameters<typeof prepareChannexReceiptPersistence>[1],
  ) {
    const attempt = (
      await pool.query(
        `SELECT a.state,a.job_attempt_id,a.worker_id,t.property_id,t.connection_id
         FROM ${attempts} a JOIN pms.channex_offer_targets t ON t.id=a.target_id WHERE a.id=$1`,
        [correlation.attemptId],
      )
    ).rows[0];
    expect(attempt).toMatchObject({
      job_attempt_id: correlation.jobAttemptId,
      worker_id: correlation.workerId,
      property_id: correlation.propertyId,
      connection_id: correlation.connectionId,
    });
    expect(attempt.state).not.toBe("unresolved");
  }
  async function insertLateCreationReceipt(
    correlation: Parameters<typeof prepareChannexReceiptPersistence>[1],
    response: Response,
  ) {
    await expectResolvedAttempt("pms.channex_offer_create_attempts", correlation);
    await expect(
      (await prepareChannexReceiptPersistence(pool, correlation, response.clone()))(),
    ).rejects.toThrow("Channex receipt correlation unavailable");
    const observation = await readChannexCreationResponse(response);
    const client = await pool.connect();
    let committed = false;
    try {
      await client.query("BEGIN");
      await client.query(
        `UPDATE pms.channex_offer_targets t SET next_version=t.next_version
         FROM pms.channex_offer_create_attempts a WHERE a.id=$1 AND t.id=a.target_id`,
        [correlation.attemptId],
      );
      await client.query(
        `INSERT INTO pms.channex_offer_create_receipts
         (id,attempt_id,job_attempt_id,worker_id,outcome,http_status,provider_request_id,identity_evidence,has_warnings)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9)`,
        [
          correlation.receiptId,
          correlation.attemptId,
          correlation.jobAttemptId,
          correlation.workerId,
          observation.outcome,
          observation.httpStatus,
          observation.providerRequestId,
          JSON.stringify(observation.identityEvidence),
          observation.hasWarnings,
        ],
      );
      await client.query("COMMIT");
      committed = true;
    } finally {
      // Without a commit, discard the connection, which also ends its transaction.
      client.release(!committed);
    }
  }
  async function insertLateAriTransportReceipt(
    correlation: Parameters<typeof prepareChannexAriTransportFailurePersistence>[1],
  ) {
    await expectResolvedAttempt("pms.channex_offer_ari_attempts", correlation);
    await expect(
      (await prepareChannexAriTransportFailurePersistence(pool, correlation))(),
    ).rejects.toThrow("Channex receipt correlation unavailable");
    // The ARI receipt trigger writes the target fence itself.
    await pool.query(
      `INSERT INTO pms.channex_offer_ari_receipts
       (id,attempt_id,job_attempt_id,worker_id,outcome,task_ids,has_warnings)
       VALUES($1,$2,$3,$4,'transport_error','{}',true)`,
      [
        correlation.receiptId,
        correlation.attemptId,
        correlation.jobAttemptId,
        correlation.workerId,
      ],
    );
  }
  const transportEnvelope = {
    outcome: "transport_error",
    http_status: null,
    provider_request_id: null,
    identity_evidence: {},
    has_warnings: true,
    state: "unresolved",
  };
  it("persists a fixed transport failure idempotently without gaining identity", async () => {
    const f = await receiptFixture();
    const save = await prepareChannexTransportFailurePersistence(pool, f.correlation);
    const result = await save();
    expect(await save()).toEqual(result);
    expect(await transportReceipts(f.scope.propertyId)).toEqual([transportEnvelope]);
    expect(await recordRetained(pool, f.input, f.selection, f.claim.attemptId)).toMatchObject({
      kind: "unavailable",
    });
  });
  it("does not retain a creation transport receipt for a failed room preflight", async () => {
    const f = await creationFixture();
    const prepared = await prepareChannexOfferDispatch(pool, f.input, f.selection);
    if (prepared.kind !== "prepared")
      throw new Error(`dispatch required: ${JSON.stringify(prepared)}`);
    const create = vi.fn(async () => new Response("{}"));
    expect(
      await prepared.dispatch({
        getRoom: async () => {
          throw new Error("private GET error");
        },
        create,
      }),
    ).toEqual({ kind: "unavailable", reason: "creation_preflight_unavailable" });
    expect(create).not.toHaveBeenCalled();
    expect(await transportReceipts(f.scope.propertyId)).toEqual([]);
    expect((await prepareChannexOfferDispatch(pool, f.input, f.selection)).kind).toBe("prepared");
    expect(
      (
        await pool.query(
          `SELECT count(*) FILTER (WHERE state='released')::int AS released,
             count(*) FILTER (WHERE state='unresolved')::int AS unresolved
           FROM pms.channex_offer_create_attempts a
           JOIN pms.channex_offer_targets t ON t.id=a.target_id WHERE t.property_id=$1`,
          [f.scope.propertyId],
        )
      ).rows[0],
    ).toEqual({ released: 1, unresolved: 1 });
  });
  it("retains transport failure when creation exceeds its deadline", async () => {
    const f = await creationFixture();
    const prepared = await prepareChannexOfferDispatch(pool, f.input, f.selection);
    if (prepared.kind !== "prepared") throw new Error("dispatch required");
    let signal: AbortSignal | undefined;
    const create = vi.fn(async (_payload: unknown, current: AbortSignal): Promise<Response> => {
      signal = current;
      return new Promise(() => {});
    });
    const ports = { getRoom: async () => providerRoom(f), create };
    expect(await prepared.dispatch(ports)).toMatchObject({
      kind: "unavailable",
      reason: "creation_reconciliation_required",
    });
    expect(signal?.aborted).toBe(true);
    expect(await transportReceipts(f.scope.propertyId)).toEqual([transportEnvelope]);
    expect(await prepared.dispatch(ports)).toMatchObject({ reason: "dispatch_already_used" });
    expect(create).toHaveBeenCalledOnce();
  }, 30000);
  async function configurationFixture(baseMinor = "10000", savedOffer = false) {
    const f = await receiptFixture(baseMinor, savedOffer);
    await (
      await prepareChannexReceiptPersistence(pool, f.correlation, f.response())
    )();
    expect((await recordRetained(pool, f.input, f.selection, f.claim.attemptId)).kind).toBe(
      "identified",
    );
    return f;
  }
  const initialAriDate = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10);
  const nextAriDate = new Date(Date.now() + 4 * 86400000).toISOString().slice(0, 10);
  async function initialAriFixture(baseMinor = "10000", savedOffer = false) {
    const f = await configurationFixture(baseMinor, savedOffer);
    await pool.query(
      "INSERT INTO hotel_catalog.property_locations(property_id,timezone) VALUES($1,'Etc/UTC')",
      [f.scope.propertyId],
    );
    expect(
      await retainChannexOfferConfiguration(
        pool,
        f.input,
        f.selection,
        f.claim.attemptId,
        async () => f.response().json(),
      ),
    ).toMatchObject({ kind: "configuration_retained" });
    const otherSelection = { ...f.selection, offerId: "other", operationKey: "other-create" };
    const otherClaim = await claimPublishedChannexOfferCreate(pool, f.input, otherSelection);
    if (otherClaim.kind !== "claimed") throw new Error("second offer claim required");
    const otherData = createdResponse(otherClaim.request.body);
    const otherResponse = new Response(JSON.stringify(otherData), { status: 201 });
    await (
      await prepareChannexReceiptPersistence(
        pool,
        {
          ...f.correlation,
          receiptId: randomUUID(),
          attemptId: otherClaim.attemptId,
          jobAttemptId: otherClaim.jobAttemptId,
          workerId: otherClaim.workerId,
        },
        otherResponse,
      )
    )();
    expect((await recordRetained(pool, f.input, otherSelection, otherClaim.attemptId)).kind).toBe(
      "identified",
    );
    expect(
      (
        await retainChannexOfferConfiguration(
          pool,
          f.input,
          otherSelection,
          otherClaim.attemptId,
          async () => otherData,
        )
      ).kind,
    ).toBe("configuration_retained");
    const claim = (date = initialAriDate) =>
      claimPublishedChannexInitialAri(pool, f.input, f.selection, f.claim.attemptId, date);
    return { ...f, otherClaim, claimAri: claim };
  }
  async function seedCurrentAvailability(f: Awaited<ReturnType<typeof initialAriFixture>>) {
    const today = new Date().toISOString().slice(0, 10),
      receiptId = randomUUID(),
      taskId = randomUUID(),
      attemptId = randomUUID(),
      digest = "a".repeat(64),
      observations = "b".repeat(64);
    const mapping = (
      await pool.query(
        `SELECT m.id,c.id AS connection_id,c.binding_generation,c.external_property_id,
           m.external_room_type_id
         FROM pms.channel_room_type_mappings m
         JOIN pms.channel_connections c ON c.id=m.connection_id
         WHERE m.property_id=$1 AND m.room_type_id=$2`,
        [f.scope.propertyId, f.selection.roomTypeId],
      )
    ).rows[0];
    const evidence = {
      kind: "available",
      day: {
        propertyId: f.scope.propertyId,
        roomTypeId: f.selection.roomTypeId,
        stayDate: today,
        calendarRevision: 1,
        inventoryRevision: 1,
        sourceRevisions: { generated: 1, channel: 0, manual: 0, block: 0, booking: 0 },
        operatingStatus: "open",
        physicalCapacityCount: 2,
        generatedSellableLimitCount: 2,
        channelSellableLimitCount: null,
        manualSellableLimitCount: null,
        effectiveSellableLimitCount: 2,
        assignedCount: 0,
        blockedCount: 0,
        linkedStopSell: false,
        linkedSourceRevision: 0,
        availableCount: 2,
      },
      configurationSource: {
        ownerDomain: "pms",
        entityType: "pms_operating_calendar.v1",
        entityId: f.scope.propertyId,
        revision: "calendar:1",
      },
      propertyProfileSource: {
        ownerDomain: "hotel_catalog",
        entityType: "property_profile",
        entityId: f.scope.propertyId,
        revision: "profile:1",
      },
      propertyTimeZone: "Etc/UTC",
      materializedRevision: 1,
      sourceRoomFactsRevision: 1,
      sourceRoomUnitsRevision: 1,
    };
    const request = {
      values: [
        {
          property_id: mapping.external_property_id,
          room_type_id: mapping.external_room_type_id,
          date_from: today,
          date_to: today,
          availability: 2,
        },
      ],
    };
    const reconciliation = {
      schemaVersion: 1,
      completionBasis: "finished_task_fifo",
      observationsSha256: observations,
      inventoryEvidenceSha256: digest,
      originalReceiptId: receiptId,
      taskCount: 1,
      availability: {
        kind: "availability_observed",
        externalPropertyId: mapping.external_property_id,
        externalRoomTypeId: mapping.external_room_type_id,
        date: today,
        availableCount: 2,
      },
    };
    const client = await pool.connect();
    try {
      await client.query("SET session_replication_role='replica'");
      await client.query(
        `INSERT INTO pms.operating_calendar_revisions
          (organization_id,property_id,calendar_revision,contract_version,property_profile_revision,
           property_time_zone,schedule_mode,recurring_period_count,room_binding_count,
           default_minimum_stay_nights,idempotency_key_id,domain_event_id,outbox_event_id,
           created_by_user_id,created_at,updated_at)
         VALUES($1,$2,1,'pms-operating-calendar.v1',1,'Etc/UTC','year_round',0,1,1,$3,$4,$5,$6,now(),now())`,
        [
          f.scope.organizationId,
          f.scope.propertyId,
          randomUUID(),
          randomUUID(),
          randomUUID(),
          f.scope.actorUserId,
        ],
      );
      await client.query(
        `INSERT INTO pms.operating_calendar_room_bindings
          (property_id,calendar_revision,room_type_id,source_room_facts_revision,
           source_room_units_revision,physical_capacity_count,starting_sellable_limit_count)
         VALUES($1,1,$2,1,1,2,2)`,
        [f.scope.propertyId, f.selection.roomTypeId],
      );
      await client.query(
        `INSERT INTO pms.inventory_materialization_coverage
          (property_id,organization_id,calendar_revision,materialized_revision,coverage_from,
           coverage_through,room_type_count,expected_day_count,materialized_day_count,
           last_changed_materialization_idempotency_key_id,
           last_changed_materialization_domain_event_id,last_changed_materialization_outbox_event_id,updated_at)
         VALUES($1,$2,1,1,$3,$3,1,1,1,$4,$5,$6,now())`,
        [
          f.scope.propertyId,
          f.scope.organizationId,
          today,
          randomUUID(),
          randomUUID(),
          randomUUID(),
        ],
      );
      await client.query(
        `INSERT INTO pms.inventory_days
          (property_id,room_type_id,stay_date,total_count,available_count,calendar_revision,
           inventory_revision,generated_sellable_limit_count,effective_sellable_limit_count,
           generated_source_revision,channel_source_revision,manual_source_revision,
           block_source_revision,booking_source_revision)
         VALUES($1,$2,$3,2,2,1,1,2,2,1,0,0,0,0)`,
        [f.scope.propertyId, f.selection.roomTypeId, today],
      );
      await client.query(
        `INSERT INTO pms.channex_room_availability_attempts
          (id,property_id,connection_id,mapping_id,room_type_id,binding_generation,
           external_property_id,external_room_type_id,job_attempt_id,worker_id,service_date,
           available_count,inventory_evidence,request_body,state,reconciliation_evidence,
           inventory_evidence_sha256)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,2,$12,$13,'reconciled',$14,$15)`,
        [
          attemptId,
          f.scope.propertyId,
          mapping.connection_id,
          mapping.id,
          f.selection.roomTypeId,
          mapping.binding_generation,
          mapping.external_property_id,
          mapping.external_room_type_id,
          f.claim.jobAttemptId,
          f.claim.workerId,
          today,
          evidence,
          request,
          reconciliation,
          digest,
        ],
      );
      await client.query(
        `INSERT INTO pms.channex_room_availability_receipts
          (id,attempt_id,job_attempt_id,worker_id,outcome,http_status,task_ids,has_warnings)
         VALUES($1,$2,$3,$4,'complete_json',200,ARRAY[$5::uuid],false)`,
        [receiptId, attemptId, f.claim.jobAttemptId, f.claim.workerId, taskId],
      );
      await client.query(
        `INSERT INTO pms.channex_room_availability_reconciliation_attestations
          (attempt_id,receipt_id,inventory_evidence_sha256,observations_sha256,reconciliation_evidence)
         VALUES($1,$2,$3,$4,$5)`,
        [attemptId, receiptId, digest, observations, reconciliation],
      );
    } finally {
      await client.query("SET session_replication_role='origin'");
      client.release();
    }
  }
  async function seedCompletedInitialAri(f: Awaited<ReturnType<typeof initialAriFixture>>) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL session_replication_role='replica'");
      await client.query(
        `CREATE TEMP TABLE activation_ari_seed ON COMMIT DROP AS
         SELECT created.id AS creation_attempt_id,gen_random_uuid() AS attempt_id,
           gen_random_uuid() AS receipt_id,gen_random_uuid() AS task_id,day::date AS service_date
         FROM pms.channex_offer_create_attempts created
         CROSS JOIN generate_series(current_date,current_date+${DEFAULT_FULL_ARI_DAYS_AHEAD},interval '1 day') day
         WHERE created.id=ANY($1::uuid[])
           AND NOT EXISTS (SELECT 1 FROM pms.channex_offer_ari_attempts existing
             WHERE existing.creation_attempt_id=created.id AND existing.service_date=day::date)`,
        [[f.claim.attemptId, f.otherClaim.attemptId]],
      );
      await client.query(
        `INSERT INTO pms.channex_offer_ari_attempts
          (id,creation_attempt_id,target_id,intent_id,version,binding_generation,
           external_property_id,external_room_type_id,external_rate_plan_id,job_attempt_id,
           worker_id,service_date,request_body,state,reconciliation_evidence)
         SELECT seed.attempt_id,created.id,created.target_id,created.intent_id,created.version,
           created.binding_generation,created.external_property_id,created.external_room_type_id,
           created.external_rate_plan_id,created.job_attempt_id,created.worker_id,seed.service_date,
           '{"values":[{}]}'::jsonb,'reconciled',jsonb_build_object(
             'schemaVersion',1,'completionBasis','finished_task_fifo',
             'observationsSha256',repeat('c',64),'originalReceiptId',seed.receipt_id::text,
             'taskCount',1)
         FROM activation_ari_seed seed
         JOIN pms.channex_offer_create_attempts created ON created.id=seed.creation_attempt_id`,
      );
      await client.query(
        `INSERT INTO pms.channex_offer_ari_receipts
          (id,attempt_id,job_attempt_id,worker_id,outcome,http_status,task_ids,has_warnings)
         SELECT seed.receipt_id,seed.attempt_id,created.job_attempt_id,created.worker_id,
           'complete_json',200,ARRAY[seed.task_id],false
         FROM activation_ari_seed seed
         JOIN pms.channex_offer_create_attempts created ON created.id=seed.creation_attempt_id`,
      );
      await client.query("COMMIT");
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  }
  it("claims all occupancy totals and explicit restrictions for the current identified rate", async () => {
    const f = await initialAriFixture(),
      result = await f.claimAri();
    expect(result).toMatchObject({
      kind: "ari_claimed",
      targetId: f.claim.targetId,
      intentId: f.claim.intentId,
      version: f.claim.version,
    });
    if (result.kind !== "ari_claimed") throw new Error("claim required");
    const row = (
      await pool.query("SELECT * FROM pms.channex_offer_ari_attempts WHERE id=$1", [
        result.attemptId,
      ])
    ).rows[0];
    const rate = ((await f.response().json()) as { data: { id: string } }).data.id;
    // A currently sellable offer still stages a closed provider rate.
    expect(f.snapshot.rooms[0].offers[0].restrictions).toMatchObject({
      kind: "own",
      rules: { stopSell: false },
    });
    expect(row).toMatchObject({
      creation_attempt_id: f.claim.attemptId,
      job_attempt_id: result.jobAttemptId,
      worker_id: f.input.workerId,
      state: "unresolved",
      request_body: {
        values: [
          {
            property_id: f.scope.propertyId,
            rate_plan_id: rate,
            date: initialAriDate,
            rates: [
              { occupancy: 1, rate: "100.00" },
              { occupancy: 2, rate: "100.00" },
            ],
            min_stay_arrival: 1,
            min_stay_through: 1,
            max_stay: 0,
            closed_to_arrival: false,
            closed_to_departure: false,
            stop_sell: true,
          },
        ],
      },
    });
    for (const date of [initialAriDate, nextAriDate])
      expect(await f.claimAri(date)).toMatchObject({
        kind: "unavailable",
        reason: "ari_reconciliation_required",
      });
    expect(
      (
        await pool.query(
          "SELECT count(*)::int AS count FROM pms.channex_offer_ari_attempts WHERE target_id=$1",
          [f.claim.targetId],
        )
      ).rows[0].count,
    ).toBe(1);
    expect(
      (
        await pool.query("SELECT active_version FROM pms.channex_offer_targets WHERE id=$1", [
          f.claim.targetId,
        ])
      ).rows[0].active_version,
    ).toBeNull();
  });
  it.each([
    "configuration",
    "tampered_configuration",
    "receipt",
    "lease",
    "binding",
    "terms",
    "date",
  ])(
    "rejects initial ARI claim with unavailable %s without persisting an attempt",
    async (variant) => {
      const f = await initialAriFixture();
      if (variant === "configuration")
        await pool.query(
          "UPDATE pms.channex_offer_target_intents SET result_evidence='{}' WHERE id=$1",
          [f.claim.intentId],
        );
      if (variant === "tampered_configuration")
        await pool.query(
          "UPDATE pms.channex_offer_target_intents SET result_evidence=jsonb_set(result_evidence,'{configuration,attemptId}',to_jsonb($2::text)) WHERE id=$1",
          [f.claim.intentId, randomUUID()],
        );
      if (variant === "receipt")
        await insertLateCreationReceipt(
          { ...f.correlation, receiptId: randomUUID() },
          new Response("{}", { status: 500 }),
        );
      if (variant === "lease")
        await pool.query(
          "UPDATE platform.jobs SET locked_at=clock_timestamp()-interval '10 minutes' WHERE id=$1",
          [f.input.jobId],
        );
      if (variant === "binding")
        await pool.query(
          "UPDATE pms.channel_connections SET binding_generation=gen_random_uuid() WHERE property_id=$1",
          [f.scope.propertyId],
        );
      if (variant === "terms")
        await f.booking.save(f.context, f.scope, {
          requestId: randomUUID(),
          expectedRevision: f.terms[0].revision,
          terms: f.termsInput,
        });
      expect(await f.claimAri(variant === "date" ? "2030-02-30" : initialAriDate)).toMatchObject({
        kind: "unavailable",
      });
      expect(
        (
          await pool.query(
            "SELECT count(*)::int AS count FROM pms.channex_offer_ari_attempts WHERE target_id=$1",
            [f.claim.targetId],
          )
        ).rows[0].count,
      ).toBe(0);
    },
  );
  it("does not claim initial ARI from unidentified creation or a foreign attempt", async () => {
    const f = await receiptFixture(),
      other = await initialAriFixture();
    expect(
      await claimPublishedChannexInitialAri(
        pool,
        f.input,
        f.selection,
        f.claim.attemptId,
        initialAriDate,
      ),
    ).toMatchObject({ kind: "unavailable" });
    expect(
      await claimPublishedChannexInitialAri(
        pool,
        other.input,
        other.selection,
        f.claim.attemptId,
        initialAriDate,
      ),
    ).toMatchObject({ kind: "unavailable" });
  });
  it("rolls back an initial ARI claim when authority is lost before commit", async () => {
    const f = await initialAriFixture();
    let reached = false;
    const intercepted = interceptRead(async (c, sql) => {
      if (!reached && sql.includes("INSERT INTO pms.channex_offer_ari_attempts")) {
        reached = true;
        await c.query(
          "UPDATE platform.jobs SET locked_at=clock_timestamp()-interval '10 minutes' WHERE id=$1",
          [f.input.jobId],
        );
      }
    });
    expect(
      await claimPublishedChannexInitialAri(
        intercepted,
        f.input,
        f.selection,
        f.claim.attemptId,
        initialAriDate,
      ),
    ).toMatchObject({ kind: "unavailable" });
    expect(reached).toBe(true);
    expect(
      (
        await pool.query(
          "SELECT count(*)::int AS count FROM pms.channex_offer_ari_attempts WHERE target_id=$1",
          [f.claim.targetId],
        )
      ).rows[0].count,
    ).toBe(0);
  });

  it("retains exact decimal room totals without multiplying by occupancy", async () => {
    const f = await initialAriFixture("13950"),
      result = await f.claimAri();
    if (result.kind !== "ari_claimed") throw new Error("claim required");
    const row = (
      await pool.query("SELECT request_body FROM pms.channex_offer_ari_attempts WHERE id=$1", [
        result.attemptId,
      ])
    ).rows[0];
    expect(row.request_body.values[0].rates).toEqual([
      { occupancy: 1, rate: "139.50" },
      { occupancy: 2, rate: "139.50" },
    ]);
  });
  async function initialDispatchFixture() {
    const f = await initialAriFixture();
    const prepared = await prepareChannexInitialAriDispatch(
      pool,
      f.input,
      f.selection,
      f.claim.attemptId,
      initialAriDate,
    );
    if (prepared.kind !== "prepared") throw new Error("dispatch required");
    const get = vi.fn(async (path: string) =>
      path.includes("properties/")
        ? {
            data: {
              type: "property",
              id: f.scope.propertyId,
              attributes: { settings: { min_stay_type: "both" } },
            },
          }
        : path.includes("room_types")
          ? providerRoom(f)
          : f.response().json(),
    );
    const taskId = randomUUID();
    const post = vi.fn(
      async (_payload: { body: unknown }) =>
        new Response(
          JSON.stringify({ data: [{ type: "task", id: taskId }], meta: { warnings: [] } }),
        ),
    );
    return { ...f, prepared, get, post, taskId };
  }
  async function continuationFixture() {
    const f = await initialDispatchFixture();
    const progress = await f.prepared.dispatch(f);
    if (progress.kind !== "retained") throw new Error("receipt required");
    const state = { succeed: vi.fn(), fail: vi.fn() };
    const store = createPgPmsChannexManagementWorkerStore({
      connectionString: url!,
      pool,
      targetState: state,
      ariSyncMutating: false,
    });
    const job = {
      jobId: f.input.jobId,
      propertyId: f.scope.propertyId,
      correlationId: null,
      attemptNumber: 1,
      maxAttempts: 1,
      input: {
        operationType: "sync_ari" as const,
        commandId: randomUUID(),
        idempotencyKey: randomUUID(),
      },
    };
    await pool.query("UPDATE platform.jobs SET max_attempts=1,payload=$2::jsonb WHERE id=$1", [
      job.jobId,
      JSON.stringify(job.input),
    ]);
    const continued = {
      ok: false as const,
      code: "initial_upload_retained" as const,
      attemptId: progress.attemptId,
    };
    const run = () =>
      store.continueUpload(job, continued, { workerId: f.input.workerId, now: new Date() });
    return { ...f, store, state, job, continued, run };
  }
  it("credits a retained upload once without completing the job or target", async () => {
    const f = await continuationFixture();
    await f.run();
    expect(
      (
        await pool.query(
          "SELECT status,attempts_count,max_attempts,locked_by,finished_at FROM platform.jobs WHERE id=$1",
          [f.job.jobId],
        )
      ).rows[0],
    ).toEqual({
      status: "pending",
      attempts_count: 1,
      max_attempts: 2,
      locked_by: null,
      finished_at: null,
    });
    expect(f.state.succeed).not.toHaveBeenCalled();
    expect(f.state.fail).not.toHaveBeenCalled();
    await expect(f.run()).rejects.toThrow("Current retained Channex upload required");
    expect(
      (await pool.query("SELECT max_attempts FROM platform.jobs WHERE id=$1", [f.job.jobId]))
        .rows[0].max_attempts,
    ).toBe(2);
  });
  it.each(["expired", "wrong-worker", "foreign-upload", "restrictions-only", "finished-attempt"])(
    "rejects continuation for %s without granting credit",
    async (mode) => {
      const f = await continuationFixture();
      if (mode === "expired")
        await pool.query("UPDATE platform.jobs SET locked_at=now()-interval '1 hour' WHERE id=$1", [
          f.job.jobId,
        ]);
      if (mode === "wrong-worker") f.input.workerId = "other";
      if (mode === "foreign-upload")
        f.continued.attemptId = (await continuationFixture()).continued.attemptId;
      if (mode === "restrictions-only")
        await pool.query(
          `UPDATE platform.jobs SET payload=payload || '{"restrictionsOnly":true}'::jsonb WHERE id=$1`,
          [f.job.jobId],
        );
      if (mode === "finished-attempt")
        await pool.query(
          "UPDATE platform.job_attempts SET status='succeeded',finished_at=now() WHERE job_id=$1",
          [f.job.jobId],
        );
      await expect(f.run()).rejects.toThrow();
      expect(
        (
          await pool.query("SELECT max_attempts,status FROM platform.jobs WHERE id=$1", [
            f.job.jobId,
          ])
        ).rows[0],
      ).toEqual({ max_attempts: 1, status: "running" });
      expect(f.state.succeed).not.toHaveBeenCalled();
    },
  );
  it("recovers uncredited receipts after a final-attempt crash, once", async () => {
    const f = await continuationFixture();
    // Scope queue discovery to this fixture; all lease/credit SQL uses real PostgreSQL.
    const scopedPool = {
      connect: async () => {
        const client = await pool.connect();
        return {
          release: client.release.bind(client),
          query: (text: string, values?: unknown[]) =>
            client.query(
              text.includes('max_attempts AS "maxAttempts"')
                ? text.replace(
                    "WHERE queue_name = $1",
                    `WHERE id='${f.job.jobId}'::uuid AND queue_name = $1`,
                  )
                : text,
              values,
            ),
        };
      },
      end: async () => {},
    };
    const scoped = createPgPmsChannexManagementWorkerStore({
      connectionString: url!,
      pool: scopedPool,
      targetState: f.state,
      ariSyncMutating: true,
    });
    await pool.query("UPDATE platform.jobs SET locked_at=now()-interval '1 hour' WHERE id=$1", [
      f.job.jobId,
    ]);
    const recovered = await scoped.claim({ workerId: "replacement", now: new Date() });
    expect(recovered).toMatchObject({ jobId: f.job.jobId, attemptNumber: 2, maxAttempts: 2 });
    expect(f.state.fail).not.toHaveBeenCalled();
    // No receipt belongs to attempt 2: the old one cannot earn another credit.
    await pool.query("UPDATE platform.jobs SET locked_at=now()-interval '1 hour' WHERE id=$1", [
      f.job.jobId,
    ]);
    expect(await scoped.claim({ workerId: "third", now: new Date() })).toBeNull();
    expect(
      (await pool.query("SELECT status FROM platform.jobs WHERE id=$1", [f.job.jobId])).rows[0]
        .status,
    ).toBe("dead_lettered");
    expect(
      (await pool.query("SELECT max_attempts FROM platform.jobs WHERE id=$1", [f.job.jobId]))
        .rows[0].max_attempts,
    ).toBe(2);
  });
  it("dispatches closed initial ARI once and retains an acknowledgement without releasing ownership", async () => {
    const f = await initialDispatchFixture();
    const first = f.prepared.dispatch(f);
    expect(await f.prepared.dispatch(f)).toEqual({
      kind: "unavailable",
      reason: "dispatch_already_used",
    });
    const result = await first;
    expect(result.kind).toBe("retained");
    expect(f.get).toHaveBeenCalledTimes(3);
    expect(f.post).toHaveBeenCalledOnce();
    expect(f.post.mock.calls[0]![0]).toMatchObject({
      method: "POST",
      path: "/api/v1/restrictions",
      body: { values: [{ date: initialAriDate, stop_sell: true }] },
    });
    const rows = await pool.query(
      `SELECT a.state,a.request_body,r.task_ids,r.http_status FROM pms.channex_offer_ari_attempts a JOIN pms.channex_offer_ari_receipts r ON r.attempt_id=a.id WHERE a.creation_attempt_id=$1`,
      [f.claim.attemptId],
    );
    expect(rows.rows).toHaveLength(1);
    expect(rows.rows[0]).toMatchObject({
      state: "unresolved",
      task_ids: [f.taskId],
      http_status: 200,
      request_body: f.post.mock.calls[0]![0].body,
    });
    expect(
      (
        await prepareChannexInitialAriDispatch(
          pool,
          f.input,
          f.selection,
          f.claim.attemptId,
          initialAriDate,
        )
      ).kind,
    ).toBe("unavailable");
  });
  it.each(["before", "during"])(
    "blocks initial ARI when the lease expires %s preflight",
    async (when) => {
      const f = await initialDispatchFixture();
      const expire = () =>
        pool.query(
          "UPDATE platform.jobs SET locked_at=clock_timestamp()-interval '10 minutes' WHERE id=$1",
          [f.input.jobId],
        );
      if (when === "before") await expire();
      const get = vi.fn(async (path: string) => {
        await expire();
        return f.get(path);
      });
      expect(await f.prepared.dispatch({ get, post: f.post })).toMatchObject({
        kind: "unavailable",
        reason: "lease_unavailable",
      });
      expect(f.post).not.toHaveBeenCalled();
      if (when === "before") expect(get).not.toHaveBeenCalled();
    },
  );
  it.each(["arrival", "through", "unknown", undefined])(
    "does not POST or retain a provider receipt for unsupported minimum-stay mode %s",
    async (mode) => {
      const f = await initialDispatchFixture();
      const get = vi.fn(async (path: string) => {
        if (path.includes("properties/"))
          return {
            data: {
              type: "property",
              id: f.scope.propertyId,
              attributes: { settings: { min_stay_type: mode } },
            },
          };
        return f.get(path);
      });
      expect(await f.prepared.dispatch({ get, post: f.post })).toEqual({
        kind: "unavailable",
        reason: "ari_restriction_capability_unavailable",
      });
      expect(get).toHaveBeenCalledOnce();
      expect(f.post).not.toHaveBeenCalled();
      expect(
        (
          await pool.query(
            `SELECT r.id FROM pms.channex_offer_ari_receipts r JOIN pms.channex_offer_ari_attempts a ON a.id=r.attempt_id WHERE a.creation_attempt_id=$1`,
            [f.claim.attemptId],
          )
        ).rows,
      ).toHaveLength(0);
      expect(await f.prepared.dispatch(f)).toMatchObject({ reason: "dispatch_already_used" });
      expect(
        (
          await prepareChannexInitialAriDispatch(
            pool,
            f.input,
            f.selection,
            f.claim.attemptId,
            initialAriDate,
          )
        ).kind,
      ).toBe("prepared");
      expect(
        (
          await pool.query(
            `SELECT count(*) FILTER (WHERE state='released')::int AS released,
               count(*) FILTER (WHERE state='unresolved')::int AS unresolved
             FROM pms.channex_offer_ari_attempts WHERE creation_attempt_id=$1`,
            [f.claim.attemptId],
          )
        ).rows[0],
      ).toEqual({ released: 1, unresolved: 1 });
    },
  );
  it.each(["room_types", "rate_plans"])(
    "never sends after warning-bearing %s metadata",
    async (endpoint) => {
      const f = await initialDispatchFixture();
      const get = async (path: string) => {
        const response = await f.get(path);
        return path.includes(endpoint)
          ? { ...(response as object), meta: { warnings: ["partial"] } }
          : response;
      };
      expect(await f.prepared.dispatch({ get, post: f.post })).toMatchObject({
        reason: "ari_preflight_unavailable",
      });
      expect(f.post).not.toHaveBeenCalled();
      expect(
        (
          await prepareChannexInitialAriDispatch(
            pool,
            f.input,
            f.selection,
            f.claim.attemptId,
            initialAriDate,
          )
        ).kind,
      ).toBe("prepared");
    },
  );
  it.each(["room_types", "rate_plans"])(
    "blocks initial ARI with incompatible live %s metadata",
    async (endpoint) => {
      const f = await initialDispatchFixture();
      const ports = {
        get: async (path: string) => (path.includes(endpoint) ? {} : f.get(path)),
        post: f.post,
      };
      expect(await f.prepared.dispatch(ports)).toEqual({
        kind: "unavailable",
        reason: "ari_preflight_unavailable",
      });
      expect(f.post).not.toHaveBeenCalled();
      expect(await f.prepared.dispatch(f)).toMatchObject({ reason: "dispatch_already_used" });
      expect(
        (
          await prepareChannexInitialAriDispatch(
            pool,
            f.input,
            f.selection,
            f.claim.attemptId,
            initialAriDate,
          )
        ).kind,
      ).toBe("prepared");
    },
  );
  it.each(["throw", "timeout"])(
    "retains an ambiguous initial ARI %s without resending",
    async (mode) => {
      const f = await initialDispatchFixture();
      const post = vi.fn(async () => {
        if (mode === "timeout") return new Promise<Response>(() => {});
        throw new Error("private transport error");
      });
      const started = performance.now();
      expect((await f.prepared.dispatch({ get: f.get, post })).kind).toBe("retained");
      expect(performance.now() - started).toBeLessThan(20_000);
      expect(await f.prepared.dispatch(f)).toMatchObject({ reason: "dispatch_already_used" });
      expect(post).toHaveBeenCalledOnce();
      const rows = await pool.query(
        `SELECT a.state,r.http_status,r.task_ids,r.has_warnings,r.outcome FROM pms.channex_offer_ari_attempts a JOIN pms.channex_offer_ari_receipts r ON r.attempt_id=a.id WHERE a.creation_attempt_id=$1`,
        [f.claim.attemptId],
      );
      expect(rows.rows).toEqual([
        {
          state: "unresolved",
          http_status: null,
          task_ids: [],
          has_warnings: true,
          outcome: "transport_error",
        },
      ]);
    },
    30_000,
  );
  it("retains a late initial ARI response after lease loss", async () => {
    const f = await initialDispatchFixture();
    expect(
      (
        await f.prepared.dispatch({
          get: f.get,
          post: async (payload) => {
            await pool.query(
              "UPDATE platform.jobs SET locked_at=clock_timestamp()-interval '10 minutes' WHERE id=$1",
              [f.input.jobId],
            );
            return f.post(payload);
          },
        })
      ).kind,
    ).toBe("retained");
    expect(f.post).toHaveBeenCalledOnce();
  });
  it("retries only receipt persistence after a storage lock", async () => {
    const f = await initialDispatchFixture();
    const blocker = await pool.connect();
    try {
      const result = await f.prepared.dispatch({
        get: f.get,
        post: async (payload) => {
          await blocker.query("BEGIN");
          await blocker.query("SELECT id FROM pms.channex_offer_targets WHERE id=$1 FOR UPDATE", [
            f.claim.targetId,
          ]);
          return f.post(payload);
        },
      });
      expect(result.kind).toBe("receipt_pending");
      await blocker.query("ROLLBACK");
      if (result.kind !== "receipt_pending") throw new Error("persist retry required");
      await result.persist();
      await result.persist();
      expect(await f.prepared.dispatch(f)).toMatchObject({ reason: "dispatch_already_used" });
      expect(f.post).toHaveBeenCalledOnce();
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
    }
  });
  it("rechecks the property timezone after initial ARI preflight", async () => {
    const f = await initialDispatchFixture();
    const result = await f.prepared.dispatch({
      get: async (path) => {
        await pool.query(
          "UPDATE hotel_catalog.property_locations SET timezone='Invalid/Zone' WHERE property_id=$1",
          [f.scope.propertyId],
        );
        return f.get(path);
      },
      post: f.post,
    });
    expect(result).toMatchObject({ kind: "unavailable", reason: "ari_date_unavailable" });
    expect(f.post).not.toHaveBeenCalled();
  });
  it("blocks initial ARI when a receipt arrives during preflight", async () => {
    const f = await initialDispatchFixture();
    const attempt = (
      await pool.query(
        "SELECT id,job_attempt_id,worker_id FROM pms.channex_offer_ari_attempts WHERE creation_attempt_id=$1",
        [f.claim.attemptId],
      )
    ).rows[0];
    const result = await f.prepared.dispatch({
      get: async (path) => {
        await (
          await prepareChannexAriTransportFailurePersistence(pool, {
            ...f.correlation,
            receiptId: randomUUID(),
            attemptId: attempt.id,
            jobAttemptId: attempt.job_attempt_id,
            workerId: attempt.worker_id,
          })
        )();
        return f.get(path);
      },
      post: f.post,
    });
    // The claim now has a receipt, so it cannot be released and stays held for reconciliation.
    expect(result).toMatchObject({ kind: "unavailable", reason: "ari_reconciliation_required" });
    expect(f.post).not.toHaveBeenCalled();
    const held = (
      await pool.query(
        `SELECT a.state,(SELECT count(*)::int FROM pms.channex_offer_ari_receipts r
           WHERE r.attempt_id=a.id) AS receipts
         FROM pms.channex_offer_ari_attempts a WHERE a.id=$1`,
        [attempt.id],
      )
    ).rows[0];
    expect(held.state).toBe("unresolved");
    expect(held.receipts).toBeGreaterThan(0);
  });
  async function ariReceiptFixture(date = initialAriDate) {
    const f = await initialAriFixture(),
      claimed = await f.claimAri(date);
    if (claimed.kind !== "ari_claimed") throw new Error("claim required");
    const correlation = {
      ...f.correlation,
      receiptId: randomUUID(),
      attemptId: claimed.attemptId,
      jobAttemptId: claimed.jobAttemptId,
      workerId: claimed.workerId,
    };
    const taskId = randomUUID();
    const response = () =>
      new Response(
        JSON.stringify({
          data: [{ type: "task", id: taskId }],
          meta: { warnings: [] },
          secret: "not retained",
        }),
        { headers: { "x-request-id": "r".repeat(512) } },
      );
    return { ...f, ariCorrelation: correlation, taskId, ariResponse: response };
  }
  async function stagedPriceFixture(date = initialAriDate) {
    const f = await ariReceiptFixture(date);
    const stored = (
      await pool.query("SELECT request_body FROM pms.channex_offer_ari_attempts WHERE id=$1", [
        f.ariCorrelation.attemptId,
      ])
    ).rows[0].request_body.values[0];
    const metadata = (await f.response().json()) as {
      data: { attributes: { options: { id: string; is_primary: boolean; occupancy: number }[] } };
    };
    const options = metadata.data.attributes.options;
    options.forEach((o: { id: string; is_primary: boolean }) => {
      o.id = o.is_primary ? stored.rate_plan_id : randomUUID();
    });
    const get = vi.fn(async (path: string) => {
      if (path.includes("/rate_plans/")) return structuredClone(metadata);
      const id = new URL(path, "https://staging.channex.io").searchParams.get(
        "filter[rate_plan_id]",
      );
      const option = options.find((o: { id: string }) => o.id === id);
      if (!option) throw new Error("Unexpected option ID");
      const amount = stored.rates.find(
        (r: { occupancy: number }) => r.occupancy === option.occupancy,
      ).rate;
      return { data: { [id!]: { [stored.date]: { rate: amount, stop_sell: true } } } };
    });
    const read = (port: (path: string, signal: AbortSignal) => Promise<unknown> = get) =>
      readCurrentChannexStagedPrices(
        pool,
        f.input,
        f.selection,
        f.claim.attemptId,
        f.ariCorrelation.attemptId,
        port,
      );
    return { ...f, get, read, stored, metadata };
  }
  it("reads all staged guest totals under immutable ownership without releasing the attempt", async () => {
    const f = await stagedPriceFixture();
    const result = await f.read();
    expect(result).toMatchObject({
      kind: "staged_prices_observed",
      ariAttemptId: f.ariCorrelation.attemptId,
      observation: {
        prices: [
          { occupancy: 1, rate: "100.00" },
          { occupancy: 2, rate: "100.00" },
        ],
      },
    });
    expect(f.get).toHaveBeenCalledTimes(4);
    expect(
      (
        await pool.query("SELECT state FROM pms.channex_offer_ari_attempts WHERE id=$1", [
          f.ariCorrelation.attemptId,
        ])
      ).rows[0].state,
    ).toBe("unresolved");
  });
  it.each(["before", "during"])("rejects authority loss %s guest price reads", async (when) => {
    const f = await stagedPriceFixture();
    const expire = () =>
      pool.query(
        "UPDATE platform.jobs SET locked_at=clock_timestamp()-interval '10 minutes' WHERE id=$1",
        [f.input.jobId],
      );
    if (when === "before") await expire();
    const result = await f.read(async (path) => {
      await expire();
      return f.get(path);
    });
    expect(result).toMatchObject({ kind: "unavailable", reason: "lease_unavailable" });
    if (when === "before") expect(f.get).not.toHaveBeenCalled();
  });
  it("rejects receipt history changes during guest price reads", async () => {
    const f = await stagedPriceFixture();
    let added = false;
    const result = await f.read(async (path) => {
      if (!added) {
        added = true;
        await (
          await prepareChannexAriReceiptPersistence(pool, f.ariCorrelation, f.ariResponse())
        )();
      }
      return f.get(path);
    });
    expect(result).toMatchObject({ kind: "unavailable", reason: "staged_price_observation_stale" });
  });
  it("requires retained configuration before guest price GETs", async () => {
    const f = await stagedPriceFixture();
    await pool.query(
      "UPDATE pms.channex_offer_target_intents SET result_evidence=result_evidence-'configuration' WHERE id=$1",
      [f.claim.intentId],
    );
    expect(await f.read()).toMatchObject({
      kind: "unavailable",
      reason: "configuration_evidence_unavailable",
    });
    expect(f.get).not.toHaveBeenCalled();
  });
  it("bounds the whole guest price read and stops further GETs after timeout", async () => {
    const f = await stagedPriceFixture();
    const get = vi.fn(async () => new Promise<unknown>(() => {}));
    const started = performance.now();
    await expect(f.read(get)).rejects.toThrow();
    expect(performance.now() - started).toBeLessThan(20_000);
    expect(get).toHaveBeenCalledOnce();
  }, 30_000);
  async function stagedReadFixture() {
    const f = await ariReceiptFixture();
    const stored = (
      await pool.query("SELECT request_body FROM pms.channex_offer_ari_attempts WHERE id=$1", [
        f.ariCorrelation.attemptId,
      ])
    ).rows[0].request_body.values[0];
    const { property_id, rate_plan_id, date, rates: _rates, ...restrictions } = stored;
    const response = { data: { [rate_plan_id]: { [date]: restrictions } } };
    const get = vi.fn(async () => response);
    const read = (port: (path: string, signal: AbortSignal) => Promise<unknown> = get) =>
      readCurrentChannexStagedRestrictions(
        pool,
        f.input,
        f.selection,
        f.claim.attemptId,
        f.ariCorrelation.attemptId,
        port,
      );
    return { ...f, get, read, response, stored };
  }
  it("reads the immutable closed upload and keeps ambiguous ownership unresolved", async () => {
    const f = await stagedReadFixture();
    await (
      await prepareChannexAriTransportFailurePersistence(pool, f.ariCorrelation)
    )();
    const result = await f.read();
    expect(result).toMatchObject({
      kind: "staged_restrictions_observed",
      creationAttemptId: f.claim.attemptId,
      ariAttemptId: f.ariCorrelation.attemptId,
      observation: { date: initialAriDate, restrictions: { stop_sell: true } },
    });
    expect(f.get).toHaveBeenCalledOnce();
    const row = (
      await pool.query("SELECT state FROM pms.channex_offer_ari_attempts WHERE id=$1", [
        f.ariCorrelation.attemptId,
      ])
    ).rows[0];
    expect(row.state).toBe("unresolved");
  });
  it.each(["property_id", "rate_plan_id", "date"])(
    "rejects stored request %s outside its immutable identity",
    async (field) => {
      const template = await stagedReadFixture(),
        f = await initialAriFixture();
      const body = {
        values: [
          {
            ...template.stored,
            property_id: f.scope.propertyId,
            rate_plan_id: ((await f.response().json()) as { data: { id: string } }).data.id,
            [field]: field === "date" ? nextAriDate : randomUUID(),
          },
        ],
      };
      const row = (
        await pool.query(
          `INSERT INTO pms.channex_offer_ari_attempts(creation_attempt_id,job_attempt_id,worker_id,service_date,request_body)
         VALUES($1,$2,$3,$4,$5::jsonb) RETURNING id`,
          [
            f.claim.attemptId,
            f.claim.jobAttemptId,
            f.claim.workerId,
            initialAriDate,
            JSON.stringify(body),
          ],
        )
      ).rows[0];
      const get = vi.fn();
      expect(
        await readCurrentChannexStagedRestrictions(
          pool,
          f.input,
          f.selection,
          f.claim.attemptId,
          row.id,
          get,
        ),
      ).toMatchObject({ kind: "unavailable", reason: "ari_attempt_unavailable" });
      expect(get).not.toHaveBeenCalled();
    },
  );
  it("rejects an upload from a different creation before GET", async () => {
    const f = await stagedReadFixture(),
      other = await ariReceiptFixture();
    expect(
      await readCurrentChannexStagedRestrictions(
        pool,
        f.input,
        f.selection,
        f.claim.attemptId,
        other.ariCorrelation.attemptId,
        f.get,
      ),
    ).toMatchObject({ kind: "unavailable", reason: "ari_attempt_unavailable" });
    expect(f.get).not.toHaveBeenCalled();
  });
  it.each(["before", "during"])(
    "rejects authority loss %s staged restriction GET",
    async (when) => {
      const f = await stagedReadFixture();
      const expire = () =>
        pool.query(
          "UPDATE platform.jobs SET locked_at=clock_timestamp()-interval '10 minutes' WHERE id=$1",
          [f.input.jobId],
        );
      if (when === "before") await expire();
      const result = await f.read(async () => {
        await expire();
        return f.get();
      });
      expect(result).toMatchObject({ kind: "unavailable", reason: "lease_unavailable" });
      if (when === "before") expect(f.get).not.toHaveBeenCalled();
    },
  );
  it("rejects a receipt arriving during staged restriction GET", async () => {
    const f = await stagedReadFixture();
    const result = await f.read(async () => {
      await (
        await prepareChannexAriReceiptPersistence(pool, f.ariCorrelation, f.ariResponse())
      )();
      return f.get();
    });
    expect(result).toMatchObject({
      kind: "unavailable",
      reason: "staged_restriction_observation_stale",
    });
  });
  it("rejects changed room mapping during staged restriction GET", async () => {
    const f = await stagedReadFixture();
    const result = await f.read(async () => {
      await pool.query(
        "UPDATE pms.channel_room_type_mappings SET external_room_type_id=$2 WHERE property_id=$1",
        [f.scope.propertyId, randomUUID()],
      );
      return f.get();
    });
    expect(result.kind).toBe("unavailable");
  });
  it("requires retained configuration before staged restriction GET", async () => {
    const f = await stagedReadFixture();
    await pool.query(
      "UPDATE pms.channex_offer_target_intents SET result_evidence=result_evidence-'configuration' WHERE id=$1",
      [f.claim.intentId],
    );
    expect(await f.read()).toMatchObject({
      kind: "unavailable",
      reason: "configuration_evidence_unavailable",
    });
    expect(f.get).not.toHaveBeenCalled();
  });
  it("does not accept desired open restrictions as staged closed evidence", async () => {
    const f = await stagedReadFixture();
    f.response.data[f.stored.rate_plan_id][f.stored.date].stop_sell = false;
    await expect(f.read()).rejects.toThrow("restriction_readback_mismatch");
  });
  it("rejects a reconciled upload before GET", async () => {
    const f = await stagedReadFixture();
    await pool.query(
      "UPDATE pms.channex_offer_ari_attempts SET state='reconciled',reconciliation_evidence='{\"test\":true}'::jsonb WHERE id=$1",
      [f.ariCorrelation.attemptId],
    );
    expect(await f.read()).toMatchObject({
      kind: "unavailable",
      reason: "ari_attempt_unavailable",
    });
    expect(f.get).not.toHaveBeenCalled();
  });
  async function taskReadFixture() {
    const f = await stagedReadFixture();
    const read = (get: (path: string, signal: AbortSignal) => Promise<unknown>) =>
      readCurrentChannexAriTaskFinishes(
        pool,
        f.input,
        f.selection,
        f.claim.attemptId,
        f.ariCorrelation.attemptId,
        get,
      );
    const task = (id = f.taskId) => ({
      data: {
        type: "task",
        id,
        attributes: {
          id,
          task: "Property.UpdateRestrictions",
          payload: { values: [f.stored] },
          success: true,
          errors: [],
          received_at: "2026-09-14T00:00:00.000001",
          executed_at: "2026-09-14T00:00:00.000002",
          finished_at: "2026-09-14T00:00:00.000003",
        },
      },
    });
    const retain = (response = f.ariResponse()) =>
      prepareChannexAriReceiptPersistence(pool, f.ariCorrelation, response).then((save) => save());
    return { ...f, readTasks: read, task, retain };
  }
  async function reconciliationFixture(serviceDate = initialAriDate) {
    const f = await stagedPriceFixture(serviceDate);
    const { property_id, rate_plan_id, date, rates: _rates, ...restrictions } = f.stored;
    const task = {
      data: {
        type: "task",
        id: f.taskId,
        attributes: {
          id: f.taskId,
          task: "Property.UpdateRestrictions",
          payload: { values: [f.stored] },
          success: true,
          errors: [],
          received_at: "2026-09-14T00:00:00.000001",
          executed_at: "2026-09-14T00:00:00.000002",
          finished_at: "2026-09-14T00:00:00.000003",
        },
      },
    };
    const get = vi.fn(async (path: string) => {
      if (path.includes("/tasks/")) return structuredClone(task);
      const fields = new URL(path, "https://staging.channex.io").searchParams.get(
        "filter[restrictions]",
      );
      if (fields?.includes("min_stay"))
        return { data: { [rate_plan_id]: { [date]: restrictions } } };
      return f.get(path);
    });
    const reconcile = (port: (path: string, signal: AbortSignal) => Promise<unknown> = get) =>
      reconcileCurrentChannexInitialAri(
        pool,
        f.input,
        f.selection,
        f.claim.attemptId,
        f.ariCorrelation.attemptId,
        port,
      );
    const retain = (response = f.ariResponse()) =>
      prepareChannexAriReceiptPersistence(pool, f.ariCorrelation, response).then((save) => save());
    const state = async () =>
      (
        await pool.query(
          "SELECT state,reconciliation_evidence FROM pms.channex_offer_ari_attempts WHERE id=$1",
          [f.ariCorrelation.attemptId],
        )
      ).rows[0];
    return { ...f, get, task, restrictions, reconcile, retain, state };
  }
  it("automatically selects the hotel-local first date and obtains only one fresh claim", async () => {
    const f = await initialAriFixture();
    await pool.query(
      "UPDATE hotel_catalog.property_locations SET timezone='Pacific/Kiritimati' WHERE property_id=$1",
      [f.scope.propertyId],
    );
    const expected = (
      await pool.query(
        "SELECT to_char(clock_timestamp() AT TIME ZONE 'Pacific/Kiritimati','YYYY-MM-DD') AS date",
      )
    ).rows[0].date;
    expect(
      (await prepareNextChannexInitialAriDispatch(pool, f.input, f.selection, f.claim.attemptId))
        .kind,
    ).toBe("prepared");
    expect(
      (
        await pool.query(
          "SELECT service_date::text AS date FROM pms.channex_offer_ari_attempts WHERE creation_attempt_id=$1",
          [f.claim.attemptId],
        )
      ).rows,
    ).toEqual([{ date: expected }]);
    expect(
      await prepareNextChannexInitialAriDispatch(pool, f.input, f.selection, f.claim.attemptId),
    ).toMatchObject({ reason: "ari_reconciliation_required" });
  });
  it("automatically advances beyond a verified completed local date", async () => {
    const today = (
      await pool.query("SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD') AS date")
    ).rows[0].date;
    const f = await reconciliationFixture(today);
    await f.retain();
    expect((await f.reconcile()).kind).toBe("ari_reconciled");
    expect(
      (await prepareNextChannexInitialAriDispatch(pool, f.input, f.selection, f.claim.attemptId))
        .kind,
    ).toBe("prepared");
    const expected = new Date(`${today}T00:00:00Z`);
    expected.setUTCDate(expected.getUTCDate() + 1);
    expect(
      (
        await pool.query(
          "SELECT service_date::text AS date FROM pms.channex_offer_ari_attempts WHERE creation_attempt_id=$1 AND state='unresolved'",
          [f.claim.attemptId],
        )
      ).rows,
    ).toEqual([{ date: expected.toISOString().slice(0, 10) }]);
  });
  // VAY-2108: today + 499 is the 2026-11-15 production case (sent before Channex's daily roll opened
  // that day, so its readback never matched); today + 500 is a legacy task beyond any window.
  it.each([499, 500])(
    "retires a completed task %i days ahead, beyond the initial horizon",
    async (ahead) => {
      const f = await initialAriFixture(),
        claimed = await f.claimAri(initialAriDate);
      if (claimed.kind !== "ari_claimed") throw new Error("claim required");
      const date = (await pool.query("SELECT (current_date+$1::int)::text AS date", [ahead]))
        .rows[0].date as string;
      const client = await pool.connect();
      try {
        await client.query("SET session_replication_role='replica'");
        await client.query(
          `UPDATE pms.channex_offer_ari_attempts
         SET service_date=$2::date,request_body=jsonb_set(
           request_body,'{values,0,date}',to_jsonb(to_char($2::date,'YYYY-MM-DD')))
         WHERE id=$1`,
          [claimed.attemptId, date],
        );
      } finally {
        await client.query("SET session_replication_role='origin'");
        client.release();
      }
      await seedCompletedInitialAri(f);
      await seedCurrentAvailability(f);
      const request = (
          await pool.query("SELECT request_body FROM pms.channex_offer_ari_attempts WHERE id=$1", [
            claimed.attemptId,
          ])
        ).rows[0].request_body,
        taskId = randomUUID(),
        correlation = {
          ...f.correlation,
          receiptId: randomUUID(),
          attemptId: claimed.attemptId,
          jobAttemptId: claimed.jobAttemptId,
          workerId: claimed.workerId,
        };
      await (
        await prepareChannexAriReceiptPersistence(
          pool,
          correlation,
          new Response(
            JSON.stringify({ data: [{ type: "task", id: taskId }], meta: { warnings: [] } }),
          ),
        )
      )();
      const get = vi.fn(async () => ({
        data: {
          type: "task",
          id: taskId,
          attributes: {
            id: taskId,
            task: "Property.UpdateRestrictions",
            payload: request,
            success: true,
            errors: [],
            received_at: "2026-09-14T00:00:00.000001",
            executed_at: "2026-09-14T00:00:00.000002",
            finished_at: "2026-09-14T00:00:00.000003",
          },
        },
      }));
      expect(
        await reconcileCurrentChannexInitialAri(
          pool,
          f.input,
          f.selection,
          f.claim.attemptId,
          claimed.attemptId,
          get,
        ),
      ).toMatchObject({ kind: "ari_retired", ariAttemptId: claimed.attemptId });
      expect(
        (
          await pool.query(
            `SELECT state,reconciliation_evidence->>'completionBasis' AS basis
       FROM pms.channex_offer_ari_attempts WHERE id=$1`,
            [claimed.attemptId],
          )
        ).rows[0],
      ).toEqual({
        state: "outside_horizon",
        basis: "finished_task_outside_initial_horizon",
      });
      expect(get).toHaveBeenCalledOnce();
      expect(
        await prepareNextChannexInitialAriDispatch(pool, f.input, f.selection, f.claim.attemptId),
      ).toEqual({ kind: "initial_dates_reconciled" });
      expect(await activatePublishedChannexOffers(pool, f.input)).toEqual({
        kind: "all_targets_active",
        count: 2,
      });
    },
  );
  it.each(["timezone", "configuration", "lease"])(
    "does not automatically claim a date with missing %s authority",
    async (mode) => {
      const f = await initialAriFixture();
      if (mode === "timezone")
        await pool.query("DELETE FROM hotel_catalog.property_locations WHERE property_id=$1", [
          f.scope.propertyId,
        ]);
      if (mode === "configuration")
        await pool.query(
          "UPDATE pms.channex_offer_target_intents SET result_evidence=result_evidence-'configuration' WHERE id=$1",
          [f.claim.intentId],
        );
      if (mode === "lease")
        await pool.query(
          "UPDATE platform.jobs SET locked_at=clock_timestamp()-interval '10 minutes' WHERE id=$1",
          [f.input.jobId],
        );
      expect(
        (await prepareNextChannexInitialAriDispatch(pool, f.input, f.selection, f.claim.attemptId))
          .kind,
      ).toBe("unavailable");
      expect(
        (
          await pool.query(
            "SELECT id FROM pms.channex_offer_ari_attempts WHERE creation_attempt_id=$1",
            [f.claim.attemptId],
          )
        ).rows,
      ).toEqual([]);
    },
  );
  // Pricing delivery needs the complete continuation bundle (VAY-1545). The worker cases
  // below cover closed ARI uploads only, so room availability is reported current.
  const currentRoomAvailability = {
    reconcileRoomAvailability: async () => ({
      kind: "pending_availability_reconciled" as const,
      count: 0,
    }),
    prepareRoomAvailability: async () => ({
      kind: "room_availability_current" as const,
      from: initialAriDate,
      through: initialAriDate,
      roomCount: 0,
      dayCount: 0,
    }),
  };
  async function completedDateFixture() {
    const f = await reconciliationFixture();
    await f.retain();
    expect((await f.reconcile()).kind).toBe("ari_reconciled");
    const prepare = (date = nextAriDate) =>
      prepareChannexInitialAriDispatch(pool, f.input, f.selection, f.claim.attemptId, date);
    const get = async (path: string) =>
      path.includes("properties/")
        ? {
            data: {
              type: "property",
              id: f.scope.propertyId,
              attributes: { settings: { min_stay_type: "both" } },
            },
          }
        : path.includes("room_types")
          ? providerRoom(f)
          : f.response().json();
    const post = vi.fn(
      async () =>
        new Response(
          JSON.stringify({ data: [{ type: "task", id: randomUUID() }], meta: { warnings: [] } }),
        ),
    );
    return { ...f, prepare, preflightGet: get, post };
  }
  it("sends a distinct closed date once after verified earlier completion", async () => {
    const f = await completedDateFixture();
    const next = await f.prepare();
    if (next.kind !== "prepared") throw new Error("Next date must prepare");
    expect(await next.dispatch({ get: f.preflightGet, post: f.post })).toMatchObject({
      kind: "retained",
    });
    expect(f.post).toHaveBeenCalledOnce();
    expect(await next.dispatch({ get: f.preflightGet, post: f.post })).toMatchObject({
      reason: "dispatch_already_used",
    });
    expect(await f.prepare()).toMatchObject({
      kind: "unavailable",
      reason: "ari_reconciliation_required",
    });
    expect(
      (
        await pool.query(
          "SELECT state,service_date::text AS date,request_body#>>'{values,0,stop_sell}' AS closed FROM pms.channex_offer_ari_attempts WHERE creation_attempt_id=$1 ORDER BY service_date",
          [f.claim.attemptId],
        )
      ).rows,
    ).toEqual([
      { state: "reconciled", date: initialAriDate, closed: "true" },
      { state: "unresolved", date: nextAriDate, closed: "true" },
    ]);
  });
  // VAY-2679: the hotel's date moves a day ahead while a batch of closed prices is out, after its
  // POST or before it. The hotel is moved instead of the clock: from 12:00 UTC on, Etc/UTC then
  // UTC+14 (tomorrow there); before, UTC-12 (yesterday there) then Etc/UTC.
  it.each(["after", "before"] as const)(
    "proves a batch's nights but its passed first night when midnight passes %s its POST",
    async (when) => {
      const f = await initialAriFixture();
      const [first, then] =
        new Date().getUTCHours() >= 12 ? ["Etc/UTC", "Etc/GMT-14"] : ["Etc/GMT+12", "Etc/UTC"];
      const moveTo = (zone: string) =>
        pool.query("UPDATE hotel_catalog.property_locations SET timezone=$2 WHERE property_id=$1", [
          f.scope.propertyId,
          zone,
        ]);
      const localDate = async () =>
        (
          await pool.query<{ date: string }>(
            `SELECT (clock_timestamp() AT TIME ZONE timezone)::date::text AS date
             FROM hotel_catalog.property_locations WHERE property_id=$1`,
            [f.scope.propertyId],
          )
        ).rows[0]!.date;
      await moveTo(first);
      const dayOne = await localDate();
      const prepared = await prepareNextChannexInitialAriBatchDispatch(
        pool,
        f.input,
        f.selection,
        f.claim.attemptId,
      );
      if (prepared.kind !== "prepared") throw new Error(`prepared required: ${prepared.kind}`);
      if (when === "before") await moveTo(then);
      const preflight = async (path: string) =>
        path.includes("properties/")
          ? {
              data: {
                type: "property",
                id: f.scope.propertyId,
                attributes: { settings: { min_stay_type: "both" } },
              },
            }
          : path.includes("room_types")
            ? providerRoom(f)
            : f.response().json();
      const taskId = randomUUID();
      let posted: { values: Record<string, unknown>[] } | undefined;
      const post = vi.fn(async (request: { body: unknown }) => {
        posted = structuredClone(request.body) as typeof posted;
        return new Response(
          JSON.stringify({ data: [{ type: "task", id: taskId }], meta: { warnings: [] } }),
        );
      });
      expect(await prepared.dispatch({ get: preflight, post })).toMatchObject({
        kind: "retained",
      });
      if (when === "after") await moveTo(then);
      const dayTwo = await localDate();
      expect(dayTwo > dayOne).toBe(true);
      // One request: the whole window as date ranges, starting with the night that will pass.
      expect(posted!.values[0]).toMatchObject({ date_from: dayOne, stop_sell: true });
      const ari = (
        await pool.query<{ id: string }>(
          "SELECT id FROM pms.channex_offer_ari_attempts WHERE creation_attempt_id=$1 AND state='unresolved'",
          [f.claim.attemptId],
        )
      ).rows[0]!.id;
      // Channex as it is after the batch: every night as sent.
      const metadata = (await f.response().json()) as {
        data: { attributes: { options: { id: string; is_primary: boolean; occupancy: number }[] } };
      };
      const primary = String(posted!.values[0]!.rate_plan_id);
      for (const option of metadata.data.attributes.options)
        option.id = option.is_primary ? primary : randomUUID();
      const shown = (id: string, from: string, through: string) => {
        const option = metadata.data.attributes.options.find((o) => o.id === id)!;
        const dates: Record<string, unknown> = {};
        for (const entry of posted!.values) {
          const { date_from, date_to, rates, property_id: _p, rate_plan_id: _r, ...rules } = entry;
          for (
            let night = new Date(`${String(date_from)}T00:00:00Z`);
            night.toISOString().slice(0, 10) <= String(date_to);
            night.setUTCDate(night.getUTCDate() + 1)
          ) {
            const date = night.toISOString().slice(0, 10);
            if (date < from || date > through) continue;
            const rate = (rates as { occupancy: number; rate: string }[]).find(
              (r) => r.occupancy === option.occupancy,
            )!.rate;
            dates[date] = { ...(option.is_primary ? rules : { stop_sell: true }), rate };
          }
        }
        return { data: { [id]: dates } };
      };
      const get = async (path: string) => {
        if (path.includes("/tasks/"))
          return {
            data: {
              type: "task",
              id: taskId,
              attributes: {
                id: taskId,
                task: "Property.UpdateRestrictions",
                payload: posted,
                success: true,
                errors: [],
                received_at: "2026-09-14T00:00:00.000001",
                executed_at: "2026-09-14T00:00:00.000002",
                finished_at: "2026-09-14T00:00:00.000003",
              },
            },
          };
        if (path.includes("/rate_plans/")) return structuredClone(metadata);
        const query = new URL(path, "https://staging.channex.io").searchParams;
        return shown(
          query.get("filter[rate_plan_id]")!,
          query.get("filter[date][gte]")!,
          query.get("filter[date][lte]")!,
        );
      };
      expect(
        await reconcileCurrentChannexInitialAri(
          pool,
          f.input,
          f.selection,
          f.claim.attemptId,
          ari,
          get,
        ),
      ).toMatchObject({ kind: "ari_reconciled" });
      expect(
        (
          await pool.query(
            "SELECT state,reconciliation_evidence AS e FROM pms.channex_offer_ari_attempts WHERE id=$1",
            [ari],
          )
        ).rows[0],
      ).toMatchObject({
        state: "reconciled",
        e: { schemaVersion: 2, passed: [dayOne], unconfirmed: [] },
      });
      // Nothing is left to send for this rate: the passed night is never sent again.
      expect(
        await prepareNextChannexInitialAriBatchDispatch(
          pool,
          f.input,
          f.selection,
          f.claim.attemptId,
        ),
      ).toEqual({ kind: "initial_dates_reconciled" });
    },
  );
  it("does not claim or resend the already reconciled date", async () => {
    const f = await completedDateFixture();
    expect(await f.prepare(initialAriDate)).toMatchObject({
      kind: "unavailable",
      reason: "ari_date_already_reconciled",
    });
    expect(await f.claimAri(initialAriDate)).toMatchObject({
      kind: "unavailable",
      reason: "ari_date_already_reconciled",
    });
    expect(
      (
        await pool.query(
          "SELECT count(*)::int AS count FROM pms.channex_offer_ari_attempts WHERE creation_attempt_id=$1",
          [f.claim.attemptId],
        )
      ).rows[0].count,
    ).toBe(1);
    expect(f.post).not.toHaveBeenCalled();
  });
  it("does not use a storage-only release to authorize the next date", async () => {
    const f = await reconciliationFixture();
    await f.retain();
    await pool.query(
      "UPDATE pms.channex_offer_ari_attempts SET state='reconciled',reconciliation_evidence='{\"manual\":true}'::jsonb WHERE id=$1",
      [f.ariCorrelation.attemptId],
    );
    expect(await f.claimAri(nextAriDate)).toMatchObject({
      kind: "unavailable",
      reason: "ari_reconciliation_required",
    });
  });
  it.each(["before_claim", "before_dispatch", "during_preflight"])(
    "holds the next date after a late old receipt %s",
    async (when) => {
      const f = await completedDateFixture();
      const late = () =>
        insertLateAriTransportReceipt({ ...f.ariCorrelation, receiptId: randomUUID() });
      if (when === "before_claim") {
        await late();
        expect(await f.prepare()).toMatchObject({ reason: "ari_reconciliation_required" });
        return;
      }
      const next = await f.prepare();
      if (next.kind !== "prepared") throw new Error("Next date must prepare");
      if (when === "before_dispatch") await late();
      let added = false;
      expect(
        await next.dispatch({
          get: async (path) => {
            if (when === "during_preflight" && !added) {
              added = true;
              await late();
            }
            return f.preflightGet(path);
          },
          post: f.post,
        }),
      ).toMatchObject({ reason: "ari_reconciliation_required" });
      expect(f.post).not.toHaveBeenCalled();
    },
  );
  it("allows only one next-date claim after completion", async () => {
    const f = await completedDateFixture();
    const results = await Promise.allSettled([f.prepare(), f.prepare()]);
    expect(
      results.filter((r) => r.status === "fulfilled" && r.value.kind === "prepared"),
    ).toHaveLength(1);
    expect(
      (
        await pool.query(
          "SELECT count(*)::int AS count FROM pms.channex_offer_ari_attempts WHERE creation_attempt_id=$1 AND state='unresolved'",
          [f.claim.attemptId],
        )
      ).rows[0].count,
    ).toBe(1);
  });
  it("activates when a room's availability recheck takes longer than 5 s (VAY-2108)", async () => {
    const f = await initialAriFixture();
    await seedCurrentAvailability(f);
    await seedCompletedInitialAri(f);
    // The first recheck takes 6 s, about what a room's scan can take at Tiga's size. A one-time
    // filter, so it sleeps even when every night is covered.
    let slowScans = 0;
    const slowFirstScan = (text: unknown) => {
      if (typeof text !== "string" || !text.includes("FROM uncovered ORDER BY") || slowScans)
        return text;
      slowScans += 1;
      return text.replace(
        "FROM uncovered ORDER BY",
        "FROM uncovered WHERE (SELECT count(*) FROM pg_sleep(6))=1 ORDER BY",
      );
    };
    const bound = <T extends object>(target: T, key: string | symbol) => {
      const value = Reflect.get(target, key, target) as unknown;
      return typeof value === "function" ? value.bind(target) : value;
    };
    const slowPool = new Proxy(pool, {
      get: (target, key) =>
        key !== "connect"
          ? bound(target, key)
          : async () => {
              const client = await target.connect();
              return new Proxy(client, {
                get: (inner, name) =>
                  name !== "query"
                    ? bound(inner, name)
                    : (text: unknown, values?: unknown) =>
                        inner.query(slowFirstScan(text) as string, values as unknown[]),
              });
            },
    });
    const started = performance.now();
    // Before: the 5 s budget of the activation transaction cancelled the recheck.
    expect(await activatePublishedChannexOffers(slowPool, f.input)).toEqual({
      kind: "all_targets_active",
      count: 2,
    });
    expect(slowScans).toBe(1);
    expect(performance.now() - started).toBeGreaterThanOrEqual(6_000);
  }, 30_000);
  it("activates exactly once after complete ARI and current room availability", async () => {
    const f = await initialAriFixture();
    await seedCurrentAvailability(f);
    await seedCompletedInitialAri(f);
    const first = await activatePublishedChannexOffers(pool, f.input);
    expect(first).toEqual({ kind: "all_targets_active", count: 2 });
    expect(await activatePublishedChannexOffers(pool, f.input)).toEqual(first);
    const target = (
      await pool.query(
        `SELECT t.active_version,i.status,
           (SELECT count(*)::int FROM pms.channex_offer_target_versions v
             WHERE v.target_id=t.id) AS versions,
           v.readback_evidence#>>'{initialAri,from}' AS "ariFrom",
           v.readback_evidence#>>'{initialAri,through}' AS "ariThrough"
         FROM pms.channex_offer_targets t
         JOIN pms.channex_offer_target_intents i ON i.target_id=t.id
         JOIN pms.channex_offer_target_versions v
           ON v.target_id=t.id AND v.version=t.active_version
         WHERE t.id=$1`,
        [f.claim.targetId],
      )
    ).rows[0];
    const through = new Date(`${target.ariFrom}T00:00:00.000Z`);
    through.setUTCDate(through.getUTCDate() + DEFAULT_FULL_ARI_DAYS_AHEAD);
    expect(target).toEqual({
      active_version: "1",
      status: "sealed",
      versions: 1,
      ariFrom: new Date().toISOString().slice(0, 10),
      ariThrough: through.toISOString().slice(0, 10),
    });
  });
  it("does not report activation complete while a mapped published offer has no target", async () => {
    const f = await creationFixture();
    expect(await activatePublishedChannexOffers(pool, f.input)).toEqual({
      kind: "unavailable",
      reason: "target_activation_pending",
    });
  });
  it("recognizes the saved operation after activation commits but before job completion", async () => {
    const f = await initialAriFixture("10000", true);
    await seedCurrentAvailability(f);
    await seedCompletedInitialAri(f);
    expect(await activatePublishedChannexOffers(pool, f.input)).toMatchObject({
      kind: "all_targets_active",
    });
    const job = {
      ...f.input,
      propertyId: f.scope.propertyId,
      correlationId: null,
      maxAttempts: 3,
      input: {
        commandId: randomUUID(),
        idempotencyKey: randomUUID(),
        operationType: "provision" as const,
        publishedOffer: {
          roomTypeId: f.selection.roomTypeId,
          offerId: f.selection.offerId,
          publicationRevision: 1,
          primaryOccupancy: 1,
        },
      },
    };
    const create = vi.fn();
    expect(
      await bootstrapPublishedChannexOffer(pool, job, f.input.workerId, {
        get: vi.fn(),
        create,
      }),
    ).toEqual({ kind: "ready" });
    expect(create).not.toHaveBeenCalled();
    const repeatId = randomUUID();
    await pool.query(
      `INSERT INTO platform.jobs(id,job_key,queue_name,job_type,status,attempts_count,locked_by,locked_at,
         tenant_scope,property_id,resource_product,resource_type,resource_id,payload)
       VALUES($1::uuid,$1::text,'pms.channex.management','channex.provision','running',1,
         'reader-test',clock_timestamp(),'property',$2::uuid,'pms','channex_connection',$2::text,
         $3::jsonb)`,
      [repeatId, f.scope.propertyId, JSON.stringify(job.input)],
    );
    await pool.query(
      "INSERT INTO platform.job_attempts(job_id,attempt_number,worker_id) VALUES($1,1,'reader-test')",
      [repeatId],
    );
    const repeat = { ...job, jobId: repeatId };
    expect(
      await bootstrapPublishedChannexOffer(pool, repeat, f.input.workerId, {
        get: vi.fn(),
        create,
      }),
    ).toEqual({ kind: "ready" });
    expect(
      await bootstrapPublishedChannexOffer(
        pool,
        {
          ...repeat,
          input: {
            ...repeat.input,
            publishedOffer: { ...repeat.input.publishedOffer, primaryOccupancy: 2 },
          },
        },
        f.input.workerId,
        { get: vi.fn(), create },
      ),
    ).toEqual({
      kind: "unavailable",
      reason: "active_offer_configuration_changed",
    });
    expect(
      (
        await prepareChannexOfferDispatch(
          pool,
          {
            jobId: repeatId,
            attemptNumber: 1,
            workerId: f.input.workerId,
          },
          { ...f.selection, operationKey: repeatId },
        )
      ).kind,
    ).toBe("unavailable");
    expect(create).not.toHaveBeenCalled();
  });
  it.each(["availability", "binding"])(
    "keeps the target pending when current %s evidence changes",
    async (changed) => {
      const f = await initialAriFixture();
      await seedCurrentAvailability(f);
      await seedCompletedInitialAri(f);
      if (changed === "availability")
        await pool.query(
          `UPDATE pms.inventory_days SET assigned_count=1,available_count=1,
             booking_source_revision=booking_source_revision+1,
             inventory_revision=inventory_revision+1
           WHERE property_id=$1 AND room_type_id=$2`,
          [f.scope.propertyId, f.selection.roomTypeId],
        );
      else
        await pool.query(
          "UPDATE pms.channel_connections SET binding_generation=gen_random_uuid() WHERE property_id=$1",
          [f.scope.propertyId],
        );
      expect(await activatePublishedChannexOffers(pool, f.input)).toMatchObject({
        kind: "unavailable",
      });
      expect(
        (
          await pool.query(
            `SELECT t.active_version,i.status FROM pms.channex_offer_targets t
             JOIN pms.channex_offer_target_intents i ON i.target_id=t.id WHERE t.id=$1`,
            [f.claim.targetId],
          )
        ).rows[0],
      ).toEqual({ active_version: null, status: "pending" });
    },
  );
  it("does not duplicate a version when activation races", async () => {
    const f = await initialAriFixture();
    await seedCurrentAvailability(f);
    await seedCompletedInitialAri(f);
    const raced = await Promise.allSettled([
      activatePublishedChannexOffers(pool, f.input),
      activatePublishedChannexOffers(pool, f.input),
    ]);
    expect(
      raced.some(
        (result) => result.status === "fulfilled" && result.value.kind === "all_targets_active",
      ),
    ).toBe(true);
    expect(await activatePublishedChannexOffers(pool, f.input)).toEqual({
      kind: "all_targets_active",
      count: 2,
    });
    expect(
      (
        await pool.query(
          "SELECT count(*)::int AS count FROM pms.channex_offer_target_versions WHERE target_id=$1",
          [f.claim.targetId],
        )
      ).rows[0].count,
    ).toBe(1);
  });
  // VAY-2108 D5: publication 2 over an active offer, declared through the real charges writer.
  async function publishRevisionTwo(
    f: Pick<
      Awaited<ReturnType<typeof creationFixture>>,
      "scope" | "snapshot" | "sources" | "terms" | "context"
    >,
    change: (room: (typeof f.snapshot.rooms)[number]) => (typeof f.snapshot.rooms)[number] = (
      room,
    ) => room,
    /** The revision to publish (VAY-2698: a third one switches an offer on again). */
    revision = 2,
  ) {
    const propertyId = f.scope.propertyId,
      draftId = randomUUID();
    const rooms = f.snapshot.rooms.map((room) => change({ ...structuredClone(room), revision }));
    // Finance evidence covers the pricing revision, so publication 2 has its own.
    const reader = await pool.connect();
    let finance;
    try {
      await reader.query("BEGIN");
      finance = await lockFinanceReplacementPricingReadiness(reader, {
        propertyId,
        currency: f.snapshot.currency,
        pricingRevision: revision,
        terms: f.terms,
      });
    } finally {
      await reader.query("ROLLBACK");
      reader.release();
    }
    if (finance.kind !== "ready")
      throw new Error(`publication ${revision} requires Finance evidence`);
    const proposal = {
      ...f.snapshot,
      rooms,
      ownerReferences: { ...f.snapshot.ownerReferences, finance: finance.evidenceId },
    };
    await pool.query(
      `INSERT INTO pms.pricing_v2_drafts(property_id,draft_id,draft_revision,base_revision,source_revisions,snapshot,actor_user_id)
      VALUES($1,$2,1,$6,$3,$4,$5)`,
      [propertyId, draftId, f.sources, proposal, f.scope.actorUserId, revision - 1],
    );
    const charges = await createReplacementChargeDeclarationStore(pool).confirm(
      f.context,
      f.scope,
      {
        draftId,
        expectedDraftRevision: 1,
        claimedFingerprint: replacementChargeFingerprint(propertyId, proposal, f.sources)!,
        declaration: "all_mandatory_charges_included",
        requestId: randomUUID(),
      },
    );
    const c = await pool.connect();
    try {
      await c.query("BEGIN");
      await c.query(
        `INSERT INTO pms.pricing_v2_revisions(property_id,revision,currency,source_revisions,owner_references,request_id,request_hash,actor_user_id,room_count)
          VALUES($1,$9,$2,$3,$4,$5,$6,$7,$8)`,
        [
          propertyId,
          proposal.currency,
          f.sources,
          { ...proposal.ownerReferences, charges: charges.id },
          randomUUID(),
          "b".repeat(64),
          f.scope.actorUserId,
          rooms.length,
          revision,
        ],
      );
      for (const room of rooms)
        await c.query(
          "INSERT INTO pms.pricing_v2_rooms(property_id,revision,room_type_id,currency,configuration) VALUES($1,$5,$2,$3,$4)",
          [propertyId, room.roomTypeId, room.currency, room, revision],
        );
      await c.query("UPDATE pms.pricing_v2_heads SET revision=$2 WHERE property_id=$1", [
        propertyId,
        revision,
      ]);
      await c.query("COMMIT");
    } finally {
      await c.query("ROLLBACK");
      c.release();
    }
  }
  async function activeTargetState(f: Awaited<ReturnType<typeof initialAriFixture>>) {
    return (
      await pool.query(
        `SELECT t.active_version,(SELECT count(*)::int FROM pms.channex_offer_target_versions v
           WHERE v.target_id=t.id) AS versions
         FROM pms.channex_offer_targets t WHERE t.id=$1`,
        [f.claim.targetId],
      )
    ).rows[0];
  }
  it("keeps an active offer current across a publication with the same provider configuration", async () => {
    const f = await initialAriFixture();
    await seedCurrentAvailability(f);
    await seedCompletedInitialAri(f);
    expect(await activatePublishedChannexOffers(pool, f.input)).toEqual({
      kind: "all_targets_active",
      count: 2,
    });
    const before = await activeTargetState(f);
    await publishRevisionTwo(f, (room) => ({
      ...room,
      offers: room.offers.map((offer) =>
        offer.price.kind === "independent"
          ? {
              ...offer,
              price: {
                ...offer.price,
                calendar: { ...offer.price.calendar, base: { mode: "flat", amountMinor: "12500" } },
              },
            }
          : offer,
      ),
    }));
    expect(await activatePublishedChannexOffers(pool, f.input)).toEqual({
      kind: "all_targets_active",
      count: 2,
    });
    expect(await activeTargetState(f)).toEqual(before);
    const create = vi.fn();
    const job = {
      ...f.input,
      propertyId: f.scope.propertyId,
      correlationId: null,
      maxAttempts: 3,
      input: {
        commandId: randomUUID(),
        idempotencyKey: randomUUID(),
        operationType: "provision" as const,
        publishedOffer: {
          roomTypeId: f.selection.roomTypeId,
          offerId: f.selection.offerId,
          publicationRevision: 2,
          primaryOccupancy: 1,
        },
      },
    };
    expect(
      await bootstrapPublishedChannexOffer(pool, job, f.input.workerId, { get: vi.fn(), create }),
    ).toEqual({ kind: "ready" });
    expect(create).not.toHaveBeenCalled();
  });
  it("keeps a live offer whose provider configuration changed on its rate, settled, with no new version", async () => {
    const f = await initialAriFixture();
    await seedCurrentAvailability(f);
    await seedCompletedInitialAri(f);
    await activatePublishedChannexOffers(pool, f.input);
    const before = await activeTargetState(f);
    await publishRevisionTwo(f, (room) => ({
      ...room,
      offers: room.offers.map((offer) => ({
        ...offer,
        meal: { kind: "breakfast", charge: { kind: "room", amountMinor: "0" } },
      })),
    }));
    // VAY-2694: the delivery step closes it (changed meals); activation doesn't hold the hotel's other rates.
    expect(await activatePublishedChannexOffers(pool, f.input)).toEqual({
      kind: "all_targets_active",
      count: 2,
    });
    expect(await activeTargetState(f)).toEqual(before);
  });
  const priceOnlyChange = (
    room: Parameters<NonNullable<Parameters<typeof publishRevisionTwo>[1]>>[0],
  ) => ({
    ...room,
    offers: room.offers.map((offer) =>
      offer.price.kind === "independent"
        ? {
            ...offer,
            price: {
              ...offer.price,
              calendar: {
                ...offer.price.calendar,
                base: { mode: "flat" as const, amountMinor: "12500" },
              },
            },
          }
        : offer,
    ),
  });
  async function offerIntentState(f: Awaited<ReturnType<typeof initialAriFixture>>) {
    return (
      await pool.query<{
        offerId: string;
        status: string;
        revision: number;
        active: string | null;
      }>(
        `SELECT t.offer_id AS "offerId",i.status,(i.proposal->>'publicationRevision')::int AS revision,
           t.active_version AS active
         FROM pms.channex_offer_targets t JOIN pms.channex_offer_target_intents i ON i.target_id=t.id
         WHERE t.property_id=$1 ORDER BY t.offer_id,i.version`,
        [f.scope.propertyId],
      )
    ).rows;
  }
  it("activates an uploaded, never-active offer after a price-only publication without a new Channex rate (VAY-2108)", async () => {
    const f = await initialAriFixture();
    await seedCurrentAvailability(f);
    await seedCompletedInitialAri(f);
    await publishRevisionTwo(f, priceOnlyChange);
    const get = vi.fn(async () => {
      throw new Error("no provider read expected");
    });
    const create = vi.fn(async () => {
      throw new Error("no new Channex rate expected");
    });
    expect(await advancePublishedChannexOfferCreates(pool, f.input, { get, create })).toEqual({
      kind: "offer_creates_current",
    });
    expect(create).not.toHaveBeenCalled();
    expect(await activatePublishedChannexOffers(pool, f.input)).toEqual({
      kind: "all_targets_active",
      count: 2,
    });
    expect(await offerIntentState(f)).toEqual([
      { offerId: "flex", status: "sealed", revision: 1, active: expect.any(String) },
      { offerId: "other", status: "sealed", revision: 1, active: expect.any(String) },
    ]);
  });
  /** VAY-2694: what the live rate in Channex is set to, as its active version stores it. Versions are
   * immutable, so this goes around the guard, as a rate set up differently would be. */
  async function setLiveRate(
    targetId: string,
    change: (rate: Record<string, unknown>) => unknown,
    mainGuests?: number,
  ) {
    const c = await pool.connect();
    try {
      await c.query("BEGIN");
      await c.query("SET LOCAL session_replication_role=replica");
      const { configuration } = (
        await c.query<{ configuration: Record<string, unknown> }>(
          `SELECT v.configuration FROM pms.channex_offer_targets t
           JOIN pms.channex_offer_target_versions v ON v.target_id=t.id AND v.version=t.active_version
           WHERE t.id=$1`,
          [targetId],
        )
      ).rows[0]!;
      await c.query(
        `UPDATE pms.channex_offer_target_versions v SET configuration=$2
         FROM pms.channex_offer_targets t
         WHERE t.id=$1 AND v.target_id=t.id AND v.version=t.active_version`,
        [targetId, change(configuration)],
      );
      if (mainGuests)
        await c.query(
          `UPDATE pms.channex_offer_target_intents i
           SET proposal=jsonb_set(i.proposal,'{primaryOccupancy}',to_jsonb($2::int))
           FROM pms.channex_offer_targets t
           JOIN pms.channex_offer_target_versions v ON v.target_id=t.id AND v.version=t.active_version
           WHERE t.id=$1 AND i.id=v.intent_id`,
          [targetId, mainGuests],
        );
      await c.query("COMMIT");
    } finally {
      c.release();
    }
  }
  const options = (occupancies: number[]) =>
    occupancies.map((occupancy) => ({ occupancy, is_primary: occupancy === 1 }));
  /** The published offer changed (meals), or the live rate differs from it in what Channex can't change. */
  const liveOfferChanges = {
    meals: null,
    "more guests": (rate: Record<string, unknown>) => ({ ...rate, options: options([1]) }),
    "fewer guests": (rate: Record<string, unknown>) => ({ ...rate, options: options([1, 2, 3]) }),
    currency: (rate: Record<string, unknown>) => ({ ...rate, currency: "USD" }),
  } as const;
  const breakfast = (
    room: Parameters<NonNullable<Parameters<typeof publishRevisionTwo>[1]>>[0],
  ) => ({
    ...room,
    offers: room.offers.map((offer) => ({
      ...offer,
      meal: { kind: "breakfast" as const, charge: { kind: "room" as const, amountMinor: "0" } },
    })),
  });
  it.each(Object.keys(liveOfferChanges) as (keyof typeof liveOfferChanges)[])(
    "never creates a new Channex rate for a live offer whose %s changed (VAY-2694)",
    async (kind) => {
      const f = await initialAriFixture();
      await seedCurrentAvailability(f);
      await seedCompletedInitialAri(f);
      expect(await activatePublishedChannexOffers(pool, f.input)).toMatchObject({
        kind: "all_targets_active",
      });
      const before = await activeTargetState(f);
      // A newer price list too: the old create step went on to a new rate whenever the revision moved.
      const change = liveOfferChanges[kind];
      await publishRevisionTwo(f, change ? priceOnlyChange : breakfast);
      if (change) await setLiveRate(f.claim.targetId, change);
      const room = providerRoom(f);
      const get = vi.fn(async () => ({
        ...room,
        data: { ...room.data, attributes: { ...room.data.attributes, default_occupancy: 1 } },
      }));
      const create = vi.fn(async () => {
        throw new Error("no new Channex rate expected");
      });
      expect(await advancePublishedChannexOfferCreates(pool, f.input, { get, create })).toEqual({
        kind: "offer_creates_current",
      });
      expect(get).not.toHaveBeenCalled();
      expect(create).not.toHaveBeenCalled();
      expect(await offerIntentState(f)).toEqual([
        { offerId: "flex", status: "sealed", revision: 1, active: "1" },
        { offerId: "other", status: "sealed", revision: 1, active: "1" },
      ]);
      expect(await activeTargetState(f)).toEqual(before);
      // Settled as it is: the delivery step handles the change, and the hotel's other rates still open.
      expect(await activatePublishedChannexOffers(pool, f.input)).toEqual({
        kind: "all_targets_active",
        count: 2,
      });
      expect(await activeTargetState(f)).toEqual(before);
    },
  );
  /** VAY-2699: the rates' pending intents and their closed uploads, by offer. */
  async function retireState(f: Pick<Awaited<ReturnType<typeof initialAriFixture>>, "scope">) {
    return (
      await pool.query<{ offerId: string; status: string; uploads: string[] }>(
        `SELECT t.offer_id AS "offerId",i.status,
           COALESCE(array_agg(a.state ORDER BY a.service_date) FILTER (WHERE a.id IS NOT NULL),'{}') AS uploads
         FROM pms.channex_offer_targets t JOIN pms.channex_offer_target_intents i ON i.target_id=t.id
         LEFT JOIN pms.channex_offer_ari_attempts a ON a.intent_id=i.id
         WHERE t.property_id=$1 GROUP BY t.offer_id,i.id,i.status ORDER BY t.offer_id,i.status`,
        [f.scope.propertyId],
      )
    ).rows;
  }
  it("retires an uploaded, never-active offer whose settings changed, and makes its new rate (VAY-2699)", async () => {
    const f = await initialAriFixture();
    await seedCurrentAvailability(f);
    await seedCompletedInitialAri(f);
    await publishRevisionTwo(f, breakfast);
    const room = providerRoom(f);
    Object.assign(room.data.attributes, { default_occupancy: 1 });
    let created: unknown;
    const create = vi.fn(async (request: { body: unknown }) => {
      created = createdResponse(request.body);
      return new Response(JSON.stringify(created), { status: 201 });
    });
    const get = vi.fn(async (path: string) =>
      path.startsWith("/api/v1/room_types/") ? room : created,
    );
    // Before VAY-2699: stale_ari_requires_reconciliation, and every later sync stopped there.
    expect((await advancePublishedChannexOfferCreates(pool, f.input, { get, create })).kind).toBe(
      "retained",
    );
    expect(create).toHaveBeenCalledOnce();
    expect(
      (create.mock.calls[0]![0] as { body: { rate_plan: { meal_type: string } } }).body.rate_plan
        .meal_type,
    ).toBe("breakfast");
    // The old rates are retired as they were: closed in Channex, never opened.
    const state = await retireState(f);
    expect(state.filter((row) => row.status === "failed").map((row) => row.offerId)).toEqual([
      "flex",
      "other",
    ]);
    expect(
      state.filter((row) => row.status === "failed").flatMap((row) => row.uploads),
    ).not.toContain("unresolved");
  });
  it("waits for an unsettled first upload, then retires a removed offer's rate; nothing else stops (VAY-2699)", async () => {
    const f = await reconciliationFixture();
    // Staff remove the rate while its first closed night is under way.
    const removed = (row: { roomTypeId: string; offerId?: string; id?: string }) =>
      row.roomTypeId === f.selection.roomTypeId && (row.offerId ?? row.id) === f.selection.offerId;
    await publishRevisionTwo(
      { ...f, terms: f.terms.filter((terms) => !removed(terms)) },
      (room) => ({
        ...room,
        offers: room.offers.filter(
          (offer) => !removed({ roomTypeId: room.roomTypeId, id: offer.id }),
        ),
      }),
    );
    const room = providerRoom(f);
    Object.assign(room.data.attributes, { default_occupancy: 1 });
    let created: unknown;
    const create = vi.fn(async (request: { body: unknown }) => {
      created = createdResponse(request.body);
      return new Response(JSON.stringify(created), { status: 201 });
    });
    const get = vi.fn(async (path: string) =>
      path.startsWith("/api/v1/room_types/") ? room : created,
    );
    // The sending attempt still holds its lease: a short wait the job retries, never a stop.
    const held = await advancePublishedChannexOfferCreates(pool, f.input, { get, create });
    expect(held).toEqual({
      kind: "unavailable",
      reason: "ari_send_settling",
      retryAfterMs: expect.any(Number),
    });
    expect((await f.state()).state).toBe("unresolved");
    expect(create).not.toHaveBeenCalled();
    // The next attempt, once that send has settled: released and retired, and the hotel's other
    // new rate is made as usual.
    const lease = await nextJobAttempt(f.input);
    expect((await advancePublishedChannexOfferCreates(pool, lease, { get, create })).kind).toBe(
      "retained",
    );
    expect(create).toHaveBeenCalledOnce();
    expect((await f.state()).state).toBe("released");
    expect((await retireState(f)).find((row) => row.offerId === f.selection.offerId)?.status).toBe(
      "failed",
    );
    // The steps after it don't stop on the removed rate either.
    expect(await reconcilePendingChannexUploads(pool, lease, f.get)).toEqual({
      kind: "pending_uploads_reconciled",
      count: 0,
    });
  });
  it("keeps an active offer's Channex rate across a price-only publication on the next full sync (VAY-2108)", async () => {
    const f = await initialAriFixture();
    await seedCurrentAvailability(f);
    await seedCompletedInitialAri(f);
    expect(await activatePublishedChannexOffers(pool, f.input)).toMatchObject({
      kind: "all_targets_active",
    });
    const before = await offerIntentState(f);
    await publishRevisionTwo(f, priceOnlyChange);
    const room = providerRoom(f);
    Object.assign(room.data.attributes, { default_occupancy: 1 });
    const get = vi.fn(async () => room);
    const create = vi.fn(async () => {
      throw new Error("no new Channex rate expected");
    });
    expect(await advancePublishedChannexOfferCreates(pool, f.input, { get, create })).toEqual({
      kind: "offer_creates_current",
    });
    expect(get).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
    expect(await offerIntentState(f)).toEqual(before);
  });
  it("never keeps a stale replacement with initial ARI over an active target (VAY-2108)", async () => {
    const f = await initialAriFixture();
    await seedCurrentAvailability(f);
    await seedCompletedInitialAri(f);
    expect(await activatePublishedChannexOffers(pool, f.input)).toMatchObject({
      kind: "all_targets_active",
    });
    const replacement = await reservePublishedChannexOfferTarget(pool, f.input, {
      ...f.selection,
      operationKey: "replacement-uploaded",
    });
    if (replacement.kind !== "reserved") throw new Error("replacement reservation required");
    // A replacement whose rate already holds initial ARI (the shape main's create step could
    // leave behind after a price-only publication); only the intent link matters here.
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL session_replication_role='replica'");
      await client.query(
        `INSERT INTO pms.channex_offer_ari_attempts
          (id,creation_attempt_id,target_id,intent_id,version,binding_generation,
           external_property_id,external_room_type_id,external_rate_plan_id,job_attempt_id,
           worker_id,service_date,request_body,state,reconciliation_evidence)
         SELECT gen_random_uuid(),a.creation_attempt_id,a.target_id,$2,$3,a.binding_generation,
           a.external_property_id,a.external_room_type_id,a.external_rate_plan_id,a.job_attempt_id,
           a.worker_id,a.service_date+1000,a.request_body,a.state,a.reconciliation_evidence
         FROM pms.channex_offer_ari_attempts a WHERE a.target_id=$1 ORDER BY a.service_date LIMIT 1`,
        [replacement.targetId, replacement.intentId, replacement.version],
      );
      await client.query("COMMIT");
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
    const before = await activeTargetState(f);
    await publishRevisionTwo(f, priceOnlyChange);
    const get = vi.fn(async () => {
      throw new Error("no provider read expected");
    });
    const create = vi.fn(async () => {
      throw new Error("no new Channex rate expected");
    });
    expect(await advancePublishedChannexOfferCreates(pool, f.input, { get, create })).toEqual({
      kind: "unavailable",
      reason: "stale_ari_requires_reconciliation",
    });
    expect(create).not.toHaveBeenCalled();
    expect(await activeTargetState(f)).toEqual(before);
  });
  it("does not accept an incomplete replacement over the active version", async () => {
    const f = await initialAriFixture();
    await seedCurrentAvailability(f);
    await seedCompletedInitialAri(f);
    expect(await activatePublishedChannexOffers(pool, f.input)).toMatchObject({
      kind: "all_targets_active",
    });
    const replacement = { ...f.selection, operationKey: "replacement-pending" };
    expect(await reservePublishedChannexOfferTarget(pool, f.input, replacement)).toMatchObject({
      kind: "reserved",
      version: "2",
    });
    expect(await activatePublishedChannexOffers(pool, f.input)).toEqual({
      kind: "unavailable",
      reason: "target_activation_pending",
    });
    expect(
      (
        await pool.query("SELECT active_version FROM pms.channex_offer_targets WHERE id=$1", [
          f.claim.targetId,
        ])
      ).rows[0].active_version,
    ).toBe("1");
  });
  it("activates a fully verified replacement and preserves both versions", async () => {
    const f = await initialAriFixture();
    await seedCurrentAvailability(f);
    await seedCompletedInitialAri(f);
    await activatePublishedChannexOffers(pool, f.input);
    const selection = { ...f.selection, operationKey: "replacement-complete" };
    const claim = await claimPublishedChannexOfferCreate(pool, f.input, selection);
    if (claim.kind !== "claimed") throw new Error("replacement claim required");
    const created = createdResponse(claim.request.body),
      correlation = {
        ...f.correlation,
        receiptId: randomUUID(),
        attemptId: claim.attemptId,
        jobAttemptId: claim.jobAttemptId,
        workerId: claim.workerId,
      };
    await (
      await prepareChannexReceiptPersistence(
        pool,
        correlation,
        Response.json(created, { status: 201 }),
      )
    )();
    expect(await recordRetained(pool, f.input, selection, claim.attemptId)).toMatchObject({
      kind: "identified",
    });
    expect(
      await retainChannexOfferConfiguration(pool, f.input, selection, claim.attemptId, async () =>
        Response.json(created).json(),
      ),
    ).toMatchObject({ kind: "configuration_retained" });
    await seedCompletedInitialAri({ ...f, selection, claim });
    expect(await activatePublishedChannexOffers(pool, f.input)).toEqual({
      kind: "all_targets_active",
      count: 2,
    });
    expect(
      (
        await pool.query(
          `SELECT active_version,
             (SELECT count(*)::int FROM pms.channex_offer_target_versions version
               WHERE version.target_id=target.id) AS versions
           FROM pms.channex_offer_targets target WHERE id=$1`,
          [f.claim.targetId],
        )
      ).rows[0],
    ).toEqual({ active_version: "2", versions: 2 });
  });
  it("does not accept an active version after its binding changes", async () => {
    const f = await initialAriFixture();
    await seedCurrentAvailability(f);
    await seedCompletedInitialAri(f);
    await activatePublishedChannexOffers(pool, f.input);
    await pool.query(
      "UPDATE pms.channel_connections SET binding_generation=gen_random_uuid() WHERE property_id=$1",
      [f.scope.propertyId],
    );
    expect(await activatePublishedChannexOffers(pool, f.input)).toEqual({
      kind: "unavailable",
      reason: "active_offer_binding_changed",
    });
  });
  it("does not accept an active version after its room mapping changes", async () => {
    const f = await initialAriFixture();
    await seedCurrentAvailability(f);
    await seedCompletedInitialAri(f);
    expect(await activatePublishedChannexOffers(pool, f.input)).toMatchObject({
      kind: "all_targets_active",
    });
    await pool.query(
      "UPDATE pms.channel_room_type_mappings SET external_room_type_id=$2 WHERE property_id=$1 AND room_type_id=$3",
      [f.scope.propertyId, randomUUID(), f.selection.roomTypeId],
    );
    expect(await activatePublishedChannexOffers(pool, f.input)).toEqual({
      kind: "unavailable",
      reason: "active_offer_binding_changed",
    });
  });
  it("worker reconciles today, sends tomorrow closed once, and continues without sync success", async () => {
    const today = new Date().toISOString().slice(0, 10);
    const f = await reconciliationFixture(today),
      foreign = await initialAriFixture();
    await f.retain();
    const posts: { values: { date: string; stop_sell: boolean }[] }[] = [];
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      expect(init?.redirect).toBe("error");
      expect(init?.headers).toMatchObject({ "user-api-key": "synthetic" });
      const path = new URL(String(url)).pathname + new URL(String(url)).search;
      if (init?.method === "POST") {
        expect(path).toBe("/api/v1/restrictions");
        posts.push(JSON.parse(String(init.body)));
        return new Response(
          JSON.stringify({
            data: [{ type: "task", id: randomUUID() }],
            meta: { message: "Success" },
          }),
        );
      }
      return Response.json(
        path.includes("/properties/")
          ? {
              data: {
                type: "property",
                id: f.scope.propertyId,
                attributes: { settings: { min_stay_type: "both" } },
              },
            }
          : path.includes("/room_types/")
            ? providerRoom(f)
            : await f.get(path),
      );
    });
    const plan = vi.fn(async () => ({ requests: [] }));
    const provider = createChannexManagementProvider({
      apiBaseUrl: "https://staging.channex.io",
      apiKey: "synthetic",
      plans: { plan },
      fetch: fetcher,
      reconcileClosedUploads: (lease, get) => reconcilePendingChannexUploads(pool, lease, get),
      dispatchClosedUpload: (lease, ports) => dispatchNextChannexClosedUpload(pool, lease, ports),
      ...currentRoomAvailability,
    });
    const state = { succeed: vi.fn(), fail: vi.fn() };
    const job = {
      jobId: f.input.jobId,
      propertyId: f.scope.propertyId,
      correlationId: null,
      attemptNumber: 1,
      maxAttempts: 1,
      input: {
        operationType: "sync_ari" as const,
        commandId: randomUUID(),
        idempotencyKey: randomUUID(),
      },
    };
    await pool.query("UPDATE platform.jobs SET max_attempts=1,payload=$2::jsonb WHERE id=$1", [
      job.jobId,
      JSON.stringify(job.input),
    ]);
    const store = createPgPmsChannexManagementWorkerStore({
      connectionString: url!,
      pool,
      targetState: state,
    });
    expect(
      await runPmsChannexManagementWorkerOnce({
        store: { ...store, claim: async () => job },
        provider,
        workerId: f.input.workerId,
      }),
    ).toMatchObject({ outcome: "continued" });
    expect(posts).toEqual([
      {
        values: [
          expect.objectContaining({
            date: new Date(Date.parse(today) + 86400000).toISOString().slice(0, 10),
            stop_sell: true,
          }),
        ],
      },
    ]);
    expect((await f.state()).state).toBe("reconciled");
    expect(
      (await pool.query("SELECT status,max_attempts FROM platform.jobs WHERE id=$1", [job.jobId]))
        .rows[0],
    ).toEqual({ status: "pending", max_attempts: 2 });
    expect(
      (
        await pool.query(
          "SELECT id FROM pms.channex_offer_ari_attempts WHERE creation_attempt_id=$1",
          [foreign.claim.attemptId],
        )
      ).rows,
    ).toHaveLength(0);
    expect(state.succeed).not.toHaveBeenCalled();
    expect(state.fail).not.toHaveBeenCalled();
    expect(plan).not.toHaveBeenCalled();
    await provider.execute(job, { workerId: f.input.workerId });
    expect(posts).toHaveLength(1);
  });
  it("discovers and reconciles only the leased property uploads through the worker provider", async () => {
    const f = await reconciliationFixture(),
      foreign = await reconciliationFixture();
    await f.retain();
    await foreign.retain();
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      expect(init?.method).toBe("GET");
      expect(init?.redirect).toBe("error");
      const parsed = new URL(String(url));
      return new Response(JSON.stringify(await f.get(parsed.pathname + parsed.search)));
    });
    const plan = vi.fn(async () => {
      throw new Error("Pricing dispatch remains unavailable");
    });
    const provider = createChannexManagementProvider({
      apiBaseUrl: "https://staging.channex.io",
      apiKey: "synthetic",
      canSyncAri: true,
      plans: { plan },
      fetch: fetcher,
      reconcileClosedUploads: (lease, get) => reconcilePendingChannexUploads(pool, lease, get),
      dispatchClosedUpload: async () => ({ kind: "no_closed_upload" as const }),
      ...currentRoomAvailability,
    });
    const job = {
      jobId: f.input.jobId,
      propertyId: f.scope.propertyId,
      correlationId: null,
      attemptNumber: f.input.attemptNumber,
      maxAttempts: 3,
      input: {
        operationType: "sync_ari" as const,
        commandId: randomUUID(),
        idempotencyKey: randomUUID(),
      },
    };
    expect(await provider.execute(job, { workerId: f.input.workerId })).toMatchObject({
      ok: false,
      code: "invalid_state",
    });
    expect((await f.state()).state).toBe("reconciled");
    expect((await foreign.state()).state).toBe("unresolved");
    const calls = fetcher.mock.calls.length;
    expect(calls).toBeGreaterThan(0);
    expect(await provider.execute(job, { workerId: f.input.workerId })).toMatchObject({
      ok: false,
    });
    expect(fetcher).toHaveBeenCalledTimes(calls);
    expect(plan).toHaveBeenCalledTimes(2);
  });
  it("rejects stale worker identity before discovering pending uploads", async () => {
    const f = await reconciliationFixture();
    await f.retain();
    expect(
      await reconcilePendingChannexUploads(pool, { ...f.input, workerId: "old-worker" }, f.get),
    ).toMatchObject({ kind: "unavailable", reason: "lease_unavailable" });
    expect(f.get).not.toHaveBeenCalled();
    expect((await f.state()).state).toBe("unresolved");
  });
  it("holds a discovered upload without a reply while its sending attempt still runs", async () => {
    const f = await reconciliationFixture();
    // VAY-2108: the claiming attempt holds the job lease, so its POST may still land; the job
    // retries (provider_unavailable) when that lease would end, instead of stopping.
    const held = await reconcilePendingChannexUploads(pool, f.input, f.get);
    expect(held).toEqual({
      kind: "unavailable",
      reason: "ari_send_settling",
      retryAfterMs: expect.any(Number),
    });
    expect(retryAfter(held)).toBeGreaterThan(240_000);
    expect(retryAfter(held)).toBeLessThanOrEqual(301_000);
    expect(f.get).not.toHaveBeenCalled();
    expect((await f.state()).state).toBe("unresolved");
  });
  // VAY-2108: the job's next attempt after the one that claimed an upload. "ended": that attempt
  // failed a minute ago (Tiga, 2026-11-16 00:43Z); "just-ended": it failed now. "died": its worker
  // stopped and nothing marked the attempt ended, while the job has moved on.
  async function nextJobAttempt(
    input: { jobId: string; workerId: string; attemptNumber: number },
    sender: "ended" | "just-ended" | "died" = "ended",
  ) {
    if (sender !== "died")
      await pool.query(
        sender === "ended"
          ? `UPDATE platform.job_attempts SET status='failed',
               started_at=clock_timestamp()-interval '2 minutes',finished_at=clock_timestamp()-interval '1 minute'
             WHERE job_id=$1 AND attempt_number=$2`
          : `UPDATE platform.job_attempts SET status='failed',finished_at=clock_timestamp()
             WHERE job_id=$1 AND attempt_number=$2`,
        [input.jobId, input.attemptNumber],
      );
    const next = input.attemptNumber + 1;
    await pool.query(
      "UPDATE platform.jobs SET status='running',attempts_count=$2,locked_by=$3,locked_at=clock_timestamp() WHERE id=$1",
      [input.jobId, next, input.workerId],
    );
    await pool.query(
      "INSERT INTO platform.job_attempts(job_id,attempt_number,worker_id) VALUES($1,$2,$3)",
      [input.jobId, next, input.workerId],
    );
    return { ...input, attemptNumber: next };
  }
  // A Channex fake for whole worker turns: it answers each restrictions POST with a new task, and
  // reads that night back exactly as it was sent.
  function echoingChannex(f: Awaited<ReturnType<typeof reconciliationFixture>>) {
    const sent = new Map<string, Record<string, unknown>>();
    const posts: { date: string; stop_sell: boolean }[] = [];
    const read = async (path: string) => {
      if (path.includes("/properties/"))
        return {
          data: {
            type: "property",
            id: f.scope.propertyId,
            attributes: { settings: { min_stay_type: "both" } },
          },
        };
      if (path.includes("/room_types/")) return providerRoom(f);
      const taskId = /\/tasks\/([0-9a-f-]{36})/.exec(path)?.[1];
      if (taskId) {
        const task = structuredClone(f.task);
        Object.assign(task.data, { id: taskId });
        Object.assign(task.data.attributes, {
          id: taskId,
          payload: { values: [sent.get(taskId) ?? f.stored] },
        });
        return task;
      }
      // The fixture answers the night it staged; other nights read back the same values.
      const query = new URL(path, "https://staging.channex.io");
      const date = query.searchParams.get("filter[date]");
      if (!date || date === f.stored.date) return f.get(path);
      query.searchParams.set("filter[date]", f.stored.date);
      const staged = (await f.get(query.pathname + query.search)) as {
        data: Record<string, Record<string, unknown>>;
      };
      return {
        data: Object.fromEntries(
          Object.entries(staged.data).map(([plan, nights]) => [
            plan,
            { [date]: nights[f.stored.date] },
          ]),
        ),
      };
    };
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      expect(init?.redirect).toBe("error");
      const parsed = new URL(String(url));
      if (init?.method === "POST") {
        expect(parsed.pathname).toBe("/api/v1/restrictions");
        const value = JSON.parse(String(init.body)).values[0];
        const id = randomUUID();
        sent.set(id, value);
        posts.push(value);
        return new Response(
          JSON.stringify({ data: [{ type: "task", id }], meta: { message: "Success" } }),
        );
      }
      return Response.json(await read(parsed.pathname + parsed.search));
    });
    return { fetcher, posts };
  }
  // The settling result's retry time; TypeScript folds it into the plain unavailable shape.
  const retryAfter = (result: unknown) => (result as { retryAfterMs: number }).retryAfterMs;
  async function ageUploadRows(sql: string, ...values: string[]) {
    const client = await pool.connect();
    try {
      await client.query("SET session_replication_role='replica'");
      await client.query(sql, values);
    } finally {
      await client.query("SET session_replication_role='origin'");
      client.release();
    }
  }
  async function uploadStates(f: Awaited<ReturnType<typeof reconciliationFixture>>) {
    return (
      await pool.query<{ date: string; state: string; receipts: number }>(
        `SELECT a.service_date::text AS date,a.state,
           (SELECT count(*)::int FROM pms.channex_offer_ari_receipts r WHERE r.attempt_id=a.id) AS receipts
         FROM pms.channex_offer_ari_attempts a WHERE a.creation_attempt_id=$1
         ORDER BY a.service_date,a.created_at,a.id`,
        [f.claim.attemptId],
      )
    ).rows;
  }
  it.each(["ended", "died"] as const)(
    "releases an upload Channex never answered (sending attempt %s) and sends its date again once",
    async (sender) => {
      const day = (offset: number) =>
        new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
      const f = await reconciliationFixture(day(0));
      await f.retain();
      expect((await f.reconcile()).kind).toBe("ari_reconciled");
      // Tiga, 2026-11-16 00:43Z: the send step claimed the next night, then failed before a
      // Channex reply was saved. That upload then stopped every later full sync (invalid_state).
      expect(
        (
          await prepareChannexInitialAriDispatch(
            pool,
            f.input,
            f.selection,
            f.claim.attemptId,
            day(1),
          )
        ).kind,
      ).toBe("prepared");
      // A died worker's attempt is never marked ended; the 5-minute job lease bounds its send.
      if (sender === "died")
        await ageUploadRows(
          `UPDATE pms.channex_offer_ari_attempts SET created_at=clock_timestamp()-interval '6 minutes'
           WHERE creation_attempt_id=$1 AND state='unresolved'`,
          f.claim.attemptId,
        );
      const lease = await nextJobAttempt(f.input, sender);
      const channex = echoingChannex(f);
      const provider = createChannexManagementProvider({
        apiBaseUrl: "https://staging.channex.io",
        apiKey: "synthetic",
        plans: { plan: vi.fn(async () => ({ requests: [] })) },
        fetch: channex.fetcher,
        reconcileClosedUploads: (l, get) => reconcilePendingChannexUploads(pool, l, get),
        dispatchClosedUpload: (l, ports) => dispatchNextChannexClosedUpload(pool, l, ports),
        ...currentRoomAvailability,
      });
      const job = {
        jobId: f.input.jobId,
        propertyId: f.scope.propertyId,
        correlationId: null,
        attemptNumber: lease.attemptNumber,
        maxAttempts: 2,
        input: {
          operationType: "sync_ari" as const,
          commandId: randomUUID(),
          idempotencyKey: randomUUID(),
        },
      };
      await pool.query("UPDATE platform.jobs SET max_attempts=2,payload=$2::jsonb WHERE id=$1", [
        job.jobId,
        JSON.stringify(job.input),
      ]);
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      try {
        expect(
          await runPmsChannexManagementWorkerOnce({
            store: {
              ...createPgPmsChannexManagementWorkerStore({
                connectionString: url!,
                pool,
                targetState: { succeed: vi.fn(), fail: vi.fn() },
              }),
              claim: async () => job,
            },
            provider,
            workerId: f.input.workerId,
          }),
        ).toMatchObject({ outcome: "continued" });
        expect(warn).toHaveBeenCalledWith(
          "Channex initial upload released.",
          expect.objectContaining({ jobId: job.jobId, reason: "no_reply" }),
        );
      } finally {
        warn.mockRestore();
      }
      expect(
        (await pool.query("SELECT status FROM platform.jobs WHERE id=$1", [job.jobId])).rows[0],
      ).toEqual({ status: "pending" });
      expect(channex.posts).toEqual([expect.objectContaining({ date: day(1), stop_sell: true })]);
      expect(await uploadStates(f)).toEqual([
        { date: day(0), state: "reconciled", receipts: 1 },
        { date: day(1), state: "released", receipts: 0 },
        { date: day(1), state: "unresolved", receipts: 1 },
      ]);
      // The next turn reconciles the repeat and moves on: that night is never sent a third time.
      const third = await nextJobAttempt(lease);
      expect(
        await provider.execute(
          { ...job, attemptNumber: third.attemptNumber },
          { workerId: f.input.workerId },
        ),
      ).toMatchObject({ ok: false, code: "initial_upload_retained" });
      expect(channex.posts.map((value) => value.date)).toEqual([day(1), day(2)]);
      expect((await uploadStates(f)).map(({ date, state }) => [date, state])).toEqual([
        [day(0), "reconciled"],
        [day(1), "released"],
        [day(1), "reconciled"],
        [day(2), "unresolved"],
      ]);
    },
    60000,
  );
  it.each([
    ["no response", true],
    ["a 503", true],
    ["a 429", true],
    ["an unreadable 200", true],
    ["a 422", false],
    ["warnings", false],
  ] as const)(
    "after a reply with %s, releases only an unanswered upload, and only once settled",
    async (reply, unanswered) => {
      const f = await reconciliationFixture();
      if (reply === "no response")
        await (
          await prepareChannexAriTransportFailurePersistence(pool, f.ariCorrelation)
        )();
      else if (reply === "an unreadable 200") await f.retain(new Response("<html>gateway</html>"));
      else
        await f.retain(
          new Response(
            JSON.stringify({
              data: [{ type: "task", id: f.taskId }],
              meta: { warnings: reply === "warnings" ? ["partial"] : [] },
            }),
            {
              status:
                reply === "a 503" ? 503 : reply === "a 429" ? 429 : reply === "a 422" ? 422 : 200,
            },
          ),
        );
      const lease = await nextJobAttempt(f.input);
      const stopped = { kind: "unavailable", reason: "ari_receipt_history_unavailable" };
      const first = await reconcilePendingChannexUploads(pool, lease, f.get);
      expect(first).toEqual(
        unanswered
          ? { kind: "unavailable", reason: "ari_send_settling", retryAfterMs: expect.any(Number) }
          : stopped,
      );
      if (unanswered) {
        // Retried just after the 10 s window from the saved reply, not on the quick backoff.
        const wait = retryAfter(first);
        expect(wait).toBeGreaterThan(5_000);
        expect(wait).toBeLessThanOrEqual(11_000);
      }
      expect((await f.state()).state).toBe("unresolved");
      // Ten seconds after the reply was saved, a request Channex was still taking in has landed.
      await ageUploadRows(
        "UPDATE pms.channex_offer_ari_receipts SET captured_at=clock_timestamp()-interval '11 seconds' WHERE attempt_id=$1",
        f.ariCorrelation.attemptId,
      );
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      try {
        expect(await reconcilePendingChannexUploads(pool, lease, f.get)).toEqual(
          unanswered ? { kind: "pending_uploads_reconciled", count: 1 } : stopped,
        );
      } finally {
        warn.mockRestore();
      }
      expect((await f.state()).state).toBe(unanswered ? "released" : "unresolved");
      expect(f.get).not.toHaveBeenCalled();
    },
  );
  it("never releases an upload for a stale lease or while a receipt capture holds its target", async () => {
    const f = await reconciliationFixture();
    const lease = await nextJobAttempt(f.input);
    expect(
      await releaseUnansweredChannexInitialAri(pool, f.input, f.ariCorrelation.attemptId),
    ).toEqual({
      kind: "unavailable",
      reason: "lease_unavailable",
    });
    const blocker = await pool.connect();
    try {
      await blocker.query("BEGIN");
      await blocker.query("SELECT 1 FROM pms.channex_offer_targets WHERE id=$1 FOR UPDATE", [
        f.claim.targetId,
      ]);
      expect(
        await releaseUnansweredChannexInitialAri(pool, lease, f.ariCorrelation.attemptId),
      ).toEqual({ kind: "unavailable", reason: "ari_release_contention" });
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
    }
    expect((await f.state()).state).toBe("unresolved");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      expect(
        await releaseUnansweredChannexInitialAri(pool, lease, f.ariCorrelation.attemptId),
      ).toEqual({
        kind: "ari_released",
        ariAttemptId: f.ariCorrelation.attemptId,
        reason: "no_reply",
      });
    } finally {
      warn.mockRestore();
    }
    expect(
      await releaseUnansweredChannexInitialAri(pool, lease, f.ariCorrelation.attemptId),
    ).toEqual({
      kind: "ari_attempt_resolved",
    });
    // A reply arriving after the release is refused: it can no longer bring the upload back.
    await expect(f.retain()).rejects.toThrow("Channex receipt correlation unavailable");
  });
  it.each(["just-ended", "died"] as const)(
    "waits for a send whose attempt %s before releasing it",
    async (sender) => {
      const f = await reconciliationFixture();
      const lease = await nextJobAttempt(f.input, sender);
      const release = () =>
        releaseUnansweredChannexInitialAri(pool, lease, f.ariCorrelation.attemptId);
      const waiting = await release();
      expect(waiting).toEqual({
        kind: "unavailable",
        reason: "ari_send_settling",
        retryAfterMs: expect.any(Number),
      });
      // 10 s after the attempt ended, or 5 minutes after a claim nothing marked ended.
      const wait = retryAfter(waiting);
      if (sender === "just-ended") expect(wait).toBeLessThanOrEqual(11_000);
      else expect(wait).toBeGreaterThan(240_000);
      await ageUploadRows(
        sender === "just-ended"
          ? `UPDATE platform.job_attempts SET started_at=clock_timestamp()-interval '1 minute',
               finished_at=clock_timestamp()-interval '11 seconds'
             WHERE id=(SELECT job_attempt_id FROM pms.channex_offer_ari_attempts WHERE id=$1)`
          : `UPDATE pms.channex_offer_ari_attempts SET created_at=clock_timestamp()-interval '6 minutes'
             WHERE id=$1`,
        f.ariCorrelation.attemptId,
      );
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      try {
        expect(await release()).toMatchObject({ kind: "ari_released", reason: "no_reply" });
      } finally {
        warn.mockRestore();
      }
    },
  );
  it("stops sending a night again once Channex has failed it three times", async () => {
    const f = await completedDateFixture();
    const lease = await nextJobAttempt(f.input);
    const failing = vi.fn(
      async () =>
        new Response(JSON.stringify({ errors: { title: "Unavailable" } }), { status: 503 }),
    );
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      for (let round = 1; round <= 4; round++) {
        const next = await prepareChannexInitialAriDispatch(
          pool,
          lease,
          f.selection,
          f.claim.attemptId,
          nextAriDate,
        );
        if (next.kind !== "prepared") throw new Error(`round ${round} must prepare`);
        expect((await next.dispatch({ get: f.preflightGet, post: failing })).kind).toBe("retained");
        const sent = (
          await pool.query(
            "SELECT id FROM pms.channex_offer_ari_attempts WHERE creation_attempt_id=$1 AND state='unresolved'",
            [f.claim.attemptId],
          )
        ).rows[0].id as string;
        await ageUploadRows(
          "UPDATE pms.channex_offer_ari_receipts SET captured_at=clock_timestamp()-interval '11 seconds' WHERE attempt_id=$1",
          sent,
        );
        expect(await releaseUnansweredChannexInitialAri(pool, lease, sent)).toEqual(
          round <= 3
            ? { kind: "ari_released", ariAttemptId: sent, reason: "reply_without_answer" }
            : { kind: "unavailable", reason: "ari_release_limit" },
        );
      }
      expect(warn).toHaveBeenLastCalledWith(
        "Channex initial upload kept: Channex never answered this night.",
        expect.objectContaining({ releasedReplies: 3 }),
      );
      // The job stops (invalid_state) instead of posting that night forever.
      expect(await reconcilePendingChannexUploads(pool, lease, f.get)).toEqual({
        kind: "unavailable",
        reason: "ari_release_limit",
      });
      // Once that night has passed in the hotel's zone, nothing can sell it: the upload is
      // released and the hotel's syncs go on (selection never picks a passed night).
      await ageUploadRows(
        `UPDATE pms.channex_offer_ari_attempts
         SET service_date=(clock_timestamp() AT TIME ZONE 'Etc/UTC')::date-1
         WHERE creation_attempt_id=$1 AND service_date=$2::date`,
        f.claim.attemptId,
        nextAriDate,
      );
      const kept = (
        await pool.query(
          "SELECT id FROM pms.channex_offer_ari_attempts WHERE creation_attempt_id=$1 AND state='unresolved'",
          [f.claim.attemptId],
        )
      ).rows[0].id as string;
      expect(await releaseUnansweredChannexInitialAri(pool, lease, kept)).toEqual({
        kind: "ari_released",
        ariAttemptId: kept,
        reason: "night_passed",
      });
    } finally {
      warn.mockRestore();
    }
    expect(failing).toHaveBeenCalledTimes(4);
  });
  it("reconciles closed ARI atomically with all provider observations and cannot replay", async () => {
    const f = await reconciliationFixture();
    await f.retain();
    expect(await f.reconcile()).toMatchObject({
      kind: "ari_reconciled",
      ariAttemptId: f.ariCorrelation.attemptId,
    });
    expect(await f.state()).toMatchObject({
      state: "reconciled",
      reconciliation_evidence: {
        completionBasis: "finished_task_fifo",
        originalReceiptId: f.ariCorrelation.receiptId,
        taskCount: 1,
        priceCount: 2,
        observationsSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
        restrictions: { restrictions: { stop_sell: true } },
      },
    });
    const calls = f.get.mock.calls.length;
    expect(await f.reconcile()).toMatchObject({
      kind: "unavailable",
      reason: "ari_attempt_unavailable",
    });
    expect(f.get).toHaveBeenCalledTimes(calls);
    expect(
      (
        await pool.query("SELECT status FROM pms.channex_offer_target_intents WHERE id=$1", [
          f.claim.intentId,
        ])
      ).rows[0].status,
    ).toBe("pending");
  });
  it.each(["missing", "warnings"])(
    "keeps %s ARI receipts unresolved before reconciliation IO",
    async (mode) => {
      const f = await reconciliationFixture();
      if (mode === "warnings")
        await f.retain(
          new Response(
            JSON.stringify({
              data: [{ type: "task", id: f.taskId }],
              meta: { warnings: ["partial"] },
            }),
          ),
        );
      expect(await f.reconcile()).toMatchObject({
        kind: "unavailable",
        reason: "ari_receipt_history_unavailable",
      });
      expect(f.get).not.toHaveBeenCalled();
      expect((await f.state()).state).toBe("unresolved");
    },
  );
  it.each(["task", "price", "restriction"])(
    "keeps mismatched %s evidence unresolved",
    async (mode) => {
      const f = await reconciliationFixture();
      await f.retain();
      if (mode === "task") f.task.data.attributes.success = false;
      if (mode === "restriction") f.restrictions.stop_sell = false;
      await expect(
        f.reconcile(async (path) => {
          if (mode === "price" && path.includes("/restrictions")) return { data: {} };
          return f.get(path);
        }),
      ).rejects.toThrow();
      expect((await f.state()).state).toBe("unresolved");
    },
  );
  it.each(["lease", "receipt", "configuration"])(
    "rolls back ARI reconciliation after %s changes during IO",
    async (mode) => {
      const f = await reconciliationFixture();
      await f.retain();
      let changed = false;
      const result = await f.reconcile(async (path) => {
        if (!changed) {
          changed = true;
          if (mode === "lease")
            await pool.query(
              "UPDATE platform.jobs SET locked_at=clock_timestamp()-interval '10 minutes' WHERE id=$1",
              [f.input.jobId],
            );
          if (mode === "configuration")
            await pool.query(
              "UPDATE pms.channex_offer_target_intents SET result_evidence=result_evidence-'configuration' WHERE id=$1",
              [f.claim.intentId],
            );
          if (mode === "receipt")
            await (
              await prepareChannexAriTransportFailurePersistence(pool, {
                ...f.ariCorrelation,
                receiptId: randomUUID(),
              })
            )();
        }
        return f.get(path);
      });
      expect(result.kind).toBe("unavailable");
      expect((await f.state()).state).toBe("unresolved");
    },
  );
  it("reconciles 100 original tasks within the durable evidence size limit", async () => {
    const f = await reconciliationFixture();
    const ids = Array.from({ length: 100 }, () => randomUUID());
    await f.retain(
      new Response(
        JSON.stringify({ data: ids.map((id) => ({ type: "task", id })), meta: { warnings: [] } }),
      ),
    );
    let count = 0;
    expect(
      (
        await f.reconcile(async (path) => {
          if (!path.includes("/tasks/")) return f.get(path);
          const id = path.split("/").at(-1)!;
          expect(ids).toContain(id);
          count++;
          return { data: { ...f.task.data, id, attributes: { ...f.task.data.attributes, id } } };
        })
      ).kind,
    ).toBe("ari_reconciled");
    expect(count).toBe(100);
    expect((await f.state()).reconciliation_evidence.taskCount).toBe(100);
    expect(
      (
        await pool.query(
          "SELECT octet_length(reconciliation_evidence::text) AS bytes FROM pms.channex_offer_ari_attempts WHERE id=$1",
          [f.ariCorrelation.attemptId],
        )
      ).rows[0].bytes,
    ).toBeLessThan(8192);
  });
  it("rolls back a saved ARI reconciliation when final lease verification fails", async () => {
    const f = await reconciliationFixture();
    await f.retain();
    const name = `expire_reconcile_${randomUUID().replaceAll("-", "")}`;
    // Isolated test DB: expire this lease inside the same transaction as the transition.
    await pool.query(`CREATE FUNCTION public.${name}() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN UPDATE platform.jobs SET locked_at=clock_timestamp()-interval '10 minutes'
        WHERE id='${f.input.jobId}'; RETURN NEW; END $$`);
    try {
      await pool.query(`CREATE TRIGGER ${name} AFTER UPDATE ON pms.channex_offer_ari_attempts
          FOR EACH ROW WHEN (NEW.id='${f.ariCorrelation.attemptId}' AND NEW.state='reconciled')
          EXECUTE FUNCTION public.${name}()`);
      expect(await f.reconcile()).toMatchObject({
        kind: "unavailable",
        reason: "lease_unavailable",
      });
      expect((await f.state()).state).toBe("unresolved");
    } finally {
      await pool.query(`DROP TRIGGER IF EXISTS ${name} ON pms.channex_offer_ari_attempts`);
      await pool.query(`DROP FUNCTION public.${name}()`);
    }
    expect((await f.reconcile()).kind).toBe("ari_reconciled");
  });
  it("allows only one concurrent ARI reconciliation to commit", async () => {
    const f = await reconciliationFixture();
    await f.retain();
    // Two overlapping pre-read transactions may time out on the 150 ms property lock and
    // leave contention to the durable worker (VAY-2370). Start the second reconciliation
    // once the first has read, so only the two final commits race.
    let reads = 0;
    let release!: () => void;
    const barrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    const reading = (onRead: () => void) => async (path: string) => {
      if (path.includes("/tasks/")) {
        reads++;
        onRead();
        await barrier;
      }
      return f.get(path);
    };
    let firstRead!: () => void;
    const firstReading = new Promise<void>((resolve) => {
      firstRead = resolve;
    });
    const first = f.reconcile(reading(firstRead));
    await Promise.race([firstReading, first.catch(() => undefined)]);
    // A second reconciliation that settles without reading fails the test instead of stalling it.
    const second = f.reconcile(reading(release)).finally(release);
    const results = await Promise.allSettled([first, second]);
    expect(reads).toBe(2);
    const outcomes = results.map((r) =>
      r.status === "rejected"
        ? (r.reason as { code?: unknown }).code
        : "reason" in r.value
          ? r.value.reason
          : r.value.kind,
    );
    expect(outcomes.filter((o) => o === "ari_reconciled")).toHaveLength(1);
    // The loser stops on the property lock, its serializable snapshot or the resolved attempt.
    expect(["55P03", "40001", "ari_attempt_unavailable", "ari_reconciliation_stale"]).toContain(
      outcomes.find((o) => o !== "ari_reconciled"),
    );
    expect((await f.state()).state).toBe("reconciled");
  });
  it("reads only original receipt tasks and leaves ARI ownership unresolved", async () => {
    const f = await taskReadFixture();
    await f.retain();
    const get = vi.fn(async () => f.task());
    expect(await f.readTasks(get)).toMatchObject({
      kind: "ari_tasks_observed",
      ariAttemptId: f.ariCorrelation.attemptId,
      observations: [{ taskId: f.taskId }],
    });
    expect(get.mock.calls[0]).toMatchObject([`/api/v1/tasks/${f.taskId}`, expect.any(AbortSignal)]);
    expect(
      (
        await pool.query("SELECT state FROM pms.channex_offer_ari_attempts WHERE id=$1", [
          f.ariCorrelation.attemptId,
        ])
      ).rows[0].state,
    ).toBe("unresolved");
  });
  it.each(["missing", "transport", "warnings", "http", "multiple"])(
    "holds %s original task receipts before IO",
    async (mode) => {
      const f = await taskReadFixture();
      if (mode === "transport")
        await (
          await prepareChannexAriTransportFailurePersistence(pool, f.ariCorrelation)
        )();
      if (mode === "warnings")
        await f.retain(
          new Response(
            JSON.stringify({
              data: [{ type: "task", id: f.taskId }],
              meta: { warnings: ["partial"] },
            }),
          ),
        );
      if (mode === "http")
        await f.retain(
          new Response(
            JSON.stringify({ data: [{ type: "task", id: f.taskId }], meta: { warnings: [] } }),
            { status: 500 },
          ),
        );
      if (mode === "multiple") {
        await f.retain();
        await (
          await prepareChannexAriReceiptPersistence(
            pool,
            { ...f.ariCorrelation, receiptId: randomUUID() },
            f.ariResponse(),
          )
        )();
      }
      const get = vi.fn();
      expect(await f.readTasks(get)).toMatchObject({
        kind: "unavailable",
        reason: "ari_receipt_history_unavailable",
      });
      expect(get).not.toHaveBeenCalled();
    },
  );
  it("does not return partial task finishes when a later task fails", async () => {
    const f = await taskReadFixture(),
      other = randomUUID();
    await f.retain(
      new Response(
        JSON.stringify({
          data: [f.taskId, other].map((id) => ({ type: "task", id })),
          meta: { warnings: [] },
        }),
      ),
    );
    const get = vi.fn(async (path: string) => (path.endsWith(f.taskId) ? f.task() : {}));
    await expect(f.readTasks(get)).rejects.toThrow("ari_task_observation_unavailable");
    expect(get).toHaveBeenCalledTimes(2);
  });
  it("rejects lease loss during original task GET", async () => {
    const f = await taskReadFixture();
    await f.retain();
    expect(
      await f.readTasks(async () => {
        await pool.query(
          "UPDATE platform.jobs SET locked_at=clock_timestamp()-interval '10 minutes' WHERE id=$1",
          [f.input.jobId],
        );
        return f.task();
      }),
    ).toMatchObject({ kind: "unavailable", reason: "lease_unavailable" });
  });
  it("rejects a new receipt during original task GET", async () => {
    const f = await taskReadFixture();
    await f.retain();
    expect(
      await f.readTasks(async () => {
        await (
          await prepareChannexAriTransportFailurePersistence(pool, {
            ...f.ariCorrelation,
            receiptId: randomUUID(),
          })
        )();
        return f.task();
      }),
    ).toMatchObject({ kind: "unavailable", reason: "ari_receipt_history_unavailable" });
  });
  it("bounds all original task reads and does not start later GETs after timeout", async () => {
    const f = await taskReadFixture(),
      other = randomUUID();
    await f.retain(
      new Response(
        JSON.stringify({
          data: [f.taskId, other].map((id) => ({ type: "task", id })),
          meta: { warnings: [] },
        }),
      ),
    );
    const get = vi.fn(async () => new Promise<unknown>(() => {}));
    const started = performance.now();
    await expect(f.readTasks(get)).rejects.toThrow();
    expect(performance.now() - started).toBeLessThan(20_000);
    expect(get).toHaveBeenCalledOnce();
  }, 30_000);
  it("admits retained explicit Success without warnings for original task observation", async () => {
    const f = await taskReadFixture();
    await f.retain(
      new Response(
        JSON.stringify({ data: [{ type: "task", id: f.taskId }], meta: { message: "Success" } }),
      ),
    );
    expect(
      (
        await pool.query(
          "SELECT warning_reason,has_warnings FROM pms.channex_offer_ari_receipts WHERE id=$1",
          [f.ariCorrelation.receiptId],
        )
      ).rows,
    ).toEqual([{ warning_reason: null, has_warnings: false }]);
    expect((await f.readTasks(async () => f.task())).kind).toBe("ari_tasks_observed");
  });
  it("retains distinct warning classifications and rejects same-receipt diagnostic changes", async () => {
    const f = await taskReadFixture();
    const response = (meta: unknown) =>
      new Response(JSON.stringify({ data: [{ type: "task", id: f.taskId }], meta }));
    const persist = await prepareChannexAriReceiptPersistence(
      pool,
      f.ariCorrelation,
      response({ warnings: ["private message"] }),
    );
    await persist();
    await persist();
    expect(
      (
        await pool.query(
          "SELECT warning_reason,has_warnings FROM pms.channex_offer_ari_receipts WHERE id=$1",
          [f.ariCorrelation.receiptId],
        )
      ).rows,
    ).toEqual([{ warning_reason: "provider_warnings", has_warnings: true }]);
    await expect(
      (await prepareChannexAriReceiptPersistence(pool, f.ariCorrelation, response({})))(),
    ).rejects.toThrow("conflict");
    const get = vi.fn(async () => f.task());
    expect(await f.readTasks(get)).toMatchObject({
      kind: "unavailable",
      reason: "ari_receipt_history_unavailable",
    });
    expect(get).not.toHaveBeenCalled();
    await expect(
      pool.query("UPDATE pms.channex_offer_ari_receipts SET warning_reason=NULL WHERE id=$1", [
        f.ariCorrelation.receiptId,
      ]),
    ).rejects.toMatchObject({ code: "23514" });
  });
  it("retains late ARI receipts idempotently without releasing ownership", async () => {
    const f = await ariReceiptFixture(),
      response = f.ariResponse();
    const scope = { ...f.ariCorrelation };
    const persist = await prepareChannexAriReceiptPersistence(pool, scope, response);
    scope.attemptId = randomUUID();
    expect(response.bodyUsed).toBe(true);
    await pool.query(
      "UPDATE platform.jobs SET locked_at=clock_timestamp()-interval '10 minutes' WHERE id=$1",
      [f.input.jobId],
    );
    await persist();
    await persist();
    const rows = (
      await pool.query(
        "SELECT outcome,http_status,task_ids,has_warnings,warning_reason FROM pms.channex_offer_ari_receipts WHERE attempt_id=$1",
        [f.ariCorrelation.attemptId],
      )
    ).rows;
    expect(rows).toEqual([
      {
        outcome: "complete_json",
        http_status: 200,
        task_ids: [f.taskId],
        has_warnings: false,
        warning_reason: null,
      },
    ]);
    expect(
      (
        await pool.query(
          "SELECT state,reconciliation_evidence FROM pms.channex_offer_ari_attempts WHERE id=$1",
          [f.ariCorrelation.attemptId],
        )
      ).rows,
    ).toEqual([{ state: "unresolved", reconciliation_evidence: {} }]);
    await expect(
      (
        await prepareChannexAriReceiptPersistence(
          pool,
          f.ariCorrelation,
          new Response("{}", { status: 500 }),
        )
      )(),
    ).rejects.toThrow("conflict");
    for (const sql of [
      "DELETE FROM pms.channex_offer_ari_receipts WHERE id=$1",
      "UPDATE pms.channex_offer_ari_receipts SET has_warnings=true WHERE id=$1",
    ])
      await expect(pool.query(sql, [f.ariCorrelation.receiptId])).rejects.toMatchObject({
        code: "23514",
      });
  });
  it("records fixed ARI transport ambiguity and warning observations without exception text", async () => {
    const f = await ariReceiptFixture();
    await (
      await prepareChannexAriTransportFailurePersistence(pool, f.ariCorrelation)
    )();
    await (
      await prepareChannexAriReceiptPersistence(
        pool,
        { ...f.ariCorrelation, receiptId: randomUUID() },
        new Response(
          JSON.stringify({
            data: [{ type: "task", id: f.taskId }],
            meta: { warnings: ["secret error"] },
          }),
        ),
      )
    )();
    const rows = (
      await pool.query(
        "SELECT outcome,http_status,provider_request_id,task_ids,has_warnings,warning_reason FROM pms.channex_offer_ari_receipts WHERE attempt_id=$1 ORDER BY captured_at",
        [f.ariCorrelation.attemptId],
      )
    ).rows;
    expect(rows).toEqual([
      {
        outcome: "transport_error",
        http_status: null,
        provider_request_id: null,
        task_ids: [],
        has_warnings: true,
        warning_reason: null,
      },
      {
        outcome: "complete_json",
        http_status: 200,
        provider_request_id: null,
        task_ids: [f.taskId],
        has_warnings: true,
        warning_reason: "provider_warnings",
      },
    ]);
  });
  it("rejects foreign ARI receipt correlation", async () => {
    const f = await ariReceiptFixture();
    for (const field of ["propertyId", "connectionId", "attemptId", "jobAttemptId", "workerId"])
      await expect(
        (
          await prepareChannexAriReceiptPersistence(
            pool,
            { ...f.ariCorrelation, [field]: randomUUID() },
            f.ariResponse(),
          )
        )(),
      ).rejects.toThrow("correlation unavailable");
    expect(
      (
        await pool.query("SELECT 1 FROM pms.channex_offer_ari_receipts WHERE attempt_id=$1", [
          f.ariCorrelation.attemptId,
        ])
      ).rowCount,
    ).toBe(0);
  });
  it("retries only ARI persistence after target contention and fences older snapshots", async () => {
    const f = await ariReceiptFixture(),
      persist = await prepareChannexAriReceiptPersistence(pool, f.ariCorrelation, f.ariResponse());
    const blocker = await pool.connect(),
      stale = await pool.connect();
    try {
      await blocker.query("BEGIN");
      await blocker.query("SELECT id FROM pms.channex_offer_targets WHERE id=$1 FOR UPDATE", [
        f.claim.targetId,
      ]);
      await expect(persist()).rejects.toMatchObject({ code: "55P03" });
      await blocker.query("ROLLBACK");
      await stale.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
      await stale.query("SELECT id FROM pms.channex_offer_targets WHERE id=$1", [f.claim.targetId]);
      await persist();
      await expect(
        stale.query("SELECT id FROM pms.channex_offer_targets WHERE id=$1 FOR UPDATE", [
          f.claim.targetId,
        ]),
      ).rejects.toMatchObject({ code: "40001" });
    } finally {
      await blocker.query("ROLLBACK");
      await stale.query("ROLLBACK");
      blocker.release();
      stale.release();
    }
  });
  it.each(["missing", "invalid", "past", "beyond"])(
    "rejects initial ARI %s date admission before storing ownership",
    async (variant) => {
      const f = await initialAriFixture();
      if (variant === "missing")
        await pool.query("DELETE FROM hotel_catalog.property_locations WHERE property_id=$1", [
          f.scope.propertyId,
        ]);
      if (variant === "invalid")
        await pool.query(
          "UPDATE hotel_catalog.property_locations SET timezone='invalid/zone' WHERE property_id=$1",
          [f.scope.propertyId],
        );
      const date =
        variant === "past" ? "2000-01-01" : variant === "beyond" ? "9999-01-01" : initialAriDate;
      expect(await f.claimAri(date)).toEqual({
        kind: "unavailable",
        reason: "ari_date_unavailable",
      });
      expect(
        (
          await pool.query(
            "SELECT count(*)::int AS count FROM pms.channex_offer_ari_attempts WHERE target_id=$1",
            [f.claim.targetId],
          )
        ).rows[0].count,
      ).toBe(0);
    },
  );
  async function restrictionFixture() {
    const f = await configurationFixture();
    const rateId = ((await f.response().json()) as { data: { id: string } }).data.id;
    const date = "2030-06-14";
    const restrictions = {
      min_stay_arrival: 1,
      min_stay_through: 1,
      max_stay: 0,
      closed_to_arrival: false,
      closed_to_departure: false,
      stop_sell: false,
    };
    const response = { data: { [rateId]: { [date]: restrictions } } };
    return { ...f, rateId, date, restrictions, restrictionResponse: response };
  }
  it("observes restrictions for the identified pending target without granting activation", async () => {
    const f = await restrictionFixture();
    const selected = { ...f.selection },
      lease = { ...f.input };
    const get = vi.fn(async (path: string, signal: AbortSignal) => {
      const query = new URL(path, "https://example.test").searchParams;
      expect(query.get("filter[property_id]")).toBe(f.scope.propertyId);
      expect(query.get("filter[date]")).toBe(f.date);
      expect(signal.aborted).toBe(false);
      selected.roomTypeId = randomUUID();
      lease.jobId = randomUUID();
      return f.restrictionResponse;
    });
    expect(
      await readCurrentChannexNightRestrictions(
        pool,
        lease,
        selected,
        f.claim.attemptId,
        f.date,
        get,
      ),
    ).toEqual({
      kind: "restrictions_observed",
      attemptId: f.claim.attemptId,
      targetId: f.claim.targetId,
      intentId: f.claim.intentId,
      version: f.claim.version,
      observation: {
        kind: "observed",
        externalPropertyId: f.scope.propertyId,
        externalRatePlanId: f.rateId,
        propertyId: f.scope.propertyId,
        roomTypeId: f.selection.roomTypeId,
        offerId: "flex",
        publicationRevision: 1,
        restrictionOfferId: "flex",
        date: f.date,
        restrictions: f.restrictions,
      },
    });
    expect(get).toHaveBeenCalledTimes(1);
    expect(
      (
        await pool.query(
          `SELECT t.active_version,i.status,i.result_evidence FROM pms.channex_offer_targets t
       JOIN pms.channex_offer_target_intents i ON i.target_id=t.id WHERE i.id=$1`,
          [f.claim.intentId],
        )
      ).rows,
    ).toEqual([{ active_version: null, status: "pending", result_evidence: {} }]);
  });
  it.each(["lease", "receipt", "binding", "mapping", "intent", "terms", "publication"])(
    "rejects restriction observations when %s changes during GET",
    async (variant) => {
      const f = await restrictionFixture();
      const result = await readCurrentChannexNightRestrictions(
        pool,
        f.input,
        f.selection,
        f.claim.attemptId,
        f.date,
        async () => {
          if (variant === "lease")
            await pool.query(
              "UPDATE platform.jobs SET locked_at=clock_timestamp()-interval '10 minutes' WHERE id=$1",
              [f.input.jobId],
            );
          if (variant === "receipt")
            await insertLateCreationReceipt(
              { ...f.correlation, receiptId: randomUUID() },
              new Response("{}", { status: 500 }),
            );
          if (variant === "binding")
            await pool.query(
              "UPDATE pms.channel_connections SET binding_generation=gen_random_uuid() WHERE property_id=$1",
              [f.scope.propertyId],
            );
          if (variant === "mapping")
            await pool.query(
              "UPDATE pms.channel_room_type_mappings SET external_room_type_id=$2 WHERE property_id=$1",
              [f.scope.propertyId, randomUUID()],
            );
          if (variant === "intent")
            await pool.query(
              "UPDATE pms.channex_offer_target_intents SET status='failed' WHERE id=$1",
              [f.claim.intentId],
            );
          if (variant === "terms")
            await f.booking.save(f.context, f.scope, {
              requestId: randomUUID(),
              expectedRevision: f.terms[0].revision,
              terms: f.termsInput,
            });
          if (variant === "publication")
            await pool.query("UPDATE pms.pricing_v2_heads SET revision=0 WHERE property_id=$1", [
              f.scope.propertyId,
            ]);
          return f.restrictionResponse;
        },
      );
      expect(result).toMatchObject({ kind: "unavailable" });
    },
  );
  it("denies unresolved or invalid restriction selections before provider IO", async () => {
    const f = await receiptFixture();
    const get = vi.fn();
    expect(
      await readCurrentChannexNightRestrictions(
        pool,
        f.input,
        f.selection,
        f.claim.attemptId,
        "2030-06-14",
        get,
      ),
    ).toMatchObject({ kind: "unavailable", reason: "creation_reconciliation_required" });
    expect(
      await readCurrentChannexNightRestrictions(
        pool,
        f.input,
        f.selection,
        "invalid",
        "2030-06-14",
        get,
      ),
    ).toMatchObject({ kind: "unavailable", reason: "invalid_creation_attempt" });
    const ready = await restrictionFixture();
    await expect(
      readCurrentChannexNightRestrictions(
        pool,
        ready.input,
        ready.selection,
        ready.claim.attemptId,
        "2030-02-30",
        get,
      ),
    ).rejects.toThrow();
    expect(get).not.toHaveBeenCalled();
  });
  it("propagates failed or mismatched restriction readback without retaining evidence", async () => {
    const f = await restrictionFixture();
    for (const get of [
      async () => {
        throw new Error("transport failed");
      },
      async () => ({}),
    ]) {
      await expect(
        readCurrentChannexNightRestrictions(
          pool,
          f.input,
          f.selection,
          f.claim.attemptId,
          f.date,
          get,
        ),
      ).rejects.toThrow();
    }
    expect(
      (
        await pool.query(
          "SELECT result_evidence FROM pms.channex_offer_target_intents WHERE id=$1",
          [f.claim.intentId],
        )
      ).rows[0].result_evidence,
    ).toEqual({});
  });

  it("retains verified configuration idempotently while leaving the target pending", async () => {
    const f = await configurationFixture();
    await pool.query("UPDATE pms.channex_offer_target_intents SET result_evidence=$2 WHERE id=$1", [
      f.claim.intentId,
      { other: "preserved" },
    ]);
    const get = async () => f.response().json();
    const result = await retainChannexOfferConfiguration(
      pool,
      f.input,
      f.selection,
      f.claim.attemptId,
      get,
    );
    expect(result).toEqual({ kind: "configuration_retained", attemptId: f.claim.attemptId });
    expect(
      await retainChannexOfferConfiguration(pool, f.input, f.selection, f.claim.attemptId, get),
    ).toEqual(result);
    const row = (
      await pool.query(
        "SELECT status,result_evidence FROM pms.channex_offer_target_intents WHERE id=$1",
        [f.claim.intentId],
      )
    ).rows[0];
    expect(row.status).toBe("pending");
    expect(row.result_evidence).toMatchObject({
      other: "preserved",
      configuration: { schemaVersion: 1, attemptId: f.claim.attemptId, intentId: f.claim.intentId },
    });
    expect(
      (
        await pool.query("SELECT active_version FROM pms.channex_offer_targets WHERE id=$1", [
          f.claim.targetId,
        ])
      ).rows[0].active_version,
    ).toBeNull();
    expect(
      (
        await pool.query("SELECT 1 FROM pms.channex_offer_target_versions WHERE target_id=$1", [
          f.claim.targetId,
        ])
      ).rows,
    ).toHaveLength(0);
  });
  it.each(["lease", "receipt", "mismatch"])(
    "does not retain configuration after %s changes during GET",
    async (variant) => {
      const f = await configurationFixture();
      const read = retainChannexOfferConfiguration(
        pool,
        f.input,
        f.selection,
        f.claim.attemptId,
        async () => {
          if (variant === "lease")
            await pool.query(
              "UPDATE platform.jobs SET locked_at=clock_timestamp()-interval '10 minutes' WHERE id=$1",
              [f.input.jobId],
            );
          if (variant === "receipt")
            await insertLateCreationReceipt(
              { ...f.correlation, receiptId: randomUUID() },
              new Response("{}", { status: 500 }),
            );
          if (variant === "mismatch") return {};
          return f.response().json();
        },
      );
      if (variant === "mismatch") await expect(read).rejects.toThrow();
      else expect(await read).toMatchObject({ kind: "unavailable" });
      expect(
        (
          await pool.query(
            "SELECT result_evidence FROM pms.channex_offer_target_intents WHERE id=$1",
            [f.claim.intentId],
          )
        ).rows[0].result_evidence,
      ).toEqual({});
    },
  );
  it("rejects unresolved attempts before GET and preserves conflicting saved evidence", async () => {
    const unresolved = await receiptFixture();
    const get = vi.fn(async () => unresolved.response().json());
    expect(
      await retainChannexOfferConfiguration(
        pool,
        unresolved.input,
        unresolved.selection,
        unresolved.claim.attemptId,
        get,
      ),
    ).toMatchObject({ kind: "unavailable" });
    expect(get).not.toHaveBeenCalled();
    const f = await configurationFixture();
    await pool.query("UPDATE pms.channex_offer_target_intents SET result_evidence=$2 WHERE id=$1", [
      f.claim.intentId,
      { configuration: { schemaVersion: 99 } },
    ]);
    expect(
      await retainChannexOfferConfiguration(
        pool,
        f.input,
        f.selection,
        f.claim.attemptId,
        async () => f.response().json(),
      ),
    ).toMatchObject({ kind: "unavailable", reason: "configuration_evidence_conflict" });
    expect(
      (
        await pool.query(
          "SELECT result_evidence FROM pms.channex_offer_target_intents WHERE id=$1",
          [f.claim.intentId],
        )
      ).rows[0].result_evidence,
    ).toEqual({ configuration: { schemaVersion: 99 } });
  });
  it("identifies from retained evidence and retries the same identity without changing receipts", async () => {
    const f = await receiptFixture();
    await (
      await prepareChannexReceiptPersistence(pool, f.correlation, f.response())
    )();
    const result = await recordRetained(pool, f.input, f.selection, f.claim.attemptId);
    expect(result).toMatchObject({ kind: "identified", attemptId: f.claim.attemptId });
    expect(await recordRetained(pool, f.input, f.selection, f.claim.attemptId)).toEqual(result);
    expect(
      (
        await pool.query("SELECT id FROM pms.channex_offer_create_receipts WHERE attempt_id=$1", [
          f.claim.attemptId,
        ])
      ).rows,
    ).toHaveLength(1);
  });
  it.each(["missing", "warning", "scope", "conflict", "malformed"])(
    "holds %s retained creation evidence",
    async (variant) => {
      const f = await receiptFixture();
      if (variant !== "missing") {
        const body = (await f.response().json()) as {
          data: { id: string | null; attributes: Record<string, unknown> };
          warnings?: string[];
        };
        if (variant === "warning") body.warnings = ["ambiguous"];
        if (variant === "scope") body.data.attributes.property_id = randomUUID();
        if (variant === "malformed") body.data.id = null;
        await (
          await prepareChannexReceiptPersistence(
            pool,
            f.correlation,
            new Response(JSON.stringify(body), { status: 201 }),
          )
        )();
        if (variant === "conflict") {
          body.data.id = randomUUID();
          body.data.attributes.id = body.data.id;
          await (
            await prepareChannexReceiptPersistence(
              pool,
              { ...f.correlation, receiptId: randomUUID() },
              new Response(JSON.stringify(body), { status: 201 }),
            )
          )();
        }
      }
      expect(await recordRetained(pool, f.input, f.selection, f.claim.attemptId)).toMatchObject({
        kind: "unavailable",
      });
      expect(
        (
          await pool.query("SELECT state FROM pms.channex_offer_create_attempts WHERE id=$1", [
            f.claim.attemptId,
          ])
        ).rows[0].state,
      ).toBe("unresolved");
    },
  );
  it("preserves retained evidence when current authority has expired", async () => {
    const f = await receiptFixture();
    await (
      await prepareChannexReceiptPersistence(pool, f.correlation, f.response())
    )();
    await pool.query(
      "UPDATE platform.jobs SET locked_at=clock_timestamp()-interval '6 minutes' WHERE id=$1",
      [f.input.jobId],
    );
    expect(await recordRetained(pool, f.input, f.selection, f.claim.attemptId)).toMatchObject({
      kind: "unavailable",
    });
    expect(
      (
        await pool.query("SELECT id FROM pms.channex_offer_create_receipts WHERE attempt_id=$1", [
          f.claim.attemptId,
        ])
      ).rows,
    ).toHaveLength(1);
    expect(
      (
        await pool.query("SELECT state FROM pms.channex_offer_create_attempts WHERE id=$1", [
          f.claim.attemptId,
        ])
      ).rows[0].state,
    ).toBe("unresolved");
  });
  it("persists late receipt independently and makes exact concurrent retries idempotent", async () => {
    const f = await receiptFixture();
    const save = await prepareChannexReceiptPersistence(pool, f.correlation, f.response());
    await pool.query(
      "UPDATE platform.jobs SET locked_at=clock_timestamp()-interval '10 minutes' WHERE id=$1",
      [f.input.jobId],
    );
    await pool.query("UPDATE pms.channex_offer_target_intents SET status='failed' WHERE id=$1", [
      f.claim.intentId,
    ]);
    await pool.query("UPDATE pms.channel_connections SET binding_generation=$2 WHERE id=$1", [
      f.correlation.connectionId,
      randomUUID(),
    ]);
    await save();
    await save();
    const results = await Promise.allSettled([save(), save()]);
    expect(results.some((r) => r.status === "fulfilled")).toBe(true);
    for (const result of results)
      if (result.status === "rejected") expect(result.reason.code).toBe("55P03");
    expect(
      (
        await pool.query("SELECT id FROM pms.channex_offer_create_receipts WHERE attempt_id=$1", [
          f.claim.attemptId,
        ])
      ).rows,
    ).toHaveLength(1);
    expect(
      (
        await pool.query("SELECT state FROM pms.channex_offer_create_attempts WHERE id=$1", [
          f.claim.attemptId,
        ])
      ).rows[0].state,
    ).toBe("unresolved");
    expect(
      (
        await pool.query("SELECT active_version FROM pms.channex_offer_targets WHERE id=$1", [
          f.claim.targetId,
        ])
      ).rows[0].active_version,
    ).toBeNull();
  });
  it("rejects changed receipt evidence and wrong original scope without overwriting", async () => {
    const f = await receiptFixture();
    await (
      await prepareChannexReceiptPersistence(pool, f.correlation, f.response())
    )();
    const changed = new Response(JSON.stringify({ data: { id: "different" } }), { status: 201 });
    await expect(
      (await prepareChannexReceiptPersistence(pool, f.correlation, changed))(),
    ).rejects.toThrow("Channex receipt conflict");
    for (const key of [
      "attemptId",
      "jobAttemptId",
      "propertyId",
      "connectionId",
      "workerId",
    ] as const) {
      const bad = { ...f.correlation, [key]: randomUUID() };
      await expect(
        (await prepareChannexReceiptPersistence(pool, bad, f.response()))(),
      ).rejects.toThrow("Channex receipt correlation unavailable");
    }
    await (
      await prepareChannexReceiptPersistence(
        pool,
        { ...f.correlation, receiptId: randomUUID() },
        f.response(),
      )
    )();
    expect(
      (
        await pool.query("SELECT id FROM pms.channex_offer_create_receipts WHERE attempt_id=$1", [
          f.claim.attemptId,
        ])
      ).rows,
    ).toHaveLength(2);
  });
  it("retries a lost persistence commit response without consuming the response again", async () => {
    const f = await receiptFixture();
    let lose = true;
    const lost = interceptRead(async (c, sql) => {
      if (sql === "COMMIT" && lose) {
        lose = false;
        await c.query("COMMIT");
        throw new Error("lost receipt commit");
      }
    });
    const response = f.response();
    const save = await prepareChannexReceiptPersistence(lost, f.correlation, response);
    const receiptId = f.correlation.receiptId;
    f.correlation.receiptId = randomUUID();
    f.correlation.workerId = "changed";
    expect(response.bodyUsed).toBe(true);
    await expect(save()).rejects.toThrow("lost receipt commit");
    expect(await save()).toEqual({ kind: "retained", receiptId });
    expect(
      (
        await pool.query("SELECT id FROM pms.channex_offer_create_receipts WHERE attempt_id=$1", [
          f.claim.attemptId,
        ])
      ).rows,
    ).toEqual([{ id: receiptId }]);
  });
  it("blocks replacement creation when an identified attempt has missing or conflicting receipts", async () => {
    const f = await recordingFixture();
    await recordCreation(pool, f.input, f.selection, {
      attemptId: f.claim.attemptId,
      response: f.response,
    });
    await pool.query("UPDATE pms.channex_offer_target_intents SET status='failed' WHERE id=$1", [
      f.claim.intentId,
    ]);
    const selection = { ...f.selection, operationKey: "replacement" };
    expect(await claimPublishedChannexOfferCreate(pool, f.input, selection)).toEqual({
      kind: "unavailable",
      reason: "creation_reconciliation_required",
    });
    const connectionId = (
      await pool.query("SELECT connection_id FROM pms.channex_offer_targets WHERE id=$1", [
        f.claim.targetId,
      ])
    ).rows[0].connection_id;
    const scope = {
      receiptId: randomUUID(),
      attemptId: f.claim.attemptId,
      jobAttemptId: f.claim.jobAttemptId,
      workerId: f.claim.workerId,
      propertyId: f.scope.propertyId,
      connectionId,
    };
    await insertLateCreationReceipt(
      scope,
      new Response(JSON.stringify(f.response), { status: 201 }),
    );
    const ready = await claimPublishedChannexOfferCreate(pool, f.input, selection);
    expect(ready.kind).toBe("claimed");
    if (ready.kind !== "claimed") throw new Error("claim required");
    // A separate logical target exercises an already identified conflicting history.
    const other = await recordingFixture();
    await recordCreation(pool, other.input, other.selection, {
      attemptId: other.claim.attemptId,
      response: other.response,
    });
    await pool.query("UPDATE pms.channex_offer_target_intents SET status='failed' WHERE id=$1", [
      other.claim.intentId,
    ]);
    const conn = (
      await pool.query("SELECT connection_id FROM pms.channex_offer_targets WHERE id=$1", [
        other.claim.targetId,
      ])
    ).rows[0].connection_id;
    const correlation = {
      ...scope,
      receiptId: randomUUID(),
      attemptId: other.claim.attemptId,
      jobAttemptId: other.claim.jobAttemptId,
      workerId: other.claim.workerId,
      propertyId: other.scope.propertyId,
      connectionId: conn,
    };
    await insertLateCreationReceipt(
      correlation,
      new Response(JSON.stringify(other.response), { status: 201 }),
    );
    await insertLateCreationReceipt(
      { ...correlation, receiptId: randomUUID() },
      new Response(JSON.stringify(createdResponse(other.claim.request.body)), { status: 201 }),
    );
    expect(
      await claimPublishedChannexOfferCreate(pool, other.input, {
        ...other.selection,
        operationKey: "replacement",
      }),
    ).toEqual({ kind: "unavailable", reason: "creation_reconciliation_required" });
    expect(
      (
        await pool.query("SELECT id FROM pms.channex_offer_target_intents WHERE target_id=$1", [
          other.claim.targetId,
        ])
      ).rows,
    ).toHaveLength(1);
  });
  it("invalidates an older claim snapshot when receipt capture commits", async () => {
    const f = await receiptFixture();
    const save = await prepareChannexReceiptPersistence(pool, f.correlation, f.response());
    const reader = await pool.connect();
    try {
      await reader.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
      await reader.query("SELECT id FROM pms.channex_offer_targets WHERE id=$1", [
        f.claim.targetId,
      ]);
      await save();
      await expect(
        reader.query("SELECT id FROM pms.channex_offer_targets WHERE id=$1 FOR UPDATE NOWAIT", [
          f.claim.targetId,
        ]),
      ).rejects.toMatchObject({ code: "40001" });
    } finally {
      await reader.query("ROLLBACK");
      reader.release();
    }
  });
  function providerRoom(
    f: Pick<Awaited<ReturnType<typeof creationFixture>>, "externalRoomTypeId" | "scope">,
  ) {
    return {
      data: {
        type: "room_type",
        id: f.externalRoomTypeId,
        attributes: {
          property_id: f.scope.propertyId,
          room_kind: "room",
          capacity: null,
          occ_adults: 2,
          occ_children: 0,
          occ_infants: 0,
        },
      },
    };
  }
  it("makes no new Channex rate for a room type whose guest limit was lowered, and makes it once it fits (VAY-2696)", async () => {
    const f = await creationFixture();
    const room = providerRoom(f);
    Object.assign(room.data.attributes, { default_occupancy: 1 });
    let created: unknown;
    const create = vi.fn(async (request: { body: unknown }) => {
      created = createdResponse(request.body);
      return new Response(JSON.stringify(created), { status: 201 });
    });
    const get = vi.fn(async (path: string) =>
      path.startsWith("/api/v1/room_types/") ? room : created,
    );
    const limit = (total: number) =>
      pool.query(
        "UPDATE pms.room_types SET occupancy_limits=jsonb_build_object('total',$2::int) WHERE id=$1",
        [f.selection.roomTypeId, total],
      );
    // Its prices are for 2 guests, the room takes 1: Channex isn't asked, and the sync goes on.
    await limit(1);
    expect(await advancePublishedChannexOfferCreates(pool, f.input, { get, create })).toEqual({
      kind: "offer_creates_current",
    });
    expect(get).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
    // Raised again: its rate is made as usual.
    await limit(3);
    expect((await advancePublishedChannexOfferCreates(pool, f.input, { get, create })).kind).toBe(
      "retained",
    );
    expect(create).toHaveBeenCalledOnce();
  });
  it("bootstraps each mapped published offer through retained creation receipts", async () => {
    const f = await creationFixture();
    const room = providerRoom(f);
    Object.assign(room.data.attributes, { default_occupancy: 1 });
    let created: unknown;
    const create = vi.fn(async (request: { body: unknown }) => {
      created = createdResponse(request.body);
      return new Response(JSON.stringify(created), { status: 201 });
    });
    const get = vi.fn(async (path: string) =>
      path.startsWith("/api/v1/room_types/") ? room : created,
    );
    const first = await advancePublishedChannexOfferCreates(pool, f.input, { get, create });
    expect(first.kind).toBe("retained");
    expect(create).toHaveBeenCalledOnce();
    expect((await advancePublishedChannexOfferCreates(pool, f.input, { get, create })).kind).toBe(
      "retained",
    );
    expect(create).toHaveBeenCalledTimes(2);
    expect(await advancePublishedChannexOfferCreates(pool, f.input, { get, create })).toEqual({
      kind: "offer_creates_current",
    });
    expect(create).toHaveBeenCalledTimes(2);
    const result = await pool.query(
      `SELECT t.active_version,i.result_evidence ? 'configuration' AS configured
       FROM pms.channex_offer_targets t
       JOIN pms.channex_offer_target_intents i ON i.target_id=t.id
       WHERE t.property_id=$1`,
      [f.scope.propertyId],
    );
    expect(result.rows).toEqual([
      { active_version: null, configured: true },
      { active_version: null, configured: true },
    ]);
  });
  it("refuses to create an offer without a verified room primary occupancy", async () => {
    const f = await creationFixture();
    const create = vi.fn(async () => new Response("{}", { status: 201 }));
    expect(
      await advancePublishedChannexOfferCreates(pool, f.input, {
        get: async () => providerRoom(f),
        create,
      }),
    ).toEqual({ kind: "unavailable", reason: "primary_occupancy_unavailable" });
    expect(create).not.toHaveBeenCalled();
    expect(
      (
        await pool.query("SELECT 1 FROM pms.channex_offer_targets WHERE property_id=$1", [
          f.scope.propertyId,
        ])
      ).rowCount,
    ).toBe(0);
  });
  it("schedules the scoped Channex job when published pricing changes", async () => {
    const f = await creationFixture();
    const schedule = createPgChannexAriSchedule(url!, f.scope.propertyId);
    try {
      expect(await schedule.enqueue()).toBe(1);
      expect(await schedule.enqueue()).toBe(0);
      await pool.query("UPDATE pms.pricing_v2_heads SET revision=0 WHERE property_id=$1", [
        f.scope.propertyId,
      ]);
      expect(await schedule.enqueue()).toBe(1);
      await pool.query(
        "UPDATE pms.channel_connections SET connection_status='disconnected' WHERE property_id=$1",
        [f.scope.propertyId],
      );
      expect(await schedule.enqueue()).toBe(0);
      await pool.query(
        "UPDATE pms.channel_connections SET connection_status='connected' WHERE property_id=$1",
        [f.scope.propertyId],
      );
      expect(await schedule.enqueue()).toBe(1);
      expect(
        (
          await pool.query(
            `SELECT count(*)::int AS count FROM platform.jobs
         WHERE property_id=$1 AND job_metadata->>'source'='channex-ari-schedule'`,
            [f.scope.propertyId],
          )
        ).rows[0].count,
      ).toBe(3);
    } finally {
      await schedule.close();
    }
  });
  it("continues a persisted offer creation without consuming its retry limit", async () => {
    const f = await creationFixture();
    const prepared = await prepareChannexOfferDispatch(pool, f.input, f.selection);
    if (prepared.kind !== "prepared") throw new Error("dispatch required");
    const progress = await prepared.dispatch({
      getRoom: async () => providerRoom(f),
      create: async (request) =>
        new Response(JSON.stringify(createdResponse(request.body)), { status: 201 }),
    });
    if (progress.kind !== "retained") throw new Error("receipt required");
    const store = createPgPmsChannexManagementWorkerStore({
      connectionString: url!,
      pool,
      ariSyncMutating: false,
      targetState: { async succeed() {}, async fail() {} },
    });
    const job = {
      jobId: f.input.jobId,
      propertyId: f.scope.propertyId,
      correlationId: null,
      attemptNumber: 1,
      maxAttempts: 5,
      input: {
        operationType: "sync_ari" as const,
        commandId: randomUUID(),
        idempotencyKey: randomUUID(),
      },
    };
    await store.continueUpload(
      job,
      {
        ok: false,
        code: "offer_create_retained",
        attemptId: progress.attemptId,
      },
      { workerId: f.input.workerId, now: new Date() },
    );
    expect(
      (
        await pool.query(
          "SELECT status,attempts_count,max_attempts FROM platform.jobs WHERE id=$1",
          [f.input.jobId],
        )
      ).rows[0],
    ).toEqual({ status: "pending", attempts_count: 1, max_attempts: 6 });
  });
  it("retries a released preflight attempt once room metadata is corrected", async () => {
    const f = await creationFixture();
    const validRoom = providerRoom(f);
    Object.assign(validRoom.data.attributes, { default_occupancy: 1 });
    let reads = 0;
    const get = async () => {
      reads += 1;
      return reads === 2
        ? { ...validRoom, data: { ...validRoom.data, id: randomUUID() } }
        : validRoom;
    };
    const create = vi.fn(
      async (request: { body: unknown }) =>
        new Response(JSON.stringify(createdResponse(request.body)), { status: 201 }),
    );
    expect(await advancePublishedChannexOfferCreates(pool, f.input, { get, create })).toEqual({
      kind: "unavailable",
      reason: "creation_preflight_unavailable",
    });
    expect(create).not.toHaveBeenCalled();
    expect(
      (
        await pool.query(
          `SELECT a.state FROM pms.channex_offer_create_attempts a
       JOIN pms.channex_offer_targets t ON t.id=a.target_id WHERE t.property_id=$1`,
          [f.scope.propertyId],
        )
      ).rows,
    ).toEqual([{ state: "released" }]);
    expect((await advancePublishedChannexOfferCreates(pool, f.input, { get, create })).kind).toBe(
      "retained",
    );
    expect(create).toHaveBeenCalledOnce();
  });
  it("uses a new intent when occupancy changes after a released preflight", async () => {
    const f = await creationFixture();
    const room = providerRoom(f);
    Object.assign(room.data.attributes, { default_occupancy: 1 });
    let reads = 0;
    const get = async () => {
      reads += 1;
      return reads === 2 ? { ...room, data: { ...room.data, id: randomUUID() } } : room;
    };
    const create = vi.fn(
      async (request: { body: unknown }) =>
        new Response(JSON.stringify(createdResponse(request.body)), { status: 201 }),
    );
    expect(await advancePublishedChannexOfferCreates(pool, f.input, { get, create })).toEqual({
      kind: "unavailable",
      reason: "creation_preflight_unavailable",
    });
    Object.assign(room.data.attributes, { default_occupancy: 2 });
    expect((await advancePublishedChannexOfferCreates(pool, f.input, { get, create })).kind).toBe(
      "retained",
    );
    expect(create).toHaveBeenCalledOnce();
    expect(
      (
        await pool.query(
          `SELECT status FROM pms.channex_offer_target_intents i
       JOIN pms.channex_offer_targets t ON t.id=i.target_id
       WHERE t.property_id=$1 ORDER BY status`,
          [f.scope.propertyId],
        )
      ).rows,
    ).toEqual([{ status: "failed" }, { status: "pending" }]);
  });
  it("creates a replacement when the active offer has an older binding", async () => {
    const f = await creationFixture();
    const reserved = await reservePublishedChannexOfferTarget(pool, f.input, f.selection);
    if (reserved.kind !== "reserved") throw new Error("reservation required");
    const binding = (
      await pool.query(
        "SELECT binding_generation FROM pms.channel_connections WHERE property_id=$1",
        [f.scope.propertyId],
      )
    ).rows[0].binding_generation as string;
    await pool.query(
      `INSERT INTO pms.channex_offer_target_versions
       (target_id,version,intent_id,binding_generation,external_property_id,
        external_room_type_id,external_rate_plan_id,configuration,readback_evidence)
       VALUES($1,$2,$3,$4,$5,$6,$7,'{"meal_type":"room_only"}','{"verified":true}')`,
      [
        reserved.targetId,
        reserved.version,
        reserved.intentId,
        binding,
        f.scope.propertyId,
        f.externalRoomTypeId,
        randomUUID(),
      ],
    );
    const seed = await pool.connect();
    try {
      // Seed a prior active version; production reaches this state only after full ARI readback.
      await seed.query("SET session_replication_role=replica");
      await seed.query("UPDATE pms.channex_offer_target_intents SET status='sealed' WHERE id=$1", [
        reserved.intentId,
      ]);
    } finally {
      await seed.query("SET session_replication_role=origin");
      seed.release();
    }
    await pool.query("UPDATE pms.channex_offer_targets SET active_version=$2 WHERE id=$1", [
      reserved.targetId,
      reserved.version,
    ]);
    await pool.query(
      "UPDATE pms.channel_connections SET binding_generation=gen_random_uuid() WHERE property_id=$1",
      [f.scope.propertyId],
    );
    const room = providerRoom(f);
    Object.assign(room.data.attributes, { default_occupancy: 1 });
    const create = vi.fn(
      async (request: { body: unknown }) =>
        new Response(JSON.stringify(createdResponse(request.body)), { status: 201 }),
    );
    const result = await advancePublishedChannexOfferCreates(pool, f.input, {
      get: async () => room,
      create,
    });
    expect(result.kind).toBe("retained");
    expect(create).toHaveBeenCalledOnce();
    expect(
      (
        await pool.query("SELECT active_version FROM pms.channex_offer_targets WHERE id=$1", [
          reserved.targetId,
        ])
      ).rows[0].active_version,
    ).toBe(reserved.version);
  });
  it("reconciles a definitive create receipt across mapping changes and a return to the original mapping", async () => {
    const f = await creationFixture();
    let externalRoomTypeId = f.externalRoomTypeId;
    let created: unknown;
    const create = vi.fn(async (request: { body: unknown }) => {
      created = createdResponse(request.body);
      return new Response(JSON.stringify(created), { status: 201 });
    });
    const get = async (path: string) => {
      if (!path.startsWith("/api/v1/room_types/")) return created;
      const room = providerRoom(f);
      room.data.id = externalRoomTypeId;
      Object.assign(room.data.attributes, { default_occupancy: 1 });
      return room;
    };
    expect((await advancePublishedChannexOfferCreates(pool, f.input, { get, create })).kind).toBe(
      "retained",
    );
    externalRoomTypeId = randomUUID();
    await pool.query(
      "UPDATE pms.channel_room_type_mappings SET external_room_type_id=$2 WHERE property_id=$1",
      [f.scope.propertyId, externalRoomTypeId],
    );
    expect((await advancePublishedChannexOfferCreates(pool, f.input, { get, create })).kind).toBe(
      "retained",
    );
    externalRoomTypeId = f.externalRoomTypeId;
    await pool.query(
      "UPDATE pms.channel_room_type_mappings SET external_room_type_id=$2 WHERE property_id=$1",
      [f.scope.propertyId, externalRoomTypeId],
    );
    expect((await advancePublishedChannexOfferCreates(pool, f.input, { get, create })).kind).toBe(
      "retained",
    );
    expect(create).toHaveBeenCalledTimes(3);
    expect(
      (
        await pool.query(
          `SELECT count(*)::int AS count FROM pms.channex_offer_target_intents i
       JOIN pms.channex_offer_targets t ON t.id=i.target_id
       WHERE t.property_id=$1 AND i.status='failed'`,
          [f.scope.propertyId],
        )
      ).rows[0].count,
    ).toBe(2);
  });
  it("holds a stale create when the original provider outcome is ambiguous", async () => {
    const f = await creationFixture();
    let externalRoomTypeId = f.externalRoomTypeId;
    const get = async () => {
      const room = providerRoom(f);
      room.data.id = externalRoomTypeId;
      Object.assign(room.data.attributes, { default_occupancy: 1 });
      return room;
    };
    const create = vi.fn(async () => {
      throw new Error("provider timeout");
    });
    expect(await advancePublishedChannexOfferCreates(pool, f.input, { get, create })).toEqual({
      kind: "unavailable",
      reason: "creation_reconciliation_required",
    });
    externalRoomTypeId = randomUUID();
    await pool.query(
      "UPDATE pms.channel_room_type_mappings SET external_room_type_id=$2 WHERE property_id=$1",
      [f.scope.propertyId, externalRoomTypeId],
    );
    expect(await advancePublishedChannexOfferCreates(pool, f.input, { get, create })).toEqual({
      kind: "unavailable",
      reason: "stale_creation_requires_reconciliation",
    });
    expect(create).toHaveBeenCalledOnce();
  });
  it("retires a definitive pending create when its room mapping is disabled", async () => {
    const f = await creationFixture();
    const room = providerRoom(f);
    Object.assign(room.data.attributes, { default_occupancy: 1 });
    let created: unknown;
    const create = vi.fn(async (request: { body: unknown }) => {
      created = createdResponse(request.body);
      return new Response(JSON.stringify(created), { status: 201 });
    });
    const get = async (path: string) => (path.startsWith("/api/v1/room_types/") ? room : created);
    expect((await advancePublishedChannexOfferCreates(pool, f.input, { get, create })).kind).toBe(
      "retained",
    );
    await pool.query(
      "UPDATE pms.channel_room_type_mappings SET status='disabled' WHERE property_id=$1",
      [f.scope.propertyId],
    );
    expect(await advancePublishedChannexOfferCreates(pool, f.input, { get, create })).toEqual({
      kind: "offer_creates_current",
    });
    expect(await activatePublishedChannexOffers(pool, f.input)).toEqual({ kind: "no_targets" });
    expect(create).toHaveBeenCalledOnce();
    expect(
      (
        await pool.query(
          `SELECT i.status FROM pms.channex_offer_target_intents i
       JOIN pms.channex_offer_targets t ON t.id=i.target_id
       WHERE t.property_id=$1`,
          [f.scope.propertyId],
        )
      ).rows,
    ).toEqual([{ status: "failed" }]);
  });
  it("replays a saved-offer creation receipt without creating a second Channex rate", async () => {
    const f = await creationFixture("10000", true);
    const selection = f.selection;
    const job = {
      ...f.input,
      propertyId: f.scope.propertyId,
      correlationId: null,
      maxAttempts: 3,
      input: {
        commandId: randomUUID(),
        idempotencyKey: randomUUID(),
        operationType: "provision" as const,
        publishedOffer: {
          roomTypeId: selection.roomTypeId,
          offerId: selection.offerId,
          publicationRevision: 1,
          primaryOccupancy: 1,
        },
      },
    };
    let created: unknown;
    const create = vi.fn(async (request: { body: unknown }) => {
      created = createdResponse(request.body);
      return new Response(JSON.stringify(created), { status: 201 });
    });
    const get = vi.fn(async (path: string) =>
      path.includes("/room_types/") ? providerRoom(f) : created,
    );
    expect(
      await bootstrapPublishedChannexOffer(pool, job, f.input.workerId, { get, create }),
    ).toMatchObject({ kind: "creation_retained" });
    expect(create).toHaveBeenCalledOnce();
    expect(
      await bootstrapPublishedChannexOffer(pool, job, f.input.workerId, { get, create }),
    ).toEqual({ kind: "ready" });
    expect(create).toHaveBeenCalledOnce();
    expect(
      (
        await pool.query(
          `SELECT count(*)::int AS count FROM pms.channex_offer_create_receipts receipt
       JOIN pms.channex_offer_create_attempts attempt ON attempt.id=receipt.attempt_id
       JOIN pms.channex_offer_targets target ON target.id=attempt.target_id
       WHERE target.property_id=$1`,
          [f.scope.propertyId],
        )
      ).rows[0].count,
    ).toBe(1);
  });
  it("dispatches once through fresh checks and retains a simulated create response", async () => {
    const f = await creationFixture();
    const prepared = await prepareChannexOfferDispatch(pool, f.input, f.selection);
    if (prepared.kind !== "prepared") throw new Error("dispatch required");
    const getRoom = vi.fn(async () => providerRoom(f));
    const create = vi.fn(
      async (request: { body: unknown }) =>
        new Response(JSON.stringify(createdResponse(request.body)), { status: 201 }),
    );
    const first = prepared.dispatch({ getRoom, create });
    expect(await prepared.dispatch({ getRoom, create })).toEqual({
      kind: "unavailable",
      reason: "dispatch_already_used",
    });
    const result = await first;
    expect(result.kind).toBe("retained");
    expect(getRoom).toHaveBeenCalledOnce();
    expect(create).toHaveBeenCalledOnce();
    if (result.kind !== "retained") throw new Error("receipt required");
    expect(
      (
        await pool.query("SELECT id FROM pms.channex_offer_create_receipts WHERE attempt_id=$1", [
          result.attemptId,
        ])
      ).rows,
    ).toHaveLength(1);
    expect(
      (
        await pool.query("SELECT state FROM pms.channex_offer_create_attempts WHERE id=$1", [
          result.attemptId,
        ])
      ).rows[0].state,
    ).toBe("unresolved");
    expect((await prepareChannexOfferDispatch(pool, f.input, f.selection)).kind).toBe(
      "unavailable",
    );
  });
  it("does not send after authority changes during provider preflight", async () => {
    const f = await creationFixture();
    const prepared = await prepareChannexOfferDispatch(pool, f.input, f.selection);
    if (prepared.kind !== "prepared") throw new Error("dispatch required");
    const create = vi.fn(async () => new Response("{}", { status: 201 }));
    const result = await prepared.dispatch({
      getRoom: async () => {
        await pool.query(
          "UPDATE platform.jobs SET locked_at=clock_timestamp()-interval '10 minutes' WHERE id=$1",
          [f.input.jobId],
        );
        return providerRoom(f);
      },
      create,
    });
    expect(result).toEqual({ kind: "unavailable", reason: "lease_unavailable" });
    expect(create).not.toHaveBeenCalled();
    expect(await transportReceipts(f.scope.propertyId)).toEqual([]);
  });
  it("holds an ambiguous create failure without allowing another dispatch", async () => {
    const f = await creationFixture();
    const prepared = await prepareChannexOfferDispatch(pool, f.input, f.selection);
    if (prepared.kind !== "prepared") throw new Error("dispatch required");
    const create = vi.fn(async () => {
      throw new Error("private provider failure");
    });
    const ports = { getRoom: async () => providerRoom(f), create };
    expect(await prepared.dispatch(ports)).toEqual({
      kind: "unavailable",
      reason: "creation_reconciliation_required",
    });
    expect(await prepared.dispatch(ports)).toEqual({
      kind: "unavailable",
      reason: "dispatch_already_used",
    });
    expect(create).toHaveBeenCalledOnce();
    expect(await transportReceipts(f.scope.propertyId)).toEqual([transportEnvelope]);
    expect((await prepareChannexOfferDispatch(pool, f.input, f.selection)).kind).toBe(
      "unavailable",
    );
  });
  it("simulates room preflight, one creation, durable identity and configuration readback", async () => {
    const f = await creationFixture();
    const identity = {
      externalPropertyId: f.scope.propertyId,
      externalRoomTypeId: f.externalRoomTypeId,
    };
    const room = f.snapshot.rooms[0];
    await verifyChannexOfferRoom(room, identity, async () => ({
      data: {
        type: "room_type",
        id: f.externalRoomTypeId,
        attributes: {
          property_id: f.scope.propertyId,
          room_kind: "room",
          capacity: null,
          occ_adults: 2,
          occ_children: 0,
          occ_infants: 0,
        },
      },
    }));
    const claim = await claimPublishedChannexOfferCreate(pool, f.input, f.selection);
    if (claim.kind !== "claimed") throw new Error("claim required");
    const send = vi.fn(async (_method: string, _path: string, _body: unknown) =>
      createdResponse(claim.request.body),
    );
    const response = await send(claim.request.method, claim.request.path, claim.request.body);
    const receipt = { attemptId: claim.attemptId, response };
    const result = await recordCreation(pool, f.input, f.selection, receipt);
    expect(result).toEqual({
      kind: "identified",
      attemptId: claim.attemptId,
      externalRatePlanId: response.data.id,
    });
    expect(await recordCreation(pool, f.input, f.selection, receipt)).toEqual(result);
    await expect(
      verifyChannexOfferConfiguration(
        room,
        "flex",
        1,
        { ...identity, externalRatePlanId: response.data.id },
        async () => response,
      ),
    ).resolves.toMatchObject({
      ...identity,
      externalRatePlanId: response.data.id,
      mealType: "room_only",
    });
    expect(send).toHaveBeenCalledTimes(1);
    expect(
      (
        await pool.query("SELECT active_version FROM pms.channex_offer_targets WHERE id=$1", [
          claim.targetId,
        ])
      ).rows[0].active_version,
    ).toBeNull();
    expect(
      (
        await pool.query("SELECT 1 FROM pms.channex_offer_target_versions WHERE target_id=$1", [
          claim.targetId,
        ])
      ).rowCount,
    ).toBe(0);
    const publicRead = await f.serviceRead();
    expect(publicRead).not.toHaveProperty("identification");
    expect(publicRead).not.toHaveProperty("configurationIdentity");
    const changed = createdResponse(claim.request.body);
    expect(
      await recordCreation(pool, f.input, f.selection, {
        attemptId: claim.attemptId,
        response: changed,
      }),
    ).toEqual({ kind: "unavailable", reason: "creation_identity_conflict" });
  });
  it("rejects malformed, contradictory or wrong-scope creation responses", async () => {
    const f = await recordingFixture(),
      response = f.response;
    for (const bad of [
      null,
      {},
      { data: { ...response.data, type: "room_type" } },
      { data: { ...response.data, attributes: { ...response.data.attributes, id: "other" } } },
      { data: { ...response.data, relationships: { property: { data: null } } } },
      { data: { ...response.data, attributes: { ...response.data.attributes, property_id: "" } } },
    ])
      await expect(
        recordCreation(pool, f.input, f.selection, { attemptId: f.claim.attemptId, response: bad }),
      ).rejects.toThrow();
    response.data.attributes.room_type_id = "other";
    expect(
      await recordCreation(pool, f.input, f.selection, { attemptId: f.claim.attemptId, response }),
    ).toEqual({ kind: "unavailable", reason: "creation_identity_mismatch" });
    expect(
      (
        await pool.query("SELECT state FROM pms.channex_offer_create_attempts WHERE id=$1", [
          f.claim.attemptId,
        ])
      ).rows[0].state,
    ).toBe("unresolved");
  });
  it("captures primitive identity before asynchronous work and accepts relationship-only scope", async () => {
    const f = await recordingFixture(),
      response = f.response,
      id = response.data.id;
    delete response.data.attributes.property_id;
    delete response.data.attributes.room_type_id;
    Object.assign(response.data, {
      relationships: {
        property: { data: { id: f.scope.propertyId } },
        room_type: { data: { id: f.externalRoomTypeId } },
      },
    });
    const changing = interceptRead(async () => {
      response.data.id = randomUUID();
      response.data.attributes.id = response.data.id;
    });
    expect(
      await recordCreation(changing, f.input, f.selection, {
        attemptId: f.claim.attemptId,
        response,
      }),
    ).toEqual({ kind: "identified", attemptId: f.claim.attemptId, externalRatePlanId: id });
  });
  it("does not identify stale attempts or claim a rate retained by another owner", async () => {
    const f = await recordingFixture(),
      receipt = { attemptId: f.claim.attemptId, response: f.response };
    expect(
      await recordCreation(pool, f.input, f.selection, { ...receipt, attemptId: randomUUID() }),
    ).toEqual({ kind: "unavailable", reason: "creation_attempt_unavailable" });
    await pool.query(
      "SELECT pms.claim_channex_external_rate(id,$2,'legacy',$3,'[]') FROM pms.channel_connections WHERE property_id=$1",
      [f.scope.propertyId, f.response.data.id, randomUUID()],
    );
    await expect(recordCreation(pool, f.input, f.selection, receipt)).rejects.toMatchObject({
      code: "23514",
    });
    await pool.query(
      "UPDATE pms.channel_room_type_mappings SET external_room_type_id=$2 WHERE property_id=$1",
      [f.scope.propertyId, randomUUID()],
    );
    expect(await recordCreation(pool, f.input, f.selection, receipt)).toEqual({
      kind: "unavailable",
      reason: "creation_attempt_unavailable",
    });
    await pool.query(
      "UPDATE pms.channel_connections SET binding_generation=gen_random_uuid() WHERE property_id=$1",
      [f.scope.propertyId],
    );
    expect(await recordCreation(pool, f.input, f.selection, receipt)).toEqual({
      kind: "unavailable",
      reason: "operation_conflict",
    });
    expect(
      (
        await pool.query("SELECT state FROM pms.channex_offer_create_attempts WHERE id=$1", [
          f.claim.attemptId,
        ])
      ).rows[0].state,
    ).toBe("unresolved");
  });
  it("holds ambiguous simulated transport and late unauthorized receipts", async () => {
    const f = await recordingFixture();
    const send = vi.fn(async () => {
      throw new Error("provider timeout");
    });
    await expect(send()).rejects.toThrow("provider timeout");
    expect(await claimPublishedChannexOfferCreate(pool, f.input, f.selection)).toEqual({
      kind: "unavailable",
      reason: "creation_reconciliation_required",
    });
    expect(send).toHaveBeenCalledTimes(1);
    await pool.query(
      "UPDATE platform.jobs SET locked_at=clock_timestamp()-interval '6 minutes' WHERE id=$1",
      [f.input.jobId],
    );
    expect(
      await recordCreation(pool, f.input, f.selection, {
        attemptId: f.claim.attemptId,
        response: f.response,
      }),
    ).toEqual({ kind: "unavailable", reason: "lease_unavailable" });
    expect(
      (
        await pool.query("SELECT state FROM pms.channex_offer_create_attempts WHERE id=$1", [
          f.claim.attemptId,
        ])
      ).rows[0].state,
    ).toBe("unresolved");
  });
  it("retains original creation correlation after the job is reclaimed", async () => {
    const f = await creationFixture();
    const claim = await claimPublishedChannexOfferCreate(pool, f.input, f.selection);
    if (claim.kind !== "claimed") throw new Error("claim required");
    const original = (
      await pool.query(
        "SELECT id,worker_id FROM platform.job_attempts WHERE job_id=$1 AND attempt_number=1",
        [f.input.jobId],
      )
    ).rows[0];
    expect(claim.jobAttemptId).toBe(original.id);
    expect(claim.workerId).toBe(original.worker_id);
    await pool.query(
      "UPDATE platform.job_attempts SET status='timed_out',finished_at=now() WHERE id=$1",
      [original.id],
    );
    await pool.query(
      "INSERT INTO platform.job_attempts(job_id,attempt_number,worker_id) VALUES($1,2,'replacement')",
      [f.input.jobId],
    );
    await pool.query(
      "UPDATE platform.jobs SET attempts_count=2,locked_by='replacement',locked_at=clock_timestamp() WHERE id=$1",
      [f.input.jobId],
    );
    expect(
      await claimPublishedChannexOfferCreate(
        pool,
        { ...f.input, attemptNumber: 2, workerId: "replacement" },
        f.selection,
      ),
    ).toEqual({ kind: "unavailable", reason: "creation_reconciliation_required" });
    expect(
      (
        await pool.query(
          "SELECT job_attempt_id,worker_id FROM pms.channex_offer_create_attempts WHERE id=$1",
          [claim.attemptId],
        )
      ).rows[0],
    ).toEqual({ job_attempt_id: original.id, worker_id: original.worker_id });
  });
  it("claims only a fresh creation and persists the derived closed request before return", async () => {
    const f = await creationFixture();
    const result = await claimPublishedChannexOfferCreate(pool, f.input, f.selection);
    expect(result.kind).toBe("claimed");
    if (result.kind !== "claimed") throw new Error("claim required");
    expect(result.request).toEqual({
      method: "POST",
      path: "/api/v1/rate_plans",
      body: {
        rate_plan: {
          property_id: f.scope.propertyId,
          room_type_id: f.externalRoomTypeId,
          title: `Vayada offer ${result.targetId} v1`,
          currency: "EUR",
          meal_type: "room_only",
          sell_mode: "per_person",
          rate_mode: "manual",
          parent_rate_plan_id: null,
          inherit_rate: false,
          inherit_stop_sell: false,
          auto_rate_settings: null,
          options: [
            { occupancy: 1, is_primary: true },
            { occupancy: 2, is_primary: false },
          ],
          stop_sell: Array(7).fill(true),
        },
      },
    });
    const stored = (
      await pool.query("SELECT * FROM pms.channex_offer_create_attempts WHERE id=$1", [
        result.attemptId,
      ])
    ).rows[0];
    expect(stored).toMatchObject({
      intent_id: result.intentId,
      target_id: result.targetId,
      version: "1",
      binding_generation: result.bindingGeneration,
      state: "unresolved",
      external_rate_plan_id: null,
      request_body: result.request.body,
      job_attempt_id: result.jobAttemptId,
      worker_id: result.workerId,
    });
    expect(await claimPublishedChannexOfferCreate(pool, f.input, f.selection)).toEqual({
      kind: "unavailable",
      reason: "creation_reconciliation_required",
    });
    expect(await reservePublishedChannexOfferTarget(pool, f.input, f.selection)).toEqual({
      kind: "reserved",
      targetId: result.targetId,
      intentId: result.intentId,
      version: "1",
    });
    const read = await f.serviceRead();
    expect(read).not.toHaveProperty("createClaim");
    await pool.query(
      "UPDATE pms.channex_offer_create_attempts SET state='identified',external_rate_plan_id=$2 WHERE id=$1",
      [result.attemptId, randomUUID()],
    );
    expect(await claimPublishedChannexOfferCreate(pool, f.input, f.selection)).toEqual({
      kind: "unavailable",
      reason: "creation_already_identified",
    });
  });
  it("requires an active mapping scoped to this property, connection and room", async () => {
    const f = await creationFixture();
    // A valid mapping on another property does not satisfy this selection.
    await creationFixture();
    for (const status of ["disabled", "stale"]) {
      await pool.query("UPDATE pms.channel_room_type_mappings SET status=$2 WHERE property_id=$1", [
        f.scope.propertyId,
        status,
      ]);
      expect(await claimPublishedChannexOfferCreate(pool, f.input, f.selection)).toEqual({
        kind: "unavailable",
        reason: "room_mapping_unavailable",
      });
    }
    await pool.query("DELETE FROM pms.channel_room_type_mappings WHERE property_id=$1", [
      f.scope.propertyId,
    ]);
    expect(await claimPublishedChannexOfferCreate(pool, f.input, f.selection)).toEqual({
      kind: "unavailable",
      reason: "room_mapping_unavailable",
    });
    expect(
      (
        await pool.query("SELECT 1 FROM pms.channex_offer_targets WHERE property_id=$1", [
          f.scope.propertyId,
        ])
      ).rowCount,
    ).toBe(0);
  });
  it("does not reuse a pending proposal after primary or binding changes", async () => {
    const f = await creationFixture();
    await reservePublishedChannexOfferTarget(pool, f.input, f.selection);
    expect(
      await claimPublishedChannexOfferCreate(pool, f.input, {
        ...f.selection,
        primaryOccupancy: 2,
      }),
    ).toEqual({ kind: "unavailable", reason: "operation_conflict" });
    await pool.query(
      "UPDATE pms.channel_connections SET binding_generation=gen_random_uuid() WHERE property_id=$1",
      [f.scope.propertyId],
    );
    expect(await claimPublishedChannexOfferCreate(pool, f.input, f.selection)).toEqual({
      kind: "unavailable",
      reason: "operation_conflict",
    });
    expect(
      (
        await pool.query(
          `SELECT 1 FROM pms.channex_offer_create_attempts a JOIN pms.channex_offer_targets t ON t.id=a.target_id WHERE t.property_id=$1`,
          [f.scope.propertyId],
        )
      ).rowCount,
    ).toBe(0);
  });
  it("allows at most one concurrent fresh claim and holds later retries", async () => {
    const f = await creationFixture();
    const results = await Promise.allSettled([
      claimPublishedChannexOfferCreate(pool, f.input, f.selection),
      claimPublishedChannexOfferCreate(pool, f.input, f.selection),
    ]);
    expect(
      results.filter((r) => r.status === "fulfilled" && r.value.kind === "claimed"),
    ).toHaveLength(1);
    for (const result of results) {
      if (result.status === "rejected") expect(["40001", "55P03"]).toContain(result.reason.code);
      else if (result.value.kind !== "claimed")
        expect(result.value).toEqual({
          kind: "unavailable",
          reason: "creation_reconciliation_required",
        });
    }
    expect(await claimPublishedChannexOfferCreate(pool, f.input, f.selection)).toEqual({
      kind: "unavailable",
      reason: "creation_reconciliation_required",
    });
    expect(
      (
        await pool.query(
          `SELECT 1 FROM pms.channex_offer_create_attempts a JOIN pms.channex_offer_targets t ON t.id=a.target_id WHERE t.property_id=$1`,
          [f.scope.propertyId],
        )
      ).rowCount,
    ).toBe(1);
  });
  it("holds a replacement intent while an older create remains unresolved", async () => {
    const f = await creationFixture();
    const first = await claimPublishedChannexOfferCreate(pool, f.input, f.selection);
    if (first.kind !== "claimed") throw new Error("claim required");
    await pool.query("UPDATE pms.channex_offer_target_intents SET status='failed' WHERE id=$1", [
      first.intentId,
    ]);
    expect(
      await claimPublishedChannexOfferCreate(pool, f.input, {
        ...f.selection,
        operationKey: "replacement",
      }),
    ).toEqual({ kind: "unavailable", reason: "creation_reconciliation_required" });
    expect(
      (
        await pool.query("SELECT id FROM pms.channex_offer_target_intents WHERE target_id=$1", [
          first.targetId,
        ])
      ).rows,
    ).toEqual([{ id: first.intentId }]);
    expect(
      (
        await pool.query("SELECT state FROM pms.channex_offer_create_attempts WHERE id=$1", [
          first.attemptId,
        ])
      ).rows[0],
    ).toEqual({ state: "unresolved" });
  });
  it("retains unresolved creation after the commit response is lost", async () => {
    const f = await creationFixture();
    const lostReply = interceptRead(async (c, sql) => {
      if (sql === "COMMIT") {
        await c.query("COMMIT");
        throw new Error("lost commit reply");
      }
    });
    await expect(claimPublishedChannexOfferCreate(lostReply, f.input, f.selection)).rejects.toThrow(
      "lost commit reply",
    );
    expect(await claimPublishedChannexOfferCreate(pool, f.input, f.selection)).toEqual({
      kind: "unavailable",
      reason: "creation_reconciliation_required",
    });
  });
  it("rolls back a new attempt and its intent when authority expires before commit", async () => {
    const f = await creationFixture();
    await pool.query(
      "UPDATE platform.jobs SET locked_at=clock_timestamp()-interval '298 seconds' WHERE id=$1",
      [f.input.jobId],
    );
    let reached = false;
    const delayed = interceptRead(async (c, sql) => {
      if (!reached && sql.includes("INSERT INTO pms.channex_offer_create_attempts")) {
        reached = true;
        await c.query(
          "SELECT pg_sleep(GREATEST(0,extract(epoch FROM locked_at+interval '5 minutes'-clock_timestamp()))+0.02) FROM platform.jobs WHERE id=$1",
          [f.input.jobId],
        );
      }
    });
    expect(await claimPublishedChannexOfferCreate(delayed, f.input, f.selection)).toEqual({
      kind: "unavailable",
      reason: "lease_unavailable",
    });
    expect(reached).toBe(true);
    expect(
      (
        await pool.query("SELECT 1 FROM pms.channex_offer_targets WHERE property_id=$1", [
          f.scope.propertyId,
        ])
      ).rowCount,
    ).toBe(0);
  });
  it("reserves current offer work idempotently without activating and rejects conflicting work", async () => {
    const f = await serviceFixture();
    await f.publish();
    const selection = {
      roomTypeId: f.snapshot.rooms[0].roomTypeId,
      offerId: "flex",
      operationKey: "setup-1",
      primaryOccupancy: 1,
    };
    const result = await reservePublishedChannexOfferTarget(pool, f.input, selection);
    expect(result).toMatchObject({ kind: "reserved", version: "1" });
    expect(await reservePublishedChannexOfferTarget(pool, f.input, selection)).toEqual(result);
    const rows = (
      await pool.query(
        `SELECT t.active_version,i.proposal,c.binding_generation
      FROM pms.channex_offer_targets t JOIN pms.channex_offer_target_intents i ON i.target_id=t.id
      JOIN pms.channel_connections c ON c.id=t.connection_id WHERE t.property_id=$1`,
        [f.scope.propertyId],
      )
    ).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      active_version: null,
      proposal: {
        publicationRevision: 1,
        sources: f.sources,
        room: f.snapshot.rooms[0],
        bindingGeneration: rows[0].binding_generation,
        offerId: "flex",
        primaryOccupancy: 1,
        providerConfiguration: {
          sell_mode: "per_person",
          rate_mode: "manual",
          currency: "EUR",
          meal_type: "room_only",
          options: [
            { occupancy: 1, is_primary: true },
            { occupancy: 2, is_primary: false },
          ],
          stop_sell: Array(7).fill(true),
        },
      },
    });
    expect(
      await reservePublishedChannexOfferTarget(pool, f.input, {
        ...selection,
        operationKey: "setup-2",
      }),
    ).toEqual({ kind: "unavailable", reason: "pending_conflict" });
    expect(
      await reservePublishedChannexOfferTarget(pool, f.input, {
        ...selection,
        primaryOccupancy: 2,
      }),
    ).toEqual({ kind: "unavailable", reason: "operation_conflict" });
    await pool.query(
      "UPDATE pms.channel_connections SET binding_generation=gen_random_uuid() WHERE property_id=$1",
      [f.scope.propertyId],
    );
    expect(await reservePublishedChannexOfferTarget(pool, f.input, selection)).toEqual({
      kind: "unavailable",
      reason: "operation_conflict",
    });
  });
  it("does not reserve invalid or unauthorized selections", async () => {
    const f = await serviceFixture();
    await f.publish();
    const selection = {
      roomTypeId: f.snapshot.rooms[0].roomTypeId,
      offerId: "flex",
      operationKey: "setup",
      primaryOccupancy: 1,
    };
    for (const changed of [{ offerId: "missing" }, { roomTypeId: randomUUID() }])
      expect(
        await reservePublishedChannexOfferTarget(pool, f.input, { ...selection, ...changed }),
      ).toEqual({ kind: "unavailable", reason: "selection_unavailable" });
    for (const primaryOccupancy of [
      undefined,
      null,
      "1",
      0,
      -1,
      1.5,
      3,
      Number.MAX_SAFE_INTEGER + 1,
    ])
      expect(
        await reservePublishedChannexOfferTarget(pool, f.input, {
          ...selection,
          primaryOccupancy: primaryOccupancy as number,
        }),
      ).toEqual({ kind: "unavailable", reason: "invalid_primary_occupancy" });
    expect(
      await reservePublishedChannexOfferTarget(pool, f.input, { ...selection, operationKey: " " }),
    ).toEqual({ kind: "unavailable", reason: "invalid_selection" });
    expect(
      await reservePublishedChannexOfferTarget(pool, { ...f.input, workerId: "wrong" }, selection),
    ).toEqual({ kind: "unavailable", reason: "lease_unavailable" });
    expect(
      (
        await pool.query("SELECT 1 FROM pms.channex_offer_targets WHERE property_id=$1", [
          f.scope.propertyId,
        ])
      ).rowCount,
    ).toBe(0);
  });
  it("rolls back target and intent when authority expires during reservation", async () => {
    const f = await serviceFixture();
    await f.publish();
    await pool.query(
      "UPDATE platform.jobs SET locked_at=clock_timestamp()-interval '298 seconds' WHERE id=$1",
      [f.input.jobId],
    );
    let reached = false;
    const intercepted = interceptRead(async (c, sql) => {
      if (!reached && sql.includes("INSERT INTO pms.channex_offer_target_intents")) {
        reached = true;
        await c.query(
          "SELECT pg_sleep(GREATEST(0,extract(epoch FROM locked_at+interval '5 minutes'-clock_timestamp()))+0.02) FROM platform.jobs WHERE id=$1",
          [f.input.jobId],
        );
      }
    });
    expect(
      await reservePublishedChannexOfferTarget(intercepted, f.input, {
        roomTypeId: f.snapshot.rooms[0].roomTypeId,
        offerId: "flex",
        operationKey: "expires",
        primaryOccupancy: 1,
      }),
    ).toEqual({ kind: "unavailable", reason: "lease_unavailable" });
    expect(reached).toBe(true);
    expect(
      (
        await pool.query("SELECT 1 FROM pms.channex_offer_targets WHERE property_id=$1", [
          f.scope.propertyId,
        ])
      ).rowCount,
    ).toBe(0);
  });
  it("does not reserve an unavailable provider configuration", async () => {
    const f = await serviceFixture(101, 101);
    await f.publish();
    expect(
      await reservePublishedChannexOfferTarget(pool, f.input, {
        roomTypeId: f.snapshot.rooms[0].roomTypeId,
        offerId: "flex",
        operationKey: "oversized",
        primaryOccupancy: 1,
      }),
    ).toEqual({ kind: "unavailable", reason: "candidate_limit" });
    expect(
      (
        await pool.query("SELECT 1 FROM pms.channex_offer_targets WHERE property_id=$1", [
          f.scope.propertyId,
        ])
      ).rowCount,
    ).toBe(0);
  });
  it("prepares exact nightly candidates from verified publication and retains evidence", async () => {
    const f = await serviceFixture();
    await f.publish();
    const selection = {
      roomTypeId: f.snapshot.rooms[0].roomTypeId,
      offerId: "flex",
      date: "2026-10-01",
    };
    const result = await preparePublishedChannexNightPrices(pool, f.input, selection);
    expect(result).toMatchObject({
      kind: "prepared",
      evidence: {
        publication: { revision: 1, sources: f.sources },
        owners: { charges: f.charges },
      },
      candidates: [
        { occupancy: 1, rate: "100.00" },
        { occupancy: 2, rate: "100.00" },
      ],
    });
    if (result.kind === "prepared")
      for (const candidate of result.candidates) {
        expect(candidate.projection).toMatchObject({
          propertyId: f.scope.propertyId,
          roomTypeId: selection.roomTypeId,
          offerId: "flex",
          currency: "EUR",
          night: { date: selection.date, totalMinor: "10000" },
        });
      }
    for (const invalid of [
      { ...selection, roomTypeId: randomUUID() },
      { ...selection, offerId: "missing" },
      { ...selection, date: "invalid" },
    ]) {
      const denied = await preparePublishedChannexNightPrices(pool, f.input, invalid);
      expect(denied.kind).toBe("unavailable");
      expect(denied).not.toHaveProperty("candidates");
    }
    await pool.query(
      "UPDATE finance.payment_settings SET tax_policy='{\"version\":2}'::jsonb WHERE property_id=$1",
      [f.scope.propertyId],
    );
    expect(await preparePublishedChannexNightPrices(pool, f.input, selection)).toEqual({
      kind: "unavailable",
      reason: "sources_stale",
    });
  });
  it("prepares no candidates for a wrong lease or unpublished prices", async () => {
    const f = await serviceFixture();
    const selection = {
      roomTypeId: f.snapshot.rooms[0].roomTypeId,
      offerId: "flex",
      date: "2026-10-01",
    };
    expect(
      await preparePublishedChannexNightPrices(pool, { ...f.input, workerId: "wrong" }, selection),
    ).toEqual({ kind: "unavailable", reason: "lease_unavailable" });
    expect(await preparePublishedChannexNightPrices(pool, f.input, selection)).toEqual({
      kind: "unavailable",
      reason: "publication_missing",
    });
  });
  it("reads complete publication for a live job without user membership authority", async () => {
    const f = await serviceFixture();
    await f.publish();
    await pool.query(
      "UPDATE identity.organization_memberships SET status='suspended' WHERE id=$1",
      [f.membershipId],
    );
    expect(await f.read()).toMatchObject({ reason: "denied" });
    const result = await f.serviceRead();
    expect(result).toMatchObject({
      kind: "available",
      authority: { organizationId: f.scope.organizationId, lease: f.input },
      publication: { revision: 1, sources: f.sources },
      owners: { kind: "verified", finance: f.finance, charges: f.charges },
    });
    if (result.kind === "available")
      expect(result.publication.rooms).toEqual(
        [...f.snapshot.rooms].sort((a, b) => a.roomTypeId.localeCompare(b.roomTypeId)),
      );
  });
  it("sells prices saved for more guests than the room takes now cut to its limit (VAY-2696)", async () => {
    const f = await serviceFixture(1);
    await f.publish();
    const read = await f.serviceRead();
    if (read.kind !== "available") throw new Error(read.reason);
    expect(read.publication.rooms.map((room) => room.capacity)).toEqual(
      f.snapshot.rooms.map(() => ({ total: 1, adults: 1, children: 0 })),
    );
  });
  it("rejects stale source evidence independently of method readiness", async () => {
    const f = await serviceFixture();
    await f.publish();
    await pool.query(
      "UPDATE finance.payment_settings SET tax_policy='{\"version\":2}'::jsonb WHERE property_id=$1",
      [f.scope.propertyId],
    );
    expect(await f.serviceRead()).toEqual({ kind: "unavailable", reason: "sources_stale" });
  });
  it("does not read a draft as a publication and denies an expired job", async () => {
    const f = await serviceFixture();
    expect(await f.serviceRead()).toEqual({ kind: "unavailable", reason: "publication_missing" });
    await f.publish();
    await pool.query(
      "UPDATE platform.jobs SET locked_at=clock_timestamp()-interval '6 minutes' WHERE id=$1",
      [f.input.jobId],
    );
    expect(await f.serviceRead()).toEqual({ kind: "unavailable", reason: "lease_unavailable" });
  });
  it("denies revoked property access without returning prices", async () => {
    const f = await serviceFixture();
    await f.publish();
    await pool.query(
      "UPDATE identity.product_entitlements SET status='suspended' WHERE organization_id=$1",
      [f.scope.organizationId],
    );
    expect(await f.serviceRead()).toEqual({ kind: "unavailable", reason: "scope_unavailable" });
  });
  it.each(["terms", "finance", "room"])("rejects changed %s owner state", async (owner) => {
    const f = await serviceFixture();
    await f.publish();
    if (owner === "terms")
      await f.booking.save(f.context, f.scope, {
        requestId: randomUUID(),
        expectedRevision: f.terms[0].revision,
        terms: f.termsInput,
      });
    if (owner === "finance")
      await pool.query(
        "UPDATE finance.payment_settings SET payments_enabled=false WHERE property_id=$1",
        [f.scope.propertyId],
      );
    // VAY-2686: one switched-off room leaves the others selling; with none left, nothing goes out.
    if (owner === "room")
      await pool.query("UPDATE pms.room_types SET active=false WHERE id = ANY($1::uuid[])", [
        f.snapshot.rooms.map((room) => room.roomTypeId),
      ]);
    expect(await f.serviceRead()).toEqual({ kind: "unavailable", reason: "owner_unavailable" });
  });
  it("rejects invalid source sets and unconfirmed charges", async () => {
    const f = await serviceFixture();
    await f.publish(f.snapshot, { ...f.sources, extra: "unsupported" } as typeof f.sources);
    expect(await f.serviceRead()).toEqual({ kind: "unavailable", reason: "publication_invalid" });
    const g = await serviceFixture();
    await g.publish({
      ...g.snapshot,
      ownerReferences: { ...g.snapshot.ownerReferences, charges: randomUUID() },
    });
    expect(await g.serviceRead()).toEqual({ kind: "unavailable", reason: "owner_unavailable" });
  });
  it("bounds cumulative query delays and releases the transaction for retry", async () => {
    const f = await serviceFixture();
    await f.publish();
    const delayed = new Proxy(pool, {
      get(target, key) {
        if (key !== "connect") return Reflect.get(target, key);
        return async () => {
          const c = await target.connect();
          return new Proxy(c, {
            get(client, method) {
              if (method === "query")
                return async (sql: string, values?: unknown[]) => {
                  if (sql !== "ROLLBACK") await client.query("SELECT pg_sleep(0.12)");
                  return client.query(sql, values);
                };
              const value = Reflect.get(client, method);
              return typeof value === "function" ? value.bind(client) : value;
            },
          });
        };
      },
    });
    const started = performance.now();
    await expect(readPublishedPricingForChannexJob(delayed, f.input)).rejects.toMatchObject({
      code: "57014",
    });
    expect(performance.now() - started).toBeLessThan(7_000);
    expect(await f.serviceRead()).toMatchObject({ kind: "available" });
  }, 30_000);
  function interceptRead(before: (c: pg.PoolClient, sql: string) => Promise<void>) {
    return new Proxy(pool, {
      get(target, key) {
        if (key !== "connect") return Reflect.get(target, key);
        return async () => {
          const c = await target.connect();
          return new Proxy(c, {
            get(client, method) {
              if (method === "query")
                return async (sql: string, values?: unknown[]) => {
                  await before(client, sql);
                  return client.query(sql, values);
                };
              const value = Reflect.get(client, method);
              return typeof value === "function" ? value.bind(client) : value;
            },
          });
        };
      },
    });
  }
  it.each(["lease", "access"])("denies %s expiry after initial authorization", async (boundary) => {
    const f = await serviceFixture();
    await f.publish();
    if (boundary === "lease")
      await pool.query(
        "UPDATE platform.jobs SET locked_at=clock_timestamp()-interval '298 seconds' WHERE id=$1",
        [f.input.jobId],
      );
    else
      await pool.query(
        "UPDATE identity.product_entitlements SET expires_at=clock_timestamp()+interval '2 seconds' WHERE organization_id=$1",
        [f.scope.organizationId],
      );
    let reached = false;
    const intercepted = interceptRead(async (c, sql) => {
      if (!reached && sql.includes("h.revision AS head_revision")) {
        reached = true;
        if (boundary === "lease")
          await c.query(
            "SELECT pg_sleep(GREATEST(0,extract(epoch FROM locked_at+interval '5 minutes'-clock_timestamp()))+0.02) FROM platform.jobs WHERE id=$1",
            [f.input.jobId],
          );
        else
          await c.query(
            "SELECT pg_sleep(GREATEST(0,extract(epoch FROM expires_at-clock_timestamp()))+0.02) FROM identity.product_entitlements WHERE organization_id=$1",
            [f.scope.organizationId],
          );
      }
    });
    expect(await readPublishedPricingForChannexJob(intercepted, f.input)).toEqual({
      kind: "unavailable",
      reason: boundary === "lease" ? "lease_unavailable" : "scope_unavailable",
    });
    expect(reached).toBe(true);
  });
  it("propagates a real serialization conflict and succeeds in a fresh transaction", async () => {
    const f = await serviceFixture();
    await f.publish();
    let changed = false;
    const intercepted = interceptRead(async (_c, sql) => {
      if (!changed && sql.includes("SELECT id FROM hotel_catalog.properties")) {
        changed = true;
        await pool.query(
          "UPDATE hotel_catalog.properties SET display_name='Concurrent update' WHERE id=$1",
          [f.scope.propertyId],
        );
      }
    });
    await expect(readPublishedPricingForChannexJob(intercepted, f.input)).rejects.toMatchObject({
      code: "40001",
    });
    expect(changed).toBe(true);
    expect(await f.serviceRead()).toMatchObject({ kind: "available" });
  });
  it("holds publication and Finance locks until the composed read returns", async () => {
    const f = await serviceFixture();
    await f.publish();
    let checked = false;
    const writer = await pool.connect();
    try {
      const intercepted = interceptRead(async (_c, sql) => {
        if (!checked && sql.includes("SELECT occupancy_limits FROM pms.room_types")) {
          checked = true;
          for (const query of [
            "SELECT pg_advisory_xact_lock(hashtextextended(concat('pms-inventory:', $1::uuid::text),0))",
            "UPDATE finance.payment_settings SET payments_enabled=false WHERE property_id=$1",
          ]) {
            await writer.query("BEGIN");
            await writer.query("SET LOCAL lock_timeout='100ms'");
            await expect(writer.query(query, [f.scope.propertyId])).rejects.toMatchObject({
              code: "55P03",
            });
            await writer.query("ROLLBACK");
          }
        }
      });
      expect(await readPublishedPricingForChannexJob(intercepted, f.input)).toMatchObject({
        kind: "available",
      });
      expect(checked).toBe(true);
      await writer.query(
        "UPDATE finance.payment_settings SET payments_enabled=false WHERE property_id=$1",
        [f.scope.propertyId],
      );
      expect(await f.serviceRead()).toEqual({ kind: "unavailable", reason: "owner_unavailable" });
    } finally {
      await writer.query("ROLLBACK");
      writer.release();
    }
  });
  it("rolls back publication lock contention and succeeds on a fresh retry", async () => {
    const f = await serviceFixture();
    await f.publish();
    const c = await pool.connect();
    try {
      await c.query("BEGIN");
      await c.query(
        "SELECT pg_advisory_xact_lock(hashtextextended(concat('pms-inventory:', $1::uuid::text),0))",
        [f.scope.propertyId],
      );
      await expect(f.serviceRead()).rejects.toMatchObject({ code: "55P03" });
      await c.query("ROLLBACK");
      expect(await f.serviceRead()).toMatchObject({ kind: "available" });
    } finally {
      await c.query("ROLLBACK");
      c.release();
    }
  });
  it("verifies every offer across rooms with exact current Finance evidence", async () => {
    const f = await fixture();
    expect(await f.read()).toEqual({
      kind: "verified",
      terms: f.terms,
      finance: f.finance,
      charges: f.charges,
    });
    expect(await f.read({ ...f.snapshot, rooms: [...f.snapshot.rooms].reverse() })).toMatchObject({
      kind: "verified",
    });
    expect(await f.read({ ...f.snapshot, rooms: [f.snapshot.rooms[0]] })).toMatchObject({
      reason: "finance_unavailable",
      financeReason: "stale",
    });
    expect(
      (
        await pool.query(
          "SELECT count(*)::int AS n FROM platform.domain_events WHERE property_id=$1",
          [f.scope.propertyId],
        )
      ).rows[0].n,
    ).toBe(4); // terms + declaration writers only
  });
  it("denies missing or revoked authorization and foreign or inactive room scope", async () => {
    const f = await fixture(),
      other = await fixture();
    expect(await f.read(f.snapshot, null)).toMatchObject({ reason: "denied" });
    expect(await f.read(f.snapshot, other.context)).toMatchObject({ reason: "denied" });
    const foreignRoom = { ...f.snapshot.rooms[1], roomTypeId: other.snapshot.rooms[0].roomTypeId };
    expect(
      await f.read({ ...f.snapshot, rooms: [f.snapshot.rooms[0], foreignRoom] }),
    ).toMatchObject({ reason: "room_unavailable" });
    await pool.query("UPDATE pms.room_types SET active=false WHERE id=$1", [
      f.snapshot.rooms[1].roomTypeId,
    ]);
    expect(await f.read()).toMatchObject({ reason: "room_unavailable" });
    await pool.query(
      "UPDATE identity.organization_memberships SET status='suspended' WHERE id=$1",
      [f.membershipId],
    );
    expect(await f.read()).toMatchObject({ reason: "denied" });
  });
  it("rejects malformed, duplicate, mixed-revision and cross-property configurations", async () => {
    const f = await fixture(),
      first = f.snapshot.rooms[0];
    for (const input of [
      null,
      { ...f.snapshot, rooms: [] },
      { ...f.snapshot, ownerReferences: {} },
      { ...f.snapshot, rooms: [first, first] },
      { ...f.snapshot, rooms: [first, { ...f.snapshot.rooms[1], revision: 2 }] },
      { ...f.snapshot, rooms: [{ ...first, roomTypeId: "not-a-uuid" }] },
      { ...f.snapshot, rooms: [{ ...first, propertyId: randomUUID() }] },
      { ...f.snapshot, currency: "USD" },
    ])
      expect(await f.read(input)).toMatchObject({ reason: "invalid" });
  });
  it("rejects stale and foreign terms on any selected offer", async () => {
    const f = await fixture(),
      other = await fixture();
    for (const index of [0, 1]) {
      const rooms = [...f.snapshot.rooms];
      rooms[0] = {
        ...rooms[0],
        offers: rooms[0].offers.map((o, i) =>
          i === index ? { ...o, termsRevision: other.terms[0].revision } : o,
        ),
      };
      expect(await f.read({ ...f.snapshot, rooms })).toMatchObject({ reason: "terms_stale" });
    }
    const last = f.terms[2];
    await f.booking.save(f.context, f.scope, {
      requestId: randomUUID(),
      expectedRevision: last.revision,
      terms: { ...f.termsInput, roomTypeId: last.roomTypeId, offerId: last.offerId },
    });
    expect(await f.read()).toMatchObject({ reason: "terms_stale" });
  });
  it("rejects foreign/stale Finance evidence and disabled payments, but not a deposit rate (VAY-2304)", async () => {
    const f = await fixture(),
      other = await fixture();
    expect(
      await f.read({ ...f.snapshot, ownerReferences: { finance: other.finance.evidenceId } }),
    ).toMatchObject({ financeReason: "stale" });
    expect(
      await f.read({ ...f.snapshot, rooms: f.snapshot.rooms.map((r) => ({ ...r, revision: 2 })) }),
    ).toMatchObject({ financeReason: "stale" });
    expect(
      await f.read({
        ...f.snapshot,
        currency: "USD",
        rooms: f.snapshot.rooms.map((r) => ({ ...r, currency: "USD" })),
      }),
    ).toMatchObject({ financeReason: "currency_mismatch" });
    await pool.query(
      "UPDATE finance.payment_settings SET payments_enabled=false WHERE property_id=$1",
      [f.scope.propertyId],
    );
    expect(await f.read()).toMatchObject({ financeReason: "payments_disabled" });
    await pool.query(
      "UPDATE finance.payment_settings SET payments_enabled=true WHERE property_id=$1",
      [f.scope.propertyId],
    );
    const saved = await f.booking.save(f.context, f.scope, {
      requestId: randomUUID(),
      expectedRevision: f.terms[0].revision,
      terms: {
        ...f.termsInput,
        payment: { kind: "deposit", basisPoints: 3000, balanceDaysBeforeArrival: 7 },
      },
    });
    const rooms = [...f.snapshot.rooms];
    rooms[0] = {
      ...rooms[0],
      offers: rooms[0].offers.map((o, i) =>
        i === 0 ? { ...o, termsRevision: saved.revision } : o,
      ),
    };
    expect(
      await f.read({ ...f.snapshot, rooms }, f.context, {
        ...f.sources,
        terms: await f.currentTermsSource(),
      }),
      // VAY-2304: a deposit the booking page can't run only stops its own rate; Finance stays ready and
      // the read stops at the evidence, which was made for the terms before the change.
    ).toMatchObject({ financeReason: "stale" });
  });
  it("holds live owner locks until transaction end, then rejects the replaced terms", async () => {
    const f = await fixture(),
      client = await pool.connect(),
      writer = new pg.Pool({ connectionString: url, max: 1 });
    const command = {
      requestId: randomUUID(),
      expectedRevision: f.terms[0].revision,
      terms: f.termsInput,
    };
    try {
      await writer.query("SET lock_timeout='150ms'");
      await client.query("BEGIN");
      expect(await verify(client, f.context, f.scope, f.snapshot, f.sources)).toMatchObject({
        kind: "verified",
      });
      await expect(
        createBookingPricingOfferTermsStore(writer).save(f.context, f.scope, command),
      ).rejects.toMatchObject({ code: "55P03" });
      await expect(
        writer.query(
          "UPDATE finance.payment_settings SET payments_enabled=false WHERE property_id=$1",
          [f.scope.propertyId],
        ),
      ).rejects.toMatchObject({ code: "55P03" });
      await client.query("COMMIT");
      await createBookingPricingOfferTermsStore(writer).save(f.context, f.scope, command);
      expect(await f.read()).toMatchObject({ reason: "terms_stale" });
    } finally {
      await client.query("ROLLBACK");
      client.release();
      await writer.end();
    }
  });
  it("requires the exact property declaration and rejects changed pricing or source evidence", async () => {
    const f = await fixture(),
      other = await fixture();
    for (const id of [undefined, "unconfirmed", randomUUID(), other.charges.id]) {
      const ownerReferences: Record<string, string> = { finance: f.finance.evidenceId };
      if (id !== undefined) ownerReferences.charges = id;
      expect(await f.read({ ...f.snapshot, ownerReferences })).toMatchObject({
        reason: "charges_stale",
      });
    }
    const first = f.snapshot.rooms[0],
      offer = first.offers[0];
    const changes = [
      {
        ...first,
        children: {
          ...first.children,
          bands: first.children.bands.map((b) => ({ ...b, nightlyMinor: "500" })),
        },
      },
      {
        ...first,
        offers: [
          { ...offer, meal: { kind: "breakfast", charge: { kind: "room", amountMinor: "1500" } } },
          first.offers[1],
        ],
      },
      {
        ...first,
        offers: [
          {
            ...offer,
            price: {
              kind: "independent",
              calendar: {
                base: { mode: "flat", amountMinor: "11000" },
                months: [],
                seasons: [],
                weekdays: [],
                dates: [],
              },
            },
          },
          first.offers[1],
        ],
      },
    ];
    for (const changed of changes)
      expect(await f.read({ ...f.snapshot, rooms: [changed, f.snapshot.rooms[1]] })).toMatchObject({
        reason: "charges_stale",
      });
    expect(await f.read(f.snapshot, f.context, { ...f.sources, finance: "changed" })).toMatchObject(
      { reason: "finance_source_stale" },
    );
    // Only the declaration's own reference is excluded from the fingerprint.
    expect(
      await f.read(f.snapshot, f.context, { ...f.sources, charges: f.charges.id }),
    ).toMatchObject({ kind: "verified", charges: f.charges });
    expect(
      (
        await pool.query(
          "SELECT count(*)::int AS n FROM platform.outbox_events WHERE property_id=$1",
          [f.scope.propertyId],
        )
      ).rows[0].n,
    ).toBe(4);
  });
  it("rejects missing, forged and stale complete-room sources before charge approval", async () => {
    const f = await fixture();
    for (const sources of [{ finance: f.finance.evidenceId }, { ...f.sources, room: "forged" }])
      expect(await f.read(f.snapshot, f.context, sources)).toMatchObject({
        reason: "room_source_stale",
      });
    const forged = { ...f.sources, room: "forged" };
    await pool.query(
      "UPDATE pms.pricing_v2_drafts SET source_revisions=$2,draft_revision=2 WHERE property_id=$1",
      [f.scope.propertyId, forged],
    );
    await expect(
      createReplacementChargeDeclarationStore(pool).confirm(f.context, f.scope, {
        draftId: f.draftId,
        expectedDraftRevision: 2,
        claimedFingerprint: replacementChargeFingerprint(f.scope.propertyId, f.snapshot, forged)!,
        declaration: "all_mandatory_charges_included",
        requestId: randomUUID(),
      }),
    ).rejects.toMatchObject({ code: "stale" });
    // A matching declaration is still insufficient when its saved source was never authoritative.
    expect(
      await f.read(
        {
          ...f.snapshot,
          ownerReferences: { ...f.snapshot.ownerReferences, charges: f.charges.id },
        },
        f.context,
        forged,
      ),
    ).toMatchObject({ reason: "room_source_stale" });
    await pool.query("INSERT INTO pms.room_types(id,property_id,name) VALUES($1,$2,'New room')", [
      randomUUID(),
      f.scope.propertyId,
    ]);
    expect(await f.read()).toMatchObject({ reason: "room_source_stale" });
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      expect(await lockReplacementPricingAuthorization(client, f.context, f.scope, "manage")).toBe(
        true,
      );
      const room = await lockPmsReplacementPricingRoomSource(client, f.scope.propertyId);
      expect(
        await verify(client, f.context, f.scope, f.snapshot, { ...f.sources, room: room! }),
      ).toMatchObject({ reason: "charges_stale" });
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  });
  it("binds the complete Booking terms set and rejects forged-source confirmation", async () => {
    const f = await fixture(),
      other = await fixture();
    expect(await f.currentTermsSource()).toBe(f.sources.terms);
    expect(await other.currentTermsSource()).not.toBe(f.sources.terms);
    for (const sources of [
      { room: f.sources.room, finance: f.finance.evidenceId },
      { ...f.sources, terms: other.sources.terms },
    ])
      expect(await f.read(f.snapshot, f.context, sources)).toMatchObject({
        reason: "terms_source_stale",
      });
    const forged = { ...f.sources, terms: "forged" };
    await pool.query(
      "UPDATE pms.pricing_v2_drafts SET source_revisions=$2,draft_revision=2 WHERE property_id=$1",
      [f.scope.propertyId, forged],
    );
    await expect(
      createReplacementChargeDeclarationStore(pool).confirm(f.context, f.scope, {
        draftId: f.draftId,
        expectedDraftRevision: 2,
        claimedFingerprint: replacementChargeFingerprint(f.scope.propertyId, f.snapshot, forged)!,
        declaration: "all_mandatory_charges_included",
        requestId: randomUUID(),
      }),
    ).rejects.toMatchObject({ code: "stale" });
    expect(
      await f.read(
        {
          ...f.snapshot,
          ownerReferences: { ...f.snapshot.ownerReferences, charges: f.charges.id },
        },
        f.context,
        forged,
      ),
    ).toMatchObject({ reason: "terms_source_stale" });
    await f.booking.save(f.context, f.scope, {
      requestId: randomUUID(),
      expectedRevision: null,
      terms: { ...f.termsInput, offerId: "unselected" },
    });
    expect(await f.read()).toMatchObject({ reason: "terms_source_stale" });
    const changed = await f.currentTermsSource();
    expect(changed).not.toBe(f.sources.terms);
    expect(await f.read(f.snapshot, f.context, { ...f.sources, terms: changed })).toMatchObject({
      reason: "charges_stale",
    });
    const updated = await f.booking.save(f.context, f.scope, {
      requestId: randomUUID(),
      expectedRevision: f.terms[0].revision,
      terms: f.termsInput,
    });
    expect(updated.revision).not.toBe(f.terms[0].revision);
    expect(await f.currentTermsSource()).not.toBe(changed);
  });
  it("holds the complete terms source against new offers through the real Booking writer", async () => {
    const f = await fixture(),
      reader = await pool.connect(),
      writer = new pg.Pool({ connectionString: url, max: 1 });
    const command = {
      requestId: randomUUID(),
      expectedRevision: null,
      terms: { ...f.termsInput, offerId: "concurrent-new" },
    };
    try {
      await writer.query("SET lock_timeout='150ms'");
      await reader.query("BEGIN");
      expect(await verify(reader, f.context, f.scope, f.snapshot, f.sources)).toMatchObject({
        kind: "verified",
      });
      await expect(
        createBookingPricingOfferTermsStore(writer).save(f.context, f.scope, command),
      ).rejects.toMatchObject({ code: "55P03" });
      await reader.query("COMMIT");
      await createBookingPricingOfferTermsStore(writer).save(f.context, f.scope, command);
      expect(await f.read()).toMatchObject({ reason: "terms_source_stale" });
    } finally {
      await reader.query("ROLLBACK");
      reader.release();
      await writer.end();
    }
  });
  it("requires independent Finance sources even with matching declaration or readiness evidence", async () => {
    const f = await fixture();
    for (const sources of [
      { room: f.sources.room, terms: f.sources.terms },
      { ...f.sources, finance: f.finance.evidenceId },
    ])
      expect(await f.read(f.snapshot, f.context, sources)).toMatchObject({
        reason: "finance_source_stale",
      });
    const forged = { ...f.sources, finance: "forged" };
    await pool.query(
      "UPDATE pms.pricing_v2_drafts SET source_revisions=$2,draft_revision=2 WHERE property_id=$1",
      [f.scope.propertyId, forged],
    );
    await expect(
      createReplacementChargeDeclarationStore(pool).confirm(f.context, f.scope, {
        draftId: f.draftId,
        expectedDraftRevision: 2,
        claimedFingerprint: replacementChargeFingerprint(f.scope.propertyId, f.snapshot, forged)!,
        declaration: "all_mandatory_charges_included",
        requestId: randomUUID(),
      }),
    ).rejects.toMatchObject({ code: "stale" });
    expect(
      await f.read(
        {
          ...f.snapshot,
          ownerReferences: { ...f.snapshot.ownerReferences, charges: f.charges.id },
        },
        f.context,
        forged,
      ),
    ).toMatchObject({ reason: "finance_source_stale" });
    // Tax policy is source state but does not change method capability; readiness alone is insufficient.
    await pool.query(
      "UPDATE finance.payment_settings SET tax_policy='{\"version\":2}'::jsonb WHERE property_id=$1",
      [f.scope.propertyId],
    );
    expect(await f.read()).toMatchObject({ reason: "finance_source_stale" });
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      expect(await lockReplacementPricingAuthorization(client, f.context, f.scope, "manage")).toBe(
        true,
      );
      await lockPmsReplacementPricingRoomSource(client, f.scope.propertyId);
      await lockBookingPricingTermsSource(client, f.scope.propertyId);
      const finance = await lockFinanceReplacementPricingSource(client, f.scope.propertyId);
      expect(
        await verify(client, f.context, f.scope, f.snapshot, { ...f.sources, finance: finance! }),
      ).toMatchObject({ reason: "charges_stale" });
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  });
  /** VAY-2304: the public catalog lists only rates guests can pay; these take pay at property. */
  const payable: TermsSetup = (terms) => ({
    ...terms,
    payment: { ...terms.payment, acceptedMethods: ["pay_at_property"] },
  });
  async function publicFixture(
    publish = true,
    configure?: (snapshot: PricingStorageSnapshot) => PricingStorageSnapshot,
    policy?: FixedChargePolicy,
    configureTerms?: TermsSetup,
    enableCard = false,
    realReadiness = false,
    roomChildren = 0,
  ) {
    const f = await fixture(configure, configureTerms, enableCard, 2, realReadiness, roomChildren),
      propertyId = f.scope.propertyId;
    await pool.query(
      "UPDATE hotel_catalog.properties SET profile_status='complete',lifecycle_status='active' WHERE id=$1",
      [propertyId],
    );
    await pool.query(
      "INSERT INTO hotel_catalog.property_slugs(property_id,slug,purpose) VALUES($1::uuid,$1::text,'canonical')",
      [propertyId],
    );
    await pool.query(
      "INSERT INTO hotel_catalog.property_locations(property_id,timezone) VALUES($1,'Etc/UTC')",
      [propertyId],
    );
    await pool.query(
      `INSERT INTO hotel_catalog.property_public_profile_read_model
      (property_id,public_id,display_name,canonical_slug,default_locale,supported_locales,profile_status)
      VALUES($1::uuid,$1::text,'Published pricing test',$1::text,'en',ARRAY['en'],'complete')`,
      [propertyId],
    );
    if (realReadiness) {
      // Owner setup that booking readiness reads; the readiness projection builds the profile.
      await pool.query("INSERT INTO booking.booking_settings(property_id) VALUES($1)", [
        propertyId,
      ]);
      await pool.query(
        `INSERT INTO finance.billing_entitlements
        (organization_id,property_id,product,entitlement_key,billing_status,plan_key,billing_provider,source_system,entitlement_metadata)
        VALUES($1,$2,'booking','direct-booking-finance','active','commission','none','finance','{"planSelectedAt":"2026-01-01T00:00:00Z"}')`,
        [f.scope.organizationId, propertyId],
      );
      await pool.query(
        `INSERT INTO finance.commission_rules
        (rule_scope,property_id,product,commission_type,percentage_rate,source_system,source_rule_id)
        VALUES('property',$1::uuid,'booking','percentage',5,'finance','onboarding-booking:' || $1::uuid::text)`,
        [propertyId],
      );
    } else
      await pool.query(
        `INSERT INTO distribution.public_hotel_bookability_profiles
        (property_id,public_id,canonical_slug,canonical_url,booking_base_url,timezone,default_currency,supported_currencies,
        profile_status,freshness_status,public_setup_completeness,capabilities)
        VALUES($1::uuid,$1::text,$1::text,'https://example.test','https://example.test','Etc/UTC','EUR',ARRAY['EUR'],
        'public','fresh','{"status":"ready"}','{"paymentMethods":["pay_at_property"]}')`,
        [propertyId],
      );
    const publishPrices = () =>
      createReplacementPricingStore(pool, createReplacementPricingStorageGuard(f.context)).save(
        f.scope,
        {
          requestId: randomUUID(),
          expectedRevision: 0,
          sources: f.sources,
          snapshot: f.snapshot,
        },
      );
    if (policy) {
      const saved = await createFixedChargePolicyStore(pool).save(f.context, f.scope, {
        requestId: randomUUID(),
        expectedRevision: null,
        policy,
      });
      f.snapshot.ownerReferences.charges = "booking.fixed-charge-policy.v1:" + saved.revision;
    }
    if (publish) await publishPrices();
    const readPublic = async (slug: unknown = propertyId) => {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        return await lockPublicPricingPublication(client, slug);
      } finally {
        await client.query("ROLLBACK");
        client.release();
      }
    };
    return { ...f, readPublic, publishPrices };
  }
  it("reads owner evidence before public projection, without granting public access", async () => {
    const f = await publicFixture(false);
    const readOwner = async (scope: { propertyId: string; organizationId: string } = f.scope) => {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        return await lockCurrentPricingPublication(client, scope);
      } finally {
        await client.query("ROLLBACK");
        client.release();
      }
    };
    expect(await readOwner()).toBeNull(); // A draft cannot satisfy publication.
    await f.publishPrices();
    const before = await f.readPublic();
    expect((await readOwner())?.pmsSourceRevision).toBe(before?.pmsSourceRevision);
    await pool.query(
      "DELETE FROM distribution.public_hotel_bookability_profiles WHERE property_id=$1",
      [f.scope.propertyId],
    );
    await pool.query(
      "UPDATE hotel_catalog.properties SET profile_status='incomplete' WHERE id=$1",
      [f.scope.propertyId],
    );
    expect(await f.readPublic()).toBeNull();
    expect(await readOwner()).toMatchObject({
      publication: { revision: 1, currency: "EUR" },
      terms: before!.terms,
      charges: before!.charges,
    });
    expect(await readOwner({ ...f.scope, organizationId: randomUUID() })).toBeNull();
    expect(await readOwner({ ...f.scope, propertyId: "malformed" })).toBeNull();
    for (const sql of [
      "UPDATE identity.organizations SET status='suspended' WHERE id=$1",
      "DELETE FROM identity.organization_resource_links WHERE organization_id=$1 AND product='pms'",
      "UPDATE identity.product_entitlements SET expires_at=now()-interval '1 second' WHERE organization_id=$1",
    ]) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query(sql, [f.scope.organizationId]);
        expect(await lockCurrentPricingPublication(client, f.scope)).toBeNull();
      } finally {
        await client.query("ROLLBACK");
        client.release();
      }
    }
    await pool.query(
      "UPDATE identity.organization_resource_links SET status='archived' WHERE organization_id=$1 AND product='pms'",
      [f.scope.organizationId],
    );
    expect(await readOwner()).toBeNull();
    await pool.query(
      "UPDATE identity.organization_resource_links SET status='active' WHERE organization_id=$1 AND product='pms'",
      [f.scope.organizationId],
    );
    expect(await readOwner()).not.toBeNull();
    await pool.query(
      "UPDATE identity.product_entitlements SET status='suspended' WHERE organization_id=$1",
      [f.scope.organizationId],
    );
    expect(await readOwner()).toBeNull();
    await pool.query(
      "UPDATE identity.product_entitlements SET status='active' WHERE organization_id=$1",
      [f.scope.organizationId],
    );
    await pool.query(
      "UPDATE finance.payment_settings SET payments_enabled=false WHERE property_id=$1",
      [f.scope.propertyId],
    );
    expect(await readOwner()).toBeNull();
  });

  it("reads only the complete current publication with real owner evidence, never a draft", async () => {
    const f = await publicFixture(false);
    expect(await f.readPublic()).toBeNull();
    await f.publishPrices();
    const result = await f.readPublic();
    expect(result).toMatchObject({
      scope: { propertyId: f.scope.propertyId, organizationId: f.scope.organizationId },
      publication: { revision: 1, currency: "EUR", sources: f.sources },
      finance: f.finance,
      charges: f.charges,
    });
    expect(result?.publication.rooms).toHaveLength(2);
    expect(result?.terms).toHaveLength(3);
    const mapped = mapReplacementPublicOffers(result!);
    expect(mapped).toHaveLength(2);
    const offers = mapped!.flatMap((room) => room.offers);
    expect(offers).toHaveLength(3);
    expect(new Set(offers.map((offer) => offer.ratePlanId)).size).toBe(3);
    expect(offers.map((offer) => offer.ratePlanId)).toEqual(
      publicPricingOfferBindings(result!).map((binding) => binding.publicOfferKey),
    );
    expect(
      offers.every(
        (offer) =>
          offer.pricing.kind === "quote_required" && offer.pricing.publicationRevision === 1,
      ),
    ).toBe(true);
    expect(
      offers.every(
        (offer) =>
          !Object.hasOwn(offer, "baseNightlyAmount") && !Object.hasOwn(offer, "paymentTiming"),
      ),
    ).toBe(true);
    expect(mapReplacementPublicOffers({ ...result!, terms: [] })).toBeNull();
    expect(
      mapReplacementPublicOffers({ ...result!, terms: [...result!.terms, result!.terms[0]!] }),
    ).toBeNull();
    expect(result?.pmsSourceRevision).toMatch(/^booking\.pms\.publication\.v2:[a-f0-9]{64}$/);
    await pool.query(
      "UPDATE pms.pricing_v2_drafts SET draft_revision=draft_revision+1 WHERE property_id=$1",
      [f.scope.propertyId],
    );
    expect((await f.readPublic())?.pmsSourceRevision).toBe(result?.pmsSourceRevision);
    expect(await f.readPublic(randomUUID())).toBeNull();
  });
  it("publishes current database offers through PMS and final Distribution content", async () => {
    const f = await publicFixture(true, undefined, undefined, payable),
      scope = f.scope;
    const single = new pg.Pool({ connectionString: url, max: 1 });
    try {
      const pricing = createReplacementPricingPublicationReader(single);
      const current = await pricing.getCurrentPricingOffers(scope);
      expect(
        await pricing.getCurrentPricingOffers({ ...scope, organizationId: randomUUID() }),
      ).toBeNull();
      expect(await pricing.getCurrentPricingOffers({ ...scope, propertyId: "invalid" })).toBeNull();
      expect(current?.rooms).toHaveLength(2);
      const roomTypeIds = current!.rooms.map((room) => room.roomTypeId);
      const source = {
        ownerDomain: "pms" as const,
        entityType: "pms_operating_calendar.v1",
        entityId: scope.propertyId,
        revision: "calendar:1",
      };
      const roomTemplate = pricingEvidence().roomPublication.rooms[0]!;
      const pms = createPmsBookingPublicationSource({
        pricing,
        pricingCurrency: { getPropertyPricingCurrency: async () => null },
        rooms: {
          async getRoomPublicationSnapshot() {
            return {
              ...pricingEvidence().roomPublication,
              propertyId: scope.propertyId,
              rooms: roomTypeIds.map((roomTypeId) => ({
                ...roomTemplate,
                propertyId: scope.propertyId,
                roomTypeId,
                facts: {
                  ...roomTemplate.facts,
                  beds: [
                    {
                      type: "king" as (typeof roomTemplate.facts.beds)[number]["type"],
                      quantity: 1,
                    },
                  ],
                },
                media: [
                  {
                    mediaObjectId: randomUUID(),
                    altText: "Suite",
                    sortOrder: 0,
                    publicVariants: [
                      {
                        variantName: "original_safe" as const,
                        publicUrl: "https://cdn.example.test/suite.webp",
                      },
                    ],
                  },
                ],
              })),
            };
          },
        },
        operatingCalendar: {
          async getCurrentOperatingCalendarConfiguration() {
            return {
              sourceStatus: "current",
              configuration: {
                propertyId: scope.propertyId,
                source,
                updatedAt: "2026-06-06T11:00:00.000Z",
                sourceInputs: {
                  propertyTimeZone: "Etc/UTC",
                  propertyProfile: {
                    ownerDomain: "hotel_catalog",
                    entityType: "property_profile",
                    entityId: scope.propertyId,
                    revision: "profile:1",
                  },
                },
              },
            } as any;
          },
          async getOperatingCalendarConfigurationBySource() {
            return null;
          },
        },
        inventory: {
          async getInventoryLaunchReadiness({ requiredCoverage }) {
            return {
              ready: true,
              blockers: [],
              requiredCoverage,
              snapshot: {
                configuration: { source },
                // Setup prepares a full year from today (VAY-2150: launch needs 11 months).
                coverage: {
                  coverageFrom: requiredCoverage.from,
                  coverageThrough: new Date(
                    Date.parse(`${requiredCoverage.from}T00:00:00.000Z`) + 365 * 86_400_000,
                  )
                    .toISOString()
                    .slice(0, 10),
                  expectedDayCount: 732,
                  materializedDayCount: 732,
                  gaps: [],
                  roomTypeIds,
                },
              },
            } as any;
          },
        },
        now: () => new Date("2026-06-06T11:00:00.000Z"),
      });
      const evidence = await pms.getBookingLaunchEvidence(scope);
      if (evidence.outcome !== "evidence") throw new Error("PMS evidence required");
      expect(evidence.entities.flatMap((entity) => entity.blockers)).toEqual([]);
      const hash = `sha256:${"a".repeat(64)}` as const;
      const request = {
        ...scope,
        sourceManifestHash: hash,
        sourceManifest: {
          contractVersion: "onboarding-source-manifest.v1" as const,
          propertyId: scope.propertyId,
          sources: evidence.sources,
        },
      };
      const snapshot = await pms.getSnapshot(request);
      if (snapshot.outcome !== "snapshot") throw new Error("PMS snapshot required");
      const profile = structuredClone(PUBLIC_BOOKABILITY_FIXTURES[0]!.profile);
      profile.hotel.propertyId = scope.propertyId;
      profile.hotel.slug = scope.propertyId;
      const built = buildBookingPublicContent({
        sourceManifestHash: hash,
        readinessHash: hash,
        profile,
        rooms: snapshot.content.rooms,
        calendar: snapshot.content.calendar,
        finance: {
          defaultCurrency: "EUR",
          supportedCurrencies: ["EUR"],
          onlinePayment: true,
          payAtProperty: true,
          readyPaymentMethods: ["card", "pay_at_property"],
        },
      });
      expect(built).not.toBeNull();
      expect(parseBookingPublicContent(built?.publicContent)).toEqual(built?.publicContent);
      expect(built?.publicContent.rooms.flatMap((room) => room.rates)).toEqual(
        current!.rooms.flatMap((room) => room.offers),
      );
      const catalog = createPublicPricingOfferCatalog(single);
      expect(await catalog.read(scope.propertyId)).toBeNull(); // Approved pricing alone is not published content.
      let revisionNumber = 0;
      const publishContent = async (content: unknown) => {
        const revision = randomUUID();
        await pool.query(
          `INSERT INTO distribution.public_booking_content_revisions
          (id,property_id,revision_number,readiness_contract_version,source_manifest,source_manifest_hash,readiness_hash,readiness_product,readiness_status,public_content,built_by_user_id)
          VALUES($1,$2,$3,'onboarding-product-readiness.v1',$4,$5,$5,'booking','ready',$6,$7)`,
          [
            revision,
            scope.propertyId,
            ++revisionNumber,
            request.sourceManifest,
            hash,
            content,
            scope.actorUserId,
          ],
        );
        await pool.query(
          `INSERT INTO distribution.active_public_booking_revision(property_id,content_revision_id,activated_by_user_id)
          VALUES($1,$2,$3) ON CONFLICT(property_id) DO UPDATE SET content_revision_id=EXCLUDED.content_revision_id`,
          [scope.propertyId, revision, scope.actorUserId],
        );
      };
      await publishContent(built!.publicContent);
      const offers = await catalog.read(scope.propertyId);
      expect(offers?.version).toBe("public-pricing-offers.v1");
      // Rooms are listed in the hotel's saved order (VAY-2315), so compare them by room type.
      expect(
        Object.fromEntries(
          (offers?.rooms ?? []).map((room) => [
            room.roomTypeId,
            room.offers.map((offer) => offer.publicOfferKey),
          ]),
        ),
      ).toEqual(
        Object.fromEntries(
          current!.rooms.map((room) => [
            room.roomTypeId,
            room.offers.map((offer) => offer.ratePlanId),
          ]),
        ),
      );
      // Room content is read live after go-live (VAY-2129), not from the published page.
      expect(
        Object.fromEntries((offers?.rooms ?? []).map((room) => [room.name, room.images])),
      ).toEqual({ "Terms room": [], "Second room": [] });
      expect(JSON.stringify(offers)).not.toMatch(
        /baseNightlyAmount|termsRevision|publicationRevision|ownerReferences|sourceRevision/,
      );
      expect(await catalog.read(randomUUID())).toBeNull();
      // VAY-2126: the location map is off by default. Switched on (read live), rooms with their own pin carry it;
      // a room pin doesn't make saved prices stale (VAY-2129).
      expect(offers).not.toHaveProperty("locationMap");
      expect(offers).not.toHaveProperty("detailsMap");
      expect(offers?.rooms.some((room) => "location" in room || "atProperty" in room)).toBe(false);
      await pool.query(
        `UPDATE pms.room_types SET room_attributes = room_attributes || $2::jsonb
         WHERE property_id = $1 AND name = 'Terms room'`,
        [
          scope.propertyId,
          JSON.stringify({
            latitude: 48.15634,
            longitude: 11.58242,
            locationAddress: "Leopoldstraße 12",
          }),
        ],
      );
      expect(await catalog.read(scope.propertyId)).toEqual(offers);
      // This fixture has no booking settings: add a row with the switch off, turn it on, then remove it again.
      const setLocationMap = (enabled: boolean) =>
        pool.query(
          "UPDATE booking.booking_settings SET location_map_enabled = $2 WHERE property_id = $1",
          [scope.propertyId, enabled],
        );
      await pool.query(
        "INSERT INTO booking.booking_settings (property_id, location_map_enabled) VALUES ($1, FALSE)",
        [scope.propertyId],
      );
      // VAY-2445: with the switch off there is no location map, but a room's own "Show map in room details"
      // still works: the rooms carry their places and the property's place comes as `detailsMap`.
      const unlisted = await catalog.read(scope.propertyId);
      expect(unlisted).not.toHaveProperty("locationMap");
      expect(unlisted?.detailsMap).toHaveProperty("property");
      expect(
        Object.fromEntries(
          (unlisted?.rooms ?? []).map((room) => [
            room.name,
            { showMapInDetails: room.showMapInDetails, location: room.location ?? null },
          ]),
        ),
      ).toEqual({
        "Terms room": {
          showMapInDetails: true,
          location: { latitude: 48.15634, longitude: 11.58242, address: "Leopoldstraße 12" },
        },
        "Second room": { showMapInDetails: true, location: null },
      });
      await setLocationMap(true);
      const mapped = await catalog.read(scope.propertyId);
      expect(mapped?.detailsMap).toEqual(mapped?.locationMap);
      expect(mapped?.locationMap).toHaveProperty("property");
      const placesOf = async () =>
        Object.fromEntries(
          ((await catalog.read(scope.propertyId))?.rooms ?? []).map((room) => [
            room.name,
            {
              atProperty: room.atProperty,
              showMapInDetails: room.showMapInDetails,
              location: room.location ?? null,
            },
          ]),
        );
      // VAY-2321: a room without a pin of its own is at the property.
      expect(
        Object.fromEntries((mapped?.rooms ?? []).map((room) => [room.name, room.location ?? null])),
      ).toEqual({
        "Terms room": { latitude: 48.15634, longitude: 11.58242, address: "Leopoldstraße 12" },
        "Second room": null,
      });
      expect(await placesOf()).toMatchObject({
        "Terms room": { atProperty: false, showMapInDetails: true },
        "Second room": { atProperty: true, showMapInDetails: true, location: null },
      });
      // Shown as an area: the pin rounded to it, its name instead of the street, never the exact spot.
      const setTermsRoom = (attributes: Record<string, unknown>) =>
        pool.query(
          `UPDATE pms.room_types SET room_attributes = room_attributes || $2::jsonb
           WHERE property_id = $1 AND name = 'Terms room'`,
          [scope.propertyId, JSON.stringify(attributes)],
        );
      await setTermsRoom({
        locationSource: "custom",
        locationPrecision: "approximate",
        locationArea: "Schwabing",
        showMapInDetails: false,
      });
      expect((await placesOf())["Terms room"]).toEqual({
        atProperty: false,
        showMapInDetails: false,
        location: { latitude: 48.16, longitude: 11.58, approximate: true, area: "Schwabing" },
      });
      // With the location map off, a room that hides its details map sends no place at all (VAY-2445).
      await setLocationMap(false);
      expect((await placesOf())["Terms room"]).toEqual({
        atProperty: false,
        showMapInDetails: false,
        location: null,
      });
      await setLocationMap(true);
      // "Same as property" keeps the room's own place saved but no longer shows it.
      await setTermsRoom({ locationSource: "property" });
      expect((await placesOf())["Terms room"]).toEqual({
        atProperty: true,
        showMapInDetails: false,
        location: null,
      });
      // A separate room on the property's own spot never shows the pin the property's visibility hides
      // (VAY-2445): its details map works without the hotel's switch now.
      await setTermsRoom({
        locationSource: "custom",
        locationPrecision: "exact",
        showMapInDetails: true,
        latitude: 48.1394,
        longitude: 11.5835,
      });
      const setPropertyPin = (shown: boolean) =>
        pool.query(
          `UPDATE hotel_catalog.property_locations
           SET latitude = 48.1394, longitude = 11.5835, geo_public = $2, map_display_mode = $3
           WHERE property_id = $1`,
          [scope.propertyId, shown, shown ? "exact" : "hidden"],
        );
      await setPropertyPin(false);
      for (const enabled of [true, false]) {
        await setLocationMap(enabled);
        expect((await placesOf())["Terms room"]).toEqual({
          atProperty: false,
          showMapInDetails: true,
          location: null,
        });
      }
      await setPropertyPin(true);
      expect((await placesOf())["Terms room"]).toMatchObject({
        location: { latitude: 48.1394, longitude: 11.5835 },
      });
      await pool.query(
        `UPDATE hotel_catalog.property_locations
         SET latitude = NULL, longitude = NULL, geo_public = FALSE, map_display_mode = 'hidden'
         WHERE property_id = $1`,
        [scope.propertyId],
      );
      // VAY-2449: the hotel's Room Sorting, read live, reaches guests only once it saved its own.
      expect(mapped).not.toHaveProperty("roomSorting");
      await pool.query(
        "UPDATE booking.booking_settings SET room_sorting = $2 WHERE property_id = $1",
        [scope.propertyId, JSON.stringify({ ...DEFAULT_ROOM_SORTING, hideWithOneRoom: false })],
      );
      expect((await catalog.read(scope.propertyId))?.roomSorting).toEqual({
        enabled: true,
        hideWithOneRoom: false,
        options: ["recommended", "priceLow", "priceHigh", "roomSize"],
        defaultOption: "recommended",
      });
      // Switched off it still reaches guests: the page then keeps the hotel's own room order.
      await pool.query(
        "UPDATE booking.booking_settings SET room_sorting = room_sorting || '{\"enabled\": false}' WHERE property_id = $1",
        [scope.propertyId],
      );
      expect((await catalog.read(scope.propertyId))?.roomSorting?.enabled).toBe(false);
      await pool.query("DELETE FROM booking.booking_settings WHERE property_id = $1", [
        scope.propertyId,
      ]);
      const app = Fastify({ logger: false });
      await app.register(registerBookingWebPublicRoutes, {
        profileRepository: {
          async findProfileBySlug() {
            return null;
          },
        },
        checkoutAdapter: createTargetBookingWebCheckoutAdapter({
          externalChanges: externalBookingChanges,
          connectionString: url!,
          pool: single,
          inventoryReservationPort: createTargetPmsInventoryReservationPort(),
        }),
      });
      try {
        const response = await app.inject({
          method: "GET",
          url: `/hotels/${scope.propertyId}/pricing-offers`,
        });
        expect(response.statusCode).toBe(200);
        expect(response.headers["cache-control"]).toBe("no-store");
        expect(response.json()).toEqual(offers);
        expect(
          (await app.inject({ method: "GET", url: `/hotels/${randomUUID()}/pricing-offers` }))
            .statusCode,
        ).toBe(404);
      } finally {
        await app.close();
      }
      for (const change of [
        (content: NonNullable<typeof built>["publicContent"]) => {
          content.profile.hotel.propertyId = randomUUID();
        },
        (content: NonNullable<typeof built>["publicContent"]) => {
          (content.rooms as unknown[]).pop();
        },
        (content: NonNullable<typeof built>["publicContent"]) => {
          (content.rooms[0]!.rates as unknown[])[0] = {
            ratePlanId: "old",
            currency: "EUR",
            baseNightlyAmount: "100.00",
            refundable: true,
            paymentTiming: "pay_at_property",
          };
        },
      ]) {
        // After go-live the published page is only the go-live switch: its contents no longer
        // decide which rooms and offers guests see.
        const outdated = structuredClone(built!.publicContent);
        change(outdated);
        await publishContent(outdated);
        expect(await catalog.read(scope.propertyId)).toEqual(offers);
      }
      await publishContent(built!.publicContent);
      await pool.query(
        "UPDATE finance.payment_settings SET payments_enabled=false WHERE property_id=$1",
        [scope.propertyId],
      );
      expect(await pms.getSnapshot(request)).toEqual({ outcome: "unavailable", owner: "pms" });
    } finally {
      await single.end();
    }
  });
  /** "Publish booking page": public content with the current rooms and offers, built from the
   * current PMS pricing source as the publication projector records it, then activated. */
  async function publishBookingPage(scope: {
    propertyId: string;
    organizationId: string;
    actorUserId: string;
  }) {
    const id = scope.propertyId;
    const owner = await (async () => {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        return await lockCurrentPricingPublication(client, scope);
      } finally {
        await client.query("ROLLBACK");
        client.release();
      }
    })();
    const mapped = owner && mapReplacementPublicOffers(owner);
    if (!owner || !mapped) throw new Error("current offers required");
    const profile = structuredClone(PUBLIC_BOOKABILITY_FIXTURES[0]!.profile);
    profile.hotel.propertyId = id;
    profile.hotel.slug = id;
    const from = new Intl.DateTimeFormat("sv-SE", { timeZone: profile.hotel.timezone }).format(
      new Date(profile.generatedAt),
    );
    const through = new Date(Date.parse(from) + 365 * 86_400_000).toISOString().slice(0, 10);
    const hash = `sha256:${"a".repeat(64)}` as const;
    const built = buildBookingPublicContent({
      sourceManifestHash: hash,
      readinessHash: hash,
      profile,
      rooms: mapped.map((room) => ({
        roomTypeId: room.roomTypeId,
        name: "Suite",
        description: "",
        category: null,
        occupancy: { maxGuests: 2, maxAdults: 2, maxChildren: 0 },
        beds: [{ type: "king", quantity: 1 }],
        bedrooms: 1,
        bathrooms: 1,
        bathroomType: "private" as const,
        size: null,
        images: [{ url: "https://cdn.example.test/suite.webp" }],
        amenities: [],
        rates: room.offers,
      })),
      calendar: {
        sourceRevision: "calendar:1",
        materializedRevision: "calendar:1",
        currentLocalDate: from,
        coverageFrom: from,
        coverageThrough: through,
        materializedThrough: through,
        expectedDayCount: 366 * mapped.length,
        materializedDayCount: 366 * mapped.length,
        gapCount: 0,
        roomTypeIds: mapped.map((room) => room.roomTypeId),
        observedAt: profile.generatedAt,
      },
      finance: {
        defaultCurrency: "EUR",
        supportedCurrencies: ["EUR"],
        onlinePayment: true,
        payAtProperty: true,
        readyPaymentMethods: ["card", "pay_at_property"],
      },
    });
    if (!built) throw new Error("public content required");
    const revisionId = randomUUID();
    await pool.query(
      `INSERT INTO distribution.public_booking_content_revisions
      (id,property_id,revision_number,readiness_contract_version,source_manifest,source_manifest_hash,readiness_hash,readiness_product,readiness_status,public_content,built_by_user_id)
      SELECT $1::uuid,$2::uuid,COALESCE(max(revision_number),0)+1,'onboarding-product-readiness.v1',
        $3::jsonb,$4::text,$4::text,'booking','ready',$5::jsonb,$6::uuid
      FROM distribution.public_booking_content_revisions WHERE property_id=$2::uuid`,
      [
        revisionId,
        id,
        {
          contractVersion: "onboarding-source-manifest.v1",
          propertyId: id,
          sources: [
            {
              ownerDomain: "pms",
              entityType: "pms_pricing_publication.v2",
              entityId: id,
              revision: owner.pmsSourceRevision,
            },
          ],
        },
        hash,
        built.publicContent,
        scope.actorUserId,
      ],
    );
    await pool.query(
      `INSERT INTO distribution.active_public_booking_revision(property_id,content_revision_id,activated_by_user_id)
      VALUES($1,$2,$3) ON CONFLICT(property_id) DO UPDATE SET content_revision_id=EXCLUDED.content_revision_id`,
      [id, revisionId, scope.actorUserId],
    );
    return mapped;
  }
  it("makes a hotel with saved prices and free rooms ready and serves its offers (VAY-2123)", async () => {
    const f = await publicFixture(false, undefined, undefined, payable, false, true),
      id = f.scope.propertyId;
    const publisher = createTargetPublicBookabilityPublicationCommandPort({
      connectionString: url!,
      pool,
    });
    const readiness = async () =>
      (
        await pool.query(
          `SELECT freshness_status AS freshness,public_setup_completeness AS setup
          FROM distribution.public_hotel_bookability_profiles WHERE property_id=$1`,
          [id],
        )
      ).rows[0];
    await publisher.publish({ propertyId: id });
    // Everything else is set up; only the sellable room offers are missing.
    expect((await readiness()).setup.missing).toEqual([
      "availability_source",
      "sellable_availability",
      "freshness",
    ]);
    await pool.query(
      `INSERT INTO pms.inventory_days(property_id,room_type_id,stay_date,total_count,available_count)
      SELECT $1::uuid,room.id,(now() AT TIME ZONE 'Etc/UTC')::date + day,2,2
      FROM pms.room_types room CROSS JOIN generate_series(0,1) day WHERE room.property_id=$1::uuid`,
      [id],
    );
    await f.publishPrices();
    const projector = createTargetPmsInventoryPublicOfferProjection({
      connectionString: url!,
      pool,
      refreshPublicBookability: async ({ propertyId }) => {
        await publisher.publish({ propertyId });
      },
    });
    await expect(projector.projectPending({ propertyId: id })).resolves.toEqual({
      profileAvailable: true,
      pendingEvents: 1,
      projectedOfferDays: 6,
    });
    expect(await readiness()).toMatchObject({
      freshness: "fresh",
      setup: { status: "ready", missing: [] },
    });

    const mapped = await publishBookingPage(f.scope);
    const offers = await createPublicPricingOfferCatalog(pool).read(id);
    expect(
      Object.fromEntries(
        (offers?.rooms ?? []).map((room) => [
          room.roomTypeId,
          room.offers.map((offer) => offer.publicOfferKey),
        ]),
      ),
    ).toEqual(
      Object.fromEntries(
        mapped.map((room) => [room.roomTypeId, room.offers.map((offer) => offer.ratePlanId)]),
      ),
    );
    expect(offers?.rooms.flatMap((room) => room.offers)).toHaveLength(3);
    // VAY-2320: each rate says how it is paid, so a group combines rates paid the same way.
    expect(
      offers?.rooms.flatMap((room) => room.offers.map((offer) => offer.paymentSchedule)),
    ).toEqual([{ kind: "full" }, { kind: "full" }, { kind: "full" }]);
  });
  /** VAY-2458: a stay guests can book, set up as VAY-2123 above, with free rooms for 40 days. */
  async function bookableStay(
    configure?: (snapshot: PricingStorageSnapshot) => PricingStorageSnapshot,
    roomChildren = 0,
    policy?: FixedChargePolicy,
  ) {
    const f = await publicFixture(false, configure, policy, payable, false, true, roomChildren),
      id = f.scope.propertyId;
    const publisher = createTargetPublicBookabilityPublicationCommandPort({
      connectionString: url!,
      pool,
    });
    await publisher.publish({ propertyId: id });
    await pool.query(
      `INSERT INTO pms.inventory_days(property_id,room_type_id,stay_date,total_count,available_count)
      SELECT $1::uuid,room.id,(now() AT TIME ZONE 'Etc/UTC')::date + day,2,2
      FROM pms.room_types room CROSS JOIN generate_series(0,40) day WHERE room.property_id=$1::uuid`,
      [id],
    );
    await f.publishPrices();
    await createTargetPmsInventoryPublicOfferProjection({
      connectionString: url!,
      pool,
      refreshPublicBookability: async ({ propertyId }) => {
        await publisher.publish({ propertyId });
      },
    }).projectPending({ propertyId: id });
    await publishBookingPage(f.scope);
    return f;
  }
  const localDay = async (days: number) =>
    (
      await pool.query("SELECT ((now() AT TIME ZONE 'Etc/UTC')::date + $1::int)::text AS day", [
        days,
      ])
    ).rows[0].day as string;
  it("shows display prices equal to the stay page's without its locks (VAY-2458)", async () => {
    const f = await bookableStay(),
      id = f.scope.propertyId;
    await pool.query(
      `INSERT INTO booking.promo_definitions(property_id,code,discount_type,discount_value,max_uses,min_booking_value)
      VALUES($1,'SAVE','percentage',10,100,NULL)`,
      [id],
    );
    const display = createPublicPricingDisplayPool({ connectionString: url!, max: 2 });
    try {
      const binding = createPublicPricingStayPrices(pool, createPublicPricingOfferCatalog(pool));
      const shown = createPublicPricingStayPrices(
        display,
        createPublicPricingOfferCatalog(display),
      );
      const [checkIn, checkOut] = [await localDay(5), await localDay(7)];
      const queries = [
        { checkIn, checkOut, adults: 2, children: 0, promoCode: null },
        { checkIn, checkOut, adults: 2, children: 0, promoCode: "SAVE" },
        {
          checkIn,
          checkOut,
          adults: 3,
          children: 0,
          promoCode: null,
          room: { adults: 1, children: 0 },
        },
        { checkIn, checkOut, adults: 4, children: 0, promoCode: null },
      ];
      const expected = [];
      for (const query of queries) {
        const read = await binding.read(id, query);
        expect(read).not.toBeNull();
        expect(await shown.read(id, query)).toEqual(read);
        expected.push(read);
      }
      expect(
        expected[0]!.rooms
          .flatMap((room) => room.offers)
          .filter((offer) => offer.status === "priced"),
      ).not.toHaveLength(0);

      // A quote of the account holds its locks; the display read doesn't wait for them.
      const holder = await pool.connect();
      try {
        await holder.query("BEGIN");
        expect(await lockPublicPricingAuthority(holder, id)).toEqual({
          propertyId: id,
          organizationId: f.scope.organizationId,
        });
        expect(await shown.read(id, queries[0]!)).toEqual(expected[0]);
      } finally {
        await holder.query("ROLLBACK");
        holder.release();
      }

      // Nor does a quote wait for display reads: the account's locks stay free throughout.
      const probe = await pool.connect();
      let probes = 0,
        reading = true;
      const watching = (async () => {
        while (reading) {
          await probe.query("BEGIN");
          try {
            await probe.query("SET LOCAL lock_timeout = '20ms'");
            expect(await lockPublicPricingAuthority(probe, id)).not.toBeNull();
            probes++;
          } finally {
            await probe.query("ROLLBACK");
          }
        }
      })();
      try {
        for (const query of queries) await shown.read(id, query);
      } finally {
        reading = false;
        await watching.finally(() => probe.release());
      }
      expect(probes).toBeGreaterThan(0);

      // Display transactions can't write, and nothing runs outside one.
      const writer = await display.connect();
      try {
        await writer.query("BEGIN ISOLATION LEVEL READ COMMITTED");
        expect(
          (await writer.query("SHOW transaction_isolation")).rows[0].transaction_isolation,
        ).toBe("repeatable read");
        await expect(
          writer.query("UPDATE identity.organizations SET name=name WHERE id=$1", [
            f.scope.organizationId,
          ]),
        ).rejects.toMatchObject({ code: "25006" });
      } finally {
        await writer.query("ROLLBACK");
        writer.release();
      }
      await expect(display.query("SELECT 1")).rejects.toThrow("use connect()");
      // A lock clause the rewrite missed fails in a read-only transaction rather than locks.
      const raw = await pool.connect();
      try {
        await raw.query("BEGIN READ ONLY");
        await expect(
          raw.query("SELECT 1 FROM identity.organizations WHERE id=$1 FOR SHARE", [
            f.scope.organizationId,
          ]),
        ).rejects.toMatchObject({ code: "25006" });
      } finally {
        await raw.query("ROLLBACK");
        raw.release();
      }
    } finally {
      await display.end();
    }
  });
  it("prices all 13 stays of an agency page at once while the account's quotes go on (VAY-2458)", async () => {
    const organizationId = randomUUID(),
      suffix = organizationId.slice(0, 8);
    sharedOrganization = organizationId;
    const stays = [];
    try {
      // 13 stays on the page; one ready but left off it; one included without a type; one
      // included and taken offline.
      for (let index = 0; index < 16; index++) stays.push(await bookableStay());
    } finally {
      sharedOrganization = null;
    }
    const other = await bookableStay(); // Another account's stay.
    const ids = [...stays, other].map((stay) => stay.scope.propertyId);
    await pool.query(
      "UPDATE hotel_catalog.properties SET property_type='hotel' WHERE id=ANY($1::uuid[])",
      [ids.filter((_, index) => index !== 14)],
    );
    await pool.query(
      "UPDATE hotel_catalog.property_locations SET latitude=-8.5,longitude=115.26 WHERE property_id=ANY($1::uuid[])",
      [ids],
    );
    await pool.query(
      "UPDATE hotel_catalog.properties SET lifecycle_status='provisioning' WHERE id=$1",
      [ids[15]],
    );
    const slug = `agency-${suffix}`;
    await pool.query(
      `INSERT INTO booking.account_booking_pages(organization_id,slug,live,settings) VALUES($1,$2,true,$3)`,
      [organizationId, slug, defaultAccountBookingPageSettings("Agency test")],
    );
    // Included: the 13, the one without a type, the one offline and the other account's stay.
    // Not: ids[13].
    const included = [...ids.slice(0, 13), ids[14]!, ids[15]!, ids[16]!];
    await pool.query(
      `INSERT INTO booking.account_booking_page_properties(organization_id,property_id,position)
      SELECT $1::uuid, included.id, included.position::int - 1
      FROM unnest($2::uuid[]) WITH ORDINALITY AS included(id, position)`,
      [organizationId, [...included].reverse()],
    );
    // Only the first stay has the code.
    await pool.query(
      `INSERT INTO booking.promo_definitions(property_id,code,discount_type,discount_value,max_uses,min_booking_value)
      VALUES($1,'SAVE','percentage',10,100,NULL)`,
      [ids[0]],
    );
    const gate = activeBookingPublicationGateConfig();
    configureActiveBookingPublicationGate({ servesPublications: true, manualPayments: false });
    // As in production: the pool runtime shares and bounds pools.
    const runtimePg = { Pool: pg.Pool };
    const runtime = installPostgresPoolRuntime(runtimePg);
    const display = createPublicPricingDisplayPool(
      { connectionString: url!, max: 4 },
      runtimePg.Pool,
    );
    // Quotes and acceptances for the account's stays, refused if they wait 200ms for a lock.
    const quotes = new pg.Pool({ connectionString: url, max: 2, options: "-c lock_timeout=200ms" });
    try {
      const displayOffers = createPublicPricingOfferCatalog(display);
      const displayPrices = createPublicPricingStayPrices(display, displayOffers);
      const agency = createAgencyStayPrices({
        pageStays: (page) => readLiveAccountBookingPageStays(pool, page),
        promoStays: (propertyIds, code) => readStaysWithPromoCode(pool, propertyIds, code),
        offers: (stay) => displayOffers.read(stay),
        stayPrices: (stay, query, offered, budget) =>
          displayPrices.readOffered(stay, query, offered, budget),
        freeWindows: (stay, dates, slots, offered) =>
          readFreeWindows(display, stay, dates, slots, offered, NEXT_FREE_TRIES),
      });
      const [checkIn, checkOut] = [await localDay(5), await localDay(7)];
      const search = parseAgencyStayPricesQuery({ checkIn, checkOut, adults: "2" })!;
      // Stay 2 is full on the searched nights and closed the night after: its next free stay of
      // two nights arrives three days later.
      await pool.query(
        `UPDATE pms.inventory_days SET available_count=0
        WHERE property_id=$1 AND stay_date IN ($2::date,$3::date)`,
        [ids[1], checkIn, await localDay(6)],
      );
      await pool.query(
        "UPDATE pms.inventory_days SET available_count=0,status='closed' WHERE property_id=$1 AND stay_date=$2::date",
        [ids[1], checkOut],
      );
      const owner = await stays[0]!.readPublic();
      const selection = {
        version: "public-pricing-selection.v1",
        checkIn,
        checkOut,
        currency: "EUR",
        rooms: [
          {
            selectionId: "one",
            publicOfferKey: publicPricingOfferBindings(owner!)[0]!.publicOfferKey,
            guests: { adults: 1, childAgesAtCheckIn: [] as number[] },
          },
        ],
        addons: [],
        promoCode: null,
      };
      const quoteStore = createCurrentPricingQuoteStore(quotes, 300);
      const issued = await quoteStore.issue(ids[0]!, {
        requestId: randomUUID(),
        selection,
        paymentMethod: "pay_at_property",
      });
      expect(issued.quote).toBeTruthy();
      // What accepting a quote runs first: its revalidation under the account's locks.
      const revalidate = async () => {
        const client = await quotes.connect();
        try {
          await client.query("BEGIN");
          return await lockCurrentQuoteRevalidation(client, ids[0]!, issued.quote!.quoteId);
        } finally {
          await client.query("ROLLBACK");
          client.release();
        }
      };
      expect(await revalidate()).not.toBeNull();

      let reading = true;
      const quoteTimes: number[] = [];
      const acceptTimes: number[] = [];
      const quoting = (async () => {
        while (reading) {
          let started = performance.now();
          await quoteStore.issue(ids[0]!, {
            requestId: randomUUID(),
            selection,
            paymentMethod: "pay_at_property",
          });
          quoteTimes.push(performance.now() - started);
          started = performance.now();
          await revalidate();
          acceptTimes.push(performance.now() - started);
        }
      })();
      const started = performance.now();
      let result;
      try {
        result = await agency.read(slug, search);
      } finally {
        reading = false;
        await quoting;
      }
      const took = performance.now() - started;
      console.info(
        `VAY-2458: 13 stays in ${Math.round(took)}ms; meanwhile ${quoteTimes.length} quotes (slowest ${Math.round(Math.max(...quoteTimes))}ms) and ${acceptTimes.length} acceptance checks (slowest ${Math.round(Math.max(0, ...acceptTimes))}ms)`,
      );
      // In the page's order; never the stay left off, the one not ready, the one offline or
      // another account's.
      expect(result?.stays.map((stay) => stay.propertyId)).toEqual(ids.slice(0, 13).reverse());
      expect(
        result?.stays.filter((stay) => stay.status === "available").map((stay) => stay.propertyId),
      ).toEqual(
        ids
          .slice(0, 13)
          .reverse()
          .filter((id) => id !== ids[1]),
      );
      expect(result?.stays.every((stay) => stay.rooms === 1 && stay.pricesComplete)).toBe(true);
      expect(result?.stays.find((stay) => stay.propertyId === ids[1])).toMatchObject({
        status: "unavailable",
        price: null,
        nextFree: { checkIn: await localDay(8), checkOut: await localDay(10) },
      });
      // Measured 0.9s on the CI-sized worker before; quotes meanwhile took at most 0.1s.
      expect(took).toBeLessThan(5_000);
      expect(quoteTimes.length).toBeGreaterThan(0);

      // A card's price is the lowest the stay's own page shows for the same search: the whole
      // party in one room, as the page opens; and with two rooms, a room each.
      const stayPage = createPublicPricingStayPrices(pool, createPublicPricingOfferCatalog(pool));
      const lowest = async (stay: string, query: StayPricesQuery) =>
        (await stayPage.read(stay, query))!.rooms
          .flatMap((room) => (room.availability === "available" ? room.offers : []))
          .flatMap((offer) => (offer.status === "priced" ? [BigInt(offer.totalMinor)] : []))
          .sort((a, b) => (a < b ? -1 : 1))[0];
      const pageQuery = (promoCode: string | null, adults = 2) => ({
        checkIn,
        checkOut,
        adults,
        children: 0,
        promoCode,
        room: { adults: 2, children: 0 },
      });
      expect(result?.stays.at(-1)?.price?.totalMinor).toBe(
        (await lowest(ids[0]!, pageQuery(null)))?.toString(),
      );
      const twoRooms = await agency.read(slug, { ...search, adults: 4, rooms: 2 });
      expect(twoRooms?.stays.at(-1)).toMatchObject({ status: "available", rooms: 2 });
      expect(twoRooms?.stays.at(-1)?.price?.totalMinor).toBe(
        (2n * (await lowest(ids[0]!, pageQuery(null, 4)))!).toString(),
      );

      // A promo code prices only the stay that has it.
      const promo = await agency.read(slug, { ...search, promoCode: "SAVE" });
      expect(promo?.stays.at(-1)?.price).toMatchObject({
        promoApplied: true,
        totalMinor: (await lowest(ids[0]!, pageQuery("SAVE")))?.toString(),
      });
      expect(BigInt(promo!.stays.at(-1)!.price!.totalMinor)).toBeLessThan(
        BigInt(result!.stays.at(-1)!.price!.totalMinor),
      );
      expect(promo?.stays.slice(0, -1).map((stay) => stay.price)).toEqual(
        result?.stays.slice(0, -1).map((stay) => stay.price),
      );

      // A page that isn't live has no prices.
      await pool.query(
        "UPDATE booking.account_booking_pages SET live=false WHERE organization_id=$1",
        [organizationId],
      );
      expect(await agency.read(slug, search)).toBeNull();
    } finally {
      configureActiveBookingPublicationGate(gate);
      await display.end();
      await runtime.close();
      await quotes.end();
    }
  }, 300_000);
  it("searches a stay as its booking page prices it, writing nothing (VAY-2533)", async () => {
    // Rooms for two adults and a child aged 0-11, who pays 15.00 a night; the second room takes
    // stays of three nights or more. Each booking pays a 50.00 cleaning fee on top.
    const rules = {
      minArrivalNights: 1,
      maxStayNights: null,
      closedToArrival: false,
      closedToDeparture: false,
      stopSell: false,
    };
    const f = await bookableStay(
      (snapshot) => ({
        ...snapshot,
        rooms: snapshot.rooms.map((room, index) => ({
          ...room,
          capacity: { total: 3, adults: 2, children: 1 },
          children: {
            adultFromAge: 12,
            bands: [
              { fromAge: 0, throughAge: 11, nightlyMinor: "1500", countsTowardCapacity: true },
            ],
          },
          offers: room.offers.map((offer) => ({
            ...offer,
            restrictions: {
              kind: "own" as const,
              rules: { ...rules, minArrivalNights: index === 1 ? 3 : 1 },
              seasons: [],
              dates: [],
            },
          })),
        })),
      }),
      1,
      {
        version: "booking.fixed-charges.v1",
        currency: "EUR",
        charges: [
          {
            id: "cleaning",
            name: "Cleaning",
            unit: "booking",
            amountMinor: "5000",
            minimumAge: null,
            included: false,
            collect: "property",
          },
        ],
      },
    );
    const id = f.scope.propertyId;
    const [first, second] = f.snapshot.rooms.map((room) => room.roomTypeId) as [string, string];
    // As production now: no card payments, no bank transfer or PayPal.
    const payments = { card: false, deposits: false, manual: [] };
    const [checkIn, checkOut] = [await localDay(5), await localDay(7)];
    const quotesFor = async () =>
      Number(
        (await pool.query("SELECT count(*) FROM booking.pricing_quotes WHERE property_id=$1", [id]))
          .rows[0].count,
      );
    const live = createPgLiveStaySearch({ connectionString: url!, payments });
    const search = (adults: number, childAges: number[]) =>
      live.search({ propertyId: id, stay: { checkIn, checkOut }, adults, childAges });
    try {
      // The booking page's own room prices, one room for these guests.
      const page = createPublicPricingStayPrices(
        pool,
        createPublicPricingOfferCatalog(pool, { payments }),
      );
      const pagePrices = async (party: number, room: number) =>
        new Map(
          (await page.read(id, {
            checkIn,
            checkOut,
            adults: party,
            children: 0,
            promoCode: null,
            room: { adults: room, children: 0 },
          }))!.rooms.flatMap((one) =>
            one.offers.flatMap((offer) =>
              offer.status === "priced"
                ? [[`${one.roomTypeId}|${offer.publicOfferKey}`, offer.totalMinor] as const]
                : [],
            ),
          ),
        );
      const rates = (result: Awaited<ReturnType<typeof search>>) =>
        new Map(
          result.rooms.flatMap((room) =>
            room.rates.map((rate) => [
              `${room.roomTypeId}|${rate.publicOfferKey}`,
              rate.totalMinor,
            ]),
          ),
        );

      // A couple: the first room's two rates, at the booking page's prices; the second room
      // needs three nights.
      const couple = await search(2, []);
      expect(couple).toMatchObject({ status: "available", split: null, nearestFree: null });
      const rooms = new Map(couple.rooms.map((room) => [room.roomTypeId, room]));
      expect(rooms.get(first)).toMatchObject({ status: "available", roomsLeft: 2 });
      expect(rooms.get(second)).toMatchObject({ status: "minimum_stay", minNights: 3, rates: [] });
      expect(rates(couple)).toEqual(await pagePrices(2, 2));
      expect(rates(couple).size).toBe(2);

      // With their 8-year-old: the child is priced, 15.00 a night.
      const family = await search(2, [8]);
      expect(family).toMatchObject({ status: "available", childrenPriced: true });
      const familyRates = family.rooms.find((room) => room.roomTypeId === first)!.rates;
      expect(familyRates).toHaveLength(2);
      for (const rate of familyRates)
        expect(
          BigInt(rate.totalMinor!) - BigInt(rates(couple).get(`${first}|${rate.publicOfferKey}`)!),
        ).toBe(3000n);

      // Three adults: no room takes them; two of the first rooms do, chosen by the booking page's
      // price for each room, and priced as one booking: the cleaning fee once, not per room.
      const three = await search(3, []);
      expect(three.status).toBe("available");
      expect(three.rooms.map((room) => room.status)).toEqual(["too_small", "too_small"]);
      expect(three.split!.rooms.map((room) => [room.roomTypeId, room.adults])).toEqual([
        [first, 2],
        [first, 1],
      ]);
      const lowest = (prices: Map<string, string>) =>
        [...prices]
          .filter(([key]) => key.startsWith(`${first}|`))
          .map(([, total]) => BigInt(total))
          .sort((a, b) => (a < b ? -1 : 1))[0]!;
      expect(BigInt(three.split!.totalMinor)).toBe(
        lowest(await pagePrices(3, 2)) + lowest(await pagePrices(3, 1)) - 5000n,
      );

      // Searching wrote nothing; the quotes /book issues for the same stays cost what it said.
      expect(await quotesFor()).toBe(0);
      for (const rate of familyRates) {
        const issued = await createCurrentPricingQuoteStore(pool, 300).issue(id, {
          requestId: randomUUID(),
          selection: {
            version: "public-pricing-selection.v1",
            checkIn,
            checkOut,
            currency: "EUR",
            rooms: [
              {
                selectionId: "family",
                publicOfferKey: rate.publicOfferKey,
                guests: { adults: 2, childAgesAtCheckIn: [8] },
              },
            ],
            addons: [],
            promoCode: null,
          },
          paymentMethod: "pay_at_property",
        });
        expect(issued.quote?.evidence.totalMinor).toBe(rate.totalMinor);
      }
      const pair = await createCurrentPricingQuoteStore(pool, 300).issue(id, {
        requestId: randomUUID(),
        selection: {
          version: "public-pricing-selection.v1",
          checkIn,
          checkOut,
          currency: "EUR",
          rooms: three.split!.rooms.map((room, index) => ({
            selectionId: `room-${index + 1}`,
            publicOfferKey: room.rate.publicOfferKey,
            guests: { adults: room.adults, childAgesAtCheckIn: [] },
          })),
          addons: [],
          promoCode: null,
        },
        paymentMethod: "pay_at_property",
      });
      expect(pair.quote?.evidence.totalMinor).toBe(three.split!.totalMinor);
      const issued = await quotesFor();
      expect(issued).toBe(3);

      // The first room sold out on the first night: nothing for a couple, and the second room
      // still needs three nights; a day later the first room is free for two.
      await pool.query(
        `UPDATE pms.inventory_days SET available_count=0
        WHERE property_id=$1 AND room_type_id=$2 AND stay_date=$3::date`,
        [id, first, checkIn],
      );
      const full = await search(2, []);
      expect(full).toMatchObject({
        status: "unavailable",
        split: null,
        nearestFree: { checkIn: await localDay(6), checkOut: await localDay(8) },
      });
      expect(new Map(full.rooms.map((room) => [room.roomTypeId, room.status]))).toEqual(
        new Map([
          [first, "sold_out"],
          [second, "minimum_stay"],
        ]),
      );
      expect(await quotesFor()).toBe(issued);
    } finally {
      await live.close();
    }
  }, 120_000);
  it("names each rate by an id a price save keeps, so a Concierge offer finds it again (VAY-2543)", async () => {
    const f = await bookableStay(),
      id = f.scope.propertyId;
    const [checkIn, checkOut] = [await localDay(5), await localDay(7)];
    const live = createPgLiveStaySearch({
      connectionString: url!,
      payments: { card: false, deposits: false, manual: [] },
    });
    const rates = async () =>
      new Map(
        (
          await live.search({
            propertyId: id,
            stay: { checkIn, checkOut },
            adults: 2,
            childAges: [],
          })
        ).rooms.flatMap((room) =>
          room.rates.map(
            (rate) => [`${room.roomTypeId}|${rate.rateId}`, rate.publicOfferKey] as const,
          ),
        ),
      );
    try {
      const before = await rates();
      expect(before.size).toBeGreaterThan(0);
      expect([...before.keys()].filter((rate) => rate.endsWith("|null"))).toEqual([]);
      // The same rooms and prices saved again: every key changes, every rate keeps its id.
      await savePrices(f, 2, (room) => room);
      const after = await rates();
      expect([...after.keys()]).toEqual([...before.keys()]);
      for (const [rate, key] of after) expect(key).not.toBe(before.get(rate));
    } finally {
      await live.close();
    }
  }, 120_000);
  /** "Save prices" for the next revision, with its Finance evidence and charge declaration. */
  async function savePrices(
    f: Awaited<ReturnType<typeof publicFixture>>,
    revision: number,
    change: (
      room: PricingStorageSnapshot["rooms"][number],
    ) => PricingStorageSnapshot["rooms"][number],
    owners: { sources: PricingStorageSources; terms: typeof f.terms } = f,
  ) {
    const rooms = f.snapshot.rooms.map((room) => change({ ...room, revision }));
    const finance = await (async () => {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        return await lockFinanceReplacementPricingReadiness(client, {
          propertyId: f.scope.propertyId,
          currency: "EUR",
          pricingRevision: revision,
          terms: owners.terms.filter((terms) =>
            rooms.some(
              (room) =>
                room.roomTypeId === terms.roomTypeId &&
                room.offers.some((offer) => offer.id === terms.offerId),
            ),
          ),
        });
      } finally {
        await client.query("ROLLBACK");
        client.release();
      }
    })();
    if (finance.kind !== "ready") throw new Error("finance evidence required");
    const next: PricingStorageSnapshot = {
      currency: "EUR",
      ownerReferences: { finance: finance.evidenceId },
      rooms,
    };
    const draftId = randomUUID();
    await pool.query(
      `INSERT INTO pms.pricing_v2_drafts(property_id,draft_id,draft_revision,base_revision,source_revisions,snapshot,actor_user_id)
      VALUES($1,$2,1,$3,$4,$5,$6)`,
      [f.scope.propertyId, draftId, revision - 1, owners.sources, next, f.scope.actorUserId],
    );
    const charges = await createReplacementChargeDeclarationStore(pool).confirm(
      f.context,
      f.scope,
      {
        draftId,
        expectedDraftRevision: 1,
        claimedFingerprint: replacementChargeFingerprint(f.scope.propertyId, next, owners.sources)!,
        declaration: "all_mandatory_charges_included",
        requestId: randomUUID(),
      },
    );
    await createReplacementPricingStore(pool, createReplacementPricingStorageGuard(f.context)).save(
      f.scope,
      {
        requestId: randomUUID(),
        expectedRevision: revision - 1,
        sources: owners.sources,
        snapshot: { ...next, ownerReferences: { ...next.ownerReferences, charges: charges.id } },
      },
    );
  }
  it("tells guests each option's cancellation before a quote (VAY-2188)", async () => {
    const flexible = {
      kind: "flexible",
      terms: {
        type: "free_until_days_before_arrival",
        freeCancellationDeadlineDays: 3,
        afterDeadlinePenalty: "full_booking_amount",
        noShowPenalty: "full_booking_amount",
      },
    } as const;
    const f = await publicFixture(true, undefined, undefined, (terms) =>
      payable(terms.offerId === "other" ? { ...terms, cancellation: flexible } : terms),
    );
    await publishBookingPage(f.scope);
    const read = await createPublicPricingOfferCatalog(pool).read(f.scope.propertyId);
    const shown = new Map(
      (read?.rooms ?? []).flatMap((room) =>
        room.offers.map((offer) => [offer.publicOfferKey, offer.cancellation] as const),
      ),
    );
    // Each offer by its own key: only "other" has free cancellation.
    const bindings = publicPricingOfferBindings((await f.readPublic())!);
    expect(shown.size).toBe(bindings.length);
    for (const binding of bindings)
      expect(shown.get(binding.publicOfferKey), binding.offerId).toEqual(
        binding.offerId === "other"
          ? { kind: "free_until_days_before_arrival", days: 3 }
          : { kind: "non_refundable" },
      );
    // Only what a guest may know before a quote: no penalties, revisions or payment terms (only
    // the ways guests can pay now, VAY-2309).
    expect(JSON.stringify(read)).not.toMatch(/Penalty|termsRevision|acceptedMethods/);
  });
  it("tells guests a meal in the hotel's own words only where it wrote one (VAY-2281)", async () => {
    const text = "Buffet breakfast in the Stube, 7:00–10:30";
    const f = await publicFixture(
      true,
      (snapshot) => ({
        ...snapshot,
        rooms: snapshot.rooms.map((room, index) => ({
          ...room,
          offers: room.offers.map((offer) =>
            index === 0 && offer.id === "other"
              ? {
                  ...offer,
                  meal: {
                    kind: "breakfast",
                    charge: { kind: "room", amountMinor: "0" },
                    description: text,
                  },
                }
              : offer,
          ),
        })),
      }),
      undefined,
      payable,
    );
    await publishBookingPage(f.scope);
    const read = await createPublicPricingOfferCatalog(pool).read(f.scope.propertyId);
    const bindings = publicPricingOfferBindings((await f.readPublic())!);
    const described = bindings.find(
      (b) => b.roomTypeId === f.snapshot.rooms[0]!.roomTypeId && b.offerId === "other",
    )!.publicOfferKey;
    const offers = (read?.rooms ?? []).flatMap((room) => room.offers);
    expect(offers).toHaveLength(bindings.length);
    for (const offer of offers)
      if (offer.publicOfferKey === described)
        expect(offer).toMatchObject({ mealPlan: "breakfast", mealDescription: text });
      else expect(offer).not.toHaveProperty("mealDescription");
  });
  it("lists rooms in the hotel's saved room order, read live (VAY-2315)", async () => {
    const f = await publicFixture(true, undefined, undefined, payable),
      id = f.scope.propertyId;
    await publishBookingPage(f.scope);
    const catalog = createPublicPricingOfferCatalog(pool);
    const names = async () => (await catalog.read(id))?.rooms.map((room) => room.name) ?? null;
    const keys = async () =>
      (await catalog.read(id))?.rooms
        .flatMap((room) => room.offers.map((offer) => offer.publicOfferKey))
        .sort() ?? null;
    // Calendar → Reorder rooms writes only room_types.sort_order (VAY-2294).
    const reorder = async (first: string, second: string) => {
      for (const [sortOrder, name] of [first, second].entries())
        await pool.query(
          "UPDATE pms.room_types SET sort_order=$3 WHERE property_id=$1 AND name=$2",
          [id, name, sortOrder],
        );
    };
    const sourceRevision = async () => (await f.readPublic())?.pmsSourceRevision;
    const [firstById, lastById] = (
      await pool.query<{ name: string }>(
        "SELECT name FROM pms.room_types WHERE property_id=$1 ORDER BY id",
        [id],
      )
    ).rows.map((row) => row.name) as [string, string];
    const offered = await keys();
    const revision = await sourceRevision();
    expect(revision).toMatch(/^booking\.pms\.publication\.v2:/);

    // Rooms with the same place fall back to their names, as in the Calendar.
    expect(await names()).toEqual(["Second room", "Terms room"]);
    // The saved order wins over room type ids, either way round.
    await reorder(lastById, firstById);
    expect(await names()).toEqual([lastById, firstById]);
    await reorder(firstById, lastById);
    expect(await names()).toEqual([firstById, lastById]);
    // A new order needs no new prices or publication: the same offers, nothing stale.
    expect(await keys()).toEqual(offered);
    expect(await sourceRevision()).toBe(revision);
  });
  it("serves every saved change after go-live without republishing (VAY-2129)", async () => {
    const f = await publicFixture(true, undefined, undefined, payable),
      id = f.scope.propertyId,
      secondRoomId = f.snapshot.rooms[1]!.roomTypeId;
    const catalog = createPublicPricingOfferCatalog(pool);
    const keys = async () =>
      (await catalog.read(id))?.rooms.flatMap((room) =>
        room.offers.map((offer) => offer.publicOfferKey),
      ) ?? null;
    // Compare rooms by name, whatever the hotel's room order.
    const byName = <T extends { name: string }>(rooms: readonly T[]) =>
      [...rooms].sort((a, b) => a.name.localeCompare(b.name));
    const shown = async () => {
      const read = await catalog.read(id);
      return read
        ? byName(read.rooms).map((room) => [room.name, room.offers.map((offer) => offer.mealPlan)])
        : null;
    };
    const photos = async (source: typeof catalog) =>
      Object.fromEntries(
        ((await source.read(id))?.rooms ?? []).map((room) => [room.name, room.images]),
      );
    const nightPrice = async (publicOfferKey: string, adults = 1) => {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const stay = await lockPublicPricingRoomStay(client, id, {
          version: "public-pricing-selection.v1",
          checkIn: "2026-10-01",
          checkOut: "2026-10-02",
          currency: "EUR",
          rooms: [
            { selectionId: "one", publicOfferKey, guests: { adults, childAgesAtCheckIn: [] } },
          ],
          addons: [],
          promoCode: null,
        });
        return stay?.roomMinor ?? null;
      } finally {
        await client.query("ROLLBACK");
        client.release();
      }
    };
    // Saved prices alone are not public: the hotel goes live with its first publication.
    expect(await catalog.read(id)).toBeNull();
    const first = (await publishBookingPage(f.scope)).flatMap((room) =>
      room.offers.map((offer) => offer.ratePlanId),
    );
    expect([...(await keys())!].sort()).toEqual([...first].sort());
    expect(await nightPrice(first[0]!)).toBe("10000");

    // Approved public room photos come from the media CDN; anything else leaves the room without.
    const serving = {
      bucketName: "vayada-media-test",
      cdnBaseUrl: "https://cdn.example.test",
      publicPathPrefix: "media",
    };
    const mediaObjectId = randomUUID();
    const checksum = createHash("sha256").update(`${mediaObjectId}:original_safe`).digest("hex");
    const storageKey = `public/media/${mediaObjectId}/original_safe/sha256-${checksum}.webp`;
    const photoUrl = `https://cdn.example.test/media/${mediaObjectId}/original_safe/sha256-${checksum}.webp`;
    await pool.query(
      `INSERT INTO platform.media_objects (
         id, bucket, storage_key, storage_kind, visibility, purpose,
         owner_organization_id, property_id, resource_product, resource_type,
         resource_id, lifecycle_status, content_type, width_px, height_px,
         size_bytes, checksum_sha256, public_approved, created_by_user_id
       ) VALUES (
         $1::uuid, $2, $3, 'vayada_managed', 'public', 'property.gallery_image',
         $4::uuid, $5::uuid, 'hotel_catalog', 'property', $5,
         'active', 'image/webp', 1200, 800, 900, $6, TRUE, $7::uuid
       )`,
      [
        mediaObjectId,
        serving.bucketName,
        storageKey,
        f.scope.organizationId,
        id,
        checksum,
        f.scope.actorUserId,
      ],
    );
    await pool.query(
      `INSERT INTO platform.media_variants (
         media_object_id, variant_name, visibility, storage_key, content_type,
         width_px, height_px, size_bytes, checksum_sha256, public_cdn_url
       ) VALUES ($1::uuid, 'original_safe', 'public', $2, 'image/webp', 1200, 800, 900, $3, $4)`,
      [mediaObjectId, storageKey, checksum, photoUrl],
    );
    await pool.query(
      `INSERT INTO pms.room_type_media(property_id,room_type_id,platform_media_object_id,alt_text,sort_order)
       VALUES ($1,$2,$3,'Suite',0)`,
      [id, f.snapshot.rooms[0]!.roomTypeId, mediaObjectId],
    );
    const withPhotos = createPublicPricingOfferCatalog(pool, { mediaServing: serving });
    expect(await photos(withPhotos)).toEqual({
      "Terms room": [{ url: photoUrl, alt: "Suite" }],
      "Second room": [],
    });
    expect(await photos(catalog)).toEqual({ "Terms room": [], "Second room": [] });
    // VAY-2666: the booking pages also get the photo's ready sizes, for the original-safe address they
    // already have, with each size's real width (fitted inside 1280×720 and 320×180, never enlarged).
    const size = async (variantName: string, width: number, height: number) => {
      const sum = createHash("sha256").update(`${mediaObjectId}:${variantName}`).digest("hex");
      const key = `public/media/${mediaObjectId}/${variantName}/sha256-${sum}.webp`;
      const url = `https://cdn.example.test/${key.slice("public/".length)}`;
      await pool.query(
        `INSERT INTO platform.media_variants (
           media_object_id, variant_name, visibility, storage_key, content_type,
           width_px, height_px, size_bytes, checksum_sha256, public_cdn_url
         ) VALUES ($1::uuid, $2, 'public', $3, 'image/webp', $4, $5, 500, $6, $7)`,
        [mediaObjectId, variantName, key, width, height, sum, url],
      );
      return url;
    };
    const largeUrl = await size("large", 1080, 720);
    const thumbnailUrl = await size("thumbnail", 270, 180);
    const someoneElse = `https://cdn.example.test/media/${randomUUID()}/original_safe/sha256-${checksum}.webp`;
    expect(await readPublicPhotoVariants(pool, [photoUrl, someoneElse])).toEqual({
      [photoUrl]: {
        thumbnail: { url: thumbnailUrl, width: 270, height: 180 },
        large: { url: largeUrl, width: 1080, height: 720 },
        originalSafe: { url: photoUrl, width: 1200, height: 800 },
      },
    });
    // An address that isn't the photo's own original-safe address gets nothing.
    expect(
      await readPublicPhotoVariants(pool, [photoUrl.replace(checksum, "0".repeat(64))]),
    ).toEqual({});
    // A photo taken out of public use (its public variant gone, the object private) is dropped.
    await pool.query("DELETE FROM platform.media_variants WHERE media_object_id=$1", [
      mediaObjectId,
    ]);
    await pool.query(
      "UPDATE platform.media_objects SET visibility='private', public_approved=false WHERE id=$1",
      [mediaObjectId],
    );
    expect(await photos(withPhotos)).toEqual({ "Terms room": [], "Second room": [] });

    // Each save below builds on the previous one, as an owner's would.
    type Room = PricingStorageSnapshot["rooms"][number];
    const repriced12000 = (room: Room): Room => ({
      ...room,
      offers: room.offers.map((offer) => ({
        ...offer,
        price: {
          kind: "independent",
          calendar: {
            base: { mode: "flat", amountMinor: "12000" },
            months: [],
            seasons: [],
            weekdays: [],
            dates: [],
          },
        },
      })),
    });
    const withBreakfast = (room: Room): Room => {
      const base = repriced12000(room);
      return {
        ...base,
        offers: base.offers.map((offer) => ({
          ...offer,
          meal: { kind: "breakfast", charge: { kind: "room", amountMinor: "0" } },
        })),
      };
    };
    const flexOnly = (room: Room): Room => {
      const base = withBreakfast(room);
      return { ...base, offers: base.offers.filter((offer) => offer.id === "flex") };
    };

    // A price-only save serves at once; offer keys and quotes follow the new revision.
    await savePrices(f, 2, repriced12000);
    const repriced = await keys();
    expect(repriced).toHaveLength(3);
    expect(repriced!.filter((key) => first.includes(key))).toEqual([]);
    expect(await nightPrice(repriced![0]!)).toBe("12000");
    expect(await nightPrice(first[0]!)).toBeNull();

    // So does a changed meal plan, a deleted offer and an added offer.
    await savePrices(f, 3, withBreakfast);
    expect(await shown()).toEqual([
      ["Second room", ["breakfast"]],
      ["Terms room", ["breakfast", "breakfast"]],
    ]);
    const beforeDelete = await keys();
    await savePrices(f, 4, flexOnly);
    expect(await shown()).toEqual([
      ["Second room", ["breakfast"]],
      ["Terms room", ["breakfast"]],
    ]);
    for (const key of beforeDelete!) expect(await nightPrice(key)).toBeNull();
    const late = await saveTerms(f.booking, f.context, f.scope, {
      requestId: randomUUID(),
      expectedRevision: null,
      terms: payable({ ...f.termsInput, roomTypeId: secondRoomId, offerId: "late" }),
    });
    await savePrices(
      f,
      5,
      (room) => {
        const base = flexOnly(room);
        return base.roomTypeId === secondRoomId
          ? {
              ...base,
              offers: [
                ...base.offers,
                { ...base.offers[0]!, id: "late", termsRevision: late.revision },
              ],
            }
          : base;
      },
      {
        sources: { ...f.sources, terms: await f.currentTermsSource() },
        terms: [...f.terms, late],
      },
    );
    expect(await shown()).toEqual([
      ["Second room", ["breakfast", "breakfast"]],
      ["Terms room", ["breakfast"]],
    ]);

    // Renaming a room or editing its description goes live without saving prices again.
    await pool.query(
      `UPDATE pms.room_types SET name='Garden suite',description='Quiet and green',
       room_facts_revision=room_facts_revision+1 WHERE id=$1`,
      [f.snapshot.rooms[0]!.roomTypeId],
    );
    const renamed = byName((await catalog.read(id))!.rooms);
    expect(renamed.map((room) => [room.name, room.description])).toEqual([
      ["Garden suite", "Quiet and green"],
      ["Second room", ""],
    ]);
    const gardenKey = renamed[0]!.offers[0]!.publicOfferKey;
    expect(await nightPrice(gardenKey)).toBe("12000");

    // A new room does not take the others offline, and a deactivated room hides only itself.
    const editor = createReplacementPricingStore(
      pool,
      createReplacementPricingStorageGuard(f.context),
    );
    const newRoomId = randomUUID();
    await pool.query(
      `INSERT INTO pms.room_types(id,property_id,name,occupancy_limits)
       VALUES($1,$2,'New room','{"total":2,"adults":2,"children":0}')`,
      [newRoomId, id],
    );
    expect(await shown()).toEqual([
      ["Garden suite", ["breakfast"]],
      ["Second room", ["breakfast", "breakfast"]],
    ]);
    expect(await nightPrice(gardenKey)).toBe("12000");
    // VAY-2704: the others' prices stay current: the editor doesn't ask to save them again for a new room, which
    // gets its own first prices.
    expect((await editor.read(f.scope))?.stale).toBe(false);
    await pool.query("DELETE FROM pms.room_types WHERE id=$1", [newRoomId]);
    expect((await editor.read(f.scope))?.stale).toBe(false);
    await pool.query("UPDATE pms.room_types SET active=false WHERE id=$1", [secondRoomId]);
    expect(await shown()).toEqual([["Garden suite", ["breakfast"]]]);
    expect(await nightPrice(gardenKey)).toBe("12000");
    expect((await editor.read(f.scope))?.stale).toBe(false);
    await pool.query("UPDATE pms.room_types SET active=true WHERE id=$1", [secondRoomId]);

    // Closing a room hides that room only.
    const client = await pool.connect();
    try {
      await client.query("BEGIN; SET LOCAL session_replication_role=replica");
      await client.query(
        `INSERT INTO pms.room_type_closures(property_id,room_type_id,command_id,request_fingerprint,
        expected_room_facts_revision,expected_room_units_revision,previous_calendar_revision,
        closed_calendar_revision,cutoff_date,accepted_at,actor_user_id)
        VALUES($1,$2,gen_random_uuid(),repeat('a',64),1,1,1,2,current_date,now(),$3)`,
        [id, secondRoomId, f.scope.actorUserId],
      );
      await client.query("COMMIT");
    } finally {
      client.release();
    }
    expect(await shown()).toEqual([["Garden suite", ["breakfast"]]]);

    // VAY-2696: a changed guest limit needs no new prices. Raised, the room goes on with the guests it has prices
    // for; lowered, it sells the guests it still takes, at the same price, and no more.
    const garden = f.snapshot.rooms[0]!.roomTypeId;
    const gardenOffer = async () =>
      byName((await catalog.read(id))!.rooms)[0]!.offers[0]!.publicOfferKey;
    await pool.query(
      `UPDATE pms.room_types SET occupancy_limits='{"total":3,"adults":3,"children":0}' WHERE id=$1`,
      [garden],
    );
    expect(await shown()).toEqual([["Garden suite", ["breakfast"]]]);
    const raised = await gardenOffer();
    expect([await nightPrice(raised, 1), await nightPrice(raised, 2)]).toEqual(["12000", "12000"]);
    expect(await nightPrice(raised, 3)).toBeNull();
    // VAY-2704: nothing to save again either: the editor doesn't say the prices aren't offered.
    expect((await editor.read(f.scope))?.stale).toBe(false);
    await pool.query(
      `UPDATE pms.room_types SET occupancy_limits='{"total":1,"adults":1,"children":0}' WHERE id=$1`,
      [garden],
    );
    expect(await shown()).toEqual([["Garden suite", ["breakfast"]]]);
    const lowered = await gardenOffer();
    expect(await nightPrice(lowered, 1)).toBe("12000");
    expect(await nightPrice(lowered, 2)).toBeNull();
    expect((await editor.read(f.scope))?.stale).toBe(false);
  });
  it("serves the single owning organization and refuses unlinked, ambiguous or hidden properties", async () => {
    const f = await publicFixture(),
      initial = await f.readPublic();
    expect(initial?.scope).toEqual({
      propertyId: f.scope.propertyId,
      organizationId: f.scope.organizationId,
    });
    expect((await f.readPublic())?.pmsSourceRevision).toBe(initial?.pmsSourceRevision);
    // A second organization owning both resources makes ownership ambiguous: fail closed.
    const other = randomUUID();
    await pool.query(
      "INSERT INTO identity.organizations(id,kind,name,slug) VALUES($1,'hotel_group','Second owner',$2)",
      [other, other],
    );
    for (const [product, type] of [
      ["pms", "pms_property"],
      ["hotel_catalog", "property"],
    ])
      await pool.query(
        `INSERT INTO identity.organization_resource_links
      (organization_id,product,resource_type,resource_id,relationship) VALUES($1,$2,$3,$4,'operator')`,
        [other, product, type, f.scope.propertyId],
      );
    expect(await f.readPublic()).toBeNull();
    // Linked to only one of the two resources, the second organization is not an owner.
    await pool.query(
      "UPDATE identity.organization_resource_links SET status='archived' WHERE organization_id=$1 AND product='pms'",
      [other],
    );
    expect((await f.readPublic())?.scope.organizationId).toBe(f.scope.organizationId);
    // Without its own PMS link the hotel has no owner at all.
    await pool.query(
      "UPDATE identity.organization_resource_links SET status='archived' WHERE organization_id=$1 AND product='pms'",
      [f.scope.organizationId],
    );
    expect(await f.readPublic()).toBeNull();
    const hidden = await publicFixture();
    expect(await hidden.readPublic()).not.toBeNull();
    await pool.query(
      "UPDATE distribution.public_hotel_bookability_profiles SET profile_status='unpublished' WHERE property_id=$1",
      [hidden.scope.propertyId],
    );
    expect(await hidden.readPublic()).toBeNull();
  });
  it("rejects complete publications after room or Finance source changes", async () => {
    const f = await publicFixture(),
      client = await pool.connect();
    try {
      for (const [sql, stays] of [
        ["UPDATE pms.room_types SET active=false WHERE property_id=$1", false],
        // VAY-2696: more guests than the prices were saved for: they go on as saved.
        [
          `UPDATE pms.room_types SET occupancy_limits='{"total":9,"adults":9,"children":0}'
           WHERE property_id=$1`,
          true,
        ],
        ["UPDATE finance.payment_settings SET payments_enabled=false WHERE property_id=$1", false],
        ["UPDATE finance.payment_settings SET default_currency='USD' WHERE property_id=$1", false],
        // VAY-2129: other room facts and a new, unpriced room leave saved prices current.
        [
          "UPDATE pms.room_types SET room_attributes='{\"changed\":true}' WHERE property_id=$1",
          true,
        ],
        ["INSERT INTO pms.room_types(property_id,name) VALUES($1,'Added room')", true],
      ] as const) {
        await client.query("BEGIN");
        try {
          await client.query(sql, [f.scope.propertyId]);
          const publication = await lockPublicPricingPublication(client, f.scope.propertyId);
          expect(publication === null).toBe(!stays);
        } finally {
          await client.query("ROLLBACK");
        }
      }
    } finally {
      client.release();
    }
    expect(await f.readPublic()).not.toBeNull();
  });
  it("rejects a changed policy on any published offer", async () => {
    const f = await publicFixture();
    const last = f.terms[2];
    await f.booking.save(f.context, f.scope, {
      requestId: randomUUID(),
      expectedRevision: last.revision,
      terms: { ...f.termsInput, roomTypeId: last.roomTypeId, offerId: last.offerId },
    });
    expect(await f.readPublic()).toBeNull();
  });
  it("keeps publication and owner writes serialized through the consuming transaction", async () => {
    const f = await publicFixture(),
      client = await pool.connect();
    const writer = new pg.Pool({ connectionString: url, max: 1, options: "-c lock_timeout=100ms" });
    try {
      await client.query("BEGIN");
      expect(await lockPublicPricingPublication(client, f.scope.propertyId)).not.toBeNull();
      await expect(
        writer.query("UPDATE pms.room_types SET active=false WHERE property_id=$1", [
          f.scope.propertyId,
        ]),
      ).rejects.toMatchObject({ code: "55P03" });
      await expect(
        writer.query(
          "UPDATE finance.payment_settings SET payments_enabled=false WHERE property_id=$1",
          [f.scope.propertyId],
        ),
      ).rejects.toMatchObject({ code: "55P03" });
      await expect(
        createBookingPricingOfferTermsStore(writer).save(f.context, f.scope, {
          requestId: randomUUID(),
          expectedRevision: f.terms[0].revision,
          terms: f.termsInput,
        }),
      ).rejects.toMatchObject({ code: "55P03" });
    } finally {
      await client.query("ROLLBACK");
      client.release();
      await writer.end();
    }
  });

  it("rejects unknown, forged and mismatched saved owner evidence", async () => {
    const f = await publicFixture(false),
      client = await pool.connect();
    try {
      for (const change of [
        { sources: { ...f.sources, room: "forged" } },
        { sources: { ...f.sources, terms: "forged" } },
        { sources: { ...f.sources, finance: "forged" } },
        { sources: { ...f.sources, extra: "unverified" } },
        { owners: { ...f.snapshot.ownerReferences, finance: "foreign" } },
        { owners: { ...f.snapshot.ownerReferences, charges: randomUUID() } },
        { owners: { ...f.snapshot.ownerReferences, extra: "unverified" } },
      ]) {
        await client.query("BEGIN");
        try {
          // Construct a new uncommitted publication; never mutate sealed history or disable guards.
          await client.query(
            `INSERT INTO pms.pricing_v2_revisions
            (property_id,revision,room_count,currency,source_revisions,owner_references,request_id,request_hash,actor_user_id)
            VALUES($1,1,2,'EUR',$2,$3,$4,$5,$6)`,
            [
              f.scope.propertyId,
              change.sources ?? f.sources,
              change.owners ?? f.snapshot.ownerReferences,
              randomUUID(),
              "a".repeat(64),
              f.scope.actorUserId,
            ],
          );
          for (const room of f.snapshot.rooms)
            await client.query(
              `INSERT INTO pms.pricing_v2_rooms
            (property_id,revision,room_type_id,currency,configuration) VALUES($1,1,$2,'EUR',$3)`,
              [f.scope.propertyId, room.roomTypeId, room],
            );
          await client.query("UPDATE pms.pricing_v2_heads SET revision=1 WHERE property_id=$1", [
            f.scope.propertyId,
          ]);
          expect(await lockPublicPricingPublication(client, f.scope.propertyId)).toBeNull();
        } finally {
          await client.query("ROLLBACK");
        }
      }
    } finally {
      client.release();
    }
    expect(await f.readPublic()).toBeNull();
  });
  async function stayFixture(
    configure?: (snapshot: PricingStorageSnapshot) => PricingStorageSnapshot,
    policy?: FixedChargePolicy,
    configureTerms?: TermsSetup,
    enableCard = false,
  ) {
    const f = await publicFixture(true, configure, policy, configureTerms, enableCard);
    // VAY-2696: the rooms take the guests their prices are saved for, as a hotel's rooms do.
    for (const room of f.snapshot.rooms)
      await pool.query("UPDATE pms.room_types SET occupancy_limits=$2::jsonb WHERE id=$1", [
        room.roomTypeId,
        room.capacity,
      ]);
    const owner = await f.readPublic();
    if (!owner) throw new Error("published owner required");
    const bindings = publicPricingOfferBindings(owner);
    const selection = {
      version: "public-pricing-selection.v1",
      checkIn: "2026-10-01",
      checkOut: "2026-10-02",
      currency: "EUR",
      rooms: [
        {
          selectionId: "one",
          publicOfferKey: bindings[0].publicOfferKey,
          guests: { adults: 1, childAgesAtCheckIn: [] as number[] },
        },
      ],
      addons: [],
      promoCode: null,
    };
    const price = async (input: unknown = selection) => {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        return await lockPublicPricingRoomStay(client, f.scope.propertyId, input);
      } finally {
        await client.query("ROLLBACK");
        client.release();
      }
    };
    return { ...f, bindings, selection, price };
  }
  const familyPrices = (snapshot: PricingStorageSnapshot): PricingStorageSnapshot => ({
    ...snapshot,
    rooms: snapshot.rooms.map((room, index) => ({
      ...room,
      capacity: { total: 3, adults: 3, children: 2 },
      children: {
        adultFromAge: 12,
        bands: [{ fromAge: 0, throughAge: 11, nightlyMinor: "1500", countsTowardCapacity: true }],
      },
      offers: room.offers.map((offer) => ({
        ...offer,
        meal:
          index === 0 && offer.id === "flex"
            ? {
                kind: "breakfast",
                charge: { kind: "person", adultMinor: "1000", childBandAmountsMinor: ["500"] },
              }
            : offer.meal,
        price:
          offer.id === "other"
            ? {
                kind: "linked",
                parentId: "flex",
                adjustment: { kind: "percentage", basisPoints: -1000 },
                dateOverrides: [],
              }
            : {
                kind: "independent",
                calendar: {
                  base:
                    index === 0
                      ? { mode: "occupancy", amountsMinor: ["10000", "13000", "15500"] }
                      : { mode: "per_person", unitMinor: "6000" },
                  months: [],
                  seasons: [],
                  weekdays: [],
                  dates: [],
                },
              },
      })),
    })),
  });
  it("calculates mixed physical rooms with actual child ages and separate nightly meal evidence", async () => {
    const f = await stayFixture(familyPrices);
    const first = f.bindings.find(
      (b) => b.roomTypeId === f.snapshot.rooms[0].roomTypeId && b.offerId === "flex",
    )!;
    const second = f.bindings.find((b) => b.roomTypeId === f.snapshot.rooms[1].roomTypeId)!;
    const input = {
      ...f.selection,
      checkOut: "2026-10-03",
      rooms: [
        {
          selectionId: "family",
          publicOfferKey: first.publicOfferKey,
          guests: { adults: 1, childAgesAtCheckIn: [8] },
        },
        {
          selectionId: "couple",
          publicOfferKey: second.publicOfferKey,
          guests: { adults: 2, childAgesAtCheckIn: [] },
        },
      ],
    };
    const result = await f.price(input);
    expect(result).toMatchObject({
      kind: "room_components",
      roomMinor: "47000",
      mealMinor: "3000",
      roomAndMealMinor: "50000",
    });
    expect(
      result?.rooms.map((r) => [r.selectionId, r.roomMinor, r.mealMinor, r.nights.length]),
    ).toEqual([
      ["family", "23000", "3000", 2],
      ["couple", "24000", "0", 2],
    ]);
    expect(result?.stay.rooms[0].guests.childAgesAtCheckIn).toEqual([8]);
    expect(result?.rooms[0].nights[0]).toMatchObject({
      date: "2026-10-01",
      roomMinor: "11500",
      mealMinor: "1500",
      totalMinor: "13000",
    });
  });
  it("preserves linked ancestor policies and prices a child at the adult threshold", async () => {
    const f = await stayFixture(familyPrices),
      binding = f.bindings.find((b) => b.offerId === "other")!;
    const result = await f.price({
      ...f.selection,
      rooms: [
        {
          selectionId: "one",
          publicOfferKey: binding.publicOfferKey,
          guests: { adults: 1, childAgesAtCheckIn: [8] },
        },
      ],
    });
    expect(result?.roomAndMealMinor).toBe("10350");
    expect(Object.keys(result!.rooms[0].termsRevisions).sort()).toEqual(["flex", "other"]);
    expect(result?.rooms[0].nights[0].sources).toEqual([
      { offerId: "flex", kind: "base" },
      { offerId: "other", kind: "linked" },
    ]);
    const flex = f.bindings.find(
      (b) => b.roomTypeId === binding.roomTypeId && b.offerId === "flex",
    )!;
    expect(
      (
        await f.price({
          ...f.selection,
          rooms: [
            {
              selectionId: "one",
              publicOfferKey: flex.publicOfferKey,
              guests: { adults: 1, childAgesAtCheckIn: [12] },
            },
          ],
        })
      )?.roomAndMealMinor,
    ).toBe("15000");
  });
  it("prices repeated room types separately and retains unpriced extras and promo intent", async () => {
    const f = await stayFixture(familyPrices),
      flex = f.bindings.find(
        (b) => b.roomTypeId === f.snapshot.rooms[0].roomTypeId && b.offerId === "flex",
      )!;
    const input = {
      ...f.selection,
      rooms: [1, 2].map((adults) => ({
        selectionId: String(adults),
        publicOfferKey: flex.publicOfferKey,
        guests: { adults, childAgesAtCheckIn: [] },
      })),
      addons: [{ id: "transfer", quantity: 1, dates: null }],
      promoCode: "CODE",
    };
    const result = await f.price(input);
    expect(result?.roomAndMealMinor).toBe("26000");
    expect(result?.stay.addons).toEqual(input.addons);
    expect(result?.stay.promoCode).toBe("CODE");
    expect(result).not.toHaveProperty("dueNowMinor");
    expect(result).not.toHaveProperty("totalMinor");
  });
  it("rejects foreign and stale offer keys, unsupported currency and malformed allocations", async () => {
    const f = await stayFixture(),
      other = await stayFixture();
    for (const input of [
      { ...f.selection, currency: "USD" },
      {
        ...f.selection,
        rooms: [{ ...f.selection.rooms[0], publicOfferKey: other.bindings[0].publicOfferKey }],
      },
      { ...f.selection, rooms: [{ ...f.selection.rooms[0], guests: { adults: 1, children: 1 } }] },
      {
        ...f.selection,
        rooms: [{ ...f.selection.rooms[0], guests: { adults: 99, childAgesAtCheckIn: [] } }],
      },
      { ...f.selection, rooms: [f.selection.rooms[0], f.selection.rooms[0]] },
    ])
      expect(await f.price(input)).toBeNull();
  });
  // VAY-2462: an agency page books one stay at a time. A room of another stay of the same
  // account, the agency's, is refused like any other stay's, alone or next to this stay's own.
  it("refuses a room of another stay of the same account (VAY-2462)", async () => {
    sharedOrganization = randomUUID();
    let f!: Awaited<ReturnType<typeof stayFixture>>, sibling!: typeof f;
    try {
      f = await stayFixture();
      sibling = await stayFixture();
    } finally {
      sharedOrganization = null;
    }
    expect(sibling.scope.organizationId).toBe(f.scope.organizationId);
    expect(sibling.scope.propertyId).not.toBe(f.scope.propertyId);
    expect(await f.price()).not.toBeNull();
    const own = f.selection.rooms[0];
    const theirs = {
      ...own,
      selectionId: "two",
      publicOfferKey: sibling.bindings[0].publicOfferKey,
    };
    for (const rooms of [[theirs], [own, theirs]])
      expect(await f.price({ ...f.selection, rooms }), JSON.stringify(rooms)).toBeNull();
  });
  it("rejects nightly stop-sell and aggregate overflow across otherwise valid rooms", async () => {
    const closed = await stayFixture((s) => ({
      ...s,
      rooms: s.rooms.map((r) => ({
        ...r,
        offers: r.offers.map((o) => ({
          ...o,
          restrictions: {
            kind: "own",
            rules: {
              minArrivalNights: 1,
              maxStayNights: null,
              closedToArrival: false,
              closedToDeparture: false,
              stopSell: true,
            },
            seasons: [],
            dates: [],
          },
        })),
      })),
    }));
    expect(await closed.price()).toBeNull();
    const huge = await stayFixture((s) => ({
      ...s,
      rooms: s.rooms.map((r) => ({
        ...r,
        offers: r.offers.map((o) => ({
          ...o,
          price: {
            kind: "independent",
            calendar: {
              base: { mode: "flat", amountMinor: "999999999999999999" },
              months: [],
              seasons: [],
              weekdays: [],
              dates: [],
            },
          },
        })),
      })),
    }));
    expect(
      await huge.price({
        ...huge.selection,
        rooms: [1, 2].map((id) => ({ ...huge.selection.rooms[0], selectionId: String(id) })),
      }),
    ).toBeNull();
  });
  async function componentsFixture(
    policy?: FixedChargePolicy,
    configureTerms?: TermsSetup,
    enableCard = false,
    configure = familyPrices,
  ) {
    const f = await stayFixture(configure, policy, configureTerms, enableCard),
      id = randomUUID();
    await pool.query(
      `INSERT INTO booking.booking_settings(property_id,default_currency,last_minute_discount)
          VALUES($1,'EUR','{"enabled":true,"stackWithPromo":true,"tiers":[{"daysBeforeMin":0,"daysBeforeMax":null,"discountPercent":20}]}')`,
      [f.scope.propertyId],
    );
    // An extra without a day, so the selection needs none (a guest-pick one needs a day, VAY-2409).
    await pool.query(
      `INSERT INTO booking.addon_definitions(id,property_id,name,pricing_model,price_amount,currency,metadata,schedule_mode)
          VALUES($1,$2,'Transfer','per_stay',20,'EUR','{"maxQuantity":2}','anytime')`,
      [id, f.scope.propertyId],
    );
    await pool.query(
      `INSERT INTO booking.promo_definitions(property_id,code,discount_type,discount_value,max_uses,min_booking_value)
          VALUES($1,'SAVE','percentage',10,100,200)`,
      [f.scope.propertyId],
    );
    const dates = (
      await pool.query(
        "SELECT (current_date+10)::text AS arrival,(current_date+11)::text AS departure",
      )
    ).rows[0];
    const selectedRoom = {
      ...f.selection.rooms[0],
      publicOfferKey: f.bindings.find(
        (b) => b.roomTypeId === f.snapshot.rooms[0].roomTypeId && b.offerId === "flex",
      )!.publicOfferKey,
    };
    const selection = {
      ...f.selection,
      version: "public-pricing-selection.v2",
      checkIn: dates.arrival,
      checkOut: dates.departure,
      rooms: [selectedRoom, { ...selectedRoom, selectionId: "two" }],
      addons: [{ version: "addon-selection.v2", id, quantity: 2, dates: null, people: null }],
      promoCode: "SAVE",
    };
    const components = async (input: unknown = selection) => {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        return await lockPublicPricingComponents(client, f.scope.propertyId, input);
      } finally {
        await client.query("ROLLBACK");
        client.release();
      }
    };
    return { ...f, id, selection, components };
  }
  it("composes repeated physical rooms, meals, saved extras and current stacked discounts", async () => {
    const f = await componentsFixture(),
      result = await f.components();
    expect(result).toMatchObject({
      kind: "pricing_components",
      subtotalMinor: "20000",
      room: { roomMinor: "20000", mealMinor: "2000" },
      addons: { totalMinor: "4000" },
      discounts: {
        totalDiscountMinor: "6000",
        codeMinor: "2000",
        lastMinuteLines: [
          { selectionId: "one", amountMinor: "2000" },
          { selectionId: "two", amountMinor: "2000" },
        ],
      },
    });
    expect(result?.requestKey).toBe(result?.addons.requestKey);
    expect(result?.componentSources.promotions).toMatch(/^booking.promotions.v2:/);
    expect(result?.room.rooms).toHaveLength(2);
    expect(result?.lastMinute.rooms).toHaveLength(1);
    await pool.query(
      "UPDATE booking.booking_settings SET last_minute_discount=jsonb_set(last_minute_discount,'{stackWithPromo}','false') WHERE property_id=$1",
      [f.scope.propertyId],
    );
    const nonstack = await f.components();
    expect(nonstack?.subtotalMinor).toBe("22000");
    expect(nonstack?.discounts.codeMinor).toBe("0");
    expect(nonstack?.componentSources.promotions).not.toBe(result?.componentSources.promotions);
  });
  it("preserves the Python minimum basis and excludes meals from discount and minimum amounts", async () => {
    const f = await componentsFixture();
    await pool.query(
      "UPDATE booking.promo_definitions SET min_booking_value=200.01 WHERE property_id=$1",
      [f.scope.propertyId],
    );
    expect(await f.components()).toBeNull();
    await pool.query(
      "UPDATE booking.promo_definitions SET min_booking_value=200,discount_type='fixed',discount_value=50 WHERE property_id=$1",
      [f.scope.propertyId],
    );
    const result = await f.components();
    expect(result?.subtotalMinor).toBe("17000"); // 200 rooms +20 meals +40 extras -40 LM -50 one code
    expect(result?.discounts.codeMinor).toBe("5000");
    expect(
      (await f.components({ ...f.selection, promoCode: null, addons: [] }))?.subtotalMinor,
    ).toBe("18000");
    expect(await f.components({ ...f.selection, promoCode: "MISSING" })).toBeNull();
  });
  it("rejects unavailable current owners and preserves old component snapshots after owner changes", async () => {
    const f = await componentsFixture(),
      before = await f.components();
    await pool.query("UPDATE booking.addon_definitions SET price_amount=30 WHERE id=$1", [f.id]);
    const changed = await f.components();
    expect(changed?.subtotalMinor).toBe("21800");
    expect(changed?.componentSources.addons).not.toBe(before?.componentSources.addons);
    expect(before?.subtotalMinor).toBe("20000");
    await pool.query("UPDATE booking.addon_definitions SET public_visible=false WHERE id=$1", [
      f.id,
    ]);
    expect(await f.components()).toBeNull();
    await pool.query("UPDATE booking.addon_definitions SET public_visible=true WHERE id=$1", [
      f.id,
    ]);
    await pool.query("DELETE FROM booking.booking_settings WHERE property_id=$1", [
      f.scope.propertyId,
    ]);
    expect(await f.components()).toBeNull();
  });
  const fixedPolicy = (included = false): FixedChargePolicy => ({
    version: "booking.fixed-charges.v1",
    currency: "EUR",
    charges: [
      {
        id: "city",
        name: "Configured city fee",
        unit: "person_night",
        amountMinor: "300",
        minimumAge: 18,
        included,
        collect: "property",
      },
    ],
  });
  async function chargeTotals(
    f: Awaited<ReturnType<typeof componentsFixture>>,
    input: unknown = f.selection,
  ) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      return await lockPublicPricingChargeTotals(client, f.scope.propertyId, input);
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  }
  it("publishes an explicitly adopted fee policy and adds current fees after discounts", async () => {
    const f = await componentsFixture(fixedPolicy()),
      result = await chargeTotals(f);
    expect(result).toMatchObject({
      kind: "pricing_charge_totals",
      subtotalMinor: "20000",
      totalMinor: "20600",
      additionalChargeMinor: "600",
      includedChargeMinor: "0",
      propertyCollectedMinor: "600",
      onlineCollectibleMinor: "20000",
    });
    expect(result?.charges.charges[0]).toMatchObject({ quantity: 2, amountMinor: "600" });
    expect(result?.charges.requestKey).toBe(result?.requestKey);
    expect(result?.componentSources.charges).toBe(result?.charges.sourceRevision);
    expect(result).not.toHaveProperty("dueNowMinor");
    const dates = (
      await pool.query(
        "SELECT (current_date+10)::text AS arrival,(current_date+13)::text AS departure",
      )
    ).rows[0];
    const longer = await chargeTotals(f, {
      ...f.selection,
      checkIn: dates.arrival,
      checkOut: dates.departure,
    });
    expect(longer?.additionalChargeMinor).toBe("1800");
    expect(longer?.charges.basisEvidenceId).not.toBe(result?.charges.basisEvidenceId);
  });
  it("does not add included amounts twice and quotes a legacy confirmation without charges", async () => {
    const included = await componentsFixture(fixedPolicy(true));
    expect(await chargeTotals(included)).toMatchObject({
      subtotalMinor: "20000",
      totalMinor: "20000",
      includedChargeMinor: "600",
      additionalChargeMinor: "0",
      onlineCollectibleMinor: "19400",
    });
    const empty = await componentsFixture({ ...fixedPolicy(), charges: [] });
    expect(await chargeTotals(empty)).toMatchObject({
      totalMinor: "20000",
      additionalChargeMinor: "0",
    });
    // Prices declared "all mandatory charges included" quote the room price with no extra
    // charges, bound to that declaration rather than a policy revision (VAY-2134).
    const legacy = await componentsFixture();
    expect(await legacy.components()).not.toBeNull();
    const confirmed = {
      totalMinor: "20000",
      includedChargeMinor: "0",
      additionalChargeMinor: "0",
      charges: {
        charges: [],
        sourceRevision: expect.stringMatching(/^booking\.included-charges\.v1:/),
      },
    };
    expect(await chargeTotals(legacy)).toMatchObject(confirmed);
    // Saving a policy does not silently replace a legacy publication's confirmation.
    await createFixedChargePolicyStore(pool).save(legacy.context, legacy.scope, {
      requestId: randomUUID(),
      expectedRevision: null,
      policy: fixedPolicy(),
    });
    expect(await chargeTotals(legacy)).toMatchObject(confirmed);
  });
  it("invalidates publications after fee edits and rejects stale, foreign and wrong-currency adoption", async () => {
    const f = await componentsFixture(fixedPolicy()),
      before = await chargeTotals(f);
    await createFixedChargePolicyStore(pool).save(f.context, f.scope, {
      requestId: randomUUID(),
      expectedRevision: before!.charges.policyRevision,
      policy: { ...fixedPolicy(), charges: [] },
    });
    expect(await f.readPublic()).toBeNull();
    expect(await chargeTotals(f)).toBeNull();
    expect(before?.totalMinor).toBe("20600");
    const other = await publicFixture(false);
    // Another hotel's or a mismatched declaration never covers these prices: refused as changed (409, VAY-2471).
    other.snapshot.ownerReferences.charges = f.snapshot.ownerReferences.charges!;
    await expect(other.publishPrices()).rejects.toMatchObject({
      code: "stale",
      reason: "charges_stale",
    });
    other.snapshot.ownerReferences.charges = "booking.fixed-charge-policy.v1:" + randomUUID();
    await expect(other.publishPrices()).rejects.toMatchObject({
      code: "stale",
      reason: "charges_stale",
    });
    const saved = await createFixedChargePolicyStore(pool).save(other.context, other.scope, {
      requestId: randomUUID(),
      expectedRevision: null,
      policy: { ...fixedPolicy(), currency: "USD" },
    });
    other.snapshot.ownerReferences.charges = "booking.fixed-charge-policy.v1:" + saved.revision;
    await expect(other.publishPrices()).rejects.toMatchObject({
      code: "stale",
      reason: "charges_stale",
    });
  });
  it("rejects overallocated included charges and retains current fee locks through consumption", async () => {
    const policy = fixedPolicy(true);
    policy.charges[0]!.amountMinor = "999999";
    const excessive = await componentsFixture(policy);
    expect(await chargeTotals(excessive)).toBeNull();
    const f = await componentsFixture(fixedPolicy()),
      client = await pool.connect();
    const writer = new pg.Pool({ connectionString: url, options: "-c lock_timeout=100", max: 1 });
    try {
      await client.query("BEGIN");
      const read = await lockPublicPricingChargeTotals(client, f.scope.propertyId, f.selection);
      expect(read).not.toBeNull();
      await expect(
        createFixedChargePolicyStore(writer).save(f.context, f.scope, {
          requestId: randomUUID(),
          expectedRevision: read!.charges.policyRevision,
          policy: { ...fixedPolicy(), charges: [] },
        }),
      ).rejects.toMatchObject({ code: "55P03" });
    } finally {
      await client.query("ROLLBACK");
      client.release();
      await writer.end();
    }
  });
  const propertyTerms: TermsSetup = (t) => ({
    ...t,
    payment: { ...t.payment, acceptedMethods: ["pay_at_property"] },
  });
  async function paymentAmounts(
    f: Awaited<ReturnType<typeof componentsFixture>>,
    method: unknown = "pay_at_property",
    input: unknown = f.selection,
  ) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      return await lockPublicPricingPaymentAmounts(client, f.scope.propertyId, input, method);
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  }
  it("binds an explicit selected-rate method to current Finance and exact deferred amounts", async () => {
    const f = await componentsFixture(fixedPolicy(), propertyTerms);
    const result = await paymentAmounts(f);
    expect(result).toMatchObject({
      kind: "pricing_payment_amounts",
      method: "pay_at_property",
      totalMinor: "20600",
      dueNowMinor: "0",
      dueLaterMinor: "20600",
    });
    expect(result?.selectedTerms).toHaveLength(2);
    expect(result?.financeEvidenceId).toBe((await f.readPublic())?.finance.evidenceId);
    expect(result?.paymentEvidenceId).toMatch(/^booking.payment-amounts.v1:/);
    expect((await paymentAmounts(f))?.paymentEvidenceId).toBe(result?.paymentEvidenceId);
    expect(await paymentAmounts(f, "card")).toBeNull();
    for (const method of [null, {}, "cash", "", ["pay_at_property"]])
      expect(await paymentAmounts(f, method)).toBeNull();
    await pool.query(
      "UPDATE finance.payment_settings SET payments_enabled=false WHERE property_id=$1",
      [f.scope.propertyId],
    );
    expect(await paymentAmounts(f)).toBeNull();
  });
  it("requires selected offer permission without inferring it from Finance or another offer", async () => {
    const legacy = await componentsFixture(fixedPolicy());
    expect(await paymentAmounts(legacy)).toBeNull();
    const f = await componentsFixture(fixedPolicy(), (t) => ({
      ...t,
      payment: {
        kind: "full",
        acceptedMethods: t.offerId === "other" ? ["card"] : ["pay_at_property"],
      },
    }));
    expect(await paymentAmounts(f)).not.toBeNull(); // Unselected 'other' does not veto flex.
    const otherKey = f.bindings.find(
      (b) => b.roomTypeId === f.snapshot.rooms[0].roomTypeId && b.offerId === "other",
    )!.publicOfferKey;
    const mixed = {
      ...f.selection,
      rooms: [f.selection.rooms[0], { ...f.selection.rooms[1], publicOfferKey: otherKey }],
    };
    expect(await paymentAmounts(f, "pay_at_property", mixed)).toBeNull();
    const cardOnly = await componentsFixture(fixedPolicy(), (t) => ({
      ...t,
      payment: { kind: "full", acceptedMethods: ["card"] },
    }));
    expect(await paymentAmounts(cardOnly, "card")).toBeNull(); // Finance does not execute card here.
  });
  // VAY-2309: until the guest picks a way to pay, the booking page prices with pay at the
  // property first. A rate that takes only card names that reason instead of an unnamed refusal.
  it("names a way to pay the chosen rates don't take", async () => {
    const f = await componentsFixture(
      fixedPolicy(),
      (t) => ({ ...t, payment: { kind: "full", acceptedMethods: ["card"] } }),
      true,
    );
    const store = createCurrentPricingQuoteStore(pool, 300);
    const issue = (paymentMethod: string) =>
      store.issue(f.scope.propertyId, {
        requestId: randomUUID(),
        selection: f.selection,
        paymentMethod,
      });
    await expect(issue("pay_at_property")).rejects.toMatchObject({
      code: "denied",
      reason: "payment_method_not_accepted",
    });
    await expect(issue("card")).resolves.toMatchObject({ quote: { paymentMethod: "card" } });
    // Finance takes no payments now: that refusal isn't the rate's, so it stays unnamed.
    await pool.query(
      "UPDATE finance.payment_settings SET payments_enabled=false WHERE property_id=$1",
      [f.scope.propertyId],
    );
    const unnamed = await issue("card").catch((error: unknown) => error);
    expect(unnamed).toMatchObject({ code: "denied" });
    expect((unnamed as { reason?: string }).reason).toBeUndefined();
  });
  it("invalidates payment amounts when allowed methods change in the terms owner", async () => {
    const f = await componentsFixture(fixedPolicy(), propertyTerms),
      before = await paymentAmounts(f);
    const term = before!.selectedTerms[0]!;
    await createBookingPricingOfferTermsStore(pool).save(f.context, f.scope, {
      requestId: randomUUID(),
      expectedRevision: term.revision,
      terms: {
        roomTypeId: term.roomTypeId,
        offerId: term.offerId,
        cancellation: term.cancellation,
        payment: { kind: "full", acceptedMethods: ["card"] },
      },
    });
    expect(await paymentAmounts(f)).toBeNull();
    expect(before?.dueLaterMinor).toBe("20600");
  });

  it("collects only online-eligible amounts for card and binds the chosen method", async () => {
    const f = await componentsFixture(
      fixedPolicy(),
      (t) => ({ ...t, payment: { kind: "full", acceptedMethods: ["card", "pay_at_property"] } }),
      true,
    );
    const card = await paymentAmounts(f, "card"),
      property = await paymentAmounts(f);
    expect(card).toMatchObject({ totalMinor: "20600", dueNowMinor: "20000", dueLaterMinor: "600" });
    expect(property).toMatchObject({
      totalMinor: "20600",
      dueNowMinor: "0",
      dueLaterMinor: "20600",
    });
    expect(card?.paymentEvidenceId).not.toBe(property?.paymentEvidenceId);
    await pool.query(
      "UPDATE finance.payment_provider_accounts SET charges_enabled=false WHERE property_id=$1",
      [f.scope.propertyId],
    );
    expect(await paymentAmounts(f, "card")).toBeNull();
  });
  it("charges a card deposit's share now and leaves the rest at the property (VAY-2205)", async () => {
    const deposit = (basisPoints: number) =>
      ({
        kind: "deposit",
        basisPoints,
        balanceDaysBeforeArrival: 0,
        acceptedMethods: ["card"],
      }) as const;
    const f = await componentsFixture(
      fixedPolicy(),
      (t) => ({ ...t, payment: t.offerId === "other" ? deposit(5000) : deposit(3000) }),
      true,
    );
    // 30% of the whole total, rounded half-up; the rest, the property's own fee included, is
    // paid at the property.
    expect(await paymentAmounts(f, "card")).toMatchObject({
      totalMinor: "20600",
      dueNowMinor: "6180",
      dueLaterMinor: "14420",
    });
    expect(await paymentAmounts(f)).toBeNull();
    // A stay is paid on one schedule: rooms on different deposits, or a deposit and a full
    // payment, are not booked together.
    const withOther = (fixture: typeof f) => ({
      ...fixture.selection,
      rooms: [
        fixture.selection.rooms[0],
        {
          ...fixture.selection.rooms[1],
          publicOfferKey: fixture.bindings.find(
            (b) => b.roomTypeId === fixture.snapshot.rooms[0].roomTypeId && b.offerId === "other",
          )!.publicOfferKey,
        },
      ],
    });
    expect(await paymentAmounts(f, "card", withOther(f))).toBeNull();
    const mixed = await componentsFixture(
      fixedPolicy(),
      (t) => ({
        ...t,
        payment:
          t.offerId === "other" ? { kind: "full", acceptedMethods: ["card"] } : deposit(3000),
      }),
      true,
    );
    expect(await paymentAmounts(mixed, "card", withOther(mixed))).toBeNull();
    // Card lapses: no deposit is taken.
    await pool.query(
      "UPDATE finance.payment_provider_accounts SET charges_enabled=false WHERE property_id=$1",
      [f.scope.propertyId],
    );
    expect(await paymentAmounts(f, "card")).toBeNull();
  });
  // VAY-2320: rooms in one booking keep their own cancellation terms (Flamur, 2026-09-06 and
  // 2026-10-23): another rate of the same room type, or another room type.
  it("keeps each selected rate's own cancellation terms in one quote", async () => {
    const flexible = {
      kind: "flexible",
      terms: {
        type: "free_until_days_before_arrival",
        freeCancellationDeadlineDays: 7,
        afterDeadlinePenalty: "full_booking_amount",
        noShowPenalty: "full_booking_amount",
      },
    } as const;
    // The fixture saves the first room type's terms first: every other rate is flexible.
    let firstFlex: string | undefined;
    const f = await componentsFixture(fixedPolicy(), (t) => {
      firstFlex ??= `${t.roomTypeId}:${t.offerId}`;
      return {
        ...propertyTerms(t),
        cancellation: `${t.roomTypeId}:${t.offerId}` === firstFlex ? t.cancellation : flexible,
      };
    });
    const key = (roomTypeId: string, offerId: string) =>
      f.bindings.find((b) => b.roomTypeId === roomTypeId && b.offerId === offerId)!.publicOfferKey;
    const [first, second] = f.snapshot.rooms.map((room) => room.roomTypeId);
    for (const [otherRoom, offerId] of [
      [first!, "other"],
      [second!, "flex"],
    ] as const) {
      const cancellations = [{ kind: "non_refundable" }, flexible];
      // Without the promo code: its 200.00 minimum isn't met by the cheaper rooms.
      const selection = {
        ...f.selection,
        promoCode: null,
        rooms: [
          f.selection.rooms[0],
          { ...f.selection.rooms[1], publicOfferKey: key(otherRoom, offerId) },
        ],
      };
      const result = await paymentAmounts(f, "pay_at_property", selection);
      expect(result).not.toBeNull();
      expect(result!.selectedTerms.map((t) => t.cancellation)).toEqual(cancellations);
      const issued = await createCurrentPricingQuoteStore(pool, 300).issue(f.scope.propertyId, {
        requestId: randomUUID(),
        selection,
        paymentMethod: "pay_at_property",
      });
      expect(
        issued.quote.stay.rooms.map(
          (room) =>
            issued.quote.evidence.terms.find(
              (t) => t.roomTypeId === room.roomTypeId && t.offerId === room.offerId,
            )!.cancellation,
        ),
      ).toEqual(cancellations);
    }
  });

  async function assembledQuote(f: Awaited<ReturnType<typeof componentsFixture>>, lifetime = 300) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      return await lockCurrentPricingQuote(
        client,
        f.scope.propertyId,
        f.selection,
        "pay_at_property",
        lifetime,
      );
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  }
  // VAY-2110: a host date change reprices the booked rooms through the live publication.
  it("reprices a booked quote's rooms for new dates from the current publication with the booked terms", async () => {
    const f = await componentsFixture(fixedPolicy(), propertyTerms);
    await pool.query(
      `UPDATE booking.booking_settings
       SET last_minute_discount='{"enabled":false,"stackWithPromo":false,"tiers":[]}' WHERE property_id=$1`,
      [f.scope.propertyId],
    );
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const booked = (await lockCurrentPricingQuote(
        client,
        f.scope.propertyId,
        { ...f.selection, version: "public-pricing-selection.v1", addons: [], promoCode: null },
        "pay_at_property",
        300,
      ))!.quote;
      // Real quotes carry a zero discount line; a date change refuses only an actual discount.
      expect(
        booked.evidence.lines.filter(
          (line) => line.kind === "discount" && line.amountMinor !== "0",
        ),
      ).toEqual([]);
      const nextDay = (date: string) =>
        new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
      const same = await repriceFromPublication(client, {
        propertyId: f.scope.propertyId,
        booked,
        checkIn: booked.stay.checkIn,
        checkOut: booked.stay.checkOut,
      });
      expect(same?.quote.quoteId).not.toBe(booked.quoteId);
      expect(same?.quote.evidence.totalMinor).toBe(booked.evidence.totalMinor);
      expect(keepsBookedTerms(booked, same!.quote)).toBe(true);
      const moved = await repriceFromPublication(client, {
        propertyId: f.scope.propertyId,
        booked,
        checkIn: booked.stay.checkOut,
        checkOut: nextDay(booked.stay.checkOut),
      });
      expect(moved?.quote.stay).toMatchObject({
        checkIn: booked.stay.checkOut,
        checkOut: nextDay(booked.stay.checkOut),
      });
      expect(keepsBookedTerms(booked, moved!.quote)).toBe(true);
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  });
  // VAY-2285: an offer off the booking page is never listed or quoted for guests, yet the hotel
  // can still reprice a booking already on it. Staff keep naming bookings on a not-sold offer
  // but can't pick it for new ones; channels-only offers stay pickable.
  it.each([
    [
      "not_sold",
      [
        ["flex", false],
        ["other", true],
      ],
    ],
    [
      "channels_only",
      [
        ["flex", true],
        ["other", true],
      ],
    ],
  ] as const)(
    "keeps a %s Flexible offer from guests but not from bookings already on it",
    async (sale, staffPlans) => {
      const flexibleHidden = (snapshot: PricingStorageSnapshot): PricingStorageSnapshot => {
        const family = familyPrices(snapshot);
        return {
          ...family,
          rooms: family.rooms.map((room, index) =>
            index === 0
              ? {
                  ...room,
                  offers: room.offers.map((offer) =>
                    offer.id === "flex" ? { ...offer, sale } : offer,
                  ),
                }
              : room,
          ),
        };
      };
      const f = await componentsFixture(undefined, propertyTerms, false, flexibleHidden),
        id = f.scope.propertyId,
        roomId = f.snapshot.rooms[0]!.roomTypeId;
      await pool.query(
        `UPDATE booking.booking_settings
         SET last_minute_discount='{"enabled":false,"stackWithPromo":false,"tiers":[]}' WHERE property_id=$1`,
        [id],
      );
      const key = (offerId: string) =>
        f.bindings.find((b) => b.roomTypeId === roomId && b.offerId === offerId)!.publicOfferKey;
      // The booking page lists only the Non-refundable offer linked to the hidden Flexible one.
      const published = await publishBookingPage(f.scope);
      expect(
        published.find((room) => room.roomTypeId === roomId)!.offers.map((o) => o.ratePlanId),
      ).toEqual([key("other")]);
      const read = await createPublicPricingOfferCatalog(pool).read(id);
      expect(
        read!.rooms.find((room) => room.roomTypeId === roomId)!.offers.map((o) => o.publicOfferKey),
      ).toEqual([key("other")]);
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const quote = (offerId: string, quotedFor?: "guest" | "host") =>
          lockCurrentPricingQuote(
            client,
            id,
            {
              ...f.selection,
              version: "public-pricing-selection.v1",
              rooms: [{ ...f.selection.rooms[0]!, publicOfferKey: key(offerId) }],
              addons: [],
              promoCode: null,
            },
            "pay_at_property",
            300,
            quotedFor,
          );
        expect(await quote("flex")).toBeNull();
        const other = (await quote("other"))!.quote;
        const booked = (await quote("flex", "host"))!.quote;
        // Non-refundable is the hidden Flexible price minus 10%.
        expect(BigInt(other.rooms[0]!.nights[0]!.roomMinor) * 10n).toBe(
          BigInt(booked.rooms[0]!.nights[0]!.roomMinor) * 9n,
        );
        const moved = await repriceFromPublication(client, {
          propertyId: id,
          booked,
          checkIn: booked.stay.checkIn,
          checkOut: booked.stay.checkOut,
        });
        expect(moved?.quote.evidence.totalMinor).toBe(booked.evidence.totalMinor);
      } finally {
        await client.query("ROLLBACK");
        client.release();
      }
      expect(
        (await readPublishedRatePlans(pool, id))
          .filter((plan) => plan.roomTypeId === roomId)
          .map((plan) => [plan.ratePlanId, plan.active]),
      ).toEqual(staffPlans);
    },
  );
  it("assembles a validated historical quote with exact lines, nightly records and seven sources", async () => {
    const f = await componentsFixture(fixedPolicy(), propertyTerms),
      record = await assembledQuote(f);
    expect(record).not.toBeNull();
    const quote = record!.quote;
    expect(parseStoredPricingQuote(JSON.parse(JSON.stringify(quote)))).toEqual(quote);
    expect(quote.evidence).toMatchObject({
      totalMinor: "20600",
      dueNowMinor: "0",
      dueLaterMinor: "20600",
      fx: [],
    });
    expect(quote.rooms).toHaveLength(2);
    expect(quote.evidence.terms).toHaveLength(1);
    expect(Object.keys(quote.evidence.revisions).sort()).toEqual([
      "addons",
      "charges",
      "finance",
      "fx",
      "pms",
      "promotions",
      "terms",
    ]);
    expect(quote.evidence.revisions.fx).toMatch(/^booking.no-conversion.v1:/);
    expect(record?.calculation.charges.charges[0]).toMatchObject({
      amountMinor: "600",
      quantity: 2,
    });
    expect(record?.calculation.addons.lines[0].definition).toHaveProperty("id", f.id);
    expect(
      storedPricingQuoteStatus(
        quote,
        quote.stay,
        quote.evidence.revisions,
        { evaluatorVersion: quote.evaluatorVersion, paymentMethod: quote.paymentMethod },
        new Date(quote.evidence.expiresAt),
      ),
    ).toBe("stale");
    const duration = Date.parse(quote.evidence.expiresAt) - Date.parse(quote.evidence.issuedAt);
    expect(duration).toBeGreaterThan(0);
    expect(duration).toBeLessThanOrEqual(300000);
    await pool.query("UPDATE booking.addon_definitions SET price_amount=30 WHERE id=$1", [f.id]);
    const changed = await assembledQuote(f);
    expect(changed?.quote.evidence.totalMinor).toBe("22400");
    expect(quote.evidence.totalMinor).toBe("20600");
    expect(
      storedPricingQuoteStatus(
        quote,
        quote.stay,
        changed!.quote.evidence.revisions,
        { evaluatorVersion: quote.evaluatorVersion, paymentMethod: quote.paymentMethod },
        new Date(quote.evidence.issuedAt),
      ),
    ).toBe("stale");
  });
  it("preserves included fee detail without an additive line and rejects invalid lifetimes", async () => {
    const f = await componentsFixture(fixedPolicy(true), propertyTerms),
      record = await assembledQuote(f);
    expect(record?.quote.evidence.totalMinor).toBe("20000");
    expect(record?.quote.evidence.lines.filter((line) => line.kind === "charge")).toEqual([]);
    expect(record?.calculation.charges.charges[0]).toMatchObject({
      included: true,
      amountMinor: "600",
    });
    for (const lifetime of [0, -1, 901, 1.5, NaN])
      expect(await assembledQuote(f, lifetime)).toBeNull();
  });

  it("persists exact quote history and replays the original request after repricing", async () => {
    const f = await componentsFixture(fixedPolicy(), propertyTerms),
      store = createCurrentPricingQuoteStore(pool, 300);
    const command = {
      requestId: randomUUID(),
      selection: f.selection,
      paymentMethod: "pay_at_property",
    };
    const first = await store.issue(f.scope.propertyId, command);
    expect(first.replayed).toBe(false);
    expect((await store.read(f.scope.propertyId, first.quote.quoteId))?.quote).toEqual(first.quote);
    await pool.query("UPDATE booking.addon_definitions SET price_amount=30 WHERE id=$1", [f.id]);
    expect(await store.issue(f.scope.propertyId, command)).toEqual({ ...first, replayed: true });
    const next = await store.issue(f.scope.propertyId, { ...command, requestId: randomUUID() });
    expect(next.quote.evidence.totalMinor).toBe("22400");
    expect(first.quote.evidence.totalMinor).toBe("20600");
    expect(next.quote.quoteId).not.toBe(first.quote.quoteId);
    await expect(
      store.issue(f.scope.propertyId, {
        ...command,
        selection: { ...f.selection, promoCode: null },
      }),
    ).rejects.toMatchObject({ code: "idempotency_conflict" });
    await expect(
      store.issue(f.scope.propertyId, { ...command, paymentMethod: "card" }),
    ).rejects.toMatchObject({ code: "idempotency_conflict" });
    // Returned objects cannot mutate persisted history.
    (
      first as unknown as { quote: { evidence: { lines: { amountMinor: string }[] } } }
    ).quote.evidence.lines[0]!.amountMinor = "1";
    expect(
      (await store.read(f.scope.propertyId, first.quote.quoteId))?.quote.evidence.lines[0]!
        .amountMinor,
    ).not.toBe("1");
  });
  it("issues public HTTP quotes from current stored pricing without exposing private evidence", async () => {
    const f = await componentsFixture(fixedPolicy(), propertyTerms);
    const app = Fastify({ logger: false });
    await app.register(registerBookingWebPublicRoutes, {
      profileRepository: {
        async findProfileBySlug() {
          return null;
        },
      },
      checkoutAdapter: createTargetBookingWebCheckoutAdapter({
        externalChanges: externalBookingChanges,
        connectionString: url!,
        pool,
        inventoryReservationPort: createTargetPmsInventoryReservationPort(),
      }),
    });
    try {
      const path = `/hotels/${f.scope.propertyId}/bookings/quote`;
      const payload = {
        version: "public-booking-quote-request.v1",
        selection: parsePublicPricingSelection(f.selection)!,
        paymentMethod: "pay_at_property",
      } as const;
      const failed = createReplacementBookingQuoteIssuer({
        async issue() {
          throw new Error("private database details");
        },
      });
      await expect(failed(f.scope.propertyId, payload, randomUUID())).rejects.toMatchObject({
        statusCode: 503,
        message: "Quote temporarily unavailable.",
      });
      const headers = { "Idempotency-Key": randomUUID() };
      const post = (body: unknown = payload, key = headers) =>
        app.inject({
          method: "POST",
          url: path,
          headers: key,
          payload: body as Record<string, unknown>,
        });
      const first = await post();
      expect(first.statusCode).toBe(200);
      expect(first.headers["cache-control"]).toBe("no-store");
      const body = first.json();
      expect(parsePublicBookingQuote(body, payload)).toEqual(body);
      expect(body).toMatchObject({
        version: "public-booking-quote.v1",
        acceptanceMode: "instant",
        replayed: false,
        currency: "EUR",
        totalMinor: "20600",
        dueNowMinor: "0",
        dueLaterMinor: "20600",
      });
      expect(body.rooms).toHaveLength(f.selection.rooms.length);
      expect(Object.keys(body).sort()).toEqual(
        [
          "version",
          "quoteId",
          "replayed",
          "checkIn",
          "checkOut",
          "currency",
          "paymentMethod",
          "acceptanceMode",
          "issuedAt",
          "expiresAt",
          "totalMinor",
          "dueNowMinor",
          "dueLaterMinor",
          "lines",
          "rooms",
        ].sort(),
      );
      expect(
        body.rooms.every(
          (room: Record<string, unknown>) =>
            Object.keys(room).sort().join(",") === "cancellation,mealPlan,payment,selectionId",
        ),
      ).toBe(true);
      const stored = await createCurrentPricingQuoteStore(pool, 300).read(
        f.scope.propertyId,
        body.quoteId,
      );
      expect(stored?.quote.evidence.totalMinor).toBe(body.totalMinor);
      const oldQuote = structuredClone(stored!.quote);
      Reflect.deleteProperty(oldQuote, "acceptanceMode");
      const oldIssuer = createReplacementBookingQuoteIssuer({
        async issue() {
          return { ...stored!, quote: oldQuote, replayed: true };
        },
      });
      await expect(oldIssuer(f.scope.propertyId, payload, randomUUID())).rejects.toMatchObject({
        statusCode: 409,
        code: "QUOTE_REFRESH_REQUIRED",
      });
      const refreshApp = Fastify();
      try {
        refreshApp.post("/quote", async () => oldIssuer(f.scope.propertyId, payload, randomUUID()));
        expect((await refreshApp.inject({ method: "POST", url: "/quote" })).json().code).toBe(
          "QUOTE_REFRESH_REQUIRED",
        );
      } finally {
        await refreshApp.close();
      }
      await pool.query(
        "UPDATE booking.booking_settings SET acceptance_mode='request' WHERE property_id=$1",
        [f.scope.propertyId],
      );
      expect((await post(payload, { "Idempotency-Key": randomUUID() })).json().acceptanceMode).toBe(
        "request",
      );
      expect((await post()).json()).toEqual({ ...body, replayed: true });
      expect(
        (await post({ ...payload, selection: { ...f.selection, promoCode: null } })).statusCode,
      ).toBe(409);
      for (const invalid of [
        {},
        { ...payload, propertyId: randomUUID() },
        { ...payload, totalMinor: "1" },
        { ...payload, paymentMethod: "cash" },
        { ...payload, selection: { ...f.selection, rooms: [] } },
      ])
        expect((await post(invalid)).statusCode).toBe(400);
      for (const key of [undefined, "", "a,b", "x".repeat(201)]) {
        const response = await app.inject({
          method: "POST",
          url: path,
          headers: key === undefined ? {} : { "Idempotency-Key": key },
          payload,
        });
        expect(response.statusCode).toBe(400);
        expect(response.headers["cache-control"]).toBe("no-store");
      }
      expect(
        (
          await app.inject({
            method: "POST",
            url: path,
            headers: { "Idempotency-Key": ["one", "two"] },
            payload,
          })
        ).statusCode,
      ).toBe(400);
      expect(
        (
          await app.inject({
            method: "POST",
            url: path,
            headers: { ...headers, "content-type": "application/json" },
            payload: " ".repeat(65537),
          })
        ).statusCode,
      ).toBe(413);
      expect(
        (
          await app.inject({
            method: "POST",
            url: path,
            headers: { ...headers, "content-type": "application/json" },
            payload: "{",
          })
        ).statusCode,
      ).toBe(400);
      expect(
        (
          await app.inject({
            method: "POST",
            url: `/hotels/${randomUUID()}/bookings/quote`,
            headers,
            payload,
          })
        ).statusCode,
      ).toBe(404);
      await pool.query(
        "UPDATE finance.payment_settings SET payments_enabled=false WHERE property_id=$1",
        [f.scope.propertyId],
      );
      const refused = await post(payload, { "Idempotency-Key": randomUUID() });
      // VAY-2309: the request log names the refusal; the guest gets only "Quote unavailable.".
      expect(refused.json()).toEqual({
        statusCode: 404,
        error: "Not Found",
        message: "Quote unavailable.",
      });
      await pool.query("UPDATE hotel_catalog.properties SET profile_status='private' WHERE id=$1", [
        f.scope.propertyId,
      ]);
      expect((await post()).statusCode).toBe(404); // Historical retry still needs public access.
    } finally {
      await app.close();
    }
  });
  it("serializes concurrent quote issuance and enforces append-only storage", async () => {
    const f = await componentsFixture(fixedPolicy(), propertyTerms),
      store = createCurrentPricingQuoteStore(pool, 300);
    const command = {
      requestId: randomUUID(),
      selection: f.selection,
      paymentMethod: "pay_at_property",
    };
    const issued = await Promise.all([
      store.issue(f.scope.propertyId, command),
      store.issue(f.scope.propertyId, command),
    ]);
    expect(new Set(issued.map((r) => r.quote.quoteId)).size).toBe(1);
    expect(issued.map((r) => r.replayed).sort()).toEqual([false, true]);
    for (const sql of [
      "UPDATE booking.pricing_quotes SET request_id='changed' WHERE id=$1",
      "DELETE FROM booking.pricing_quotes WHERE id=$1",
    ])
      await expect(pool.query(sql, [issued[0]!.quote.quoteId])).rejects.toMatchObject({
        code: "55000",
      });
    await expect(pool.query("TRUNCATE booking.pricing_quotes CASCADE")).rejects.toMatchObject({
      code: "55000",
    });
  });
  it("reauthorizes replay/readback and isolates records by property", async () => {
    const f = await componentsFixture(fixedPolicy(), propertyTerms),
      other = await componentsFixture(fixedPolicy(), propertyTerms);
    const store = createCurrentPricingQuoteStore(pool, 300),
      command = {
        requestId: randomUUID(),
        selection: f.selection,
        paymentMethod: "pay_at_property",
      };
    const first = await store.issue(f.scope.propertyId, command);
    expect(await store.read(other.scope.propertyId, first.quote.quoteId)).toBeNull();
    expect(await store.read(f.scope.propertyId, randomUUID())).toBeNull();
    expect(await store.read(f.scope.propertyId, "bad-id")).toBeNull();
    await pool.query("UPDATE hotel_catalog.properties SET profile_status='private' WHERE id=$1", [
      f.scope.propertyId,
    ]);
    expect(await store.read(f.scope.propertyId, first.quote.quoteId)).toBeNull();
    await expect(store.issue(f.scope.propertyId, command)).rejects.toMatchObject({
      code: "denied",
    });
  });
  it("rejects unavailable or malformed issuance without leaving a stored quote", async () => {
    const f = await componentsFixture(fixedPolicy()),
      store = createCurrentPricingQuoteStore(pool, 300);
    const command = {
      requestId: randomUUID(),
      selection: f.selection,
      paymentMethod: "pay_at_property",
    };
    await expect(store.issue(f.scope.propertyId, command)).rejects.toMatchObject({
      code: "denied",
    });
    for (const input of [
      { ...command, requestId: " " },
      { ...command, extra: true },
      { ...command, selection: {} },
      { ...command, paymentMethod: "cash" },
    ])
      await expect(store.issue(f.scope.propertyId, input)).rejects.toMatchObject({
        code: "invalid",
      });
    expect(
      (
        await pool.query(
          "SELECT count(*)::int AS count FROM booking.pricing_quotes WHERE property_id=$1",
          [f.scope.propertyId],
        )
      ).rows[0].count,
    ).toBe(0);
  });

  it("returns expired historical quotes on retry without extending their lifetime", async () => {
    const f = await componentsFixture(fixedPolicy(), propertyTerms);
    const store = createCurrentPricingQuoteStore(pool, 1);
    const command = {
      requestId: randomUUID(),
      selection: f.selection,
      paymentMethod: "pay_at_property",
    };
    const first = await store.issue(f.scope.propertyId, command);
    await pool.query("SELECT pg_sleep(1.1)");
    const replay = await store.issue(f.scope.propertyId, command);
    expect(replay.replayed).toBe(true);
    expect(replay.quote).toEqual(first.quote);
    expect(Date.parse(replay.quote.evidence.expiresAt)).toBeLessThan(Date.now());
    expect((await store.read(f.scope.propertyId, first.quote.quoteId))?.quote).toEqual(first.quote);
  });

  async function revalidate(f: Awaited<ReturnType<typeof componentsFixture>>, quoteId: string) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      return await lockCurrentQuoteRevalidation(client, f.scope.propertyId, quoteId);
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  }
  it("freezes acceptance mode through settings edits, replay and revalidation", async () => {
    const f = await componentsFixture(fixedPolicy(), propertyTerms),
      store = createCurrentPricingQuoteStore(pool, 300);
    const command = {
      requestId: randomUUID(),
      selection: f.selection,
      paymentMethod: "pay_at_property",
    };
    const first = await store.issue(f.scope.propertyId, command);
    expect(first.quote.acceptanceMode).toBe("instant");
    await pool.query(
      "UPDATE booking.booking_settings SET acceptance_mode='request' WHERE property_id=$1",
      [f.scope.propertyId],
    );
    expect((await store.issue(f.scope.propertyId, command)).quote).toEqual(first.quote);
    expect((await revalidate(f, first.quote.quoteId))?.quote.acceptanceMode).toBe("instant");
    const second = await store.issue(f.scope.propertyId, { ...command, requestId: randomUUID() });
    expect(second.quote.acceptanceMode).toBe("request");
    await pool.query(
      "UPDATE booking.booking_settings SET acceptance_mode='instant' WHERE property_id=$1",
      [f.scope.propertyId],
    );
    expect((await revalidate(f, second.quote.quoteId))?.quote.acceptanceMode).toBe("request");
  });
  it("revalidates exact stored prices without issuing a new quote or extending expiry", async () => {
    const f = await componentsFixture(fixedPolicy(), propertyTerms),
      store = createCurrentPricingQuoteStore(pool, 300);
    const original = await store.issue(f.scope.propertyId, {
      requestId: randomUUID(),
      selection: f.selection,
      paymentMethod: "pay_at_property",
    });
    const verified = await revalidate(f, original.quote.quoteId);
    expect(verified).toMatchObject({
      kind: "current_quote_price",
      quote: original.quote,
      sameDay: { eligible: true, reason: "not_same_day" },
    });
    expect(
      (
        await pool.query(
          "SELECT count(*)::int AS count FROM booking.pricing_quotes WHERE property_id=$1",
          [f.scope.propertyId],
        )
      ).rows[0].count,
    ).toBe(1);
    const other = await componentsFixture(fixedPolicy(), propertyTerms);
    expect(await revalidate(other, original.quote.quoteId)).toBeNull();
    expect(await revalidate(f, randomUUID())).toBeNull();
    expect(await revalidate(f, "invalid")).toBeNull();
    await pool.query(
      "UPDATE booking.addon_definitions SET name='Changed description' WHERE id=$1",
      [f.id],
    );
    expect(await revalidate(f, original.quote.quoteId)).toBeNull(); // Source changes count even at the same total.
    expect((await store.read(f.scope.propertyId, original.quote.quoteId))?.quote).toEqual(
      original.quote,
    );
  });
  it("rejects changed charge policies, revoked public access and expired quotes", async () => {
    const f = await componentsFixture(fixedPolicy(), propertyTerms),
      store = createCurrentPricingQuoteStore(pool, 1);
    const original = await store.issue(f.scope.propertyId, {
      requestId: randomUUID(),
      selection: f.selection,
      paymentMethod: "pay_at_property",
    });
    await pool.query("SELECT pg_sleep(1.1)");
    expect(await revalidate(f, original.quote.quoteId)).toBeNull();
    const liveStore = createCurrentPricingQuoteStore(pool, 300);
    const live = await liveStore.issue(f.scope.propertyId, {
      requestId: randomUUID(),
      selection: f.selection,
      paymentMethod: "pay_at_property",
    });
    const policy = (
      await pool.query("SELECT revision FROM booking.fixed_charge_heads WHERE property_id=$1", [
        f.scope.propertyId,
      ])
    ).rows[0];
    await createFixedChargePolicyStore(pool).save(f.context, f.scope, {
      requestId: randomUUID(),
      expectedRevision: policy.revision,
      policy: { ...fixedPolicy(), charges: [] },
    });
    expect(await revalidate(f, live.quote.quoteId)).toBeNull();
    await pool.query("UPDATE hotel_catalog.properties SET profile_status='private' WHERE id=$1", [
      f.scope.propertyId,
    ]);
    expect(await revalidate(f, live.quote.quoteId)).toBeNull();
  });
  it("checks current same-day policy and rejects a passed cutoff", async () => {
    const f = await componentsFixture(fixedPolicy(), propertyTerms),
      store = createCurrentPricingQuoteStore(pool, 300);
    const dates = (
      await pool.query(
        "SELECT today::text AS arrival,(today+1)::text AS departure FROM (SELECT (clock_timestamp() AT TIME ZONE 'Etc/UTC')::date AS today) dates",
      )
    ).rows[0];
    await pool.query(
      "INSERT INTO booking.same_day_booking_policies(property_id,enabled,cutoff_local_time) VALUES($1,true,NULL)",
      [f.scope.propertyId],
    );
    const original = await store.issue(f.scope.propertyId, {
      requestId: randomUUID(),
      selection: { ...f.selection, checkIn: dates.arrival, checkOut: dates.departure },
      paymentMethod: "pay_at_property",
    });
    expect(await revalidate(f, original.quote.quoteId)).toMatchObject({
      sameDay: { eligible: true, reason: "before_cutoff" },
    });
    await pool.query(
      "UPDATE booking.same_day_booking_policies SET enabled=false,revision=revision+1 WHERE property_id=$1",
      [f.scope.propertyId],
    );
    expect(await revalidate(f, original.quote.quoteId)).toBeNull();
    await pool.query(
      "UPDATE booking.same_day_booking_policies SET enabled=true,cutoff_local_time='00:00',revision=revision+1 WHERE property_id=$1",
      [f.scope.propertyId],
    );
    expect(await revalidate(f, original.quote.quoteId)).toBeNull();
  });
  // VAY-2232: the catalog names the first check-in date, the quote refuses earlier stays, and
  // acceptance refuses a quote once the notice has passed.
  it("enforces an extra's lead time in the catalog, the quote and acceptance", async () => {
    const f = await componentsFixture(fixedPolicy(), propertyTerms),
      store = createCurrentPricingQuoteStore(pool, 300);
    // The notice is checked against the database clock in the hotel's zone. The hotel moves to
    // where that clock reads noon, so its midnight stays hours away from every read (VAY-2382).
    const zone = await pricingLeadTimeTestZone(pool);
    await pool.query(
      "UPDATE hotel_catalog.property_locations SET timezone=$2 WHERE property_id=$1",
      [f.scope.propertyId, zone.timeZone],
    );
    const dates = {
      arrival: zone.plusDays(1),
      departure: zone.plusDays(2),
      bookable: zone.plusDays(2),
    };
    await pool.query(
      `UPDATE booking.addon_definitions SET metadata='{"maxQuantity":2,"leadTimeHours":24}'
       WHERE id=$1`,
      [f.id],
    );
    const catalog = createPublicPricingAddonCatalog(pool);
    // Without a check-in time tomorrow starts at 00:00: less than 24 hours away.
    expect((await catalog.read(f.scope.propertyId))?.addons).toMatchObject([
      { id: f.id, leadTimeHours: 24, bookableFrom: dates.bookable },
    ]);
    // No promo code: its minimum would refuse the stay without the extra for another reason.
    const selection = {
      ...f.selection,
      checkIn: dates.arrival,
      checkOut: dates.departure,
      promoCode: null,
    };
    expect(await f.components(selection)).toBeNull();
    // The refused quote names the reason, so the booking page can offer the extras again.
    await expect(
      store.issue(f.scope.propertyId, {
        requestId: randomUUID(),
        selection,
        paymentMethod: "pay_at_property",
      }),
    ).rejects.toMatchObject({ code: "denied", reason: "addon_lead_time" });
    expect(await f.components({ ...selection, addons: [] })).not.toBeNull();
    // With check-in at 23:59 tomorrow is a day away: the quote includes the extra.
    await pool.query(
      "INSERT INTO hotel_catalog.property_policy_summaries(property_id,check_in_time) VALUES($1,'23:59')",
      [f.scope.propertyId],
    );
    expect((await catalog.read(f.scope.propertyId))?.addons).toMatchObject([
      { id: f.id, bookableFrom: dates.arrival },
    ]);
    const issued = await store.issue(f.scope.propertyId, {
      requestId: randomUUID(),
      selection,
      paymentMethod: "pay_at_property",
    });
    const plain = await store.issue(f.scope.propertyId, {
      requestId: randomUUID(),
      selection: { ...selection, addons: [] },
      paymentMethod: "pay_at_property",
    });
    expect(issued.quote.stay.addons).toHaveLength(1);
    expect(await revalidate(f, issued.quote.quoteId)).not.toBeNull();
    // The arrival moves to 00:00, as when the notice runs out before the guest accepts. Only the
    // quote with the extra is refused.
    await pool.query(
      "UPDATE hotel_catalog.property_policy_summaries SET check_in_time='00:00' WHERE property_id=$1",
      [f.scope.propertyId],
    );
    expect(await revalidate(f, issued.quote.quoteId)).toBeNull();
    expect(await revalidate(f, plain.quote.quoteId)).not.toBeNull();
  });
  // VAY-2409: a quote refused for an extra's day says so.
  it("names a quote refused for a day the extra's schedule doesn't allow", async () => {
    const f = await componentsFixture(fixedPolicy(), propertyTerms),
      store = createCurrentPricingQuoteStore(pool, 300);
    await pool.query(
      "UPDATE booking.addon_definitions SET schedule_mode='guest_pick' WHERE id=$1",
      [f.id],
    );
    const issue = (dates: string[] | null) =>
      store.issue(f.scope.propertyId, {
        requestId: randomUUID(),
        selection: { ...f.selection, addons: [{ ...f.selection.addons[0], dates }] },
        paymentMethod: "pay_at_property",
      });
    // A guest-pick extra without a day, or on the check-out day.
    for (const dates of [null, [f.selection.checkOut]])
      await expect(issue(dates)).rejects.toMatchObject({
        code: "denied",
        reason: "addon_dates_not_allowed",
      });
    expect((await issue([f.selection.checkIn])).quote.stay.addons).toHaveLength(1);
  });
  it("retains current owner locks for the caller's subsequent acceptance work", async () => {
    const f = await componentsFixture(fixedPolicy(), propertyTerms),
      store = createCurrentPricingQuoteStore(pool, 300);
    const original = await store.issue(f.scope.propertyId, {
      requestId: randomUUID(),
      selection: f.selection,
      paymentMethod: "pay_at_property",
    });
    const client = await pool.connect(),
      writer = new pg.Pool({ connectionString: url, options: "-c lock_timeout=100", max: 1 });
    try {
      await client.query("BEGIN");
      expect(
        await lockCurrentQuoteRevalidation(client, f.scope.propertyId, original.quote.quoteId),
      ).not.toBeNull();
      await expect(
        writer.query("UPDATE booking.addon_definitions SET price_amount=99 WHERE id=$1", [f.id]),
      ).rejects.toMatchObject({ code: "55P03" });
      await expect(
        writer.query(
          "UPDATE finance.payment_settings SET payments_enabled=false WHERE property_id=$1",
          [f.scope.propertyId],
        ),
      ).rejects.toMatchObject({ code: "55P03" });
    } finally {
      await client.query("ROLLBACK");
      client.release();
      await writer.end();
    }
  });

  async function redemptionFixture(nonstack = false, maximum = 100) {
    const f = await componentsFixture(fixedPolicy(), propertyTerms);
    if (nonstack)
      await pool.query(
        "UPDATE booking.booking_settings SET last_minute_discount=jsonb_set(last_minute_discount,'{stackWithPromo}','false') WHERE property_id=$1",
        [f.scope.propertyId],
      );
    await pool.query("UPDATE booking.promo_definitions SET max_uses=$2 WHERE property_id=$1", [
      f.scope.propertyId,
      maximum,
    ]);
    const store = createCurrentPricingQuoteStore(pool, 300);
    const quote = (
      await store.issue(f.scope.propertyId, {
        requestId: randomUUID(),
        selection: f.selection,
        paymentMethod: "pay_at_property",
      })
    ).quote;
    const booking = async (q = quote) => {
      const id = randomUUID();
      await pool.query(
        `INSERT INTO booking.guest_bookings(id,property_id,public_reference,lifecycle_status,check_in,check_out,room_count,currency,total_amount,booking_metadata)
        VALUES($1::uuid,$2,($1::uuid)::text,'draft',$3,$4,$5,$6,$7::numeric/100,$8)`,
        [
          id,
          f.scope.propertyId,
          q.stay.checkIn,
          q.stay.checkOut,
          q.stay.rooms.length,
          q.stay.currency,
          q.evidence.totalMinor,
          { pricingQuoteId: q.quoteId },
        ],
      );
      return id;
    };
    const id = await booking();
    const apply = async (bookingId = id, quoteId = quote.quoteId, commit = true) => {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const result = await redeemCurrentQuotePromo(
          client,
          f.scope.propertyId,
          quoteId,
          bookingId,
        );
        await client.query(commit ? "COMMIT" : "ROLLBACK");
        return result;
      } catch (e) {
        await client.query("ROLLBACK");
        throw e;
      } finally {
        client.release();
      }
    };
    const uses = async () =>
      (
        await pool.query(
          "SELECT current_uses FROM booking.promo_definitions WHERE property_id=$1",
          [f.scope.propertyId],
        )
      ).rows[0].current_uses;
    return { f, quote, id, booking, apply, uses, store };
  }
  it("redeems the exact applied code amount once and rolls redemption back with the caller", async () => {
    const r = await redemptionFixture();
    expect(await r.apply(r.id, r.quote.quoteId, false)).toMatchObject({
      kind: "applied",
      discountMinor: "2000",
      replayed: false,
    });
    expect(await r.uses()).toBe(0);
    const first = await r.apply();
    expect(first).toMatchObject({ kind: "applied", discountMinor: "2000", replayed: false });
    expect(await r.apply()).toEqual({ ...first, replayed: true });
    expect(await r.uses()).toBe(1);
    expect(
      (
        await pool.query(
          "SELECT discount_amount::text AS amount FROM booking.promo_applications WHERE guest_booking_id=$1",
          [r.id],
        )
      ).rows,
    ).toEqual([{ amount: "20.00" }]);
  });
  it("composes locked promo consumption and same-command replay without invalidating its own usage, then rolls back", async () => {
    const r = await redemptionFixture(false, 1);
    const client = await pool.connect();
    try {
      await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
      const current = await lockCurrentQuoteRevalidation(
        client,
        r.f.scope.propertyId,
        r.quote.quoteId,
      );
      expect(current).not.toBeNull();
      const first = await redeemLockedCurrentQuotePromo(
        client,
        r.f.scope.propertyId,
        current!,
        r.id,
      );
      expect(first).toMatchObject({ kind: "applied", discountMinor: "2000", replayed: false });
      expect(
        (
          await client.query(
            "SELECT current_uses FROM booking.promo_definitions WHERE property_id=$1",
            [r.f.scope.propertyId],
          )
        ).rows[0].current_uses,
      ).toBe(1);
      // A full re-read now rejects the command's own consumed final use.
      expect(
        await lockCurrentQuoteRevalidation(client, r.f.scope.propertyId, r.quote.quoteId),
      ).toBeNull();
      expect(
        await redeemLockedCurrentQuotePromo(client, r.f.scope.propertyId, current!, r.id),
      ).toEqual({ ...first, replayed: true });
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
    expect(await r.uses()).toBe(0);
    expect(
      (
        await pool.query("SELECT id FROM booking.promo_applications WHERE guest_booking_id=$1", [
          r.id,
        ])
      ).rows,
    ).toEqual([]);
  });
  it("rejects another booking using a redeemed quote and rejects mismatched booking evidence", async () => {
    const r = await redemptionFixture();
    await r.apply();
    await expect(r.apply(await r.booking())).rejects.toThrow("Quote promotion is unavailable");
    await pool.query("UPDATE booking.guest_bookings SET total_amount=1 WHERE id=$1", [r.id]);
    await expect(r.apply()).rejects.toThrow("Quote promotion is unavailable");
    expect(await r.uses()).toBe(1);
  });
  it("does not consume a code when the nonstacking last-minute discount wins", async () => {
    const r = await redemptionFixture(true);
    expect(await r.apply()).toEqual({ kind: "not_applied" });
    expect(await r.uses()).toBe(0);
  });
  it("rejects changed promotion evidence before consumption", async () => {
    const r = await redemptionFixture();
    await pool.query(
      "UPDATE booking.promo_definitions SET discount_value=11 WHERE property_id=$1",
      [r.f.scope.propertyId],
    );
    await expect(r.apply()).rejects.toThrow("Quote promotion is unavailable");
    expect(await r.uses()).toBe(0);
  });
  it("lets only one concurrent quote consume the final promotion use", async () => {
    const r = await redemptionFixture(false, 1);
    const other = (
      await r.store.issue(r.f.scope.propertyId, {
        requestId: randomUUID(),
        selection: r.f.selection,
        paymentMethod: "pay_at_property",
      })
    ).quote;
    const otherBooking = await r.booking(other);
    const results = await Promise.allSettled([r.apply(), r.apply(otherBooking, other.quoteId)]);
    expect(results.filter((v) => v.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((v) => v.status === "rejected")).toHaveLength(1);
    expect(await r.uses()).toBe(1);
  });

  it("keeps another guest's open quote with the code current after a booking uses it (VAY-2566)", async () => {
    const r = await redemptionFixture(false, 2);
    const issue = async () =>
      (
        await r.store.issue(r.f.scope.propertyId, {
          requestId: randomUUID(),
          selection: r.f.selection,
          paymentMethod: "pay_at_property",
        })
      ).quote;
    const second = await issue(),
      third = await issue();
    const current = async (quoteId: string) => {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        return await lockCurrentQuoteRevalidation(client, r.f.scope.propertyId, quoteId);
      } finally {
        await client.query("ROLLBACK");
        client.release();
      }
    };
    await r.apply();
    expect(await current(second.quoteId)).not.toBeNull();
    await expect(r.apply(await r.booking(second), second.quoteId)).resolves.toMatchObject({
      kind: "applied",
    });
    expect(await r.uses()).toBe(2);
    // Used up: the third guest's quote is no longer current, so it can't take a third use.
    expect(await current(third.quoteId)).toBeNull();
  });
  it("records a real quote's nights net of its last-minute and code discounts (VAY-2566)", async () => {
    const r = await redemptionFixture();
    const stored = await r.store.read(r.f.scope.propertyId, r.quote.quoteId);
    const calculation = stored?.calculation as { charges: unknown; code: unknown };
    const nights = pricingRoomRevenueProjection(
      stored?.quote,
      calculation.charges,
      calculation.code,
    )?.nights;
    // Two rooms of 100.00: 20.00 last-minute each, then the code's 20.00 (10% of the rooms after
    // last-minute plus the 40.00 of extras) off the rooms' nights, the extras' share included.
    expect(nights?.map((n) => [n.roomPositions, n.grossRoomAmount])).toEqual([
      [[1], "70.00"],
      [[2], "70.00"],
    ]);
    const lines = r.quote.evidence.lines;
    const sum = (kind: string) =>
      lines.filter((l) => l.kind === kind).reduce((n, l) => n + Number(l.amountMinor), 0);
    expect(nights!.reduce((n, night) => n + Number(night.grossRoomAmount) * 100, 0)).toBe(
      sum("room") - sum("discount"),
    );
    // Without the code's rooms the booking-wide discount has nowhere to go.
    expect(pricingRoomRevenueProjection(stored?.quote, calculation.charges)).toBeNull();
  });

  async function acceptanceFixture(child = false) {
    const f = await componentsFixture(fixedPolicy(), propertyTerms);
    const selection = child
      ? {
          ...f.selection,
          rooms: f.selection.rooms.map((r, i) =>
            i === 0 ? { ...r, guests: { adults: 1, childAgesAtCheckIn: [8] } } : r,
          ),
        }
      : f.selection;
    const quote = (
      await createCurrentPricingQuoteStore(pool, 300).issue(f.scope.propertyId, {
        requestId: randomUUID(),
        selection,
        paymentMethod: "pay_at_property",
      })
    ).quote;
    // Synthetic policy-owner evidence: this helper does not claim owner freshness.
    const policy = {
      propertyId: f.scope.propertyId,
      sourceRevision: "guest-policy:1",
      disclosureHash: "sha256:" + "a".repeat(64),
      choices: {
        defaultGuestLanguage: "en",
        childrenEnabled: true,
        adultAgeThreshold: 18,
        phoneRequired: true,
        arrivalTimeEnabled: false,
        specialRequestsEnabled: true,
        checkInTime: "15:00",
        checkOutTime: "11:00",
      },
    };
    const ack = (p = policy) => {
      const r = bookingQuoteAcceptanceRequirements(quote, p)!;
      expect(r).not.toBeNull();
      return {
        accepted: true,
        quoteEvidenceId: r.quoteEvidenceId,
        guestPolicyEvidenceId: r.guestPolicyEvidenceId,
      };
    };
    const input = {
      version: "booking-quote-acceptance.v1",
      requestId: "accept-one",
      quoteId: quote.quoteId,
      acceptance: ack(),
      guest: {
        firstName: " Ada ",
        lastName: "Lovelace",
        email: " ADA@example.test ",
        phone: "+44 12345678",
        countryCode: "GB",
        arrivalTime: null,
        specialRequests: " Quiet room please. ",
      },
    };
    return { quote, policy, input, ack, scope: f.scope };
  }
  it("binds guest acknowledgment to the exact quote and policy, with deterministic normalized identity", async () => {
    const f = await acceptanceFixture();
    const parsed = parseBookingQuoteAcceptanceInput(f.input, f.quote, f.policy)!;
    expect(parsed).toMatchObject({
      guest: { firstName: "Ada", email: "ada@example.test", specialRequests: "Quiet room please." },
    });
    expect(parsed.fingerprint).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(
      parseBookingQuoteAcceptanceInput(
        { ...f.input, requestId: "another", guest: parsed.guest },
        f.quote,
        f.policy,
      )?.fingerprint,
    ).toBe(parsed.fingerprint);
    expect(
      parseBookingQuoteAcceptanceInput(
        { ...f.input, guest: { ...f.input.guest, firstName: "Grace" } },
        f.quote,
        f.policy,
      )?.fingerprint,
    ).not.toBe(parsed.fingerprint);
    expect(
      parseBookingQuoteAcceptanceInput(f.input, f.quote, {
        ...f.policy,
        sourceRevision: "guest-policy:2",
      }),
    ).toBeNull();
    expect(
      parseBookingQuoteAcceptanceInput(
        { ...f.input, acceptance: { ...f.input.acceptance, quoteEvidenceId: "old" } },
        f.quote,
        f.policy,
      ),
    ).toBeNull();
  });
  it("rejects missing acknowledgment, malformed guest data and posted authority or amounts", async () => {
    const f = await acceptanceFixture();
    for (const input of [
      { ...f.input, totalMinor: "1" },
      { ...f.input, propertyId: f.policy.propertyId },
      { ...f.input, acceptance: { ...f.input.acceptance, accepted: false } },
      ...[
        { firstName: " " },
        { email: "bad-address" },
        { phone: null },
        { phone: "\u0000" },
        { arrivalTime: "24:00" },
        { countryCode: "UKK" },
        { specialRequests: "x".repeat(2001) },
        { firstName: "Ada\nOther" },
      ].map((guest) => ({ ...f.input, guest: { ...f.input.guest, ...guest } })),
    ])
      expect(parseBookingQuoteAcceptanceInput(input, f.quote, f.policy)).toBeNull();
  });
  it("honors current phone, arrival and special-request controls without silent fallback", async () => {
    const f = await acceptanceFixture();
    const policy = {
      ...f.policy,
      choices: {
        ...f.policy.choices,
        phoneRequired: false,
        arrivalTimeEnabled: true,
        specialRequestsEnabled: false,
      },
    };
    const input = {
      ...f.input,
      acceptance: f.ack(policy),
      guest: { ...f.input.guest, phone: null, arrivalTime: "18:30", specialRequests: null },
    };
    expect(parseBookingQuoteAcceptanceInput(input, f.quote, policy)).not.toBeNull();
    expect(
      parseBookingQuoteAcceptanceInput(
        { ...input, guest: { ...input.guest, specialRequests: "Please" } },
        f.quote,
        policy,
      ),
    ).toBeNull();
  });
  it("rejects child allocations outside the acknowledged guest policy", async () => {
    const f = await acceptanceFixture(true);
    expect(parseBookingQuoteAcceptanceInput(f.input, f.quote, f.policy)).not.toBeNull();
    for (const choices of [
      { ...f.policy.choices, childrenEnabled: false },
      { ...f.policy.choices, childrenEnabled: false, adultAgeThreshold: 9 },
    ]) {
      const policy = { ...f.policy, choices };
      expect(
        parseBookingQuoteAcceptanceInput(
          { ...f.input, acceptance: f.ack(policy) },
          f.quote,
          policy,
        ),
      ).toBeNull();
    }
  });

  it("reads saved replacement guest rules into a real current quote disclosure without legacy fallback", async () => {
    const f = await acceptanceFixture();
    const read = async () => {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        return await lockCurrentQuoteGuestDisclosure(client, f.scope.propertyId, f.quote.quoteId);
      } finally {
        await client.query("ROLLBACK");
        client.release();
      }
    };
    expect(await read()).toBeNull();
    const store = createBookingGuestChoiceStore(pool, () => ({
      async authorizeGuestPolicyScope(scope) {
        expect(scope).toMatchObject(f.scope);
        return true;
      },
    }));
    const saved = await store.save(f.scope, {
      requestId: randomUUID(),
      expectedRevision: null,
      confirmed: true,
      choices: f.policy.choices,
    });
    const disclosure = await read();
    expect(disclosure!.policy.sourceRevision).toBe(`guest-choices:${saved.revision}`);
    expect(disclosure!.disclosure.choices).toEqual(f.policy.choices);
    expect(disclosure!.quote).toEqual(f.quote);
    expect(
      parseBookingQuoteAcceptanceInput(
        {
          ...f.input,
          acceptance: {
            accepted: true,
            quoteEvidenceId: disclosure!.quoteEvidenceId,
            guestPolicyEvidenceId: disclosure!.guestPolicyEvidenceId,
          },
        },
        disclosure!.quote,
        disclosure!.policy,
      ),
    ).not.toBeNull();
  });
  it.each([
    "create",
    "sync",
    "sync-every-payment",
    "reprice",
    "closed-ari",
    "lost-send",
    "activate",
  ])(
    "runs %s through the exact restricted Channex login",
    async (stage) => {
      // "sync" and "reprice" keep the fixture's sync_ari job (the scheduled job path, not one-offer
      // provisioning) and run in the VAY-2108 claimed scope, as production does.
      // VAY-2656: "sync-every-payment" is a hotel that takes card, pay at property, bank transfer
      // and PayPal, so each read of the payment readiness runs on this login. The pilot's sync
      // failed there (42501): it also takes bank transfer.
      const everyPayment = stage === "sync-every-payment";
      const scheduled = stage === "sync" || stage === "reprice" || everyPayment;
      const seeded =
        stage === "create" || scheduled ? null : await initialAriFixture("10000", true);
      const f = seeded ?? (await creationFixture("10000", !scheduled, everyPayment));
      let claimedOperations: string[] = [];
      if (stage === "activate" && seeded) {
        await seedCurrentAvailability(seeded!);
        await seedCompletedInitialAri(seeded!);
      }
      const role = CHANNEX_MANAGEMENT_WORKER_ROLE;
      await pool.query(
        `CREATE ROLE ${role} LOGIN PASSWORD 'fixture' NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`,
      );
      let worker: pg.Pool | undefined;
      try {
        await pool.query(
          `GRANT USAGE ON SCHEMA platform,pms,identity,hotel_catalog,booking,finance TO ${role}`,
        );
        for (const [table, grants] of Object.entries(channexManagementWorkerPrivileges))
          for (const [kind, columns] of Object.entries(grants))
            await pool.query(
              `GRANT ${kind}${columns === true ? "" : `(${columns.join(",")})`} ON ${table} TO ${role}`,
            );
        if (scheduled) {
          // Production's claimed scope: no allowlist row; the platform's claimed grant and the
          // admitted operations expose every hotel with an active claim on its connection.
          await pool.query(
            `GRANT SELECT ON platform.channex_management_worker_claimed_operations TO ${role}`,
          );
          claimedOperations = (
            await pool.query<{ operation: string }>(
              `INSERT INTO platform.channex_management_worker_claimed_operations VALUES('sync_ari'),('provision')
               ON CONFLICT DO NOTHING RETURNING operation_type AS operation`,
            )
          ).rows.map((row) => row.operation);
        } else
          await pool.query("INSERT INTO platform.channex_management_worker_properties VALUES($1)", [
            f.scope.propertyId,
          ]);
        const login = new URL(url!);
        login.username = role;
        login.password = "fixture";
        worker = new pg.Pool({ connectionString: login.toString() });
        // Whichever shard runs the file, each case runs on the exact restricted login.
        expect(
          (
            await worker.query(
              "SELECT current_user AS role,rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user",
            )
          ).rows,
        ).toEqual([{ role, rolsuper: false, rolbypassrls: false }]);
        const published = await readPublishedPricingForChannexJob(worker, f.input);
        expect(published).toMatchObject({ kind: "available" });
        if (everyPayment) {
          // All four methods ready proves that no branch of the readiness was skipped.
          expect(published).toMatchObject({
            owners: {
              finance: { methods: ["pay_at_property", "card", "bank_transfer", "paypal"] },
            },
          });
          // The grant is the two columns the readiness reads; the bank details stay closed.
          await expect(
            worker.query("SELECT ciphertext FROM finance.bank_transfer_destinations"),
          ).rejects.toMatchObject({ code: "42501" });
        }
        if (stage === "create") {
          const job = {
            ...f.input,
            propertyId: f.scope.propertyId,
            correlationId: null,
            maxAttempts: 3,
            input: {
              commandId: randomUUID(),
              idempotencyKey: randomUUID(),
              operationType: "provision" as const,
              publishedOffer: {
                roomTypeId: f.selection.roomTypeId,
                offerId: f.selection.offerId,
                publicationRevision: 1,
                primaryOccupancy: 1,
              },
            },
          };
          let response: unknown;
          const create = vi.fn(async (request: { body: unknown }) => {
            response = createdResponse(request.body);
            return new Response(JSON.stringify(response), { status: 201 });
          });
          const get = async (path: string) =>
            path.includes("room_types") ? providerRoom(f) : response;
          expect(
            await bootstrapPublishedChannexOffer(worker, job, f.input.workerId, { get, create }),
          ).toMatchObject({ kind: "creation_retained" });
          expect(
            await bootstrapPublishedChannexOffer(worker, job, f.input.workerId, { get, create }),
          ).toEqual({ kind: "ready" });
          expect(create).toHaveBeenCalledOnce();
        } else if (scheduled) {
          // VAY-2108: each later turn first retires or keeps the pending intent, then records the
          // retained create and its configuration. That step must not lock rows of a table the
          // login may only read (pms.pricing_v2_heads), or every turn after the first create stops.
          const room = providerRoom(f);
          Object.assign(room.data.attributes, { default_occupancy: 1 });
          const created = new Map<string, unknown>();
          let latest: unknown;
          const create = vi.fn(async (request: { body: unknown }) => {
            latest = createdResponse(request.body);
            created.set((latest as { data: { id: string } }).data.id, latest);
            return new Response(JSON.stringify(latest), { status: 201 });
          });
          const get = async (path: string) => {
            if (path.startsWith("/api/v1/room_types/")) return room;
            const id = /\/rate_plans\/([0-9a-f-]{36})/.exec(path)?.[1];
            return id && created.has(id) ? created.get(id) : latest;
          };
          const turn = () => advancePublishedChannexOfferCreates(worker!, f.input, { get, create });
          expect((await turn()).kind).toBe("retained");
          const intents = () =>
            pool
              .query<{ status: string; state: string }>(
                `SELECT i.status,a.state FROM pms.channex_offer_target_intents i
                 JOIN pms.channex_offer_targets t ON t.id=i.target_id
                 JOIN pms.channex_offer_create_attempts a ON a.intent_id=i.id
                 WHERE t.property_id=$1 ORDER BY i.status`,
                [f.scope.propertyId],
              )
              .then((result) => result.rows);
          if (stage === "reprice") {
            // A price save between turns supersedes the pending intent: the cleanup step records
            // its create from the receipt, retires the intent, and the turn creates afresh.
            await publishRevisionTwo(f);
            expect((await turn()).kind).toBe("retained");
            expect(create).toHaveBeenCalledTimes(2);
            expect(await intents()).toEqual([
              { status: "failed", state: "identified" },
              { status: "pending", state: "unresolved" },
            ]);
            return;
          }
          // The cleanup step itself on the worker login: a price save holding the property's
          // pricing lock makes it wait, time out and rethrow, so the job retries (VAY-2108).
          const pending = (
            await pool.query(
              `SELECT t.id AS "targetId",t.connection_id AS "connectionId",t.room_type_id AS "roomTypeId",
                 i.id AS "intentId",(i.proposal->>'publicationRevision')::int AS "publicationRevision",
                 c.external_property_id AS "externalPropertyId",b.id AS "claimId"
               FROM pms.channex_offer_targets t
               JOIN pms.channex_offer_target_intents i ON i.target_id=t.id AND i.status='pending'
               JOIN pms.channel_connections c ON c.id=t.connection_id
               JOIN pms.channel_binding_claims b ON b.property_id=c.property_id AND b.provider=c.provider
                 AND b.external_property_id=c.external_property_id AND b.claim_state='active'
               WHERE t.property_id=$1`,
              [f.scope.propertyId],
            )
          ).rows[0];
          const cleanup = {
            ...pending,
            propertyId: f.scope.propertyId,
            offerPresent: true,
          };
          const blocker = await pool.connect();
          const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
          try {
            await blocker.query("BEGIN");
            await lockPmsInventoryMutationScope(blocker, f.scope.propertyId);
            await expect(
              retireSupersededChannexOfferIntent(worker, f.input, cleanup),
            ).rejects.toMatchObject({ code: "55P03" });
            expect(warn).toHaveBeenCalledWith(
              "Channex offer intent retirement failed.",
              expect.objectContaining({ intentId: pending.intentId, code: "55P03" }),
            );
          } finally {
            warn.mockRestore();
            await blocker.query("ROLLBACK");
            blocker.release();
          }
          expect(await retireSupersededChannexOfferIntent(worker, f.input, cleanup)).toEqual({
            kind: "current",
          });
          expect((await turn()).kind).toBe("retained");
          expect(await turn()).toEqual({ kind: "offer_creates_current" });
          expect(create).toHaveBeenCalledTimes(2);
          expect(
            (
              await pool.query(
                `SELECT a.state,i.status,i.result_evidence ? 'configuration' AS configured
                 FROM pms.channex_offer_create_attempts a
                 JOIN pms.channex_offer_target_intents i ON i.id=a.intent_id
                 JOIN pms.channex_offer_targets t ON t.id=a.target_id WHERE t.property_id=$1`,
                [f.scope.propertyId],
              )
            ).rows,
          ).toEqual([
            { state: "identified", status: "pending", configured: true },
            { state: "identified", status: "pending", configured: true },
          ]);
          // The first closed prices go out through the same login, one upload per run.
          await pool.query(
            "INSERT INTO hotel_catalog.property_locations(property_id,timezone) VALUES($1,'Etc/UTC')",
            [f.scope.propertyId],
          );
          const post = vi.fn(
            async () =>
              new Response(
                JSON.stringify({
                  data: [{ type: "task", id: randomUUID() }],
                  meta: { warnings: [] },
                }),
              ),
          );
          // VAY-2679: a hotel that didn't connect itself (here an enable claim; Tiga and Aether have
          // handover) sends one night per request, also with self-serve batches on.
          expect(
            await dispatchNextChannexClosedUpload(
              worker,
              f.input,
              {
                post,
                get: async (path: string) =>
                  path.includes("properties/")
                    ? {
                        data: {
                          type: "property",
                          id: f.scope.propertyId,
                          attributes: { settings: { min_stay_type: "both" } },
                        },
                      }
                    : await get(path),
              },
              { batchSelfServe: true },
            ),
          ).toMatchObject({ kind: "retained", batch: false });
          expect(post).toHaveBeenCalledOnce();
          // Closed, and only for the plans this login created: every value stops sales.
          const sent = (post.mock.calls[0] as unknown[])[0] as {
            body: { values: { stop_sell?: boolean; rate_plan_id?: string }[] };
          };
          expect(sent.body.values).toHaveLength(1);
          expect(Object.keys(sent.body.values[0]!).sort()).toEqual(
            [
              "closed_to_arrival",
              "closed_to_departure",
              "date",
              "max_stay",
              "min_stay_arrival",
              "min_stay_through",
              "property_id",
              "rate_plan_id",
              "rates",
              "stop_sell",
            ].sort(),
          );
          expect(sent.body.values.every((value) => value.stop_sell === true)).toBe(true);
          expect(sent.body.values.every((value) => created.has(String(value.rate_plan_id)))).toBe(
            true,
          );
        } else if (stage === "closed-ari" && seeded) {
          const prepared = await prepareChannexInitialAriDispatch(
            worker,
            f.input,
            f.selection,
            seeded!.claim.attemptId,
            initialAriDate,
          );
          expect(prepared.kind).toBe("prepared");
          if (prepared.kind !== "prepared") throw new Error("Restricted ARI preparation required");
          const post = vi.fn(
            async () =>
              new Response(
                JSON.stringify({
                  data: [{ type: "task", id: randomUUID() }],
                  meta: { warnings: [] },
                }),
              ),
          );
          const result = await prepared.dispatch({
            post,
            get: async (path: string) =>
              path.includes("properties/")
                ? {
                    data: {
                      type: "property",
                      id: f.scope.propertyId,
                      attributes: { settings: { min_stay_type: "both" } },
                    },
                  }
                : path.includes("room_types")
                  ? providerRoom(f)
                  : seeded!.response().json(),
          });
          expect(["retained", "receipt_pending"]).toContain(result.kind);
          if (result.kind === "receipt_pending") await result.persist();
          expect(post).toHaveBeenCalledOnce();
        } else if (stage === "lost-send" && seeded) {
          // VAY-2108: the release runs on the same login. An upload claimed by a send step that
          // then failed before a reply was saved is released on the job's next attempt and sent
          // again once.
          expect(
            (
              await prepareChannexInitialAriDispatch(
                worker,
                f.input,
                f.selection,
                seeded!.claim.attemptId,
                initialAriDate,
              )
            ).kind,
          ).toBe("prepared");
          const lease = await nextJobAttempt(f.input);
          const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
          try {
            expect(await reconcilePendingChannexUploads(worker, lease, vi.fn())).toEqual({
              kind: "pending_uploads_reconciled",
              count: 1,
            });
          } finally {
            warn.mockRestore();
          }
          const post = vi.fn(
            async () =>
              new Response(
                JSON.stringify({
                  data: [{ type: "task", id: randomUUID() }],
                  meta: { warnings: [] },
                }),
              ),
          );
          expect(
            await dispatchNextChannexClosedUpload(worker, lease, {
              post,
              get: async (path: string) =>
                path.includes("properties/")
                  ? {
                      data: {
                        type: "property",
                        id: f.scope.propertyId,
                        attributes: { settings: { min_stay_type: "both" } },
                      },
                    }
                  : path.includes("room_types")
                    ? providerRoom(f)
                    : seeded!.response().json(),
            }),
          ).toMatchObject({ kind: "retained" });
          expect(post).toHaveBeenCalledOnce();
          expect(
            (
              await pool.query(
                `SELECT state,(SELECT count(*)::int FROM pms.channex_offer_ari_receipts r
                   WHERE r.attempt_id=a.id) AS receipts
                 FROM pms.channex_offer_ari_attempts a WHERE a.creation_attempt_id=$1
                 ORDER BY a.created_at,a.id`,
                [seeded!.claim.attemptId],
              )
            ).rows,
          ).toEqual([
            { state: "released", receipts: 0 },
            { state: "unresolved", receipts: 1 },
          ]);
        } else {
          expect(await activatePublishedChannexOffers(worker, f.input)).toEqual({
            kind: "all_targets_active",
            count: 2,
          });
          // VAY-2108 (0543): the first ongoing delivery after activation, on the same login. Its
          // guard trigger used to lock the active version FOR SHARE, which needs an UPDATE grant
          // the worker does not have (42501 on Tiga Lombok's first production delivery). In
          // production a full sync activates and then delivers, so the job takes that shape.
          await pool.query(
            `UPDATE platform.jobs SET job_type='channex.sync_ari',
               payload='{"operationType":"sync_ari"}'::jsonb WHERE id=$1`,
            [f.input.jobId],
          );
          const delivery = await prepareNextChannexOfferAriDelivery(worker, f.input);
          expect(delivery.kind).toBe("prepared");
        }
      } finally {
        await worker?.end();
        await pool.query(
          "DELETE FROM platform.channex_management_worker_properties WHERE property_id=$1",
          [f.scope.propertyId],
        );
        await pool.query(
          "DELETE FROM platform.channex_management_worker_claimed_operations WHERE operation_type = ANY($1::text[])",
          [claimedOperations],
        );
        await pool.query(`DROP OWNED BY ${role}; DROP ROLE ${role}`);
      }
    },
    60000,
  );
  // VAY-2108 D2b: desired ongoing ARI for one target, inside the caller's transaction.
  async function readDesired(
    f: Awaited<ReturnType<typeof initialAriFixture>>,
    window?: { from?: string; through?: string },
    targetId = f.claim.targetId,
  ) {
    const client = await pool.connect();
    try {
      // As D3: the property authority requires a serializable transaction.
      await client.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
      return await readChannexOfferDesiredAri(client, { ...f.input, targetId }, window);
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  }
  it("reads desired ongoing ARI for a current active offer, closed until its sales open", async () => {
    const f = await initialAriFixture();
    await seedCurrentAvailability(f);
    await seedCompletedInitialAri(f);
    expect(await activatePublishedChannexOffers(pool, f.input)).toMatchObject({
      kind: "all_targets_active",
    });
    const today = new Date().toISOString().slice(0, 10); // the fixture hotel is on Etc/UTC
    const next = new Date(`${today}T00:00:00.000Z`);
    next.setUTCDate(next.getUTCDate() + 1);
    const window = { from: today, through: next.toISOString().slice(0, 10) };
    const closed = await readDesired(f, window);
    if (closed.kind !== "desired") throw new Error(closed.reason);
    expect(closed).toMatchObject({
      targetId: f.claim.targetId,
      salesState: "closed",
      publicationRevision: 1,
      from: today,
      through: window.through,
    });
    expect(closed.values.map(({ date, value }) => [date, value.stop_sell])).toEqual([
      [today, true],
      [window.through, true],
    ]);
    expect(closed.values[0]!.value).toMatchObject({
      property_id: closed.externalPropertyId,
      rate_plan_id: closed.externalRatePlanId,
    });
    const first = closed.values[0]!.value;
    expect("rates" in first && first.rates[0]).toEqual({ occupancy: 1, rate: "100.00" });
    await pool.query(
      "UPDATE pms.channex_offer_targets SET sales_state='open',sales_state_changed_at=now() WHERE id=$1",
      [f.claim.targetId],
    );
    const open = await readDesired(f, window);
    if (open.kind !== "desired") throw new Error(open.reason);
    expect(open.values.map(({ value }) => value.stop_sell)).toEqual([false, false]);
    expect(open.values[0]!.valueSha256).not.toBe(closed.values[0]!.valueSha256);
    const horizon = await readDesired(f);
    expect(horizon.kind === "desired" && horizon.values.length).toBe(
      DEFAULT_FULL_ARI_DAYS_AHEAD + 1,
    );
  });
  it("classifies a target that is not active, unknown or no longer current", async () => {
    const f = await initialAriFixture();
    await seedCurrentAvailability(f);
    await seedCompletedInitialAri(f);
    const unavailable = (reason: string) => ({ kind: "unavailable", reason });
    expect(await readDesired(f)).toEqual(unavailable("target_unavailable"));
    await activatePublishedChannexOffers(pool, f.input);
    expect(await readDesired(f, undefined, randomUUID())).toEqual(
      unavailable("target_unavailable"),
    );
    expect(await readDesired(f, undefined, "target")).toEqual(unavailable("invalid_target"));
    await pool.query(
      "UPDATE pms.channel_room_type_mappings SET external_room_type_id=$2 WHERE property_id=$1 AND room_type_id=$3",
      [f.scope.propertyId, randomUUID(), f.selection.roomTypeId],
    );
    expect(await readDesired(f)).toEqual(unavailable("active_offer_binding_changed"));
  });

  // VAY-2108 D3: ongoing offer ARI delivery after activation.
  async function deliveryFixture(
    beforeActivation?: (f: Awaited<ReturnType<typeof initialAriFixture>>) => Promise<void>,
  ) {
    const f = await initialAriFixture();
    await seedCurrentAvailability(f);
    await seedCompletedInitialAri(f);
    await beforeActivation?.(f);
    expect(await activatePublishedChannexOffers(pool, f.input)).toMatchObject({
      kind: "all_targets_active",
    });
    const today = new Date().toISOString().slice(0, 10); // the fixture hotel is on Etc/UTC
    const horizon = new Date(`${today}T00:00:00.000Z`);
    horizon.setUTCDate(horizon.getUTCDate() + DEFAULT_FULL_ARI_DAYS_AHEAD);
    const accepted = (taskId = randomUUID()) =>
      new Response(
        JSON.stringify({ data: [{ type: "task", id: taskId }], meta: { message: "Success" } }),
        { status: 200, headers: { "x-request-id": "req-1" } },
      );
    const deliveries = () =>
      pool.query<{
        id: string;
        targetId: string;
        state: string;
        basis: string | null;
        entries: number;
        dates: number;
        receipts: number;
      }>(
        `SELECT d.id::text AS id,d.target_id::text AS "targetId",d.state,
           d.reconciliation_evidence->>'completionBasis' AS basis,
           jsonb_array_length(d.request_body->'values')::int AS entries,
           (SELECT count(*)::int FROM pms.channex_offer_ari_delivery_dates x WHERE x.delivery_id=d.id) AS dates,
           (SELECT count(*)::int FROM pms.channex_offer_ari_delivery_receipts r WHERE r.delivery_id=d.id) AS receipts
         FROM pms.channex_offer_ari_deliveries d
         JOIN pms.channex_offer_targets t ON t.id=d.target_id
         WHERE t.property_id=$1 ORDER BY d.created_at,d.id`,
        [f.scope.propertyId],
      );
    const request = async (deliveryId: string) =>
      (
        await pool.query<{ request: unknown }>(
          "SELECT request_body AS request FROM pms.channex_offer_ari_deliveries WHERE id=$1",
          [deliveryId],
        )
      ).rows[0]!.request;
    /** Task readback: every task finished with exactly the posted body. */
    const taskRead = async (path: string) => {
      const id = path.slice("/api/v1/tasks/".length);
      const row = (
        await pool.query<{ request: unknown }>(
          `SELECT d.request_body AS request FROM pms.channex_offer_ari_delivery_receipts r
           JOIN pms.channex_offer_ari_deliveries d ON d.id=r.delivery_id WHERE $1=ANY(r.task_ids)`,
          [id],
        )
      ).rows[0];
      if (!row) throw new Error(`unknown task ${id}`);
      return {
        data: {
          type: "task",
          id,
          attributes: {
            id,
            task: "Property.UpdateRestrictions",
            payload: row.request,
            success: true,
            errors: [],
            received_at: "2026-09-14T00:00:00.000001",
            executed_at: "2026-09-14T00:00:00.000002",
            finished_at: "2026-09-14T00:00:00.000003",
          },
        },
      };
    };
    const reconcile = (lease = f.input) =>
      reconcilePendingChannexOfferAriDeliveries(pool, lease, taskRead);
    const next = (lease = f.input, options?: { whileUploading?: boolean }) =>
      prepareNextChannexOfferAriDelivery(pool, lease, options);
    /** Claims the next delivery and answers it with the given response (or a thrown POST). */
    const send = async (response: Response | null, lease = f.input) => {
      const prepared = await next(lease);
      if (prepared.kind !== "prepared")
        throw new Error(`prepared required, got ${JSON.stringify(prepared)}`);
      const posted: unknown[] = [];
      const result = await prepared.dispatch(async (req) => {
        posted.push(req.body);
        if (!response) throw new Error("transport");
        return response;
      });
      return { ...prepared, result, posted };
    };
    return {
      ...f,
      today,
      horizon: horizon.toISOString().slice(0, 10),
      accepted,
      deliveries,
      request,
      reconcile,
      next,
      send,
    };
  }
  it("delivers each active target's changed nights as ranges, then is current after task readback", async () => {
    const f = await deliveryFixture();
    // The seeded initial values are placeholders, so every night of both targets differs.
    const first = await f.send(f.accepted());
    expect(first.result).toMatchObject({ kind: "retained", deliveryId: first.deliveryId });
    expect(first.posted).toHaveLength(1);
    const body = first.posted[0] as { values: Record<string, unknown>[] };
    expect(body.values).toHaveLength(1);
    expect(body.values[0]).toMatchObject({
      date_from: f.today,
      date_to: f.horizon,
      stop_sell: true, // sales are closed until the audited open-sales command
      rates: [
        { occupancy: 1, rate: "100.00" },
        { occupancy: 2, rate: "100.00" },
      ],
    });
    expect(await f.request(first.deliveryId)).toEqual(body);
    let rows = (await f.deliveries()).rows;
    expect(rows).toMatchObject([
      {
        id: first.deliveryId,
        state: "unresolved",
        entries: 1,
        dates: DEFAULT_FULL_ARI_DAYS_AHEAD + 1,
        receipts: 1,
      },
    ]);
    // The unresolved delivery blocks only its target; the whole run waits for reconciliation.
    expect(await f.next()).toEqual({
      kind: "unavailable",
      reason: "delivery_reconciliation_required",
    });
    expect(await f.reconcile()).toEqual({ kind: "pending_deliveries_reconciled", count: 1 });
    rows = (await f.deliveries()).rows;
    expect(rows[0]).toMatchObject({ state: "reconciled", basis: "finished_task_fifo" });
    // The second target gets its delivery on the next turn, then everything is current.
    const second = await f.send(f.accepted());
    expect(second.targetId).not.toBe(first.targetId);
    expect(await f.reconcile()).toEqual({ kind: "pending_deliveries_reconciled", count: 1 });
    expect(await f.next()).toEqual({ kind: "offer_ari_current", targetCount: 2, skipped: [] });
    expect(await f.reconcile()).toEqual({ kind: "pending_deliveries_reconciled", count: 0 });
    // Opening sales changes every night of that target once; the other stays current.
    await pool.query(
      "UPDATE pms.channex_offer_targets SET sales_state='open',sales_state_changed_at=now() WHERE id=$1",
      [first.targetId],
    );
    const opened = await f.send(f.accepted());
    expect(opened.targetId).toBe(first.targetId);
    expect((opened.posted[0] as { values: unknown[] }).values).toEqual([
      expect.objectContaining({ date_from: f.today, date_to: f.horizon, stop_sell: false }),
    ]);
    expect(await f.reconcile()).toMatchObject({ kind: "pending_deliveries_reconciled" });
    expect(await f.next()).toMatchObject({ kind: "offer_ari_current", skipped: [] });
  });
  it("delivers the newer prices, closed, after activating an offer kept across a price-only publication (VAY-2108)", async () => {
    const f = await deliveryFixture(async (fixture) => {
      await publishRevisionTwo(fixture, priceOnlyChange);
      const fail = vi.fn(async () => {
        throw new Error("no provider call expected");
      });
      expect(
        await advancePublishedChannexOfferCreates(pool, fixture.input, { get: fail, create: fail }),
      ).toEqual({ kind: "offer_creates_current" });
    });
    type Value = { date_from?: string; date_to?: string; stop_sell?: unknown; rates?: unknown };
    const posted = new Map<string, Value[]>();
    for (let turn = 0; turn < 2; turn++) {
      const sent = await f.send(f.accepted());
      expect(sent.result).toMatchObject({ kind: "retained" });
      posted.set(sent.targetId, (sent.posted[0] as { values: Value[] }).values);
      expect(await f.reconcile()).toEqual({ kind: "pending_deliveries_reconciled", count: 1 });
    }
    expect(await f.next()).toEqual({ kind: "offer_ari_current", targetCount: 2, skipped: [] });
    // Sales stay closed on both targets; the kept offer's every night carries publication 2's price.
    expect([...posted.values()].flat().every((value) => value.stop_sell === true)).toBe(true);
    expect(posted.get(f.claim.targetId)).toEqual([
      expect.objectContaining({
        date_from: f.today,
        date_to: f.horizon,
        stop_sell: true,
        rates: [
          { occupancy: 1, rate: "125.00" },
          { occupancy: 2, rate: "125.00" },
        ],
      }),
    ]);
  });
  it("resends after a transport failure, stops on a provider rejection and releases a lost claim", async () => {
    const f = await deliveryFixture();
    // Transport failure: the receipt is retained but the turn fails (the worker retries with
    // backoff); the delivery closes as unverified, and the same body goes out again next time.
    const lost = await f.send(null);
    expect(lost.result).toEqual({
      kind: "delivery_failed",
      deliveryId: lost.deliveryId,
      reason: "transport",
    });
    expect(await f.reconcile()).toEqual({ kind: "pending_deliveries_reconciled", count: 1 });
    expect((await f.deliveries()).rows[0]).toMatchObject({
      state: "reconciled",
      basis: "unverified",
      receipts: 1,
    });
    const again = await f.send(
      new Response(JSON.stringify({ errors: { title: "Unprocessable" } }), { status: 422 }),
    );
    expect(again.targetId).toBe(lost.targetId);
    expect(again.posted[0]).toEqual(lost.posted[0]);
    // A provider rejection of the same body is not retried until the inputs change.
    expect(await f.reconcile()).toEqual({ kind: "pending_deliveries_reconciled", count: 1 });
    expect((await f.deliveries()).rows[1]).toMatchObject({ basis: "provider_rejected" });
    const third = await f.next();
    expect(third.kind).toBe("prepared");
    if (third.kind !== "prepared") throw new Error("prepared required");
    expect(third.targetId).not.toBe(lost.targetId);
    // The other target's claim is left without a POST under a job attempt that then ends: the
    // next run releases it (no receipt, attempt gone) and claims afresh.
    await pool.query(
      "UPDATE platform.job_attempts SET status='failed',finished_at=now() WHERE job_id=$1 AND attempt_number=1",
      [f.input.jobId],
    );
    await pool.query(
      `UPDATE platform.jobs SET attempts_count=2,locked_at=clock_timestamp() WHERE id=$1`,
      [f.input.jobId],
    );
    await pool.query(
      "INSERT INTO platform.job_attempts(job_id,attempt_number,worker_id) VALUES($1,2,'reader-test')",
      [f.input.jobId],
    );
    const lease = { ...f.input, attemptNumber: 2 };
    expect(await f.reconcile(lease)).toEqual({ kind: "pending_deliveries_reconciled", count: 1 });
    expect((await f.deliveries()).rows[2]).toMatchObject({
      id: third.deliveryId,
      state: "released",
      receipts: 0,
    });
    const run = await f.next(lease);
    expect(run).toMatchObject({ kind: "prepared", targetId: third.targetId });
    // With the rejected target still skipped, a current run reports it.
    const prepared = run as Extract<typeof run, { kind: "prepared" }>;
    expect(await prepared.dispatch(async () => f.accepted())).toMatchObject({ kind: "retained" });
    expect(await f.reconcile(lease)).toMatchObject({ kind: "pending_deliveries_reconciled" });
    expect(await f.next(lease)).toEqual({
      kind: "offer_ari_current",
      targetCount: 2,
      skipped: [{ targetId: lost.targetId, reason: "provider_rejected" }],
    });
  });
  it("sends a night again when its newest send wasn't confirmed, even after the wanted value went back (VAY-2702)", async () => {
    const f = await deliveryFixture();
    // Both rates confirmed closed on every night.
    for (let turn = 0; turn < 2; turn++) {
      await f.send(f.accepted());
      expect(await f.reconcile()).toEqual({ kind: "pending_deliveries_reconciled", count: 1 });
    }
    expect(await f.next()).toEqual({ kind: "offer_ari_current", targetCount: 2, skipped: [] });
    const target = f.claim.targetId;
    const { roomTypeId, offerId } = f.selection;
    const sales = (state: "open" | "closed") =>
      pool.query(
        "UPDATE pms.channex_offer_targets SET sales_state=$2,sales_state_changed_at=now() WHERE id=$1",
        [target, state],
      );
    const stopSells = (posted: unknown[]) =>
      (posted[0] as { values: { stop_sell?: unknown }[] }).values.map((value) => value.stop_sell);

    // An open send whose answer was lost may have reached Channex. When the rate closes again, its
    // nights go out again although the wanted value equals the last confirmed one.
    await sales("open");
    const lost = await f.send(null);
    expect(lost.targetId).toBe(target);
    expect(await f.reconcile()).toEqual({ kind: "pending_deliveries_reconciled", count: 1 });
    expect((await f.deliveries()).rows.at(-1)).toMatchObject({ basis: "unverified" });
    await sales("closed");
    const resent = await f.send(f.accepted());
    expect(resent.targetId).toBe(target);
    expect(new Set(stopSells(resent.posted))).toEqual(new Set([true]));
    expect(await f.reconcile()).toEqual({ kind: "pending_deliveries_reconciled", count: 1 });
    expect(await f.next()).toEqual({ kind: "offer_ari_current", targetCount: 2, skipped: [] });

    // The meals update (VAY-2675) waits until Channex has every night closed. The offer switched off
    // (VAY-2698) sends exactly that closed plan; once confirmed, every night counts as closed.
    const closedEverywhere = async (lease = f.input) => {
      const read = await readChannexOfferClosedEverywhere(pool, lease, target);
      if (read.kind !== "closed_everywhere") throw new Error(JSON.stringify(read));
      return read.closed;
    };
    await sales("open");
    await publishRevisionTwo(f, offerSale(roomTypeId, offerId, "not_sold"), 2);
    await f.send(f.accepted());
    expect(await f.reconcile()).toEqual({ kind: "pending_deliveries_reconciled", count: 1 });
    expect(await closedEverywhere()).toBe(true);
    // On again, and its open prices' answer is lost; then off again. The closed plan equals the last
    // confirmed one, but the open one may be on Channex: not proven closed until it is sent again.
    await publishRevisionTwo(f, offerSale(roomTypeId, offerId), 3);
    const lostOpen = await f.send(null);
    expect(lostOpen.targetId).toBe(target);
    expect(await f.reconcile()).toEqual({ kind: "pending_deliveries_reconciled", count: 1 });
    await publishRevisionTwo(f, offerSale(roomTypeId, offerId, "not_sold"), 4);
    expect(await closedEverywhere()).toBe(false);
    const closedAgain = await f.send(f.accepted());
    expect(closedAgain.targetId).toBe(target);
    expect(new Set(stopSells(closedAgain.posted))).toEqual(new Set([true]));
    expect(await f.reconcile()).toEqual({ kind: "pending_deliveries_reconciled", count: 1 });
    expect(await closedEverywhere()).toBe(true);

    // A claim released without an answer counts the same: it may have been posted.
    await publishRevisionTwo(f, offerSale(roomTypeId, offerId), 5);
    const claimed = await f.next();
    if (claimed.kind !== "prepared") throw new Error("prepared required");
    expect(claimed.targetId).toBe(target);
    await pool.query(
      "UPDATE platform.job_attempts SET status='failed',finished_at=now() WHERE job_id=$1 AND attempt_number=1",
      [f.input.jobId],
    );
    await pool.query(
      `UPDATE platform.jobs SET attempts_count=2,locked_at=clock_timestamp() WHERE id=$1`,
      [f.input.jobId],
    );
    await pool.query(
      "INSERT INTO platform.job_attempts(job_id,attempt_number,worker_id) VALUES($1,2,'reader-test')",
      [f.input.jobId],
    );
    const lease = { ...f.input, attemptNumber: 2 };
    expect(await f.reconcile(lease)).toEqual({ kind: "pending_deliveries_reconciled", count: 1 });
    expect((await f.deliveries()).rows.at(-1)).toMatchObject({ state: "released", receipts: 0 });
    await publishRevisionTwo(f, offerSale(roomTypeId, offerId, "not_sold"), 6);
    expect(await closedEverywhere(lease)).toBe(false);
    const again = await f.send(f.accepted(), lease);
    expect(again.targetId).toBe(target);
    expect(new Set(stopSells(again.posted))).toEqual(new Set([true]));
    expect(await f.reconcile(lease)).toEqual({ kind: "pending_deliveries_reconciled", count: 1 });
    expect(await f.next(lease)).toEqual({ kind: "offer_ari_current", targetCount: 2, skipped: [] });
    expect(await closedEverywhere(lease)).toBe(true);

    // A 4xx refusal changed nothing on Channex: going back to closed sends nothing, as before.
    await publishRevisionTwo(f, offerSale(roomTypeId, offerId), 7);
    const refused = await f.send(
      new Response(JSON.stringify({ errors: { title: "Unprocessable" } }), { status: 422 }),
      lease,
    );
    expect(refused.targetId).toBe(target);
    expect(await f.reconcile(lease)).toEqual({ kind: "pending_deliveries_reconciled", count: 1 });
    await publishRevisionTwo(f, offerSale(roomTypeId, offerId, "not_sold"), 8);
    expect(await f.next(lease)).toEqual({ kind: "offer_ari_current", targetCount: 2, skipped: [] });
    expect(await closedEverywhere(lease)).toBe(true);
  });
  it("sends the same prices after a room type was added without prices (VAY-2686)", async () => {
    const f = await deliveryFixture();
    const before = await f.serviceRead();
    if (before.kind !== "available") throw new Error(before.reason);
    // Never answered: the same nights go out again, so the two requests can be compared.
    const first = await f.send(null);
    expect(await f.reconcile()).toEqual({ kind: "pending_deliveries_reconciled", count: 1 });
    await pool.query(
      "INSERT INTO pms.room_types(id,property_id,name,occupancy_limits) VALUES($1,$2,'Added later','{\"total\":2}')",
      [randomUUID(), f.scope.propertyId],
    );
    const after = await f.serviceRead();
    if (after.kind !== "available") throw new Error(after.reason);
    expect([after.publication, after.owners]).toEqual([before.publication, before.owners]);
    const fail = vi.fn(async () => {
      throw new Error("no provider call expected");
    });
    expect(
      await advancePublishedChannexOfferCreates(pool, f.input, { get: fail, create: fail }),
    ).toEqual({ kind: "offer_creates_current" });
    const again = await f.send(f.accepted());
    expect(JSON.stringify(again.posted[0])).toBe(JSON.stringify(first.posted[0]));
    expect(await f.reconcile()).toEqual({ kind: "pending_deliveries_reconciled", count: 1 });
    await f.send(f.accepted());
    expect(await f.reconcile()).toEqual({ kind: "pending_deliveries_reconciled", count: 1 });
    expect(await f.next()).toEqual({ kind: "offer_ari_current", targetCount: 2, skipped: [] });
    // VAY-2696: a priced room that takes more guests now goes on with the guests it has prices for.
    await pool.query("UPDATE pms.room_types SET occupancy_limits='{\"total\":3}' WHERE id=$1", [
      f.selection.roomTypeId,
    ]);
    expect(await f.next()).toEqual({ kind: "offer_ari_current", targetCount: 2, skipped: [] });
  });
  it("leaves out a priced room type that was switched off, and closes its rates in Channex (VAY-2686)", async () => {
    const f = await deliveryFixture();
    for (let i = 0; i < 2; i++) {
      await f.send(f.accepted());
      expect(await f.reconcile()).toMatchObject({ kind: "pending_deliveries_reconciled" });
    }
    const connected = f.selection.roomTypeId;
    const other = f.snapshot.rooms.find((room) => room.roomTypeId !== connected)!.roomTypeId;
    const switchTo = (roomTypeId: string, active: boolean) =>
      pool.query("UPDATE pms.room_types SET active=$2 WHERE id=$1", [roomTypeId, active]);
    const selling = async () => {
      const read = await f.serviceRead();
      return read.kind === "available"
        ? read.publication.rooms.map((room) => room.roomTypeId)
        : read.reason;
    };
    expect(await selling()).toEqual([connected, other].sort());
    // One that isn't connected to Channex: the connected one goes on as it was.
    await switchTo(other, false);
    expect(await selling()).toEqual([connected]);
    expect(await f.next()).toEqual({ kind: "offer_ari_current", targetCount: 2, skipped: [] });
    // The connected one: every night of its rates is closed, as for an offer that was removed.
    await switchTo(other, true);
    await switchTo(connected, false);
    expect(await selling()).toEqual([other]);
    for (let i = 0; i < 2; i++) {
      const closed = await f.send(f.accepted());
      expect((closed.posted[0] as { values: unknown[] }).values).toEqual([
        {
          property_id: f.scope.propertyId,
          rate_plan_id: expect.any(String),
          date_from: f.today,
          date_to: f.horizon,
          stop_sell: true,
        },
      ]);
      expect(await f.reconcile()).toMatchObject({ kind: "pending_deliveries_reconciled" });
    }
    expect(await f.next()).toEqual({ kind: "offer_ari_current", targetCount: 2, skipped: [] });
    // Nothing left to sell stops the send, as it takes the booking page down.
    await switchTo(other, false);
    expect(await selling()).toBe("owner_unavailable");
  });
  it("skips a live rate whose rebuild is still being closed only before the upload (VAY-2685)", async () => {
    const f = await deliveryFixture();
    const [rebuilt] = (
      await pool.query<{ id: string }>(
        'SELECT id::text AS id FROM pms.channex_offer_targets WHERE property_id=$1 ORDER BY room_type_id::text COLLATE "C",offer_id',
        [f.scope.propertyId],
      )
    ).rows;
    // A new version of that live offer is being uploaded: one of its closed nights is still open.
    await pool.query("BEGIN");
    await pool.query("SET LOCAL session_replication_role=replica");
    await pool.query(
      `INSERT INTO pms.channex_offer_ari_attempts(creation_attempt_id,target_id,intent_id,version,
         binding_generation,external_property_id,external_room_type_id,external_rate_plan_id,
         job_attempt_id,worker_id,service_date,request_body)
       SELECT creation_attempt_id,target_id,intent_id,version,binding_generation,
         external_property_id,external_room_type_id,external_rate_plan_id||'-v2',
         job_attempt_id,worker_id,service_date,request_body
       FROM pms.channex_offer_ari_attempts WHERE target_id=$1 LIMIT 1`,
      [rebuilt!.id],
    );
    await pool.query("COMMIT");
    // After activation (today's step) it stops as before; before the upload the other rate goes on.
    expect(await f.next()).toMatchObject({
      kind: "unavailable",
      reason: "ari_reconciliation_required",
    });
    const early = await f.next(f.input, { whileUploading: true });
    expect(early).toMatchObject({ kind: "prepared" });
    expect((early as { targetId: string }).targetId).not.toBe(rebuilt!.id);
    const prepared = early as Extract<typeof early, { kind: "prepared" }>;
    expect(await prepared.dispatch(async () => f.accepted())).toMatchObject({ kind: "retained" });
    expect(await f.reconcile()).toMatchObject({ kind: "pending_deliveries_reconciled" });
    expect(await f.next(f.input, { whileUploading: true })).toEqual({
      kind: "offer_ari_current",
      targetCount: 2,
      skipped: [{ targetId: rebuilt!.id, reason: "initial_ari_uploading" }],
    });
  });
  /** VAY-2696: a room type's guest limit as staff set it under the room's details. */
  const guestLimit = (roomTypeId: string, total: number) =>
    pool.query(
      "UPDATE pms.room_types SET occupancy_limits=jsonb_build_object('total',$2::int) WHERE id=$1",
      [roomTypeId, total],
    );
  it("goes on sending a hotel's prices when one room type's guest limit changed (VAY-2696)", async () => {
    const f = await deliveryFixture();
    for (let i = 0; i < 2; i++) {
      await f.send(f.accepted());
      expect(await f.reconcile()).toMatchObject({ kind: "pending_deliveries_reconciled" });
    }
    const connected = f.selection.roomTypeId;
    const other = f.snapshot.rooms.find((room) => room.roomTypeId !== connected)!;
    expect(other.capacity).toEqual({ total: 2, adults: 2, children: 0 });
    const fail = vi.fn(async () => {
      throw new Error("no provider call expected");
    });
    const look = async () => {
      const read = await f.serviceRead();
      return {
        create: await advancePublishedChannexOfferCreates(pool, f.input, {
          get: fail,
          create: fail,
        }),
        prices: await prepareNextChannexOfferAriDelivery(pool, f.input, { changedOffers: "close" }),
        sells:
          read.kind === "available"
            ? Object.fromEntries(
                read.publication.rooms.map((room) => [
                  room.roomTypeId === connected ? "connected" : "other",
                  room.capacity,
                ]),
              )
            : read.reason,
      };
    };
    const asSaved = { total: 2, adults: 2, children: 0 };
    const current = {
      create: { kind: "offer_creates_current" },
      prices: { kind: "offer_ari_current", targetCount: 2, skipped: [] },
    };
    expect(await look()).toEqual({ ...current, sells: { connected: asSaved, other: asSaved } });
    // Raised: the room goes on with the guests it has prices for. Before, nothing of the hotel went out.
    await guestLimit(other.roomTypeId, 3);
    expect(await look()).toEqual({ ...current, sells: { connected: asSaved, other: asSaved } });
    // Lowered: the room sells the guests it still takes; the connected room's prices go out as before.
    await guestLimit(other.roomTypeId, 1);
    const one = { total: 1, adults: 1, children: 0 };
    expect(await look()).toEqual({ ...current, sells: { connected: asSaved, other: one } });
    // Lowered, then prices saved again (they keep the saved guests): still the same.
    const client = await pool.connect();
    let room: string;
    try {
      await client.query("BEGIN");
      room = (await lockPmsReplacementPricingRoomSource(client, f.scope.propertyId))!;
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
    await publishRevisionTwo({ ...f, sources: { ...f.sources, room } });
    const saved = await look();
    expect(saved).toMatchObject({
      create: current.create,
      sells: { connected: asSaved, other: one },
    });
    expect(saved.prices).not.toMatchObject({ kind: "unavailable" });
  });
  it("closes the live rates of a room type whose guest limit was lowered, and opens them when it fits again (VAY-2696)", async () => {
    const f = await deliveryFixture();
    const next = () =>
      prepareNextChannexOfferAriDelivery(pool, f.input, { changedOffers: "close" });
    /** Sends until nothing is left, and returns what went out and the last answer. */
    const drain = async () => {
      const bodies: { values: Record<string, unknown>[] }[] = [];
      for (let i = 0; i < 6; i++) {
        const prepared = await next();
        if (prepared.kind !== "prepared") return { bodies, last: prepared };
        await prepared.dispatch(async (request) => {
          bodies.push(request.body as { values: Record<string, unknown>[] });
          return f.accepted();
        });
        expect(await f.reconcile()).toMatchObject({ kind: "pending_deliveries_reconciled" });
      }
      throw new Error("still sending after 6 deliveries");
    };
    // Both live rates of the connected room on sale.
    await drain();
    await pool.query(
      "UPDATE pms.channex_offer_targets SET sales_state='open',sales_state_changed_at=now() WHERE property_id=$1",
      [f.scope.propertyId],
    );
    expect((await drain()).last).toEqual({
      kind: "offer_ari_current",
      targetCount: 2,
      skipped: [],
    });
    const connected = f.selection.roomTypeId;
    expect(f.snapshot.rooms.find((room) => room.roomTypeId === connected)!.capacity).toEqual({
      total: 2,
      adults: 2,
      children: 0,
    });

    // One guest fewer: the rates sell 2 guests, the room takes 1, so each is closed on every night.
    await guestLimit(connected, 1);
    const closed = await drain();
    expect(closed.bodies.map((body) => body.values)).toEqual(
      Array(2).fill([
        {
          property_id: f.scope.propertyId,
          rate_plan_id: expect.any(String),
          date_from: f.today,
          date_to: f.horizon,
          stop_sell: true,
        },
      ]),
    );
    expect(closed.last).toMatchObject({ kind: "offer_ari_current", targetCount: 2 });
    expect(
      (closed.last as { skipped: { reason: string }[] }).skipped.map((skip) => skip.reason),
    ).toEqual(["offer_closed_fewer_guests", "offer_closed_fewer_guests"]);
    // No new rate is made for it.
    const fail = vi.fn(async () => {
      throw new Error("no provider call expected");
    });
    expect(
      await advancePublishedChannexOfferCreates(pool, f.input, { get: fail, create: fail }),
    ).toEqual({ kind: "offer_creates_current" });

    // The limit back: both rates open again with their prices for 1 and 2 guests.
    await guestLimit(connected, 2);
    const reopened = await drain();
    expect(reopened.bodies).toHaveLength(2);
    for (const body of reopened.bodies)
      expect(body.values[0]).toMatchObject({
        rates: [
          { occupancy: 1, rate: expect.any(String) },
          { occupancy: 2, rate: expect.any(String) },
        ],
      });
    expect(reopened.last).toEqual({ kind: "offer_ari_current", targetCount: 2, skipped: [] });
  });
  it.each([
    ["meals", "offer_closed_meals_changed"],
    ["fewer guests", "offer_closed_fewer_guests"],
    ["currency", "offer_closed_currency_changed"],
  ] as const)(
    "closes the live rate of an offer whose %s changed, and opens it again when it matches (VAY-2694)",
    async (kind, reason) => {
      const f = await deliveryFixture();
      for (let i = 0; i < 2; i++) {
        await f.send(f.accepted());
        expect(await f.reconcile()).toMatchObject({ kind: "pending_deliveries_reconciled" });
      }
      const original = (
        await pool.query<{ configuration: unknown }>(
          `SELECT v.configuration FROM pms.channex_offer_targets t
           JOIN pms.channex_offer_target_versions v ON v.target_id=t.id AND v.version=t.active_version
           WHERE t.id=$1`,
          [f.claim.targetId],
        )
      ).rows[0]!.configuration;
      // A live rate on sale; a rate whose sales are closed is always closed (decision 282).
      await pool.query(
        "UPDATE pms.channex_offer_targets SET sales_state='open',sales_state_changed_at=now() WHERE id=$1",
        [f.claim.targetId],
      );
      await f.send(f.accepted());
      expect(await f.reconcile()).toMatchObject({ kind: "pending_deliveries_reconciled" });
      const change = liveOfferChanges[kind];
      if (change) await setLiveRate(f.claim.targetId, change);
      else await setLiveRate(f.claim.targetId, (rate) => ({ ...rate, meal_type: "breakfast" }));
      const next = (changedOffers?: "close" | "skip") =>
        prepareNextChannexOfferAriDelivery(pool, f.input, changedOffers ? { changedOffers } : {});
      // The switch off, and the default: skipped as before, nothing goes out.
      for (const off of ["skip", undefined] as const)
        expect(await next(off)).toEqual({
          kind: "offer_ari_current",
          targetCount: 2,
          skipped: [{ targetId: f.claim.targetId, reason: "active_offer_configuration_changed" }],
        });
      // Closed: every night stop-sell, no price, and the sync reports why.
      const closing = await next("close");
      if (closing.kind !== "prepared") throw new Error(JSON.stringify(closing));
      expect(closing.targetId).toBe(f.claim.targetId);
      const posted: unknown[] = [];
      await closing.dispatch(async (request) => {
        posted.push(request.body);
        return f.accepted();
      });
      expect((posted[0] as { values: unknown[] }).values).toEqual([
        {
          property_id: expect.any(String),
          rate_plan_id: expect.any(String),
          date_from: f.today,
          date_to: f.horizon,
          stop_sell: true,
        },
      ]);
      expect(await f.reconcile()).toMatchObject({ kind: "pending_deliveries_reconciled" });
      expect(await next("close")).toEqual({
        kind: "offer_ari_current",
        targetCount: 2,
        skipped: [{ targetId: f.claim.targetId, reason }],
      });
      // As published again: its prices go out again by themselves.
      await setLiveRate(f.claim.targetId, () => original);
      const reopened = await next("close");
      if (reopened.kind !== "prepared") throw new Error(JSON.stringify(reopened));
      const again: unknown[] = [];
      await reopened.dispatch(async (request) => {
        again.push(request.body);
        return f.accepted();
      });
      expect((again[0] as { values: Record<string, unknown>[] }).values[0]).toMatchObject({
        rates: [
          { occupancy: 1, rate: "100.00" },
          { occupancy: 2, rate: "100.00" },
        ],
      });
      expect(await f.reconcile()).toMatchObject({ kind: "pending_deliveries_reconciled" });
      expect(await next("close")).toEqual({
        kind: "offer_ari_current",
        targetCount: 2,
        skipped: [],
      });
    },
  );
  it("still closes a changed rate whose sales are closed, so close-sales ends (decision 282)", async () => {
    const f = await deliveryFixture();
    for (let i = 0; i < 2; i++) {
      await f.send(f.accepted());
      expect(await f.reconcile()).toMatchObject({ kind: "pending_deliveries_reconciled" });
    }
    await setLiveRate(f.claim.targetId, (rate) => ({ ...rate, meal_type: "breakfast" }));
    await pool.query(
      "UPDATE pms.channex_offer_targets SET sales_state='closed',sales_state_changed_at=now() WHERE id=$1",
      [f.claim.targetId],
    );
    // With the switch off a changed offer is skipped, but not once its sales are closed.
    const closing = await prepareNextChannexOfferAriDelivery(pool, f.input, {
      changedOffers: "skip",
    });
    if (closing.kind !== "prepared") throw new Error(JSON.stringify(closing));
    expect(closing.targetId).toBe(f.claim.targetId);
    const posted: unknown[] = [];
    await closing.dispatch(async (request) => {
      posted.push(request.body);
      return f.accepted();
    });
    expect((posted[0] as { values: unknown[] }).values).toEqual([
      {
        property_id: expect.any(String),
        rate_plan_id: expect.any(String),
        date_from: f.today,
        date_to: f.horizon,
        stop_sell: true,
      },
    ]);
    expect(await f.reconcile()).toMatchObject({ kind: "pending_deliveries_reconciled" });
    expect(
      await prepareNextChannexOfferAriDelivery(pool, f.input, { changedOffers: "skip" }),
    ).toEqual({ kind: "offer_ari_current", targetCount: 2, skipped: [] });
  });
  /** VAY-2698: the selected room's offer `offerId` switched off in the PMS ("not_sold"), only on the channels
   * ("channels_only"), or sold everywhere again (no `sale`). */
  const offerSale =
    (roomTypeId: string, offerId: string, sale?: "not_sold" | "channels_only") =>
    <Room extends { roomTypeId: string; offers: readonly { id: string; sale?: unknown }[] }>(
      room: Room,
    ): Room => ({
      ...room,
      offers:
        room.roomTypeId !== roomTypeId
          ? room.offers
          : room.offers.map((offer) => {
              if (offer.id !== offerId) return offer;
              const next: Record<string, unknown> = { ...offer };
              delete next.sale;
              return (sale ? { ...next, sale } : next) as typeof offer;
            }),
    });
  it("closes the rate of an offer switched off in the PMS, whatever the changed-offer switch, and opens it again when on (VAY-2698)", async () => {
    const f = await deliveryFixture();
    for (let i = 0; i < 2; i++) {
      await f.send(f.accepted());
      expect(await f.reconcile()).toMatchObject({ kind: "pending_deliveries_reconciled" });
    }
    await pool.query(
      "UPDATE pms.channex_offer_targets SET sales_state='open',sales_state_changed_at=now() WHERE id=$1",
      [f.claim.targetId],
    );
    await f.send(f.accepted());
    expect(await f.reconcile()).toMatchObject({ kind: "pending_deliveries_reconciled" });
    const { roomTypeId, offerId } = f.selection;
    const next = (changedOffers?: "close" | "skip") =>
      prepareNextChannexOfferAriDelivery(pool, f.input, changedOffers ? { changedOffers } : {});
    const fail = vi.fn(async () => {
      throw new Error("no provider call expected");
    });
    // Only on the channels: Channex goes on selling it, nothing to send.
    await publishRevisionTwo(f, offerSale(roomTypeId, offerId, "channels_only"), 2);
    expect(await next()).toEqual({ kind: "offer_ari_current", targetCount: 2, skipped: [] });
    // Switched off: every night stop-sell, no price, also with the changed-offer switch off, and no
    // new rate. Nothing is reported: the hotel switched it off.
    await publishRevisionTwo(f, offerSale(roomTypeId, offerId, "not_sold"), 3);
    expect(
      await advancePublishedChannexOfferCreates(pool, f.input, { get: fail, create: fail }),
    ).toEqual({ kind: "offer_creates_current" });
    const closing = await next("skip");
    if (closing.kind !== "prepared") throw new Error(JSON.stringify(closing));
    expect(closing.targetId).toBe(f.claim.targetId);
    const posted: unknown[] = [];
    await closing.dispatch(async (request) => {
      posted.push(request.body);
      return f.accepted();
    });
    expect((posted[0] as { values: unknown[] }).values).toEqual([
      {
        property_id: expect.any(String),
        rate_plan_id: expect.any(String),
        date_from: f.today,
        date_to: f.horizon,
        stop_sell: true,
      },
    ]);
    expect(await f.reconcile()).toMatchObject({ kind: "pending_deliveries_reconciled" });
    // The other rate keeps its prices (nothing to send for it).
    for (const changedOffers of ["skip", "close", undefined] as const)
      expect(await next(changedOffers)).toEqual({
        kind: "offer_ari_current",
        targetCount: 2,
        skipped: [],
      });
    // On again: its prices go out by themselves, on the same rate.
    await publishRevisionTwo(f, offerSale(roomTypeId, offerId), 4);
    const reopened = await next();
    if (reopened.kind !== "prepared") throw new Error(JSON.stringify(reopened));
    expect(reopened.targetId).toBe(f.claim.targetId);
    const again: unknown[] = [];
    await reopened.dispatch(async (request) => {
      again.push(request.body);
      return f.accepted();
    });
    expect((again[0] as { values: Record<string, unknown>[] }).values[0]).toMatchObject({
      rates: [
        { occupancy: 1, rate: "100.00" },
        { occupancy: 2, rate: "100.00" },
      ],
      stop_sell: false,
    });
    expect(await f.reconcile()).toMatchObject({ kind: "pending_deliveries_reconciled" });
    expect(await next()).toEqual({ kind: "offer_ari_current", targetCount: 2, skipped: [] });
    expect(await activeTargetState(f)).toEqual({ active_version: "1", versions: 1 });
  });
  it("finishes a rate switched off during its first upload, then closes it (VAY-2698)", async () => {
    const fail = vi.fn(async () => {
      throw new Error("no provider call expected");
    });
    const f = await deliveryFixture(async (before) => {
      // Its closed nights are in Channex but it isn't active yet: it stays, and activation seals it.
      await publishRevisionTwo(
        before,
        offerSale(before.selection.roomTypeId, before.selection.offerId, "not_sold"),
      );
      expect(
        await advancePublishedChannexOfferCreates(pool, before.input, { get: fail, create: fail }),
      ).toEqual({ kind: "offer_creates_current" });
    });
    const offRate = (
      await pool.query<{ id: string }>(
        `SELECT v.external_rate_plan_id AS id FROM pms.channex_offer_targets t
         JOIN pms.channex_offer_target_versions v ON v.target_id=t.id AND v.version=t.active_version
         WHERE t.id=$1`,
        [f.claim.targetId],
      )
    ).rows[0]!.id;
    const sent: unknown[] = [];
    for (let i = 0; i < 2; i++) {
      const { posted } = await f.send(f.accepted());
      sent.push(...((posted[0] as { values: unknown[] }).values as unknown[]));
      expect(await f.reconcile()).toMatchObject({ kind: "pending_deliveries_reconciled" });
    }
    expect(
      sent.filter((value) => (value as { rate_plan_id: string }).rate_plan_id === offRate),
    ).toEqual([
      {
        property_id: expect.any(String),
        rate_plan_id: offRate,
        date_from: f.today,
        date_to: f.horizon,
        stop_sell: true,
      },
    ]);
    expect(await f.next()).toEqual({ kind: "offer_ari_current", targetCount: 2, skipped: [] });
  });
  it("replaces a switched-off live rate when its Channex room changes, so the hotel's new rates still open (VAY-2698)", async () => {
    const f = await deliveryFixture();
    await publishRevisionTwo(f, offerSale(f.selection.roomTypeId, f.selection.offerId, "not_sold"));
    const moved = randomUUID();
    await pool.query(
      "UPDATE pms.channel_room_type_mappings SET external_room_type_id=$2 WHERE property_id=$1 AND room_type_id=$3",
      [f.scope.propertyId, moved, f.selection.roomTypeId],
    );
    const room = providerRoom(f);
    Object.assign(room.data, { id: moved });
    Object.assign(room.data.attributes, { default_occupancy: 1 });
    let created: unknown;
    const create = vi.fn(async (request: { body: unknown }) => {
      created = createdResponse(request.body);
      return new Response(JSON.stringify(created), { status: 201 });
    });
    const get = vi.fn(async (path: string) =>
      path.startsWith("/api/v1/room_types/") ? room : created,
    );
    // Both rates of the moved room get their replacement, the switched-off one too: otherwise activation
    // would wait for it. The delivery step closes it once active.
    let result;
    for (let turn = 0; turn < 5; turn++) {
      result = await advancePublishedChannexOfferCreates(pool, f.input, { get, create });
      if (result.kind !== "retained") break;
    }
    expect(result).toEqual({ kind: "offer_creates_current" });
    expect(create).toHaveBeenCalledTimes(2);
  });
  it("never creates a rate for an offer switched off before it reached Channex (VAY-2698)", async () => {
    const f = await creationFixture();
    const room = providerRoom(f);
    Object.assign(room.data.attributes, { default_occupancy: 1 });
    let created: unknown;
    const create = vi.fn(async (request: { body: unknown }) => {
      created = createdResponse(request.body);
      return new Response(JSON.stringify(created), { status: 201 });
    });
    const get = vi.fn(async (path: string) =>
      path.startsWith("/api/v1/room_types/") ? room : created,
    );
    await publishRevisionTwo(f, offerSale(f.selection.roomTypeId, "other", "not_sold"));
    expect((await advancePublishedChannexOfferCreates(pool, f.input, { get, create })).kind).toBe(
      "retained",
    );
    expect(await advancePublishedChannexOfferCreates(pool, f.input, { get, create })).toEqual({
      kind: "offer_creates_current",
    });
    expect(create).toHaveBeenCalledOnce();
    expect(
      (
        await pool.query("SELECT offer_id FROM pms.channex_offer_targets WHERE property_id=$1", [
          f.scope.propertyId,
        ])
      ).rows,
    ).toEqual([{ offer_id: "flex" }]);
  });
  it("closes a live rate whose main guest count the room no longer takes (VAY-2694)", async () => {
    const f = await deliveryFixture();
    for (let i = 0; i < 2; i++) {
      await f.send(f.accepted());
      expect(await f.reconcile()).toMatchObject({ kind: "pending_deliveries_reconciled" });
    }
    await setLiveRate(
      f.claim.targetId,
      (rate) => ({
        ...rate,
        options: [1, 2, 3].map((occupancy) => ({ occupancy, is_primary: occupancy === 3 })),
      }),
      3,
    );
    const closing = await prepareNextChannexOfferAriDelivery(pool, f.input, {
      changedOffers: "close",
    });
    if (closing.kind !== "prepared") throw new Error(JSON.stringify(closing));
    expect(closing.targetId).toBe(f.claim.targetId);
    const posted: unknown[] = [];
    await closing.dispatch(async (request) => {
      posted.push(request.body);
      return f.accepted();
    });
    const { values } = posted[0] as { values: Record<string, unknown>[] };
    expect(values).toHaveLength(1);
    expect(values[0]).toMatchObject({ date_from: f.today, date_to: f.horizon, stop_sell: true });
    expect(values[0]).not.toHaveProperty("rates");
    expect(await f.reconcile()).toMatchObject({ kind: "pending_deliveries_reconciled" });
    expect(
      await prepareNextChannexOfferAriDelivery(pool, f.input, { changedOffers: "close" }),
    ).toEqual({
      kind: "offer_ari_current",
      targetCount: 2,
      skipped: [{ targetId: f.claim.targetId, reason: "offer_closed_fewer_guests" }],
    });
  });
  it("keeps sending a live rate's own guest counts when the room takes more guests (VAY-2694)", async () => {
    const f = await deliveryFixture();
    for (let i = 0; i < 2; i++) {
      await f.send(f.accepted());
      expect(await f.reconcile()).toMatchObject({ kind: "pending_deliveries_reconciled" });
    }
    await setLiveRate(f.claim.targetId, liveOfferChanges["more guests"]);
    const sent = await prepareNextChannexOfferAriDelivery(pool, f.input, {
      changedOffers: "close",
    });
    if (sent.kind !== "prepared") throw new Error(JSON.stringify(sent));
    expect(sent.targetId).toBe(f.claim.targetId);
    const posted: unknown[] = [];
    await sent.dispatch(async (request) => {
      posted.push(request.body);
      return f.accepted();
    });
    // Prices, rules and closed nights for one guest, the only count the rate has; nothing for two.
    expect((posted[0] as { values: Record<string, unknown>[] }).values).toEqual([
      expect.objectContaining({
        date_from: f.today,
        date_to: f.horizon,
        rates: [{ occupancy: 1, rate: "100.00" }],
        stop_sell: true,
      }),
    ]);
    expect(await f.reconcile()).toMatchObject({ kind: "pending_deliveries_reconciled" });
    expect(
      await prepareNextChannexOfferAriDelivery(pool, f.input, { changedOffers: "close" }),
    ).toEqual({
      kind: "offer_ari_current",
      targetCount: 2,
      skipped: [{ targetId: f.claim.targetId, reason: "offer_more_guests_not_sold" }],
    });
  });
  it("skips a target whose binding changed and closes a target whose offer vanished", async () => {
    const f = await deliveryFixture();
    for (let i = 0; i < 2; i++) {
      await f.send(f.accepted());
      expect(await f.reconcile()).toMatchObject({ kind: "pending_deliveries_reconciled" });
    }
    expect(await f.next()).toMatchObject({ kind: "offer_ari_current", skipped: [] });
    // An active target whose offer is not in the publication any more (sealed earlier for an
    // offer "ghost" on the same room and binding): every night of its rate plan is closed; the
    // published targets stay current.
    const binding = (
      await pool.query<{
        connectionId: string;
        generation: string;
        external: string;
        room: string;
      }>(
        `SELECT c.id::text AS "connectionId",c.binding_generation::text AS generation,
           c.external_property_id AS external,m.external_room_type_id AS room
         FROM pms.channel_connections c
         JOIN pms.channel_room_type_mappings m ON m.connection_id=c.id AND m.room_type_id=$2
         WHERE c.property_id=$1 AND c.provider='channex'`,
        [f.scope.propertyId, f.selection.roomTypeId],
      )
    ).rows[0]!;
    const ghost = (
      await pool.query<{ id: string }>(
        "INSERT INTO pms.channex_offer_targets(property_id,connection_id,room_type_id,offer_id) VALUES($1,$2,$3,'ghost') RETURNING id::text AS id",
        [f.scope.propertyId, binding.connectionId, f.selection.roomTypeId],
      )
    ).rows[0]!.id;
    const ghostIntent = (
      await pool.query<{ id: string; version: string }>(
        `INSERT INTO pms.channex_offer_target_intents(target_id,operation_key,proposal)
         VALUES($1,'ghost-create','{"currency":"EUR"}') RETURNING id,version::text AS version`,
        [ghost],
      )
    ).rows[0]!;
    const ghostRate = randomUUID();
    await pool.query(
      `INSERT INTO pms.channex_offer_target_versions
         (target_id,version,intent_id,binding_generation,external_property_id,external_room_type_id,
          external_rate_plan_id,configuration,readback_evidence)
       VALUES($1,$2,$3,$4,$5,$6,$7,'{"currency":"EUR"}','{"verified":true}')`,
      [
        ghost,
        ghostIntent.version,
        ghostIntent.id,
        binding.generation,
        binding.external,
        binding.room,
        ghostRate,
      ],
    );
    await pool.query("UPDATE pms.channex_offer_targets SET active_version=$2 WHERE id=$1", [
      ghost,
      ghostIntent.version,
    ]);
    const closed = await f.send(f.accepted());
    expect(closed.targetId).toBe(ghost);
    expect((closed.posted[0] as { values: unknown[] }).values).toEqual([
      {
        property_id: binding.external,
        rate_plan_id: ghostRate,
        date_from: f.today,
        date_to: f.horizon,
        stop_sell: true,
      },
    ]);
    expect(await f.reconcile()).toMatchObject({ kind: "pending_deliveries_reconciled" });
    expect(await f.next()).toMatchObject({
      kind: "offer_ari_current",
      targetCount: 3,
      skipped: [],
    });
    // A room mapping that moved to another external room makes every target not current.
    await pool.query(
      "UPDATE pms.channel_room_type_mappings SET external_room_type_id=$2 WHERE property_id=$1 AND room_type_id=$3",
      [f.scope.propertyId, randomUUID(), f.selection.roomTypeId],
    );
    const result = await f.next();
    expect(result).toMatchObject({ kind: "offer_ari_current", targetCount: 3 });
    expect(
      (result as { skipped: { reason: string }[] }).skipped.map((item) => item.reason),
    ).toEqual([
      "active_offer_binding_changed",
      "active_offer_binding_changed",
      "active_offer_binding_changed",
    ]);
  });
});
