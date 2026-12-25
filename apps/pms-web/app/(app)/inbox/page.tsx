"use client";

import { Suspense } from "react";

import InboxWorkspace from "@/components/inbox/InboxWorkspace";
import { PageHeader } from "@/components/layout/PageHeader";
import { useTranslation } from "@/lib/i18n";

export default function InboxPage() {
  return (
    <Suspense fallback={<InboxPageSkeleton />}>
      <InboxWorkspace />
    </Suspense>
  );
}

/** The Inbox's page header and an empty card, laid out as the loaded page (VAY-2745). */
function InboxPageSkeleton() {
  const { t } = useTranslation();
  return (
    <div
      className="flex h-[calc(100dvh-3rem)] flex-col bg-white md:bg-transparent md:p-6"
      role="status"
      aria-label={t("inbox.loadingInbox")}
    >
      <PageHeader
        title={t("inbox.title")}
        subtitle={<span aria-hidden="true">{"\u00a0"}</span>}
        className="shrink-0 px-4 pb-3 pt-4 md:mb-5 md:p-0"
      />
      <div className="min-h-0 flex-1 animate-pulse overflow-hidden bg-white md:rounded-xl md:border md:border-gray-200">
        <div className="h-[41px] border-b border-gray-200" />
        <div className="h-full w-full max-w-[320px] border-r border-gray-200 p-4">
          <div className="h-9 rounded bg-gray-100" />
        </div>
      </div>
    </div>
  );
}
