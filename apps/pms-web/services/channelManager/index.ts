import type {
  ChannelManagerProblem,
  ChannelManagerView,
  ChannelSettingUpOffer,
  ChannelSoldOffer,
  ChannelSoldOffersResponse,
} from "@vayada/domain-pms-channex";

import {
  pmsOperationsClient,
  pmsOperationsRequestOptions,
} from "@/services/api/pmsOperationsClient";

export type {
  ChannelManagerChannel,
  ChannelManagerMarkup,
  ChannelManagerProblem,
  ChannelManagerRoom,
  ChannelManagerView,
  ChannelSettingUpOffer,
  ChannelSoldOffer,
} from "@vayada/domain-pms-channex";

const base = (propertyId: string) => `/api/pms/properties/${encodeURIComponent(propertyId)}`;

/** VAY-2606: the read-only Channel manager page, for account admins and staff with the Channel manager permission. */
export function getChannelManagerView(propertyId: string, signal?: AbortSignal) {
  return pmsOperationsClient.get<ChannelManagerView>(`${base(propertyId)}/channel-manager`, {
    ...pmsOperationsRequestOptions,
    signal,
  });
}

/** The offers on sale, with the ones still being set up there (VAY-2709; none from an older API). */
export type ChannelSoldOffers = readonly ChannelSoldOffer[] &
  Readonly<{ settingUp?: readonly ChannelSettingUpOffer[] }>;

/** VAY-2694: the offers on sale on Booking.com or Airbnb and what their rates are made for (stored state; Channex
 * isn't asked). Needs what saving prices needs: it is read right before a save that could close one. VAY-2709: the
 * list also carries the offers still being set up there, from the same read. */
export async function getChannelSoldOffers(propertyId: string): Promise<ChannelSoldOffers> {
  const answer = await pmsOperationsClient.get<ChannelSoldOffersResponse>(
    `${base(propertyId)}/channel-manager/sold-offers`,
    pmsOperationsRequestOptions,
  );
  return Object.assign([...answer.offers], { settingUp: answer.settingUp ?? [] });
}

/** VAY-2744: the open problems alone, for the dashboard's card (the Channel manager page's read, without
 * asking Channex anything). */
export async function getChannelProblems(propertyId: string, signal?: AbortSignal) {
  const answer = await pmsOperationsClient.get<{ problems: ChannelManagerProblem[] }>(
    `${base(propertyId)}/channel-manager/problems`,
    { ...pmsOperationsRequestOptions, signal },
  );
  return answer.problems;
}

/**
 * VAY-2744: "Mark as solved" (account admins and Rooms & Rates staff, as Retry import), for the whole hotel:
 * here, on the dashboard and in the bell. It only removes the message. A booking that couldn't be added needs
 * the hotel's answer first (`confirmed`).
 */
export function solveChannelProblem(propertyId: string, problemId: string, confirmed: boolean) {
  return pmsOperationsClient.post<{ ok: true }>(
    `${base(propertyId)}/channex/alerts/${encodeURIComponent(problemId)}/solve`,
    { round: 0, confirmed },
    pmsOperationsRequestOptions,
  );
}

/** Undo of "Mark as solved", for a few minutes after it. */
export function unsolveChannelProblem(propertyId: string, problemId: string) {
  return pmsOperationsClient.post<{ ok: true }>(
    `${base(propertyId)}/channex/alerts/${encodeURIComponent(problemId)}/unsolve`,
    { round: 0 },
    pmsOperationsRequestOptions,
  );
}

/**
 * VAY-2625: Sync now, prices and availability (account admins and Rooms & Rates staff). Sends only what changed
 * since Channex last confirmed it. While a price sync is already queued or running, the answer is that sync
 * (`joined: true`), never a second one.
 */
export function syncChannelPrices(propertyId: string) {
  const id = crypto.randomUUID();
  return pmsOperationsClient.post<{ operationId: string; joined?: boolean }>(
    `${base(propertyId)}/channex/commands`,
    { commandId: id, idempotencyKey: id, operationType: "sync_ari" },
    pmsOperationsRequestOptions,
  );
}

/** VAY-2625: where a Sync now stands, read from its operation (the bell follows its Retry sync the same way). */
export async function getChannelSyncStatus(
  propertyId: string,
  operationId: string,
): Promise<"running" | "succeeded" | "failed"> {
  const operation = await pmsOperationsClient.get<{ status?: unknown }>(
    `${base(propertyId)}/channex/operations/${encodeURIComponent(operationId)}`,
    pmsOperationsRequestOptions,
  );
  if (operation.status === "succeeded") return "succeeded";
  if (operation.status === "failed" || operation.status === "dead_lettered") return "failed";
  return "running";
}

/**
 * VAY-2622: imports a refused OTA booking again (account admins and Rooms & Rates staff). `round` is the
 * problem's rounds already used; the PMS allows 3. Answers 202 when queued, 409 with a code otherwise.
 */
export function retryChannelProblemImport(propertyId: string, problemId: string, round: number) {
  return pmsOperationsClient.post<{ ok: boolean; code?: string }>(
    `${base(propertyId)}/channex/alerts/${encodeURIComponent(problemId)}/recover`,
    { round },
    pmsOperationsRequestOptions,
  );
}
