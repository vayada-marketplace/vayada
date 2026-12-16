#!/usr/bin/env node
import { CreateSecretCommand, SecretsManagerClient } from "@aws-sdk/client-secrets-manager";
import pg from "pg";

import { parseWebhookSigningKey } from "../domains/partnerWebhooks.js";
import {
  PartnerAppRegistrationRefusal,
  PartnerRegistrationIncomplete,
} from "../platform/partnerAppRegistration.js";
import { parsePartnerWebhookArgs, setPartnerWebhook } from "../platform/partnerWebhookAddress.js";

// VAY-2441: set or clear the webhook address of a registered partner app. Like the registration it
// runs as the one-off task vayada-next-api-partner-app-registration (only ECS reaches the database;
// the task has the database login, PARTNER_WEBHOOK_SIGNING_KEY and CreateSecret on partner-apps/prod/*):
//   node apps/api/dist/cli/setPartnerWebhook.js --client-id partner_… \
//     --webhook-url https://…/webhooks/vayada --secret-name partner-apps/prod/<app>-webhook --apply
//   node apps/api/dist/cli/setPartnerWebhook.js --client-id partner_… --clear --apply
// Without --apply it only prints what it would change. Setting an address moves the app to a new
// webhook secret version and puts the new signing secret, with the client id, into a new Secrets
// Manager secret; it prints only the client id and version. Hand it over on the Mac with
// `partner:secret-to-keychain` (VAYADA_WEBHOOK_SECRET). Clearing stops all sending to the app.
// Exit codes: 0 done, 64 refused, 1 failed.

const print = (line: Record<string, unknown>, stream: NodeJS.WriteStream = process.stdout) =>
  stream.write(`${JSON.stringify(line)}\n`);

async function main(): Promise<number> {
  const { apply, secretName, ...change } = parsePartnerWebhookArgs(process.argv.slice(2));
  if (!apply) {
    print({ dryRun: true, wouldSet: change, secretName });
    return 0;
  }
  const signingKey = parseWebhookSigningKey(process.env["PARTNER_WEBHOOK_SIGNING_KEY"]);
  if (change.webhookUrl !== null && signingKey === null)
    throw new PartnerAppRegistrationRefusal("--webhook-url needs PARTNER_WEBHOOK_SIGNING_KEY");
  const databaseUrl = process.env["TARGET_DATABASE_URL"];
  if (!databaseUrl) throw new PartnerAppRegistrationRefusal("TARGET_DATABASE_URL is not set");
  const secrets = new SecretsManagerClient({});
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 1 });
  try {
    const { appId, webhookSecretVersion } = await setPartnerWebhook(
      pool,
      change,
      secretName,
      async (Name, SecretString) => {
        try {
          await secrets.send(
            new CreateSecretCommand({
              Name,
              SecretString,
              Description: "Vayada partner app webhook secret, until partner:secret-to-keychain",
            }),
          );
        } catch (error) {
          if (error instanceof Error && error.name === "ResourceExistsException")
            throw new PartnerAppRegistrationRefusal(
              `${Name} already exists, from an earlier run: use a new name`,
            );
          throw error;
        }
      },
      signingKey,
    );
    print({
      webhookSet: change.webhookUrl !== null,
      cleared: change.webhookUrl === null,
      appId,
      clientId: change.clientId,
      webhookUrl: change.webhookUrl,
      webhookSecretVersion,
      secretName,
    });
    return 0;
  } finally {
    await pool.end();
    secrets.destroy();
  }
}

main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    if (error instanceof PartnerAppRegistrationRefusal) {
      print({ refused: error.message }, process.stderr);
      process.exit(64);
    }
    if (error instanceof PartnerRegistrationIncomplete) {
      const { message, secretName, clientId, appSaved } = error;
      print({ failed: message, secretName, clientId, changeSaved: appSaved }, process.stderr);
      process.exit(1);
    }
    // Only the error's name: an AWS or database message could quote what was sent.
    print({ failed: error instanceof Error ? error.name : "unknown" }, process.stderr);
    process.exit(1);
  },
);
