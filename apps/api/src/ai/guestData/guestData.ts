// What AI apps may also see besides bookings, rooms, prices and the calendar (VAY-2529, decision
// 257): four kinds of guest data the account owner turns on one by one, for every AI app in the
// account. All start off. A read action tags each output field that carries one of them; the
// runner drops every tagged field whose kind is not on for this call, after the allow-list.
import type { PermissionKey, RequestContext } from "@vayada/backend-auth";
import {
  hasActiveEntitlement,
  hasActiveLinkedResource,
  hasPermission,
} from "@vayada/backend-authorization";

export const GUEST_DATA_KINDS = [
  "finance",
  "guest_names",
  "guest_text",
  "contact_details",
] as const;
export type GuestDataKind = (typeof GUEST_DATA_KINDS)[number];

/** A kind that also needs the person's own right to see it in vayada (finance: see hasFinanceAccess). */
export const GUEST_DATA_PERMISSION: Readonly<Partial<Record<GuestDataKind, PermissionKey>>> = {
  finance: "pms.finance.read",
  contact_details: "pms.guest_contact.read",
};

/**
 * Never on together: a guest's message could ask an AI app to send guest emails or phone numbers
 * out. The owner's settings refuse it and the database checks it.
 */
export const EXCLUSIVE_GUEST_DATA: readonly [GuestDataKind, GuestDataKind] = [
  "guest_text",
  "contact_details",
];

export const isGuestDataKind = (value: unknown): value is GuestDataKind =>
  typeof value === "string" && (GUEST_DATA_KINDS as readonly string[]).includes(value);

/**
 * Finance access as the Financials module checks it (financeDashboard.ts), which the design note
 * asks the action layer to use for finance money: the finance right, a hotel account, the property
 * management and Financials modules for this property, and the account owning or running the
 * finances of it.
 */
export function hasFinanceAccess(context: RequestContext, propertyId: string | null): boolean {
  if (!propertyId || !hasPermission(context, "pms.finance.read")) return false;
  if (context.selectedOrganization.kind !== "hotel_group") return false;
  const resource = {
    product: "pms",
    resourceType: "pms_property",
    resourceId: propertyId,
  } as const;
  const allowedRelationships = ["owner", "finance_manager"] as const;
  return (
    ["property-management", "module:financials"].every((key) =>
      hasActiveEntitlement(context, { product: "pms", key, resource }),
    ) &&
    hasActiveLinkedResource(context, {
      ...resource,
      allowedRelationships: [...allowedRelationships],
    }) &&
    hasActiveLinkedResource(context, {
      product: "hotel_catalog",
      resourceType: "property",
      resourceId: propertyId,
      allowedRelationships: [...allowedRelationships],
    })
  );
}

/**
 * The kinds one call may return: those the owner turned on that the person may also see (finance
 * access for this property, or the contact right). Should both exclusive kinds ever arrive (a bug
 * elsewhere), neither is returned.
 */
export function guestDataForCall(
  accountKinds: readonly GuestDataKind[] | undefined,
  context: RequestContext,
  propertyId: string | null,
): ReadonlySet<GuestDataKind> {
  const kinds = new Set<GuestDataKind>();
  for (const kind of accountKinds ?? []) {
    if (!isGuestDataKind(kind)) continue;
    if (kind === "finance" ? !hasFinanceAccess(context, propertyId) : !mayHave(context, kind))
      continue;
    kinds.add(kind);
  }
  if (EXCLUSIVE_GUEST_DATA.every((kind) => kinds.has(kind)))
    for (const kind of EXCLUSIVE_GUEST_DATA) kinds.delete(kind);
  return kinds;
}

function mayHave(context: RequestContext, kind: GuestDataKind): boolean {
  const needs = GUEST_DATA_PERMISSION[kind];
  return !needs || hasPermission(context, needs);
}

/** "items[].guestName" → ["items", "[]", "guestName"]. */
function segmentsOf(path: string): string[] {
  return path
    .split(".")
    .flatMap((part) => (part.endsWith("[]") ? [part.slice(0, -2), "[]"] : part));
}

/**
 * Removes the field at `path` everywhere it occurs; returns whether a value other than null was
 * there. Mutates `value`, which the runner owns (a fresh parse result).
 */
function removeAt(value: unknown, segments: readonly string[]): boolean {
  if (segments.length === 0 || value === null || typeof value !== "object") return false;
  const [head, ...rest] = segments as [string, ...string[]];
  if (head === "[]") {
    if (!Array.isArray(value)) return false;
    let found = false;
    for (const item of value) found = removeAt(item, rest) || found;
    return found;
  }
  const record = value as Record<string, unknown>;
  if (!Object.hasOwn(record, head)) return false;
  if (rest.length > 0) return removeAt(record[head], rest);
  const present = record[head] !== null && record[head] !== undefined;
  delete record[head];
  return present;
}

/** Whether the field at `path` holds a value other than null anywhere. */
function presentAt(value: unknown, segments: readonly string[]): boolean {
  if (segments.length === 0) return value !== null && value !== undefined;
  if (value === null || typeof value !== "object") return false;
  const [head, ...rest] = segments as [string, ...string[]];
  if (head === "[]") return Array.isArray(value) && value.some((item) => presentAt(item, rest));
  const record = value as Record<string, unknown>;
  return Object.hasOwn(record, head) && presentAt(record[head], rest);
}

/**
 * Drops every tagged field whose kind is not allowed for this call (in place) and says which
 * kinds actually left: a call that returned any is a sensitive read.
 */
export function keepAllowedGuestData(
  data: unknown,
  fields: Readonly<Record<string, GuestDataKind>>,
  allowed: ReadonlySet<GuestDataKind>,
): ReadonlySet<GuestDataKind> {
  const returned = new Set<GuestDataKind>();
  for (const [path, kind] of Object.entries(fields)) {
    const segments = segmentsOf(path);
    if (!allowed.has(kind)) removeAt(data, segments);
    else if (presentAt(data, segments)) returned.add(kind);
  }
  return returned;
}
