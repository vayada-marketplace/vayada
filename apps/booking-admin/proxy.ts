import type { NextRequest } from "next/server";
import { cspReportOnly, cspResponse } from "@vayada/web-security/csp";

// VAY-2516: every page gets a fresh nonce and the Content-Security-Policy, enforced unless the
// service sets CSP_REPORT_ONLY=true (the switch back to report-only).
export function proxy(request: NextRequest) {
  return cspResponse(request, {
    connectUrls: [
      process.env.NEXT_PUBLIC_API_URL,
      process.env.NEXT_PUBLIC_AUTH_API_URL,
      process.env.NEXT_PUBLIC_IDENTITY_API_URL,
      process.env.NEXT_PUBLIC_VAYADA_API_URL,
      process.env.NEXT_PUBLIC_PLATFORM_MEDIA_API_URL,
      // Settings › Location: nearby places search (PoiSearchInput).
      "https://nominatim.openstreetmap.org",
    ],
    development: process.env.NODE_ENV !== "production",
    reportOnly: cspReportOnly(),
  });
}

export const config = {
  matcher: [
    {
      // Pages only: not static files, the auth gateway routes or the report endpoint, and not
      // prefetches, whose payload has no scripts to mark.
      source:
        "/((?!_next/static|_next/image|auth/|csp-report|favicon\\.ico|.*\\.(?:png|jpe?g|gif|svg|webp|ico|txt|xml|json|woff2?)$).*)",
      missing: [
        { type: "header", key: "next-router-prefetch" },
        { type: "header", key: "purpose", value: "prefetch" },
      ],
    },
  ],
};
