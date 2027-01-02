import { createChannexInboxProviderActions } from "./integrations/channexInboxProviderActions.js";
import { createReplacementPricingPublicationReader } from "./domains/replacementPricingPublicationReader.js";
import { createBookingGuestChoicePublicationReader } from "./domains/bookingGuestChoicePublication.js";
import { createBookingGuestChoiceStore } from "./domains/bookingGuestChoiceStore.js";
import { createBookingGuestTermsStore } from "./domains/bookingGuestTermsStore.js";
import { channexFreeRoomsFirst } from "./domains/channexFreeRoomsFirst.js";
import { channexOfferAutoUpdateCovers } from "./domains/channexOfferAutoUpdate.js";
import { dispatchNextChannexClosedUpload } from "./domains/channexNextClosedUpload.js";
import { advancePublishedChannexOfferCreates } from "./domains/channexPublishedOfferCreate.js";
import { channexExcludedIds } from "./domains/channexOwnershipGate.js";
import { channexOwnedIds, createChannexOwnedHotels } from "./channexOwnedHotels.js";
import { createPgChannexAriSchedule } from "./jobs/pmsChannexAriSchedule.js";
import { activatePublishedChannexOffers } from "./domains/replacementPricingOfferOwners.js";
import { reconcilePendingChannexUploads } from "./domains/channexPendingUploadReconciliation.js";
import {
  prepareNextChannexOfferAriDelivery,
  reconcilePendingChannexOfferAriDeliveries,
} from "./domains/channexOfferAriDelivery.js";
import { prepareNextChannexRoomAvailabilityDispatch } from "./domains/channexRoomAvailabilityCoordinator.js";
import { reconcilePendingChannexRoomAvailability } from "./domains/channexPendingRoomAvailabilityReconciliation.js";
import { reconcilePendingChannexRoomAvailabilityBatch } from "./domains/channexRoomAvailabilityBatch.js";
import { readChannexOfferPreview } from "./domains/channexOfferPreviewReader.js";
import { createReplacementPricingCommands } from "./domains/replacementPricingCommands.js";
import { createPublicPricingDisplayPool } from "./domains/publicPricingDisplayPool.js";
import { externalBookingChanges } from "./integrations/externalBookingChanges.js";
import { createAirbnbAlterationRuntime } from "./airbnbAlterationRuntime.js";
import { airbnbImportPrepare, createAirbnbImportRuntime } from "./airbnbImportRuntime.js";
import { createPgConciergeGuestDeletion } from "./concierge/guestDeletion.js";
import { closeConciergeOnShutdown, createConciergeRuntime } from "./concierge/runtime.js";
import { createPgPmsRoomClosureRepository } from "./domains/pmsRoomClosureCommandRepository.js";
import { createPgPreparedImportRepository } from "./domains/preparedHotelImportRepository.js";
import {
  createPricingFreshnessAlertStore,
  createPricingPublicationFreshnessAlert,
  pricingFreshnessResults,
  readChannexConnectedHotels,
  readPropertyNames,
  readChannexOfferSyncProblems,
  readPricingPublicationFreshness,
  summarizePricingPublicationFreshness,
} from "./domains/pricingPublicationFreshness.js";
import {
  checkBookingPage,
  createBookingPageAlert,
  createBookingPageAlertStore,
  listLiveBookingPages,
  listResult,
} from "./domains/bookingPageCheck.js";
import {
  createDeliveryCheckAlert,
  createDeliveryCheckAlertStore,
  deliveryCheckResults,
  readDeliveryProblems,
} from "./domains/deliveryCheck.js";
import {
  createPlanFeeAlert,
  createPlanFeeAlertStore,
  readPlanFeeHotels,
} from "./domains/planFeeCheck.js";
import {
  republishPricingAfterCommit,
  republishPricingAfterPaymentChanges,
} from "./domains/pricingPaymentRepublish.js";
import { createNoShowReportingStore } from "./domains/pmsNoShowReporting.js";
import { runNoShowReport } from "./jobs/pmsNoShowReporting.js";
import { withPmsHostDateCredit } from "./domains/pmsHostDateAmendment.js";
import { createFinanceHostBookingPayments } from "./domains/financeHostBookingPayments.js";
import { createBookingHostActions } from "./domains/bookingHostActions.js";
import { targetBookingHostActionGuards } from "./domains/bookingHostActionGuards.js";
import { createPmsConfirmationEmails } from "./domains/pmsConfirmationEmails.js";
import { createBankTransferBookingOperations } from "./domains/financeBankTransferBooking.js";
import {
  createPgIdentityRepository,
  createPgStaffInvitationAcceptanceRepository,
  createPgStaffInvitationJoinRepository,
  createPgStaffInvitationDeliveryRepository,
  createPgStaffInvitationRepository,
  createPgTeamRoleRepository,
  createPgStaffRemovalJobRepository,
  createStaffInvitationDeliveryCoordinator,
  createStaffRemovalCoordinator,
  createWorkOSVerifier,
  verifyAdminTransferProof,
} from "@vayada/backend-auth";
import {
  createAuthorizationResolver,
  createPgEntitlementRepository,
  createPgPropertyAccessRepository,
  createPgRolePermissionRepository,
} from "@vayada/backend-authorization";
import {
  createBookingDesignReadinessProvider,
  createBookingMandatoryChargeConfirmationEvidenceAdapter,
} from "@vayada/domain-booking";
import { createHotelMediaResolutionPort } from "@vayada/domain-hotels";
import pg from "pg";
import { createHmac, randomUUID } from "node:crypto";

import { buildApp, PRODUCTION_TRUST_PROXY, type ApiAuthOptions } from "./app.js";
import { createOrdinaryHotelSetupLogoRuntime } from "./hotelSetupLogoRuntime.js";
import {
  createOrdinaryHotelSetupActivation,
  createOrdinaryHotelSetupProfileCommand,
  isHotelLive,
} from "./platform/hotelSetupProfileWriter.js";
import { createOrdinaryHotelSetupLaunchSettingsCommand } from "./hotelSetupLaunchSettingsRepository.js";
import { createOrdinaryHotelSetupFeatureHubCommands } from "./hotelSetupFeatureHubOrdinary.js";
import {
  type ApiConfig,
  channexClaimedAriScope,
  channexClaimedScope,
  channexConnectionOnlyScope,
  loadConfig,
  replacementPricingManualPaymentMethods,
  stripeSubscriptionRuntimeEnabled,
  vayadaPaymentLiveFor,
  vayadaPaymentManageableFor,
  vayadaPaymentOpenFor,
} from "./config.js";
import { createPgBookingDesignCatalogEvidenceRepository } from "./domains/bookingDesignCatalogEvidenceRepository.js";
import { createPgBookingDesignRepository } from "./domains/bookingDesignRepository.js";
import { createBookingGuestPolicyCatalogCurrentOwnerEvidenceAdapter } from "./domains/bookingGuestPolicyCatalogCurrentOwnerEvidence.js";
import { createPgBookingGuestPolicyCatalogProjectionPort } from "./domains/bookingGuestPolicyCatalogProjection.js";
import { createBookingGuestPolicyCurrentOwnerEvidenceAdapter } from "./domains/bookingGuestPolicyCurrentOwnerEvidence.js";
import { createBookingGuestPolicyLivePageRefresh } from "./domains/bookingGuestPolicyLivePageRefresh.js";
import { catchUpLiveBookingPages } from "./domains/bookingLivePageCatchUp.js";
import { createBookingGuestPolicyProjectionHandler } from "./domains/bookingGuestPolicyProjectionHandler.js";
import { createBookingGuestPolicyOutboxProjector } from "./domains/bookingGuestPolicyProjectionRuntime.js";
import { startBookingGuestPolicyProjectionWorker } from "./domains/bookingGuestPolicyProjectionWorker.js";
import { createPgBookingGuestPolicyRepository } from "./domains/bookingGuestPolicyRepository.js";
import { createBookingGuestPolicyProductionApplication } from "./domains/bookingGuestPolicyProductionRuntime.js";
import { createPgBookingGuestPolicyScopeAuthorizationPort } from "./domains/bookingGuestPolicyScopeAuthorization.js";
import { createPgHotelCatalogCurrentOwnerEvidencePorts } from "./domains/hotelCatalogCurrentOwnerEvidence.js";
import { createPgHotelCatalogStep1Repository } from "./domains/hotelCatalogStep1Repository.js";
import { createPgFinanceOtaCommissionRuleRepository } from "./domains/financeOtaCommissionRuleRepository.js";
import { createBankTransferCodec } from "./domains/financeBankTransferCodec.js";
import { createBankTransferRepository } from "./domains/financeBankTransferRepository.js";
import { createPayoutDestinationCodec } from "./domains/financePayoutDestinationCodec.js";
import { createPayoutDestinationRepository } from "./domains/financePayoutDestinationRepository.js";
import { createVayadaPaymentPayoutRepository } from "./domains/vayadaPaymentPayouts.js";
import { createPaymentMethodWindowsRepository } from "./domains/pricingPaymentWindows.js";
import { createPgFinanceExpenseCategoryRepository } from "./domains/financeExpenseCategoryRepository.js";
import { createPgFinanceManualExpenseRepository } from "./domains/financeManualExpenseRepository.js";
import { createPgFinanceRecurringExpenseRuleRepository } from "./domains/financeRecurringExpenseRuleRepository.js";
// prettier-ignore
import { createPgFinanceExpensePropertyContextReadPort, createPgFinanceExpenseReadModel } from "./domains/financeExpenseReadModel.js";
import { createPgFinanceRevenueAddonFacts } from "./domains/financeRevenueAddonFacts.js";
import { createFinanceRevenueReadModel } from "./domains/financeRevenueReadModel.js";
import { createPgFinanceRevenueRoomFacts } from "./domains/financeRevenueRoomFacts.js";
import { createPgFinanceDashboardFacts } from "./domains/financeDashboardFacts.js";
import { createFinanceDashboardReadModel } from "./domains/financeDashboardReadModel.js";
import { createPgFinanceProfitLossFacts } from "./domains/financeProfitLossFacts.js";
import { createFinanceProfitLossReadModel } from "./domains/financeProfitLossReadModel.js";
import { createPgFinanceFolioCommandRepository } from "./domains/financeFolioCommandRepository.js";
import {
  createKmsFinanceFolioExportSearchDigest,
  createPgFinanceFolioExportJobRepository,
} from "./domains/financeFolioExportRepository.js";
import { createAwsFinanceFolioKms } from "./domains/financeFolioKms.js";
import { createPgFinanceFolioReadRepository } from "./domains/financeFolioReadRepository.js";
import {
  createKmsFinanceFolioRecipientDecoder,
  createKmsFinanceFolioRecipientEncoder,
} from "./domains/financeFolioRecipientCodec.js";
import { fetchGuardedImage } from "./platform/guardedImageFetch.js";
import { createPropertyMediaFromBytes } from "./routes/platformMedia.js";
import type { RoomPhotoImports } from "./routes/pmsRoomPublication.js";
import { createPgHotelMediaResolutionPort } from "./platform/hotelMediaResolver.js";
import { createPgBookingWebEventSink } from "./platform/bookingWebEvents.js";
import { createTargetBookingDashboardMetricsReadPort } from "./platform/bookingDashboard.js";
import { createTargetBookingGuestPiiPort } from "./platform/bookingGuestPii.js";
import { createS3FinanceFolioExportArtifactWriter } from "./platform/financeFolioExportArtifacts.js";
import { createPgIdentityLifecycleCommandBus } from "./platform/identityLifecycle.js";
import { createTargetPublicBookabilityPublicationCommandPort } from "./platform/publicBookabilityPublication.js";
import { createPgProductAuditSink } from "./platform/productAudit.js";
import { createPgAuthSessionHandoffRepository } from "./platform/authSessionHandoffs.js";
import { createTargetBookingReservationsReadRepository } from "./platform/bookingReservations.js";
import { createPgProviderWebhookStore } from "./platform/providerWebhooks.js";
import { composePlatformMediaRuntime } from "./platform/platformMediaRuntime.js";
import { createWorkOSAuthKitClient } from "./platform/workosAuthKit.js";
import { createWorkOSStaffInvitationProvider } from "./platform/workosStaffInvitations.js";
import { createWorkOSStaffRemovalProvider } from "./platform/workosStaffRemoval.js";
import { startAdminRoleWorker } from "./platform/adminRoleWorker.js";
import { createWorkOSAdminRoleProvider } from "./platform/workosAdminRoleProvider.js";
import { createAdminTransferCoordinator } from "./platform/adminTransferCoordinator.js";
import { createWorkOSAdminReauthentication } from "./platform/workosAdminReauthentication.js";
import { startStaffRemovalWorker } from "./platform/staffRemovalWorker.js";
import { startReplacedInvitationRevocationWorker } from "./platform/replacedInvitationRevocationWorker.js";
import { installPostgresPoolRuntime } from "./platform/postgresRuntime.js";
import { createPostgresSaturationAlert } from "./platform/postgresSaturationAlert.js";
import {
  createPgWorkosWebhookStore,
  createWorkosWebhookVerifier,
} from "./platform/workosWebhooks.js";
import { createPublicRuntimeRepositories } from "./publicRuntime.js";
import { createTargetPmsOperationsCommandRepository } from "./domains/pmsOperationsCommandRepository.js";
import { createPgPmsLinkedInventoryGroupCommandRepository } from "./domains/pmsLinkedInventoryGroupRepository.js";
import { createPgPmsInboxAttachmentMediaReadPort } from "./domains/pmsInboxAttachmentMedia.js";
import { createPmsInboxProductionRuntime } from "./domains/pmsInboxProductionRuntime.js";
import { createTargetBookingAcceptanceSettingsPort } from "./domains/bookingAcceptanceSettings.js";
import { createTargetSameDayBookingSettingsPort } from "./domains/sameDayBookingSettings.js";
import { createTargetPmsInventoryPublicOfferProjection } from "./domains/pmsInventoryPublicOfferProjection.js";
import { createTargetPmsInventoryReservationPort } from "./domains/pmsInventoryReservation.js";
import { createTargetPmsRoomInventoryReadPort } from "./domains/pmsRoomInventoryReadModel.js";
import { createTargetPmsOperationsReadRepository } from "./domains/pmsOperationsReadModel.js";
import { createPgPmsChannexManagementReadRepository } from "./domains/pmsChannexManagementReadModel.js";
import { stagingAlertProperty } from "./domains/channexStagingAlertRecovery.js";
import { createPgPmsChannexManagementCommandPort } from "./domains/pmsChannexManagementCommandStore.js";
import { createPgPmsChannexIframeSessionPort } from "./domains/pmsChannexIframeSession.js";
import { createPgHotelSetupTrackCommandRepository } from "./domains/hotelSetupTrackCommandRepository.js";
import { createPgPropertySetupDraftCommandRepository } from "./domains/propertySetupDraftCommandRepository.js";
import { createPgPropertySetupDraftRepository } from "./domains/propertySetupDraftRepository.js";
import { createPgPropertyPlanReadRepository } from "./domains/propertyPlanReadModel.js";
import { createPgPmsRoomFactsReadModel } from "./domains/pmsRoomFactsReadModel.js";
import { createPgPmsRoomFactsCommandRepository } from "./domains/pmsRoomFactsCommandRepository.js";
import { createPmsRoomFactsVocabularyValidationPort } from "./domains/pmsRoomFactsVocabulary.js";
import { createPgPmsPhysicalRoomManagementRepository } from "./domains/pmsPhysicalRoomManagementRepository.js";
import { createPgPmsPhysicalRoomUnitReconcileRepository } from "./domains/pmsPhysicalRoomUnitReconcileRepository.js";
import { createPgPmsPhysicalRoomOperationalLabelRepository } from "./domains/pmsPhysicalRoomOperationalLabelRepository.js";
import {
  followRoomChangesInCalendar,
  refreshPmsOperatingCalendarRooms,
  repairPmsOperatingCalendarRooms,
  type PmsOperatingCalendarRoomRefreshPorts,
  type PmsRoomChangeCommand,
} from "./domains/pmsOperatingCalendarRoomRefresh.js";
import { createPmsRoomAmenityVocabularyValidationPort } from "./domains/pmsRoomAmenityVocabulary.js";
import { createPgPmsRoomPublicationCommandRepository } from "./domains/pmsRoomPublicationCommandRepository.js";
import { createPgPmsRoomPublicationReadModel } from "./domains/pmsRoomPublicationReadModel.js";
import { createPgPropertySetupFinanceOwnerScopePort } from "./domains/propertySetupFinanceOwnerScope.js";
import { createPgPropertySetupPmsOwnerRepository } from "./domains/propertySetupPmsOwnerRepository.js";
import { createPgPmsPricingReadModel } from "./domains/pmsPricingReadModel.js";
import { createPgPmsPricingCommandRepository } from "./domains/pmsPricingCommandRepository.js";
import {
  PMS_PRICING_CURRENCY_CAPABILITIES_PORT,
  PMS_PRICING_CURRENCY_CHANGE_FAIL_CLOSED_GUARD,
} from "./domains/pmsPricingCurrencyCapabilities.js";
import { createPgPmsManualBookingCommandRepository } from "./domains/pmsManualBookingCommandRepository.js";
import { createPmsManualBookingProductionCommandConfig } from "./domains/pmsManualBookingProductionRuntime.js";
import { createManualBookingPricingPublicationReader } from "./domains/pmsManualBookingTransactionalPricing.js";
import { createPmsRoomAssignmentOptimizationTriggerPort } from "./domains/pmsRoomAssignmentOptimizationTriggers.js";
import { createPgPmsRoomAssignmentSettingsPort } from "./domains/pmsRoomAssignmentSettings.js";
import { createPgPmsRoomAssignmentOptimizationHistoryPort } from "./domains/pmsRoomAssignmentOptimizationHistory.js";
import { createPgPmsCalendarAutoOpenSettingsRepository } from "./domains/pmsCalendarAutoOpenSettingsRepository.js";
import { createChannexSelfServeReadinessReader } from "./domains/channexSelfServeReadiness.js";
import {
  createChannexSelfServeGet,
  createChannexSelfServeSetup,
} from "./domains/channexSelfServeSetup.js";
import { readSelfServeUnplacedBookingAlerts } from "./domains/channexSelfServeBookingsStep.js";
import { selfServeAllows, type ChannexSelfServeHotels } from "./domains/channexSelfServeHotels.js";
import { createChannexSelfServeChannelsPort } from "./domains/channexSelfServeChannelsPort.js";
import { createSelfServePauseStoppedAlert } from "./domains/channexSelfServePauseAlert.js";
import { createChannexSelfServeChannelClient } from "./integrations/channexSelfServeChannelClient.js";
import { startChannexSelfServeSetupRunner } from "./jobs/channexSelfServeSetupRunner.js";
import { createPgPmsRecurringPricingReadModel } from "./domains/pmsRecurringPricingReadModel.js";
import { createPgPmsMandatoryChargeConfirmationReadModel } from "./domains/pmsMandatoryChargeConfirmationReadModel.js";
import { createPgPmsMandatoryChargeConfirmationCommandRepository } from "./domains/pmsMandatoryChargeConfirmationCommandRepository.js";
import {
  createPgHotelCatalogOperatingCalendarPropertyProfileEvidencePort,
  lockHotelCatalogOperatingCalendarPropertyProfileEvidence,
} from "./domains/hotelCatalogOperatingCalendarPropertyProfileEvidence.js";
import { createPgPmsOperatingCalendarReadModel } from "./domains/pmsOperatingCalendarReadModel.js";
import { createPmsOperatingCalendarProductionRuntime } from "./domains/pmsOperatingCalendarProductionRuntime.js";
import { createPgPmsInventoryMaterializationRepository } from "./domains/pmsInventoryMaterializationRepository.js";
import { createPgFinancePaymentReadinessReadModel } from "./domains/financePaymentReadinessReadModel.js";
import { createFinancePaymentSetupRuntime } from "./domains/financePaymentSetupRuntime.js";
import {
  createBookingPublicationProductionRuntime,
  startBookingPublicationWorker,
} from "./domains/bookingPublicationProductionRuntime.js";
import { runPendingPricingCardRefunds } from "./domains/pricingCardRefund.js";
import {
  createPricingCardReconciliationAlert,
  reconcilePricingCardPayments,
} from "./domains/pricingCardReconciliation.js";
import { createPricingCardReadinessReader } from "./domains/pricingCardReadiness.js";
import { createPricingGuestDisplayRateReader } from "./domains/pricingGuestDisplayRate.js";
import { createFinanceManualPaymentReadinessReader } from "./domains/financeManualPaymentReadiness.js";
import {
  createBookingStatusOwners,
  createBookingStatusReads,
} from "./domains/bookingStatusReads.js";
import { createTargetFinanceBillingConfigReadPort } from "./domains/financeBillingConfigReadModel.js";
import { createFinanceSubscriptionService } from "./domains/financeSubscriptionService.js";
import { createPgFinanceSubscriptionStore } from "./domains/financeSubscriptionStore.js";
import { createStripeFinanceSubscriptionProvider } from "./domains/stripeFinanceSubscriptions.js";
import { createStripeBookingPaymentProvider } from "./domains/stripeBookingPayments.js";
import { createVayadaPaymentRecordedMode } from "./domains/vayadaPaymentRecordedMode.js";
import { routeVayadaPaymentStripe } from "./domains/vayadaPaymentStripe.js";
import { handleVayadaPaymentWebhookEvent } from "./domains/vayadaPaymentWebhookEvents.js";
import { createStripeConnectProvider } from "./domains/stripeConnect.js";
import { createPgBookingSetupLifecycleStatusRepository } from "./domains/bookingSetupLifecycleStatusRepository.js";
import { createPropertySetupHotelCatalogStateProvider } from "./platform/propertySetupHotelCatalogState.js";
import { createPropertySetupBookingStateProvider } from "./platform/propertySetupBookingState.js";
import {
  createPropertySetupBookingGuestPolicyPmsCurrentOwnerEvidenceAdapter,
  createPropertySetupPmsStateProvider,
} from "./platform/propertySetupPmsState.js";
import { createPropertySetupFinanceStateProvider } from "./platform/propertySetupFinanceState.js";
import { createPropertySetupReviewLifecycleStateProvider } from "./platform/propertySetupReviewLifecycleState.js";
import { createPropertySetupRouteStateReadPort } from "./platform/propertySetupRouteState.js";
import {
  PLATFORM_MEDIA_CLEANUP_MAX_ATTEMPTS,
  platformMediaCleanupFailureLogEntries,
  runPlatformMediaCleanupJobs,
} from "./jobs/platformMediaCleanup.js";
import { startPmsInboxAssignmentReconciliationWorker } from "./jobs/pmsInboxAssignmentReconciliation.js";
import { startPmsInboxFollowUpReleaseWorker } from "./jobs/pmsInboxFollowUpRelease.js";
import {
  createPmsAcceptedPricingReservationWorker,
  startPmsAcceptedPricingReservationWorker,
} from "./domains/pmsAcceptedPricingReservationWorker.js";
import { createPgPmsInboxDeliveryStore } from "./jobs/pmsInboxDeliveryPg.js";
import { createPgPmsInboxDeliveryReceiptPort } from "./jobs/pmsInboxDeliveryReceipts.js";
import { relayPmsInboxDeliveryOutbox } from "./jobs/pmsInboxDeliveryOutbox.js";
import { startPmsInboxDeliveryWorker } from "./jobs/pmsInboxDeliveryWorker.js";
import { registerShutdownSignals } from "./platform/shutdown.js";
import {
  createPgBookingLifecycleStore,
  runBookingLifecycleSchedulerJobs,
} from "./jobs/bookingLifecycle.js";
import { runBankTransferPaymentReminders } from "./jobs/bankTransferPaymentReminders.js";
import {
  createResendBookingEmailDelivery,
  runBookingEmailDeliveryJobs,
} from "./jobs/bookingEmailDelivery.js";
import { runChannexReviewJobs } from "./jobs/channexReviews.js";
import { runChannexBookingJobs } from "./jobs/channexBookings.js";
import { runChannexFeedPulls } from "./jobs/channexFeedPull.js";
import { runChannexMessageJobs } from "./jobs/channexMessages.js";
import {
  CHANNEX_PRODUCTION_AVAILABILITY_PACING,
  CHANNEX_PRODUCTION_UPLOAD_PACING,
  createChannexManagementProvider,
} from "./integrations/channexManagement.js";
import { preflightChannexManagementWorker } from "./jobs/channexManagementWorkerStartup.js";
import { createChannexPropertyTimeZoneRead } from "./integrations/channexPropertyCutOff.js";
import { createChannexChannelManagerChannelReader } from "./integrations/channexChannelManagerChannels.js";
import { resolveChannexManagementDatabaseRouting } from "./channexManagementDatabaseRouting.js";
import { bootstrapPublishedChannexOffer } from "./integrations/channexPublishedOfferBootstrap.js";
import { runPmsInboxProviderActions } from "./jobs/pmsInboxProviderActions.js";
import { createChannexMessageDelivery } from "./integrations/channexMessageDelivery.js";
import { createResendPmsInboxDelivery } from "./integrations/resendPmsInboxDelivery.js";
import { createPgChannexManagementPlanPort } from "./integrations/channexManagementPlans.js";
import { runPmsChannexManagementWorkerOnce } from "./jobs/pmsChannexManagementWorker.js";
import { createPgPmsChannexManagementWorkerStore } from "./jobs/pmsChannexManagementWorkerStore.js";
import {
  createPgPmsCalendarAutoOpenWorkerStore,
  runPmsCalendarAutoOpenWorkerOnce,
} from "./jobs/pmsCalendarAutoOpenWorker.js";
import {
  createPgPmsCalendarAutoOpenSchedulerStore,
  runPmsCalendarAutoOpenScheduler,
} from "./jobs/pmsChannexScheduler.js";
import { createPmsChannexManagementTargetState } from "./jobs/pmsChannexManagementTargetState.js";
import {
  runFinanceSubscriptionNotificationJobs,
  runFinanceSubscriptionWebhookJobs,
} from "./jobs/financeSubscriptions.js";
import {
  assertFinanceExpenseWorkerBoundary,
  FINANCE_EXPENSE_WORKER_ROLE,
} from "./jobs/financeExpenseWorkerBoundary.js";
import {
  assertFinanceExportWorkerBoundary,
  FINANCE_EXPORT_WORKER_ROLE,
} from "./jobs/financeExportWorkerBoundary.js";
import { runFinanceExpenseGenerationCycle } from "./jobs/financeExpenseGeneration.js";
import { runFinanceFolioExportJobs } from "./jobs/financeFolioExport.js";
import { runFinanceStripeAccountCompensationJobs } from "./jobs/financeStripeAccountCompensation.js";
import {
  createPgPropertySetupDraftRetentionStore,
  startPropertySetupDraftRetentionWorker,
} from "./jobs/propertySetupDraftRetention.js";
import {
  createPgBookingWebEventRetentionStore,
  startBookingWebEventRetentionWorker,
} from "./jobs/bookingWebEventRetention.js";
import { createTargetPublicHotelProfileRepository } from "./routes/aiHotels.js";
import { createPgTargetBookingAddonItemsRepository } from "./routes/bookingAddonItems.js";
import { createPgTargetBookingPromoCodesRepository } from "./routes/bookingPromoCodes.js";
import { promotePulledChannexBookingRevision } from "./routes/providerWebhooks.js";
import {
  bookingPagePaymentSwitches,
  createTargetBookingWebCheckoutAdapter,
} from "./routes/bookingWebPublic.js";
import { createBookingWebDisplayRates } from "./routes/bookingWebExchangeRates.js";
import {
  createPgTargetBookingSettingsRepository,
  toLocalizationSettingsResponse,
} from "./routes/bookingSettings.js";
import {
  createDedicatedLockConnections,
  createHotelFirstRunRuntime,
} from "./domains/hotelFirstRunRuntime.js";
import { createHotelFirstRunStateReads } from "./domains/hotelFirstRunStateReads.js";
import { createPgHotelSetupChecklistRepository } from "./domains/hotelSetupChecklistRepository.js";
import { createPgHotelAccountAgreementsRepository } from "./domains/hotelAccountAgreementsRepository.js";
import { createPgPropertyListingSourceRepository } from "./domains/propertyListingSource.js";
import { createHotelSetupChecklistService } from "./domains/hotelSetupChecklistService.js";
import { createTargetBookingCustomDomainRepository } from "./routes/bookingCustomDomain.js";
import {
  createBookingCustomDomainVerifier,
  createCloudflareCustomHostnames,
  createCustomDomainDns,
} from "./domains/bookingCustomDomainVerification.js";
import {
  createGoogleMapsKeyWebsites,
  startMapsKeyWebsitesSync,
} from "./domains/googleMapsKeyWebsites.js";
import {
  createTargetFinancePropertySettingsRepository,
  createTargetFinancePublicHotelPropertyResolver,
  createXenditBankValidator,
} from "./routes/finance.js";
import { createPgPmsModuleActivationRepository } from "./routes/pmsModuleActivations.js";
import { createPgPmsNavigationModuleRepository } from "./routes/pmsNavigationModules.js";
import { createPgPmsGuestRegistrationRepository } from "./routes/pmsGuestRegistrations.js";
import { createPgPmsGuestProfileRepository } from "./routes/pmsGuestProfiles.js";
import { createPgPmsCheckinSettingsRepository } from "./routes/pmsCheckinSettings.js";
import { createPgPmsGuestStayTimesRepository } from "./routes/pmsGuestStayTimes.js";
import { createPgBookingModuleRepository } from "./routes/pmsBookingModules.js";
import { createPgBookingLocationMapRepository } from "./domains/bookingLocationMap.js";
import { createPgBookingRoomSortingRepository } from "./domains/bookingRoomSorting.js";
import { createPgPartnerConnectionsRepository } from "./domains/partnerConnections.js";
import { createPgPartnerBookingsRepository } from "./domains/partnerBookings.js";
import { createPgPartnerPromoCodesRepository } from "./domains/partnerPromoCodes.js";
import { runPartnerBookingSweep } from "./domains/partnerBookingUpdates.js";
import { deliverPartnerWebhooks, partnerJobPoolConfig } from "./domains/partnerWebhooks.js";
import { createPgAccountBookingPagesRepository } from "./domains/accountBookingPages.js";
import { createPgBookingHostNotificationsRepository } from "./domains/bookingHostNotifications.js";
import { createPgGuestReviewCommands } from "./domains/pmsGuestReviews.js";
import { createChannexGuestReviews } from "./integrations/channexGuestReviews.js";
import { createPgReviewReplyCommands } from "./domains/pmsReviewReplies.js";
import { createChannexReviewReplies } from "./integrations/channexReviewReplies.js";
import { createPgPmsReviewRepository } from "./routes/pmsReviews.js";
import { createPgHotelAccountInviteCodeRepository } from "./routes/hotelAccountInviteCodes.js";
import { createPgHotelAccountInviteRepository } from "./routes/hotelAccountInvites.js";
import { createPgSharedHotelSetupStatusRepository } from "./platform/sharedHotelSetupStatusReadModel.js";
import { createPgPropertyNearbyDiscoveryRepository } from "./domains/propertyNearbyDiscoveryRepository.js";
import { createPgPropertyNearbyRepository } from "./domains/propertyNearbyRepository.js";
import { createPgPublicNearbyRepository } from "./domains/publicNearbyRepository.js";
import { configureActiveBookingPublicationGate } from "./domains/activeBookingPublicationGate.js";
import { createPgIdentityAdminUsersReadRepository } from "./routes/identityAdminUsers.js";
import { createPgIdentityPrivacyRepository } from "./routes/identityPrivacy.js";
import { createTargetPlatformAdminDashboardRepository } from "./routes/platform/admin/dashboard/bookingCompatible.js";
import { createPgPlatformPropertyLifecycleCommandRepository } from "./domains/platformPropertyLifecycleCommandRepository.js";
import { createPgPlatformPropertyLifecycleImpactRepository } from "./domains/platformPropertyLifecycleImpactRepository.js";
import { createPgHotelPropertyDeletionRepository } from "./domains/hotelPropertyDeletionRepository.js";
import { createPropertySlugChangeCommand } from "./domains/propertySlugChange.js";
import { createPgPlatformPropertyProvisioningRepository } from "./domains/platformPropertyProvisioningRepository.js";
import { createPgPlatformContactIntakeRepository } from "./routes/platformContactIntake.js";
import {
  createPgContactIntakeRetentionStore,
  startContactIntakeRetentionWorker,
} from "./jobs/contactIntakeRetention.js";
import {
  createPgAiActionLogRetentionStore,
  createPgAiActivityStore,
} from "./ai/actionLog/aiActivity.js";
import { startAiActionLogRetentionWorker } from "./jobs/aiActionLogRetention.js";
import {
  createPgConciergeRetentionStore,
  startConciergeRetentionWorker,
} from "./jobs/conciergeRetention.js";
import { createAiChangesRuntime } from "./ai/changes/runtime.js";
import { createPgAiBudgetAdmin } from "./ai/usage/budgetAdmin.js";
import {
  createAiCallLimits,
  createPgAiSwitchAdmin,
  createPgAiSwitches,
  createPgDailyCallCount,
  createPgTurnsSince,
  createTurnAdmission,
} from "./ai/limits/index.js";
import { createPgAiBudget } from "./ai/usage/budgetGate.js";
import { createPgAiActionLog } from "./ai/actionLog/actionLog.js";
import {
  createPgConversationStore,
  type ConversationStore,
} from "./ai/assistant/conversationStore.js";
import { createAiProvider, enabledAiProvidersFromEnv } from "./ai/provider/aiProvider.js";
import { createAiSpendAlert } from "./ai/usage/spendAlert.js";
import { WorkOS } from "@workos-inc/node";
import { createMcpTokenVerifier } from "./ai/mcp/mcpToken.js";
import { createPgAiConnectionStore } from "./ai/mcp/connections.js";
import { createAiConnectionUpkeep } from "./ai/mcp/connectionUpkeep.js";
import { createAiChangeDailyEmail } from "./ai/undo/dailyEmail.js";
import { createWorkOSAuthorizedAppRevoker } from "./ai/mcp/workosAuthorizedApps.js";
import {
  createPgGuestProfileLinkStore,
  startGuestProfileLinkWorker,
} from "./jobs/bookingGuestProfileLinks.js";
import {
  createPgGuestIdentityRetentionStore,
  startGuestIdentityRetentionWorker,
} from "./jobs/guestIdentityRetention.js";
import {
  contactNotificationSender,
  runContactNotificationJobs,
} from "./jobs/contactNotificationDelivery.js";

const postgresRuntime = installPostgresPoolRuntime(pg);
const config = loadConfig();
// VAY-2056: hotel setup runs on the ordinary API login; the HOTEL_SETUP_*_COMMAND_* variables
// installed on the task definition are no longer read and are not a kill switch.

function buildAuthOptions(auth: ApiConfig["auth"]): ApiAuthOptions | undefined {
  if (!auth) {
    return undefined;
  }

  return {
    verifier: createWorkOSVerifier({
      jwksUrl: auth.workosJwksUrl,
      issuer: auth.workosIssuer,
      audience: auth.workosAudience,
    }),
    repository: createPgIdentityRepository({
      connectionString: auth.databaseUrl,
    }),
    rolePermissionRepository: createPgRolePermissionRepository({
      connectionString: auth.databaseUrl,
    }),
    entitlementRepository: createPgEntitlementRepository({
      connectionString: auth.databaseUrl,
    }),
    propertyAccessRepository: createPgPropertyAccessRepository({
      connectionString: auth.databaseUrl,
    }),
  };
}

const targetDatabaseUrl = config.targetDatabaseUrl;
if (!targetDatabaseUrl) {
  throw new Error("TARGET_DATABASE_URL is required because Marketplace is always enabled");
}

const { publicHotelProfileRepository } = createPublicRuntimeRepositories(config);
// VAY-2508: the AI action log behind GET /api/ai/activity.
const aiActivityStore = createPgAiActivityStore({ connectionString: targetDatabaseUrl });
// VAY-2513: same settings as the general pool, so the pool runtime shares it (no new connections).
const aiConnectionStore = createPgAiConnectionStore({ connectionString: targetDatabaseUrl });
// VAY-2504: vayada staff set each hotel account's monthly AI budget; the spend alert reads the
// same ledger. A staff page and an hourly check need few connections (the pool runtime may share
// or cap this pool). VAY-2510's AI switches (one read every 10 s) and each AI connection's first
// call of the day use it too.
const aiBudgetPool = new pg.Pool({
  connectionString: targetDatabaseUrl,
  connectionTimeoutMillis: 5_000,
  max: 2,
});
const aiBudgetAdmin = createPgAiBudgetAdmin({
  pool: aiBudgetPool,
  defaultMonthlyLimitMicroUsd: config.aiDefaultMonthlyBudgetMicroUsd,
});
// VAY-2510: staff's AI switches and the AI call limits every AI surface shares in this task
// (in-app assistant, MCP): calls a minute and a day, and at most 3 AI reads at once, the price
// reads one at a time. A switch read that fails counts as off.
const aiSwitches = createPgAiSwitches({
  pool: aiBudgetPool,
  onError: (error) => app.log.error({ err: error }, "AI switches not read: AI counts as off"),
});
const aiLimits = createAiCallLimits({
  switches: aiSwitches,
  dailyCount: createPgDailyCallCount(aiBudgetPool),
  log: { warn: (fields, message) => app.log.warn(fields, message) },
});
const aiSwitchAdmin = createPgAiSwitchAdmin({ pool: aiBudgetPool, switches: aiSwitches });
const apiAuth = buildAuthOptions(config.auth);
// VAY-2524: AI changes (Ask first): the record of every change, the one executor, its recovery job
// and the person's Yes/No routes. Off unless AI_CHANGES_ENABLED. A change is answered only where
// staff's switches for its surface and for changes are on (VAY-2528), in the app only with an AI
// budget, and only while the chat or AI-app connection that asked is there.
const aiChanges =
  config.aiChangesEnabled && apiAuth
    ? (() => {
        const budget = createPgAiBudget({
          pool: aiBudgetPool,
          defaultMonthlyLimitMicroUsd: config.aiDefaultMonthlyBudgetMicroUsd,
        });
        return createAiChangesRuntime({
          connectionString: targetDatabaseUrl,
          identity: apiAuth.repository,
          authorizationResolver: createAuthorizationResolver(
            apiAuth.rolePermissionRepository,
            apiAuth.entitlementRepository,
            apiAuth.propertyAccessRepository,
          ),
          async aiEnabled({ organizationId, surface }) {
            const changes = await aiSwitches.changesState(surface, organizationId);
            if (changes === "unknown") throw new Error("AI switches can't be read now");
            if (changes === "off") return false;
            // An AI app's model runs on the hotel's own AI account: MCP spends no budget.
            return (
              surface === "mcp" || (await budget.monthStatus(organizationId)).limitMicroUsd > 0
            );
          },
          // The assistant's chats, built below and read when a change is answered. The return type
          // is written out: the assistant gets this runtime's proposer, so TypeScript can't infer
          // the assistant's type and this one's from each other.
          chats: (): Pick<ConversationStore, "exists"> | undefined => assistant?.store,
          connections: aiConnectionStore,
          allowedOrigins: config.authSession?.authAllowedOrigins ?? [],
          backgroundWorkersEnabled: config.backgroundWorkersEnabled,
        });
      })()
    : undefined;
// VAY-2518: the in-app assistant, mounted only with AI_ASSISTANT_ENABLED=true. Even then no model
// is called until AI_PROVIDERS_ENABLED names a provider: it answers that AI is off. Every model
// call is reserved against the hotel account's budget.
// VAY-2515: the MCP tools' action log rows, on a small pool of their own.
const mcpActionLog = config.mcp
  ? createPgAiActionLog({
      connectionString: targetDatabaseUrl,
      pool: new pg.Pool({
        connectionString: targetDatabaseUrl,
        max: 2,
        connectionTimeoutMillis: 5_000,
      }),
    })
  : undefined;
const assistantPool = config.aiAssistantEnabled
  ? new pg.Pool({ connectionString: targetDatabaseUrl, connectionTimeoutMillis: 5_000 })
  : undefined;
const assistantActionLog = assistantPool
  ? createPgAiActionLog({ connectionString: targetDatabaseUrl, pool: assistantPool })
  : undefined;
const assistant =
  assistantPool && assistantActionLog
    ? {
        store: createPgConversationStore({ pool: assistantPool }),
        provider: createAiProvider({
          enabledProviders: enabledAiProvidersFromEnv(process.env),
          budget: createPgAiBudget({
            pool: assistantPool,
            defaultMonthlyLimitMicroUsd: config.aiDefaultMonthlyBudgetMicroUsd,
          }),
          log: { warn: (fields, message) => app.log.warn(fields, message) },
        }),
        actionLog: assistantActionLog,
        // VAY-2510: staff's in-app switch and 50 questions a day per person.
        admitTurn: createTurnAdmission({
          switches: aiSwitches,
          turnsSince: createPgTurnsSince(assistantPool),
        }),
        timeZoneOf: async (propertyId: string) => {
          const { rows } = await assistantPool.query<{ timezone: string | null }>(
            "SELECT timezone FROM hotel_catalog.property_locations WHERE property_id = $1::uuid",
            [propertyId],
          );
          return rows[0]?.timezone;
        },
        // With AI_CHANGES_ENABLED too, the assistant may ask for changes (VAY-2524): the person's
        // Yes on vayada's card makes them. No change action is offered in the app yet.
        ...(aiChanges ? { propose: aiChanges.proposeChange } : {}),
      }
    : undefined;

const bookingSettingsRepository = createPgTargetBookingSettingsRepository({
  connectionString: targetDatabaseUrl,
});
const findPropertyLaunchSettings = bookingSettingsRepository.findPropertySettingsByHotelId;
const updatePropertyLaunchSettings = bookingSettingsRepository.updatePropertySettingsByHotelId;
if (!findPropertyLaunchSettings || !updatePropertyLaunchSettings) {
  throw new Error("Target property launch settings repository is unavailable");
}
const propertyLaunchSettingsRepository = {
  findPropertySettingsByHotelId: findPropertyLaunchSettings,
  updatePropertySettingsByHotelId: updatePropertyLaunchSettings,
};

// Checkout and pricing read the same pages as the public site: setup publications once it serves
// them, legacy bookability profiles until then (VAY-2134).
// Bank transfer and PayPal (VAY-2139): the methods the booking page takes, PayPal only with its own
// switch. Readiness, the publication gate and published pages all use this one list.
const manualPaymentMethods = replacementPricingManualPaymentMethods(config);
configureActiveBookingPublicationGate({
  servesPublications: config.publicHotelProfileSource === "active_publication",
  manualPayments: config.replacementPricingManualPaymentAcceptanceEnabled === true,
  manualMethods: manualPaymentMethods,
});

const publicBookabilityPublisher =
  config.publicHotelProfileSource === "target"
    ? createTargetPublicBookabilityPublicationCommandPort({
        connectionString: targetDatabaseUrl,
        bookingHostBase: config.bookingHostBase,
      })
    : undefined;

const pmsInventoryPublicOfferProjector =
  config.pmsOperationsSource === "target"
    ? createTargetPmsInventoryPublicOfferProjection({
        connectionString: targetDatabaseUrl,
        refreshPublicBookability: publicBookabilityPublisher
          ? async ({ propertyId }) => {
              const publication = await publicBookabilityPublisher.publish({ propertyId });
              if (!publication) {
                throw new Error(
                  "Public bookability profile was unavailable after PMS inventory projection",
                );
              }
            }
          : undefined,
      })
    : undefined;

// Route modules register their own close hooks for injected repositories. Give
// them non-owning views so the server remains the sole owner of these shared
// runtime resources and can drain the retry worker before closing either pool.
const routePublicBookabilityPublisher = publicBookabilityPublisher
  ? { publish: publicBookabilityPublisher.publish.bind(publicBookabilityPublisher) }
  : undefined;
const routePmsInventoryPublicOfferProjector = pmsInventoryPublicOfferProjector
  ? {
      projectPending: pmsInventoryPublicOfferProjector.projectPending.bind(
        pmsInventoryPublicOfferProjector,
      ),
    }
  : undefined;

const bookingCustomDomainRepository = createTargetBookingCustomDomainRepository({
  connectionString: targetDatabaseUrl,
});
// VAY-2579: a domain is verified on Cloudflare plus the hotel's TXT record, and never while the load
// balancer still sends it to the old booking frontend. Without the proof secret or that list, checks
// verify nothing ("could not be checked"); removing a domain still deletes its Cloudflare hostname.
let mapsKeyWebsitesSoon = () => {};
const bookingCustomDomainVerifier = config.bookingCustomDomainCloudflare
  ? createBookingCustomDomainVerifier({
      cloudflare: createCloudflareCustomHostnames(config.bookingCustomDomainCloudflare),
      dns: createCustomDomainDns(),
      proofSecret: config.bookingCustomDomainProofSecret,
      oldFrontendHosts: config.bookingCustomDomainOldFrontendHosts,
      onVerified: () => mapsKeyWebsitesSoon(),
    })
  : undefined;

const bookingAddonItemsRepository = createPgTargetBookingAddonItemsRepository({
  connectionString: targetDatabaseUrl,
});

const propertyPlanReadRepository = createPgPropertyPlanReadRepository({
  connectionString: targetDatabaseUrl,
});

const bookingPromoCodesRepository = createPgTargetBookingPromoCodesRepository({
  connectionString: targetDatabaseUrl,
});

const bookingReservationsRepository = createTargetBookingReservationsReadRepository({
  connectionString: targetDatabaseUrl,
});

const bookingDashboardMetricsReadPort =
  config.apiRuntime === "next"
    ? createTargetBookingDashboardMetricsReadPort({ connectionString: targetDatabaseUrl })
    : undefined;

// VAY-2442: the hotels vayada Payment is on for (the switch, its Stripe keys and the hotel list).
const vayadaPaymentOpen = vayadaPaymentOpenFor(config);
// VAY-2570: managing the setup (payment settings, payout account) stays open to a stopped hotel.
const vayadaPaymentManageable = vayadaPaymentManageableFor(config);
// VAY-2442: events from vayada Payment's own Stripe account, one endpoint per mode with its own
// secret; both share this pool.
const vayadaPaymentWebhookPool =
  config.vayadaPaymentStripe?.webhookSecret || config.vayadaPaymentStripeLive?.webhookSecret
    ? new pg.Pool({ connectionString: targetDatabaseUrl, max: 2, connectionTimeoutMillis: 5_000 })
    : undefined;
const handleVayadaPaymentWebhook = vayadaPaymentWebhookPool
  ? (event: Record<string, unknown>) =>
      handleVayadaPaymentWebhookEvent(vayadaPaymentWebhookPool, event, app.log, {
        disputeCounteredFeeMinor: config.vayadaPaymentDisputeCounteredFeeMinor,
      })
  : undefined;
// VAY-2442: payments bound as vayada:<property> go to vayada Payment's own Stripe account, with
// the live keys for live hotels (VAYADA_PAYMENT_LIVE_PROPERTY_IDS, or every hotel except
// VAYADA_PAYMENT_TEST_PROPERTY_IDS when it is "*") and the test keys for the rest;
// every other card payment goes through Stripe Connect as before. VAY-2569: a stored payment
// keeps the mode it was made in, read from finance.payments on a pool of its own (its own
// application_name, so production's pool runtime doesn't share it with a caller that holds a
// connection while it calls Stripe).
const vayadaPaymentModePool =
  config.stripeSubscriptions.secretKey &&
  (config.vayadaPaymentStripe || config.vayadaPaymentStripeLive)
    ? new pg.Pool({
        connectionString: targetDatabaseUrl,
        max: 2,
        connectionTimeoutMillis: 3_000,
        application_name: "vayada-payment-mode",
      })
    : undefined;
const vayadaPaymentAccount = (keys: ApiConfig["vayadaPaymentStripe"]) =>
  keys
    ? {
        provider: createStripeBookingPaymentProvider({ secretKey: keys.secretKey }),
        publishableKey: keys.publishableKey,
      }
    : undefined;
const stripeBookingPaymentProvider = config.stripeSubscriptions.secretKey
  ? routeVayadaPaymentStripe(
      createStripeBookingPaymentProvider({ secretKey: config.stripeSubscriptions.secretKey }),
      vayadaPaymentAccount(config.vayadaPaymentStripe),
      {
        account: vayadaPaymentAccount(config.vayadaPaymentStripeLive),
        for: vayadaPaymentLiveFor(config),
      },
      vayadaPaymentModePool ? createVayadaPaymentRecordedMode(vayadaPaymentModePool) : undefined,
    )
  : undefined;

const bankTransferKms =
  config.financeSource === "target" && config.financeBankTransferKms
    ? createAwsFinanceFolioKms({ region: config.financeBankTransferKms.region })
    : undefined;
const bankTransferCodec =
  bankTransferKms && config.financeBankTransferKms
    ? createBankTransferCodec({
        ...config.financeBankTransferKms,
        kms: { ...bankTransferKms.write, ...bankTransferKms.decrypt },
      })
    : undefined;
const bankTransferRepository =
  config.financeSource === "target"
    ? createBankTransferRepository(targetDatabaseUrl, bankTransferCodec)
    : undefined;
const bankTransferBookings = bankTransferCodec
  ? createBankTransferBookingOperations(targetDatabaseUrl, bankTransferCodec)
  : undefined;

const airbnbAlterationRuntime = createAirbnbAlterationRuntime({
  config,
  connectionString: targetDatabaseUrl,
});
const bookingWebCheckoutConfig = {
  airbnbAlterations: airbnbAlterationRuntime?.adapter,
  mediaServing: config.platformMediaServing,
  externalChanges: externalBookingChanges,
  replacementPricingAcceptanceEnabled: config.replacementPricingAcceptanceEnabled,
  replacementPricingCardAcceptanceEnabled: config.replacementPricingCardAcceptanceEnabled,
  vayadaPayment: {
    open: vayadaPaymentOpen,
    feePercent: config.vayadaPaymentFeePercent,
  },
  replacementPricingDepositAcceptanceEnabled: config.replacementPricingDepositAcceptanceEnabled,
  replacementPricingRequestAcceptanceEnabled: config.replacementPricingRequestAcceptanceEnabled,
  replacementPricingManualPaymentAcceptanceEnabled:
    config.replacementPricingManualPaymentAcceptanceEnabled,
  replacementPricingPaypalAcceptanceEnabled: config.replacementPricingPaypalAcceptanceEnabled,
  bankTransfers: bankTransferBookings,
  connectionString: targetDatabaseUrl,
  inventoryReservationPort: createTargetPmsInventoryReservationPort(),
  billingConfigReadPortFactory: (executor) =>
    createTargetFinanceBillingConfigReadPort({
      connectionString: targetDatabaseUrl,
      pool: executor,
    }),
  stripePaymentProvider: stripeBookingPaymentProvider,
} satisfies Parameters<typeof createTargetBookingWebCheckoutAdapter>[0];
const bookingWebCheckoutAdapter = createTargetBookingWebCheckoutAdapter(bookingWebCheckoutConfig);

const pmsOperationsRepository =
  config.pmsOperationsSource === "target"
    ? createTargetPmsOperationsReadRepository({
        connectionString: targetDatabaseUrl,
      })
    : undefined;

const pmsChannexManagementRepository = pmsOperationsRepository
  ? createPgPmsChannexManagementReadRepository({
      connectionString: targetDatabaseUrl,
      stagingAlertPropertyId: stagingAlertProperty(config),
      // VAY-2606: the Channel manager page reads Booking.com, Airbnb and their markups from Channex (GET only).
      readChannels:
        config.channexManagement.apiBaseUrl && config.channexManagement.apiKey
          ? createChannexChannelManagerChannelReader({
              apiBaseUrl: config.channexManagement.apiBaseUrl,
              apiKey: config.channexManagement.apiKey,
            })
          : undefined,
      onChannelsUnavailable: (error) =>
        app.log.warn(
          { code: error instanceof Error ? error.message.slice(0, 120) : "unknown" },
          "Channel manager: Channex channels could not be read",
        ),
    })
  : undefined;
const channexCommandsMutating = Object.entries(config.channexManagement.capabilityModes).some(
  ([capability, mode]) =>
    capability !== "iframe" && capability !== "reviews" && mode === "mutating",
);
const noShowReportPool = pmsOperationsRepository
  ? new pg.Pool({ connectionString: targetDatabaseUrl, max: 3 })
  : undefined;
const noShowReportingEnabled =
  config.channexManagement.workerEnabled &&
  (config.channexManagement.stagingNoShowEnabled ||
    (config.channexManagement.capabilityModes.bookingSync === "mutating" &&
      config.channexManagement.scope !== "claimed" &&
      config.backgroundWorkersEnabled));
const pmsChannexManagementCommandPort =
  channexCommandsMutating || stagingAlertProperty(config)
    ? createPgPmsChannexManagementCommandPort({
        connectionString: targetDatabaseUrl,
        stagingAlertPropertyId: stagingAlertProperty(config),
      })
    : undefined;
const pmsChannexIframeSessionPort =
  config.channexManagement.capabilityModes.iframe === "mutating"
    ? createPgPmsChannexIframeSessionPort({
        connectionString: targetDatabaseUrl,
        apiBaseUrl: config.channexManagement.apiBaseUrl!,
        apiKey: config.channexManagement.apiKey!,
      })
    : undefined;

const bookingGuestPiiPort =
  config.pmsOperationsSource === "target"
    ? createTargetBookingGuestPiiPort({
        connectionString: targetDatabaseUrl,
      })
    : undefined;

const pmsOperationsCommandRepository = pmsOperationsRepository
  ? createTargetPmsOperationsCommandRepository({
      connectionString: targetDatabaseUrl,
      readRepository: pmsOperationsRepository,
      stripePaymentProvider: stripeBookingPaymentProvider,
      roomAssignmentOptimization: createPmsRoomAssignmentOptimizationTriggerPort(),
      roomTypeDeleteCleanup: (propertyId) =>
        config.pmsRoomTypeDeleteCleanupPropertyIds === "all" ||
        config.pmsRoomTypeDeleteCleanupPropertyIds.includes(propertyId.toLowerCase()),
    })
  : undefined;
const pmsRoomClosureRepository =
  pmsOperationsRepository && config.pmsRoomClosureEnabled
    ? createPgPmsRoomClosureRepository({
        connectionString: targetDatabaseUrl,
        channex: config.channexManagement,
      })
    : undefined;
const pmsLinkedInventoryGroupCommandRepository = pmsOperationsRepository
  ? createPgPmsLinkedInventoryGroupCommandRepository({ connectionString: targetDatabaseUrl })
  : undefined;

const bookingAcceptanceSettings = createTargetBookingAcceptanceSettingsPort({
  connectionString: targetDatabaseUrl,
});
const sameDayBookingSettings = createTargetSameDayBookingSettingsPort({
  connectionString: targetDatabaseUrl,
});

const pmsRoomAssignmentSettings = pmsOperationsRepository
  ? createPgPmsRoomAssignmentSettingsPort({ connectionString: targetDatabaseUrl })
  : undefined;
const pmsRoomAssignmentHistory = pmsOperationsRepository
  ? createPgPmsRoomAssignmentOptimizationHistoryPort({ connectionString: targetDatabaseUrl })
  : undefined;
const pmsCalendarAutoOpenSettings =
  pmsOperationsRepository && config.auth
    ? createPgPmsCalendarAutoOpenSettingsRepository({ connectionString: targetDatabaseUrl })
    : undefined;

const pmsModuleActivationRepository = config.auth
  ? createPgPmsModuleActivationRepository({
      connectionString: targetDatabaseUrl,
    })
  : undefined;
const pmsNavigationModuleRepository = config.auth
  ? createPgPmsNavigationModuleRepository({ connectionString: targetDatabaseUrl })
  : undefined;
// Guest ID details recorded at check-in (VAY-2373).
const pmsGuestRegistrationRepository = config.auth
  ? createPgPmsGuestRegistrationRepository({ connectionString: targetDatabaseUrl, max: 2 })
  : undefined;
// Guest profiles: search, profile, edits, notes (VAY-2420).
const pmsGuestProfileRepository = config.auth
  ? createPgPmsGuestProfileRepository({ connectionString: targetDatabaseUrl, max: 2 })
  : undefined;
// Settings → Check-in (VAY-2374).
const pmsCheckinSettingsRepository = config.auth
  ? createPgPmsCheckinSettingsRepository({ connectionString: targetDatabaseUrl, max: 2 })
  : undefined;
// The guest rules' check-in and check-out times for the front desk (VAY-2455).
const pmsGuestStayTimesRepository = config.auth
  ? createPgPmsGuestStayTimesRepository({ connectionString: targetDatabaseUrl, max: 2 })
  : undefined;
const bookingModuleRepository = config.auth
  ? createPgBookingModuleRepository({ connectionString: targetDatabaseUrl })
  : undefined;
const bookingLocationMapRepository = config.auth
  ? createPgBookingLocationMapRepository({ connectionString: targetDatabaseUrl, max: 2 })
  : undefined;
// Booking Admin › Settings › Room Sorting (VAY-2449).
const bookingRoomSortingRepository = config.auth
  ? createPgBookingRoomSortingRepository({ connectionString: targetDatabaseUrl, max: 2 })
  : undefined;
// Partner apps such as Creator Links and the hotel's one-time approval (VAY-2436).
const partnerConnectionsRepository = config.auth
  ? createPgPartnerConnectionsRepository({
      connectionString: targetDatabaseUrl,
      max: 2,
      publicSite: publicHotelProfileRepository,
    })
  : undefined;
// A connected partner app's own promo codes (VAY-2437).
const partnerPromoCodesRepository = config.auth
  ? createPgPartnerPromoCodesRepository({ connectionString: targetDatabaseUrl, max: 2 })
  : undefined;
// A connected partner app's catch-up reads of its bookings (VAY-2440).
const partnerBookingsRepository = config.auth
  ? createPgPartnerBookingsRepository({ connectionString: targetDatabaseUrl, max: 2 })
  : undefined;
// Booking Admin › Settings › Multi-property booking engine: the agency booking page (VAY-2456).
const accountBookingPagesRepository = config.auth
  ? createPgAccountBookingPagesRepository({ connectionString: targetDatabaseUrl, max: 2 })
  : undefined;
// Booking Admin's bell, read every 60 s per open tab (VAY-2349).
const bookingHostNotificationsRepository = config.auth
  ? createPgBookingHostNotificationsRepository(
      new pg.Pool({ connectionString: targetDatabaseUrl, connectionTimeoutMillis: 5_000, max: 2 }),
    )
  : undefined;

const stripeConnectProvider = config.stripeSubscriptions.secretKey
  ? createStripeConnectProvider({
      secretKey: config.stripeSubscriptions.secretKey,
      returnBaseUrls: {
        bookingAdmin: config.stripeSubscriptions.bookingAdminBaseUrl,
      },
    })
  : undefined;

// VAY-2304: a payment change re-publishes the hotel's last published prices right after it commits.
const afterPaymentChange = config.pricingPaymentRepublishEnabled
  ? (pool: pg.Pool, propertyId: string) => republishPricingAfterCommit(pool, propertyId, app.log)
  : undefined;
// VAY-2442: vayada Payment payout accounts, on the bank-transfer KMS key under their own purpose.
// Dark until VAYADA_PAYMENT_ENABLED; no route exists while it is off.
const payoutDestinationRepository =
  config.vayadaPaymentEnabled && bankTransferKms && config.financeBankTransferKms
    ? createPayoutDestinationRepository(
        targetDatabaseUrl,
        createPayoutDestinationCodec({
          ...config.financeBankTransferKms,
          kms: { ...bankTransferKms.write, ...bankTransferKms.decrypt },
        }),
        afterPaymentChange,
      )
    : undefined;
// VAY-2442 P5: payouts for Vayada staff. Bank details need the same KMS key to be read.
const vayadaPaymentPayoutRepository = config.vayadaPaymentEnabled
  ? createVayadaPaymentPayoutRepository(
      targetDatabaseUrl,
      bankTransferKms && config.financeBankTransferKms
        ? createPayoutDestinationCodec({
            ...config.financeBankTransferKms,
            kms: { ...bankTransferKms.write, ...bankTransferKms.decrypt },
          })
        : undefined,
    )
  : undefined;
const financeRepository =
  config.financeSource === "target"
    ? createTargetFinancePropertySettingsRepository({
        connectionString: targetDatabaseUrl,
        stripeConnectProvider,
        afterPaymentChange,
        // A hotel can choose vayada Payment only where it can also save its payout account.
        vayadaPaymentOpen: payoutDestinationRepository ? vayadaPaymentManageable : undefined,
        vayadaPaymentStopped: (propertyId: string) =>
          vayadaPaymentManageable(propertyId) && !vayadaPaymentOpen(propertyId),
        vayadaPaymentFeePercent: config.vayadaPaymentFeePercent,
        // VAY-2583: which booking-page rates guests could pay for, with the booking page's own
        // switches (as its offer catalog has them), so a change can't leave none payable.
        ratePaymentSwitches: {
          card:
            config.replacementPricingAcceptanceEnabled === true &&
            config.replacementPricingCardAcceptanceEnabled === true &&
            !!stripeBookingPaymentProvider,
          deposits: config.replacementPricingDepositAcceptanceEnabled === true,
          manual: manualPaymentMethods.filter(
            (method) => method !== "bank_transfer" || !!bankTransferBookings,
          ),
        },
      })
    : undefined;

const pmsPricingReadModel = createPgPmsPricingReadModel({
  connectionString: targetDatabaseUrl,
});

const stripeSubscriptionProvider = stripeSubscriptionRuntimeEnabled(config)
  ? createStripeFinanceSubscriptionProvider({
      secretKey: config.stripeSubscriptions.secretKey!,
      fixedPlanPriceId: config.stripeSubscriptions.fixedPlanPriceId,
    })
  : undefined;
const financeSubscriptionRoomInventory =
  config.financeSource === "target"
    ? createTargetPmsRoomInventoryReadPort({ connectionString: targetDatabaseUrl })
    : undefined;
const financeSubscriptionService =
  config.financeSource === "target"
    ? createFinanceSubscriptionService({
        store: createPgFinanceSubscriptionStore({ connectionString: targetDatabaseUrl }),
        roomInventory: financeSubscriptionRoomInventory!,
        pricing: pmsPricingReadModel,
        stripe: stripeSubscriptionProvider,
        returnBaseUrls: {
          bookingAdmin: config.stripeSubscriptions.bookingAdminBaseUrl,
          pms: config.authSession?.authSurfaceOrigins["pms-web"],
        },
        afterPlanChange: publicBookabilityPublisher
          ? async (propertyId) => {
              await publicBookabilityPublisher.publish({ propertyId });
            }
          : undefined,
      })
    : undefined;
const financeOtaCommissionSettingsRepository =
  config.financeSource === "target"
    ? createPgFinanceOtaCommissionRuleRepository(targetDatabaseUrl)
    : undefined;

const pmsFinanceCompatibilityRepository =
  config.pmsOperationsSource === "target" && config.financeSource !== "target"
    ? createTargetFinancePropertySettingsRepository({
        connectionString: targetDatabaseUrl,
      })
    : undefined;

const financePublicHotelProfileRepository =
  publicHotelProfileRepository ??
  (config.financeSource === "target"
    ? createTargetPublicHotelProfileRepository({
        connectionString: targetDatabaseUrl,
      })
    : undefined);

const financePublicHotelPropertyResolver =
  config.financeSource === "target"
    ? createTargetFinancePublicHotelPropertyResolver({
        connectionString: targetDatabaseUrl,
      })
    : undefined;

const sharedHotelSetupStatusRepository = createPgSharedHotelSetupStatusRepository({
  connectionString: targetDatabaseUrl,
});
const hotelSetupTrackCommandRepository = createPgHotelSetupTrackCommandRepository({
  connectionString: targetDatabaseUrl,
});
const hotelAccountInviteRepository = createPgHotelAccountInviteRepository({
  connectionString: targetDatabaseUrl,
});
const propertySetupDraftCommandRepository = createPgPropertySetupDraftCommandRepository({
  connectionString: targetDatabaseUrl,
});
const propertySetupDraftRepository = createPgPropertySetupDraftRepository({
  connectionString: targetDatabaseUrl,
});
// prettier-ignore
const financeExpenseRuntime = config.financeSource === "target" ? (() => {
  const propertyContext = createPgFinanceExpensePropertyContextReadPort(targetDatabaseUrl);
  const read = createPgFinanceExpenseReadModel({ connectionString: targetDatabaseUrl, pricing: pmsPricingReadModel, propertyContext });
  const categories = createPgFinanceExpenseCategoryRepository(targetDatabaseUrl), expenses = createPgFinanceManualExpenseRepository(targetDatabaseUrl), recurring = createPgFinanceRecurringExpenseRuleRepository(targetDatabaseUrl);
  return { routes: { read, categories, expenses, recurring }, close: () => Promise.all([read.close(), propertyContext.close(), categories.close(), expenses.close(), recurring.close()]) };
})() : undefined;
const financeRevenueRuntime =
  config.financeSource === "target"
    ? (() => {
        const propertyContext = createPgFinanceExpensePropertyContextReadPort(targetDatabaseUrl);
        const rooms = createPgFinanceRevenueRoomFacts({ connectionString: targetDatabaseUrl });
        const addOns = createPgFinanceRevenueAddonFacts({ connectionString: targetDatabaseUrl });
        const read = createFinanceRevenueReadModel({
          pricing: pmsPricingReadModel,
          propertyContext,
          rooms,
          addOns,
        });
        return {
          routes: { read },
          close: () => Promise.all([propertyContext.close(), rooms.close(), addOns.close()]),
        };
      })()
    : undefined;
const financeDashboardRuntime =
  config.financeSource === "target"
    ? (() => {
        const propertyContext = createPgFinanceExpensePropertyContextReadPort(targetDatabaseUrl);
        const facts = createPgFinanceDashboardFacts({ connectionString: targetDatabaseUrl });
        const read = createFinanceDashboardReadModel({
          pricing: pmsPricingReadModel,
          propertyContext,
          facts,
        });
        return {
          routes: { read },
          close: () => Promise.all([propertyContext.close(), facts.close()]),
        };
      })()
    : undefined;
const financeProfitLossRuntime =
  config.financeSource === "target"
    ? (() => {
        const propertyContext = createPgFinanceExpensePropertyContextReadPort(targetDatabaseUrl);
        const facts = createPgFinanceProfitLossFacts({ connectionString: targetDatabaseUrl });
        const read = createFinanceProfitLossReadModel({
          pricing: pmsPricingReadModel,
          propertyContext,
          facts,
        });
        return {
          routes: { read },
          close: () => Promise.all([propertyContext.close(), facts.close()]),
        };
      })()
    : undefined;
const financeFolioRuntime =
  config.financeSource === "target" && config.financeFolioRecipientKms
    ? (() => {
        const kms = createAwsFinanceFolioKms({ region: config.financeFolioRecipientKms.region });
        const recipientEncoder = createKmsFinanceFolioRecipientEncoder({
          kms: kms.write,
          currentKeyArn: config.financeFolioRecipientKms.currentKeyArn,
          currentFingerprintKeyArn: config.financeFolioRecipientKms.fingerprintKeyArn,
        });
        const recipientDecoder = createKmsFinanceFolioRecipientDecoder({
          kms: kms.decrypt,
          allowedKeyArns: config.financeFolioRecipientKms.allowedKeyArns,
        });
        const propertyContext = createPgFinanceExpensePropertyContextReadPort(targetDatabaseUrl);
        const repository = createPgFinanceFolioReadRepository({
          connectionString: targetDatabaseUrl,
          pricing: pmsPricingReadModel,
          propertyContext,
          recipientDecoder,
        });
        const commands = createPgFinanceFolioCommandRepository({
          connectionString: targetDatabaseUrl,
          recipientEncoder,
          recipientDecoder,
        });
        const exportJobs = createPgFinanceFolioExportJobRepository({
          connectionString: targetDatabaseUrl,
          searchDigest: createKmsFinanceFolioExportSearchDigest({
            kms: kms.write,
            keyArn: config.financeFolioRecipientKms.fingerprintKeyArn,
          }),
        });
        return {
          routes: { repository, commands, exports: exportJobs },
          recipientDecoder,
          async close() {
            try {
              await Promise.all([
                repository.close(),
                commands.close(),
                exportJobs.close(),
                propertyContext.close(),
              ]);
            } finally {
              kms.close();
            }
          },
        };
      })()
    : undefined;
const financeExpenseGenerationPool = config.financeExpenseWorker
  ? new pg.Pool({
      connectionString: config.financeExpenseWorker.databaseUrl,
      max: 2,
      connectionTimeoutMillis: 5_000,
    })
  : undefined;
const financeFolioExportWorker = config.financeExportWorker
  ? (() => {
      if (!financeFolioRuntime || !config.platformMediaServing) {
        throw new Error("finance_export_worker_dependencies_missing");
      }
      const connectionString = config.financeExportWorker!.databaseUrl;
      const pool = new pg.Pool({
        connectionString,
        max: 2,
        connectionTimeoutMillis: 5_000,
      });
      const pricing = createPgPmsPricingReadModel({ connectionString });
      const propertyContext = createPgFinanceExpensePropertyContextReadPort(connectionString);
      const folios = createPgFinanceFolioReadRepository({
        connectionString,
        pricing,
        propertyContext,
        recipientDecoder: financeFolioRuntime.recipientDecoder,
      });
      const expenses = createPgFinanceExpenseReadModel({
        connectionString,
        pricing,
        propertyContext,
      });
      return {
        pool,
        read: { exportReady: folios.exportReady, exportCsv: expenses.exportCsv },
        writer: createS3FinanceFolioExportArtifactWriter({
          bucketName: config.platformMediaServing.bucketName,
        }),
        close: () =>
          Promise.all([
            pool.end(),
            folios.close(),
            expenses.close(),
            pricing.close(),
            propertyContext.close(),
          ]),
      };
    })()
  : undefined;

const xenditBankValidator = config.xenditSecretKey
  ? createXenditBankValidator({
      secretKey: config.xenditSecretKey,
    })
  : undefined;

const providerWebhookSecrets = {
  stripe: config.providerWebhooks.stripeSecret,
  stripeConnect: config.providerWebhooks.stripeConnectSecret,
  xendit: config.providerWebhooks.xenditSecret,
  channex: config.providerWebhooks.channexSecret,
  resend: config.providerWebhooks.resendSecret,
};
const hasProviderWebhookSecret = Object.values(providerWebhookSecrets).some(Boolean);
await preflightChannexManagementWorker(config.channexManagement, channexCommandsMutating);
// VAY-2654: the claimed scope's owned hotels. `list` keeps exactly PMS_CHANNEX_OWNED_PROPERTY_IDS;
// `claims` adds every self-serve or handover claim, read from the database each minute.
const channexOwnedHotels =
  config.channexManagement.scope === "claimed"
    ? createChannexOwnedHotels({
        mode: config.channexManagement.ownership ?? "list",
        list: config.channexManagement.ownedPropertyIds ?? [],
        excludedIds: channexExcludedIds(config.channexManagement.apiBaseUrl),
        connectionString: targetDatabaseUrl,
        onRefreshFailed: (error) =>
          console.warn("Channex owned hotels could not be refreshed; keeping the last set.", {
            code: (error as { code?: unknown } | null)?.code,
            message: error instanceof Error ? error.message.slice(0, 200) : undefined,
          }),
        onChange: (change) => console.info("Channex owned hotels changed.", change),
      })
    : undefined;
// The first read completes before any worker, schedule or route acts on the set.
await channexOwnedHotels?.refresh();
const channexOwnedIdsLive = channexOwnedHotels?.ids;
const channexManagementDatabase = resolveChannexManagementDatabaseRouting({
  config: config.channexManagement,
  commandsMutating: channexCommandsMutating,
  ownedPropertyIds: channexOwnedIdsLive,
});

const channexBookingRevisionStore = channexManagementDatabase.bookingRevisionStore
  ? createPgProviderWebhookStore({
      connectionString: channexManagementDatabase.bookingRevisionStore,
    })
  : undefined;
const channexManagementPlans = channexManagementDatabase.plans
  ? createPgChannexManagementPlanPort({
      connectionString: channexManagementDatabase.plans,
      stagingMealsPropertyId: config.channexManagement.stagingMealsEnabled
        ? config.channexManagement.stagingRestrictionsPropertyId
        : undefined,
      excludedIds: channexExcludedIds(config.channexManagement.apiBaseUrl),
      roomTypeProvisioning: config.channexManagement.selfServe === true,
      bookingRevisionHandoff: async ({ propertyId, providerPropertyId, revisions }) => {
        if (!channexBookingRevisionStore) {
          if (revisions.length > 0) throw new Error("Channex booking intake is unavailable");
          return;
        }
        for (const revision of revisions) {
          if (!revision || typeof revision !== "object" || Array.isArray(revision)) {
            throw new Error("Channex booking revision payload is invalid");
          }
          await promotePulledChannexBookingRevision({
            store: channexBookingRevisionStore,
            propertyId,
            providerPropertyId,
            revision: revision as Record<string, unknown>,
          });
        }
      },
    })
  : undefined;
const channexUploadReconciliationPool =
  channexManagementPlans && channexManagementDatabase.reconciliation
    ? new pg.Pool({
        connectionString: channexManagementDatabase.reconciliation,
        max: 2,
        connectionTimeoutMillis: 5_000,
      })
    : undefined;

const hotelCatalogStep1Repository = createPgHotelCatalogStep1Repository({
  connectionString: targetDatabaseUrl,
});
const bookingDesignRepository = createPgBookingDesignRepository({
  connectionString: targetDatabaseUrl,
});
const bookingDesignMediaAdapter = config.platformMediaServing
  ? createPgHotelMediaResolutionPort({
      connectionString: targetDatabaseUrl,
      serving: config.platformMediaServing,
    })
  : undefined;
const bookingDesignCatalogEvidenceRepository = bookingDesignMediaAdapter
  ? createPgBookingDesignCatalogEvidenceRepository({
      connectionString: targetDatabaseUrl,
      mediaResolver: createHotelMediaResolutionPort(bookingDesignMediaAdapter),
    })
  : undefined;
const bookingDesignReadinessProvider = bookingDesignCatalogEvidenceRepository
  ? createBookingDesignReadinessProvider({
      design: bookingDesignRepository,
      profile: bookingDesignCatalogEvidenceRepository.profile,
      coverAssignment: bookingDesignCatalogEvidenceRepository.coverAssignment,
      safeMedia: bookingDesignCatalogEvidenceRepository.safeMedia,
    })
  : undefined;
const bookingPropertyAccessRepository = createPgPropertyAccessRepository({
  connectionString: targetDatabaseUrl,
});

const platformMediaRuntime = composePlatformMediaRuntime({
  auth: config.auth,
  pmsInboxEnabled: Boolean(pmsOperationsRepository),
  targetDatabaseUrl,
  platformMediaServing: config.platformMediaServing,
  retiredPurge: config.platformMediaRetiredPurge,
  allowedOrigins: config.authSession?.authAllowedOrigins,
});
const pmsInboxRuntime = pmsOperationsRepository
  ? createPmsInboxProductionRuntime({
      connectionString: targetDatabaseUrl,
      attachmentMediaAccessEnabled: Boolean(platformMediaRuntime),
      providerMutationEnabled:
        config.channexManagement.capabilityModes.messaging === "mutating" &&
        Boolean(config.channexManagement.apiBaseUrl && config.channexManagement.apiKey),
      // VAY-2605: under the claimed scope only listed hotels reply through Channex.
      otaReplyPropertyIds: config.channexManagement.messageReplyPropertyIds,
    })
  : undefined;

const pmsInboxDeliveryPool = pmsInboxRuntime
  ? new pg.Pool({ connectionString: targetDatabaseUrl, max: 4 })
  : undefined;
const pmsInboxDeliveryStore =
  pmsInboxRuntime && pmsInboxDeliveryPool
    ? createPgPmsInboxDeliveryStore({
        connectionString: targetDatabaseUrl,
        pool: pmsInboxDeliveryPool,
        emailReplyRoutes: pmsInboxRuntime.emailReplyRoutes,
        emailDeliveryRoutes: pmsInboxRuntime.emailDeliveryRoutes,
        otaReplyPropertyIds: config.channexManagement.messageReplyPropertyIds,
        media: {
          async read(input) {
            if (!platformMediaRuntime) throw new Error("PMS Inbox attachment media is unavailable");
            return platformMediaRuntime.privateDownloads.reader.readPrivateObject(input);
          },
        },
      })
    : undefined;
const pmsInboxDeliveryReceipts = pmsInboxDeliveryPool
  ? createPgPmsInboxDeliveryReceiptPort({
      connectionString: targetDatabaseUrl,
      pool: pmsInboxDeliveryPool,
    })
  : undefined;
// VAY-2605: the Channex sender also runs for the claimed reply list; OTA actions stay with the
// messaging mode (pmsInboxChannexActions below).
const pmsInboxChannexDelivery =
  (config.channexManagement.capabilityModes.messaging === "mutating" ||
    Boolean(config.channexManagement.messageReplyPropertyIds?.length)) &&
  config.channexManagement.apiBaseUrl &&
  config.channexManagement.apiKey
    ? createChannexMessageDelivery({
        apiBaseUrl: config.channexManagement.apiBaseUrl,
        apiKey: config.channexManagement.apiKey,
      })
    : undefined;
const pmsInboxEmailDelivery = config.bookingEmailDelivery
  ? createResendPmsInboxDelivery({ apiKey: config.bookingEmailDelivery.apiKey })
  : undefined;

const bookingSetupLifecycleStatusRepository = createPgBookingSetupLifecycleStatusRepository({
  connectionString: targetDatabaseUrl,
});
const financePaymentReadinessReadModel = createPgFinancePaymentReadinessReadModel({
  connectionString: targetDatabaseUrl,
  pricingReadPort: pmsPricingReadModel,
});
// Display-only guest rates, shared by the booking page and the PMS Prices footer (VAY-2114, VAY-2390).
const bookingWebDisplayRates = createBookingWebDisplayRates();
const propertySetupOwnerPool = new pg.Pool({
  connectionString: targetDatabaseUrl,
  connectionTimeoutMillis: 5_000,
  max: 5,
});
// After go-live, saved hotel details, policies and payment methods reach guests by themselves;
// before it, saves leave the hotel page as it is (VAY-2129).
const refreshLivePublicPage = publicBookabilityPublisher
  ? async (propertyId: string) => {
      const live = await propertySetupOwnerPool.query(
        "SELECT 1 FROM distribution.active_public_booking_revision WHERE property_id=$1::uuid",
        [propertyId],
      );
      if (live.rows.length) await publicBookabilityPublisher.publish({ propertyId });
    }
  : undefined;
// VAY-2056: the six hotel-setup Owner operations run on the ordinary API login, only with
// WorkOS auth configured (their routes need the property-access repository). Their own pool keeps
// a burst of setup writes, each holding the organization row lock, off the shared setup pools.
const hotelSetupOrdinaryPool = config.auth
  ? new pg.Pool({ connectionString: targetDatabaseUrl, connectionTimeoutMillis: 5_000, max: 10 })
  : undefined;
// VAY-2246: the hotel account's terms and DPA acceptance, on the ordinary API login (hotel_catalog);
// sign-up records it here too, since the identity login can't write hotel_catalog.
const hotelAccountAgreements = config.auth
  ? createPgHotelAccountAgreementsRepository(
      new pg.Pool({ connectionString: targetDatabaseUrl, connectionTimeoutMillis: 5_000, max: 2 }),
    )
  : undefined;
// VAY-2729: the Airbnb listing a new hotel is set up from, on the ordinary API login (hotel_catalog).
const propertyListingSource = config.auth
  ? createPgPropertyListingSourceRepository(
      new pg.Pool({ connectionString: targetDatabaseUrl, connectionTimeoutMillis: 5_000, max: 2 }),
    )
  : undefined;
const hotelSetupOrdinaryLogo =
  hotelSetupOrdinaryPool && platformMediaRuntime && config.platformMediaServing
    ? createOrdinaryHotelSetupLogoRuntime({
        connectionString: targetDatabaseUrl,
        lookup: hotelSetupOrdinaryPool,
        serving: config.platformMediaServing,
        defaults: platformMediaRuntime.routes,
      })
    : undefined;
const hotelSetupOrdinaryOptions = hotelSetupOrdinaryPool
  ? {
      hotelSetupPropertyCreationRepository: createPgSharedHotelSetupStatusRepository({
        connectionString: targetDatabaseUrl,
        pool: hotelSetupOrdinaryPool,
        hotelSetupOwnerCreation: true,
      }),
      // VAY-2582: a Channex-connected hotel's time zone change is checked against its Channex property.
      hotelSetupProfileCommand: createOrdinaryHotelSetupProfileCommand(
        hotelSetupOrdinaryPool,
        config.channexManagement.apiBaseUrl && config.channexManagement.apiKey
          ? createChannexPropertyTimeZoneRead({
              apiBaseUrl: config.channexManagement.apiBaseUrl,
              apiKey: config.channexManagement.apiKey,
            })
          : undefined,
      ),
      hotelSetupLaunchSettingsCommand:
        createOrdinaryHotelSetupLaunchSettingsCommand(hotelSetupOrdinaryPool),
      hotelSetupFeatureHubCommands:
        createOrdinaryHotelSetupFeatureHubCommands(hotelSetupOrdinaryPool),
      hotelSetupCurrencyCommandPort:
        config.pmsOperationsSource === "target"
          ? createPgPmsPricingCommandRepository({
              connectionString: targetDatabaseUrl,
              pool: hotelSetupOrdinaryPool,
              currencyChangeGuard: PMS_PRICING_CURRENCY_CHANGE_FAIL_CLOSED_GUARD,
              hotelSetupOrdinaryOwner: true,
            })
          : undefined,
      hotelSetupLogoAssignments: hotelSetupOrdinaryLogo?.assignments,
    }
  : {};
const financePaymentSetupRuntime = createFinancePaymentSetupRuntime({
  connectionString: targetDatabaseUrl,
  pricing: pmsPricingReadModel,
  finance: financePaymentReadinessReadModel,
  scope: createPgPropertySetupFinanceOwnerScopePort({ pool: propertySetupOwnerPool }),
});
const hotelCatalogCurrentOwnerEvidence = createPgHotelCatalogCurrentOwnerEvidencePorts({
  pool: propertySetupOwnerPool,
});
const bookingGuestChoiceStore = createBookingGuestChoiceStore(propertySetupOwnerPool, (client) =>
  createPgBookingGuestPolicyScopeAuthorizationPort({ pool: client }),
);
const bookingGuestPolicyRepository = createPgBookingGuestPolicyRepository({
  connectionString: targetDatabaseUrl,
  pool: propertySetupOwnerPool,
  scopeAuthorization: createPgBookingGuestPolicyScopeAuthorizationPort({
    pool: propertySetupOwnerPool,
  }),
});
const bookingGuestPolicyCatalogCurrentOwnerEvidence =
  createBookingGuestPolicyCatalogCurrentOwnerEvidenceAdapter({
    location: hotelCatalogCurrentOwnerEvidence.location,
    policy: hotelCatalogCurrentOwnerEvidence.policy,
  });

const propertySetupPmsRuntime = (() => {
  const roomFacts = createPgPmsRoomFactsReadModel({ connectionString: targetDatabaseUrl });
  const owner = createPgPropertySetupPmsOwnerRepository({ connectionString: targetDatabaseUrl });
  const recurringPricing = createPgPmsRecurringPricingReadModel({
    connectionString: targetDatabaseUrl,
  });
  const mandatoryCharges = createPgPmsMandatoryChargeConfirmationReadModel({
    connectionString: targetDatabaseUrl,
  });
  const propertyProfileEvidence = createPgHotelCatalogOperatingCalendarPropertyProfileEvidencePort({
    connectionString: targetDatabaseUrl,
  });
  // Calendar commands still need the owner lock; only GET composition uses SELECT-only evidence.
  const readOnlyPropertyProfileEvidence =
    createPgHotelCatalogOperatingCalendarPropertyProfileEvidencePort({
      connectionString: targetDatabaseUrl,
      readOnly: true,
    });
  const operatingCalendar = createPgPmsOperatingCalendarReadModel({
    connectionString: targetDatabaseUrl,
    propertyProfileEvidence: readOnlyPropertyProfileEvidence,
    roomEvidence: { roomFacts, roomCapacity: roomFacts },
  });
  // Setup reads the time zone the calendar is pinned to: the same SELECT, without the command lock.
  const timeZonePool = new pg.Pool({
    connectionString: targetDatabaseUrl,
    connectionTimeoutMillis: 5_000,
    max: 2,
  });
  return {
    roomFacts,
    propertyProfileEvidence,
    operatingCalendar,
    recurringPricing,
    mandatoryCharges,
    provider: createPropertySetupPmsStateProvider({
      owner,
      pricing: pmsPricingReadModel,
      publishedPricing: pmsPricingReadModel,
      recurringPricing,
      mandatoryCharges,
      operatingCalendar,
      calendarRegistry: propertyProfileEvidence,
      propertyTimeZone: {
        getPropertyProfileEvidence: (propertyId) =>
          lockHotelCatalogOperatingCalendarPropertyProfileEvidence(timeZonePool, propertyId, true),
      },
      catalogLocation: hotelCatalogCurrentOwnerEvidence.location,
    }),
    bookingGuestPolicyEvidence: createPropertySetupBookingGuestPolicyPmsCurrentOwnerEvidenceAdapter(
      {
        owner,
        pricing: pmsPricingReadModel,
      },
    ),
    resources: [
      roomFacts,
      owner,
      recurringPricing,
      mandatoryCharges,
      propertyProfileEvidence,
      readOnlyPropertyProfileEvidence,
      operatingCalendar,
      { close: () => timeZonePool.end() },
    ],
  };
})();
const pmsOperatingCalendarRuntime = createPmsOperatingCalendarProductionRuntime({
  enabled: config.pmsOperationsSource === "target" && Boolean(config.auth && config.authSession),
  connectionString: targetDatabaseUrl,
  confirmationSecret: config.authSession
    ? createHmac("sha256", config.authSession.authCookieSecret)
        .update("vayada.pms.operating-calendar-impact.v1")
        .digest("base64url")
    : "",
  authorizationPool: propertySetupOwnerPool,
  propertyProfileEvidence: propertySetupPmsRuntime.propertyProfileEvidence,
  roomEvidence: {
    roomFacts: propertySetupPmsRuntime.roomFacts,
    roomCapacity: propertySetupPmsRuntime.roomFacts,
  },
  operatingCalendar: propertySetupPmsRuntime.operatingCalendar,
});
const channexAvailabilityInventory = channexManagementDatabase.availabilityInventory
  ? (() => {
      const connectionString = channexManagementDatabase.availabilityInventory;
      const roomFacts = createPgPmsRoomFactsReadModel({ connectionString });
      const propertyProfileEvidence =
        createPgHotelCatalogOperatingCalendarPropertyProfileEvidencePort({
          connectionString,
        });
      const readOnlyPropertyProfileEvidence =
        createPgHotelCatalogOperatingCalendarPropertyProfileEvidencePort({
          connectionString,
          readOnly: true,
        });
      const operatingCalendar = createPgPmsOperatingCalendarReadModel({
        connectionString,
        propertyProfileEvidence: readOnlyPropertyProfileEvidence,
        roomEvidence: { roomFacts, roomCapacity: roomFacts },
      });
      const inventory = createPgPmsInventoryMaterializationRepository({
        connectionString,
        authorization: { authorizeInventoryMaterialization: async () => false },
        operatingCalendar,
        propertyProfileEvidence,
        roomCapacity: roomFacts,
      });
      return Object.freeze({
        inventory,
        resources: [
          inventory,
          operatingCalendar,
          propertyProfileEvidence,
          readOnlyPropertyProfileEvidence,
          roomFacts,
        ],
      });
    })()
  : undefined;
// VAY-2656: the self-serve ready check. With the switch on, a runtime without the PMS calendar
// readers fails at startup instead of answering 404 on a pilot hotel.
if (
  config.channexManagement.selfServe &&
  (!pmsChannexManagementRepository || !pmsCalendarAutoOpenSettings || !pmsOperatingCalendarRuntime)
)
  throw new Error("PMS_CHANNEX_SELF_SERVE needs the PMS runtime with its calendar readers");
const channexSelfServeReadiness =
  config.channexManagement.selfServe && pmsCalendarAutoOpenSettings && pmsOperatingCalendarRuntime
    ? createChannexSelfServeReadinessReader({
        pool: propertySetupOwnerPool,
        inventory: pmsOperatingCalendarRuntime.inventory,
        freshness: async (propertyId) =>
          (await readPricingPublicationFreshness(propertySetupOwnerPool, propertyId))[0] ?? null,
        autoOpen: pmsCalendarAutoOpenSettings,
        excludedIds: channexExcludedIds(config.channexManagement.apiBaseUrl),
      })
    : undefined;
// VAY-2656 part 2b: Start, the set-up's status and Retry, on the API login, with one Channex GET
// (the property's cut-off) and the ownership refresh after a claim becomes self-serve.
if (
  channexSelfServeReadiness &&
  !(config.channexManagement.apiBaseUrl && config.channexManagement.apiKey)
)
  throw new Error("PMS_CHANNEX_SELF_SERVE needs the Channex API credentials");
const channexSelfServePool = channexSelfServeReadiness
  ? new pg.Pool({ connectionString: targetDatabaseUrl, max: 3, connectionTimeoutMillis: 5_000 })
  : undefined;
// VAY-2652: the pilot list, or every hotel owner (PMS_CHANNEX_SELF_SERVE_ALL_OWNERS); never the listed
// owned hotels or the reserved test identities. With every owner a claimed hotel is refused too.
const channexSelfServeHotels: ChannexSelfServeHotels = {
  only: config.channexManagement.selfServeAllOwners
    ? null
    : (config.channexManagement.selfServePropertyIds ?? []),
  never: [
    ...(config.channexManagement.ownedPropertyIds ?? []),
    ...channexExcludedIds(config.channexManagement.apiBaseUrl),
  ],
};
const channexSelfServeSetup =
  channexSelfServeReadiness && channexSelfServePool
    ? createChannexSelfServeSetup({
        pool: channexSelfServePool,
        readiness: channexSelfServeReadiness,
        pilotIds: () => channexSelfServeHotels.only,
        neverIds: () => channexSelfServeHotels.never,
        channexGet: createChannexSelfServeGet(
          config.channexManagement.apiBaseUrl!,
          config.channexManagement.apiKey!,
        ),
        ownershipChanged: async () => {
          await channexOwnedHotels?.refresh();
        },
        nightByNight: !config.channexManagement.selfServeBatch,
      })
    : undefined;
// VAY-2622: whether a refused import of an owned hotel can be retried (the claimed booking worker imports it).
const channexClaimedBookingRecovery =
  config.channexManagement.scope === "claimed" &&
  config.channexManagement.capabilityModes.bookingSync === "mutating" &&
  config.channexManagement.bookingMutationOwner === "target" &&
  Boolean(config.channexManagement.apiBaseUrl && config.channexManagement.apiKey);
// VAY-2657 (screens 3-4): Booking.com and Airbnb, their rooms and the matches. Airbnb sends the owner back to
// pms-web, so its address has to be known.
const channexSelfServePmsOrigin = config.authSession?.authSurfaceOrigins["pms-web"];
if (channexSelfServePool && !channexSelfServePmsOrigin)
  throw new Error("PMS_CHANNEX_SELF_SERVE needs AUTH_PMS_WEB_ORIGIN");
// VAY-2712: without the ops address, a pause that stops reaches nobody but the log.
if (
  channexSelfServePool &&
  !(config.pricingPublicationFreshnessAlertEmail && config.bookingEmailDelivery)
)
  console.warn(
    "PMS_CHANNEX_SELF_SERVE: no ops email (PRICING_PUBLICATION_FRESHNESS_ALERT_EMAIL and email delivery), so a stopped pause is only logged",
  );
const channexSelfServeChannels =
  channexSelfServePool && channexSelfServePmsOrigin
    ? createChannexSelfServeChannelsPort({
        pool: channexSelfServePool,
        pilotIds: () => channexSelfServeHotels.only,
        neverIds: () => channexSelfServeHotels.never,
        pmsWebOrigin: channexSelfServePmsOrigin,
        channex: createChannexSelfServeChannelClient({
          apiBaseUrl: config.channexManagement.apiBaseUrl!,
          apiKey: config.channexManagement.apiKey!,
        }),
        // VAY-2658: the go-live check's reads.
        channexGet: createChannexSelfServeGet(
          config.channexManagement.apiBaseUrl!,
          config.channexManagement.apiKey!,
        ),
        toEur: async (currency) =>
          currency === "EUR"
            ? 1
            : ((await bookingWebDisplayRates.rates(currency, ["EUR"]))["EUR"] ?? null),
        freshness: async (propertyId) =>
          (await readPricingPublicationFreshness(channexSelfServePool, propertyId))[0] ?? null,
        // The Channel manager's Retry import of the bookings an earlier check couldn't place, as the alert route
        // offers it to owned hotels (VAY-2622): the claimed booking worker imports them.
        recoverBookings: async (context, propertyId, ota) => {
          const recover = pmsChannexManagementCommandPort?.recoverAlert;
          if (
            !recover ||
            !channexClaimedBookingRecovery ||
            !channexOwnedIds(channexOwnedIdsLive)?.includes(propertyId)
          )
            return;
          for (const alert of await readSelfServeUnplacedBookingAlerts(
            channexSelfServePool,
            propertyId,
            ota,
          ))
            await recover(context, propertyId, alert.id, alert.round);
        },
        // VAY-2712: a pause that stops leaves Booking.com selling; the ops recipient (the pricing alert's) hears.
        ...(config.pricingPublicationFreshnessAlertEmail && config.bookingEmailDelivery
          ? {
              pauseStopped: createSelfServePauseStoppedAlert({
                to: config.pricingPublicationFreshnessAlertEmail,
                delivery: createResendBookingEmailDelivery(config.bookingEmailDelivery),
              }),
            }
          : {}),
      })
    : undefined;
// VAY-2108 D7: the claimed ARI scope runs the published-offer bundle for the owned hotels.
const channexClaimedAri = channexClaimedAriScope(config.channexManagement);
// VAY-2675: whether a hotel's live rates get changed meals in place (PMS_CHANNEX_OFFER_AUTO_UPDATE, off by default).
const channexMealsUpdate = (pool: pg.Pool) => (propertyId: string) =>
  channexOfferAutoUpdateCovers(pool, propertyId, {
    mode: config.channexManagement.offerAutoUpdate ?? "off",
    listedPropertyIds: config.channexManagement.ownedPropertyIds ?? [],
  });
// VAY-2108: set on shutdown, so a paced availability turn ends before its next send.
let channexManagementStopping = false;
const channexManagementProvider =
  channexManagementPlans && config.channexManagement.apiBaseUrl && config.channexManagement.apiKey
    ? createChannexManagementProvider({
        apiBaseUrl: config.channexManagement.apiBaseUrl,
        apiKey: config.channexManagement.apiKey,
        plans: channexManagementPlans,
        canSyncAri: config.channexManagement.capabilityModes.ariSync === "mutating",
        // VAY-2108: several room-nights per sync turn, spaced for Channex's rate limit.
        availabilityPacing: {
          ...CHANNEX_PRODUCTION_AVAILABILITY_PACING,
          stopping: () => channexManagementStopping,
        },
        // VAY-2108: several initial plan uploads per sync turn, paced the same way.
        uploadPacing: {
          ...CHANNEX_PRODUCTION_UPLOAD_PACING,
          stopping: () => channexManagementStopping,
        },
        dispatchClosedUpload: channexUploadReconciliationPool
          ? (lease, ports) =>
              dispatchNextChannexClosedUpload(channexUploadReconciliationPool, lease, ports, {
                // VAY-2679: hotels that connected themselves send a new rate's nights in batches.
                batchSelfServe: config.channexManagement.selfServeBatch === true,
              })
          : undefined,
        advancePublishedOffers:
          channexUploadReconciliationPool &&
          (config.channexManagement.stagingInventoryEnabled || channexClaimedAri)
            ? (lease, ports) =>
                advancePublishedChannexOfferCreates(channexUploadReconciliationPool, lease, ports, {
                  mealsUpdate: channexMealsUpdate(channexUploadReconciliationPool),
                })
            : undefined,
        reconcileClosedUploads: channexUploadReconciliationPool
          ? (lease, get) =>
              reconcilePendingChannexUploads(channexUploadReconciliationPool, lease, get)
          : undefined,
        // VAY-2565: the hotel's open batch, if any, is settled first (a batch and a single-night
        // send of a hotel are never open together); without the batch grant nothing is read.
        reconcileRoomAvailability:
          channexUploadReconciliationPool && channexAvailabilityInventory
            ? async (lease, get) => {
                const batch = await reconcilePendingChannexRoomAvailabilityBatch(
                  channexUploadReconciliationPool,
                  lease,
                  get,
                );
                return batch.kind === "pending_availability_reconciled"
                  ? reconcilePendingChannexRoomAvailability(
                      channexUploadReconciliationPool,
                      channexAvailabilityInventory.inventory,
                      lease,
                      get,
                    )
                  : batch;
              }
            : undefined,
        // VAY-2565: listed hotels send up to 100 values per POST (PMS_CHANNEX_AVAILABILITY_BATCH_PROPERTY_IDS).
        prepareRoomAvailability:
          channexUploadReconciliationPool && channexAvailabilityInventory
            ? (lease, get) =>
                prepareNextChannexRoomAvailabilityDispatch(
                  channexUploadReconciliationPool,
                  channexAvailabilityInventory.inventory,
                  lease,
                  get,
                  undefined,
                  {
                    batchPropertyIds: config.channexManagement.availabilityBatchPropertyIds ?? [],
                    // VAY-2679: hotels that connected themselves, without a list.
                    batchSelfServe: config.channexManagement.selfServeBatch === true,
                  },
                )
            : undefined,
        // VAY-2684: a new rate's first upload never holds back the hotel's free rooms. The listed,
        // taken-over hotels join with PMS_CHANNEX_FREE_ROOMS_FIRST=all.
        freeRoomsFirst: channexUploadReconciliationPool
          ? (propertyId) =>
              channexFreeRoomsFirst(channexUploadReconciliationPool, propertyId, {
                mode: config.channexManagement.freeRoomsFirst ?? "off",
                listedPropertyIds: config.channexManagement.ownedPropertyIds ?? [],
              })
          : undefined,
        activatePublishedOffers:
          channexUploadReconciliationPool &&
          (config.channexManagement.stagingInventoryEnabled || channexClaimedAri)
            ? (lease, options) =>
                activatePublishedChannexOffers(channexUploadReconciliationPool, lease, options)
            : undefined,
        reconcileOfferDeliveries:
          channexUploadReconciliationPool && config.channexManagement.offerAriDeliveryEnabled
            ? (lease, get) =>
                reconcilePendingChannexOfferAriDeliveries(
                  channexUploadReconciliationPool,
                  lease,
                  get,
                )
            : undefined,
        prepareOfferDelivery:
          channexUploadReconciliationPool && config.channexManagement.offerAriDeliveryEnabled
            ? (lease, options) =>
                prepareNextChannexOfferAriDelivery(channexUploadReconciliationPool, lease, {
                  ...options,
                  // VAY-2694 (decision 300): a changed offer's rate is closed, unless the switch says no.
                  changedOffers:
                    config.channexManagement.changedOfferClose === false ? "skip" : "close",
                  mealsUpdate: channexMealsUpdate(channexUploadReconciliationPool),
                })
            : undefined,
        bootstrapPublishedOffer:
          channexUploadReconciliationPool &&
          (config.channexManagement.stagingPublishedOffersEnabled || channexClaimedAri)
            ? (job, workerId, ports) =>
                bootstrapPublishedChannexOffer(
                  channexUploadReconciliationPool,
                  job,
                  workerId,
                  ports,
                )
            : undefined,
      })
    : undefined;
const channexManagementWorkerStore =
  channexManagementProvider && channexManagementDatabase.workerStore
    ? createPgPmsChannexManagementWorkerStore({
        connectionString: channexManagementDatabase.workerStore,
        targetState: createPmsChannexManagementTargetState(),
        ariSyncMutating: config.channexManagement.capabilityModes.ariSync === "mutating",
        stagingRestrictionsPropertyId: config.channexManagement.stagingRestrictionsPropertyId,
        stagingMealsEnabled: config.channexManagement.stagingMealsEnabled,
        stagingPublishedOffersEnabled: config.channexManagement.stagingPublishedOffersEnabled,
        stagingInventoryEnabled: config.channexManagement.stagingInventoryEnabled,
        // VAY-2108 D7: under the claimed ARI scope the worker claims ARI and provisioning for the
        // owned hotels (plus unbound enable jobs); booking-only claimed keeps the connection rule.
        connectionOnly:
          channexConnectionOnlyScope(config.channexManagement) ||
          (channexClaimedScope(config.channexManagement) && !channexClaimedAri),
        claimedOwnedPropertyIds: channexClaimedAri ? (channexOwnedIdsLive ?? []) : undefined,
        claimedEnableJobs: config.channexManagement.capabilityModes.connection === "mutating",
        selfServeProvisioning: config.channexManagement.selfServe === true,
      })
    : undefined;
const channexOfferSchedule = channexManagementDatabase.scheduler
  ? createPgChannexAriSchedule(
      channexManagementDatabase.scheduler.connectionString,
      channexManagementDatabase.scheduler.propertyIds
        ? { propertyIds: channexManagementDatabase.scheduler.propertyIds }
        : channexManagementDatabase.scheduler.propertyId,
    )
  : undefined;
const pmsCalendarAutoOpenWorkerStore = pmsOperatingCalendarRuntime
  ? createPgPmsCalendarAutoOpenWorkerStore({
      connectionString: targetDatabaseUrl,
      propertyProfileEvidence: propertySetupPmsRuntime.propertyProfileEvidence,
    })
  : undefined;
// VAY-2066: the producer for the worker above. It only enqueues auto-open jobs; no Channex calls.
const pmsCalendarAutoOpenSchedulerStore =
  pmsOperatingCalendarRuntime && config.pmsCalendarAutoOpenSchedulerEnabled
    ? createPgPmsCalendarAutoOpenSchedulerStore({ connectionString: targetDatabaseUrl })
    : undefined;
const pmsGuestPolicySetupCommands =
  config.pmsOperationsSource === "target"
    ? {
        pricing: createPgPmsPricingCommandRepository({
          connectionString: targetDatabaseUrl,
          currencyChangeGuard: PMS_PRICING_CURRENCY_CHANGE_FAIL_CLOSED_GUARD,
          // VAY-2108 D7: meal-plan provisioning has no pricing under the claimed scope (offers
          // carry their meals), so a meal change must not queue provisioning jobs there.
          channexMealSyncEnabled:
            config.channexManagement.capabilityModes.provisioning === "mutating" &&
            config.channexManagement.scope !== "claimed",
        }),
        mandatoryCharges: createPgPmsMandatoryChargeConfirmationCommandRepository({
          connectionString: targetDatabaseUrl,
        }),
      }
    : undefined;
const pmsRoomSetupRuntime =
  config.pmsOperationsSource === "target"
    ? (() => {
        const roomFactsCommands = createPgPmsRoomFactsCommandRepository({
          connectionString: targetDatabaseUrl,
          vocabularyValidator: createPmsRoomFactsVocabularyValidationPort(),
        });
        const physicalUnits = createPgPmsPhysicalRoomUnitReconcileRepository({
          connectionString: targetDatabaseUrl,
        });
        const operationalLabels = createPgPmsPhysicalRoomOperationalLabelRepository({
          connectionString: targetDatabaseUrl,
        });
        return { roomFactsCommands, physicalUnits, operationalLabels };
      })()
    : undefined;
const pmsPhysicalRoomOperationalLabels = pmsRoomSetupRuntime?.operationalLabels;
const pmsPhysicalRoomManagement = pmsRoomSetupRuntime
  ? createPgPmsPhysicalRoomManagementRepository({ connectionString: targetDatabaseUrl })
  : undefined;
// VAY-2469: room changes after the calendar was saved bring the calendar along (the staff routes
// below, and the hourly repair in the auto-open scheduler run).
const pmsCalendarRoomRefreshPorts: PmsOperatingCalendarRoomRefreshPorts | undefined =
  pmsOperatingCalendarRuntime?.routes.materializationPort
    ? {
        pool: propertySetupOwnerPool,
        calendarRead: propertySetupPmsRuntime.operatingCalendar,
        rooms: {
          roomFacts: propertySetupPmsRuntime.roomFacts,
          roomCapacity: propertySetupPmsRuntime.roomFacts,
        },
        preview: pmsOperatingCalendarRuntime.routes.impactPreviewPort,
        calendar: pmsOperatingCalendarRuntime.routes.commandPort,
        materialization: pmsOperatingCalendarRuntime.routes.materializationPort,
      }
    : undefined;
const followInCalendar = <Command extends PmsRoomChangeCommand, Result extends { ok: boolean }>(
  run: (command: Command) => Promise<Result>,
) =>
  pmsCalendarRoomRefreshPorts
    ? followRoomChangesInCalendar(run, pmsCalendarRoomRefreshPorts, (fields, message) =>
        // Called per request, after `app` below exists.
        app.log.warn(fields, message),
      )
    : run;

const pmsRoomPublicationRuntime = bookingDesignMediaAdapter
  ? (() => {
      const amenityVocabulary = createPmsRoomAmenityVocabularyValidationPort();
      const mediaResolver = createHotelMediaResolutionPort(bookingDesignMediaAdapter);
      const commandRepository = createPgPmsRoomPublicationCommandRepository({
        connectionString: targetDatabaseUrl,
        amenityVocabulary,
        mediaResolver,
      });
      const readModel = createPgPmsRoomPublicationReadModel({
        connectionString: targetDatabaseUrl,
        roomFacts: propertySetupPmsRuntime.roomFacts,
        roomCapacity: propertySetupPmsRuntime.roomFacts,
        amenityVocabulary,
        mediaResolver,
      });
      return { amenityVocabulary, mediaResolver, commandRepository, readModel };
    })()
  : undefined;

const pmsManualBookingCommandConfig = createPmsManualBookingProductionCommandConfig({
  connectionString: targetDatabaseUrl,
  pmsOperationsReady: Boolean(pmsOperationsRepository),
  roomPublication: pmsRoomPublicationRuntime,
});
const pmsManualBookingCommandRepository = pmsManualBookingCommandConfig
  ? createPgPmsManualBookingCommandRepository(pmsManualBookingCommandConfig)
  : undefined;

const bookingGuestPolicyCurrentOwnerEvidence = createBookingGuestPolicyCurrentOwnerEvidenceAdapter({
  booking: bookingGuestPolicyRepository,
  pms: propertySetupPmsRuntime.bookingGuestPolicyEvidence,
  catalog: bookingGuestPolicyCatalogCurrentOwnerEvidence,
});
const bookingMandatoryChargeConfirmationEvidence =
  createBookingMandatoryChargeConfirmationEvidenceAdapter(propertySetupPmsRuntime.mandatoryCharges);
const bookingGuestPolicyApplication = pmsRoomPublicationRuntime
  ? createBookingGuestPolicyProductionApplication({
      repository: bookingGuestPolicyRepository,
      catalogPool: propertySetupOwnerPool,
      ownerEvidence: {
        rooms: pmsRoomPublicationRuntime.readModel,
        pricing: pmsPricingReadModel,
        recurringPricing: propertySetupPmsRuntime.recurringPricing,
        mandatoryChargeConfirmation: bookingMandatoryChargeConfirmationEvidence,
      },
      currentOwnerEvidence: bookingGuestPolicyCurrentOwnerEvidence,
    })
  : undefined;
// Bank transfer and PayPal count for booking launch only while their acceptance is on (VAY-2139),
// and only the ones the booking page takes.
const financeManualPaymentReadiness = config.replacementPricingManualPaymentAcceptanceEnabled
  ? createFinanceManualPaymentReadinessReader({
      pool: propertySetupOwnerPool,
      methods: manualPaymentMethods,
    })
  : undefined;
// VAY-2662: the booking page status reads here, without locks and apart from guests' connections.
const bookingStatusReads = config.bookingStatusLockFreeReadsEnabled
  ? createBookingStatusReads(targetDatabaseUrl)
  : undefined;
// VAY-2732: the Prices page reads without locks, on a few connections of its own, so a publish or a
// booking page refresh of the hotel doesn't make it wait and give up. Saves keep the locking reads.
const pricingLockFreeReadPool = config.pricingLockFreeReadsEnabled
  ? createPublicPricingDisplayPool({
      connectionString: targetDatabaseUrl,
      max: 4,
      applicationName: "vayada-pricing-reads",
    })
  : undefined;
const bookingPublicationRuntime = (() => {
  const dependenciesMissing =
    config.apiRuntime !== "next" ||
    config.pmsOperationsSource !== "target" ||
    config.financeSource !== "target" ||
    !bookingDesignReadinessProvider ||
    !pmsRoomPublicationRuntime ||
    !pmsOperatingCalendarRuntime;
  if (dependenciesMissing && config.publicHotelProfileSource === "active_publication") {
    throw new Error(
      "Active Booking publication requires the next runtime and target Booking, PMS, Finance, and Platform Media dependencies",
    );
  }
  if (dependenciesMissing) return undefined;
  const mediaServing = config.platformMediaServing;
  return createBookingPublicationProductionRuntime({
    connectionString: targetDatabaseUrl,
    bookingHostBase: config.bookingHostBase,
    mediaResolver: pmsRoomPublicationRuntime.mediaResolver,
    design: bookingDesignReadinessProvider,
    guestRules: createBookingGuestChoicePublicationReader(propertySetupOwnerPool),
    rooms: pmsRoomPublicationRuntime.readModel,
    pricing: createReplacementPricingPublicationReader(propertySetupOwnerPool),
    pricingCurrency: pmsPricingReadModel,
    operatingCalendar: propertySetupPmsRuntime.operatingCalendar,
    inventory: pmsOperatingCalendarRuntime.inventory,
    finance: financePaymentReadinessReadModel,
    manualPayments: financeManualPaymentReadiness,
    manualMethods: manualPaymentMethods,
    financeScope: financePaymentReadinessReadModel,
    ...(bookingStatusReads &&
      mediaServing && {
        statusReads: {
          check: bookingStatusReads.check,
          owners: (reads) =>
            createBookingStatusOwners(reads, {
              connectionString: targetDatabaseUrl,
              mediaServing,
              ...(financeManualPaymentReadiness && { manualMethods: manualPaymentMethods }),
            }),
        },
      }),
    // Called per request, after `app` below exists.
    warn: (fields, message) => app.log.warn(fields, message),
  });
})();

const bookingGuestPolicyProjectionProjector = createBookingGuestPolicyOutboxProjector({
  pool: propertySetupOwnerPool,
  handler: createBookingGuestPolicyProjectionHandler({
    read: bookingGuestPolicyRepository,
    receipts: bookingGuestPolicyRepository,
    catalog: createPgBookingGuestPolicyCatalogProjectionPort({ pool: propertySetupOwnerPool }),
  }),
  // Arrival times and other guest policies reach the live booking page once applied (VAY-2129).
  // Where the public site serves setup publications (production), the projection has no signed-in
  // user, so the page is republished as the user who made it live (VAY-2350); the target-mode
  // refresher only runs without that runtime.
  afterApplied:
    config.publicHotelProfileSource === "active_publication" && bookingPublicationRuntime
      ? createBookingGuestPolicyLivePageRefresh({
          pool: propertySetupOwnerPool,
          refresh: bookingPublicationRuntime.refresh.bind(bookingPublicationRuntime),
          // Called by the background worker, after `app` below exists.
          warn: (fields, message) => app.log.warn(fields, message),
        })
      : refreshLivePublicPage
        ? async ({ propertyId }) => {
            await refreshLivePublicPage(propertyId).catch((error: unknown) =>
              process.emitWarning("Booking page refresh after a guest policy change failed", {
                code: "BOOKING_PAGE_REFRESH_FAILED",
                detail: error instanceof Error ? error.message : String(error),
              }),
            );
          }
        : undefined,
});

const propertySetupRouteStateReadPort = createPropertySetupRouteStateReadPort({
  draftRepository: propertySetupDraftRepository,
  trackRepository: hotelSetupTrackCommandRepository,
  ownerStateProviders: {
    hotel_catalog: createPropertySetupHotelCatalogStateProvider(hotelCatalogStep1Repository),
    booking: createPropertySetupBookingStateProvider({
      design: bookingDesignRepository,
      catalog: hotelCatalogStep1Repository,
      guestRules: { read: (scope) => bookingGuestChoiceStore.read(scope, "booking.settings.read") },
    }),
    pms: propertySetupPmsRuntime.provider,
    finance: createPropertySetupFinanceStateProvider({
      scope: createPgPropertySetupFinanceOwnerScopePort({ pool: propertySetupOwnerPool }),
      finance: financePaymentReadinessReadModel,
      pricing: pmsPricingReadModel,
      manualPayments: financeManualPaymentReadiness,
      billingPlan: createTargetFinanceBillingConfigReadPort({
        connectionString: targetDatabaseUrl,
        pool: propertySetupOwnerPool,
      }),
    }),
    review_lifecycle: createPropertySetupReviewLifecycleStateProvider({
      booking: bookingSetupLifecycleStatusRepository,
    }),
  },
});

const authSessionHandoffRepository =
  config.auth && config.authSession
    ? createPgAuthSessionHandoffRepository({ connectionString: config.auth.databaseUrl })
    : undefined;

const staffInvitationAcceptance = config.auth
  ? createPgStaffInvitationAcceptanceRepository({ connectionString: config.auth.databaseUrl })
  : undefined;

const staffInvitationRuntime =
  config.auth && config.authSession
    ? (() => {
        const repository = createPgStaffInvitationRepository({
          connectionString: config.auth.databaseUrl,
        });
        const deliveryRepository = createPgStaffInvitationDeliveryRepository({
          connectionString: config.auth.databaseUrl,
        });
        const removalJobRepository = createPgStaffRemovalJobRepository({
          connectionString: config.auth.databaseUrl,
        });
        return {
          repository,
          roles: createPgTeamRoleRepository({ connectionString: config.auth.databaseUrl }),
          deliveryRepository,
          removalJobRepository,
          delivery: createStaffInvitationDeliveryCoordinator({
            repository: deliveryRepository,
            provider: createWorkOSStaffInvitationProvider({
              apiKey: config.authSession.workosApiKey,
            }),
          }),
          removal: createStaffRemovalCoordinator({
            repository: removalJobRepository,
            provider: createWorkOSStaffRemovalProvider({
              apiKey: config.authSession.workosApiKey,
            }),
          }),
        };
      })()
    : undefined;

const adminTransferPool =
  config.auth && config.authSession && config.authSession.authFirstPartySurfaces.includes("pms-web")
    ? new pg.Pool({ connectionString: config.auth.databaseUrl, max: 5 })
    : undefined;
const adminTransferRuntime =
  adminTransferPool && config.auth && config.authSession
    ? (() => {
        const verifier = createWorkOSVerifier({
          jwksUrl: config.auth.workosJwksUrl,
          issuer: config.auth.workosIssuer,
          audience: config.auth.workosAudience,
        });
        return createAdminTransferCoordinator({
          pool: adminTransferPool,
          reauthentication: createWorkOSAdminReauthentication({
            apiKey: config.authSession.workosApiKey,
            clientId: config.authSession.workosClientId,
            callbackUrl: new URL(
              "/auth/admin-transfer/callback",
              config.authSession.authSurfaceOrigins["pms-web"],
            ).toString(),
            cookieSecret: config.authSession.authCookieSecret,
            async verifyProof(binding, state, accessToken) {
              const client = await adminTransferPool.connect();
              try {
                return await verifyAdminTransferProof(
                  client,
                  binding,
                  state,
                  accessToken,
                  verifier,
                );
              } finally {
                client.release();
              }
            },
          }),
        });
      })()
    : undefined;

const platformAdminDashboardRepository = createTargetPlatformAdminDashboardRepository({
  connectionString: targetDatabaseUrl,
});

if (config.airbnbImport && (!config.auth || !config.authSession || !pmsRoomSetupRuntime))
  throw new Error("Airbnb imports require authentication and canonical room setup");
const airbnbImportRuntime = config.airbnbImport
  ? createAirbnbImportRuntime({
      config: config.airbnbImport,
      connectionString: targetDatabaseUrl,
      allowedOrigins: config.authSession!.authAllowedOrigins,
    })
  : undefined;
// VAY-2539: Concierge's Instagram connection, only with CONCIERGE_ENABLED=true and for the listed hotels.
if (config.concierge && (!config.auth || !config.authSession))
  throw new Error("Concierge requires authentication");
const conciergeRuntime = config.concierge
  ? createConciergeRuntime({
      config: config.concierge,
      connectionString: targetDatabaseUrl,
      allowedOrigins: config.authSession!.authAllowedOrigins,
      resolvePropertyId: (hotelId) =>
        bookingCustomDomainRepository.resolveCanonicalPropertyId(hotelId),
      publicSite: publicHotelProfileRepository,
      payments: bookingPagePaymentSwitches(bookingWebCheckoutConfig),
      // `app` is made further down: read it when a message is logged.
      log: {
        info: (fields, message) => app.log.info(fields, message),
        warn: (fields, message) => app.log.warn(fields, message),
        error: (fields, message) => app.log.error(fields, message),
      },
      backgroundWorkers: config.backgroundWorkersEnabled,
      ai: {
        enabledProviders: enabledAiProvidersFromEnv(process.env),
        defaultMonthlyLimitMicroUsd: config.aiDefaultMonthlyBudgetMicroUsd,
        switches: aiSwitches,
      },
      ...(config.bookingEmailDelivery
        ? { emailDelivery: createResendBookingEmailDelivery(config.bookingEmailDelivery) }
        : {}),
    })
  : undefined;
// VAY-2247: the server's first run for the new setup in Booking Admin, behind HOTEL_FIRST_RUN_ENABLED.
// It only reuses runtimes built above; when one is missing the route stays unmounted (fail closed).
const hotelFirstRun = (() => {
  if (!config.hotelFirstRunEnabled) return undefined;
  const ordinary =
    "hotelSetupProfileCommand" in hotelSetupOrdinaryOptions ? hotelSetupOrdinaryOptions : undefined;
  const currency = ordinary?.hotelSetupCurrencyCommandPort;
  const profileCommand = ordinary?.hotelSetupProfileCommand;
  const readiness = bookingPublicationRuntime?.routes.readinessProvider;
  const calendarRuntime = pmsOperatingCalendarRuntime;
  const materialization = calendarRuntime?.routes.materializationPort;
  if (
    !hotelSetupOrdinaryPool ||
    !currency ||
    !profileCommand ||
    !pmsRoomSetupRuntime ||
    !financeSubscriptionService ||
    !readiness ||
    !calendarRuntime ||
    !materialization
  ) {
    process.emitWarning(
      "HOTEL_FIRST_RUN_ENABLED is on, but a runtime it needs is not configured; the first-run route stays unmounted",
    );
    return undefined;
  }
  const hotelFirstRunTerms = createBookingGuestTermsStore(propertySetupOwnerPool, (client) =>
    createPgBookingGuestPolicyScopeAuthorizationPort({ pool: client }),
  );
  return createHotelFirstRunRuntime({
    // Its own connection per run, outside the shared pools (VAY-2247 incident, 2026-10-21).
    lockPool: createDedicatedLockConnections(targetDatabaseUrl),
    pricingPool: propertySetupOwnerPool,
    profile: sharedHotelSetupStatusRepository,
    profileCommand,
    activateProperty: createOrdinaryHotelSetupActivation(hotelSetupOrdinaryPool),
    launchSettings: {
      async readDefaultLanguage(propertyId) {
        const settings = await findPropertyLaunchSettings(propertyId);
        return settings ? toLocalizationSettingsResponse(settings).defaultLanguage : null;
      },
    },
    pricingRead: pmsPricingReadModel,
    currency,
    roomRead: propertySetupPmsRuntime.roomFacts,
    paymentRead: financePaymentSetupRuntime.routes.readPort,
    payments: financePaymentSetupRuntime.routes.commandPort,
    calendarRead: calendarRuntime.routes.readPort,
    preview: calendarRuntime.routes.impactPreviewPort,
    calendar: calendarRuntime.routes.commandPort,
    materialization,
    guestRules: bookingGuestChoiceStore,
    terms: {
      read: (scope) => hotelFirstRunTerms.read(scope),
      // The first run only saves the non-empty default text, so the saved text is never null here.
      save: async (scope, text, expected) => ({
        termsText: (await hotelFirstRunTerms.save(scope, text, expected)).termsText ?? "",
      }),
    },
    designRead: bookingDesignRepository,
    design: bookingDesignRepository,
    plans: financeSubscriptionService,
    readiness,
    ...(bookingStatusReads &&
      bookingPublicationRuntime && {
        stateReads: createHotelFirstRunStateReads(
          bookingStatusReads,
          bookingPublicationRuntime.routes.statusReadinessProvider,
        ),
      }),
    lifecycle: { isLive: (propertyId) => isHotelLive(hotelSetupOrdinaryPool, propertyId) },
  });
})();
// VAY-2247 wave 2: the setup checklist both dashboards show, with the first run (it reads its state).
const hotelSetupChecklist = (() => {
  if (!hotelFirstRun) return undefined;
  const checklist = createPgHotelSetupChecklistRepository(propertySetupOwnerPool);
  // As the booking page's card acceptance: until it is on, online cards say "Later" (VAY-2205).
  const onlineCardsOffered =
    config.replacementPricingAcceptanceEnabled === true &&
    config.replacementPricingCardAcceptanceEnabled === true &&
    !!stripeBookingPaymentProvider;
  return (context: Parameters<typeof hotelFirstRun>[0]) =>
    createHotelSetupChecklistService({
      firstRun: hotelFirstRun(context),
      ...checklist,
      onlineCardsOffered,
    });
})();
const app = buildApp({
  // VAY-2512: the MCP sign-in gate, only with MCP_RESOURCE_URL and MCP_AUTHORIZATION_SERVER.
  ...(config.mcp
    ? {
        mcp: {
          ...config.mcp,
          verify: createMcpTokenVerifier({
            issuer: config.mcp.authorizationServer,
            resource: config.mcp.resource,
          }),
          // VAY-2515: the tools, each call checked against its connection and logged.
          connections: aiConnectionStore,
          actionLog: mcpActionLog,
          // VAY-2528: with AI changes on, the changes the person may ask for; the link in each
          // answer opens the PMS's one-tap page.
          ...(aiChanges && config.authSession?.authSurfaceOrigins["pms-web"]
            ? {
                changes: {
                  propose: aiChanges.proposeChange,
                  find: aiChanges.find,
                  changesState: (organizationId: string) =>
                    aiSwitches.changesState("mcp", organizationId),
                  // VAY-2725: a new hotel's setup changes need only MCP on.
                  setupState: (organizationId: string) => aiSwitches.state("mcp", organizationId),
                  pmsOrigin: config.authSession.authSurfaceOrigins["pms-web"],
                  // VAY-2559: an AI app's Undo of its own change (undo_change).
                  undo: aiChanges.undo,
                  // VAY-2532 F: whether a booking page publish an AI app asked for is live yet,
                  // read as the person it ran for.
                  ...(bookingPublicationRuntime
                    ? {
                        publication: (
                          operation: { organizationId: string; propertyId: string; userId: string },
                          publicationId: string,
                        ) =>
                          bookingPublicationRuntime.routes.repository.getPublicationStatus({
                            organizationId: operation.organizationId,
                            propertyId: operation.propertyId,
                            operationId: publicationId,
                            actorUserId: operation.userId,
                          }),
                      }
                    : {}),
                },
              }
            : {}),
        },
      }
    : {}),
  airbnbImports: airbnbImportRuntime && {
    ...airbnbImportRuntime.routes,
    prepare: airbnbImportPrepare(
      pmsChannexManagementCommandPort,
      config.channexManagement.capabilityModes.connection,
    ),
  },
  ...(conciergeRuntime
    ? {
        concierge: {
          connect: conciergeRuntime.routes,
          deauthorize: conciergeRuntime.deauthorize,
          webhooks: conciergeRuntime.webhooks,
        },
        conciergeOffers: conciergeRuntime.offers,
      }
    : {}),
  databaseHealth: postgresRuntime.healthCheck(targetDatabaseUrl),
  trustProxy: PRODUCTION_TRUST_PROXY,
  auth: apiAuth,
  browserAllowedOrigins: config.authSession?.authAllowedOrigins ?? [],
  authSession:
    config.auth && config.authSession
      ? {
          authKitClient: createWorkOSAuthKitClient({
            apiKey: config.authSession.workosApiKey,
            clientId: config.authSession.workosClientId,
            cookiePassword: config.authSession.authCookieSecret,
          }),
          identityRepository: createPgIdentityRepository({
            connectionString: config.auth.databaseUrl,
          }),
          lifecycleCommandBus: createPgIdentityLifecycleCommandBus({
            connectionString: config.auth.databaseUrl,
          }),
          productAuditSink: createPgProductAuditSink({
            connectionString: config.auth.databaseUrl,
          }),
          handoffRepository: authSessionHandoffRepository,
          hotelAccountAgreements,
          tokenVerifier: createWorkOSVerifier({
            jwksUrl: config.auth.workosJwksUrl,
            issuer: config.auth.workosIssuer,
            audience: config.auth.workosAudience,
          }),
          logoutReturnUrl: config.authSession.authLogoutUrl,
          allowedOrigins: config.authSession.authAllowedOrigins,
          compatibilityCallbackOrigin: config.authSession.authCompatibilityCallbackOrigin,
          oauthStateSecret: config.authSession.oauthStateSecret,
          requiredOrganizationKind: "platform",
          surfacePolicies: {
            "platform-admin": {
              requiredOrganizationKind: "platform",
              logoutReturnUrl: config.authSession.authLogoutUrl,
              requiredMembershipRoleKey: "platform_admin",
              publicOrigin: config.authSession.authSurfaceOrigins["platform-admin"],
              firstPartySession:
                config.authSession.authFirstPartySurfaces.includes("platform-admin"),
            },
            "booking-admin": {
              requiredOrganizationKind: "hotel_group",
              logoutReturnUrl:
                config.authSession.authBookingAdminLogoutUrl ?? config.authSession.authLogoutUrl,
              legacyJwtSecret: config.authSession.authLegacyBookingJwtSecret,
              legacyJwtUserType: "hotel",
              publicOrigin: config.authSession.authSurfaceOrigins["booking-admin"],
              firstPartySession:
                config.authSession.authFirstPartySurfaces.includes("booking-admin"),
              requiredResourceLink: {
                product: "booking",
                resourceType: "booking_hotel",
              },
            },
            "pms-web": {
              requiredOrganizationKind: "hotel_group",
              logoutReturnUrl:
                config.authSession.authPmsWebLogoutUrl ?? config.authSession.authLogoutUrl,
              legacyJwtSecret: config.authSession.authLegacyPmsJwtSecret,
              legacyJwtUserType: "hotel",
              publicOrigin: config.authSession.authSurfaceOrigins["pms-web"],
              firstPartySession: config.authSession.authFirstPartySurfaces.includes("pms-web"),
              requireExplicitOrganizationSelection: true,
              selectedOrganizationCookieName: "vayada_pms_selected_org",
              requiredResourceLink: {
                product: "pms",
                resourceType: "pms_property",
              },
            },
          },
          cookieSecure: config.authSession.authCookieSecure,
          cookieDomain: config.authSession.authCookieDomain,
          adminTransfer: adminTransferRuntime,
          staffInvitationJoin: staffInvitationAcceptance && {
            repository: createPgStaffInvitationJoinRepository({
              connectionString: config.auth.databaseUrl,
            }),
            acceptance: staffInvitationAcceptance,
          },
        }
      : undefined,
  workosWebhooks:
    config.auth && config.authSession?.workosWebhookSecret
      ? {
          secret: config.authSession.workosWebhookSecret,
          verifier: createWorkosWebhookVerifier({
            apiKey: config.authSession.workosApiKey,
            secret: config.authSession.workosWebhookSecret,
          }),
          store: createPgWorkosWebhookStore({
            connectionString: config.auth.databaseUrl,
          }),
          staffInvitationAcceptance,
        }
      : undefined,
  providerWebhooks: hasProviderWebhookSecret
    ? {
        secrets: providerWebhookSecrets,
        stripeConnectMode: config.providerWebhooks.stripeConnectMode,
        modes: {
          stripe: config.providerWebhooks.stripeMode,
          xendit: config.providerWebhooks.xenditMode,
          channex: config.providerWebhooks.channexMode,
        },
        channexReviewMode: config.providerWebhooks.channexReviewMode,
        channexMessagePropertyIds: config.channexManagement.messagePropertyIds,
        ...airbnbAlterationRuntime?.webhookOptions,
        channexBookingPromotionEnabled:
          config.channexManagement.capabilityModes.bookingSync === "mutating" &&
          config.channexManagement.bookingMutationOwner === "target",
        store: createPgProviderWebhookStore({
          connectionString: targetDatabaseUrl,
          stripeConnectProvider,
          stripePaymentProvider: stripeBookingPaymentProvider,
          channexExcludedIds: channexExcludedIds(config.channexManagement.apiBaseUrl),
          afterPaymentChange,
        }),
        pmsInboxDeliveryReceipts,
      }
    : undefined,
  bookingReservationsRepository,
  financePaymentSetup: {
    ...financePaymentSetupRuntime.routes,
    manualPayments: financeManualPaymentReadiness,
    // VAY-2583: the same rate coverage as Payments' own save.
    ratePaymentCoverage: financeRepository?.ratePaymentCoverage,
  },
  publicPageRefresh: refreshLivePublicPage,
  bookingGuestChoices: {
    store: bookingGuestChoiceStore,
    termsStore: createBookingGuestTermsStore(propertySetupOwnerPool, (client) =>
      createPgBookingGuestPolicyScopeAuthorizationPort({ pool: client }),
    ),
    propertyAccessRepository: bookingPropertyAccessRepository,
  },
  bookingLocationMap: bookingLocationMapRepository
    ? {
        repository: bookingLocationMapRepository,
        propertyAccessRepository: bookingPropertyAccessRepository,
      }
    : undefined,
  bookingRoomSorting: bookingRoomSortingRepository
    ? {
        repository: bookingRoomSortingRepository,
        propertyAccessRepository: bookingPropertyAccessRepository,
      }
    : undefined,
  partnerConnections: partnerConnectionsRepository
    ? {
        repository: partnerConnectionsRepository,
        propertyAccessRepository: bookingPropertyAccessRepository,
        promoCodes: partnerPromoCodesRepository,
        bookings: partnerBookingsRepository,
      }
    : undefined,
  accountBookingPage: accountBookingPagesRepository
    ? {
        repository: accountBookingPagesRepository,
        propertyAccessRepository: bookingPropertyAccessRepository,
      }
    : undefined,
  bookingHostNotifications: bookingHostNotificationsRepository
    ? {
        repository: bookingHostNotificationsRepository,
        propertyAccessRepository: bookingPropertyAccessRepository,
        // "Retry sync" posts PMS → Channel manager's sync command: offer it where that command runs.
        syncRetryDomains: pmsChannexManagementCommandPort
          ? (["ari", "booking"] as const).filter(
              (domain) =>
                config.channexManagement.capabilityModes[
                  domain === "ari" ? "ariSync" : "bookingSync"
                ] === "mutating",
            )
          : [],
        // VAY-2552: Concierge's alerts in the bell, only for its hotels (none while it is off).
        conciergePropertyIds: new Set(config.concierge?.propertyIds ?? []),
      }
    : undefined,
  bookingGuestPolicy: bookingGuestPolicyApplication
    ? {
        application: bookingGuestPolicyApplication,
        propertyAccessRepository: bookingPropertyAccessRepository,
      }
    : undefined,
  bookingChangeRequestRepository: bookingWebCheckoutAdapter,
  bookingAddonItemsRepository,
  bookingPromoCodesRepository,
  bookingDashboardMetricsReadPort,
  bookingPropertyAccessRepository,
  bookingHostActions: pmsOperationsRepository
    ? createBookingHostActions({
        pool: new pg.Pool({ connectionString: targetDatabaseUrl }),
        inventory: withPmsHostDateCredit(createTargetPmsInventoryReservationPort()),
        guards: {
          ...targetBookingHostActionGuards,
          payment: createFinanceHostBookingPayments(stripeBookingPaymentProvider),
        },
        cardRefunds: stripeBookingPaymentProvider,
      })
    : undefined,
  pmsConfirmationEmails:
    pmsOperationsRepository && config.bookingEmailDelivery
      ? createPmsConfirmationEmails(targetDatabaseUrl)
      : undefined,
  pmsOperationsRepository,
  ...(pmsInboxRuntime?.routes ?? {}),
  pmsInboxSendingEnabled: config.pmsInboxSendingEnabled,
  pmsChannexManagement: pmsChannexManagementRepository
    ? {
        repository: pmsChannexManagementRepository,
        noShowReports: noShowReportPool ? createNoShowReportingStore(noShowReportPool) : undefined,
        noShowReportingEnabled,
        noShowReportingPropertyId: config.channexManagement.stagingNoShowEnabled
          ? config.channexManagement.stagingRestrictionsPropertyId
          : undefined,
        // VAY-2108: under the claimed scope booking sync is per hotel and pull-driven, so the routes
        // offer no sync_bookings command. VAY-2622: a refused import of an owned hotel can still be
        // retried (claimedBookingRecoveryPropertyIds below); the claimed booking worker imports it.
        capabilityModes:
          config.channexManagement.scope === "claimed"
            ? { ...config.channexManagement.capabilityModes, bookingSync: "observe_only" }
            : config.channexManagement.capabilityModes,
        connectionOnly:
          channexConnectionOnlyScope(config.channexManagement) ||
          channexClaimedScope(config.channexManagement),
        publishedOfferProvisioningEnabled:
          config.channexManagement.stagingPublishedOffersEnabled === true || channexClaimedAri,
        publishedOfferProvisioningPropertyIds: channexClaimedAri ? channexOwnedIdsLive : undefined,
        claimedOwnedPropertyIds: channexClaimedAri ? (channexOwnedIdsLive ?? []) : undefined,
        // VAY-2622: the claimed booking worker (channexBookingWorkerEnabled below) imports each
        // owned hotel's jobs, a Retry import included.
        claimedBookingRecoveryPropertyIds: channexClaimedBookingRecovery
          ? (channexOwnedIdsLive ?? [])
          : undefined,
        publishedOfferProvisioningPropertyId:
          config.channexManagement.stagingRestrictionsPropertyId,
        commandPort: pmsChannexManagementCommandPort,
        iframeSessionPort: pmsChannexIframeSessionPort,
        // VAY-2656: the self-serve ready check, only with self-serve set-up on.
        selfServe: channexSelfServeReadiness
          ? {
              readiness: channexSelfServeReadiness,
              propertyIds: config.channexManagement.selfServePropertyIds ?? [],
              allows: (propertyId: string) =>
                selfServeAllows(channexSelfServePool!, channexSelfServeHotels, propertyId),
              setup: channexSelfServeSetup,
              channels: channexSelfServeChannels?.port,
            }
          : undefined,
      }
    : undefined,
  propertyPlanReadRepository,
  pmsManualBookingPreview:
    pmsOperationsRepository && pmsRoomPublicationRuntime
      ? {
          pms: pmsOperationsRepository,
          publication: createManualBookingPricingPublicationReader(propertySetupOwnerPool),
          booking: {
            listAddonItemsByHotelId: (propertyId) =>
              bookingAddonItemsRepository.listAddonItemsByHotelId(propertyId),
          },
        }
      : undefined,
  pmsManualBookingCreate: pmsManualBookingCommandRepository
    ? { command: pmsManualBookingCommandRepository }
    : undefined,
  channexOfferPreview:
    config.pmsOperationsSource === "target"
      ? {
          read: (context, propertyId) =>
            readChannexOfferPreview(propertySetupOwnerPool, context, propertyId),
        }
      : undefined,
  replacementPricing:
    config.pmsOperationsSource === "target"
      ? {
          commands: (context) => createReplacementPricingCommands(propertySetupOwnerPool, context),
          ...(pricingLockFreeReadPool && {
            readCommands: (context) =>
              createReplacementPricingCommands(pricingLockFreeReadPool, context),
          }),
          manualPayments: financeManualPaymentReadiness,
          bankTransfers: !!bankTransferBookings,
          // The booking page's own rates and cache (VAY-2390): no second provider.
          guestDisplayRate: createPricingGuestDisplayRateReader({
            pool: propertySetupOwnerPool,
            displayRates: bookingWebDisplayRates,
          }),
          cardReadiness: createPricingCardReadinessReader({
            pool: propertySetupOwnerPool,
            finance: financePaymentReadinessReadModel,
            // As the booking page's card acceptance: acceptance and card switched on, Stripe configured.
            cardAcceptanceEnabled:
              config.replacementPricingAcceptanceEnabled === true &&
              config.replacementPricingCardAcceptanceEnabled === true &&
              !!stripeBookingPaymentProvider,
            depositAcceptanceEnabled: config.replacementPricingDepositAcceptanceEnabled === true,
          }),
        }
      : undefined,
  pmsPricing: pmsGuestPolicySetupCommands
    ? {
        commandPort: pmsGuestPolicySetupCommands.pricing,
        readPort: pmsPricingReadModel,
        currencyCapabilitiesReadPort: PMS_PRICING_CURRENCY_CAPABILITIES_PORT,
        // VAY-2390 P5: the Owner's protected change checks its blockers in its own transaction,
        // so the fail-closed guard (still required) is never consulted.
        currencyChangeCommandPort: createPgPmsPricingCommandRepository({
          connectionString: targetDatabaseUrl,
          currencyChangeGuard: PMS_PRICING_CURRENCY_CHANGE_FAIL_CLOSED_GUARD,
          ownerCurrencyChange: true,
          max: 2,
        }),
      }
    : undefined,
  pmsRecurringPricing: pmsGuestPolicySetupCommands
    ? { readPort: propertySetupPmsRuntime.recurringPricing }
    : undefined,
  pmsMandatoryChargeConfirmation: pmsGuestPolicySetupCommands
    ? {
        commandPort: pmsGuestPolicySetupCommands.mandatoryCharges,
        readPort: propertySetupPmsRuntime.mandatoryCharges,
      }
    : undefined,
  pmsOperatingCalendar: pmsOperatingCalendarRuntime?.routes,
  pmsRoomSetup: pmsRoomSetupRuntime
    ? {
        facts: {
          commandPort: pmsRoomSetupRuntime.roomFactsCommands,
          factsReadPort: propertySetupPmsRuntime.roomFacts,
          bindingReadPort: propertySetupPmsRuntime.roomFacts,
          unitReadPort: propertySetupPmsRuntime.roomFacts,
          capacityReadPort: propertySetupPmsRuntime.roomFacts,
        },
        // "Total rooms" in the PMS room form and the setup rooms step (VAY-2469).
        physicalUnits: {
          commandPort: {
            reconcilePhysicalRoomUnits: followInCalendar(
              pmsRoomSetupRuntime.physicalUnits.reconcilePhysicalRoomUnits.bind(
                pmsRoomSetupRuntime.physicalUnits,
              ),
            ),
          },
        },
      }
    : undefined,
  pmsPhysicalRoomManagement: pmsPhysicalRoomManagement
    ? {
        commandPort: {
          managePhysicalRoom: followInCalendar(
            pmsPhysicalRoomManagement.managePhysicalRoom.bind(pmsPhysicalRoomManagement),
          ),
        },
      }
    : undefined,
  // A room's label is part of its room count's revision, so naming new rooms moves it too.
  pmsPhysicalRoomOperationalLabels: pmsPhysicalRoomOperationalLabels
    ? {
        commandPort: {
          setPhysicalRoomOperationalLabel: followInCalendar(
            pmsPhysicalRoomOperationalLabels.setPhysicalRoomOperationalLabel.bind(
              pmsPhysicalRoomOperationalLabels,
            ),
          ),
        },
      }
    : undefined,
  pmsModuleActivationRepository,
  pmsNavigationModuleRepository,
  pmsGuestRegistrationRepository,
  pmsGuestProfileRepository,
  pmsCheckinSettingsRepository,
  pmsGuestStayTimesRepository,
  bookingModuleRepository,
  ...hotelSetupOrdinaryOptions,
  hotelFirstRun,
  hotelSetupChecklist,
  hotelAccountAgreements,
  ...(propertyListingSource ? { propertyListingSource } : {}),
  // VAY-2444: needs signed-in users, so only with WorkOS auth configured.
  googleMapsLinks: config.auth ? {} : undefined,
  financialsActivationPropertyIds: config.financialsActivationPropertyIds,
  pmsReviewRepository: createPgPmsReviewRepository({
    connectionString: targetDatabaseUrl,
    guestReviews: createPgGuestReviewCommands({
      connectionString: targetDatabaseUrl,
      provider:
        config.channexManagement.capabilityModes.reviews === "mutating" &&
        config.channexManagement.apiBaseUrl &&
        config.channexManagement.apiKey
          ? createChannexGuestReviews({
              apiBaseUrl: config.channexManagement.apiBaseUrl,
              apiKey: config.channexManagement.apiKey,
            })
          : undefined,
    }),
    replies: createPgReviewReplyCommands({
      connectionString: targetDatabaseUrl,
      provider:
        config.channexManagement.capabilityModes.reviews === "mutating" &&
        config.channexManagement.apiBaseUrl &&
        config.channexManagement.apiKey
          ? createChannexReviewReplies({
              apiBaseUrl: config.channexManagement.apiBaseUrl,
              apiKey: config.channexManagement.apiKey,
            })
          : undefined,
    }),
  }),
  pmsOperationsCommandRepository,
  pmsRoomClosureRepository,
  pmsLinkedInventoryGroupCommandRepository,
  bookingAcceptanceSettings,
  sameDayBookingSettings,
  pmsRoomAssignmentSettings,
  pmsRoomAssignmentHistory,
  pmsCalendarAutoOpenSettings,
  pmsOperatingCalendarRefresh: pmsCalendarRoomRefreshPorts
    ? (actor) =>
        refreshPmsOperatingCalendarRooms(pmsCalendarRoomRefreshPorts, actor, {
          acceptTimeZone: true,
        })
    : undefined,
  pmsRoomPublication: pmsRoomPublicationRuntime
    ? {
        mediaCommandPort: pmsRoomPublicationRuntime.commandRepository,
        amenitiesCommandPort: pmsRoomPublicationRuntime.commandRepository,
        snapshotPort: pmsRoomPublicationRuntime.readModel,
        // VAY-2727: a new hotel's room photos from addresses, with the hotel photos' guard and
        // daily cap (VAY-2726).
        ...(platformMediaRuntime
          ? {
              photoImports: {
                fetchImage: (url: string, timeoutMs: number) =>
                  fetchGuardedImage(url, { timeoutMs }),
                createMedia: (context, input) =>
                  createPropertyMediaFromBytes(
                    {
                      ...platformMediaRuntime.routes,
                      resolveRequestPersistence:
                        hotelSetupOrdinaryLogo?.uploads.resolveRequestPersistence,
                    },
                    { context, ...input },
                  ),
                mediaReadPort: pmsRoomPublicationRuntime.commandRepository,
                importedSince: platformMediaRuntime.routes.repository.countPhotoImportsSince
                  ? (organizationId: string, since: Date) =>
                      platformMediaRuntime.routes.repository.countPhotoImportsSince!({
                        organizationId,
                        since: since.toISOString(),
                      })
                  : undefined,
              } satisfies RoomPhotoImports,
            }
          : {}),
      }
    : undefined,
  pmsInventoryPublicOfferProjector: routePmsInventoryPublicOfferProjector,
  bookingGuestPiiPort,
  financeRepository,
  financeBankTransfer: bankTransferRepository ? { repository: bankTransferRepository } : undefined,
  financePayoutDestination: payoutDestinationRepository
    ? { repository: payoutDestinationRepository, open: vayadaPaymentManageable }
    : undefined,
  vayadaPaymentWebhooks:
    handleVayadaPaymentWebhook && config.vayadaPaymentStripe?.webhookSecret
      ? { secret: config.vayadaPaymentStripe.webhookSecret, handle: handleVayadaPaymentWebhook }
      : undefined,
  vayadaPaymentLiveWebhooks:
    handleVayadaPaymentWebhook && config.vayadaPaymentStripeLive?.webhookSecret
      ? { secret: config.vayadaPaymentStripeLive.webhookSecret, handle: handleVayadaPaymentWebhook }
      : undefined,
  vayadaPaymentPayouts: vayadaPaymentPayoutRepository
    ? { repository: vayadaPaymentPayoutRepository }
    : undefined,
  // VAY-2584: the hotel owner's own statement, from the same ledger as staff's payouts.
  financePayoutStatement: vayadaPaymentPayoutRepository
    ? { repository: vayadaPaymentPayoutRepository }
    : undefined,
  // VAY-2348: booking windows per payment method, on the ordinary API login (finance).
  financePaymentWindows: config.auth
    ? {
        repository: createPaymentMethodWindowsRepository(
          new pg.Pool({
            connectionString: targetDatabaseUrl,
            connectionTimeoutMillis: 5_000,
            max: 2,
          }),
        ),
      }
    : undefined,
  financeSubscriptionService,
  financeOtaCommissionSettingsRepository,
  financeExpenses: financeExpenseRuntime
    ? {
        ...financeExpenseRuntime.routes,
        ...(platformMediaRuntime
          ? {
              receiptMedia: {
                read: financeExpenseRuntime.routes.expenses,
                signer: platformMediaRuntime.privateDownloads.signer,
                serving: platformMediaRuntime.privateDownloads.serving,
              },
            }
          : {}),
      }
    : undefined,
  financeRevenue: financeRevenueRuntime?.routes,
  financeDashboard: financeDashboardRuntime?.routes,
  financeProfitLoss: financeProfitLossRuntime?.routes,
  financeFolios: financeFolioRuntime
    ? {
        ...financeFolioRuntime.routes,
        expenseExports: financeExpenseRuntime!.routes.read,
        profitLossExports: financeProfitLossRuntime?.routes.read,
        revenueExports: financeRevenueRuntime?.routes.read,
        dashboardExports: financeDashboardRuntime?.routes.read,
        ...(platformMediaRuntime
          ? {
              exportDownloads: {
                read: financeFolioRuntime.routes.exports,
                signer: platformMediaRuntime.privateDownloads.signer,
                serving: platformMediaRuntime.privateDownloads.serving,
              },
            }
          : {}),
      }
    : undefined,
  pmsInboxAttachmentMedia:
    pmsInboxRuntime && platformMediaRuntime
      ? {
          read: createPgPmsInboxAttachmentMediaReadPort({ connectionString: targetDatabaseUrl }),
          signer: platformMediaRuntime.privateDownloads.signer,
          serving: platformMediaRuntime.privateDownloads.serving,
        }
      : undefined,
  pmsFinanceCompatibilityRepository,
  financeXenditBankValidator: xenditBankValidator,
  financePublicHotelProfileRepository,
  financePublicHotelPropertyResolver,
  platformContactIntake: {
    repository: createPgPlatformContactIntakeRepository({
      connectionString: targetDatabaseUrl,
    }),
    allowedOrigins: config.contactIntakeAllowedOrigins,
  },
  platformAdminDashboardRepository,
  platformAdminSmokeRecovery:
    config.authSession && pmsOperationsCommandRepository?.cancelManualBooking
      ? {
          commandRepository: pmsOperationsCommandRepository,
          receiptSecret: config.authSession.workosApiKey,
        }
      : undefined,
  hotelPropertyDeletion: {
    repository: createPgHotelPropertyDeletionRepository({ connectionString: targetDatabaseUrl }),
  },
  platformPropertyLifecycle: {
    impactRepository: createPgPlatformPropertyLifecycleImpactRepository({
      connectionString: targetDatabaseUrl,
    }),
    commandRepository: createPgPlatformPropertyLifecycleCommandRepository({
      connectionString: targetDatabaseUrl,
    }),
    provisioningRepository: createPgPlatformPropertyProvisioningRepository({
      connectionString: targetDatabaseUrl,
      setupRepository: sharedHotelSetupStatusRepository,
    }),
  },
  platformAiBudgets: { admin: aiBudgetAdmin },
  platformAiSwitches: { admin: aiSwitchAdmin },
  // VAY-2553: whether or not Concierge is on, a guest's chat can be deleted on request.
  platformConciergeGuestChats: {
    deletion: createPgConciergeGuestDeletion({
      connectionString: targetDatabaseUrl,
      max: 1,
      ...(conciergeRuntime ? { nameMissingGuests: conciergeRuntime.nameMissingGuests } : {}),
    }),
  },
  platformPropertySlug: {
    command: createPropertySlugChangeCommand({
      connectionString: targetDatabaseUrl,
      // A live page is republished only where the public site serves setup publications.
      ...(config.publicHotelProfileSource === "active_publication" && bookingPublicationRuntime
        ? {
            refresh: bookingPublicationRuntime.refresh.bind(bookingPublicationRuntime),
            readiness: bookingPublicationRuntime.routes.readinessProvider,
          }
        : {}),
    }),
  },
  pmsOperationsAllowedOrigins: config.pmsOperationsAllowedOrigins,
  bookingSettingsRepository,
  bookingSettingsWriteRepository: bookingSettingsRepository,
  propertyLaunchSettingsRepository,
  publicBookabilityPublisher: routePublicBookabilityPublisher,
  bookingPublicationRefresh:
    config.publicHotelProfileSource === "active_publication" && bookingPublicationRuntime
      ? { refresh: bookingPublicationRuntime.refresh.bind(bookingPublicationRuntime) }
      : undefined,
  bookingCustomDomainRepository,
  bookingCustomDomainVerifier,
  hotelAccountInviteCodeRepository: createPgHotelAccountInviteCodeRepository({
    connectionString: targetDatabaseUrl,
  }),
  hotelAccountInvites: { repository: hotelAccountInviteRepository },
  preparedImportRepository: createPgPreparedImportRepository(targetDatabaseUrl),
  isHotelLive: hotelSetupOrdinaryPool
    ? (propertyId: string) => isHotelLive(hotelSetupOrdinaryPool, propertyId)
    : undefined,
  profileImageMediaRepository: platformMediaRuntime?.profileMediaRepository,
  sharedHotelSetupStatusRepository,
  propertyNearbyRepository: config.auth
    ? createPgPropertyNearbyRepository(targetDatabaseUrl)
    : undefined,
  publicNearby:
    config.publicHotelProfileSource === "active_publication"
      ? {
          repository: createPgPublicNearbyRepository(targetDatabaseUrl),
          discovery: createPgPropertyNearbyDiscoveryRepository(targetDatabaseUrl),
          apiKey:
            process.env.GOOGLE_NEARBY_ENABLED === "true"
              ? process.env.GOOGLE_PLACES_SERVER_API_KEY
              : undefined,
        }
      : undefined,
  propertyNearbyDiscovery: config.auth
    ? {
        repository: createPgPropertyNearbyDiscoveryRepository(targetDatabaseUrl),
        apiKey:
          process.env.GOOGLE_NEARBY_ENABLED === "true"
            ? process.env.GOOGLE_PLACES_SERVER_API_KEY
            : undefined,
      }
    : undefined,
  hotelSetupTrackCommandRepository,
  propertySetupDraftCommandRepository,
  propertySetupRouteStateReadPort,
  propertyMediaCommandRepository: platformMediaRuntime?.propertyMediaCommands,
  hotelCatalogStep1: platformMediaRuntime
    ? {
        repository: hotelCatalogStep1Repository,
        mediaCommands: platformMediaRuntime.propertyMediaCommands,
        // VAY-2726: a new hotel's photos from the addresses an AI app (or person) sends.
        photoImports: {
          fetchImage: (url: string, timeoutMs: number) => fetchGuardedImage(url, { timeoutMs }),
          createMedia: (context, input) =>
            createPropertyMediaFromBytes(
              {
                ...platformMediaRuntime.routes,
                resolveRequestPersistence:
                  hotelSetupOrdinaryLogo?.uploads.resolveRequestPersistence,
              },
              { context, ...input },
            ),
          importedSince: platformMediaRuntime.routes.repository.countPhotoImportsSince
            ? (organizationId: string, since: Date) =>
                platformMediaRuntime.routes.repository.countPhotoImportsSince!({
                  organizationId,
                  since: since.toISOString(),
                })
            : undefined,
        },
      }
    : undefined,
  bookingDesign: {
    commandPort: bookingDesignRepository,
    propertyAccessRepository: bookingPropertyAccessRepository,
    readPort: bookingDesignRepository,
  },
  bookingDesignReadiness: bookingDesignReadinessProvider
    ? {
        propertyAccessRepository: bookingPropertyAccessRepository,
        readinessPort: bookingDesignReadinessProvider,
      }
    : undefined,
  bookingPublication: bookingPublicationRuntime
    ? {
        ...bookingPublicationRuntime.routes,
        propertyAccessRepository: bookingPropertyAccessRepository,
        publicSiteServesPublications: config.publicHotelProfileSource === "active_publication",
      }
    : undefined,
  identityPrivacyRepository: config.auth
    ? createPgIdentityPrivacyRepository({
        connectionString: config.auth.databaseUrl,
      })
    : undefined,
  identityLifecycleCommandBus: config.auth
    ? createPgIdentityLifecycleCommandBus({
        connectionString: config.auth.databaseUrl,
      })
    : undefined,
  identityAdminUsersReadRepository: config.auth
    ? createPgIdentityAdminUsersReadRepository({
        connectionString: config.auth.databaseUrl,
      })
    : undefined,
  staffInvitations: staffInvitationRuntime,
  identityPrivacyAllowedOrigins: config.identityPrivacyAllowedOrigins,
  identityPrivacyClientAddressKey: config.authSession?.privacyClientAddressKey,
  publicHotelProfileRepository,
  aiActivityStore,
  aiConnections: {
    store: aiConnectionStore,
    // VAY-2633: Remove clears the AI app's grant at WorkOS at once (the upkeep's own call).
    ...(config.authSession?.workosApiKey
      ? {
          grantRevoker: createWorkOSAuthorizedAppRevoker({
            apiKey: config.authSession.workosApiKey,
          }),
        }
      : {}),
    allowedOrigins: config.authSession?.authAllowedOrigins ?? [],
    // VAY-2512: the connect page, only with MCP set up; open where staff's MCP switch is on for
    // the account (VAY-2510), the same switch /mcp answers by. The test week switches it on for
    // our test accounts only.
    ...(config.mcp && config.authSession
      ? {
          connect: (() => {
            const workos = new WorkOS(config.authSession.workosApiKey, {
              clientId: config.authSession.workosClientId,
              maxRetries: 0,
              timeout: 10_000,
            });
            return {
              available: (organizationId: string) => aiLimits.isOn("mcp", organizationId),
              complete: (input: { externalAuthId: string; user: { id: string; email: string } }) =>
                workos.connect.completeOAuth2({
                  externalAuthId: input.externalAuthId,
                  user: input.user,
                }),
            };
          })(),
          mcpAddress: config.mcp.resource,
        }
      : {}),
  },
  aiPendingActions: aiChanges?.routes,
  aiUndo: aiChanges?.undo,
  aiChangeList: aiChanges?.changeList,
  aiLimits,
  assistant,
  bookingWebCheckoutAdapter,
  bookingWebDisplayRates,
  bookingWebAttributionSink:
    config.bookingWebEventSink === "target" && config.auth
      ? createPgBookingWebEventSink({
          connectionString: targetDatabaseUrl,
        })
      : undefined,
  platformMedia: platformMediaRuntime
    ? {
        ...platformMediaRuntime.routes,
        resolveRequestPersistence: hotelSetupOrdinaryLogo?.uploads.resolveRequestPersistence,
      }
    : undefined,
});
aiChanges?.start(app);

const adminRoleWorker =
  config.backgroundWorkersEnabled && config.auth && config.authSession
    ? startAdminRoleWorker({
        connectionString: config.auth.databaseUrl,
        provider: createWorkOSAdminRoleProvider(config.authSession.workosApiKey),
        warn: () =>
          app.log.warn(
            "Account-admin role reconciliation worker failed; durable lease recovery will retry",
          ),
      })
    : undefined;

const staffRemovalWorker =
  config.backgroundWorkersEnabled && staffInvitationRuntime
    ? startStaffRemovalWorker({
        repository: staffInvitationRuntime.removalJobRepository,
        coordinator: staffInvitationRuntime.removal,
        warn: (error, message) => app.log.warn(error, message),
      })
    : undefined;

const replacedInvitationRevocationWorker =
  config.backgroundWorkersEnabled && staffInvitationRuntime
    ? startReplacedInvitationRevocationWorker({
        delivery: staffInvitationRuntime.delivery,
        warn: (error, message) => app.log.warn(error, message),
      })
    : undefined;

const pmsInboxAssignmentReconciliationWorker =
  config.backgroundWorkersEnabled && pmsInboxRuntime
    ? startPmsInboxAssignmentReconciliationWorker({
        connectionString: targetDatabaseUrl,
        workerId: `pms-inbox-assignment-reconciliation:${process.pid}`,
        warn: (error, message) => app.log.warn({ error }, message),
      })
    : undefined;

// VAY-2656: the self-serve set-ups move on the API login while background workers run.
const channexSelfServeRunner =
  config.backgroundWorkersEnabled && channexSelfServeSetup
    ? startChannexSelfServeSetupRunner({
        setup: channexSelfServeSetup,
        warn: (fields, message) => app.log.warn(fields, message),
      })
    : undefined;
// VAY-2657: the same for the channels still connecting.
const channexSelfServeConnectRunner =
  config.backgroundWorkersEnabled && channexSelfServeChannels
    ? startChannexSelfServeSetupRunner({
        subject: "channel connection",
        setup: channexSelfServeChannels.connecting,
        warn: (fields, message) => app.log.warn(fields, message),
      })
    : undefined;
// VAY-2658: and for the go-live checks, every 10 s (the screen polls while one runs).
const channexSelfServeCheckRunner =
  config.backgroundWorkersEnabled && channexSelfServeChannels
    ? startChannexSelfServeSetupRunner({
        subject: "go-live check",
        setup: channexSelfServeChannels.checking,
        warn: (fields, message) => app.log.warn(fields, message),
        intervalMs: 10_000,
      })
    : undefined;
// VAY-2658: and for go live and pause, every 10 s.
const channexSelfServeGoLiveRunner =
  config.backgroundWorkersEnabled && channexSelfServeChannels
    ? startChannexSelfServeSetupRunner({
        subject: "go live or pause",
        setup: channexSelfServeChannels.goingLive,
        warn: (fields, message) => app.log.warn(fields, message),
        intervalMs: 10_000,
      })
    : undefined;
app.addHook("onClose", async () => {
  channexSelfServeRunner?.close();
  channexSelfServeConnectRunner?.close();
  channexSelfServeCheckRunner?.close();
  channexSelfServeGoLiveRunner?.close();
  await channexSelfServePool?.end();
});

const pmsInboxFollowUpReleaseWorker =
  config.backgroundWorkersEnabled && pmsInboxRuntime
    ? startPmsInboxFollowUpReleaseWorker({
        connectionString: targetDatabaseUrl,
        workerId: `pms-inbox-follow-up-release:${process.pid}`,
        warn: (error, message) => app.log.warn({ error }, message),
      })
    : undefined;

const pmsAcceptedPricingReservationWorker =
  config.apiRuntime === "next" && config.backgroundWorkersEnabled
    ? startPmsAcceptedPricingReservationWorker({
        worker: createPmsAcceptedPricingReservationWorker({ connectionString: targetDatabaseUrl }),
        warn: (error, message) => app.log.warn(error, message),
      })
    : undefined;
app.addHook("preClose", async () => {
  await pmsAcceptedPricingReservationWorker?.close();
});

// VAY-2247 incident: the pricing alert recipient (ops) hears when requests have waited for a database
// connection for 30 s without a break, at most once an hour per task.
const postgresSaturationAlert =
  config.pricingPublicationFreshnessAlertEmail && config.bookingEmailDelivery
    ? createPostgresSaturationAlert({
        to: config.pricingPublicationFreshnessAlertEmail,
        delivery: createResendBookingEmailDelivery(config.bookingEmailDelivery),
      })
    : undefined;
const stopPostgresTelemetry = postgresRuntime.startTelemetry(app.log, 1_000, {
  onSustainedSaturation: (episode) =>
    void postgresSaturationAlert?.(episode).catch((error: unknown) =>
      app.log.warn({ err: error }, "PostgreSQL saturation alert failed"),
    ),
});
app.addHook("onReady", async () => {
  await bankTransferRepository?.assertConfigured();
});

app.addHook("onClose", async () => {
  await airbnbImportRuntime?.close();
  await channexOwnedHotels?.close();
});
if (conciergeRuntime) closeConciergeOnShutdown(app, conciergeRuntime);
app.addHook("onClose", async () => {
  stopPostgresTelemetry();
  await postgresRuntime.close();
});

const bookingPublicationWorker =
  config.backgroundWorkersEnabled && bookingPublicationRuntime
    ? startBookingPublicationWorker({
        projector: bookingPublicationRuntime.projector,
        workerId: `booking-publication:${process.pid}`,
        warn: (error, message) => app.log.warn(error, message),
      })
    : undefined;
const bookingGuestPolicyProjectionWorker =
  config.apiRuntime === "next" && config.backgroundWorkersEnabled
    ? startBookingGuestPolicyProjectionWorker({
        projector: bookingGuestPolicyProjectionProjector,
        workerId: `booking-guest-policy-projection:${process.pid}`,
        warn: (error, message) => app.log.warn(error, message),
      })
    : undefined;

app.addHook("onClose", async () => {
  await adminRoleWorker?.close();
  await staffRemovalWorker?.close();
  await replacedInvitationRevocationWorker?.close();
  await pmsInboxAssignmentReconciliationWorker?.close();
  await pmsInboxFollowUpReleaseWorker?.close();
  await bookingPublicationWorker?.close();
  await bookingPublicationRuntime?.close();
  await Promise.all([
    bookingDesignRepository.close(),
    bookingDesignCatalogEvidenceRepository?.close(),
    bookingPropertyAccessRepository.close?.(),
    staffInvitationRuntime?.repository.close(),
    staffInvitationRuntime?.roles.close(),
    staffInvitationRuntime?.deliveryRepository.close(),
    staffInvitationRuntime?.removalJobRepository.close(),
    adminTransferPool?.end(),
    financeOtaCommissionSettingsRepository?.close(),
    financeExpenseRuntime?.close(),
    financeRevenueRuntime?.close(),
    financeDashboardRuntime?.close(),
    financeProfitLossRuntime?.close(),
    financeFolioRuntime?.close(),
    bankTransferRepository?.close(),
    payoutDestinationRepository?.close(),
    vayadaPaymentWebhookPool?.end(),
    vayadaPaymentModePool?.end(),
    vayadaPaymentPayoutRepository?.close(),
    bankTransferBookings?.close(),
    bankTransferKms?.close(),
    bookingDesignMediaAdapter?.close?.(),
    pmsRoomPublicationRuntime?.commandRepository.close(),
    pmsRoomPublicationRuntime?.readModel.close(),
    pmsManualBookingCommandRepository?.close(),
    pmsGuestPolicySetupCommands?.pricing.close(),
    pmsGuestPolicySetupCommands?.mandatoryCharges.close(),
    pmsRoomSetupRuntime?.roomFactsCommands.close(),
    pmsRoomSetupRuntime?.physicalUnits.close(),
    pmsPhysicalRoomOperationalLabels?.close(),
    pmsPhysicalRoomManagement?.close(),
    pmsOperatingCalendarRuntime?.close(),
    pmsInboxRuntime?.close(),
    ...(!platformMediaRuntime ? [hotelCatalogStep1Repository.close()] : []),
  ]);
});

const runAirbnbAlterations = () => {
  void airbnbAlterationRuntime
    ?.tick()
    .catch((error: unknown) =>
      app.log.warn({ err: error }, "Airbnb alteration intake/readback failed"),
    );
};
const airbnbAlterationTimer = airbnbAlterationRuntime
  ? setInterval(runAirbnbAlterations, 30_000)
  : undefined;
airbnbAlterationTimer?.unref();
if (airbnbAlterationRuntime) runAirbnbAlterations();
// Fastify executes close hooks in reverse registration order: drain before global pool closure.
app.addHook("onClose", async () => {
  if (airbnbAlterationTimer) clearInterval(airbnbAlterationTimer);
  await airbnbAlterationRuntime?.close();
});

let activeChannexReviewBatch: Promise<void> | undefined;
const runChannexReviews = () => {
  if (!config.backgroundWorkersEnabled) return;
  if (activeChannexReviewBatch) return;
  activeChannexReviewBatch = runChannexReviewJobs(targetDatabaseUrl)
    .then(({ failed }) => {
      if (failed > 0) app.log.warn({ failed }, "Channex review ingestion completed with failures");
    })
    .catch((error: unknown) => app.log.warn({ err: error }, "Channex review ingestion failed"))
    .finally(() => {
      activeChannexReviewBatch = undefined;
    });
};
const channexReviewTimer = hasProviderWebhookSecret
  ? setInterval(runChannexReviews, 5_000)
  : undefined;

let activeChannexBookingBatch: Promise<void> | undefined;
const channexBookingAbort = new AbortController();
const channexBookingWorkerEnabled =
  config.channexManagement.capabilityModes.bookingSync === "mutating" &&
  config.channexManagement.bookingMutationOwner === "target" &&
  Boolean(config.channexManagement.apiBaseUrl && config.channexManagement.apiKey);
// VAY-2108: the claimed scope ingests only its allowlisted hotels, even on a canary without
// background workers (it shares the production database).
const channexOwnedPropertyIds = channexOwnedIdsLive;
const runChannexBookings = () => {
  if (!config.backgroundWorkersEnabled && !channexOwnedPropertyIds) return;
  if (activeChannexBookingBatch || !channexBookingWorkerEnabled) return;
  activeChannexBookingBatch = runChannexBookingJobs(targetDatabaseUrl, {
    apiBaseUrl: config.channexManagement.apiBaseUrl!,
    apiKey: config.channexManagement.apiKey!,
    signal: channexBookingAbort.signal,
    ownedPropertyIds: channexOwnedPropertyIds,
    ...airbnbAlterationRuntime?.bookingWorkerOptions,
    ownsMutation: () =>
      config.channexManagement.capabilityModes.bookingSync === "mutating" &&
      config.channexManagement.bookingMutationOwner === "target",
    // VAY-2108 W1d: each dead letter names its hotel and reason; the hotel sees a PMS alert.
    onEvent: (event) =>
      event.kind === "dead_lettered"
        ? app.log.error(event, "Channex booking was dead-lettered and not imported")
        : event.kind === "alert_failed"
          ? app.log.error(event, "Channex booking alert could not be written")
          : app.log.warn(event, "Channex booking feed is longer than one read covers"),
  })
    .then(() => undefined)
    .catch((error: unknown) => app.log.warn({ err: error }, "Channex booking ingestion failed"))
    .finally(() => {
      activeChannexBookingBatch = undefined;
    });
};
const channexBookingTimer = channexBookingWorkerEnabled
  ? setInterval(runChannexBookings, 2_000)
  : undefined;

// VAY-2108: the claimed scope pulls each owned hotel's booking feed every 5 minutes (wave 1 is
// pull-only); the booking worker above persists and acknowledges what the pull queues.
let activeChannexFeedPull: Promise<void> | undefined;
const channexFeedPullAbort = new AbortController();
const channexFeedPullWorkerId = `channex-feed-pull:${process.pid}:${randomUUID().slice(0, 8)}`;
const channexFeedPullEnabled = channexBookingWorkerEnabled && Boolean(channexOwnedPropertyIds);
const runChannexFeedPull = () => {
  if (activeChannexFeedPull || !channexFeedPullEnabled) return;
  activeChannexFeedPull = runChannexFeedPulls(targetDatabaseUrl, {
    apiBaseUrl: config.channexManagement.apiBaseUrl!,
    apiKey: config.channexManagement.apiKey!,
    ownedPropertyIds: channexOwnedPropertyIds ?? [],
    excludedIds: channexExcludedIds(config.channexManagement.apiBaseUrl),
    workerId: channexFeedPullWorkerId,
    signal: channexFeedPullAbort.signal,
    // VAY-2623: the availability drift check runs only while the target sends the hotels' ARI.
    availabilityDrift: channexClaimedAri,
  })
    .then(({ failures, truncated, drift }) => {
      if (failures.length) app.log.warn({ failures }, "Channex booking feed pulls failed");
      if (truncated.length)
        app.log.warn({ truncated }, "Channex booking feed is longer than one pull reads");
      if (drift.length)
        app.log.warn({ drift }, "Channex availability differs from the PMS on confirmed nights");
    })
    .catch((error: unknown) => app.log.warn({ err: error }, "Channex booking feed pull failed"))
    .finally(() => {
      activeChannexFeedPull = undefined;
    });
};
const channexFeedPullTimer = channexFeedPullEnabled
  ? setInterval(runChannexFeedPull, 60_000)
  : undefined;
channexFeedPullTimer?.unref();
if (channexFeedPullEnabled) runChannexFeedPull();

let activeChannexMessageBatch: Promise<void> | undefined;
const channexMessageAbort = new AbortController();
const channexMessagesEverywhere =
  config.providerWebhooks.channexMode === "mutating" &&
  config.channexManagement.workerEnabled &&
  config.channexManagement.capabilityModes.messaging === "mutating";
// VAY-2605: under the claimed scope the worker imports only the listed hotels' messages.
const channexMessagePropertyIds = config.channexManagement.messagePropertyIds;
const channexMessageWorkerEnabled =
  (channexMessagesEverywhere || Boolean(channexMessagePropertyIds?.length)) &&
  Boolean(config.channexManagement.apiBaseUrl && config.channexManagement.apiKey);
// One pool kept open for the 2-second loop, instead of a new pool on every run.
const channexMessagePool =
  channexMessageWorkerEnabled && config.backgroundWorkersEnabled
    ? new pg.Pool({ connectionString: targetDatabaseUrl, max: 2, connectionTimeoutMillis: 5_000 })
    : undefined;
const runChannexMessages = () => {
  if (!config.backgroundWorkersEnabled) return;
  if (activeChannexMessageBatch || !channexMessageWorkerEnabled) return;
  activeChannexMessageBatch = runChannexMessageJobs(targetDatabaseUrl, {
    apiBaseUrl: config.channexManagement.apiBaseUrl!,
    apiKey: config.channexManagement.apiKey!,
    attachmentMedia: platformMediaRuntime?.inboundAttachments,
    signal: channexMessageAbort.signal,
    pool: channexMessagePool,
    propertyIds: channexMessagesEverywhere ? undefined : channexMessagePropertyIds,
    ownsMutation: () => channexMessageWorkerEnabled,
  })
    .then(({ deadLettered }) => {
      if (deadLettered) app.log.error({ deadLettered }, "Channex messages were dead-lettered");
    })
    .catch((error: unknown) => app.log.warn({ err: error }, "Channex message ingestion failed"))
    .finally(() => {
      activeChannexMessageBatch = undefined;
    });
};
const channexMessageTimer = channexMessageWorkerEnabled
  ? setInterval(runChannexMessages, 2_000)
  : undefined;

app.addHook("onClose", async () => {
  await bookingGuestPolicyProjectionWorker?.close();
  await Promise.all([
    pmsPricingReadModel.close(),
    financePaymentReadinessReadModel.close(),
    financePaymentSetupRuntime.close(),
    bookingSetupLifecycleStatusRepository.close(),
    bookingGuestPolicyRepository.close(),
    propertySetupOwnerPool.end(),
    bookingStatusReads?.end(),
    pricingLockFreeReadPool?.end(),
    hotelSetupOrdinaryPool?.end(),
    propertySetupDraftRepository.close(),
    ...propertySetupPmsRuntime.resources.map((resource) => resource.close?.()),
  ]);
});
channexReviewTimer?.unref();
if (hasProviderWebhookSecret) runChannexReviews();
channexBookingTimer?.unref();
if (channexBookingWorkerEnabled) runChannexBookings();
channexMessageTimer?.unref();
if (channexMessageWorkerEnabled) runChannexMessages();
app.addHook("onClose", async () => {
  if (channexReviewTimer) clearInterval(channexReviewTimer);
  if (channexBookingTimer) clearInterval(channexBookingTimer);
  if (channexFeedPullTimer) clearInterval(channexFeedPullTimer);
  channexFeedPullAbort.abort();
  if (channexMessageTimer) clearInterval(channexMessageTimer);
  channexBookingAbort.abort();
  channexMessageAbort.abort();
  await Promise.all([
    activeChannexReviewBatch,
    activeChannexBookingBatch,
    activeChannexFeedPull,
    activeChannexMessageBatch,
  ]);
  await channexMessagePool?.end();
});

// VAY-1546: automatic rate delivery resumes with the replacement pricing system.
let activeChannexOfferSchedule: Promise<void> | undefined;
const runChannexOfferSchedule = () => {
  if (!channexOfferSchedule || activeChannexOfferSchedule) return;
  activeChannexOfferSchedule = channexOfferSchedule
    .enqueue()
    .then(() => undefined)
    .catch((error: unknown) => app.log.warn({ err: error }, "Channex offer schedule failed"))
    .finally(() => {
      activeChannexOfferSchedule = undefined;
    });
};
const channexOfferScheduleTimer = channexOfferSchedule
  ? setInterval(runChannexOfferSchedule, 60_000)
  : undefined;
channexOfferScheduleTimer?.unref();
if (channexOfferSchedule) runChannexOfferSchedule();
let activeChannexManagementRun: Promise<void> | undefined;
const runChannexManagement = () => {
  if (!config.backgroundWorkersEnabled && !config.channexManagement.stagingRestrictionsPropertyId)
    return;
  if (!channexManagementWorkerStore || !channexManagementProvider || activeChannexManagementRun) {
    return;
  }
  activeChannexManagementRun = runPmsChannexManagementWorkerOnce({
    store: channexManagementWorkerStore,
    provider: channexManagementProvider,
    workerId: `pms-channex-management:${process.pid}`,
  })
    .then((result) => {
      if (result.outcome === "dead_lettered") {
        app.log.error(result, "Channex management operation was dead-lettered");
      }
    })
    .catch((error: unknown) => app.log.warn({ err: error }, "Channex management worker failed"))
    .finally(() => {
      activeChannexManagementRun = undefined;
    });
};
const channexManagementTimer = channexManagementWorkerStore
  ? setInterval(runChannexManagement, 2_000)
  : undefined;
channexManagementTimer?.unref();
if (channexManagementWorkerStore) runChannexManagement();
app.addHook("onClose", async () => {
  channexManagementStopping = true;
  if (channexManagementTimer) clearInterval(channexManagementTimer);
  if (channexOfferScheduleTimer) clearInterval(channexOfferScheduleTimer);
  await activeChannexOfferSchedule;
  await activeChannexManagementRun;
  await Promise.all([
    channexOfferSchedule?.close(),
    channexManagementWorkerStore?.close?.(),
    channexManagementPlans?.close(),
    channexUploadReconciliationPool?.end(),
    channexBookingRevisionStore?.close?.(),
    ...(channexAvailabilityInventory?.resources ?? []).map((resource) => resource.close()),
  ]);
});

let activeNoShowRun: Promise<void> | undefined;
const noShowTimer =
  noShowReportPool && noShowReportingEnabled
    ? setInterval(() => {
        if (activeNoShowRun) return;
        activeNoShowRun = runNoShowReport(
          noShowReportPool,
          {
            apiBaseUrl: config.channexManagement.apiBaseUrl!,
            apiKey: config.channexManagement.apiKey!,
          },
          `no-show:${process.pid}`,
          config.channexManagement.stagingNoShowEnabled
            ? config.channexManagement.stagingRestrictionsPropertyId
            : undefined,
        )
          .catch((error: unknown) =>
            app.log.warn({ err: error }, "No-show reporting worker failed"),
          )
          .finally(() => {
            activeNoShowRun = undefined;
          });
      }, 2_000)
    : undefined;
noShowTimer?.unref();
app.addHook("onClose", async () => {
  if (noShowTimer) clearInterval(noShowTimer);
  await activeNoShowRun;
  await noShowReportPool?.end();
});

let activeCalendarAutoOpenRun: Promise<void> | undefined;
const runCalendarAutoOpen = () => {
  if (!config.backgroundWorkersEnabled) return;
  if (!pmsCalendarAutoOpenWorkerStore || activeCalendarAutoOpenRun) return;
  activeCalendarAutoOpenRun = runPmsCalendarAutoOpenWorkerOnce({
    store: pmsCalendarAutoOpenWorkerStore,
    workerId: `pms-calendar-auto-open:${process.pid}`,
  })
    .then((result) => {
      if (result.outcome === "succeeded") {
        app.log.info(result, "PMS calendar auto-open job applied");
      } else if (result.outcome === "retry_scheduled") {
        app.log.warn(result, "PMS calendar auto-open job will be retried");
      } else if (result.outcome === "dead_lettered") {
        app.log.error(result, "PMS calendar auto-open job was dead-lettered");
      }
    })
    .catch((error: unknown) => app.log.warn({ err: error }, "PMS calendar auto-open worker failed"))
    .finally(() => {
      activeCalendarAutoOpenRun = undefined;
    });
};
const calendarAutoOpenTimer = pmsCalendarAutoOpenWorkerStore
  ? setInterval(runCalendarAutoOpen, 2_000)
  : undefined;
calendarAutoOpenTimer?.unref();
if (pmsCalendarAutoOpenWorkerStore) runCalendarAutoOpen();
app.addHook("onClose", async () => {
  if (calendarAutoOpenTimer) clearInterval(calendarAutoOpenTimer);
  await activeCalendarAutoOpenRun;
  await pmsCalendarAutoOpenWorkerStore?.close?.();
});

let activeCalendarAutoOpenSchedule: Promise<void> | undefined;
const runCalendarAutoOpenSchedule = () => {
  if (!config.backgroundWorkersEnabled) return;
  const store = pmsCalendarAutoOpenSchedulerStore;
  if (!store || activeCalendarAutoOpenSchedule) return;
  const startedAt = Date.now();
  activeCalendarAutoOpenSchedule = store
    .withRunLock(async (session) => {
      // VAY-2469: first bring calendars behind their rooms up to date, so those hotels are no
      // longer paused and get their dates opened in this same run.
      if (pmsCalendarRoomRefreshPorts) {
        const repair = await repairPmsOperatingCalendarRooms(pmsCalendarRoomRefreshPorts, {
          limit: 25,
          runId: `pms.calendar-room-repair:${new Date().toISOString()}`,
        }).catch((error: unknown) => {
          app.log.warn({ err: error }, "PMS calendar room repair failed");
          return null;
        });
        if (repair && repair.candidates > 0) {
          app.log[repair.failed.length > 0 ? "warn" : "info"](
            {
              candidates: repair.candidates,
              refreshed: repair.refreshed,
              unchanged: repair.unchanged,
              retried: repair.retried,
              failed: repair.failed.length,
              failedProperties: repair.failed.slice(0, 10),
            },
            "PMS calendar room repair run",
          );
        }
      }
      const run = await runPmsCalendarAutoOpenScheduler(session, {
        workerId: `pms-calendar-auto-open-scheduler:${process.pid}`,
      });
      // VAY-2472: last, republish live booking pages that saves couldn't refresh while something
      // blocked them, e.g. the calendars repaired above. In the same locked run, so the two never
      // collide; pages that already show what the hotel saved are left alone.
      if (config.publicHotelProfileSource === "active_publication" && bookingPublicationRuntime) {
        const catchUp = await catchUpLiveBookingPages(
          {
            pool: propertySetupOwnerPool,
            refresh: bookingPublicationRuntime.refresh.bind(bookingPublicationRuntime),
          },
          { runId: `booking.live-page-catch-up:${new Date().toISOString()}` },
        ).catch((error: unknown) => {
          app.log.warn({ err: error }, "Live booking page catch-up failed");
          return null;
        });
        // A page whose activator lost access waits for its next save; never run as someone else.
        if (catchUp && catchUp.unchanged < catchUp.livePages) {
          app.log[catchUp.failed.length + catchUp.noAccess.length > 0 ? "warn" : "info"](
            {
              livePages: catchUp.livePages,
              unchanged: catchUp.unchanged,
              refreshed: catchUp.refreshed.slice(0, 10),
              blocked: catchUp.blocked.slice(0, 10),
              noAccess: catchUp.noAccess.slice(0, 10),
              failed: catchUp.failed.slice(0, 10),
            },
            "Live booking page catch-up run",
          );
        }
      }
      // The counts only explain the run; failing to read them must not hide its result.
      const stats = await session.readSelectionStats().catch(() => null);
      return { run, stats };
    })
    .then((outcome) => {
      if (!outcome.ran) {
        app.log.info({ skippedLocked: true }, "PMS calendar auto-open scheduler run");
        return;
      }
      const { run, stats } = outcome.value;
      if (run.autoOpenFailures.length > 0) {
        app.log.warn(
          {
            failures: run.autoOpenFailures.length,
            failedProperties: run.autoOpenFailures.slice(0, 10),
          },
          "PMS calendar auto-open scheduler skipped properties",
        );
      }
      app.log.info(
        {
          enabledSettings: stats?.enabledSettings ?? null,
          pausedNotReady: stats?.pausedNotReady ?? null,
          skippedUnverifiedLabels: stats?.skippedUnverifiedLabels ?? null,
          enqueued: run.enqueued,
          reused: run.reused,
          failures: run.autoOpenFailures.length,
          durationMs: Date.now() - startedAt,
        },
        "PMS calendar auto-open scheduler run",
      );
    })
    .catch((error: unknown) =>
      app.log.warn({ err: error }, "PMS calendar auto-open scheduler failed"),
    )
    .finally(() => {
      activeCalendarAutoOpenSchedule = undefined;
    });
};
// Hourly from 90 s after boot: that stays out of startup and deploy health checks, and off the beat
// of this instance's price re-publish (every 5 minutes) and price freshness check (hourly), which
// start 60 s after boot. VAY-2469: started together, the repair's calendar save deadlocked with the
// re-publish. The fix for that is the calendar save's lock order; this only keeps the runs apart.
let calendarAutoOpenScheduleTimer: ReturnType<typeof setInterval> | undefined;
const calendarAutoOpenScheduleStart = pmsCalendarAutoOpenSchedulerStore
  ? setTimeout(() => {
      calendarAutoOpenScheduleTimer = setInterval(
        runCalendarAutoOpenSchedule,
        config.pmsCalendarAutoOpenSchedulerIntervalMs,
      );
      calendarAutoOpenScheduleTimer.unref();
      runCalendarAutoOpenSchedule();
    }, 90_000)
  : undefined;
calendarAutoOpenScheduleStart?.unref();
app.addHook("onClose", async () => {
  if (calendarAutoOpenScheduleTimer) clearInterval(calendarAutoOpenScheduleTimer);
  if (calendarAutoOpenScheduleStart) clearTimeout(calendarAutoOpenScheduleStart);
  await activeCalendarAutoOpenSchedule;
  await pmsCalendarAutoOpenSchedulerStore?.close();
});

// VAY-2088: nothing republishes a stale price list, and public offers fail closed until a
// "Save prices". This read-only check (every transaction is rolled back) logs one line per run
// and, with a recipient configured, emails per hotel once when a problem starts and once when it's
// fixed (VAY-2720).
const pricingFreshnessPool =
  config.backgroundWorkersEnabled &&
  config.pmsOperationsSource === "target" &&
  config.pricingPublicationFreshnessCheckEnabled
    ? new pg.Pool({ connectionString: targetDatabaseUrl, connectionTimeoutMillis: 5_000, max: 1 })
    : undefined;
const pricingFreshnessAlert =
  pricingFreshnessPool &&
  config.pricingPublicationFreshnessAlertEmail &&
  config.bookingEmailDelivery
    ? createPricingPublicationFreshnessAlert({
        to: config.pricingPublicationFreshnessAlertEmail,
        delivery: createResendBookingEmailDelivery(config.bookingEmailDelivery),
        store: createPricingFreshnessAlertStore(pricingFreshnessPool),
      })
    : undefined;
let activePricingFreshnessCheck: Promise<void> | undefined;
const runPricingFreshnessCheck = () => {
  if (!pricingFreshnessPool || activePricingFreshnessCheck) return;
  const startedAt = Date.now();
  const freshnessPool = pricingFreshnessPool;
  activePricingFreshnessCheck = readPricingPublicationFreshness(freshnessPool)
    .then(async (report) => {
      // VAY-2694: hotels whose offers don't reach Booking.com and Airbnb as published, read after the
      // price lists on the one connection and bounded by statement_timeout. If it fails, the price
      // lists are still reported.
      const channexRead = await readChannexOfferSyncProblems(freshnessPool).catch(
        (error: unknown) => {
          app.log.warn({ err: error }, "Channex offer sync check failed");
          return null;
        },
      );
      const channexOffers = channexRead ?? [];
      const summary = summarizePricingPublicationFreshness(report, channexOffers);
      const level = summary.problems > 0 ? "warn" : "info";
      app.log[level](
        { ...summary, durationMs: Date.now() - startedAt },
        "Pricing publication freshness check",
      );
      // A failed send is retried on the next run; it does not fail the check.
      // VAY-2720: per hotel, one email when a problem starts and one when it's fixed. Without the
      // Channex read a hotel's offers would look fine, so that run sends nothing.
      const alertRun =
        pricingFreshnessAlert && channexRead
          ? readChannexConnectedHotels(freshnessPool).then(async (channexHotels) => {
              const ids = [...report, ...channexRead].map((row) => row.propertyId);
              const names = await readPropertyNames(freshnessPool, [
                ...new Set([...ids, ...channexHotels]),
              ]);
              return pricingFreshnessAlert(
                pricingFreshnessResults(report, channexRead, channexHotels, names),
              );
            })
          : undefined;
      await alertRun?.then(
        (sent) => {
          if (sent)
            app.log.info(
              { problems: summary.problems },
              "Pricing publication freshness alert sent",
            );
        },
        (error: unknown) =>
          app.log.warn({ err: error }, "Pricing publication freshness alert failed"),
      );
    })
    .catch((error: unknown) =>
      app.log.warn({ err: error }, "Pricing publication freshness check failed"),
    )
    .finally(() => {
      activePricingFreshnessCheck = undefined;
    });
};
const pricingFreshnessTimer = pricingFreshnessPool
  ? setInterval(runPricingFreshnessCheck, config.pricingPublicationFreshnessIntervalMs)
  : undefined;
pricingFreshnessTimer?.unref();
const pricingFreshnessStart = pricingFreshnessPool
  ? setTimeout(runPricingFreshnessCheck, 60_000)
  : undefined;
pricingFreshnessStart?.unref();
app.addHook("onClose", async () => {
  if (pricingFreshnessTimer) clearInterval(pricingFreshnessTimer);
  if (pricingFreshnessStart) clearTimeout(pricingFreshnessStart);
  await activePricingFreshnessCheck;
  await pricingFreshnessPool?.end();
});

// VAY-2718: every 15 minutes, each live booking page is opened over the internet the way a guest's
// browser does, and must show a room with a price on some stay 3 to 14 weeks ahead. Read-only: no
// quote, hold or booking. Emails the database alarms' address (AI_SPEND_ALERT_EMAIL, VAY-2716)
// once when a page breaks and once when it's fixed.
const bookingPageCheckPool =
  config.backgroundWorkersEnabled &&
  config.pmsOperationsSource === "target" &&
  config.bookingPageCheckEnabled &&
  config.aiSpendAlertEmail &&
  config.bookingEmailDelivery
    ? new pg.Pool({ connectionString: targetDatabaseUrl, connectionTimeoutMillis: 5_000, max: 1 })
    : undefined;
const bookingPageAlert =
  bookingPageCheckPool && config.aiSpendAlertEmail && config.bookingEmailDelivery
    ? createBookingPageAlert({
        to: config.aiSpendAlertEmail,
        delivery: createResendBookingEmailDelivery(config.bookingEmailDelivery),
        store: createBookingPageAlertStore(bookingPageCheckPool),
      })
    : undefined;
const bookingPageCheckStop = new AbortController();
let activeBookingPageCheck: Promise<void> | undefined;
const runBookingPageCheck = () => {
  if (!bookingPageCheckPool || !bookingPageAlert || activeBookingPageCheck) return;
  const startedAt = Date.now();
  const pool = bookingPageCheckPool;
  const alert = bookingPageAlert;
  const signal = bookingPageCheckStop.signal;
  activeBookingPageCheck = (async () => {
    const listing = await listLiveBookingPages(pool, publicHotelProfileRepository).catch(
      (error: unknown) => {
        app.log.warn({ err: error }, "Booking page check couldn't list the live pages");
        return { error };
      },
    );
    // The check's own entry: no listed page while hotels are published is an outage too.
    const results = [listResult(listing)];
    for (const page of "pages" in listing ? listing.pages : [])
      results.push(await checkBookingPage(page, { signal }));
    const failing = results.filter((result) => !result.ok);
    app.log[failing.length > 0 ? "warn" : "info"](
      {
        checked: results.length - 1,
        failing: failing.map((result) => ({
          propertyId: result.page.propertyId,
          problem: result.ok ? undefined : result.problem,
        })),
        durationMs: Date.now() - startedAt,
      },
      "Booking page check",
    );
    // A failed send is retried on the next run (nothing is marked as sent before it).
    if (await alert(results)) app.log.info("Booking page check alert sent");
  })()
    .catch((error: unknown) => {
      if (!signal.aborted) app.log.warn({ err: error }, "Booking page check failed");
    })
    .finally(() => {
      activeBookingPageCheck = undefined;
    });
};
const bookingPageCheckTimer = bookingPageCheckPool
  ? setInterval(runBookingPageCheck, 15 * 60 * 1000)
  : undefined;
bookingPageCheckTimer?.unref();
const bookingPageCheckStart = bookingPageCheckPool
  ? setTimeout(runBookingPageCheck, 120_000)
  : undefined;
bookingPageCheckStart?.unref();
app.addHook("onClose", async () => {
  if (bookingPageCheckTimer) clearInterval(bookingPageCheckTimer);
  if (bookingPageCheckStart) clearTimeout(bookingPageCheckStart);
  // A run can take minutes (one hotel after another): stop its requests instead of waiting.
  bookingPageCheckStop.abort();
  await activeBookingPageCheck;
  await bookingPageCheckPool?.end();
});

// VAY-2720: every 15 minutes, read-only: a price sync waiting over an hour for the Channex worker, nights whose newest
// Channex send stays unconfirmed, and booking emails late (30 minutes) or failed for good. Emails the database
// alarms' address once when a problem starts and once when it's fixed, per hotel and kind.
const deliveryCheckPool =
  config.backgroundWorkersEnabled &&
  config.pmsOperationsSource === "target" &&
  config.deliveryCheckEnabled &&
  config.aiSpendAlertEmail &&
  config.bookingEmailDelivery
    ? new pg.Pool({ connectionString: targetDatabaseUrl, connectionTimeoutMillis: 5_000, max: 1 })
    : undefined;
const deliveryCheckAlert =
  deliveryCheckPool && config.aiSpendAlertEmail && config.bookingEmailDelivery
    ? createDeliveryCheckAlert({
        to: config.aiSpendAlertEmail,
        delivery: createResendBookingEmailDelivery(config.bookingEmailDelivery),
        store: createDeliveryCheckAlertStore(deliveryCheckPool),
      })
    : undefined;
let activeDeliveryCheck: Promise<void> | undefined;
const runDeliveryCheck = () => {
  if (!deliveryCheckPool || !deliveryCheckAlert || activeDeliveryCheck) return;
  const startedAt = Date.now();
  const pool = deliveryCheckPool;
  const alert = deliveryCheckAlert;
  activeDeliveryCheck = (async () => {
    const problems = await readDeliveryProblems(pool, (part, error) =>
      app.log.warn({ err: error, part }, "Delivery check couldn't read"),
    );
    const results = deliveryCheckResults(problems);
    const failing = results.filter((result) => !result.ok);
    app.log[failing.length > 0 ? "warn" : "info"](
      {
        checked: results.length,
        failing: failing.map((result) => ({ key: result.key, count: result.count })),
        durationMs: Date.now() - startedAt,
      },
      "Delivery check",
    );
    // A failed send is retried on the next run (nothing is marked as sent before it).
    if (await alert(results)) app.log.info("Delivery check alert sent");
  })()
    .catch((error: unknown) => {
      app.log.warn({ err: error }, "Delivery check failed");
    })
    .finally(() => {
      activeDeliveryCheck = undefined;
    });
};
const deliveryCheckTimer = deliveryCheckPool
  ? setInterval(runDeliveryCheck, 15 * 60 * 1000)
  : undefined;
deliveryCheckTimer?.unref();
const deliveryCheckStart = deliveryCheckPool ? setTimeout(runDeliveryCheck, 180_000) : undefined;
deliveryCheckStart?.unref();
app.addHook("onClose", async () => {
  if (deliveryCheckTimer) clearInterval(deliveryCheckTimer);
  if (deliveryCheckStart) clearTimeout(deliveryCheckStart);
  await activeDeliveryCheck;
  await deliveryCheckPool?.end();
});

// VAY-2748: every 15 minutes, read-only: which hotels that can take cards are charged the 5% plan fee. Emails the
// database alarms' address once per hotel, before its first card payment in practice, so a wrong plan is seen.
const planFeeCheckPool =
  config.backgroundWorkersEnabled && config.aiSpendAlertEmail && config.bookingEmailDelivery
    ? new pg.Pool({
        connectionString: targetDatabaseUrl,
        connectionTimeoutMillis: 5_000,
        statement_timeout: 20_000,
        max: 1,
      })
    : undefined;
const planFeeAlert =
  planFeeCheckPool && config.aiSpendAlertEmail && config.bookingEmailDelivery
    ? createPlanFeeAlert({
        to: config.aiSpendAlertEmail,
        delivery: createResendBookingEmailDelivery(config.bookingEmailDelivery),
        store: createPlanFeeAlertStore(planFeeCheckPool),
      })
    : undefined;
let activePlanFeeCheck: Promise<void> | undefined;
const runPlanFeeCheck = () => {
  if (!planFeeCheckPool || !planFeeAlert || activePlanFeeCheck) return;
  activePlanFeeCheck = readPlanFeeHotels(planFeeCheckPool)
    .then(planFeeAlert)
    .then((sent) => {
      if (sent) app.log.info("Plan fee check alert sent");
    })
    // A failed read or send is retried on the next run (nothing is marked as sent before it).
    .catch((error: unknown) => app.log.warn({ err: error }, "Plan fee check failed"))
    .finally(() => {
      activePlanFeeCheck = undefined;
    });
};
const planFeeCheckTimer = planFeeCheckPool
  ? setInterval(runPlanFeeCheck, 15 * 60 * 1000)
  : undefined;
planFeeCheckTimer?.unref();
const planFeeCheckStart = planFeeCheckPool ? setTimeout(runPlanFeeCheck, 90_000) : undefined;
planFeeCheckStart?.unref();
app.addHook("onClose", async () => {
  if (planFeeCheckTimer) clearInterval(planFeeCheckTimer);
  if (planFeeCheckStart) clearTimeout(planFeeCheckStart);
  await activePlanFeeCheck;
  await planFeeCheckPool?.end();
});

// VAY-2504: one email a month when vayada's AI spend passes AI_SPEND_ALERT_USD (default $100),
// checked a minute after start and then hourly.
const aiSpendAlert =
  config.backgroundWorkersEnabled && config.aiSpendAlertEmail && config.bookingEmailDelivery
    ? createAiSpendAlert({
        pool: aiBudgetPool,
        to: config.aiSpendAlertEmail,
        thresholdMicroUsd: config.aiSpendAlertThresholdMicroUsd,
        delivery: createResendBookingEmailDelivery(config.bookingEmailDelivery),
      })
    : undefined;
let activeAiSpendCheck: Promise<void> | undefined;
const runAiSpendCheck = () => {
  if (!aiSpendAlert || activeAiSpendCheck) return;
  activeAiSpendCheck = aiSpendAlert()
    .then((result) => {
      if (result === "sent") app.log.info("AI spend alert sent");
    })
    .catch((error: unknown) => app.log.warn({ err: error }, "AI spend alert failed"))
    .finally(() => {
      activeAiSpendCheck = undefined;
    });
};
const aiSpendTimer = aiSpendAlert ? setInterval(runAiSpendCheck, 60 * 60 * 1000) : undefined;
aiSpendTimer?.unref();
const aiSpendStart = aiSpendAlert ? setTimeout(runAiSpendCheck, 60_000) : undefined;
aiSpendStart?.unref();
app.addHook("onClose", async () => {
  if (aiSpendTimer) clearInterval(aiSpendTimer);
  if (aiSpendStart) clearTimeout(aiSpendStart);
  await activeAiSpendCheck;
  aiLimits.close();
  await aiBudgetPool.end();
  await mcpActionLog?.close();
});

// VAY-2513: AI connection upkeep, a minute after start and then every minute: offboarding sweep,
// WorkOS grant clean-up (with the WorkOS API key), the owner email per new connection (with
// email delivery) and retention. Same settings as the general pool, so the runtime shares it.
const aiConnectionUpkeepPool = config.backgroundWorkersEnabled
  ? new pg.Pool({ connectionString: targetDatabaseUrl })
  : undefined;
const aiConnectionUpkeep = aiConnectionUpkeepPool
  ? createAiConnectionUpkeep({
      pool: aiConnectionUpkeepPool,
      ...(config.authSession?.workosApiKey
        ? { revoker: createWorkOSAuthorizedAppRevoker({ apiKey: config.authSession.workosApiKey }) }
        : {}),
      ...(config.bookingEmailDelivery
        ? { delivery: createResendBookingEmailDelivery(config.bookingEmailDelivery) }
        : {}),
      ...(config.authSession
        ? { pmsOrigin: config.authSession.authSurfaceOrigins["pms-web"] }
        : {}),
      log: app.log,
    })
  : undefined;
let activeAiConnectionUpkeep: Promise<void> | undefined;
const runAiConnectionUpkeep = () => {
  if (!aiConnectionUpkeep || activeAiConnectionUpkeep) return;
  activeAiConnectionUpkeep = aiConnectionUpkeep()
    .then((result) => {
      const { failed, ...counts } = result;
      if (Object.values(counts).some((count) => count > 0))
        app.log.info({ ...counts, failed }, "AI connection upkeep ran");
    })
    .catch((error: unknown) => app.log.warn({ err: error }, "AI connection upkeep failed"))
    .finally(() => {
      activeAiConnectionUpkeep = undefined;
    });
};
const aiConnectionUpkeepTimer = aiConnectionUpkeep
  ? setInterval(runAiConnectionUpkeep, 60_000)
  : undefined;
aiConnectionUpkeepTimer?.unref();
const aiConnectionUpkeepStart = aiConnectionUpkeep
  ? setTimeout(runAiConnectionUpkeep, 60_000)
  : undefined;
aiConnectionUpkeepStart?.unref();
// VAY-2559: the owner's daily email of AI changes (decision 262), every 5 minutes on the same pool:
// at 07:00 hotel time, once per owner and day (0571).
const aiChangeDailyEmail =
  aiConnectionUpkeepPool && config.bookingEmailDelivery
    ? createAiChangeDailyEmail({
        pool: aiConnectionUpkeepPool,
        delivery: createResendBookingEmailDelivery(config.bookingEmailDelivery),
        ...(config.authSession
          ? { pmsOrigin: config.authSession.authSurfaceOrigins["pms-web"] }
          : {}),
        log: app.log,
      })
    : undefined;
let activeAiChangeDailyEmail: Promise<void> | undefined;
const runAiChangeDailyEmail = () => {
  if (!aiChangeDailyEmail || activeAiChangeDailyEmail) return;
  activeAiChangeDailyEmail = aiChangeDailyEmail()
    .then((result) => {
      if (result.emails > 0 || result.failed > 0) app.log.info(result, "AI change daily email ran");
    })
    .catch((error: unknown) => app.log.warn({ err: error }, "AI change daily email failed"))
    .finally(() => {
      activeAiChangeDailyEmail = undefined;
    });
};
const aiChangeDailyEmailTimer = aiChangeDailyEmail
  ? setInterval(runAiChangeDailyEmail, 5 * 60_000)
  : undefined;
aiChangeDailyEmailTimer?.unref();
app.addHook("onClose", async () => {
  if (aiConnectionUpkeepTimer) clearInterval(aiConnectionUpkeepTimer);
  if (aiConnectionUpkeepStart) clearTimeout(aiConnectionUpkeepStart);
  if (aiChangeDailyEmailTimer) clearInterval(aiChangeDailyEmailTimer);
  await activeAiConnectionUpkeep;
  await activeAiChangeDailyEmail;
  await aiConnectionUpkeepPool?.end();
});

if (
  config.bookingCustomDomainCloudflare &&
  (!config.bookingCustomDomainProofSecret || !config.bookingCustomDomainOldFrontendHosts)
) {
  app.log.warn(
    "Custom-domain checks verify nothing: BOOKING_CUSTOM_DOMAIN_PROOF_SECRET or BOOKING_CUSTOM_DOMAIN_OLD_FRONTEND_HOSTS is missing (VAY-2579)",
  );
}

// VAY-2589: Google refuses the booking page's Maps key on any website missing from its list, so the
// verified hotel domains (VAY-2579) go onto it: a minute after start, hourly, and a few seconds after
// a check verifies one.
const mapsKeyWebsitesSync = config.googleMapsKeyEditor
  ? startMapsKeyWebsitesSync({
      websites: createGoogleMapsKeyWebsites(config.googleMapsKeyEditor),
      hosts: () => bookingCustomDomainRepository.listVerifiedHostnames(),
      report: (outcome) => {
        if ("error" in outcome) {
          app.log.warn({ err: outcome.error }, "Maps key website list check failed");
        } else if (outcome.added.length > 0) {
          app.log.info(
            { domains: outcome.added },
            "Added hotel domains to the Maps key's website list",
          );
        }
      },
    })
  : undefined;
if (mapsKeyWebsitesSync) mapsKeyWebsitesSoon = mapsKeyWebsitesSync.runSoon;
app.addHook("onClose", async () => {
  mapsKeyWebsitesSync?.stop();
});

// VAY-2304: the sweep behind the after-commit re-publish. It re-publishes every hotel whose prices
// only a payment change staled (including a release that changed the Finance fingerprint); its
// first run after a release is the one-time catch-up. One log line per run.
const pricingRepublishPool =
  config.backgroundWorkersEnabled &&
  config.pmsOperationsSource === "target" &&
  config.pricingPaymentRepublishEnabled
    ? new pg.Pool({ connectionString: targetDatabaseUrl, connectionTimeoutMillis: 5_000, max: 1 })
    : undefined;
let activePricingRepublish: Promise<void> | undefined;
const runPricingRepublish = () => {
  if (!pricingRepublishPool || activePricingRepublish) return;
  const startedAt = Date.now();
  activePricingRepublish = republishPricingAfterPaymentChanges(pricingRepublishPool)
    .then((summary) =>
      app.log[summary.failed > 0 ? "warn" : "info"](
        { ...summary, durationMs: Date.now() - startedAt },
        "Pricing payment re-publish",
      ),
    )
    .catch((error: unknown) => app.log.warn({ err: error }, "Pricing payment re-publish failed"))
    .finally(() => {
      activePricingRepublish = undefined;
    });
};
const pricingRepublishTimer = pricingRepublishPool
  ? setInterval(runPricingRepublish, config.pricingPaymentRepublishIntervalMs)
  : undefined;
pricingRepublishTimer?.unref();
const pricingRepublishStart = pricingRepublishPool
  ? setTimeout(runPricingRepublish, 60_000)
  : undefined;
pricingRepublishStart?.unref();
app.addHook("onClose", async () => {
  if (pricingRepublishTimer) clearInterval(pricingRepublishTimer);
  if (pricingRepublishStart) clearTimeout(pricingRepublishStart);
  await activePricingRepublish;
  await pricingRepublishPool?.end();
});

let activeFinanceSubscriptionBatch: Promise<void> | undefined;
const financeSubscriptionWebhooksEnabled = Boolean(
  stripeSubscriptionProvider &&
  financeSubscriptionRoomInventory &&
  stripeSubscriptionRuntimeEnabled(config),
);
const financeSubscriptionJobsEnabled = config.financeSource === "target";
const runFinanceSubscriptionJobs = () => {
  if (!config.backgroundWorkersEnabled) return;
  if (activeFinanceSubscriptionBatch || !financeSubscriptionJobsEnabled) return;
  const batches = [
    runFinanceSubscriptionNotificationJobs(targetDatabaseUrl, (notification) => {
      app.log.error(
        notification,
        "Fixed Plan recurring payment failed; internal follow-up required",
      );
    }),
  ];
  if (
    financeSubscriptionWebhooksEnabled &&
    stripeSubscriptionProvider &&
    financeSubscriptionRoomInventory
  ) {
    batches.push(
      runFinanceSubscriptionWebhookJobs(
        targetDatabaseUrl,
        stripeSubscriptionProvider,
        financeSubscriptionRoomInventory,
        {
          refreshPublicBookability: publicBookabilityPublisher
            ? async (propertyId) => {
                await publicBookabilityPublisher.publish({ propertyId });
              }
            : undefined,
        },
      ),
    );
  }
  activeFinanceSubscriptionBatch = Promise.all(batches)
    .then((results) => {
      const failed = results.reduce((total, result) => total + result.failed, 0);
      if (failed > 0) {
        app.log.warn({ failed }, "Finance subscription job processing completed with failures");
      }
    })
    .catch((error: unknown) =>
      app.log.warn({ err: error }, "Finance subscription job processing failed"),
    )
    .finally(() => {
      activeFinanceSubscriptionBatch = undefined;
    });
};
const financeSubscriptionTimer = financeSubscriptionJobsEnabled
  ? setInterval(runFinanceSubscriptionJobs, 5_000)
  : undefined;
financeSubscriptionTimer?.unref();
if (financeSubscriptionJobsEnabled) runFinanceSubscriptionJobs();
app.addHook("onClose", async () => {
  if (financeSubscriptionTimer) clearInterval(financeSubscriptionTimer);
  await activeFinanceSubscriptionBatch;
});

let activeStripeAccountCompensation: Promise<void> | undefined;
const stripeAccountCompensationEnabled = Boolean(
  config.financeSource === "target" && stripeConnectProvider,
);
const runStripeAccountCompensation = () => {
  if (!config.backgroundWorkersEnabled) return;
  if (!stripeConnectProvider || activeStripeAccountCompensation) return;
  activeStripeAccountCompensation = runFinanceStripeAccountCompensationJobs(
    targetDatabaseUrl,
    stripeConnectProvider,
  )
    .then((result) => {
      if (result.failed > 0 || result.retryScheduled > 0) {
        app.log.warn(result, "Stripe account compensation completed with attention required");
      } else if (result.succeeded > 0) {
        app.log.info(result, "Stripe account compensation completed");
      }
    })
    .catch((error: unknown) =>
      app.log.warn({ err: error }, "Stripe account compensation processing failed"),
    )
    .finally(() => {
      activeStripeAccountCompensation = undefined;
    });
};
const stripeAccountCompensationTimer = stripeAccountCompensationEnabled
  ? setInterval(runStripeAccountCompensation, 5_000)
  : undefined;
stripeAccountCompensationTimer?.unref();
if (stripeAccountCompensationEnabled) runStripeAccountCompensation();
app.addHook("onClose", async () => {
  if (stripeAccountCompensationTimer) clearInterval(stripeAccountCompensationTimer);
  await activeStripeAccountCompensation;
});

if (financeExpenseGenerationPool) {
  const client = await financeExpenseGenerationPool.connect();
  try {
    const login = (await client.query("SELECT current_user, session_user")).rows[0];
    if (
      login.current_user !== FINANCE_EXPENSE_WORKER_ROLE ||
      login.session_user !== FINANCE_EXPENSE_WORKER_ROLE
    )
      throw new Error("finance_worker_login_mismatch");
    await assertFinanceExpenseWorkerBoundary(client, {
      propertyId: config.financeExpenseWorker!.propertyId,
    });
    app.log.info(
      { role: FINANCE_EXPENSE_WORKER_ROLE, propertyId: config.financeExpenseWorker!.propertyId },
      "Finance expense worker preflight passed",
    );
  } finally {
    client.release();
  }
}

let activeFinanceExpenseGeneration: Promise<void> | undefined;
const runFinanceExpenseGeneration = () => {
  if (!config.backgroundWorkersEnabled) return;
  if (!financeExpenseGenerationPool || activeFinanceExpenseGeneration) return;
  activeFinanceExpenseGeneration = runFinanceExpenseGenerationCycle(financeExpenseGenerationPool)
    .then((result) => {
      if (result.deadLettered > 0 || result.retryScheduled > 0 || result.incomplete > 0) {
        app.log.warn(result, "Finance expense generation completed with attention required");
      } else if (result.discovered > 0 || result.succeeded > 0 || result.replayed > 0) {
        app.log.info(result, "Finance expense generation completed");
      }
    })
    .catch((error: unknown) => app.log.warn({ err: error }, "Finance expense generation failed"))
    .finally(() => {
      activeFinanceExpenseGeneration = undefined;
    });
};
const financeExpenseGenerationTimer = financeExpenseGenerationPool
  ? setInterval(runFinanceExpenseGeneration, 5_000)
  : undefined;
financeExpenseGenerationTimer?.unref();
if (financeExpenseGenerationPool) runFinanceExpenseGeneration();
app.addHook("onClose", async () => {
  if (financeExpenseGenerationTimer) clearInterval(financeExpenseGenerationTimer);
  await activeFinanceExpenseGeneration;
  await financeExpenseGenerationPool?.end();
});

if (financeFolioExportWorker) {
  const client = await financeFolioExportWorker.pool.connect();
  try {
    const login = (await client.query("SELECT current_user, session_user")).rows[0];
    if (
      login.current_user !== FINANCE_EXPORT_WORKER_ROLE ||
      login.session_user !== FINANCE_EXPORT_WORKER_ROLE
    )
      throw new Error("finance_export_worker_login_mismatch");
    await assertFinanceExportWorkerBoundary(client, {
      propertyId: config.financeExportWorker!.propertyId,
      exportId: config.financeExportWorker!.exportId,
      ongoing: Boolean(config.financeExportWorker!.acceptedAfter),
    });
    app.log.info(
      {
        role: FINANCE_EXPORT_WORKER_ROLE,
        propertyId: config.financeExportWorker!.propertyId,
        exportId: config.financeExportWorker!.exportId,
      },
      "Finance export worker preflight passed",
    );
  } finally {
    client.release();
  }
}

let activeFinanceFolioExports: Promise<void> | undefined;
const runFinanceFolioExports = () => {
  if (!financeFolioExportWorker || activeFinanceFolioExports) return;
  activeFinanceFolioExports = runFinanceFolioExportJobs(
    financeFolioExportWorker.pool,
    financeFolioExportWorker.read,
    financeFolioExportWorker.writer,
    {
      exportId: config.financeExportWorker!.exportId,
      acceptedAfter: config.financeExportWorker!.acceptedAfter,
    },
  )
    .then((result) => {
      if (result.deadLettered > 0 || result.retryScheduled > 0)
        app.log.warn(result, "Finance folio export processing completed with attention required");
      else if (result.succeeded > 0) app.log.info(result, "Finance folio exports completed");
    })
    .catch((error: unknown) =>
      app.log.warn({ err: error }, "Finance folio export processing failed"),
    )
    .finally(() => {
      activeFinanceFolioExports = undefined;
    });
};
const financeFolioExportTimer = financeFolioExportWorker
  ? setInterval(runFinanceFolioExports, 5_000)
  : undefined;
financeFolioExportTimer?.unref();
if (financeFolioExportWorker) runFinanceFolioExports();
app.addHook("onClose", async () => {
  if (financeFolioExportTimer) clearInterval(financeFolioExportTimer);
  await activeFinanceFolioExports;
  try {
    financeFolioExportWorker?.writer.close?.();
  } finally {
    await financeFolioExportWorker?.close();
  }
});

let activeRetryBatch: Promise<void> | undefined;
let pmsPublicOfferRetryTimer: NodeJS.Timeout | undefined;

if (pmsInventoryPublicOfferProjector) {
  const runRetryBatch = () => {
    if (!config.backgroundWorkersEnabled) return;
    if (activeRetryBatch) return;
    activeRetryBatch = pmsInventoryPublicOfferProjector
      .runRetryBatch()
      .then((result) => {
        if (result.exhaustedEvents > 0) {
          app.log.warn(
            {
              failedEvents: result.failedEvents,
              exhaustedEvents: result.exhaustedEvents,
              processedProperties: result.processedProperties,
            },
            "PMS public-offer projection retries exhausted",
          );
        } else if (result.failedEvents > 0) {
          app.log.warn(
            {
              failedEvents: result.failedEvents,
              processedProperties: result.processedProperties,
            },
            "PMS public-offer projection retry batch completed with failures",
          );
        }
      })
      .catch((error: unknown) => {
        app.log.warn({ err: error }, "PMS public-offer projection retry batch failed");
      })
      .finally(() => {
        activeRetryBatch = undefined;
      });
  };

  const retryEnabled =
    config.pmsInventoryPublicOfferRetryEnabled && config.pmsOperationsSource === "target";
  pmsPublicOfferRetryTimer = retryEnabled
    ? setInterval(runRetryBatch, config.pmsInventoryPublicOfferRetryIntervalMs)
    : undefined;
  pmsPublicOfferRetryTimer?.unref();
  if (retryEnabled) runRetryBatch();
}

if (pmsInventoryPublicOfferProjector || publicBookabilityPublisher) {
  app.addHook("onClose", async () => {
    if (pmsPublicOfferRetryTimer) clearInterval(pmsPublicOfferRetryTimer);
    await activeRetryBatch;
    await pmsInventoryPublicOfferProjector?.close?.();
    await publicBookabilityPublisher?.close?.();
  });
}

if (platformMediaRuntime) {
  let activeCleanup: Promise<void> | undefined;
  let activePropertyMediaPublication: Promise<void> | undefined;
  const runCleanup = () => {
    if (!config.backgroundWorkersEnabled) return;
    if (activeCleanup) return;
    activeCleanup = runPlatformMediaCleanupJobs(platformMediaRuntime.cleanupStore, {
      run: platformMediaRuntime.cleanupRuns,
    })
      .then((result) => {
        // VAY-2272: objects a hotel still uses are left for a person; 0500 waits until none is left.
        const blocked = result.runs.flatMap((run) => run.blocked ?? []);
        if (blocked.length > 0) {
          app.log.warn({ mediaObjectIds: blocked }, "Retired media purge skipped objects in use");
        }
        const failures = platformMediaCleanupFailureLogEntries(result);
        const deadLettered = failures.filter((failure) => failure.deadLettered);
        const retrying = failures.filter((failure) => !failure.deadLettered);
        // A dead-lettered item is never selected again, so each one warns exactly once.
        if (deadLettered.length > 0) {
          app.log.warn(
            { failures: deadLettered },
            "Platform media cleanup dead-lettered items after retries",
          );
        }
        if (retrying.length > 0) {
          app.log.info({ failures: retrying }, "Platform media cleanup will retry failed items");
        }
        // Only the retired-media purge (VAY-2272) retries past the cap: it never dead-letters.
        const stuck = retrying.filter(
          (failure) => failure.attempt >= PLATFORM_MEDIA_CLEANUP_MAX_ATTEMPTS,
        );
        if (stuck.length > 0) {
          app.log.warn({ failures: stuck }, "Retired media purge keeps failing for items");
        }
      })
      .catch((error: unknown) => {
        app.log.warn({ err: error }, "Platform media cleanup failed");
      })
      .finally(() => {
        activeCleanup = undefined;
      });
  };

  const cleanupTimer = config.platformMediaCleanupEnabled
    ? setInterval(runCleanup, config.platformMediaCleanupIntervalMs)
    : undefined;
  cleanupTimer?.unref();
  if (config.platformMediaCleanupEnabled) runCleanup();

  const runPropertyMediaPublication = () => {
    if (!config.backgroundWorkersEnabled) return;
    if (activePropertyMediaPublication) return;
    activePropertyMediaPublication = platformMediaRuntime.propertyMediaCommands
      .runPublicationBatch()
      .then((result) => {
        if (result.deadLettered > 0) {
          app.log.warn(
            { deadLettered: result.deadLettered },
            "Property media publications exhausted retries",
          );
        } else if (result.deferred > 0) {
          app.log.warn(
            { deferred: result.deferred },
            "Property media publication batch completed with deferred jobs",
          );
        }
      })
      .catch((error: unknown) => {
        app.log.warn({ err: error }, "Property media publication batch failed");
      })
      .finally(() => {
        activePropertyMediaPublication = undefined;
      });
  };
  const propertyMediaPublicationTimer = setInterval(runPropertyMediaPublication, 30_000);
  propertyMediaPublicationTimer.unref();
  runPropertyMediaPublication();

  app.addHook("onClose", async () => {
    if (cleanupTimer) clearInterval(cleanupTimer);
    clearInterval(propertyMediaPublicationTimer);
    await activeCleanup;
    await activePropertyMediaPublication;
    await platformMediaRuntime.propertyMediaCommands.close();
    await platformMediaRuntime.cleanupStore.close();
  });
}

const bookingLifecycleStore = createPgBookingLifecycleStore({
  connectionString: targetDatabaseUrl,
  inventoryReservationPort: createTargetPmsInventoryReservationPort(),
  stripePaymentProvider: stripeBookingPaymentProvider,
});
let activeBookingLifecycleRun: Promise<void> | undefined;
const runBookingLifecycle = () => {
  if (!config.backgroundWorkersEnabled) return;
  if (activeBookingLifecycleRun) return;
  activeBookingLifecycleRun = runBookingLifecycleSchedulerJobs(bookingLifecycleStore)
    .then((result) => {
      if (result.failed > 0) {
        app.log.warn(
          { failed: result.failed, failures: result.runs.flatMap((run) => run.failures) },
          "Booking lifecycle sweep completed with failures",
        );
      }
    })
    .catch((error: unknown) => app.log.warn({ err: error }, "Booking lifecycle sweep failed"))
    .finally(() => {
      activeBookingLifecycleRun = undefined;
    });
};
const bookingLifecycleTimer = setInterval(runBookingLifecycle, 60_000);
bookingLifecycleTimer.unref();
runBookingLifecycle();

// VAY-2348: one payment reminder a day before a booking-page bank transfer's deadline, on its own
// pool and timer so a stuck reminder run never holds up the lifecycle sweep.
const bankTransferReminderPool = new pg.Pool({
  connectionString: targetDatabaseUrl,
  connectionTimeoutMillis: 5_000,
  max: 2,
});
let activeBankTransferReminderRun: Promise<void> | undefined;
const runBankTransferReminders = () => {
  if (!config.backgroundWorkersEnabled || activeBankTransferReminderRun) return;
  activeBankTransferReminderRun = runBankTransferPaymentReminders(bankTransferReminderPool)
    .then((result) => {
      if (result.failures.length)
        app.log.warn(
          { failures: result.failures },
          "Bank transfer payment reminders completed with failures",
        );
    })
    .catch((error: unknown) =>
      app.log.warn({ err: error }, "Bank transfer payment reminders failed"),
    )
    .finally(() => {
      activeBankTransferReminderRun = undefined;
    });
};
const bankTransferReminderTimer = setInterval(runBankTransferReminders, 60_000);
bankTransferReminderTimer.unref();

// Card refunds of cancelled pricing-v2 stays (VAY-2205): retries Stripe errors and follows refunds
// still pending at Stripe. Commands exist only once a hotel takes card.
let activePricingCardRefundRun: Promise<void> | undefined;
const runPricingCardRefunds = () => {
  if (!config.backgroundWorkersEnabled || !stripeBookingPaymentProvider) return;
  if (activePricingCardRefundRun) return;
  activePricingCardRefundRun = runPendingPricingCardRefunds(
    propertySetupOwnerPool,
    stripeBookingPaymentProvider,
  )
    .then((result) => {
      if (result.errors > 0 || result.failed > 0)
        app.log.warn({ ...result }, "Pricing card refund sweep: refunds failed or need a retry");
    })
    .catch((error: unknown) => app.log.warn({ err: error }, "Pricing card refund sweep failed"))
    .finally(() => {
      activePricingCardRefundRun = undefined;
    });
};
const pricingCardRefundTimer = setInterval(runPricingCardRefunds, 60_000);
pricingCardRefundTimer.unref();

// VAY-2205: a daily read-only check of pricing-v2 card payments and refunds against Stripe; each
// difference is logged (ids only) and emailed to the pricing alert recipient at most once a day.
const pricingCardReconciliationAlert =
  config.pricingPublicationFreshnessAlertEmail && config.bookingEmailDelivery
    ? createPricingCardReconciliationAlert({
        to: config.pricingPublicationFreshnessAlertEmail,
        delivery: createResendBookingEmailDelivery(config.bookingEmailDelivery),
      })
    : undefined;
let activePricingCardReconciliation: Promise<void> | undefined;
const runPricingCardReconciliation = () => {
  if (!config.backgroundWorkersEnabled || !stripeBookingPaymentProvider) return;
  if (activePricingCardReconciliation) return;
  activePricingCardReconciliation = reconcilePricingCardPayments(
    propertySetupOwnerPool,
    stripeBookingPaymentProvider,
  )
    .then(async ({ payments, refunds, mismatches }) => {
      app.log[mismatches.length ? "warn" : "info"](
        { payments, refunds, mismatches },
        "Pricing card reconciliation",
      );
      await pricingCardReconciliationAlert?.(mismatches).catch((error: unknown) =>
        app.log.warn({ err: error }, "Pricing card reconciliation alert failed"),
      );
    })
    .catch((error: unknown) => app.log.warn({ err: error }, "Pricing card reconciliation failed"))
    .finally(() => {
      activePricingCardReconciliation = undefined;
    });
};
const pricingCardReconciliationTimer = setInterval(runPricingCardReconciliation, 86_400_000);
pricingCardReconciliationTimer.unref();
const pricingCardReconciliationStart = setTimeout(runPricingCardReconciliation, 300_000);
pricingCardReconciliationStart.unref();

const pmsInboxDeliveryWorker =
  config.backgroundWorkersEnabled && pmsInboxDeliveryStore && pmsInboxDeliveryPool
    ? startPmsInboxDeliveryWorker({
        enabled: config.pmsInboxSendingEnabled,
        store: pmsInboxDeliveryStore,
        providers: {
          ...(pmsInboxChannexDelivery ? { channex: pmsInboxChannexDelivery } : {}),
          ...(pmsInboxEmailDelivery ? { resend: pmsInboxEmailDelivery } : {}),
        },
        relay: async () => {
          await relayPmsInboxDeliveryOutbox(targetDatabaseUrl, { pool: pmsInboxDeliveryPool });
          await runPmsInboxProviderActions(
            pmsInboxDeliveryPool,
            // VAY-2605: OTA actions (close, no reply needed, Airbnb pre-approve) need the
            // messaging mode itself, not only the claimed reply list.
            pmsInboxChannexDelivery &&
              config.channexManagement.capabilityModes.messaging === "mutating"
              ? createChannexInboxProviderActions({
                  apiBaseUrl: config.channexManagement.apiBaseUrl!,
                  apiKey: config.channexManagement.apiKey!,
                })
              : undefined,
          );
        },
        warn: (details, message) => app.log.warn(details, message),
      })
    : undefined;

const bookingEmailDelivery = config.bookingEmailDelivery
  ? createResendBookingEmailDelivery(config.bookingEmailDelivery)
  : undefined;
let activeBookingEmailDelivery: Promise<void> | undefined;
const runBookingEmailDelivery = () => {
  if (!config.backgroundWorkersEnabled) return;
  if (!bookingEmailDelivery || activeBookingEmailDelivery) return;
  activeBookingEmailDelivery = runBookingEmailDeliveryJobs(
    targetDatabaseUrl,
    bookingEmailDelivery,
    {
      bankTransfers: bankTransferBookings,
      pmsWebOrigin: config.authSession?.authSurfaceOrigins["pms-web"],
    },
  )
    .then((result) => {
      if (result.failed > 0) {
        app.log.warn({ failed: result.failed }, "Booking email delivery completed with failures");
      }
    })
    .catch((error: unknown) => app.log.warn({ err: error }, "Booking email delivery failed"))
    .finally(() => {
      activeBookingEmailDelivery = undefined;
    });
};
const bookingEmailDeliveryTimer = bookingEmailDelivery
  ? setInterval(runBookingEmailDelivery, 5_000)
  : undefined;
bookingEmailDeliveryTimer?.unref();
if (bookingEmailDelivery) runBookingEmailDelivery();

// VAY-2438: booking updates for connected partner apps. Every minute the sweep compares each booking
// that used a partner's code with what the app was last sent and queues the next version; the
// delivery POSTs due events, signed. Both stay off until PARTNER_WEBHOOK_SIGNING_KEY is set. Each
// job has one connection of its own with statement and lock timeouts, never the shared pool, and a
// run is skipped while the job's previous run is still going.
const partnerWebhookSigningKey = config.partnerWebhookSigningKey;
const partnerJobsDatabaseUrl = partnerWebhookSigningKey ? targetDatabaseUrl : undefined;
const partnerSweepPool = partnerJobsDatabaseUrl
  ? new pg.Pool(partnerJobPoolConfig(partnerJobsDatabaseUrl, "sweep"))
  : undefined;
const partnerDeliveryPool = partnerJobsDatabaseUrl
  ? new pg.Pool(partnerJobPoolConfig(partnerJobsDatabaseUrl, "delivery"))
  : undefined;
let activePartnerSweep: Promise<void> | undefined;
let activePartnerDelivery: Promise<void> | undefined;
const runPartnerSweep = () => {
  if (!config.backgroundWorkersEnabled || !partnerSweepPool || activePartnerSweep) return;
  activePartnerSweep = runPartnerBookingSweep({ pool: partnerSweepPool })
    .then((result) => {
      if (result.queued > 0)
        app.log.info({ queued: result.queued }, "Partner booking updates queued");
      if (result.failed.length > 0)
        app.log.warn({ failed: result.failed }, "Partner booking updates will be retried");
    })
    .catch((error: unknown) => app.log.warn({ err: error }, "Partner booking update sweep failed"))
    .finally(() => {
      activePartnerSweep = undefined;
    });
};
const runPartnerDelivery = () => {
  if (!config.backgroundWorkersEnabled || !partnerDeliveryPool || !partnerWebhookSigningKey) return;
  if (activePartnerDelivery) return;
  activePartnerDelivery = deliverPartnerWebhooks({
    pool: partnerDeliveryPool,
    signingKey: partnerWebhookSigningKey,
    log: app.log,
  })
    .then((result) => {
      if (result.delivered + result.retrying > 0)
        app.log.info(
          { delivered: result.delivered, retrying: result.retrying },
          "Partner webhooks sent",
        );
    })
    .catch((error: unknown) => app.log.warn({ err: error }, "Partner webhook delivery failed"))
    .finally(() => {
      activePartnerDelivery = undefined;
    });
};
const partnerSweepTimer = partnerSweepPool ? setInterval(runPartnerSweep, 60_000) : undefined;
partnerSweepTimer?.unref();
const partnerDeliveryTimer = partnerDeliveryPool
  ? setInterval(runPartnerDelivery, 15_000)
  : undefined;
partnerDeliveryTimer?.unref();

app.addHook("preClose", async () => {
  await pmsInboxDeliveryWorker?.close();
});
app.addHook("onClose", async () => {
  clearInterval(bookingLifecycleTimer);
  clearInterval(bankTransferReminderTimer);
  clearInterval(pricingCardRefundTimer);
  clearInterval(pricingCardReconciliationTimer);
  clearTimeout(pricingCardReconciliationStart);
  if (bookingEmailDeliveryTimer) clearInterval(bookingEmailDeliveryTimer);
  if (partnerSweepTimer) clearInterval(partnerSweepTimer);
  if (partnerDeliveryTimer) clearInterval(partnerDeliveryTimer);
  await activePartnerSweep;
  await activePartnerDelivery;
  await partnerSweepPool?.end();
  await partnerDeliveryPool?.end();
  await activeBookingLifecycleRun;
  await activeBankTransferReminderRun;
  await activePricingCardRefundRun;
  await activePricingCardReconciliation;
  await activeBookingEmailDelivery;
  await bookingLifecycleStore.close();
  await bankTransferReminderPool.end();
  await pmsInboxDeliveryStore?.close();
  await pmsInboxDeliveryPool?.end();
});

// VAY-2286: each vayada.com contact-form message is emailed to the team (Reply-To: the visitor).
const contactNotificationRecipient = config.contactNotificationRecipient;
const contactNotificationDelivery =
  config.bookingEmailDelivery && contactNotificationRecipient
    ? createResendBookingEmailDelivery({
        ...config.bookingEmailDelivery,
        from: contactNotificationSender(config.bookingEmailDelivery.from),
      })
    : undefined;
let activeContactNotificationDelivery: Promise<void> | undefined;
const runContactNotificationDelivery = () => {
  if (!config.backgroundWorkersEnabled) return;
  if (!contactNotificationDelivery || !contactNotificationRecipient) return;
  if (activeContactNotificationDelivery) return;
  activeContactNotificationDelivery = runContactNotificationJobs(
    targetDatabaseUrl,
    contactNotificationDelivery,
    { recipient: contactNotificationRecipient },
  )
    .then((result) => {
      if (result.deadLettered > 0) {
        app.log.error(
          { deadLettered: result.deadLettered, lastError: result.lastError },
          "Contact form messages could not be emailed after all retries",
        );
      } else if (result.failed > 0) {
        app.log.warn(
          { failed: result.failed, lastError: result.lastError },
          "Contact notification delivery had failures",
        );
      }
    })
    .catch((error: unknown) => app.log.warn({ err: error }, "Contact notification delivery failed"))
    .finally(() => {
      activeContactNotificationDelivery = undefined;
    });
};
const contactNotificationTimer = contactNotificationDelivery
  ? setInterval(runContactNotificationDelivery, 15_000)
  : undefined;
contactNotificationTimer?.unref();
runContactNotificationDelivery();
app.addHook("onClose", async () => {
  if (contactNotificationTimer) clearInterval(contactNotificationTimer);
  await activeContactNotificationDelivery;
});

const propertySetupDraftRetentionWorker = startPropertySetupDraftRetentionWorker({
  store: createPgPropertySetupDraftRetentionStore({
    connectionString: targetDatabaseUrl,
  }),
  enabled: config.backgroundWorkersEnabled && config.propertySetupDraftRetentionEnabled,
  intervalMs: config.propertySetupDraftRetentionIntervalMs,
  batchSize: config.propertySetupDraftRetentionBatchSize,
  logger: app.log,
});

app.addHook("onClose", async () => {
  await propertySetupDraftRetentionWorker.close();
});

const bookingWebEventRetentionWorker = startBookingWebEventRetentionWorker({
  store: createPgBookingWebEventRetentionStore({ connectionString: targetDatabaseUrl, max: 1 }),
  enabled: config.backgroundWorkersEnabled && config.bookingWebEventRetentionEnabled,
  intervalMs: config.bookingWebEventRetentionIntervalMs,
  batchSize: config.bookingWebEventRetentionBatchSize,
  logger: app.log,
});

app.addHook("onClose", async () => {
  await bookingWebEventRetentionWorker.close();
});

// VAY-2286: contact-form and in-app support messages are emptied 90 days after they arrive.
const contactIntakeRetentionWorker = startContactIntakeRetentionWorker({
  store: createPgContactIntakeRetentionStore({ connectionString: targetDatabaseUrl, max: 1 }),
  enabled: config.backgroundWorkersEnabled,
  logger: app.log,
});

app.addHook("onClose", async () => {
  await contactIntakeRetentionWorker.close();
});

app.addHook("onClose", async () => {
  await aiActivityStore.close();
  await aiConnectionStore.close();
  // The action log shares the assistant's pool: ending the pool closes both.
  await assistantPool?.end();
});

// VAY-2508: AI action log rows go after two years; expired Inbox assist results are emptied.
const aiActionLogRetentionWorker = startAiActionLogRetentionWorker({
  store: createPgAiActionLogRetentionStore({ connectionString: targetDatabaseUrl, max: 1 }),
  enabled: config.backgroundWorkersEnabled,
  logger: app.log,
});

app.addHook("onClose", async () => {
  await aiActionLogRetentionWorker.close();
});

// VAY-2553: Instagram message text goes after 90 days, guest details after 12 months (privacy
// page). Runs whether or not Concierge is on: data from before it was switched off still expires.
const conciergeRetentionWorker = startConciergeRetentionWorker({
  store: createPgConciergeRetentionStore({ connectionString: targetDatabaseUrl, max: 1 }),
  enabled: config.backgroundWorkersEnabled,
  logger: app.log,
});

app.addHook("onClose", async () => {
  await conciergeRetentionWorker.close();
});

// VAY-2420: every booking guest gets one guest profile per person and account.
const guestProfileLinkWorker = startGuestProfileLinkWorker({
  store: createPgGuestProfileLinkStore({
    connectionString: targetDatabaseUrl,
    max: 1,
    // Database errors can quote the failing row's guest details, so only their names are logged.
    onRowError: (bookingGuestId, err) => {
      const { code, table, column, constraint } = (err ?? {}) as Record<string, unknown>;
      app.log.error(
        { bookingGuestId, code, table, column, constraint },
        "Booking guest could not be linked to a guest profile",
      );
    },
  }),
  enabled: config.backgroundWorkersEnabled,
  logger: app.log,
});

app.addHook("onClose", async () => {
  await guestProfileLinkWorker.close();
});

// VAY-2420: ID documents leave guest profiles as Settings › Guest data's retention says (default: kept).
const guestIdentityRetentionWorker = startGuestIdentityRetentionWorker({
  store: createPgGuestIdentityRetentionStore({ connectionString: targetDatabaseUrl, max: 1 }),
  enabled: config.backgroundWorkersEnabled,
  logger: app.log,
});

app.addHook("onClose", async () => {
  await guestIdentityRetentionWorker.close();
});

if (authSessionHandoffRepository) {
  let activeHandoffCleanup: Promise<void> | undefined;
  const runHandoffCleanup = () => {
    if (!config.backgroundWorkersEnabled) return;
    if (activeHandoffCleanup) return;
    const now = new Date();
    activeHandoffCleanup = authSessionHandoffRepository
      .scrubExpired({
        now,
        deleteBefore: new Date(now.getTime() - 24 * 60 * 60 * 1000),
      })
      .catch((error: unknown) => {
        app.log.warn({ err: error }, "Auth session handoff cleanup failed");
      })
      .finally(() => {
        activeHandoffCleanup = undefined;
      });
  };
  const handoffCleanupTimer = setInterval(runHandoffCleanup, 60_000);
  handoffCleanupTimer.unref();
  runHandoffCleanup();
  app.addHook("onClose", async () => {
    clearInterval(handoffCleanupTimer);
    await activeHandoffCleanup;
  });
}

registerShutdownSignals(app);

try {
  await app.listen({ host: config.host, port: config.port });
} catch (error) {
  app.log.error(error);
  process.exit(1);
}
