/**
 * API client configuration
 */

import {
  recoverUnauthorizedResponse,
  redirectToOrganizationSelection,
  type ApiSessionRecoveryHandlers,
} from "@vayada/product-onboarding/apiSessionRecovery";
import {
  clearAuthData,
  getAuthBearerToken,
  isAuthOrganizationSelectionResponse,
  isAuthKitLoginEnabled,
} from "../auth/sessionStore";

const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL || "https://api.localhost";
const OMIT_HOTEL_CONTEXT_HEADER = "X-Vayada-Omit-Hotel-Context";
const LEGACY_BOOKING_API_HOSTS = ["api.booking.localhost", "localhost:8001"];

const defaultSessionRecoveryHandlers: ApiSessionRecoveryHandlers = {
  async refresh() {
    const { authService } = await import("../auth");
    const response = await authService.refreshSession();
    return isAuthOrganizationSelectionResponse(response)
      ? { status: "organization_selection_required" }
      : { status: "session_refreshed" };
  },
  onOrganizationSelectionRequired: redirectToOrganizationSelection,
  async signOut() {
    const { authService } = await import("../auth");
    await authService.logout();
  },
};

export function isNextApiTarget(
  apiBaseUrl = process.env.NEXT_PUBLIC_API_URL || API_BASE_URL,
): boolean {
  return !LEGACY_BOOKING_API_HOSTS.some((host) => apiBaseUrl.includes(host));
}

export const omitHotelContext: RequestInit = {
  headers: { [OMIT_HOTEL_CONTEXT_HEADER]: "true" },
};

/** omitHotelContext plus a fresh Idempotency-Key, for a save the API makes safe to repeat
 * (VAY-2523): a retried request then changes nothing twice. */
export function omitHotelContextWithIdempotencyKey(): RequestInit {
  return {
    headers: {
      [OMIT_HOTEL_CONTEXT_HEADER]: "true",
      "Idempotency-Key": globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`,
    },
  };
}

export interface ApiError {
  detail?:
    | string
    | Array<{
        loc: (string | number)[];
        msg: string;
        type: string;
      }>;
  message?: string;
  details?: string[];
  error?: string;
  code?: string;
  category?: string;
}

export class ApiErrorResponse extends Error {
  status: number;
  data: ApiError;

  constructor(status: number, data: ApiError) {
    const message =
      typeof data.detail === "string"
        ? data.detail
        : Array.isArray(data.detail)
          ? data.detail.map((e) => e.msg).join(", ")
          : typeof data.message === "string"
            ? [data.message, ...(data.details ?? [])].join(" ")
            : `API Error: ${status}`;
    super(message);
    this.name = "ApiErrorResponse";
    this.status = status;
    this.data = data;
  }
}

function wasRequestAborted(error: unknown, signal?: AbortSignal | null): boolean {
  return (
    signal?.aborted === true &&
    (error === signal.reason ||
      (typeof error === "object" &&
        error !== null &&
        "name" in error &&
        error.name === "AbortError"))
  );
}

export class ApiClient {
  private baseURL: string;
  private sessionRecoveryHandlers: ApiSessionRecoveryHandlers | null;

  constructor(
    baseURL: string = API_BASE_URL,
    sessionRecoveryHandlers: ApiSessionRecoveryHandlers | null = defaultSessionRecoveryHandlers,
  ) {
    this.baseURL = baseURL;
    this.sessionRecoveryHandlers = sessionRecoveryHandlers;
  }

  /**
   * Handle 401 errors (token expired/invalid)
   */
  private handleUnauthorized(error: ApiErrorResponse): void {
    clearAuthData();

    if (typeof window !== "undefined") {
      const errorMessage = (error.data.detail as string) || "";
      const isExpired = errorMessage.includes("expired") || errorMessage.includes("Expired");

      if (isExpired) {
        window.location.href = "/login?expired=true";
      } else {
        window.location.href = "/login";
      }
    }
  }

  private async request<T>(endpoint: string, options: RequestInit = {}): Promise<T> {
    const url = `${this.baseURL}${endpoint}`;

    // Get token for authenticated requests (skip for public auth endpoints)
    const publicAuthEndpoints = [
      "/auth/register",
      "/auth/login",
      "/auth/forgot-password",
      "/auth/reset-password",
      "/auth/validate-token",
      "/auth/verify-email-change",
    ];
    const token = publicAuthEndpoints.includes(endpoint) ? null : getAuthBearerToken();

    const headers: Record<string, string> = {
      ...(options.body === undefined || options.body === null
        ? {}
        : { "Content-Type": "application/json" }),
      ...(options.headers as Record<string, string>),
    };
    delete headers[OMIT_HOTEL_CONTEXT_HEADER];

    // Add Authorization header if token exists
    if (token) {
      headers["Authorization"] = `Bearer ${token}`;
    }

    const config: RequestInit = {
      ...options,
      headers,
    };

    try {
      let response = await fetch(url, config);
      if (
        response.status === 401 &&
        !endpoint.startsWith("/auth/") &&
        isAuthKitLoginEnabled() &&
        this.sessionRecoveryHandlers
      ) {
        response = await recoverUnauthorizedResponse({
          response,
          failedToken: token,
          getToken: getAuthBearerToken,
          handlers: this.sessionRecoveryHandlers,
          retry: (refreshedToken) =>
            fetch(url, {
              ...config,
              headers: {
                ...headers,
                Authorization: `Bearer ${refreshedToken}`,
              },
            }),
        });
      }

      // Handle 204 No Content responses (no body to parse)
      if (response.status === 204) {
        if (!response.ok) {
          throw new ApiErrorResponse(response.status, { detail: "No Content" });
        }
        return undefined as T;
      }

      // Check if response has content to parse
      const contentType = response.headers.get("content-type");
      const hasJsonContent = contentType && contentType.includes("application/json");

      let data: unknown;
      if (hasJsonContent) {
        const text = await response.text();
        data = text ? JSON.parse(text) : null;
      } else {
        const text = await response.text();
        data = text || null;
      }

      if (!response.ok) {
        const error = new ApiErrorResponse(response.status, data as ApiError);

        // Handle 401 errors (token expired/invalid)
        if (
          response.status === 401 &&
          !endpoint.startsWith("/auth/") &&
          (!isAuthKitLoginEnabled() || !this.sessionRecoveryHandlers)
        ) {
          this.handleUnauthorized(error);
        }

        throw error;
      }

      return data as T;
    } catch (error) {
      if (error instanceof ApiErrorResponse) {
        throw error;
      }
      if (error instanceof SyntaxError && error.message.includes("JSON")) {
        return undefined as T;
      }
      if (!wasRequestAborted(error, options.signal)) {
        console.error("API request failed:", error);
      }
      throw error;
    }
  }

  async get<T>(endpoint: string, options?: RequestInit): Promise<T> {
    return this.request<T>(endpoint, { ...options, method: "GET", cache: "no-store" });
  }

  async post<T>(endpoint: string, data?: unknown, options?: RequestInit): Promise<T> {
    return this.request<T>(endpoint, {
      ...options,
      method: "POST",
      body: JSON.stringify(data),
    });
  }

  async put<T>(endpoint: string, data?: unknown, options?: RequestInit): Promise<T> {
    return this.request<T>(endpoint, {
      ...options,
      method: "PUT",
      body: JSON.stringify(data),
    });
  }

  async patch<T>(endpoint: string, data?: unknown, options?: RequestInit): Promise<T> {
    return this.request<T>(endpoint, {
      ...options,
      method: "PATCH",
      body: JSON.stringify(data),
    });
  }

  async delete<T>(endpoint: string, options?: RequestInit): Promise<T> {
    return this.request<T>(endpoint, { ...options, method: "DELETE" });
  }

  /**
   * A POST whose response is handed back as it is, unread (VAY-2519: the assistant's answer
   * streams as server-sent events). Same sign-in and session recovery as `post`; the caller reads
   * the status and the body.
   */
  async stream(endpoint: string, data: unknown, signal?: AbortSignal): Promise<Response> {
    const url = `${this.baseURL}${endpoint}`;
    const send = (token: string | null) =>
      fetch(url, {
        method: "POST",
        signal,
        headers: {
          "Content-Type": "application/json",
          Accept: "text/event-stream",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(data),
      });
    const token = getAuthBearerToken();
    const response = await send(token);
    if (response.status !== 401) return response;
    if (isAuthKitLoginEnabled() && this.sessionRecoveryHandlers) {
      return recoverUnauthorizedResponse({
        response,
        failedToken: token,
        getToken: getAuthBearerToken,
        handlers: this.sessionRecoveryHandlers,
        retry: send,
      });
    }
    // Its detail says whether the session expired (the login page then says so).
    const detail = await response
      .clone()
      .json()
      .then(
        (body: ApiError) => body,
        () => ({}),
      );
    this.handleUnauthorized(new ApiErrorResponse(401, detail));
    return response;
  }
}

export const apiClient = new ApiClient();
