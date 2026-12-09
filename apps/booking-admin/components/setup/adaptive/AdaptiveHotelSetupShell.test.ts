import { createElement } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { describe, expect, it } from "vitest";

import { AdaptiveHotelSetupShell } from "./AdaptiveHotelSetupShell";

describe("AdaptiveHotelSetupShell", () => {
  it.each([
    { routeError: "The draft service is unavailable.", staleDraftMessage: null },
    { routeError: null, staleDraftMessage: "The setup draft changed." },
  ])("keeps the active form mounted while showing recovery", async (recovery) => {
    let renderer: ReactTestRenderer | undefined;
    await act(async () => {
      renderer = create(
        AdaptiveHotelSetupShell({
          brandMark: createElement("span", null, "Vayada"),
          currentStep: 1,
          totalSteps: 3,
          title: "Present your hotel",
          subtitle: "Give guests a clear first impression.",
          onExit: () => undefined,
          routeError: recovery.routeError,
          staleDraftMessage: recovery.staleDraftMessage,
          onRetry: () => undefined,
          onRefresh: () => undefined,
          children: createElement("textarea", {
            "aria-label": "Short hotel summary",
            defaultValue: "local",
          }),
        }),
      );
    });

    expect(renderer?.root.findByType("textarea").props.defaultValue).toBe("local");
    expect(renderer?.root.findByProps({ role: "alert" })).toBeDefined();
    renderer?.unmount();
  });

  // VAY-2159: while the route's read fails there are no steps yet, so no "Step 1 of 1".
  it.each([
    { totalSteps: 0, counter: null, bars: 0 },
    { totalSteps: 4, counter: "Step 2 of 4", bars: 4 },
  ])(
    "shows the step counter only with a route ($totalSteps steps)",
    async ({ totalSteps, counter, bars }) => {
      let renderer: ReactTestRenderer | undefined;
      await act(async () => {
        renderer = create(
          AdaptiveHotelSetupShell({
            brandMark: createElement("span", null, "Vayada"),
            currentStep: 2,
            totalSteps,
            title: "Set up your hotel",
            subtitle: "",
            onExit: () => undefined,
            routeError: totalSteps ? null : "Setup could not be loaded.",
            onRetry: () => undefined,
            children: null,
          }),
        );
      });
      const text = JSON.stringify(renderer?.toJSON());
      expect(text.includes("Step ")).toBe(counter !== null);
      if (counter) expect(text).toContain(`"Step ","2"," of ","4"`);
      expect(renderer?.root.findAllByProps({ role: "progressbar" })).toHaveLength(bars ? 1 : 0);
      renderer?.unmount();
    },
  );
});
