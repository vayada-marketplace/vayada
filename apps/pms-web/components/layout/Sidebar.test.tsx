import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ usePathname: () => "/dashboard" }));

import {
  COLLAPSED_STORAGE_KEY,
  NAVIGATION_MODULES_BEFORE_READ,
  sidebarCollapsed,
  storeCollapsed,
  storedCollapsed,
  visiblePmsNavigation,
} from "./Sidebar";

it("hides navigation sections without a live read permission", () => {
  expect(
    visiblePmsNavigation([
      "pms.calendar.read",
      "pms.room_status.read",
      "identity.staff.manage",
    ]).map((item) => item.href),
  ).toEqual(["/calendar", "/rooms", "/settings"]);
});

it("matches Reviews visibility to its server read policy (the inbox key since VAY-2575)", () => {
  expect(visiblePmsNavigation(["pms.inbox.read"]).map((item) => item.href)).toContain("/reviews");
  for (const permission of ["pms.operations.read", "pms.reservation.read"] as const) {
    expect(visiblePmsNavigation([permission]).map((item) => item.href)).not.toContain("/reviews");
  }
});

it("shows Financials only after the property access check succeeds", () => {
  expect(visiblePmsNavigation(["pms.finance.read"]).map((item) => item.href)).not.toContain(
    "/financials",
  );
  expect(visiblePmsNavigation(["pms.finance.read"], true).map((item) => item.href)).toContain(
    "/financials",
  );
  expect(visiblePmsNavigation([], true).map((item) => item.href)).not.toContain("/financials");
});

it("shows Guests, Inbox and Reviews only while their Feature Hub switch is on", () => {
  const permissions = ["pms.inbox.read", "pms.operations.read", "pms.reservation.read"];
  const hrefs = (modules: ReadonlySet<string> | null) =>
    visiblePmsNavigation(permissions, false, modules).map((item) => item.href);

  expect(hrefs(new Set())).toEqual(["/bookings"]);
  expect(hrefs(new Set(["guests"]))).toEqual(["/bookings", "/guests"]);
  expect(hrefs(new Set(["inbox"]))).toEqual(["/bookings", "/inbox"]);
  expect(hrefs(new Set(["guests", "inbox", "reviews"]))).toEqual([
    "/bookings",
    "/guests",
    "/inbox",
    "/reviews",
  ]);
  // A failed switch read must not hide a module the property may already use.
  expect(hrefs(null)).toEqual(["/bookings", "/guests", "/inbox", "/reviews"]);
  // Before the read nothing switched shows, so a Guests switched off never flashes in (VAY-2423).
  expect(hrefs(NAVIGATION_MODULES_BEFORE_READ)).toEqual(["/bookings"]);
});

it("keeps permissions authoritative over an active switch", () => {
  expect(
    visiblePmsNavigation(
      ["pms.reservation.read"],
      false,
      new Set(["guests", "inbox", "reviews"]),
    ).map((item) => item.href),
  ).toEqual(["/bookings", "/guests"]);
});

// VAY-2649: the toggle beside "Property Manager", as in Booking Admin (VAY-2593).
describe("sidebar collapse", () => {
  const laptop = {
    wideScreen: true,
    onCheckIn: false,
    openedOnCheckIn: false,
    collapsedByUser: false,
  };

  it("follows the kept choice on a laptop", () => {
    expect(sidebarCollapsed(laptop)).toBe(false);
    expect(sidebarCollapsed({ ...laptop, collapsedByUser: true })).toBe(true);
  });

  it("always opens the phone drawer in full", () => {
    for (const onCheckIn of [false, true]) {
      expect(
        sidebarCollapsed({ ...laptop, wideScreen: false, onCheckIn, collapsedByUser: true }),
      ).toBe(false);
    }
  });

  it("starts as icons on the check-in and opens there for that visit only (VAY-2373)", () => {
    expect(sidebarCollapsed({ ...laptop, onCheckIn: true })).toBe(true);
    expect(sidebarCollapsed({ ...laptop, onCheckIn: true, openedOnCheckIn: true })).toBe(false);
    // An open choice elsewhere doesn't open the check-in, and a collapsed one doesn't close it.
    expect(sidebarCollapsed({ ...laptop, onCheckIn: true, collapsedByUser: true })).toBe(true);
    expect(
      sidebarCollapsed({
        ...laptop,
        onCheckIn: true,
        openedOnCheckIn: true,
        collapsedByUser: true,
      }),
    ).toBe(false);
  });

  it("keeps the choice in storage, and works without it", () => {
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => void values.set(key, value),
    };
    expect(storedCollapsed(storage)).toBe(false);
    storeCollapsed(true, storage);
    expect(values.get(COLLAPSED_STORAGE_KEY)).toBe("true");
    expect(storedCollapsed(storage)).toBe(true);
    storeCollapsed(false, storage);
    expect(storedCollapsed(storage)).toBe(false);

    // Storage switched off (private mode, blocked cookies) or full: open, and no error.
    const blocked = {
      getItem: () => {
        throw new Error("SecurityError");
      },
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
    };
    expect(storedCollapsed(blocked)).toBe(false);
    expect(() => storeCollapsed(true, blocked)).not.toThrow();
    expect(storedCollapsed(null)).toBe(false);
    // No window at all (this test runs in Node).
    expect(storedCollapsed()).toBe(false);
    expect(() => storeCollapsed(true)).not.toThrow();
  });
});
