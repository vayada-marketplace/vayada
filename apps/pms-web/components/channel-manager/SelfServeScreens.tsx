"use client";

import {
  ArrowPathIcon,
  ArrowRightIcon,
  CheckIcon,
  ExclamationTriangleIcon,
  InformationCircleIcon,
} from "@heroicons/react/24/outline";
import Link from "next/link";
import type { ReactNode } from "react";

import { useTranslation } from "@/lib/i18n";
import { ApiErrorResponse } from "@/services/api/client";
import {
  SELF_SERVE_STEPS,
  type SelfServeReadiness,
  type SelfServeSetup,
} from "@/services/channelManager/selfServe";

import { listText } from "./channelManagerText";

const MARKETING_BASE_URL = process.env.NEXT_PUBLIC_MARKETING_URL || "https://vayada.com";
const CONTACT_URL = `${MARKETING_BASE_URL}/contact`;
const K = "channelManager.selfServe";

export type AvailableReadiness = Extract<SelfServeReadiness, { available: true }>;

/** The message key for a Start or Retry the API refused (409 code, 403) or that didn't arrive. */
export function selfServeErrorKey(error: unknown): string {
  if (error instanceof ApiErrorResponse) {
    if (error.status === 403) return `${K}.error.forbidden`;
    const code = (error.data as { code?: unknown } | undefined)?.code;
    if (
      code === "not_ready" ||
      code === "setup_exists" ||
      code === "not_stopped" ||
      code === "not_in_pilot"
    )
      return `${K}.error.${code}`;
    if (code === "channex_binding_exists" || code === "channex_historical_binding_required")
      return `${K}.error.channex_binding`;
    if (code === "revoked") return `${K}.setup.failure.revoked`;
  }
  return `${K}.error.other`;
}

/**
 * VAY-2659 (self-serve part 5): the hotel's own way to Booking.com and Airbnb, screens 1 (ready check) and 2
 * (set-up in Channex) of the approved design (decision 275). Shown only where the API says self-serve is
 * available; the account owner starts and retries, everyone else who reads the page sees the same steps.
 */
export function SelfServeScreens({
  readiness,
  setup,
  starting = false,
  startError = null,
  onStart = () => undefined,
  retrying = false,
  retryError = null,
  onRetry = () => undefined,
}: {
  readiness: AvailableReadiness;
  setup: SelfServeSetup | null;
  starting?: boolean;
  /** Message key of the last Start that failed. */
  startError?: string | null;
  onStart?: () => void;
  retrying?: boolean;
  /** Message key of the last Retry that failed. */
  retryError?: string | null;
  onRetry?: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="p-4 md:p-6">
      <div className="flex max-w-[1080px] flex-col gap-5">
        <div>
          <h1 className="text-xl font-bold text-gray-900">{t("channelManager.title")}</h1>
          <p className="mt-1 text-sm leading-[22px] text-gray-500">
            {t("channelManager.subtitle")}
          </p>
        </div>
        {setup ? (
          <SetupProgress
            setup={setup}
            owner={readiness.owner}
            retrying={retrying}
            retryError={retryError}
            onRetry={onRetry}
          />
        ) : (
          <ReadyCheck
            readiness={readiness}
            starting={starting}
            startError={startError}
            onStart={onStart}
          />
        )}
      </div>
    </div>
  );
}

function Panel({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section
      aria-label={label}
      className="flex w-full max-w-[720px] flex-col gap-5 rounded-xl border border-gray-200 bg-white p-5 sm:p-7"
    >
      {children}
    </section>
  );
}

function ContactLink() {
  const { t } = useTranslation();
  return (
    <a
      href={CONTACT_URL}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex w-fit items-center gap-2 text-[13px] font-semibold leading-4 text-primary-600 hover:text-primary-700"
    >
      {t("channelManager.contactTeam")}
      <ArrowRightIcon aria-hidden="true" className="h-3.5 w-3.5" strokeWidth={2} />
    </a>
  );
}

const primaryButton =
  "inline-flex h-10 items-center justify-center gap-2 rounded-lg bg-gray-900 px-4 text-sm font-semibold text-white hover:bg-gray-800 focus:outline-none focus:ring-2 focus:ring-primary-500 focus:ring-offset-2 disabled:cursor-not-allowed disabled:bg-gray-300";

type CheckState = "ok" | "todo" | "info";

function CheckRow({
  state,
  label,
  details,
  link,
}: {
  state: CheckState;
  label: string;
  details: readonly string[];
  link?: { href: string; label: string } | null;
}) {
  const { t } = useTranslation();
  const icon = {
    ok: (
      <span className="flex h-5 w-5 items-center justify-center rounded-full bg-green-100">
        <CheckIcon className="h-3 w-3 text-green-700" strokeWidth={3} />
      </span>
    ),
    todo: (
      <span className="flex h-5 w-5 items-center justify-center rounded-full bg-amber-100">
        <ExclamationTriangleIcon className="h-3 w-3 text-amber-700" strokeWidth={2.5} />
      </span>
    ),
    info: (
      <span className="flex h-5 w-5 items-center justify-center rounded-full bg-gray-100">
        <InformationCircleIcon className="h-3.5 w-3.5 text-gray-600" strokeWidth={2} />
      </span>
    ),
  }[state];
  return (
    <li className="flex gap-3 border-b border-gray-100 py-3 last:border-b-0">
      <span aria-hidden="true" className="mt-px shrink-0">
        {icon}
      </span>
      <div className="flex min-w-0 flex-col gap-1">
        <p className="text-sm font-semibold leading-5 text-gray-900">
          {label}
          <span className="sr-only">: {t(`${K}.checks.state.${state}`)}</span>
        </p>
        {details.map((detail) => (
          <p
            key={detail}
            className={`text-[13px] leading-5 ${state === "todo" ? "text-amber-800" : "text-gray-600"}`}
          >
            {detail}
          </p>
        ))}
        {link && (
          <Link
            href={link.href}
            className="inline-flex w-fit items-center gap-1.5 text-[13px] font-semibold leading-5 text-primary-600 hover:text-primary-700"
          >
            {link.label}
            <ArrowRightIcon aria-hidden="true" className="h-3.5 w-3.5" strokeWidth={2} />
          </Link>
        )}
      </div>
    </li>
  );
}

function formatDate(date: string, locale: string) {
  return new Intl.DateTimeFormat(locale, {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${date}T00:00:00.000Z`));
}

/** Screen 1: the ready check, then Start (the account owner only). */
function ReadyCheck({
  readiness,
  starting,
  startError,
  onStart,
}: {
  readiness: AvailableReadiness;
  starting: boolean;
  startError: string | null;
  onStart: () => void;
}) {
  const { t, locale } = useTranslation();
  const { rooms, prices, calendar, timeZoneAndCurrency: zone } = readiness.checks;
  const names = (list: readonly string[]) => listText(list, locale);
  const plural = (list: readonly string[]) => (list.length === 1 ? "one" : "other");

  const roomDetails = rooms.ok
    ? [
        `${t(`${K}.checks.roomTypes.${rooms.roomTypes === 1 ? "one" : "other"}`, { count: rooms.roomTypes })}, ${t(
          `${K}.checks.roomCount.${rooms.rooms === 1 ? "one" : "other"}`,
          { count: rooms.rooms },
        )}`,
      ]
    : [t(`${K}.checks.roomsNone`)];
  if (rooms.withoutRooms.length > 0)
    roomDetails.push(
      t(`${K}.checks.withoutRooms.${plural(rooms.withoutRooms)}`, {
        rooms: names(rooms.withoutRooms),
      }),
    );

  const notPublished = prices.gaps.includes("not_published");
  const priceDetails = prices.ok
    ? [t(`${K}.checks.pricesOk`)]
    : [
        ...prices.gaps.map((gap) => t(`${K}.checks.gap.${gap}`)),
        // Before a first publication every room lacks a price: the gap above already says so.
        ...(!notPublished && prices.withoutPrice.length > 0
          ? [
              t(`${K}.checks.withoutPrice.${plural(prices.withoutPrice)}`, {
                rooms: names(prices.withoutPrice),
              }),
            ]
          : []),
        ...(prices.unsupported.length > 0
          ? [
              t(`${K}.checks.unsupported.${plural(prices.unsupported)}`, {
                rooms: names(prices.unsupported),
              }),
            ]
          : []),
      ];
  const onlyUnreadable = prices.gaps.length === 1 && prices.gaps[0] === "unavailable";
  const pricesFixable =
    !prices.ok &&
    !(onlyUnreadable && prices.withoutPrice.length === 0 && prices.unsupported.length === 0);

  const calendarDetail = calendar.ok
    ? t(`${K}.checks.calendarOk`)
    : calendar.problem === "not_open" && calendar.through
      ? t(`${K}.checks.calendar.not_open`, { date: formatDate(calendar.through, locale) })
      : t(
          `${K}.checks.calendar.${calendar.problem === "auto_open_off" ? "auto_open_off" : "unavailable"}`,
        );
  const calendarFixable =
    !calendar.ok && (calendar.problem === "not_open" || calendar.problem === "auto_open_off");

  const zoneDetail = zone.ok
    ? `${zone.timeZone} · ${zone.currency}`
    : t(
        `${K}.checks.${zone.problem === "currency_missing" ? "currency_missing" : "time_zone_missing"}`,
      );

  return (
    <Panel label={t(`${K}.intro.title`)}>
      <div className="flex flex-col gap-1.5">
        <h2 className="text-lg font-semibold text-gray-900">{t(`${K}.intro.title`)}</h2>
        <p className="text-sm leading-[22px] text-gray-600">{t(`${K}.intro.body`)}</p>
        {!readiness.owner && !readiness.refusal && (
          <p className="text-sm leading-[22px] text-gray-600">{t(`${K}.ownerOnly`)}</p>
        )}
      </div>

      {readiness.refusal ? (
        <div className="flex flex-col gap-3 rounded-lg bg-gray-50 p-4" role="note">
          <p className="text-sm leading-[22px] text-gray-700">
            {t(`${K}.refusal.${readiness.refusal}`)}
          </p>
          <ContactLink />
        </div>
      ) : (
        <>
          <div>
            <h3 className="text-[13px] font-semibold uppercase tracking-wider text-gray-500">
              {t(`${K}.checks.title`)}
            </h3>
            <ul className="mt-1">
              <CheckRow
                state={rooms.ok ? "ok" : "todo"}
                label={t(`${K}.checks.rooms`)}
                details={roomDetails}
                link={rooms.ok ? null : { href: "/rooms", label: t(`${K}.checks.roomsLink`) }}
              />
              <CheckRow
                state={prices.ok ? "ok" : "todo"}
                label={t(`${K}.checks.prices`)}
                details={priceDetails}
                link={pricesFixable ? { href: "/rooms", label: t(`${K}.checks.setPrices`) } : null}
              />
              <CheckRow
                state={calendar.ok ? "ok" : "todo"}
                label={t(`${K}.checks.calendar`)}
                details={[calendarDetail]}
                link={
                  calendarFixable
                    ? { href: "/settings/calendar", label: t(`${K}.checks.calendarLink`) }
                    : null
                }
              />
              <CheckRow
                state={zone.ok ? "ok" : "todo"}
                label={t(`${K}.checks.timeZoneAndCurrency`)}
                details={[zoneDetail]}
                link={
                  zone.ok
                    ? null
                    : { href: "/settings/property", label: t(`${K}.checks.propertyLink`) }
                }
              />
              <CheckRow
                state="info"
                label={t(`${K}.checks.accounts`)}
                details={[t(`${K}.checks.accountsInfo`)]}
              />
            </ul>
          </div>

          {readiness.owner ? (
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-4">
              <button
                type="button"
                onClick={onStart}
                disabled={!readiness.canStart || starting}
                className={primaryButton}
              >
                {starting && <ArrowPathIcon aria-hidden="true" className="h-4 w-4 animate-spin" />}
                {t(`${K}.${starting ? "starting" : "start"}`)}
              </button>
              {!readiness.canStart && (
                <p className="text-[13px] leading-5 text-gray-500">{t(`${K}.startHint`)}</p>
              )}
            </div>
          ) : (
            <p className="inline-flex h-10 w-full items-center justify-center rounded-lg bg-gray-100 px-4 text-sm font-semibold text-gray-500 sm:w-fit">
              {t(`${K}.askOwner`)}
            </p>
          )}
          {startError && (
            <p role="alert" className="text-[13px] leading-5 text-red-700">
              {t(startError)}
            </p>
          )}
        </>
      )}
    </Panel>
  );
}

const STEPS = ["ready", "setUp", "connect", "match", "goLive"] as const;

/** The five steps of the design's stepper; on a phone, "2 of 5 · Set up". */
function Stepper({ current }: { current: number }) {
  const { t } = useTranslation();
  return (
    <nav aria-label={t(`${K}.steps.label`)}>
      <p className="text-[13px] font-semibold text-gray-600 lg:hidden">
        {t(`${K}.steps.short`, {
          current: current + 1,
          total: STEPS.length,
          name: t(`${K}.steps.${STEPS[current]}`),
        })}
      </p>
      <ol className="hidden flex-wrap items-center gap-2 lg:flex">
        {STEPS.map((step, index) => (
          <li
            key={step}
            aria-current={index === current ? "step" : undefined}
            className="flex items-center gap-2"
          >
            <span
              aria-hidden="true"
              className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold ${
                index < current
                  ? "bg-green-100 text-green-700"
                  : index === current
                    ? "bg-gray-900 text-white"
                    : "bg-gray-100 text-gray-500"
              }`}
            >
              {index < current ? <CheckIcon className="h-3 w-3" strokeWidth={3} /> : index + 1}
            </span>
            <span
              className={`text-[13px] ${index === current ? "font-semibold text-gray-900" : "text-gray-500"}`}
            >
              {t(`${K}.steps.${step}`)}
            </span>
            {index < STEPS.length - 1 && (
              <span aria-hidden="true" className="h-px w-6 shrink-0 bg-gray-200" />
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}

type RowState = "done" | "running" | "waiting" | "stopped";

/** The design's four lines; each covers these set-up steps (open sales belongs to the free rooms). */
const ROWS = [
  { key: "hotel", from: "create_property", to: "convert_claim" },
  { key: "rooms", from: "create_room_types", to: "create_room_types" },
  { key: "prices", from: "create_rates", to: "create_rates" },
  { key: "nights", from: "open_sales", to: "send" },
] as const;

function rowState(setup: SelfServeSetup, from: string, to: string): RowState {
  const at = SELF_SERVE_STEPS.indexOf(setup.step);
  if (setup.status === "done" || at > SELF_SERVE_STEPS.indexOf(to as never)) return "done";
  if (at < SELF_SERVE_STEPS.indexOf(from as never)) return "waiting";
  return setup.status === "stopped" ? "stopped" : "running";
}

function StateIcon({ state }: { state: RowState }) {
  if (state === "done")
    return (
      <span className="flex h-5 w-5 items-center justify-center rounded-full bg-green-100">
        <CheckIcon className="h-3 w-3 text-green-700" strokeWidth={3} />
      </span>
    );
  if (state === "running")
    return (
      <span className="flex h-5 w-5 items-center justify-center">
        <ArrowPathIcon className="h-4 w-4 animate-spin text-gray-500" strokeWidth={2} />
      </span>
    );
  if (state === "stopped")
    return (
      <span className="flex h-5 w-5 items-center justify-center rounded-full bg-red-100">
        <ExclamationTriangleIcon className="h-3 w-3 text-red-700" strokeWidth={2.5} />
      </span>
    );
  return <span className="block h-5 w-5 rounded-full border-2 border-gray-200" />;
}

/** Screen 2: the set-up's steps, read again every few seconds by the page while it runs. */
function SetupProgress({
  setup,
  owner,
  retrying,
  retryError,
  onRetry,
}: {
  setup: SelfServeSetup;
  owner: boolean;
  retrying: boolean;
  retryError: string | null;
  onRetry: () => void;
}) {
  const { t, locale } = useTranslation();
  const number = (value: number) => new Intl.NumberFormat(locale).format(value);
  const done = setup.status === "done";
  const stopped = setup.status === "stopped";
  const revoked = setup.failureCode === "revoked";
  const { roomTypes, rates, nights } = setup.progress ?? {};

  // A count as the line stands: a done line is complete (later steps store other counts under the same
  // name, e.g. open rates when opening sales stops); a stopped one shows how far it got.
  const count = (progress: { done: number; total: number } | undefined, state: RowState) =>
    progress && {
      done: number(state === "done" ? progress.total : progress.done),
      total: number(progress.total),
    };
  const detail = (key: (typeof ROWS)[number]["key"], state: RowState): string | null => {
    if (state === "waiting") return null;
    const working = state === "running" ? t(`${K}.setup.creating`) : null;
    if (key === "hotel") return state === "done" ? t(`${K}.setup.created`) : working;
    if (key === "rooms") {
      const rooms = count(roomTypes, state);
      return rooms ? t(`${K}.setup.roomsProgress`, rooms) : working;
    }
    if (key === "prices") {
      const prices = count(rates, state);
      return prices ? t(`${K}.setup.pricesProgress`, prices) : working;
    }
    if (state === "done") return t(`${K}.setup.nightsDone`);
    const checked = setup.step === "send" ? count(nights, state) : undefined;
    if (checked) return t(`${K}.setup.nightsProgress`, checked);
    return state === "running" ? t(`${K}.setup.nightsPreparing`) : null;
  };

  const failure = setup.failureCode
    ? t(`${K}.setup.failure.${setup.failureCode}`) === `${K}.setup.failure.${setup.failureCode}`
      ? t(`${K}.setup.failure.unknown`)
      : t(`${K}.setup.failure.${setup.failureCode}`)
    : t(`${K}.setup.failure.unknown`);

  return (
    <Panel label={t(`${K}.setup.${done ? "doneTitle" : "title"}`)}>
      <Stepper current={done ? 2 : 1} />
      <div className="flex flex-col gap-1.5">
        <h2 className="text-lg font-semibold text-gray-900">
          {t(`${K}.setup.${done ? "doneTitle" : "title"}`)}
        </h2>
        <p className="text-sm leading-[22px] text-gray-600">
          {t(`${K}.setup.${done ? "doneBody" : "body"}`)}
        </p>
      </div>

      <ul>
        {ROWS.map((row) => {
          const state = rowState(setup, row.from, row.to);
          const text = detail(row.key, state);
          return (
            <li key={row.key} className="flex gap-3 border-b border-gray-100 py-3 last:border-b-0">
              <span aria-hidden="true" className="mt-px shrink-0">
                <StateIcon state={state} />
              </span>
              <div className="flex min-w-0 flex-col gap-0.5 sm:flex-row sm:gap-2">
                <p
                  className={`text-sm font-semibold leading-5 ${state === "waiting" ? "text-gray-400" : "text-gray-900"}`}
                >
                  {t(`${K}.setup.row.${row.key}`)}
                  <span className="sr-only">: {t(`${K}.setup.state.${state}`)}</span>
                </p>
                {text && (
                  <p className="text-[13px] leading-5 text-gray-600">
                    <span aria-hidden="true" className="hidden sm:inline">
                      ·{" "}
                    </span>
                    {text}
                  </p>
                )}
              </div>
            </li>
          );
        })}
      </ul>

      {stopped ? (
        <div
          role="alert"
          className="flex flex-col gap-3 rounded-lg border border-red-200 bg-red-50 p-4"
        >
          <div className="flex flex-col gap-1">
            <p className="text-sm font-semibold text-red-800">{t(`${K}.setup.stopped`)}</p>
            <p className="text-[13px] leading-5 text-red-800">{failure}</p>
          </div>
          {revoked ? (
            <p className="text-[13px] leading-5 text-gray-700">{t(`${K}.setup.revokedBody`)}</p>
          ) : owner ? (
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-4">
              <button type="button" onClick={onRetry} disabled={retrying} className={primaryButton}>
                {retrying && <ArrowPathIcon aria-hidden="true" className="h-4 w-4 animate-spin" />}
                {t(`${K}.setup.${retrying ? "retrying" : "retry"}`)}
              </button>
              <p className="text-[13px] leading-5 text-gray-600">{t(`${K}.setup.retryHint`)}</p>
            </div>
          ) : (
            <p className="text-[13px] leading-5 text-gray-700">{t(`${K}.setup.askOwnerRetry`)}</p>
          )}
          {retryError && <p className="text-[13px] leading-5 text-red-700">{t(retryError)}</p>}
          {!revoked && (
            <p className="text-[13px] leading-5 text-gray-600">{t(`${K}.setup.stillStuck`)}</p>
          )}
          <ContactLink />
        </div>
      ) : (
        !done && <p className="text-[13px] leading-5 text-gray-500">{t(`${K}.setup.noSelling`)}</p>
      )}
    </Panel>
  );
}
