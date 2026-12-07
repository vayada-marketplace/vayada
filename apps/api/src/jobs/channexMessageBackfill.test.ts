import { describe, expect, it } from "vitest";

import {
  ChannexMessageBackfillRefusal,
  parseChannexMessageBackfillArgs,
} from "./channexMessageBackfill.js";

const P = "26050000-0000-4000-8000-000000000001";
const OTHER = "26050000-0000-4000-8000-000000000000";

describe("Channex message backfill arguments (VAY-2605)", () => {
  it("reads a dry run and an apply, with property ids sorted", () => {
    expect(
      parseChannexMessageBackfillArgs([
        "--approval-ref",
        "VAY-2605",
        "--departing-from",
        "2026-12-07",
        "--property-id",
        P,
        "--property-id",
        OTHER,
      ]),
    ).toEqual({
      approvalRef: "VAY-2605",
      departingFrom: "2026-12-07",
      propertyIds: [OTHER, P],
      applyPlanSha256: null,
    });
    expect(
      parseChannexMessageBackfillArgs([
        "--approval-ref",
        "VAY-2605",
        "--departing-from",
        "2026-12-07",
        "--property-id",
        P,
        "--apply",
        "a".repeat(64),
      ]).applyPlanSha256,
    ).toBe("a".repeat(64));
  });

  it.each([
    [["--approval-ref", "VAY-2605", "--departing-from", "2026-02-30", "--property-id", P]],
    [["--approval-ref", "VAY-2605", "--departing-from", "2026-12-07"]],
    [["--departing-from", "2026-12-07", "--property-id", P]],
    [["--approval-ref", "VAY-2605", "--departing-from", "2026-12-07", "--property-id", "Tiga"]],
    [
      [
        "--approval-ref",
        "VAY-2605",
        "--departing-from",
        "2026-12-07",
        "--property-id",
        P,
        "--apply",
        "abc",
      ],
    ],
    [
      [
        "--approval-ref",
        "VAY-2605",
        "--departing-from",
        "2026-12-07",
        "--property-id",
        P,
        "--write",
      ],
    ],
    [
      [
        "--approval-ref",
        "VAY-2605",
        "--approval-ref",
        "again",
        "--departing-from",
        "2026-12-07",
        "--property-id",
        P,
      ],
    ],
  ])("refuses %j", (argv) => {
    expect(() => parseChannexMessageBackfillArgs(argv)).toThrow(ChannexMessageBackfillRefusal);
  });
});
