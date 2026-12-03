// Date helpers for the combined actions (VAY-2509): plain YYYY-MM-DD days in UTC, as the PMS
// stores stay dates.
import { z } from "zod";

const DAY_MS = 86_400_000;

export const isoDate = z.iso.date();

export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/** Nights from `from` to `to`, both included (to - from + 1). */
export function nightsIncluded(from: unknown, to: unknown): number {
  return (Date.parse(String(to)) - Date.parse(String(from))) / DAY_MS + 1;
}

/** Every day from `from` through `to`. */
export function eachDay(from: string, to: string): string[] {
  const days: string[] = [];
  for (let day = from; day <= to; day = addDays(day, 1)) days.push(day);
  return days;
}

/** The same day a year earlier (29 Feb becomes 1 Mar). */
export function aYearEarlier(date: string): string {
  const day = new Date(`${date}T00:00:00Z`);
  day.setUTCFullYear(day.getUTCFullYear() - 1);
  return day.toISOString().slice(0, 10);
}

/** A check for an inclusive `from`-`to` range of at most `max` nights. */
export function rangeCheck(max: number) {
  return ({ from, to }: Record<string, unknown>): string | null => {
    const nights = nightsIncluded(from, to);
    if (!(nights >= 1)) return "to must be on or after from";
    return nights > max ? `ask for at most ${max} nights` : null;
  };
}

/** A season's "MM-DD" range, which may run over the new year, holds this day. */
export function inSeason(date: string, from: string, through: string): boolean {
  const day = date.slice(5);
  return from <= through ? day >= from && day <= through : day >= from || day <= through;
}
