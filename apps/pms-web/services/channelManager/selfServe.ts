import {
  pmsOperationsClient,
  pmsOperationsRequestOptions,
} from "@/services/api/pmsOperationsClient";

/**
 * VAY-2659 (self-serve part 5): the hotel connects Booking.com and Airbnb itself. These mirror the API's
 * shapes (apps/api domains/channexSelfServeReadiness.ts and channexSelfServeSetup.ts, VAY-2656).
 */
export type SelfServeRefusal =
  | "channex_connected"
  | "channex_binding_retained"
  | "imported_hotel"
  | "channex_enable_pending"
  | "hotel_not_active"
  | "reserved_test_property";

export type SelfServePriceGap =
  | "not_published"
  | "placeholder"
  | "rooms_changed"
  | "terms_changed"
  | "payments_changed"
  | "unavailable";

export type SelfServeChecks = {
  rooms: { ok: boolean; roomTypes: number; rooms: number; withoutRooms: string[] };
  prices: {
    ok: boolean;
    gaps: SelfServePriceGap[];
    withoutPrice: string[];
    unsupported: string[];
  };
  calendar: {
    ok: boolean;
    through: string | null;
    problem: "not_open" | "auto_open_off" | "unavailable" | null;
  };
  timeZoneAndCurrency: {
    ok: boolean;
    timeZone: string | null;
    currency: string | null;
    problem: "time_zone_missing" | "currency_missing" | null;
  };
};

/** The ready check (screen 1). `available: false` for every hotel self-serve isn't open to. */
export type SelfServeReadiness =
  | { available: false; owner: boolean; canStart: false }
  | {
      available: true;
      owner: boolean;
      canStart: boolean;
      refusal: SelfServeRefusal | null;
      checks: SelfServeChecks;
      ready: boolean;
    };

export const SELF_SERVE_STEPS = [
  "create_property",
  "convert_claim",
  "create_room_types",
  "create_rates",
  "open_sales",
  "send",
  "ready",
] as const;
export type SelfServeStep = (typeof SELF_SERVE_STEPS)[number];

export type SelfServeFailure =
  | "channex_property_failed"
  | "channex_property_missing"
  | "channex_currency_mismatch"
  | "claim_guard_missing"
  | "claim_changed"
  | "room_types_failed"
  | "room_types_incomplete"
  | "rates_failed"
  | "sales_not_opened"
  | "send_failed"
  | "step_timed_out"
  | "revoked";

type Progress = { done: number; total: number };

/** The set-up's steps (screen 2), or null before Start. */
export type SelfServeSetup = {
  propertyId: string;
  step: SelfServeStep;
  status: "running" | "stopped" | "done";
  failureCode: SelfServeFailure | null;
  attempt: number;
  stepStartedAt: string;
  salesOpenedAt: string | null;
  createdAt: string;
  updatedAt: string;
  progress: { roomTypes?: Progress; rates?: Progress; nights?: Progress };
};

const base = (propertyId: string) =>
  `/api/pms/properties/${encodeURIComponent(propertyId)}/channel-manager/self-serve`;

/** Everyone who reads the Channel manager. 404 while self-serve is switched off. */
export function getSelfServeReadiness(propertyId: string, signal?: AbortSignal) {
  return pmsOperationsClient.get<SelfServeReadiness>(base(propertyId), {
    ...pmsOperationsRequestOptions,
    signal,
  });
}

export async function getSelfServeSetup(propertyId: string, signal?: AbortSignal) {
  const answer = await pmsOperationsClient.get<{ setup: SelfServeSetup | null }>(
    `${base(propertyId)}/setup`,
    { ...pmsOperationsRequestOptions, signal },
  );
  return answer.setup;
}

/** The account owner only. 202 with the set-up, or 409 with a code. */
export async function startSelfServeSetup(propertyId: string) {
  const answer = await pmsOperationsClient.post<{ setup: SelfServeSetup }>(
    `${base(propertyId)}/start`,
    undefined,
    pmsOperationsRequestOptions,
  );
  return answer.setup;
}

/** The account owner only: runs the stopped step again. 202 with the set-up, or 409 with a code. */
export async function retrySelfServeSetup(propertyId: string) {
  const answer = await pmsOperationsClient.post<{ setup: SelfServeSetup }>(
    `${base(propertyId)}/setup/retry`,
    undefined,
    pmsOperationsRequestOptions,
  );
  return answer.setup;
}
