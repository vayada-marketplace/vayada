import { describe, expect, it, vi } from "vitest";

import { createSelfServePauseStoppedAlert } from "./channexSelfServePauseAlert.js";

describe("VAY-2712 self-serve pause stopped: staff email", () => {
  it("names the hotel, the problem and the reason, once per stopped pause", async () => {
    const send = vi.fn(async (_input: { text: string; idempotencyKey: string }) => undefined);
    const alert = createSelfServePauseStoppedAlert({
      to: "ops@example.test",
      delivery: { send },
      now: () => new Date("2026-12-16T10:05:30Z"),
    });
    const stopped = {
      propertyId: "103a5fe7-05a4-4bf2-8a75-67a9ceaf9f21",
      ota: "booking_com" as const,
      hotelId: "12345678",
      problem: "pause_failed" as const,
      reason: "channel_not_ours",
      startedAt: new Date("2026-12-16T10:00:00Z"),
    };
    await alert(stopped);
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "ops@example.test",
        subject: "Vayada: a Booking.com pause stopped, the hotel may keep selling",
        emailProduct: "platform",
        idempotencyKey:
          "self-serve-pause-stopped:103a5fe7-05a4-4bf2-8a75-67a9ceaf9f21:booking_com:2026-12-16T10:00:00.000Z",
      }),
    );
    const text = send.mock.calls[0]![0].text;
    expect(text).toContain("At 2026-12-16 10:05 UTC");
    expect(text).toContain("Property id: 103a5fe7-05a4-4bf2-8a75-67a9ceaf9f21");
    expect(text).toContain("Booking.com hotel ID: 12345678");
    expect(text).toContain("Problem: pause_failed");
    expect(text).toContain("Reason: channel_not_ours");

    // The same pause stopped again (a send tried again) has the same key; the owner's Retry is a new pause.
    await alert(stopped);
    await alert({ ...stopped, startedAt: new Date("2026-12-16T10:20:00Z") });
    const keys = send.mock.calls.map(([input]) => input.idempotencyKey);
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
  });

  it("leaves out a hotel ID the channel no longer has, and passes a failed send on", async () => {
    const send = vi.fn(async (_input: { text: string }) => {
      throw new Error("resend down");
    });
    const alert = createSelfServePauseStoppedAlert({ to: "ops@example.test", delivery: { send } });
    await expect(
      alert({
        propertyId: "p",
        ota: "booking_com",
        hotelId: null,
        problem: "pause_failed",
        reason: "not_connected",
        startedAt: new Date(),
      }),
    ).rejects.toThrow("resend down");
    expect(send.mock.calls[0]![0].text).not.toContain("hotel ID");
  });
});
