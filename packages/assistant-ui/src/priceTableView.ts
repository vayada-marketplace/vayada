import type { ChangeCardPriceCell, ChangeCardPriceTable, PriceKeptReason } from "./assistantApi";
import { dateLocale, fill, type ChangeMessages } from "./assistantMessages";

/**
 * A bulk price change's table of every price (VAY-2526 design page §2; decision 257), written in
 * the person's language: per room type, a column per rate and a row per night. A night where every
 * rate stays for one reason is one greyed line with why ("Own price, kept · €220 / €198"); a price
 * that stays on a night where others change says why on its own ("€288 · closed").
 * VAY-2641 (decision 273, table B): nights in a row with the same prices share one row ("Fri 1 Jan
 * – Sat 2 Jan (2)"), so 90 nights become a few dozen rows; every price is still there.
 */

export type PriceTableView = {
  /** Every price in the table. */
  count: number;
  /** "See all 28 prices" */
  show: string;
  rooms: {
    name: string;
    /** "26 of 28 change" */
    changes: string;
    /** The first rate's prices, before and after: "Flexible €140–€200 → €151–€216"; or null. */
    range: string | null;
    rates: readonly string[];
    rows: {
      /** The first night of the row, and its last (the same for one night). */
      date: string;
      through: string;
      /** "Sun 20 Dec", or "Fri 1 Jan – Sat 2 Jan" for nights in a row with the same prices. */
      night: string;
      /** How many nights the row stands for. */
      nights: number;
      /** The whole night stays as it is: one line across the rates, with why. */
      kept: string | null;
      cells: { text: string; kept: boolean }[];
    }[];
  }[];
};

/** Why a whole night stays: "Own price, kept". */
const KEPT: Record<PriceKeptReason, keyof ChangeMessages> = {
  own_price: "keptOwnPrice",
  closed: "keptClosed",
  guest_pricing: "keptGuestPricing",
  same_price: "keptSamePrice",
};
/** Why one price stays, next to it: "€288 · closed". */
const KEPT_CELL: Record<PriceKeptReason, keyof ChangeMessages> = {
  own_price: "keptCellOwnPrice",
  closed: "keptCellClosed",
  guest_pricing: "keptCellGuestPricing",
  same_price: "keptCellSamePrice",
};

/** "€161", "€144.90": cents only when there are any. One formatter per number of cents digits. */
function moneyWriter(
  table: Pick<ChangeCardPriceTable, "currency" | "scale">,
  locale: string,
): (minor: string) => string {
  const formats = new Map<number, Intl.NumberFormat | null>();
  const formatFor = (digits: number) => {
    if (!formats.has(digits)) {
      try {
        formats.set(
          digits,
          new Intl.NumberFormat(dateLocale(locale), {
            style: "currency",
            currency: table.currency,
            minimumFractionDigits: digits,
            maximumFractionDigits: digits,
          }),
        );
      } catch {
        formats.set(digits, null);
      }
    }
    return formats.get(digits) ?? null;
  };
  return (minor) => {
    // Minor units as a string: whole when its last `scale` digits are zeros.
    const digits = table.scale > 0 && /[1-9]/.test(minor.slice(-table.scale)) ? table.scale : 0;
    const value = Number(minor) / 10 ** table.scale;
    return formatFor(digits)?.format(value) ?? `${table.currency} ${value.toFixed(digits)}`;
  };
}

export function priceText(
  minor: string,
  table: Pick<ChangeCardPriceTable, "currency" | "scale">,
  locale: string,
): string {
  return moneyWriter(table, locale)(minor);
}

function nightWriter(locale: string): (date: string) => string {
  const format = new Intl.DateTimeFormat(dateLocale(locale), {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });
  return (date) => {
    const day = new Date(`${date}T00:00:00Z`);
    return Number.isNaN(day.getTime()) ? date : format.format(day);
  };
}

/** "Sun 20 Dec" for 2026-12-20, whatever the device's time zone. */
export function nightText(date: string, locale: string): string {
  return nightWriter(locale)(date);
}

/** "Fri 1 Jan – Sat 2 Jan": the first and the last of nights in a row. */
function nightsWriter(locale: string): (from: string, through: string) => string {
  const format = new Intl.DateTimeFormat(dateLocale(locale), {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });
  const one = nightWriter(locale);
  return (from, through) => {
    const first = new Date(`${from}T00:00:00Z`);
    const last = new Date(`${through}T00:00:00Z`);
    if (Number.isNaN(first.getTime()) || Number.isNaN(last.getTime()))
      return `${from} – ${through}`;
    // ICU puts thin spaces around the dash: plain ones read (and search) the same everywhere.
    return typeof format.formatRange === "function"
      ? format.formatRange(first, last).replace(/[\u2009\u202f]/g, " ")
      : `${one(from)} – ${one(through)}`;
  };
}

const nextDay = (date: string) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

const isKept = (
  cell: ChangeCardPriceCell,
): cell is Extract<ChangeCardPriceCell, { kept: PriceKeptReason }> => "kept" in cell;

type Row = PriceTableView["rooms"][number]["rows"][number];

/** Two rows that read the same, cell by cell. */
const sameRow = (a: Row, b: Row) =>
  a.kept === b.kept &&
  a.cells.length === b.cells.length &&
  a.cells.every((cell, i) => cell.text === b.cells[i]!.text && cell.kept === b.cells[i]!.kept);

export function priceTableView(
  table: ChangeCardPriceTable,
  m: ChangeMessages,
  locale: string,
): PriceTableView {
  const money = moneyWriter(table, locale);
  const night = nightWriter(locale);
  const nights = nightsWriter(locale);
  let count = 0;
  const rooms = table.rooms.map((room) => {
    let changed = 0;
    let total = 0;
    // The first rate's changed prices: its range before and after.
    let range: { fromLow: bigint; fromHigh: bigint; toLow: bigint; toHigh: bigint } | null = null;
    for (const row of room.rows) {
      const cell = row.cells[0];
      if (!cell || isKept(cell)) continue;
      const from = BigInt(cell.fromMinor);
      const to = BigInt(cell.toMinor);
      range = range
        ? {
            fromLow: from < range.fromLow ? from : range.fromLow,
            fromHigh: from > range.fromHigh ? from : range.fromHigh,
            toLow: to < range.toLow ? to : range.toLow,
            toHigh: to > range.toHigh ? to : range.toHigh,
          }
        : { fromLow: from, fromHigh: from, toLow: to, toHigh: to };
    }
    const span = (low: bigint, high: bigint) =>
      low === high ? money(String(low)) : `${money(String(low))}–${money(String(high))}`;
    const each: Row[] = room.rows.map((row): Row => {
      const present = row.cells.filter((cell): cell is ChangeCardPriceCell => cell !== null);
      total += present.length;
      changed += present.filter((cell) => !isKept(cell)).length;
      const reasons = new Set(present.map((cell) => (isKept(cell) ? cell.kept : null)));
      const [reason] = Array.from(reasons);
      // The whole night stays, for one reason, and every rate has a price: one line. With a rate
      // that has no price that night, its column stays so no price lands under the wrong rate.
      if (reasons.size === 1 && reason && present.length === row.cells.length) {
        const prices = present.map((cell) => money(isKept(cell) ? cell.priceMinor : cell.toMinor));
        const why = m[KEPT[reason]];
        return {
          date: row.date,
          through: row.date,
          night: night(row.date),
          nights: 1,
          kept: reason === "closed" ? why : `${why} · ${prices.join(" / ")}`,
          cells: [],
        };
      }
      return {
        date: row.date,
        through: row.date,
        night: night(row.date),
        nights: 1,
        kept: null,
        cells: row.cells.map((cell) =>
          cell === null
            ? { text: "–", kept: true }
            : isKept(cell)
              ? { text: `${money(cell.priceMinor)} · ${m[KEPT_CELL[cell.kept]]}`, kept: true }
              : { text: `${money(cell.fromMinor)} → ${money(cell.toMinor)}`, kept: false },
        ),
      };
    });
    // Nights in a row that read the same share one row.
    const rows: Row[] = [];
    for (const row of each) {
      const last = rows.at(-1);
      if (last && nextDay(last.through) === row.date && sameRow(last, row)) {
        last.through = row.date;
        last.nights += 1;
        last.night = nights(last.date, last.through);
      } else {
        rows.push({ ...row });
      }
    }
    count += total;
    return {
      name: room.name,
      changes: fill(changed === 1 ? m.roomPriceChangesOne : m.roomPricesChange, {
        changed: String(changed),
        total: String(total),
      }),
      range:
        range && room.rates[0]
          ? `${room.rates[0]} ${span(range.fromLow, range.fromHigh)} → ${span(range.toLow, range.toHigh)}`
          : null,
      rates: room.rates,
      rows,
    };
  });
  return {
    count,
    show: count === 1 ? m.seeOnePrice : fill(m.seeAllPrices, { count: String(count) }),
    rooms,
  };
}
