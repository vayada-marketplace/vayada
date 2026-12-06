import { apiClient, omitHotelContext, type ApiClient } from "./client";

/**
 * Concierge's Instagram connection (VAY-2539) and on/off switch (VAY-2551). The hotel logs in with
 * Facebook; Meta sends it back to /concierge/connect/callback with a code, which that page hands to
 * next-api.
 */
export type ConciergeConnection = {
  status: "active" | "disconnected" | "revoked";
  statusReason: string | null;
  username: string | null;
  displayName: string | null;
  connectedAt: string;
  endedAt: string | null;
};

/**
 * `live`: the hotel's switch; Concierge answers only while it is on and Instagram is connected.
 * `firstReply`: what a new chat gets, with the hotel's name; null when the hotel has no name.
 */
export type ConciergeState = {
  connection: ConciergeConnection | null;
  live: boolean;
  firstReply: string | null;
};
type ConnectionResponse = ConciergeState;
type Client = Pick<ApiClient, "get" | "post" | "put" | "delete">;

const base = (hotelId: string) => `/api/booking/hotels/${encodeURIComponent(hotelId)}/concierge`;
const path = (hotelId: string) => `${base(hotelId)}/instagram`;

export function readConciergeConnection(hotelId: string, client: Client = apiClient) {
  return client.get<ConnectionResponse>(path(hotelId), omitHotelContext);
}

export async function startConciergeConnect(hotelId: string, client: Client = apiClient) {
  return client.post<{ url: string }>(`${path(hotelId)}/connect/start`, {}, omitHotelContext);
}

export function finishConciergeConnect(
  hotelId: string,
  input: { code: string; state: string },
  client: Client = apiClient,
) {
  return client.post<ConnectionResponse>(`${path(hotelId)}/connect`, input, omitHotelContext);
}

export function disconnectConcierge(hotelId: string, client: Client = apiClient) {
  return client.delete<ConnectionResponse>(path(hotelId), omitHotelContext);
}

/** Turning it on needs a connected account (409 instagram_not_connected otherwise). */
export function setConciergeLive(hotelId: string, live: boolean, client: Client = apiClient) {
  return client.put<ConciergeState>(`${base(hotelId)}/live`, { live }, omitHotelContext);
}

/** Sends the hotel to Facebook's login; the callback page finishes the connect. */
export async function beginConciergeConnect(hotelId: string, client: Client = apiClient) {
  const { url } = await startConciergeConnect(hotelId, client);
  window.location.assign(url);
}

/**
 * The hotel a connect was started for, read from the state Meta hands back. Only for choosing the
 * API path: next-api checks the state's signature, hotel and person before using the code.
 */
export function conciergeConnectHotelId(state: string): string | null {
  try {
    const data = state.split(".")[0] ?? "";
    const payload: unknown = JSON.parse(atob(data.replace(/-/g, "+").replace(/_/g, "/")));
    const hotelId = (payload as { hotelId?: unknown } | null)?.hotelId;
    return typeof hotelId === "string" && hotelId ? hotelId : null;
  } catch {
    return null;
  }
}
