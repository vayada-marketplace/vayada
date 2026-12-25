"use client";

import { useState, useEffect, useMemo } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import {
  assignedRoomName,
  bookingsService,
  Booking,
  BookingAdditionalGuest,
  BookingNote,
  GuestRegistration,
} from "@/services/bookings";
import { calendarService, CalendarInventoryDay } from "@/services/calendar";
import { CheckinSettings, pmsSettingsService, settingsService } from "@/services/settings";
import { DEFAULT_CHECKIN_SETTINGS, withGuestDataFields } from "@/lib/settings/checkinSettings";
import { guestDataSettingsService } from "@/services/guests";
import { ArrivalPopup } from "@/components/dashboard/ArrivalPopup";
import { ChannelProblemsCard } from "@/components/dashboard/ChannelProblemsCard";
import { PageHeader } from "@/components/layout/PageHeader";
import { bookingArrivalTime } from "@/lib/checkin/labels";
import { formatCurrency } from "@/lib/formatCurrency";
import { expectedGuestCount, registeredGuestCount } from "@/lib/guestRegistration";
import {
  addPropertyDays,
  canSeeDashboardFinance,
  formatPropertyDate,
  getArrivalsToday,
  getDashboardBookings,
  getDashboardOccupancy,
  getDeparturesToday,
  getMonthToDateRevenue,
  getPropertyToday,
  getRemainingArrivals,
  getRemainingDepartures,
  isCheckedOutDeparture,
  isDashboardBookingPaid,
  isNotCheckedInDeparture,
} from "@/lib/dashboardBookings";
import { useTranslation } from "@/lib/i18n";
import {
  useCanReadPropertyProfile,
  useHasPmsPermission,
  usePmsAccess,
} from "@/lib/settings/PmsAccessContext";
import { useGuestStayTimes } from "@/lib/settings/useGuestStayTimes";
import { pmsSetupExitPropertyId } from "@vayada/product-onboarding";
import {
  PmsDashboardSetupBanner,
  PmsDashboardSetupCard,
  usePmsSetupChecklist,
} from "@/components/dashboard/PmsDashboardSetup";

const AVATAR_COLORS = [
  "bg-blue-500",
  "bg-emerald-500",
  "bg-violet-500",
  "bg-orange-500",
  "bg-pink-500",
  "bg-teal-500",
  "bg-rose-500",
  "bg-amber-500",
];

function getAvatarColor(name: string) {
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = name.charCodeAt(i) + ((hash << 5) - hash);
  }
  return AVATAR_COLORS[Math.abs(hash) % AVATAR_COLORS.length];
}

function getInitials(first: string, last: string) {
  return `${first[0] || ""}${last[0] || ""}`.toUpperCase();
}

function guestName(b: Booking) {
  return `${b.guestFirstName} ${b.guestLastName}`.trim();
}

function roomLabel(b: Booking) {
  const assigned = b.assignedRooms?.length
    ? b.assignedRooms
        .map((r) =>
          r.roomNumber ? `${assignedRoomName(b, r)} ${r.roomNumber}` : assignedRoomName(b, r),
        )
        .join(", ")
    : b.roomNumber
      ? `${b.roomName} ${b.roomNumber}`
      : b.roomName;
  return assigned || "Unassigned";
}

const FORECAST_WINDOW_DAYS = 14;
const FORECAST_MAX_WEEK_OFFSET = 24;
type InventoryLoadStatus = "loading" | "ready" | "error";

export default function DashboardPage() {
  const { locale, t } = useTranslation();
  const showFinance = canSeeDashboardFinance(usePmsAccess().permissions);
  // VAY-2661: the hotel's time zone comes from its profile; without the keys "today" is this browser's, as
  // after a failed read, and nothing is asked.
  const canReadProfile = useCanReadPropertyProfile();
  // The check-out time guests see on the booking page; none when this member can't read it (VAY-2455).
  const checkOutTime = useGuestStayTimes()?.checkOutTime ?? null;
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [forecastInventoryDays, setForecastInventoryDays] = useState<CalendarInventoryDay[]>([]);
  const [tonightInventoryDays, setTonightInventoryDays] = useState<CalendarInventoryDay[]>([]);
  const [forecastInventoryStatus, setForecastInventoryStatus] =
    useState<InventoryLoadStatus>("loading");
  const [tonightInventoryStatus, setTonightInventoryStatus] =
    useState<InventoryLoadStatus>("loading");
  const [tonightInventoryDate, setTonightInventoryDate] = useState<string | null>(null);
  const [now, setNow] = useState(() => new Date());
  // Null when neither payment settings nor a booking names one; finance figures then show no amount.
  const [hotelCurrency, setHotelCurrency] = useState<string | null>(null);
  const [hotelTimezone, setHotelTimezone] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [inventoryRefresh, setInventoryRefresh] = useState(0);
  const [incompleteSetupPropertyId, setIncompleteSetupPropertyId] = useState<string | null>(null);
  // VAY-2247 wave 2: the setup checklist, where the server offers it; else today's banner. VAY-2614: only
  // asked for by people who may set up the hotel.
  const setupChecklist = usePmsSetupChecklist(useHasPmsPermission("hotel_catalog.setup.manage"));
  const [weekOffset, setWeekOffset] = useState(0);
  const [arrivalDay, setArrivalDay] = useState<string | null>(null);
  const [departureDay, setDepartureDay] = useState<string | null>(null);
  const [quickView, setQuickView] = useState<{
    booking: Booking;
    guests: BookingAdditionalGuest[];
    notes: BookingNote[];
    /** Arrivals only (VAY-2372); null when they couldn't be read. */
    registrations: GuestRegistration[] | null;
    settings: CheckinSettings;
    loading: boolean;
    mode: "arrival" | "departure";
  } | null>(null);

  const today = getPropertyToday(hotelTimezone, now);
  const arrivalDate = arrivalDay && arrivalDay > today ? arrivalDay : today;
  const departureDate = departureDay && departureDay > today ? departureDay : today;
  const selectedArrivals = getArrivalsToday(bookings, arrivalDate);
  const selectedDepartures = getDeparturesToday(bookings, departureDate);

  useEffect(() => {
    const interval = window.setInterval(() => setNow(new Date()), 60_000);
    return () => window.clearInterval(interval);
  }, []);

  useEffect(() => {
    setIncompleteSetupPropertyId(
      pmsSetupExitPropertyId(`${window.location.pathname}${window.location.search}`),
    );
  }, []);

  useEffect(() => {
    Promise.all([
      bookingsService.listAll(),
      // Only the finance figures need the currency, so a failed read never empties the desk lists.
      showFinance
        ? bookingsService.getPaymentSettings().catch((error) => {
            console.error(error);
            return null;
          })
        : null,
      canReadProfile ? pmsSettingsService.getHotelDetails().catch(() => null) : null,
    ])
      .then(([bookingsList, settingsRes, hotelRes]) => {
        setBookings(bookingsList);
        setHotelCurrency(
          settingsRes
            ? settingsRes.paymentSettings.defaultCurrency || "EUR"
            : (bookingsList.find((booking) => booking.currency)?.currency ?? null),
        );
        setHotelTimezone(hotelRes?.timezone || null);
      })
      .catch(console.error)
      .finally(() => setLoading(false));
  }, [showFinance, canReadProfile]);

  const forecastStart = addPropertyDays(today, weekOffset * 7);
  const forecastEnd = addPropertyDays(forecastStart, FORECAST_WINDOW_DAYS - 1);
  const forecastIncludesToday = forecastStart <= today && today <= forecastEnd;

  useEffect(() => {
    if (loading || forecastIncludesToday || tonightInventoryDate === today) return;
    let active = true;
    setTonightInventoryStatus("loading");
    calendarService
      .getInventoryDays(today, today)
      .then((days) => {
        if (!active) return;
        setTonightInventoryDays(days);
        setTonightInventoryDate(today);
        setTonightInventoryStatus("ready");
      })
      .catch((error) => {
        if (active) {
          setTonightInventoryDate(today);
          setTonightInventoryStatus("error");
        }
        console.error(error);
      });
    return () => {
      active = false;
    };
  }, [loading, today, forecastIncludesToday, tonightInventoryDate]);

  useEffect(() => {
    if (loading) return;
    let active = true;
    setForecastInventoryStatus("loading");
    calendarService
      .getInventoryDays(forecastStart, forecastEnd)
      .then((days) => {
        if (!active) return;
        setForecastInventoryDays(days);
        setForecastInventoryStatus("ready");
        if (forecastIncludesToday) {
          setTonightInventoryDays(days.filter((day) => day.stayDate === today));
          setTonightInventoryDate(today);
          setTonightInventoryStatus("ready");
        }
      })
      .catch((error) => {
        if (active) setForecastInventoryStatus("error");
        console.error(error);
      });
    return () => {
      active = false;
    };
  }, [loading, forecastStart, forecastEnd, today, forecastIncludesToday, inventoryRefresh]);

  const arrivalsToday = useMemo(() => getArrivalsToday(bookings, today), [bookings, today]);

  const departuresToday = useMemo(() => getDeparturesToday(bookings, today), [bookings, today]);

  const remainingArrivals = useMemo(() => getRemainingArrivals(arrivalsToday), [arrivalsToday]);
  const remainingDepartures = useMemo(
    () => getRemainingDepartures(departuresToday),
    [departuresToday],
  );

  const tonightOccupancy = useMemo(
    () =>
      getDashboardOccupancy(
        forecastIncludesToday ? forecastInventoryDays : tonightInventoryDays,
        today,
      ),
    [forecastIncludesToday, forecastInventoryDays, tonightInventoryDays, today],
  );
  const displayedTonightStatus = forecastIncludesToday
    ? forecastInventoryStatus
    : tonightInventoryStatus;

  const openQuickView = (booking: Booking, mode: "arrival" | "departure") => {
    const empty = { registrations: null, settings: DEFAULT_CHECKIN_SETTINGS };
    setQuickView({ booking, guests: [], notes: [], ...empty, loading: true, mode });
    const arrival = mode === "arrival";
    Promise.all([
      bookingsService.listAdditionalGuests(booking.id).catch(() => ({ guests: [] })),
      bookingsService.listNotes(booking.id).catch(() => ({ notes: [] })),
      arrival
        ? bookingsService
            .listGuestRegistrations(booking.id)
            .then((response) => response.guests)
            .catch(() => null)
        : null,
      // Settings → Check-in decides who must register, and Settings › Guest data with what
      // (VAY-2420), as at check-in; the defaults if unreadable.
      arrival
        ? Promise.all([
            settingsService
              .getCheckinSettings()
              .then((response) => response.settings)
              .catch(() => DEFAULT_CHECKIN_SETTINGS),
            guestDataSettingsService
              .get()
              .then((response) => response.settings.fields)
              .catch(() => undefined),
          ]).then(([checkin, fields]) => withGuestDataFields(checkin, fields))
        : DEFAULT_CHECKIN_SETTINGS,
    ])
      .then(([guestRes, noteRes, registrations, settings]) =>
        setQuickView((current) =>
          current?.booking.id === booking.id
            ? {
                booking,
                guests: guestRes.guests,
                notes: noteRes.notes,
                registrations,
                settings,
                loading: false,
                mode,
              }
            : current,
        ),
      )
      .catch(() =>
        setQuickView((current) =>
          current?.booking.id === booking.id
            ? { booking, guests: [], notes: [], ...empty, loading: false, mode }
            : current,
        ),
      );
  };

  const revenueThisMonth = useMemo(
    () =>
      hotelCurrency === null
        ? null
        : { currency: hotelCurrency, ...getMonthToDateRevenue(bookings, today, hotelCurrency) },
    [bookings, today, hotelCurrency],
  );

  const forecastDays = useMemo(() => {
    const days = [];
    const startOffset = weekOffset * 7;
    const eligibleBookings = getDashboardBookings(bookings);
    for (let i = 0; i < FORECAST_WINDOW_DAYS; i++) {
      const dateStr = addPropertyDays(today, startOffset + i);
      const occupancy = getDashboardOccupancy(forecastInventoryDays, dateStr);
      const occupying = eligibleBookings.filter(
        (booking) =>
          booking.checkIn <= dateStr &&
          booking.checkOut > dateStr &&
          booking.currency === hotelCurrency,
      );
      const adr =
        occupying.length > 0 && occupying.every((booking) => booking.amountStatus !== "unverified")
          ? occupying.reduce((sum, b) => sum + (b.nightlyRate || 0), 0) / occupying.length
          : null;
      days.push({
        dateStr,
        pct: occupancy.percentage,
        adr,
        label:
          dateStr === today
            ? t("common.today")
            : formatPropertyDate(dateStr, { weekday: "short" }, locale),
        dayNum: Number(dateStr.slice(-2)),
      });
    }
    return days;
  }, [bookings, forecastInventoryDays, weekOffset, today, t, locale, hotelCurrency]);

  if (loading) {
    return (
      <div className="p-4 md:p-6">
        <div className="animate-pulse space-y-4 md:space-y-5">
          <div className="h-8 bg-gray-200 rounded w-40" />
          <div
            className={`grid grid-cols-2 ${showFinance ? "md:grid-cols-4" : "md:grid-cols-3"} gap-3 md:gap-4`}
          >
            {(showFinance ? [1, 2, 3, 4] : [1, 2, 3]).map((i) => (
              <div key={i} className="h-24 md:h-28 bg-gray-200 rounded-xl" />
            ))}
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 md:gap-4">
            <div className="h-56 bg-gray-200 rounded-xl" />
            <div className="h-56 bg-gray-200 rounded-xl" />
          </div>
          <div className="h-52 bg-gray-200 rounded-xl" />
        </div>
      </div>
    );
  }

  const dateLabel = formatPropertyDate(
    today,
    {
      weekday: "long",
      month: "long",
      day: "numeric",
      year: "numeric",
    },
    locale,
  );

  return (
    <div className="p-4 md:p-6 space-y-4 md:space-y-5 overflow-x-hidden">
      <PmsDashboardSetupBanner
        setup={setupChecklist}
        incompleteSetupPropertyId={incompleteSetupPropertyId}
      />
      <PageHeader title={t("dashboard.title")} subtitle={dateLabel} />
      <PmsDashboardSetupCard setup={setupChecklist} />
      <ChannelProblemsCard />

      {/* Stat cards */}
      <div
        className={`grid grid-cols-2 ${showFinance ? "md:grid-cols-4" : "md:grid-cols-3"} gap-3`}
      >
        <StatCard
          label={t("dashboard.occupancyTonight")}
          value={
            displayedTonightStatus === "ready" && tonightOccupancy.percentage !== null
              ? `${tonightOccupancy.percentage}%`
              : "—"
          }
          sub={
            displayedTonightStatus === "loading"
              ? t("dashboard.loadingOccupancy")
              : displayedTonightStatus === "error"
                ? t("dashboard.occupancyLoadError")
                : tonightOccupancy.percentage === null
                  ? t("common.unavailable")
                  : t(
                      tonightOccupancy.blockedUnits > 0
                        ? "dashboard.occupancySubBlocked"
                        : "dashboard.occupancySub",
                      {
                        occupied: String(tonightOccupancy.occupiedUnits),
                        total: String(tonightOccupancy.totalUnits),
                        blocked: String(tonightOccupancy.blockedUnits),
                      },
                    )
          }
          icon={<OccupancyIcon />}
        />
        <StatCard
          label={t("dashboard.arrivalsToday")}
          value={String(arrivalsToday.length)}
          sub={
            arrivalsToday.length > 0
              ? t("dashboard.arrivalsRemaining", {
                  total: String(arrivalsToday.length),
                  remaining: String(remainingArrivals),
                })
              : t("dashboard.noArrivals")
          }
          icon={<ArrowDownIcon />}
        />
        <StatCard
          label={t("dashboard.departuresToday")}
          value={String(departuresToday.length)}
          sub={
            departuresToday.length > 0
              ? t("dashboard.departuresRemaining", {
                  total: departuresToday.length,
                  remaining: remainingDepartures,
                })
              : t("dashboard.noDepartures")
          }
          icon={<ArrowUpIcon />}
        />
        {showFinance && (
          <StatCard
            label={t("dashboard.revenueThisMonth")}
            value={
              revenueThisMonth
                ? formatCurrency(revenueThisMonth.total, revenueThisMonth.currency)
                : "—"
            }
            sub={[
              t(
                revenueThisMonth?.otherCurrencies
                  ? "dashboard.monthToDateOtherCurrencies"
                  : "dashboard.monthToDate",
              ),
              revenueThisMonth && revenueThisMonth.pending > 0
                ? t("dashboard.amountPending", {
                    amount: formatCurrency(revenueThisMonth.pending, revenueThisMonth.currency),
                  })
                : null,
              revenueThisMonth && revenueThisMonth.unverified > 0
                ? t("dashboard.amountUnverifiedPart", {
                    amount: formatCurrency(revenueThisMonth.unverified, revenueThisMonth.currency),
                  })
                : null,
            ]
              .filter(Boolean)
              .join(" · ")}
            icon={<DollarIcon />}
          />
        )}
      </div>

      {/* Arrivals & Departures */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        {/* Arrivals */}
        <section
          aria-labelledby="arrivals-heading"
          className="bg-white border border-gray-200 rounded-xl p-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <div className="flex items-center gap-2">
              <h2
                id="arrivals-heading"
                aria-live="polite"
                className="text-sm font-semibold text-gray-900"
              >
                {t("dashboard.arrivalsOn", {
                  date: formatPropertyDate(
                    arrivalDate,
                    { month: "short", day: "numeric", year: "numeric" },
                    locale,
                  ),
                })}
              </h2>
              <span className="inline-flex items-center justify-center w-5 h-5 text-[11px] font-semibold bg-blue-100 text-blue-700 rounded-full">
                {selectedArrivals.length}
              </span>
            </div>
            <GuestDayNavigation date={arrivalDate} today={today} onChange={setArrivalDay} />
            <Link
              href="/bookings"
              className="shrink-0 text-xs text-blue-600 hover:text-blue-700 font-medium whitespace-nowrap"
            >
              {t("dashboard.viewAll")} ↗
            </Link>
          </div>
          {selectedArrivals.length > 0 && (
            <p className="mb-2 text-xs text-gray-500">
              {t("dashboard.arrivalsRemaining", {
                total: String(selectedArrivals.length),
                remaining: String(getRemainingArrivals(selectedArrivals)),
              })}
            </p>
          )}
          {selectedArrivals.length === 0 ? (
            <p className="text-sm text-gray-400 py-6 text-center">
              {t(arrivalDate === today ? "dashboard.noArrivals" : "dashboard.noArrivalsOnDate")}
            </p>
          ) : (
            <div className="divide-y divide-gray-50">
              {selectedArrivals.map((b) => (
                <button
                  key={b.id}
                  type="button"
                  onClick={() => openQuickView(b, "arrival")}
                  className="w-full flex items-center gap-3 py-2.5 text-left rounded-lg hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-blue-500"
                >
                  <Avatar first={b.guestFirstName} last={b.guestLastName} />
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium text-gray-900 truncate">{guestName(b)}</p>
                    <p className="text-xs text-gray-400 truncate">
                      <span className="text-gray-500">{bookingArrivalTime(b)}</span> ·{" "}
                      <span className="text-gray-500">{roomLabel(b)}</span>
                    </p>
                  </div>
                  <span className="shrink-0 rounded-full bg-green-100 px-2 py-0.5 text-[11px] font-medium text-green-700">
                    {t("dashboard.confirmed")}
                  </span>
                </button>
              ))}
              <p className="pt-3 text-xs font-medium text-gray-500">
                {t(
                  arrivalDate === today
                    ? "dashboard.clickGuestToStartCheckIn"
                    : "dashboard.viewFullBooking",
                )}
              </p>
            </div>
          )}
        </section>

        {/* Departures */}
        <section
          aria-labelledby="departures-heading"
          className="bg-white border border-gray-200 rounded-xl p-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <div className="flex items-center gap-2">
              <h2
                id="departures-heading"
                aria-live="polite"
                className="text-sm font-semibold text-gray-900"
              >
                {t("dashboard.departuresOn", {
                  date: formatPropertyDate(
                    departureDate,
                    { month: "short", day: "numeric", year: "numeric" },
                    locale,
                  ),
                })}
              </h2>
              <span className="inline-flex items-center justify-center w-5 h-5 text-[11px] font-semibold bg-blue-100 text-blue-700 rounded-full">
                {selectedDepartures.length}
              </span>
            </div>
            <GuestDayNavigation date={departureDate} today={today} onChange={setDepartureDay} />
            <Link
              href="/bookings"
              className="shrink-0 text-xs text-blue-600 hover:text-blue-700 font-medium whitespace-nowrap"
            >
              {t("dashboard.viewAll")} ↗
            </Link>
          </div>
          {selectedDepartures.length === 0 ? (
            <p className="text-sm text-gray-400 py-6 text-center">
              {t(
                departureDate === today ? "dashboard.noDepartures" : "dashboard.noDeparturesOnDate",
              )}
            </p>
          ) : (
            <div className="divide-y divide-gray-50">
              {selectedDepartures.map((b) => (
                <button
                  key={b.id}
                  type="button"
                  onClick={() => openQuickView(b, "departure")}
                  className="w-full flex items-center gap-3 py-2.5 text-left rounded-lg hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-blue-500"
                >
                  <Avatar first={b.guestFirstName} last={b.guestLastName} />
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium text-gray-900 truncate">
                      {b.guestFirstName} {b.guestLastName}
                    </p>
                    <p className="text-xs text-gray-400 truncate">
                      {checkOutTime && (
                        <>
                          <span className="text-gray-500">
                            {t("dashboard.checkoutBy", { time: checkOutTime })}
                          </span>{" "}
                          ·{" "}
                        </>
                      )}
                      <span className="text-gray-500">{roomLabel(b)}</span>
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {!isDashboardBookingPaid(b) && (
                      <span className="hidden rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-800 sm:inline-flex">
                        {b.amountStatus === "unverified"
                          ? t("bookings.detail.amountUnverified")
                          : t("dashboard.amountPending", {
                              amount: formatCurrency(b.balanceAmount || b.totalAmount, b.currency),
                            })}
                      </span>
                    )}
                    <span
                      className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                        isCheckedOutDeparture(b)
                          ? "bg-slate-100 text-slate-700"
                          : isNotCheckedInDeparture(b)
                            ? "bg-amber-100 text-amber-800"
                            : "bg-sky-100 text-sky-700"
                      }`}
                    >
                      {isCheckedOutDeparture(b)
                        ? t("dashboard.checkedOut")
                        : isNotCheckedInDeparture(b)
                          ? t("dashboard.notCheckedIn")
                          : t("dashboard.checkedIn")}
                    </span>
                    <span className="text-gray-300">›</span>
                  </div>
                </button>
              ))}
              <p className="pt-3 text-xs font-medium text-gray-500">
                {t(
                  departureDate === today
                    ? "dashboard.clickGuestToStartCheckOut"
                    : "dashboard.viewFullBooking",
                )}
              </p>
            </div>
          )}
        </section>
      </div>

      {/* Occupancy Forecast */}
      <div className="bg-white border border-gray-200 rounded-xl p-4">
        <div className="flex items-center justify-between gap-3 mb-3">
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-gray-900">
              {t("dashboard.occupancyForecast")}
            </h3>
            <p className="text-xs text-gray-400 mt-0.5">
              {weekOffset === 0
                ? t("dashboard.next14Days")
                : t("dashboard.forecastWeeksAhead", { weeks: String(weekOffset) })}
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {forecastDays.length >= 14 && (
              <p className="text-xs text-gray-400 hidden sm:block">
                {formatPropertyDate(
                  forecastDays[0].dateStr,
                  {
                    month: "short",
                    day: "numeric",
                  },
                  locale,
                )}{" "}
                –{" "}
                {formatPropertyDate(
                  forecastDays[13].dateStr,
                  {
                    month: "short",
                    day: "numeric",
                  },
                  locale,
                )}
              </p>
            )}
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setWeekOffset((o) => Math.max(0, o - 1))}
                disabled={weekOffset === 0}
                aria-label={t("dashboard.forecastPrevWeek")}
                className="w-7 h-7 flex items-center justify-center rounded-md border border-gray-200 text-gray-600 hover:bg-gray-50 disabled:opacity-40 disabled:cursor-not-allowed focus:outline-none focus:ring-2 focus:ring-blue-500"
              >
                <ChevronLeftIcon />
              </button>
              {weekOffset > 0 && (
                <button
                  type="button"
                  onClick={() => setWeekOffset(0)}
                  className="px-2 h-7 text-xs font-medium text-blue-600 hover:bg-blue-50 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500"
                >
                  {t("dashboard.forecastJumpToday")}
                </button>
              )}
              <button
                type="button"
                onClick={() => setWeekOffset((o) => Math.min(FORECAST_MAX_WEEK_OFFSET, o + 1))}
                disabled={weekOffset >= FORECAST_MAX_WEEK_OFFSET}
                aria-label={t("dashboard.forecastNextWeek")}
                className="w-7 h-7 flex items-center justify-center rounded-md border border-gray-200 text-gray-600 hover:bg-gray-50 disabled:opacity-40 disabled:cursor-not-allowed focus:outline-none focus:ring-2 focus:ring-blue-500"
              >
                <ChevronRightIcon />
              </button>
            </div>
          </div>
        </div>
        <ForecastChart
          days={forecastDays}
          today={today}
          currency={showFinance ? hotelCurrency : null}
          inventoryStatus={forecastInventoryStatus}
          locale={locale}
          t={t}
        />
      </div>

      {quickView?.mode === "arrival" && (
        <ArrivalPopup
          booking={quickView.booking}
          additionalGuests={quickView.guests}
          registrations={quickView.registrations}
          settings={quickView.settings}
          loading={quickView.loading}
          arrivalTime={bookingArrivalTime(quickView.booking)}
          today={today}
          onClose={() => setQuickView(null)}
        />
      )}
      {quickView?.mode === "departure" && (
        <DepartureQuickView
          booking={quickView.booking}
          guests={quickView.guests}
          notes={quickView.notes}
          loading={quickView.loading}
          today={today}
          checkOutTime={checkOutTime}
          onClose={() => setQuickView(null)}
        />
      )}
    </div>
  );
}

/* ── Sub-components ── */

function DepartureQuickView({
  booking,
  guests,
  notes,
  loading,
  today,
  checkOutTime,
  onClose,
}: {
  booking: Booking;
  guests: BookingAdditionalGuest[];
  notes: BookingNote[];
  loading: boolean;
  today: string;
  /** "11:00", or null when unknown: the summary then leaves the time out. */
  checkOutTime: string | null;
  onClose: () => void;
}) {
  const { locale, t } = useTranslation();
  const expectedGuests = expectedGuestCount(booking);
  const registeredGuests = Math.min(expectedGuests, registeredGuestCount(booking, guests));
  // What is still owed: a deposit or part payment already lowered the balance.
  const due = isDashboardBookingPaid(booking) ? 0 : Math.max(0, booking.balanceAmount);
  const internalNotes = notes.filter((note) => note.body.trim().length > 0);
  const eventDate = booking.checkOut;
  const isFuture = eventDate > today;
  const isNotCheckedIn = !isFuture && isNotCheckedInDeparture(booking);
  const isCheckedOut = booking.status === "checked_out";
  const stayGuests = (booking.numberOfGuests ?? booking.adults + booking.children) || 1;

  return createPortal(
    <div
      className="fixed inset-0 z-50 !m-0 flex items-end justify-center bg-gray-950/30 md:items-center"
      role="dialog"
      aria-modal="true"
      onClick={onClose}
    >
      <aside
        className="w-full max-h-[92dvh] overflow-y-auto rounded-t-2xl bg-white shadow-2xl md:w-[420px] md:max-h-[90dvh] md:rounded-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sticky top-0 flex items-start justify-between gap-4 border-b border-gray-100 bg-white p-5">
          <div className="min-w-0">
            <p className="text-xs font-semibold uppercase tracking-wide text-blue-600">
              {t("dashboard.departureQuickView")}
            </p>
            <h2 className="mt-1 truncate text-lg font-semibold text-gray-950">
              {guestName(booking)}
            </h2>
            <p className="text-sm text-gray-500">{booking.bookingReference}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-gray-200 text-gray-500 hover:bg-gray-50"
            aria-label={t("common.close")}
          >
            ×
          </button>
        </div>

        <div className="space-y-4 p-5">
          {isNotCheckedIn && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
              {t("dashboard.notCheckedInWarning")}
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            <span
              className={`rounded-full px-2.5 py-1 text-xs font-semibold ${
                isNotCheckedIn
                  ? "bg-amber-100 text-amber-800"
                  : isCheckedOut
                    ? "bg-gray-100 text-gray-600"
                    : "bg-green-100 text-green-700"
              }`}
            >
              {isFuture
                ? t("dashboard.departuresOn", {
                    date: formatPropertyDate(
                      eventDate,
                      { month: "short", day: "numeric", year: "numeric" },
                      locale,
                    ),
                  })
                : isNotCheckedIn
                  ? t("dashboard.notCheckedIn")
                  : isCheckedOut
                    ? t("dashboard.checkedOut")
                    : t("dashboard.checkedIn")}
            </span>
            {(booking.amountStatus === "unverified" || due > 0) && (
              <span className="rounded-full bg-amber-100 px-2.5 py-1 text-xs font-semibold text-amber-800">
                {booking.amountStatus === "unverified"
                  ? t("bookings.detail.amountUnverified")
                  : t("dashboard.amountDue", {
                      amount: formatCurrency(due, booking.currency),
                    })}
              </span>
            )}
            {!loading && registeredGuests < expectedGuests && (
              <span className="rounded-full bg-orange-100 px-2.5 py-1 text-xs font-semibold text-orange-800">
                {t("dashboard.guestsRegistered", {
                  registered: registeredGuests,
                  total: expectedGuests,
                })}
              </span>
            )}
          </div>

          <dl className="grid gap-3 rounded-xl border border-gray-200 bg-gray-50 p-4 text-sm">
            <div>
              <dt className="text-xs font-medium text-gray-500">{t("bookings.tableRoom")}</dt>
              <dd className="mt-0.5 font-semibold text-gray-900">{roomLabel(booking)}</dd>
            </div>
            <div>
              <dt className="text-xs font-medium text-gray-500">{t("bookings.detail.checkOut")}</dt>
              <dd className="mt-0.5 font-semibold text-gray-900">
                {checkOutTime
                  ? t("dashboard.staySummary", {
                      time: t("dashboard.byTime", { time: checkOutTime }),
                      nights: booking.nights,
                      guests: stayGuests,
                    })
                  : t("dashboard.staySummaryNoTime", {
                      nights: booking.nights,
                      guests: stayGuests,
                    })}
              </dd>
            </div>
          </dl>

          {internalNotes.length > 0 && (
            <div className="rounded-xl border border-gray-200 bg-gray-50 p-4">
              <p className="text-xs font-semibold uppercase tracking-wide text-gray-500">
                {t("dashboard.internalNote")}
              </p>
              <p className="mt-1 text-sm text-gray-800">{internalNotes[0].body}</p>
            </div>
          )}

          <div className="grid gap-2">
            {!isFuture &&
              (isNotCheckedIn ? (
                <>
                  <Link
                    href={`/check-in/${booking.id}?next=checkout`}
                    className="flex h-11 items-center justify-center rounded-lg bg-primary-600 px-4 text-sm font-semibold text-white hover:bg-primary-700"
                  >
                    {t("dashboard.checkInNow")}
                  </Link>
                  <Link
                    href={`/bookings/${booking.id}`}
                    className="flex h-11 items-center justify-center rounded-lg border border-red-200 px-4 text-sm font-semibold text-red-600 hover:bg-red-50 disabled:opacity-60"
                  >
                    {t("dashboard.reviewNoShow")}
                  </Link>
                </>
              ) : (
                <Link
                  href={`/check-out/${booking.id}`}
                  className="flex h-11 items-center justify-center rounded-lg bg-primary-600 px-4 text-sm font-semibold text-white hover:bg-primary-700"
                >
                  {t("dashboard.startCheckOut")}
                </Link>
              ))}
            <Link
              href={`/bookings/${booking.id}`}
              className="flex h-11 items-center justify-center rounded-lg border border-gray-200 px-4 text-sm font-semibold text-gray-700 hover:bg-gray-50"
            >
              {t("dashboard.viewFullBooking")}
            </Link>
          </div>
        </div>
      </aside>
    </div>,
    document.body,
  );
}

function GuestDayNavigation({
  date,
  today,
  onChange,
}: {
  date: string;
  today: string;
  onChange: (date: string | null) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex items-center gap-2">
      <button
        type="button"
        aria-label={t("dashboard.previousDay")}
        disabled={date === today}
        onClick={() => onChange(addPropertyDays(date, -1))}
        className="flex h-8 w-8 items-center justify-center rounded-md border border-gray-200 hover:bg-gray-50 disabled:opacity-40 focus-visible:ring-2 focus-visible:ring-blue-500"
      >
        <ChevronLeftIcon />
      </button>
      <button
        type="button"
        aria-label={t("dashboard.nextDay")}
        onClick={() => onChange(addPropertyDays(date, 1))}
        className="flex h-8 w-8 items-center justify-center rounded-md border border-gray-200 hover:bg-gray-50 focus-visible:ring-2 focus-visible:ring-blue-500"
      >
        <ChevronRightIcon />
      </button>
      {date !== today && (
        <button
          type="button"
          onClick={() => onChange(null)}
          className="rounded-md px-2 py-1 text-xs font-medium text-blue-600 hover:bg-blue-50 focus-visible:ring-2 focus-visible:ring-blue-500"
        >
          {t("common.today")}
        </button>
      )}
    </div>
  );
}

function StatCard({
  label,
  value,
  sub,
  icon,
}: {
  label: string;
  value: string;
  sub: string;
  icon: React.ReactNode;
}) {
  return (
    <div className="bg-white border border-gray-200 rounded-xl p-3 md:p-4">
      <div className="flex items-start justify-between gap-2 mb-2">
        <p className="text-[11px] md:text-xs text-gray-500 leading-tight">{label}</p>
        <div className="w-7 h-7 bg-blue-50 rounded-lg flex items-center justify-center text-blue-500 shrink-0">
          {icon}
        </div>
      </div>
      <p className="text-xl md:text-2xl font-bold text-gray-900 leading-none mb-1.5 truncate">
        {value}
      </p>
      <p className="text-[11px] md:text-xs text-gray-400 leading-tight">{sub}</p>
    </div>
  );
}

function Avatar({ first, last }: { first: string; last: string }) {
  const color = getAvatarColor(first + last);
  const initials = getInitials(first, last);
  return (
    <div
      className={`w-8 h-8 rounded-full flex items-center justify-center text-xs font-semibold text-white shrink-0 ${color}`}
    >
      {initials}
    </div>
  );
}

type ForecastDay = {
  dateStr: string;
  pct: number | null;
  adr: number | null;
  label: string;
  dayNum: number;
};

const HIGH_OCCUPANCY_THRESHOLD = 70;

function occupancyBarClass(pct: number): string {
  return pct >= HIGH_OCCUPANCY_THRESHOLD ? "bg-blue-600" : "bg-blue-300";
}

function formatAdrTick(amount: number, currency: string): string {
  const abs = Math.abs(amount);
  if (abs >= 1_000_000) {
    const prefix = formatCurrency(0, currency).slice(0, -1);
    const v = amount / 1_000_000;
    return `${prefix}${v % 1 === 0 ? v.toFixed(0) : v.toFixed(1)}M`;
  }
  if (abs >= 10_000) {
    const prefix = formatCurrency(0, currency).slice(0, -1);
    const v = amount / 1_000;
    return `${prefix}${v % 1 === 0 ? v.toFixed(0) : v.toFixed(1)}K`;
  }
  return formatCurrency(Math.round(amount), currency);
}

function niceAdrMax(rawMax: number): number {
  if (rawMax <= 0) return 100;
  const exponent = Math.floor(Math.log10(rawMax));
  const base = Math.pow(10, exponent);
  const normalized = rawMax / base;
  let niceNorm: number;
  if (normalized <= 1) niceNorm = 1;
  else if (normalized <= 2) niceNorm = 2;
  else if (normalized <= 4) niceNorm = 4;
  else if (normalized <= 5) niceNorm = 5;
  else niceNorm = 10;
  return niceNorm * base;
}

function ForecastChart({
  days,
  today,
  currency,
  inventoryStatus,
  locale,
  t,
}: {
  days: ForecastDay[];
  today: string;
  /** Null hides the average daily rate line, axis and legend. */
  currency: string | null;
  inventoryStatus: InventoryLoadStatus;
  locale: string;
  t: (key: string, params?: Record<string, string | number>) => string;
}) {
  const chartHeight = 140;
  const occupancyTicks = [100, 75, 50, 25, 0];

  const rawAdrMax = days.reduce((max, d) => (d.adr != null && d.adr > max ? d.adr : max), 0);
  const adrMax = niceAdrMax(rawAdrMax);
  const hasAdr = currency !== null && days.some((d) => d.adr != null);
  const adrTicks = [adrMax, adrMax * 0.75, adrMax * 0.5, adrMax * 0.25, 0];

  // Build line segments — break the polyline where adr is null so the line gaps over empty days.
  const linePoints = days.map((day, idx) => {
    if (day.adr == null) return null;
    const xPct = ((idx + 0.5) / days.length) * 100;
    const yPct = adrMax > 0 ? (1 - day.adr / adrMax) * 100 : 100;
    return { xPct, yPct, idx };
  });
  const segments: { xPct: number; yPct: number }[][] = [];
  let current: { xPct: number; yPct: number }[] = [];
  for (const p of linePoints) {
    if (p) {
      current.push({ xPct: p.xPct, yPct: p.yPct });
    } else if (current.length > 0) {
      segments.push(current);
      current = [];
    }
  }
  if (current.length > 0) segments.push(current);

  return (
    <div className="min-w-0">
      <div className="flex">
        {/* Left axis (occupancy %) */}
        <div
          className="flex flex-col justify-between pr-2 text-[9px] text-gray-400 select-none shrink-0"
          style={{ height: chartHeight }}
        >
          {occupancyTicks.map((tick) => (
            <span key={tick} className="leading-none">
              {tick}%
            </span>
          ))}
        </div>

        {/* Plot area */}
        <div className="relative flex-1 min-w-0" style={{ height: chartHeight }}>
          {/* Gridlines */}
          <div className="absolute inset-0 flex flex-col justify-between pointer-events-none">
            {occupancyTicks.map((tick, idx) => (
              <div
                key={tick}
                className={`border-t ${idx === occupancyTicks.length - 1 ? "border-gray-300" : "border-gray-100"}`}
              />
            ))}
          </div>

          {/* Bars */}
          <div className="absolute inset-0 flex items-end gap-1">
            {days.map((day) => {
              const isToday = day.dateStr === today;
              const percentage = inventoryStatus === "ready" ? day.pct : null;
              const occupancyText =
                inventoryStatus === "loading"
                  ? t("dashboard.loadingOccupancy")
                  : inventoryStatus === "error"
                    ? t("dashboard.occupancyLoadError")
                    : percentage === null
                      ? t("common.unavailable")
                      : `${percentage}%`;
              const heightPx =
                percentage === null ? 2 : Math.max(Math.round((percentage / 100) * chartHeight), 2);
              return (
                <div
                  key={day.dateStr}
                  role="img"
                  aria-label={t(
                    inventoryStatus === "loading"
                      ? "dashboard.forecastOccupancyLoading"
                      : inventoryStatus === "error"
                        ? "dashboard.forecastOccupancyLoadError"
                        : percentage === null
                          ? "dashboard.forecastOccupancyUnavailable"
                          : "dashboard.forecastOccupancyValue",
                    { date: day.dateStr, percentage: percentage ?? 0 },
                  )}
                  className="flex-1 flex justify-center group relative"
                  style={{ height: chartHeight }}
                >
                  <div className="w-full flex items-end">
                    <div
                      className={`w-full rounded-t-sm transition-opacity ${
                        percentage === null ? "bg-gray-200" : occupancyBarClass(percentage)
                      } ${isToday ? "ring-2 ring-blue-900 ring-offset-0" : ""}`}
                      style={{ height: heightPx }}
                    />
                  </div>
                  {/* Tooltip */}
                  <div className="pointer-events-none absolute bottom-full mb-2 left-1/2 -translate-x-1/2 hidden group-hover:block bg-gray-900 text-white text-[10px] rounded px-2 py-1 whitespace-nowrap z-10 shadow">
                    <div className="font-semibold">
                      {formatPropertyDate(
                        day.dateStr,
                        {
                          weekday: "short",
                          month: "short",
                          day: "numeric",
                        },
                        locale,
                      )}
                    </div>
                    <div>
                      {t("dashboard.occupancyAxis")}: {occupancyText}
                    </div>
                    {currency !== null && day.adr != null && (
                      <div>
                        {t("dashboard.avgPriceAxis")}:{" "}
                        {formatCurrency(Math.round(day.adr), currency)}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {/* ADR line overlay */}
          {hasAdr && (
            <>
              <svg
                className="absolute inset-0 pointer-events-none"
                width="100%"
                height="100%"
                preserveAspectRatio="none"
                viewBox="0 0 100 100"
              >
                {segments.map((seg, sIdx) => (
                  <polyline
                    key={sIdx}
                    points={seg.map((p) => `${p.xPct},${p.yPct}`).join(" ")}
                    fill="none"
                    stroke="#60a5fa"
                    strokeWidth="1.5"
                    vectorEffect="non-scaling-stroke"
                    strokeLinejoin="round"
                    strokeLinecap="round"
                  />
                ))}
              </svg>
              <div className="absolute inset-0 pointer-events-none">
                {linePoints.map((p, idx) =>
                  p ? (
                    <span
                      key={idx}
                      className="absolute w-2 h-2 rounded-full bg-white border-[1.5px] border-blue-400"
                      style={{
                        left: `${p.xPct}%`,
                        top: `${p.yPct}%`,
                        transform: "translate(-50%, -50%)",
                      }}
                    />
                  ) : null,
                )}
              </div>
            </>
          )}
        </div>

        {/* Right axis (ADR currency) */}
        {currency !== null && (
          <div
            className="flex flex-col justify-between pl-2 text-[9px] text-blue-400 select-none shrink-0"
            style={{ height: chartHeight }}
          >
            {adrTicks.map((tick, idx) => (
              <span key={idx} className="leading-none">
                {formatAdrTick(tick, currency)}
              </span>
            ))}
          </div>
        )}
      </div>

      {/* Day labels (mirror axis layout to stay aligned with bars) */}
      <div className="flex mt-2">
        <div className="invisible pr-2 text-[9px] select-none shrink-0">
          <span>100%</span>
        </div>
        <div className="flex-1 flex gap-1 min-w-0">
          {days.map((day) => {
            const isToday = day.dateStr === today;
            return (
              <div key={day.dateStr} className="flex-1 min-w-0 text-center overflow-hidden">
                <p
                  className={`text-[10px] font-medium truncate ${isToday ? "text-blue-700" : "text-gray-500"}`}
                >
                  {day.label}
                </p>
                <p className="text-[9px] text-gray-400">{day.dayNum}</p>
              </div>
            );
          })}
        </div>
        {currency !== null && (
          <div className="invisible pl-2 text-[9px] select-none shrink-0">
            <span>{formatAdrTick(adrMax, currency)}</span>
          </div>
        )}
      </div>

      {/* Legend */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 mt-3 text-[10px] text-gray-500">
        <div className="flex items-center gap-1.5">
          <span className="inline-block w-3 h-3 rounded-sm bg-blue-600" />
          <span>{t("dashboard.legendHigh")}</span>
        </div>
        <div className="flex items-center gap-1.5">
          <span className="inline-block w-3 h-3 rounded-sm bg-blue-300" />
          <span>{t("dashboard.legendLow")}</span>
        </div>
        {currency !== null && (
          <div className="flex items-center gap-1.5">
            <svg width="18" height="8" viewBox="0 0 18 8" className="shrink-0">
              <line x1="0" y1="4" x2="18" y2="4" stroke="#60a5fa" strokeWidth="1.5" />
              <circle cx="9" cy="4" r="2" fill="#ffffff" stroke="#60a5fa" strokeWidth="1.2" />
            </svg>
            <span>{t("dashboard.legendAdr", { currency })}</span>
          </div>
        )}
      </div>
    </div>
  );
}

/* ── Icons ── */

function OccupancyIcon() {
  return (
    <svg
      className="w-4 h-4"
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

function ArrowDownIcon() {
  return (
    <svg
      className="w-4 h-4"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M12 5v14" />
      <path d="M19 12l-7 7-7-7" />
    </svg>
  );
}

function ArrowUpIcon() {
  return (
    <svg
      className="w-4 h-4"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M12 19V5" />
      <path d="M5 12l7-7 7 7" />
    </svg>
  );
}

function ChevronLeftIcon() {
  return (
    <svg
      className="w-4 h-4"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M15 18l-6-6 6-6" />
    </svg>
  );
}

function ChevronRightIcon() {
  return (
    <svg
      className="w-4 h-4"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M9 18l6-6-6-6" />
    </svg>
  );
}

function DollarIcon() {
  return (
    <svg
      className="w-4 h-4"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <line x1="12" y1="1" x2="12" y2="23" />
      <path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6" />
    </svg>
  );
}
