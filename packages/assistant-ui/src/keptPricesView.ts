import type { PriceNames, UndoPrices } from "./assistantApi";
import { fill, type ChangeMessages } from "./assistantMessages";
import { nightText, priceText } from "./priceTableView";

/**
 * The prices an Undo left as someone set them since (VAY-2641 design page §2), as the card lists
 * them: room, rate, night and what it is now. Names come from the room types the person may read;
 * "–" where one can't be named (gone, or not read).
 */
export type KeptPricesView = {
  rows: { room: string; rate: string; night: string; now: string }[];
  /** "… 8 more" when the Undo kept more than it lists; null otherwise. */
  more: string | null;
};

const NONE = "–";

export function keptPricesView(
  prices: UndoPrices,
  names: PriceNames | null,
  m: ChangeMessages,
  locale: string,
): KeptPricesView {
  const money =
    prices.currency !== undefined && prices.scale !== undefined
      ? { currency: prices.currency, scale: prices.scale }
      : null;
  const rows = prices.keptCells.map((cell) => {
    const room = cell.roomTypeId.toLowerCase();
    const now =
      cell.kind === "min_stay"
        ? cell.nowNights === undefined
          ? NONE
          : cell.nowNights === 1
            ? m.keptMinStayOne
            : fill(m.keptMinStay, { count: String(cell.nowNights) })
        : cell.nowMinor !== undefined && money
          ? priceText(cell.nowMinor, money, locale)
          : NONE;
    return {
      room: names?.rooms.get(room) ?? NONE,
      rate: names?.rates.get(`${room}|${cell.offerId}`) ?? NONE,
      night: nightText(cell.date, locale),
      now,
    };
  });
  const more = prices.kept - rows.length;
  return { rows, more: more > 0 ? fill(m.keptMore, { count: String(more) }) : null };
}
