"use client";

import { useCallback, useEffect, useState } from "react";
import {
  ClockIcon,
  EnvelopeIcon,
  LinkIcon,
  QuestionMarkCircleIcon,
  SparklesIcon,
} from "@heroicons/react/24/outline";
import Modal from "@/components/Modal";
import { ApiErrorResponse } from "@/services/api/client";
import { SettingsSubPage } from "@/components/settings/SettingsSubPage";
import { useTranslation } from "@/lib/i18n";
import {
  getAiApps,
  removeAiApp,
  removeAllAiApps,
  setAiAppsEnabled,
  type AiAppConnection,
  type AiAppsOverview,
} from "@/services/api/aiAppsClient";
import GuestDataForAiApps, { guestDataOn, guestDataTitle } from "./GuestDataForAiApps";
import { roleLabel } from "./roleLabel";

/** The maker and the small mark shown for each known AI app (approved VAY-2511 boards). */
const APP_FACES: Record<string, { company: string; mark: string }> = {
  Claude: { company: "Anthropic", mark: "C" },
  "Claude Code": { company: "Anthropic", mark: ">_" },
  ChatGPT: { company: "OpenAI", mark: "G" },
  Codex: { company: "OpenAI", mark: ">_" },
};

type Dialog =
  | { kind: "one"; connection: AiAppConnection }
  | { kind: "all" }
  | { kind: "off" }
  | { kind: "how" };

/**
 * Settings › Connected AI apps (VAY-2514, approved VAY-2511 boards). Everyone sees their own AI
 * apps and can remove them; the account owner sees everyone's, can remove one or all, and has the
 * on/off switch for the whole account. Removing or switching off works on the app's next call.
 */
export default function ConnectedAiApps() {
  const { t, locale } = useTranslation();
  const [overview, setOverview] = useState<AiAppsOverview | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  /** True when the list is fresh. */
  const load = useCallback(async () => {
    try {
      setOverview(await getAiApps());
      setLoadFailed(false);
      return true;
    } catch {
      setLoadFailed(true);
      return false;
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const open = (next: Dialog) => {
    setError("");
    setDialog(next);
  };

  async function act(work: () => Promise<unknown>) {
    setBusy(true);
    setError("");
    try {
      await work();
      setDialog(null);
      // Done, but an old list would still show a removed app as connected.
      if (!(await load())) setError(t("aiApps.reloadError"));
    } catch (failure) {
      const status = failure instanceof ApiErrorResponse ? failure.status : 0;
      if (status === 404) {
        // Someone else removed it meanwhile: show the list as it is now.
        setDialog(null);
        setError((await load()) ? t("aiApps.gone") : t("aiApps.reloadError"));
      } else
        setError(
          t(
            status === 403
              ? "aiApps.forbidden"
              : status === 401
                ? "aiApps.signedOut"
                : "aiApps.error",
          ),
        );
    }
    setBusy(false);
  }

  // "14 Dec" as on the boards; plain "en" would give the US "Dec 14".
  const dateLocale = locale === "en" ? "en-GB" : locale;
  const dateOf = (value: string) => {
    const date = new Date(value);
    return new Intl.DateTimeFormat(dateLocale, {
      day: "numeric",
      month: "short",
      ...(date.getFullYear() === new Date().getFullYear() ? {} : { year: "numeric" }),
    }).format(date);
  };
  /** "2 hours ago", "Today, 09:12", "Yesterday, 18:40", "14 Dec"; inside a sentence "today, 09:12". */
  const usedOf = (value: string, inline = false) => {
    const date = new Date(value);
    const minutes = Math.max(0, Math.round((Date.now() - date.getTime()) / 60_000));
    if (minutes < 60) return t("aiApps.time.minutesAgo", { count: String(Math.max(1, minutes)) });
    if (minutes < 120) return t("aiApps.time.hourAgo");
    if (minutes < 180) return t("aiApps.time.hoursAgo", { count: "2" });
    const time = new Intl.DateTimeFormat(dateLocale, {
      hour: "2-digit",
      minute: "2-digit",
    }).format(date);
    const day = (offset: number) => {
      const other = new Date();
      other.setDate(other.getDate() - offset);
      return other.toDateString() === date.toDateString();
    };
    if (day(0)) return t(inline ? "aiApps.time.todayInline" : "aiApps.time.today", { time });
    if (day(1))
      return t(inline ? "aiApps.time.yesterdayInline" : "aiApps.time.yesterday", { time });
    return dateOf(value);
  };
  const personOf = (connection: AiAppConnection) => connection.personName || connection.personEmail;
  // Several people may connect the same app: other people's rows name whose it is.
  const removeLabel = (connection: AiAppConnection) =>
    connection.mine
      ? t("aiApps.removeNamed", { app: connection.appName })
      : t("aiApps.removeNamedFor", { app: connection.appName, person: personOf(connection) });
  /** "Switched off by you on 16 Dec." */
  const switchedOffWhen = () => {
    const off = overview?.switchedOff;
    if (!off?.at) return t("aiApps.switchedOffPlain");
    const date = dateOf(off.at);
    if (off.byMe) return t("aiApps.switchedOffByYou", { date });
    return off.byName
      ? t("aiApps.switchedOffByName", { name: off.byName, date })
      : t("aiApps.switchedOffOn", { date });
  };

  if (!overview)
    return (
      <SettingsSubPage title={t("aiApps.title")} wide>
        {loadFailed ? (
          <div role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">
            {t("aiApps.loadError")}{" "}
            <button type="button" onClick={() => void load()} className="font-medium underline">
              {t("aiApps.retry")}
            </button>
          </div>
        ) : (
          <p role="status" className="text-sm text-gray-500">
            {t("common.loading")}
          </p>
        )}
      </SettingsSubPage>
    );

  const { connections, owner, connectionsEnabled, accountName } = overview;
  const people = new Set(connections.map((connection) => connection.userId)).size;
  const summary =
    connections.length === 0
      ? undefined
      : connections.length === 1
        ? t("aiApps.summaryOne")
        : owner && people > 1
          ? t("aiApps.summary", { apps: String(connections.length), people: String(people) })
          : t("aiApps.summaryMine", { apps: String(connections.length) });
  const address = overview.mcpAddress;
  // VAY-2529: what the AI apps listed here also see, set in the section above the list: for the
  // owner every app's kinds, for staff what their own apps get by their rights. Nothing while AI
  // apps are off.
  const guestData = overview.guestData;
  const alsoSees = !connectionsEnabled
    ? []
    : owner
      ? guestDataOn(overview)
      : (overview.guestDataForMe ?? []);

  const sectionTitle = owner
    ? connections.length === 0
      ? t("aiApps.noneTitle")
      : t("aiApps.connectedNow")
    : t("aiApps.yours");
  const sectionText = owner
    ? connections.length === 0
      ? t("aiApps.noneText")
      : connectionsEnabled
        ? t("aiApps.ownerText")
        : t("aiApps.stoppedText")
    : connectionsEnabled
      ? t("aiApps.staffText")
      : t("aiApps.staffStoppedText");

  return (
    <SettingsSubPage
      title={t("aiApps.title")}
      description={summary}
      wide
      actions={
        address ? (
          <button
            type="button"
            onClick={() => open({ kind: "how" })}
            className="inline-flex h-9 items-center gap-2 rounded-md border border-gray-300 bg-white px-3 text-sm font-medium text-gray-700 hover:bg-gray-50"
          >
            <QuestionMarkCircleIcon className="h-4 w-4" aria-hidden />
            {t("aiApps.howToConnect")}
          </button>
        ) : undefined
      }
    >
      <div className="flex max-w-[976px] flex-col gap-10">
        {!overview.available && (
          <p role="status" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
            {t("aiApps.notOpen")}
          </p>
        )}
        {error && !dialog && (
          <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">
            {error}
          </p>
        )}

        {owner && (
          <section className="flex items-start gap-4 rounded-xl border border-gray-200 bg-white p-4 md:p-5">
            <span className="hidden h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-primary-50 text-primary-600 sm:flex">
              <SparklesIcon className="h-5 w-5" aria-hidden />
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <h2 id="ai-apps-switch" className="text-[15px] font-semibold text-gray-900">
                  {t("aiApps.switchTitle", { account: accountName })}
                </h2>
                <span
                  className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                    connectionsEnabled ? "bg-green-50 text-green-700" : "bg-gray-100 text-gray-600"
                  }`}
                >
                  {t(connectionsEnabled ? "aiApps.on" : "aiApps.off")}
                </span>
              </div>
              <p className="mt-1 text-[13px] leading-5 text-gray-600">
                {connectionsEnabled
                  ? t("aiApps.switchOnText")
                  : `${switchedOffWhen()} ${t("aiApps.switchOffText")}`}
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-labelledby="ai-apps-switch"
              aria-checked={connectionsEnabled}
              disabled={busy}
              onClick={() =>
                connectionsEnabled ? open({ kind: "off" }) : void act(() => setAiAppsEnabled(true))
              }
              className={`relative mt-1 inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 focus-visible:ring-offset-2 disabled:opacity-50 ${
                connectionsEnabled ? "bg-primary-600" : "bg-gray-300"
              }`}
            >
              <span
                className={`inline-block h-5 w-5 rounded-full bg-white shadow transition-transform ${
                  connectionsEnabled ? "translate-x-5" : "translate-x-0.5"
                }`}
              />
            </button>
          </section>
        )}

        {guestData && <GuestDataForAiApps overview={{ ...overview, guestData }} onChanged={load} />}

        <section className="flex flex-col gap-3">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div className="min-w-0 flex-[1_1_16rem]">
              <h2 className="text-[15px] font-semibold text-gray-900">{sectionTitle}</h2>
              <p className="mt-1 text-[13px] text-gray-600">{sectionText}</p>
              {connections.length > 0 && alsoSees.length > 0 && (
                <p className="mt-2 flex flex-wrap items-center gap-1.5 text-[13px] text-gray-700">
                  {t(owner ? "aiApps.guest.alsoSees" : "aiApps.guest.yoursAlsoSee")}
                  {alsoSees.map((kind) => (
                    <span
                      key={kind}
                      className="rounded-full bg-primary-50 px-2 py-0.5 text-[11px] font-semibold text-primary-700"
                    >
                      {t(guestDataTitle(kind))}
                    </span>
                  ))}
                  <span className="text-gray-500">{t("aiApps.guest.setAbove")}</span>
                </p>
              )}
            </div>
            {connections.length > 0 && (
              <button
                type="button"
                disabled={busy}
                // With one app, "all" is that one app: its own dialog reads right.
                onClick={() =>
                  connections.length === 1
                    ? open({ kind: "one", connection: connections[0]! })
                    : open({ kind: "all" })
                }
                className="h-9 rounded-md border border-red-200 bg-white px-3 text-sm font-medium text-red-700 hover:bg-red-50 disabled:opacity-50"
              >
                {t(owner ? "aiApps.removeAll" : "aiApps.removeAllMine")}
              </button>
            )}
          </div>

          {connections.length === 0 ? (
            <div className="rounded-xl border border-dashed border-gray-300 bg-white p-5">
              <p className="text-sm font-semibold text-gray-900">{t("aiApps.emptyTitle")}</p>
              <p className="mt-1 text-[13px] text-gray-600">{t("aiApps.emptyText")}</p>
              {address && <AddressRow address={address} />}
            </div>
          ) : (
            <div className="overflow-hidden rounded-xl border border-gray-200 bg-white">
              <table className="hidden w-full text-left md:table">
                <thead className="border-b border-gray-200 bg-gray-50 text-[11px] font-semibold uppercase tracking-wide text-gray-500">
                  <tr>
                    <th scope="col" className="px-4 py-3">
                      {t("aiApps.column.app")}
                    </th>
                    <th scope="col" className="px-4 py-3">
                      {t("aiApps.column.by")}
                    </th>
                    <th scope="col" className="px-4 py-3">
                      {t("aiApps.column.connected")}
                    </th>
                    <th scope="col" className="px-4 py-3">
                      {t("aiApps.column.lastUsed")}
                    </th>
                    <th scope="col" className="px-4 py-3">
                      <span className="sr-only">{t("aiApps.column.actions")}</span>
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100 text-sm">
                  {connections.map((connection) => (
                    <tr key={connection.id}>
                      <td className="px-4 py-3">
                        <AppName connection={connection} />
                      </td>
                      <td className="px-4 py-3">
                        <p className="font-medium text-gray-900">
                          {personOf(connection)}
                          {connection.mine && (
                            <span className="font-normal text-gray-500"> {t("aiApps.you")}</span>
                          )}
                        </p>
                        <p className="text-xs text-gray-500">{roleLabel(t, connection)}</p>
                      </td>
                      <td className="px-4 py-3 text-gray-700">{dateOf(connection.createdAt)}</td>
                      <td className="px-4 py-3 text-gray-700">{usedOf(connection.lastUsedAt)}</td>
                      <td className="px-4 py-3 text-right">
                        <RemoveButton
                          disabled={busy}
                          label={removeLabel(connection)}
                          onClick={() => open({ kind: "one", connection })}
                        >
                          {t("aiApps.remove")}
                        </RemoveButton>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <ul className="divide-y divide-gray-100 md:hidden">
                {connections.map((connection) => (
                  <li key={connection.id} className="flex items-center gap-3 px-4 py-3">
                    <div className="min-w-0 flex-1">
                      <AppName
                        connection={connection}
                        detail={`${personOf(connection)}${connection.mine ? ` ${t("aiApps.you")}` : ""} · ${t(
                          "aiApps.usedWhen",
                          { when: usedOf(connection.lastUsedAt, true) },
                        )}`}
                      />
                    </div>
                    <RemoveButton
                      disabled={busy}
                      label={removeLabel(connection)}
                      onClick={() => open({ kind: "one", connection })}
                    >
                      {t("aiApps.remove")}
                    </RemoveButton>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>

        <ul className="flex flex-col gap-2.5 text-[13px] text-gray-600">
          <li className="flex gap-2.5">
            <ClockIcon className="mt-0.5 h-4 w-4 shrink-0 text-gray-400" aria-hidden />
            {t("aiApps.noteLifetime")}
          </li>
          <li className="flex gap-2.5">
            <EnvelopeIcon className="mt-0.5 h-4 w-4 shrink-0 text-gray-400" aria-hidden />
            {t(owner ? "aiApps.noteEmailOwner" : "aiApps.noteEmailStaff")}
          </li>
          {address && (
            <li className="flex gap-2.5">
              <LinkIcon className="mt-0.5 h-4 w-4 shrink-0 text-gray-400" aria-hidden />
              <span>
                {t("aiApps.noteConnectBefore")}{" "}
                <code className="break-all font-mono text-[12px] text-gray-900">{address}</code>
                {t("aiApps.noteConnectAfter")}
              </span>
            </li>
          )}
        </ul>
      </div>

      {dialog && (
        <ConfirmDialog
          dialog={dialog}
          overview={overview}
          busy={busy}
          error={error}
          personOf={personOf}
          onCancel={() => {
            if (busy) return;
            setDialog(null);
            setError("");
          }}
          onConfirm={() => {
            if (dialog.kind === "one") void act(() => removeAiApp(dialog.connection.id));
            if (dialog.kind === "all") void act(() => removeAllAiApps(owner ? "account" : "mine"));
            if (dialog.kind === "off") void act(() => setAiAppsEnabled(false));
          }}
        />
      )}
    </SettingsSubPage>
  );
}

function AppName({ connection, detail }: { connection: AiAppConnection; detail?: string }) {
  const face = APP_FACES[connection.appName];
  return (
    <div className="flex min-w-0 items-center gap-3">
      <span
        aria-hidden
        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-gray-200 bg-gray-50 font-mono text-xs font-semibold text-gray-700"
      >
        {face?.mark ?? connection.appName.slice(0, 1)}
      </span>
      <div className="min-w-0">
        <p className="truncate text-sm font-semibold text-gray-900">{connection.appName}</p>
        <p className="truncate text-xs text-gray-500">{detail ?? face?.company ?? ""}</p>
      </div>
    </div>
  );
}

function RemoveButton({
  disabled,
  label,
  onClick,
  children,
}: {
  disabled: boolean;
  label: string;
  onClick: () => void;
  children: string;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      aria-label={label}
      onClick={onClick}
      className="h-8 shrink-0 rounded-md border border-gray-300 bg-white px-3 text-[13px] font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
    >
      {children}
    </button>
  );
}

function AddressRow({ address }: { address: string }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  return (
    <div className="mt-4 flex items-center gap-2 rounded-lg border border-gray-200 bg-gray-50 py-1.5 pl-3 pr-1.5">
      <code className="min-w-0 flex-1 break-all font-mono text-[13px] text-gray-900">
        {address}
      </code>
      <button
        type="button"
        onClick={() => {
          void navigator.clipboard
            ?.writeText(address)
            .then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 2000);
            })
            .catch(() => undefined);
        }}
        className="h-8 shrink-0 rounded-md border border-gray-300 bg-white px-3 text-[13px] font-medium text-gray-700 hover:bg-gray-50"
      >
        <span aria-live="polite">{t(copied ? "aiApps.copied" : "aiApps.copy")}</span>
      </button>
    </div>
  );
}

function ConfirmDialog({
  dialog,
  overview,
  busy,
  error,
  personOf,
  onCancel,
  onConfirm,
}: {
  dialog: Dialog;
  overview: AiAppsOverview;
  busy: boolean;
  error: string;
  personOf: (connection: AiAppConnection) => string;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const { t, locale } = useTranslation();
  const { connections, owner, accountName } = overview;
  const count = String(connections.length);
  const appList = new Intl.ListFormat(locale, { type: "conjunction" }).format(
    connections
      .map((connection) => connection.appName)
      .filter((name, index, names) => names.indexOf(name) === index),
  );

  let title: string;
  let body: string;
  let confirm: string | null;
  if (dialog.kind === "how") {
    title = t("aiApps.howToConnect");
    body = t("aiApps.howText");
    confirm = null;
  } else if (dialog.kind === "one") {
    const { connection } = dialog;
    title = t("aiApps.removeOneTitle", { app: connection.appName });
    body = connection.mine
      ? t("aiApps.removeOneMine", { app: connection.appName })
      : t("aiApps.removeOneOther", {
          app: connection.appName,
          person: personOf(connection),
        });
    confirm = t("aiApps.removeNamed", { app: connection.appName });
  } else if (dialog.kind === "all") {
    const one = connections.length === 1;
    title = !owner
      ? t("aiApps.removeAllMineTitle")
      : one
        ? t("aiApps.removeAllTitleOne")
        : t("aiApps.removeAllTitle", { count });
    body = owner
      ? t("aiApps.removeAllText", { apps: appList, account: accountName })
      : t("aiApps.removeAllMineText", { apps: appList });
    confirm = !owner
      ? t("aiApps.removeAllMine")
      : one
        ? t("aiApps.remove")
        : t("aiApps.removeAllConfirm", { count });
  } else {
    title = t("aiApps.offTitle", { account: accountName });
    body =
      connections.length === 0
        ? t("aiApps.offTextNone")
        : connections.length === 1
          ? t("aiApps.offTextOne")
          : t("aiApps.offText", { count });
    confirm = t("aiApps.switchOff");
  }

  return (
    // No `footer`: a small centred card on phones too, like the PMS's ConfirmDialog.
    <Modal ariaLabel={title} onClose={onCancel}>
      <h2 className="text-lg font-semibold text-gray-900">{title}</h2>
      <p className="mt-2 text-sm text-gray-600">{body}</p>
      {dialog.kind === "how" && overview.mcpAddress && <AddressRow address={overview.mcpAddress} />}
      {error && (
        <p role="alert" className="mt-4 rounded-lg bg-red-50 p-3 text-sm text-red-700">
          {error}
        </p>
      )}
      <div className="mt-6 flex justify-end gap-3">
        <button
          type="button"
          disabled={busy}
          onClick={onCancel}
          className="rounded-lg border border-gray-300 px-4 py-2 text-sm"
        >
          {t(confirm ? "common.cancel" : "common.close")}
        </button>
        {confirm && (
          <button
            type="button"
            disabled={busy}
            onClick={onConfirm}
            className="rounded-lg bg-red-600 px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
          >
            {confirm}
          </button>
        )}
      </div>
    </Modal>
  );
}
