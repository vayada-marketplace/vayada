// One AI change made from one next-api write route (VAY-2522). As for a read action, the route,
// its method and its path parameters come from the captured route list. A person writes what the
// route can not say about itself: the body the AI may send, where the route takes its retry key,
// which body fields make a change made in the meantime fail instead of being overwritten (and
// where vayada reads them: the AI never sends them), and every rights check the change passes
// through inside its transaction. Every AI change asks first
// until Undo exists (plan row 39), and only the one executor of AI changes runs one (VAY-2524).
import type { PermissionKey } from "@vayada/backend-auth";
import { z } from "zod";

import { fillRouteTemplate } from "../delegatedRead.js";
import type { RouteKey } from "../routeManifest.generated.js";
import { AUTHORITY_SITES, type AuthoritySite } from "./authoritySites.js";
import {
  assertAllowList,
  assertMcpSafeSlice,
  checkActionBasics,
  pathParamsShape,
  splitRouteKey,
  type AiSurface,
  type QueryShape,
} from "./defineRouteAction.js";

export type ChangeMethod = "POST" | "PUT" | "PATCH" | "DELETE";
const CHANGE_METHODS: ReadonlySet<string> = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/** Where the route reads its retry key. The executor fills it (operation id and step); the AI
 * never does. */
export type ChangeIdempotency =
  | { in: "header" }
  /** Body fields the route reads the key from; the AI never sends them. */
  | { in: "body"; fields: readonly string[] };

export type ChangeActionDefinition<Output extends z.ZodType = z.ZodType> = {
  /** snake_case, e.g. "thread_mark_done". A changed input or output is a new version. */
  name: string;
  version: number;
  /** When to call it and what it changes. Never hotel data. */
  description: string;
  /** "POST /api/...": a write route from the generated route list, on one property. */
  route: RouteKey;
  /** Schemas for path parameters other than propertyId and hotelId (those are UUIDs). */
  pathParams?: QueryShape;
  /**
   * What the change puts in the body: the AI's fields and the preconditions, which vayada fills
   * in. The route may take more; the change reaches only this.
   */
  body: z.ZodObject;
  idempotency: ChangeIdempotency;
  /**
   * Body fields the route compares with the current state (expected versions), so a change a
   * person made in the meantime is refused, not overwritten. The AI never sends them: vayada reads
   * them from `currentState` when the AI asks (VAY-2524, Flamur 2026-11-24), and the change keeps
   * them. Empty only with `addsNew`. A path parameter may be one too (VAY-2532): the id of the
   * record the change answers, when the route refuses it once it is no longer what the card shows
   * (a guest's change request that was answered or withdrawn). vayada reads it; the AI names only
   * what it is for.
   */
  preconditions: readonly string[];
  /** Where vayada reads the preconditions when the AI asks: needed with them. A change that adds
   * something new may have one too, only to check what it adds to is there and may take it
   * (`pick` gives no values): vayada refuses before any card otherwise (VAY-2532 card A). */
  currentState?: ChangeCurrentState;
  /** The change only adds something new (a note, a block), so it has no state to compare. */
  addsNew?: true;
  /**
   * VAY-2725: a setup change (AI onboarding, VAY-2721) that runs only while the property's booking
   * page was never published. vayada reads the publication as the person when the AI asks
   * (SETUP_ONLY_READ) and refuses on a live hotel, which changes it in vayada. That read needs
   * booking.settings.manage, so only people who hold it are offered the change (changeNeeds).
   */
  setupOnly?: true;
  /** Every rights check inside the transaction (AUTHORITY_SITES); [] if the route's is the only one. */
  authoritySites: readonly AuthoritySite[];
  /**
   * "ask": the person says Yes on vayada's card first (plan row 39). "do": it runs when the AI asks,
   * with no Yes; only for a `draft` (decision 250, VAY-2527), never for any other change.
   */
  group: "ask" | "do";
  /**
   * It saves only a draft a person still sends: nothing reaches a guest until a person presses
   * Send, and Undo discards it. The one kind of change that may run without a Yes (decision 250).
   */
  draft?: true;
  /**
   * The group it will have once its Undo exists (plan 3.4.4): until then it counts against that
   * group's daily cap (plan row 51): "do" 50 a day per AI app, "ask" 10 (changeCaps.ts).
   */
  groupAfterUndo: "do" | "ask";
  /** The permission key the route checks (proven by the generated change tests). */
  permission: PermissionKey;
  /** Other keys the route also checks (proven the same way), so nothing offers it to a user the
   * route refuses. */
  alsoNeeds?: readonly PermissionKey[];
  /**
   * VAY-2532: body fields whose text reaches a guest (a message, an email, a published review
   * response). vayada checks them before any card is made, and the route again when the Yes runs
   * it: no email, phone number or booking reference of another booking at the property, and for
   * a `public` text no link and no bank details (domains/guestSendText.ts). Only for a change that
   * asks first. `threadParam` names the path parameter of the conversation a message belongs to
   * (its bookings are its own); without it every booking at the property counts.
   */
  guestText?: { fields: readonly string[]; public?: true; threadParam?: string };
  /** The allow-list of the route's answer the AI gets back. */
  output: Output;
  /** Where an AI may ask for it: MCP since VAY-2528; in the app once the assistant offers changes. */
  surfaces: readonly AiSurface[];
  /** The route's contractVersion this was written against. */
  contractVersion?: string;
  reviewedBy: string;
  /** MCP only, as for read actions: reviewed paths whose name looks sensitive. */
  mcpReviewedFields?: Readonly<Record<string, string>>;
};

/**
 * One read route of the change's property whose answer holds the preconditions' current values.
 * vayada runs it as the person, through the tool call's own delegation (read only, on its
 * properties), when the AI asks for the change; its answer never reaches the model.
 */
export type ChangeCurrentState = {
  /**
   * "GET /api/...", or with `preview` a "POST" from PREVIEW_ROUTES: its path parameters are the
   * change's own, the property among them (as :propertyId or :hotelId, whatever the change's route
   * calls it), never a precondition.
   */
  route: RouteKey;
  query?: Readonly<Record<string, string | number>>;
  /**
   * A preview read only (VAY-2532 D2, VAY-2560): what vayada sends the preview route. `fields` are
   * the AI's own: it sends them with the change, and the change keeps them, but only the preview
   * takes them (the change's route applies the stored preview, which checks at the Yes that the
   * booking still is what the card shows). `fixed` is what vayada always sends, e.g. the action.
   */
  preview?: { fields: z.ZodObject; fixed: Readonly<Record<string, string>> };
  /**
   * Until when what the read found holds (a preview's expiry, an ISO time); null if it says none.
   * The card closes a minute before (proposeChange.ts).
   */
  answerBy?(answer: unknown): string | null;
  /**
   * vayada's no in its words when the read itself refuses (a preview of a booking that can't be
   * changed so), from its status and answer; null when vayada just can't check now.
   */
  refused?(statusCode: number, answer: unknown): ChangeRefusal | null;
  /**
   * The preconditions' values in the route's answer, for the record the change names; null when
   * the record is not in it. Every precondition, and nothing else.
   */
  pick(
    answer: unknown,
    input: Readonly<Record<string, unknown>>,
  ): Readonly<Record<string, unknown>> | null;
  /**
   * Why vayada refuses the change on what the read found, before any card is made: e.g. a bulk
   * price change past the AI's limits, or one that would change nothing (VAY-2526). Told only to
   * someone who may make the change; null when it may be asked.
   */
  refusal?(answer: unknown, input: Readonly<Record<string, unknown>>): ChangeRefusal | null;
  /** vayada's words when the read answers 404, instead of "not there any more" (VAY-2526). */
  missing?: ChangeRefusal;
  /**
   * VAY-2663: the money the change moves or records, as this read found it: a card charge or
   * refund, a payment, a stay's price difference. An AI app's MCP call runs only with this amount
   * named back (confirmAmount), and only below MCP's ceiling. Null when the read shows none.
   * VAY-2728: for a change with MCP's "price" mark, the price it sets (from its input).
   */
  money?(
    answer: unknown,
    values: Readonly<Record<string, unknown>>,
    input?: Readonly<Record<string, unknown>>,
  ): Readonly<{ amountDecimal: string; currency: string }> | null;
};

const REFUSAL_CODES = ["invalid_input", "not_found", "outside_limits"] as const;

/** Where a setup-only change reads whether the booking page was ever published (VAY-2725). */
export const SETUP_ONLY_READ: RouteKey =
  "GET /api/hotel-setup/properties/:propertyId/publications/booking";
/**
 * Every permission a person needs to be offered and to make this change: the route's, and for a
 * setup-only change the one the publication read takes (VAY-2725).
 */
export function changeNeeds(
  action: Pick<ChangeActionDefinition, "permission" | "alsoNeeds" | "setupOnly">,
): PermissionKey[] {
  return [
    action.permission,
    ...(action.alsoNeeds ?? []),
    ...(action.setupOnly ? (["booking.settings.manage"] as const) : []),
  ];
}
/** vayada's no to a setup-only change on a hotel whose booking page is live. */
export const HOTEL_IS_LIVE: ChangeRefusal = {
  code: "outside_limits",
  message:
    "This hotel's booking page is live, so AI apps no longer change its setup. Change it in " +
    "vayada (Booking Admin).",
  limits: ["hotel_is_live"],
};

/** vayada's no to a change, in its words, when the AI asks for it. */
export type ChangeRefusal = {
  code: (typeof REFUSAL_CODES)[number];
  message: string;
  /** outside_limits: each limit the change goes past. */
  limits?: readonly string[];
};

export type ChangeAction<Output extends z.ZodType = z.ZodType> = Readonly<
  ChangeActionDefinition<Output> & {
    /** "thread_mark_done@1" */
    key: string;
    method: ChangeMethod;
    routeUrl: string;
    pathParamNames: readonly string[];
    /**
     * The route's name for the property: Booking Admin routes call it :hotelId and take the
     * canonical property id there too (VAY-2527). The AI's input and the stored change always
     * call it propertyId.
     */
    propertyParam: "propertyId" | "hotelId";
    bodyFields: readonly string[];
    /** Path parameters and body fields without the preconditions: what the AI sends. */
    input: z.ZodType<Record<string, unknown>>;
    /** The AI's input with the preconditions vayada filled in: what the change keeps and sends. */
    requestInput: z.ZodType<Record<string, unknown>>;
    /** The preview's fields (currentState.preview): the AI's, kept, sent only to the preview. */
    previewFields: readonly string[];
    /** What the change's own request carries: requestInput without the preview's fields. */
    routeInput: z.ZodType<Record<string, unknown>>;
  }
>;

/**
 * POST routes vayada may run as a change's read when the AI asks (VAY-2532 D2, VAY-2560): each one
 * only stores the person's preview of a change for a while and changes nothing else. A read
 * delegation may send them, and no other write (the auth gate's allowsPreview).
 */
export const PREVIEW_ROUTES: ReadonlySet<string> = new Set<RouteKey>([
  // Preview impact of the booking actions: kept 10 minutes for its Apply (bookingHostActions.ts).
  "POST /api/pms/properties/:propertyId/reservations/:guestBookingId/host-actions/preview",
]);

type ZodObjectDef = {
  type: string;
  shape?: Record<string, z.ZodType>;
  catchall?: z.ZodType;
  checks?: readonly unknown[];
};
/** Names the executor sets (retry keys) or that could reach an object's prototype. */
const RESERVED_FIELDS = new Set([
  "commandId",
  "idempotencyKey",
  "__proto__",
  "constructor",
  "prototype",
]);
/** Only change actions this module built may be registered (VAY-2522 review). */
const defined = new WeakSet<object>();

export function isDefinedChangeAction(action: object): boolean {
  return defined.has(action);
}
const defOf = (schema: z.ZodType): ZodObjectDef =>
  (schema as unknown as { _zod: { def: ZodObjectDef } })._zod.def;

/** Builds a change action from its route and checks every rule a definition alone can break. */
export function defineChangeAction<Output extends z.ZodType>(
  definition: ChangeActionDefinition<Output>,
): ChangeAction<Output> {
  const { key, fail, description } = checkActionBasics(definition);

  const [method, routeUrl] = splitRouteKey(definition.route);
  if (!CHANGE_METHODS.has(method)) fail("a change action needs a write route");
  for (const name of ["propertyId", "hotelId"]) {
    if (definition.pathParams && Object.hasOwn(definition.pathParams, name)) {
      fail(`${name} is always a UUID; it can't be redefined`);
    }
  }
  const { pathParamNames, shape } = pathParamsShape(routeUrl, definition.pathParams, fail);
  // Account-wide writes would escape a delegation narrowed to some properties (VAY-2522).
  const propertyParam = pathParamNames.includes("propertyId")
    ? "propertyId"
    : pathParamNames.includes("hotelId")
      ? "hotelId"
      : fail("a change works on one property (:propertyId or :hotelId)");
  if (propertyParam === "hotelId") {
    // The AI names the property as on every other change.
    delete shape.hotelId;
    shape.propertyId = z.uuid();
  }

  // The AI's input is one strict object of path parameters and body fields; inside the body,
  // every value is spelled out (no unknown, record, loose object or transform).
  const body = defOf(definition.body);
  if (body.type !== "object") fail("the body must be an object");
  // The input is rebuilt from the fields alone, so a rule on the whole body would be lost.
  if (body.checks?.length) fail("the body may have no rule across its fields");
  assertAllowList(definition.body, key, "body");
  const bodyFields = Object.keys(body.shape ?? {});
  for (const field of bodyFields) {
    if (RESERVED_FIELDS.has(field)) fail(`the AI may not send ${field}`);
    if (Object.hasOwn(shape, field)) fail(`body field ${field} clashes with a path parameter`);
  }

  const idempotency = definition.idempotency;
  if (idempotency.in === "body") {
    if (idempotency.fields.length === 0) fail("a body retry key needs its fields");
    for (const field of idempotency.fields) {
      if (bodyFields.includes(field)) fail(`the AI may not send the retry key field ${field}`);
    }
  } else if (idempotency.in !== "header") {
    fail("unknown retry key place");
  }

  // The AI's fields only the preview takes (VAY-2532 D2): kept with the change, never sent with it.
  const preview = definition.currentState?.preview;
  const previewShape: Record<string, z.ZodType> = {};
  if (preview) {
    const fields = defOf(preview.fields);
    if (fields.type !== "object") fail("the preview's fields must be an object");
    if (fields.checks?.length) fail("the preview's fields may have no rule across them");
    assertAllowList(preview.fields, key, "preview");
    for (const [field, schema] of Object.entries(fields.shape ?? {})) {
      if (RESERVED_FIELDS.has(field)) fail(`the AI may not send ${field}`);
      if (Object.hasOwn(shape, field) || bodyFields.includes(field)) {
        fail(`preview field ${field} clashes with the change's own`);
      }
      if (Object.hasOwn(preview.fixed, field)) fail(`preview field ${field} is fixed`);
      previewShape[field] = schema;
    }
    for (const [field, value] of Object.entries(preview.fixed)) {
      if (RESERVED_FIELDS.has(field) || typeof value !== "string") {
        fail(`the preview's fixed ${field} is not a plain value`);
      }
    }
  }
  const previewFields = Object.keys(previewShape);

  for (const field of definition.preconditions) {
    // The property is always the AI's to name (and the delegation's to allow).
    const recordParam = Object.hasOwn(shape, field) && field !== "propertyId";
    if (!bodyFields.includes(field) && !recordParam) {
      fail(`precondition ${field} is not a body field or a path parameter`);
    }
  }
  if (new Set(definition.preconditions).size !== definition.preconditions.length) {
    fail("a precondition is listed twice");
  }
  // A change to something that exists must refuse a state it did not see; only "adds new" has
  // nothing to compare.
  if ((definition.preconditions.length === 0) !== (definition.addsNew === true)) {
    fail("preconditions are needed unless, and only unless, it adds something new");
  }
  if (definition.addsNew && method !== "POST") fail("only a POST adds something new");
  // vayada reads them; the AI never sends them (VAY-2524). Without them (a change that adds
  // something new), a read only checks: its pick gives no values (proposeChange checks).
  const current = definition.currentState;
  if (definition.preconditions.length > 0 && !current) {
    fail("preconditions need the read vayada takes them from");
  }
  if (current) {
    const [readMethod, readUrl] = splitRouteKey(current.route);
    if (current.preview) {
      if (readMethod !== "POST" || !PREVIEW_ROUTES.has(current.route)) {
        fail("a preview read is a POST route that only previews (PREVIEW_ROUTES)");
      }
      // A preview expires: the card must close before it does.
      if (typeof current.answerBy !== "function") fail("a preview read says until when it holds");
    } else if (readMethod !== "GET") {
      fail("vayada reads the preconditions with a GET route");
    }
    const readParams = readUrl
      .split("/")
      .filter((segment) => segment.startsWith(":"))
      .map((segment) => segment.slice(1));
    const propertyNames = ["propertyId", "hotelId"];
    if (!readParams.some((name) => propertyNames.includes(name))) {
      fail("the preconditions' read is on the property");
    }
    for (const name of readParams) {
      if (propertyNames.includes(name)) continue;
      // It runs on the AI's input, before vayada knows the preconditions.
      if (!pathParamNames.includes(name) || definition.preconditions.includes(name)) {
        fail(`the preconditions' read takes :${name}`);
      }
    }
    if (typeof current.pick !== "function") fail("the preconditions' read needs pick");
    for (const hook of ["refusal", "answerBy", "refused"] as const) {
      if (current[hook] !== undefined && typeof current[hook] !== "function") {
        fail(`the preconditions' ${hook} must be a function`);
      }
    }
    const missing = current.missing as Partial<ChangeRefusal> | undefined;
    if (
      missing !== undefined &&
      (!REFUSAL_CODES.includes(missing.code as ChangeRefusal["code"]) ||
        typeof missing.message !== "string" ||
        !missing.message.trim())
    ) {
      fail("the preconditions' missing must be a refusal with a code and a message");
    }
  }
  const requestShape: Record<string, z.ZodType> = { ...shape };
  for (const field of bodyFields) {
    requestShape[field] = body.shape![field]!;
    if (!definition.preconditions.includes(field)) shape[field] = body.shape![field]!;
  }
  // A path parameter vayada reads is not the AI's to send either.
  for (const field of definition.preconditions) {
    if (!bodyFields.includes(field)) delete shape[field];
  }
  const routeShape = { ...requestShape };
  Object.assign(shape, previewShape);
  Object.assign(requestShape, previewShape);

  const sites = new Set<string>();
  for (const site of definition.authoritySites) {
    const known = Object.hasOwn(AUTHORITY_SITES, site)
      ? (AUTHORITY_SITES[site as AuthoritySite] as { threaded: boolean })
      : undefined;
    if (!known) fail(`unknown rights check ${site}`);
    if (!known!.threaded) fail(`${site} does not take the AI's limits yet`);
    if (sites.has(site)) fail(`${site} is listed twice`);
    sites.add(site);
  }
  // Decision 250: only a draft a person still sends is saved without a Yes; VAY-2635 gates any
  // other change that would.
  if (definition.group === "do" && definition.draft !== true)
    fail("only a draft is saved without a Yes (decision 250)");
  if (definition.group === "do" && definition.groupAfterUndo !== "do")
    fail("a change saved without a Yes stays so");
  // VAY-2725: setup changes count in their own daily cap (changeCaps.ts), never also in the 50 or
  // the 10 that ask first.
  if (definition.setupOnly && (definition.group !== "ask" || definition.groupAfterUndo !== "do"))
    fail("a setup change is group ask with groupAfterUndo do: its own cap counts it once");
  const guestText = definition.guestText;
  if (guestText) {
    // Nothing reaches a guest without a person's Yes (VAY-2532); a draft has its own check at Send.
    if (definition.group !== "ask" || definition.groupAfterUndo !== "ask")
      fail("a text to a guest always asks first");
    if (guestText.fields.length === 0) fail("guestText needs its fields");
    for (const field of guestText.fields) {
      const sent = bodyFields.includes(field) || previewFields.includes(field);
      if (!sent || definition.preconditions.includes(field))
        fail(`guestText field ${field} is not a field the AI sends`);
    }
    // The AI names the conversation: the text is checked before vayada reads any precondition.
    if (
      guestText.threadParam !== undefined &&
      (!pathParamNames.includes(guestText.threadParam) ||
        definition.preconditions.includes(guestText.threadParam))
    )
      fail(`guestText's conversation :${guestText.threadParam} is not a path parameter`);
  }

  assertAllowList(definition.output, key);
  if (definition.surfaces.includes("mcp")) {
    assertMcpSafeSlice(definition.output, key, definition.mcpReviewedFields ?? {});
  }

  const action = Object.freeze({
    ...definition,
    description,
    key,
    method: method as ChangeMethod,
    routeUrl,
    pathParamNames,
    propertyParam,
    bodyFields,
    input: z.strictObject(shape) as unknown as z.ZodType<Record<string, unknown>>,
    requestInput: z.strictObject(requestShape) as unknown as z.ZodType<Record<string, unknown>>,
    previewFields,
    routeInput: z.strictObject(routeShape) as unknown as z.ZodType<Record<string, unknown>>,
  });
  defined.add(action);
  return action;
}

/** Ids as the database compares them: a UUID in any letter case is one record. */
export const sameRecordId = (a: unknown, b: unknown): boolean =>
  typeof a === "string" && typeof b === "string" && a.toLowerCase() === b.toLowerCase();

/**
 * The retry key the route sees: the executor's key (operation id and step) bound to the action,
 * so one key can never serve two different changes (VAY-2522 review L3).
 */
export function routeIdempotencyKey(action: Pick<ChangeAction, "name">, key: string): string {
  return `${key}:${action.name}`;
}

export type ChangeRequest = {
  method: ChangeMethod;
  routeUrl: string;
  url: string;
  body: Record<string, unknown>;
  idempotencyKey: string;
};

/**
 * The one request a change makes, from its stored input (the AI's, with the preconditions vayada
 * filled in) and the retry key the executor gives it (VAY-2524). The input is checked here; the
 * retry key goes where the route reads it.
 */
export function changeRequest(
  action: ChangeAction,
  args: unknown,
  idempotencyKey: string,
): { ok: true; request: ChangeRequest } | { ok: false; message: string } {
  const parsed = action.requestInput.safeParse(args);
  if (!parsed.success) {
    // Paths and messages only, never the values the model sent (as for reads).
    const issues = parsed.error.issues
      .slice(0, 5)
      .map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`);
    return { ok: false, message: issues.join("; ") };
  }
  const params: Record<string, string> = {};
  for (const name of action.pathParamNames) {
    params[name] = String(parsed.data[name === action.propertyParam ? "propertyId" : name]);
  }
  const body: Record<string, unknown> = {};
  for (const field of action.bodyFields) {
    if (parsed.data[field] !== undefined) body[field] = parsed.data[field];
  }
  const routeKey = routeIdempotencyKey(action, idempotencyKey);
  if (action.idempotency.in === "body") {
    for (const field of action.idempotency.fields) body[field] = routeKey;
  }
  return {
    ok: true,
    request: {
      method: action.method,
      routeUrl: action.routeUrl,
      url: fillRouteTemplate(action.routeUrl, params),
      body,
      idempotencyKey: routeKey,
    },
  };
}
