import React from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/i18n", async () => {
  const en = (await import("../../messages/en.json")).default as Record<string, string>;
  const t = (key: string, params: Record<string, string | number> = {}) =>
    Object.entries(params).reduce(
      (text, [name, value]) => text.split(`{${name}}`).join(String(value)),
      en[key] ?? key,
    );
  return { useTranslation: () => ({ t, locale: "en" }) };
});
vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
const access = vi.hoisted(() => ({ permissions: new Set<string>() }));
vi.mock("@/lib/settings/PmsAccessContext", () => ({
  useHasPmsPermission: (permission: string) => access.permissions.has(permission),
}));
vi.mock("@/services/api/pmsPropertyClient", () => ({
  resolveSelectedPmsPropertyId: async () => "26070000-0000-4000-8000-000000000001",
}));
vi.mock("@/services/api/client", () => ({ ApiErrorResponse: class extends Error {} }));
const api = vi.hoisted(() => ({
  getChannelProblems: vi.fn(),
  retryChannelProblemImport: vi.fn(),
  solveChannelProblem: vi.fn(),
  unsolveChannelProblem: vi.fn(),
}));
vi.mock("@/services/channelManager", () => api);

import type { ChannelManagerProblem } from "@/services/channelManager";
import { ChannelProblemsCard } from "./ChannelProblemsCard";

const problem = (id: string, dateFrom: string | null): ChannelManagerProblem => ({
  id,
  eventType: "booking_on_closed_night",
  channel: "BookingCom",
  roomTypeName: "Studio",
  dateFrom,
  dateTo: dateFrom ? "2027-01-20" : null,
  reference: null,
  errorType: null,
  firstOccurredAt: "2026-12-20T09:00:00Z",
  acknowledgedAt: null,
});

const text = (node: ReactTestInstance | string): string =>
  typeof node === "string" ? node : node.children.map(text).join("");

async function render(problems: ChannelManagerProblem[], permissions: string[]) {
  access.permissions = new Set(permissions);
  api.getChannelProblems.mockResolvedValue(problems);
  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(<ChannelProblemsCard />);
  });
  return renderer;
}

// The card reads again every 60 s while the page shows, and Undo leaves after 8 s.
// A solve tells every place on the page to read its problems again (the bell, the card, the Channel manager).
const listeners = new Map<string, Set<() => void>>();
vi.stubGlobal("window", {
  addEventListener: (type: string, listener: () => void) =>
    listeners.set(type, (listeners.get(type) ?? new Set()).add(listener)),
  removeEventListener: (type: string, listener: () => void) =>
    listeners.get(type)?.delete(listener),
  dispatchEvent: (event: Event) => {
    listeners.get(event.type)?.forEach((listener) => listener());
    return true;
  },
  setInterval: () => 1,
  clearInterval: () => undefined,
  setTimeout: () => 2,
  clearTimeout: () => undefined,
});
vi.stubGlobal("document", { visibilityState: "visible" });

afterEach(() => {
  vi.clearAllMocks();
});

// VAY-2744: the open Channel manager problems at the top of the dashboard.
describe("dashboard channel problems card", () => {
  it("shows the first 3 open problems with View all, and Mark as solved for those who may", async () => {
    const renderer = await render(
      [
        problem("a", "2027-01-10"),
        problem("b", "2027-01-12"),
        problem("c", "2027-01-15"),
        problem("d", null),
      ],
      ["pms.channel_manager.read", "pms.rooms_rates.manage"],
    );
    const root = renderer.root;
    expect(api.getChannelProblems).toHaveBeenCalledWith("26070000-0000-4000-8000-000000000001");
    expect(root.findAllByType("article")).toHaveLength(3);
    const all = root.find((node) => node.type === "a" && node.props.href === "/channel-manager");
    expect(text(all)).toBe("View all (4)");
    expect(root.findAllByType("button").map(text)).toEqual([
      "Mark as solved",
      "Mark as solved",
      "Mark as solved",
    ]);
    expect(text(root.findAllByType("article")[0]!)).toContain(
      "A booking from Booking.com arrived on closed nights",
    );

    // One click, then the short message with Undo; the problems are read again.
    api.solveChannelProblem.mockResolvedValue({ ok: true });
    api.getChannelProblems.mockResolvedValue([problem("b", "2027-01-12")]);
    await act(async () => {
      root.findAllByType("button")[0]!.props.onClick();
    });
    expect(api.solveChannelProblem).toHaveBeenCalledWith(
      "26070000-0000-4000-8000-000000000001",
      "a",
      false,
    );
    expect(root.findAllByType("article")).toHaveLength(1);
    const status = root.find((node) => node.type === "div" && node.props.role === "status");
    expect(text(status)).toBe("Marked as solvedUndo");
  });

  it("shows staff without Retry import the problems without buttons", async () => {
    const renderer = await render([problem("a", "2027-01-10")], ["pms.channel_manager.read"]);
    expect(renderer.root.findAllByType("article")).toHaveLength(1);
    expect(renderer.root.findAllByType("button")).toEqual([]);
  });

  it("shows nothing without open problems, or to people who can't open the Channel manager", async () => {
    expect((await render([], ["pms.channel_manager.read"])).toJSON()).toBeNull();
    const hidden = await render([problem("a", "2027-01-10")], ["pms.operations.manage"]);
    expect(hidden.toJSON()).toBeNull();
    expect(api.getChannelProblems).toHaveBeenCalledTimes(1);
  });
});
