// The AI action registry (VAY-2507): every action the in-app assistant and MCP can use, and the
// only routes an AI may run as a user, with the reads vayada makes for a change's expected
// versions (their answers never reach the model). Registration refuses an action whose route is on
// the never list, deny-listed or not sorted for the AI, so the app does not even start with one.
// Change actions (VAY-2522) run only through the executor of AI changes, which alone can mint a
// delegation that writes (VAY-2524); until it exists they are offered on no surface.
import type { DelegatedRouteGate, RequestContext } from "@vayada/backend-auth";
import { z } from "zod";

import { neverArea } from "../neverList.js";
import { classifyRoute } from "../routeClassification.js";
import { ROUTE_MANIFEST } from "../routeManifest.generated.js";
import { bookingNoteAdd } from "./bookingNoteAdd.js";
import { bookingCheckIn, bookingCheckInReverse, bookingCheckOut } from "./bookingCheckInOut.js";
import { bookingConfirmationEmailSend } from "./bookingConfirmationEmailSend.js";
import { bookingCreate } from "./bookingCreate.js";
import { bookingMarkPaid } from "./bookingMarkPaid.js";
import { bookingRequestAccept } from "./bookingRequestAccept.js";
import { bookingPagePublish } from "./bookingPagePublish.js";
import { bookingNoteDelete } from "./bookingNoteDelete.js";
import { bookingRoomMove } from "./bookingRoomMove.js";
import { bookingsGet, bookingsSearch } from "./bookings.js";
import { briefingToday } from "./briefingToday.js";
import { calendarDays } from "./calendarDays.js";
import { channelAlertsList } from "./channelAlertsList.js";
import { isDefinedChangeAction, SETUP_ONLY_READ, type ChangeAction } from "./defineChangeAction.js";
import { isComposedAction, type AiAction } from "./defineComposedAction.js";
import type { AiSurface, RouteAction } from "./defineRouteAction.js";
import { INTERNAL_READS } from "./internalReads.js";
import { performanceCompare } from "./performanceCompare.js";
import { inboxMessageSend } from "./inboxMessageSend.js";
import {
  bookingChangeAccept,
  bookingChangeDecline,
  bookingExtrasAccept,
  bookingExtrasDecline,
} from "./bookingChangeDecisions.js";
import { bookingCancel, bookingDatesChange, bookingRequestReject } from "./bookingRequests.js";
import { inboxReplyDraftDiscard, inboxReplyDraftSave } from "./inboxReplyDrafts.js";
import { inboxThreadGet, inboxThreadsList } from "./inboxThreads.js";
import { reviewReplyDraftDiscard, reviewReplyDraftSave } from "./reviewReplyDrafts.js";
import { reviewReplyPublish } from "./reviewReplyPublish.js";
import { reviewGet, reviewsList } from "./reviews.js";
import { pricesChange, pricesChangeUndo } from "./pricesChange.js";
import { bookingDesignSet } from "./bookingDesignSet.js";
import { calendarOpen } from "./calendarOpen.js";
import { listingSourceRestore, listingSourceSet } from "./listingSourceSet.js";
import { pricesSetInitial } from "./pricesSetInitial.js";
import { pricingGet } from "./pricingGet.js";
import { propertiesList } from "./propertiesList.js";
import { promoCodeCreate } from "./promoCodeCreate.js";
import { propertyMediaPresentationRestore, propertyPhotosImport } from "./propertyPhotosImport.js";
import { propertyPresentationSet } from "./propertyPresentationSet.js";
import { roomAmenitiesSet } from "./roomAmenitiesSet.js";
import { roomMediaRestore, roomPhotosImport } from "./roomPhotosImport.js";
import {
  roomCountSet,
  roomTypeCreate,
  roomTypeSetupDelete,
  roomTypeUpdate,
} from "./roomTypeSetup.js";
import { roomBlockCreate, roomBlockRelease, roomBlockReleaseMany } from "./roomBlocks.js";
import { roomsList } from "./roomsList.js";
import { roomTypesList } from "./roomTypesList.js";
import { roomStatusSet } from "./roomStatusSet.js";
import { threadFollowUp, threadMarkDone, threadReopen } from "./threadTriage.js";
import {
  bookingPublicationReviewRead,
  hotelPhotosRead,
  roomPhotosRead,
  setupStatusGet,
} from "./setupStatus.js";
import { whyNotBookable } from "./whyNotBookable.js";

/** Reads only combined actions use: past the delegation gate, never offered (VAY-2509). */
export const INTERNAL_ACTIONS: readonly RouteAction[] = assertInternalReads([
  ...INTERNAL_READS,
  // VAY-2724: setup_status_get reads the booking page's publication review.
  bookingPublicationReviewRead,
  // VAY-2742: and which photos the hotel and its rooms have.
  hotelPhotosRead,
  roomPhotosRead,
]);

export const AI_ACTIONS: readonly AiAction[] = assertRegistry([
  propertiesList,
  roomsList,
  calendarDays,
  // VAY-2509: the first read batch.
  bookingsSearch,
  bookingsGet,
  channelAlertsList,
  pricingGet,
  briefingToday,
  whyNotBookable,
  performanceCompare,
  // VAY-2527: the Inbox, so an AI app can draft a reply.
  inboxThreadsList,
  inboxThreadGet,
  // VAY-2527: guest reviews, so an AI app can draft a response.
  reviewsList,
  reviewGet,
  // VAY-2724: what a new hotel's setup still needs (AI onboarding, VAY-2721).
  setupStatusGet,
  // VAY-2736: the room type ids the setup tools ask for.
  roomTypesList,
]);

/** The registered actions that run one route each (the combined ones call these and the internal reads). */
export const ROUTE_ACTIONS: readonly RouteAction[] = AI_ACTIONS.filter(
  (action): action is RouteAction => !isComposedAction(action),
);

/** The first change batch (plan row 50), then change batch 1 (VAY-2525). */
export const CHANGE_ACTIONS: readonly ChangeAction[] = assertChangeRegistry(
  [
    bookingNoteAdd,
    roomBlockCreate,
    roomBlockRelease,
    roomStatusSet,
    threadMarkDone,
    threadFollowUp,
    threadReopen,
    // VAY-2559: only Undo makes these (the inverses of booking_note_add and of a block made on
    // several rooms); no AI is offered them.
    bookingNoteDelete,
    roomBlockReleaseMany,
    // VAY-2525
    bookingRoomMove,
    bookingCheckIn,
    bookingCheckOut,
    bookingCreate,
    // VAY-2559: only Undo takes a check-in back.
    bookingCheckInReverse,
    // VAY-2527
    promoCodeCreate,
    // VAY-2526
    pricesChange,
    pricesChangeUndo,
    // VAY-2725: a new hotel's summary and amenities (AI onboarding, VAY-2721).
    propertyPresentationSet,
    // VAY-2726: a new hotel's photos from its listing's addresses, and their Undo.
    propertyPhotosImport,
    propertyMediaPresentationRestore,
    // VAY-2727: a new hotel's room types and their number of rooms; the delete is Undo's only.
    roomTypeCreate,
    roomTypeUpdate,
    roomCountSet,
    roomTypeSetupDelete,
    // VAY-2727: a new hotel's room amenities, with Undo.
    roomAmenitiesSet,
    // VAY-2727: a new hotel's room photos from its listing; the restore is Undo's only.
    roomPhotosImport,
    roomMediaRestore,
    // VAY-2728: a new hotel's first price for a room type (no Undo; set again replaces it).
    pricesSetInitial,
    // VAY-2729: the Airbnb listing a new hotel is set up from; the restore is Undo's only.
    listingSourceSet,
    listingSourceRestore,
    // VAY-2729: a new hotel's booking page design, with Undo.
    bookingDesignSet,
    // VAY-2729: a new hotel's calendar, opened all year after its rooms (no Undo).
    calendarOpen,
    // VAY-2532 B1: the booking confirmation again; always asks first (no Undo).
    bookingConfirmationEmailSend,
    // VAY-2532 B2: a payment recorded, only for the balance on the card.
    bookingMarkPaid,
    // VAY-2532 D1: a booking request accepted (a card request's card charged), only for the
    // amount on the card.
    bookingRequestAccept,
    // VAY-2527: a reply draft, saved without a Yes (decision 250); only Undo discards it.
    inboxReplyDraftSave,
    inboxReplyDraftDiscard,
    // VAY-2527: a review response draft, saved without a Yes; only Undo discards it.
    reviewReplyDraftSave,
    reviewReplyDraftDiscard,
    // VAY-2532: publishing a response always asks first (no Undo).
    reviewReplyPublish,
    // VAY-2532: a message to a guest always asks first (no Undo).
    inboxMessageSend,
    // VAY-2532 E: answering a guest's change request always asks first (no Undo).
    bookingChangeAccept,
    bookingChangeDecline,
    bookingExtrasAccept,
    bookingExtrasDecline,
    // VAY-2532 D2: rejecting a booking request always asks first (no Undo).
    bookingRequestReject,
    // VAY-2560: cancel a confirmed booking; shares Booking actions' Apply with the reject.
    bookingCancel,
    // VAY-2560: a confirmed booking's new stay dates, on the same Apply.
    bookingDatesChange,
    // VAY-2532 F: publishing the booking page always asks first (no Undo).
    bookingPagePublish,
  ],
  AI_ACTIONS,
);

const ACTION_ROUTES = new Set<string>([
  ...[...ROUTE_ACTIONS, ...INTERNAL_ACTIONS, ...CHANGE_ACTIONS].map((action) => action.route),
  // vayada reads a change's expected versions as the person when the AI asks (VAY-2524).
  ...CHANGE_ACTIONS.flatMap((action) => (action.currentState ? [action.currentState.route] : [])),
  // VAY-2725: a setup-only change reads whether the booking page was ever published.
  ...(CHANGE_ACTIONS.some((action) => action.setupOnly) ? [SETUP_ONLY_READ] : []),
]);
const BY_KEY = new Map(AI_ACTIONS.map((action) => [action.key, action]));
const CHANGE_BY_KEY = new Map(CHANGE_ACTIONS.map((action) => [action.key, action]));
/** The changes of each route: one, or several that each apply a stored preview (VAY-2560). */
const CHANGE_BY_ROUTE = new Map<string, ChangeAction[]>();
for (const action of CHANGE_ACTIONS) {
  CHANGE_BY_ROUTE.set(action.route, [...(CHANGE_BY_ROUTE.get(action.route) ?? []), action]);
}
/** The preview routes vayada runs as a change's read (VAY-2532 D2), with the changes they serve. */
const PREVIEWS_BY_ROUTE = new Map<string, ChangeAction[]>();
for (const action of CHANGE_ACTIONS) {
  if (!action.currentState?.preview) continue;
  const route = action.currentState.route;
  PREVIEWS_BY_ROUTE.set(route, [...(PREVIEWS_BY_ROUTE.get(route) ?? []), action]);
}

/**
 * The auth plugin's delegation gate: an AI may run exactly the routes of registered actions, and
 * vayada the reads of their expected versions. A change route also needs a delegation that may
 * write, which only the executor mints (VAY-2522); a preview read (VAY-2532 D2) only a route a
 * change reads its preview from.
 */
export const aiActionRouteGate: DelegatedRouteGate = {
  allowsRoute: (method, routeUrl) => ACTION_ROUTES.has(`${method} ${routeUrl}`),
  allowsPreview: (method, routeUrl) => PREVIEWS_BY_ROUTE.has(`${method} ${routeUrl}`),
};

export function findAction(key: string): AiAction | undefined {
  return BY_KEY.get(key);
}

export function findChangeAction(key: string): ChangeAction | undefined {
  return CHANGE_BY_KEY.get(key);
}

export type DelegatedWrite = {
  method: string;
  /** The route template Fastify matched. */
  routeUrl: string | undefined;
  params: unknown;
  query: unknown;
  body: unknown;
  /** The request's one Idempotency-Key header. */
  idempotencyKey: string | undefined;
};

/**
 * Why a delegated write is not one the AI may make, or null. The app runs this on every
 * delegated write before the route does (VAY-2522 review M1): the gate allows a route, and this
 * holds the request to its change action, so the AI never reaches the route's other fields (a
 * room's number on the room update) and every retry key belongs to the action it serves.
 */
export function delegatedWriteProblem(write: DelegatedWrite): string | null {
  const previews = PREVIEWS_BY_ROUTE.get(`${write.method} ${write.routeUrl}`);
  if (previews) return previewProblem(previews, write);
  const changes = CHANGE_BY_ROUTE.get(`${write.method} ${write.routeUrl}`);
  if (!changes) return "not the route of an AI change";
  if (!isPlainObject(write.query) || Object.keys(write.query).length > 0) {
    return "an AI change sends no query";
  }
  if (!isPlainObject(write.params) || !isPlainObject(write.body)) return "the request is malformed";
  const key = write.idempotencyKey;
  // changeRequest binds the executor's key to the action (routeIdempotencyKey), which picks the
  // change where a route has several (each applies a stored preview that names its own action).
  const action = changes.find((change) => key?.endsWith(`:${change.name}`));
  if (!action) return "the retry key is not this change's";
  const keyFields: readonly string[] =
    action.idempotency.in === "body" ? action.idempotency.fields : [];
  const input: Record<string, unknown> = { ...write.params };
  // The change names the property propertyId, whatever the route calls it (VAY-2527).
  if (action.propertyParam !== "propertyId") {
    input.propertyId = input[action.propertyParam];
    delete input[action.propertyParam];
  }
  for (const [field, value] of Object.entries(write.body)) {
    if (keyFields.includes(field)) continue;
    if (Object.hasOwn(input, field)) return "a body field stands in for a path parameter";
    input[field] = value;
  }
  // The retry key goes only where the route reads it, and it is the request's own.
  for (const field of keyFields) {
    if (write.body[field] !== key) return "the retry key in the body is not the request's";
  }
  // The AI's input with the versions vayada filled in, and nothing else (a preview's fields went
  // to the preview).
  if (!action.routeInput.safeParse(input).success) {
    return "the request is not what this change lets the AI send";
  }
  return null;
}

/**
 * A preview vayada sends when the AI asks (VAY-2532 D2): exactly one change's preview, its fixed
 * values and the AI's fields, with no retry key; the path is the route's own to check.
 */
function previewProblem(actions: readonly ChangeAction[], write: DelegatedWrite): string | null {
  if (write.idempotencyKey !== undefined) return "a preview takes no retry key";
  if (!isPlainObject(write.query) || Object.keys(write.query).length > 0) {
    return "a preview sends no query";
  }
  if (!isPlainObject(write.params) || !isPlainObject(write.body)) return "the request is malformed";
  const body = write.body;
  const fits = actions.some((action) => {
    const preview = action.currentState!.preview!;
    const fields: Record<string, unknown> = { ...body };
    for (const [field, value] of Object.entries(preview.fixed)) {
      if (fields[field] !== value) return false;
      delete fields[field];
    }
    return z.strictObject(preview.fields.shape).safeParse(fields).success;
  });
  return fits ? null : "the preview is not what a change lets vayada send";
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value))
  );
}

/** The surface a delegated context runs on, from its delegation (never from the caller). */
export function surfaceOf(context: RequestContext): AiSurface | undefined {
  const channel = context.delegation?.channel;
  return channel === "mcp" || channel === "in_app" ? channel : undefined;
}

/** The actions to offer this user here: only those whose route would let them in. */
export function listActionsFor(context: RequestContext): AiAction[] {
  const surface = surfaceOf(context);
  if (!surface) return [];
  return AI_ACTIONS.filter(
    (action) =>
      action.surfaces.includes(surface) &&
      context.membership.permissions.includes(action.permission),
  );
}

export type ToolDefinition = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  outputSchema: Record<string, unknown>;
};

/** One tool definition for every surface, so MCP and the in-app assistant list identical schemas. */
export function toolDefinition(action: AiAction): ToolDefinition {
  return {
    name: action.name,
    description: action.description,
    inputSchema: z.toJSONSchema(action.input, { io: "input", unrepresentable: "any" }) as Record<
      string,
      unknown
    >,
    outputSchema: z.toJSONSchema(action.output, { io: "output" }) as Record<string, unknown>,
  };
}

/** Throws at module load for a registry that breaks a rule the actions alone can not check. */
export function assertRegistry(actions: readonly AiAction[]): readonly AiAction[] {
  assertActionList(actions);
  // A combined action calls only registered reads (VAY-2509), so the gate already covers them.
  const reads = new Set<RouteAction>([
    ...actions.filter((action): action is RouteAction => !isComposedAction(action)),
    ...INTERNAL_ACTIONS,
  ]);
  for (const action of actions) {
    if (!isComposedAction(action)) continue;
    for (const base of action.uses) {
      if (!reads.has(base)) {
        throw new Error(`AI action ${action.key}: ${base.key} is not a registered read`);
      }
    }
  }
  return Object.freeze([...actions]);
}

/** Internal reads pass the rules of an action's route, and are offered nowhere. */
function assertInternalReads(reads: readonly RouteAction[]): readonly RouteAction[] {
  assertActionList(reads);
  for (const read of reads) {
    if (!read.internal || read.surfaces.length > 0) {
      throw new Error(
        `AI action ${read.key}: an internal read is marked internal, with no surface`,
      );
    }
  }
  return Object.freeze([...reads]);
}

/** The same rules for change actions, read and change actions together (one name, one tool). */
export function assertChangeRegistry(
  actions: readonly ChangeAction[],
  readActions: readonly AiAction[],
): readonly ChangeAction[] {
  assertActionList([...readActions, ...actions]);
  const routes = new Map<string, ChangeAction[]>();
  for (const action of actions) {
    // The app holds a delegated write to the change its retry key names (delegatedWriteProblem).
    // Only changes that each apply a stored preview share a route: the preview names its action,
    // and the route binds it to the operation's (VAY-2560); any other route has one change.
    const sharing = routes.get(action.route);
    if (
      sharing &&
      !(action.currentState?.preview && sharing.every((other) => other.currentState?.preview))
    ) {
      throw new Error(`AI change ${action.key}: a second on its route`);
    }
    routes.set(action.route, [...(sharing ?? []), action]);
    if (!isDefinedChangeAction(action)) {
      throw new Error(`AI change ${action.key} was not made by defineChangeAction`);
    }
    if (action.currentState) assertCurrentStateRoute(action.key, action.currentState.route);
  }
  return Object.freeze([...actions]);
}

/**
 * The read of a change's expected versions joins the delegation gate, so it passes the rules of an
 * action's route except one: it may still wait for its own read action ("later"). Never a route
 * on the never list or one that is not for the AI at all.
 */
function assertCurrentStateRoute(key: string, route: string) {
  if (!new Set<string>(ROUTE_MANIFEST).has(route)) {
    throw new Error(`AI change ${key}: its versions' read ${route} is not in the route list`);
  }
  const never = neverArea(route);
  if (never) {
    throw new Error(`AI change ${key}: its versions' read ${route} is on the never list`);
  }
  const routeClass = classifyRoute(route);
  if (routeClass && routeClass.class !== "later") {
    throw new Error(
      `AI change ${key}: its versions' read ${route} is sorted as ${JSON.stringify(routeClass)}`,
    );
  }
}

function assertActionList(actions: readonly (AiAction | ChangeAction)[]) {
  const keys = new Set<string>();
  const names = new Set<string>();
  const manifest = new Set<string>(ROUTE_MANIFEST);
  for (const action of actions) {
    if (keys.has(action.key)) throw new Error(`AI action ${action.key} is registered twice`);
    // One live version per name, so the model never sees two tools with the same name.
    if (names.has(action.name)) throw new Error(`AI action ${action.name} has two versions`);
    keys.add(action.key);
    names.add(action.name);
    // A combined action has no route of its own: its reads are checked as registered reads.
    if (isComposedAction(action)) continue;
    if (!manifest.has(action.route)) {
      throw new Error(`AI action ${action.key}: ${action.route} is not in the route list`);
    }
    // The never list first, on its own (it can not be overridden by the classification).
    const never = neverArea(action.route);
    if (never) {
      throw new Error(
        `AI action ${action.key}: ${action.route} is on the never list (${never.area})`,
      );
    }
    // An action's route may not be sorted at all: not deny-listed, not even "later".
    const routeClass = classifyRoute(action.route);
    if (routeClass) {
      throw new Error(
        `AI action ${action.key}: ${action.route} is sorted as ${JSON.stringify(routeClass)}`,
      );
    }
  }
}
