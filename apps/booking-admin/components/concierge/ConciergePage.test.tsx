import React from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ConciergeConnection, ConciergeState } from "@/services/api/conciergeConnectClient";

vi.mock("@/lib/i18n", async () => {
  const en = (await import("../../messages/en.json")).default as Record<string, string>;
  const t = (key: string, params: Record<string, string> = {}) =>
    Object.entries(params).reduce(
      (text, [name, value]) => text.split(`{${name}}`).join(value),
      en[key] ?? key,
    );
  return { useTranslation: () => ({ t, locale: "en" }) };
});
const query = vi.hoisted(() => ({ value: "" }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(query.value) }));
vi.mock("@/components/layout/PageLayout", () => ({
  PageLayout: ({ children }: { children: React.ReactNode }) => <main>{children}</main>,
  PageHeader: ({ title, subtitle }: { title: React.ReactNode; subtitle: string }) => (
    <header>
      <h1>{title}</h1>
      <p>{subtitle}</p>
    </header>
  ),
}));
vi.mock("@/components/ui/ConfirmDialog", () => ({ ConfirmDialog: () => null }));
vi.mock("@/components/concierge/conciergeFeature", () => ({ shareConciergeState: vi.fn() }));
vi.mock("@/services/api/bookingHotelScope", () => ({
  getSelectedBookingHotelId: () => "hotel-1",
}));
const api = vi.hoisted(() => ({
  readConciergeConnection: vi.fn(),
  setConciergeHandoverEmail: vi.fn(),
  setConciergeLive: vi.fn(),
  disconnectConcierge: vi.fn(),
  beginConciergeConnect: vi.fn(),
}));
vi.mock("@/services/api/conciergeConnectClient", () => api);

import ConciergePage from "@/app/(app)/concierge/page";

const DAY = 24 * 60 * 60 * 1000;
const connection: ConciergeConnection = {
  status: "active",
  statusReason: null,
  username: "kalanivillas",
  displayName: "Kalani Villas",
  connectedAt: "2026-11-14T09:00:00.000Z",
  endedAt: null,
  dataAccessExpiresAt: null,
};

async function render(state: ConciergeState): Promise<ReactTestRenderer> {
  api.readConciergeConnection.mockResolvedValue(state);
  let view!: ReactTestRenderer;
  await act(async () => {
    view = create(<ConciergePage />);
  });
  return view;
}

const textOf = (node: ReactTestInstance | string): string =>
  typeof node === "string" ? node : node.children.map(textOf).join("");
const text = (view: ReactTestRenderer) => textOf(view.root);
const button = (view: ReactTestRenderer, label: string) =>
  view.root.findAllByType("button").find((entry) => textOf(entry) === label);
const handoverSwitch = (view: ReactTestRenderer) =>
  view.root.findByProps({ role: "switch", "aria-label": "Email me when a chat is handed over" });

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  query.value = "";
});

describe("Concierge page: why a connect failed", () => {
  it("doesn't ask to try again in a few minutes when Meta refused a permission", async () => {
    vi.stubGlobal("window", {
      history: { replaceState: vi.fn() },
      location: { pathname: "/concierge" },
    });
    const none = { connection: null, live: false, firstReply: null };
    query.value = "connect_error=meta_permission_refused";
    const refused = await render(none);
    expect(text(refused)).toContain("We couldn't finish the connection");
    expect(text(refused)).not.toContain("in a few minutes");
    expect(textOf(refused.root.findByProps({ href: "https://vayada.com/contact" }))).toBe(
      "Contact support",
    );
    expect(button(refused, "Try again")).toBeUndefined();
    refused.unmount();

    query.value = "connect_error=meta_unavailable";
    const down = await render(none);
    expect(text(down)).toContain("Try again in a few minutes.");
    expect(button(down, "Try again")).toBeDefined();
    down.unmount();
  });
});

describe("Concierge page: alerts for hotels (VAY-2552)", () => {
  it("shows the banner and 'Paused · not connected' when Meta ended the connection", async () => {
    const lost = {
      ...connection,
      status: "revoked" as const,
      statusReason: "data_access_expired",
      endedAt: "2026-11-24T10:02:00.000Z",
      // 18:02 in Bali, as the email says.
      timeZone: "Asia/Makassar",
    };
    const view = await render({ connection: lost, live: false, firstReply: null });
    const page = text(view);
    expect(page).toContain("ConciergePaused · not connected");
    expect(page).toContain("Answers booking requests in your Instagram DMs · @kalanivillas");
    expect(page).toContain("Instagram is not connected, so Concierge is paused");
    expect(page).toContain(
      "Since 24 Nov, 18:02 Instagram no longer gives Concierge access to your messages, because Meta asks for a new Facebook login every 90 days. New DMs go unanswered by Concierge until you reconnect.",
    );
    // No email went out about it (yet): the banner doesn't say so.
    expect(page).not.toContain("We also sent you an email.");
    // The banner's button starts the reconnect; the connect card stays below it.
    expect(page).toContain("Connect your Instagram");
    await act(async () => button(view, "Reconnect Instagram")!.props.onClick());
    expect(api.beginConciergeConnect).toHaveBeenCalledWith("hotel-1");
    view.unmount();

    // A password change or removed access: the other cause. The email went out: it says so.
    const tokenLost = await render({
      connection: { ...lost, statusReason: "token_invalid", lostEmailSent: true },
      live: false,
      firstReply: null,
    });
    expect(text(tokenLost)).toContain(
      "(for example after a password change or when access was removed). New DMs go unanswered by Concierge until you reconnect. We also sent you an email.",
    );
    tokenLost.unmount();

    // A reconnect that didn't finish: still paused and not connected, with its own line.
    const failed = await render({
      connection: {
        ...lost,
        status: "disconnected",
        statusReason: "subscribe_failed",
        reconnectFailed: true,
      },
      live: false,
      firstReply: null,
    });
    expect(text(failed)).toContain("ConciergePaused · not connected");
    expect(text(failed)).toContain(
      "Instagram is not connected, so Concierge is paused" +
        "Reconnecting Instagram didn't finish, so Concierge is paused. New DMs go unanswered by Concierge until you reconnect.Reconnect Instagram",
    );
    failed.unmount();

    // The hotel disconnected it itself: no banner, no header line.
    const disconnected = await render({
      connection: { ...lost, status: "disconnected", statusReason: "hotel_disconnected" },
      live: false,
      firstReply: null,
    });
    expect(text(disconnected)).not.toContain("Instagram is not connected");
    expect(text(disconnected)).not.toContain("Paused · not connected");
    disconnected.unmount();
  });

  it("asks to reconnect within 14 days of the end of Meta's data access", async () => {
    const ends = new Date(Date.now() + 10 * DAY).toISOString();
    const soon = await render({
      connection: { ...connection, dataAccessExpiresAt: ends },
      live: true,
      firstReply: null,
    });
    const date = new Date(ends).toLocaleString("en-GB", { day: "numeric", month: "short" });
    expect(text(soon)).toContain(
      `Reconnect by ${date} · Meta asks for a new Facebook login every 90 days.`,
    );
    expect(button(soon, "Reconnect")!.props.className).toContain("bg-primary-600");
    soon.unmount();

    // Past the date, until the token check ends the connection: still asked.
    const past = await render({
      connection: { ...connection, dataAccessExpiresAt: new Date(Date.now() - DAY).toISOString() },
      live: true,
      firstReply: null,
    });
    expect(text(past)).toContain("Reconnect by");
    past.unmount();

    for (const later of [new Date(Date.now() + 20 * DAY).toISOString(), null]) {
      const view = await render({
        connection: { ...connection, dataAccessExpiresAt: later },
        live: true,
        firstReply: null,
      });
      expect(text(view)).not.toContain("Reconnect by");
      expect(button(view, "Reconnect")!.props.className).not.toContain("bg-primary-600");
      view.unmount();
    }
  });

  it("switches 'Email me when a chat is handed over'", async () => {
    const state = { connection, live: true, handoverEmail: true, firstReply: null };
    const view = await render(state);
    expect(text(view)).toContain(
      "Email me when a chat is handed overSent to the address that gets your booking emails.",
    );
    const toggle = handoverSwitch(view);
    expect(toggle.props["aria-checked"]).toBe(true);
    api.setConciergeHandoverEmail.mockResolvedValue({ ...state, handoverEmail: false });
    await act(async () => toggle.props.onClick());
    expect(api.setConciergeHandoverEmail).toHaveBeenCalledWith("hotel-1", false);
    expect(handoverSwitch(view).props["aria-checked"]).toBe(false);
    view.unmount();

    // An API from before the setting: no switch.
    const older = await render({ connection, live: true, firstReply: null });
    expect(text(older)).not.toContain("Email me when a chat is handed over");
    older.unmount();
  });
});
