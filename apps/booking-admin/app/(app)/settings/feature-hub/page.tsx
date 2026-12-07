"use client";

import { useTranslation } from "@/lib/i18n";
import { FeatureHubPage } from "@vayada/feature-hub";
import { moduleActivationClient } from "@/services/api/moduleActivationClient";
import { PageLayout } from "@/components/layout/PageLayout";
import {
  ConciergeFeatureCard,
  ConciergeWhatsAppCard,
} from "@/components/concierge/ConciergeFeatureCard";
import { useConciergeFeature } from "@/components/concierge/conciergeFeature";

export default function BookingFeatureHubRoute() {
  const { t } = useTranslation();
  // VAY-2547: Concierge above the modules, only for hotels that may use it.
  const concierge = useConciergeFeature();
  return (
    // The shared Feature Hub page brings its own padding (16px, 24px from md, the same as the
    // page tokens), so the frame only adds the max width and centring.
    <PageLayout className="p-0">
      <FeatureHubPage
        translate={t}
        activationClient={moduleActivationClient}
        featured={concierge && <ConciergeFeatureCard feature={concierge} />}
        extraCards={concierge && <ConciergeWhatsAppCard />}
        extraNavItems={concierge?.kind === "live" ? { booking_engine: ["Concierge"] } : undefined}
      />
    </PageLayout>
  );
}
