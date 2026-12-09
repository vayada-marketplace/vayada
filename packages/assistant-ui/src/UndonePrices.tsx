"use client";

import { useEffect, useId, useState } from "react";
import { ChevronDownIcon } from "@heroicons/react/24/outline";
import { PlainText } from "@vayada/web-security/plain-text";

import type { AssistantApi, PriceNames, UndoView } from "./assistantApi";
import { fill, type ChangeMessages } from "./assistantMessages";
import { keptPricesView } from "./keptPricesView";
import { undonePricesText } from "./undoText";

/**
 * An undone bulk price change (VAY-2641 design page §2): how many prices came back, the ones that
 * stayed as someone set them since behind "See the 12 that stay" (room, rate, night, price now),
 * and that prices have no Redo. The names are read when the list is first opened.
 */
export function UndonePrices({
  api,
  propertyId,
  undo,
  time,
  m,
  locale,
}: {
  api: AssistantApi;
  propertyId: string;
  undo: UndoView & { prices: NonNullable<UndoView["prices"]> };
  time: string;
  m: ChangeMessages;
  locale: string;
}) {
  const prices = undo.prices;
  const [open, setOpen] = useState(false);
  // undefined: not read yet; null: couldn't be read (the list shows "–" for names).
  const [names, setNames] = useState<PriceNames | null | undefined>(undefined);
  const id = useId();
  useEffect(() => {
    if (!open || names !== undefined) return;
    let live = true;
    api.priceNames(propertyId).then(
      (read) => live && setNames(read),
      () => live && setNames(null),
    );
    return () => {
      live = false;
    };
  }, [api, names, open, propertyId]);
  const one = prices.kept === 1;
  const count = String(prices.kept);
  const view = open && names !== undefined ? keptPricesView(prices, names, m, locale) : null;
  return (
    <>
      <p className="mt-1 text-sm text-gray-600">{undonePricesText(prices, undo.what, time, m)}</p>
      {prices.kept > 0 && (
        <div className="mt-2">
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
            {open
              ? one
                ? m.hideKeptOne
                : fill(m.hideKept, { count })
              : one
                ? m.seeKeptOne
                : fill(m.seeKept, { count })}
          </button>
          {open && !view && (
            <p id={id} role="status" className="mt-2 text-[13px] text-gray-500">
              {m.loading}
            </p>
          )}
          {view && (
            <div id={id} className="mt-2 overflow-x-auto rounded-lg border border-gray-200">
              <table className="w-full text-[13px]">
                <thead>
                  <tr className="bg-gray-50 text-left text-gray-500">
                    <th scope="col" className="px-2.5 py-1 font-medium">
                      {m.keptRoom}
                    </th>
                    <th scope="col" className="px-2.5 py-1 font-medium">
                      {m.keptRate}
                    </th>
                    <th scope="col" className="px-2.5 py-1 font-medium">
                      {m.night}
                    </th>
                    <th scope="col" className="px-2.5 py-1 font-medium">
                      {m.keptNow}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100 text-gray-900">
                  {view.rows.map((row, index) => (
                    <tr key={index}>
                      <td className="px-2.5 py-1">
                        <PlainText text={row.room} />
                      </td>
                      <td className="px-2.5 py-1">
                        <PlainText text={row.rate} />
                      </td>
                      <td className="whitespace-nowrap px-2.5 py-1">{row.night}</td>
                      <td className="whitespace-nowrap px-2.5 py-1 tabular-nums">{row.now}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {view.more && <p className="px-2.5 py-1 text-[13px] text-gray-500">{view.more}</p>}
            </div>
          )}
        </div>
      )}
      <p className="mt-2 text-xs text-gray-500">{m.pricesNoRedo}</p>
    </>
  );
}
