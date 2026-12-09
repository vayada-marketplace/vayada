"use client";

import { Fragment, useId, useMemo, useState } from "react";
import { ChevronDownIcon } from "@heroicons/react/24/outline";
import { PlainText, toPlainText } from "@vayada/web-security/plain-text";

import type { ChangeCardPriceTable } from "./assistantApi";
import type { ChangeMessages } from "./assistantMessages";
import { priceTableView, type PriceTableView } from "./priceTableView";

/**
 * "See all 28 prices": a bulk price change's every price, folded out inside the card (VAY-2526
 * design page §2: a table per room type; VAY-2641 table B: nights in a row with the same prices
 * share a row). Nights that stay as they are sit in place, greyed, with why. Closed at first; the
 * card's facts above already sum it up.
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

/**
 * The folded-out tables, one box per room type, each named by its room type (VAY-2641, decision
 * 273): the first is open; opening another closes it, so the card shows one room type's prices
 * at a time. Each box's header says how many of its prices change and the first rate's range.
 */
export function PriceTableRooms({
  id,
  view,
  m,
}: {
  id: string;
  view: PriceTableView;
  m: ChangeMessages;
}) {
  const [openRoom, setOpenRoom] = useState<number | null>(0);
  return (
    <div id={id} className="mt-2 space-y-2">
      {view.rooms.map((room, index) => {
        const open = openRoom === index;
        const body = `${id}-room-${index}-prices`;
        return (
          <div key={index} className="overflow-hidden rounded-lg border border-gray-200">
            <button
              type="button"
              aria-expanded={open}
              aria-controls={body}
              onClick={() => setOpenRoom(open ? null : index)}
              className="flex w-full items-start justify-between gap-2 bg-gray-50 px-2.5 py-1.5 text-left text-[13px]"
            >
              <span className="min-w-0">
                {/* Text only inside the button: names as plain text, never markup. */}
                <span
                  id={`${id}-room-${index}`}
                  dir="auto"
                  className="block font-semibold text-gray-900 [overflow-wrap:anywhere]"
                >
                  {toPlainText(room.name)}
                </span>
                {room.range && (
                  <span dir="auto" className="block text-gray-600 [overflow-wrap:anywhere]">
                    {/* A price range never breaks after its dash ("€151–" / "€184"). */}
                    {toPlainText(room.range)
                      .split(" ")
                      .map((word, at) => (
                        <Fragment key={at}>
                          {at > 0 && " "}
                          {word.includes("–") ? (
                            <span className="whitespace-nowrap">{word}</span>
                          ) : (
                            word
                          )}
                        </Fragment>
                      ))}
                  </span>
                )}
              </span>
              <span className="flex shrink-0 items-center gap-1 text-gray-500">
                {room.changes}
                <ChevronDownIcon
                  className={`h-4 w-4 transition-transform ${open ? "rotate-180" : ""}`}
                  aria-hidden="true"
                />
              </span>
            </button>
            {open && (
              <div id={body} className="overflow-x-auto">
                <table aria-labelledby={`${id}-room-${index}`} className="w-full text-[13px]">
                  <thead>
                    <tr className="text-left text-gray-500">
                      <th scope="col" className="px-2.5 py-1 font-medium">
                        {m.nights}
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
                        <th
                          scope="row"
                          className="whitespace-nowrap px-2.5 py-1 text-left font-normal"
                        >
                          {row.night}
                          {row.nights > 1 && <span className="text-gray-500"> ({row.nights})</span>}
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
            )}
          </div>
        );
      })}
    </div>
  );
}
