"use client";

import { useSearchParams } from "next/navigation";
import ConnectAiApp from "@/components/ai/ConnectAiApp";

/**
 * /ai/connect: WorkOS's Login URI for AI apps (VAY-2512). WorkOS adds `external_auth_id`; a
 * signed-out person signs in to the PMS first and comes back to this same link.
 */
export default function AiConnectPage() {
  const externalAuthId = useSearchParams().get("external_auth_id");
  return <ConnectAiApp externalAuthId={externalAuthId} />;
}
