import { createHmac } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import {
  createMetaGraph,
  isMetaPermissionError,
  metaErrorFields,
  MetaGraphError,
  verifyMetaSignedRequest,
} from "./metaGraph.js";

const SECRET = "0123456789abcdef0123456789abcdef";
const config = {
  appId: "1887432625722338",
  appSecret: SECRET,
  loginConfigId: "123456789012345",
  redirectUri: "https://next-booking-admin.vayada.com/concierge/connect/callback",
};
const USER_TOKEN = "EAAG-long-lived-user-token-test";

function fakeFetch(answers: Record<string, { status?: number; body: unknown }>) {
  const calls: { url: URL; init: RequestInit }[] = [];
  const fetch = vi.fn(async (input: URL | string, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push({ url, init: init ?? {} });
    const key = `${init?.method ?? "GET"} ${url.pathname}${url.searchParams.get("grant_type") ? "#long" : ""}`;
    const answer = answers[key];
    if (!answer) throw new Error(`unexpected ${key}`);
    return new Response(JSON.stringify(answer.body), { status: answer.status ?? 200 });
  });
  return { fetch: fetch as unknown as typeof globalThis.fetch, calls };
}

describe("Meta token check (VAY-2552)", () => {
  const PAGE_TOKEN = "EAAG-page-token-for-tests-only";
  const answer = (data: Record<string, unknown>) =>
    fakeFetch({ "GET /v27.0/debug_token": { body: { data } } });

  it("asks with the app's own token, sending the checked token only as the input", async () => {
    const ends = 1_801_440_000;
    const { fetch, calls } = answer({
      app_id: config.appId,
      type: "PAGE",
      is_valid: true,
      expires_at: 0,
      data_access_expires_at: ends,
      scopes: ["instagram_manage_messages"],
    });

    expect(await createMetaGraph(config, fetch).debugToken(PAGE_TOKEN)).toEqual({
      valid: true,
      dataAccessExpiresAt: new Date(ends * 1000),
    });
    const { url, init } = calls[0]!;
    expect(url.searchParams.get("input_token")).toBe(PAGE_TOKEN);
    expect(url.searchParams.has("access_token")).toBe(false);
    expect((init.headers as Record<string, string>)["Authorization"]).toBe(
      `Bearer ${config.appId}|${SECRET}`,
    );
  });

  it("reads a dead token, another app's token and a missing end date", async () => {
    const check = async (data: Record<string, unknown>) =>
      createMetaGraph(config, answer(data).fetch).debugToken(PAGE_TOKEN);

    expect(
      await check({
        app_id: config.appId,
        is_valid: false,
        data_access_expires_at: 1_801_440_000,
        // Meta's answer after a password change.
        error: { code: 190, subcode: 460, message: "The session has been invalidated." },
      }),
    ).toMatchObject({ valid: false });
    expect(await check({ app_id: "999", is_valid: true })).toMatchObject({ valid: false });
    expect(await check({ is_valid: true, data_access_expires_at: 0 })).toEqual({
      valid: true,
      dataAccessExpiresAt: null,
    });
  });

  it("passes Meta's own failure on, so it is never read as a dead token", async () => {
    const { fetch } = fakeFetch({
      "GET /v27.0/debug_token": { status: 503, body: { error: { code: 2 } } },
    });
    await expect(createMetaGraph(config, fetch).debugToken(PAGE_TOKEN)).rejects.toBeInstanceOf(
      MetaGraphError,
    );
  });
});

describe("Meta Graph client (VAY-2539)", () => {
  it("builds the Facebook Login for Business link with the configuration, not scopes", () => {
    const url = new URL(createMetaGraph(config).loginUrl("signed-state"));

    expect(url.origin + url.pathname).toBe("https://www.facebook.com/v27.0/dialog/oauth");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      client_id: config.appId,
      redirect_uri: config.redirectUri,
      state: "signed-state",
      config_id: config.loginConfigId,
      response_type: "code",
    });
    expect(url.searchParams.has("scope")).toBe(false);
  });

  it("swaps the code for a long-lived token and reads the Pages with their Instagram accounts", async () => {
    const { fetch, calls } = fakeFetch({
      "GET /v27.0/oauth/access_token": { body: { access_token: "EAAG-short-lived-user-token" } },
      "GET /v27.0/oauth/access_token#long": { body: { access_token: USER_TOKEN } },
      "GET /v27.0/me/accounts": {
        body: {
          data: [
            {
              id: "100000000000001",
              name: "Test Villas",
              access_token: "EAAG-page-token-for-tests",
              tasks: ["MANAGE", "MESSAGING"],
              instagram_business_account: {
                id: "17841400000000001",
                username: "vayada.testvillas",
              },
            },
            { id: "100000000000002", name: "No Instagram", access_token: "EAAG-other-page-token" },
          ],
        },
      },
    });
    const graph = createMetaGraph(config, fetch);

    expect(await graph.exchangeCode("meta-code")).toBe(USER_TOKEN);
    const pages = await graph.listPages(USER_TOKEN);

    expect(pages).toEqual([
      {
        id: "100000000000001",
        name: "Test Villas",
        accessToken: "EAAG-page-token-for-tests",
        tasks: ["MANAGE", "MESSAGING"],
        instagram: {
          id: "17841400000000001",
          username: "vayada.testvillas",
          name: null,
          pictureUrl: null,
        },
      },
      expect.objectContaining({ id: "100000000000002", instagram: null }),
    ]);
    expect(calls[0]!.url.searchParams.get("code")).toBe("meta-code");
    expect(calls[1]!.url.searchParams.get("fb_exchange_token")).toBe("EAAG-short-lived-user-token");
    // User and Page tokens travel in the header, never in a URL.
    expect(calls[2]!.url.toString()).not.toContain(USER_TOKEN);
    expect(new Headers(calls[2]!.init.headers).get("authorization")).toBe(`Bearer ${USER_TOKEN}`);
    expect(calls[2]!.url.searchParams.get("appsecret_proof")).toBe(
      createHmac("sha256", SECRET).update(USER_TOKEN).digest("hex"),
    );
  });

  it("subscribes the Page only to fields our login configuration's permissions cover", async () => {
    // "Vayada Concierge connect" in the Meta app; keep in step with it.
    const granted = [
      "business_management",
      "instagram_basic",
      "instagram_manage_messages",
      "pages_manage_metadata",
      "pages_read_engagement",
      "pages_show_list",
    ];
    // Meta's "Webhooks for Pages": what subscribing a Page to each field needs.
    const needs: Record<string, string[]> = {
      feed: ["pages_manage_metadata", "pages_show_list"],
      messages: ["pages_manage_metadata", "pages_show_list", "pages_messaging"],
      messaging_postbacks: ["pages_manage_metadata", "pages_show_list", "pages_messaging"],
    };
    const { fetch, calls } = fakeFetch({
      "POST /v27.0/100000000000001/subscribed_apps": { body: { success: true } },
    });
    await createMetaGraph(config, fetch).subscribePage("100000000000001", "EAAG-page-token");

    // Meta requires the parameter.
    const fields = calls[0]!.url.searchParams.get("subscribed_fields")!.split(",");
    for (const field of fields) {
      expect(needs, `add what "${field}" needs`).toHaveProperty(field);
      expect(granted).toEqual(expect.arrayContaining(needs[field]!));
    }
  });

  it("keeps Meta's text for the connect log only, without tokens", async () => {
    const token = `EAAG${"a1B2".repeat(20)}`;
    const { fetch } = fakeFetch({
      "POST /v27.0/100000000000001/subscribed_apps": {
        status: 403,
        body: {
          error: {
            message: `(#200) instagram_business_manage_messages is missing for ${token}`,
            type: "OAuthException",
            code: 200,
            fbtrace_id: "AbCdEf123",
          },
        },
      },
    });
    const error = (await createMetaGraph(config, fetch)
      .subscribePage("100000000000001", token)
      .catch((caught: unknown) => caught)) as MetaGraphError;

    expect(metaErrorFields(error)).toEqual({
      metaStatus: 403,
      metaCode: 200,
      metaSubcode: null,
      metaCall: "POST /100000000000001/subscribed_apps",
      metaType: "OAuthException",
      metaMessage: "(#200) instagram_business_manage_messages is missing for [removed]",
      metaTraceId: "AbCdEf123",
    });
    // A logger copies an error's message and its enumerable fields.
    const copied: Record<string, unknown> = { message: error.message };
    for (const key in error) copied[key] = (error as unknown as Record<string, unknown>)[key];
    expect(JSON.stringify(copied)).not.toMatch(/is missing|subscribed_apps|AbCdEf123/);
  });

  it("knows a permission error, which trying again can't fix", () => {
    const permission = (code: number | null) =>
      isMetaPermissionError(new MetaGraphError(403, code, null));
    expect([10, 200, 210, 299].map(permission)).toEqual([true, true, true, true]);
    expect([null, 1, 2, 4, 100, 190, 300].map(permission)).not.toContain(true);
  });

  it("reports Meta's error codes only, never its message", async () => {
    const { fetch } = fakeFetch({
      "POST /v27.0/100000000000001/subscribed_apps": {
        status: 400,
        body: { error: { message: "secret detail", code: 200, error_subcode: 1234 } },
      },
    });
    const error = await createMetaGraph(config, fetch)
      .subscribePage("100000000000001", "EAAG-page-token-for-tests")
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(MetaGraphError);
    expect(error).toMatchObject({ httpStatus: 400, code: 200, subcode: 1234 });
    expect(String((error as Error).message)).not.toContain("secret detail");
    const offline = vi.fn(async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof globalThis.fetch;
    await expect(createMetaGraph(config, offline).userId(USER_TOKEN)).rejects.toMatchObject({
      httpStatus: 0,
    });
  });

  it("trusts a signed_request only with the app secret's signature, for a day", () => {
    const issuedAt = 1_796_000_000;
    const payload = Buffer.from(
      JSON.stringify({ algorithm: "HMAC-SHA256", issued_at: issuedAt, user_id: "900000000000001" }),
    ).toString("base64url");
    const sign = (secret: string) =>
      createHmac("sha256", secret).update(payload).digest("base64url");
    const now = issuedAt * 1000 + 60_000;

    expect(verifyMetaSignedRequest(`${sign(SECRET)}.${payload}`, SECRET, now)).toEqual({
      userId: "900000000000001",
    });
    expect(verifyMetaSignedRequest(`${sign("f".repeat(32))}.${payload}`, SECRET, now)).toBeNull();
    expect(verifyMetaSignedRequest(payload, SECRET, now)).toBeNull();
    const dayLater = now + 24 * 60 * 60 * 1000;
    expect(verifyMetaSignedRequest(`${sign(SECRET)}.${payload}`, SECRET, dayLater)).toBeNull();
  });
});
