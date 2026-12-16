import { describe, expect, it } from "vitest";

import { PartnerAppRegistrationRefusal } from "./partnerAppRegistration.js";
import { parsePartnerWebhookArgs } from "./partnerWebhookAddress.js";

const CLIENT = "partner_e8106bbff43db46bf59a8f04";

describe("parsePartnerWebhookArgs (VAY-2441)", () => {
  it("reads a new address or a clear", () => {
    expect(
      parsePartnerWebhookArgs([
        "--client-id",
        CLIENT,
        "--webhook-url",
        "https://abc.trycloudflare.com/webhooks/vayada",
        "--secret-name",
        "partner-apps/prod/creator-links-test-webhook",
        "--apply",
      ]),
    ).toEqual({
      clientId: CLIENT,
      webhookUrl: "https://abc.trycloudflare.com/webhooks/vayada",
      secretName: "partner-apps/prod/creator-links-test-webhook",
      apply: true,
    });
    expect(parsePartnerWebhookArgs(["--client-id", CLIENT, "--clear"])).toEqual({
      clientId: CLIENT,
      webhookUrl: null,
      secretName: null,
      apply: false,
    });
  });

  it.each([
    [[], "--client-id"],
    [["--client-id", "abc", "--clear"], "--client-id"],
    [["--client-id", CLIENT], "either --webhook-url or --clear"],
    [["--client-id", CLIENT, "--clear", "--webhook-url", "https://a.example/h"], "either"],
    [["--client-id", CLIENT, "--webhook-url", "http://a.example/h"], "https"],
    [["--client-id", CLIENT, "--webhook-url", "https://a.example/h", "--apply"], "--secret-name"],
    [["--client-id", CLIENT, "--clear", "--secret-name", "partner-apps/prod/x"], "hands nothing"],
    [["--client-id", CLIENT, "--clear", "--secret-name", "prod/stripe"], "partner-apps/prod"],
    [["--client-id", CLIENT, "--clear", "--name", "x"], "Unknown option --name"],
    [["--client-id", CLIENT, "--client-id", CLIENT, "--clear"], "given twice"],
  ])("refuses %j", (argv, message) => {
    expect(() => parsePartnerWebhookArgs(argv)).toThrow(PartnerAppRegistrationRefusal);
    expect(() => parsePartnerWebhookArgs(argv)).toThrow(message);
  });
});
