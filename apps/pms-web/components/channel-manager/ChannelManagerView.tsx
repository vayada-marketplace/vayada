"use client";

import {
  ArrowPathIcon,
  ArrowRightIcon,
  CheckIcon,
  ClockIcon,
  ExclamationTriangleIcon,
  GlobeAltIcon,
  InformationCircleIcon,
} from "@heroicons/react/24/outline";
import Link from "next/link";
import type { ReactNode } from "react";

import { useTranslation } from "@/lib/i18n";
import { SolveButton, SolveQuestion, SolvedMessage, type ProblemSolver } from "./ProblemSolving";
import type { ChannelManagerView as View } from "@/services/channelManager";

import {
  listText,
  markupText,
  otaName,
  overallStatus,
  problemCards,
  stayText,
  whenText,
  type ProblemCard,
} from "./channelManagerText";

const MARKETING_BASE_URL = process.env.NEXT_PUBLIC_MARKETING_URL || "https://vayada.com";
const CONTACT_URL = `${MARKETING_BASE_URL}/contact`;
const MEAL_PLANS = new Set(["room_only", "breakfast", "half_board", "full_board", "all_inclusive"]);

/** VAY-2625: the Sync now pressed on this page. sending: the press is on its way; running: the sync it started;
 * joined: a sync was already running and the press joined it; done / failed: how that sync ended; notStarted:
 * the press was refused. */
export type SyncNowState =
  | "idle"
  | "sending"
  | "running"
  | "joined"
  | "done"
  | "failed"
  | "notStarted";

/**
 * VAY-2606: the Channel manager, view only (Paper "VAY-2606 Channel manager v1", approved 2026-11-26). The
 * buttons that change anything are "Mark as solved" (VAY-2744) and, VAY-2622, "Retry import" on a refused
 * OTA booking (both: account admins and Rooms & Rates staff).
 */
export function ChannelManagerView({
  view,
  canSolve,
  solver,
  canRetryImport = false,
  retryingImport = null,
  retryImportError = null,
  onRetryImport = () => undefined,
  canSyncNow = false,
  syncNow = "idle",
  onSyncNow = () => undefined,
  now = new Date(),
  top,
  topOnly = false,
  hideChannels = false,
}: {
  /** VAY-2659: the self-serve channel cards (screen 6), or a note, above the sections. */
  top?: ReactNode;
  /** VAY-2659: a self-serve screen opened from those cards takes the page's place. */
  topOnly?: boolean;
  /** VAY-2659: the self-serve cards replace "Where your rooms sell". */
  hideChannels?: boolean;
  view: View;
  /** VAY-2744: account admins and Rooms & Rates staff may mark a problem as solved. */
  canSolve: boolean;
  solver: ProblemSolver;
  canRetryImport?: boolean;
  /** The problem whose Retry import is being sent, if any. */
  retryingImport?: string | null;
  /** Message key of the last Retry import that failed to start. */
  retryImportError?: string | null;
  onRetryImport?: (alertId: string, round: number) => void;
  /** VAY-2625: account admins and Rooms & Rates staff may press Sync now (prices and availability). */
  canSyncNow?: boolean;
  syncNow?: SyncNowState;
  onSyncNow?: () => void;
  now?: Date;
}) {
  const { t, locale } = useTranslation();
  const problems = problemCards(view, locale, t, now, { canSyncNow });
  const syncing =
    syncNow === "sending" ||
    syncNow === "running" ||
    syncNow === "joined" ||
    Boolean(view.sync.prices.run);
  const syncAction = (
    <SyncNowAction syncing={syncing} canSyncNow={canSyncNow} onSyncNow={onSyncNow} />
  );
  const status = overallStatus(view, problems);

  return (
    <div className="p-4 md:p-6">
      <div className="flex max-w-[1080px] flex-col gap-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
          <div>
            <h1 className="text-xl font-bold text-gray-900">{t("channelManager.title")}</h1>
            <p className="mt-1 text-sm leading-[22px] text-gray-500">
              {t("channelManager.subtitle")}
            </p>
          </div>
          <StatusBadge status={status} />
        </div>

        {top}
        {topOnly ? null : status === "notConnected" ? (
          !top && <NotConnected />
        ) : (
          <>
            {/* Outside the problems: solving the last one still leaves its Undo. */}
            <SolvedMessage solver={solver} />
            {problems.length > 0 && (
              <Problems
                problems={problems}
                canSolve={canSolve}
                solver={solver}
                canRetryImport={canRetryImport}
                retryingImport={retryingImport}
                retryImportError={retryImportError}
                onRetryImport={onRetryImport}
                syncAction={syncAction}
              />
            )}
            <div className="flex flex-col items-start gap-5 lg:flex-row">
              <div className="flex w-full min-w-0 flex-col gap-5 lg:[flex:1.4_1_0%]">
                {!hideChannels && <Channels view={view} />}
                <Rooms view={view} />
              </div>
              <div className="flex w-full min-w-0 flex-col gap-5 lg:[flex:1_1_0%]">
                <Sync
                  view={view}
                  now={now}
                  syncing={syncing}
                  syncNow={syncNow}
                  action={syncAction}
                  canSyncNow={canSyncNow}
                />
                {problems.length === 0 && (
                  <Card title={t("channelManager.problems.title")}>
                    <div className="flex flex-col gap-1.5 pt-3">
                      <p className="text-[13px] font-medium leading-5 text-gray-900">
                        {t("channelManager.problems.none")}
                      </p>
                      <p className="text-xs leading-[18px] text-gray-500">
                        {t("channelManager.problems.noneHint")}
                      </p>
                    </div>
                  </Card>
                )}
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function StatusBadge({ status }: { status: "connected" | "attention" | "notConnected" }) {
  const { t } = useTranslation();
  const style = {
    connected: ["border-green-200 bg-green-50 text-green-700", "bg-green-500"],
    attention: ["border-amber-200 bg-amber-50 text-amber-700", "bg-amber-500"],
    notConnected: ["border-gray-200 bg-white text-gray-600", "bg-gray-400"],
  }[status];
  return (
    <span
      className={`inline-flex w-fit shrink-0 items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-semibold ${style[0]}`}
    >
      <span aria-hidden="true" className={`h-2 w-2 rounded-full ${style[1]}`} />
      {t(`channelManager.status.${status}`)}
    </span>
  );
}

function Card({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle?: string;
  children: ReactNode;
}) {
  return (
    <section
      aria-label={title}
      className="flex w-full flex-col rounded-xl border border-gray-200 bg-white p-6"
    >
      <h2 className="text-base font-semibold text-gray-900">{title}</h2>
      {subtitle && <p className="pt-0.5 text-[13px] leading-5 text-gray-500">{subtitle}</p>}
      {children}
    </section>
  );
}

function SellingStatus({ selling, label }: { selling: boolean; label: string }) {
  return (
    <span className="flex items-center gap-1.5">
      <span
        aria-hidden="true"
        className={`h-2 w-2 shrink-0 rounded-full ${selling ? "bg-green-500" : "bg-gray-300"}`}
      />
      <span
        className={`text-[13px] font-medium leading-4 ${selling ? "text-green-700" : "text-gray-500"}`}
      >
        {label}
      </span>
    </span>
  );
}

const headCell =
  "pb-2 text-[11px] font-semibold uppercase leading-[14px] tracking-wider text-gray-500";

function Channels({ view }: { view: View }) {
  const { t, locale } = useTranslation();
  const channels = view.channels;
  return (
    <Card
      title={t("channelManager.channels.title")}
      subtitle={t("channelManager.channels.subtitle")}
    >
      {channels.status === "unavailable" ? (
        <p className="mt-4 rounded-lg bg-gray-50 px-3 py-2.5 text-xs leading-[18px] text-gray-600">
          {t("channelManager.channels.unavailable")}
        </p>
      ) : channels.items.length === 0 ? (
        <p className="mt-4 rounded-lg bg-gray-50 px-3 py-2.5 text-xs leading-[18px] text-gray-600">
          {t("channelManager.channels.none")}
        </p>
      ) : (
        <div className="overflow-x-auto pb-1 pt-4">
          <table className="w-full min-w-[320px] table-fixed text-left">
            <colgroup>
              <col />
              <col className="w-[110px]" />
              <col className="w-[90px]" />
            </colgroup>
            <thead>
              <tr className="border-b border-gray-100">
                <th className={headCell}>{t("channelManager.channels.columnChannel")}</th>
                <th className={headCell}>{t("channelManager.channels.columnStatus")}</th>
                <th className={`${headCell} text-right`}>
                  {t("channelManager.channels.columnMarkup")}
                </th>
              </tr>
            </thead>
            <tbody>
              {channels.items.map((channel, index) => {
                const rooms =
                  channel.ota === "booking_com"
                    ? t(
                        `channelManager.channels.rooms.${channel.mappedCount === 1 ? "one" : "other"}`,
                        {
                          count: channel.mappedCount,
                        },
                      )
                    : t(
                        `channelManager.channels.listings.${channel.mappedCount === 1 ? "one" : "other"}`,
                        { count: channel.mappedCount },
                      );
                const detail = [
                  channel.otaPropertyId
                    ? t("channelManager.channels.property", { id: channel.otaPropertyId })
                    : null,
                  rooms,
                ]
                  .filter(Boolean)
                  .join(" · ");
                const markup = markupText(channel.markup, locale, t);
                return (
                  <tr
                    key={`${channel.ota}:${index}`}
                    className={index < channels.items.length - 1 ? "border-b border-gray-100" : ""}
                  >
                    <td className="py-3.5 pr-4 align-middle">
                      <p className="text-sm font-semibold text-gray-900">
                        {otaName(channel.ota, t)}
                      </p>
                      <p className="text-xs leading-[18px] text-gray-500">{detail}</p>
                    </td>
                    <td className="py-3.5 pr-4 align-middle">
                      <SellingStatus
                        selling={channel.active}
                        label={t(
                          channel.active
                            ? "channelManager.channels.selling"
                            : "channelManager.channels.notSelling",
                        )}
                      />
                    </td>
                    <td
                      className="py-3.5 text-right align-middle text-sm font-semibold leading-[18px] text-gray-900"
                      title={
                        channel.markup.kind === "unknown"
                          ? t("channelManager.channels.markupUnknown")
                          : undefined
                      }
                    >
                      {markup}
                      {channel.markup.kind === "unknown" && (
                        <span className="sr-only">
                          {t("channelManager.channels.markupUnknown")}
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <p className="mt-3 flex items-center gap-2 rounded-lg bg-gray-50 px-3 py-2.5 text-xs leading-[18px] text-gray-600">
        <InformationCircleIcon aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-gray-500" />
        {t("channelManager.channels.contactNote")}
      </p>
    </Card>
  );
}

function Rooms({ view }: { view: View }) {
  const { t, locale } = useTranslation();
  const closed = view.rooms.filter((room) => room.notSellingReason === "sales_closed");
  const noNights = view.rooms.filter((room) => room.notSellingReason === "no_open_nights");
  // VAY-2705, VAY-2711: counted by rate, since one room can have one rate closed and another on sale.
  const byRate = (
    [
      ["switched_off", "switchedOff"],
      ["offer_removed", "offerRemoved"],
      ["closed_by_sync", "closedBySync"],
    ] as const
  )
    .map(([reason, key]) => ({
      key,
      rates: view.rooms.filter((room) => room.notSellingReason === reason),
    }))
    .filter(({ rates }) => rates.length > 0);
  const names = (rooms: typeof view.rooms) =>
    listText(Array.from(new Set(rooms.map((room) => room.roomTypeName))), locale);
  const plural = (rooms: typeof view.rooms) =>
    new Set(rooms.map((room) => room.roomTypeName)).size === 1 ? "one" : "other";
  return (
    <Card title={t("channelManager.rooms.title")} subtitle={t("channelManager.rooms.subtitle")}>
      {view.rooms.length === 0 ? (
        <p className="mt-4 rounded-lg bg-gray-50 px-3 py-2.5 text-xs leading-[18px] text-gray-600">
          {t("channelManager.rooms.none")}
        </p>
      ) : (
        <div className="overflow-x-auto pt-4">
          <table className="w-full min-w-[480px] table-fixed text-left">
            <colgroup>
              <col />
              <col className="w-[150px]" />
              <col className="w-[90px]" />
              <col className="w-[110px]" />
            </colgroup>
            <thead>
              <tr className="border-b border-gray-100">
                <th className={headCell}>{t("channelManager.rooms.columnRoom")}</th>
                <th className={headCell}>{t("channelManager.rooms.columnSoldAs")}</th>
                <th className={headCell}>{t("channelManager.rooms.columnGuests")}</th>
                <th className={headCell}>{t("channelManager.rooms.columnStatus")}</th>
              </tr>
            </thead>
            <tbody>
              {view.rooms.map((room, index) => (
                <tr
                  key={room.targetId}
                  className={index < view.rooms.length - 1 ? "border-b border-gray-100" : ""}
                >
                  <td className="py-3 pr-4 text-[13px] font-semibold leading-4 text-gray-900">
                    {room.roomTypeName}
                  </td>
                  <td className="py-3 pr-4 text-[13px] leading-4 text-gray-700">
                    {room.mealPlan && MEAL_PLANS.has(room.mealPlan)
                      ? t(`channelManager.mealPlan.${room.mealPlan}`)
                      : "—"}
                  </td>
                  <td className="py-3 pr-4 text-[13px] leading-4 text-gray-700">
                    {room.maxGuests
                      ? t("channelManager.rooms.upTo", { count: room.maxGuests })
                      : "—"}
                  </td>
                  <td className="py-3">
                    <SellingStatus
                      selling={room.selling}
                      label={t(
                        room.selling
                          ? "channelManager.rooms.selling"
                          : "channelManager.rooms.notSelling",
                      )}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {noNights.length > 0 && (
        <p className="pt-2 text-xs leading-[18px] text-gray-500">
          {t(`channelManager.rooms.noOpenNights.${plural(noNights)}`, { rooms: names(noNights) })}
        </p>
      )}
      {closed.length > 0 && (
        <p className="pt-2 text-xs leading-[18px] text-gray-500">
          {t(`channelManager.rooms.salesClosed.${plural(closed)}`, { rooms: names(closed) })}
        </p>
      )}
      {byRate.map(({ key, rates }) => (
        <p key={key} className="pt-2 text-xs leading-[18px] text-gray-500">
          {t(`channelManager.rooms.${key}.${rates.length === 1 ? "one" : "other"}`, {
            count: rates.length,
            rooms: names(rates),
          })}
        </p>
      ))}
    </Card>
  );
}

function Sync({
  view,
  now,
  syncing,
  syncNow,
  action,
  canSyncNow,
}: {
  view: View;
  now: Date;
  syncing: boolean;
  syncNow: SyncNowState;
  action: ReactNode;
  canSyncNow: boolean;
}) {
  const { t, locale } = useTranslation();
  const { prices, bookings } = view.sync;
  const startedAt = prices.run?.acceptedAt;
  const note =
    syncNow === "joined"
      ? ["text-gray-600", "channelManager.sync.joined"]
      : syncNow === "done"
        ? ["text-green-700", "channelManager.sync.done"]
        : syncNow === "failed"
          ? ["text-red-700", "channelManager.sync.failed"]
          : syncNow === "notStarted"
            ? ["text-red-700", "channelManager.sync.notStarted"]
            : null;
  const when = (iso: string | null, key: "lastSent" | "lastChecked") =>
    iso ? t(`channelManager.sync.${key}`, { when: whenText(iso, locale, t, now) }) : null;
  const line = (...parts: Array<string | null>) => parts.filter(Boolean).join(" · ");
  const latest = bookings.latest;
  return (
    <Card
      title={t("channelManager.sync.title")}
      subtitle={t(
        canSyncNow ? "channelManager.sync.subtitleSyncNow" : "channelManager.sync.subtitle",
      )}
    >
      <div className="flex flex-col gap-3 pt-4">
        <SyncRow
          state={syncing ? "running" : prices.status}
          title={t("channelManager.sync.prices")}
          action={action}
          note={
            note && (
              <p
                role={note[0] === "text-gray-600" ? "status" : "alert"}
                className={`text-xs leading-[18px] ${note[0]}`}
              >
                {t(note[1])}
              </p>
            )
          }
          line={
            syncing
              ? line(
                  t("channelManager.sync.sending"),
                  startedAt
                    ? t("channelManager.sync.started", {
                        when: whenText(startedAt, locale, t, now),
                      })
                    : null,
                )
              : prices.status === "never"
                ? t("channelManager.sync.notSentYet")
                : line(
                    t(
                      prices.status === "ok"
                        ? "channelManager.sync.upToDate"
                        : prices.status === "partial"
                          ? "channelManager.sync.someRoomsLeftOut"
                          : prices.status === "retrying"
                            ? "channelManager.sync.retrying"
                            : "channelManager.sync.notReaching",
                    ),
                    when(prices.lastSuccessAt, "lastSent"),
                  )
          }
        />
        <SyncRow
          state={bookings.status}
          title={t("channelManager.sync.bookings")}
          line={
            bookings.status === "never"
              ? t("channelManager.sync.notCheckedYet")
              : line(
                  t(
                    bookings.status === "ok"
                      ? "channelManager.sync.upToDate"
                      : bookings.status === "retrying"
                        ? "channelManager.sync.retrying"
                        : "channelManager.sync.notChecking",
                  ),
                  when(bookings.lastCheckedAt, "lastChecked"),
                )
          }
          extra={
            latest
              ? t("channelManager.sync.latest", {
                  booking: [
                    otaName(latest.channel, t),
                    latest.roomTypeName,
                    stayText(latest.checkIn, latest.checkOut, locale, now),
                  ]
                    .filter(Boolean)
                    .join(", "),
                })
              : null
          }
        />
      </div>
    </Card>
  );
}

function SyncRow({
  state,
  title,
  line,
  extra = null,
  action = null,
  note = null,
}: {
  state: "ok" | "partial" | "retrying" | "failed" | "never" | "running";
  title: string;
  line: string;
  extra?: string | null;
  action?: ReactNode;
  note?: ReactNode;
}) {
  const [circle, icon] = {
    ok: ["bg-green-50", <CheckIcon key="ok" className="h-4 w-4 text-green-600" strokeWidth={2} />],
    running: [
      "bg-gray-100",
      <ArrowPathIcon key="running" className="h-4 w-4 text-gray-600" strokeWidth={2} />,
    ],
    retrying: [
      "bg-amber-50",
      <ArrowPathIcon key="retrying" className="h-4 w-4 text-amber-600" strokeWidth={2} />,
    ],
    failed: [
      "bg-amber-50",
      <ExclamationTriangleIcon key="failed" className="h-4 w-4 text-amber-600" strokeWidth={2} />,
    ],
    partial: [
      "bg-amber-50",
      <ExclamationTriangleIcon key="partial" className="h-4 w-4 text-amber-600" strokeWidth={2} />,
    ],
    never: [
      "bg-gray-100",
      <ClockIcon key="never" className="h-4 w-4 text-gray-500" strokeWidth={2} />,
    ],
  }[state] as [string, ReactNode];
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-gray-200 p-3.5">
      <div className="flex items-start gap-3">
        <span
          aria-hidden="true"
          className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full ${circle}`}
        >
          {icon}
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <p className="text-[13px] font-semibold leading-5 text-gray-900">{title}</p>
          <p className="text-xs leading-[18px] text-gray-600">{line}</p>
          {extra && <p className="text-xs leading-[18px] text-gray-500">{extra}</p>}
        </div>
        {action && <div className="shrink-0 self-center">{action}</div>}
      </div>
      {note && <div className="pl-10">{note}</div>}
    </div>
  );
}

/** VAY-2625: Sync now, or "Syncing…" while a price sync runs (pressed here, joined, or scheduled). */
function SyncNowAction({
  syncing,
  canSyncNow,
  onSyncNow,
}: {
  syncing: boolean;
  canSyncNow: boolean;
  onSyncNow: () => void;
}) {
  const { t } = useTranslation();
  if (syncing)
    return (
      <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-xs font-medium text-gray-600">
        <ArrowPathIcon aria-hidden="true" className="h-3.5 w-3.5" strokeWidth={2} />
        {t("channelManager.sync.syncing")}
      </span>
    );
  if (!canSyncNow) return null;
  return (
    <button
      type="button"
      onClick={onSyncNow}
      className="inline-flex h-9 items-center whitespace-nowrap rounded-lg border border-gray-300 bg-white px-3.5 text-[13px] font-semibold leading-4 text-gray-800 hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-primary-500 focus:ring-offset-2"
    >
      {t("channelManager.sync.syncNow")}
    </button>
  );
}

function Problems({
  problems,
  canSolve,
  solver,
  canRetryImport,
  retryingImport,
  retryImportError,
  onRetryImport,
  syncAction,
}: {
  problems: readonly ProblemCard[];
  canSolve: boolean;
  solver: ProblemSolver;
  canRetryImport: boolean;
  retryingImport: string | null;
  retryImportError: string | null;
  onRetryImport: (alertId: string, round: number) => void;
  syncAction: ReactNode;
}) {
  const { t } = useTranslation();
  const open = t(`channelManager.problems.open.${problems.length === 1 ? "one" : "other"}`, {
    count: problems.length,
  });
  return (
    <section
      aria-label={t("channelManager.problems.title")}
      className="flex flex-col gap-3 rounded-xl border border-amber-200 bg-white p-6"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 className="text-base font-semibold text-gray-900">
          {t("channelManager.problems.title")}
        </h2>
        <p className="text-xs leading-[18px] text-gray-500">
          {canSolve ? open : `${open} · ${t("channelManager.problems.adminsMarkSolved")}`}
        </p>
      </div>
      {retryImportError && (
        <p role="alert" className="text-sm text-red-700">
          {t(retryImportError)}
        </p>
      )}
      {problems.map((problem) => (
        <ProblemRow
          key={problem.key}
          problem={problem}
          canSolve={canSolve}
          solver={solver}
          canRetryImport={canRetryImport}
          retryingImport={retryingImport}
          onRetryImport={onRetryImport}
          syncAction={syncAction}
        />
      ))}
    </section>
  );
}

/**
 * One problem: what happened, then its buttons (Open calendar, Retry import, Mark as solved), side by side from
 * 640 px and under the text on phones. VAY-2744: the dashboard's card shows the same rows.
 */
export function ProblemRow({
  problem,
  canSolve,
  solver,
  canRetryImport,
  retryingImport,
  onRetryImport,
  syncAction = null,
}: {
  problem: ProblemCard;
  canSolve: boolean;
  solver: ProblemSolver;
  canRetryImport: boolean;
  retryingImport: string | null;
  onRetryImport: (alertId: string, round: number) => void;
  syncAction?: ReactNode;
}) {
  const { t } = useTranslation();
  const asking = problem.alertId !== null && solver.asking === problem.alertId;
  return (
    <article
      className={`flex flex-col gap-3 rounded-[10px] p-4 ${problem.retrying ? "bg-gray-50" : "bg-amber-50"}`}
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:gap-3.5">
        <div className="flex min-w-0 flex-1 items-start gap-3.5">
          <span
            aria-hidden="true"
            className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full ${problem.retrying ? "bg-gray-100" : "bg-amber-100"}`}
          >
            {problem.retrying ? (
              <ArrowPathIcon className="h-4 w-4 text-gray-600" strokeWidth={2} />
            ) : (
              <ExclamationTriangleIcon className="h-4 w-4 text-amber-600" strokeWidth={2} />
            )}
          </span>
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <h3 className="text-sm font-semibold text-gray-900">{problem.title}</h3>
            <p className="text-[13px] leading-5 text-gray-700">{problem.body}</p>
            {problem.meta && <p className="text-xs leading-[18px] text-gray-500">{problem.meta}</p>}
          </div>
        </div>
        {problem.syncNow && (
          <div className="flex shrink-0 items-center pl-[42px] sm:pl-0">{syncAction}</div>
        )}
        {!asking && (problem.openCalendar || problem.alertId) && (
          <div className="flex shrink-0 flex-wrap items-center gap-2 pl-[42px] sm:pl-0">
            {problem.openCalendar && (
              <Link
                href="/calendar"
                className="inline-flex h-9 items-center rounded-lg border border-gray-300 bg-white px-3.5 text-[13px] font-semibold leading-4 text-gray-800 hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-primary-500 focus:ring-offset-2"
              >
                {t("channelManager.problems.openCalendar")}
              </Link>
            )}
            {problem.alertId && problem.importRetry && (
              <ImportRetry
                alertId={problem.alertId}
                retry={problem.importRetry}
                canRetry={canRetryImport}
                sending={retryingImport}
                onRetry={onRetryImport}
              />
            )}
            {canSolve && <SolveButton card={problem} solver={solver} />}
          </div>
        )}
      </div>
      <SolveQuestion card={problem} solver={solver} />
    </article>
  );
}

/** VAY-2622: Retry import on a refused OTA booking: the button, "Importing again…" or "Tried 3 times". */
function ImportRetry({
  alertId,
  retry,
  canRetry,
  sending,
  onRetry,
}: {
  alertId: string;
  retry: NonNullable<ProblemCard["importRetry"]>;
  canRetry: boolean;
  sending: string | null;
  onRetry: (alertId: string, round: number) => void;
}) {
  const { t } = useTranslation();
  if (retry.running || sending === alertId)
    return (
      <span
        role="status"
        className="inline-flex items-center gap-1.5 text-xs font-medium text-gray-600"
      >
        <ArrowPathIcon aria-hidden="true" className="h-3.5 w-3.5" strokeWidth={2} />
        {t("channelManager.problems.importRetrying")}
      </span>
    );
  if (retry.usedUp)
    return (
      <span className="text-xs font-medium text-gray-500">
        {t("channelManager.problems.importRetryUsedUp")}
      </span>
    );
  if (!canRetry) return null;
  return (
    <button
      type="button"
      onClick={() => onRetry(alertId, retry.round)}
      disabled={sending !== null}
      className="inline-flex h-9 items-center rounded-lg border border-gray-300 bg-white px-3.5 text-[13px] font-semibold leading-4 text-gray-800 hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-primary-500 focus:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
    >
      {t("channelManager.problems.retryImport")}
    </button>
  );
}

function NotConnected() {
  const { t } = useTranslation();
  return (
    <section
      aria-label={t("channelManager.notConnected.title")}
      className="flex max-w-[640px] flex-col gap-4 rounded-xl border border-gray-200 bg-white p-7"
    >
      <span
        aria-hidden="true"
        className="flex h-10 w-10 items-center justify-center rounded-[10px] bg-gray-100"
      >
        <GlobeAltIcon className="h-5 w-5 text-gray-600" strokeWidth={1.5} />
      </span>
      <div className="flex flex-col gap-1.5">
        <h2 className="text-base font-semibold text-gray-900">
          {t("channelManager.notConnected.title")}
        </h2>
        <p className="text-sm leading-[22px] text-gray-600">
          {t("channelManager.notConnected.body")}
        </p>
      </div>
      <a
        href={CONTACT_URL}
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex w-fit items-center gap-2 text-[13px] font-semibold leading-4 text-primary-600 hover:text-primary-700"
      >
        {t("channelManager.contactTeam")}
        <ArrowRightIcon aria-hidden="true" className="h-3.5 w-3.5" strokeWidth={2} />
      </a>
    </section>
  );
}
