"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  announceChannelProblemsChanged,
  CHANNEL_PROBLEMS_CHANGED,
} from "@vayada/product-onboarding/hostNotifications";
import { CheckCircleIcon, CheckIcon } from "@heroicons/react/24/outline";
import { useTranslation } from "@/lib/i18n";
import { solveChannelProblem, unsolveChannelProblem } from "@/services/channelManager";
import type { ProblemCard } from "./channelManagerText";

/** How long "Marked as solved · Undo" shows (VAY-2744): about 8 s, as in the bell. */
export const SOLVED_UNDO_MS = 8_000;

const BUTTON =
  "inline-flex h-9 items-center gap-1.5 rounded-lg px-3.5 text-[13px] font-semibold leading-4 focus:outline-none focus:ring-2 focus:ring-primary-500 focus:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50";
const DARK = `${BUTTON} bg-gray-900 text-white hover:bg-gray-800`;
const LIGHT = `${BUTTON} border border-gray-300 bg-white text-gray-800 hover:bg-gray-50`;

export type ProblemSolver = Readonly<{
  /** The problem asking its question (a booking that couldn't be added), if any. */
  asking: string | null;
  /** The problem whose question was just closed with "Not yet": its "Mark as solved" takes the focus back. */
  returned: string | null;
  /** The problem being solved, if any. */
  solving: string | null;
  /** The problem just solved, while Undo shows. */
  solved: string | null;
  error: "solve" | "undo" | null;
  /** "Mark as solved": asks first where the card says so. */
  press: (card: ProblemCard) => void;
  /** The question's answer: Yes solves, Not yet closes it. */
  answer: (card: ProblemCard, yes: boolean) => void;
  undo: () => void;
}>;

/**
 * VAY-2744: reads the problems again when one was solved or brought back anywhere on this page (the bell, the
 * dashboard's card, the Channel manager), the place it happened included.
 */
export function useChannelProblemsChanged(reread: () => void) {
  const latest = useRef(reread);
  useEffect(() => {
    latest.current = reread;
  });
  useEffect(() => {
    const onChange = () => latest.current();
    window.addEventListener(CHANNEL_PROBLEMS_CHANGED, onChange);
    return () => window.removeEventListener(CHANNEL_PROBLEMS_CHANGED, onChange);
  }, []);
}

/**
 * VAY-2744: "Mark as solved" on the Channel manager page and the dashboard. It only removes the message for
 * the whole hotel (here, on the dashboard and in the bell): never the booking, the calendar or anything on
 * Booking.com or Airbnb. After a solve or an Undo every place on the page reads its problems again
 * (useChannelProblemsChanged).
 */
export function useProblemSolver(propertyId: string | null): ProblemSolver {
  const [asking, setAsking] = useState<string | null>(null);
  const [returned, setReturned] = useState<string | null>(null);
  const [solving, setSolving] = useState<string | null>(null);
  const [solved, setSolved] = useState<string | null>(null);
  const [error, setError] = useState<"solve" | "undo" | null>(null);
  useEffect(() => {
    setAsking(null);
    setSolved(null);
    setError(null);
  }, [propertyId]);

  useEffect(() => {
    if (!solved) return;
    const timer = window.setTimeout(() => setSolved(null), SOLVED_UNDO_MS);
    return () => window.clearTimeout(timer);
  }, [solved]);

  const solve = useCallback(
    async (alertId: string, confirmed: boolean) => {
      if (!propertyId) return;
      setSolving(alertId);
      setError(null);
      try {
        await solveChannelProblem(propertyId, alertId, confirmed);
        setAsking(null);
        setSolved(alertId);
        announceChannelProblemsChanged();
      } catch {
        setError("solve");
      } finally {
        setSolving(null);
      }
    },
    [propertyId],
  );

  const press = useCallback(
    (card: ProblemCard) => {
      if (!card.alertId) return;
      setReturned(null);
      if (card.ask) setAsking(card.alertId);
      else void solve(card.alertId, false);
    },
    [solve],
  );

  const answer = useCallback(
    (card: ProblemCard, yes: boolean) => {
      if (!card.alertId) return;
      if (yes) void solve(card.alertId, true);
      else {
        setAsking(null);
        setReturned(card.alertId);
      }
    },
    [solve],
  );

  const undo = useCallback(() => {
    if (!propertyId || !solved) return;
    const alertId = solved;
    setSolved(null);
    setError(null);
    void (async () => {
      try {
        await unsolveChannelProblem(propertyId, alertId);
        announceChannelProblemsChanged();
      } catch {
        setError("undo");
      }
    })();
  }, [propertyId, solved]);

  return { asking, returned, solving, solved, error, press, answer, undo };
}

/** A problem's "Mark as solved", or its question in place of its buttons. */
export function SolveButton({ card, solver }: { card: ProblemCard; solver: ProblemSolver }) {
  const { t } = useTranslation();
  const button = useRef<HTMLButtonElement>(null);
  const back = card.alertId !== null && solver.returned === card.alertId;
  useEffect(() => {
    if (back) button.current?.focus();
  }, [back]);
  if (!card.alertId || solver.asking === card.alertId) return null;
  return (
    <button
      ref={button}
      type="button"
      onClick={() => solver.press(card)}
      disabled={solver.solving !== null}
      className={DARK}
    >
      <CheckIcon aria-hidden="true" className="h-3.5 w-3.5" strokeWidth={2} />
      {t("channelManager.problems.markSolved")}
    </button>
  );
}

/** VAY-2744: a booking that couldn't be added isn't in the PMS: the hotel answers inside the card first. */
export function SolveQuestion({ card, solver }: { card: ProblemCard; solver: ProblemSolver }) {
  const { t } = useTranslation();
  if (!card.alertId || !card.ask || solver.asking !== card.alertId) return null;
  const question = t(
    card.ask === "doubleBooking"
      ? "channelManager.problems.askDoubleBooking"
      : "channelManager.problems.askNotAdded",
  );
  return (
    <div
      role="group"
      aria-label={question}
      className="flex flex-col gap-2.5 rounded-lg border border-gray-200 bg-white p-3 sm:ml-[42px]"
    >
      <p className="text-[13px] font-semibold text-gray-900">{question}</p>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          // It took the focused "Mark as solved"'s place: keyboard users land here.
          autoFocus
          onClick={() => solver.answer(card, true)}
          disabled={solver.solving !== null}
          className={DARK}
        >
          {t("channelManager.problems.yesSolved")}
        </button>
        <button type="button" onClick={() => solver.answer(card, false)} className={LIGHT}>
          {t("channelManager.problems.notYet")}
        </button>
      </div>
    </div>
  );
}

/** "Marked as solved · Undo" at the bottom of the screen, and the line that says a solve or Undo failed. */
export function SolvedMessage({ solver }: { solver: ProblemSolver }) {
  const { t } = useTranslation();
  return (
    <>
      {solver.error && (
        <p role="alert" className="text-sm text-red-700">
          {t(
            solver.error === "solve"
              ? "channelManager.problems.solveError"
              : "channelManager.problems.undoError",
          )}
        </p>
      )}
      {solver.solved && (
        <div
          role="status"
          className="fixed inset-x-4 bottom-4 z-50 mx-auto flex max-w-sm items-center gap-3 rounded-xl bg-gray-900 px-4 py-3 text-sm text-white shadow-lg"
        >
          <CheckCircleIcon aria-hidden="true" className="h-5 w-5 shrink-0 text-green-400" />
          <span className="flex-1 font-medium">{t("channelManager.problems.solved")}</span>
          <button
            type="button"
            onClick={solver.undo}
            className="font-semibold underline underline-offset-2 hover:text-gray-200"
          >
            {t("channelManager.problems.undo")}
          </button>
        </div>
      )}
    </>
  );
}
