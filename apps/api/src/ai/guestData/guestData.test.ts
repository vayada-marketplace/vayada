// VAY-2529: which guest data one AI call may return, and how the rest is dropped.
import { describe, expect, it } from "vitest";

import type { PermissionKey, RequestContext } from "@vayada/backend-auth";

import {
  guestDataForCall,
  hasFinanceAccess,
  keepAllowedGuestData,
  type GuestDataKind,
} from "./guestData.js";

const P1 = "cccccccc-0000-4000-8000-000000000001";
const P2 = "cccccccc-0000-4000-8000-000000000002";

/** A hotel account that owns P1, with the Financials module on it. */
function contextWith(
  permissions: PermissionKey[],
  change: (context: RequestContext) => void = () => {},
): RequestContext {
  const context = {
    selectedOrganization: { organizationId: "org", kind: "hotel_group", status: "active" },
    membership: {
      membershipId: "m",
      status: "active",
      roleKey: "hotel_owner",
      workosRoleSlugs: [],
      permissions,
    },
    linkedResources: [
      {
        product: "hotel_catalog",
        resourceType: "property",
        resourceId: P1,
        relationship: "owner",
        status: "active",
      },
      {
        product: "pms",
        resourceType: "pms_property",
        resourceId: P1,
        relationship: "owner",
        status: "active",
      },
    ],
    entitlements: [
      { product: "pms", key: "property-management", status: "active" },
      { product: "pms", key: "module:financials", status: "active" },
    ],
  } as unknown as RequestContext;
  change(context);
  return context;
}

describe("guestDataForCall", () => {
  it("keeps the kinds the owner turned on that the person may also see", () => {
    const all: GuestDataKind[] = ["finance", "guest_names", "guest_text"];
    expect([...guestDataForCall(all, contextWith(["pms.finance.read"]), P1)].sort()).toEqual(
      all.sort(),
    );
    // Finance also needs finance access; contacts the person's contact right.
    expect([...guestDataForCall(all, contextWith([]), P1)]).toEqual(["guest_names", "guest_text"]);
    expect([...guestDataForCall(["contact_details"], contextWith([]), P1)]).toEqual([]);
    expect([
      ...guestDataForCall(["contact_details"], contextWith(["pms.guest_contact.read"]), P1),
    ]).toEqual(["contact_details"]);
  });

  it("returns nothing without settings, and neither of guest text and contacts if both came", () => {
    expect([...guestDataForCall(undefined, contextWith(["pms.finance.read"]), P1)]).toEqual([]);
    expect([
      ...guestDataForCall(
        ["guest_names", "guest_text", "contact_details", "nonsense" as GuestDataKind],
        contextWith(["pms.guest_contact.read"]),
        P1,
      ),
    ]).toEqual(["guest_names"]);
  });
});

describe("hasFinanceAccess (the Financials module check)", () => {
  it("needs the right, the property, both modules and an owner or finance-manager link", () => {
    expect(hasFinanceAccess(contextWith(["pms.finance.read"]), P1)).toBe(true);
    expect(hasFinanceAccess(contextWith([]), P1)).toBe(false);
    // No property (a call without one in scope), or a property the account doesn't have.
    expect(hasFinanceAccess(contextWith(["pms.finance.read"]), null)).toBe(false);
    expect(hasFinanceAccess(contextWith(["pms.finance.read"]), P2)).toBe(false);
    // The Financials module off, or suspended for this property.
    const noModule = contextWith(["pms.finance.read"], (c) => {
      c.entitlements = c.entitlements.filter((e) => e.key !== "module:financials");
    });
    expect(hasFinanceAccess(noModule, P1)).toBe(false);
    const suspended = contextWith(["pms.finance.read"], (c) => {
      c.entitlements.push({
        product: "pms",
        key: "module:financials",
        status: "suspended",
        resource: { product: "pms", resourceType: "pms_property", resourceId: P1 },
      });
    });
    expect(hasFinanceAccess(suspended, P1)).toBe(false);
    // An account that only operates the property (not owner or finance manager).
    const operator = contextWith(["pms.finance.read"], (c) => {
      c.linkedResources = c.linkedResources.map((r) => ({ ...r, relationship: "operator" }));
    });
    expect(hasFinanceAccess(operator, P1)).toBe(false);
    // A member limited to other properties.
    const limited = contextWith(["pms.finance.read"], (c) => {
      c.membership.propertyAccess = {
        mode: "assigned",
        roleKey: "hotel_manager",
        accessOrigin: "agency",
        assignedPropertyIds: [P2],
      };
    });
    expect(hasFinanceAccess(limited, P1)).toBe(false);
    expect([...guestDataForCall(["finance"], operator, P1)]).toEqual([]);
  });
});

describe("keepAllowedGuestData", () => {
  const fields: Record<string, GuestDataKind> = {
    "items[].guestName": "guest_names",
    "items[].finance": "finance",
    "meta.total": "finance",
  };
  const answer = () => ({
    items: [
      { id: "a", guestName: { text: "Test Guest" }, finance: null },
      { id: "b", guestName: null, finance: { total: "1.00" } },
    ],
    meta: { total: "2.00", count: 2 },
  });

  it("drops every field of a kind that is off, wherever it is", () => {
    const data = answer();
    expect([...keepAllowedGuestData(data, fields, new Set())]).toEqual([]);
    expect(data).toEqual({ items: [{ id: "a" }, { id: "b" }], meta: { count: 2 } });
  });

  it("keeps the allowed kinds and says which actually left", () => {
    const data = answer();
    expect([...keepAllowedGuestData(data, fields, new Set(["guest_names"]))]).toEqual([
      "guest_names",
    ]);
    expect(data.items).toEqual([
      { id: "a", guestName: { text: "Test Guest" } },
      { id: "b", guestName: null },
    ]);
    // Allowed but empty everywhere: nothing sensitive left.
    const empty = { items: [{ id: "c", guestName: null }] };
    expect([...keepAllowedGuestData(empty, fields, new Set(["guest_names"]))]).toEqual([]);
  });
});
