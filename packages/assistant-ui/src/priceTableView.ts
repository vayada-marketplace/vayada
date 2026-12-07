import type { ChangeCardPriceCell, ChangeCardPriceTable, PriceKeptReason } from "./assistantApi";
import { dateLocale, fill, type ChangeMessages } from "./assistantMessages";

/**
 * A bulk price change's table of every price (VAY-2526 design page §2; decision 257), written in
 * the person's language: per room type, a column per rate and a row per night. A night where every
 * rate stays for one reason is one greyed line with why ("Own price, kept · €220 / €198"); a price
 * that stays on a night where others change says why on its own ("€288 · closed").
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
    rates: readonly string[];
    rows: {
      date: string;
      /** "Sun 20 Dec" */
      night: string;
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

const isKept = (
  cell: ChangeCardPriceCell,
): cell is Extract<ChangeCardPriceCell, { kept: PriceKeptReason }> => "kept" in cell;

export function priceTableView(
  table: ChangeCardPriceTable,
  m: ChangeMessages,
  locale: string,
): PriceTableView {
  const money = moneyWriter(table, locale);
  const night = nightWriter(locale);
  let count = 0;
  const rooms = table.rooms.map((room) => {
    let changed = 0;
    let total = 0;
    const rows = room.rows.map((row) => {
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
          night: night(row.date),
          kept: reason === "closed" ? why : `${why} · ${prices.join(" / ")}`,
          cells: [],
        };
      }
      return {
        date: row.date,
        night: night(row.date),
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
    count += total;
    return {
      name: room.name,
      changes: fill(changed === 1 ? m.roomPriceChangesOne : m.roomPricesChange, {
        changed: String(changed),
        total: String(total),
      }),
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
