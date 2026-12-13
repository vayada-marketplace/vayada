"use client";

import { ArrowPathIcon, ArrowRightIcon } from "@heroicons/react/24/outline";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";

import { channelErrorKey } from "@/components/channel-manager/SelfServeConnect";
import { K, Panel, primaryButton } from "@/components/channel-manager/selfServeParts";
import { useTranslation } from "@/lib/i18n";
import { LINKED_PROPERTY_PARAM } from "@/lib/utils/linkedProperty";
import { ApiErrorResponse } from "@/services/api/client";
import {
  getStoredPmsPropertyId,
  resolveSelectedPmsPropertyId,
} from "@/services/api/pmsPropertyClient";
import { airbnbSignInProperty, forgetAirbnbSignIn } from "@/services/channelManager/airbnbSignIn";
import { completeAirbnbSignIn } from "@/services/channelManager/selfServe";

/**
 * VAY-2659 (self-serve screen 3): Airbnb sends the owner back here, in the tab the sign-in opened. The page
 * finishes the sign-in once, for the hotel that started it (the hotel chosen in the PMS may have changed
 * since), and then shows that hotel's Channel manager; the first tab sees Airbnb connected by itself.
 */
export default function AirbnbReturnPage() {
  const { t } = useTranslation();
  const router = useRouter();
  const { attemptId } = useParams<{ attemptId: string }>();
  const [failure, setFailure] = useState<{ key: string; canTryAgain: boolean } | null>(null);
  const [working, setWorking] = useState(true);
  const started = useRef(false);

  const finish = useCallback(async () => {
    setWorking(true);
    setFailure(null);
    try {
      const remembered = airbnbSignInProperty(attemptId);
      const propertyId =
        remembered ?? (await resolveSelectedPmsPropertyId("finishing the Airbnb sign-in"));
      const token = new URLSearchParams(window.location.search).get("token");
      await completeAirbnbSignIn(propertyId, attemptId, token);
      forgetAirbnbSignIn(attemptId);
      if (propertyId !== getStoredPmsPropertyId())
        // A full load, so the app opens the hotel this link names before it reads anything.
        window.location.replace(
          `/channel-manager?${LINKED_PROPERTY_PARAM}=${encodeURIComponent(propertyId)}`,
        );
      else router.replace("/channel-manager");
    } catch (error) {
      const refused = error instanceof ApiErrorResponse && [403, 404, 409].includes(error.status);
      setFailure({
        // An attempt the API doesn't know (404) is a sign-in that didn't work: sign in again.
        key:
          error instanceof ApiErrorResponse && error.status === 404
            ? `${K}.channel.refusal.sign_in_failed`
            : channelErrorKey(error),
        canTryAgain: !refused,
      });
      setWorking(false);
    }
  }, [attemptId, router]);

  useEffect(() => {
    if (started.current || !attemptId) return;
    started.current = true;
    void finish();
  }, [attemptId, finish]);

  return (
    <div className="p-4 md:p-6">
      <div className="flex max-w-[1080px] flex-col gap-5">
        <h1 className="text-xl font-bold text-gray-900">{t("channelManager.title")}</h1>
        <Panel label={t(`${K}.airbnbReturn.title`)}>
          <h2 className="text-lg font-semibold text-gray-900">{t(`${K}.airbnbReturn.title`)}</h2>
          {failure ? (
            <p role="alert" className="text-sm leading-[22px] text-red-700">
              {t(failure.key)}
            </p>
          ) : (
            <p role="status" className="flex items-center gap-2 text-sm text-gray-600">
              <ArrowPathIcon aria-hidden="true" className="h-4 w-4 animate-spin" />
              {t(`${K}.airbnbReturn.working`)}
            </p>
          )}
          {failure?.canTryAgain && (
            <button
              type="button"
              onClick={() => void finish()}
              disabled={working}
              className={`${primaryButton} w-full sm:w-fit`}
            >
              {t(`${K}.airbnbReturn.tryAgain`)}
            </button>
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
