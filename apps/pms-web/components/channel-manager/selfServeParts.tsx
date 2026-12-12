"use client";

import { ArrowRightIcon, CheckIcon } from "@heroicons/react/24/outline";
import type {
  SelfServeAirbnbSignInRefusal,
  SelfServeChannelRetryRefusal,
  SelfServeConnectRefusal,
} from "@vayada/domain-pms-channex";
import type { ReactNode } from "react";

import { useTranslation } from "@/lib/i18n";
import { ApiErrorResponse } from "@/services/api/client";

/** VAY-2659: what the self-serve screens (1–6 of the approved design, decision 275) share. */
export const K = "channelManager.selfServe";

const MARKETING_BASE_URL = process.env.NEXT_PUBLIC_MARKETING_URL || "https://vayada.com";
const CONTACT_URL = `${MARKETING_BASE_URL}/contact`;

// Every refusal code the channel routes (screens 3–4) answer with (typed against the contract, so a new code doesn't build
// until it has words), plus the 503 any route can answer with.
const CHANNEL_REFUSALS: Record<
  | SelfServeConnectRefusal
  | SelfServeAirbnbSignInRefusal
  | SelfServeChannelRetryRefusal
  | "channex_unavailable",
  true
> = {
  hotel_id_invalid: true,
  provider_not_selected: true,
  hotel_id_in_use: true,
  channel_exists: true,
  setup_not_ready: true,
  sign_in_failed: true,
  sign_in_expired: true,
  no_listings: true,
  nothing_to_retry: true,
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
