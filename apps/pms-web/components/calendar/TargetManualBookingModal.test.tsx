import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AddOnListPicker } from "@/components/bookings/AddOnListPicker";
// prettier-ignore
import { PmsManualBookingServiceError, type PmsManualBookingPreviewInput, type PmsManualBookingPreviewResult } from "@/services/api/pmsManualBookingClient";
import PhoneNumberInput from "@/components/PhoneNumberInput";
import { calendarService } from "@/services/calendar";
import TargetManualBookingModal from "./TargetManualBookingModal";

// prettier-ignore
const roomTypes = [{ id: "type-1", name: "Double", category: "", totalRooms: 1, baseRate: 100, maxOccupancy: 2, currency: "EUR", seasons: [], ratePlans: [{ id: "plan-1", name: "Flexible", rateType: "flexible" as const, baseRate: 100 }] }, { id: "type-2", name: "Villa", category: "", totalRooms: 1, baseRate: 200, maxOccupancy: 5, currency: "EUR", seasons: [], ratePlans: [{ id: "plan-2", name: "Villa flexible", rateType: "flexible" as const, baseRate: 200 }] }], rooms = [{ id: "room-1", roomTypeId: "type-1", roomTypeName: "Double", roomNumber: "101", floor: "1", status: "available", baseRate: 100, currency: "EUR", maxOccupancy: 2, size: 20 }, { id: "room-2", roomTypeId: "type-2", roomTypeName: "Villa", roomNumber: "V1", floor: "1", status: "available", baseRate: 200, currency: "EUR", maxOccupancy: 5, size: 80 }], preview: PmsManualBookingPreviewResult = { contractVersion: "pms-manual-booking.v1", currency: "EUR", stays: [{ position: 1, roomId: "room-1", ratePlanId: "plan-1", nightly: [{ serviceDate: "2026-09-10", standard: { amountDecimal: "100.00", currency: "EUR" }, applied: { amountDecimal: "100.00", currency: "EUR" } }], standardTotal: { amountDecimal: "100.00", currency: "EUR" }, appliedTotal: { amountDecimal: "100.00", currency: "EUR" } }], addOns: [], grandTotal: { amountDecimal: "100.00", currency: "EUR" } };

// prettier-ignore
function previewFor(input: PmsManualBookingPreviewInput): PmsManualBookingPreviewResult { const stays = input.stays.map((stay) => ({ ...preview.stays[0]!, position: stay.position, roomId: stay.roomId, ratePlanId: stay.ratePlanId })), addOns = input.addOns.map((addon) => ({ ...addon, pricingModel: "per_guest_night" as const, unitPrice: { amountDecimal: "10.00", currency: "EUR" }, total: { amountDecimal: "20.00", currency: "EUR" } })); return { ...preview, stays, addOns, grandTotal: { amountDecimal: String(stays.length * 100 + addOns.length * 20), currency: "EUR" } }; }

// prettier-ignore
function render(canRecordPaidPayment = false) { return renderToStaticMarkup(createElement(TargetManualBookingModal, { roomTypes, rooms, canRecordPaidPayment, onSubmit: vi.fn(), onClose: vi.fn() })); }

/** Opens a country picker, searches and presses Enter, which picks the first match (VAY-2417). */
function pickCountry(view: ReactTestRenderer, label: string, query: string) {
  const trigger = view.root.findByProps({ "aria-label": label, "aria-haspopup": "listbox" });
  act(() => trigger.props.onClick());
  const search = view.root.findByProps({ role: "combobox" });
  act(() => search.props.onChange({ target: { value: query } }));
  act(() =>
    search.props.onKeyDown({ key: "Enter", preventDefault: vi.fn(), stopPropagation: vi.fn() }),
  );
}

const textOf = (node: ReactTestInstance): string =>
  node.children.map((child) => (typeof child === "string" ? child : textOf(child))).join("");

/** Sets a field by its label: a room's Adults or Children with its −/+ buttons (VAY-2417),
 * anything else by typing. */
function setField(view: ReactTestRenderer, label: string, value: string) {
  if (!view.root.findAllByProps({ role: "group", "aria-label": label }).length)
    return act(() =>
      view.root.findByProps({ "aria-label": label }).props.onChange({ target: { value } }),
    );
  for (let step = 0; step < 20; step += 1) {
    const group = view.root.findByProps({ role: "group", "aria-label": label });
    const current = Number(textOf(group.findByProps({ "aria-live": "polite" })));
    if (current === Number(value)) return;
    const [fewer, more] = group.findAllByType("button");
    act(() => (current < Number(value) ? more : fewer)!.props.onClick());
  }
}

/** A room's rate plan cards (VAY-2417): the checked one, and picking one. */
const planOf = (view: ReactTestRenderer, label: string) =>
  view.root
    .findByProps({ "aria-label": label })
    .findAll((node) => node.type === "input" && node.props.checked)[0]?.props.value;
const pickPlan = (view: ReactTestRenderer, label: string, plan: string) =>
  act(() =>
    view.root
      .findByProps({ "aria-label": label })
      .findAll((node) => node.type === "input" && node.props.value === plan)[0]!
      .props.onChange(),
  );

async function settlePreview() {
  await act(async () => {
    vi.advanceTimersByTime(250);
  });
}

describe("target manual booking fields", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(calendarService, "listAvailableAddons").mockResolvedValue([]);
    vi.spyOn(calendarService, "getPropertyCountry").mockResolvedValue("ID");
    vi.spyOn(calendarService, "getManualBookingCapabilities").mockResolvedValue({
      contractVersion: "pms-manual-booking.v1",
      canRecordPaidPayment: false,
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });
  it("offers only canonical direct sources and fixes the booking channel", () => {
    const markup = render();
    expect(markup).toMatch(/role="dialog"[^>]*aria-modal="true"[^>]*aria-label="New booking"/);
    expect(markup).toContain("Channel: Direct");
    // One pill per source, native radios underneath (VAY-2417).
    for (const source of ["call", "email", "whatsapp", "walk_in", "social_media", "other"])
      expect(markup).toMatch(new RegExp(`name="directSource"[^>]*value="${source}"`));
    for (const source of ["Call", "Email", "WhatsApp", "Walk-in", "Social media", "Other"])
      expect(markup).toContain(`>${source}</span>`);
    for (const forbidden of ["Airbnb", "Booking.com", "Expedia", "Booking Engine"])
      expect(markup).not.toContain(forbidden);
  });

  it("asks for the hotel's country only when this member may read its profile (VAY-2661)", async () => {
    const country = vi.mocked(calendarService.getPropertyCountry);
    const open = async (canReadPropertyProfile?: boolean) => {
      let view!: ReactTestRenderer;
      await act(async () => {
        view = create(
          createElement(TargetManualBookingModal, {
            roomTypes,
            rooms,
            onSubmit: vi.fn(),
            onClose: vi.fn(),
            ...(canReadPropertyProfile === undefined ? {} : { canReadPropertyProfile }),
          }),
        );
      });
      return view;
    };
    const without = await open(false);
    expect(country).not.toHaveBeenCalled();
    // No default: the phone's country code is left for the person to pick, as after a failed read.
    expect(without.root.findByType(PhoneNumberInput).props.country).toBe("");
    act(() => without.unmount());

    const withKeys = await open();
    expect(country).toHaveBeenCalledOnce();
    expect(withKeys.root.findByType(PhoneNumberInput).props.country).toBe("ID");
    act(() => withKeys.unmount());
  });

  it("separates notes, validates E.164, and fails Paid closed", () => {
    const markup = render();
    expect(markup).toContain('name="specialRequests"');
    expect(markup).toContain('name="privateNote"');
    expect(markup).toContain('aria-label="Phone country code"');
    expect(markup).toContain('name="phone" type="tel"');
    expect(markup).toMatch(/name="settlement"[^>]*disabled=""[^>]*value="paid"/);
    // prettier-ignore
    expect(markup).toMatch(/aria-describedby="paid-help"[^>]*>[\s\S]*Paid requires Finance write access/);
    expect(render(true)).not.toMatch(/name="settlement"[^>]*disabled=""[^>]*value="paid"/);
  });

  // prettier-ignore
  it("enables Paid from the selected property's protected capability", async () => { const capability = vi.spyOn(calendarService, "getManualBookingCapabilities").mockResolvedValue({ contractVersion: "pms-manual-booking.v1", canRecordPaidPayment: true }); let view!: ReactTestRenderer; await act(async () => { view = create(createElement(TargetManualBookingModal, { roomTypes, rooms, onSubmit: vi.fn(), onClose: vi.fn() })); }); expect(view.root.findByProps({ value: "paid" }).props.disabled).toBe(false); capability.mockRestore(); });

  // prettier-ignore
  it("contains dialog focus and closes on Escape", async () => { const onClose = vi.fn(), first = { focus: vi.fn() }, last = { focus: vi.fn() }, panel = { focus: vi.fn(), querySelectorAll: () => [first, last] }, documentMock = { activeElement: last as unknown }; vi.stubGlobal("document", documentMock); let view!: ReactTestRenderer; await act(async () => { view = create(createElement(TargetManualBookingModal, { roomTypes, rooms, onSubmit: vi.fn(), onClose }), { createNodeMock: (element) => element.props.role === "dialog" ? panel : null }); }); expect(panel.focus).toHaveBeenCalled(); const preventDefault = vi.fn(), dialog = view.root.findByProps({ role: "dialog" }); documentMock.activeElement = panel; act(() => dialog.props.onKeyDown({ key: "Tab", shiftKey: true, preventDefault })); expect(last.focus).toHaveBeenCalled(); documentMock.activeElement = last; act(() => dialog.props.onKeyDown({ key: "Tab", shiftKey: false, preventDefault })); expect(first.focus).toHaveBeenCalled(); act(() => dialog.props.onKeyDown({ key: "Escape" })); expect(onClose).toHaveBeenCalled(); act(() => view.unmount()); expect(last.focus).toHaveBeenCalled(); vi.unstubAllGlobals(); });

  it("explains invalid combined occupancy", async () => {
    vi.spyOn(calendarService, "previewManualBooking").mockResolvedValue(preview);
    let view!: ReactTestRenderer;
    // prettier-ignore
    await act(async () => { view = create(createElement(TargetManualBookingModal, { roomTypes, rooms, initialCheckIn: "2026-09-10", initialCheckOut: "2026-09-11", onSubmit: vi.fn(), onClose: vi.fn() })); });
    // The steppers stop at the room's places; a smaller room then explains the excess.
    setField(view, "Room 1 adults", "5");
    expect(textOf(view.root.findByProps({ id: "stay-guests-1" }))).toBe(
      "The room is full: at most 2 guests",
    );
    const more = view.root.findByProps({ "aria-label": "More adults in room 1" });
    expect(more.props["aria-disabled"]).toBe(true);
    act(() =>
      view.root
        .findByProps({ "aria-label": "Room 1 room" })
        .props.onChange({ target: { value: "room-2" } }),
    );
    setField(view, "Room 1 adults", "3");
    setField(view, "Room 1 children", "1");
    expect(textOf(view.root.findByProps({ id: "stay-guests-1" }))).toBe("4 of 5 guests");
    act(() =>
      view.root
        .findByProps({ "aria-label": "Room 1 room" })
        .props.onChange({ target: { value: "room-1" } }),
    );
    expect(view.root.findByProps({ id: "stay-occupancy-1" }).children.join("")).toContain(
      "at most 2 guests",
    );
    for (const label of ["Room 1 adults", "Room 1 children"])
      expect(
        view.root.findByProps({ role: "group", "aria-label": label }).props["aria-describedby"],
      ).toBe("stay-occupancy-1");
  });

  // prettier-ignore
  it("submits independently priced heterogeneous stays in stable order", async () => { vi.spyOn(calendarService, "listAvailableAddons").mockResolvedValue([{ id: "00000000-0000-4000-8000-000000000001", name: "Breakfast", description: "", price: 10, currency: "EUR", category: "meal", perPerson: true, perNight: true }]); vi.spyOn(calendarService, "previewManualBooking").mockImplementation(async (input) => previewFor(input)); const onSubmit = vi.fn().mockResolvedValue({}); let view!: ReactTestRenderer; await act(async () => { view = create(createElement(TargetManualBookingModal, { roomTypes, rooms, initialCheckIn: "2026-09-10", initialCheckOut: "2026-09-11", onSubmit, onClose: vi.fn() })); }); const button = (label: string) => view.root.findAllByType("button").find((item) => item.children.join("") === label)!, input = (label: string) => view.root.findByProps({ "aria-label": label }); await act(async () => button("+ Add another room").props.onClick()); await act(async () => input("Room 2 check-in").props.onChange({ target: { value: "2026-09-12" } })); await act(async () => input("Room 2 check-out").props.onChange({ target: { value: "2026-09-15" } })); setField(view, "Room 2 adults", "3"); await act(async () => view.root.findAllByType("input").find((item) => item.props.type === "checkbox")!.props.onChange({ target: { checked: true } })); await settlePreview(); await act(async () => { await view.root.findByType("form").props.onSubmit({ preventDefault: vi.fn() }); }); expect(onSubmit.mock.calls[0]![0].stays).toMatchObject([{ position: 1, roomId: "room-1", checkIn: "2026-09-10", adults: 1, ratePlanId: "plan-1" }, { position: 2, roomId: "room-2", checkIn: "2026-09-12", checkOut: "2026-09-15", adults: 3, ratePlanId: "plan-2", pricing: { kind: "rate_plan", manualOverride: null } }]); expect(view.root.findAllByProps({ "aria-label": "Room 2 nightly rate" })).toHaveLength(0); expect(onSubmit.mock.calls[0]![0].addOns).toEqual([{ addonId: "00000000-0000-4000-8000-000000000001", packageCount: 1, serviceUnits: [{ serviceDate: "2026-09-10", guestCount: 1 }, { serviceDate: "2026-09-12", guestCount: 3 }, { serviceDate: "2026-09-13", guestCount: 3 }, { serviceDate: "2026-09-14", guestCount: 3 }] }]); expect(JSON.stringify(view.toJSON())).toContain("€20"); });

  it("blocks overlapping reuse, then removes and renumbers stays", async () => {
    vi.spyOn(calendarService, "previewManualBooking").mockImplementation(async (input) =>
      previewFor(input),
    );
    let view!: ReactTestRenderer;
    // prettier-ignore
    await act(async () => { view = create(createElement(TargetManualBookingModal, { roomTypes, rooms, initialCheckIn: "2026-09-10", initialCheckOut: "2026-09-12", onSubmit: vi.fn(), onClose: vi.fn() })); });
    const add = () =>
      view.root
        .findAllByType("button")
        .find((item) => item.children.join("") === "+ Add another room")!;
    expect(
      view.root
        .findAllByType("button")
        .some((item) => item.props["aria-label"]?.startsWith("Remove room")),
    ).toBe(false);
    await act(async () => add().props.onClick());
    act(() =>
      view.root
        .findByProps({ "aria-label": "Room 2 room" })
        .props.onChange({ target: { value: "room-1" } }),
    );
    expect(
      view.root
        .findAllByProps({ role: "alert" })
        .some((item) => item.children.join("").includes("overlaps another stay")),
    ).toBe(true);
    expect(view.root.findAllByProps({ "data-stay": true })).toHaveLength(2);
    act(() => view.root.findByProps({ "aria-label": "Remove room 1" }).props.onClick());
    expect(view.root.findAllByProps({ "data-stay": true })).toHaveLength(1);
    expect(view.root.findByProps({ "aria-label": "Room 1 room" }).props.value).toBe("room-1");
    for (let count = 1; count < 20; count += 1) act(() => add().props.onClick());
    expect(view.root.findAllByProps({ "data-stay": true })).toHaveLength(20);
    expect(add().props.disabled).toBe(true);
  });

  // prettier-ignore
  it("places and focuses a server stay error inside its room card", async () => { const focus = vi.fn(), error = new PmsManualBookingServiceError("conflict", "room_unavailable", 409, "Room is no longer available.", "roomId", 2); vi.spyOn(calendarService, "previewManualBooking").mockImplementation(async (input) => { if (input.stays.length > 1) throw error; return previewFor(input); }); let view!: ReactTestRenderer; await act(async () => { view = create(createElement(TargetManualBookingModal, { roomTypes, rooms, initialCheckIn: "2026-09-10", initialCheckOut: "2026-09-11", onSubmit: vi.fn(), onClose: vi.fn() }), { createNodeMock: (element) => element.props["aria-label"]?.endsWith(" room") ? { focus } : element.props.role === "dialog" ? { focus: vi.fn(), querySelectorAll: () => [] } : null }); }); await act(async () => view.root.findAllByType("button").find((item) => item.children.join("") === "+ Add another room")!.props.onClick()); await settlePreview(); expect(view.root.findByProps({ "aria-label": "Room 2 room" }).props["aria-invalid"]).toBe(true); expect(view.root.findAllByProps({ "data-stay": true })[1]!.findByProps({ role: "alert" }).children.join("")).toContain("no longer available"); expect(focus).toHaveBeenCalledTimes(2); });

  // prettier-ignore
  it("places and focuses a positioned server date error on check-in", async () => { const focus = vi.fn(), error = new PmsManualBookingServiceError("validation", "invalid_dates", 422, "Stay dates are invalid.", "stays", 2); vi.spyOn(calendarService, "previewManualBooking").mockImplementation(async (input) => { if (input.stays.length > 1) throw error; return previewFor(input); }); let view!: ReactTestRenderer; await act(async () => { view = create(createElement(TargetManualBookingModal, { roomTypes, rooms, initialCheckIn: "2026-09-10", initialCheckOut: "2026-09-11", onSubmit: vi.fn(), onClose: vi.fn() }), { createNodeMock: (element) => element.props["aria-label"]?.endsWith(" check-in") ? { focus } : element.props.role === "dialog" ? { focus: vi.fn(), querySelectorAll: () => [] } : null }); }); await act(async () => view.root.findAllByType("button").find((item) => item.children.join("") === "+ Add another room")!.props.onClick()); await settlePreview(); const checkIn = view.root.findByProps({ "aria-label": "Room 2 check-in" }); expect(checkIn.props["aria-invalid"]).toBe(true); expect(checkIn.props["aria-describedby"]).toBe("stay-server-2"); expect(focus).toHaveBeenCalledOnce(); });

  it("coalesces rapid room, date, rate, and add-on edits into one preview", async () => {
    vi.spyOn(calendarService, "listAvailableAddons").mockResolvedValue([
      {
        id: "addon-1",
        name: "Breakfast",
        description: "",
        price: 10,
        currency: "EUR",
        category: "meal",
        perPerson: true,
        perNight: true,
      },
    ]);
    const request = vi
      .spyOn(calendarService, "previewManualBooking")
      .mockImplementation(async (input) => previewFor(input));
    let view!: ReactTestRenderer;
    await act(async () => {
      view = create(
        createElement(TargetManualBookingModal, {
          roomTypes,
          rooms,
          initialCheckIn: "2026-09-10",
          initialCheckOut: "2026-09-11",
          canRecordPaidPayment: false,
          onSubmit: vi.fn(),
          onClose: vi.fn(),
        }),
      );
    });
    const input = (label: string) => view.root.findByProps({ "aria-label": label });
    act(() => input("Room 1 room").props.onChange({ target: { value: "room-2" } }));
    act(() => {
      vi.advanceTimersByTime(100);
    });
    act(() => input("Room 1 check-in").props.onChange({ target: { value: "2026-09-12" } }));
    act(() => {
      vi.advanceTimersByTime(100);
    });
    act(() => input("Room 1 check-out").props.onChange({ target: { value: "2026-09-15" } }));
    act(() => {
      vi.advanceTimersByTime(100);
    });
    setField(view, "Room 1 adults", "2");
    act(() => {
      vi.advanceTimersByTime(100);
    });
    act(() =>
      view.root
        .findAllByType("input")
        .find((item) => item.props.type === "checkbox")!
        .props.onChange({ target: { checked: true } }),
    );

    act(() => {
      vi.advanceTimersByTime(249);
    });
    expect(request).not.toHaveBeenCalled();
    await act(async () => {
      vi.advanceTimersByTime(1);
    });
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith({
      stays: [
        expect.objectContaining({
          roomId: "room-2",
          checkIn: "2026-09-12",
          checkOut: "2026-09-15",
          adults: 2,
          ratePlanId: "plan-2",
          // Offers take the published price; only a custom rate sets the nightly amount.
          pricing: { kind: "rate_plan", manualOverride: null },
        }),
      ],
      addOns: [expect.objectContaining({ addonId: "addon-1", packageCount: 1 })],
    });
  });

  it("derives extras from the party: transfers by trip, breakfast by guests and nights", async () => {
    // prettier-ignore
    vi.spyOn(calendarService, "listAvailableAddons").mockResolvedValue([
      { id: "transfer", name: "Airport transfer", description: "", price: 30, currency: "EUR", category: "transport", perPerson: false, perNight: false, maxGuests: 4, maxQuantity: 1 },
      { id: "breakfast", name: "Breakfast", description: "", price: 10, currency: "EUR", category: "meal", perPerson: true, perNight: true, maxQuantity: 1 },
      { id: "parking", name: "Parking", description: "", price: 5, currency: "EUR", category: "other", perPerson: false, perNight: true, maxQuantity: 2 },
      { id: "flowers", name: "Flowers", description: "", price: 20, currency: "EUR", category: "other", perPerson: false, perNight: false },
    ]);
    vi.spyOn(calendarService, "previewManualBooking").mockImplementation(async (input) =>
      previewFor(input),
    );
    const onSubmit = vi.fn().mockResolvedValue({});
    let view!: ReactTestRenderer;
    // prettier-ignore
    await act(async () => { view = create(createElement(TargetManualBookingModal, { roomTypes, rooms, initialCheckIn: "2026-09-10", initialCheckOut: "2026-09-12", onSubmit, onClose: vi.fn() })); });
    const field = (label: string) => view.root.findByProps({ "aria-label": label });
    const row = (name: string) =>
      view.root
        .findAllByProps({ "data-addon": true })
        .find((node) => node.findAllByType("span").some((span) => span.children[0] === name))!;
    const box = (name: string, label?: string) =>
      row(name)
        .findAllByType("label")
        .find((node) => !label || node.children.join("").includes(label))!
        .findByType("input");
    const check = (name: string, label?: string) =>
      act(() => box(name, label).props.onChange({ target: { checked: true } }));
    act(() => field("Room 1 room").props.onChange({ target: { value: "room-2" } }));
    setField(view, "Room 1 adults", "5");

    // No typed quantities any more (VAY-2417).
    expect(
      view.root
        .findAllByProps({ type: "number" })
        .some((node) => node.props["aria-label"]?.includes("packages")),
    ).toBe(false);
    check("Airport transfer", "Arrival pickup · Thu, Sep 10");
    check("Airport transfer", "Departure drop-off · Sat, Sep 12");
    check("Breakfast");
    check("Parking");
    check("Flowers");
    // Parking may be booked twice, Flowers once: only Parking has a stepper, which stops at 2.
    expect(view.root.findAllByProps({ "aria-label": "More: Flowers" })).toHaveLength(0);
    act(() => field("More: Parking").props.onClick());
    // At the limit the button stays focusable but does nothing.
    expect(field("More: Parking").props["aria-disabled"]).toBe(true);
    act(() => field("More: Parking").props.onClick());
    expect(field("Fewer: Parking").props["aria-disabled"]).toBe(false);
    await settlePreview();
    const markup = JSON.stringify(view.toJSON());
    expect(markup).toContain("€10 × 2 vehicles × 2 trips");
    expect(markup).toContain("€10 × 5 guests × 2 nights");
    expect(markup).toContain("€10 × 2 × 2 nights");

    await act(async () => {
      await view.root.findByType("form").props.onSubmit({ preventDefault: vi.fn() });
    });
    expect(onSubmit.mock.calls[0]![0].addOns).toEqual([
      {
        addonId: "transfer",
        packageCount: 2,
        serviceUnits: [
          { serviceDate: "2026-09-10", guestCount: null },
          { serviceDate: "2026-09-12", guestCount: null },
        ],
      },
      {
        addonId: "breakfast",
        packageCount: 1,
        serviceUnits: [
          { serviceDate: "2026-09-10", guestCount: 5 },
          { serviceDate: "2026-09-11", guestCount: 5 },
        ],
      },
      {
        addonId: "parking",
        packageCount: 2,
        serviceUnits: [
          { serviceDate: "2026-09-10", guestCount: null },
          { serviceDate: "2026-09-11", guestCount: null },
        ],
      },
      {
        addonId: "flowers",
        packageCount: 1,
        serviceUnits: [{ serviceDate: null, guestCount: null }],
      },
    ]);
    // Picked extras follow later changes to the party.
    setField(view, "Room 1 adults", "3");
    await settlePreview();
    expect(JSON.stringify(view.toJSON())).toContain("€10 × 3 guests × 2 nights");
    expect(JSON.stringify(view.toJSON())).toContain("€10 × 1 vehicle × 2 trips");
  });

  it("summarizes rooms, extras, the total, payment and what is left, and sends the picked pills", async () => {
    // prettier-ignore
    vi.spyOn(calendarService, "listAvailableAddons").mockResolvedValue([{ id: "breakfast", name: "Breakfast", description: "", price: 10, currency: "EUR", category: "meal", perPerson: true, perNight: true }]);
    vi.spyOn(calendarService, "previewManualBooking").mockImplementation(async (input) =>
      previewFor(input),
    );
    const onSubmit = vi.fn().mockResolvedValue({});
    let view!: ReactTestRenderer;
    // prettier-ignore
    await act(async () => { view = create(createElement(TargetManualBookingModal, { roomTypes, rooms, initialCheckIn: "2026-09-10", initialCheckOut: "2026-09-11", onSubmit, onClose: vi.fn() })); });
    const summary = () =>
      textOf(view.root.findByProps({ "aria-labelledby": "booking-summary-title" }));
    const leadField = (label: string) =>
      view.root
        .findAllByType("label")
        .find((node) => textOf(node).includes(label))!
        .findByType("input");
    const pill = (name: string, value: string) =>
      act(() => view.root.findByProps({ name, value }).props.onChange());
    await settlePreview();
    expect(summary()).toContain("#101 — Double");
    expect(summary()).toContain("Thu, Sep 10 → Fri, Sep 11 · 1 night");
    expect(summary()).toContain("Flexible€100");
    // The total sits with the actions, in view on every screen size.
    expect(JSON.stringify(view.toJSON())).toContain("Total €100");
    expect(summary()).toContain("Unpaid · Pay at property");
    expect(summary()).toContain("Room, dates and rate plan priced");
    expect(summary()).toContain("Lead guest needs name and email");
    expect(summary()).toContain("No other guests");

    await act(async () =>
      view.root
        .findAllByType("input")
        .find((node) => node.props.type === "checkbox")!
        .props.onChange({ target: { checked: true } }),
    );
    await settlePreview();
    expect(summary()).toContain("Breakfast1 guest × 1 night€20");
    expect(JSON.stringify(view.toJSON())).toContain("Total €120");

    pill("directSource", "whatsapp");
    pill("expectedMethod", "bank_transfer");
    expect(summary()).toContain("Unpaid · Bank transfer");
    act(() => leadField("First Name *").props.onChange({ target: { value: "Ada" } }));
    act(() => leadField("Last Name *").props.onChange({ target: { value: "Lovelace" } }));
    act(() => leadField("Email *").props.onChange({ target: { value: "ada@example.com" } }));
    expect(summary()).toContain("Lead guest complete");
    setField(view, "Room 1 adults", "2");
    expect(summary()).toContain("0 of 1 other guests named (optional)");
    await settlePreview();
    await act(async () => {
      await view.root.findByType("form").props.onSubmit({ preventDefault: vi.fn() });
    });
    expect(onSubmit.mock.calls[0]![0]).toMatchObject({
      directSource: "whatsapp",
      payment: { expectedMethod: "bank_transfer", settlement: { status: "unpaid" } },
    });
  });

  it("keeps the latest evidence when an older preview resolves last", async () => {
    const pending: Array<{
      input: PmsManualBookingPreviewInput;
      resolve: (result: PmsManualBookingPreviewResult) => void;
    }> = [];
    vi.spyOn(calendarService, "previewManualBooking").mockImplementation(
      (input) => new Promise((resolve) => pending.push({ input, resolve })),
    );
    let view!: ReactTestRenderer;
    await act(async () => {
      view = create(
        createElement(TargetManualBookingModal, {
          roomTypes,
          rooms,
          initialCheckIn: "2026-09-10",
          initialCheckOut: "2026-09-11",
          canRecordPaidPayment: false,
          onSubmit: vi.fn(),
          onClose: vi.fn(),
        }),
      );
    });
    await settlePreview();
    setField(view, "Room 1 adults", "2");
    await settlePreview();
    expect(pending).toHaveLength(2);

    await act(async () =>
      pending[1]!.resolve({
        ...previewFor(pending[1]!.input),
        grandTotal: { amountDecimal: "150.00", currency: "EUR" },
      }),
    );
    expect(JSON.stringify(view.toJSON())).toContain("Total €150");
    expect(view.root.findByProps({ type: "submit" }).props.disabled).toBe(false);

    await act(async () => pending[0]!.resolve(previewFor(pending[0]!.input)));
    expect(JSON.stringify(view.toJSON())).toContain("Total €150");
    expect(JSON.stringify(view.toJSON())).not.toContain("Total €100");
  });

  it("shows a spinner only when pricing takes longer than one second", async () => {
    vi.spyOn(calendarService, "previewManualBooking").mockReturnValue(new Promise(() => undefined));
    let view!: ReactTestRenderer;
    await act(async () => {
      view = create(
        createElement(TargetManualBookingModal, {
          roomTypes,
          rooms,
          initialCheckIn: "2026-09-10",
          initialCheckOut: "2026-09-11",
          onSubmit: vi.fn(),
          onClose: vi.fn(),
        }),
      );
    });

    act(() => {
      vi.advanceTimersByTime(999);
    });
    expect(view.root.findAllByProps({ "data-pricing-spinner": true })).toHaveLength(0);
    expect(view.root.findByProps({ type: "submit" }).props.disabled).toBe(true);
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(view.root.findAllByProps({ "data-pricing-spinner": true })).toHaveLength(1);
    expect(JSON.stringify(view.toJSON())).toContain("Calculating total");
    act(() => view.unmount());
  });

  it("offers retry with the pricing failure guidance", async () => {
    const request = vi
      .spyOn(calendarService, "previewManualBooking")
      .mockRejectedValue(new Error("Preview is unavailable."));
    let view!: ReactTestRenderer;
    await act(async () => {
      view = create(
        createElement(TargetManualBookingModal, {
          roomTypes,
          rooms,
          initialCheckIn: "2026-09-10",
          initialCheckOut: "2026-09-11",
          onSubmit: vi.fn(),
          onClose: vi.fn(),
        }),
      );
    });
    await settlePreview();

    expect(JSON.stringify(view.toJSON())).toContain(
      "Couldn't calculate pricing. Check that this room type has rates set up for the selected dates, then try again.",
    );
    const retry = view.root
      .findAllByType("button")
      .find((button) => button.children.join("") === "Retry pricing")!;
    await act(async () => retry.props.onClick());
    await settlePreview();
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("explains a missing rate for the selected dates and keeps creation blocked", async () => {
    vi.spyOn(calendarService, "previewManualBooking").mockRejectedValue(
      new PmsManualBookingServiceError(
        "not_found",
        "rate_plan_not_found",
        404,
        "rate plan not found.",
        "ratePlanId",
        1,
      ),
    );
    let view!: ReactTestRenderer;
    await act(async () => {
      view = create(
        createElement(TargetManualBookingModal, {
          roomTypes,
          rooms,
          initialCheckIn: "2026-09-10",
          initialCheckOut: "2026-09-11",
          onSubmit: vi.fn(),
          onClose: vi.fn(),
        }),
      );
    });
    await settlePreview();

    expect(JSON.stringify(view.toJSON())).toContain(
      "No rate found for 2026-09-10 – 2026-09-11. Set the price in Pricing first.",
    );
    expect(
      view.root
        .findAllByType("button")
        .some((button) => button.children.join("") === "Retry pricing"),
    ).toBe(false);
    expect(view.root.findByProps({ type: "submit" }).props.disabled).toBe(true);
  });

  it("falls back to Custom rate when the room type has no rate plan", async () => {
    const request = vi
      .spyOn(calendarService, "previewManualBooking")
      .mockImplementation(async (input) => previewFor(input));
    let view!: ReactTestRenderer;
    await act(async () => {
      view = create(
        createElement(TargetManualBookingModal, {
          roomTypes: [{ ...roomTypes[0]!, ratePlans: [] }],
          rooms: [rooms[0]!],
          initialCheckIn: "2026-09-10",
          initialCheckOut: "2026-09-11",
          onSubmit: vi.fn(),
          onClose: vi.fn(),
        }),
      );
    });
    await settlePreview();

    expect(request).not.toHaveBeenCalled();
    const ratePlan = view.root.findByProps({ "aria-label": "Room 1 rate plan" });
    expect(planOf(view, "Room 1 rate plan")).toBe("custom");
    expect(ratePlan.props["aria-describedby"]).toBe("stay-no-plan-1");
    const markup = JSON.stringify(view.toJSON());
    expect(markup).toContain("No rate plan is published for this room type.");
    expect(markup).toContain("Enter a custom nightly rate to calculate the total");
    expect(markup).not.toContain("No rate available");
    expect(view.root.findByProps({ type: "submit" }).props.disabled).toBe(true);

    await act(async () =>
      view.root
        .findByProps({ "aria-label": "Room 1 nightly rate" })
        .props.onChange({ target: { value: "150" } }),
    );
    await settlePreview();
    expect(request.mock.calls[0]![0].stays[0]).toMatchObject({
      ratePlanId: null,
      pricing: { kind: "custom", nightlyAmount: { amountDecimal: "150.00", currency: "EUR" } },
    });
    // The Custom card shows the server's total for it (the mock's €100) and its nightly rate.
    const custom = view.root
      .findByProps({ "aria-label": "Room 1 rate plan" })
      .findAll((node) => node.type === "label")[0]!;
    expect(textOf(custom)).toBe("Custom rate€100€100 / night");
    expect(view.root.findByProps({ type: "submit" }).props.disabled).toBe(false);
  });

  // VAY-2065: a setup-created room type has no currency until prices are published; the custom
  // rate is sent without one and the server answers in the property currency.
  it("sends a custom rate without a currency when the room type has none", async () => {
    const chf = (amountDecimal: string) => ({ amountDecimal, currency: "CHF" });
    const request = vi
      .spyOn(calendarService, "previewManualBooking")
      .mockImplementation(async (input) => ({
        ...previewFor(input),
        currency: "CHF",
        pricingRevision: null,
        stays: [
          {
            ...preview.stays[0]!,
            ratePlanId: null,
            nightly: [{ serviceDate: "2026-09-10", standard: null, applied: chf("150.00") }],
            standardTotal: null,
            appliedTotal: chf("150.00"),
          },
        ],
        grandTotal: chf("150.00"),
      }));
    const onSubmit = vi.fn().mockResolvedValue({});
    let view!: ReactTestRenderer;
    await act(async () => {
      view = create(
        createElement(TargetManualBookingModal, {
          roomTypes: [{ ...roomTypes[0]!, ratePlans: [], currency: null }],
          rooms: [rooms[0]!],
          initialCheckIn: "2026-09-10",
          initialCheckOut: "2026-09-11",
          onSubmit,
          onClose: vi.fn(),
        }),
      );
    });
    await act(async () =>
      view.root
        .findByProps({ "aria-label": "Room 1 nightly rate" })
        .props.onChange({ target: { value: "150" } }),
    );
    await settlePreview();

    expect(request.mock.calls[0]![0].stays[0]!.pricing).toEqual({
      kind: "custom",
      nightlyAmount: { amountDecimal: "150.00" },
    });
    expect(JSON.stringify(view.toJSON())).toContain("Total CHF150");
    await act(async () => {
      await view.root.findByType("form").props.onSubmit({ preventDefault: vi.fn() });
    });
    expect(onSubmit.mock.calls[0]![0].stays[0].pricing.nightlyAmount).toEqual({
      amountDecimal: "150.00",
    });
  });

  it("shows cents from the server amount instead of rounding a custom rate", async () => {
    const cents = { amountDecimal: "150.50", currency: "EUR" };
    // prettier-ignore
    vi.spyOn(calendarService, "previewManualBooking").mockResolvedValue({ ...preview, stays: [{ ...preview.stays[0]!, ratePlanId: null, nightly: [{ serviceDate: "2026-09-10", standard: null, applied: cents }], standardTotal: null, appliedTotal: cents }], grandTotal: cents });
    let view!: ReactTestRenderer;
    // prettier-ignore
    await act(async () => { view = create(createElement(TargetManualBookingModal, { roomTypes: [{ ...roomTypes[0]!, ratePlans: [] }], rooms: [rooms[0]!], initialCheckIn: "2026-09-10", initialCheckOut: "2026-09-11", onSubmit: vi.fn(), onClose: vi.fn() })); });
    // prettier-ignore
    await act(async () => view.root.findByProps({ "aria-label": "Room 1 nightly rate" }).props.onChange({ target: { value: "150.50" } }));
    await settlePreview();
    const markup = JSON.stringify(view.toJSON());
    expect(markup).toContain("Total €150.50");
    expect(markup).toContain("€150.50");
    expect(markup).not.toContain("€151");
  });

  it("shows each plan's total for the stay on its card and picks a plan by its card", async () => {
    // prettier-ignore
    const plans = [{ id: "plan-flex", name: "Flexible", rateType: "flexible" as const, baseRate: 100 }, { id: "plan-nr", name: "Non-refundable", rateType: "non_refundable" as const, baseRate: 90 }];
    const eur = (amountDecimal: string) => ({ amountDecimal, currency: "EUR" });
    const request = vi
      .spyOn(calendarService, "previewManualBooking")
      .mockImplementation(async (input) => ({
        ...previewFor(input),
        stays: input.stays.map((stay) => ({
          position: stay.position,
          roomId: stay.roomId,
          ratePlanId: stay.ratePlanId,
          // The server prices every published plan; Non-refundable can't take these dates.
          ratePlanTotals: [
            { ratePlanId: "plan-flex", total: eur("190.00") },
            { ratePlanId: "plan-nr", total: null },
          ],
          nightly: [
            { serviceDate: "2026-09-10", standard: eur("100.00"), applied: eur("100.00") },
            { serviceDate: "2026-09-11", standard: eur("90.00"), applied: eur("90.00") },
          ],
          standardTotal: eur("190.00"),
          appliedTotal: eur("190.00"),
        })),
      }));
    let view!: ReactTestRenderer;
    // prettier-ignore
    await act(async () => { view = create(createElement(TargetManualBookingModal, { roomTypes: [{ ...roomTypes[0]!, ratePlans: plans }], rooms: [rooms[0]!], initialCheckIn: "2026-09-10", initialCheckOut: "2026-09-12", onSubmit: vi.fn(), onClose: vi.fn() })); });
    await settlePreview();
    const cards = () =>
      view.root
        .findByProps({ "aria-label": "Room 1 rate plan" })
        .findAll((node) => node.type === "label")
        .map(textOf);
    expect(cards()).toEqual([
      "Flexible€190avg. €95 / night",
      "Non-refundableNot available for this stay",
      "Custom rateYour own nightly rate",
    ]);
    const stay = textOf(view.root.findByProps({ "data-stay": true }));
    expect(stay).toContain("2 nights");
    expect(stay).toContain("Nightly breakdown · €190");
    expect(stay).toContain("Thu, Sep 10€100");

    pickPlan(view, "Room 1 rate plan", "plan-nr");
    await settlePreview();
    expect(request.mock.calls.at(-1)![0].stays[0]!.ratePlanId).toBe("plan-nr");
    expect(planOf(view, "Room 1 rate plan")).toBe("plan-nr");
  });

  it("defaults to Flexible before Non-refundable regardless of server order", async () => {
    // prettier-ignore
    const plans = [{ id: "plan-nr", name: "Non-refundable", rateType: "non_refundable" as const, baseRate: 90 }, { id: "plan-flex", name: "Flexible", rateType: "flexible" as const, baseRate: 100 }];
    let view!: ReactTestRenderer;
    await act(async () => {
      view = create(
        createElement(TargetManualBookingModal, {
          roomTypes: [
            { ...roomTypes[0]!, ratePlans: plans },
            { ...roomTypes[1]!, ratePlans: [plans[0]!] },
          ],
          rooms,
          onSubmit: vi.fn(),
          onClose: vi.fn(),
        }),
      );
    });
    expect(planOf(view, "Room 1 rate plan")).toBe("plan-flex");
    act(() =>
      view.root
        .findByProps({ "aria-label": "Room 1 room" })
        .props.onChange({ target: { value: "room-2" } }),
    );
    expect(planOf(view, "Room 1 rate plan")).toBe("plan-nr");
  });

  it("prefers any configured plan over Custom when only a package plan exists", async () => {
    // prettier-ignore
    const packagePlan = { id: "plan-pkg", name: "Half board", rateType: "package" as const, baseRate: 150 };
    let view!: ReactTestRenderer;
    await act(async () => {
      view = create(
        createElement(TargetManualBookingModal, {
          roomTypes: [{ ...roomTypes[0]!, ratePlans: [packagePlan] }],
          rooms: [rooms[0]!],
          onSubmit: vi.fn(),
          onClose: vi.fn(),
        }),
      );
    });
    expect(planOf(view, "Room 1 rate plan")).toBe("plan-pkg");
    expect(
      view.root.findByProps({ "aria-label": "Room 1 rate plan" }).props["aria-describedby"],
    ).toBeUndefined();
  });

  it("keeps the host's dial code if the property country arrives later, and tolerates a failed lookup", async () => {
    let resolveCountry!: (code: string) => void;
    vi.spyOn(calendarService, "getPropertyCountry").mockReturnValueOnce(
      new Promise((resolve) => (resolveCountry = resolve)),
    );
    let view!: ReactTestRenderer;
    // prettier-ignore
    await act(async () => { view = create(createElement(TargetManualBookingModal, { roomTypes, rooms, onSubmit: vi.fn(), onClose: vi.fn() })); });
    const dialCode = () => view.root.findByProps({ "aria-label": "Phone country code" });
    pickCountry(view, "Phone country code", "United Kingdom");
    expect(dialCode().props.value).toBe("GB");
    await act(async () => resolveCountry("ID"));
    expect(dialCode().props.value).toBe("GB");
    act(() => view.unmount());

    vi.spyOn(calendarService, "getPropertyCountry").mockRejectedValueOnce(new Error("forbidden"));
    // prettier-ignore
    await act(async () => { view = create(createElement(TargetManualBookingModal, { roomTypes, rooms, onSubmit: vi.fn(), onClose: vi.fn() })); });
    expect(dialCode().props.value).toBe("");
  });

  it("makes one card per guest from adults and children and submits the named ones in order", async () => {
    vi.spyOn(calendarService, "previewManualBooking").mockImplementation(async (input) =>
      previewFor(input),
    );
    const onSubmit = vi.fn().mockResolvedValue({});
    let view!: ReactTestRenderer;
    // prettier-ignore
    await act(async () => { view = create(createElement(TargetManualBookingModal, { roomTypes, rooms, initialCheckIn: "2026-09-10", initialCheckOut: "2026-09-11", onSubmit, onClose: vi.fn() })); });
    const field = (label: string) => view.root.findByProps({ "aria-label": label });
    const type = (label: string, value: string) => setField(view, label, value);
    const headings = () =>
      view.root
        .findAllByProps({ "data-guest-card": true })
        .map((card) => textOf(card.findByType("h4")));

    // The lead guest is always guest 1; the Villa's 3 adults and 1 child give four cards (VAY-2417).
    type("Room 1 room", "room-2");
    type("Room 1 adults", "3");
    type("Room 1 children", "1");
    expect(headings()).toEqual([
      "Guest 1 · Lead guest",
      "Guest 2 · Adult",
      "Guest 3 · Adult",
      "Guest 4 · Child",
    ]);
    expect(view.root.findAllByProps({ "aria-label": "Guest 2 email" })).toHaveLength(0);
    expect(textOf(view.root)).toContain("Passport and ID details are collected at check-in.");

    pickCountry(view, "Nationality", "German");
    act(() =>
      view.root
        .findAllByProps({ "data-guest-card": true })[1]!
        .findAllByType("button")
        .find((item) => item.children.join("") === "Same as Guest 1")!
        .props.onClick(),
    );
    type("Guest 2 first name", "Grace");
    type("Guest 2 last name", "Hopper");
    type("Guest 4 first name", "Ada");
    type("Guest 4 last name", "King");
    type("Age at check-in, room 1, child 1", "7");
    await settlePreview();
    await act(async () => {
      await view.root.findByType("form").props.onSubmit({ preventDefault: vi.fn() });
    });
    // The empty guest 3 isn't sent; the child's age goes with its stay.
    expect(onSubmit.mock.calls[0]![0].additionalGuests).toEqual([
      { firstName: "Grace", lastName: "Hopper", email: null, phoneE164: null, countryCode: "DE" },
      { firstName: "Ada", lastName: "King", email: null, phoneE164: null, countryCode: null },
    ]);
    expect(onSubmit.mock.calls[0]![0].stays[0].childAgesAtCheckIn).toEqual([7]);

    // One adult fewer removes the last adult's card; the child keeps its name and age.
    type("Room 1 adults", "2");
    expect(headings()).toEqual(["Guest 1 · Lead guest", "Guest 2 · Adult", "Guest 3 · Child"]);
    expect(field("Guest 3 first name").props.value).toBe("Ada");
    expect(field("Age at check-in, room 1, child 1").props.value).toBe("7");
  });

  it("asks for both names on a started card, and sends nothing for an empty one", async () => {
    vi.spyOn(calendarService, "previewManualBooking").mockResolvedValue(preview);
    const onSubmit = vi.fn().mockResolvedValue({});
    const focus = vi.fn();
    const firstNameFocus = vi.fn();
    let view!: ReactTestRenderer;
    // prettier-ignore
    await act(async () => { view = create(createElement(TargetManualBookingModal, { roomTypes, rooms, initialCheckIn: "2026-09-10", initialCheckOut: "2026-09-11", onSubmit, onClose: vi.fn() }), { createNodeMock: (element) => element.props["aria-label"] === "Guest 2 last name" ? { focus } : element.props["aria-label"] === "Guest 2 first name" ? { focus: firstNameFocus } : element.props.role === "dialog" ? { focus: vi.fn(), querySelectorAll: () => [] } : null }); });
    const field = (label: string) => view.root.findByProps({ "aria-label": label });
    const submit = () =>
      act(async () => {
        await view.root.findByType("form").props.onSubmit({ preventDefault: vi.fn() });
      });
    setField(view, "Room 1 adults", "2");
    await settlePreview();
    act(() => field("Guest 2 first name").props.onChange({ target: { value: "Grace" } }));
    await submit();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(view.root.findByProps({ role: "alert" }).children.join("")).toContain(
      "Add guest 2's first and last name, or clear the card.",
    );
    expect(focus).toHaveBeenCalled();
    expect(field("Guest 2 last name").props["aria-invalid"]).toBe(true);

    act(() => field("Clear guest 2").props.onClick());
    expect(field("Guest 2 first name").props.value).toBe("");
    // The Clear button goes with the text, so focus moves to the card's first name.
    expect(firstNameFocus).toHaveBeenCalled();
    expect(field("Guest 2 last name").props["aria-invalid"]).toBeUndefined();
    await submit();
    expect(onSubmit.mock.calls[0]![0]).not.toHaveProperty("additionalGuests");
  });

  it("blocks named guests above the places on the busiest night", async () => {
    vi.spyOn(calendarService, "previewManualBooking").mockImplementation(async (input) =>
      previewFor(input),
    );
    const onSubmit = vi.fn().mockResolvedValue({});
    let view!: ReactTestRenderer;
    // prettier-ignore
    await act(async () => { view = create(createElement(TargetManualBookingModal, { roomTypes, rooms, initialCheckIn: "2026-09-10", initialCheckOut: "2026-09-11", onSubmit, onClose: vi.fn() })); });
    const type = (label: string, value: string) => setField(view, label, value);
    // The same two guests move to another night of the Double (2 places): each room has its
    // cards, but naming all three others is more than the 2 places of any night.
    await act(async () =>
      view.root
        .findAllByType("button")
        .find((item) => item.children.join("") === "+ Add another room")!
        .props.onClick(),
    );
    type("Room 2 room", "room-1");
    type("Room 2 check-in", "2026-09-11");
    type("Room 2 check-out", "2026-09-12");
    type("Room 1 adults", "2");
    type("Room 2 adults", "2");
    type("Guest 2 first name", "Grace");
    type("Guest 2 last name", "Hopper");
    type("Guest 3 first name", "Alan");
    type("Guest 3 last name", "Turing");
    await settlePreview();
    await act(async () => {
      await view.root.findByType("form").props.onSubmit({ preventDefault: vi.fn() });
    });
    expect(onSubmit).not.toHaveBeenCalled();
    expect(textOf(view.root)).toContain(
      "3 guests is more than the 2 the selected rooms allow. Clear a guest card or add a room.",
    );
    // Clearing one card brings the named guests back within the places.
    act(() => view.root.findByProps({ "aria-label": "Clear guest 3" }).props.onClick());
    expect(textOf(view.root)).not.toContain("the selected rooms allow");
  });

  it("explains a server refusal of too many guests", async () => {
    vi.spyOn(calendarService, "previewManualBooking").mockResolvedValue(preview);
    const refusal = new PmsManualBookingServiceError(
      "validation",
      "guests_over_capacity",
      422,
      "guests over capacity.",
      "additionalGuests",
    );
    const onSubmit = vi.fn().mockRejectedValue(refusal);
    let view!: ReactTestRenderer;
    // prettier-ignore
    await act(async () => { view = create(createElement(TargetManualBookingModal, { roomTypes, rooms, initialCheckIn: "2026-09-10", initialCheckOut: "2026-09-11", onSubmit, onClose: vi.fn() })); });
    await settlePreview();
    await act(async () => {
      await view.root.findByType("form").props.onSubmit({ preventDefault: vi.fn() });
    });
    expect(onSubmit).toHaveBeenCalledOnce();
    expect(view.root.findByProps({ role: "alert" }).children.join("")).toContain(
      "The selected rooms don't have space for everyone listed. Clear a guest card or add a room.",
    );
  });

  it("fills nationality from the phone's country and other guests from guest 1", async () => {
    vi.spyOn(calendarService, "previewManualBooking").mockResolvedValue(preview);
    let view!: ReactTestRenderer;
    // prettier-ignore
    await act(async () => { view = create(createElement(TargetManualBookingModal, { roomTypes, rooms, initialCheckIn: "2026-09-10", initialCheckOut: "2026-09-11", onSubmit: vi.fn(), onClose: vi.fn() })); });
    await settlePreview();
    const chip = (label: string) =>
      view.root.findAllByType("button").find((item) => item.children.join("") === label);
    setField(view, "Room 1 adults", "2");
    // Nothing to copy until a phone number and guest 1's nationality are there.
    expect(chip("Use Indonesia · from phone")).toBeUndefined();
    expect(chip("Same as Guest 1")).toBeUndefined();
    act(() =>
      view.root
        .findByProps({ name: "phone" })
        .props.onChange({ target: { value: "0812 3456 7890" } }),
    );
    act(() => chip("Use Indonesia · from phone")!.props.onClick());
    expect(
      view.root.findByProps({ "aria-label": "Nationality", "aria-haspopup": "listbox" }).props
        .value,
    ).toBe("ID");
    expect(chip("Use Indonesia · from phone")).toBeUndefined();
    act(() => chip("Same as Guest 1")!.props.onClick());
    expect(
      view.root.findByProps({ "aria-label": "Guest 2 nationality", "aria-haspopup": "listbox" })
        .props.value,
    ).toBe("ID");
  });

  it("defaults the dial code to the property country and submits E.164", async () => {
    vi.spyOn(calendarService, "previewManualBooking").mockResolvedValue(preview);
    const onSubmit = vi.fn().mockResolvedValue({});
    let view!: ReactTestRenderer;
    // prettier-ignore
    await act(async () => { view = create(createElement(TargetManualBookingModal, { roomTypes, rooms, initialCheckIn: "2026-09-10", initialCheckOut: "2026-09-11", onSubmit, onClose: vi.fn() })); });
    await settlePreview();
    const dialCode = view.root.findByProps({ "aria-label": "Phone country code" });
    expect(dialCode.props.value).toBe("ID");
    const phone = () => view.root.findByProps({ name: "phone" });
    const submit = () =>
      act(async () => {
        await view.root.findByType("form").props.onSubmit({ preventDefault: vi.fn() });
      });

    act(() => phone().props.onChange({ target: { value: "12" } }));
    await submit();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(view.root.findByProps({ role: "alert" }).children.join("")).toContain(
      "Enter a valid phone number",
    );

    act(() => phone().props.onChange({ target: { value: "0812 3456 7890" } }));
    await submit();
    expect(onSubmit.mock.calls[0]![0].guest.phoneE164).toBe("+6281234567890");
  });

  // prettier-ignore
  it("picks the nationality from the shared country picker and submits its ISO code", async () => {
    vi.spyOn(calendarService, "previewManualBooking").mockResolvedValue(preview);
    const onSubmit = vi.fn().mockResolvedValue({});
    let view!: ReactTestRenderer;
    // prettier-ignore
    await act(async () => { view = create(createElement(TargetManualBookingModal, { roomTypes, rooms, initialCheckIn: "2026-09-10", initialCheckOut: "2026-09-11", onSubmit, onClose: vi.fn() })); });
    await settlePreview();
    expect(view.root.findAllByType("datalist")).toEqual([]);
    expect(view.root.findAllByType("select").some((select) => select.props["aria-label"] === "Phone country code")).toBe(false);
    // The property's country is suggested first, for phone and nationality alike.
    act(() => view.root.findByProps({ "aria-label": "Nationality", "aria-haspopup": "listbox" }).props.onClick());
    expect(view.root.findAllByProps({ role: "option" })[0]!.findByProps({ "aria-hidden": "true" }).props.className).toContain("fi-id");
    act(() => view.root.findByProps({ role: "combobox" }).props.onKeyDown({ key: "Escape", preventDefault: vi.fn(), stopPropagation: vi.fn() }));
    pickCountry(view, "Nationality", "German");
    expect(view.root.findByProps({ "aria-label": "Nationality", "aria-haspopup": "listbox" }).props.value).toBe("DE");
    await act(async () => {
      await view.root.findByType("form").props.onSubmit({ preventDefault: vi.fn() });
    });
    expect(onSubmit.mock.calls[0]![0].guest.countryCode).toBe("DE");
  });

  // prettier-ignore
  it("cannot create from stale evidence after the current preview fails", async () => { let fail = false; const onSubmit = vi.fn(); vi.spyOn(calendarService, "previewManualBooking").mockImplementation(async (input) => { if (fail) throw new Error("Preview failed."); return previewFor(input); }); let view!: ReactTestRenderer; await act(async () => { view = create(createElement(TargetManualBookingModal, { roomTypes, rooms, initialCheckIn: "2026-09-10", initialCheckOut: "2026-09-11", onSubmit, onClose: vi.fn() })); }); await settlePreview(); fail = true; setField(view, "Room 1 adults", "2"); setField(view, "Room 1 adults", "1"); await settlePreview(); expect(JSON.stringify(view.toJSON())).toContain("Couldn't calculate pricing."); expect(view.root.findByProps({ type: "submit" }).props.disabled).toBe(true); await act(async () => view.root.findByType("form").props.onSubmit({ preventDefault: vi.fn() })); expect(onSubmit).not.toHaveBeenCalled(); });

  it("locks an ambiguous create and retries the identical request", async () => {
    let resolveAddons!: (addons: []) => void;
    vi.spyOn(calendarService, "listAvailableAddons").mockReturnValue(
      new Promise((resolve) => (resolveAddons = resolve)),
    );
    vi.spyOn(calendarService, "previewManualBooking")
      .mockResolvedValueOnce(preview)
      .mockRejectedValue(new Error("Room changed."));
    let reject!: (error: Error) => void;
    const pending = new Promise<never>((_, fail) => (reject = fail));
    const onSubmit = vi.fn().mockReturnValueOnce(pending).mockResolvedValue({});
    let view!: ReactTestRenderer;
    // prettier-ignore
    await act(async () => { view = create(createElement(TargetManualBookingModal, { roomTypes, rooms, initialCheckIn: "2026-09-10", initialCheckOut: "2026-09-11", onSubmit, onClose: vi.fn() })); });
    await settlePreview();
    let submission!: Promise<void>;
    // prettier-ignore
    act(() => { submission = view.root.findByType("form").props.onSubmit({ preventDefault: vi.fn() }); });
    expect(view.root.findByType("fieldset").props.disabled).toBe(true);
    // prettier-ignore
    await act(async () => resolveAddons([]));
    await act(async () => {
      reject(new Error("Network lost."));
      await submission;
    });
    expect(view.root.findByProps({ role: "alert" }).children.join("")).toContain("safely resend");
    // Locked: neither the close button nor Cancel can drop the pending booking.
    expect(view.root.findByProps({ "aria-label": "Close" }).props.disabled).toBe(true);
    const cancel = view.root.findAllByType("button").find((node) => textOf(node) === "Cancel")!;
    expect(cancel.props.disabled).toBe(true);
    // prettier-ignore
    await act(async () => { await view.root.findByType("form").props.onSubmit({ preventDefault: vi.fn() }); });
    expect(onSubmit).toHaveBeenCalledTimes(2);
    expect(onSubmit.mock.calls[1]![0]).toEqual(onSubmit.mock.calls[0]![0]);
  });

  it("uses the primary action token for the add-on Done button", () => {
    const markup = renderToStaticMarkup(
      createElement(AddOnListPicker, {
        // prettier-ignore
        addons: [{ id: "addon", name: "Breakfast", description: "", price: 10, currency: "EUR", category: "meal" }],
        selectedIds: [],
        quantities: {},
        currency: "EUR",
        nights: 1,
        adults: 1,
        onChange: vi.fn(),
        onDone: vi.fn(),
      }),
    );
    expect(markup).toMatch(/<button[^>]*bg-primary-600[^>]*>Done<\/button>/);
  });
  it("asks for child ages before pricing an offer and sends them with the stay", async () => {
    const request = vi
      .spyOn(calendarService, "previewManualBooking")
      .mockImplementation(async (input) => previewFor(input));
    let view!: ReactTestRenderer;
    // prettier-ignore
    await act(async () => { view = create(createElement(TargetManualBookingModal, { roomTypes, rooms, initialCheckIn: "2026-09-10", initialCheckOut: "2026-09-11", onSubmit: vi.fn(), onClose: vi.fn() })); });
    await settlePreview();
    request.mockClear();
    const input = (label: string) => view.root.findByProps({ "aria-label": label });
    setField(view, "Room 1 children", "1");
    await settlePreview();
    expect(request).not.toHaveBeenCalled();
    await act(async () =>
      input("Age at check-in, room 1, child 1").props.onChange({ target: { value: "18" } }),
    );
    await settlePreview();
    expect(request).not.toHaveBeenCalled();
    expect(input("Age at check-in, room 1, child 1").props["aria-invalid"]).toBe(true);
    expect(textOf(view.root)).toContain("Enter each child's age (0–17) to calculate the total");
    await act(async () =>
      input("Age at check-in, room 1, child 1").props.onChange({ target: { value: "5" } }),
    );
    await settlePreview();
    expect(request.mock.calls[0]![0].stays[0]).toMatchObject({
      children: 1,
      childAgesAtCheckIn: [5],
      ratePlanId: "plan-1",
      pricing: { kind: "rate_plan", manualOverride: null },
    });

    // A custom rate prices without ages; entered ones still go with the stay (VAY-2417).
    pickPlan(view, "Room 1 rate plan", "custom");
    await act(async () =>
      input("Room 1 nightly rate").props.onChange({ target: { value: "150" } }),
    );
    await settlePreview();
    expect(request.mock.lastCall![0].stays[0]).toMatchObject({
      childAgesAtCheckIn: [5],
      pricing: { kind: "custom" },
    });
    await act(async () =>
      input("Age at check-in, room 1, child 1").props.onChange({ target: { value: "" } }),
    );
    await settlePreview();
    expect(request.mock.lastCall![0].stays[0]).not.toHaveProperty("childAgesAtCheckIn");
    request.mockClear();
    await act(async () =>
      input("Age at check-in, room 1, child 1").props.onChange({ target: { value: "18" } }),
    );
    await settlePreview();
    expect(request).not.toHaveBeenCalled();
  });

  it("points to Pricing when the property has not published prices", async () => {
    vi.spyOn(calendarService, "previewManualBooking").mockRejectedValue(
      new PmsManualBookingServiceError(
        "conflict",
        "pricing_not_published",
        409,
        "pricing not published.",
      ),
    );
    let view!: ReactTestRenderer;
    // prettier-ignore
    await act(async () => { view = create(createElement(TargetManualBookingModal, { roomTypes, rooms, initialCheckIn: "2026-09-10", initialCheckOut: "2026-09-11", onSubmit: vi.fn(), onClose: vi.fn() })); });
    await settlePreview();
    expect(JSON.stringify(view.toJSON())).toContain(
      "Prices are not published yet. Publish them in Pricing, or choose a custom rate.",
    );
    expect(view.root.findByProps({ type: "submit" }).props.disabled).toBe(true);
  });
  it("sends the preview's price version and re-prices when prices changed before saving", async () => {
    const request = vi
      .spyOn(calendarService, "previewManualBooking")
      .mockImplementation(async (input) => ({ ...previewFor(input), pricingRevision: 4 }));
    const onSubmit = vi
      .fn()
      .mockRejectedValue(
        new PmsManualBookingServiceError("conflict", "pricing_changed", 409, "pricing changed."),
      );
    let view!: ReactTestRenderer;
    // prettier-ignore
    await act(async () => { view = create(createElement(TargetManualBookingModal, { roomTypes, rooms, initialCheckIn: "2026-09-10", initialCheckOut: "2026-09-11", onSubmit, onClose: vi.fn() })); });
    await settlePreview();
    const previews = request.mock.calls.length;
    await act(async () => {
      await view.root.findByType("form").props.onSubmit({ preventDefault: vi.fn() });
    });
    expect(onSubmit.mock.calls[0]![0]).toMatchObject({ expectedPricingRevision: 4 });
    expect(JSON.stringify(view.toJSON())).toContain(
      "Prices changed since this total was calculated.",
    );
    await settlePreview();
    expect(request.mock.calls.length).toBeGreaterThan(previews);
    // The notice outlives the successful re-price, so staff know why the total changed.
    expect(JSON.stringify(view.toJSON())).toContain(
      "Prices changed since this total was calculated.",
    );
  });
});
