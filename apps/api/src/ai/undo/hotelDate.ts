// A hotel's own clock (VAY-2559): the date Undo counts nights from, and the daily email's day
// and times. Without a valid time zone, UTC.

/** The hotel's calendar day and clock at an instant. */
export function hotelClock(
  at: Date,
  timeZone: string,
): { date: string; hour: number; time: string } {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(at)
      .map((part) => [part.type, part.value]),
  );
  return {
    date: `${parts["year"]}-${parts["month"]}-${parts["day"]}`,
    hour: Number(parts["hour"]),
    time: `${parts["hour"]}:${parts["minute"]}`,
  };
}

/** A time zone Intl knows, else UTC. */
export function validTimeZone(value: string | null | undefined): string {
  if (!value?.trim()) return "UTC";
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone: value.trim() });
    return value.trim();
  } catch {
    return "UTC";
  }
}

/** Today on the hotel's calendar. */
export function hotelToday(at: Date, timeZone: string | null | undefined): string {
  return hotelClock(at, validTimeZone(timeZone)).date;
}
