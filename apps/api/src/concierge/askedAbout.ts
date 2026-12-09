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
};

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const record = (v: unknown) =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
const int = (v: unknown, max: number) =>
  typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= max ? v : null;

export function askedAbout(request: unknown): AskedAbout | null {
  const r = record(request);
  if (!r) return null;
  const stay = record(r.stay);
  const exact =
    stay &&
    typeof stay.checkIn === "string" &&
    DAY.test(stay.checkIn) &&
    typeof stay.checkOut === "string" &&
    DAY.test(stay.checkOut) &&
    stay.checkOut > stay.checkIn;
  const month =
    !exact && stay && typeof stay.month === "string" && /^\d{4}-\d{2}$/.test(stay.month)
      ? stay.month
      : null;
  const nights = month ? int(stay!.nights, 30) : null;
  const children = int(r.children, 10);
  const total = int(r.total, 30);
  const named = int(r.adults, 30);
  const adults =
    named ?? (total !== null && total - (children ?? 0) >= 1 ? total - (children ?? 0) : null);
  const asked: AskedAbout = {
    checkIn: exact ? (stay!.checkIn as string) : null,
    checkOut: exact ? (stay!.checkOut as string) : null,
    month: month && nights ? month : null,
    nights: month && nights ? nights : null,
    adults: adults && adults >= 1 ? adults : null,
    children: adults && adults >= 1 && children ? children : null,
  };
  return asked.checkIn || asked.month || asked.adults ? asked : null;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const day = (iso: string, options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", ...options }).format(
    new Date(`${iso}T00:00:00Z`),
  );

/** "2–6 Jan · 2 adults", "7 nights in March · 2 adults, 1 child", as the design page writes it. */
export function askedAboutText(asked: AskedAbout): string {
  const parts: string[] = [];
  if (asked.checkIn && asked.checkOut)
    parts.push(
      asked.checkIn.slice(0, 7) === asked.checkOut.slice(0, 7)
        ? `${day(asked.checkIn, { day: "numeric" })}–${day(asked.checkOut, { day: "numeric", month: "short" })}`
        : `${day(asked.checkIn, { day: "numeric", month: "short" })}–${day(asked.checkOut, { day: "numeric", month: "short" })}`,
    );
  else if (asked.month && asked.nights)
    parts.push(
      `${plural(asked.nights, "night", "nights")} in ${day(`${asked.month}-01`, { month: "long" })}`,
    );
  if (asked.adults)
    parts.push(
      [
        plural(asked.adults, "adult", "adults"),
        ...(asked.children ? [plural(asked.children, "child", "children")] : []),
      ].join(", "),
    );
  return parts.join(" · ");
}
