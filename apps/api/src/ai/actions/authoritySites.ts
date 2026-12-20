// The rights checks a change repeats inside its own transaction (VAY-2522; engineering/
// ai-actions-authority-inventory.md, section E). They read the user's rights from the database,
// which knows nothing of an AI request's limits, so each takes the limits from the command
// (`authorityNarrowing`) before it may serve an AI change. A change action lists every one it
// passes through; it may list only those that already do ("threaded").
export const AUTHORITY_SITES = {
  pms_inbox_triage_scope: {
    threaded: true,
    where: "pmsInboxTriageCommand.ts lockActorScope, before lockPmsInboxRolePermissions",
  },
  pms_inbox_reply_scope: {
    threaded: true,
    where:
      "pmsInboxReplyCommand.ts: the asked-first check and lockActorScope, before " +
      "lockPmsInboxRolePermissions (VAY-2532)",
  },
  pms_physical_room_scope: {
    threaded: true,
    where:
      "lockAuthorizedPmsPhysicalRoomScope, for physical-room management (owner key, or Rooms & Rates edit via lockMemberPermissions)",
  },
  pms_calendar_room_follow_up: {
    threaded: true,
    where:
      "followRoomChangesInCalendar: impact preview, lockPmsManageScope and the inventory build, " +
      "on the command's property, only where the narrowing allows a change (owner key, or the " +
      "Rooms & Rates edit that allowed the room change, VAY-2617)",
  },
  replacement_pricing: {
    threaded: true,
    where:
      "lockReplacementPricingAuthorization: every pricing-v2 read and save, on the command's " +
      "property, reads only where the narrowing lists it and changes only where it allows a change",
  },
  // Not threaded yet: an action that passes through one of these can not be registered.
  pms_inbox_role_permissions: {
    threaded: false,
    where: "lockPmsInboxRolePermissions in the other inbox commands (assignment, ...)",
  },
  // Room labels: their route refuses AI requests.
  pms_physical_room_labels: {
    threaded: false,
    where: "room label: its route refuses AI requests",
  },
  pms_physical_room_units: {
    threaded: true,
    where:
      "pmsPhysicalRoomUnitReconcileRepository.ts executeReconcile (a room type's number of " +
      "rooms, VAY-2727): lockAuthorizedPmsPhysicalRoomScope with the request's narrowing",
  },
  pms_room_publication_scope: {
    threaded: true,
    where:
      "pmsRoomPublicationCommandRepository.ts lockAuthorizedScope (a room type's amenities and " +
      "photos, VAY-2727): refused unless the narrowing allows changing the property",
  },
  pms_room_facts_scope: {
    threaded: true,
    where:
      "pmsRoomFactsCommandRepository.ts lockAuthorizedScope (a setup room type's facts: create, " +
      "update, safe delete, VAY-2727): refused unless the narrowing allows changing the property",
  },
  hotel_catalog_setup_scope: {
    threaded: true,
    where:
      "hotelCatalogStep1Repository.ts lockAuthorizedProperty (setup's Present your hotel step, " +
      "VAY-2725): the property is refused unless the narrowing allows changing it",
  },
  first_run_calendar_scope: {
    threaded: true,
    where:
      "hotelFirstRunService.ts openCalendar (a new hotel's calendar, VAY-2729): refused unless " +
      "the narrowing allows changing the property, before the calendar writes",
  },
  booking_design_scope: {
    threaded: true,
    where:
      "bookingDesignRepository.ts lockAuthorizedScope (a new hotel's booking page design, " +
      "VAY-2729): refused unless the narrowing allows changing the property, before its member " +
      "permission check",
  },
  property_listing_source_scope: {
    threaded: true,
    where:
      "propertyListingSource.ts authorizedProperty (a new hotel's Airbnb listing, VAY-2729): the " +
      "property is refused unless the narrowing allows changing it",
  },
  property_media_scope: {
    threaded: true,
    where:
      "propertyMediaCommand.ts execute (a hotel's cover and gallery, VAY-2726): the property is " +
      "refused unless the narrowing allows changing it",
  },
  pms_manage_scope: { threaded: false, where: "lockPmsManageScope: closures, operating calendar" },
  member_permissions: {
    threaded: false,
    where: "lockMemberPermissions: booking page, setup, physical rooms for staff",
  },
} as const satisfies Record<string, { threaded: boolean; where: string }>;

export type AuthoritySite = keyof typeof AUTHORITY_SITES;
