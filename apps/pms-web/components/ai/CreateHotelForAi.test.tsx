import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ApiErrorResponse } from "@/services/api/client";

const api = vi.hoisted(() => ({ status: vi.fn(), create: vi.fn(), complete: vi.fn() }));
vi.mock("@/services/api/sharedHotelSetupClient", () => ({
  sharedHotelSetupApi: { getStatus: api.status },
  sharedSetupClient: { post: vi.fn() },
}));
vi.mock("@/services/auth/sessionStore", () => ({
  getAuthSessionUser: () => ({ email: "owner@example.com" }),
}));
vi.mock("./aiConnectHotel", async (original) => ({
  ...(await original<typeof import("./aiConnectHotel")>()),
  createHotelForAi: api.create,
  isAiConnectHotelDraftComplete: api.complete,
}));

import CreateHotelForAi from "./CreateHotelForAi";

const statusWith = (ids: string[]) => ({
  propertySelection: { availableProperties: ids.map((propertyId) => ({ propertyId })) },
});

beforeEach(() => {
  vi.clearAllMocks();
  api.complete.mockReturnValue(true);
  api.status.mockResolvedValue(statusWith([]));
});
afterEach(() => vi.unstubAllGlobals());

async function render(onCreated = vi.fn()) {
  let view!: ReactTestRenderer;
  await act(async () => {
    view = create(
      <CreateHotelForAi
        organization={{ selectedTracks: [], trackRevision: 0 }}
        onCreated={onCreated}
      />,
    );
  });
  return { view, onCreated };
}

const submitButton = (view: ReactTestRenderer) =>
  view.root.findAll((node) => node.type === "button" && node.props.type === "submit")[0]!;
const tick = async (view: ReactTestRenderer) =>
  act(async () => {
    view.root
      .findAll((node) => node.type === "input" && node.props.type === "checkbox")[0]!
      .props.onChange({ target: { checked: true } });
  });
const submit = async (view: ReactTestRenderer) =>
  act(async () => {
    await view.root.findByType("form").props.onSubmit({ preventDefault() {} });
  });

it("keeps Continue off until the own-listing tick is set (VAY-2723)", async () => {
  const { view } = await render();
  expect(submitButton(view).props.disabled).toBe(true);
  await tick(view);
  expect(submitButton(view).props.disabled).toBe(false);
  view.unmount();
});

it("uses a hotel another tab added meanwhile instead of making a second one", async () => {
  api.status.mockResolvedValue(statusWith(["property-9"]));
  const { view, onCreated } = await render();
  await tick(view);
  await submit(view);
  expect(api.create).not.toHaveBeenCalled();
  expect(onCreated).toHaveBeenCalledWith("property-9", true);
  view.unmount();
});

it("passes on whether the first run finished", async () => {
  api.create.mockResolvedValue({ propertyId: "property-1", firstRunDone: false });
  const { view, onCreated } = await render();
  await tick(view);
  await submit(view);
  expect(onCreated).toHaveBeenCalledWith("property-1", false);
  view.unmount();
});

it("tells a non-owner that only the owner can add the hotel", async () => {
  api.create.mockRejectedValue(new ApiErrorResponse(403, { code: "forbidden" }));
  const { view, onCreated } = await render();
  await tick(view);
  await submit(view);
  expect(onCreated).not.toHaveBeenCalled();
  expect(JSON.stringify(view.toJSON())).toContain("Only the account owner can add the hotel");
  view.unmount();
});
