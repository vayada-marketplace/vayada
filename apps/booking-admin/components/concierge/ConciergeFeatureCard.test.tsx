import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { LanguageProvider } from "@/lib/i18n";
import type { ConciergeState } from "@/services/api/conciergeConnectClient";
import { ConciergeFeatureCard, ConciergeWhatsAppCard } from "./ConciergeFeatureCard";
import { conciergeFeature, type ConciergeFeature } from "./conciergeFeature";

const connection = {
  status: "active",
  statusReason: null,
  username: "villa_test",
  displayName: "Villa Test",
  connectedAt: "2026-11-20T09:00:00.000Z",
  endedAt: null,
} as const;

function state(overrides: Partial<ConciergeState>): ConciergeState {
  return { connection: null, live: false, firstReply: null, ...overrides };
}

function render(feature: ConciergeFeature) {
  return renderToStaticMarkup(
    <LanguageProvider>
      <ConciergeFeatureCard feature={feature} />
    </LanguageProvider>,
  );
}

describe("conciergeFeature", () => {
  it("is set up when Instagram was never connected, or the hotel disconnected it", () => {
    expect(conciergeFeature(state({}))).toEqual({ kind: "setup" });
    const disconnected = {
      ...connection,
      status: "disconnected" as const,
      endedAt: "2026-11-24T12:00:00.000Z",
    };
    expect(conciergeFeature(state({ connection: disconnected }))).toEqual({ kind: "setup" });
  });

  it("is off or live by the switch while the connection is active", () => {
    expect(conciergeFeature(state({ connection }))).toEqual({
      kind: "off",
      username: "villa_test",
    });
    expect(conciergeFeature(state({ connection, live: true }))).toEqual({
      kind: "live",
      username: "villa_test",
    });
  });

  it("needs attention once Meta ended the connection, even with the switch on", () => {
    const revoked = {
      ...connection,
      status: "revoked" as const,
      endedAt: "2026-11-24T12:00:00.000Z",
    };
    expect(conciergeFeature(state({ connection: revoked, live: true }))).toEqual({
      kind: "attention",
      since: "2026-11-24T12:00:00.000Z",
    });
    // A reconnect that didn't finish (VAY-2552): still paused.
    const failed = {
      ...revoked,
      status: "disconnected" as const,
      statusReason: "subscribe_failed",
      reconnectFailed: true,
    };
    expect(conciergeFeature(state({ connection: failed }))).toEqual({
      kind: "attention",
      since: "2026-11-24T12:00:00.000Z",
    });
  });
});

describe("ConciergeFeatureCard", () => {
  it("explains Concierge and how it works before setup", () => {
    const markup = render({ kind: "setup" });
    expect(markup).toContain(">NEW<");
    expect(markup).toContain("Turns Instagram DMs into direct bookings");
    expect(markup).toContain("replies within seconds with a personal offer");
    expect(markup).toContain('href="/concierge"');
    expect(markup).toContain("Set up Concierge");
    expect(markup).toContain(
      "Connect Instagram, then switch it on · needs an Instagram professional account linked to a Facebook Page",
    );
    expect(markup).toContain("How it works");
    expect(markup).toContain("Guest books directly");
  });

  it("shows the account and opens Concierge while it is off", () => {
    const markup = render({ kind: "off", username: "villa_test" });
    expect(markup).toContain(">Off<");
    expect(markup).toContain("Instagram connected, Concierge switched off");
    expect(markup).toContain("Open Concierge");
    expect(markup).toContain("Connected as @villa_test · switch it on to answer guests");
    expect(markup).not.toContain("How it works");
    expect(markup).not.toContain("replies within seconds");
  });

  it("says where it is live", () => {
    const markup = render({ kind: "live", username: "villa_test" });
    expect(markup).toContain(">Live<");
    expect(markup).toContain("Live on @villa_test");
    expect(markup).toContain("Open Concierge");
    expect(render({ kind: "live", username: null })).toContain("Live on Instagram");
  });

  it("asks to reconnect when the connection ended", () => {
    const markup = render({ kind: "attention", since: "2026-11-24T12:00:00.000Z" });
    expect(markup).toContain(">Needs attention<");
    expect(markup).toContain("Reconnect Instagram");
    expect(markup).toContain("Paused since 24 Nov · Instagram is not connected");
    expect(render({ kind: "attention", since: null })).toContain(
      "Paused · Instagram is not connected",
    );
  });

  it("has nothing to click on the WhatsApp card", () => {
    const markup = renderToStaticMarkup(
      <LanguageProvider>
        <ConciergeWhatsAppCard />
      </LanguageProvider>,
    );
    expect(markup).toContain("Concierge for WhatsApp");
    expect(markup).toContain("In development");
    expect(markup).not.toMatch(/<(a|button)\b/);
  });
});
