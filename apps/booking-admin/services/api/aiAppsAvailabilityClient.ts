import { sharedSetupClient } from "./sharedHotelSetupClient";

/**
 * Whether AI apps may connect to the selected account now (VAY-2514, decision 216): next-api's
 * GET /api/ai/settings. Booking Admin shows a "Connected AI apps" card that opens the PMS page only
 * then; any failure, or an API without the answer yet, means no card.
 */
export async function aiAppsAvailable(signal?: AbortSignal): Promise<boolean> {
  try {
    const settings = await sharedSetupClient.get<{ available?: unknown }>("/api/ai/settings", {
      signal,
      cache: "no-store",
    });
    return settings?.available === true;
  } catch {
    return false;
  }
}
