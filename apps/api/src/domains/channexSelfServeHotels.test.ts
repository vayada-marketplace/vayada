import type { Pool } from "pg";
import { describe, expect, it, vi } from "vitest";
import { selfServeAllows, selfServeRunnerCondition } from "./channexSelfServeHotels.js";

const PILOT = "103a5fe7-05a4-4bf2-8a75-67a9ceaf9f21";
const OWNED = "e69e1898-67ce-4d5f-95b8-ede41a44e336";
const OTHER = "0d6c1c33-4d1e-4a8a-9e44-1f3d2b6a7c88";
const db = (claimed: boolean) => {
  const query = vi.fn<
    (sql: string, params: unknown[]) => Promise<{ rows: { allowed: boolean }[] }>
  >(async () => ({ rows: [{ allowed: !claimed }] }));
  return Object.assign({ query } as unknown as Pick<Pool, "query">, { query });
};

describe("VAY-2652 self-serve hotels", () => {
  it("keeps the pilot list when it is set, without asking the database", async () => {
    const pool = db(false);
    const hotels = { only: [PILOT], never: [OWNED] };
    expect(await selfServeAllows(pool, hotels, PILOT.toUpperCase())).toBe(true);
    expect(await selfServeAllows(pool, hotels, OTHER)).toBe(false);
    expect(pool.query).not.toHaveBeenCalled();
  });

  it("opens to every hotel but the never list and claimed hotels", async () => {
    const hotels = { only: null, never: [OWNED] };
    expect(await selfServeAllows(db(false), hotels, OTHER)).toBe(true);
    expect(await selfServeAllows(db(true), hotels, OTHER)).toBe(false);
    const pool = db(false);
    expect(await selfServeAllows(pool, hotels, OWNED)).toBe(false);
    expect(pool.query).not.toHaveBeenCalled();
  });

  it("lets in only a fresh hotel or the set-up's own claim", async () => {
    const pool = db(false);
    await selfServeAllows(pool, { only: null, never: [] }, OTHER);
    const [sql, params] = pool.query.mock.calls[0]!;
    expect(sql).toContain("claim.claim_source = 'self_serve'");
    expect(sql).toContain("pms.channex_self_serve_setups");
    expect(sql).toContain("claim.claim_state = 'active'");
    expect(params).toEqual([OTHER]);
  });

  it("filters the runner by the list (null: every hotel) and never the never list", () => {
    expect(selfServeRunnerCondition(2, 3)).toBe(
      "($2::uuid[] IS NULL OR property_id = ANY($2::uuid[])) AND NOT (property_id = ANY($3::uuid[]))",
    );
  });
});
