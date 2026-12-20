import { registerPmsBookingChangeRequestRoutes } from "./routes/pmsBookingChangeRequests.js";
import {
  registerBookingGuestChoiceRoutes,
  type BookingGuestChoiceRoutesOptions,
} from "./routes/bookingGuestChoices.js";
import {
  registerBookingLocationMapRoutes,
  type BookingLocationMapRoutesOptions,
} from "./routes/bookingLocationMap.js";
import {
  registerBookingRoomSortingRoutes,
  type BookingRoomSortingRoutesOptions,
} from "./routes/bookingRoomSorting.js";
import type { PartnerConnectionsRepository } from "./domains/partnerConnections.js";
import type { PartnerBookingsRepository } from "./domains/partnerBookings.js";
import type { PartnerPromoCodesRepository } from "./domains/partnerPromoCodes.js";
import { registerPartnerApiRoutes } from "./routes/partnerApi.js";
import { registerPartnerConnectionRoutes } from "./routes/partnerConnections.js";
import {
  registerAccountBookingPageRoutes,
  type AccountBookingPageRoutesOptions,
} from "./routes/accountBookingPages.js";
import {
  registerBookingHostNotificationRoutes,
  type BookingHostNotificationRoutesOptions,
} from "./routes/bookingHostNotifications.js";
import {
  registerReplacementPricingRoutes,
  type ReplacementPricingRoutesOptions,
} from "./routes/replacementPricing.js";
import {
  registerChannexOfferPreviewRoutes,
  type ChannexOfferPreviewRoutesOptions,
} from "./routes/channexOfferPreview.js";
import {
  registerAirbnbImportRoutes,
  type AirbnbImportRoutesOptions,
} from "./routes/airbnbImports.js";
import {
  registerConciergeConnectRoutes,
  registerMetaDeauthorizeRoute,
  registerMetaMessageWebhookRoutes,
  type ConciergeConnectRoutesOptions,
} from "./routes/concierge.js";
import type { PmsRoomClosureRepository } from "./domains/pmsRoomClosureCommandRepository.js";
import { registerPreparedHotelImportRoutes } from "./routes/preparedHotelImports.js";
import type { PreparedImportRepository } from "./domains/preparedHotelImportRepository.js";
import { registerBookingHostActionRoutes } from "./routes/bookingHostActions.js";
import type { BookingHostActions } from "./domains/bookingHostActions.js";
import { registerPmsConfirmationEmailRoutes } from "./routes/pmsConfirmationEmails.js";
import type { PmsConfirmationEmails } from "./domains/pmsConfirmationEmails.js";
import { backendAuthPlugin, type BackendAuthPluginOptions } from "@vayada/backend-auth";
import type { IdentityLifecycleCommandBus } from "@vayada/backend-auth";
import type { BookingGuestPiiPort } from "@vayada/domain-booking";
import type { FinanceSubscriptionService } from "@vayada/domain-finance";
import type { PmsCalendarAutoOpenSettingsPort } from "@vayada/domain-pms";
import type {
  PmsInventoryPublicOfferProjectionPort,
  PublicBookabilityPublicationCommandPort,
} from "@vayada/domain-distribution";
import {
  createAuthorizationResolver,
  type EntitlementRepository,
  type PropertyAccessRepository,
  type RolePermissionRepository,
} from "@vayada/backend-authorization";
import Fastify, {
  type FastifyError,
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest,
  type FastifyServerOptions,
} from "fastify";

import {
  isPostgresLockTimeoutError,
  isPostgresUnavailableError,
} from "./platform/postgresRuntime.js";
import type { HotelSetupTrackCommandRepository } from "./domains/hotelSetupTrackCommandRepository.js";
import type { HotelCatalogStep1Repository } from "./domains/hotelCatalogStep1Repository.js";
import type { PropertyMediaCommandRepository } from "./domains/propertyMediaCommandRepository.js";
import type { PropertySetupDraftCommandRepository } from "./domains/propertySetupDraftCommandRepository.js";
import type { PropertyPlanReadRepository } from "./domains/propertyPlanReadModel.js";
import type { BookingAcceptanceSettingsPort } from "./domains/bookingAcceptanceSettings.js";
import type { SameDayBookingSettingsPort } from "./domains/sameDayBookingSettings.js";
import type { PmsRoomAssignmentSettingsPort } from "./domains/pmsRoomAssignmentSettings.js";
import type { PmsRoomAssignmentOptimizationHistoryPort } from "./domains/pmsRoomAssignmentOptimizationHistory.js";
import type { PublicHotelProfileRepository } from "./routes/aiHotels.js";
import type { BookingReservationsReadRepository } from "./routes/bookingReservations.js";
import type {
  PmsOperationsCommandRepository,
  PmsOperationsReadRepository,
} from "./routes/pmsOperations.js";
import type { AuthSessionRouteOptions } from "./routes/authSession.js";
import type {
  BookingSettingsReadRepository,
  BookingSettingsWriteRepository,
} from "./routes/bookingSettings.js";
import type { BookingPublicationRefreshPort } from "./domains/bookingPublicationProductionRuntime.js";
import { aiActionRouteGate, delegatedWriteProblem } from "./ai/actions/registry.js";
import { registerAiHotelRoutes } from "./routes/aiHotels.js";
import {
  registerPendingActionRoutes,
  type PendingActionRouteOptions,
} from "./ai/changes/pendingActions.js";
import {
  registerChangeListRoutes,
  type ChangeListRouteOptions,
} from "./ai/undo/changeListRoutes.js";
import { registerUndoRoutes, type UndoRouteOptions } from "./ai/undo/undoRoutes.js";
import { registerAiActivityRoutes } from "./routes/aiActivity.js";
import {
  registerAiConnectionRoutes,
  type AiConnectionRoutesOptions,
} from "./routes/aiConnections.js";
import type { AiActivityStore } from "./ai/actionLog/aiActivity.js";
import type { AiActionLog } from "./ai/actionLog/actionLog.js";
import type { AiCallLimits } from "./ai/limits/aiCallLimits.js";
import type { AdmitTurn } from "./ai/limits/turnLimit.js";
import { createAssistantRuntime } from "./ai/assistant/assistantRuntime.js";
import type { AssistantChangeProposer } from "./ai/assistant/changeTools.js";
import type { ConversationStore } from "./ai/assistant/conversationStore.js";
import { delegatedAssistantTools } from "./ai/assistant/registryTools.js";
import type { AiProvider } from "./ai/provider/aiProvider.js";
import { routeKey } from "./ai/provider/catalog.js";
import { registerAssistantRoutes } from "./routes/assistant.js";
import { registerAuthSessionRoutes } from "./routes/authSession.js";
import {
  AuthProviderUnavailableError,
  authUnavailableResponse,
} from "./platform/workosAuthState.js";
import { workosErrorDiagnostics } from "./platform/workosErrorDiagnostics.js";
import type { BookingCustomDomainRepository } from "./routes/bookingCustomDomain.js";
import type { BookingCustomDomainVerifier } from "./domains/bookingCustomDomainVerification.js";
import { registerBookingRoutes, type BookingRoutesOptions } from "./routes/booking.js";
import type { BookingAddonItemsRepository } from "./routes/bookingAddonItems.js";
import type { BookingPromoCodesRepository } from "./routes/bookingPromoCodes.js";
import {
  registerWorkosWebhookRoutes,
  type WorkosWebhookRoutesOptions,
} from "./routes/workosWebhooks.js";
import {
  registerProviderWebhookRoutes,
  type ProviderWebhookRoutesOptions,
} from "./routes/providerWebhooks.js";
import { registerRouteGroups } from "./routes/groups.js";
import { registerHealthRoutes } from "./routes/health.js";
import {
  registerHotelAccountInviteCodeRoutes,
  type HotelAccountInviteCodeRepository,
} from "./routes/hotelAccountInviteCodes.js";
import {
  registerHotelAccountInviteRoutes,
  type HotelAccountInviteRoutesOptions,
} from "./routes/hotelAccountInvites.js";
import { registerPropertyNearbyRoutes } from "./routes/propertyNearby.js";
import type { PropertyNearbyRepository } from "./domains/propertyNearbyRepository.js";
import { registerHotelFirstRunRoutes } from "./routes/hotelFirstRun.js";
import { registerHotelSetupChecklistRoutes } from "./routes/hotelSetupChecklist.js";
import { registerHotelAccountAgreementsRoutes } from "./routes/hotelAccountAgreements.js";
import { registerPropertyListingSourceRoutes } from "./routes/propertyListingSource.js";
import {
  registerHotelPropertyDeletionRoutes,
  type HotelPropertyDeletionRoutesOptions,
} from "./routes/hotelPropertyDeletion.js";
import { registerGoogleMapsLinksRoutes } from "./routes/googleMapsLinks.js";
import {
  registerSharedHotelSetupStatusRoutes,
  type SharedHotelSetupStatusRepository,
  type SharedPropertyLaunchSettingsRepository,
} from "./routes/sharedHotelSetupStatus.js";
import { registerPropertyMediaRoutes } from "./routes/propertyMedia.js";
import {
  registerHotelCatalogStep1Routes,
  type HotelPhotoImports,
} from "./routes/hotelCatalogStep1.js";
import {
  registerBookingDesignRoutes,
  type BookingDesignRoutesOptions,
} from "./routes/bookingDesign.js";
import {
  registerBookingDesignReadinessRoutes,
  type BookingDesignReadinessRoutesOptions,
} from "./routes/bookingDesignReadiness.js";
import {
  registerPropertySetupRouteRoutes,
  type PropertySetupRouteStateReadPort,
} from "./routes/propertySetupRoute.js";
import {
  registerIdentityAdminUserRoutes,
  type IdentityAdminUsersReadRepository,
  type IdentityAdminUserRoutesOptions,
} from "./routes/identityAdminUsers.js";
import {
  IDENTITY_PRIVACY_RECORD_PATH,
  registerIdentityPrivacyRoutes,
  type IdentityPrivacyRepository,
} from "./routes/identityPrivacy.js";
import {
  registerStaffInvitationRoutes,
  type StaffInvitationRoutesOptions,
} from "./routes/staffInvitations.js";
import { CONCIERGE_OFFER_PATH } from "./routes/conciergeOffersPublic.js";
import {
  BOOKING_LOOKUP_PATH,
  AGENCY_STAY_PRICES_PATH,
  registerBookingWebPublicRoutes,
  type BookingWebAttributionSink,
  type BookingWebCheckoutAdapter,
  type BookingWebPublicRoutesOptions,
} from "./routes/bookingWebPublic.js";
import {
  registerBookingWebExchangeRateRoutes,
  type BookingWebDisplayRates,
} from "./routes/bookingWebExchangeRates.js";
import type { BookingHotelChangeRequestRepository } from "./routes/bookingChangeRequests.js";
import {
  registerFinanceRoutes,
  registerPmsFinanceCompatibilityRoutes,
  type FinancePublicHotelPropertyResolver,
  type FinanceRoutesOptions,
  type FinanceXenditBankValidator,
  type PmsFinanceCompatibilityRoutesOptions,
} from "./routes/finance.js";
import { registerFinanceSubscriptionRoutes } from "./routes/financeSubscriptions.js";
import { registerFinanceExpenseRoutes } from "./routes/financeExpenses.js";
import { registerFinanceFolioRoutes } from "./routes/financeFolios.js";
import { registerFinanceDashboardRoutes } from "./routes/financeDashboard.js";
import { registerFinanceProfitLossRoutes } from "./routes/financeProfitLoss.js";
import { registerFinanceRevenueRoutes } from "./routes/financeRevenue.js";
import { registerFinanceBankTransferRoutes } from "./routes/financeBankTransfer.js";
import { registerFinancePayoutDestinationRoutes } from "./routes/financePayoutDestination.js";
import { registerFinancePayoutStatementRoutes } from "./routes/financePayoutStatement.js";
import { registerVayadaPaymentWebhookRoutes } from "./routes/vayadaPaymentWebhooks.js";
import { registerVayadaPaymentPayoutRoutes } from "./routes/vayadaPaymentPayouts.js";
import { registerFinancePaymentWindowsRoutes } from "./routes/financePaymentWindows.js";
import {
  registerPlatformMediaRoutes,
  type ApprovedPublicProfileImageRepository,
  type PlatformMediaRoutesOptions,
} from "./routes/platformMedia.js";
import {
  registerPlatformContactIntakeRoutes,
  type PlatformContactIntakeRoutesOptions,
} from "./routes/platformContactIntake.js";
import {
  registerPlatformAdminDashboardRoutes,
  type PlatformAdminDashboardRepository,
  type PlatformAdminDashboardRoutesOptions,
} from "./routes/platform/admin/dashboard/bookingCompatible.js";
import {
  registerPlatformAiBudgetRoutes,
  type PlatformAiBudgetRoutesOptions,
} from "./routes/platform/admin/aiBudgets.js";
import {
  registerPlatformAiSwitchRoutes,
  type PlatformAiSwitchRoutesOptions,
} from "./routes/platform/admin/aiSwitches.js";
import {
  registerPlatformConciergeGuestChatRoutes,
  type PlatformConciergeGuestChatRoutesOptions,
} from "./routes/platform/admin/conciergeGuestChats.js";
import {
  registerPlatformPropertyLifecycleRoutes,
  type PlatformPropertyLifecycleRoutesOptions,
} from "./routes/platform/admin/propertyLifecycle.js";
import { registerPlatformPropertyMediaRoutes } from "./routes/platform/admin/propertyMedia.js";
import {
  registerPlatformPropertySlugRoutes,
  type PlatformPropertySlugRoutesOptions,
} from "./routes/platform/admin/propertySlug.js";
import { registerPmsOperationsRoutes } from "./routes/pmsOperations.js";
import type {
  PmsInboxAssistancePort,
  PmsInboxConciergePort,
  PmsInboxMarkReadPort,
  PmsInboxProviderActionPort,
  PmsInboxQuickReplyPort,
  PmsInboxReadPort,
  PmsInboxReplyPort,
  PmsInboxStartDirectEmailPort,
  PmsInboxBookingConversationPort,
  PmsInboxStaffCommandPort,
  PmsInboxTriagePort,
} from "./domains/pmsInbox.js";
import type { PmsInboxReplyDraftPort } from "./domains/pmsInboxReplyDrafts.js";
import {
  registerPmsInboxAttachmentMediaRoutes,
  type PmsInboxAttachmentMediaRoutesOptions,
} from "./routes/pmsInboxAttachmentMedia.js";
import { registerPmsCalendarAutoOpenRoutes } from "./routes/pmsCalendarAutoOpen.js";
import {
  registerPmsNavigationModuleRoutes,
  type PmsNavigationModuleRepository,
} from "./routes/pmsNavigationModules.js";
import {
  registerPmsGuestRegistrationRoutes,
  type PmsGuestRegistrationRepository,
} from "./routes/pmsGuestRegistrations.js";
import {
  registerPmsGuestProfileRoutes,
  type PmsGuestProfileRepository,
} from "./routes/pmsGuestProfiles.js";
import {
  registerPmsCheckinSettingsRoutes,
  type PmsCheckinSettingsRepository,
} from "./routes/pmsCheckinSettings.js";
import {
  registerPmsGuestStayTimesRoutes,
  type PmsGuestStayTimesRepository,
} from "./routes/pmsGuestStayTimes.js";
import {
  registerPmsBookingModuleRoutes,
  type BookingModuleRepository,
} from "./routes/pmsBookingModules.js";
import type { PmsLinkedInventoryGroupCommandRepository } from "./domains/pmsLinkedInventoryGroupRepository.js";
import {
  registerPmsManualBookingPreviewRoutes,
  type PmsManualBookingPreviewRoutesOptions,
} from "./routes/pmsManualBookingPreview.js";
import {
  registerPmsManualBookingCapabilityRoutes,
  registerPmsManualBookingCreateRoutes,
  type PmsManualBookingCreateRoutesOptions,
} from "./routes/pmsManualBookingCreate.js";
import {
  registerPmsPhysicalRoomUnitRoutes,
  registerPmsPhysicalRoomManagementRoutes,
  registerPmsPhysicalRoomOperationalLabelRoutes,
  type PmsPhysicalRoomUnitRoutesOptions,
  type PmsPhysicalRoomOperationalLabelRoutesOptions,
} from "./routes/pmsPhysicalRoomUnits.js";
import {
  registerPmsRoomFactsRoutes,
  type PmsRoomFactsRoutesOptions,
} from "./routes/pmsRoomFacts.js";
import {
  registerPmsRoomPublicationRoutes,
  type PmsRoomPublicationRoutesOptions,
} from "./routes/pmsRoomPublication.js";
import { registerPmsPricingRoutes, type PmsPricingRoutesOptions } from "./routes/pmsPricing.js";
import {
  registerPmsRecurringPricingRoutes,
  type PmsRecurringPricingRoutesOptions,
} from "./routes/pmsRecurringPricing.js";
import {
  registerPmsMandatoryChargeConfirmationRoutes,
  type PmsMandatoryChargeConfirmationRoutesOptions,
} from "./routes/pmsMandatoryChargeConfirmation.js";
import {
  registerPmsOperatingCalendarRoutes,
  type PmsOperatingCalendarRoutesOptions,
} from "./routes/pmsOperatingCalendar.js";
import {
  registerPmsModuleActivationRoutes,
  type PmsModuleActivationRepository,
} from "./routes/pmsModuleActivations.js";
import { registerPmsReviewRoutes, type PmsReviewRepository } from "./routes/pmsReviews.js";
import {
  registerPmsChannexManagementRoutes,
  type PmsChannexManagementRoutesOptions,
} from "./routes/pmsChannexManagement.js";
import { registerPropertySetupDraftRoutes } from "./routes/propertySetupDrafts.js";
import { registerBookingPublicationRoutes } from "./routes/bookingPublication.js";
import {
  MCP_PATH_PREFIXES,
  mcpHostGuard,
  registerMcpRoutes,
  type McpRoutesOptions,
} from "./ai/mcp/mcpRoutes.js";
import { createMcpTools, type McpToolsOptions } from "./ai/mcp/mcpTools.js";
import type { BookingPublicationRoutesOptions } from "./routes/bookingPublication.js";
import {
  registerBookingGuestPolicyRoutes,
  type BookingGuestPolicyRoutesOptions,
} from "./routes/bookingGuestPolicy.js";
import { registerFinanceOtaCommissionSettingsRoutes as registerOtaSettings } from "./routes/financeOtaCommissionSettings.js";
import {
  registerFinancePaymentReadinessRoutes,
  type FinancePaymentReadinessRoutesOptions,
} from "./routes/financePaymentReadiness.js";

export type ApiAuthOptions = Omit<BackendAuthPluginOptions, "authorizationResolver"> & {
  rolePermissionRepository: RolePermissionRepository;
  entitlementRepository?: EntitlementRepository;
  propertyAccessRepository: PropertyAccessRepository;
};

type BuildAppOptions = Pick<FastifyServerOptions, "logger" | "trustProxy"> & {
  /** Makes /health and /ready return 503 while PostgreSQL is unreachable; unset keeps them static. */
  databaseHealth?: import("./platform/postgresRuntime.js").DatabaseHealthChecks;
  /** Public API logo assignment on the ordinary login (Owner-only); unset keeps the shared writer. */
  hotelSetupLogoAssignments?: Pick<
    import("./domains/propertyMediaCommandRepository.js").PropertyMediaCommandRepository,
    "assignLogo"
  >;
  /** Owner-only hotel-detail edits on the ordinary login; unset keeps the sparse writer. */
  hotelSetupProfileCommand?: import("./routes/sharedHotelSetupStatus.js").HotelSetupPropertyProfileUpdate;
  /** VAY-2582: whether guests can book the hotel (published page or Channex); imports keep its location. */
  isHotelLive?: (propertyId: string) => Promise<boolean>;
  /** VAY-2247 first run (GET/POST /api/hotel-setup/properties/:id/first-run); unset: not mounted. */
  hotelFirstRun?: import("./routes/hotelFirstRun.js").HotelFirstRunRouteOptions["createService"];
  /** VAY-2247 wave 2: the setup checklist; mounted with the first run (it reads the first run's state). */
  hotelSetupChecklist?: import("./routes/hotelSetupChecklist.js").HotelSetupChecklistRouteOptions["createService"];
  /** VAY-2246: the hotel account's terms and DPA acceptance (GET/POST /api/hotel-account/agreements). */
  hotelAccountAgreements?: import("./routes/hotelAccountAgreements.js").HotelAccountAgreementsRouteOptions["repository"];
  /** VAY-2729: the Airbnb listing a new hotel is set up from (one listing, one hotel). */
  propertyListingSource?: import("./domains/propertyListingSource.js").PropertyListingSourceRepository;
  /** VAY-2444: resolve Google Maps short links for signed-in hotel accounts (POST /api/maps-links/resolve). */
  googleMapsLinks?: import("./routes/googleMapsLinks.js").GoogleMapsLinksRouteOptions;
  /** Owner-only Feature Hub Financials on the ordinary login; unset keeps the shared repository. */
  hotelSetupFeatureHubCommands?: Pick<
    import("./routes/pmsModuleActivations.js").PmsModuleActivationRepository,
    "updateFinancials"
  >;
  /** Self-serve hotel creation (Owner mode, ordinary login); unset keeps the shared repository. */
  hotelSetupPropertyCreationRepository?: Pick<
    import("./routes/sharedHotelSetupStatus.js").SharedHotelSetupStatusRepository,
    "createPropertyProfile"
  >;
  /** Owner-only currency saves on the ordinary login; unset keeps the shared command port. */
  hotelSetupCurrencyCommandPort?: import("./routes/pmsPricing.js").PmsPricingRoutesOptions["currencyCommandPort"];
  /** Owner-only launch settings on the ordinary login; unset keeps the broad writer. */
  hotelSetupLaunchSettingsCommand?: Parameters<
    typeof import("./routes/sharedHotelSetupStatus.js").registerSharedHotelSetupLaunchSettings
  >[1];
  auth?: ApiAuthOptions;
  authSession?: AuthSessionRouteOptions;
  browserAllowedOrigins?: string[];
  workosWebhooks?: WorkosWebhookRoutesOptions;
  providerWebhooks?: ProviderWebhookRoutesOptions;
  bookingReservationsRepository?: BookingReservationsReadRepository;
  bookingGuestPolicy?: BookingGuestPolicyRoutesOptions;
  bookingGuestChoices?: BookingGuestChoiceRoutesOptions;
  bookingLocationMap?: BookingLocationMapRoutesOptions;
  bookingRoomSorting?: BookingRoomSortingRoutesOptions;
  /** VAY-2436: partner apps (/partner) and the hotel's approval and Disconnect (/api/booking). */
  partnerConnections?: {
    repository: PartnerConnectionsRepository;
    propertyAccessRepository: PropertyAccessRepository;
    /** VAY-2437: the partner's own promo codes (/partner/v1/promo-codes). */
    promoCodes?: PartnerPromoCodesRepository;
    /** VAY-2440: the partner's bookings as the events described them (/partner/v1/bookings). */
    bookings?: PartnerBookingsRepository;
  };
  accountBookingPage?: AccountBookingPageRoutesOptions;
  bookingHostNotifications?: BookingHostNotificationRoutesOptions;
  financePaymentSetup?: FinancePaymentReadinessRoutesOptions;
  bookingChangeRequestRepository?: BookingHotelChangeRequestRepository;
  pmsConfirmationEmails?: PmsConfirmationEmails;
  bookingHostActions?: BookingHostActions;
  pmsOperationsRepository?: PmsOperationsReadRepository;
  pmsInboxAssistancePort?: PmsInboxAssistancePort;
  pmsInboxReadPort?: PmsInboxReadPort;
  pmsInboxConciergePort?: PmsInboxConciergePort;
  pmsInboxMarkReadPort?: PmsInboxMarkReadPort;
  pmsInboxProviderActionPort?: PmsInboxProviderActionPort;
  pmsInboxQuickReplyPort?: PmsInboxQuickReplyPort;
  pmsInboxReplyPort?: PmsInboxReplyPort;
  pmsInboxReplyDraftPort?: PmsInboxReplyDraftPort;
  pmsInboxSendingEnabled?: boolean;
  pmsInboxStartDirectEmailPort?: PmsInboxStartDirectEmailPort;
  pmsInboxBookingConversationPort?: PmsInboxBookingConversationPort;
  pmsInboxTriagePort?: PmsInboxTriagePort;
  pmsInboxStaffCommandPort?: PmsInboxStaffCommandPort;
  pmsInboxAttachmentMedia?: Omit<PmsInboxAttachmentMediaRoutesOptions, "propertyAccessRepository">;
  pmsManualBookingPreview?: PmsManualBookingPreviewRoutesOptions;
  pmsManualBookingCreate?: PmsManualBookingCreateRoutesOptions;
  pmsModuleActivationRepository?: PmsModuleActivationRepository;
  pmsNavigationModuleRepository?: PmsNavigationModuleRepository;
  pmsGuestRegistrationRepository?: PmsGuestRegistrationRepository;
  pmsGuestProfileRepository?: PmsGuestProfileRepository;
  pmsCheckinSettingsRepository?: PmsCheckinSettingsRepository;
  /** The guest rules' check-in and check-out times for the PMS team (VAY-2455). */
  pmsGuestStayTimesRepository?: PmsGuestStayTimesRepository;
  bookingModuleRepository?: BookingModuleRepository;
  financialsActivationPropertyIds?: readonly string[];
  pmsReviewRepository?: PmsReviewRepository;
  pmsChannexManagement?: PmsChannexManagementRoutesOptions;
  /** Rehearsal only: true refuses desk-charge "paid" (VAY-810). Off unless set (VAY-2573). */
  pmsCheckoutChargeMarkPaidFreezeEnabled?: boolean;
  pmsOperationsCommandRepository?: PmsOperationsCommandRepository;
  pmsRoomClosureRepository?: PmsRoomClosureRepository;
  pmsLinkedInventoryGroupCommandRepository?: PmsLinkedInventoryGroupCommandRepository;
  pmsInventoryPublicOfferProjector?: PmsInventoryPublicOfferProjectionPort;
  bookingGuestPiiPort?: BookingGuestPiiPort;
  pmsOperationsAllowedOrigins?: string[];
  propertyPlanReadRepository?: PropertyPlanReadRepository;
  bookingAcceptanceSettings?: BookingAcceptanceSettingsPort;
  sameDayBookingSettings?: SameDayBookingSettingsPort;
  pmsRoomAssignmentSettings?: PmsRoomAssignmentSettingsPort;
  pmsRoomAssignmentHistory?: PmsRoomAssignmentOptimizationHistoryPort;
  pmsCalendarAutoOpenSettings?: PmsCalendarAutoOpenSettingsPort;
  /** VAY-2582: PMS Settings › Calendar's "Save calendar again". */
  pmsOperatingCalendarRefresh?: import("./routes/pmsCalendarAutoOpen.js").PmsCalendarAutoOpenRoutesOptions["refreshCalendar"];
  pmsRoomPublication?: PmsRoomPublicationRoutesOptions;
  replacementPricing?: ReplacementPricingRoutesOptions;
  channexOfferPreview?: ChannexOfferPreviewRoutesOptions;
  pmsPricing?: PmsPricingRoutesOptions;
  pmsRecurringPricing?: PmsRecurringPricingRoutesOptions;
  pmsMandatoryChargeConfirmation?: PmsMandatoryChargeConfirmationRoutesOptions;
  pmsOperatingCalendar?: PmsOperatingCalendarRoutesOptions;
  pmsRoomSetup?: {
    facts: PmsRoomFactsRoutesOptions;
    physicalUnits: PmsPhysicalRoomUnitRoutesOptions;
  };
  pmsPhysicalRoomManagement?: {
    commandPort: import("@vayada/domain-pms").PhysicalRoomManagementPort;
  };
  pmsPhysicalRoomOperationalLabels?: PmsPhysicalRoomOperationalLabelRoutesOptions;
  bookingDashboardMetricsReadPort?: BookingRoutesOptions["dashboardMetricsReadPort"];
  bookingPropertyAccessRepository?: BookingRoutesOptions["propertyAccessRepository"];
  bookingAddonItemsRepository?: BookingAddonItemsRepository;
  bookingPromoCodesRepository?: BookingPromoCodesRepository;
  bookingSettingsRepository?: BookingSettingsReadRepository;
  bookingSettingsWriteRepository?: BookingSettingsWriteRepository;
  publicBookabilityPublisher?: PublicBookabilityPublicationCommandPort;
  bookingPublicationRefresh?: BookingPublicationRefreshPort;
  bookingCustomDomainRepository?: BookingCustomDomainRepository;
  bookingCustomDomainVerifier?: BookingCustomDomainVerifier;
  publicHotelProfileRepository?: PublicHotelProfileRepository;
  /** VAY-2508: the AI action log behind GET /api/ai/activity. */
  aiActivityStore?: AiActivityStore;
  /** VAY-2513: "Connected AI apps" and the owner's switch (/api/ai/connections, /api/ai/settings). */
  aiConnections?: AiConnectionRoutesOptions;
  /** VAY-2524: the person's Yes or No to AI changes (AI_CHANGES_ENABLED). */
  aiPendingActions?: Omit<PendingActionRouteOptions, "root">;
  /** VAY-2559: Undo of a done AI change (/api/ai/pending-actions/:id/undo). */
  aiUndo?: UndoRouteOptions;
  /** VAY-2559: the list of AI changes, with Undo (/api/ai/changes). */
  aiChangeList?: Omit<ChangeListRouteOptions, "root">;
  /**
   * VAY-2518: the in-app assistant (/api/ai/assistant/*); needs `auth`. It answers "AI is off"
   * until the provider has a route switched on (AI_PROVIDERS_ENABLED).
   */
  assistant?: {
    store: ConversationStore;
    provider: Pick<AiProvider, "routeFor" | "step">;
    actionLog: AiActionLog;
    /** The property's IANA time zone, for the assistant's "today". */
    timeZoneOf?: (propertyId: string) => Promise<string | null | undefined>;
    /** VAY-2510: staff's in-app switch and the person's questions a day. */
    admitTurn?: AdmitTurn;
    /**
     * VAY-2524's proposer, only with AI_CHANGES_ENABLED: the assistant may ask for changes (the
     * person's Yes on vayada's card makes them). Without it the assistant only reads.
     */
    propose?: AssistantChangeProposer;
  };
  /**
   * VAY-2512: the MCP server's sign-in gate at MCP_RESOURCE_URL. VAY-2515: with the connections and
   * an action log (plus auth and the AI limits) it serves the registry's read actions as tools.
   */
  mcp?: Omit<McpRoutesOptions, "tools"> & {
    connections?: McpToolsOptions["connections"];
    actionLog?: AiActionLog;
    /** VAY-2528: the change tools, with AI changes on. */
    changes?: McpToolsOptions["changes"];
    /** Signed-in requests per AI app grant and minute (default 120). */
    requestsPerMinute?: number;
  };
  hotelAccountInviteCodeRepository?: HotelAccountInviteCodeRepository;
  hotelAccountInvites?: Omit<HotelAccountInviteRoutesOptions, "trackCommandRepository">;
  /** Approved public profile images for the auth session (platform media). */
  profileImageMediaRepository?: ApprovedPublicProfileImageRepository;
  airbnbImports?: Omit<AirbnbImportRoutesOptions, "propertyAccessRepository" | "review"> & {
    applications: NonNullable<AirbnbImportRoutesOptions["review"]>["applications"];
  };
  /**
   * VAY-2539/2540: Concierge's Instagram connection, Meta's "app removed" callback and its
   * messages webhook.
   */
  concierge?: {
    connect: Omit<ConciergeConnectRoutesOptions, "propertyAccessRepository">;
    deauthorize: Parameters<typeof registerMetaDeauthorizeRoute>[1];
    webhooks: Parameters<typeof registerMetaMessageWebhookRoutes>[1];
  };
  /** VAY-2543: Concierge's offer page, on the booking page's routes (only while Concierge is on). */
  conciergeOffers?: Parameters<typeof registerBookingWebPublicRoutes>[1]["conciergeOffers"];
  preparedImportRepository?: PreparedImportRepository;
  sharedHotelSetupStatusRepository?: SharedHotelSetupStatusRepository;
  propertyNearbyRepository?: PropertyNearbyRepository;
  publicNearby?: import("./routes/publicNearby.js").PublicNearbyOptions;
  propertyNearbyDiscovery?: Parameters<typeof registerPropertyNearbyRoutes>[1]["discovery"];
  propertyLaunchSettingsRepository?: SharedPropertyLaunchSettingsRepository;
  hotelSetupTrackCommandRepository?: HotelSetupTrackCommandRepository;
  propertyMediaCommandRepository?: PropertyMediaCommandRepository;
  hotelCatalogStep1?: {
    repository: HotelCatalogStep1Repository;
    mediaCommands: Pick<PropertyMediaCommandRepository, "replacePresentation">;
    photoImports?: HotelPhotoImports;
  };
  bookingDesign?: BookingDesignRoutesOptions;
  bookingDesignReadiness?: BookingDesignReadinessRoutesOptions;
  propertySetupDraftCommandRepository?: PropertySetupDraftCommandRepository;
  propertySetupRouteStateReadPort?: PropertySetupRouteStateReadPort;
  bookingPublication?: BookingPublicationRoutesOptions;
  /** Refreshes what guests see after hotel-detail and payment-method saves (VAY-2129). */
  publicPageRefresh?: (propertyId: string) => Promise<void>;
  identityPrivacyRepository?: IdentityPrivacyRepository;
  identityLifecycleCommandBus?: IdentityLifecycleCommandBus;
  identityAdminUsersReadRepository?: IdentityAdminUsersReadRepository;
  identityAdminUsers?: Omit<
    IdentityAdminUserRoutesOptions,
    "lifecycleCommandBus" | "readRepository"
  >;
  staffInvitations?: StaffInvitationRoutesOptions;
  platformContactIntake?: PlatformContactIntakeRoutesOptions;
  platformAdminDashboardRepository?: PlatformAdminDashboardRepository;
  platformAdminSmokeRecovery?: PlatformAdminDashboardRoutesOptions["smokeRecovery"];
  platformPropertyLifecycle?: PlatformPropertyLifecycleRoutesOptions;
  hotelPropertyDeletion?: HotelPropertyDeletionRoutesOptions;
  platformPropertySlug?: PlatformPropertySlugRoutesOptions;
  /** VAY-2504: vayada staff set each hotel account's monthly AI budget. */
  platformAiBudgets?: PlatformAiBudgetRoutesOptions;
  /** VAY-2510: staff's AI switches (/api/platform/admin/ai-switches). */
  platformAiSwitches?: PlatformAiSwitchRoutesOptions;
  /** VAY-2553: staff delete a guest's Concierge chat on request (decision 255). */
  platformConciergeGuestChats?: PlatformConciergeGuestChatRoutesOptions;
  /**
   * VAY-2510: the task's AI call limits, one for every AI surface (in-app assistant, MCP), so
   * the slots and the account's calls a minute are shared. The assistant needs it.
   */
  aiLimits?: AiCallLimits;
  identityPrivacyAllowedOrigins?: string[];
  /** VAY-2430: keys the stored hash of a privacy request's address; without it none is stored. */
  identityPrivacyClientAddressKey?: string;
  bookingWebCheckoutAdapter?: BookingWebCheckoutAdapter;
  bookingWebAttributionSink?: BookingWebAttributionSink;
  bookingWebPublicNow?: BookingWebPublicRoutesOptions["now"];
  bookingWebDisplayRates?: BookingWebDisplayRates;
  financeRepository?: FinanceRoutesOptions["repository"];
  financeSubscriptionService?: FinanceSubscriptionService;
  financeOtaCommissionSettingsRepository?: Parameters<typeof registerOtaSettings>[1]["repository"];
  financeExpenses?: Parameters<typeof registerFinanceExpenseRoutes>[1];
  financeFolios?: Parameters<typeof registerFinanceFolioRoutes>[1];
  financeDashboard?: Parameters<typeof registerFinanceDashboardRoutes>[1];
  financeProfitLoss?: Parameters<typeof registerFinanceProfitLossRoutes>[1];
  financeRevenue?: Parameters<typeof registerFinanceRevenueRoutes>[1];
  financeBankTransfer?: Parameters<typeof registerFinanceBankTransferRoutes>[1];
  financePayoutDestination?: Parameters<typeof registerFinancePayoutDestinationRoutes>[1];
  financePayoutStatement?: Parameters<typeof registerFinancePayoutStatementRoutes>[1];
  /** VAY-2442: events from vayada Payment's own Stripe account. */
  vayadaPaymentWebhooks?: Parameters<typeof registerVayadaPaymentWebhookRoutes>[1];
  /** VAY-2442: the live-mode endpoint, registered only with the live webhook secret. */
  vayadaPaymentLiveWebhooks?: Parameters<typeof registerVayadaPaymentWebhookRoutes>[1];
  vayadaPaymentPayouts?: Parameters<typeof registerVayadaPaymentPayoutRoutes>[1];
  financePaymentWindows?: Parameters<typeof registerFinancePaymentWindowsRoutes>[1];
  pmsFinanceCompatibilityRepository?: PmsFinanceCompatibilityRoutesOptions["repository"];
  financeXenditBankValidator?: FinanceXenditBankValidator;
  financePublicHotelProfileRepository?: PublicHotelProfileRepository;
  financePublicHotelPropertyResolver?: FinancePublicHotelPropertyResolver;
  platformMedia?: PlatformMediaRoutesOptions;
};

/** How long a "busy, try again" answer asks the client to wait. */
const BUSY_RETRY_AFTER_SECONDS = 3;
const AUTH_UNAVAILABLE_RETRY_AFTER_SECONDS = 5;

/** The API's answers for database trouble; everything else goes to Fastify's default handler. */
export function handleApiError(error: FastifyError, request: FastifyRequest, reply: FastifyReply) {
  // Another request holds what this one needs and the wait gave up (lock_timeout): ask to try again
  // instead of a 500, and keep it out of the 5xx counts (VAY-2247 incident follow-up).
  if (isPostgresLockTimeoutError(error)) {
    request.log.warn({ err: error }, "PostgreSQL lock wait timed out");
    return reply.status(409).header("retry-after", String(BUSY_RETRY_AFTER_SECONDS)).send({
      statusCode: 409,
      error: "Conflict",
      message: "Someone else is changing this right now. Try again in a moment.",
      code: "busy_try_again",
      retryAfterSeconds: BUSY_RETRY_AFTER_SECONDS,
    });
  }
  // WorkOS timed out or is down while checking a session (VAY-2604): "try again", never "signed out".
  if (error instanceof AuthProviderUnavailableError) {
    request.log.warn(
      { reason: error.reason, workos: workosErrorDiagnostics(error.cause) },
      "WorkOS unavailable during a session check",
    );
    return reply
      .status(503)
      .header("cache-control", "private, no-store")
      .header("retry-after", String(AUTH_UNAVAILABLE_RETRY_AFTER_SECONDS))
      .send({
        statusCode: 503,
        error: "Service Unavailable",
        code: "auth_unavailable",
        ...authUnavailableResponse(),
      });
  }
  if (!isPostgresUnavailableError(error)) return reply.send(error);
  request.log.warn({ err: error }, "PostgreSQL connection unavailable");
  return reply.status(503).send({
    statusCode: 503,
    error: "Service Unavailable",
    message: "Database is temporarily unavailable",
    code: "database_unavailable",
  });
}

/**
 * The production proxy trust: only private hops (the load balancer) are trusted, so
 * `request.ip` is the address the load balancer appended, never one a client wrote itself.
 */
export const PRODUCTION_TRUST_PROXY = ["loopback", "linklocal", "uniquelocal"];

export function buildApp(options: BuildAppOptions = {}): FastifyInstance {
  const app = Fastify({
    logger: options.logger ?? {
      level: process.env.LOG_LEVEL ?? "info",
    },
    trustProxy: options.trustProxy ?? false,
    disableRequestLogging: (request) =>
      // VAY-2197: an access log line (with the IP address) would pair up with the stored funnel
      // event by its time.
      request.url.startsWith("/api/booking-web/events") ||
      // VAY-2220: guests' browsers call the booking lookup directly, so its line (preflight
      // included) would hold the guest's IP address.
      BOOKING_LOOKUP_PATH.test(request.url.split("?", 1)[0] ?? "") ||
      // VAY-2458: and agency page prices.
      AGENCY_STAY_PRICES_PATH.test(request.url.split("?", 1)[0] ?? "") ||
      // VAY-2543: and Concierge's offer page.
      CONCIERGE_OFFER_PATH.test(request.url.split("?", 1)[0] ?? "") ||
      (request.url.startsWith("/api/pms/properties/") &&
        request.url.split("?", 1)[0]?.endsWith("/messaging/threads") === true) ||
      // VAY-2430: a privacy or consent record keeps only a keyed hash of the address; an access
      // line (preflight included: Booking Admin calls these cross-origin) would pair the hash with
      // the address by its time.
      IDENTITY_PRIVACY_RECORD_PATH.test(request.url.split("?", 1)[0] ?? ""),
  });

  app.setErrorHandler(handleApiError);

  // First of all hooks: the MCP paths answer only on the MCP host (VAY-2512).
  if (options.mcp) app.addHook("onRequest", mcpHostGuard(options.mcp.resource));

  registerBrowserCors(app, options.browserAllowedOrigins ?? []);

  // The auth plugin's resolver; the in-app assistant resolves its delegated contexts with it too.
  let authorizationResolver: ReturnType<typeof createAuthorizationResolver> | undefined;
  if (options.auth) {
    const {
      rolePermissionRepository,
      entitlementRepository,
      propertyAccessRepository,
      ...authOptions
    } = options.auth;
    authorizationResolver = createAuthorizationResolver(
      rolePermissionRepository,
      entitlementRepository,
      propertyAccessRepository,
    );
    app.register(backendAuthPlugin, {
      ...authOptions,
      // AI actions may run exactly the routes of registered actions as the user (VAY-2506/2507).
      delegation: authOptions.delegation ?? aiActionRouteGate,
      // Partner apps send their own tokens to /partner; they are never WorkOS tokens (VAY-2436).
      // MCP tokens are checked by the MCP gate alone (VAY-2512).
      skipPathPrefixes: ["/partner/", ...(options.mcp ? MCP_PATH_PREFIXES : [])],
      authorizationResolver,
    });
    // The gate lets an AI write reach the route of an AI change; this holds the request itself to
    // that change, so the AI never reaches the route's other fields (VAY-2522).
    app.addHook("preValidation", async (request, reply) => {
      if (!request.authContext?.delegation || request.method === "GET") return;
      const header = request.headers["idempotency-key"];
      const problem = delegatedWriteProblem({
        method: request.method,
        routeUrl: request.routeOptions.url,
        // find-my-way's params object has its own prototype: hand over a plain copy.
        params: { ...(request.params as Record<string, unknown>) },
        query: request.query,
        body: request.body,
        idempotencyKey: typeof header === "string" ? header : undefined,
      });
      if (problem) {
        return reply
          .status(403)
          .send({ code: "delegation_refused", message: `Delegated request refused: ${problem}.` });
      }
    });
  }

  app.register(registerHealthRoutes, { databaseHealth: options.databaseHealth });
  if (options.mcp) {
    // Field by field, not by spreading: the route list test hands a stand-in here.
    const {
      connections,
      actionLog,
      resource,
      authorizationServer,
      verify,
      perIpLimitPerMinute,
      requestsPerMinute,
      changes,
    } = options.mcp;
    const tools =
      connections && actionLog && options.auth && authorizationResolver && options.aiLimits
        ? createMcpTools(app, {
            connections,
            identityRepository: options.auth.repository,
            authorizationResolver,
            log: actionLog,
            limits: options.aiLimits,
            resource,
            ...(typeof requestsPerMinute === "number" ? { requestsPerMinute } : {}),
            ...(changes ? { changes } : {}),
            onError: (error) => app.log.warn({ err: error }, "MCP request failed"),
          })
        : undefined;
    if (connections && !tools)
      app.log.warn("MCP tools need auth, the AI limits and an action log: /mcp answers 503");
    app.register(registerMcpRoutes, {
      resource,
      authorizationServer,
      verify,
      perIpLimitPerMinute,
      ...(tools ? { tools } : {}),
    });
  }
  if (options.authSession) {
    app.register(registerAuthSessionRoutes, {
      prefix: "/auth",
      ...options.authSession,
      propertyAccessRepository:
        options.authSession.propertyAccessRepository ?? options.auth?.propertyAccessRepository,
      profileImageMediaRepository:
        options.authSession.profileImageMediaRepository ?? options.profileImageMediaRepository,
      hotelAccountInviteOnboarding:
        options.hotelAccountInvites?.repository ?? options.authSession.hotelAccountInviteOnboarding,
    });
  }
  if (options.workosWebhooks) {
    app.register(registerWorkosWebhookRoutes, {
      prefix: "/auth/workos",
      ...options.workosWebhooks,
    });
  }
  if (options.providerWebhooks) {
    app.register(registerProviderWebhookRoutes, options.providerWebhooks);
  }
  if (options.vayadaPaymentWebhooks) {
    app.register(registerVayadaPaymentWebhookRoutes, {
      ...options.vayadaPaymentWebhooks,
      livemode: false,
    });
  }
  if (options.vayadaPaymentLiveWebhooks) {
    app.register(registerVayadaPaymentWebhookRoutes, {
      ...options.vayadaPaymentLiveWebhooks,
      livemode: true,
    });
  }
  app.register(registerRouteGroups, { prefix: "/api" });
  if (options.aiActivityStore) {
    app.register(registerAiActivityRoutes, { prefix: "/api/ai", store: options.aiActivityStore });
  }
  if (options.aiConnections) {
    app.register(registerAiConnectionRoutes, { prefix: "/api/ai", ...options.aiConnections });
  }
  if (options.aiPendingActions) {
    app.register(registerPendingActionRoutes, {
      prefix: "/api/ai",
      ...options.aiPendingActions,
      root: app,
    });
  }
  if (options.aiUndo) {
    app.register(registerUndoRoutes, { prefix: "/api/ai", ...options.aiUndo });
  }
  if (options.aiChangeList) {
    app.register(registerChangeListRoutes, {
      prefix: "/api/ai",
      ...options.aiChangeList,
      root: app,
    });
  }
  if (options.assistant && !(options.auth && authorizationResolver && options.aiLimits)) {
    app.log.warn("The in-app assistant needs auth and the AI limits: its routes are not mounted");
  } else if (options.assistant && options.auth && authorizationResolver && options.aiLimits) {
    const { store, provider, actionLog, timeZoneOf, propose, admitTurn } = options.assistant;
    const runtime = createAssistantRuntime({
      store,
      provider,
      ...(timeZoneOf ? { timeZoneOf } : {}),
      ...(admitTurn ? { admitTurn } : {}),
      toolsFor: delegatedAssistantTools(app, {
        identityRepository: options.auth.repository,
        authorizationResolver,
        log: actionLog,
        limits: options.aiLimits,
        model: () => {
          const route = provider.routeFor("assistant_chat");
          return route ? routeKey(route) : null;
        },
        ...(propose ? { propose } : {}),
      }),
      log: app.log,
    });
    app.register(registerAssistantRoutes, { prefix: "/api/ai", runtime });
    // A root hook added while the app is built, so it runs before the other preClose hooks: from
    // the start of a shutdown, running turns start no new step or tool (DRAIN_GRACE_MS).
    app.addHook("preClose", async () => {
      await runtime.drain();
    });
  }
  if (options.publicHotelProfileRepository) {
    app.register(registerAiHotelRoutes, {
      prefix: "/api/ai",
      repository: options.publicHotelProfileRepository,
    });
  }
  if (options.publicHotelProfileRepository) {
    const bookingWebCheckoutAdapter = options.bookingWebCheckoutAdapter;
    if (!bookingWebCheckoutAdapter) {
      throw new Error("Booking Web checkout adapter is required when public routes are mounted");
    }
    app.register(registerBookingWebPublicRoutes, {
      prefix: "/api/booking-web",
      profileRepository: options.publicHotelProfileRepository,
      nearby: options.publicNearby,
      checkoutAdapter: bookingWebCheckoutAdapter,
      attributionSink: options.bookingWebAttributionSink,
      conciergeOffers: options.conciergeOffers,
      now: options.bookingWebPublicNow,
    });
    if (options.bookingWebDisplayRates) {
      app.register(registerBookingWebExchangeRateRoutes, {
        prefix: "/api/booking-web",
        profileRepository: options.publicHotelProfileRepository,
        displayRates: options.bookingWebDisplayRates,
      });
    }
  }
  if (options.hotelAccountInviteCodeRepository) {
    app.register(registerHotelAccountInviteCodeRoutes, {
      prefix: "/api/platform",
      repository: options.hotelAccountInviteCodeRepository,
    });
  }
  if (options.hotelAccountInvites) {
    if (!options.hotelSetupTrackCommandRepository) {
      throw new Error("hotelSetupTrackCommandRepository is required with hotelAccountInvites");
    }
    app.register(registerHotelAccountInviteRoutes, {
      prefix: "/api/hotel-setup",
      ...options.hotelAccountInvites,
      trackCommandRepository: options.hotelSetupTrackCommandRepository,
    });
  }
  if (options.propertyNearbyRepository) {
    if (!options.auth?.propertyAccessRepository) {
      throw new Error("Nearby routes require property access resolution");
    }
    app.register(registerPropertyNearbyRoutes, {
      prefix: "/api/hotel-setup",
      repository: options.propertyNearbyRepository,
      discovery: options.propertyNearbyDiscovery,
      propertyAccessRepository: options.auth.propertyAccessRepository,
    });
  }
  if (options.airbnbImports) {
    if (
      !options.auth?.propertyAccessRepository ||
      !options.sharedHotelSetupStatusRepository ||
      !options.pmsRoomSetup?.facts
    )
      throw new Error("Airbnb imports require authorization and canonical hotel room setup");
    app.register(registerAirbnbImportRoutes, {
      prefix: "/api/hotel-setup",
      ...options.airbnbImports,
      propertyAccessRepository: options.auth.propertyAccessRepository,
      review: {
        profiles: options.sharedHotelSetupStatusRepository,
        rooms: options.pmsRoomSetup.facts,
        applications: options.airbnbImports.applications,
      },
    });
  }
  if (options.concierge) {
    if (!options.auth?.propertyAccessRepository)
      throw new Error("Concierge requires property access resolution");
    app.register(registerConciergeConnectRoutes, {
      prefix: "/api/booking",
      ...options.concierge.connect,
      propertyAccessRepository: options.auth.propertyAccessRepository,
    });
    app.register(registerMetaDeauthorizeRoute, options.concierge.deauthorize);
    app.register(registerMetaMessageWebhookRoutes, options.concierge.webhooks);
  }
  if (options.preparedImportRepository && options.sharedHotelSetupStatusRepository) {
    app.register(registerPreparedHotelImportRoutes, {
      prefix: "/api/hotel-setup",
      repository: options.preparedImportRepository,
      profiles: options.sharedHotelSetupStatusRepository,
      rooms: options.pmsRoomSetup?.facts,
      isLive: options.isHotelLive,
    });
  }
  if (options.sharedHotelSetupStatusRepository) {
    if (!options.hotelSetupTrackCommandRepository) {
      throw new Error(
        "hotelSetupTrackCommandRepository is required with sharedHotelSetupStatusRepository",
      );
    }
    app.register(registerSharedHotelSetupStatusRoutes, {
      prefix: "/api/hotel-setup",
      repository: options.sharedHotelSetupStatusRepository,
      trackCommandRepository: options.hotelSetupTrackCommandRepository,
      propertyAccessRepository: options.auth?.propertyAccessRepository,
      launchSettingsRepository: options.propertyLaunchSettingsRepository,
      propertyCreationRepository: options.hotelSetupPropertyCreationRepository,
      launchSettingsCommand: options.hotelSetupLaunchSettingsCommand,
      profileCommand: options.hotelSetupProfileCommand,
      refreshPublicPage: options.publicPageRefresh,
      bookingPublicationRefresh: options.bookingPublicationRefresh,
    });
  }
  if (options.hotelFirstRun) {
    if (!options.auth?.propertyAccessRepository) {
      throw new Error("auth.propertyAccessRepository is required with hotelFirstRun");
    }
    app.register(registerHotelFirstRunRoutes, {
      prefix: "/api/hotel-setup",
      createService: options.hotelFirstRun,
      propertyAccessRepository: options.auth.propertyAccessRepository,
    });
  }
  if (options.hotelSetupChecklist) {
    if (!options.auth?.propertyAccessRepository) {
      throw new Error("auth.propertyAccessRepository is required with hotelSetupChecklist");
    }
    app.register(registerHotelSetupChecklistRoutes, {
      prefix: "/api/hotel-setup",
      createService: options.hotelSetupChecklist,
      propertyAccessRepository: options.auth.propertyAccessRepository,
    });
  }
  if (options.hotelPropertyDeletion) {
    app.register(registerHotelPropertyDeletionRoutes, {
      prefix: "/api/hotel-setup",
      ...options.hotelPropertyDeletion,
    });
  }
  if (options.propertyListingSource) {
    app.register(registerPropertyListingSourceRoutes, {
      prefix: "/api/hotel-setup",
      repository: options.propertyListingSource,
    });
  }
  if (options.hotelAccountAgreements) {
    app.register(registerHotelAccountAgreementsRoutes, {
      prefix: "/api/hotel-account",
      repository: options.hotelAccountAgreements,
    });
  }
  if (options.googleMapsLinks) {
    app.register(registerGoogleMapsLinksRoutes, {
      prefix: "/api/maps-links",
      ...options.googleMapsLinks,
    });
  }
  if (options.propertySetupRouteStateReadPort) {
    if (!options.hotelSetupTrackCommandRepository) {
      throw new Error(
        "hotelSetupTrackCommandRepository is required with propertySetupRouteStateReadPort",
      );
    }
    app.register(registerPropertySetupRouteRoutes, {
      prefix: "/api/hotel-setup",
      routeStateReadPort: options.propertySetupRouteStateReadPort,
      trackCommandRepository: options.hotelSetupTrackCommandRepository,
    });
  }
  if (options.propertyMediaCommandRepository) {
    app.register(registerPropertyMediaRoutes, {
      prefix: "/api/hotel-setup",
      repository: options.propertyMediaCommandRepository,
      logoAssignments: options.hotelSetupLogoAssignments,
      propertyAccessRepository: options.auth?.propertyAccessRepository,
    });
    app.register(registerPlatformPropertyMediaRoutes, {
      prefix: "/api/platform/admin",
      repository: options.propertyMediaCommandRepository,
    });
  }
  if (options.hotelCatalogStep1) {
    app.register(registerHotelCatalogStep1Routes, {
      prefix: "/api/hotel-setup",
      ...options.hotelCatalogStep1,
    });
  }
  if (options.bookingDesign) {
    app.register(registerBookingDesignRoutes, {
      prefix: "/api/booking",
      ...options.bookingDesign,
    });
  }
  if (options.bookingDesignReadiness) {
    app.register(registerBookingDesignReadinessRoutes, {
      prefix: "/api/booking",
      ...options.bookingDesignReadiness,
    });
  }
  if (options.propertySetupDraftCommandRepository) {
    app.register(registerPropertySetupDraftRoutes, {
      prefix: "/api/hotel-setup",
      repository: options.propertySetupDraftCommandRepository,
    });
  }
  if (options.bookingPublication) {
    app.register(registerBookingPublicationRoutes, {
      prefix: "/api/hotel-setup",
      ...options.bookingPublication,
    });
  }
  if (options.financePaymentSetup) {
    app.register(registerFinancePaymentReadinessRoutes, {
      prefix: "/api",
      ...options.financePaymentSetup,
      refreshPublicPage: options.publicPageRefresh,
      bookingPublicationRefresh: options.bookingPublicationRefresh,
    });
  }
  if (options.identityPrivacyRepository) {
    app.register(registerIdentityPrivacyRoutes, {
      prefix: "/api/identity",
      repository: options.identityPrivacyRepository,
      allowedOrigins: options.identityPrivacyAllowedOrigins,
      clientAddressKey: options.identityPrivacyClientAddressKey,
    });
  }
  if (options.identityLifecycleCommandBus) {
    app.register(registerIdentityAdminUserRoutes, {
      prefix: "/api/identity/admin",
      lifecycleCommandBus: options.identityLifecycleCommandBus,
      readRepository: options.identityAdminUsersReadRepository,
      ...options.identityAdminUsers,
    });
  }
  if (options.staffInvitations) {
    app.register(registerStaffInvitationRoutes, {
      prefix: "/api/identity/staff",
      ...options.staffInvitations,
    });
  }
  app.register(registerBookingRoutes, {
    prefix: "/api/booking",
    addonItemsRepository: options.bookingAddonItemsRepository,
    promoCodesRepository: options.bookingPromoCodesRepository,
    dashboardMetricsReadPort: options.bookingDashboardMetricsReadPort,
    propertyAccessRepository: options.bookingPropertyAccessRepository,
    reservationsRepository: options.bookingReservationsRepository,
    settingsRepository: options.bookingSettingsRepository,
    settingsWriteRepository: options.bookingSettingsWriteRepository,
    bookingAcceptanceSettings: options.bookingAcceptanceSettings,
    sameDayBookingSettings: options.sameDayBookingSettings,
    ownsSameDayBookingSettings: !options.pmsOperationsRepository,
    publicBookabilityPublisher: options.publicBookabilityPublisher,
    bookingPublicationRefresh: options.bookingPublicationRefresh,
    publicPageRefresh: options.publicPageRefresh,
    inventoryPublicOfferProjector: options.pmsInventoryPublicOfferProjector,
    customDomainRepository: options.bookingCustomDomainRepository,
    customDomainVerifier: options.bookingCustomDomainVerifier,
    changeRequestRepository: options.bookingChangeRequestRepository,
  });
  if (options.bookingGuestChoices)
    app.register(registerBookingGuestChoiceRoutes, {
      prefix: "/api/booking",
      ...options.bookingGuestChoices,
      refreshPublicPage: options.publicPageRefresh,
      bookingPublicationRefresh: options.bookingPublicationRefresh,
    });
  if (options.bookingLocationMap)
    app.register(registerBookingLocationMapRoutes, {
      prefix: "/api/booking",
      ...options.bookingLocationMap,
    });
  if (options.bookingRoomSorting)
    app.register(registerBookingRoomSortingRoutes, {
      prefix: "/api/booking",
      ...options.bookingRoomSorting,
    });
  if (options.partnerConnections) {
    app.register(registerPartnerApiRoutes, {
      prefix: "/partner",
      repository: options.partnerConnections.repository,
      promoCodes: options.partnerConnections.promoCodes,
      bookings: options.partnerConnections.bookings,
    });
    app.register(registerPartnerConnectionRoutes, {
      prefix: "/api/booking",
      repository: options.partnerConnections.repository,
      propertyAccessRepository: options.partnerConnections.propertyAccessRepository,
    });
  }
  if (options.accountBookingPage)
    app.register(registerAccountBookingPageRoutes, {
      prefix: "/api/booking",
      ...options.accountBookingPage,
    });
  if (options.bookingHostNotifications)
    app.register(registerBookingHostNotificationRoutes, {
      prefix: "/api/booking",
      ...options.bookingHostNotifications,
    });
  if (options.bookingGuestPolicy) {
    app.register(registerBookingGuestPolicyRoutes, {
      prefix: "/api/booking",
      ...options.bookingGuestPolicy,
    });
  }
  if (options.bookingHostActions && options.auth) {
    app.register(registerBookingHostActionRoutes, {
      prefix: "/api/pms",
      actions: options.bookingHostActions,
      propertyAccessRepository: options.auth.propertyAccessRepository,
      allowedOrigins: options.pmsOperationsAllowedOrigins,
    });
  }
  if (options.pmsConfirmationEmails && options.auth) {
    app.register(registerPmsConfirmationEmailRoutes, {
      prefix: "/api/pms",
      emails: options.pmsConfirmationEmails,
      propertyAccessRepository: options.auth.propertyAccessRepository,
      allowedOrigins: options.pmsOperationsAllowedOrigins,
    });
  }
  if (
    options.pmsOperationsRepository &&
    options.bookingChangeRequestRepository &&
    options.auth?.propertyAccessRepository
  ) {
    app.register(registerPmsBookingChangeRequestRoutes, {
      prefix: "/api/pms",
      repository: options.bookingChangeRequestRepository,
      propertyAccessRepository: options.auth.propertyAccessRepository,
      allowedOrigins: options.pmsOperationsAllowedOrigins ?? [],
    });
  }
  if (options.pmsOperationsRepository) {
    app.register(registerPmsOperationsRoutes, {
      prefix: "/api/pms",
      repository: options.pmsOperationsRepository,
      propertyAccessRepository: options.auth?.propertyAccessRepository,
      checkoutChargeMarkPaidFreezeEnabled: options.pmsCheckoutChargeMarkPaidFreezeEnabled,
      commandRepository: options.pmsOperationsCommandRepository,
      roomClosureRepository: options.pmsRoomClosureRepository,
      linkedInventoryGroupCommandRepository: options.pmsLinkedInventoryGroupCommandRepository,
      inventoryPublicOfferProjector: options.pmsInventoryPublicOfferProjector,
      bookingGuestPiiPort: options.bookingGuestPiiPort,
      allowedOrigins: options.pmsOperationsAllowedOrigins,
      propertyPlanReadRepository: options.propertyPlanReadRepository,
      bookingAcceptanceSettings: options.bookingAcceptanceSettings,
      sameDayBookingSettings: options.sameDayBookingSettings,
      roomAssignmentSettings: options.pmsRoomAssignmentSettings,
      roomAssignmentHistory: options.pmsRoomAssignmentHistory,
      inboxAssistancePort: options.pmsInboxAssistancePort,
      inboxReadPort: options.pmsInboxReadPort,
      inboxConciergePort: options.pmsInboxConciergePort,
      inboxMarkReadPort: options.pmsInboxMarkReadPort,
      inboxProviderActionPort: options.pmsInboxProviderActionPort,
      inboxQuickReplyPort: options.pmsInboxQuickReplyPort,
      inboxReplyPort: options.pmsInboxReplyPort,
      inboxReplyDraftPort: options.pmsInboxReplyDraftPort,
      inboxSendingEnabled: options.pmsInboxSendingEnabled,
      inboxStartDirectEmailPort: options.pmsInboxStartDirectEmailPort,
      inboxBookingConversationPort: options.pmsInboxBookingConversationPort,
      inboxTriagePort: options.pmsInboxTriagePort,
      inboxStaffCommandPort: options.pmsInboxStaffCommandPort,
      publicBookabilityPublisher: options.publicBookabilityPublisher,
    });
  }
  if (options.pmsCalendarAutoOpenSettings && options.auth) {
    app.register(registerPmsCalendarAutoOpenRoutes, {
      prefix: "/api/pms",
      settings: options.pmsCalendarAutoOpenSettings,
      propertyAccessRepository: options.auth.propertyAccessRepository,
      allowedOrigins: options.pmsOperationsAllowedOrigins,
      refreshCalendar: options.pmsOperatingCalendarRefresh,
    });
  }
  if (options.pmsRoomPublication) {
    app.register(registerPmsRoomPublicationRoutes, {
      prefix: "/api/pms",
      ...options.pmsRoomPublication,
    });
  }
  if (options.channexOfferPreview)
    app.register(registerChannexOfferPreviewRoutes, {
      prefix: "/api/pms",
      ...options.channexOfferPreview,
    });
  if (options.replacementPricing)
    app.register(registerReplacementPricingRoutes, {
      prefix: "/api/pms",
      ...options.replacementPricing,
    });
  if (options.pmsPricing) {
    app.register(registerPmsPricingRoutes, {
      prefix: "/api/pms",
      ...options.pmsPricing,
      currencyCommandPort: options.hotelSetupCurrencyCommandPort,
      propertyAccessRepository: options.auth?.propertyAccessRepository,
    });
  }
  if (options.pmsRecurringPricing) {
    app.register(registerPmsRecurringPricingRoutes, {
      prefix: "/api/pms",
      ...options.pmsRecurringPricing,
    });
  }
  if (options.pmsMandatoryChargeConfirmation) {
    app.register(registerPmsMandatoryChargeConfirmationRoutes, {
      prefix: "/api/pms",
      ...options.pmsMandatoryChargeConfirmation,
    });
  }
  if (options.pmsOperatingCalendar) {
    app.register(registerPmsOperatingCalendarRoutes, {
      prefix: "/api/pms",
      ...options.pmsOperatingCalendar,
    });
  }
  if (options.pmsRoomSetup) {
    app.register(registerPmsRoomFactsRoutes, {
      prefix: "/api/pms/setup",
      ...options.pmsRoomSetup.facts,
    });
    app.register(registerPmsPhysicalRoomUnitRoutes, {
      prefix: "/api/pms/setup",
      ...options.pmsRoomSetup.physicalUnits,
    });
  }
  if (options.pmsPhysicalRoomManagement) {
    app.register(registerPmsPhysicalRoomManagementRoutes, {
      prefix: "/api/pms",
      ...options.pmsPhysicalRoomManagement,
    });
  }
  if (options.pmsPhysicalRoomOperationalLabels) {
    app.register(registerPmsPhysicalRoomOperationalLabelRoutes, {
      prefix: "/api/pms",
      ...options.pmsPhysicalRoomOperationalLabels,
    });
  }
  app.register(registerPmsManualBookingCapabilityRoutes, {
    prefix: "/api/pms",
    propertyAccessRepository: options.auth?.propertyAccessRepository,
  });
  if (options.pmsManualBookingPreview) {
    app.register(registerPmsManualBookingPreviewRoutes, {
      prefix: "/api/pms",
      ...options.pmsManualBookingPreview,
      propertyAccessRepository: options.auth?.propertyAccessRepository,
    });
  }
  if (options.pmsManualBookingCreate) {
    app.register(registerPmsManualBookingCreateRoutes, {
      prefix: "/api/pms",
      ...options.pmsManualBookingCreate,
      propertyAccessRepository: options.auth?.propertyAccessRepository,
    });
  }
  if (options.pmsModuleActivationRepository) {
    app.register(registerPmsModuleActivationRoutes, {
      prefix: "/api/pms",
      ...(options.hotelSetupFeatureHubCommands
        ? {
            // VAY-2056: the retired private service's Owner-only registration, on the ordinary login.
            repository: {
              ...options.pmsModuleActivationRepository,
              updateFinancials: options.hotelSetupFeatureHubCommands.updateFinancials,
            },
            requireOwnerSession: true,
            financialsSetupComplete:
              options.pmsModuleActivationRepository.isFinancialsSetupComplete?.bind(
                options.pmsModuleActivationRepository,
              ),
          }
        : { repository: options.pmsModuleActivationRepository }),
      allowedOrigins: options.pmsOperationsAllowedOrigins,
      financialsActivationPropertyIds: options.financialsActivationPropertyIds,
      propertyAccessRepository: options.auth?.propertyAccessRepository,
    });
  }
  if (options.pmsNavigationModuleRepository && options.auth) {
    app.register(registerPmsNavigationModuleRoutes, {
      prefix: "/api/pms",
      repository: options.pmsNavigationModuleRepository,
      propertyAccessRepository: options.auth.propertyAccessRepository,
      allowedOrigins: options.pmsOperationsAllowedOrigins,
    });
  }
  if (options.pmsGuestRegistrationRepository && options.auth) {
    app.register(registerPmsGuestRegistrationRoutes, {
      prefix: "/api/pms",
      repository: options.pmsGuestRegistrationRepository,
      propertyAccessRepository: options.auth.propertyAccessRepository,
      allowedOrigins: options.pmsOperationsAllowedOrigins,
    });
  }
  if (options.pmsGuestProfileRepository && options.auth) {
    app.register(registerPmsGuestProfileRoutes, {
      prefix: "/api/pms",
      repository: options.pmsGuestProfileRepository,
      propertyAccessRepository: options.auth.propertyAccessRepository,
      allowedOrigins: options.pmsOperationsAllowedOrigins,
    });
  }
  if (options.pmsCheckinSettingsRepository && options.auth) {
    app.register(registerPmsCheckinSettingsRoutes, {
      prefix: "/api/pms",
      repository: options.pmsCheckinSettingsRepository,
      propertyAccessRepository: options.auth.propertyAccessRepository,
      allowedOrigins: options.pmsOperationsAllowedOrigins,
    });
  }
  if (options.pmsGuestStayTimesRepository && options.auth) {
    app.register(registerPmsGuestStayTimesRoutes, {
      prefix: "/api/pms",
      repository: options.pmsGuestStayTimesRepository,
      propertyAccessRepository: options.auth.propertyAccessRepository,
      allowedOrigins: options.pmsOperationsAllowedOrigins ?? [],
    });
  }
  if (options.bookingModuleRepository && options.auth) {
    app.register(registerPmsBookingModuleRoutes, {
      prefix: "/api/pms",
      repository: options.bookingModuleRepository,
      propertyAccessRepository: options.auth.propertyAccessRepository,
      allowedOrigins: options.pmsOperationsAllowedOrigins,
    });
  }
  if (options.pmsReviewRepository) {
    app.register(registerPmsReviewRoutes, {
      prefix: "/api/pms",
      repository: options.pmsReviewRepository,
      propertyAccessRepository: options.auth?.propertyAccessRepository,
    });
  }
  if (options.pmsChannexManagement) {
    app.register(registerPmsChannexManagementRoutes, {
      prefix: "/api/pms",
      propertyAccessRepository: options.auth?.propertyAccessRepository,
      ...options.pmsChannexManagement,
    });
  }
  if (options.financeRepository) {
    const financePublicHotelProfileRepository =
      options.financePublicHotelProfileRepository ?? options.publicHotelProfileRepository;
    app.register(registerFinanceRoutes, {
      prefix: "/api",
      repository: options.financeRepository,
      propertyAccessRepository: options.auth?.propertyAccessRepository,
      publicBookabilityPublisher: options.publicBookabilityPublisher,
      xenditBankValidator: options.financeXenditBankValidator,
      publicHotelPropertyResolver: options.financePublicHotelPropertyResolver,
      publicHotelProfileRepository: financePublicHotelProfileRepository,
      closePublicHotelProfileRepository:
        Boolean(options.financePublicHotelProfileRepository) &&
        options.financePublicHotelProfileRepository !== options.publicHotelProfileRepository,
    });
  } else if (options.pmsFinanceCompatibilityRepository) {
    app.register(registerPmsFinanceCompatibilityRoutes, {
      prefix: "/api",
      repository: options.pmsFinanceCompatibilityRepository,
      propertyAccessRepository: options.auth?.propertyAccessRepository,
    });
  }
  if (options.financeSubscriptionService) {
    app.register(registerFinanceSubscriptionRoutes, {
      prefix: "/api",
      service: options.financeSubscriptionService,
      propertyAccessRepository: options.auth?.propertyAccessRepository,
    });
  }
  if (options.financeOtaCommissionSettingsRepository) {
    app.register(registerOtaSettings, {
      prefix: "/api",
      repository: options.financeOtaCommissionSettingsRepository,
      propertyAccessRepository: options.auth?.propertyAccessRepository,
    });
  }
  if (options.financeExpenses) {
    app.register(registerFinanceExpenseRoutes, {
      prefix: "/api",
      ...options.financeExpenses,
      propertyAccessRepository:
        options.auth?.propertyAccessRepository ?? options.financeExpenses.propertyAccessRepository,
    });
  }
  if (options.financeFolios) {
    app.register(registerFinanceFolioRoutes, {
      prefix: "/api",
      ...options.financeFolios,
      propertyAccessRepository:
        options.auth?.propertyAccessRepository ?? options.financeFolios.propertyAccessRepository,
    });
  }
  if (options.financeRevenue) {
    app.register(registerFinanceRevenueRoutes, {
      prefix: "/api",
      ...options.financeRevenue,
      propertyAccessRepository:
        options.auth?.propertyAccessRepository ?? options.financeRevenue.propertyAccessRepository,
    });
  }
  if (options.financeDashboard) {
    app.register(registerFinanceDashboardRoutes, {
      prefix: "/api",
      ...options.financeDashboard,
      propertyAccessRepository:
        options.auth?.propertyAccessRepository ?? options.financeDashboard.propertyAccessRepository,
    });
  }
  if (options.financeProfitLoss) {
    app.register(registerFinanceProfitLossRoutes, {
      prefix: "/api",
      ...options.financeProfitLoss,
      propertyAccessRepository:
        options.auth?.propertyAccessRepository ??
        options.financeProfitLoss.propertyAccessRepository,
    });
  }
  if (options.financeBankTransfer) {
    app.register(registerFinanceBankTransferRoutes, {
      prefix: "/api",
      publicBookabilityPublisher: options.publicBookabilityPublisher,
      ...options.financeBankTransfer,
      propertyAccessRepository: options.auth?.propertyAccessRepository,
    });
  }
  if (options.financePayoutDestination) {
    app.register(registerFinancePayoutDestinationRoutes, {
      prefix: "/api",
      publicBookabilityPublisher: options.publicBookabilityPublisher,
      ...options.financePayoutDestination,
      propertyAccessRepository: options.auth?.propertyAccessRepository,
    });
  }
  // VAY-2584: the hotel owner's own payout statement, only while vayada Payment is switched on.
  if (options.financePayoutStatement) {
    app.register(registerFinancePayoutStatementRoutes, {
      prefix: "/api",
      ...options.financePayoutStatement,
      propertyAccessRepository: options.auth?.propertyAccessRepository,
    });
  }
  // VAY-2442 P5: vayada Payment payouts for Vayada staff, only while the switch is on.
  if (options.vayadaPaymentPayouts) {
    app.register(registerVayadaPaymentPayoutRoutes, {
      prefix: "/api",
      ...options.vayadaPaymentPayouts,
    });
  }
  if (options.financePaymentWindows) {
    app.register(registerFinancePaymentWindowsRoutes, {
      prefix: "/api",
      ...options.financePaymentWindows,
      propertyAccessRepository: options.auth?.propertyAccessRepository,
    });
  }
  if (options.platformContactIntake) {
    app.register(registerPlatformContactIntakeRoutes, {
      prefix: "/api",
      ...options.platformContactIntake,
    });
  }
  app.register(registerPlatformAdminDashboardRoutes, {
    prefix: "/api/platform/admin",
    repository: options.platformAdminDashboardRepository,
    smokeRecovery: options.platformAdminSmokeRecovery,
  });
  if (options.platformPropertyLifecycle) {
    app.register(registerPlatformPropertyLifecycleRoutes, {
      prefix: "/api/platform/admin",
      ...options.platformPropertyLifecycle,
    });
  }
  if (options.platformPropertySlug) {
    app.register(registerPlatformPropertySlugRoutes, {
      prefix: "/api/platform/admin",
      ...options.platformPropertySlug,
    });
  }
  if (options.platformAiBudgets) {
    app.register(registerPlatformAiBudgetRoutes, {
      prefix: "/api/platform/admin",
      ...options.platformAiBudgets,
    });
  }
  if (options.platformAiSwitches) {
    app.register(registerPlatformAiSwitchRoutes, {
      prefix: "/api/platform/admin",
      ...options.platformAiSwitches,
    });
  }
  if (options.platformConciergeGuestChats) {
    app.register(registerPlatformConciergeGuestChatRoutes, {
      prefix: "/api/platform/admin",
      ...options.platformConciergeGuestChats,
    });
  }
  if (options.platformMedia) {
    app.register(registerPlatformMediaRoutes, {
      prefix: "/api/media",
      ...options.platformMedia,
    });
  }
  if (options.pmsInboxAttachmentMedia && options.auth?.propertyAccessRepository) {
    app.register(registerPmsInboxAttachmentMediaRoutes, {
      prefix: "/api/media",
      ...options.pmsInboxAttachmentMedia,
      propertyAccessRepository: options.auth.propertyAccessRepository,
    });
  }

  return app;
}

function registerBrowserCors(app: FastifyInstance, allowedOrigins: string[]): void {
  const allowedOriginSet = new Set(allowedOrigins);
  if (allowedOriginSet.size === 0) return;

  app.addHook("onRequest", async (request, reply) => {
    const origin = request.headers.origin;
    if (!origin || !allowedOriginSet.has(origin)) return;

    reply
      .header("Vary", "Origin")
      .header("Access-Control-Allow-Origin", origin)
      .header("Access-Control-Allow-Credentials", "true")
      .header(
        "Access-Control-Allow-Headers",
        request.headers["access-control-request-headers"] ??
          "authorization,content-type,x-hotel-id,x-vayada-csrf",
      )
      .header("Access-Control-Allow-Methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS")
      .header("Access-Control-Max-Age", "600");

    if (request.method === "OPTIONS") {
      return reply.code(204).send();
    }
  });
}
