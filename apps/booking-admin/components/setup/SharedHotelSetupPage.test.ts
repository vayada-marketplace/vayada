import { describe, expect, it } from "vitest";

import {
  finishedSetupStepPage,
  fourStepSetupStep,
  isPmsSetupContext,
  productHandoffReturnTo,
  setupPathForSelectedProperty,
  setupExitPathForContext,
  withSetupFinished,
} from "./SharedHotelSetupPage";

describe("setupPathForSelectedProperty", () => {
  it("persists the selected property and leaves add-property mode", () => {
    expect(
      setupPathForSelectedProperty(
        "mode=add&entryProduct=marketplace&returnTo=%2Fmarketplace",
        "property-1",
      ),
    ).toBe("/setup?entryProduct=marketplace&returnTo=%2Fmarketplace&propertyId=property-1");
  });

  it("replaces a stale property without dropping the setup return context", () => {
    expect(
      setupPathForSelectedProperty(
        "entryProduct=pms&returnProduct=booking&propertyId=old-property",
        "new-property",
      ),
    ).toBe("/setup?entryProduct=pms&returnProduct=booking&propertyId=new-property");
  });

  it.each(["return", "refresh"] as const)(
    "replaces a tampered Stripe %s property without leaving Payments",
    (stripe) => {
      expect(
        setupPathForSelectedProperty(
          `propertyId=foreign-property&step=payments&stripe=${stripe}`,
          "authorized-property",
        ),
      ).toBe(`/setup?propertyId=authorized-property&step=payments&stripe=${stripe}`);
    },
  );
});

describe("productHandoffReturnTo", () => {
  it("preserves the property and hotel-group context across target-app reauthentication", () => {
    expect(
      productHandoffReturnTo("/dashboard?setup=incomplete&propertyId=property-1", "property-1", {
        organizationId: "organization-1",
        workosOrganizationId: "workos-organization-1",
      }),
    ).toBe(
      "/handoff?redirect=%2Fdashboard%3Fsetup%3Dincomplete%26propertyId%3Dproperty-1#property_id=property-1&organization_id=organization-1&workos_organization_id=workos-organization-1",
    );
  });

  it("routes a no-property setup exit through PMS handoff with hotel-group context", () => {
    expect(
      productHandoffReturnTo("/choose-property?setup=incomplete", null, {
        organizationId: "organization-1",
        workosOrganizationId: "workos-organization-1",
      }),
    ).toBe(
      "/handoff?redirect=%2Fchoose-property%3Fsetup%3Dincomplete#organization_id=organization-1&workos_organization_id=workos-organization-1",
    );
  });
});

describe("isPmsSetupContext", () => {
  it.each([
    ["entryProduct=pms&returnProduct=pms&propertyId=p", true],
    ["entryProduct=pms", true],
    ["entryProduct=booking&returnProduct=pms", true],
    ["entryProduct=booking&returnProduct=booking", false],
    ["", false],
  ])("decides the exit app from %s", (query, pms) => {
    expect(isPmsSetupContext(query)).toBe(pms);
  });
});

describe("calendar recovery exit", () => {
  it("returns to calendar settings after repair without an incomplete marker", () => {
    expect(
      setupExitPathForContext(
        "recovery=pms-calendar&returnProduct=pms&returnTo=%2Fsettings%2Fcalendar",
        "property-1",
      ),
    ).toBe("/settings/calendar");
  });
  it("rejects an external return destination", () => {
    expect(
      setupExitPathForContext(
        "recovery=pms-calendar&returnProduct=pms&returnTo=https%3A%2F%2Fevil.example",
        "property-1",
      ),
    ).toBe("/settings/calendar");
  });
  it("returns a hotel that signed up from its AI app to the connect page (VAY-2722)", () => {
    const connect = "/ai/connect?external_auth_id=ext_123";
    expect(
      setupExitPathForContext(
        `entryProduct=pms&returnProduct=pms&returnTo=${encodeURIComponent(connect)}`,
        "property-1",
      ),
    ).toBe(connect);
  });
  it("leaves setup without a property the ordinary way, not back to the connect page", () => {
    expect(
      setupExitPathForContext(
        `returnProduct=pms&returnTo=${encodeURIComponent("/ai/connect?external_auth_id=ext_1")}`,
        null,
      ),
    ).toBe("/choose-property?setup=incomplete");
  });
  it("keeps the ordinary exit for any other or unsafe return path", () => {
    for (const returnTo of [
      "/bookings",
      "//evil.example/ai/connect",
      "https://evil.example/ai/connect",
    ])
      expect(
        setupExitPathForContext(
          `returnProduct=pms&returnTo=${encodeURIComponent(returnTo)}`,
          "property-1",
        ),
      ).toBe("/dashboard?setup=incomplete&propertyId=property-1");
  });
  it("preserves the ordinary incomplete-setup exit", () => {
    expect(setupExitPathForContext("returnProduct=pms", "property-1")).toBe(
      "/dashboard?setup=incomplete&propertyId=property-1",
    );
  });
});

describe("the four-step setup's links (VAY-2451)", () => {
  it("reads the step a dashboard tile asks for, including the room step's older id", () => {
    expect(fourStepSetupStep("rooms")).toBe("room");
    expect(fourStepSetupStep("room")).toBe("room");
    expect(fourStepSetupStep("payments")).toBe("payments");
    expect(fourStepSetupStep("calendar")).toBeNull();
    expect(fourStepSetupStep(null)).toBeNull();
    // An older setup's "Fix in setup" for the hotel's details opens steps 1–2.
    expect(fourStepSetupStep("present_hotel")).toBe("property");
    expect(fourStepSetupStep("present_hotel", "location")).toBe("location");
  });

  it("sends an older setup link's step to the page that owns it once setup is finished", () => {
    expect(finishedSetupStepPage("pricing")).toEqual({ app: "pms", path: "/rooms" });
    expect(finishedSetupStepPage("calendar")).toEqual({ app: "pms", path: "/settings/calendar" });
    expect(finishedSetupStepPage("payments")).toEqual({
      app: "booking_admin",
      path: "/settings/payments",
    });
    expect(finishedSetupStepPage("guest_experience")).toEqual({
      app: "booking_admin",
      path: "/settings/policies",
    });
    expect(finishedSetupStepPage("toString")).toBeNull();
    expect(finishedSetupStepPage(null)).toBeNull();
  });

  it("marks the exit after Finish setup for the dashboard's toast", () => {
    expect(withSetupFinished("/dashboard")).toBe("/dashboard?setupFinished=1");
    expect(withSetupFinished("/dashboard?propertyId=p-1")).toBe(
      "/dashboard?propertyId=p-1&setupFinished=1",
    );
  });
});
