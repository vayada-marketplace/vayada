import type { Page, TestInfo } from "@playwright/test";

const ignoredConsoleErrorPatterns = [
  /favicon\.ico/i,
  /favicon.*failed to load resource/i,
  /favicon.*net::ERR_ABORTED/i,
  /webpack-hmr/i,
  /WebSocket connection .* failed/i,
  // VAY-2516: content-security-policy.spec.ts checks the main pages against the CSP. The mocks'
  // made-up hosts (example.com, *.example, *.test) are not on the policy, so the loads it blocks
  // there are left out here, in Chromium's words. Report-only notices are info, never errors.
  /^(?:Loading the [a-z ]+|Connecting to) '[a-z]+:\/\/[^/'\s]*(?:example\.com|\.example|\.test)(?::\d+)?[/'][^']*' violates the following Content Security Policy directive/,
  /^Fetch API cannot load [a-z]+:\/\/[^/\s]*(?:example\.com|\.example|\.test)(?::\d+)?[/\s]\S*\s*Refused to connect because it violates/,
];

/** The PMS mocks answer their test property's (PMS_WEB_PROPERTY_ID in pmsWebMocks.ts) pricing-v2 read with 404
 * ("no prices yet", before a first publication); the Booking Admin mocks answer its setup checklist with 404 (not
 * mounted while the server's first run is off, VAY-2247); both answer the assistant's chat list with 404 (switched
 * off, VAY-2519), and the PMS mocks the list of AI changes Settings reads (off, VAY-2559). The Booking Admin
 * menu's Concierge read answers 404 (switched off, VAY-2547). A 404 for any other property or path still
 * fails. */
const expectedMissingByDefault = [
  /\/api\/pms\/properties\/f6853000-0000-4000-8000-000000000001\/pricing-v2$/,
  /\/api\/hotel-setup\/properties\/f6853000-0000-4000-8000-000000000001\/checklist(\/v2)?$/,
  /\/api\/ai\/assistant\/conversations\?/,
  /\/api\/ai\/changes\?limit=1$/,
  /\/api\/booking\/hotels\/[^/]+\/concierge\/instagram$/,
];

/** `expectedMissingUrls`: resources whose 404 is a documented "not configured yet" answer.
 * `expectedRefusedUrls`: resources the test's role is refused (403) on purpose, which the page must handle. */
export function watchPageHealth(
  page: Page,
  testInfo: TestInfo,
  {
    expectedMissingUrls = [],
    expectedRefusedUrls = [],
  }: { expectedMissingUrls?: RegExp[]; expectedRefusedUrls?: RegExp[] } = {},
) {
  const failures: string[] = [];
  // A full navigation (page.goto, a reload) aborts the old page's fetches still in flight, and the
  // API clients log each one as "TypeError: Failed to fetch": the page being left, not a page
  // error (filters.spec.ts's second goto raced the header's stats read, VAY-2316). The page's own
  // catch often logs the same rejection again (PMS Dashboard, "Failed to load PMS access"): leaving
  // the Dashboard mid-load aborted 18 reads and logged 23 errors (VAY-2423 flake). From the
  // navigation request until the new page's DOMContentLoaded, each such error is set aside, and
  // each fetch the navigation aborted excuses up to two; the ones left over still fail.
  let leaving = false;
  let aborted = 0;
  let setAside: string[] = [];
  const settle = () => {
    failures.push(...setAside.slice(aborted * 2));
    leaving = false;
    aborted = 0;
    setAside = [];
  };
  page.on("request", (request) => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) leaving = true;
  });
  page.on("requestfailed", (request) => {
    const fetched = ["fetch", "xhr"].includes(request.resourceType());
    if (leaving && fetched && request.failure()?.errorText === "net::ERR_ABORTED") aborted += 1;
  });
  page.on("domcontentloaded", () => {
    if (leaving) settle();
  });

  page.on("pageerror", (error) => {
    failures.push(`pageerror: ${error.message}`);
  });

  page.on("console", (message) => {
    if (message.type() !== "error") return;
    const text = message.text();
    if (ignoredConsoleErrorPatterns.some((pattern) => pattern.test(text))) return;
    if (leaving && /TypeError: Failed to fetch/.test(text)) {
      setAside.push(`console.error: ${text}`);
      return;
    }
    if (
      /status of 404/.test(text) &&
      [...expectedMissingByDefault, ...expectedMissingUrls].some((pattern) =>
        pattern.test(message.location().url),
      )
    )
      return;
    if (
      /status of 403/.test(text) &&
      expectedRefusedUrls.some((pattern) => pattern.test(message.location().url))
    )
      return;
    failures.push(`console.error: ${text}`);
  });

  return async () => {
    if (leaving) settle();
    if (failures.length === 0) return;
    await testInfo.attach("page-health-errors", {
      body: failures.join("\n\n"),
      contentType: "text/plain",
    });
    throw new Error(`Page health check failed:\n${failures.join("\n")}`);
  };
}
