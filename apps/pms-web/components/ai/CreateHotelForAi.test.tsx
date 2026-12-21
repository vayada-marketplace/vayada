import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ApiErrorResponse } from "@/services/api/client";

const api = vi.hoisted(() => ({
  status: vi.fn(),
  create: vi.fn(),
  complete: vi.fn(),
  post: vi.fn(),
  put: vi.fn(),
  currency: vi.fn(),
}));
vi.mock("@/services/settings/pricingCurrency", () => ({ saveNewHotelCurrency: api.currency }));
vi.mock("@/services/api/sharedHotelSetupClient", () => ({
  sharedHotelSetupApi: { getStatus: api.status },
  sharedSetupClient: { post: api.post, put: api.put },
}));
vi.mock("@/services/auth/sessionStore", () => ({
  getAuthSessionUser: () => ({ email: "owner@example.com" }),
}));
vi.mock("./aiConnectHotel", async (original) => ({
  ...(await original<typeof import("./aiConnectHotel")>()),
  createHotelForAi: api.create,
  isAiConnectHotelDraftComplete: api.complete,
}));

import { HotelCurrencyNotSaved } from "./aiConnectHotel";
import CreateHotelForAi from "./CreateHotelForAi";

const statusWith = (ids: string[]) => ({
  propertySelection: { availableProperties: ids.map((propertyId) => ({ propertyId })) },
});

beforeEach(() => {
  vi.clearAllMocks();
  api.complete.mockReturnValue(true);
  api.status.mockResolvedValue(statusWith([]));
  api.put.mockResolvedValue({});
  api.currency.mockResolvedValue(undefined);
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
  // That hotel's first run may not have run: it runs now.
  expect(api.post).toHaveBeenCalledWith("/api/hotel-setup/properties/property-9/first-run", {
    guestPayment: "pay_at_property",
  });
  // The tick on this form is saved for that hotel too (VAY-2723).
  expect(api.put).toHaveBeenCalledWith(
    "/api/hotel-setup/properties/property-9/own-listing-confirmation",
    {},
  );
  expect(onCreated).toHaveBeenCalledWith("property-9", true);
  view.unmount();
});

it("says the hotel isn't fully set up when its own-listing tick wasn't saved (VAY-2723)", async () => {
  api.status.mockResolvedValue(statusWith(["property-9"]));
  api.put.mockRejectedValueOnce(new ApiErrorResponse(500, { code: "internal" }));
  const { view, onCreated } = await render();
  await tick(view);
  await submit(view);
  expect(api.post).toHaveBeenCalled();
  expect(onCreated).toHaveBeenCalledWith("property-9", false);
  view.unmount();

  // A live hotel's refused first run counts as done, but not a tick that didn't save.
  api.put.mockRejectedValueOnce(new ApiErrorResponse(500, { code: "internal" }));
  api.post.mockRejectedValueOnce(new ApiErrorResponse(409, { code: "hotel_already_live" }));
  const live = await render();
  await tick(live.view);
  await submit(live.view);
  expect(live.onCreated).toHaveBeenCalledWith("property-9", false);
  live.view.unmount();
});

it("treats a live hotel's refused first run as done, any other refusal as missed", async () => {
  api.status.mockResolvedValue(statusWith(["property-9"]));
  api.post.mockRejectedValueOnce(new ApiErrorResponse(409, { code: "hotel_already_live" }));
  const first = await render();
  await tick(first.view);
  await submit(first.view);
  expect(first.onCreated).toHaveBeenCalledWith("property-9", true);
  first.view.unmount();

  api.post.mockRejectedValueOnce(new ApiErrorResponse(409, { code: "first_run_failed" }));
  const second = await render();
  await tick(second.view);
  await submit(second.view);
  expect(second.onCreated).toHaveBeenCalledWith("property-9", false);
  second.view.unmount();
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

const selects = (view: ReactTestRenderer) => view.root.findAll((node) => node.type === "select");
const choose = async (view: ReactTestRenderer, index: number, value: string) =>
  act(async () => selects(view)[index]!.props.onChange({ target: { value } }));
const shown = (view: ReactTestRenderer) => JSON.stringify(view.toJSON());

it("shows the country's currency, and keeps the one the person picked (VAY-2737)", async () => {
  const { view } = await render();
  expect(shown(view)).not.toContain("Currency");
  await choose(view, 1, "EC");
  expect(selects(view)[2]!.props.value).toBe("USD");
  expect(selects(view)[2]!.findAllByType("option")).toHaveLength(29);
  expect(shown(view)).toContain("USD ($) · US Dollar");
  expect(shown(view)).toContain("From Ecuador. Your AI app sets prices in this currency.");
  await choose(view, 1, "ID");
  expect(selects(view)[2]!.props.value).toBe("IDR");
  await choose(view, 2, "USD");
  expect(shown(view)).toContain("Chosen by you.");
  await choose(view, 1, "DE");
  expect(selects(view)[2]!.props.value).toBe("USD");
  view.unmount();
});

it("stays open when the currency didn't save, and saves it on Try again (VAY-2737)", async () => {
  api.create.mockRejectedValue(new HotelCurrencyNotSaved("property-1"));
  const { view, onCreated } = await render();
  await choose(view, 1, "EC");
  await tick(view);
  await submit(view);
  expect(onCreated).not.toHaveBeenCalled();
  expect(shown(view)).toContain("Your hotel is saved, but its currency isn't. Please try again.");
  expect(shown(view)).toContain("Try again");
  // Only the currency can still change: Try again saves nothing else.
  const locks = view.root.findAllByType("fieldset").map((node) => node.props.disabled);
  expect(locks).toEqual([true, true]);
  expect(selects(view)[2]!.props.disabled).toBe(false);

  api.currency.mockRejectedValueOnce(new ApiErrorResponse(503, { code: "unavailable" }));
  await submit(view);
  expect(onCreated).not.toHaveBeenCalled();

  await submit(view);
  // The hotel this form made: not "only if it has none".
  expect(api.currency).toHaveBeenLastCalledWith("property-1", "USD", expect.any(String), false);
  expect(api.create).toHaveBeenCalledOnce();
  expect(api.post).toHaveBeenCalledOnce();
  expect(onCreated).toHaveBeenCalledWith("property-1", true);
  view.unmount();
});

it("leaves another tab's hotel its currency, and lets someone without the right connect", async () => {
  api.status.mockResolvedValue(statusWith(["property-9"]));
  api.currency.mockRejectedValueOnce(new ApiErrorResponse(403, { code: "forbidden" }));
  const { view, onCreated } = await render();
  await choose(view, 1, "EC");
  await tick(view);
  await submit(view);
  expect(api.currency).toHaveBeenCalledWith("property-9", "USD", expect.any(String), true);
  expect(onCreated).toHaveBeenCalledWith("property-9", true);
  view.unmount();

  // An outage or a rate limit isn't a refusal: that hotel may have no currency yet.
  for (const status of [503, 429]) {
    api.currency.mockRejectedValueOnce(new ApiErrorResponse(status, { code: "later" }));
    const down = await render();
    await tick(down.view);
    await submit(down.view);
    expect(down.onCreated).not.toHaveBeenCalled();
    down.view.unmount();
  }
});

it("knows its own hotel after the create's answer was lost (VAY-2737)", async () => {
  api.create.mockRejectedValue(new TypeError("fetch failed"));
  const named = (displayName: string) => ({
    propertySelection: { availableProperties: [{ propertyId: "property-1", displayName }] },
  });
  for (const [name, onlyIfUnset] of [
    ["Casa", false],
    ["Another tab's", true],
  ] as const) {
    api.status.mockResolvedValueOnce(statusWith([])).mockResolvedValueOnce(named(name));
    const { view, onCreated } = await render();
    await act(async () =>
      view.root
        .findAll((node) => node.type === "input" && node.props.maxLength === 200)[0]!
        .props.onChange({ target: { value: " Casa " } }),
    );
    await choose(view, 1, "EC");
    await tick(view);
    await submit(view);
    expect(api.currency).toHaveBeenLastCalledWith(
      "property-1",
      "USD",
      expect.any(String),
      onlyIfUnset,
    );
    expect(onCreated).toHaveBeenCalledWith("property-1", true);
    view.unmount();
  }
});

it("knows its own hotel on the next Continue, when even that couldn't be read (VAY-2741)", async () => {
  api.create.mockRejectedValue(new TypeError("fetch failed"));
  for (const [name, onlyIfUnset] of [
    ["Casa", false],
    ["Another tab's", true],
  ] as const) {
    api.status
      .mockResolvedValueOnce(statusWith([]))
      .mockRejectedValueOnce(new TypeError("fetch failed"))
      .mockResolvedValueOnce({
        propertySelection: {
          availableProperties: [{ propertyId: "property-1", displayName: name }],
        },
      });
    const { view, onCreated } = await render();
    await act(async () =>
      view.root
        .findAll((node) => node.type === "input" && node.props.maxLength === 200)[0]!
        .props.onChange({ target: { value: " Casa " } }),
    );
    await choose(view, 1, "EC");
    await tick(view);
    await submit(view);
    expect(onCreated).not.toHaveBeenCalled();
    await submit(view);
    expect(api.currency).toHaveBeenLastCalledWith(
      "property-1",
      "USD",
      expect.any(String),
      onlyIfUnset,
    );
    expect(onCreated).toHaveBeenCalledWith("property-1", true);
    view.unmount();
  }
});

it("connects to the owner's hotel after this person was refused to add it (VAY-2741)", async () => {
  api.create.mockRejectedValue(new ApiErrorResponse(403, { code: "forbidden" }));
  const { view, onCreated } = await render();
  await act(async () =>
    view.root
      .findAll((node) => node.type === "input" && node.props.maxLength === 200)[0]!
      .props.onChange({ target: { value: "Casa" } }),
  );
  await choose(view, 1, "EC");
  await tick(view);
  await submit(view);
  expect(onCreated).not.toHaveBeenCalled();

  // The owner adds it, with the same name: its currency isn't this person's to set.
  api.status.mockResolvedValue({
    propertySelection: { availableProperties: [{ propertyId: "property-9", displayName: "Casa" }] },
  });
  api.currency.mockRejectedValueOnce(new ApiErrorResponse(403, { code: "forbidden" }));
  await submit(view);
  expect(api.currency).toHaveBeenLastCalledWith("property-9", "USD", expect.any(String), true);
  expect(onCreated).toHaveBeenCalledWith("property-9", expect.any(Boolean));
  view.unmount();
});
