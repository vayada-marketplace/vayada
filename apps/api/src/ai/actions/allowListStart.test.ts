// The allow-list starting file (VAY-2509, moved from VAY-2507). With AI_ALLOWLIST_START set to an
// action key that has a fixture, this also runs the action's route on its test data and prints
// the starting file for the author:
//
//   AI_ALLOWLIST_START=bookings_get@2 npm --workspace vayada-api run test -- src/ai/actions/allowListStart.test.ts
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { buildApp } from "../../app.js";
import { runDelegatedRead } from "../delegatedRead.js";
import { ACTION_FIXTURES } from "./actionFixtures.fixtures.js";
import { WORLD, worldAuthorization, worldContext } from "./actionTestWorld.fixtures.js";
import { schemaSource, startingAllowList } from "./allowListStart.js";
import { INTERNAL_ACTIONS, ROUTE_ACTIONS } from "./registry.js";

describe("the allow-list starting file (VAY-2509)", () => {
  it("writes every field of an answer, dropped until the author keeps it", () => {
    const answer = {
      propertyId: "p1",
      items: [
        { id: "a", count: 2, note: null, tags: [] },
        { id: "b", note: "text", open: true, tags: ["x"] },
      ],
      "odd-key": [],
    };
    expect(startingAllowList(answer, "test_action")).toBe(
      [
        "// Starting allow-list for test_action: every field is dropped (commented out).",
        "// Keep only what the action needs; no guest names, contacts, guest text or money on MCP.",
        "output: z.object({",
        "  // propertyId: z.string(),",
        "  // items: z.array(z.object({",
        "  //   id: z.string(),",
        "  //   count: z.number().optional(),",
        "  //   note: z.string().nullable(),",
        "  //   tags: z.array(z.string()),",
        "  //   open: z.boolean().optional(),",
        "  // })),",
        '  // "odd-key": z.array(z.unknown() /* empty in this answer */),',
        "}),",
        "",
      ].join("\n"),
    );
  });

  it("comments out an answer that is not an object with fields", () => {
    expect(startingAllowList(["a"], "list_action").split("\n")[2]).toBe(
      "// output: z.array(z.string()),",
    );
  });

  it("writes source that zod accepts once uncommented", () => {
    const source = schemaSource({ a: "x", b: [{ c: 1, d: { e: false } }], f: null });
    const schema = new Function("z", `return ${source};`)(z) as z.ZodType;
    expect(schema.parse({ a: "x", b: [{ c: 1, d: { e: false } }], f: null })).toEqual({
      a: "x",
      b: [{ c: 1, d: { e: false } }],
      f: null,
    });
  });

  const key = process.env["AI_ALLOWLIST_START"];
  it.runIf(key)(`prints the starting file for ${key} from its route's test data`, async () => {
    // A route action or an internal read: a combined action has no route of its own.
    const action = [...ROUTE_ACTIONS, ...INTERNAL_ACTIONS].find(
      (candidate) => candidate.key === key,
    );
    const fixture = ACTION_FIXTURES.find((candidate) => candidate.action === key);
    expect(action && fixture, `${key} needs a registered action and a fixture`).toBeTruthy();
    const permissions = [action!.permission, ...(fixture!.alsoNeeds ?? [])];
    const app = buildApp({
      logger: false,
      ...fixture!.appOptions(),
      auth: worldAuthorization(permissions).auth,
    });
    try {
      const input = fixture!.input(WORLD.P1);
      const params: Record<string, string> = {};
      const query: Record<string, string> = {};
      for (const [name, value] of Object.entries(input)) {
        if (action!.pathParamNames.includes(name)) params[name] = String(value);
        else query[name] = String(value);
      }
      const response = await runDelegatedRead(app, {
        context: await worldContext(WORLD.OWNER, WORLD.ORG_A, permissions),
        routeUrl: action!.routeUrl,
        params,
        query,
      });
      expect(response.statusCode).toBe(200);
      process.stdout.write(`\n${startingAllowList(response.body, action!.key)}\n`);
    } finally {
      await app.close();
    }
  });
});
