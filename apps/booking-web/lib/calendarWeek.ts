/**
 * Each booking page language's week on the date calendar (VAY-2678): the day it starts on
 * (0 = Sunday) and the days' short names from Sunday. Fixed here, as the standard locale data
 * (CLDR) has them: not every browser can tell the first day itself.
 */
const WEEKS: Record<string, { first: number; names: readonly string[] }> = {
  en: { first: 0, names: ["SU", "MO", "TU", "WE", "TH", "FR", "SA"] },
  de: { first: 1, names: ["SO", "MO", "DI", "MI", "DO", "FR", "SA"] },
  es: { first: 1, names: ["DO", "LU", "MA", "MI", "JU", "VI", "SÁ"] },
  fr: { first: 1, names: ["DI", "LU", "MA", "ME", "JE", "VE", "SA"] },
  id: { first: 0, names: ["MIN", "SEN", "SEL", "RAB", "KAM", "JUM", "SAB"] },
  nl: { first: 1, names: ["ZO", "MA", "DI", "WO", "DO", "VR", "ZA"] },
};

const week = (locale: string) => WEEKS[locale] ?? WEEKS.en!;

/** The week's short day names, in the order the calendar shows them. */
export function weekdayNames(locale: string): string[] {
  const { first, names } = week(locale);
  return names.map((_, index) => names[(index + first) % 7]!);
}

/** The empty places before a month's first day: 0 when the month starts on the week's first day. */
export function daysBeforeMonth(locale: string, year: number, month: number): number {
  return (new Date(year, month, 1).getDay() - week(locale).first + 7) % 7;
}
