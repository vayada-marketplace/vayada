"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowUturnLeftIcon, ArrowUturnRightIcon } from "@heroicons/react/24/outline";

import { UndoRefusedError, type AssistantApi, type UndoView } from "./assistantApi";
import type { ChangeMessages } from "./assistantMessages";
import {
  canPressUndo,
  undoNote,
  undoPricesNote,
  undoProblemText,
  undoUntilText,
  type UndoKind,
  type UndoProblem,
} from "./undoText";

/** A running undo is read again this often (then less often). */
const UNDO_POLL_MS = 2_000;
const SLOW_POLL_MS = 10_000;
const FAST_POLLS = 15;

export type UndoControl = {
  /** undefined: not read yet; null: this change has no Undo. Once undone, `redo` is its Redo. */
  undo: UndoView | null | undefined;
  busy: boolean;
  problem: UndoProblem | null;
  /** Which press the problem is about. */
  problemKind: UndoKind;
  press: () => Promise<void>;
  /** Redo, once undone (VAY-2559): the Undo of the undo, once. */
  pressRedo: () => Promise<void>;
};

/**
 * A done change's Undo (VAY-2559): read it (unless the list already did), press it once, and read
 * it again while it runs. One tap, no "Are you sure?" (decision 254): the API refuses an Undo that
 * would overwrite someone's change, so a slip can't do harm.
 */
export function useUndo(
  api: AssistantApi,
  id: string,
  enabled: boolean,
  initial?: UndoView | null,
): UndoControl {
  const [undo, setUndo] = useState<UndoView | null | undefined>(initial);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<UndoProblem | null>(null);
  const [problemKind, setProblemKind] = useState<UndoKind>("undo");
  // Every read and press takes a number; an older one that comes back later is dropped.
  const latest = useRef(0);
  const polls = useRef(0);

  const read = useCallback(async (): Promise<UndoView | null | "failed" | undefined> => {
    const mine = ++latest.current;
    try {
      const next = await api.undoOf(id);
      if (mine !== latest.current) return undefined;
      setUndo(next);
      return next;
    } catch {
      if (mine !== latest.current) return undefined;
      // Nothing to show yet: no Undo row rather than a wrong one.
      setUndo((current) => (current === undefined ? null : current));
      return "failed";
    }
  }, [api, id]);

  // The list hands its own answer in (again on every reload); only the card reads it itself.
  const listed = useRef(initial !== undefined);
  useEffect(() => {
    if (enabled && !listed.current) void read();
  }, [enabled, read]);
  useEffect(() => {
    if (initial !== undefined) setUndo(initial);
  }, [initial]);

  useEffect(() => {
    if (undo?.state !== "running" && undo?.redo?.state !== "running") return;
    const timer = setTimeout(
      () => {
        polls.current += 1;
        void read();
      },
      polls.current < FAST_POLLS ? UNDO_POLL_MS : SLOW_POLL_MS,
    );
    return () => clearTimeout(timer);
  }, [undo, read]);

  const send = useCallback(
    async (kind: UndoKind) => {
      if (busy) return;
      const mine = ++latest.current;
      setBusy(true);
      setProblem(null);
      setProblemKind(kind);
      try {
        // Prices that need the charges statement (VAY-2641): the press under it gives it.
        const next = await (kind === "redo"
          ? api.redo(id)
          : api.undo(id, { chargesStatement: undo?.chargesStatement === true }));
        if (mine !== latest.current) return;
        polls.current = 0;
        setUndo(next);
      } catch (error) {
        if (mine !== latest.current) return;
        if (error instanceof UndoRefusedError) {
          setProblem(error.code === "impersonated" ? "impersonated" : "not_allowed");
          return;
        }
        // It may have run before the reply was lost: say only what a fresh read shows.
        const now = await read();
        if (now === "failed" || now === undefined) setProblem("unknown");
        else if (canPressUndo(kind === "redo" ? now?.redo : now)) setProblem("failed");
      } finally {
        setBusy(false);
      }
    },
    [api, busy, id, read, undo],
  );
  const press = useCallback(() => send("undo"), [send]);
  const pressRedo = useCallback(() => send("redo"), [send]);

  return { undo, busy, problem, problemKind, press, pressRedo };
}

const TONES = {
  warning: "text-amber-800",
  error: "text-red-700",
  quiet: "text-gray-500",
} as const;

/**
 * The Undo row under a done change, or the Redo row under an undone one: the button and until
 * when, or why there is none.
 */
export function UndoRow({
  control,
  m,
  locale,
  kind = "undo",
  compact = false,
  bookingsNote = false,
}: {
  control: UndoControl;
  m: ChangeMessages;
  locale: string;
  kind?: UndoKind;
  /** In the list: no rule above it. */
  compact?: boolean;
  /** A change to what can be booked: say bookings made in the meantime stay (VAY-2642). */
  bookingsNote?: boolean;
}) {
  const { busy, problem, problemKind } = control;
  const redo = kind === "redo";
  const undo = redo ? control.undo?.redo : control.undo;
  const press = redo ? control.pressRedo : control.press;
  const problemLine = problem && problemKind === kind && (
    <p role="alert" className="mt-1.5 text-[13px] text-red-700">
      {undoProblemText(problem, m, kind)}
    </p>
  );
  if (!undo || undo.state === "undone") return problemLine || null;
  const note = undoNote(undo, m, kind);
  const Icon = redo ? ArrowUturnRightIcon : ArrowUturnLeftIcon;
  const until = undoUntilText(undo, m, locale);
  return (
    <div className={compact ? "" : "mt-2.5 border-t border-gray-100 pt-2.5"}>
      {note && <p className={`mb-1.5 text-[13px] ${TONES[note.tone]}`}>{note.text}</p>}
      {undo.state === "running" ? (
        <p role="status" className="text-sm font-medium text-gray-600">
          {redo ? m.redoing : m.undoing}
        </p>
      ) : (
        canPressUndo(undo) && (
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            {/* aria-disabled, not disabled: the focus stays on the button while it sends. */}
            <button
              type="button"
              aria-disabled={busy}
              onClick={() => void press()}
              className="inline-flex h-8 items-center gap-1.5 rounded-md border border-gray-300 bg-white px-3 text-sm font-medium text-gray-700 hover:bg-gray-50 aria-disabled:opacity-60"
            >
              <Icon className="h-4 w-4" aria-hidden="true" />
              {busy ? (redo ? m.redoing : m.undoing) : redo ? m.redo : m.undo}
            </button>
            {until && <span className="text-xs text-gray-500">{until}</span>}
          </div>
        )
      )}
      {!redo && canPressUndo(undo) && <UndoPricesLines undo={undo} m={m} />}
      {bookingsNote && canPressUndo(undo) && (
        <p className="mt-1.5 text-xs text-gray-500">
          {redo ? m.redoBookingsNote : m.undoBookingsNote}
        </p>
      )}
      {problemLine}
    </div>
  );
}

/**
 * Under a bulk price change's Undo (VAY-2641 design page §2): the charges statement the press
 * gives, where the hotel's prices need it, and what Undo puts back.
 */
export function UndoPricesLines({
  undo,
  m,
  compact = false,
}: {
  undo: UndoView;
  m: ChangeMessages;
  /** In the list: the statement only, smaller. */
  compact?: boolean;
}) {
  const note = compact ? null : undoPricesNote(undo, m);
  if (!undo.chargesStatement && !note) return null;
  return (
    <>
      {undo.chargesStatement && (
        <p className={`mt-1.5 text-gray-700 ${compact ? "text-xs" : "text-[13px]"}`}>
          {m.undoChargesStatement}
        </p>
      )}
      {note && <p className="mt-1.5 text-xs text-gray-500">{note}</p>}
    </>
  );
}
