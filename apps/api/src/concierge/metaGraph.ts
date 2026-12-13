import { createHmac, timingSafeEqual } from "node:crypto";

import { z } from "zod";

/**
 * The Meta Graph API calls Concierge needs (VAY-2539, VAY-2540): Facebook Login for Business,
 * the hotel's Pages with their Instagram accounts, the Page's app subscription, Instagram
 * messages and guest profiles. Tokens go in the Authorization header, never in a URL we log,
 * with an appsecret_proof so a leaked token is useless without the app secret. An error's message
 * has only Meta's numeric codes; Meta's own text is kept apart in `detail`, for the logs of
 * connecting and disconnecting (`metaErrorFields`). No answer at all is HTTP status 0.
 */

export const META_GRAPH_VERSION = "v27.0";
const TIMEOUT_MS = 10_000;

export type MetaAppConfig = {
  appId: string;
  appSecret: string;
  /** The Facebook Login for Business configuration (Meta app > Facebook Login for Business > Configurations). */
  loginConfigId: string;
  /** Booking Admin's page that receives Meta's redirect; must be listed in the Meta app. */
  redirectUri: string;
  graphVersion?: string;
};

export type MetaInstagramAccount = {
  id: string;
  username: string | null;
  name: string | null;
  pictureUrl: string | null;
};

export type MetaPage = {
  id: string;
  name: string;
  /** A Page token from a long-lived user token: Meta gives it no expiry date. */
  accessToken: string;
  tasks: readonly string[];
  instagram: MetaInstagramAccount | null;
};

/** What Meta said about a refused call: never sent to the browser, tokens cut out. */
type MetaErrorDetail = {
  /** The method and path, without the query (tokens are only ever in the query or a header). */
  call: string;
  type: string | null;
  message: string | null;
  fbtraceId: string | null;
};

export class MetaGraphError extends Error {
  /** Private, so a log of the whole error (`{ err }`) doesn't copy it; see `metaErrorFields`. */
  readonly #detail: MetaErrorDetail | null;

  constructor(
    readonly httpStatus: number,
    readonly code: number | null,
    readonly subcode: number | null,
    detail: MetaErrorDetail | null = null,
  ) {
    super(
      `Meta Graph API error ${httpStatus} (code ${code ?? "none"}, subcode ${subcode ?? "none"})`,
    );
    this.name = "MetaGraphError";
    this.#detail = detail;
  }

  get detail(): MetaErrorDetail | null {
    return this.#detail;
  }
}

/**
 * Meta refused for a missing permission (code 3, 10, or 200 to 299): the app, its login configuration
 * or the person's role on the Page lacks it, so the same try fails again.
 */
export const isMetaPermissionError = (error: MetaGraphError): boolean =>
  error.code === 3 ||
  error.code === 10 ||
  (error.code !== null && error.code >= 200 && error.code <= 299);

/**
 * For the logs of connecting and disconnecting, where no guest is involved. Calls about guests log
 * only the codes, as Meta's text could name one.
 */
export const metaErrorFields = (error: MetaGraphError) => ({
  metaStatus: error.httpStatus,
  metaCode: error.code,
  metaSubcode: error.subcode,
  metaCall: error.detail?.call ?? null,
  metaType: error.detail?.type ?? null,
  metaMessage: error.detail?.message ?? null,
  metaTraceId: error.detail?.fbtraceId ?? null,
});

/** Meta's text without anything that could be a token, a login code or a proof. */
const withoutSecrets = (text: string): string =>
  text
    // A permission's name can be as long, but has only small letters and underscores.
    .replace(/[A-Za-z0-9_|.-]{32,}/g, (word) => (/^[a-z_]+$/.test(word) ? word : "[removed]"))
    .slice(0, 500);

const id = z.string().regex(/^[0-9]{1,32}$/);
const tokenResponse = z.object({ access_token: z.string().min(16).max(2048) });
const pagesResponse = z.object({
  data: z.array(
    z.object({
      id,
      name: z.string().max(500).catch(""),
      access_token: z.string().min(16).max(2048),
      tasks: z.array(z.string()).catch([]),
      instagram_business_account: z
        .object({
          id,
          username: z.string().max(64).nullish(),
          name: z.string().max(200).nullish(),
          profile_picture_url: z.string().url().max(2048).nullish(),
        })
        .nullish(),
    }),
  ),
});
// Meta answers 200 for a dead token too, with is_valid false.
const debugTokenResponse = z.object({
  data: z.object({
    app_id: z.string().optional(),
    is_valid: z.boolean(),
    data_access_expires_at: z.number().nonnegative().optional(),
  }),
});
const errorBody = z.object({
  error: z.object({
    code: z.number().optional(),
    error_subcode: z.number().optional(),
    type: z.string().optional().catch(undefined),
    message: z.string().optional().catch(undefined),
    fbtrace_id: z.string().optional().catch(undefined),
  }),
});

export type MetaGraph = ReturnType<typeof createMetaGraph>;

export function createMetaGraph(config: MetaAppConfig, fetchImpl: typeof fetch = globalThis.fetch) {
  const version = config.graphVersion ?? META_GRAPH_VERSION;
  const base = `https://graph.facebook.com/${version}`;

  async function call(
    method: "GET" | "POST" | "DELETE",
    path: string,
    options: { token?: string; query?: Record<string, string>; json?: unknown } = {},
  ): Promise<unknown> {
    const url = new URL(`${base}${path}`);
    for (const [key, value] of Object.entries(options.query ?? {}))
      url.searchParams.set(key, value);
    const headers: Record<string, string> = {};
    if (options.token) {
      headers["Authorization"] = `Bearer ${options.token}`;
      url.searchParams.set(
        "appsecret_proof",
        createHmac("sha256", config.appSecret).update(options.token).digest("hex"),
      );
    }
    if (options.json !== undefined) headers["Content-Type"] = "application/json";
    let response: Response;
    try {
      response = await fetchImpl(url, {
        method,
        headers,
        body: options.json === undefined ? undefined : JSON.stringify(options.json),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new MetaGraphError(0, null, null, {
        call: `${method} ${path}`,
        type: null,
        message: null,
        fbtraceId: null,
      });
    }
    const body: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const parsed = errorBody.safeParse(body);
      const error: Partial<z.infer<typeof errorBody>["error"]> = parsed.success
        ? parsed.data.error
        : {};
      throw new MetaGraphError(response.status, error.code ?? null, error.error_subcode ?? null, {
        call: `${method} ${path}`,
        type: error.type ? withoutSecrets(error.type) : null,
        message: error.message ? withoutSecrets(error.message) : null,
        fbtraceId: error.fbtrace_id?.slice(0, 64) ?? null,
      });
    }
    return body;
  }

  return {
    /** Where Booking Admin sends the hotel to log in with Facebook and pick its Page. */
    loginUrl(state: string): string {
      const url = new URL(`https://www.facebook.com/${version}/dialog/oauth`);
      url.searchParams.set("client_id", config.appId);
      url.searchParams.set("redirect_uri", config.redirectUri);
      url.searchParams.set("state", state);
      url.searchParams.set("config_id", config.loginConfigId);
      url.searchParams.set("response_type", "code");
      url.searchParams.set("override_default_response_type", "true");
      return url.toString();
    },

    /** The login's code for a long-lived user token (about 60 days). */
    async exchangeCode(code: string): Promise<string> {
      const short = tokenResponse.parse(
        await call("GET", "/oauth/access_token", {
          query: {
            client_id: config.appId,
            client_secret: config.appSecret,
            redirect_uri: config.redirectUri,
            code,
          },
        }),
      );
      const long = tokenResponse.parse(
        await call("GET", "/oauth/access_token", {
          query: {
            grant_type: "fb_exchange_token",
            client_id: config.appId,
            client_secret: config.appSecret,
            fb_exchange_token: short.access_token,
          },
        }),
      );
      return long.access_token;
    },

    /** The app-scoped id of the person who logged in (Meta's deauthorize callback names it). */
    async userId(userToken: string): Promise<string> {
      return z
        .object({ id })
        .parse(await call("GET", "/me", { token: userToken, query: { fields: "id" } })).id;
    },

    async listPages(userToken: string): Promise<MetaPage[]> {
      const parsed = pagesResponse.parse(
        await call("GET", "/me/accounts", {
          token: userToken,
          query: {
            fields:
              "id,name,access_token,tasks,instagram_business_account{id,username,name,profile_picture_url}",
            limit: "100",
          },
        }),
      );
      return parsed.data.map((page) => ({
        id: page.id,
        name: page.name,
        accessToken: page.access_token,
        tasks: page.tasks,
        instagram: page.instagram_business_account
          ? {
              id: page.instagram_business_account.id,
              username: page.instagram_business_account.username ?? null,
              name: page.instagram_business_account.name ?? null,
              pictureUrl: page.instagram_business_account.profile_picture_url ?? null,
            }
          : null,
      }));
    },

    /**
     * Lets the Page's Instagram messages reach our webhook. Which Instagram events come is set in
     * the Meta app (messages, messaging_postbacks). `subscribed_fields` only takes Page fields:
     * "messages" there is Facebook Messenger and needs pages_messaging, which we don't ask for
     * (Meta refused it with 403, code 200). Meta wants one field, so we name "feed"; the Meta app
     * has no webhook for Pages, so no Page posts come.
     */
    async subscribePage(pageId: string, pageToken: string): Promise<void> {
      await call("POST", `/${id.parse(pageId)}/subscribed_apps`, {
        token: pageToken,
        query: { subscribed_fields: "feed" },
      });
    },

    async unsubscribePage(pageId: string, pageToken: string): Promise<void> {
      await call("DELETE", `/${id.parse(pageId)}/subscribed_apps`, { token: pageToken });
    },

    /**
     * VAY-2552: whether a token still works, and when Meta's data access for the person behind it
     * ends (null: Meta named no date). Asked with the app's own token. Meta takes the checked token
     * only in the query; we never log Graph URLs.
     */
    async debugToken(
      inputToken: string,
    ): Promise<{ valid: boolean; dataAccessExpiresAt: Date | null }> {
      const { data } = debugTokenResponse.parse(
        await call("GET", "/debug_token", {
          token: `${config.appId}|${config.appSecret}`,
          query: { input_token: inputToken },
        }),
      );
      return {
        valid: data.is_valid && (data.app_id === undefined || data.app_id === config.appId),
        dataAccessExpiresAt: data.data_access_expires_at
          ? new Date(data.data_access_expires_at * 1000)
          : null,
      };
    },

    call,
  };
}

const signedPayload = z.object({
  algorithm: z.literal("HMAC-SHA256"),
  user_id: id,
  issued_at: z.int().positive(),
});
const SIGNED_REQUEST_LIFETIME_MS = 24 * 60 * 60 * 1000;

/**
 * Meta's `signed_request` (deauthorize and data deletion callbacks): base64url signature, a dot,
 * base64url JSON, signed with HMAC-SHA256 and the app secret. Null unless it is genuine and at
 * most a day old, so a request someone saw can't be replayed later.
 */
export function verifyMetaSignedRequest(
  signedRequest: string,
  appSecret: string,
  now: number = Date.now(),
): { userId: string } | null {
  const [signature, payload, extra] = signedRequest.split(".");
  if (!signature || !payload || extra !== undefined || signedRequest.length > 4096) return null;
  const expected = createHmac("sha256", appSecret).update(payload).digest();
  const given = Buffer.from(signature, "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const parsed = signedPayload.safeParse(
      JSON.parse(Buffer.from(payload, "base64url").toString("utf8")),
    );
    if (!parsed.success) return null;
    const age = now - parsed.data.issued_at * 1000;
    return age < SIGNED_REQUEST_LIFETIME_MS && age > -5 * 60 * 1000
      ? { userId: parsed.data.user_id }
      : null;
  } catch {
    return null;
  }
}
