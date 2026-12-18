import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ApiErrorResponse } from "@/services/api/client";

const api = vi.hoisted(() => ({
  preview: vi.fn(),
  connect: vi.fn(),
  assign: vi.fn(),
  status: vi.fn(),
}));
vi.mock("@/services/api/sharedHotelSetupClient", () => ({
  sharedHotelSetupApi: { getStatus: api.status },
  sharedSetupClient: { post: vi.fn() },
}));
vi.mock("@/services/api/aiConnectClient", () => ({
  getAiConnectPreview: api.preview,
  connectAiApp: api.connect,
}));
vi.mock("@/services/auth/sessionStore", () => ({
  getAuthSessionUser: () => ({ name: "Test Person" }),
}));

import ConnectAiApp from "./ConnectAiApp";

const preview = {
  accountName: "Test Hotel",
  roleName: null,
  roleKey: "front_desk",
  email: "person@example.test",
  blocked: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("window", { location: { assign: api.assign } });
  api.preview.mockResolvedValue(preview);
  api.status.mockResolvedValue(statusWith(["property-1"]));
});

function statusWith(propertyIds: string[]) {
  return {
    organization: { selectedTracks: [], trackRevision: 0 },
    propertySelection: {
      availableProperties: propertyIds.map((propertyId) => ({ propertyId })),
    },
  };
}
afterEach(() => vi.unstubAllGlobals());

async function render(externalAuthId: string | null): Promise<ReactTestRenderer> {
  let view!: ReactTestRenderer;
  await act(async () => {
    view = create(<ConnectAiApp externalAuthId={externalAuthId} />);
  });
  return view;
}

const text = (view: ReactTestRenderer) => JSON.stringify(view.toJSON());
const button = (view: ReactTestRenderer, label: string) =>
  view.root.findAllByType("button").find((node) => node.children.includes(label));

it("shows the account and login, and on Yes goes where WorkOS says", async () => {
  api.connect.mockResolvedValue({ redirectUri: "https://auth.example.test/next" });
  const view = await render("abc_123");

  expect(text(view)).toContain("Connect to Test Hotel?");
  expect(text(view)).toContain("Test Person · person@example.test");
  await act(async () => {
    button(view, "Yes, connect")!.props.onClick();
  });

  expect(api.connect).toHaveBeenCalledWith("abc_123");
  expect(api.assign).toHaveBeenCalledWith("https://auth.example.test/next");
  expect(text(view)).toContain("Almost done");
  view.unmount();
});

it("shows the block instead of the card when the account can't connect", async () => {
  api.preview.mockResolvedValue({ ...preview, blocked: "switched_off" });
  const view = await render("abc_123");

  expect(text(view)).toContain("AI apps are off for Test Hotel");
  expect(button(view, "Yes, connect")).toBeUndefined();
  view.unmount();
});

it("treats a page without the WorkOS link id as an expired link", async () => {
  const view = await render(null);

  expect(api.preview).not.toHaveBeenCalled();
  expect(text(view)).toContain("This link has expired");
  view.unmount();
});

it("maps a refused Yes to its outcome and never redirects", async () => {
  api.connect.mockRejectedValue(new ApiErrorResponse(422, { code: "link_expired" }));
  const view = await render("abc_123");
  await act(async () => {
    button(view, "Yes, connect")!.props.onClick();
  });

  expect(api.assign).not.toHaveBeenCalled();
  expect(text(view)).toContain("This link has expired");
  view.unmount();
});

it("connects nothing on Cancel", async () => {
  const view = await render("abc_123");
  await act(async () => {
    button(view, "Cancel")!.props.onClick();
  });

  expect(api.connect).not.toHaveBeenCalled();
  expect(text(view)).toContain("Nothing was connected");
  view.unmount();
});

it("asks an account with no hotel to name it first, before the card (VAY-2723)", async () => {
  api.status.mockResolvedValue(statusWith([]));
  const view = await render("abc_123");

  expect(text(view)).toContain("First, your hotel");
  expect(text(view)).toContain("Commission plan, guests pay at the property");
  expect(api.preview).not.toHaveBeenCalled();
  expect(button(view, "Yes, connect")).toBeUndefined();
  view.unmount();
});

it("shows the card when the hotel check fails, leaving the answer to the preview", async () => {
  api.status.mockRejectedValue(new Error("down"));
  const view = await render("abc_123");

  expect(api.preview).toHaveBeenCalled();
  expect(text(view)).toContain("Connect to Test Hotel?");
  view.unmount();
});
