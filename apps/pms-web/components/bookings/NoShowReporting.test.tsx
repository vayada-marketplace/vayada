import { createElement } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NoShowReporting } from "./NoShowReporting";

const { getNoShowReport } = vi.hoisted(() => ({ getNoShowReport: vi.fn() }));
vi.mock("@/services/bookings", () => ({
  bookingsService: { getNoShowReport, markNoShow: vi.fn(), reportNoShow: vi.fn() },
}));

type Report = {
  eligible: boolean;
  reason: string | null;
  localNoShow: boolean;
  status: "not_reported" | "pending" | "submitted" | "action_required";
  retryable: boolean;
  waivedFees: boolean | null;
};
const report = (change: Partial<Report> = {}): Report => ({
  eligible: true,
  reason: null,
  localNoShow: true,
  status: "not_reported",
  retryable: false,
  waivedFees: null,
  ...change,
});
const buttons = (view: ReactTestRenderer) =>
  view.root.findAllByType("button").map((button) => JSON.stringify(button.props.children));

let view: ReactTestRenderer | undefined;
async function mount(answer: Report, props: { canReport: boolean; canRecordLocal?: boolean }) {
  getNoShowReport.mockResolvedValue(answer);
  await act(async () => {
    view = create(
      createElement(NoShowReporting, {
        bookingId: "booking",
        onChanged: vi.fn(),
        canRecordLocal: props.canRecordLocal ?? false,
        canReport: props.canReport,
      }),
    );
  });
  return view!;
}

beforeEach(() => getNoShowReport.mockReset());
afterEach(() => act(() => view?.unmount()));

it("offers reporting to Booking.com only with the owner key (VAY-2614)", async () => {
  const owner = await mount(report(), { canReport: true });
  expect(buttons(owner).join()).toContain("Report no-show to Booking.com");
  act(() => owner.unmount());

  const admin = await mount(report(), { canReport: false });
  expect(JSON.stringify(admin.toJSON())).toContain("Booking.com has not been notified by PMS.");
  expect(buttons(admin)).toEqual([]);
});

it("hides the delivery retry without the owner key (VAY-2614)", async () => {
  const failed = report({ status: "action_required", retryable: true, waivedFees: false });
  const owner = await mount(failed, { canReport: true });
  expect(buttons(owner).join()).toContain("Retry delivery with the same fee choice");
  act(() => owner.unmount());

  const admin = await mount(failed, { canReport: false });
  expect(JSON.stringify(admin.toJSON())).toContain("Reporting needs attention.");
  expect(buttons(admin)).toEqual([]);
});

it("still lets someone without the owner key record a local no-show, with no Booking.com option", async () => {
  const admin = await mount(report({ localNoShow: false }), {
    canReport: false,
    canRecordLocal: true,
  });
  const record = admin.root.findByProps({ children: "Record no-show" });
  act(() => record.props.onClick());
  expect(admin.root.findAllByType("input")).toEqual([]);
  expect(JSON.stringify(admin.toJSON())).toContain("Booking.com will not be notified.");
});
