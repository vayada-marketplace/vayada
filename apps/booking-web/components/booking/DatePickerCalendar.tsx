"use client";

import { useState, useRef, useEffect } from "react";
import { useLocale, useTranslations } from "next-intl";
import { daysBeforeMonth, weekdayNames } from "@/lib/calendarWeek";
import { resolveLocale } from "@/lib/utils";

// Stay dates only: availability, minimum and maximum stays are priced by the room
// cards and /book. The retired public calendar is no longer consulted
// (VAY-1543 C.2), so every future date stays selectable here.

interface DatePickerCalendarProps {
  open: boolean;
  onClose: () => void;
  checkIn: string | null;
  checkOut: string | null;
  onSelect: (checkIn: string, checkOut: string) => void;
}

function getDaysInMonth(year: number, month: number): number {
  return new Date(year, month + 1, 0).getDate();
}

function formatMonthYear(year: number, month: number, locale: string): string {
  return new Date(year, month).toLocaleDateString(resolveLocale(locale), {
    month: "long",
    year: "numeric",
  });
}

/** A calendar day ("2027-01-12") in words: the same day in every guest's time zone. */
function formatDay(date: string, locale: string, options: Intl.DateTimeFormatOptions): string {
  return new Date(date).toLocaleDateString(resolveLocale(locale), { ...options, timeZone: "UTC" });
}

function toDateString(year: number, month: number, day: number): string {
  return `${year}-${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function isSameDay(a: string, b: string): boolean {
  return a === b;
}

function isBeforeDate(a: string, b: string): boolean {
  return new Date(a) < new Date(b);
}

function isBetween(date: string, start: string, end: string): boolean {
  const d = new Date(date);
  return d > new Date(start) && d < new Date(end);
}

function isBeforeToday(dateStr: string): boolean {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return new Date(dateStr) < today;
}

function getTodayString(): string {
  const t = new Date();
  return toDateString(t.getFullYear(), t.getMonth(), t.getDate());
}

function MonthGrid({
  year,
  month,
  checkIn,
  checkOut,
  hoverDate,
  onDayClick,
  onDayHover,
}: {
  year: number;
  month: number;
  checkIn: string | null;
  checkOut: string | null;
  hoverDate: string | null;
  onDayClick: (date: string) => void;
  onDayHover: (date: string | null) => void;
}) {
  const locale = useLocale();
  const daysInMonth = getDaysInMonth(year, month);
  const firstDay = daysBeforeMonth(locale, year, month);
  const today = getTodayString();

  const cells: { day: number; dateStr: string; isCurrentMonth: boolean }[] = [];

  // Empty cells for days before the 1st
  for (let i = 0; i < firstDay; i++) {
    cells.push({ day: 0, dateStr: "", isCurrentMonth: false });
  }

  // Current month days
  for (let d = 1; d <= daysInMonth; d++) {
    cells.push({
      day: d,
      dateStr: toDateString(year, month, d),
      isCurrentMonth: true,
    });
  }

  // Empty cells to complete last row
  const remaining = 7 - (cells.length % 7);
  if (remaining < 7) {
    for (let i = 0; i < remaining; i++) {
      cells.push({ day: 0, dateStr: "", isCurrentMonth: false });
    }
  }

  // Determine the effective end for range highlight (hover preview or checkOut)
  const rangeEnd = checkIn && !checkOut && hoverDate ? hoverDate : checkOut;

  return (
    <div className="w-full max-w-[252px] mx-auto">
      {/* Month title */}
      <h3 className="text-sm font-semibold text-gray-900 text-center mb-3">
        {formatMonthYear(year, month, locale)}
      </h3>

      {/* Day labels */}
      <div className="grid grid-cols-7 mb-1">
        {weekdayNames(locale).map((label) => (
          <div key={label} className="text-center text-xs font-medium text-gray-400 py-1">
            {label}
          </div>
        ))}
      </div>

      {/* Day cells */}
      <div className="grid grid-cols-7">
        {cells.map((cell, idx) => {
          // Empty placeholder cell
          if (!cell.isCurrentMonth) {
            return <div key={idx} className="w-9 h-9" />;
          }

          const isPast = isBeforeToday(cell.dateStr) && !isSameDay(cell.dateStr, today);
          const isToday = isSameDay(cell.dateStr, today);
          const isCheckIn = checkIn ? isSameDay(cell.dateStr, checkIn) : false;
          const isCheckOut = checkOut ? isSameDay(cell.dateStr, checkOut) : false;
          const isSelected = isCheckIn || isCheckOut;
          const isInRange =
            checkIn && rangeEnd && !isBeforeDate(rangeEnd, checkIn)
              ? isBetween(cell.dateStr, checkIn, rangeEnd)
              : false;

          return (
            <div
              key={idx}
              className={`relative flex items-center justify-center ${
                isInRange ? "bg-primary-50" : ""
              } ${isCheckIn ? "rounded-l-full bg-primary-50" : ""} ${
                isCheckOut ||
                (checkIn && !checkOut && hoverDate && isSameDay(cell.dateStr, hoverDate))
                  ? "rounded-r-full bg-primary-50"
                  : ""
              }`}
            >
              <button
                type="button"
                disabled={isPast}
                aria-disabled={isPast}
                aria-label={formatDay(cell.dateStr, locale, {
                  weekday: "long",
                  day: "numeric",
                  month: "long",
                  year: "numeric",
                })}
                onClick={() => onDayClick(cell.dateStr)}
                onMouseEnter={() => onDayHover(cell.dateStr)}
                onMouseLeave={() => onDayHover(null)}
                className={`w-full max-w-9 aspect-square flex items-center justify-center text-sm rounded-full transition-colors relative z-10 ${
                  isPast
                    ? "text-gray-300 cursor-default line-through decoration-gray-400"
                    : isSelected
                      ? "bg-primary-600 text-white font-bold"
                      : isToday
                        ? "border-2 border-primary-400 text-primary-700 font-semibold"
                        : "text-gray-800 hover:bg-primary-100 cursor-pointer font-medium"
                }`}
              >
                {cell.day}
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export default function DatePickerCalendar({
  open,
  onClose,
  checkIn,
  checkOut,
  onSelect,
}: DatePickerCalendarProps) {
  const ref = useRef<HTMLDivElement>(null);
  const locale = useLocale();
  const t = useTranslations("calendar");
  const tHome = useTranslations("home");
  const tCommon = useTranslations("common");
  const [hoverDate, setHoverDate] = useState<string | null>(null);
  const [selectionState, setSelectionState] = useState<"selectCheckIn" | "selectCheckOut">(
    checkIn ? "selectCheckOut" : "selectCheckIn",
  );
  const [tempCheckIn, setTempCheckIn] = useState<string | null>(checkIn);
  const [tempCheckOut, setTempCheckOut] = useState<string | null>(checkOut);

  // Calendar months
  const now = new Date();
  const [baseMonth, setBaseMonth] = useState(now.getMonth());
  const [baseYear, setBaseYear] = useState(now.getFullYear());

  const secondMonth = baseMonth === 11 ? 0 : baseMonth + 1;
  const secondYear = baseMonth === 11 ? baseYear + 1 : baseYear;

  // Reset temp state and navigate to correct month when opening
  useEffect(() => {
    if (open) {
      setTempCheckIn(checkIn);
      setTempCheckOut(checkOut);
      setSelectionState(
        checkIn && checkOut ? "selectCheckIn" : checkIn ? "selectCheckOut" : "selectCheckIn",
      );
      // Navigate calendar to the check-in month (or current month if no check-in)
      if (checkIn) {
        const d = new Date(checkIn);
        setBaseMonth(d.getMonth());
        setBaseYear(d.getFullYear());
      } else {
        const now = new Date();
        setBaseMonth(now.getMonth());
        setBaseYear(now.getFullYear());
      }
    }
  }, [open, checkIn, checkOut]);

  // Click outside to close
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        onClose();
      }
    };
    if (open) document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [open, onClose]);

  if (!open) return null;

  const handleDayClick = (date: string) => {
    if (selectionState === "selectCheckIn") {
      setTempCheckIn(date);
      setTempCheckOut(null);
      setSelectionState("selectCheckOut");
    } else {
      // If clicked date is before or equal to check-in, restart selection.
      // Same-day check-in/check-out (0 nights) is not allowed.
      if (tempCheckIn && (date === tempCheckIn || isBeforeDate(date, tempCheckIn))) {
        setTempCheckIn(date);
        setTempCheckOut(null);
        setSelectionState("selectCheckOut");
      } else {
        setTempCheckOut(date);
        if (tempCheckIn) {
          onSelect(tempCheckIn, date);
          onClose();
        }
      }
    }
  };

  const handlePrev = () => {
    const now = new Date();
    const currentMonth = now.getMonth();
    const currentYear = now.getFullYear();
    // Don't navigate before current month
    if (baseYear === currentYear && baseMonth === currentMonth) return;
    if (baseMonth === 0) {
      setBaseMonth(11);
      setBaseYear(baseYear - 1);
    } else {
      setBaseMonth(baseMonth - 1);
    }
  };

  const handleNext = () => {
    if (baseMonth === 11) {
      setBaseMonth(0);
      setBaseYear(baseYear + 1);
    } else {
      setBaseMonth(baseMonth + 1);
    }
  };

  // Calculate nights for summary
  const nights =
    tempCheckIn && tempCheckOut
      ? Math.ceil(
          (new Date(tempCheckOut).getTime() - new Date(tempCheckIn).getTime()) /
            (1000 * 60 * 60 * 24),
        )
      : 0;

  const formatSummaryDate = (date: string) =>
    formatDay(date, locale, { day: "numeric", month: "short", year: "numeric" });

  const monthGridProps = {
    checkIn: tempCheckIn,
    checkOut: tempCheckOut,
    hoverDate: selectionState === "selectCheckOut" ? hoverDate : null,
    onDayClick: handleDayClick,
    onDayHover: setHoverDate,
  };

  return (
    <div
      ref={ref}
      className="absolute -left-4 md:left-0 top-full mt-3 bg-white rounded-2xl shadow-2xl border border-gray-100 p-4 md:p-6 z-50 w-[calc(100vw-2rem)] md:w-[640px]"
    >
      {/* Header */}
      <div className="mb-4">
        <h3 className="text-base font-bold text-gray-900">{t("title")}</h3>
        <p className="text-sm text-gray-500">{t("note")}</p>
      </div>

      {/* Mobile nav bar */}
      <div className="flex md:hidden items-center justify-between mb-3">
        <button
          aria-label={t("previousMonth")}
          onClick={handlePrev}
          className="p-1.5 rounded-full border border-gray-200 hover:bg-gray-50 transition-colors flex-shrink-0"
        >
          <svg
            className="w-4 h-4 text-gray-600"
            fill="none"
            stroke="currentColor"
            viewBox="0 0 24 24"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2}
              d="M15 19l-7-7 7-7"
            />
          </svg>
        </button>
        <button
          aria-label={t("nextMonth")}
          onClick={handleNext}
          className="p-1.5 rounded-full border border-gray-200 hover:bg-gray-50 transition-colors flex-shrink-0"
        >
          <svg
            className="w-4 h-4 text-gray-600"
            fill="none"
            stroke="currentColor"
            viewBox="0 0 24 24"
          >
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
          </svg>
        </button>
      </div>

      {/* Navigation + Calendars */}
      <div className="flex items-start md:gap-6">
        {/* Prev button - desktop only */}
        <button
          aria-label={t("previousMonth")}
          onClick={handlePrev}
          className="hidden md:block mt-1 p-1.5 rounded-full border border-gray-200 hover:bg-gray-50 transition-colors flex-shrink-0"
        >
          <svg
            className="w-4 h-4 text-gray-600"
            fill="none"
            stroke="currentColor"
            viewBox="0 0 24 24"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2}
              d="M15 19l-7-7 7-7"
            />
          </svg>
        </button>

        {/* Two month grids */}
        <div className="flex-1 min-w-0 grid grid-cols-1 md:grid-cols-2 gap-4 md:gap-6">
          <MonthGrid year={baseYear} month={baseMonth} {...monthGridProps} />
          <MonthGrid year={secondYear} month={secondMonth} {...monthGridProps} />
        </div>

        {/* Next button - desktop only */}
        <button
          aria-label={t("nextMonth")}
          onClick={handleNext}
          className="hidden md:block mt-1 p-1.5 rounded-full border border-gray-200 hover:bg-gray-50 transition-colors flex-shrink-0"
        >
          <svg
            className="w-4 h-4 text-gray-600"
            fill="none"
            stroke="currentColor"
            viewBox="0 0 24 24"
          >
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
          </svg>
        </button>
      </div>

      {/* Summary bar */}
      {tempCheckIn && (
        <div className="mt-5 pt-4 border-t border-gray-100 flex items-center gap-3">
          <div className="w-10 h-10 rounded-full bg-primary-50 flex items-center justify-center flex-shrink-0">
            <svg
              className="w-5 h-5 text-primary-600"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z"
              />
            </svg>
          </div>
          <div>
            <p className="text-xs font-medium text-gray-500 uppercase tracking-wide">
              {tHome("yourStay")}
            </p>
            <p className="text-sm font-semibold text-gray-900">
              {formatSummaryDate(tempCheckIn)}
              {tempCheckOut && ` — ${formatSummaryDate(tempCheckOut)}`}
            </p>
            {nights > 0 && (
              <p className="text-xs text-gray-500">{tCommon("nights", { count: nights })}</p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
