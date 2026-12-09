"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowUturnLeftIcon, ArrowUturnRightIcon } from "@heroicons/react/24/outline";
import { PlainText } from "@vayada/web-security/plain-text";

import {
  AssistantUnavailableError,
  createAssistantApi,
  type AiChangeListItem,
  type AiChangeListQuery,
  type AssistantApi,
  type AssistantHttp,
} from "./assistantApi";
import { aiChangesMessagesFor, type AiChangesMessages } from "./aiChangesMessages";
import { fromOf, personOf, statusOf, undoShortNote, whenOf, type Tone } from "./aiChangesText";
import { UndoPricesLines, useUndo } from "./UndoRow";
import { canPressUndo, undoProblemText, undoUntilText, type UndoKind } from "./undoText";

export { aiChangesMessagesFor, type AiChangesMessages } from "./aiChangesMessages";

type Show = NonNullable<AiChangeListQuery["show"]>;
type Loaded = { items: AiChangeListItem[]; nextCursor: string | null; owner: boolean };

const PILL: Record<Tone, string> = {
  green: "bg-green-50 text-green-700",
  amber: "bg-amber-50 text-amber-800",
  grey: "bg-gray-100 text-gray-600",
  red: "bg-red-50 text-red-700",
};
const NOTE: Record<Tone, string> = {
  green: "text-green-700",
  amber: "text-amber-800",
  grey: "text-gray-500",
  red: "text-red-700",
};

/**
 * Settings › AI changes (VAY-2559; decision 254, design page "Undo for AI changes"): what AI did
 * or asked to do in the hotel, newest first. The person the AI acted for and the account's owner
 * may press Undo (one tap); the owner sees everyone's changes. Changes from an AI app (Claude,
 * ChatGPT) have no chat card in vayada, so this list is where their Undo lives.
 */
export function AiChangeList({
  http,
  locale,
  propertyId,
}: {
  /** The app's API client, with its own sign-in. */
  http: AssistantHttp;
  locale: string;
  /** The hotel open in the app. */
  propertyId: string | null;
}) {
  const api = useMemo(() => createAssistantApi(http), [http]);
  const m = useMemo(() => aiChangesMessagesFor(locale), [locale]);
  const [show, setShow] = useState<Show>("all");
  const [onlyMine, setOnlyMine] = useState(false);
  const [page, setPage] = useState<Loaded | null>(null);
  const [owner, setOwner] = useState(false);
  const [status, setStatus] = useState<"loading" | "ready" | "failed" | "off">("loading");
  const [loadingMore, setLoadingMore] = useState(false);
  const latest = useRef(0);
  // One layout at a time: each row keeps one Undo, read and pressed once.
  const wide = useWide();

  const load = useCallback(
    async (cursor?: string | null) => {
      const mine = ++latest.current;
      if (cursor) setLoadingMore(true);
      else setStatus("loading");
      try {
        const next = await api.changes({ propertyId, show, mine: onlyMine, cursor });
        if (mine !== latest.current) return;
        setOwner(next.owner);
        setPage((current) =>
          cursor && current ? { ...next, items: [...current.items, ...next.items] } : next,
        );
        setStatus("ready");
      } catch (error) {
        if (mine !== latest.current) return;
        if (cursor) setStatus("ready");
        else setStatus(error instanceof AssistantUnavailableError ? "off" : "failed");
      } finally {
        if (mine === latest.current) setLoadingMore(false);
      }
    },
    [api, propertyId, show, onlyMine],
  );

  useEffect(() => {
    void load();
  }, [load]);

  const filters = (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <Segmented
        label={m.show}
        value={show}
        onChange={setShow}
        options={[
          { value: "all", label: m.all },
          { value: "undoable", label: m.undoable },
          { value: "waiting", label: m.waiting, short: m.waitingShort },
        ]}
      />
      {owner && (
        <Segmented
          label={m.whose}
          value={onlyMine ? "mine" : "everyone"}
          onChange={(value) => setOnlyMine(value === "mine")}
          options={[
            { value: "everyone", label: m.everyone },
            { value: "mine", label: m.onlyMine },
          ]}
        />
      )}
    </div>
  );

  if (status === "off") {
    return (
      <p role="status" className="rounded-lg bg-gray-50 p-3 text-sm text-gray-600">
        {m.off}
      </p>
    );
  }

  return (
    <div className="flex max-w-[976px] flex-col gap-4">
      {filters}
      {status === "failed" ? (
        <div role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">
          {m.loadError}{" "}
          <button type="button" onClick={() => void load()} className="font-medium underline">
            {m.retry}
          </button>
        </div>
      ) : status === "loading" || !page ? (
        <p role="status" className="text-sm text-gray-500">
          {m.loading}
        </p>
      ) : page.items.length === 0 ? (
        <div className="rounded-xl border border-dashed border-gray-300 bg-white p-5 text-sm text-gray-600">
          {show === "all" && !onlyMine ? m.empty : m.emptyFiltered}
        </div>
      ) : (
        <>
          <div className="overflow-hidden rounded-xl border border-gray-200 bg-white">
            {wide ? (
              <table className="w-full text-left">
                <thead className="border-b border-gray-200 bg-gray-50 text-[11px] font-semibold uppercase tracking-wide text-gray-500">
                  <tr>
                    <th scope="col" className="px-4 py-3">
                      {m.column.when}
                    </th>
                    <th scope="col" className="px-4 py-3">
                      {m.column.change}
                    </th>
                    <th scope="col" className="px-4 py-3">
                      {m.column.for}
                    </th>
                    <th scope="col" className="px-4 py-3">
                      {m.column.from}
                    </th>
                    <th scope="col" className="px-4 py-3">
                      {m.column.status}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100 text-sm">
                  {page.items.map((item) => (
                    <Row
                      key={item.id}
                      item={item}
                      api={api}
                      m={m}
                      locale={locale}
                      owner={page.owner}
                      layout="table"
                    />
                  ))}
                </tbody>
              </table>
            ) : (
              <ul className="divide-y divide-gray-100">
                {page.items.map((item) => (
                  <Row
                    key={item.id}
                    item={item}
                    api={api}
                    m={m}
                    locale={locale}
                    owner={page.owner}
                    layout="list"
                  />
                ))}
              </ul>
            )}
          </div>
          {page.nextCursor && (
            <button
              type="button"
              aria-disabled={loadingMore}
              onClick={() => !loadingMore && void load(page.nextCursor)}
              className="self-start rounded-md border border-gray-300 bg-white px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 aria-disabled:opacity-60"
            >
              {loadingMore ? m.loading : m.more}
            </button>
          )}
        </>
      )}
    </div>
  );
}

/** The table from 768px (md), the stacked rows below: as the other Settings lists. */
function useWide(): boolean {
  const [wide, setWide] = useState(true);
  useEffect(() => {
    const query = window.matchMedia("(min-width: 768px)");
    const update = () => setWide(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return wide;
}

function Segmented<T extends string>({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: T;
  onChange: (value: T) => void;
  options: { value: T; label: string; short?: string }[];
}) {
  return (
    <div role="group" aria-label={label} className="inline-flex rounded-lg bg-gray-100 p-0.5">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={value === option.value}
          onClick={() => onChange(option.value)}
          className="rounded-md px-3 py-1.5 text-[13px] font-medium text-gray-600 hover:text-gray-900 aria-pressed:bg-white aria-pressed:text-gray-900 aria-pressed:shadow-sm"
        >
          {option.short ? (
            <>
              <span className="sm:hidden">{option.short}</span>
              <span className="hidden sm:inline">{option.label}</span>
            </>
          ) : (
            option.label
          )}
        </button>
      ))}
    </div>
  );
}

function Row({
  item,
  api,
  m,
  locale,
  owner,
  layout,
}: {
  item: AiChangeListItem;
  api: AssistantApi;
  m: AiChangesMessages;
  locale: string;
  owner: boolean;
  layout: "table" | "list";
}) {
  // The list's answer is the row's Undo; the row reads it again only while an undo runs.
  const control = useUndo(api, item.id, false, item.undo);
  const undone = control.undo?.state === "undone";
  // Once undone, the row offers Redo instead, until it is redone (once).
  const redone = undone && control.undo?.redo?.state === "undone";
  const shown = { ...item, undo: control.undo ?? null };
  const status = statusOf(shown, m, locale);
  const title = item.title ?? m.noTitle;
  const pill = (
    <span
      className={`inline-flex shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold ${PILL[status.tone]}`}
    >
      {status.label}
    </span>
  );
  const undo = item.state === "done" && !redone && (
    <RowUndo
      control={control}
      m={m}
      locale={locale}
      mayUndo={item.mine || owner}
      kind={undone ? "redo" : "undo"}
    />
  );
  const note = status.note && <p className="mt-1 text-xs text-gray-500">{status.note}</p>;

  if (layout === "table") {
    return (
      <tr className="align-top">
        <td className="whitespace-nowrap px-4 py-3 text-gray-600">
          {whenOf(item.createdAt, locale, m)}
        </td>
        <td className="px-4 py-3 font-medium text-gray-900">
          <PlainText text={title} />
        </td>
        <td className="px-4 py-3 text-gray-700">{personOf(item, m)}</td>
        <td className="px-4 py-3 text-gray-700">{fromOf(item, m)}</td>
        <td className="px-4 py-3">
          <div className="flex flex-col items-start gap-1.5">
            {pill}
            {note}
            {undo}
          </div>
        </td>
      </tr>
    );
  }
  return (
    <li className="px-4 py-3">
      <div className="flex items-start justify-between gap-3">
        <p className="min-w-0 text-xs text-gray-500">
          {whenOf(item.createdAt, locale, m)} · {personOf(item, m)} · {fromOf(item, m)}
        </p>
        {pill}
      </div>
      {/* PlainText is a block of its own: never inside a <p>. */}
      <PlainText text={title} className="mt-1 text-sm font-medium text-gray-900" />
      {note}
      {undo && <div className="mt-2">{undo}</div>}
    </li>
  );
}

function RowUndo({
  control,
  m,
  locale,
  mayUndo,
  kind,
}: {
  control: ReturnType<typeof useUndo>;
  m: AiChangesMessages;
  locale: string;
  mayUndo: boolean;
  kind: UndoKind;
}) {
  const { busy, problem, problemKind } = control;
  const redo = kind === "redo";
  const undo = redo ? control.undo?.redo : control.undo;
  const press = redo ? control.pressRedo : control.press;
  if (!undo) return null;
  const note = undoShortNote(undo, m, kind);
  const Icon = redo ? ArrowUturnRightIcon : ArrowUturnLeftIcon;
  const until = undoUntilText(undo, m.change, locale);
  return (
    <div className="flex flex-col items-start gap-1">
      {note && <p className={`text-xs ${NOTE[note.tone]}`}>{note.text}</p>}
      {undo.state === "running" ? (
        <p role="status" className="text-xs font-medium text-gray-600">
          {redo ? m.change.redoing : m.change.undoing}
        </p>
      ) : (
        mayUndo &&
        canPressUndo(undo) && (
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <button
              type="button"
              aria-disabled={busy}
              onClick={() => void press()}
              className="inline-flex h-7 items-center gap-1 rounded-md border border-gray-300 bg-white px-2.5 text-xs font-medium text-gray-700 hover:bg-gray-50 aria-disabled:opacity-60"
            >
              <Icon className="h-3.5 w-3.5" aria-hidden="true" />
              {busy
                ? redo
                  ? m.change.redoing
                  : m.change.undoing
                : redo
                  ? m.change.redo
                  : m.change.undo}
            </button>
            {until && <span className="text-xs text-gray-500">{until}</span>}
          </div>
        )
      )}
      {/* Prices that need the charges statement (VAY-2641): the press gives it. */}
      {!redo && mayUndo && canPressUndo(undo) && (
        <UndoPricesLines undo={undo} m={m.change} compact />
      )}
      {problem && problemKind === kind && (
        <p role="alert" className="text-xs text-red-700">
          {undoProblemText(problem, m.change, kind)}
        </p>
      )}
    </div>
  );
}
