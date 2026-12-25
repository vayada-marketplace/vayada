"use client";

import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import {
  ArrowPathIcon,
  BanknotesIcon,
  BellIcon,
  CalendarIcon,
  ChatBubbleLeftRightIcon,
  CheckCircleIcon,
  CheckIcon,
  ExclamationTriangleIcon,
  TicketIcon,
  UserPlusIcon,
  XCircleIcon,
  XMarkIcon,
} from "@heroicons/react/24/outline";
import {
  NOTIFICATION_TABS,
  badgeLabel,
  groupNotifications,
  itemsForTab,
  notificationActionLabel,
  notificationRow,
  syncAlertText,
  unreadForTab,
  type NotificationAction,
  type NotificationGroup,
  type NotificationRow,
  type NotificationTab,
  type Translate,
} from "./notificationRows";
import type { HostNotification, HostNotificationSyncAlert } from "./hostNotifications";
import type { useHostNotifications } from "./useHostNotifications";
import type { SyncRetryState } from "./useSyncRetry";

const TAB_LABEL: Record<NotificationTab, string> = {
  all: "notifications.tab.all",
  bookings: "notifications.tab.bookings",
  needs_action: "notifications.tab.needsAction",
  updates: "notifications.tab.updates",
};
const EMPTY_TAB_BODY: Record<NotificationTab, string> = {
  all: "notifications.empty.all",
  bookings: "notifications.empty.bookings",
  needs_action: "notifications.empty.needsAction",
  updates: "notifications.empty.updates",
};
const TONE: Record<NotificationRow["tone"], { icon: typeof BellIcon; tile: string }> = {
  new: { icon: CalendarIcon, tile: "bg-green-50 text-green-600" },
  modified: { icon: ArrowPathIcon, tile: "bg-blue-50 text-blue-600" },
  cancelled: { icon: XCircleIcon, tile: "bg-gray-100 text-gray-500" },
  payment: { icon: BanknotesIcon, tile: "bg-red-50 text-red-600" },
  promo: { icon: TicketIcon, tile: "bg-amber-50 text-amber-600" },
  team: { icon: UserPlusIcon, tile: "bg-primary-50 text-primary-600" },
  // Concierge (VAY-2552): a chat for the team, Instagram not connected, reconnect soon.
  concierge: { icon: ChatBubbleLeftRightIcon, tile: "bg-pink-50 text-pink-700" },
  connection: { icon: ExclamationTriangleIcon, tile: "bg-red-50 text-red-600" },
  reconnect: { icon: ArrowPathIcon, tile: "bg-amber-50 text-amber-600" },
  // A live rate closed on Booking.com and Airbnb (VAY-2697).
  rateClosed: { icon: ExclamationTriangleIcon, tile: "bg-amber-50 text-amber-600" },
  // An open problem from PMS → Channel manager (VAY-2744).
  channelProblem: { icon: ExclamationTriangleIcon, tile: "bg-red-50 text-red-600" },
};
/** How long "Marked as solved · Undo" shows (VAY-2744). */
export const SOLVED_UNDO_MS = 8_000;
const AMOUNT_TONE: Record<NotificationRow["amountTone"], string> = {
  green: "text-green-700",
  red: "text-red-700",
  grey: "text-gray-500",
  default: "text-gray-700",
};
const SECONDARY_BUTTON =
  "inline-flex h-[30px] items-center gap-1.5 rounded-[7px] border border-gray-300 bg-white px-3 text-[13px] font-medium text-gray-700 hover:bg-gray-50";
// A needs-action item's own action (VAY-2591): brand blue.
const PRIMARY_BUTTON =
  "inline-flex h-[30px] items-center rounded-[7px] bg-primary-600 px-3 text-[13px] font-medium text-white hover:bg-primary-700";
// On touch screens (no hover) the mark button sits with the row's buttons, under the text.
const TOUCH_MARK_BUTTON =
  "hidden h-[30px] items-center gap-1.5 rounded-[7px] border border-gray-300 bg-white px-3 text-[13px] font-medium text-primary-600 hover:bg-gray-50 [@media(hover:none)]:inline-flex";
// With a mouse it takes the label's place while the row is hovered, or while it has keyboard focus.
const HOVER_MARK_BUTTON =
  "pointer-events-none absolute -top-1 right-0 inline-flex h-7 items-center gap-1 whitespace-nowrap rounded-lg border border-gray-200 bg-white px-2.5 text-xs font-semibold text-primary-600 opacity-0 shadow-sm transition-opacity hover:bg-gray-50 focus-visible:pointer-events-auto focus-visible:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100 [@media(hover:none)]:hidden";

type Notifications = ReturnType<typeof useHostNotifications>;

/** What the bell's buttons do in the app that shows it: links (Booking Admin and PMS open different pages)
 * and the shared Retry sync (useSyncRetry). */
export type NotificationActions = {
  act: (key: string, read: boolean, action: NotificationAction) => void;
  retrySync: (alert: HostNotificationSyncAlert) => Promise<void>;
  openChannelManager: (alert: HostNotificationSyncAlert) => Promise<void>;
  sync: SyncRetryState;
  resetSync: () => void;
};

/** The notifications bell and panel (VAY-2349), in Booking Admin's and PMS's top bars (VAY-2591): a
 * dropdown from 768 px, a full-width sheet under the header on phones. Each app passes its own translations
 * (the `notifications.*` and `layout.header.notifications` keys). */
export default function NotificationsBell({
  hotelName,
  notifications,
  actions,
  t,
  locale,
}: {
  hotelName: string;
  notifications: Notifications;
  actions: NotificationActions;
  t: Translate;
  locale: string;
}) {
  const { feed, status, markRead, markUnread, markDone, markAllRead } = notifications;
  const { solveChannelProblem, unsolveChannelProblem } = notifications;
  const { sync, resetSync, retrySync, openChannelManager } = actions;
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<NotificationTab>("all");
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  // VAY-2744: a channel problem asking its question, being solved, or just solved (with Undo).
  const [asking, setAsking] = useState<string | null>(null);
  const [solving, setSolving] = useState<string | null>(null);
  const [solved, setSolved] = useState<{ alertId: string } | null>(null);
  const [solveFailed, setSolveFailed] = useState<"solve" | "undo" | null>(null);

  // Another property: nothing to answer or undo there.
  useEffect(() => {
    setAsking(null);
    setSolved(null);
    setSolveFailed(null);
  }, [notifications.propertyId]);

  useEffect(() => {
    if (!solved) return;
    const timer = window.setTimeout(() => setSolved(null), SOLVED_UNDO_MS);
    return () => window.clearTimeout(timer);
  }, [solved]);

  useEffect(() => {
    if (!open) return;
    // Into the panel, so keyboard and screen reader users land on what just opened.
    panel.current?.focus();
    const onPointer = (event: MouseEvent) => {
      if (box.current && !box.current.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  // The green "synced" line shows after a successful retry, until the panel closes.
  useEffect(() => {
    if (!open) resetSync();
  }, [open, resetSync]);

  // Nothing until the first read answers: people the feed refuses (PMS front desk without the Booking
  // Engine) never see the bell flash up and vanish.
  if (status === "unavailable" || (status === "loading" && !feed)) return null;

  const unread = feed?.unread.all ?? 0;
  // Red with nothing unread: the sync error was read but is still failing (a dot without a count).
  const badge = feed?.badge ?? "none";
  const now = new Date();
  const context = { t, locale, timeZone: feed?.timeZone ?? "UTC", now };
  const synced = sync === "succeeded";

  const act = (row: NotificationRow, action: NotificationAction) => {
    if (action.kind !== "contact_guest") setOpen(false);
    actions.act(row.key, row.read, action);
  };

  const solve = async (row: NotificationRow, confirmed: boolean) => {
    if (!row.solve) return;
    const { alertId } = row.solve;
    setSolving(row.key);
    setSolveFailed(null);
    try {
      await solveChannelProblem(row.key, alertId, confirmed);
      setAsking(null);
      setSolved({ alertId });
      // Its row goes: keep the focus in the panel.
      panel.current?.focus();
    } catch {
      setSolveFailed("solve");
    } finally {
      setSolving(null);
    }
  };
  const undoSolve = async () => {
    if (!solved) return;
    const { alertId } = solved;
    setSolved(null);
    setSolveFailed(null);
    try {
      await unsolveChannelProblem(alertId);
    } catch {
      setSolveFailed("undo");
    }
  };

  const onTabKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const next =
      (NOTIFICATION_TABS.indexOf(tab) + step + NOTIFICATION_TABS.length) % NOTIFICATION_TABS.length;
    setTab(NOTIFICATION_TABS[next]!);
    tabs.current[next]?.focus();
  };

  const items = feed ? itemsForTab(feed.items, tab) : [];
  // Needs action lists what is still to do as one group; the other tabs group by day.
  const groups: { group: NotificationGroup; items: HostNotification[] }[] = !feed
    ? []
    : tab === "needs_action"
      ? items.length > 0
        ? [{ group: "todo", items }]
        : []
      : groupNotifications(items, feed.timeZone, now);
  const alert = feed?.syncAlert ?? null;
  const showAlert = alert !== null && !synced && (tab === "all" || tab === "needs_action");
  const nothingAtAll = feed !== null && feed.items.length === 0 && alert === null && !synced;

  return (
    <div className="relative" ref={box}>
      <button
        ref={button}
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={
          unread > 0
            ? t("notifications.bellUnread", { count: unread })
            : feed?.syncAlert
              ? t("notifications.bellSyncFailed")
              : t("layout.header.notifications")
        }
        className={`relative flex rounded-md p-1.5 transition-colors ${
          open ? "bg-gray-100 text-gray-700" : "text-gray-500 hover:bg-gray-50 hover:text-gray-700"
        }`}
      >
        <BellIcon className="h-4 w-4" />
        {badge !== "none" && (
          <span
            data-testid="notifications-badge"
            data-tone={badge}
            className={`absolute rounded-full ring-2 ring-white ${
              badge === "red" ? "bg-red-600" : "bg-primary-600"
            } ${
              unread > 0
                ? "-right-1 -top-[3px] flex h-4 min-w-4 items-center justify-center px-1 text-[10px] font-bold leading-3 text-white"
                : "right-0.5 top-0.5 h-2 w-2"
            }`}
          >
            {unread > 0 ? badgeLabel(unread) : null}
          </span>
        )}
      </button>

      {open && (
        <div
          ref={panel}
          tabIndex={-1}
          role="dialog"
          aria-label={t("layout.header.notifications")}
          className="fixed inset-x-0 bottom-0 top-12 z-50 flex flex-col overflow-hidden border-t border-gray-200 bg-white md:absolute md:inset-x-auto md:bottom-auto md:right-0 md:top-full md:mt-1.5 md:max-h-[min(640px,calc(100vh-64px))] md:w-[400px] md:rounded-xl md:border md:shadow-[0_12px_32px_rgba(17,24,39,0.14),0_2px_6px_rgba(17,24,39,0.06)] focus:outline-none"
        >
          <div className="flex shrink-0 items-center justify-between px-4 pb-3 pt-4">
            <div className="flex items-center gap-2">
              <h2 className="text-[15px] font-semibold leading-[22px] text-gray-900">
                {t("layout.header.notifications")}
              </h2>
              {unread > 0 && (
                <span className="flex h-5 items-center rounded-full bg-primary-50 px-2 text-xs font-semibold text-primary-600">
                  {t("notifications.newCount", { count: unread })}
                </span>
              )}
            </div>
            <div className="flex items-center gap-4">
              {unread > 0 && (
                <button
                  type="button"
                  onClick={() => feed && void markAllRead(feed)}
                  className="text-[13px] font-medium text-primary-600 hover:text-primary-700"
                >
                  {t("notifications.markAllRead")}
                </button>
              )}
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label={t("notifications.close")}
                className="text-gray-500 hover:text-gray-700 md:hidden"
              >
                <XMarkIcon className="h-5 w-5" />
              </button>
            </div>
          </div>

          <div
            role="tablist"
            aria-label={t("layout.header.notifications")}
            onKeyDown={onTabKey}
            className="flex shrink-0 items-center gap-0.5 overflow-x-auto border-b border-gray-200 px-2.5 pb-3 md:gap-1 md:px-3"
          >
            {NOTIFICATION_TABS.map((name, index) => {
              const count = feed ? unreadForTab(feed, name) : 0;
              const active = name === tab;
              return (
                <button
                  key={name}
                  ref={(element) => {
                    tabs.current[index] = element;
                  }}
                  id={`notifications-tab-${name}`}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  aria-controls="notifications-tabpanel"
                  tabIndex={active ? 0 : -1}
                  onClick={() => setTab(name)}
                  className={`flex h-[30px] shrink-0 items-center gap-1.5 rounded-full px-2.5 text-[13px] ${
                    active
                      ? "bg-primary-600 font-semibold text-white"
                      : "font-medium text-gray-600 hover:bg-gray-50"
                  }`}
                >
                  {t(TAB_LABEL[name])}
                  {count > 0 && (
                    <span
                      className={`flex h-[18px] min-w-[18px] items-center justify-center rounded-full px-[5px] text-[11px] font-bold ${
                        active ? "bg-white text-primary-600" : "bg-primary-50 text-primary-600"
                      }`}
                    >
                      {badgeLabel(count)}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          <div
            id="notifications-tabpanel"
            role="tabpanel"
            aria-labelledby={`notifications-tab-${tab}`}
            className="min-h-0 flex-1 overflow-y-auto"
          >
            {!feed && (
              <p className="px-4 py-10 text-center text-[13px] text-gray-500">
                {status === "failed" ? t("notifications.loadFailed") : t("notifications.loading")}
              </p>
            )}

            {solved && (
              <div
                role="status"
                className="mx-4 mb-1 mt-3 flex items-center gap-2.5 rounded-[10px] bg-gray-900 px-3 py-2.5 text-[13px] text-white"
              >
                <CheckCircleIcon className="h-[18px] w-[18px] shrink-0 text-green-400" />
                <span className="flex-1 font-medium">
                  {t("notifications.channelProblem.solved")}
                </span>
                <button
                  type="button"
                  onClick={() => void undoSolve()}
                  className="font-semibold text-white underline underline-offset-2 hover:text-gray-200"
                >
                  {t("notifications.channelProblem.undo")}
                </button>
              </div>
            )}
            {solveFailed && (
              <p role="alert" className="mx-4 mb-1 mt-3 text-[13px] text-red-700">
                {t(
                  solveFailed === "solve"
                    ? "notifications.channelProblem.solveFailed"
                    : "notifications.channelProblem.undoFailed",
                )}
              </p>
            )}

            {synced && (tab === "all" || tab === "needs_action") && (
              <div
                role="status"
                className="mx-4 mb-1 mt-3 flex items-center gap-2.5 rounded-[10px] border border-green-200 bg-green-50 px-3 py-2.5 text-[13px]"
              >
                <CheckCircleIcon className="h-[18px] w-[18px] shrink-0 text-green-600" />
                <span className="font-semibold text-green-800">
                  {t("notifications.sync.synced")}
                </span>
                <span className="text-green-700">· {t("notifications.time.justNow")}</span>
              </div>
            )}

            {showAlert && alert && (
              <div className="mx-4 mb-1 mt-3 flex gap-3 rounded-[10px] border border-red-200 bg-red-50 p-3.5">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-red-100">
                  <ExclamationTriangleIcon className="h-[18px] w-[18px] text-red-600" />
                </span>
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-sm font-semibold text-red-800">
                      {t("notifications.sync.title")}
                    </h3>
                    <span className="flex h-[18px] items-center rounded border border-red-200 bg-white px-1.5 text-[10px] font-bold tracking-[0.06em] text-red-700">
                      {t("notifications.sync.urgent")}
                    </span>
                  </div>
                  <p className="text-[13px] leading-[19px] text-red-800">
                    {syncAlertText(alert, context)}
                  </p>
                  {(sync === "failed" || sync === "slow") && (
                    <p role="alert" className="text-xs text-red-700">
                      {t(
                        sync === "failed"
                          ? "notifications.sync.retryFailed"
                          : "notifications.sync.stillRunning",
                      )}
                    </p>
                  )}
                  {(alert.canRetry || alert.canViewDetails) && (
                    <div className="mt-1.5 flex flex-wrap gap-2">
                      {alert.canRetry && (
                        <button
                          type="button"
                          disabled={sync === "running"}
                          onClick={() => void retrySync(alert)}
                          className="inline-flex h-[30px] items-center rounded-[7px] bg-red-700 px-3 text-[13px] font-medium text-white hover:bg-red-800 disabled:opacity-70"
                        >
                          {sync === "running"
                            ? t("notifications.sync.syncing")
                            : t("notifications.sync.retry")}
                        </button>
                      )}
                      {alert.canViewDetails && (
                        <button
                          type="button"
                          onClick={() => {
                            // In PMS the page changes under the header: close the panel too.
                            setOpen(false);
                            void openChannelManager(alert);
                          }}
                          className="inline-flex h-[30px] items-center rounded-[7px] border border-red-200 bg-white px-3 text-[13px] font-medium text-red-800 hover:bg-red-50"
                        >
                          {t("notifications.sync.viewDetails")}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </div>
            )}

            {feed && nothingAtAll && !solved && (
              <Empty
                title={t("notifications.caughtUp.title")}
                body={t("notifications.caughtUp.body", { hotel: hotelName })}
                caughtUp
              />
            )}
            {feed && !nothingAtAll && items.length === 0 && !(showAlert || synced) && (
              <Empty
                title={t("notifications.empty.title")}
                body={t(EMPTY_TAB_BODY[tab], { hotel: hotelName })}
              />
            )}

            {groups.map(({ group, items: grouped }) => (
              <section key={group} aria-label={t(`notifications.group.${group}`)}>
                <h3 className="px-4 pb-1.5 pt-3.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-gray-500">
                  {t(`notifications.group.${group}`)}
                </h3>
                <ul className="flex flex-col gap-1 px-2 pb-2">
                  {grouped.map((item) => (
                    <Row
                      key={item.key}
                      t={t}
                      row={notificationRow(item, context)}
                      done={item.done}
                      todo={item.category === "needs_action" && !item.done}
                      card={group === "todo"}
                      onMarkRead={(key) => void markRead([key])}
                      onMarkUnread={(key) => void markUnread([key])}
                      onMarkDone={(key) => {
                        void markDone([key]);
                        // Its button goes with it: keep the focus in the panel.
                        panel.current?.focus();
                      }}
                      onAction={act}
                      asking={asking === item.key}
                      solving={solving === item.key}
                      onSolve={(row) => {
                        if (row.solve?.ask) setAsking(row.key);
                        else void solve(row, false);
                      }}
                      onAnswer={(row, yes) => {
                        if (yes) void solve(row, true);
                        else {
                          setAsking(null);
                          // Its "Mark as solved" comes back; keep the focus in the panel.
                          panel.current?.focus();
                        }
                      }}
                    />
                  ))}
                </ul>
              </section>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/** One notification (VAY-2591): unread rows are light blue with a "New" label, read rows white with "Read",
 * done rows say "Done". Hovering the row turns the label into "Mark as read", "Mark as unread" or "Mark as
 * not done" (keyboard users tab to it); on touch screens that button always shows, under the text. An item
 * that needs action has its own action in brand blue and "Mark as done"; in the Needs action tab it is an
 * amber "To do" card. */
function Row({
  t,
  row,
  done,
  todo,
  card,
  onMarkRead,
  onMarkUnread,
  onMarkDone,
  onAction,
  asking,
  solving,
  onSolve,
  onAnswer,
}: {
  t: Translate;
  row: NotificationRow;
  done: boolean;
  todo: boolean;
  card: boolean;
  onMarkRead: (key: string) => void;
  onMarkUnread: (key: string) => void;
  onMarkDone: (key: string) => void;
  onAction: (row: NotificationRow, action: NotificationAction) => void;
  asking: boolean;
  solving: boolean;
  onSolve: (row: NotificationRow) => void;
  onAnswer: (row: NotificationRow, yes: boolean) => void;
}) {
  // VAY-2744: a channel problem is solved, never "done"; only people who may Retry import solve it.
  const problem = row.tone === "channelProblem";
  const { icon: Icon, tile } = TONE[row.tone];
  const action = row.action;
  const unread = !row.read;
  const label = action ? notificationActionLabel(action, t) : "";
  const status = unread
    ? "notifications.status.new"
    : done
      ? "notifications.status.done"
      : "notifications.status.read";
  // Unread: mark read. Done: undo it for the team ("Mark as not done"). Read: mark unread.
  const mark = unread
    ? { label: "notifications.markRead", named: "notifications.markReadNamed", run: onMarkRead }
    : done
      ? {
          label: "notifications.markNotDone",
          named: "notifications.markNotDoneNamed",
          run: onMarkUnread,
        }
      : {
          label: "notifications.markUnread",
          named: "notifications.markUnreadNamed",
          run: onMarkUnread,
        };
  const markButton = (className: string, hoverMark = false) => (
    <button
      type="button"
      onClick={() => mark.run(row.key)}
      aria-label={t(mark.named, { title: row.title })}
      data-hover-mark={hoverMark ? "" : undefined}
      className={className}
    >
      {unread && <CheckIcon className="h-3.5 w-3.5" aria-hidden="true" />}
      {t(mark.label)}
    </button>
  );
  return (
    <li
      data-testid="notification-row"
      data-unread={unread ? "true" : undefined}
      data-done={done ? "true" : undefined}
      className={`group flex gap-3 rounded-xl p-3 ${
        card
          ? "border border-amber-200 bg-amber-50"
          : unread
            ? "bg-[#F5F7FF] hover:bg-primary-50 hover:ring-1 hover:ring-inset hover:ring-primary-200"
            : "hover:bg-gray-50"
      }`}
    >
      <span
        className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${
          card ? `border border-amber-200 ${tile}` : unread ? tile : "bg-gray-100 text-gray-400"
        }`}
      >
        <Icon className="h-[17px] w-[17px]" />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="flex items-start justify-between gap-2">
          <p
            className={`text-sm ${unread ? "font-semibold text-gray-900" : "font-medium text-gray-600"}`}
          >
            {unread && <span className="sr-only">{t("notifications.unread")}: </span>}
            {done && !unread && <span className="sr-only">{t("notifications.status.done")}: </span>}
            {row.title}
          </p>
          {row.amount && (
            // The hover button is wider than the label it replaces and would cover the amount, so the
            // amount steps aside while the button shows (hover, or keyboard focus on it).
            <span
              className={`shrink-0 text-[13px] font-semibold transition-opacity [@media(hover:hover)]:group-hover:opacity-0 group-has-[[data-hover-mark]:focus-visible]:opacity-0 ${AMOUNT_TONE[row.amountTone]}`}
            >
              {row.amount}
            </span>
          )}
        </div>
        <p
          className={`text-[13px] leading-[18px] ${unread || card ? "text-gray-700" : "text-gray-500"}`}
        >
          {row.detail}
        </p>
        <p className="text-xs text-gray-500">{row.meta}</p>
        {asking && row.solve?.ask && (
          <div
            role="group"
            aria-label={t(`notifications.channelProblem.ask.${row.solve.ask}`)}
            className="mt-2 flex flex-col gap-2 rounded-lg border border-gray-200 bg-white p-2.5"
          >
            <p className="text-[13px] font-medium text-gray-900">
              {t(`notifications.channelProblem.ask.${row.solve.ask}`)}
            </p>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                // The question took the focused "Mark as solved"'s place: keyboard users land on it.
                autoFocus
                onClick={() => onAnswer(row, true)}
                disabled={solving}
                className={`${PRIMARY_BUTTON} disabled:cursor-not-allowed disabled:opacity-50`}
              >
                {t("notifications.channelProblem.yesSolved")}
              </button>
              <button
                type="button"
                onClick={() => onAnswer(row, false)}
                className={SECONDARY_BUTTON}
              >
                {t("notifications.channelProblem.notYet")}
              </button>
            </div>
          </div>
        )}
        <div
          className={`mt-2 flex-wrap gap-2 ${asking ? "hidden" : action || todo ? "flex" : "hidden [@media(hover:none)]:flex"}`}
        >
          {action && (
            <button
              type="button"
              onClick={() => onAction(row, action)}
              className={todo ? PRIMARY_BUTTON : SECONDARY_BUTTON}
            >
              {label}
            </button>
          )}
          {problem && row.solve && (
            <button
              type="button"
              onClick={() => onSolve(row)}
              disabled={solving}
              aria-label={t("notifications.channelProblem.markSolvedNamed", { title: row.title })}
              className={`${SECONDARY_BUTTON} disabled:cursor-not-allowed disabled:opacity-50`}
            >
              <CheckIcon className="h-3.5 w-3.5" aria-hidden="true" />
              {t("notifications.channelProblem.markSolved")}
            </button>
          )}
          {todo && !problem && (
            <button
              type="button"
              onClick={() => onMarkDone(row.key)}
              aria-label={t("notifications.markDoneNamed", { title: row.title })}
              className={SECONDARY_BUTTON}
            >
              <CheckIcon className="h-3.5 w-3.5" aria-hidden="true" />
              {t("notifications.markDone")}
            </button>
          )}
          {markButton(TOUCH_MARK_BUTTON)}
        </div>
      </div>
      <div className="relative flex shrink-0 items-start justify-end">
        <span
          aria-hidden="true"
          data-testid="notification-status"
          className={`flex h-5 items-center gap-1 rounded-md px-1.5 text-[11px] font-semibold transition-opacity [@media(hover:hover)]:group-hover:opacity-0 ${
            unread ? "bg-primary-50 text-primary-600" : done ? "text-green-700" : "text-gray-500"
          }`}
        >
          {done && !unread && <CheckIcon className="h-3 w-3" />}
          {t(status)}
        </span>
        {markButton(HOVER_MARK_BUTTON, true)}
      </div>
    </li>
  );
}

function Empty({
  title,
  body,
  caughtUp = false,
}: {
  title: string;
  body: string;
  caughtUp?: boolean;
}) {
  const Icon = caughtUp ? CheckCircleIcon : BellIcon;
  return (
    <div className="flex flex-col items-center gap-2 px-8 pb-11 pt-10 text-center">
      <span
        className={`mb-1 flex h-11 w-11 items-center justify-center rounded-full ${
          caughtUp ? "bg-green-50 text-green-600" : "bg-gray-100 text-gray-400"
        }`}
      >
        <Icon className="h-[22px] w-[22px]" />
      </span>
      <p className="text-[15px] font-semibold text-gray-900">{title}</p>
      <p className="max-w-[280px] text-[13px] leading-[19px] text-gray-500">{body}</p>
    </div>
  );
}
