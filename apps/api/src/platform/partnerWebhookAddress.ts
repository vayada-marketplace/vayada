import { deriveWebhookSigningSecret } from "../domains/partnerWebhooks.js";

import {
  PartnerAppRegistrationRefusal,
  PartnerRegistrationIncomplete,
  checkRedirectUri,
  type PartnerSecretStore,
} from "./partnerAppRegistration.js";
import { PARTNER_SECRET_NAME } from "./partnerSecretToKeychain.js";

/**
 * VAY-2441: set or clear the webhook address of a partner app that is already registered (the test
 * app was registered without one). Setting it gives the app a new webhook signing secret version, so
 * the secret handed over now is the only valid one; it goes into a new Secrets Manager secret with the
 * client id, never to output or logs, and `partner:secret-to-keychain` hands it over as
 * VAYADA_WEBHOOK_SECRET. Clearing it stops the sweep and delivery for that app (nothing more is sent).
 */
export type PartnerWebhookChange = {
  clientId: string;
  /** Null clears the address. */
  webhookUrl: string | null;
  secretName: string | null;
  apply: boolean;
};

const CLIENT_ID = /^partner_[0-9a-f]{24}$/;

export function parsePartnerWebhookArgs(argv: readonly string[]): PartnerWebhookChange {
  const values = new Map<string, string>();
  let apply = false;
  let clear = false;
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index]!;
    if (flag === "--apply" || flag === "--clear") {
      if (flag === "--apply") apply = true;
      else clear = true;
      continue;
    }
    const value = argv[index + 1];
    if (!flag.startsWith("--") || value === undefined || value.startsWith("--"))
      throw new PartnerAppRegistrationRefusal(`Expected a value after ${flag}`);
    if (!["--client-id", "--webhook-url", "--secret-name"].includes(flag))
      throw new PartnerAppRegistrationRefusal(`Unknown option ${flag}`);
    if (values.has(flag)) throw new PartnerAppRegistrationRefusal(`${flag} given twice`);
    values.set(flag, value);
    index += 1;
  }
  const clientId = values.get("--client-id");
  if (!clientId || !CLIENT_ID.test(clientId))
    throw new PartnerAppRegistrationRefusal("--client-id must be a partner app's client id");
  const webhookUrl = values.get("--webhook-url") ?? null;
  if (clear === (webhookUrl !== null))
    throw new PartnerAppRegistrationRefusal("Give either --webhook-url or --clear");
  if (webhookUrl !== null && !(checkRedirectUri(webhookUrl) && webhookUrl.startsWith("https:")))
    throw new PartnerAppRegistrationRefusal("--webhook-url must be an https address");
  const secretName = values.get("--secret-name") ?? null;
  if (secretName !== null && !PARTNER_SECRET_NAME.test(secretName))
    throw new PartnerAppRegistrationRefusal("--secret-name must look like partner-apps/prod/<app>");
  if (clear && secretName !== null)
    throw new PartnerAppRegistrationRefusal("--clear hands nothing over: leave out --secret-name");
  if (apply && webhookUrl !== null && secretName === null)
    throw new PartnerAppRegistrationRefusal("--webhook-url with --apply needs --secret-name");
  return { clientId, webhookUrl, secretName, apply };
}

type Queryable = { query<T>(text: string, values?: unknown[]): Promise<{ rows: T[] }> };

const noApp = () =>
  new PartnerAppRegistrationRefusal("No active partner app has that client id; nothing changed");

/**
 * Sets the address, moves the app to a new webhook secret version and puts the new signing secret
 * into the secret store, in one go: the change commits only once the store holds the secret, which
 * never comes back to the caller. Clearing needs no store.
 */
export async function setPartnerWebhook(
  pool: { connect(): Promise<Queryable & { release(): void }> },
  change: Pick<PartnerWebhookChange, "clientId" | "webhookUrl">,
  secretName: string | null,
  storeSecret: PartnerSecretStore,
  signingKey: Buffer | null,
): Promise<{ appId: string; webhookSecretVersion: number }> {
  if (change.webhookUrl !== null && (signingKey === null || secretName === null))
    throw new PartnerAppRegistrationRefusal(
      "--webhook-url needs PARTNER_WEBHOOK_SIGNING_KEY and --secret-name",
    );
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const row = (
      await client.query<{ appId: string; webhookSecretVersion: number }>(
        change.webhookUrl === null
          ? `UPDATE distribution.external_api_clients SET webhook_url = NULL, updated_at = now()
             WHERE public_client_id = $1 AND status = 'active'
             RETURNING id::text AS "appId", webhook_secret_version AS "webhookSecretVersion"`
          : `UPDATE distribution.external_api_clients
             SET webhook_url = $2, webhook_secret_version = webhook_secret_version + 1,
                 updated_at = now()
             WHERE public_client_id = $1 AND status = 'active'
             RETURNING id::text AS "appId", webhook_secret_version AS "webhookSecretVersion"`,
        change.webhookUrl === null ? [change.clientId] : [change.clientId, change.webhookUrl],
      )
    ).rows[0];
    if (!row) throw noApp();
    if (change.webhookUrl !== null) {
      const webhookSigningSecret = deriveWebhookSigningSecret(
        signingKey!,
        change.clientId,
        row.webhookSecretVersion,
      );
      try {
        await storeSecret(
          secretName!,
          JSON.stringify({ clientId: change.clientId, webhookSigningSecret }),
        );
      } catch (error) {
        if (error instanceof PartnerAppRegistrationRefusal) throw error;
        throw new PartnerRegistrationIncomplete(secretName!, change.clientId, "no", {
          cause: error,
        });
      }
    }
    try {
      await client.query("COMMIT");
    } catch (error) {
      if (change.webhookUrl === null) throw error;
      throw new PartnerRegistrationIncomplete(secretName!, change.clientId, "unknown", {
        cause: error,
      });
    }
    return row;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
