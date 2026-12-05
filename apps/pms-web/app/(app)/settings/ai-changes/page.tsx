"use client";

import { useState } from "react";
import { AiChangeList, aiChangesMessagesFor } from "@vayada/assistant-ui/AiChanges";
import { SettingsSubPage } from "@/components/settings/SettingsSubPage";
import { useTranslation } from "@/lib/i18n";
import { pmsOperationsClient } from "@/services/api/pmsOperationsClient";
import { getStoredPmsPropertyId } from "@/services/api/pmsPropertyClient";

/**
 * Settings › AI changes (VAY-2559, decision 254): what AI did or asked to do in the hotel open
 * now, with Undo. Everyone sees their own changes; the account owner sees everyone's and may undo
 * each. With AI changes off the list says so.
 */
export default function AiChangesSettingsPage() {
  const { locale } = useTranslation();
  const m = aiChangesMessagesFor(locale);
  // The hotel open now; switching hotels reloads the page.
  const [propertyId] = useState(getStoredPmsPropertyId);
  return (
    <SettingsSubPage title={m.title} description={m.intro} wide>
      <AiChangeList http={pmsOperationsClient} locale={locale} propertyId={propertyId} />
    </SettingsSubPage>
  );
}
