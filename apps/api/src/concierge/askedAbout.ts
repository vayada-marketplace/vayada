/**
 * VAY-2552: what the guest asked about, for the handover email's "Asked about" line and the bell's
 * meta (approved design page "Concierge alerts for hotels"). Read from the conversation's request,
 * where Concierge keeps the dates and guests it read (VAY-2544), defensively: anything it doesn't
 * recognise is left out. Null when it knows neither the dates nor the guests.
 */
export type AskedAbout = {
  checkIn: string | null;
  checkOut: string | null;
  /** "a week in March": the month (YYYY-MM) and the nights, without dates. */
  month: string | null;
  nights: number | null;
  adults: number | null;
  children: number | null;
  /** Everyone together ("a family of 5") while it isn't known how many are children. */
  guests: number | null;
};

const record = (v: unknown) =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
const int = (v: unknown, max: number) =>
  typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= max ? v : null;
/** A real calendar day (not "2027-02-30"), as YYYY-MM-DD. */
const day = (v: unknown): v is string => {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const date = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === v;
};
const yearMonth = (v: unknown): v is string =>
  typeof v === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(v);

/** Concierge's limits end a chat on the request before the guest's last message: not shown. */
const LIMITS = new Set(["limit_offers", "limit_guest_day", "limit_hotel_day"]);

export function askedAbout(request: unknown, reason: string | null = null): AskedAbout | null {
  const r = record(request);
  if (!r || (reason !== null && LIMITS.has(reason))) return null;
  const stay = record(r.stay);
  const exact = stay && day(stay.checkIn) && day(stay.checkOut) && stay.checkOut > stay.checkIn;
  const month = !exact && stay && yearMonth(stay.month) ? stay.month : null;
  const nights = month ? int(stay!.nights, 30) : null;
  const children = int(r.children, 10);
  const total = int(r.total, 30);
  const named = int(r.adults, 30);
  // Adults as named; or everyone together less the children, once those are known.
  const adults =
    named ??
    (total !== null && children !== null && total - children >= 1 ? total - children : null);
  const guests = named === null && children === null && total !== null && total >= 1 ? total : null;
  const asked: AskedAbout = {
    checkIn: exact ? (stay!.checkIn as string) : null,
    checkOut: exact ? (stay!.checkOut as string) : null,
    month: month && nights ? month : null,
    nights: month && nights ? nights : null,
    adults: adults && adults >= 1 ? adults : null,
    children: adults && adults >= 1 && children ? children : null,
    guests,
  };
  return asked.checkIn || asked.month || asked.adults || asked.guests ? asked : null;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const format = (iso: string, options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", ...options }).format(
    new Date(`${iso}T00:00:00Z`),
  );

/** "2–6 Jan · 2 adults", "7 nights in March · 2 adults, 1 child", "5 guests", as the design page
 * writes it. */
export function askedAboutText(asked: AskedAbout): string {
  const parts: string[] = [];
  if (asked.checkIn && asked.checkOut)
    parts.push(
      asked.checkIn.slice(0, 7) === asked.checkOut.slice(0, 7)
        ? `${format(asked.checkIn, { day: "numeric" })}–${format(asked.checkOut, { day: "numeric", month: "short" })}`
        : `${format(asked.checkIn, { day: "numeric", month: "short" })}–${format(asked.checkOut, { day: "numeric", month: "short" })}`,
    );
  else if (asked.month && asked.nights)
    parts.push(
      `${plural(asked.nights, "night", "nights")} in ${format(`${asked.month}-01`, { month: "long" })}`,
    );
  if (asked.adults)
    parts.push(
      [
        plural(asked.adults, "adult", "adults"),
        ...(asked.children ? [plural(asked.children, "child", "children")] : []),
      ].join(", "),
    );
  else if (asked.guests) parts.push(plural(asked.guests, "guest", "guests"));
  return parts.join(" · ");
}
