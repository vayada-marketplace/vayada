"use client";

import { ArrowPathIcon, ArrowRightIcon } from "@heroicons/react/24/outline";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import { channelErrorKey } from "@/components/channel-manager/SelfServeConnect";
import { K, Panel } from "@/components/channel-manager/selfServeParts";
import { useTranslation } from "@/lib/i18n";
import { resolveSelectedPmsPropertyId } from "@/services/api/pmsPropertyClient";
import { completeAirbnbSignIn } from "@/services/channelManager/selfServe";

/**
 * VAY-2659 (self-serve screen 3): Airbnb sends the owner back here, in the tab the sign-in opened. The page
 * finishes the sign-in once and then shows the Channel manager; the first tab sees Airbnb connected by itself.
 */
export default function AirbnbReturnPage() {
  const { t } = useTranslation();
  const router = useRouter();
  const { attemptId } = useParams<{ attemptId: string }>();
  const [error, setError] = useState<string | null>(null);
  const sent = useRef(false);

  useEffect(() => {
    if (sent.current || !attemptId) return;
    sent.current = true;
    void (async () => {
      try {
        const propertyId = await resolveSelectedPmsPropertyId("finishing the Airbnb sign-in");
        await completeAirbnbSignIn(propertyId, attemptId);
        router.replace("/channel-manager");
      } catch (failure) {
        setError(channelErrorKey(failure));
      }
    })();
  }, [attemptId, router]);

  return (
    <div className="p-4 md:p-6">
      <div className="flex max-w-[1080px] flex-col gap-5">
        <h1 className="text-xl font-bold text-gray-900">{t("channelManager.title")}</h1>
        <Panel label={t(`${K}.airbnbReturn.title`)}>
          <h2 className="text-lg font-semibold text-gray-900">{t(`${K}.airbnbReturn.title`)}</h2>
          {error ? (
            <p role="alert" className="text-sm leading-[22px] text-red-700">
              {t(error)}
            </p>
          ) : (
            <p role="status" className="flex items-center gap-2 text-sm text-gray-600">
              <ArrowPathIcon aria-hidden="true" className="h-4 w-4 animate-spin" />
              {t(`${K}.airbnbReturn.working`)}
            </p>
          )}
          <Link
            href="/channel-manager"
            className="inline-flex w-fit items-center gap-1.5 text-[13px] font-semibold text-primary-600 hover:text-primary-700"
          >
            {t(`${K}.airbnbReturn.back`)}
            <ArrowRightIcon aria-hidden="true" className="h-3.5 w-3.5" strokeWidth={2} />
          </Link>
        </Panel>
      </div>
    </div>
  );
}
