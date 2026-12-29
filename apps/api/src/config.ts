import { defaultMonthlyBudgetFromEnv, usdToMicroUsd } from "./ai/usage/budgetGate.js";
import { loadAirbnbImportConfig } from "./airbnbImportRuntime.js";
import { loadConciergeConfig } from "./concierge/runtime.js";
import { parseWebhookSigningKey } from "./domains/partnerWebhooks.js";
import {
  CHANNEX_FREE_ROOMS_FIRST_MODES,
  type ChannexFreeRoomsFirstMode,
} from "./domains/channexFreeRoomsFirst.js";
import {
  CHANNEX_OFFER_AUTO_UPDATE_MODES,
  type ChannexOfferAutoUpdateMode,
} from "./domains/channexOfferAutoUpdate.js";
import { CHANNEX_RESERVED_TEST_IDS } from "./domains/channexOwnershipGate.js";
import { loadServerConfig } from "@vayada/backend-config";
import { createHmac } from "node:crypto";
import { z } from "zod";

import {
  loadPlatformMediaServingConfig,
  type PlatformMediaServingConfig,
} from "./platform/mediaServing.js";

export type ApiAuthConfig = {
  databaseUrl: string;
  workosJwksUrl: string;
  workosIssuer: string;
  workosAudience: string;
};

export type ApiAuthSurface = "platform-admin" | "booking-admin" | "pms-web";

export type ApiAuthSessionConfig = {
  workosClientId: string;
  workosApiKey: string;
  workosWebhookSecret?: string;
  authCookieSecret: string;
  oauthStateSecret: string;
  /** VAY-2430: keys the hash of the address a privacy or consent request came from. */
  privacyClientAddressKey: string;
  authLogoutUrl: string;
  authAllowedOrigins: string[];
  authCompatibilityCallbackOrigin: string;
  authSurfaceOrigins: Record<ApiAuthSurface, string>;
  authFirstPartySurfaces: ApiAuthSurface[];
  authCookieSecure: boolean;
  authCookieDomain?: string;
  authBookingAdminLogoutUrl?: string;
  authLegacyBookingJwtSecret?: string;
  authPmsWebLogoutUrl?: string;
  authLegacyPmsJwtSecret?: string;
};

export type PublicHotelProfileSource = "target" | "active_publication";
export type PmsOperationsSource = "disabled" | "target";
export type FinanceSource = "legacy" | "target";
export type FinanceFolioRecipientKmsConfig = {
  currentKeyArn: string;
  allowedKeyArns: string[];
  fingerprintKeyArn: string;
  region: string;
};
export type BookingWebEventSink = "disabled" | "target";
export type ProviderWebhookIntakeMode = "observe_only" | "mutating" | "ack_only_with_receipt";
export type ApiRuntime = "legacy" | "next";

export type ProviderWebhookConfig = {
  stripeSecret?: string;
  stripeConnectSecret?: string;
  xenditSecret?: string;
  channexSecret?: string;
  resendSecret?: string;
  stripeMode: ProviderWebhookIntakeMode;
  stripeConnectMode: ProviderWebhookIntakeMode;
  xenditMode: ProviderWebhookIntakeMode;
  channexMode: ProviderWebhookIntakeMode;
  channexReviewMode?: ProviderWebhookIntakeMode;
};

export type ChannexManagementMode = "observe_only" | "mutating";
export type ChannexManagementConfig = {
  apiBaseUrl?: string;
  apiKey?: string;
  workerDatabaseUrl?: string;
  bookingMutationOwner: "legacy" | "target" | "frozen";
  workerEnabled: boolean;
  stagingRestrictionsPropertyId?: string;
  stagingMealsEnabled?: boolean;
  stagingPublishedOffersEnabled?: boolean;
  stagingInventoryEnabled?: boolean;
  stagingNoShowEnabled?: boolean;
  /** VAY-2108 D3: ongoing offer ARI deliveries after activation (needs the delivery grants). */
  offerAriDeliveryEnabled?: boolean;
  /** VAY-2694 (decision 300): an offer whose meals, guests or currency changed gets its rate closed (or with
   * more guests keeps its own guest counts). `PMS_CHANNEX_CHANGED_OFFER_CLOSE=false`: it's only skipped. */
  changedOfferClose?: boolean;
  /** VAY-2565: hotels whose room availability goes out in batches (up to 100 values per POST).
   * Empty: none (the default); every hotel sends one room-night per POST. */
  availabilityBatchPropertyIds?: readonly string[];
  /** VAY-2108: the per-hotel claimed scope (engineering/channex-per-hotel-ownership.md). */
  scope?: "claimed";
  /** Target properties the claimed scope may own, on top of their active claims. */
  ownedPropertyIds?: readonly string[];
  /**
   * VAY-2654: `list` (the default) owns exactly `ownedPropertyIds`; `claims` also owns every hotel
   * with an active self-serve or handover claim on a connected binding (channexOwnedHotels.ts).
   */
  ownership?: "list" | "claims";
  /**
   * VAY-2656: hotels may connect Booking.com and Airbnb themselves (PMS_CHANNEX_SELF_SERVE=true): the
   * self-serve set-up provisions their Channex room types. Needs the claimed ARI scope with ownership
   * from claims, and the platform's room-type mapping grant (the worker preflight requires it).
   */
  selfServe?: boolean;
  /** VAY-2656: during the pilot only these hotels may start the self-serve set-up (empty: none).
   * Needs PMS_CHANNEX_SELF_SERVE=true; never a listed owned hotel or a reserved test identity. */
  selfServePropertyIds?: readonly string[];
  /** VAY-2652: every hotel owner may start the self-serve set-up (PMS_CHANNEX_SELF_SERVE_ALL_OWNERS=true)
   * instead of the pilot list, except the listed owned hotels, claimed hotels and the reserved test
   * identities (domains/channexSelfServeHotels.ts). Needs PMS_CHANNEX_SELF_SERVE=true and an empty list. */
  selfServeAllOwners?: boolean;
  /** VAY-2679: hotels that connected themselves send in batches instead of one night per POST. On
   * with ownership from claims under the claimed ARI scope; PMS_CHANNEX_SELF_SERVE_BATCH=false goes
   * back to one night per POST. Taken-over hotels are not affected. */
  selfServeBatch?: boolean;
  /** VAY-2684: which hotels' free rooms go to Channex before anything of a new rate
   * (PMS_CHANNEX_FREE_ROOMS_FIRST; domains/channexFreeRoomsFirst.ts). */
  freeRoomsFirst?: ChannexFreeRoomsFirstMode;
  /** VAY-2675: which hotels' live rates get changed meals in place on Channex (PMS_CHANNEX_OFFER_AUTO_UPDATE;
   * domains/channexOfferMealsUpdate.ts). `off` (the default): the rate stays closed until someone updates it. */
  offerAutoUpdate?: ChannexOfferAutoUpdateMode;
  /** VAY-2605: owned hotels whose Booking.com and Airbnb messages come into the PMS Inbox, and of
   * those, the hotels whose staff reply from it. Set (possibly empty) only under the claimed scope;
   * unset outside it, where the messaging mode alone decides. */
  messagePropertyIds?: readonly string[];
  messageReplyPropertyIds?: readonly string[];
  capabilityModes: {
    connection: ChannexManagementMode;
    provisioning: ChannexManagementMode;
    ariSync: ChannexManagementMode;
    bookingSync: ChannexManagementMode;
    markups: ChannexManagementMode;
    messaging: ChannexManagementMode;
    reviews: ChannexManagementMode;
    iframe: ChannexManagementMode;
  };
};

/**
 * VAY-2055: the production connection scope. Only `enable` is durable-mutating;
 * every other durable capability stays observe_only and no staging scope is set.
 */
export function channexConnectionOnlyScope(config: ChannexManagementConfig): boolean {
  const modes = config.capabilityModes;
  return (
    modes.connection === "mutating" &&
    modes.provisioning === "observe_only" &&
    modes.ariSync === "observe_only" &&
    modes.bookingSync === "observe_only" &&
    modes.markups === "observe_only" &&
    modes.messaging === "observe_only" &&
    !config.stagingRestrictionsPropertyId &&
    !config.stagingMealsEnabled &&
    !config.stagingPublishedOffersEnabled &&
    !config.stagingInventoryEnabled &&
    !config.stagingNoShowEnabled &&
    !config.offerAriDeliveryEnabled &&
    !config.availabilityBatchPropertyIds?.length &&
    ["https://app.channex.io", "https://staging.channex.io"].includes(config.apiBaseUrl ?? "")
  );
}

/**
 * VAY-2108: the claimed scope. Booking sync runs on the API login next to the connection scope;
 * ARI and provisioning (D7) run together on the claimed worker scope (0519) for the owned hotels.
 * Markups and messaging stay observe_only.
 */
export function channexClaimedScope(config: ChannexManagementConfig): boolean {
  const modes = config.capabilityModes;
  return (
    config.scope === "claimed" &&
    modes.provisioning === modes.ariSync &&
    modes.markups === "observe_only" &&
    modes.messaging === "observe_only" &&
    !config.stagingRestrictionsPropertyId &&
    ["https://app.channex.io", "https://staging.channex.io"].includes(config.apiBaseUrl ?? "")
  );
}

/** VAY-2108 D7: the claimed scope with ARI and provisioning on (the worker's claimed DB scope). */
export function channexClaimedAriScope(config: ChannexManagementConfig): boolean {
  return (
    channexClaimedScope(config) &&
    config.capabilityModes.ariSync === "mutating" &&
    config.capabilityModes.provisioning === "mutating"
  );
}

export type StripeSubscriptionConfig = {
  secretKey?: string;
  fixedPlanPriceId?: string;
  bookingAdminBaseUrl: string;
};

export type BookingEmailDeliveryConfig = {
  provider: "resend";
  apiKey: string;
  from: string;
};

export function stripeSubscriptionRuntimeEnabled(
  config: Pick<ApiConfig, "financeSource" | "providerWebhooks" | "stripeSubscriptions">,
): boolean {
  return (
    config.financeSource === "target" &&
    Boolean(config.stripeSubscriptions.secretKey) &&
    Boolean(config.providerWebhooks.stripeSecret) &&
    config.providerWebhooks.stripeMode === "mutating"
  );
}

export type ApiConfig = {
  host: string;
  port: number;
  apiRuntime: ApiRuntime;
  backgroundWorkersEnabled: boolean;
  /** VAY-2438: PARTNER_WEBHOOK_SIGNING_KEY. Unset: the booking update sweep and webhook delivery don't
   * run (a disconnect still queues connection.revoked, sent once the key is set). */
  partnerWebhookSigningKey: Buffer | null;
  auth?: ApiAuthConfig;
  authSession?: ApiAuthSessionConfig;
  targetDatabaseUrl?: string;
  publicHotelProfileSource: PublicHotelProfileSource;
  pmsOperationsSource: PmsOperationsSource;
  pmsRoomClosureEnabled: boolean;
  /** Properties whose room type Delete also does the cleanup (VAY-2132); [] is off, "all" every property. */
  pmsRoomTypeDeleteCleanupPropertyIds: readonly string[] | "all";
  pmsInboxSendingEnabled: boolean;
  financeSource: FinanceSource;
  financeExpenseWorker?: { databaseUrl: string; propertyId: string };
  financeExportWorker?: {
    databaseUrl: string;
    propertyId?: string;
    exportId?: string;
    acceptedAfter?: Date;
  };
  financeFolioRecipientKms?: FinanceFolioRecipientKmsConfig;
  financeBankTransferKms?: { currentKeyArn: string; allowedKeyArns: string[]; region: string };
  /** VAY-2442: vayada Payment (guest card payments on Vayada's own Stripe account, paid out to
   * the hotel's bank). Off by default; no real money until Flamur switches it on. */
  vayadaPaymentEnabled: boolean;
  /** VAY-2442: the hotels that get vayada Payment while VAYADA_PAYMENT_ENABLED is on
   * (VAYADA_PAYMENT_PROPERTY_IDS: property UUIDs, or "*" for every hotel). Empty: no hotel. */
  vayadaPaymentPropertyIds: readonly string[] | "all";
  /** VAY-2442: the Stripe account vayada Payment charges guests on, separate from the Connect
   * platform: its test-mode keys (VAYADA_PAYMENT_STRIPE_*), for every hotel not on the live list. */
  vayadaPaymentStripe?: { secretKey: string; publishableKey: string; webhookSecret?: string };
  /** VAY-2442: the same account's live-mode keys (VAYADA_PAYMENT_STRIPE_LIVE_*), real money: new
   * charges of the hotels on vayadaPaymentLivePropertyIds, and every payment made in live mode
   * (VAY-2569). */
  vayadaPaymentStripeLive?: { secretKey: string; publishableKey: string; webhookSecret?: string };
  /** VAY-2442: the hotels whose new vayada Payment charges are real money
   * (VAYADA_PAYMENT_LIVE_PROPERTY_IDS: property UUIDs, or "*" for every hotel except the test
   * hotels below). Their new charges go to the live keys, never to the test ones. A payment already
   * made keeps the keys of the mode it was made in for its reads, cancels and refunds (VAY-2569), so
   * this list can change without stranding older payments; a test hold is never captured once its
   * hotel is live. A hotel that has taken live money takes no test charge again: left off this list,
   * its card checkouts are refused, so keep it here while it sells. To stop its new charges, put it on
   * VAYADA_PAYMENT_STOPPED_PROPERTY_IDS: the owner can still turn card off and fix the payout
   * account (VAY-2570). Taking it off VAYADA_PAYMENT_PROPERTY_IDS also stops the charges but locks
   * the owner out of both. */
  vayadaPaymentLivePropertyIds: readonly string[] | "all";
  /** VAY-2442: Vayada's own test hotels (VAYADA_PAYMENT_TEST_PROPERTY_IDS), which stay on the test
   * keys when the live list is "*". Never on an explicit live list. */
  vayadaPaymentTestPropertyIds: readonly string[];
  /** VAY-2442: hotels that take no new vayada Payment charges even when the charge list is "*"
   * (VAYADA_PAYMENT_STOPPED_PROPERTY_IDS): the per-hotel stop. Refunds, disputes and payouts of
   * money already taken keep working. */
  vayadaPaymentStoppedPropertyIds: readonly string[];
  /** VAY-2442: Vayada's vayada Payment fee, in percent of each card payment, on top of the plan's
   * fee and kept on refunds. Default 6 (Flamur, 2026-10-31). */
  vayadaPaymentFeePercent: number;
  /** VAY-2572: Stripe's "dispute countered fee" in euro cents (VAYADA_PAYMENT_DISPUTE_COUNTERED_FEE_EUR,
   * euros, default 20; 0 turns it off). Stripe charges it on Vayada's EUR account when Vayada answers
   * a dispute and keeps it when Vayada loses, but sends neither the fee nor its amount with the
   * dispute, so the price list's amount is used: a dispute that closes lost after Vayada answered it
   * takes this from the hotel's next payout (in the stay's currency), and gives it back if the loss
   * is later overturned. */
  vayadaPaymentDisputeCounteredFeeMinor: number;
  /** Browser origins allowed on the identity privacy routes. */
  identityPrivacyAllowedOrigins: string[];
  /** Browser origins allowed to post the public contact form (VAY-2286: vayada.com). */
  contactIntakeAllowedOrigins: string[];
  pmsOperationsAllowedOrigins: string[];
  financialsActivationPropertyIds: string[];
  bookingWebEventSink: BookingWebEventSink;
  /** Kill switch for public quote acceptance; each hotel still needs a current publication
   * and a single owning organization. */
  replacementPricingAcceptanceEnabled: boolean;
  /** Card quotes in public acceptance (Stripe). Off until confirmation, webhook and expiry
   * handling for these bookings are live. */
  replacementPricingCardAcceptanceEnabled: boolean;
  /** Request-mode pay-at-property quotes in public acceptance: the hotel confirms each booking.
   * Off until host accept, decline and expiry handle these bookings. */
  replacementPricingRequestAcceptanceEnabled: boolean;
  /** Deposit quotes in public acceptance: a share by card when booking, the rest at the property
   * (VAY-2205). Needs card acceptance too. Off until a deposit booking is checked on the test hotel. */
  replacementPricingDepositAcceptanceEnabled: boolean;
  /** Bank-transfer and PayPal quotes in public acceptance: the guest pays the hotel directly and
   * the hotel confirms receipt. Off until acceptance, payment confirmation, decline and expiry
   * handle these bookings (VAY-2139). */
  replacementPricingManualPaymentAcceptanceEnabled: boolean;
  /** PayPal among those manual methods. Off by default, so turning manual payments on offers only
   * bank transfer (Flamur, 2026-10-31). Needs manual payment acceptance too. */
  replacementPricingPaypalAcceptanceEnabled: boolean;
  /** VAY-2247: mounts GET/POST /api/hotel-setup/properties/:id/first-run for the new setup. Off by default. */
  hotelFirstRunEnabled: boolean;
  bookingHostBase?: string;
  /** VAY-2568: Cloudflare for SaaS (zone vayada.com) for hotels' own booking domains; without it
   * a domain check answers "could not be checked". The token needs SSL and Certificates: Edit. */
  bookingCustomDomainCloudflare?: { apiToken: string; zoneId: string };
  /** VAY-2579: keys each hotel's domain ownership code (the TXT record `_vayada.<domain>`). Without
   * it, no domain is verified. */
  bookingCustomDomainProofSecret?: string;
  /** VAY-2579: hotel domains the load balancer still sends to the OLD booking frontend (platform's
   * legacy_booking_custom_domains, comma-separated; "none" when there are none). Never verified here;
   * without the list, no domain is verified. */
  bookingCustomDomainOldFrontendHosts?: ReadonlySet<string>;
  /** VAY-2589: the browser Maps key (projects/<project>/locations/global/keys/<id>) and the JSON key of
   * the service account that may read and update it. With both, next-api adds hotels' booking domains
   * to the key's website list; without them, nothing is added. */
  googleMapsKeyEditor?: { keyName: string; credentialsJson: string };
  platformMediaServing?: PlatformMediaServingConfig;
  platformMediaCleanupEnabled: boolean;
  platformMediaCleanupIntervalMs: number;
  /** VAY-2272: the one-time purge of retired Marketplace and creator media runs with the cleanup
   * while set, clearing the images.vayada.com distribution for deleted public files. Off by default. */
  platformMediaRetiredPurge?: { cdnDistributionId: string };
  propertySetupDraftRetentionEnabled: boolean;
  propertySetupDraftRetentionIntervalMs: number;
  propertySetupDraftRetentionBatchSize: number;
  /** Deletes booking-page analytics older than 13 months (VAY-2212); on by default. */
  bookingWebEventRetentionEnabled: boolean;
  bookingWebEventRetentionIntervalMs: number;
  bookingWebEventRetentionBatchSize: number;
  pmsInventoryPublicOfferRetryEnabled: boolean;
  pmsInventoryPublicOfferRetryIntervalMs: number;
  /** Kill switch for the hourly calendar auto-open producer (VAY-2066); on by default. */
  pmsCalendarAutoOpenSchedulerEnabled: boolean;
  pmsCalendarAutoOpenSchedulerIntervalMs: number;
  /** Kill switch for the hourly published-pricing freshness check (VAY-2088); on by default. */
  pricingPublicationFreshnessCheckEnabled: boolean;
  /** VAY-2718: every 15 minutes, every live booking page opens and shows a priced room. */
  bookingPageCheckEnabled: boolean;
  /** VAY-2720: every 15 minutes, stuck price syncs, unconfirmed Channex nights and late or failed booking emails. */
  deliveryCheckEnabled: boolean;
  pricingPublicationFreshnessIntervalMs: number;
  /** Recipient of the at-most-daily stale-pricing email; unset sends none (log line only). */
  pricingPublicationFreshnessAlertEmail?: string;
  /** Kill switch for re-publishing prices after a payment change (VAY-2304): right after each
   * payment write, and a sweep a minute after start and then every interval. On by default. */
  pricingPaymentRepublishEnabled: boolean;
  pricingPaymentRepublishIntervalMs: number;
  /** Kill switch for the booking page status' lock-free reads (VAY-2662): "false" brings the locking
   * reads back after a restart. On by default. */
  bookingStatusLockFreeReadsEnabled: boolean;
  /** Kill switch for the Prices page's lock-free reads (VAY-2732): "false" brings the locking
   * reads back after a restart. On by default. */
  pricingLockFreeReadsEnabled: boolean;
  /** VAY-2286: vayada.com contact-form messages are emailed here (Reply-To: the visitor). */
  contactNotificationRecipient?: string;
  /** VAY-2504: the monthly AI budget of every hotel account staff have not set; 0 = no AI. */
  aiDefaultMonthlyBudgetMicroUsd: number;
  /**
   * VAY-2524: AI changes (Ask first): the Yes/No routes, the one executor and its recovery job.
   * Off by default; nothing asks for a change until the assistant and MCP do.
   */
  aiChangesEnabled: boolean;
  /** VAY-2504: one email a month when vayada's total AI spend passes the threshold; unset sends none. */
  aiSpendAlertEmail?: string;
  aiSpendAlertThresholdMicroUsd: number;
  /** VAY-2518: mounts the in-app assistant's API. Off unless AI_ASSISTANT_ENABLED=true. */
  aiAssistantEnabled: boolean;
  /** VAY-2512: the MCP server's sign-in gate. Unset: no MCP path answers. */
  mcp?: McpConfig;
  providerWebhooks: ProviderWebhookConfig;
  airbnbImport?: ReturnType<typeof loadAirbnbImportConfig>;
  /** VAY-2539: Concierge's Instagram connection; unset unless CONCIERGE_ENABLED=true. */
  concierge?: ReturnType<typeof loadConciergeConfig>;
  airbnbAlterations?: { propertyIds: readonly string[] };
  channexManagement: ChannexManagementConfig;
  stripeSubscriptions: StripeSubscriptionConfig;
  bookingEmailDelivery?: BookingEmailDeliveryConfig;
  xenditSecretKey?: string;
};

const REMOVED_LEGACY_PYTHON_INTEGRATION_ENV_KEYS = [
  "BOOKING_PUBLIC_API_URL",
  "PMS_API_URL",
  "PMS_PUBLIC_API_URL",
] as const;

type NextRuntimeSourceRequirement = {
  key: string;
  value: string;
  allowedValues?: readonly string[];
  allowExplicitDisabled?: boolean;
};

function loadPlatformMediaRetiredPurgeConfig(
  env: NodeJS.ProcessEnv,
  input: { platformMediaServing: boolean; targetDatabaseWithAuth: boolean },
): ApiConfig["platformMediaRetiredPurge"] {
  if (!readBooleanEnv(env, "PLATFORM_MEDIA_RETIRED_PURGE_ENABLED")) return undefined;
  const cdnDistributionId = readOptionalEnv(env, "PLATFORM_MEDIA_CDN_DISTRIBUTION_ID");
  // The purge runs in the media runtime, which needs the target database and auth. Tasks
  // without background workers share the service environment and simply skip it.
  if (!cdnDistributionId || !input.platformMediaServing || !input.targetDatabaseWithAuth) {
    throw new Error(
      "PLATFORM_MEDIA_RETIRED_PURGE_ENABLED requires PLATFORM_MEDIA_CDN_DISTRIBUTION_ID, complete PLATFORM_MEDIA_* config, TARGET_DATABASE_URL and complete auth config",
    );
  }
  if (!readBooleanEnv(env, "PLATFORM_MEDIA_CLEANUP_ENABLED", true)) {
    throw new Error(
      "PLATFORM_MEDIA_RETIRED_PURGE_ENABLED runs with the media cleanup; PLATFORM_MEDIA_CLEANUP_ENABLED must stay on",
    );
  }
  return { cdnDistributionId };
}

function readBookingCustomDomainCloudflare(
  env: NodeJS.ProcessEnv,
): ApiConfig["bookingCustomDomainCloudflare"] {
  const apiToken = readOptionalEnv(env, "CLOUDFLARE_API_TOKEN");
  const zoneId = readOptionalEnv(env, "CLOUDFLARE_ZONE_ID");
  return apiToken && zoneId ? { apiToken, zoneId } : undefined;
}

function readGoogleMapsKeyEditor(env: NodeJS.ProcessEnv): ApiConfig["googleMapsKeyEditor"] {
  const keyName = readOptionalEnv(env, "GOOGLE_MAPS_BROWSER_KEY_NAME");
  const credentialsJson = readOptionalEnv(env, "GOOGLE_MAPS_KEY_EDITOR_CREDENTIALS");
  return keyName && credentialsJson ? { keyName, credentialsJson } : undefined;
}

function readBookingCustomDomainOldFrontendHosts(
  env: NodeJS.ProcessEnv,
): ReadonlySet<string> | undefined {
  const value = readOptionalEnv(env, "BOOKING_CUSTOM_DOMAIN_OLD_FRONTEND_HOSTS");
  if (!value) return undefined;
  if (value.toLowerCase() === "none") return new Set();
  return new Set(
    value
      .split(",")
      .map((host) => host.trim().toLowerCase().replace(/\.$/, ""))
      .filter(Boolean),
  );
}

/** At least 32 characters (`openssl rand -hex 32` gives 64): a short one would make codes guessable. */
function readBookingCustomDomainProofSecret(env: NodeJS.ProcessEnv): string | undefined {
  const secret = readOptionalEnv(env, "BOOKING_CUSTOM_DOMAIN_PROOF_SECRET");
  if (secret && secret.length < 32) {
    throw new Error("BOOKING_CUSTOM_DOMAIN_PROOF_SECRET must be at least 32 characters");
  }
  return secret;
}

function readOptionalEnv(env: NodeJS.ProcessEnv, key: string): string | undefined {
  const value = env[key]?.trim();
  return value ? value : undefined;
}

function derivePurposeSecret(secret: string, purpose: string): string {
  return createHmac("sha256", secret).update(purpose).digest("base64url");
}

function normalizePgConnectionString(connectionString: string): string {
  try {
    const url = new URL(connectionString);
    if (!["postgres:", "postgresql:"].includes(url.protocol)) {
      return connectionString;
    }

    if (url.searchParams.get("sslmode") !== "require" || url.searchParams.has("uselibpqcompat")) {
      return connectionString;
    }

    url.searchParams.set("uselibpqcompat", "true");
    return url.toString();
  } catch {
    return connectionString;
  }
}

function readOptionalPgConnectionEnv(env: NodeJS.ProcessEnv, key: string): string | undefined {
  const value = readOptionalEnv(env, key);
  return value ? normalizePgConnectionString(value) : undefined;
}

type PgConnectionIdentity = Readonly<{
  username: string;
  hostname: string;
  port: string;
  database: string;
}>;

function pgConnectionIdentity(
  connectionString: string | undefined,
): PgConnectionIdentity | undefined {
  if (!connectionString) return undefined;
  try {
    const url = new URL(connectionString);
    if (
      ["user", "host", "port", "dbname", "database", "options", "service"].some((key) =>
        url.searchParams.has(key),
      )
    ) {
      return undefined;
    }
    const username = decodeURIComponent(url.username);
    // PostgreSQL URL parsing decodes ordinary escapes while preserving an encoded
    // slash as part of the database name (for example, app%2Ftenant != app/tenant).
    const database = decodeURI(url.pathname.replace(/^\//, ""));
    if (
      !["postgres:", "postgresql:"].includes(url.protocol) ||
      !username ||
      !url.hostname ||
      !database
    ) {
      return undefined;
    }
    return Object.freeze({
      username,
      hostname: url.hostname.toLowerCase(),
      port: url.port || "5432",
      database,
    });
  } catch {
    return undefined;
  }
}

function loadAuthConfig(env: NodeJS.ProcessEnv): ApiAuthConfig | undefined {
  const authKeys = [
    "AUTH_DATABASE_URL",
    "WORKOS_JWKS_URL",
    "WORKOS_ISSUER",
    "WORKOS_AUDIENCE",
  ] as const;
  const values = Object.fromEntries(authKeys.map((key) => [key, readOptionalEnv(env, key)]));
  const configuredKeys = authKeys.filter((key) => values[key]);

  if (configuredKeys.length === 0) {
    return undefined;
  }

  if (configuredKeys.length !== authKeys.length) {
    const missing = authKeys.filter((key) => !values[key]).join(", ");
    throw new Error(`Incomplete auth config; missing ${missing}`);
  }

  return {
    databaseUrl: normalizePgConnectionString(values["AUTH_DATABASE_URL"]!),
    workosJwksUrl: values["WORKOS_JWKS_URL"]!,
    workosIssuer: values["WORKOS_ISSUER"]!,
    workosAudience: values["WORKOS_AUDIENCE"]!,
  };
}

export type McpConfig = {
  /** MCP_RESOURCE_URL, e.g. https://mcp.vayada.com/mcp: the tokens' audience. */
  resource: string;
  /** MCP_AUTHORIZATION_SERVER: the AuthKit domain, e.g. https://<name>.authkit.app. */
  authorizationServer: string;
  /** MCP_PER_IP_LIMIT_PER_MINUTE, default 300. */
  perIpLimitPerMinute: number;
};

function loadMcpConfig(env: NodeJS.ProcessEnv): McpConfig | undefined {
  const resource = readOptionalEnv(env, "MCP_RESOURCE_URL");
  const authorizationServer = readOptionalEnv(env, "MCP_AUTHORIZATION_SERVER");
  if (!resource && !authorizationServer) return undefined;
  if (!resource || !authorizationServer)
    throw new Error("MCP_RESOURCE_URL and MCP_AUTHORIZATION_SERVER must be set together");
  const resourceUrl = parseMcpUrl(resource, "MCP_RESOURCE_URL");
  if (resourceUrl.pathname !== "/mcp" || resourceUrl.search || resourceUrl.hash)
    throw new Error("MCP_RESOURCE_URL must end in /mcp, with no query");
  const serverUrl = parseMcpUrl(authorizationServer, "MCP_AUTHORIZATION_SERVER");
  if (serverUrl.pathname !== "/" || serverUrl.search || serverUrl.hash)
    throw new Error("MCP_AUTHORIZATION_SERVER must be an origin");
  const limit = Number(readOptionalEnv(env, "MCP_PER_IP_LIMIT_PER_MINUTE") ?? "300");
  if (!Number.isSafeInteger(limit) || limit < 1)
    throw new Error("MCP_PER_IP_LIMIT_PER_MINUTE must be a positive whole number");
  return {
    resource: resourceUrl.toString(),
    // The tokens' `iss` is the bare origin, with no trailing slash.
    authorizationServer: serverUrl.origin,
    perIpLimitPerMinute: limit,
  };
}

/** https, or http on this computer for the local staging check. */
function parseMcpUrl(value: string, key: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${key} must be a URL`);
  }
  const local =
    ["localhost", "127.0.0.1"].includes(url.hostname) || url.hostname.endsWith(".localhost");
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local))
    throw new Error(`${key} must use https`);
  return url;
}

function readOptionalCsvEnv(
  env: NodeJS.ProcessEnv,
  key: string,
  defaultValue: string[] = [],
): string[] {
  const value = readOptionalEnv(env, key);
  return value
    ? value
        .split(",")
        .map((entry) => entry.trim())
        .filter(Boolean)
    : defaultValue;
}

function readPropertyIdAllowlistEnv(env: NodeJS.ProcessEnv, key: string): string[] {
  const ids = [...new Set(readOptionalCsvEnv(env, key).map((id) => id.toLowerCase()))];
  if (ids.length > 100 || ids.some((id) => !z.uuid().safeParse(id).success)) {
    throw new Error(`${key} requires up to 100 property UUIDs`);
  }
  return ids;
}

const KMS_KEY_ARN =
  /^arn:(aws(?:-[a-z]+)?):kms:([a-z0-9-]+):(\d{12}):key\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;

/** The bank-transfer and PayPal methods the booking page takes (VAY-2139): none while manual
 * payment acceptance is off, PayPal only with its own switch, and bank transfer only with the
 * bank-details binding (Finance on target with the bank-transfer KMS settings, as server.ts builds
 * it). Launch readiness, the publication gate and the published pages all use this list. */
export function replacementPricingManualPaymentMethods(
  config: Pick<
    ApiConfig,
    | "replacementPricingManualPaymentAcceptanceEnabled"
    | "replacementPricingPaypalAcceptanceEnabled"
    | "financeSource"
    | "financeBankTransferKms"
  >,
): ("bank_transfer" | "paypal")[] {
  if (!config.replacementPricingManualPaymentAcceptanceEnabled) return [];
  return [
    ...(config.financeSource === "target" && config.financeBankTransferKms
      ? (["bank_transfer"] as const)
      : []),
    ...(config.replacementPricingPaypalAcceptanceEnabled ? (["paypal"] as const) : []),
  ];
}

/** VAY-2442: whether a hotel takes new vayada Payment card charges: vayadaPaymentManageableFor
 * (the switch, the hotel on VAYADA_PAYMENT_PROPERTY_IDS or "*", the Stripe keys of its mode) and the
 * hotel not on VAYADA_PAYMENT_STOPPED_PROPERTY_IDS. New card charges ask this; refunds, disputes and
 * payouts of money already taken do not. Card readiness doesn't (no Vayada approval since
 * 2026-11-03): a stopped hotel can't put card on with vayada Payment (VAY-2570), and its checkouts
 * are refused before any money is taken. */
export function vayadaPaymentOpenFor(
  config: Pick<
    ApiConfig,
    | "vayadaPaymentEnabled"
    | "vayadaPaymentPropertyIds"
    | "vayadaPaymentStripe"
    | "vayadaPaymentLivePropertyIds"
    | "vayadaPaymentTestPropertyIds"
    | "vayadaPaymentStoppedPropertyIds"
    | "vayadaPaymentStripeLive"
  >,
): (propertyId: string) => boolean {
  const stopped = config.vayadaPaymentStoppedPropertyIds;
  const manageable = vayadaPaymentManageableFor(config);
  return (propertyId) => manageable(propertyId) && !stopped.includes(propertyId.toLowerCase());
}

/** VAY-2570: whether a hotel may manage its vayada Payment setup (choose it in its payment settings,
 * save those settings, read and replace its payout bank account): vayadaPaymentOpenFor without the
 * stop list. A stopped hotel keeps this, so its owner can still turn card off and fix the bank
 * account its live money is paid out to; its new card charges stay refused (vayadaPaymentOpenFor). */
export function vayadaPaymentManageableFor(
  config: Pick<
    ApiConfig,
    | "vayadaPaymentEnabled"
    | "vayadaPaymentPropertyIds"
    | "vayadaPaymentStripe"
    | "vayadaPaymentLivePropertyIds"
    | "vayadaPaymentTestPropertyIds"
    | "vayadaPaymentStripeLive"
  >,
): (propertyId: string) => boolean {
  const ids = config.vayadaPaymentPropertyIds;
  const live = vayadaPaymentLiveFor(config);
  return (propertyId) =>
    config.vayadaPaymentEnabled &&
    (ids === "all" || ids.includes(propertyId.toLowerCase())) &&
    // A live hotel never falls back to the test keys, nor a test hotel to the live ones. Real money
    // also needs the live webhook: without it disputes and dashboard refunds never reach the
    // hotel's balance, and Vayada would pay out money it no longer has.
    (live(propertyId)
      ? config.vayadaPaymentStripeLive?.webhookSecret !== undefined
      : config.vayadaPaymentStripe !== undefined);
}

/** VAY-2442: whether a hotel's new vayada Payment charges are real money (Stripe live mode): they
 * go to the live keys. Stored payments keep the mode they were made in (VAY-2569); only one with
 * no recorded mode follows this. With the live list "*", every hotel is live except
 * Vayada's own test hotels (VAYADA_PAYMENT_TEST_PROPERTY_IDS), so new hotels take real money too. */
export function vayadaPaymentLiveFor(
  config: Pick<ApiConfig, "vayadaPaymentLivePropertyIds" | "vayadaPaymentTestPropertyIds">,
): (propertyId: string) => boolean {
  const ids = config.vayadaPaymentLivePropertyIds;
  const test = config.vayadaPaymentTestPropertyIds;
  return ids === "all"
    ? (propertyId) => !test.includes(propertyId.toLowerCase())
    : (propertyId) => ids.includes(propertyId.toLowerCase());
}

/** VAY-2442: the vayada Payment hotel lists, with the rules that keep test money and real money
 * apart: a test hotel is never on an explicit live list; with the live keys set the charge list
 * "*" needs the live list "*" (or a real hotel missing from the live list would take test-mode
 * charges: a confirmed booking for no money); and with the test keys set the live list "*" needs
 * the test hotels named (or a lost test list would make Vayada's own test hotels take live
 * charges; their stored test payments keep the test keys either way, VAY-2569). */
function loadVayadaPaymentLists(
  env: NodeJS.ProcessEnv,
  liveKeysSet: boolean,
  testKeysSet: boolean,
) {
  const all = (key: string) => readOptionalEnv(env, key) === "*";
  const lists = {
    vayadaPaymentPropertyIds: all("VAYADA_PAYMENT_PROPERTY_IDS")
      ? ("all" as const)
      : readPropertyIdAllowlistEnv(env, "VAYADA_PAYMENT_PROPERTY_IDS"),
    vayadaPaymentLivePropertyIds: all("VAYADA_PAYMENT_LIVE_PROPERTY_IDS")
      ? ("all" as const)
      : readPropertyIdAllowlistEnv(env, "VAYADA_PAYMENT_LIVE_PROPERTY_IDS"),
    vayadaPaymentTestPropertyIds: readPropertyIdAllowlistEnv(
      env,
      "VAYADA_PAYMENT_TEST_PROPERTY_IDS",
    ),
    vayadaPaymentStoppedPropertyIds: readPropertyIdAllowlistEnv(
      env,
      "VAYADA_PAYMENT_STOPPED_PROPERTY_IDS",
    ),
  };
  const live = lists.vayadaPaymentLivePropertyIds;
  if (live !== "all" && lists.vayadaPaymentTestPropertyIds.some((id) => live.includes(id)))
    throw new Error(
      "VAYADA_PAYMENT_TEST_PROPERTY_IDS and VAYADA_PAYMENT_LIVE_PROPERTY_IDS must not share a hotel",
    );
  if (liveKeysSet && lists.vayadaPaymentPropertyIds === "all" && live !== "all")
    throw new Error(
      'VAYADA_PAYMENT_PROPERTY_IDS="*" with live keys needs VAYADA_PAYMENT_LIVE_PROPERTY_IDS="*"',
    );
  if (testKeysSet && live === "all" && lists.vayadaPaymentTestPropertyIds.length === 0)
    throw new Error(
      'VAYADA_PAYMENT_LIVE_PROPERTY_IDS="*" with test keys needs VAYADA_PAYMENT_TEST_PROPERTY_IDS',
    );
  return lists;
}

function loadVayadaPaymentStripe(
  env: NodeJS.ProcessEnv,
  mode: "test" | "live",
): ApiConfig["vayadaPaymentStripe"] {
  const prefix = mode === "live" ? "VAYADA_PAYMENT_STRIPE_LIVE_" : "VAYADA_PAYMENT_STRIPE_";
  const secretKey = readOptionalEnv(env, `${prefix}SECRET_KEY`);
  const publishableKey = readOptionalEnv(env, `${prefix}PUBLISHABLE_KEY`);
  const webhookSecret = readOptionalEnv(env, `${prefix}WEBHOOK_SECRET`);
  if (!secretKey && !publishableKey && !webhookSecret) return undefined;
  if (webhookSecret !== undefined && !/^whsec_[A-Za-z0-9]+$/.test(webhookSecret))
    throw new Error(`${prefix}WEBHOOK_SECRET must be a Stripe webhook signing secret`);
  // Each set holds keys of its own mode only, so test money and real money never mix.
  if (
    !secretKey ||
    !publishableKey ||
    !new RegExp(`^(sk|rk)_${mode}_[A-Za-z0-9]+$`).test(secretKey) ||
    !new RegExp(`^pk_${mode}_[A-Za-z0-9]+$`).test(publishableKey)
  )
    throw new Error(
      `${prefix}SECRET_KEY and ${prefix}PUBLISHABLE_KEY must both be Stripe ${mode}-mode keys`,
    );
  return { secretKey, publishableKey, ...(webhookSecret ? { webhookSecret } : {}) };
}

function readVayadaPaymentDisputeCounteredFeeMinor(env: NodeJS.ProcessEnv): number {
  const value = readOptionalEnv(env, "VAYADA_PAYMENT_DISPUTE_COUNTERED_FEE_EUR");
  if (value === undefined) return 2000;
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(value) || Number(value) > 100)
    throw new Error(
      "VAYADA_PAYMENT_DISPUTE_COUNTERED_FEE_EUR must be an amount in euros from 0 to 100",
    );
  return Math.round(Number(value) * 100);
}

function readVayadaPaymentFeePercent(env: NodeJS.ProcessEnv): number {
  const value = readOptionalEnv(env, "VAYADA_PAYMENT_FEE_PERCENT");
  if (value === undefined) return 6;
  const percent = Number(value);
  if (!/^\d+(\.\d{1,2})?$/.test(value) || percent > 50)
    throw new Error("VAYADA_PAYMENT_FEE_PERCENT must be a percentage from 0 to 50");
  return percent;
}

function loadBankTransferKms(env: NodeJS.ProcessEnv): ApiConfig["financeBankTransferKms"] {
  const currentKeyArn = readOptionalEnv(env, "FINANCE_BANK_TRANSFER_KMS_CURRENT_KEY_ARN");
  const allowed = readOptionalEnv(env, "FINANCE_BANK_TRANSFER_KMS_ALLOWED_KEY_ARNS");
  if (!currentKeyArn && !allowed) return undefined;
  const allowedKeyArns = allowed?.split(",") ?? [];
  const keys = [currentKeyArn, ...allowedKeyArns].map((key) =>
    key ? KMS_KEY_ARN.exec(key) : null,
  );
  if (
    !currentKeyArn ||
    !allowedKeyArns.includes(currentKeyArn) ||
    keys.some((key) => !key) ||
    keys.some((key) => key!.slice(1, 4).join() !== keys[0]!.slice(1, 4).join())
  ) {
    throw new Error("Bank transfer KMS configuration is invalid");
  }
  return { currentKeyArn, allowedKeyArns, region: keys[0]![2]! };
}

function loadFinanceFolioRecipientKmsConfig(
  env: NodeJS.ProcessEnv,
  required: boolean,
): FinanceFolioRecipientKmsConfig | undefined {
  const keys = [
    "FINANCE_FOLIO_RECIPIENT_KMS_CURRENT_KEY_ARN",
    "FINANCE_FOLIO_RECIPIENT_KMS_ALLOWED_KEY_ARNS",
    "FINANCE_FOLIO_RECIPIENT_KMS_FINGERPRINT_KEY_ARN",
  ] as const;
  const values = Object.fromEntries(keys.map((key) => [key, readOptionalEnv(env, key)]));
  const configured = keys.filter((key) => values[key]);
  if (!configured.length) {
    if (required)
      throw new Error(`Finance folio recipient KMS config is required; missing ${keys.join(", ")}`);
    return undefined;
  }
  if (configured.length !== keys.length) {
    const missing = keys.filter((key) => !values[key]).join(", ");
    throw new Error(`Incomplete Finance folio recipient KMS config; missing ${missing}`);
  }

  const currentKeyArn = values[keys[0]]!;
  const allowedKeyArns = values[keys[1]]!.split(",");
  const fingerprintKeyArn = values[keys[2]]!;
  const parsed = [currentKeyArn, ...allowedKeyArns, fingerprintKeyArn].map((value) =>
    KMS_KEY_ARN.exec(value),
  );
  if (
    allowedKeyArns.length === 0 ||
    allowedKeyArns.some((value) => !value || value !== value.trim()) ||
    new Set(allowedKeyArns).size !== allowedKeyArns.length ||
    !allowedKeyArns.includes(currentKeyArn) ||
    allowedKeyArns.includes(fingerprintKeyArn) ||
    currentKeyArn === fingerprintKeyArn ||
    parsed.some((value) => !value)
  )
    throw new Error("Finance folio recipient KMS key ARNs are invalid");
  const [partition, region, account] = parsed[0]!.slice(1, 4);
  if (
    parsed.some((value) => value![1] !== partition || value![2] !== region || value![3] !== account)
  )
    throw new Error(
      "Finance folio recipient KMS key ARNs must share a partition, region, and account",
    );
  return { currentKeyArn, allowedKeyArns, fingerprintKeyArn, region: region! };
}

const AUTH_SURFACE_ORIGIN_KEYS = {
  "platform-admin": "AUTH_PLATFORM_ADMIN_ORIGIN",
  "booking-admin": "AUTH_BOOKING_ADMIN_ORIGIN",
  "pms-web": "AUTH_PMS_WEB_ORIGIN",
} as const satisfies Record<ApiAuthSurface, string>;

const AUTH_SURFACES = Object.keys(AUTH_SURFACE_ORIGIN_KEYS) as ApiAuthSurface[];

function normalizeAuthOrigin(value: string, key: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${key} must be an absolute HTTP(S) origin`);
  }
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  ) {
    throw new Error(`${key} must be an absolute HTTP(S) origin`);
  }
  return url.origin;
}

function readAuthSurfaceList(env: NodeJS.ProcessEnv): ApiAuthSurface[] {
  const surfaces = readOptionalCsvEnv(env, "AUTH_FIRST_PARTY_SURFACES");
  const unsupported = surfaces.filter(
    (surface): surface is string => !AUTH_SURFACES.includes(surface as ApiAuthSurface),
  );
  if (unsupported.length > 0) {
    throw new Error(
      `AUTH_FIRST_PARTY_SURFACES contains unsupported surfaces: ${unsupported.join(", ")}`,
    );
  }
  return [...new Set(surfaces)] as ApiAuthSurface[];
}

function readBooleanEnv(env: NodeJS.ProcessEnv, key: string, defaultValue = false): boolean {
  const value = readOptionalEnv(env, key);
  if (value === undefined) return defaultValue;
  if (/^(1|true|yes)$/i.test(value)) return true;
  if (/^(0|false|no)$/i.test(value)) return false;
  throw new Error(`${key} must be true or false`);
}

function readPositiveIntegerEnv(env: NodeJS.ProcessEnv, key: string, defaultValue: number): number {
  const value = readOptionalEnv(env, key);
  if (value === undefined) return defaultValue;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new Error(`${key} must be a positive integer`);
  }
  return parsed;
}

function readTimerIntervalEnv(env: NodeJS.ProcessEnv, key: string, defaultValue: number): number {
  const value = readPositiveIntegerEnv(env, key, defaultValue);
  if (value > 2_147_483_647) {
    throw new Error(`${key} must not exceed 2147483647`);
  }
  return value;
}

// Each run scans every enabled property, so it never repeats more often than once a minute.
function readCalendarAutoOpenSchedulerIntervalEnv(env: NodeJS.ProcessEnv): number {
  const key = "PMS_CALENDAR_AUTO_OPEN_SCHEDULER_INTERVAL_MS";
  const value = readTimerIntervalEnv(env, key, 60 * 60 * 1000);
  if (value < 60_000) throw new Error(`${key} must be at least 60000`);
  return value;
}

// One recipient; the email goes through the booking email provider and sender.
function readSingleRecipientEnv(
  env: NodeJS.ProcessEnv,
  key:
    | "PRICING_PUBLICATION_FRESHNESS_ALERT_EMAIL"
    | "CONTACT_NOTIFICATION_RECIPIENT"
    | "AI_SPEND_ALERT_EMAIL",
  emailConfigured: boolean,
): string | undefined {
  const value = readOptionalEnv(env, key);
  if (!value) return undefined;
  if (!/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(value)) {
    throw new Error(`${key} must be one email address`);
  }
  if (!emailConfigured) throw new Error(`${key} requires RESEND_API_KEY and BOOKING_EMAIL_FROM`);
  return value;
}

// Flamur, 2026-11-20: an email when vayada's AI spend passes $100 in a month.
function readAiSpendAlertThreshold(env: NodeJS.ProcessEnv): number {
  const value = readOptionalEnv(env, "AI_SPEND_ALERT_USD") ?? "100";
  const microUsd = usdToMicroUsd(value);
  if (microUsd === null || microUsd === 0)
    throw new Error("AI_SPEND_ALERT_USD must be dollars above 0, e.g. 100");
  return microUsd;
}

// Each run briefly locks every published property in turn, so it never repeats within ten minutes.
function readPricingPublicationFreshnessIntervalEnv(env: NodeJS.ProcessEnv): number {
  const key = "PRICING_PUBLICATION_FRESHNESS_INTERVAL_MS";
  const value = readTimerIntervalEnv(env, key, 60 * 60 * 1000);
  if (value < 600_000) throw new Error(`${key} must be at least 600000`);
  return value;
}

// Every five minutes by default, never more than once a minute: each run locks every published
// property in turn, briefly.
function readPricingPaymentRepublishIntervalEnv(env: NodeJS.ProcessEnv): number {
  const key = "PRICING_PAYMENT_REPUBLISH_INTERVAL_MS";
  const value = readTimerIntervalEnv(env, key, 5 * 60 * 1000);
  if (value < 60_000) throw new Error(`${key} must be at least 60000`);
  return value;
}

function readSourceEnv<T extends string>(
  env: NodeJS.ProcessEnv,
  key: string,
  allowed: readonly T[],
  defaultValue: T,
): T {
  const value = readOptionalEnv(env, key) ?? defaultValue;
  if ((allowed as readonly string[]).includes(value)) return value as T;
  throw new Error(`${key} must be one of: ${allowed.join(", ")}`);
}

function loadAuthSessionConfig(env: NodeJS.ProcessEnv): ApiAuthSessionConfig | undefined {
  const authSessionKeys = [
    "WORKOS_CLIENT_ID",
    "WORKOS_API_KEY",
    "AUTH_COOKIE_SECRET",
    "AUTH_LOGOUT_URL",
    "AUTH_ALLOWED_ORIGINS",
    "AUTH_COMPATIBILITY_CALLBACK_ORIGIN",
    ...Object.values(AUTH_SURFACE_ORIGIN_KEYS),
  ] as const;
  const values = Object.fromEntries(authSessionKeys.map((key) => [key, readOptionalEnv(env, key)]));
  const configuredKeys = authSessionKeys.filter((key) => values[key]);

  if (configuredKeys.length === 0) {
    return undefined;
  }

  if (configuredKeys.length !== authSessionKeys.length) {
    const missing = authSessionKeys.filter((key) => !values[key]).join(", ");
    throw new Error(`Incomplete auth session config; missing ${missing}`);
  }

  const authAllowedOrigins = readOptionalCsvEnv(env, "AUTH_ALLOWED_ORIGINS").map((origin) =>
    normalizeAuthOrigin(origin, "AUTH_ALLOWED_ORIGINS"),
  );
  const authCompatibilityCallbackOrigin = normalizeAuthOrigin(
    values["AUTH_COMPATIBILITY_CALLBACK_ORIGIN"]!,
    "AUTH_COMPATIBILITY_CALLBACK_ORIGIN",
  );
  const authSurfaceOrigins = Object.fromEntries(
    AUTH_SURFACES.map((surface) => {
      const key = AUTH_SURFACE_ORIGIN_KEYS[surface];
      return [surface, normalizeAuthOrigin(values[key]!, key)];
    }),
  ) as Record<ApiAuthSurface, string>;
  const callbackOrigins = [authCompatibilityCallbackOrigin, ...Object.values(authSurfaceOrigins)];
  const untrustedCallbackOrigins = callbackOrigins.filter(
    (origin) => !authAllowedOrigins.includes(origin),
  );
  if (untrustedCallbackOrigins.length > 0) {
    throw new Error(
      `Auth callback origins must be included in AUTH_ALLOWED_ORIGINS: ${[
        ...new Set(untrustedCallbackOrigins),
      ].join(", ")}`,
    );
  }
  const authFirstPartySurfaces = readAuthSurfaceList(env);
  const authCookieSecure = readOptionalEnv(env, "AUTH_COOKIE_SECURE") !== "false";
  const insecureHttpsSurfaces = authFirstPartySurfaces.filter(
    (surface) => authSurfaceOrigins[surface].startsWith("https://") && !authCookieSecure,
  );
  if (insecureHttpsSurfaces.length > 0) {
    throw new Error(
      `AUTH_COOKIE_SECURE must be true for HTTPS first-party surfaces: ${insecureHttpsSurfaces.join(", ")}`,
    );
  }

  return {
    workosClientId: values["WORKOS_CLIENT_ID"]!,
    workosApiKey: values["WORKOS_API_KEY"]!,
    workosWebhookSecret: readOptionalEnv(env, "WORKOS_WEBHOOK_SECRET"),
    authCookieSecret: values["AUTH_COOKIE_SECRET"]!,
    oauthStateSecret:
      readOptionalEnv(env, "AUTH_OAUTH_STATE_SECRET") ??
      derivePurposeSecret(values["AUTH_COOKIE_SECRET"]!, "vayada.auth.oauth-state.v1"),
    privacyClientAddressKey: derivePurposeSecret(
      values["AUTH_COOKIE_SECRET"]!,
      "vayada.identity.privacy-client-address.v1",
    ),
    authLogoutUrl: values["AUTH_LOGOUT_URL"]!,
    authAllowedOrigins,
    authCompatibilityCallbackOrigin,
    authSurfaceOrigins,
    authFirstPartySurfaces,
    authCookieSecure,
    authCookieDomain: readOptionalEnv(env, "AUTH_COOKIE_DOMAIN"),
    authBookingAdminLogoutUrl: readOptionalEnv(env, "AUTH_BOOKING_ADMIN_LOGOUT_URL"),
    authLegacyBookingJwtSecret: readOptionalEnv(env, "AUTH_LEGACY_BOOKING_JWT_SECRET"),
    authPmsWebLogoutUrl: readOptionalEnv(env, "AUTH_PMS_WEB_LOGOUT_URL"),
    authLegacyPmsJwtSecret: readOptionalEnv(env, "AUTH_LEGACY_PMS_JWT_SECRET"),
  };
}

function loadProviderWebhookConfig(env: NodeJS.ProcessEnv): ProviderWebhookConfig {
  return {
    stripeSecret: readOptionalEnv(env, "STRIPE_WEBHOOK_SECRET"),
    stripeConnectSecret: readOptionalEnv(env, "STRIPE_CONNECT_WEBHOOK_SECRET"),
    xenditSecret: readOptionalEnv(env, "XENDIT_WEBHOOK_SECRET"),
    channexSecret: readOptionalEnv(env, "CHANNEX_WEBHOOK_SECRET"),
    resendSecret: readOptionalEnv(env, "RESEND_WEBHOOK_SECRET"),
    stripeMode: readSourceEnv(
      env,
      "STRIPE_WEBHOOK_INTAKE_MODE",
      ["observe_only", "mutating", "ack_only_with_receipt"],
      "observe_only",
    ),
    stripeConnectMode: readSourceEnv(
      env,
      "STRIPE_CONNECT_WEBHOOK_INTAKE_MODE",
      ["observe_only", "mutating", "ack_only_with_receipt"],
      "observe_only",
    ),
    xenditMode: readSourceEnv(
      env,
      "XENDIT_WEBHOOK_INTAKE_MODE",
      ["observe_only", "mutating", "ack_only_with_receipt"],
      "observe_only",
    ),
    channexReviewMode: readOptionalEnv(env, "CHANNEX_REVIEW_WEBHOOK_INTAKE_MODE")
      ? readSourceEnv(
          env,
          "CHANNEX_REVIEW_WEBHOOK_INTAKE_MODE",
          ["observe_only", "mutating", "ack_only_with_receipt"] as const,
          "observe_only",
        )
      : undefined,
    channexMode: readSourceEnv(
      env,
      "CHANNEX_WEBHOOK_INTAKE_MODE",
      ["observe_only", "mutating", "ack_only_with_receipt"],
      "observe_only",
    ),
  };
}

function loadChannexManagementConfig(env: NodeJS.ProcessEnv): ChannexManagementConfig {
  const mode = (key: string) =>
    readSourceEnv(env, key, ["observe_only", "mutating"] as const, "observe_only");
  const capabilityModes = {
    connection: mode("PMS_CHANNEX_CONNECTION_MODE"),
    provisioning: mode("PMS_CHANNEX_PROVISIONING_MODE"),
    ariSync: mode("PMS_CHANNEX_ARI_SYNC_MODE"),
    bookingSync: mode("PMS_CHANNEX_BOOKING_SYNC_MODE"),
    markups: mode("PMS_CHANNEX_MARKUPS_MODE"),
    messaging: mode("PMS_CHANNEX_MESSAGING_MODE"),
    reviews: mode("PMS_CHANNEX_REVIEWS_MODE"),
    iframe: mode("PMS_CHANNEX_IFRAME_MODE"),
  };
  const apiBaseUrl = readOptionalEnv(env, "CHANNEX_API_BASE_URL");
  const apiKey = readOptionalEnv(env, "CHANNEX_API_KEY");
  const stagingRestrictionsPropertyId = readOptionalEnv(
    env,
    "PMS_CHANNEX_STAGING_RESTRICTIONS_PROPERTY_ID",
  );
  const stagingNoShowEnabled = readBooleanEnv(env, "PMS_CHANNEX_STAGING_NO_SHOW_ENABLED", false);
  if (stagingNoShowEnabled && !stagingRestrictionsPropertyId) {
    throw new Error("Scoped Channex no-show reporting requires a staging property");
  }
  const stagingInventoryEnabled = readBooleanEnv(
    env,
    "PMS_CHANNEX_STAGING_INVENTORY_ENABLED",
    false,
  );
  if (stagingInventoryEnabled && !stagingRestrictionsPropertyId) {
    throw new Error("Scoped Channex inventory requires a staging property");
  }
  const stagingMealsEnabled = readBooleanEnv(env, "PMS_CHANNEX_STAGING_MEALS_ENABLED", false);
  if (
    stagingMealsEnabled &&
    (!stagingRestrictionsPropertyId || capabilityModes.provisioning !== "mutating")
  ) {
    throw new Error("Scoped Channex meals require a staging property and mutating provisioning");
  }
  const stagingPublishedOffersEnabled = readBooleanEnv(
    env,
    "PMS_CHANNEX_STAGING_PUBLISHED_OFFERS_ENABLED",
    false,
  );
  if (
    stagingPublishedOffersEnabled &&
    (!stagingRestrictionsPropertyId ||
      capabilityModes.provisioning !== "mutating" ||
      !stagingInventoryEnabled)
  ) {
    throw new Error(
      "Scoped Channex published offers require a staging property, inventory, and mutating provisioning",
    );
  }
  if (
    stagingRestrictionsPropertyId &&
    (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      stagingRestrictionsPropertyId,
    ) ||
      apiBaseUrl !== "https://staging.channex.io" ||
      readBooleanEnv(env, "API_BACKGROUND_WORKERS_ENABLED", true) ||
      capabilityModes.ariSync !== "mutating" ||
      Object.entries(capabilityModes).some(
        ([name, mode]) =>
          name !== "ariSync" &&
          !((stagingMealsEnabled || stagingPublishedOffersEnabled) && name === "provisioning") &&
          mode === "mutating",
      ))
  ) {
    throw new Error(
      "Scoped Channex restrictions require a property UUID, staging URL, disabled background workers, and only ARI mutations",
    );
  }
  // VAY-2108 D3: ongoing offer ARI delivery is its own switch, off by default. It only has an
  // effect inside a mutating full ARI sync, and the worker boundary then requires the delivery
  // table grants (the platform's delivery grant mode).
  const offerAriDeliveryEnabled = readBooleanEnv(
    env,
    "PMS_CHANNEX_OFFER_ARI_DELIVERY_ENABLED",
    false,
  );
  if (offerAriDeliveryEnabled && capabilityModes.ariSync !== "mutating") {
    throw new Error("PMS_CHANNEX_OFFER_ARI_DELIVERY_ENABLED requires a mutating ARI sync");
  }
  // VAY-2694: on unless it says false; the way back to skipping a changed offer without a release.
  const changedOfferClose = readBooleanEnv(env, "PMS_CHANNEX_CHANGED_OFFER_CLOSE", true);
  const scope = readOptionalEnv(env, "PMS_CHANNEX_SCOPE");
  if (scope !== undefined && scope !== "claimed")
    throw new Error("PMS_CHANNEX_SCOPE must be claimed when set");
  // Unset and empty differ: claimed needs the list, and an empty list owns no hotel.
  const ownedRaw = env["PMS_CHANNEX_OWNED_PROPERTY_IDS"];
  if ((scope === "claimed") !== (ownedRaw !== undefined))
    throw new Error(
      "PMS_CHANNEX_OWNED_PROPERTY_IDS is required with, and only with, PMS_CHANNEX_SCOPE=claimed",
    );
  const ownedPropertyIds = ownedRaw ? ownedRaw.split(",") : [];
  // VAY-2654: claims add the self-serve and handover hotels to the list, read from the database.
  const ownership = readOptionalEnv(env, "PMS_CHANNEX_OWNERSHIP") ?? "list";
  if (ownership !== "list" && ownership !== "claims")
    throw new Error("PMS_CHANNEX_OWNERSHIP must be list or claims");
  if (ownership === "claims" && scope !== "claimed")
    throw new Error("PMS_CHANNEX_OWNERSHIP=claims requires PMS_CHANNEX_SCOPE=claimed");
  if (
    ownedPropertyIds.some(
      (id) => !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id),
    ) ||
    new Set(ownedPropertyIds).size !== ownedPropertyIds.length
  )
    throw new Error(
      "PMS_CHANNEX_OWNED_PROPERTY_IDS must be distinct lowercase UUIDs, comma-separated",
    );
  if (
    apiBaseUrl !== "https://staging.channex.io" &&
    ownedPropertyIds.some((id) => CHANNEX_RESERVED_TEST_IDS.includes(id))
  )
    throw new Error("PMS_CHANNEX_OWNED_PROPERTY_IDS names a reserved staging/test property");
  // D7: ARI and provisioning come on together, on top of booking sync, for the owned hotels.
  const claimedAri =
    scope === "claimed" &&
    capabilityModes.ariSync === "mutating" &&
    capabilityModes.provisioning === "mutating";
  // VAY-2656: self-serve set-up runs only on the claimed ARI scope with ownership from claims.
  const selfServe = readBooleanEnv(env, "PMS_CHANNEX_SELF_SERVE", false);
  if (selfServe && !(claimedAri && ownership === "claims"))
    throw new Error(
      "PMS_CHANNEX_SELF_SERVE requires PMS_CHANNEX_SCOPE=claimed with mutating ARI and provisioning, and PMS_CHANNEX_OWNERSHIP=claims",
    );
  // The set-up's enable only runs where the connection capability is mutating (the worker claims it).
  if (selfServe && capabilityModes.connection !== "mutating")
    throw new Error("PMS_CHANNEX_SELF_SERVE requires PMS_CHANNEX_CONNECTION_MODE=mutating");
  const selfServePropertyIds = readPropertyIdAllowlistEnv(
    env,
    "PMS_CHANNEX_SELF_SERVE_PROPERTY_IDS",
  );
  // VAY-2679: the way back to one night per POST without a release; on unless it says false. It
  // follows ownership from claims, not PMS_CHANNEX_SELF_SERVE: with that off no new hotel starts, but
  // the connected ones stay owned and keep syncing (their stop-sell must not wait behind single nights).
  const selfServeBatch =
    readBooleanEnv(env, "PMS_CHANNEX_SELF_SERVE_BATCH", true) &&
    claimedAri &&
    ownership === "claims";
  const freeRoomsFirst = (readOptionalEnv(env, "PMS_CHANNEX_FREE_ROOMS_FIRST") ??
    "self_serve") as ChannexFreeRoomsFirstMode;
  if (!CHANNEX_FREE_ROOMS_FIRST_MODES.includes(freeRoomsFirst))
    throw new Error("PMS_CHANNEX_FREE_ROOMS_FIRST must be self_serve, all or off");
  // VAY-2675: off until switched on; for the taken-over hotels only after a check (decision 2026-12-14).
  const offerAutoUpdate = (readOptionalEnv(env, "PMS_CHANNEX_OFFER_AUTO_UPDATE") ??
    "off") as ChannexOfferAutoUpdateMode;
  if (!CHANNEX_OFFER_AUTO_UPDATE_MODES.includes(offerAutoUpdate))
    throw new Error("PMS_CHANNEX_OFFER_AUTO_UPDATE must be off, self_serve or all");
  if (selfServePropertyIds.length && !selfServe)
    throw new Error("PMS_CHANNEX_SELF_SERVE_PROPERTY_IDS requires PMS_CHANNEX_SELF_SERVE=true");
  const selfServeAllOwners = readBooleanEnv(env, "PMS_CHANNEX_SELF_SERVE_ALL_OWNERS", false);
  if (selfServeAllOwners && !selfServe)
    throw new Error("PMS_CHANNEX_SELF_SERVE_ALL_OWNERS requires PMS_CHANNEX_SELF_SERVE=true");
  if (selfServeAllOwners && selfServePropertyIds.length)
    throw new Error(
      "PMS_CHANNEX_SELF_SERVE_ALL_OWNERS and PMS_CHANNEX_SELF_SERVE_PROPERTY_IDS can't both be set",
    );
  if (
    selfServePropertyIds.some(
      (id) =>
        ownedPropertyIds.includes(id) ||
        (apiBaseUrl !== "https://staging.channex.io" && CHANNEX_RESERVED_TEST_IDS.includes(id)),
    )
  )
    throw new Error(
      "PMS_CHANNEX_SELF_SERVE_PROPERTY_IDS must not name a listed owned hotel or a reserved staging/test property",
    );
  if (
    scope === "claimed" &&
    (stagingRestrictionsPropertyId ||
      stagingNoShowEnabled ||
      stagingInventoryEnabled ||
      stagingMealsEnabled ||
      stagingPublishedOffersEnabled ||
      !["https://app.channex.io", "https://staging.channex.io"].includes(apiBaseUrl ?? "") ||
      (["markups", "messaging", "iframe"] as const).some(
        (capability) => capabilityModes[capability] === "mutating",
      ) ||
      (capabilityModes.ariSync === "mutating") !== (capabilityModes.provisioning === "mutating") ||
      (claimedAri && capabilityModes.bookingSync !== "mutating"))
  )
    throw new Error(
      "The claimed Channex scope allows only connection, booking sync and reviews on Channex, plus ARI together with provisioning on top of booking sync, without staging scopes",
    );
  if (offerAriDeliveryEnabled && scope === "claimed" && !claimedAri)
    throw new Error("PMS_CHANNEX_OFFER_ARI_DELIVERY_ENABLED needs the claimed ARI scope");
  // Delivery only runs after activation, which needs the published-offer bundle; without it the
  // switch would be inert while the worker boundary demanded the delivery grants.
  if (offerAriDeliveryEnabled && !stagingInventoryEnabled && !claimedAri) {
    throw new Error(
      "PMS_CHANNEX_OFFER_ARI_DELIVERY_ENABLED requires the published-offer activation bundle",
    );
  }
  // VAY-2565 (decision 210): batched availability, per hotel, off by default (Aether first, then
  // Tiga). It only has an effect inside a mutating full ARI sync, and the worker boundary then
  // requires the batch table grants and row security (0561 plus the platform's grant).
  const batchRaw = readOptionalEnv(env, "PMS_CHANNEX_AVAILABILITY_BATCH_PROPERTY_IDS");
  const availabilityBatchPropertyIds = batchRaw ? batchRaw.split(",") : [];
  if (
    availabilityBatchPropertyIds.some(
      (id) => !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id),
    ) ||
    new Set(availabilityBatchPropertyIds).size !== availabilityBatchPropertyIds.length
  )
    throw new Error(
      "PMS_CHANNEX_AVAILABILITY_BATCH_PROPERTY_IDS must be distinct lowercase UUIDs, comma-separated",
    );
  if (
    availabilityBatchPropertyIds.length &&
    (capabilityModes.ariSync !== "mutating" || (!claimedAri && !stagingInventoryEnabled))
  )
    throw new Error(
      "PMS_CHANNEX_AVAILABILITY_BATCH_PROPERTY_IDS requires a mutating ARI sync with the availability bundle",
    );
  // VAY-2605 (decisions 243, 245): Booking.com and Airbnb messages in the PMS Inbox, per owned
  // hotel. A listed hotel's message webhooks are imported although webhook intake stays
  // observe_only, and replies go out through Channex only for hotels on the reply list. The
  // messaging capability (install_messaging, OTA actions) stays observe_only.
  const messagePropertyIds = readPropertyIdAllowlistEnv(env, "PMS_CHANNEX_MESSAGE_PROPERTY_IDS");
  const messageReplyPropertyIds = readPropertyIdAllowlistEnv(
    env,
    "PMS_CHANNEX_MESSAGE_REPLY_PROPERTY_IDS",
  );
  if (
    (messagePropertyIds.length || messageReplyPropertyIds.length) &&
    (scope !== "claimed" || !apiBaseUrl || !apiKey)
  )
    throw new Error(
      "PMS_CHANNEX_MESSAGE_PROPERTY_IDS requires the claimed Channex scope and Channex API credentials",
    );
  if (messagePropertyIds.some((id) => !ownedPropertyIds.includes(id)))
    throw new Error("PMS_CHANNEX_MESSAGE_PROPERTY_IDS must list only owned hotels");
  if (messageReplyPropertyIds.some((id) => !messagePropertyIds.includes(id)))
    throw new Error(
      "PMS_CHANNEX_MESSAGE_REPLY_PROPERTY_IDS must list only hotels on PMS_CHANNEX_MESSAGE_PROPERTY_IDS",
    );
  const legacyBookingMode = (
    readOptionalEnv(env, "CHANNEX_ADMIN_MANUAL_BOOKING_SYNC_MODE") ?? "legacy-owned"
  )
    .toLowerCase()
    .replaceAll("_", "-");
  const bookingMutationOwner = ["legacy", "legacy-owned", "legacy-owned-mode"].includes(
    legacyBookingMode,
  )
    ? "legacy"
    : ["target", "target-owned"].includes(legacyBookingMode)
      ? "target"
      : "frozen";
  const mutating = Object.values(capabilityModes).includes("mutating");
  const durableCommandsMutating = Object.entries(capabilityModes).some(
    ([capability, value]) =>
      capability !== "iframe" && capability !== "reviews" && value === "mutating",
  );
  if (mutating && (!apiBaseUrl || !apiKey)) {
    throw new Error(
      "Mutating PMS Channex capabilities require CHANNEX_API_BASE_URL and CHANNEX_API_KEY",
    );
  }
  // VAY-2108: claimed booking sync runs on the API login, so it needs no management worker.
  const claimedWithoutWorker =
    scope === "claimed" && capabilityModes.connection !== "mutating" && !claimedAri;
  const workerEnabled = readBooleanEnv(
    env,
    "PMS_CHANNEX_WORKER_ENABLED",
    durableCommandsMutating && !claimedWithoutWorker,
  );
  const workerDatabaseUrl = readOptionalPgConnectionEnv(env, "PMS_CHANNEX_MANAGEMENT_DATABASE_URL");
  // A validated isolated staging scope may retain queued commands while its worker is paused.
  if (
    durableCommandsMutating &&
    !workerEnabled &&
    !stagingRestrictionsPropertyId &&
    !claimedWithoutWorker
  ) {
    throw new Error("Mutating PMS Channex capabilities require PMS_CHANNEX_WORKER_ENABLED=true");
  }
  if (
    durableCommandsMutating &&
    workerEnabled &&
    readOptionalEnv(env, "PMS_OPERATIONS_SOURCE") === "target" &&
    !workerDatabaseUrl
  ) {
    throw new Error(
      "Mutating PMS Channex worker capabilities require PMS_CHANNEX_MANAGEMENT_DATABASE_URL",
    );
  }
  const workerDatabaseIdentity = pgConnectionIdentity(workerDatabaseUrl);
  const targetDatabaseIdentity = pgConnectionIdentity(
    readOptionalPgConnectionEnv(env, "TARGET_DATABASE_URL"),
  );
  if (
    workerDatabaseUrl &&
    (!workerDatabaseIdentity ||
      !targetDatabaseIdentity ||
      workerDatabaseIdentity.hostname !== targetDatabaseIdentity.hostname ||
      workerDatabaseIdentity.port !== targetDatabaseIdentity.port ||
      workerDatabaseIdentity.database !== targetDatabaseIdentity.database ||
      workerDatabaseIdentity.username === targetDatabaseIdentity.username)
  ) {
    throw new Error(
      "PMS_CHANNEX_MANAGEMENT_DATABASE_URL must use a dedicated credential for TARGET_DATABASE_URL",
    );
  }
  if (capabilityModes.bookingSync === "mutating" && bookingMutationOwner !== "target") {
    throw new Error(
      "Mutating PMS Channex booking sync requires CHANNEX_ADMIN_MANUAL_BOOKING_SYNC_MODE=target-owned",
    );
  }
  return {
    apiBaseUrl,
    apiKey,
    workerDatabaseUrl,
    bookingMutationOwner,
    stagingRestrictionsPropertyId,
    stagingMealsEnabled,
    stagingPublishedOffersEnabled,
    stagingInventoryEnabled,
    stagingNoShowEnabled,
    offerAriDeliveryEnabled,
    changedOfferClose,
    availabilityBatchPropertyIds,
    workerEnabled,
    capabilityModes,
    ...(scope === "claimed"
      ? {
          scope,
          ownedPropertyIds,
          ownership,
          selfServe,
          selfServePropertyIds,
          selfServeAllOwners,
          selfServeBatch,
          freeRoomsFirst,
          offerAutoUpdate,
          messagePropertyIds,
          messageReplyPropertyIds,
        }
      : {}),
  };
}

function loadStripeSubscriptionConfig(env: NodeJS.ProcessEnv): StripeSubscriptionConfig {
  const bookingAdminBaseUrl =
    readOptionalEnv(env, "BOOKING_ADMIN_BASE_URL") ??
    readOptionalEnv(env, "AUTH_BOOKING_ADMIN_ORIGIN") ??
    "https://admin.booking.localhost";
  let bookingAdminUrl: URL;
  try {
    bookingAdminUrl = new URL(bookingAdminBaseUrl);
  } catch {
    throw new Error("BOOKING_ADMIN_BASE_URL must be an absolute HTTP(S) origin");
  }
  if (
    !["http:", "https:"].includes(bookingAdminUrl.protocol) ||
    bookingAdminUrl.username ||
    bookingAdminUrl.password ||
    bookingAdminUrl.pathname !== "/" ||
    bookingAdminUrl.search ||
    bookingAdminUrl.hash
  ) {
    throw new Error("BOOKING_ADMIN_BASE_URL must be an absolute HTTP(S) origin");
  }
  return {
    secretKey: readOptionalEnv(env, "STRIPE_SECRET_KEY"),
    fixedPlanPriceId: readOptionalEnv(env, "STRIPE_FIXED_PLAN_PRICE_ID"),
    bookingAdminBaseUrl: bookingAdminUrl.origin,
  };
}

function loadBookingEmailDeliveryConfig(
  env: NodeJS.ProcessEnv,
): BookingEmailDeliveryConfig | undefined {
  const config = readCompleteConfigGroup(env, "booking email delivery", {
    apiKey: "RESEND_API_KEY",
    from: "BOOKING_EMAIL_FROM",
  });
  return config ? { provider: "resend", ...config } : undefined;
}

function readCompleteConfigGroup<T extends Record<string, string>>(
  env: NodeJS.ProcessEnv,
  label: string,
  keys: T,
): { [K in keyof T]: string } | undefined {
  const entries = Object.entries(keys).map(
    ([property, key]) => [property, readOptionalEnv(env, key), key] as const,
  );
  const configured = entries.filter(([, value]) => Boolean(value));
  if (configured.length === 0) return undefined;
  const missing = entries.filter(([, value]) => !value).map(([, , key]) => key);
  if (missing.length > 0) {
    throw new Error(`Incomplete ${label} config; missing ${missing.join(", ")}`);
  }
  return Object.fromEntries(entries.map(([property, value]) => [property, value!])) as {
    [K in keyof T]: string;
  };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ApiConfig {
  assertRemovedLegacyPythonIntegrationEnv(env);

  const server = loadServerConfig(env, {
    host: "0.0.0.0",
    port: 8003,
  });
  const apiRuntime = readSourceEnv(env, "API_RUNTIME", ["legacy", "next"], "legacy");
  const targetDatabaseUrl = readOptionalPgConnectionEnv(env, "TARGET_DATABASE_URL");
  const publicHotelProfileSource = readSourceEnv(
    env,
    "PUBLIC_HOTEL_PROFILE_SOURCE",
    ["target", "active_publication"],
    "target",
  );
  const pmsOperationsSource = readSourceEnv(
    env,
    "PMS_OPERATIONS_SOURCE",
    ["disabled", "target"],
    "disabled",
  );
  const financeSource = readSourceEnv(env, "FINANCE_SOURCE", ["legacy", "target"], "legacy");
  const financeFolioRecipientKms = loadFinanceFolioRecipientKmsConfig(
    env,
    apiRuntime === "next" && financeSource === "target",
  );
  const bookingWebEventSink = readSourceEnv(
    env,
    "BOOKING_WEB_EVENT_SINK",
    ["disabled", "target"],
    "disabled",
  );
  const auth = loadAuthConfig(env);
  const authSession = loadAuthSessionConfig(env);
  const bookingEmailDelivery = loadBookingEmailDeliveryConfig(env);
  const platformMediaServing = loadPlatformMediaServingConfig(env, {
    incomplete: targetDatabaseUrl && auth ? "error" : "disabled",
  });
  assertNextApiRuntimeConfig(env, {
    apiRuntime,
    publicHotelProfileSource,
    pmsOperationsSource,
    financeSource,
  });
  if (pmsOperationsSource === "target" && !targetDatabaseUrl) {
    throw new Error("TARGET_DATABASE_URL is required when PMS_OPERATIONS_SOURCE=target");
  }
  if (financeSource === "target" && !targetDatabaseUrl) {
    throw new Error("FINANCE_SOURCE=target requires TARGET_DATABASE_URL");
  }
  if (bookingWebEventSink === "target" && !auth) {
    throw new Error("BOOKING_WEB_EVENT_SINK=target requires complete auth config");
  }
  if (targetDatabaseUrl && auth && !platformMediaServing) {
    throw new Error(
      "Target database with complete auth requires complete PLATFORM_MEDIA_* config because hotel profile photos are required",
    );
  }
  const platformMediaRetiredPurge = loadPlatformMediaRetiredPurgeConfig(env, {
    platformMediaServing: Boolean(platformMediaServing),
    targetDatabaseWithAuth: Boolean(targetDatabaseUrl && auth),
  });
  if (env.NODE_ENV === "production" && !bookingEmailDelivery) {
    throw new Error(
      "Target booking checkout requires RESEND_API_KEY and BOOKING_EMAIL_FROM in production",
    );
  }
  const prospectiveConfig = {
    financeSource,
    stripeSubscriptions: loadStripeSubscriptionConfig(env),
    providerWebhooks: loadProviderWebhookConfig(env),
  };
  if (
    stripeSubscriptionRuntimeEnabled(prospectiveConfig) &&
    !authSession?.authSurfaceOrigins["pms-web"]
  ) {
    throw new Error(
      "Stripe subscriptions require AUTH_PMS_WEB_ORIGIN through complete auth session config",
    );
  }
  const channexManagement = loadChannexManagementConfig(env);
  if (
    Object.values(channexManagement.capabilityModes).includes("mutating") &&
    pmsOperationsSource !== "target"
  ) {
    throw new Error("Mutating PMS Channex capabilities require PMS_OPERATIONS_SOURCE=target");
  }
  // VAY-2108: claimed hotels take bookings by pull only (wave 1); mutating webhook intake would
  // queue booking and alteration work for every claimed hotel, outside the owned list.
  if (
    channexManagement.scope === "claimed" &&
    prospectiveConfig.providerWebhooks.channexMode === "mutating"
  ) {
    throw new Error("The claimed Channex scope requires CHANNEX_WEBHOOK_INTAKE_MODE observe_only");
  }
  if (env.NODE_ENV === "production" && !stripeSubscriptionRuntimeEnabled(prospectiveConfig)) {
    throw new Error(
      "Target booking checkout requires STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, STRIPE_WEBHOOK_INTAKE_MODE=mutating, and FINANCE_SOURCE=target in production",
    );
  }

  const backgroundWorkersEnabled = readBooleanEnv(env, "API_BACKGROUND_WORKERS_ENABLED", true);
  let financeExportWorker: ApiConfig["financeExportWorker"];
  if (readBooleanEnv(env, "FINANCE_EXPORT_WORKER_ENABLED", false)) {
    const databaseUrl = readOptionalEnv(env, "FINANCE_EXPORT_WORKER_DATABASE_URL");
    const propertyId = readOptionalEnv(env, "FINANCE_EXPORT_WORKER_PROPERTY_ID")?.toLowerCase();
    const exportId = readOptionalEnv(env, "FINANCE_EXPORT_WORKER_EXPORT_ID")?.toLowerCase();
    const cutoff = readOptionalEnv(env, "FINANCE_EXPORT_WORKER_ACCEPTED_AFTER");
    const acceptedAfter = cutoff ? new Date(cutoff) : undefined;
    const ongoing = Boolean(
      acceptedAfter &&
      Number.isFinite(acceptedAfter.getTime()) &&
      acceptedAfter.toISOString() === cutoff,
    );
    if (
      cutoff &&
      (!ongoing || propertyId || exportId || !readOptionalEnv(env, "NODE_EXTRA_CA_CERTS"))
    )
      throw new Error(
        "Ongoing Finance exports require a canonical cutoff, verified CA and no single-job scope",
      );
    if (
      apiRuntime !== "next" ||
      !backgroundWorkersEnabled ||
      financeSource !== "target" ||
      !targetDatabaseUrl ||
      !financeFolioRecipientKms ||
      !platformMediaServing ||
      !databaseUrl ||
      (!ongoing &&
        (!propertyId ||
          !z.uuid().safeParse(propertyId).success ||
          !exportId ||
          !z.uuid().safeParse(exportId).success))
    ) {
      throw new Error(
        "Finance export worker requires target Finance, background workers, folio KMS, private media, a dedicated URL, property UUID and export UUID",
      );
    }
    let worker: URL, target: URL;
    try {
      worker = new URL(databaseUrl);
      target = new URL(targetDatabaseUrl);
    } catch {
      throw new Error("Finance export worker database URL is invalid");
    }
    if (
      !["postgres:", "postgresql:"].includes(worker.protocol) ||
      !worker.password ||
      decodeURIComponent(worker.username) !== "vayada_next_finance_export_worker" ||
      worker.host !== target.host ||
      worker.pathname !== target.pathname ||
      worker.hash ||
      worker.search !== "?sslmode=require"
    ) {
      throw new Error("Finance export worker requires its dedicated login on the target database");
    }
    if (ongoing) worker.search = "?sslmode=verify-full";
    financeExportWorker = {
      databaseUrl: ongoing ? worker.toString() : normalizePgConnectionString(databaseUrl),
      propertyId,
      exportId,
      ...(ongoing ? { acceptedAfter } : {}),
    };
  }

  let financeExpenseWorker: ApiConfig["financeExpenseWorker"];
  if (readBooleanEnv(env, "FINANCE_EXPENSE_WORKER_ENABLED", false)) {
    const databaseUrl = readOptionalEnv(env, "FINANCE_EXPENSE_WORKER_DATABASE_URL");
    const propertyId = readOptionalEnv(env, "FINANCE_EXPENSE_WORKER_PROPERTY_ID")?.toLowerCase();
    if (
      !backgroundWorkersEnabled ||
      financeSource !== "target" ||
      !targetDatabaseUrl ||
      !databaseUrl ||
      !propertyId ||
      !z.uuid().safeParse(propertyId).success
    ) {
      throw new Error(
        "Finance expense worker requires target Finance, background workers, a dedicated URL and property UUID",
      );
    }
    let worker: URL, target: URL;
    try {
      worker = new URL(databaseUrl);
      target = new URL(targetDatabaseUrl);
    } catch {
      throw new Error("Finance expense worker database URL is invalid");
    }
    if (
      !["postgres:", "postgresql:"].includes(worker.protocol) ||
      !worker.password ||
      decodeURIComponent(worker.username) !== "vayada_next_finance_expense_worker" ||
      worker.host !== target.host ||
      worker.pathname !== target.pathname ||
      worker.hash ||
      [...worker.searchParams.keys()].some((key) => key !== "sslmode")
    ) {
      throw new Error("Finance expense worker requires its dedicated login on the target database");
    }
    financeExpenseWorker = { databaseUrl: normalizePgConnectionString(databaseUrl), propertyId };
  }
  let airbnbAlterations: ApiConfig["airbnbAlterations"];
  if (readBooleanEnv(env, "AIRBNB_ALTERATIONS_ENABLED", false)) {
    const propertyIds = [
      ...new Set(
        (readOptionalEnv(env, "AIRBNB_ALTERATION_PROPERTY_IDS") ?? "")
          .split(",")
          .map((id) => id.trim().toLowerCase()),
      ),
    ];
    if (propertyIds.length > 100 || propertyIds.some((id) => !z.uuid().safeParse(id).success)) {
      throw new Error("AIRBNB_ALTERATION_PROPERTY_IDS requires 1 to 100 property UUIDs");
    }
    if (
      !backgroundWorkersEnabled ||
      !channexManagement.workerEnabled ||
      channexManagement.capabilityModes.bookingSync !== "mutating" ||
      channexManagement.bookingMutationOwner !== "target" ||
      prospectiveConfig.providerWebhooks.channexMode !== "mutating" ||
      !prospectiveConfig.providerWebhooks.channexSecret ||
      !channexManagement.apiKey ||
      !channexManagement.apiBaseUrl ||
      pmsOperationsSource !== "target" ||
      !auth ||
      !authSession
    ) {
      throw new Error(
        "AIRBNB_ALTERATIONS_ENABLED requires background and Channex workers, target-owned mutating booking sync, authenticated mutating Channex webhooks, provider credentials, target PMS, and complete auth/session config",
      );
    }
    if (
      !/^https:\/\/(app|staging)\.channex\.io(?:\/|\/api\/v1\/?)?$/.test(
        channexManagement.apiBaseUrl,
      )
    ) {
      throw new Error("AIRBNB_ALTERATIONS_ENABLED requires an approved Channex API URL");
    }
    airbnbAlterations = { propertyIds };
  }

  return {
    ...server,
    apiRuntime,
    backgroundWorkersEnabled,
    partnerWebhookSigningKey: parseWebhookSigningKey(
      readOptionalEnv(env, "PARTNER_WEBHOOK_SIGNING_KEY"),
    ),
    auth,
    authSession,
    targetDatabaseUrl,
    publicHotelProfileSource,
    pmsOperationsSource,
    financeSource,
    financeExpenseWorker,
    financeExportWorker,
    financeFolioRecipientKms,
    pmsRoomClosureEnabled: readBooleanEnv(env, "PMS_ROOM_CLOSURE_ENABLED", false),
    pmsRoomTypeDeleteCleanupPropertyIds:
      readOptionalEnv(env, "PMS_ROOM_TYPE_DELETE_CLEANUP_PROPERTY_IDS") === "*"
        ? "all"
        : readPropertyIdAllowlistEnv(env, "PMS_ROOM_TYPE_DELETE_CLEANUP_PROPERTY_IDS"),
    pmsInboxSendingEnabled: readBooleanEnv(env, "PMS_INBOX_SENDING_ENABLED", true),
    financeBankTransferKms: loadBankTransferKms(env),
    vayadaPaymentEnabled: readBooleanEnv(env, "VAYADA_PAYMENT_ENABLED"),
    vayadaPaymentStripe: loadVayadaPaymentStripe(env, "test"),
    vayadaPaymentStripeLive: loadVayadaPaymentStripe(env, "live"),
    ...loadVayadaPaymentLists(
      env,
      loadVayadaPaymentStripe(env, "live") !== undefined,
      loadVayadaPaymentStripe(env, "test") !== undefined,
    ),
    vayadaPaymentFeePercent: readVayadaPaymentFeePercent(env),
    vayadaPaymentDisputeCounteredFeeMinor: readVayadaPaymentDisputeCounteredFeeMinor(env),
    identityPrivacyAllowedOrigins: readOptionalCsvEnv(env, "IDENTITY_PRIVACY_ALLOWED_ORIGINS"),
    // VAY-2286: its own list, so the landing origin stays out of the identity and app CORS lists.
    contactIntakeAllowedOrigins: readOptionalCsvEnv(env, "CONTACT_INTAKE_ALLOWED_ORIGINS", [
      "https://landing.localhost",
      "http://localhost:3006",
    ]),
    pmsOperationsAllowedOrigins: readOptionalCsvEnv(env, "PMS_OPERATIONS_ALLOWED_ORIGINS", [
      "https://pms.localhost",
      "https://admin.booking.localhost",
    ]),
    financialsActivationPropertyIds: readPropertyIdAllowlistEnv(
      env,
      "PMS_FINANCIALS_ACTIVATION_PROPERTY_IDS",
    ),
    bookingWebEventSink,
    replacementPricingAcceptanceEnabled: readBooleanEnv(
      env,
      "REPLACEMENT_PRICING_ACCEPTANCE_ENABLED",
      true,
    ),
    replacementPricingCardAcceptanceEnabled: readBooleanEnv(
      env,
      "REPLACEMENT_PRICING_CARD_ACCEPTANCE_ENABLED",
    ),
    replacementPricingRequestAcceptanceEnabled: readBooleanEnv(
      env,
      "REPLACEMENT_PRICING_REQUEST_ACCEPTANCE_ENABLED",
    ),
    replacementPricingDepositAcceptanceEnabled: readBooleanEnv(
      env,
      "REPLACEMENT_PRICING_DEPOSIT_ACCEPTANCE_ENABLED",
    ),
    replacementPricingManualPaymentAcceptanceEnabled: readBooleanEnv(
      env,
      "REPLACEMENT_PRICING_MANUAL_PAYMENT_ACCEPTANCE_ENABLED",
    ),
    replacementPricingPaypalAcceptanceEnabled: readBooleanEnv(
      env,
      "REPLACEMENT_PRICING_PAYPAL_ACCEPTANCE_ENABLED",
    ),
    hotelFirstRunEnabled: readBooleanEnv(env, "HOTEL_FIRST_RUN_ENABLED"),
    bookingHostBase: readOptionalEnv(env, "BOOKING_HOST_BASE"),
    bookingCustomDomainCloudflare: readBookingCustomDomainCloudflare(env),
    bookingCustomDomainProofSecret: readBookingCustomDomainProofSecret(env),
    bookingCustomDomainOldFrontendHosts: readBookingCustomDomainOldFrontendHosts(env),
    googleMapsKeyEditor: readGoogleMapsKeyEditor(env),
    platformMediaServing,
    platformMediaCleanupEnabled: readBooleanEnv(env, "PLATFORM_MEDIA_CLEANUP_ENABLED", true),
    platformMediaCleanupIntervalMs: readPositiveIntegerEnv(
      env,
      "PLATFORM_MEDIA_CLEANUP_INTERVAL_MS",
      15 * 60 * 1000,
    ),
    platformMediaRetiredPurge,
    propertySetupDraftRetentionEnabled: readBooleanEnv(
      env,
      "PROPERTY_SETUP_DRAFT_RETENTION_ENABLED",
      true,
    ),
    propertySetupDraftRetentionIntervalMs: readTimerIntervalEnv(
      env,
      "PROPERTY_SETUP_DRAFT_RETENTION_INTERVAL_MS",
      60 * 60 * 1000,
    ),
    propertySetupDraftRetentionBatchSize: readPositiveIntegerEnv(
      env,
      "PROPERTY_SETUP_DRAFT_RETENTION_BATCH_SIZE",
      100,
    ),
    bookingWebEventRetentionEnabled: readBooleanEnv(
      env,
      "BOOKING_WEB_EVENT_RETENTION_ENABLED",
      true,
    ),
    bookingWebEventRetentionIntervalMs: readTimerIntervalEnv(
      env,
      "BOOKING_WEB_EVENT_RETENTION_INTERVAL_MS",
      24 * 60 * 60 * 1000,
    ),
    bookingWebEventRetentionBatchSize: readPositiveIntegerEnv(
      env,
      "BOOKING_WEB_EVENT_RETENTION_BATCH_SIZE",
      1_000,
    ),
    pmsInventoryPublicOfferRetryEnabled: readBooleanEnv(
      env,
      "PMS_INVENTORY_PUBLIC_OFFER_RETRY_ENABLED",
      true,
    ),
    pmsInventoryPublicOfferRetryIntervalMs: readPositiveIntegerEnv(
      env,
      "PMS_INVENTORY_PUBLIC_OFFER_RETRY_INTERVAL_MS",
      30_000,
    ),
    pmsCalendarAutoOpenSchedulerEnabled: readBooleanEnv(
      env,
      "PMS_CALENDAR_AUTO_OPEN_SCHEDULER_ENABLED",
      true,
    ),
    pmsCalendarAutoOpenSchedulerIntervalMs: readCalendarAutoOpenSchedulerIntervalEnv(env),
    pricingPublicationFreshnessCheckEnabled: readBooleanEnv(
      env,
      "PRICING_PUBLICATION_FRESHNESS_CHECK_ENABLED",
      true,
    ),
    bookingPageCheckEnabled: readBooleanEnv(env, "BOOKING_PAGE_CHECK_ENABLED", true),
    deliveryCheckEnabled: readBooleanEnv(env, "DELIVERY_CHECK_ENABLED", true),
    pricingPublicationFreshnessIntervalMs: readPricingPublicationFreshnessIntervalEnv(env),
    pricingPaymentRepublishEnabled: readBooleanEnv(env, "PRICING_PAYMENT_REPUBLISH_ENABLED", true),
    pricingPaymentRepublishIntervalMs: readPricingPaymentRepublishIntervalEnv(env),
    pricingPublicationFreshnessAlertEmail: readSingleRecipientEnv(
      env,
      "PRICING_PUBLICATION_FRESHNESS_ALERT_EMAIL",
      Boolean(bookingEmailDelivery),
    ),
    bookingStatusLockFreeReadsEnabled: readBooleanEnv(
      env,
      "BOOKING_STATUS_LOCK_FREE_READS_ENABLED",
      true,
    ),
    pricingLockFreeReadsEnabled: readBooleanEnv(env, "PRICING_LOCK_FREE_READS_ENABLED", true),
    contactNotificationRecipient: readSingleRecipientEnv(
      env,
      "CONTACT_NOTIFICATION_RECIPIENT",
      Boolean(bookingEmailDelivery),
    ),
    aiDefaultMonthlyBudgetMicroUsd: defaultMonthlyBudgetFromEnv(env),
    aiChangesEnabled: readBooleanEnv(env, "AI_CHANGES_ENABLED", false),
    aiSpendAlertEmail: readSingleRecipientEnv(
      env,
      "AI_SPEND_ALERT_EMAIL",
      Boolean(bookingEmailDelivery),
    ),
    aiSpendAlertThresholdMicroUsd: readAiSpendAlertThreshold(env),
    aiAssistantEnabled: readBooleanEnv(env, "AI_ASSISTANT_ENABLED"),
    mcp: loadMcpConfig(env),
    providerWebhooks: prospectiveConfig.providerWebhooks,
    channexManagement,
    airbnbImport: loadAirbnbImportConfig(env),
    concierge: loadConciergeConfig(env),
    airbnbAlterations,
    stripeSubscriptions: prospectiveConfig.stripeSubscriptions,
    bookingEmailDelivery,
    xenditSecretKey: readOptionalEnv(env, "XENDIT_SECRET_KEY"),
  };
}

function assertRemovedLegacyPythonIntegrationEnv(env: NodeJS.ProcessEnv): void {
  const configured = REMOVED_LEGACY_PYTHON_INTEGRATION_ENV_KEYS.filter((key) =>
    Boolean(readOptionalEnv(env, key)),
  );
  if (configured.length > 0) {
    throw new Error(
      `apps/api no longer supports legacy Python integration envs: ${configured.join(", ")}`,
    );
  }
}

function assertNextApiRuntimeConfig(
  env: NodeJS.ProcessEnv,
  config: Pick<
    ApiConfig,
    "apiRuntime" | "publicHotelProfileSource" | "pmsOperationsSource" | "financeSource"
  >,
): void {
  if (config.apiRuntime !== "next") return;

  const requiredTargetSources = [
    {
      key: "PUBLIC_HOTEL_PROFILE_SOURCE",
      value: config.publicHotelProfileSource,
      allowedValues: ["target", "active_publication"],
    },
    {
      key: "PMS_OPERATIONS_SOURCE",
      value: config.pmsOperationsSource,
      allowExplicitDisabled: true,
    },
    { key: "FINANCE_SOURCE", value: config.financeSource },
  ].flatMap((source) => nextRuntimeSourceRequirements(env, source));

  if (requiredTargetSources.length > 0) {
    throw new Error(
      `API_RUNTIME=next requires target runtime sources: ${requiredTargetSources.join(", ")}`,
    );
  }
}

function nextRuntimeSourceRequirements(
  env: NodeJS.ProcessEnv,
  source: NextRuntimeSourceRequirement,
): string[] {
  if ((source.allowedValues ?? ["target"]).includes(source.value)) return [];
  if (
    source.allowExplicitDisabled &&
    source.value === "disabled" &&
    readOptionalEnv(env, source.key) === "disabled"
  ) {
    return [];
  }
  const suffix = source.allowExplicitDisabled
    ? "target or explicit disabled"
    : (source.allowedValues?.join(" or ") ?? "target");
  return [`${source.key}=${suffix}`];
}
