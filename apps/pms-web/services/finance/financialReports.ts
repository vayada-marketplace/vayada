import type {
  FinanceDashboardResponse,
  FinanceProfitLossResponse,
  FinanceRevenueResponse,
} from "@vayada/domain-finance";

import {
  pmsOperationsClient,
  pmsOperationsRequestOptions,
} from "@/services/api/pmsOperationsClient";

type RoomTypeListResponse = { items: Array<{ roomTypeId: string; name: string }> };

/** Resolves when Financials is open to the signed-in person for this property, rejects when it isn't.
 * With `answer=1` next-api answers `{ available }` instead of refusing (VAY-2614); an empty 204 is the
 * earlier "yes", while a next-api without the answer is still live. */
export async function verifyFinancialsAccess(
  propertyId: string,
  signal?: AbortSignal,
): Promise<void> {
  const access = await pmsOperationsClient.get<{ available?: boolean } | undefined>(
    `/api/finance/properties/${encodeURIComponent(propertyId)}/financials/access?answer=1`,
    { ...pmsOperationsRequestOptions, signal },
  );
  if (access?.available === false) throw new Error("Financials is not available");
}

export function getFinanceDashboard(
  propertyId: string,
  input: { asOf?: string; signal?: AbortSignal } = {},
): Promise<FinanceDashboardResponse> {
  const query = input.asOf ? `?${new URLSearchParams({ asOf: input.asOf })}` : "";
  return pmsOperationsClient.get<FinanceDashboardResponse>(
    `/api/finance/properties/${encodeURIComponent(propertyId)}/financials/dashboard${query}`,
    { ...pmsOperationsRequestOptions, signal: input.signal },
  );
}

export function getFinanceRevenue(
  propertyId: string,
  input: { from: string; to: string; signal?: AbortSignal },
): Promise<FinanceRevenueResponse> {
  const query = new URLSearchParams({ from: input.from, to: input.to });
  return pmsOperationsClient.get<FinanceRevenueResponse>(
    `/api/finance/properties/${encodeURIComponent(propertyId)}/financials/revenue?${query}`,
    { ...pmsOperationsRequestOptions, signal: input.signal },
  );
}

export function getFinanceProfitLoss(
  propertyId: string,
  input: { year: number; signal?: AbortSignal },
): Promise<FinanceProfitLossResponse> {
  const query = new URLSearchParams({ year: String(input.year) });
  return pmsOperationsClient.get<FinanceProfitLossResponse>(
    `/api/finance/properties/${encodeURIComponent(propertyId)}/financials/profit-loss?${query}`,
    { ...pmsOperationsRequestOptions, signal: input.signal },
  );
}

export function getRoomTypeNames(
  propertyId: string,
  signal?: AbortSignal,
): Promise<RoomTypeListResponse> {
  return pmsOperationsClient.get<RoomTypeListResponse>(
    `/api/pms/properties/${encodeURIComponent(propertyId)}/room-types`,
    { ...pmsOperationsRequestOptions, signal },
  );
}

export type ReportExportInput =
  | { tab: "dashboard"; filters: { asOf?: string } }
  | { tab: "revenue"; filters: { from: string; to: string } };

export function requestReportCsv(
  propertyId: string,
  input: ReportExportInput,
  id: string,
  signal?: AbortSignal,
) {
  return pmsOperationsClient.post<import("./financialExpenses").ExportEnqueueResponse>(
    `/api/finance/properties/${encodeURIComponent(propertyId)}/financials/exports`,
    { ...input, format: "csv", commandId: id, idempotencyKey: id },
    { ...pmsOperationsRequestOptions, headers: { "Idempotency-Key": id }, signal },
  );
}

export function getReportCsv(propertyId: string, exportId: string, signal?: AbortSignal) {
  return pmsOperationsClient.get<import("./financialExpenses").ExportStatusResponse>(
    `/api/finance/properties/${encodeURIComponent(propertyId)}/financials/exports/${encodeURIComponent(exportId)}`,
    { ...pmsOperationsRequestOptions, signal },
  );
}
