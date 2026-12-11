"use client";

import { Fragment, useState, useRef, useEffect, useSyncExternalStore } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  BanknotesIcon,
  ChatBubbleLeftRightIcon,
  ChevronDownIcon,
  CheckIcon,
  StarIcon,
  UsersIcon,
} from "@heroicons/react/24/outline";
import { cn } from "@/lib/utils";
import { useTranslation } from "@/lib/i18n";
import { sharedHotelSetupApi } from "@/services/api/sharedHotelSetupClient";
import { getAuthCsrfToken } from "@/services/auth/sessionStore";
import { pmsNavigationModuleClient } from "@/services/api/pmsNavigationModuleClient";
import { guestsSectionOn } from "@/lib/guests/useGuestsSectionOn";
import {
  getStoredPmsPropertyId,
  resolveSelectedPmsPropertyId,
} from "@/services/api/pmsPropertyClient";
import { messagingService } from "@/services/messaging";
import { verifyFinancialsAccess } from "@/services/finance/financialReports";
import {
  createBrowserAuthHandoff,
  crossAppReauthenticationUrl,
  type BrowserAuthSurface,
} from "@vayada/product-onboarding";

type Product = "booking" | "pms";

const BOOKING_ADMIN_URL =
  process.env.NEXT_PUBLIC_BOOKING_ADMIN_URL || "https://admin.booking.vayada.com";

interface NavItem {
  labelKey?: string;
  label?: string;
  href: string;
  icon: React.ComponentType<{ className?: string }>;
  badge?: number;
  unavailable?: boolean;
  requiredAny: string[];
}

const CORE_NAV_ITEMS: Omit<NavItem, "badge">[] = [
  {
    labelKey: "layout.sidebar.dashboard",
    href: "/dashboard",
    icon: DashboardIcon,
    requiredAny: ["pms.dashboard.read"],
  },
  {
    labelKey: "layout.sidebar.calendar",
    href: "/calendar",
    icon: CalendarIcon,
    requiredAny: ["pms.calendar.read"],
  },
  {
    labelKey: "layout.sidebar.reservations",
    href: "/bookings",
    icon: ReservationsIcon,
    requiredAny: ["pms.reservation.read"],
  },
  // VAY-2420: the account's guest records.
  {
    labelKey: "layout.sidebar.guests",
    href: "/guests",
    icon: UsersIcon,
    requiredAny: ["pms.reservation.read"],
  },
  {
    labelKey: "layout.sidebar.inbox",
    href: "/inbox",
    icon: ChatBubbleLeftRightIcon,
    requiredAny: ["pms.inbox.read"],
  },
  {
    labelKey: "layout.sidebar.reviews",
    href: "/reviews",
    icon: StarIcon,
    // VAY-2575: reviews use the inbox keys, so front desk sees them.
    requiredAny: ["pms.inbox.read"],
  },
  {
    labelKey: "layout.sidebar.financials",
    href: "/financials",
    icon: BanknotesIcon,
    requiredAny: ["pms.finance.read"],
  },
  {
    labelKey: "layout.sidebar.roomsAndRates",
    href: "/rooms",
    icon: RoomsIcon,
    requiredAny: ["pms.room_status.read", "pms.rooms_rates.read"],
  },
  {
    labelKey: "layout.sidebar.channelManager",
    href: "/channel-manager",
    icon: ChannelsIcon,
    // VAY-2606: view only, for account admins and staff with the Channel manager permission.
    requiredAny: ["pms.channel_manager.read"],
  },
  {
    labelKey: "layout.sidebar.settings",
    href: "/settings",
    icon: SettingsIcon,
    requiredAny: ["pms.settings.read", "pms.settings.manage", "identity.staff.manage"],
  },
];

// Feature Hub switches decide whether these show (VAY-2078, VAY-2423).
const NAVIGATION_MODULE_BY_HREF: Record<string, string> = {
  "/guests": "guests",
  "/inbox": "inbox",
  "/reviews": "reviews",
};
const NAVIGATION_MODULE_CACHE_PREFIX = "pms-navigation-modules:";

/** Before the Feature Hub read (or this property's cached read): every switched item hidden, so
 * a hotel that switched Guests off never sees it flash in (VAY-2423). */
export const NAVIGATION_MODULES_BEFORE_READ: ReadonlySet<string> = new Set();

export function visiblePmsNavigation(
  permissions: readonly string[],
  financialsAvailable = false,
  // Active Feature Hub modules; null when they could not be read, so nothing is hidden by mistake.
  navigationModules: ReadonlySet<string> | null = null,
) {
  return CORE_NAV_ITEMS.filter((item) => {
    const moduleId = NAVIGATION_MODULE_BY_HREF[item.href];
    return (
      (item.href !== "/financials" || financialsAvailable) &&
      (!moduleId || !navigationModules || navigationModules.has(moduleId)) &&
      item.requiredAny.some((permission) => permissions.includes(permission))
    );
  });
}

const WIDE_SCREEN = "(min-width: 1024px)";

// VAY-2649: the sidebar's collapsed/expanded choice, kept across pages and reloads, as in Booking
// Admin (VAY-2593). The app layout mounts the sidebar afresh on every page, so it lives in storage.
export const COLLAPSED_STORAGE_KEY = "vayada.pms.sidebarCollapsed";

type ChoiceStorage = Pick<Storage, "getItem" | "setItem">;

function browserStorage(): ChoiceStorage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function storedCollapsed(storage = browserStorage()): boolean {
  try {
    return storage?.getItem(COLLAPSED_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

export function storeCollapsed(collapsed: boolean, storage = browserStorage()) {
  try {
    storage?.setItem(COLLAPSED_STORAGE_KEY, String(collapsed));
  } catch {
    // Storage off or full: the choice lasts until the next page.
  }
}

/**
 * Whether the sidebar shows as icons. Only on a laptop: below it the sidebar is the menu drawer,
 * which floats over the page and always opens in full (as in Booking Admin). The check-in steps
 * need the width, so there it starts as icons (VAY-2373) and the toggle opens it for that visit
 * only, leaving the kept choice alone.
 */
export function sidebarCollapsed({
  wideScreen,
  onCheckIn,
  openedOnCheckIn,
  collapsedByUser,
}: {
  wideScreen: boolean;
  onCheckIn: boolean;
  openedOnCheckIn: boolean;
  collapsedByUser: boolean;
}): boolean {
  if (!wideScreen) return false;
  return onCheckIn ? !openedOnCheckIn : collapsedByUser;
}

/** True on a laptop, where the sidebar sits beside the page rather than over it. */
function useWideScreen() {
  return useSyncExternalStore(
    (onChange) => {
      const query = window.matchMedia(WIDE_SCREEN);
      query.addEventListener("change", onChange);
      return () => query.removeEventListener("change", onChange);
    },
    () => window.matchMedia(WIDE_SCREEN).matches,
    () => false,
  );
}

export default function Sidebar({
  onNavigate,
  permissions,
}: {
  onNavigate?: () => void;
  permissions: readonly string[];
}) {
  const pathname = usePathname();
  // The layout renders the sidebar only in the browser (after the session check), so the stored
  // choice is read on the first render.
  const [collapsedByUser, setCollapsedByUser] = useState(() => storedCollapsed());
  const onCheckIn = pathname.startsWith("/check-in/");
  const [openedOnCheckIn, setOpenedOnCheckIn] = useState(false);
  const collapsed = sidebarCollapsed({
    wideScreen: useWideScreen(),
    onCheckIn,
    openedOnCheckIn,
    collapsedByUser,
  });
  const [showSwitcher, setShowSwitcher] = useState(false);
  const [switchError, setSwitchError] = useState<string | null>(null);
  const [enabledProducts, setEnabledProducts] = useState<Set<Product>>(
    () => new Set<Product>(["pms"]),
  );
  const [inboxUnread, setInboxUnread] = useState(0);
  const [financialsAvailable, setFinancialsAvailable] = useState(false);
  // Inbox, Reviews and Guests are hidden until read (or cached); a failed read shows every item
  // rather than hiding the Inbox.
  const [navigationModules, setNavigationModules] = useState<ReadonlySet<string> | null>(
    NAVIGATION_MODULES_BEFORE_READ,
  );
  const { t } = useTranslation();
  const switcherRef = useRef<HTMLDivElement>(null);

  const switchApp = async (
    baseUrl: string,
    targetSurface: BrowserAuthSurface,
    targetPath: string,
  ) => {
    setSwitchError(null);
    setShowSwitcher(false);
    const csrfToken = getAuthCsrfToken();
    if (csrfToken) {
      try {
        window.location.href = await createBrowserAuthHandoff({
          csrfToken,
          sourceSurface: "pms-web",
          targetPath,
          targetSurface,
        });
        return;
      } catch {
        // Require target-app authentication when the one-time exchange is unavailable.
      }
    }
    try {
      window.location.href = crossAppReauthenticationUrl(baseUrl, targetPath);
    } catch {
      setSwitchError(t("layout.sidebar.switchError"));
    }
  };

  // The toggle shows on a laptop only.
  const toggleCollapsed = () => {
    setShowSwitcher(false);
    if (onCheckIn) {
      setOpenedOnCheckIn(collapsed);
      return;
    }
    setCollapsedByUser(!collapsed);
    storeCollapsed(!collapsed);
  };
  const toggleLabel = collapsed
    ? t("layout.sidebar.expandSidebar")
    : t("layout.sidebar.collapseSidebar");

  useEffect(() => {
    function handleClick(e: MouseEvent) {
      if (switcherRef.current && !switcherRef.current.contains(e.target as Node)) {
        setShowSwitcher(false);
      }
    }
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, []);

  useEffect(() => {
    if (!permissions.includes("pms.finance.read")) {
      setFinancialsAvailable(false);
      return;
    }
    let controller: AbortController | undefined;
    const refresh = () => {
      controller?.abort();
      controller = new AbortController();
      const signal = controller.signal;
      setFinancialsAvailable(false);
      void resolveSelectedPmsPropertyId("checking Financials access")
        .then((propertyId) => verifyFinancialsAccess(propertyId, signal))
        .then(() => {
          if (!signal.aborted) setFinancialsAvailable(true);
        })
        .catch(() => {
          if (!signal.aborted) setFinancialsAvailable(false);
        });
    };
    refresh();
    window.addEventListener("vayada-feature-modules-changed", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      controller?.abort();
      window.removeEventListener("vayada-feature-modules-changed", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, [pathname, permissions]);

  useEffect(() => {
    let sequence = 0;
    const storedPropertyId = getStoredPmsPropertyId();
    try {
      const cached = storedPropertyId
        ? JSON.parse(
            localStorage.getItem(NAVIGATION_MODULE_CACHE_PREFIX + storedPropertyId) ?? "null",
          )
        : null;
      if (Array.isArray(cached)) setNavigationModules(new Set(cached.map(String)));
    } catch {
      // The cache only avoids a flash of hidden items; the read below is authoritative.
    }
    const refresh = () => {
      const current = ++sequence;
      void pmsNavigationModuleClient
        .list()
        .then((response) => {
          if (current !== sequence) return;
          // An API that doesn't switch Guests yet leaves it on (VAY-2423).
          const active = new Set(response.activeModules);
          if (guestsSectionOn(response)) active.add("guests");
          setNavigationModules(active);
          try {
            localStorage.setItem(
              NAVIGATION_MODULE_CACHE_PREFIX + response.hotelId,
              JSON.stringify(Array.from(active)),
            );
          } catch {
            // Storage may be unavailable; the sidebar still follows the server read.
          }
        })
        .catch(() => {
          if (current === sequence) setNavigationModules(null);
        });
    };
    refresh();
    // The Feature Hub announces every switch, so the sidebar follows without a reload.
    window.addEventListener("vayada-feature-modules-changed", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      sequence += 1;
      window.removeEventListener("vayada-feature-modules-changed", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, []);

  const visibleItems = visiblePmsNavigation(permissions, financialsAvailable, navigationModules);
  const inboxShown = visibleItems.some((item) => item.href === "/inbox");

  useEffect(() => {
    if (!inboxShown) {
      setInboxUnread(0);
      return;
    }
    let cancelled = false;
    const loadUnread = async () => {
      try {
        const propertyId = await resolveSelectedPmsPropertyId("loading the Inbox unread count");
        const count = await messagingService.unreadCount(propertyId);
        if (!cancelled) setInboxUnread(count.threadCount);
      } catch {
        if (!cancelled) setInboxUnread(0);
      }
    };
    void loadUnread();
    const interval = window.setInterval(() => {
      if (document.visibilityState === "visible") void loadUnread();
    }, 30_000);
    window.addEventListener("pms-inbox-unread-changed", loadUnread);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
      window.removeEventListener("pms-inbox-unread-changed", loadUnread);
    };
  }, [pathname, inboxShown]);

  useEffect(() => {
    let cancelled = false;
    void sharedHotelSetupApi
      .getStatus({ entryProduct: "pms" })
      .then((status) => {
        if (!cancelled) {
          setEnabledProducts(
            new Set<Product>([
              "pms",
              ...status.organization.tracks.flatMap((track) =>
                track.components
                  .filter((component) => component.access === "active")
                  .map((component) => component.product)
                  // VAY-2260: the Marketplace is gone; only the two hotel products switch.
                  .filter(
                    (product): product is Product => product === "booking" || product === "pms",
                  ),
              ),
            ]),
          );
        }
      })
      .catch(() => {
        // Keep the current product available when account status cannot be loaded.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const navItems: NavItem[] = visibleItems.map((item) =>
    item.href === "/inbox" && inboxUnread > 0 ? { ...item, badge: inboxUnread } : item,
  );

  return (
    // VAY-2649: as in Booking Admin (VAY-2593): 240px wide so "Property Manager" stays on one line
    // beside the sidebar toggle, 64px collapsed.
    <aside
      className={cn(
        "h-full overflow-hidden bg-white border-r border-gray-200 flex flex-col shrink-0 transition-all duration-200",
        collapsed ? "w-16" : "w-60",
      )}
    >
      {/* App Switcher and the sidebar toggle */}
      <div className="relative border-b border-gray-200 shrink-0" ref={switcherRef}>
        <div className={cn("h-12 flex items-center pr-2", collapsed && "justify-center pr-0")}>
          {!collapsed && (
            <button
              onClick={() => setShowSwitcher(!showSwitcher)}
              className="h-full min-w-0 flex-1 px-3 flex items-center gap-2.5 hover:bg-gray-50 transition-colors"
            >
              <div className="w-7 h-7 bg-emerald-600 rounded-md flex items-center justify-center shrink-0">
                <svg
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="white"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M3 7v11a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V7" />
                  <path d="M6 7V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v2" />
                  <path d="M3 7h18" />
                  <path d="M8 11h8" />
                </svg>
              </div>
              <div className="min-w-0 text-left flex-1">
                <p className="text-xs font-semibold text-gray-900 leading-tight">
                  {t("layout.sidebar.propertyManager")}
                </p>
                <p className="text-[10px] text-gray-500 leading-tight truncate">
                  {t("layout.sidebar.propertyManagerDescription")}
                </p>
              </div>
              <ChevronDownIcon
                className={cn(
                  "w-3.5 h-3.5 text-gray-400 shrink-0 transition-transform",
                  showSwitcher && "rotate-180",
                )}
              />
            </button>
          )}
          <button
            type="button"
            onClick={toggleCollapsed}
            aria-label={toggleLabel}
            title={toggleLabel}
            className="shrink-0 w-8 h-8 hidden lg:flex items-center justify-center rounded-md border border-gray-200 text-gray-500 hover:text-gray-900 hover:bg-gray-50 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500"
          >
            <SidebarToggleIcon collapsed={collapsed} className="w-[18px] h-[18px]" />
          </button>
        </div>

        {switchError && (
          <p className="px-3 py-2 text-xs text-red-600" role="alert">
            {switchError}
          </p>
        )}

        {showSwitcher && !collapsed && (
          <div className="absolute top-full left-2 right-2 mt-1 bg-white border border-gray-200 rounded-lg shadow-lg z-50 py-1.5">
            <p className="px-3 py-1.5 text-[10px] font-semibold text-gray-400 uppercase tracking-wider flex items-center gap-1.5">
              <svg
                className="w-3 h-3"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <rect x="3" y="3" width="7" height="7" />
                <rect x="14" y="3" width="7" height="7" />
                <rect x="3" y="14" width="7" height="7" />
                <rect x="14" y="14" width="7" height="7" />
              </svg>
              {t("layout.sidebar.switchApp")}
            </p>
            {enabledProducts.has("booking") && (
              <a
                href="#"
                onClick={(e) => {
                  e.preventDefault();
                  void switchApp(BOOKING_ADMIN_URL, "booking-admin", "/dashboard");
                }}
                className="flex items-center gap-2.5 px-3 py-2 hover:bg-gray-50 transition-colors"
              >
                <div className="w-7 h-7 bg-primary-500 rounded-md flex items-center justify-center shrink-0">
                  <svg
                    width="12"
                    height="12"
                    viewBox="0 0 18 18"
                    fill="none"
                    xmlns="http://www.w3.org/2000/svg"
                  >
                    <rect
                      x="2"
                      y="3"
                      width="14"
                      height="12"
                      rx="2"
                      stroke="white"
                      strokeWidth="1.5"
                    />
                    <path d="M2 7H16" stroke="white" strokeWidth="1.5" />
                    <path d="M6 3V1" stroke="white" strokeWidth="1.5" strokeLinecap="round" />
                    <path d="M12 3V1" stroke="white" strokeWidth="1.5" strokeLinecap="round" />
                  </svg>
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-medium text-gray-900 leading-tight">
                    {t("layout.sidebar.bookingEngine")}
                  </p>
                  <p className="text-[10px] text-gray-500 leading-tight">
                    {t("layout.sidebar.bookingEngineDescription")}
                  </p>
                </div>
              </a>
            )}
            <button
              onClick={() => setShowSwitcher(false)}
              className="flex items-center gap-2.5 px-3 py-2 hover:bg-gray-50 transition-colors w-full"
            >
              <div className="w-7 h-7 bg-emerald-600 rounded-md flex items-center justify-center shrink-0">
                <svg
                  width="12"
                  height="12"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="white"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M3 7v11a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V7" />
                  <path d="M6 7V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v2" />
                  <path d="M3 7h18" />
                  <path d="M8 11h8" />
                </svg>
              </div>
              <div className="min-w-0 flex-1 text-left">
                <p className="text-xs font-medium text-gray-900 leading-tight">
                  {t("layout.sidebar.propertyManager")}
                </p>
                <p className="text-[10px] text-gray-500 leading-tight">
                  {t("layout.sidebar.propertyManagerDescription")}
                </p>
              </div>
              <CheckIcon className="w-4 h-4 text-primary-500 shrink-0" />
            </button>
          </div>
        )}
      </div>

      {/* Navigation */}
      <nav className="flex-1 px-2 py-3 space-y-0.5 overflow-y-auto">
        {navItems.map((item) => {
          const isActive = pathname.startsWith(item.href);
          const label = item.labelKey ? t(item.labelKey) : item.label || "";
          return (
            <Fragment key={item.href}>
              {item.unavailable ? (
                <div
                  aria-disabled="true"
                  className={cn(
                    "relative flex cursor-not-allowed items-center gap-2.5 rounded-md px-2.5 py-2 text-[13px] text-gray-400",
                    collapsed && "justify-center px-0",
                  )}
                  title={t("layout.sidebar.unavailableNamed", { label })}
                >
                  <item.icon className="h-[18px] w-[18px] shrink-0 text-gray-300" />
                  {!collapsed && (
                    <>
                      <span className="flex-1">{label}</span>
                      <span className="rounded bg-gray-100 px-1.5 py-0.5 text-[10px] font-medium text-gray-500">
                        {t("layout.sidebar.soon")}
                      </span>
                    </>
                  )}
                </div>
              ) : (
                <Link
                  href={item.href}
                  onClick={() => onNavigate?.()}
                  className={cn(
                    "relative flex items-center gap-2.5 px-2.5 py-2 rounded-md text-[13px] transition-colors",
                    isActive
                      ? "text-gray-900 font-semibold bg-gray-50"
                      : "text-gray-600 hover:text-gray-900 hover:bg-gray-50",
                    collapsed && "justify-center px-0",
                  )}
                  title={collapsed ? label : undefined}
                >
                  <item.icon
                    className={cn(
                      "w-[18px] h-[18px] shrink-0",
                      isActive ? "text-gray-900" : "text-gray-400",
                    )}
                  />
                  {!collapsed && (
                    <>
                      <span className="flex-1">{label}</span>
                      {item.badge != null && (
                        <span className="inline-flex items-center justify-center min-w-[20px] h-5 px-1.5 text-[10px] font-bold bg-emerald-600 text-white rounded-full shrink-0">
                          {item.badge > 99 ? "99+" : item.badge}
                        </span>
                      )}
                    </>
                  )}
                  {collapsed && item.badge != null && (
                    <span className="absolute top-0.5 right-0.5 w-2 h-2 bg-emerald-600 rounded-full" />
                  )}
                </Link>
              )}
            </Fragment>
          );
        })}
      </nav>
    </aside>
  );
}

/* ── Icon components ── */

/** A side panel with a chevron: left to collapse, right to expand (VAY-2593, Booking Admin). */
function SidebarToggleIcon({ collapsed, className }: { collapsed: boolean; className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M9 4v16" />
      <path d={collapsed ? "M13.5 10l2 2-2 2" : "M15.5 10l-2 2 2 2"} />
    </svg>
  );
}

function DashboardIcon({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <rect x="3" y="3" width="7" height="7" rx="1" />
      <rect x="14" y="3" width="7" height="7" rx="1" />
      <rect x="3" y="14" width="7" height="7" rx="1" />
      <rect x="14" y="14" width="7" height="7" rx="1" />
    </svg>
  );
}

function CalendarIcon({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <rect x="3" y="4" width="18" height="18" rx="2" />
      <path d="M16 2v4" />
      <path d="M8 2v4" />
      <path d="M3 10h18" />
      <path d="M8 14h.01" />
      <path d="M12 14h.01" />
      <path d="M16 14h.01" />
      <path d="M8 18h.01" />
      <path d="M12 18h.01" />
    </svg>
  );
}

function ReservationsIcon({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2" />
      <rect x="9" y="3" width="6" height="4" rx="1" />
      <path d="M9 12h6" />
      <path d="M9 16h6" />
    </svg>
  );
}

function RoomsIcon({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M3 7v11a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V7" />
      <path d="M6 7V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v2" />
      <path d="M3 7h18" />
      <path d="M8 11h8" />
    </svg>
  );
}

function ChannelsIcon({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <circle cx="12" cy="12" r="10" />
      <path d="M2 12h20" />
      <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
    </svg>
  );
}

function SettingsIcon({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" />
    </svg>
  );
}
