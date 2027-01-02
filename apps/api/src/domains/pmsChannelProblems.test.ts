import { describe, expect, it } from "vitest";

import type { ChannexAlert } from "./channexOperationalAlerts.js";
import { openChannelProblems } from "./pmsChannelManagerView.js";

// VAY-2744: one list of open problems for the Channel manager page, the PMS dashboard and the bells.
let number = 0;
function alert(
  overrides: Partial<ChannexAlert> = {},
  impact: Partial<ChannexAlert["impact"]> = {},
) {
  number += 1;
  return {
    id: `a0000000-0000-4000-8000-${String(number).padStart(12, "0")}`,
    eventType: "booking_not_imported",
    impact: {
      bookingId: "bk",
      revisionId: "rev",
      channelId: null,
      channel: "BookingCom",
      roomTypeId: "channex-room",
      ratePlanId: null,
      dateFrom: "2026-12-31",
      dateTo: "2027-01-01",
      errorType: "operational_inventory_unavailable",
      reference: "BDC-1",
      revisionInsertedAt: null,
      ...impact,
    },
    firstOccurredAt: "2026-11-30T10:00:00.000Z",
    lastOccurredAt: "2026-11-30T10:00:00.000Z",
    acknowledgedAt: null,
    resolvedAt: null,
    recoveryRound: 0,
    occurrences: 1,
    recovery: [],
    ...overrides,
  } satisfies ChannexAlert;
}

const today = "2026-12-25";
const names = new Map([["channex-room", "3BR Villa"]]);

describe("open channel problems", () => {
  it("shows an open problem with the hotel's own room name and what Retry import needs", () => {
    const open = alert({
      recoveryRound: 1,
      recovery: [
        { status: "pending", verified: false, attemptsMade: 0, maxAttempts: 3, retryAfter: null },
      ],
    });
    expect(openChannelProblems([open], names, today)).toEqual([
      {
        id: open.id,
        eventType: "booking_not_imported",
        channel: "BookingCom",
        roomTypeName: "3BR Villa",
        dateFrom: "2026-12-31",
        dateTo: "2027-01-01",
        reference: "BDC-1",
        errorType: "operational_inventory_unavailable",
        firstOccurredAt: "2026-11-30T10:00:00.000Z",
        acknowledgedAt: null,
        recoveryRound: 1,
        recoveryRunning: true,
      },
    ]);
  });

  it("drops resolved and solved problems (an alert that happens again loses the mark when it is raised)", () => {
    const resolved = alert({ resolvedAt: "2026-12-01T00:00:00.000Z" });
    // Marked as seen before VAY-2744 or as solved now: the same mark.
    const solved = alert({ acknowledgedAt: "2026-12-01T00:00:00.000Z" });
    const open = alert();
    expect(openChannelProblems([resolved, solved, open], names, today).map((p) => p.id)).toEqual([
      open.id,
    ]);
  });

  it("drops a problem whose stay is over, and keeps one leaving today or without dates", () => {
    const over = alert(
      { eventType: "booking_on_closed_night" },
      { dateFrom: "2026-12-20", dateTo: "2026-12-24" },
    );
    const leaving = alert({}, { dateFrom: "2026-12-22", dateTo: today });
    const undated = alert({ eventType: "sync_error" }, { dateFrom: null, dateTo: null });
    expect(openChannelProblems([over, leaving, undated], names, today).map((p) => p.id)).toEqual([
      leaving.id,
      undated.id,
    ]);
  });

  it("keeps a booking that was never imported after its stay is over (VAY-2749)", () => {
    const missing = alert({}, { dateFrom: "2026-12-20", dateTo: "2026-12-24" });
    expect(openChannelProblems([missing], names, today).map((p) => p.id)).toEqual([missing.id]);
  });

  it("puts the closest stay first, then problems without dates, oldest first", () => {
    const later = alert({}, { dateFrom: "2027-03-05", dateTo: "2027-03-07" });
    const sooner = alert({}, { dateFrom: "2026-12-26", dateTo: "2026-12-28" });
    const undatedNew = alert(
      { eventType: "sync_error", firstOccurredAt: "2026-12-10T00:00:00.000Z" },
      { dateFrom: null, dateTo: null },
    );
    const undatedOld = alert(
      { eventType: "sync_error", firstOccurredAt: "2026-12-01T00:00:00.000Z" },
      { dateFrom: null, dateTo: null },
    );
    expect(
      openChannelProblems([undatedNew, later, undatedOld, sooner], names, today).map((p) => p.id),
    ).toEqual([sooner.id, later.id, undatedOld.id, undatedNew.id]);
  });
});
