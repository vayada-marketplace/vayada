// One AI action made of several reads (VAY-2509; design note §2, "multi-step actions"). It calls
// base reads, never routes directly: each base read runs its own route as the person, through its
// own allow-list, so a combined action only ever sees what its base reads let through. The
// combined answer then passes its own allow-list too.
//
// For the limits (VAY-2510) a combined action is one call: one admission, one action log row and
// one slot (the price lane when it reads prices), however many base reads it makes.
import type { PermissionKey } from "@vayada/backend-auth";
import { z } from "zod";

import {
  assertAllowList,
  assertMcpSafeSlice,
  checkActionBasics,
  type AiSurface,
  type QueryShape,
  type ReadTier,
  type RouteAction,
} from "./defineRouteAction.js";

/** A base read's answer: its allow-listed data, or why it could not be read. */
export type BaseReadResult =
  | { ok: true; data: unknown }
  | { ok: false; error: { code: string; message: string } };

/** Runs one base read as the person, inside the combined action's call. */
export type BaseRead = (
  action: RouteAction,
  input: Record<string, unknown>,
) => Promise<BaseReadResult>;

export type ComposedActionDefinition<Output extends z.ZodType = z.ZodType> = {
  name: string;
  version: number;
  description: string;
  /** The input the AI sends; a property's id is `propertyId` (a UUID). */
  input: QueryShape;
  check?: (input: Record<string, unknown>) => string | null;
  /** Every base read it may call: public actions or internal reads. */
  uses: readonly RouteAction[];
  /** The permission it is offered under: its main read's. A part needing another may be null. */
  permission: PermissionKey;
  output: Output;
  tier: ReadTier;
  surfaces: readonly AiSurface[];
  reviewedBy: string;
  mcpReviewedFields?: Readonly<Record<string, string>>;
  /** "pricing" when a base read takes the price lane. */
  lane?: "pricing";
  maxAnswerBytes?: number;
  /** Reads what it needs and builds the answer; a failed main read is the action's failure. */
  run: (input: Record<string, unknown>, read: BaseRead) => Promise<BaseReadResult>;
};

export type ComposedAction<Output extends z.ZodType = z.ZodType> = Readonly<
  Omit<ComposedActionDefinition<Output>, "input"> & {
    kind: "composed";
    /** "briefing_today@1" */
    key: string;
    input: z.ZodType<Record<string, unknown>>;
  }
>;

const composed = new WeakSet<object>();

export function isComposedAction(action: object): action is ComposedAction {
  return composed.has(action);
}

export function defineComposedAction<Output extends z.ZodType>(
  definition: ComposedActionDefinition<Output>,
): ComposedAction<Output> {
  const { key, fail, description } = checkActionBasics(definition);
  if (definition.surfaces.length === 0) fail("needs a surface");
  if (definition.uses.length === 0) fail("a combined action uses at least one base read");
  const property = definition.input["propertyId"];
  if (!property || !property.safeParse("6f1c2a4e-0000-4000-8000-000000000001").success) {
    fail("a combined action takes the property as propertyId");
  }
  if (property!.safeParse("not-a-uuid").success) fail("propertyId must be a UUID");
  for (const base of definition.uses) {
    if (base.lane === "pricing" && definition.lane !== "pricing") {
      fail(`${base.key} reads prices, so the action runs in the price lane`);
    }
  }
  assertAllowList(definition.output, key);
  if (definition.surfaces.includes("mcp")) {
    assertMcpSafeSlice(definition.output, key, definition.mcpReviewedFields ?? {});
  }
  const check = definition.check;
  const input = z.strictObject(definition.input).superRefine((value, ctx) => {
    const problem = check?.(value);
    if (problem) ctx.addIssue({ code: "custom", message: problem });
  });
  const action = Object.freeze({
    ...definition,
    description,
    kind: "composed" as const,
    key,
    uses: Object.freeze([...definition.uses]),
    input: input as unknown as z.ZodType<Record<string, unknown>>,
  });
  composed.add(action);
  return action;
}

/** Any action an AI can be offered: one route, or several reads combined. */
export type AiAction = RouteAction | ComposedAction;
