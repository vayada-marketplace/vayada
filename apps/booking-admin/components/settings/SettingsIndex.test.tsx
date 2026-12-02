import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/i18n", async () => {
  const en = (await import("../../messages/en.json")).default as Record<string, string>;
  return { useTranslation: () => ({ t: (key: string) => en[key] ?? key, locale: "en" }) };
});
vi.mock("next/link", () => ({
  default: ({ href, children, ...props }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn() }) }));
vi.mock("@/components/layout/PageLayout", () => ({
  PageLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  PageHeader: ({ title }: { title: string }) => <h1>{title}</h1>,
}));

import { SettingsIndex } from "./SettingsIndex";

const client = {
  load: vi.fn(async () => ({ saved: false, canSave: false }) as never),
};

async function render(available: boolean): Promise<ReactTestRenderer> {
  vi.stubGlobal("window", { location: { search: "", hash: "" } });
  let view!: ReactTestRenderer;
  await act(async () => {
    view = create(<SettingsIndex client={client} aiApps={async () => available} />);
  });
  return view;
}

const links = (view: ReactTestRenderer) =>
  view.root.findAllByType("a").map((link) => link.props.href as string);

describe("Booking Admin settings: Connected AI apps card (VAY-2514, decision 216)", () => {
  it("opens the PMS page, last in the grid, while AI apps are open for the account", async () => {
    const view = await render(true);
    expect(links(view).at(-1)).toBe("https://pms.vayada.com/settings/ai-apps");
    expect(JSON.stringify(view.toJSON())).toContain("Connected AI apps");
    view.unmount();
  });

  it("shows no card while AI apps are not open", async () => {
    const view = await render(false);
    expect(links(view)).not.toContain("https://pms.vayada.com/settings/ai-apps");
    view.unmount();
    vi.unstubAllGlobals();
  });
});
