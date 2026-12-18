import { describe, expect, it } from "vitest";

import { missingSteps } from "./setupStatus.js";

const blocker = (code: string, kind = "user_fixable", owningStepId = "rooms") => ({
  code,
  kind,
  owningStepId,
  message: `${code} message`,
});

describe("setup_status_get lists what a new hotel still needs (VAY-2724)", () => {
  it("lists each missing step once, in order, and marks the ones nobody acts on", () => {
    const review = {
      activeContentRevisionId: null,
      publicSite: "serving" as const,
      latestOperation: null,
      readiness: {
        outcome: "evaluated",
        status: "blocked",
        groups: [
          {
            groupId: "rooms_rates",
            status: "blocked",
            steps: [
              {
                owningStepId: "rooms",
                status: "blocked",
                entities: [
                  {
                    blockers: [
                      blocker("room_photo_required"),
                      // vayada's own failure is not a step for the hotel: left out.
                      blocker("pricing_snapshot_unavailable", "system_error"),
                    ],
                  },
                  {
                    blockers: [
                      blocker("room_photo_required"),
                      blocker("pricing_rates_placeholder"),
                    ],
                  },
                ],
              },
            ],
          },
          {
            groupId: "present_hotel",
            status: "pending",
            steps: [
              {
                owningStepId: "present_hotel",
                status: "pending",
                entities: [
                  {
                    blockers: [
                      blocker("hotel_public_media_processing", "external_pending", "present_hotel"),
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    };
    expect(missingSteps(review)).toEqual([
      {
        step: "rooms",
        code: "room_photo_required",
        message: "room_photo_required message",
        waiting: false,
      },
      {
        step: "rooms",
        code: "pricing_rates_placeholder",
        message: "pricing_rates_placeholder message",
        waiting: false,
      },
      {
        step: "present_hotel",
        code: "hotel_public_media_processing",
        message: "hotel_public_media_processing message",
        waiting: true,
      },
    ]);
  });

  it("has nothing to list when the checks have no groups", () => {
    expect(
      missingSteps({
        activeContentRevisionId: "r1",
        publicSite: "serving",
        latestOperation: null,
        readiness: { outcome: "unavailable", status: "unknown" },
      }),
    ).toEqual([]);
  });
});
