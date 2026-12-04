import pg from "pg";

import { createAwsFinanceFolioKms } from "../domains/financeFolioKms.js";
import type { ConciergeConnectRoutesOptions } from "../routes/concierge.js";
import { createPgConciergeConnections } from "./connections.js";
import { createConnectStateSigner } from "./connectState.js";
import { createMetaGraph } from "./metaGraph.js";
import { createConciergeTokenCodec } from "./tokenCodec.js";

/**
 * Concierge's Meta connection (VAY-2539), off unless CONCIERGE_ENABLED=true. When on, every value
 * must be present and well-formed, or next-api refuses to start.
 */
const KMS_ARN = /^arn:aws:kms:([a-z0-9-]+):(\d{12}):key\/[a-z0-9-]+$/;
const DIGITS = /^[0-9]{1,32}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function loadConciergeConfig(env: NodeJS.ProcessEnv) {
  const enabled = env.CONCIERGE_ENABLED ?? "false";
  if (enabled === "false") return undefined;
  if (enabled !== "true") throw new Error("CONCIERGE_ENABLED must be true or false");
  const appId = env.META_APP_ID ?? "";
  const appSecret = env.META_APP_SECRET ?? "";
  const loginConfigId = env.META_LOGIN_CONFIG_ID ?? "";
  const currentKeyArn = env.CONCIERGE_TOKEN_KMS_KEY_ARN ?? "";
  const allowedKeyArns = (env.CONCIERGE_TOKEN_KMS_ALLOWED_KEY_ARNS ?? currentKeyArn).split(",");
  const region = KMS_ARN.exec(currentKeyArn)?.[1];
  // Only these hotels may connect (TEST ONLY hotels until the pilot, decision 3).
  const propertyIds = (env.CONCIERGE_PROPERTY_IDS ?? "").split(",").filter(Boolean);
  let redirect: URL | null = null;
  try {
    redirect = new URL(env.CONCIERGE_META_REDIRECT_URI ?? "");
  } catch {
    redirect = null;
  }
  if (
    !DIGITS.test(appId) ||
    !/^[a-f0-9]{32}$/.test(appSecret) ||
    !DIGITS.test(loginConfigId) ||
    propertyIds.length === 0 ||
    !propertyIds.every((id) => UUID.test(id)) ||
    !region ||
    !allowedKeyArns.includes(currentKeyArn) ||
    !allowedKeyArns.every((arn) => KMS_ARN.exec(arn)?.[1] === region) ||
    !redirect ||
    redirect.protocol !== "https:" ||
    redirect.username ||
    redirect.password ||
    redirect.search ||
    redirect.hash
  )
    throw new Error("Invalid Concierge Meta configuration");
  return {
    appId,
    appSecret,
    loginConfigId,
    redirectUri: redirect.toString(),
    redirectOrigin: redirect.origin,
    propertyIds,
    kms: { currentKeyArn, allowedKeyArns, region },
  };
}

export function createConciergeRuntime(options: {
  config: NonNullable<ReturnType<typeof loadConciergeConfig>>;
  connectionString: string;
  allowedOrigins: readonly string[];
  resolvePropertyId: ConciergeConnectRoutesOptions["resolvePropertyId"];
  fetcher?: typeof fetch;
}) {
  const { config } = options;
  if (!options.allowedOrigins.includes(config.redirectOrigin))
    throw new Error("Concierge's Meta redirect must be on an allowed authentication origin");
  const kms = createAwsFinanceFolioKms({ region: config.kms.region });
  const tokens = createConciergeTokenCodec({
    kms: { ...kms.write, ...kms.decrypt },
    currentKeyArn: config.kms.currentKeyArn,
    allowedKeyArns: config.kms.allowedKeyArns,
  });
  const pool = new pg.Pool({ connectionString: options.connectionString, max: 4 });
  const connections = createPgConciergeConnections(pool, tokens);
  return {
    routes: {
      graph: createMetaGraph(config, options.fetcher),
      state: createConnectStateSigner(config.appSecret),
      connections,
      tokens,
      resolvePropertyId: options.resolvePropertyId,
      propertyIds: new Set(config.propertyIds),
      allowedOrigins: [config.redirectOrigin],
    } satisfies Omit<ConciergeConnectRoutesOptions, "propertyAccessRepository">,
    deauthorize: { appSecret: config.appSecret, connections },
    tokens,
    pool,
    async close() {
      await pool.end();
      kms.close();
    },
  };
}
