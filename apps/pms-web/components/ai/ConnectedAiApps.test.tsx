import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ApiErrorResponse } from "@/services/api/client";
import type { AiAppConnection, AiAppsOverview } from "@/services/api/aiAppsClient";

const api = vi.hoisted(() => ({
  get: vi.fn(),
  removeOne: vi.fn(),
  removeAll: vi.fn(),
  setEnabled: vi.fn(),
}));
vi.mock("@/services/api/aiAppsClient", () => ({
  getAiApps: api.get,
  removeAiApp: api.removeOne,
  removeAllAiApps: api.removeAll,
  setAiAppsEnabled: api.setEnabled,
}));
vi.mock("@/components/Modal", () => ({
  default: ({ children, footer }: { children: React.ReactNode; footer: React.ReactNode }) => (
    <div data-modal>
      {children}
      {footer}
    </div>
  ),
}));
vi.mock("@vayada/settings-ui", () => ({ SettingsBreadcrumb: () => null }));

import ConnectedAiApps from "./ConnectedAiApps";

const connection = (patch: Partial<AiAppConnection>): AiAppConnection => ({
  id: "c1",
  userId: "u1",
  clientId: "https://claude.ai/oauth/mcp-oauth-client-metadata",
  appName: "Claude",
  createdAt: "2026-12-14T09:00:00Z",
  lastUsedAt: new Date().toISOString(),
  personName: "Anna Weber",
  personEmail: "anna@example.test",
  roleName: null,
  roleKey: "hotel_owner",
  mine: true,
  ...patch,
});

const ownerView: AiAppsOverview = {
  connections: [
    connection({}),
    connection({
      id: "c2",
      userId: "u2",
      appName: "ChatGPT",
      personName: "Lukas Brandt",
      roleKey: "front_desk",
      mine: false,
    }),
  ],
  owner: true,
  connectionsEnabled: true,
  accountName: "Hotel Alpenrose",
  switchedOff: null,
  available: true,
  mcpAddress: "https://mcp.vayada.test/mcp",
};

beforeEach(() => {
  vi.clearAllMocks();
  api.get.mockResolvedValue(ownerView);
  api.removeOne.mockResolvedValue({ revoked: 1 });
  api.removeAll.mockResolvedValue({ revoked: 2 });
  api.setEnabled.mockResolvedValue({ connectionsEnabled: false });
});
afterEach(() => vi.useRealTimers());

async function render(): Promise<ReactTestRenderer> {
  let view!: ReactTestRenderer;
  await act(async () => {
    view = create(<ConnectedAiApps />);
  });
  return view;
}
const text = (view: ReactTestRenderer) => JSON.stringify(view.toJSON());
const click = async (view: ReactTestRenderer, label: string, index = 0) => {
  const buttons = view.root
    .findAllByType("button")
    .filter((node) => node.props["aria-label"] === label || node.children.includes(label));
  await act(async () => {
    buttons[index]!.props.onClick();
  });
};

it("shows the owner everyone's AI apps, who connected them, and the switch", async () => {
  const view = await render();
  const page = text(view);
  expect(page).toContain("2 apps from 2 people");
  expect(page).toContain("AI apps for Hotel Alpenrose");
  expect(page).toContain("Lukas Brandt");
  expect(page).toContain("Front desk");
  expect(page).toContain("Account admin");
  expect(page).toContain("https://mcp.vayada.test/mcp");
  expect(view.root.findByProps({ role: "switch" }).props["aria-checked"]).toBe(true);
  view.unmount();
});

it("removes one AI app only after the confirm dialog, naming whose login it used", async () => {
  const view = await render();
  // Other people's rows name whose app it is.
  await click(view, "Remove Lukas Brandt's ChatGPT");
  expect(api.removeOne).not.toHaveBeenCalled();
  expect(text(view)).toContain("ChatGPT stops reading vayada with Lukas Brandt's login");
  const confirm = view.root
    .findByProps({ "data-modal": true })
    .findAllByType("button")
    .find((node) => node.children.includes("Remove ChatGPT"))!;
  await act(async () => {
    confirm.props.onClick();
  });
  expect(api.removeOne).toHaveBeenCalledWith("c2");
  expect(api.get).toHaveBeenCalledTimes(2);
  view.unmount();
});

it("asks before switching AI apps off, and the owner's Remove all covers the account", async () => {
  const view = await render();
  await act(async () => {
    view.root.findByProps({ role: "switch" }).props.onClick();
  });
  expect(text(view)).toContain("Switch AI apps off for Hotel Alpenrose?");
  await click(view, "Switch off");
  expect(api.setEnabled).toHaveBeenCalledWith(false);

  await click(view, "Remove all");
  await click(view, "Remove all 2");
  expect(api.removeAll).toHaveBeenCalledWith("account");
  view.unmount();
});

it("shows staff only their own apps, no switch, and removes all of theirs", async () => {
  api.get.mockResolvedValue({
    ...ownerView,
    owner: false,
    connections: [
      connection({ roleKey: "front_desk" }),
      connection({ id: "c3", appName: "Codex", roleKey: "front_desk" }),
    ],
  });
  const view = await render();
  expect(text(view)).toContain("Your AI apps");
  expect(view.root.findAllByProps({ role: "switch" })).toHaveLength(0);
  await click(view, "Remove all mine");
  await click(view, "Remove all mine", 1);
  expect(api.removeAll).toHaveBeenCalledWith("mine");
  view.unmount();
});

it("says who switched AI apps off, and shows how to connect when there are none", async () => {
  api.get.mockResolvedValue({
    ...ownerView,
    connections: [],
    connectionsEnabled: false,
    switchedOff: { at: "2026-12-16T08:00:00Z", byMe: true, byName: "Anna Weber" },
  });
  const view = await render();
  const page = text(view);
  expect(page).toContain("Switched off by you on");
  expect(page).toContain("No AI apps connected yet");
  await act(async () => {
    view.root.findByProps({ role: "switch" }).props.onClick();
  });
  // Switching on needs no dialog.
  expect(api.setEnabled).toHaveBeenCalledWith(true);
  view.unmount();
});

it("labels times as on the boards, also across a month boundary", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 1, 10, 0));
  api.get.mockResolvedValue({
    ...ownerView,
    connections: [
      connection({
        createdAt: new Date(2026, 11, 14, 9, 0).toISOString(),
        lastUsedAt: new Date(2026, 10, 30, 18, 40).toISOString(),
      }),
      connection({
        id: "c2",
        appName: "ChatGPT",
        mine: false,
        createdAt: new Date(2025, 4, 3, 9, 0).toISOString(),
        lastUsedAt: new Date(2026, 11, 1, 8, 30).toISOString(),
      }),
    ],
  });
  const view = await render();
  const page = text(view);
  expect(page).toContain("Yesterday, 18:40");
  expect(page).toContain("14 Dec");
  expect(page).toContain("3 May 2025");
  expect(page).toContain("1 hour ago");
  // Inside the phone row's sentence.
  expect(page).toContain("used yesterday, 18:40");
  view.unmount();
});

it("says why a change was refused, and shows the list as it is when the app was already gone", async () => {
  const view = await render();
  api.removeOne.mockRejectedValueOnce(new ApiErrorResponse(403, { code: "forbidden" }));
  await click(view, "Remove Lukas Brandt's ChatGPT");
  const confirm = () =>
    view.root
      .findByProps({ "data-modal": true })
      .findAllByType("button")
      .find((node) => node.children.includes("Remove ChatGPT"))!;
  await act(async () => {
    confirm().props.onClick();
  });
  expect(text(view)).toContain("Staff signed in as someone else can only look.");

  api.removeOne.mockRejectedValueOnce(new ApiErrorResponse(404, { code: "not_found" }));
  await act(async () => {
    confirm().props.onClick();
  });
  expect(view.root.findAllByProps({ "data-modal": true })).toHaveLength(0);
  expect(text(view)).toContain("That AI app was already removed.");
  expect(api.get).toHaveBeenCalledTimes(2);
  view.unmount();
});
