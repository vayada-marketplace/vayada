import { expect, it, vi } from "vitest";

import type { MonitoringAlertStore } from "./monitoringAlert.js";
import { createPlanFeeAlert, type PlanFeeHotel } from "./planFeeCheck.js";

const hotel = (propertyId: string, change: Partial<PlanFeeHotel> = {}): PlanFeeHotel => ({
  propertyId,
  name: `Hotel ${propertyId}`,
  provider: "stripe",
  chargesPlanFee: true,
  ...change,
});

function setup() {
  const reported = new Map<string, { broken: boolean; at: number }>();
  const store: MonitoringAlertStore = {
    load: async () => new Map(reported),
    save: async (entries) => {
      for (const entry of entries) reported.set(entry.key, { broken: entry.broken, at: entry.at });
    },
  };
  const send = vi.fn(async (_input: { subject: string; text: string }) => undefined);
  const clock = { now: new Date("2027-01-02T10:00:00Z") };
  const create = () =>
    createPlanFeeAlert({
      to: "ops@example.test",
      delivery: { send },
      store,
      now: () => clock.now,
    });
  const later = () => (clock.now = new Date(clock.now.getTime() + 61 * 60_000));
  return { send, create, later };
}

it("emails on the first run for a hotel that is charged the plan fee, once, also after a restart (VAY-2748)", async () => {
  const { send, create, later } = setup();
  const hotels = [
    hotel("a", { provider: "vayada" }),
    hotel("b"),
    hotel("fixed", { chargesPlanFee: false }),
  ];
  const alert = create();
  expect(await alert(hotels)).toBe(true);
  const { subject, text } = send.mock.calls[0]![0];
  expect(subject).toContain("2 hotel(s)");
  expect(text).toContain("- Hotel a (a): vayada Payment, so its own fee comes on top");
  expect(text).toContain("- Hotel b (b)\n");
  expect(text).not.toContain("Hotel fixed");
  later();
  expect(await alert(hotels)).toBe(false);
  expect(await create()(hotels)).toBe(false);
  expect(send).toHaveBeenCalledTimes(1);
});

it("emails again when a hotel's plan changes either way", async () => {
  const { send, create, later } = setup();
  const alert = create();
  await alert([hotel("a", { chargesPlanFee: false })]);
  expect(send).not.toHaveBeenCalled();
  await alert([hotel("a")]);
  expect(send).toHaveBeenCalledTimes(1);
  later();
  await alert([hotel("a", { chargesPlanFee: false })]);
  expect(send.mock.calls[1]![0].text).toContain(
    "No longer charged the 5% plan fee:\n- Hotel a (a)",
  );
  later();
  await alert([hotel("a")]);
  expect(send).toHaveBeenCalledTimes(3);
});

it("tries again on the next run when the email could not be sent", async () => {
  const { send, create } = setup();
  const alert = create();
  send.mockRejectedValueOnce(new Error("Resend is down"));
  await expect(alert([hotel("a")])).rejects.toThrow("Resend is down");
  expect(await alert([hotel("a")])).toBe(true);
});
