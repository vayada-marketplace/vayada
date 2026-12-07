"use client";

import { useId, useMemo, useState } from "react";
import { ChevronDownIcon } from "@heroicons/react/24/outline";
import { PlainText } from "@vayada/web-security/plain-text";

import type { ChangeCardPriceTable } from "./assistantApi";
import type { ChangeMessages } from "./assistantMessages";
import { priceTableView, type PriceTableView } from "./priceTableView";

/**
 * "See all 28 prices": a bulk price change's every price, folded out inside the card (VAY-2526
 * design page §2, option A: a table per room type). Nights that stay as they are sit in place,
 * greyed, with why. Closed at first; the card's facts above already sum it up.
 */
export function PriceTable({
  table,
  m,
  locale,
}: {
  table: ChangeCardPriceTable;
  m: ChangeMessages;
  locale: string;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const view = useMemo(() => priceTableView(table, m, locale), [table, m, locale]);
  return (
    <div className="mt-3">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((was) => !was)}
        className="inline-flex items-center gap-1 text-sm font-medium text-primary-700 hover:underline"
      >
        <ChevronDownIcon
          className={`h-4 w-4 transition-transform ${open ? "rotate-180" : ""}`}
          aria-hidden="true"
        />
        {open ? m.hidePrices : view.show}
      </button>
      {open && <PriceTableRooms id={id} view={view} m={m} />}
    </div>
  );
}

/** The folded-out tables, one per room type, each named by its room type. */
export function PriceTableRooms({
  id,
  view,
  m,
}: {
  id: string;
  view: PriceTableView;
  m: ChangeMessages;
}) {
  return (
    <div id={id} className="mt-2 space-y-3">
      {view.rooms.map((room, index) => (
        <div key={index} className="overflow-x-auto rounded-lg border border-gray-200">
          <div className="flex items-baseline justify-between gap-2 bg-gray-50 px-2.5 py-1.5 text-[13px]">
            <span id={`${id}-room-${index}`} className="font-semibold text-gray-900">
              <PlainText text={room.name} />
            </span>
            <span className="shrink-0 text-gray-500">{room.changes}</span>
          </div>
          <table aria-labelledby={`${id}-room-${index}`} className="w-full text-[13px]">
            <thead>
              <tr className="text-left text-gray-500">
                <th scope="col" className="px-2.5 py-1 font-medium">
                  {m.night}
                </th>
                {room.rates.map((rate, column) => (
                  <th key={column} scope="col" className="px-2.5 py-1 font-medium">
                    <PlainText text={rate} />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {room.rows.map((row) => (
                <tr key={row.date} className={row.kept ? "text-gray-500" : "text-gray-900"}>
                  <th scope="row" className="whitespace-nowrap px-2.5 py-1 text-left font-normal">
                    {row.night}
                  </th>
                  {row.kept ? (
                    <td colSpan={room.rates.length} className="px-2.5 py-1">
                      {row.kept}
                    </td>
                  ) : (
                    row.cells.map((cell, column) => (
                      <td
                        key={column}
                        className={`whitespace-nowrap px-2.5 py-1 tabular-nums ${cell.kept ? "text-gray-500" : ""}`}
                      >
                        {cell.text}
                      </td>
                    ))
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
    </div>
  );
}
