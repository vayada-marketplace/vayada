import { expect, type Page, type Response } from "@playwright/test";

// VAY-2516: PMS and Booking Admin enforce a Content-Security-Policy with a fresh nonce per page
// (report-only again when the service sets CSP_REPORT_ONLY=true), and next.config.js sends
// frame-ancestors 'none' plus X-Frame-Options: DENY on every path.

/**
 * Collects every CSP violation the page raises, report-only ones included, from its first byte.
 * Images and files on the mocks' made-up hosts (example.com, *.example, *.test) exist only in the
 * specs and are left out.
 */
export async function watchCspViolations(page: Page): Promise<() => Promise<string[]>> {
  await page.addInitScript(() => {
    const seen: string[] = [];
    (window as unknown as { __cspViolations: string[] }).__cspViolations = seen;
    document.addEventListener("securitypolicyviolation", (event) => {
      let host = "";
      try {
        host = new URL(event.blockedURI).hostname;
      } catch {
        // "inline", "eval" and other keywords have no host.
      }
      if (/(^|\.)example(\.com)?$|\.test$/.test(host)) return;
      // VAY-2595: no exceptions. The util polyfill's generator probe came with node:crypto imports in
      // the browser bundles, which are gone.
      seen.push(
        `${event.effectiveDirective} blocked ${event.blockedURI} (${event.disposition}) at ${event.sourceFile}:${event.lineNumber}:${event.columnNumber} ${event.sample}`,
      );
    });
  });
  return () =>
    page.evaluate(
      () => (window as unknown as { __cspViolations?: string[] }).__cspViolations ?? [],
    );
}

/** The page's headers, and Next's own scripts carry the nonce the enforced policy names. */
export async function expectCspOnPage(page: Page, response: Response | null) {
  expect(response, "page response").not.toBeNull();
  const all = await response!.headersArray();
  const values = (name: string) =>
    all.filter((header) => header.name.toLowerCase() === name).map((header) => header.value);
  // Each value is one policy (a header sent twice is two); the browser enforces every one.
  const enforced = values("content-security-policy").flatMap((value) =>
    value.split(/,\s*(?=[a-z-]+ )/),
  );
  const policy = enforced.find((value) => value.includes("'nonce-")) ?? "";
  const nonce = /'nonce-([A-Za-z0-9+/=]+)'/.exec(policy)?.[1];
  expect(nonce, "enforced policy with a nonce").toBeTruthy();
  expect(policy).toContain("'strict-dynamic'");
  expect(policy).toContain("frame-ancestors 'none'");
  expect(policy).toContain("report-uri /csp-report");
  expect(values("content-security-policy-report-only"), "no report-only policy").toEqual([]);
  expect((await response!.allHeaders())["x-frame-options"]).toBe("DENY");

  // Every script tag the server rendered carries the nonce; the ones they load later need none.
  const scriptTags = (await response!.text()).match(/<script\b[^>]*>/g) ?? [];
  expect(scriptTags.length, "Next's scripts").toBeGreaterThan(0);
  expect(scriptTags.filter((tag) => !tag.includes(`nonce="${nonce}"`))).toEqual([]);
}

/**
 * A page on another origin that frames `url` gets an error page in that frame, while a page without
 * frame protection loads in a frame next to it. The framing page is served on the other loopback
 * name of the same machine: Chromium won't let a public origin frame a loopback page at all, which
 * would pass this check for the wrong reason.
 */
export async function expectNotFrameable(page: Page, url: string) {
  const headers = (await page.request.get(url)).headers();
  expect(headers["x-frame-options"]).toBe("DENY");
  // A page carries the whole enforced policy; the paths the proxy skips, only next.config.js's rule.
  expect(headers["content-security-policy"]).toContain("frame-ancestors 'none'");

  const target = new URL(url);
  const control = new URL("/__frameable", target);
  const framingSite = new URL("/__framing-site", target);
  framingSite.hostname = target.hostname === "127.0.0.1" ? "localhost" : "127.0.0.1";
  await page.route(control.toString(), (route) =>
    route.fulfill({ contentType: "text/html", body: "<p>frameable</p>" }),
  );
  await page.route(framingSite.toString(), (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<iframe id="control" src="${control}"></iframe><iframe id="app" src="${url}"></iframe>`,
    }),
  );
  // Waits for the load event, which waits for both frames.
  await page.goto(framingSite.toString());

  await expect(page.frameLocator("#control").locator("p")).toHaveText("frameable");
  const appFrame = await (await page.locator("#app").elementHandle())?.contentFrame();
  expect(appFrame?.url()).toMatch(/^(chrome-error:|about:blank)/);
  const appScripts = await appFrame
    ?.evaluate(() => document.querySelectorAll("script[src*='/_next/']").length)
    .catch(() => 0);
  expect(appScripts ?? 0).toBe(0);
}
