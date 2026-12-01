// A starting output allow-list for a new AI action (VAY-2509, moved from VAY-2507). It is written
// from one real answer of the route, with every field commented out: dropped until the author
// keeps it. The author then uncomments only what the action's job needs, and tightens types
// (enums, .nullable(), .optional()). Run it with allowListStart.test.ts:
//
//   AI_ALLOWLIST_START=bookings_get@1 npm --workspace vayada-api run test -- src/ai/actions/allowListStart.test.ts
//
// which runs the action's route on its fixture's test data and prints the file.

const INDENT = "  ";

/** Merges the elements of an array: every key any element has, the first value seen for it. */
function mergeElements(values: readonly unknown[]): unknown {
  const objects = values.filter(
    (value): value is Record<string, unknown> =>
      !!value && typeof value === "object" && !Array.isArray(value),
  );
  if (objects.length === 0) return values.find((value) => value !== null) ?? values[0];
  const merged: Record<string, unknown> = {};
  for (const object of objects) {
    for (const [key, value] of Object.entries(object)) {
      if (!(key in merged) || merged[key] === null) merged[key] = value;
    }
  }
  return merged;
}

/** Zod source for one value, as it appeared in the answer. */
export function schemaSource(value: unknown, depth = 0): string {
  if (value === null) return "z.null()";
  if (Array.isArray(value)) {
    if (value.length === 0) return "z.array(z.unknown()) /* empty in this answer */";
    return `z.array(${schemaSource(mergeElements(value), depth)})`;
  }
  switch (typeof value) {
    case "string":
      return "z.string()";
    case "number":
      return "z.number()";
    case "boolean":
      return "z.boolean()";
    case "object": {
      const entries = Object.entries(value as Record<string, unknown>);
      if (entries.length === 0) return "z.object({})";
      const inner = INDENT.repeat(depth + 1);
      const lines = entries.map(([key, child]) => {
        const name = /^[A-Za-z_$][\w$]*$/.test(key) ? key : JSON.stringify(key);
        return `${inner}${name}: ${schemaSource(child, depth + 1)},`;
      });
      return `z.object({\n${lines.join("\n")}\n${INDENT.repeat(depth)}})`;
    }
    default:
      return "z.unknown()";
  }
}

/**
 * The starting allow-list for a route's answer: its top-level object with every field commented
 * out, so nothing leaves until the author keeps it.
 */
export function startingAllowList(answer: unknown, heading: string): string {
  const source = schemaSource(answer);
  const lines = source.split("\n");
  const body =
    lines.length > 2
      ? [lines[0], ...lines.slice(1, -1).map((line) => `  // ${line.slice(2)}`), lines.at(-1)]
      : lines;
  return [
    `// Starting allow-list for ${heading}: every field is dropped (commented out).`,
    "// Keep only what the action needs; no guest names, contacts, guest text or money on MCP.",
    `output: ${body.join("\n")},`,
    "",
  ].join("\n");
}
