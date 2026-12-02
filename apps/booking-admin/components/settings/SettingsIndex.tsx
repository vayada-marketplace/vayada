"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import {
  AdjustmentsHorizontalIcon,
  ArrowsUpDownIcon,
  BanknotesIcon,
  BoltIcon,
  BuildingOffice2Icon,
  ClipboardDocumentListIcon,
  Cog6ToothIcon,
  CreditCardIcon,
  DocumentTextIcon,
  FunnelIcon,
  GiftIcon,
  LinkIcon,
  ReceiptPercentIcon,
  ShieldCheckIcon,
  SparklesIcon,
  UserCircleIcon,
} from "@heroicons/react/24/outline";
import { SettingsCardGrid, type SettingsCardLink } from "@vayada/settings-ui";
import { useTranslation } from "@/lib/i18n";
import { PageHeader, PageLayout } from "@/components/layout/PageLayout";
import { legacySettingsPageUrl } from "@/lib/utils/settingsSectionUrl";
import { accountBookingPageClient } from "@/services/api/accountBookingPageClient";
import { aiAppsAvailable } from "@/services/api/aiAppsAvailabilityClient";

const PMS_FRONTEND_URL = process.env.NEXT_PUBLIC_PMS_FRONTEND_URL || "https://pms.vayada.com";

// Connected AI apps live in the PMS (VAY-2514, decision 216): Booking Admin links there, and only
// while AI apps are open for the account. Last in the grid, so no card moves when it appears.
const AI_APPS = {
  title: "settings.cards.aiApps.title",
  description: "settings.cards.aiApps.description",
  icon: SparklesIcon,
  href: `${PMS_FRONTEND_URL}/settings/ai-apps`,
} satisfies SettingsCardLink;

// Titles and descriptions are translation keys. Cards without a page have no backend yet
// (VAY-2095, VAY-2096).
const FEATURE_HUB = {
  title: "layout.sidebar.featureHub",
  description: "settings.cards.featureHub.description",
  icon: BoltIcon,
  href: "/settings/feature-hub",
} satisfies SettingsCardLink;

// One booking page for all stays (VAY-2457): only for accounts with two or more properties, and only
// for members who may edit it (next-api answers 403 otherwise).
const MULTI_PROPERTY = {
  title: "settings.cards.multiProperty.title",
  description: "settings.cards.multiProperty.description",
  icon: BuildingOffice2Icon,
  href: "/settings/multi-property",
} satisfies SettingsCardLink;

// Timo's order (VAY-2144). Email & notifications stays hidden until it has a page.
const CARDS: SettingsCardLink[] = [
  {
    title: "settings.cards.bookingRules.title",
    description: "settings.cards.bookingRules.description",
    icon: AdjustmentsHorizontalIcon,
    href: "/settings/booking-rules",
  },
  {
    title: "settings.cards.general.title",
    description: "settings.cards.general.description",
    icon: Cog6ToothIcon,
    href: "/settings/general",
  },
  {
    title: "admin.payments",
    description: "settings.cards.payments.description",
    icon: CreditCardIcon,
    href: "/settings/payments",
  },
  // VAY-2584: vayada Payment's payouts and statement, for everyone who sees Settings (staff get the
  // owner-only note on the page), so owners with card payments off still find it.
  {
    title: "settings.payouts.title",
    description: "settings.cards.payouts.description",
    icon: BanknotesIcon,
    href: "/settings/payouts",
  },
  {
    title: "settings.cards.benefits.title",
    description: "settings.cards.benefits.description",
    icon: GiftIcon,
    href: "/settings/book-direct-benefits",
  },
  {
    title: "settings.cards.policies.title",
    description: "settings.cards.policies.description",
    icon: DocumentTextIcon,
    href: "/settings/policies",
  },
  {
    title: "settings.cards.roomFilters.title",
    description: "settings.cards.roomFilters.description",
    icon: FunnelIcon,
    href: "/settings/room-filters",
  },
  {
    title: "settings.cards.roomSorting.title",
    description: "settings.cards.roomSorting.description",
    icon: ArrowsUpDownIcon,
    href: "/settings/room-sorting",
  },
  {
    title: "settings.cards.guestForm.title",
    description: "settings.cards.guestForm.description",
    icon: ClipboardDocumentListIcon,
    href: "/settings/guest-form",
  },
  {
    title: "settings.tabs.billing",
    description: "settings.cards.billing.description",
    icon: ReceiptPercentIcon,
    href: "/settings/billing",
  },
  // Partner apps the hotel allowed, such as Creator Links (VAY-2436).
  {
    title: "settings.cards.connectedApps.title",
    description: "settings.cards.connectedApps.description",
    icon: LinkIcon,
    href: "/settings/connected-apps",
  },
  {
    title: "settings.cards.privacy.title",
    description: "settings.cards.privacy.description",
    icon: ShieldCheckIcon,
    href: "/settings/privacy",
  },
  {
    title: "settings.cards.account.title",
    description: "settings.cards.account.description",
    icon: UserCircleIcon,
  },
];

export function SettingsIndex({
  client = accountBookingPageClient,
  aiApps = aiAppsAvailable,
}: {
  client?: Pick<typeof accountBookingPageClient, "load">;
  aiApps?: (signal?: AbortSignal) => Promise<boolean>;
}) {
  const { t } = useTranslation();
  const router = useRouter();
  const [legacyChecked, setLegacyChecked] = useState(false);
  const [multiProperty, setMultiProperty] = useState(false);
  const [aiAppsCard, setAiAppsCard] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    void aiApps(controller.signal).then((available) => {
      if (!controller.signal.aborted) setAiAppsCard(available);
    });
    return () => controller.abort();
  }, [aiApps]);

  useEffect(() => {
    const controller = new AbortController();
    client
      .load(controller.signal)
      // Two or more active properties, or a page saved earlier (it can always be switched off).
      .then((summary) => setMultiProperty(summary.saved || summary.canSave))
      .catch(() => undefined);
    return () => controller.abort();
  }, [client]);

  useEffect(() => {
    const target = legacySettingsPageUrl(window.location.search, window.location.hash);
    if (target) router.replace(target);
    else setLegacyChecked(true);
  }, [router]);

  if (!legacyChecked) return null;

  const translate = <T extends SettingsCardLink>(card: T): T => ({
    ...card,
    title: t(card.title),
    description: t(card.description),
  });

  return (
    <PageLayout>
      <PageHeader title={t("settings.index.title")} />
      <SettingsCardGrid
        featured={translate(FEATURE_HUB)}
        cards={[
          ...(multiProperty
            ? CARDS.flatMap((card) =>
                card.href === "/settings/guest-form" ? [card, MULTI_PROPERTY] : [card],
              )
            : CARDS),
          ...(aiAppsCard ? [AI_APPS] : []),
        ].map(translate)}
        openLabel={t("settings.index.open")}
        comingSoonLabel={t("settings.index.comingSoon")}
      />
    </PageLayout>
  );
}
