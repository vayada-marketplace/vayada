"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ArrowRightIcon } from "@heroicons/react/24/outline";
import { ProblemRow } from "@/components/channel-manager/ChannelManagerView";
import {
  SolvedMessage,
  useChannelProblemsChanged,
  useProblemSolver,
} from "@/components/channel-manager/ProblemSolving";
import { ApiErrorResponse } from "@/services/api/client";
import { alertProblemCards } from "@/components/channel-manager/channelManagerText";
import { useTranslation } from "@/lib/i18n";
import { useHasPmsPermission } from "@/lib/settings/PmsAccessContext";
import { resolveSelectedPmsPropertyId } from "@/services/api/pmsPropertyClient";
import {
  getChannelProblems,
  retryChannelProblemImport,
  type ChannelManagerProblem,
} from "@/services/channelManager";

/** The card shows this many problems; "View all" opens the Channel manager for the rest. */
export const DASHBOARD_PROBLEMS = 3;
/** Read again this often while the page is open (as the bell), and while a Retry import runs (as the page). */
const READ_MS = 60_000;
const IMPORT_READ_MS = 10_000;

/**
 * VAY-2744: the open Channel manager problems at the top of the dashboard, closest stay first, for everyone who
 * may open the Channel manager. Nothing at all while none is open (or the read fails). The rows are the Channel
 * manager page's: Open calendar, Retry import where it applies, and Mark as solved for account admins and
 * Rooms & Rates staff (the others see them without buttons).
 */
export function ChannelProblemsCard() {
  const { t, locale } = useTranslation();
  const canRead = useHasPmsPermission("pms.channel_manager.read");
  const canManageOperations = useHasPmsPermission("pms.operations.manage");
  const canEditRoomsRates = useHasPmsPermission("pms.rooms_rates.manage");
  const canSolve = canManageOperations || canEditRoomsRates;
  const [propertyId, setPropertyId] = useState<string | null>(null);
  const [problems, setProblems] = useState<readonly ChannelManagerProblem[]>([]);
  const [retrying, setRetrying] = useState<string | null>(null);
  const [retryError, setRetryError] = useState<string | null>(null);

  const read = useCallback(async (id: string) => {
    try {
      setProblems(await getChannelProblems(id));
    } catch {
      /* keep what shows; the next read tries again */
    }
  }, []);

  useEffect(() => {
    if (!canRead) return;
    let stopped = false;
    let timer: number | undefined;
    void resolveSelectedPmsPropertyId("loading the dashboard's channel problems")
      .then((id) => {
        if (stopped) return;
        setPropertyId(id);
        void read(id);
        timer = window.setInterval(() => {
          if (document.visibilityState === "visible") void read(id);
        }, READ_MS);
      })
      .catch(() => undefined);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [canRead, read]);

  const solver = useProblemSolver(propertyId);
  // Solved or brought back here, in the bell or on the Channel manager: show the problems as they are now.
  useChannelProblemsChanged(() => {
    if (propertyId) void read(propertyId);
  });
  const importRunning = problems.some((problem) => problem.recoveryRunning);
  useEffect(() => {
    if (!importRunning || !propertyId) return;
    const timer = window.setInterval(() => void read(propertyId), IMPORT_READ_MS);
    return () => window.clearInterval(timer);
  }, [importRunning, propertyId, read]);

  const retryImport = async (alertId: string, round: number) => {
    if (!propertyId) return;
    setRetrying(alertId);
    setRetryError(null);
    try {
      await retryChannelProblemImport(propertyId, alertId, round);
    } catch (error) {
      const code =
        error instanceof ApiErrorResponse
          ? (error.data as { code?: unknown } | undefined)?.code
          : undefined;
      setRetryError(
        code === "recovery_limit_reached" || code === "invalid_recovery_round"
          ? "channelManager.problems.retryImportLimit"
          : "channelManager.problems.retryImportError",
      );
    }
    await read(propertyId);
    setRetrying(null);
  };

  if (!canRead) return null;
  if (problems.length === 0) return <SolvedMessage solver={solver} />;
  const cards = alertProblemCards(problems.slice(0, DASHBOARD_PROBLEMS), locale, t);
  return (
    <section
      aria-label={t("dashboard.channelProblems.title")}
      className="flex flex-col gap-3 rounded-xl border border-amber-200 bg-white p-4 md:p-6"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 className="text-base font-semibold text-gray-900">
          {t("dashboard.channelProblems.title")}
        </h2>
        {problems.length > DASHBOARD_PROBLEMS && (
          <Link
            href="/channel-manager"
            className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-primary-600 hover:text-primary-700"
          >
            {t("dashboard.channelProblems.viewAll", { count: problems.length })}
            <ArrowRightIcon aria-hidden="true" className="h-3.5 w-3.5" strokeWidth={2} />
          </Link>
        )}
      </div>
      <SolvedMessage solver={solver} />
      {retryError && (
        <p role="alert" className="text-sm text-red-700">
          {t(retryError)}
        </p>
      )}
      {cards.map((card) => (
        <ProblemRow
          key={card.key}
          problem={card}
          canSolve={canSolve}
          solver={solver}
          canRetryImport={canSolve}
          retryingImport={retrying}
          onRetryImport={(alertId, round) => void retryImport(alertId, round)}
        />
      ))}
    </section>
  );
}
