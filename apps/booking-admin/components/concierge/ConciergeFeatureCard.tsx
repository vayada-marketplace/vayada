"use client";

import Link from "next/link";
import {
  ArrowRightIcon,
  ChatBubbleBottomCenterTextIcon,
  PhoneIcon,
} from "@heroicons/react/24/outline";

import { useTranslation } from "@/lib/i18n";
import type { ConciergeFeature } from "./conciergeFeature";

const BADGE = {
  setup: "bg-amber-100 text-amber-700",
  off: "bg-gray-100 text-gray-600",
  live: "bg-green-50 text-green-700",
  attention: "bg-red-50 text-red-700",
} as const;

const STEPS = [1, 2, 3] as const;

/**
 * VAY-2547 (decision 265, layout A): Concierge's featured card above the Feature Hub grid. It has
 * no switch: every button opens the Concierge page, where connecting and the switch are.
 */
export function ConciergeFeatureCard({ feature }: { feature: ConciergeFeature }) {
  const { t, locale } = useTranslation();
  const setup = feature.kind === "setup";
  const badge = {
    setup: t("featureHub.copy.new"),
    off: t("concierge.featureHub.off"),
    live: t("concierge.page.live"),
    attention: t("concierge.featureHub.attention"),
  }[feature.kind];
  const handle = (username: string | null) => (username ? `@${username}` : null);
  let hint: string;
  switch (feature.kind) {
    case "setup":
      hint = t("concierge.featureHub.setupHint");
      break;
    case "off":
      hint = handle(feature.username)
        ? t("concierge.featureHub.offHint", { username: handle(feature.username)! })
        : t("concierge.featureHub.offHintNoName");
      break;
    case "live":
      hint = handle(feature.username)
        ? t("concierge.featureHub.liveHint", { username: handle(feature.username)! })
        : t("concierge.featureHub.liveHintNoName");
      break;
    case "attention":
      hint = feature.since
        ? t("concierge.featureHub.attentionHint", {
            // "24 Nov" as on the board, in the admin's language.
            date: new Date(feature.since).toLocaleDateString(locale === "en" ? "en-GB" : locale, {
              day: "numeric",
              month: "short",
            }),
          })
        : t("concierge.featureHub.attentionHintNoDate");
  }
  const action = {
    setup: t("concierge.featureHub.setUp"),
    off: t("concierge.featureHub.open"),
    live: t("concierge.featureHub.open"),
    attention: t("concierge.featureHub.reconnect"),
  }[feature.kind];

  return (
    <section
      aria-labelledby="feature-hub-concierge"
      className={
        "mb-4 grid overflow-hidden rounded-xl border border-gray-200 bg-white" +
        (setup ? " md:grid-cols-[minmax(0,1fr)_230px]" : "")
      }
    >
      <div className="p-5">
        <div className="flex items-center gap-3">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-primary-200 bg-primary-50 text-primary-700">
            <ChatBubbleBottomCenterTextIcon className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <h2
              id="feature-hub-concierge"
              className="flex flex-wrap items-center gap-2 text-[18px] font-semibold text-gray-900"
            >
              {t("concierge.page.title")}
              <span
                className={`rounded-md px-1.5 py-0.5 text-[10px] font-bold ${BADGE[feature.kind]}`}
              >
                {badge}
              </span>
            </h2>
            <p className="mt-0.5 text-[13px] text-gray-500">
              {feature.kind === "off"
                ? t("concierge.featureHub.offTagline")
                : t("concierge.featureHub.tagline")}
            </p>
          </div>
        </div>
        {setup && (
          <p className="mb-4 mt-3.5 text-[14px] leading-[1.55] text-gray-700">
            {t("concierge.featureHub.what")}
          </p>
        )}
        <div className={"flex flex-wrap items-center gap-3" + (setup ? "" : " mt-3.5")}>
          <Link
            href="/concierge"
            className="inline-flex items-center gap-1.5 rounded-lg bg-primary-600 px-3.5 py-2 text-[14px] font-semibold text-white hover:bg-primary-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 focus-visible:ring-offset-2"
          >
            {action}
            <ArrowRightIcon className="h-4 w-4" aria-hidden="true" />
          </Link>
          <span className="text-[13px] text-gray-500">{hint}</span>
        </div>
      </div>
      {setup && (
        <div className="border-t border-gray-200 bg-gray-50 p-[18px] md:border-l md:border-t-0">
          <h3 className="mb-3 text-[11px] font-semibold uppercase tracking-[0.06em] text-gray-500">
            {t("concierge.featureHub.howItWorks")}
          </h3>
          <ol className="grid gap-3">
            {STEPS.map((step) => (
              <li
                key={step}
                className="grid grid-cols-[22px_1fr] gap-2 text-[12.5px] leading-[1.4] text-gray-600"
              >
                <span className="flex h-[22px] w-[22px] items-center justify-center rounded-full border border-gray-200 bg-white text-[11px] font-semibold text-gray-700">
                  {step}
                </span>
                <span>
                  <b className="block font-semibold text-gray-900">
                    {t(`concierge.featureHub.step${step}Title`)}
                  </b>
                  {t(`concierge.featureHub.step${step}Text`)}
                </span>
              </li>
            ))}
          </ol>
        </div>
      )}
    </section>
  );
}

/** In the grid next to the modules: no switch and nothing to click until it's built (VAY-2555). */
export function ConciergeWhatsAppCard() {
  const { t } = useTranslation();
  return (
    <article className="flex items-start gap-3.5 rounded-xl border border-gray-200 bg-white p-5">
      <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-gray-200 bg-gray-50 text-gray-600">
        <PhoneIcon className="h-5 w-5" />
      </div>
      <div className="min-w-0 flex-1">
        <h2 className="text-[15px] font-semibold text-gray-900">
          {t("concierge.featureHub.whatsAppName")}
        </h2>
        <p className="mt-1 text-[13px] leading-5 text-gray-500">
          {t("concierge.featureHub.whatsAppDescription")}
        </p>
        <span className="mt-2.5 inline-block rounded-md bg-gray-100 px-2 py-0.5 text-[11px] font-medium text-gray-600">
          {t("featureHub.category.Guest")}
        </span>
      </div>
      <span className="shrink-0 whitespace-nowrap rounded-md bg-gray-100 px-1.5 py-0.5 text-[11px] font-semibold text-gray-600">
        {t("concierge.featureHub.inDevelopment")}
      </span>
    </article>
  );
}
