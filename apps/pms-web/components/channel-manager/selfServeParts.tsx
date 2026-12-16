"use client";

import {
  ArrowPathIcon,
  ArrowRightIcon,
  CheckIcon,
  ExclamationTriangleIcon,
} from "@heroicons/react/24/outline";
import type {
  SelfServeAirbnbSignInRefusal,
  SelfServeChannelRetryRefusal,
  SelfServeConnectRefusal,
  SelfServeGoLiveCheckRefusal,
  SelfServeGoLiveRefusal,
  SelfServePauseRefusal,
} from "@vayada/domain-pms-channex";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";

import { useTranslation } from "@/lib/i18n";
import { ApiErrorResponse } from "@/services/api/client";
import type { SelfServeChannel } from "@/services/channelManager/selfServe";

/** VAY-2659: what the self-serve screens (1–6 of the approved design, decision 275) share. */
export const K = "channelManager.selfServe";

const MARKETING_BASE_URL = process.env.NEXT_PUBLIC_MARKETING_URL || "https://vayada.com";
const CONTACT_URL = `${MARKETING_BASE_URL}/contact`;

// Every refusal code the channel routes (screens 3–6) answer with (typed against the contract, so a new code doesn't build
// until it has words), plus the 503 any route can answer with.
const CHANNEL_REFUSALS: Record<
  | SelfServeConnectRefusal
  | SelfServeAirbnbSignInRefusal
  | SelfServeChannelRetryRefusal
  | SelfServeGoLiveCheckRefusal
  | SelfServeGoLiveRefusal
  | SelfServePauseRefusal
  | "channex_unavailable",
  true
> = {
  hotel_id_invalid: true,
  provider_not_selected: true,
  no_rooms: true,
  hotel_id_in_use: true,
  channel_not_ours: true,
  channex_refused: true,
  airbnb_not_available_yet: true,
  channel_exists: true,
  setup_not_ready: true,
  sign_in_failed: true,
  sign_in_expired: true,
  no_listings: true,
  account_in_use: true,
  nothing_to_retry: true,
  not_connected: true,
  matches_incomplete: true,
  nothing_to_sell: true,
  confirmation_required: true,
  check_required: true,
  check_outdated: true,
  not_live: true,
  channel_busy: true,
  channex_unavailable: true,
};

/** The message key for a channel press the API refused, or that didn't arrive. */
export function channelErrorKey(error: unknown): string {
  if (error instanceof ApiErrorResponse) {
    if (error.status === 403) return `${K}.error.forbidden`;
    if (error.status === 404) return `${K}.channel.refusal.unavailable`;
    const code = (error.data as { code?: unknown } | undefined)?.code;
    if (code === "not_in_pilot") return `${K}.error.not_in_pilot`;
    if (typeof code === "string" && Object.prototype.hasOwnProperty.call(CHANNEL_REFUSALS, code))
      return `${K}.channel.refusal.${code}`;
  }
  return `${K}.error.other`;
}

export const primaryButton =
  "inline-flex h-10 items-center justify-center gap-2 rounded-lg bg-gray-900 px-4 text-sm font-semibold text-white hover:bg-gray-800 focus:outline-none focus:ring-2 focus:ring-primary-500 focus:ring-offset-2 disabled:cursor-not-allowed disabled:bg-gray-300";

export const secondaryButton =
  "inline-flex h-10 items-center justify-center gap-2 rounded-lg border border-gray-300 bg-white px-4 text-sm font-semibold text-gray-900 hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-primary-500 focus:ring-offset-2 disabled:cursor-not-allowed disabled:text-gray-400";

export function Panel({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section
      aria-label={label}
      className="flex w-full max-w-[720px] flex-col gap-5 rounded-xl border border-gray-200 bg-white p-5 sm:p-7"
    >
      {children}
    </section>
  );
}

export function ContactLink() {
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

const STEPS = ["ready", "setUp", "connect", "match", "goLive"] as const;

/** The five steps of the design's stepper; below a laptop's width, "2 of 5 · Set up". */
export function Stepper({ current }: { current: number }) {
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

export type RowState = "done" | "running" | "waiting" | "stopped";

export function StateIcon({ state }: { state: RowState }) {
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

/**
 * What a refused press says, until the channel moves on (`now` changes). The page reads the channels again
 * before a refusal arrives, and React shows both at once: the move a refusal came with doesn't clear it.
 */
export function useRefusal<T = string>(now: string) {
  const [error, setError] = useState<T | null>(null);
  const shown = useRef({ error, now });
  useEffect(() => {
    const before = shown.current;
    shown.current = { error, now };
    if (error !== null && before.error === error && before.now !== now) setError(null);
  }, [error, now]);
  return [error, setError] as const;
}

export /** A channel step that stopped: what happened in plain words, and Retry of that one step. */
function ChannelProblem({
  channel,
  owner,
  onRetry,
}: {
  channel: SelfServeChannel;
  owner: boolean;
  onRetry: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const [retrying, setRetrying] = useState(false);
  const [error, setError] = useRefusal(`${channel.phase}:${channel.problem}`);
  const key = `${K}.channel.problem.${channel.problem}`;
  const text = t(key) === key ? t(`${K}.channel.problem.unknown`) : t(key);

  const retry = async () => {
    setRetrying(true);
    setError(null);
    try {
      await onRetry();
    } catch (failure) {
      setError(channelErrorKey(failure));
    } finally {
      setRetrying(false);
    }
  };

  return (
    <div
      role="alert"
      className="flex flex-col gap-3 rounded-lg border border-red-200 bg-red-50 p-4"
    >
      <div className="flex flex-col gap-1">
        <p className="text-sm font-semibold text-red-800">{t(`${K}.channel.stopped`)}</p>
        <p className="text-[13px] leading-5 text-red-800">{text}</p>
      </div>
      {owner ? (
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-4">
          <button
            type="button"
            onClick={() => void retry()}
            disabled={retrying}
            className={primaryButton}
          >
            {retrying && <ArrowPathIcon aria-hidden="true" className="h-4 w-4 animate-spin" />}
            {t(`${K}.setup.${retrying ? "retrying" : "retry"}`)}
          </button>
          <p className="text-[13px] leading-5 text-gray-600">{t(`${K}.setup.retryHint`)}</p>
        </div>
      ) : (
        <p className="text-[13px] leading-5 text-gray-700">{t(`${K}.setup.askOwnerRetry`)}</p>
      )}
      {error && <p className="text-[13px] leading-5 text-red-700">{t(error)}</p>}
      <p className="text-[13px] leading-5 text-gray-600">{t(`${K}.setup.stillStuck`)}</p>
      <ContactLink />
    </div>
  );
}

/** Whether the owner can pause now: what POST pause accepts, as the API's `pausable` says (#4634). That's also a go
 * live whose open mappings went out, before Channex shows the channel selling. An answer from before the field reads
 * as before: selling, and not going live. Never while pausing: the API also accepts a pause that stopped, but there
 * its problem card's Retry runs the same pause, and two buttons for it would only confuse. */
export const pausableNow = (channel: SelfServeChannel) =>
  channel.phase !== "pausing" &&
  (channel.pausable ?? (channel.selling && channel.phase !== "going_live"));

/** A go live that stopped before Booking.com could sell (nothing sells, the open mappings never went out): the API
 * starts a new check from it, which sends every match with "no sales" again (#4634). `pausable` false says exactly
 * that there; an answer from before the field offers nothing new, as before. */
export const checkAgainNow = (channel: SelfServeChannel) =>
  channel.phase === "going_live" && channel.problem !== null && channel.pausable === false;

/** What a pause also ends, for its question: a step that runs. A stopped step says so in its problem card. */
export const pauseEnds = (channel: SelfServeChannel): PauseEnds => {
  if (channel.problem) return null;
  if (channel.phase === "checking") return "check";
  if (channel.phase === "going_live") return channel.selling ? "send" : "goLive";
  return null;
};
type PauseEnds = "check" | "goLive" | "send" | null;
const PAUSE_ENDS = {
  check: "pauseEndsCheck",
  goLive: "pauseEndsGoLive",
  send: "pauseEndsSend",
} as const;

/** Pause, after the owner says so: the channel stops selling; bookings already made keep arriving. */
export function PauseSelling({
  name,
  available,
  ends,
  onPause,
}: {
  name: string;
  /** What POST pause accepts now (`pausable`). Otherwise only a refusal's reason shows. */
  available: boolean;
  /** A step that runs, which pausing ends (`pauseEnds`). */
  ends: PauseEnds;
  onPause: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const [asking, setAsking] = useState(false);
  const [pausing, setPausing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const confirmId = useId();
  const question = useRef<HTMLParagraphElement>(null);
  const pauseButton = useRef<HTMLButtonElement>(null);
  // Focus follows the question and comes back to Pause when the owner keeps selling.
  const opened = useRef(false);
  useEffect(() => {
    if (asking) question.current?.focus();
    else if (opened.current) pauseButton.current?.focus();
    opened.current = asking;
  }, [asking]);
  // The channel moved (paused, going live): the question closes. A refusal's reason, set after the
  // channel was read again, stays until it can be paused again.
  useEffect(() => {
    setAsking(false);
    if (available) setError(null);
  }, [available]);
  const pause = async () => {
    setPausing(true);
    setError(null);
    try {
      await onPause();
    } catch (failure) {
      setError(channelErrorKey(failure));
    } finally {
      setPausing(false);
    }
  };
  if (!available)
    return error ? (
      <p role="alert" className="mt-2 text-[13px] leading-5 text-red-700">
        {t(error)}
      </p>
    ) : null;
  return (
    <div className="mt-2 flex flex-col gap-2">
      {asking ? (
        <div
          role="group"
          aria-labelledby={confirmId}
          className="flex flex-col gap-3 rounded-lg border border-gray-200 bg-gray-50 p-3"
        >
          <p
            id={confirmId}
            ref={question}
            tabIndex={-1}
            className="text-[13px] leading-5 text-gray-800 focus:outline-none"
          >
            {t(`${K}.live.pauseConfirm`, { channel: name })}
            {ends && ` ${t(`${K}.live.${PAUSE_ENDS[ends]}`)}`}
          </p>
          <div className="flex flex-col gap-2 sm:flex-row">
            <button
              type="button"
              onClick={() => void pause()}
              disabled={pausing}
              className="inline-flex h-10 items-center justify-center gap-2 rounded-lg bg-red-600 px-4 text-sm font-semibold text-white hover:bg-red-700 focus:outline-none focus:ring-2 focus:ring-red-500 focus:ring-offset-2 disabled:cursor-not-allowed disabled:bg-red-300"
            >
              {pausing && <ArrowPathIcon aria-hidden="true" className="h-4 w-4 animate-spin" />}
              {t(`${K}.live.${pausing ? "pausing" : "pauseYes"}`)}
            </button>
            <button
              type="button"
              onClick={() => {
                setAsking(false);
                setError(null);
              }}
              disabled={pausing}
              className={secondaryButton}
            >
              {t(`${K}.live.keep`)}
            </button>
          </div>
        </div>
      ) : (
        <button
          ref={pauseButton}
          type="button"
          onClick={() => setAsking(true)}
          className="inline-flex w-fit items-center text-[13px] font-semibold text-red-700 hover:text-red-800"
        >
          {t(`${K}.live.pause`)}
        </button>
      )}
      {error && (
        <p role="alert" className="text-[13px] leading-5 text-red-700">
          {t(error)}
        </p>
      )}
    </div>
  );
}
