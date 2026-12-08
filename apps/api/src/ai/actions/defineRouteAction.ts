// One AI action generated from one next-api route (VAY-2507; decision of 2026-11-20).
//
// The route, its method and its path parameters come from the route list captured from the app
// (routeManifest.generated.ts). A person writes only what the route can not say about itself: the
// description for the AI, the output allow-list (only the fields the job needs; unknown keys are
// stripped), the permission the route really checks, the read tier and the surfaces. Only GET
// routes become read actions; a write is a change action (defineChangeAction.ts, VAY-2522).
import type { PermissionKey } from "@vayada/backend-auth";
import { z } from "zod";

import { untrustedTextSchema } from "../guestText/guestText.js";
import type { GuestDataKind } from "../guestData/guestData.js";
import type { RouteKey } from "../routeManifest.generated.js";

/** Read tiers: what data leaves vayada (AI actions design note §3.1). */
export type ReadTier = "R0" | "R1" | "R2-finance" | "R2";
export type AiSurface = "mcp" | "in_app";

export type QueryShape = Record<string, z.ZodType>;

export type RouteActionDefinition<Output extends z.ZodType = z.ZodType> = {
  /** snake_case, e.g. "rooms_list". A changed input or output is a new version. */
  name: string;
  version: number;
  /** When to call it and what it returns. Never hotel data. */
  description: string;
  /** "GET /api/...": a route from the generated route list. */
  route: RouteKey;
  /** Query parameters the AI may send; every path parameter is added from the route. */
  query?: QueryShape;
  /** Schemas for path parameters other than propertyId and hotelId (those are UUIDs). */
  pathParams?: QueryShape;
  /** Extra input rules, e.g. a date range cap; returns a message for the AI or null. */
  check?: (input: Record<string, unknown>) => string | null;
  /** The output allow-list: only these fields leave; everything else is dropped. */
  output: Output;
  /** The permission key the route really checks (proven by the generated safety tests). */
  permission: PermissionKey;
  tier: ReadTier;
  surfaces: readonly AiSurface[];
  /** The route's contractVersion this allow-list was written against. */
  contractVersion?: string;
  /** Who reviewed the description, the allow-list and the group (plan v3.7 `source`). */
  reviewedBy: string;
  /**
   * MCP only: allow-list paths whose name looks sensitive but is not guest data, contact details
   * or money, each with the reason (e.g. a property's own public name).
   */
  mcpReviewedFields?: Readonly<Record<string, string>>;
  /**
   * VAY-2529: output fields that carry guest data, each tagged with its kind, which leave only
   * when the account owner turned that kind on (and the person may see it; mcpTools passes the
   * account's kinds, every other caller none). `project` builds them from the route's answer
   * before the allow-list, on every call; the runner then drops each kind that is off. Each field
   * is optional; guest names and guest-written text are wrapped as untrusted text.
   */
  guestData?: {
    fields: Readonly<Record<string, GuestDataKind>>;
    project: (body: unknown) => unknown;
    /**
     * VAY-2636: with any kind on for the call, at most this many rows per call (the route's
     * `limit`), so a full page with guest data stays under the answer cap; the route's
     * pagination says the smaller page and the AI pages on with `offset`.
     */
    rowsWithGuestData?: number;
  };
  /**
   * "pricing": the route takes the property's inventory lock or the account row while it reads
   * (the price reads), so its calls run one at a time in their own lane (VAY-2510).
   */
  lane?: "pricing";
  /**
   * The largest answer this action hands the AI, in JSON bytes, when its documented range can
   * pass the 64 KB every other action gets (VAY-2510): e.g. a 62-night calendar.
   */
  maxAnswerBytes?: number;
  /**
   * A read only combined actions use (VAY-2509): never offered as a tool and never run on its
   * own, so it has no surface. Its route still runs as the person, through this allow-list.
   */
  internal?: true;
};

export type RouteAction<Output extends z.ZodType = z.ZodType> = Readonly<
  RouteActionDefinition<Output> & {
    /** "rooms_list@1" */
    key: string;
    method: "GET";
    routeUrl: string;
    pathParamNames: readonly string[];
    input: z.ZodType<Record<string, unknown>>;
  }
>;

const NAME = /^[a-z][a-z0-9_]{2,63}$/;
/** The most rows one AI call may ask a list for (VAY-2510, decision 206). */
export const MAX_LIST_ROWS = 50;
/** Query parameters that size a list page. */
const PAGE_SIZE_PARAMS = new Set(["limit", "pageSize", "perPage"]);
const PROPERTY_PARAMS = new Set(["propertyId", "hotelId"]);
const UUID_IN_TEXT = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

export class ActionDefinitionError extends Error {
  constructor(action: string, problem: string) {
    super(`AI action ${action}: ${problem}`);
    this.name = "ActionDefinitionError";
  }
}

/** Builds an action from its route and checks every rule a definition alone can break. */
export function defineRouteAction<Output extends z.ZodType>(
  definition: RouteActionDefinition<Output>,
): RouteAction<Output> {
  const { key, fail, description } = checkActionBasics(definition);
  if (definition.internal) {
    if (definition.surfaces.length > 0) fail("an internal read is offered on no surface");
  } else if (definition.surfaces.length === 0) fail("needs a surface");

  const [method, routeUrl] = splitRouteKey(definition.route);
  if (method !== "GET") fail("only GET routes can become read actions");

  const { pathParamNames, shape } = pathParamsShape(routeUrl, definition.pathParams, fail);
  for (const [name, schema] of Object.entries(definition.query ?? {})) {
    if (name in shape) fail(`query ${name} clashes with a path parameter`);
    const tooMany = MAX_LIST_ROWS + 1;
    if (
      PAGE_SIZE_PARAMS.has(name) &&
      (schema.safeParse(tooMany).success || schema.safeParse(String(tooMany)).success)
    ) {
      fail(`query ${name} must stop at ${MAX_LIST_ROWS} rows`);
    }
    shape[name] = schema;
  }

  assertAllowList(definition.output, key);
  const guestFields = definition.guestData?.fields ?? {};
  assertGuestDataFields(definition.output, key, guestFields);
  // An internal read feeds combined actions on MCP, so it keeps the same safe slice.
  if (definition.surfaces.includes("mcp") || definition.internal) {
    assertMcpSafeSlice(definition.output, key, definition.mcpReviewedFields ?? {}, guestFields);
  }

  const check = definition.check;
  const input = z.strictObject(shape).superRefine((value, ctx) => {
    const problem = check?.(value);
    if (problem) ctx.addIssue({ code: "custom", message: problem });
  });

  return Object.freeze({
    ...definition,
    description,
    key,
    method: "GET" as const,
    routeUrl,
    pathParamNames,
    input: input as unknown as z.ZodType<Record<string, unknown>>,
  });
}

/** The rules every action shares: name, version, description and reviewer (VAY-2507, VAY-2522). */
export function checkActionBasics(definition: {
  name: string;
  version: number;
  description: string;
  reviewedBy: string;
}): { key: string; fail: (problem: string) => never; description: string } {
  const key = `${definition.name}@${definition.version}`;
  const fail = (problem: string): never => {
    throw new ActionDefinitionError(key, problem);
  };
  if (!NAME.test(definition.name)) fail("name must be snake_case");
  if (!Number.isInteger(definition.version) || definition.version < 1) fail("bad version");
  const description = definition.description.trim();
  if (description.length < 20 || description.length > 1000) fail("description length");
  if (UUID_IN_TEXT.test(description)) fail("the description must not carry ids");
  if (!definition.reviewedBy.trim()) fail("needs a reviewer");
  return { key, fail, description };
}

/** The route's path parameters and their schemas; every one must have a schema. */
export function pathParamsShape(
  routeUrl: string,
  pathParams: QueryShape | undefined,
  fail: (problem: string) => never,
): { pathParamNames: string[]; shape: Record<string, z.ZodType> } {
  const pathParamNames = routeUrl
    .split("/")
    .filter((segment) => segment.startsWith(":"))
    .map((segment) => segment.slice(1));
  const shape: Record<string, z.ZodType> = {};
  for (const name of pathParamNames) {
    // Only the canonical property id has a known shape; every other parameter is declared
    // (review ids are the OTA's own ids, module and step ids are enums).
    const schema = pathParams?.[name] ?? (PROPERTY_PARAMS.has(name) ? z.uuid() : undefined);
    if (!schema) fail(`path parameter ${name} needs a schema`);
    shape[name] = schema!;
  }
  for (const name of Object.keys(pathParams ?? {})) {
    if (!pathParamNames.includes(name)) fail(`pathParams.${name} is not in the route`);
  }
  return { pathParamNames, shape };
}

export function splitRouteKey(route: string): [string, string] {
  const space = route.indexOf(" ");
  if (space < 1) throw new Error(`Not a route key: ${route}`);
  return [route.slice(0, space), route.slice(space + 1)];
}

type ZodDef = {
  type: string;
  shape?: Record<string, z.ZodType>;
  catchall?: z.ZodType;
  element?: z.ZodType;
  innerType?: z.ZodType;
  options?: readonly z.ZodType[];
};
const defOf = (schema: z.ZodType): ZodDef =>
  (schema as unknown as { _zod: { def: ZodDef } })._zod.def;

const LEAF_TYPES = new Set([
  "string",
  "number",
  "int",
  "boolean",
  "null",
  "enum",
  "literal",
  "date",
  "bigint",
]);
const WRAPPER_TYPES = new Set(["optional", "nullable", "default", "readonly", "nonoptional"]);

/**
 * An output schema is an allow-list only if every value in it is spelled out: objects that drop
 * unknown keys, arrays and unions of those, and plain leaves. Anything that lets a whole unknown
 * subtree through (unknown, any, record, map, loose objects, transforms) is refused.
 */
export function assertAllowList(schema: z.ZodType, action: string, path = "output"): void {
  const def = defOf(schema);
  if (LEAF_TYPES.has(def.type)) return;
  if (WRAPPER_TYPES.has(def.type)) return assertAllowList(def.innerType!, action, path);
  if (def.type === "array") return assertAllowList(def.element!, action, `${path}[]`);
  if (def.type === "union") {
    for (const option of def.options ?? []) assertAllowList(option, action, path);
    return;
  }
  if (def.type === "object") {
    if (def.catchall && defOf(def.catchall).type !== "never") {
      throw new ActionDefinitionError(action, `${path} keeps unknown keys`);
    }
    for (const [key, child] of Object.entries(def.shape ?? {})) {
      assertAllowList(child, action, `${path}.${key}`);
    }
    return;
  }
  throw new ActionDefinitionError(action, `${path} is a ${def.type}, not an allow-list`);
}

/** Every key path of an allow-list schema, e.g. "items[].roomNumber". */
export function allowListPaths(schema: z.ZodType, path = ""): string[] {
  const def = defOf(schema);
  if (WRAPPER_TYPES.has(def.type)) return allowListPaths(def.innerType!, path);
  if (def.type === "array") return allowListPaths(def.element!, `${path}[]`);
  if (def.type === "union") return (def.options ?? []).flatMap((o) => allowListPaths(o, path));
  if (def.type === "object") {
    return Object.entries(def.shape ?? {}).flatMap(([key, child]) => {
      const childPath = path ? `${path}.${key}` : key;
      return [childPath, ...allowListPaths(child, childPath)];
    });
  }
  return [];
}

/**
 * Outside AI apps get no guest names, contact details or money unless the owner turned that kind
 * on (VAY-2529; Flamur 2026-11-20). An MCP action may keep a field whose name says it is one only
 * inside a field tagged with that kind, or as a reviewed path. Sell prices are not money in this
 * sense (design note §3.2).
 */
const KEY_KINDS = {
  /** Identity documents: never on MCP, whatever the owner turned on. */
  never: /passport|document|birth|nationality|countryCode/i,
  /** Guest-written text (a name is wrapped as untrusted text too). */
  text: /specialRequest|request$|requests$|note|message|body|text|comment|review|author|sender|recipient|participant|assignee/i,
  contact: /email|phone|contact|address/i,
  /** Money (sell prices are not money here; per-booking amounts are). */
  money:
    /amount|balance|revenue|payment|payout|fee|commission|refund|adr$|invoice|folio|pricing|^totals?$|applied|rateSummary|nightlyRate|avgNightly|cancellationOutcome|charge|Minor$/i,
  /** Any name (guest, staff, reviewer). */
  name: /name$/i,
} as const;
const GUEST_KEY = /guest/i;

/** The opt-in kinds that may carry a key of each sort inside a tagged field (VAY-2529). */
const KINDS_FOR: Readonly<Record<keyof typeof KEY_KINDS, readonly GuestDataKind[]>> = {
  never: [],
  text: ["guest_text", "guest_names"],
  contact: ["contact_details"],
  money: ["finance"],
  name: ["guest_names"],
};

export function assertMcpSafeSlice(
  schema: z.ZodType,
  action: string,
  reviewed: Readonly<Record<string, string>> = {},
  guestFields: Readonly<Record<string, GuestDataKind>> = {},
): void {
  const paths = allowListPaths(schema);
  for (const path of Object.keys(reviewed)) {
    if (!paths.includes(path)) {
      throw new ActionDefinitionError(action, `mcpReviewedFields.${path} is not in the output`);
    }
  }
  // The kind of the tagged field a path is, or sits inside (VAY-2529).
  const kindOf = (path: string): GuestDataKind | undefined =>
    Object.entries(guestFields).find(
      ([field]) => path === field || path.startsWith(`${field}.`),
    )?.[1];
  for (const path of paths) {
    const key = path.split(".").pop()!.replace("[]", "");
    const sorts = (Object.keys(KEY_KINDS) as (keyof typeof KEY_KINDS)[]).filter((sort) =>
      KEY_KINDS[sort].test(key),
    );
    if (sorts.length === 0 && !GUEST_KEY.test(key)) continue;
    if (reviewed[path]) continue;
    const kind = kindOf(path);
    // Inside a tagged field, a key passes only if its kind may carry every sort the key names:
    // contact keys only as contact details, money only as finance, and so on.
    if (kind && sorts.every((sort) => KINDS_FOR[sort].includes(kind))) continue;
    throw new ActionDefinitionError(
      action,
      kind
        ? `MCP may not return ${path} as ${kind}`
        : `MCP may not return ${path} without the owner's opt-in`,
    );
  }
}

/** The schema of one allow-list field, e.g. "items[].guestName" (with its wrappers). */
function fieldSchema(schema: z.ZodType, path: string): z.ZodType | null {
  let current: z.ZodType | undefined = schema;
  for (const part of path.split(".")) {
    const array = part.endsWith("[]");
    const key = array ? part.slice(0, -2) : part;
    current = unwrapped(current!);
    const def = defOf(current);
    if (def.type !== "object") return null;
    current = def.shape?.[key];
    if (!current) return null;
    if (array) {
      const inner = defOf(unwrapped(current));
      if (inner.type !== "array") return null;
      current = inner.element;
    }
  }
  return current ?? null;
}

function unwrapped(schema: z.ZodType): z.ZodType {
  let current = schema;
  while (WRAPPER_TYPES.has(defOf(current).type)) current = defOf(current).innerType!;
  return current;
}

/** Guest-written kinds leave only as labelled untrusted text (VAY-2503). */
const WRAPPED_KINDS: ReadonlySet<GuestDataKind> = new Set(["guest_names", "guest_text"]);

/** VAY-2529: every tagged field is in the output, optional, and wrapped where it must be. */
export function assertGuestDataFields(
  schema: z.ZodType,
  action: string,
  fields: Readonly<Record<string, GuestDataKind>>,
): void {
  for (const [path, kind] of Object.entries(fields)) {
    const field = fieldSchema(schema, path);
    if (!field) throw new ActionDefinitionError(action, `guestData.${path} is not in the output`);
    // Dropped when its kind is off, so the output must still be whole without it.
    if (!field.safeParse(undefined).success) {
      throw new ActionDefinitionError(action, `guestData.${path} must be optional`);
    }
    if (WRAPPED_KINDS.has(kind) && unwrapped(field) !== untrustedTextSchema) {
      throw new ActionDefinitionError(action, `guestData.${path} must be untrusted text`);
    }
  }
}
